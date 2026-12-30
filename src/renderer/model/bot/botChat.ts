import { isImplementationRunMode } from '../../../shared/agent';
import { isTurnUnderWay, type ChatMessage } from '../../../shared/chat';
import type { RunRecord } from '../../../shared/contracts';
import { inOtherScript } from '../../../shared/personLanguage';
import { whoWorks } from '../../../shared/agentWords';
import { isAsked, type AgentChoice, type BotAct, type BotLogEntry, type BotPage, type BotPermission, type BotQuestion, type BotWorkRow, type CheckCause, type LapsedPermission, type LeadStage, type Presence, type ShownTask } from '../../../shared/bot';
import { downloadWords, megabytes, type ProgramDownload } from '../../../shared/programs';
import { AWAY_MS } from '../../../shared/botRights';
import { runningOf } from '../../../shared/botWork';
import { listNames, pluralize } from '../formatting';
import { rowOf } from './botNames';
import { pastTime } from './botTime';

/**
 * What stands above the field now, one at a time: a permission that is asked for, then what was asked in the turn that answered
 * the person's last words (`answer`), because it belongs to them, then the oldest question, then what a yes began. A card of a later turn waits,
 * so none changes while the person reads it. Only what they pressed for themself comes before all others.
 */
export function askedNow({ questions, asks }: Pick<BotPage, 'questions' | 'asks'>, now: number, answered: ReadonlySet<string> = new Set(), answer?: { from: string; to?: string | undefined }): { permission?: BotPermission; question?: BotQuestion; later: number } {
  const due = questions.filter(({ id, laterUntil }) => !answered.has(id) && !(laterUntil && Date.parse(laterUntil) > now));
  const asked = asks && !answered.has(asks.id) ? asks : undefined;
  const pressed = ({ about }: BotQuestion) => about?.preview?.step === 'START' && about.preview.tries !== undefined;
  const first = (question: BotQuestion) => Number(pressed(question)) * 4 + Number(isAsked(question)) * 2 + Number(answer !== undefined && question.createdAt > answer.from && !(answer.to && question.createdAt > answer.to));
  // A set-up that the person said yes to goes on in its task, and needs no card here.
  const plain = due.filter((question) => question.kind !== 'PERMISSION' && (isAsked(question) || question.about?.preview?.step !== 'SET_UP')).sort((left, right) => first(right) - first(left));
  return { ...(asked ? { permission: asked } : plain[0] ? { question: plain[0] } : {}), later: asked ? plain.length : Math.max(0, plain.length - 1) };
}

/** The answer that leads: the one that the bot suggests, or the one that does it, which stands last on the card of a step, a goal or what a look needs. */
export function leadingAnswer({ proposal, kind, answers }: Pick<BotQuestion, 'proposal' | 'kind' | 'answers'>): number {
  return proposal ?? (kind === 'QUESTION' || kind === 'PERMISSION' ? 0 : answers.length - 1);
}

/** A question whose answers have a way to wait, such as Not now, offers no other one. */
export const waitsItself = ({ kind, then }: Pick<BotQuestion, 'kind' | 'then'>): boolean => kind !== 'QUESTION' || Boolean(then?.some((does) => does.do === 'WAIT'));

/** Why it is asked and what waits for it, in one line under the question. */
export function askedNote(question: BotQuestion, titleOf: (taskId: string) => string | undefined): string | undefined {
  const waits = question.waits.flatMap((id) => titleOf(id) ?? []);
  return question.lines ?? (waits.length ? `Only ${listNames(waits)} ${waits.length === 1 ? 'is' : 'are'} waiting on this.` : undefined);
}

/** Whether a question is about a step of the app, which has its own no and no time for later. */
export const isStep = ({ kind }: Pick<BotQuestion, 'kind'>) => kind === 'STEP' || kind === 'BROWSER' || kind === 'PREVIEW';

/** What the card of the browser says. `download`: what is left of it, or nothing once it is there. `percent`: it is under way. */
export function browserCard({ answer, words, lines }: Pick<BotQuestion, 'answer' | 'words' | 'lines'>, download: ProgramDownload | undefined): { title: string; note?: string; percent?: number; failed?: true } {
  if (download?.error) return { title: words, note: downloadWords('The browser', download), failed: true };
  // Between the press and its first step it is at the start, and at the end until the bot looks.
  const percent = download?.percent ?? (answer ? (download ? 0 : 100) : undefined);
  if (percent !== undefined) return { title: `Downloading the browser, ${percent}%`, note: `${download ? `${megabytes(download.bytes)}. ` : ''}I look at the page as soon as it’s here.`, percent };
  return { title: words, ...(lines ? { note: lines } : {}) };
}

