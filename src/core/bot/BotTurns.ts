import { randomUUID } from 'node:crypto';
import { isAsked, takesWords, type Bot } from '../../shared/bot';
import { backSince } from '../../shared/botAlive';
import { isPersonsWord, type ChatMessage } from '../../shared/chat';
import type { AppUpdateEvent, RunRecord, TaskDetailSnapshot } from '../../shared/contracts';
import { inOtherScript, languageName, personLanguage } from '../../shared/personLanguage';
import { UserFacingError } from '../../shared/userFacingError';
import type { BotTurnPort, BotTurnWords } from '../chat/ChatTurns';
import { messageText } from '../chat/chatPrompts';
import type { BotHost } from './BotHost';
import type { BotMemory } from './BotMemory';
import { afterQuestions, answersQuestion, besideMessage, botRules, goesOnBlock, ledTaskBlock, notesNow, oneLine, sheetText, wakeText, withMessage, writeAgain } from './botPrompts';
import type { BotSheet } from './BotSheet';
import { madeFrom } from './madeFrom';
import { ShortNames } from './ShortNames';

const MINUTE = 60_000;
/** The messages of the person that say their language together. */
const LANGUAGE_MESSAGES = 20;
/** Calls of tools that one turn has, and its time. A turn that the app opened needs few. */
const CALLS = { person: 60, wake: 16 } as const;
const TURN_MS = 10 * MINUTE;
/** So many calls are answered with the end of the turn before the app ends it. */
const CALLS_AFTER = 2;
const KEPT_BESIDE = 200;

export interface SessionFacts {
  /** The rules that it began with. */
  rules?: string;
  turns: number;
  endedAt: string;
  /** What its last call read, where the agent says it. */
  tokens?: number;
}

/**
 * Whether a session gives way to a new one that begins with the sheet: its agent took other rules, its cache is cold,
 * or it became so long that the agent would soon shorten it. A resumed session keeps the rules it began with, so other
 * ones, such as another name of the bot, need a new one.
 */
export function beginsFresh(session: SessionFacts, rules: string, now: string): boolean {
  const quiet = Date.parse(now) - Date.parse(session.endedAt);
  if (session.rules !== rules || quiet > 55 * MINUTE) return true;
  if (session.tokens === undefined) return session.turns >= 20;
  return session.tokens >= 120_000 || (session.tokens >= 60_000 && quiet >= 10 * MINUTE);
}

/** What a turn under way may still do. */
interface OpenTurn {
  /** The chat of its bot. */
  taskId: string;
  calls: number;
  most: number;
  endsAt: number;
}

/** The turns of the bots: what each begins with, how the app opens one, and what holds one that goes wrong. */
export class BotTurns implements Pick<BotTurnPort, 'words' | 'along'> {
  private readonly open = new Map<string, Promise<OpenTurn>>();
  /** What went with the newest messages to tasks. One that its agent did not take goes out again with the same. */
  private readonly beside = new Map<string, string>();

  constructor(private readonly host: BotHost, private readonly sheet: BotSheet, private readonly memory: BotMemory) {}

  /** Opens a turn with news of the app. It goes out after every message of the person, and never into a turn of theirs. */
  wake(bot: Pick<Bot, 'taskId'>, notices: string[], taskIds: string[], id: string = randomUUID()): Promise<ChatMessage> {
    return this.host.work.sendChatMessage({ taskId: bot.taskId, id, text: notices.join('\n') }, { wake: { notices, taskIds } });
  }

  async words({ botId, message, detail, session }: Parameters<BotTurnPort['words']>[0]): Promise<BotTurnWords> {
    const known = (await this.host.stores.bots.bots()).find(({ id }) => id === botId);
    if (!known) throw new UserFacingError('This bot is gone.');
    if (known.state === 'OFF') throw new UserFacingError(`${known.name} is off.`);
    const bot = await this.withLanguage(known, detail, message);
    const [now, zone, language] = [this.host.now().toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone, languageName(bot.language!)];
    const rules = botRules(bot, await this.projectNames(bot));
    const own = message.wake?.rewrites ? writeAgain(language, detail.runs.find(({ id }) => id === message.wake!.rewrites)?.finalMessage ?? '') : message.wake
      ? wakeText({ language, notices: message.wake.notices, again: this.mayHaveActed(message, detail) })
      : messageText(message.text, [await this.along({ taskId: bot.taskId, message }), await this.pointsAt(bot, message, detail)]);
    const newSession = async () => `${sheetText(await this.sheet.read(bot, message, language))}\n\n${own}`;
    const last = session && detail.runs.filter((run) => run.sessionId === session.id).sort((left, right) => left.startedAt.localeCompare(right.startedAt));
    if (!last?.length || beginsFresh(sessionFacts(session!, last, detail), rules, now)) return { rules, goesOn: false, prompt: await newSession(), newSession };
    if (message.wake) return { rules, goesOn: true, prompt: own, newSession };
    const changes = await this.sheet.changes(bot, this.lastTold(last, detail));
    return { rules, goesOn: true, prompt: `${own}\n\n${goesOnBlock({ now, zone, language, changes })}`, newSession };
  }

