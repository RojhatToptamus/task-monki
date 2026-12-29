import { type Bot } from '../../shared/bot';
import type { BeginBotRequest, CreateBotRequest, UpdateBotRequest } from '../../shared/host/operations/bots';
import type { BotOperations } from '../../shared/host/operations';
import type { AgentExecutionSettings } from '../../shared/agent';
import { REVIEWS } from '../../shared/botAgents';
import { botTemplate, templateRecords } from '../../shared/botTemplates';
import { isWorkRepository } from '../../shared/contracts';
import { UserFacingError } from '../../shared/userFacingError';
import type { BotTurnPort } from '../chat/ChatTurns';
import { addBot, ensureMainBot } from './addBot';
import { BotAccess } from './BotAccess';
import { BotAgents } from './BotAgents';
import { BotAnswers } from './BotAnswers';
import { BotAutopilot } from './BotAutopilot';
import { BotDelivery } from './BotDelivery';
import { foldOldTurns } from './botFold';
import { BotFind } from './BotFind';
import { BotGoals } from './BotGoals';
import type { BotHost, BotPart } from './BotHost';
import { BotLooks } from './BotLooks';
import { BotMeasures } from './BotMeasures';
import { BotMemory } from './BotMemory';
import { BotOut } from './BotOut';
import { BotPages } from './BotPages';
import { BotPermissions } from './BotPermissions';
import { FIRST_LOOK, FIRST_LOOK_FOR_PURPOSE, LONG_ENOUGH } from './botPrompts';
import { BotReader } from './BotReader';
import { BotSheet } from './BotSheet';
import { BotSteps } from './BotSteps';
import { BotStop } from './BotStop';
import type { BotToolResult } from './BotToolContract';
import { BotTools } from './BotTools';
import { BotTurns } from './BotTurns';
import { BotWatch } from './BotWatch';
import { BotWork } from './BotWork';
import { LeadReader } from './leadFacts';

const DAY_MS = 24 * 60 * 60_000;

/** The bots of this computer: the one entry for the host's operations, and the owner of all that works for them. */
export class BotService implements BotTurnPort {
  readonly turns: BotTurns;
  readonly watch: BotWatch;
  readonly goals: BotGoals;
  readonly answers: BotAnswers;
  readonly operations: Partial<BotOperations>;
  readonly looks: BotLooks;
  readonly agents: BotAgents;
  readonly delivery: BotDelivery;
  private readonly tools: BotTools;
  private readonly memory: BotMemory;
  private readonly work: BotWork;
  private readonly access: BotAccess;
  /** In the order in which they start. */
  private readonly parts: readonly BotPart[];
  private endWatch?: () => void;
  private folding?: NodeJS.Timeout;