/** What each right lets the bot do, in its own words. */
export const ACT_WORDS: Record<BotAct, string> = {
  APPROVE: 'Approve commands that a second agent checked', PREVIEW: 'Run the previews you approved before', PUSH: 'Push and open pull requests',
  MERGE: 'Merge what passed its checks and review, and whose pages I’ve seen'
};

/** What no right covers, as the app holds it. It reads a command before it says yes, and does not read what an agent's reviewer lets through. */
export function neverLine({ acts }: Pick<BotPermission, 'acts'>): string {
  const never = 'No releases, tags or deleted branches from me';
  return acts.includes('APPROVE') ? `${never}, and no yes to a command that names one. A second agent decides for itself.` : `${never}.`;
}

/** Why the bot could do nothing more, for who comes back: when it ended, what went out until then, and what waits for them. */
export function lapsedLine({ endedAt, because, merged, opened, pushed }: LapsedPermission, waits: readonly string[]): string {
  const did = [merged ? `${merged} merged` : '', opened ? `${pluralize(opened, 'pull request')} opened` : '', pushed ? `pushed ${pushed === 1 ? 'once more' : `${pushed} more times`}` : ''].filter(Boolean);
  return [
    `${because === 'SLEPT' ? 'The computer slept' : 'Task Monki was closed'} at ${pastTime(endedAt)}, so the permission ended there.`,
    did.length ? `Until then: ${did.join(', ')}.` : 'Nothing was pushed or merged until then.',
    waits.length ? `${listNames(waits)} ${waits.length === 1 ? 'waits' : 'wait'} for you.` : ''
  ].filter(Boolean).join(' ');
}

export interface ChatMoment {
  page: BotPage;
  /** The person's message is on its way, or a turn of the bot runs. */
  works: boolean;
  /** The person's caret is in the field, and it has words. */
  typing: boolean;
  /** A card stands above the field. */
  asks: boolean;
  online: boolean;
}

/** What the character shows in its chat: what the host says of the bot, and at once what only the page knows. It never rests while something works. */
export function presenceHere({ page, works, typing, asks, online }: ChatMoment): Presence {
  const { presence } = page;
  if (presence === 'working' && works) return presence;
  if (works) return 'thinking';
  if (!online && !runningOf(page.work)) return 'off';
  if (asks) return 'asks';
  if (presence === 'off') return presence;
  if (typing) return 'listening';
  return presence === 'resting' ? presence : 'here';
}

/** The state in words, for somebody who does not see the character. */
export function presenceSaid(name: string, state: Presence): string {
  const said: Record<Presence, string> = {
    off: 'can’t answer now', working: 'is working', thinking: 'is thinking', asks: 'asks you something', listening: 'is listening', resting: 'is resting', here: 'is here'
  };
  return `${name} ${said[state]}`;
}

export interface Evidence {
  checks?: { passed: number; failed: number; waiting: number };
  wrote: AgentChoice;
  reviewer?: { agent: string; model?: string };
  open: number;
}

/** Who changed files in the task last. The task can have another agent since, for its next turn. */
export function writerOf(runs: readonly Pick<RunRecord, 'chatId' | 'mode' | 'changes' | 'startedAt' | 'runtimeId' | 'requestedSettings'>[], taskId: string): AgentChoice | undefined {
  const wrote = runs.filter(({ chatId, mode, changes }) => chatId === taskId && isImplementationRunMode(mode) && changes && changes.files > 0).sort((left, right) => left.startedAt.localeCompare(right.startedAt)).at(-1);
  return wrote && { agent: wrote.runtimeId, ...(wrote.requestedSettings?.model ? { model: wrote.requestedSettings.model } : {}) };
}

