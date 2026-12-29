import { isAsked, type BotPage, type BotQuestion, type BotSummary, type BotWorkRow } from '../../../shared/bot';
import type { ChatNotice } from '../chat/chatList';
import { agentOf } from '../../../shared/agentWords';

/** All bots with their pages, as the parts of the app beside their own chats need them. */
export interface BotDesk { bots: readonly BotSummary[]; pages: readonly BotPage[] }

/** Something of a bot that waits for the person. */
export interface BotWait {
  key: string;
  bot: Pick<BotSummary, 'id' | 'taskId' | 'name' | 'character'>;
  /** The question itself, or the step that is left. */
  words: string;
  /** What it is about, where, and what the bot would do. */
  note: string;
  at: string;
  /** Absent for a finished task that only has to be merged. */
  question?: BotQuestion;
  row?: BotWorkRow;
}

/** What the parts of the app beside the chats of the bots know of them, and what they do there. */
export interface LocalBots {
  bots: readonly BotSummary[];
  waits: readonly BotWait[];
  quiet: ReadonlySet<string>;
  after: ReadonlyMap<string, string>;
  open(taskId: string): void;
  /** Makes the card that asks what the main bot may do while the person is away. */
  goAway(): void;
}

interface Names { project(id: string): string | undefined }

/** What waits for the person at their bots: open questions that were not put off, and finished work without a right to merge it. */
export function botWaits({ pages }: BotDesk, names: Names, now: number): BotWait[] {
  return pages.flatMap((page) => {
    const { bot, questions, work } = page;
    const rows = [...work.needs, ...work.now, ...work.next];
    const place = (row: BotWorkRow | undefined, says: string | undefined) => [[row?.title, row && names.project(row.repositoryId)].filter(Boolean).join(', '), says].filter(Boolean).map((part) => part!.replace(/\.$/u, '')).join('. ');
    const asked = questions.filter((question) => isAsked(question) && !(question.laterUntil && Date.parse(question.laterUntil) > now)).map((question): BotWait => {
      const row = rows.find(({ taskId }) => taskId === question.taskId);
      const suggests = question.kind === 'QUESTION' && question.proposal !== undefined ? question.answers[question.proposal] : undefined;
      return {
        key: question.id, bot, words: question.words, at: question.createdAt, question, ...(row ? { row } : {}),
        note: place(row, suggests ? `${bot.name} suggests “${suggests}”` : question.lines ?? (row ? undefined : bot.name))
      };
    });
    const known = new Set(questions.map(({ taskId }) => taskId));
    const merges = work.needs.filter((row) => row.stage === 'CAN_MERGE' && !known.has(row.taskId)).map((row): BotWait => ({
      key: row.taskId, bot, words: `Merge “${row.title}”?`, at: row.since ?? '', row, note: [names.project(row.repositoryId), row.unseen ? 'Nobody saw the page' : undefined].filter(Boolean).join('. ')
    }));
    return [...asked, ...merges];
  }).sort((left, right) => left.at.localeCompare(right.at));
}

/** The led tasks that have no row of their own in the Inbox: their bot looks after them, or asks for them itself. */
export function quietTasks({ pages }: BotDesk, waits: readonly BotWait[]): ReadonlySet<string> {
  const asked = new Set(waits.map(({ row }) => row?.taskId));
  return new Set(pages.flatMap(({ work }) => [...work.now, ...work.next, ...work.needs.filter((row) => asked.has(row.taskId) || (row.stage !== 'NEEDS_APPROVAL' && row.asks !== undefined))].map(({ taskId }) => taskId)));
}

/** The tasks that wait for another one, with the name of that one. */
export function waitsAfter({ pages }: BotDesk): ReadonlyMap<string, string> {
  return new Map(pages.flatMap(({ work }) => work.next.flatMap((row) => (row.after ? [[row.taskId, row.after.title] as const] : []))));
}

/** `newsOf`: the bot told something, whose first sentence has to be read. */
export type BotNotice = ChatNotice & { newsOf?: string };

/**
 * What is worth a word outside the app since the bots were last read: a new question, a finished turn that tells something, and an
 * agent that waits for a yes, because nobody else can give it. `tells`: what the person wants to hear of.
 */
export function botNotices(before: BotDesk, after: BotDesk, seen: (taskId: string) => boolean): BotNotice[] {
  return after.pages.flatMap((page): BotNotice[] => {
    const { bot, questions, work } = page;
    const earlier = before.pages.find((known) => known.bot.id === bot.id);
    if (!earlier || bot.tells === 'NOTHING') return [];
    const known = new Set(earlier.questions.map(({ id }) => id));
    const fresh = questions.filter((question) => isAsked(question) && !known.has(question.id) && question.kind !== 'PERMISSION');
    const approvals = work.needs.filter((row) => row.stage === 'NEEDS_APPROVAL' && earlier.work.needs.every((old) => old.taskId !== row.taskId || old.asks !== row.asks) && !seen(row.taskId))
      .map((row): ChatNotice => ({ taskId: row.taskId, title: bot.name, body: `${agentOf(row.use.agent)} wants to run ${row.asks?.split('\n')[0] ?? 'a command'}` }));
    if (seen(bot.taskId)) return approvals;
    const asks: ChatNotice[] = fresh.length ? [{ taskId: bot.taskId, title: bot.name, body: fresh.length === 1 ? fresh[0]!.words : `${fresh.length} questions for you` }] : [];
    const summaries = [before, after].map(({ bots }) => bots.find(({ id }) => id === bot.id));
    const told = bot.tells === 'QUESTIONS_AND_RESULTS' && !fresh.length && summaries[1]?.unread && !summaries[0]?.unread;
    return [...approvals, ...asks, ...(told ? [{ taskId: bot.taskId, title: bot.name, body: '', newsOf: bot.id }] : [])];
  });
}

/** The first sentence of what a bot told, without marks. */
export function firstSentence(words: string): string {
  const plain = words.replace(/^[#>\-*\s]+/u, '').replace(/[*_`]/gu, '');
  return /^[\s\S]*?[.!?](?=\s|$)/u.exec(plain)?.[0].trim() ?? plain.split('\n')[0]!.trim();
}
