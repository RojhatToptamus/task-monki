import { randomUUID } from 'node:crypto';
import type { Bot, BotLead } from '../../shared/bot';
import { shortName } from '../../shared/botReferences';
import { isTurnUnderWay, type ChatReference } from '../../shared/chat';
import type { Task, TaskSnapshot } from '../../shared/contracts';
import type { BotOperations } from '../../shared/host/operations';
import { UserFacingError } from '../../shared/userFacingError';
import { BotPart, type BotHost } from './BotHost';
import type { BotMemory } from './BotMemory';
import { oneLine, reasonOf } from './botPrompts';
import { isOpenTask, isProject } from './BotSheet';
import { madeFrom } from './madeFrom';

/** So long a tool waits to say what became of a message. The chat goes on with it in any case. */
const LOOK_MS = 2_000;
const LOOK_EVERY_MS = 50;
/** More tasks than this nobody hands over with one press. */
const MOST_OPEN = 100;
const NUMBERS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const looksAfter = ({ repositoryIds }: Bot, { kind, botId, repositoryId }: Task) => kind === 'NORMAL' && !botId && (repositoryIds?.includes(repositoryId) ?? true);

/** What a bot sends to its tasks, and who leads them: for its tools, for an answer of the person, and for the app itself. */
export class BotWork extends BotPart {
  override readonly operations: Partial<BotOperations> = {
    leadTask: (input) => this.lead(input)
  };

  constructor(host: BotHost, private readonly memory: BotMemory) {
    super(host);
  }