/** What the bot did not see of a change of the interface: its page, or a part of it, by its name. `noBrowser`: the app has none for this system, so only the person can look. */
export function unseenLine(bot: string, unseen: true | string, noBrowser?: true): string {
  if (unseen !== true) return `${bot} did not see ${unseen.replace(/\.$/u, '')} yet.`;
  return noBrowser ? `${bot} cannot open pages on this system.` : `${bot} did not see the page yet.`;
}

/** What the app saw of a finished change, in one sentence for each fact. */
export function evidenceLine({ checks, wrote, reviewer, open }: Evidence): string {
  const all = checks ? checks.passed + checks.failed + checks.waiting : 0;
  return [
    !checks || !all ? undefined : checks.failed ? all === 1 ? 'The check failed.' : `${checks.failed} of ${all} checks failed.` : checks.waiting ? checks.passed ? `${checks.passed} of ${pluralize(all, 'check')} passed so far.` : all === 1 ? 'The check is running.' : 'The checks are running.'
      : all === 1 ? 'The check passed.' : `All ${all} checks passed.`,
    // An agent without a name of its own is "the agent", also at the start.
    `${whoWorks(wrote).replace(/^the /u, 'The ')} wrote it, ${reviewer ? `${whoWorks(reviewer)} reviewed it, ${open ? `${open} open` : 'nothing is open'}` : 'nobody reviewed it'}.`
  ].filter(Boolean).join(' ');
}

/** Somebody still works on it or has to answer first, so nothing that the app saw is the last word. */
const GOES_ON: readonly LeadStage[] = ['WAITS_FOR_TASK', 'ASKS', 'NEEDS_APPROVAL', 'PERSON_WORKS', 'REVIEWS', 'STUCK', 'LIMIT', 'OUT', 'FAILED', 'STOPPED'];
/** No step is left on its card but to open it. */
export const isOver = ({ stage }: Pick<BotWorkRow, 'stage'>) => stage === 'MERGED' || stage === 'DONE';

/** Its agent is done with it for now, so what is known of the change counts. */
export const isFinished = (row: Pick<BotWorkRow, 'stage' | 'running'>) => !row.running && !GOES_ON.includes(row.stage);

/** The line on a task's card: what the app saw of the change. `stage`: where the task stands, in words, which leads where that is no longer "finished". */
export function resultLine(row: Pick<BotWorkRow, 'stage' | 'running' | 'collides'>, evidence: Evidence, stage: string): string {
  const now = /[.?!…]$/u.test(stage) ? stage : `${stage}.`;
  if (!isFinished(row)) return now;
  return isOver(row) || row.stage === 'HELD' || row.collides ? `${now} ${evidenceLine(evidence)}` : evidenceLine(evidence);
}

/**
 * The turn under which a card for several finished changes stands: the last one that began before the last of them became
 * ready, so nothing that was said after it moves. `runs`: those that show, the oldest first. Nothing where that is not known yet.
 */
export function readyUnder(rows: readonly Pick<BotWorkRow, 'readyAt'>[], runs: readonly Pick<RunRecord, 'id' | 'startedAt'>[]): string | undefined {
  if (!rows.length || rows.some(({ readyAt }) => readyAt === undefined)) return undefined;
  const at = rows.map(({ readyAt }) => readyAt!).sort().at(-1)!;
  return (runs.filter(({ startedAt }) => startedAt <= at).at(-1) ?? runs[0])?.id;
}

export interface ShownCard extends ShownTask {
  row: BotWorkRow;
}

/**
 * The cards under the words of each turn, by its run. A task has one card, at the last turn that showed it. One that the
 * bot's lists no longer hold has none: the words of the turn and the link in them stay. `log`: the newest first.
 */
export function shownCards(log: readonly BotLogEntry[], page: Pick<BotPage, 'work'>, runs: readonly Pick<RunRecord, 'id'>[]): ReadonlyMap<string, readonly ShownCard[]> {
  const known = new Set<string>();
  const cards = new Map<string, ShownCard[]>();
  for (const { runId, shows } of log) {
    if (!shows || !runId || !runs.some(({ id }) => id === runId)) continue;
    const own = shows.flatMap((shown) => {
      const row = known.has(shown.taskId) ? undefined : rowOf(page, shown.taskId);
      known.add(shown.taskId);
      return row ? [{ ...shown, row }] : [];
    });
    if (own.length) cards.set(runId, own);
  }
  return cards;
}

