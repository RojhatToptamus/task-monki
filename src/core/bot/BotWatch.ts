import { randomUUID } from 'node:crypto';
import type { Bot, BotLead, BotNews, BotPermission, BotQuestion, BotWake } from '../../shared/bot';
import { isDocument } from '../../shared/botGate';
import { backSince, wasAway, withSign } from '../../shared/botAlive';
import { personWorks } from '../../shared/botLead';
import { mayWake, noticesBetween, pastWakes, type LeadNotice, type PastWake } from '../../shared/botNotices';
import { isTurnUnderWay } from '../../shared/chat';
import { comingTime } from '../../shared/comingTime';
import type { AppUpdateEvent, TaskSnapshot } from '../../shared/contracts';
import type { BotOperations } from '../../shared/host/operations';
import { turnFailure } from '../../shared/turnFailure';
import { runReplyText } from '../agent/runReply';
import { agentNameOf } from '../chat/chatPrompts';
import { Beside } from './Beside';
import type { BotAutopilot } from './BotAutopilot';
import { UserFacingError } from '../../shared/userFacingError';
import type { BotGoals } from './BotGoals';
import { BotPart, type BotHost } from './BotHost';
import { workWhile } from './permissionWork';
import { oneLine, when } from './botPrompts';
import { BotReader } from './BotReader';
import type { BotPermissions } from './BotPermissions';
import type { BotTurns } from './BotTurns';
import { runFacts, type LeadReader, type LedTask } from './leadFacts';
import { aboutTask, noticeLine, tookOver, type NewsContext } from './noticeWords';
import { ShortNames } from './ShortNames';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Finished work is cleaned up once in this time. */
const DAY = 24 * 60 * MINUTE;
/** Events of a second are looked at together. */
const SOON_MS = SECOND;
/** How often the clock looks, for what no event tells: a promise that is due, an agent that gives no sign. */
const CLOCK_MS = 20 * SECOND;
/** News wait so long for others, so that they come as one. */
const GATHER_MS = 20 * SECOND;
const BETWEEN_WAKES_MS = MINUTE;
/** The answers to one question wait so long for the last of them. */
const ANSWERS_MS = 15 * MINUTE;
/** Above this percentage of a limit only an agent's question opens a turn. */
const NEARLY_USED = 95;

const TELLS: ReadonlySet<AppUpdateEvent['type']> = new Set([
  'run.terminal', 'run.state.updated', 'interaction.updated', 'git.updated', 'github.updated', 'chat.updated', 'task.updated', 'task.deleted', 'finding.updated'
]);

/** What a bot was not told yet, with the facts that it is told of. */
interface Pending {
  tasks: Array<{ led: LedTask; notices: LeadNotice[] }>;
  due: Awaited<ReturnType<BotGoals['due']>>;
  news: BotNews[];
}

/**
 * Compares what is with what each bot was told last, and wakes it for what is worth a look. It keeps no list of what
 * happened: the records say it again as often as it is asked, so the end of the app loses nothing, and what the bot was
 * told is stored with the wake that told it, so nothing is told twice.
 *
 * One look at a time, in this order: rights that ended, then what code settles for each task by itself, then one wake
 * for all the rest. The person's words and presses do not come through here and wait for none of it.
 */
export class BotWatch extends BotPart {
  override readonly operations: Partial<BotOperations> = { goOnNow: ({ botId }) => this.goOnNow(botId), continueStopped: (input) => this.continueStopped(input) };
  private readonly beside: Beside;
  private readonly files: BotReader;
  private readonly followed = new Set<string>();
  /** Since when a bot has news. */
  private readonly gathering = new Map<string, number>();
  /** Wakes that did not become a turn. */
  private readonly stillborn = new Map<string, PastWake[]>();
  private readonly passes = new Set<string>();
  private cleanedAt = 0;
  private stopListening?: () => void;
  private timer?: NodeJS.Timeout;
  private timerAt = Infinity;
  private looking?: Promise<void>;
  private again = false;
  private stopped = true;