  /** A task that was made as the app closed, before its first message, gets that now. One that waits for another task gets it from the app once that is done. */
  override async start(): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const known = new Set((await tasks.snapshot()).chatMessages.map(({ id }) => id));
    for (const lead of await bots.list('leads', { state: 'LEADS' })) {
      if (lead.startMessageId === lead.taskId || lead.afterTaskId || known.has(lead.startMessageId)) continue;
      const begun = await this.begin(lead.startMessageId);
      if (begun !== 'SENT') this.host.log(`The first message of task ${lead.taskId} did not go out: ${begun.why}`);
    }
  }

  /** Sends the first message of a task under the id that its lead reserved, so nothing goes out twice. */
  async begin(startMessageId: string, about?: { chatId: string; title: string }): Promise<'SENT' | { why: string }> {
    const { bots } = this.host.stores;
    const lead = (await bots.list('leads')).find((candidate) => candidate.startMessageId === startMessageId);
    const bot = lead && (await bots.bots()).find(({ id }) => id === lead.botId);
    if (!bot || lead.state !== 'LEADS' || lead.afterTaskId) return 'SENT';
    try {
      await this.first(bot, lead, about);
      return 'SENT';
    } catch (error) {
      return { why: reasonOf(error) };
    }
  }

  /** The first message of a task, which waits for nothing or not any more. */
  first(bot: Bot, lead: BotLead, about?: { chatId: string; title: string }): Promise<void> {
    return this.send(bot, lead, { id: lead.startMessageId, text: lead.brief, asked: lead.asked ?? [], ...(about ? { references: [{ kind: 'CHAT', ...about }] } : {}) });
  }

  /** One more message to the agent of a task. `told`: how many of them the change did not move for. */
  async write(bot: Bot, lead: BotLead, { told, ...message }: { id: string; text: string; asked: string[]; files?: string[]; told: number }): Promise<void> {
    await this.send(bot, lead, message);
    await this.host.stores.bots.changeLead(lead.taskId, (current) => ({ ...current, told }));
  }

  /** What the app or the bot says to the agent of a task, with what the person wants as it counts now. */
  async send(bot: Bot, { taskId }: BotLead, { id, text, says, asked = [], files, references }: { id: string; text: string; says?: string; asked?: string[]; files?: string[]; references?: ChatReference[] }): Promise<void> {
    const task = await this.host.stores.tasks.getTask(taskId);
    const notes = await this.memory.countIn(task?.repositoryId);
    await this.host.work.sendChatMessage({
      taskId, id, text, ...(references ? { references } : {}), ...(files?.length ? { attachmentDraftId: await this.host.work.copyFiles(files) } : {})
    }, { fromBot: { botId: bot.id, name: bot.name, noteIds: notes.all.map((note) => note.id), ...(says ? { says } : {}), ...(asked.length ? { asked } : {}) } });
    this.host.changed({ botId: bot.id, what: 'WORK' });
  }

  /** What became of a message: whether its agent has it, gets it, or did not. */
  async whatBecameOf(taskId: string, id: string): Promise<string> {
    const { tasks } = this.host.stores;
    for (const until = Date.now() + LOOK_MS; ;) {
      const message = (await tasks.listChatMessages(taskId)).find((candidate) => candidate.id === id);
      if (!message) return 'The person took this message back.';
      if (message.state === 'NOT_SENT') return `Not sent: ${message.detail ?? 'the app gave no reason'}.`;
      if (message.state === 'NOT_KNOWN') return 'It is not known whether its agent got this. Read the task before you write again.';
      if (message.joined) return 'Sent. The agent sees it at its next step.';
      if (message.runId) return 'Sent. The agent starts on it now.';
      if (message.held) return 'It waits, because this task is held. Read the task to see why.';
      if (Date.now() > until) {
        const works = (await tasks.snapshot()).runs.some((run) => run.chatId === taskId && isTurnUnderWay(run.status));
        return works ? 'Sent. The agent gets it with its next turn.' : 'It waits for its place and goes out by itself.';
      }
      await new Promise((resolve) => { setTimeout(resolve, LOOK_EVERY_MS); });
    }
  }

  /** How many messages of the bot the files did not move for: those after the last turn that changed one. */
  toldSinceChange(all: TaskSnapshot, { taskId, botId, startMessageId }: Pick<BotLead, 'taskId' | 'botId' | 'startMessageId'>): number {
    const changed = [
      ...all.runs.filter((run) => run.chatId === taskId && (run.changes?.files ?? 0) > 0).map((run) => run.endedAt ?? run.startedAt),
      // Another agent begins with a count of its own.
      ...all.chatMessages.filter((message) => message.chatId === taskId && message.fromBot?.begins).map(({ createdAt }) => createdAt)
    ].sort().at(-1) ?? '';
    return all.chatMessages.filter((message) => message.chatId === taskId && message.fromBot?.botId === botId && message.id !== startMessageId && message.createdAt > changed).length;
  }

  /** Gives a task to a bot, or takes it back to the person where none is named. */
  private async lead({ taskId, botId }: { taskId: string; botId?: string }): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const task = (await tasks.snapshot()).tasks.find(({ id }) => id === taskId);
    if (!task) throw new UserFacingError('This task is gone.');
    if (!botId) {
      const old = await bots.get('leads', taskId);
      if (old?.state === 'LEADS') await this.handBack(old);
      return;
    }
    const bot = (await bots.bots()).find(({ id }) => id === botId);
    if (bot?.state !== 'ON') throw new UserFacingError(`${bot?.name ?? 'This bot'} is off.`);
    if (!looksAfter(bot, task)) throw new UserFacingError(`${bot.name} doesn't look after this project.`);
    if (!await this.take(bot, task)) return;
    this.host.changed({ botId, what: 'WORK' });
    await this.tell(bot, randomUUID(), [task], (names) => `The person gave you ${names}. Read what happened in it, then go on with it.`);
  }

  /** Keeps that the bot leads a task from now on. Nothing else about the task changes. `false`: it led it already. */
  private async take(bot: Bot, task: Task): Promise<boolean> {
    const { bots } = this.host.stores;
    const old = await bots.get('leads', task.id);
    if (old?.state === 'LEADS' && old.botId === bot.id) return false;
    if (old?.state === 'LEADS') await this.handBack(old);
    const at = this.now();
    const { runtimeId, model, modelProvider, reasoningEffort } = task.agentSettings;
    await bots.save('leads', {
      taskId: task.id, botId: bot.id, state: 'LEADS', brief: old?.brief ?? (task.prompt.slice(0, 12_000).trim() || task.title), noteIds: [], kind: old?.kind ?? 'Everything else',
      // The person set it up, so its agent is their choice.
      use: old?.use ?? { agent: runtimeId ?? task.runtimeId, ...(model ? { model } : {}), ...(modelProvider ? { modelProvider } : {}), ...(reasoningEffort ? { effort: reasoningEffort } : {}), access: 'ASK', by: 'PERSON', why: 'You chose it', since: at },
      // Its first message is the person's own, so none is reserved.
      before: old?.before ?? [], startMessageId: old?.startMessageId ?? task.id, ...(old?.asked ? { asked: old.asked } : {}), ...(old?.strangers ? { strangers: old.strangers } : {}), told: 0, repairs: 0, looks: old?.looks ?? [], createdAt: at, updatedAt: at
    });
    return true;
  }

  private async tell(bot: Bot, id: string, tasks: readonly Task[], notice: (names: string) => string): Promise<void> {
    const names: string[] = [];
    for (const task of tasks) names.push(`[[task:${shortName(await this.host.stores.bots.shortId(bot.id, 't', task.id))}]] "${oneLine(task.title, 100)}"`);
    await this.host.work.sendChatMessage({ taskId: bot.taskId, id, text: 'A task was given to the bot' }, { wake: { notices: [notice(names.join(', '))], taskIds: tasks.map((task) => task.id) } });
  }

  /** As the person gets started: whether the bot looks after what is open already. The app asks this itself, so no turn is spent on it. */
  async askAboutOpen(bot: Bot): Promise<void> {
    const { bots } = this.host.stores;
    const open = await this.open(bot);
    if (!open.length) return;
    const [count, at] = [open.length, this.now()];
    const many = NUMBERS[count] ?? String(count);
    await bots.save('questions', {
      id: madeFrom(bot.id, 'open tasks'), botId: bot.id, waits: [], kind: 'QUESTION', words: count === 1 ? 'Should I look after the task that is open?' : `Should I look after the ${many} that are open?`,
      answers: count === 1 ? ['Yes', 'Leave it'] : [count === 2 ? 'Yes, both' : `Yes, all ${many}`, 'Leave them'], ...(count === 1 ? { lines: oneLine(open[0]!.title, 200) } : {}),
      about: { openTaskIds: open.map(({ id }) => id) }, state: 'OPEN', createdAt: at, updatedAt: at
    });
    this.host.changed({ botId: bot.id, what: 'QUESTION' });
  }

  /** Those of the open tasks that the person gave. One that is over meanwhile, or somebody's already, stays as it is. */
  async lookAfter(bot: Bot, taskIds: readonly string[], message: string): Promise<void> {
    const open = (await this.open(bot)).filter(({ id }) => taskIds.includes(id));
    for (const task of open) await this.take(bot, task);
    this.host.changed({ botId: bot.id, what: 'WORK' });
    // After a press that broke off, these may be led already, and the bot was not told yet.
    const { bots, tasks } = this.host.stores;
    const all = (await tasks.snapshot()).tasks.filter(({ id }) => taskIds.includes(id));
    const led: Task[] = [];
    for (const task of all) {
      const lead = await bots.get('leads', task.id);
      if (lead?.state === 'LEADS' && lead.botId === bot.id) led.push(task);
    }
    if (led.length) await this.tell(bot, message, led, (names) => `The person asked you to look after what was open already: ${names}. Start nothing in them now, and change no agent. Read what happened in each, and say for each in one line what you would do next.`);
  }

  /** The open tasks of its projects that no bot leads, the newest first. */
  private async open(bot: Bot): Promise<Task[]> {
    const { bots, tasks } = this.host.stores;
    const led = new Set((await bots.list('leads', { state: 'LEADS' })).map(({ taskId }) => taskId));
    const all = await tasks.snapshot();
    const here = new Set(all.repositories.filter(isProject).map(({ id }) => id));
    return all.tasks.filter((task) => isOpenTask(task) && here.has(task.repositoryId) && looksAfter(bot, task) && !led.has(task.id)).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, MOST_OPEN);
  }

  /** The person has it now. What the bot wrote and no agent read yet goes, and so do its questions about it. The running turn is the person's to stop. */
  private async handBack(lead: BotLead): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const at = this.now();
    // What a right lent to the running turn is taken back by who lent it (`BotAccess`).
    await this.host.stores.bots.changeLead(lead.taskId, ({ deliver: _deliver, allowed: _allowed, ...rest }) => ({ ...rest, state: 'HANDED_BACK' }));
    for (const question of await bots.list('questions', { bot_id: lead.botId, task_id: lead.taskId, state: 'OPEN' })) await bots.save('questions', { ...question, state: 'WITHDRAWN', updatedAt: at });
    for (const message of await tasks.listChatMessages(lead.taskId)) {
      if (message.fromBot && message.state === 'WAITING' && !message.runId) await this.host.work.takeBack({ taskId: lead.taskId, id: message.id });
    }
    this.host.changed({ botId: lead.botId, what: 'WORK' });
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}