  constructor(private readonly host: BotHost) {
    const reader = new LeadReader(host.stores);
    const pages = new BotPages(host.stores, () => host.now(), reader, (agent) => host.work.hasReviewer(agent));
    const agents = new BotAgents(host);
    this.agents = agents;
    const sheet = new BotSheet(host, pages, agents, new BotReader(host.work));
    this.memory = new BotMemory(host);
    const permissions = new BotPermissions(host, pages);
    this.looks = new BotLooks(host);
    const stops = new BotStop(host, permissions, this.looks);
    this.access = new BotAccess(host, permissions, stops);
    this.delivery = new BotDelivery(host, permissions, reader);
    const [delivery, work] = [this.delivery, new BotWork(host, this.memory)];
    this.work = work;
    this.goals = new BotGoals(host, new BotMeasures(host, this.looks), agents, work);
    const steps = new BotSteps(host, { APPROVE: (step) => this.access.approveOnce(step), PUSH: (step) => delivery.press(step) });
    this.answers = new BotAnswers(host, agents, work, this.goals, steps, this.looks);
    this.tools = new BotTools(host, { sheet, agents, answers: this.answers, memory: this.memory, permissions, delivery, looks: this.looks, goals: this.goals, work, stops, access: this.access });
    this.turns = new BotTurns(host, sheet, this.memory);
    const autopilot = new BotAutopilot(host, reader, work, agents, new BotOut(host, agents, work), delivery);
    this.watch = new BotWatch(host, this.turns, reader, autopilot, this.goals, permissions);
    this.parts = [
      permissions, stops, agents, this.memory, this.tools, work, this.answers, this.access, delivery, this.looks, this.goals, autopilot, this.watch, new BotFind(host)
    ];
    this.operations = Object.assign({
      listBots: () => pages.listBots(), getBot: async (input) => {
        const page = await pages.getBot(input);
        const browser = host.browser();
        return page && { ...page, ...('missing' in browser && browser.missing === 'SYSTEM' ? { noBrowser: true as const } : {}) };
      }, getBotLog: (input) => pages.getBotLog(input), listBotSaid: (input) => pages.listBotSaid(input),
      getBotLead: (input) => pages.getBotLead(input), listBotNotes: (input) => pages.listBotNotes(input), readBotUsage: (input) => pages.readBotUsage(input),
      beginBot: (input) => this.begin(input), createBot: (input) => this.create(input), updateBot: (input) => this.update(input), deleteBot: ({ botId }) => this.delete(botId)
    } satisfies Partial<BotOperations>, ...this.parts.map(({ operations }) => operations));
  }

  /** After the host recovered. The person's words that waited as the app closed go out now: an answer does nothing that they did not ask for. */
  async start(): Promise<void> {
    const { voice } = this.host;
    // On a computer without Git it cannot be made yet. The end of the setup makes it, and all else runs already.
    await this.ensureMain().catch((error: unknown) => this.host.log(`The main bot could not be made: ${String(error)}`));
    await this.fold();
    this.folding = setInterval(() => void this.fold().catch((error: unknown) => this.host.log(`Old turns were not folded: ${String(error)}`)), DAY_MS);
    this.folding.unref();
    this.endWatch = this.host.onEvent((event) => this.turns.watch(event));
    for (const part of this.parts) await part.start();
    voice.goOn();
  }

  /** The one bot that everybody has. */
  async ensureMain(): Promise<void> {
    const { stores, voice } = this.host;
    const made = await ensureMainBot(stores, () => voice.noProject());
    if (made) this.host.changed({ botId: made, what: 'WORK' });
  }

  async stop(): Promise<void> {
    clearInterval(this.folding);
    this.endWatch?.();
    for (const part of [...this.parts].reverse()) await part.stop();
  }

  words(input: Parameters<BotTurnPort['words']>[0]): ReturnType<BotTurnPort['words']> {
    return this.turns.words(input);
  }

  lend(input: Parameters<BotTurnPort['lend']>[0]): ReturnType<BotTurnPort['lend']> {
    return this.access.lend(input);
  }

  along(input: Parameters<BotTurnPort['along']>[0]): ReturnType<BotTurnPort['along']> {
    return this.turns.along(input);
  }

  async callTool(name: string, input: { runId: string; callId: string; arguments: unknown }): Promise<BotToolResult> {
    if (!await this.turns.mayCall(input.runId)) return { text: LONG_ENOUGH };
    const began = this.host.now().getTime();
    return this.tools.call(name, input).finally(() => { if (name === 'look_at_page') this.turns.waited(input.runId, this.host.now().getTime() - began); });
  }

  private async fold(): Promise<void> {
    for (const bot of await this.host.stores.bots.bots()) await foldOldTurns(this.host.stores, bot);
  }

  private async begin({ botId, repositoryIds, noteIds }: BeginBotRequest): Promise<void> {
    const { stores, work } = this.host;
    const known = await this.requireBot(botId);
    if (known.state === 'ON') return;
    const settings = await this.voice();
    await this.memory.take(noteIds);
    if (!(await stores.tasks.getChat(known.taskId))?.settings) await work.updateChat({ taskId: known.taskId, settings });
    const bot = await stores.bots.change(botId, (current) => ({ ...current, state: 'ON', ...(repositoryIds ? { repositoryIds } : {}) }));
    this.host.changed({ botId, what: 'WORK' });
    if (known.state !== 'NEW') return;
    await this.work.askAboutOpen(bot);
    await this.turns.wake(bot, [FIRST_LOOK], []);
  }