  constructor(host: BotHost, private readonly turns: BotTurns, private readonly reader: LeadReader, private readonly autopilot: BotAutopilot, private readonly goals: BotGoals, private readonly permissions: BotPermissions) {
    super(host);
    this.files = new BotReader(host.work);
    this.beside = new Beside({ now: () => host.now(), ended: () => this.soon(0), log: (line) => host.log(`A bot's step did not work. ${line}`) });
  }

  override async start(): Promise<void> {
    this.stopped = false;
    this.stopListening = this.host.onEvent((event) => {
      const ofBot = event.type === 'bot.updated' && (event.payload as { what?: string }).what !== 'PRESENCE';
      if (ofBot || (TELLS.has(event.type) && event.scope.kind === 'TASK' && this.followed.has(event.scope.taskId))) this.soon(SOON_MS);
    });
    await this.tellOfAbsence();
    this.soon(0);
  }

  override async stop(): Promise<void> {
    this.stopped = true;
    this.stopListening?.();
    clearTimeout(this.timer);
    await this.looking;
    await this.beside.settled();
  }

  override async off(bot: Bot): Promise<void> {
    this.gathering.delete(bot.id);
    this.passes.delete(bot.id);
    await this.host.stores.bots.change(bot.id, ({ wake: _wake, news: _news, breakUntil: _break, ...rest }) => rest);
  }

  /** Looks at everything once. A look that is asked for during another one comes after it. */
  look(): Promise<void> {
    this.again = true;
    return this.looking ??= (async () => {
      while (this.again && !this.stopped) {
        this.again = false;
        await this.lookOnce().catch((error: unknown) => this.failed('The bots\' tasks were not looked at', error));
      }
    })().finally(() => { this.looking = undefined; });
  }

  /** Resolves once a look finds no step to do. */
  async settled(): Promise<void> {
    for (let before = -1; before !== this.beside.done;) {
      await this.beside.settled();
      before = this.beside.done;
      await this.look();
      await this.beside.settled();
    }
  }