  async along({ taskId, message }: Parameters<BotTurnPort['along']>[0]): Promise<string> {
    const { bots, tasks } = this.host.stores;
    const known = message && this.beside.get(message.id);
    if (known !== undefined) return known;
    const task = await tasks.getTask(taskId);
    if (!task) return '';
    if (task.botId) return message ? this.answered(task.botId, message) : '';
    const lead = await bots.get('leads', taskId);
    const led = lead?.state === 'LEADS' ? lead : undefined;
    if (!message) {
      if (!led) return '';
      const bot = (await bots.bots()).find(({ id }) => id === led.botId);
      const { all, wants, noticed } = await this.memory.countIn(task.repositoryId);
      await this.memory.given(led, all, task.repositoryId);
      const words = (notes: typeof all) => notes.map(({ text }) => text);
      return bot ? ledTaskBlock({ bot: bot.name, wants: words(wants), noticed: words(noticed), reads: task.kind === 'TALK', planFirst: led.use.planFirst === true }) : '';
    }
    const { changed, noteIds } = led ? await this.memory.changedFor(led, task.repositoryId) : { changed: [], noteIds: [] };
    if (led && changed.length) await this.memory.hasNow(taskId, noteIds);
    const block = besideMessage({
      ...(message.fromBot ? { bot: message.fromBot.name } : {}), asked: await this.wordsOf(message.fromBot?.asked ?? []),
      // The message can be the news of the note itself.
      changed: changed.length && message.text === notesNow(changed) ? [] : changed
    });
    this.beside.set(message.id, block);
    if (this.beside.size > KEPT_BESIDE) this.beside.delete(this.beside.keys().next().value!);
    return block;
  }

  /** The person's own words in these messages. */
  private async wordsOf(ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    return (await this.host.stores.tasks.snapshot()).chatMessages.filter((message) => ids.includes(message.id) && isPersonsWord(message))
      .sort((left, right) => left.order - right.order).map(({ text }) => text);
  }

  /**
   * Names the question that this message of the person answers, where the bot has to act on it itself. One without answers
   * to press ends with the person's next words: its card leads on to the field and would else stay before all others.
   */
  private async answered(botId: string, message: ChatMessage): Promise<string> {
    const { bots } = this.host.stores;
    const all = await bots.list('questions', { bot_id: botId });
    const pressed = all.find(({ id }) => madeFrom(id, 'answer') === message.id);
    const inWords = pressed || !isPersonsWord(message) ? [] : all.filter((question) => takesWords(question) && (question.answer?.messageId === message.id || (isAsked(question) && question.createdAt < message.createdAt)));
    for (const question of inWords) {
      if (isAsked(question)) await bots.save('questions', { ...question, state: 'ANSWERED', answer: { words: message.text, at: message.createdAt, messageId: message.id }, updatedAt: this.host.now().toISOString() });
    }
    if (inWords.length) this.host.changed({ botId, what: 'QUESTION' });
    const names = await ShortNames.of(bots, botId);
    if (pressed) return answersQuestion(await names.name('q', pressed.id), pressed.words);
    return inWords.length ? afterQuestions(await Promise.all(inWords.map(async ({ id, words }) => ({ name: await names.name('q', id), words })))) : '';
  }

  /** Whether a turn may call one more tool. One that goes on after it was told to stop ends. */
  async mayCall(runId: string): Promise<boolean> {
    const turn = await this.turn(runId);
    if (!turn) return false;
    const over = await this.isOver(turn);
    // From here on without a pause: calls come at the same time.
    turn.calls += 1;
    if (over) turn.most = Math.min(turn.most, turn.calls - 1);
    if (turn.calls <= turn.most) return true;
    if (turn.calls > turn.most + CALLS_AFTER) await this.host.voice.endTurn(runId);
    return false;
  }

  /** Whether its ten minutes are over. They begin again where the computer slept meanwhile: the turn slept too. */
  private async isOver(turn: OpenTurn): Promise<boolean> {
    const now = this.host.now();
    if (now.getTime() < turn.endsAt) return false;
    const bot = (await this.host.stores.bots.bots()).find(({ taskId }) => taskId === turn.taskId);
    const back = bot && backSince(bot, now.toISOString());
    if (back) turn.endsAt = Math.max(turn.endsAt, Date.parse(back) + TURN_MS);
    return now.getTime() >= turn.endsAt;
  }

  /** The app worked this long for the turn, as while a page opens. It does not count as the turn's own time. */
  waited(runId: string, ms: number): void {
    void this.open.get(runId)?.then((turn) => { turn.endsAt += ms; }, () => undefined);
  }

  /** Forgets a turn that ended, and looks at its answer. */
  watch(event: AppUpdateEvent): void {
    if (event.type !== 'run.terminal' || !event.runId || event.scope.kind !== 'TASK') return;
    const { runId } = event;
    this.open.delete(runId);
    void this.checkLetters(runId).catch((error: unknown) => this.host.log(`The answer of run ${runId} was not looked at: ${String(error)}`));
  }