  /** Another bot, with a purpose of its own. It works from now on. */
  private async create({ openAtMost, every, ...given }: CreateBotRequest): Promise<{ botId: string }> {
    const { stores, voice, work } = this.host;
    const settings = await this.voice();
    const template = botTemplate(given.template);
    const reviews = (await stores.bots.list('rules', { state: 'ACTIVE' })).find(({ kind, botId, repositoryIds }) => kind === REVIEWS && !botId && !repositoryIds)?.use;
    const records = template && templateRecords(template, { ...(openAtMost === undefined ? {} : { openAtMost }), ...(every ? { every } : {}) }, {
      repositoryIds: given.repositoryIds ?? (await stores.tasks.snapshot()).repositories.filter((repository) => isWorkRepository(repository) && !repository.noProject && repository.status === 'AVAILABLE').map(({ id }) => id),
      standard: { agent: (await stores.settings.get()).defaultRuntimeId }, ...(reviews ? { reviews } : {}), now: this.host.now()
    });
    const bot = await addBot(stores, () => voice.noProject(), { main: false, state: 'ON', ...records?.bot, ...given }, records);
    await work.updateChat({ taskId: bot.taskId, settings });
    this.host.changed({ botId: bot.id, what: 'WORK' });
    await this.turns.wake(bot, [FIRST_LOOK_FOR_PURPOSE], []);
    return { botId: bot.id };
  }

  /** Its chat, goals and promises go with it. The tasks that it led go on as the person's own, and the notes stay. */
  private async delete(botId: string): Promise<void> {
    const { stores, voice } = this.host;
    const bot = (await stores.bots.bots()).find(({ id }) => id === botId);
    if (!bot) return;
    if (bot.main) throw new UserFacingError(`${bot.name} stays. You can turn it off.`);
    // One with a damaged record is off already, and can still go.
    if (!stores.bots.isDamaged(botId)) await this.update({ botId, state: 'OFF' });
    await voice.deleteTalk(bot.taskId, (deleteTalk) => stores.database.write(async () => {
      await stores.bots.remove(botId);
      await deleteTalk();
    }));
    this.host.changed({ botId, what: 'WORK' });
  }

  private async voice(): Promise<AgentExecutionSettings> {
    const settings = await this.host.voice.voice();
    if (!settings) throw new UserFacingError('Connect Claude or Codex to get started.');
    return settings;
  }

  private async update({ botId, repositoryIds, ...change }: UpdateBotRequest): Promise<void> {
    const { stores, work } = this.host;
    const before = await this.requireBot(botId);
    // First the records: from here on no right holds and no wake begins.
    const bot = await stores.database.write(async () => {
      if (change.state === 'OFF') await stores.bots.withdraw(botId, this.host.now().toISOString());
      return stores.bots.change(botId, (current) => {
        const { repositoryIds: kept, ...rest } = current;
        const projects = repositoryIds === undefined ? kept : repositoryIds ?? undefined;
        return { ...rest, ...change, ...(projects ? { repositoryIds: projects } : {}) };
      });
    });
    if (bot.name !== before.name) await stores.tasks.renameTask(bot.taskId, bot.name);
    if (bot.state === 'OFF' && before.state !== 'OFF') {
      await work.stopChat({ taskId: bot.taskId });
      for (const part of this.parts) await part.off(bot);
    }
    this.host.changed({ botId, what: 'WORK' });
  }

  private async requireBot(botId: string): Promise<Bot> {
    const bot = (await this.host.stores.bots.bots()).find(({ id }) => id === botId);
    if (!bot || this.host.stores.bots.isDamaged(botId)) throw new UserFacingError(bot ? 'Its record is damaged.' : 'This bot is gone.');
    return bot;
  }
}