  /** One timer for all: the next event, the end of a wait, or the clock, whichever comes first. It keeps no process alive. */
  private soon(ms: number): void {
    const at = performance.now() + ms;
    if (this.stopped || at >= this.timerAt) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timerAt = Infinity;
      void this.look();
    }, ms);
    this.timer.unref();
  }

  private async lookOnce(): Promise<void> {
    const bots = (await this.host.stores.bots.bots()).filter(({ state }) => state === 'ON');
    this.followed.clear();
    // Without a bot at work there is no clock. Turning one on tells it.
    if (!bots.length) return;
    this.soon(CLOCK_MS);
    const all = await this.host.stores.tasks.snapshot();
    const cleans = this.host.now().getTime() - this.cleanedAt >= DAY;
    if (cleans) this.cleanedAt = this.host.now().getTime();
    for (const bot of bots) {
      this.followed.add(bot.taskId);
      // One bot whose look fails keeps no other from its own.
      await this.lookAt(bot, all).catch((error: unknown) => this.failed(`The tasks of ${bot.id} were not looked at`, error));
      if (cleans) this.beside.start(`what ${bot.id} finished`, () => this.autopilot.cleanUp(bot, all));
    }
  }

  private async lookAt(known: Bot, all: TaskSnapshot): Promise<void> {
    const { bots } = this.host.stores;
    let bot = await this.settleWake(known, all);
    const given = await this.permissions.given(bot.id);
    const [leads, questions] = [await bots.list('leads', { bot_id: bot.id, state: 'LEADS' }), await bots.list('questions', { bot_id: bot.id, state: 'OPEN' })];
    const pending: Pending = { tasks: [], due: await this.goals.due(bot, all, this.beside), news: [] };
    let [works, waits] = [all.runs.some(({ chatId, status }) => chatId === bot.taskId && isTurnUnderWay(status)), false];
    for (const lead of leads) {
      this.followed.add(lead.taskId);
      if (this.beside.has(lead.taskId)) continue;
      const asks = questions.some(({ taskId, kind }) => taskId === lead.taskId && kind === 'QUESTION');
      const led = await this.reader.read(all, lead, bot, { ...(given ? { permission: given } : {}), asks, now: this.now() });
      if (!led) continue;
      // It asks whether to go on, and the task went on without the answer.
      for (const card of questions) if (card.taskId === lead.taskId && card.about?.crashed && card.about.crashed !== led.facts.crashed?.runId) await this.withdraw(card);
      if (led.stage === 'MERGED' || led.stage === 'DONE') {
        await this.end(led, all);
        continue;
      }
      works ||= (led.facts.run !== undefined && isTurnUnderWay(led.facts.run.status)) || led.facts.review?.status === 'RUNNING';
      waits ||= led.records.messages.some(({ state, held }) => state === 'WAITING' && !held);
      // One that waits for the person's answer rests with a reason.
      await this.noteReady(led);
      const notices = (await this.follow(led, all)).filter(({ kind }) => !(kind === 'IDLE' && asks));
      if (notices.length) pending.tasks.push({ led, notices });
    }
    if (works || given) await this.sayAlive(bot);
    // Who waited for a place that went to somebody else looks again.
    if (waits) this.host.voice.goOn();
    bot = (await bots.bots()).find(({ id }) => id === bot.id) ?? bot;
    pending.news = this.ripe(bot, leads, all);
    if (bot.state === 'ON') await this.tell(bot, pending, all, given);
  }

  private async withdraw(question: BotQuestion): Promise<void> {
    await this.host.stores.bots.save('questions', { ...question, state: 'WITHDRAWN', updatedAt: this.now() });
    this.host.changed({ botId: question.botId, what: 'QUESTION' });
  }

  /** From when a change could be merged. Its card stands at that place of the chat. */
  private async noteReady({ lead, facts: { change }, stage }: LedTask): Promise<void> {
    if (stage !== 'CAN_MERGE' || !change || lead.ready?.change === change) return;
    await this.host.stores.bots.changeLead(lead.taskId, (current) => ({ ...current, ready: { change, at: this.now() } }));
    this.host.changed({ botId: lead.botId, what: 'WORK' });
  }

  /** What code does for one task, and what is left for the bot. A task that code works on has no news until that is done. */
  private async follow(led: LedTask, all: TaskSnapshot): Promise<LeadNotice[]> {
    const { lead, facts } = led;
    if (this.autopilot.readDue(led, all)) this.beside.start(`pull request of ${lead.taskId}`, () => this.autopilot.read(led));
    if (personWorks(facts, this.now())) {
      const pressed = await this.autopilot.next(led, all);
      if (pressed) this.beside.start(lead.taskId, pressed);
      return [];
    }
    const tidied = this.autopilot.tidied(led);
    if (tidied.resumed !== lead.resumed || tidied.cause !== lead.cause) await this.host.stores.bots.changeLead(lead.taskId, ({ resumed, cause, ...current }) => ({
      ...current, ...(tidied.resumed && resumed ? { resumed } : {}), ...(tidied.cause && cause ? { cause } : {})
    }));
    const step = await this.autopilot.next({ ...led, lead: tidied }, all);
    // What fails again and again is for the bot, as if there were no such step.
    if (step) this.beside.start(lead.taskId, step);
    const waits = !this.beside.gaveUp(lead.taskId);
    // The end of a turn is news once the app read what it left.
    if (waits && (step || facts.run?.unread)) return [];
    return noticesBetween(lead.seen, facts, tidied, led.reviewNeed);
  }

  /**
   * A wake counts as told once the turn that read it ended well. A turn that failed, a message that went nowhere and an
   * app that closed leave the records as they were, so the same news come again.
   */
  private async settleWake(bot: Bot, all: TaskSnapshot): Promise<Bot> {
    const { wake } = bot;
    if (!wake) return bot;
    const { bots, database } = this.host.stores;
    const message = all.chatMessages.find(({ id }) => id === wake.messageId);
    const run = message?.runId ? all.runs.find(({ id }) => id === message.runId) : undefined;
    if (run && isTurnUnderWay(run.status)) {
      // Nobody sees this turn, so nobody else ends one whose agent is gone. The news come again with the next.
      const [{ stuck }] = runFacts(run, all.agentItems.filter(({ runId }) => runId === run.id), false, this.now(), backSince(bot, this.now()));
      if (stuck === 'SILENT') this.beside.start(`wake ${wake.messageId}`, () => this.host.voice.endTurn(run.id));
      return bot;
    }
    if (!run && message && ['WAITING', 'HANDED_OVER'].includes(message.state)) return bot;
    const told = run?.status === 'COMPLETED';
    // The person's word holds until a wake came through.
    if (told) this.passes.delete(bot.id);
    if (!run) this.stillborn.set(bot.id, [...(this.stillborn.get(bot.id) ?? []).slice(-5), { at: wake.at, ended: 'FAILED', taskIds: wake.leads.map(({ taskId }) => taskId) }]);
    return database.write(async () => {
      if (told) {
        for (const { taskId, facts } of wake.leads) await bots.changeLead(taskId, (lead) => ({ ...lead, seen: facts }));
        await this.goals.told(wake);
      } else await this.goals.notTold(wake);
      const held = new Set(told ? wake.news.map((news) => JSON.stringify(news)) : []);
      return bots.change(bot.id, ({ wake: _wake, news = [], ...rest }) => {
        const left = news.filter((entry) => !held.has(JSON.stringify(entry)));
        return { ...rest, ...(left.length ? { news: left } : {}) };
      });
    });
  }

  /** The task is over: the lead ends, and what waited for it starts with the next look. The person is not told what they did themself. */
  private async end(led: LedTask, all: TaskSnapshot): Promise<void> {
    const { bots, database } = this.host.stores;
    const { lead, facts, records, bot, stage } = led;
    const [task, merged] = [records.task!, stage === 'MERGED' ? facts.pull?.merged : undefined];
    const tells = task.kind === 'TALK' ? facts.answered === true : merged !== undefined && merged.by !== 'PERSON' && Boolean(lead.asked?.length);
    const at = this.now();
    await database.write(async () => {
      const { deliver: _deliver, borrowed: _borrowed, ...rest } = lead;
      await bots.save('leads', { ...rest, state: 'ENDED', seen: facts, updatedAt: at });
      for (const question of await bots.list('questions', { bot_id: bot.id, task_id: task.id, state: 'OPEN' })) await bots.save('questions', { ...question, state: 'WITHDRAWN', updatedAt: at });
      await bots.log({
        botId: bot.id, taskId: task.id, repositoryId: task.repositoryId, at, kind: merged ? 'MERGED' : 'ENDED', words: oneLine(task.title, 200), ...(merged?.by === 'PERSON' ? { own: true as const } : {}),
        note: merged ? `${mergeWords(led, all)}${await this.byRight(led, all)}` : facts.answered ? 'Answered' : facts.phase === 'ARCHIVED' ? 'Archived' : 'Marked as done'
      });
      if (tells) await bots.change(bot.id, (current) => ({ ...current, news: [...current.news ?? [], { kind: 'ENDED', taskId: task.id, at }] }));
    });
    // Its bot told the person what they have to know, so its chat stands among the others as one that they read.
    await this.host.work.updateChat({ taskId: task.id, read: true });
    this.host.changed({ botId: bot.id, what: 'WORK' });
    this.again = true;
  }

  /** For a merge of the app, the right of the person that it stood on. Merging has none without an end. */
  private async byRight({ bot, lead, facts }: LedTask, all: TaskSnapshot): Promise<string> {
    if (facts.pull?.merged?.by !== 'APP') return '';
    const asked = all.events.filter(({ taskId, type }) => taskId === lead.taskId && type === 'PR_MERGE_REQUESTED').map(({ receivedAt }) => receivedAt).sort().at(-1);
    const under = (await this.host.stores.bots.list('permissions', { bot_id: bot.id })).find(({ givenAt, endedAt, endsAt }) => asked && givenAt && givenAt <= asked && asked <= (endedAt ?? endsAt!));
    return under ? `. You allowed it until ${comingTime(under.endsAt!, this.host.now().getTime())}` : '';
  }

  /** News that can go out. The answers of several agents to one question come together, unless one takes too long. */
  private ripe(bot: Bot, leads: readonly BotLead[], all: TaskSnapshot): BotNews[] {
    const now = Date.parse(this.now());
    return (bot.news ?? []).filter((news) => {
      const chat = news.kind === 'ENDED' && all.tasks.find(({ id, kind }) => id === news.taskId && kind === 'TALK');
      if (!chat) return true;
      const others = leads.filter(({ taskId, brief }) => taskId !== chat.id && brief === chat.prompt && all.tasks.some(({ id, kind }) => id === taskId && kind === 'TALK'));
      const first = Math.min(...bot.news!.filter((other) => other.kind === 'ENDED' && all.tasks.find(({ id }) => id === other.taskId)?.prompt === chat.prompt).map((other) => Date.parse((other as { at: string }).at)));
      return !others.length || now - first >= ANSWERS_MS;
    });
  }

  /** Wakes the bot with all of its news, where it may and nothing speaks for waiting. */
  private async tell(bot: Bot, pending: Pending, all: TaskSnapshot, permission: BotPermission | undefined): Promise<void> {
    const { tasks, due, news } = pending;
    if (!tasks.length && !due.length && !news.length) {
      this.gathering.delete(bot.id);
      await this.rest(bot, undefined);
      return;
    }
    const now = this.host.now().getTime();
    const since = this.gathering.get(bot.id) ?? now;
    this.gathering.set(bot.id, since);
    // One at a time, after every word of the person and their answer.
    if (bot.wake || all.chatMessages.some(({ chatId, state, held }) => chatId === bot.taskId && state === 'WAITING' && !held) ||
      all.runs.some(({ chatId, status }) => chatId === bot.taskId && isTurnUnderWay(status))) return;
    const past = pastWakes(all, bot);
    const rests = this.restsUntil(bot, all);
    if (rests && rests > now) return;
    if (!tasks.some(({ notices }) => notices.some(({ kind }) => kind === 'QUESTION'))) {
      const last = Math.max(0, ...past.map(({ at }) => Date.parse(at)));
      const wait = Math.max(since + GATHER_MS, last + BETWEEN_WAKES_MS) - now;
      if (wait > 0) return this.soon(wait);
      if ((await this.host.voice.used(bot.taskId).catch(() => undefined) ?? 0) >= NEARLY_USED) return;
    }
    const taskIds = [...new Set([...tasks.map(({ led }) => led.lead.taskId), ...news.flatMap((entry) => (entry.kind === 'ENDED' ? [entry.taskId] : []))])];
    const may = mayWake([...past, ...this.stillborn.get(bot.id) ?? []], due.length || news.some(({ kind }) => kind !== 'ENDED') ? [] : taskIds, permission !== undefined, this.now());
    if (may !== 'NOW' && (may.why === 'FAILED' || !this.passes.has(bot.id))) {
      await this.rest(bot, may.why === 'CAP' ? may.notBefore : undefined);
      return;
    }
    this.gathering.delete(bot.id);
    await this.wake(bot, pending, taskIds, all);
  }

  /** The record of the wake comes first: a message without it could not say later what it told. */
  private async wake(bot: Bot, { tasks, due, news }: Pending, taskIds: string[], all: TaskSnapshot): Promise<void> {
    const { bots, database } = this.host.stores;
    const context: NewsContext = {
      all, names: await ShortNames.of(bots, bot.id), time: { now: this.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      readLines: (folder, file) => this.files.read({ kind: 'WORKTREE', folder }, file).catch(() => undefined),
      reply: (run) => runReplyText(run, (id) => this.host.stores.agentRuntime.readArtifact(id))
    };
    const lines: string[] = [];
    const before = pastWakes(all, bot).map(({ at }) => at).sort().at(-1);
    for (const { led, notices } of tasks) {
      for (const notice of notices) lines.push(await noticeLine(notice, led, context));
      const took = tookOver(led.lead, before);
      if (took) lines[lines.length - 1] += ` ${took}`;
    }
    lines.push(...await this.newsLines(bot, news, context));
    for (const entry of due) lines.push(await entry.line(context.names));
    const wake: BotWake = {
      messageId: randomUUID(), at: this.now(), leads: tasks.map(({ led }) => ({ taskId: led.lead.taskId, facts: led.facts })),
      promises: due.flatMap((entry) => (entry.kind === 'PROMISE' ? [{ id: entry.id, readAt: entry.readAt }] : [])), goals: due.flatMap((entry) => (entry.kind === 'GOAL' ? [entry.id] : [])), news
    };
    await database.write(async () => {
      await bots.change(bot.id, ({ breakUntil: _break, ...current }) => ({ ...current, wake }));
      await this.goals.telling(wake);
    });
    if (bot.breakUntil) this.host.changed({ botId: bot.id, what: 'PRESENCE' });
    await this.turns.wake(bot, lines, taskIds, wake.messageId);
  }

  /** Says until when the bot has no wake left, or that this is over. */
  private async rest(bot: Bot, until: string | undefined): Promise<void> {
    if (bot.breakUntil === until) return;
    await this.host.stores.bots.change(bot.id, ({ breakUntil: _before, ...current }) => ({ ...current, ...(until ? { breakUntil: until } : {}) }));
    this.host.changed({ botId: bot.id, what: 'PRESENCE' });
  }

  private async newsLines(bot: Bot, news: readonly BotNews[], context: NewsContext): Promise<string[]> {
    const { all, time } = context;
    const { bots } = this.host.stores;
    const lines: string[] = [];
    const answers = new Map<string, string[]>();
    for (const entry of news) {
      if (entry.kind === 'CLOSED') {
        const titles = entry.taskIds.flatMap((id) => all.tasks.find((task) => task.id === id)?.title ?? []).map((title) => `"${oneLine(title, 100)}"`);
        lines.push(`Task Monki was closed from ${when(entry.from, time)} to ${when(entry.to, time)}. Cut off: ${titles.join(', ')}.`);
      } else if (entry.kind === 'PERMISSION') {
        const permission = await bots.get('permissions', entry.id);
        const { merged, pushed } = permission ? await workWhile(bots, permission) : { merged: 0, pushed: 0 };
        const why = { SLEPT: ', because the computer slept from then on', APP_CLOSED: ', because Task Monki was closed from then on' }[permission?.endedBecause as string] ?? '';
        lines.push(`The permission ended at ${when(permission?.endedAt ?? time.now, time)}${why}. Under it: ${merged} merged, ${pushed} pushed.${why ? ' The person reads this in the chat already.' : ''}`);
      } else {
        const task = all.tasks.find(({ id }) => id === entry.taskId);
        const run = all.runs.filter(({ chatId }) => chatId === entry.taskId).reduce<(typeof all.runs)[number] | undefined>((last, one) => (!last || one.startedAt >= last.startedAt ? one : last), undefined);
        if (task?.kind === 'TALK') {
          const { model } = run?.requestedSettings ?? {};
          answers.set(task.prompt, [...answers.get(task.prompt) ?? [], `${[agentNameOf(run?.runtimeId ?? task.runtimeId), model].filter(Boolean).join(' ')}, quoted: "${oneLine(run ? await context.reply(run) : '', 4_000)}"`]);
        } else {
          const lead = await bots.get('leads', entry.taskId);
          const merged = lead?.seen?.pull?.merged;
          lines.push(`${await aboutTask(entry.taskId, context)}merged at ${when(merged?.at ?? entry.at, time)}${merged?.by === 'APP' ? ' by the app' : merged?.name ? ` by ${oneLine(merged.name, 80)}` : ''}.`);
        }
      }
    }
    for (const [question, parts] of answers) lines.push([`the answers to "${oneLine(question, 200)}":`, ...parts].join('\n'));
    return lines;
  }

  /** Until when the bot's own agent is at its limit. Without an agent that can speak, a wake would only fail. */
  private restsUntil({ taskId }: Bot, { chats, runs }: TaskSnapshot): number | undefined {
    const pause = chats.find(({ id }) => id === taskId)?.pause;
    if (pause?.cause === 'SIGNED_OUT') return Infinity;
    const last = runs.filter(({ chatId }) => chatId === taskId).reduce<(typeof runs)[number] | undefined>((newest, run) => (!newest || run.startedAt >= newest.startedAt ? run : newest), undefined);
    const until = pause?.cause === 'LIMIT' ? pause.until : last && turnFailure(last)?.until;
    return until ? Date.parse(until) : undefined;
  }

  /** The person's way back from a stop. Rights that ended with it do not come back. */
  private async continueStopped({ botId, taskIds }: { botId: string; taskIds?: string[] }): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const bot = (await bots.bots()).find(({ id }) => id === botId);
    if (bot?.state !== 'ON') throw new UserFacingError(`${bot?.name ?? 'This bot'} is off.`);
    const all = await tasks.snapshot();
    for (const lead of await bots.list('leads', { bot_id: botId, state: 'LEADS' })) {
      if (taskIds && !taskIds.includes(lead.taskId)) continue;
      const led = await this.reader.read(all, lead, bot, { asks: false, now: this.now() });
      if (led?.stage === 'STOPPED') await this.autopilot.continueStopped(led);
    }
    this.host.changed({ botId, what: 'WORK' });
  }

  /** Passes the day's cap once: for the news that wait, or for the next ones. */
  private async goOnNow(botId: string): Promise<void> {
    this.passes.add(botId);
    await this.look();
  }

  /** The time of the last sign of the app, so that the next start knows how long it was away. */
  private async sayAlive({ id, aliveAt }: Bot): Promise<void> {
    if (aliveAt && Math.abs(this.host.now().getTime() - Date.parse(aliveAt)) < MINUTE) return;
    await this.host.stores.bots.change(id, (bot) => withSign(bot, this.now()));
  }

  /** After a longer absence the bot hears once from when to when nothing ran, and what was cut off. */
  private async tellOfAbsence(): Promise<void> {
    const { bots, database, tasks } = this.host.stores;
    const { runs } = await tasks.snapshot();
    const now = this.now();
    for (const { id, state, aliveAt } of await bots.bots()) {
      if (state !== 'ON' || !aliveAt || aliveAt > now || !wasAway({ aliveAt }, now)) continue;
      const cut = (await bots.list('leads', { bot_id: id, state: 'LEADS' })).filter(({ taskId }) =>
        runs.some((run) => run.taskId === taskId && turnFailure(run)?.cause === 'APP_CLOSED' && run.endedAt! >= aliveAt)).map(({ taskId }) => taskId);
      if (!cut.length) continue;
      const time = { now, zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      await database.write(async () => {
        // From now on it is alive again, so a start that follows does not tell the same.
        await bots.change(id, (bot) => ({ ...withSign(bot, now), news: [...bot.news ?? [], { kind: 'CLOSED', from: aliveAt, to: now, taskIds: cut }] }));
        await bots.log({ botId: id, at: now, kind: 'APP_CLOSED', words: 'Task Monki was closed', note: `Nothing ran until ${comingTime(now, Date.parse(now))}` });
      });
    }
  }

  private failed(what: string, error: unknown): void {
    this.host.log(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

/** What the app saw of a merge, for the row that stays. */
function mergeWords({ records, facts, change }: LedTask, all: TaskSnapshot): string {
  const { checks } = records;
  const total = checks ? checks.totalCount - checks.skippedCount : 0;
  const reviewer = facts.review && facts.review.change === facts.change ? all.runs.find(({ id }) => id === facts.review!.runId)?.runtimeId : undefined;
  const parts = [total ? `${checks!.passingCount} of ${total} checks passed` : undefined, reviewer ? `reviewed by ${agentNameOf(reviewer)}` : undefined].filter(Boolean).join(', ');
  return parts ? `Merged. ${parts[0]!.toUpperCase()}${parts.slice(1)}` : !change?.files.length ? 'Merged' : change.files.every(({ path }) => isDocument(path)) ? 'Merged. Documents only' : 'Merged. Without checks or a review';
}