  /**
   * An answer to the person in the letters of another language is asked for once more, in the same session. The words
   * after a wake reach nobody, and neither does this one, so nothing is asked twice.
   */
  private async checkLetters(runId: string): Promise<void> {
    const { bots, tasks } = this.host.stores;
    const run = await tasks.getRun(runId);
    if (run?.mode !== 'BOT' || run.status !== 'COMPLETED') return;
    const bot = (await bots.bots()).find(({ taskId }) => taskId === run.taskId);
    const read = (await tasks.listChatMessages(run.taskId)).filter((message) => message.runId === runId);
    if (!bot?.language || !read.some(isPersonsWord) || !inOtherScript(run.finalMessage ?? '', bot.language)) return;
    await this.host.work.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text: `Again in ${languageName(bot.language)}` }, { wake: { notices: [], taskIds: [], rewrites: runId } });
  }

  private turn(runId: string): Promise<OpenTurn | undefined> {
    const known = this.open.get(runId);
    if (known) return known;
    const { tasks } = this.host.stores;
    return tasks.getRun(runId).then(async (run) => {
      if (run?.mode !== 'BOT') return undefined;
      const read = run.chatId ? (await tasks.listChatMessages(run.chatId)).filter((message) => message.runId === runId) : [];
      // Two calls can ask at the same time: the first that is here counts for both.
      const turn = this.open.get(runId) ?? Promise.resolve({
        taskId: run.taskId, calls: 0, most: read.some(isPersonsWord) ? CALLS.person : CALLS.wake, endsAt: Date.parse(run.startedAt) + TURN_MS
      });
      this.open.set(runId, turn);
      return turn;
    });
  }

  /** The bot with the language in which the person writes now. */
  private async withLanguage(bot: Bot, detail: TaskDetailSnapshot, message: ChatMessage): Promise<Bot> {
    const said = detail.chatMessages.filter((candidate) => candidate.chatId === message.chatId && !candidate.setAside && isPersonsWord(candidate) && candidate.order <= message.order)
      .sort((left, right) => left.order - right.order).slice(-LANGUAGE_MESSAGES).map(({ text }) => text);
    const language = personLanguage(said, bot.language, Intl.DateTimeFormat().resolvedOptions().locale);
    return language === bot.language ? bot : this.host.stores.bots.change(bot.id, (current) => ({ ...current, language }));
  }

  private async projectNames({ repositoryIds }: Bot): Promise<string[]> {
    const { repositories } = await this.host.stores.tasks.snapshot();
    return (repositoryIds ?? []).flatMap((id) => repositories.find((repository) => repository.id === id)?.name ?? []);
  }

  /** An earlier wake with some of this news did not end well, so what it did is not known. */
  private mayHaveActed({ wake, order, chatId }: ChatMessage, { chatMessages, runs }: TaskDetailSnapshot): boolean {
    const before = chatMessages.filter((message) => message.chatId === chatId && message.wake && message.order < order).sort((left, right) => left.order - right.order).at(-1);
    return before !== undefined && runs.find(({ id }) => id === before.runId)?.status !== 'COMPLETED' && before.wake!.notices.some((notice) => wake!.notices.includes(notice));
  }

  /** When the session last heard from the app what is new: at its start, and with every message of the person. */
  private lastTold(ofSession: readonly RunRecord[], { chatMessages }: TaskDetailSnapshot): string {
    const wakes = new Set(chatMessages.filter(({ wake }) => wake).map(({ runId }) => runId));
    return ofSession.filter((run, index) => index === 0 || !wakes.has(run.id)).at(-1)!.startedAt;
  }

  private async pointsAt(bot: Bot, message: ChatMessage, { attachments }: TaskDetailSnapshot): Promise<string> {
    const names = await ShortNames.of(this.host.stores.bots, bot.id);
    const files: Array<{ ref: string; name: string }> = [];
    for (const file of attachments) if (message.attachmentIds?.includes(file.id)) files.push({ ref: await names.name('f', file.id), name: file.displayName });
    const points: string[] = [];
    for (const reference of message.references ?? []) {
      if (reference.kind === 'CHAT') points.push(`[[task:${await names.name('t', reference.chatId)}]] "${oneLine(reference.title, 100)}"`);
      else points.push(oneLine(reference.kind === 'FILE' ? reference.path : reference.url, 400));
    }
    return withMessage({ points, files });
  }
}

function sessionFacts(session: { id: string; standingRules?: string }, runs: readonly RunRecord[], { agentUsageSnapshots }: TaskDetailSnapshot): SessionFacts {
  const usage = agentUsageSnapshots.filter(({ sessionId }) => sessionId === session.id).sort((left, right) => left.observedAt.localeCompare(right.observedAt)).at(-1);
  // An agent says what its last call read, or how full its memory is, which is the same at the end of a turn.
  const tokens = usage && (usage.last.totalTokens || usage.total.totalTokens);
  const last = runs.at(-1)!;
  return { ...(session.standingRules ? { rules: session.standingRules } : {}), turns: runs.length, endedAt: last.endedAt ?? last.startedAt, ...(tokens ? { tokens } : {}) };
}