/** The red check of a led task: why it is red, or where the log does not say that, which one it is. Nothing stands in both lines. */
export function redCheck({ checks, cause: { check, words, from }, fixes }: { checks: NonNullable<Evidence['checks']>; cause: CheckCause; fixes: string | undefined }): { title: string; line: string } {
  const all = checks.passed + checks.failed + checks.waiting;
  const [one, unknown] = [all === 1, from === 'CHECK_NAME'];
  return {
    title: unknown ? `The check “${check}” failed` : words,
    line: [
      one ? (unknown ? '' : `The check “${check}” failed.`) : `${checks.failed} of ${all} checks failed${unknown ? '' : `, ${check}`}.`, unknown ? 'Its log does not say why.' : '', fixes ? `${fixes} is fixing it.` : ''
    ].filter(Boolean).join(' ')
  };
}

/** So many rows of what happened stand on the page; the line under them opens the rest. */
const ROWS = 8;

/** What the page already says. */
const KNOWN: readonly BotLogEntry['kind'][] = ['TURN', 'PERMISSION'];

/**
 * What happened since `from` without a word of the bot: what the person can still change, the newest first, and the rest as a story.
 * A refused command can still run only while its task is `open`.
 */
export function sinceThen(log: readonly BotLogEntry[], from: string, open: ReadonlySet<string>): { change: BotLogEntry[]; rest: BotLogEntry[] } {
  const news = log.filter((entry) => !entry.own && !KNOWN.includes(entry.kind) && entry.at > from);
  const mayChange = (entry: BotLogEntry) => !entry.changed && (entry.kind === 'DECIDED' || (entry.kind === 'REFUSED' && open.has(entry.taskId ?? '') && Boolean(refusedCommand(entry))));
  // An agent can ask for the same again in its next turn. One yes answers both.
  const same = (one: BotLogEntry, other: BotLogEntry) => one.kind === 'REFUSED' && other.kind === 'REFUSED' && one.taskId === other.taskId && one.words === other.words;
  const change = news.filter(mayChange).filter((entry, index, all) => all.findIndex((other) => same(entry, other)) === index || entry.kind !== 'REFUSED').slice(0, ROWS);
  return { change, rest: news.filter((entry) => !change.includes(entry)).reverse() };
}

/**
 * From when the list under the last words says what happened. Usually from the last turn on, which told what was before it. Where the
 * bot speaks to somebody who was long away, it has all since they `left`, whatever the bot said meanwhile.
 */
export function listsFrom(last: Pick<RunRecord, 'startedAt' | 'endedAt'> | undefined, { wakes, left }: { wakes: boolean; left: string | undefined }): string | undefined {
  if (last && wakes && left && Date.parse(last.startedAt) - Date.parse(left) >= AWAY_MS) return left;
  return last?.endedAt;
}

/** The command that a row says was refused. */
export function refusedCommand({ words }: Pick<BotLogEntry, 'words'>): string | undefined {
  return /^Refused `([\s\S]+)`$/u.exec(words)?.[1];
}

/** So long after a turn ended the app may ask for its answer again, and a turn for that may start. */
const ASKED_WITHIN_MS = 20_000;

/** Until when an answer may still be asked for once more, because it begins in other letters than the person's; without an end while it is written. */
export function askedAgainUntil(run: RunRecord, words: string, language: string | undefined): number | undefined {
  if (!language || !words || !inOtherScript(words, language)) return undefined;
  if (isTurnUnderWay(run.status)) return Infinity;
  return run.status === 'COMPLETED' && run.endedAt ? Date.parse(run.endedAt) + ASKED_WITHIN_MS : undefined;
}

/**
 * The answers that were written again, by the turn that wrote them first: the new words, or null while they are written.
 * Empty where the second turn brought none, so the first ones show.
 */
export function writtenAgain(runs: readonly RunRecord[], messages: readonly ChatMessage[], now: number): Record<string, string | null> {
  return Object.fromEntries(messages.flatMap((message): Array<[string, string | null]> => {
    const first = message.wake?.rewrites;
    if (!first) return [];
    const run = runs.find(({ id }) => id === message.runId);
    if (run ? isTurnUnderWay(run.status) : Date.parse(message.createdAt) + ASKED_WITHIN_MS > now) return [[first, null]];
    return [[first, run?.finalMessage?.trim() ?? '']];
  }));
}
