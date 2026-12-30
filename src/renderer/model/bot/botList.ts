import type { BotSummary, BotWorkRow, Presence } from '../../../shared/bot';
import { runningOf } from '../../../shared/botWork';
import { botWords, stageWords, type Reach } from './botWords';

/** One task under its bot. */
export interface WorkLine {
  row: BotWorkRow;
  /** All that it does now, for a person who hears the row. */
  words: string;
  /** The one word at its end. */
  word?: string;
  /** What is read before the row is opened: a question, or why it waits. */
  note?: string;
  /** Only the person can answer it, or it failed. */
  sign?: 'you' | 'failed';
  /** The person has the next step, also where nobody asks. */
  waits?: true;
  /** What starts when this one ends. */
  then: readonly BotWorkRow[];
  /** It waits for the one above it, whose line was opened. */
  inner?: true;
}

/** A bot and what stands under it. */
export interface BotSection {
  bot: BotSummary;
  /** How its character is. */
  presence: Presence;
  words: string;
  strong?: true;
  lines: readonly WorkLine[];
  /** Rows of another bot than the open one that do not show. */
  more: number;
  done: readonly BotWorkRow[];
}

export interface AskedTask {
  taskId: string;
  answered: boolean;
}

export interface BotListView {
  /** The chat that is open: a bot's own, or that of a task. */
  open?: string | undefined;
  /** The task whose question stands above the field now, so its row does not ask it again. `answered`: the person pressed, and the app does it. */
  asked?: AskedTask | undefined;
  /** What the person unfolded: `then:` and `done:` with their id. */
  shown: ReadonlySet<string>;
  folded: ReadonlySet<string>;
  reach: Reach;
  now: number;
  /** The name of a project's Git host. */
  hostOf?(repositoryId: string): string | undefined;
}

const ASKS: ReadonlySet<BotWorkRow['stage']> = new Set(['ASKS', 'NEEDS_APPROVAL', 'OUT']);
const FAILS: ReadonlySet<BotWorkRow['stage']> = new Set(['FAILED', 'CHECKS_FAILED']);
const WAITS_FOR: ReadonlySet<BotWorkRow['stage']> = new Set(['LIMIT', 'HELD', 'STUCK', 'WAITS_FOR_TASK']);
const GOES_ON: ReadonlySet<BotWorkRow['stage']> = new Set(['WORKS', 'REVIEWS']);

/** Another bot's rows that show beside those that need the person. */
const MORE_THAN_NEEDED = 4;

/** All bots, each with its work in the order in which the person looks for it: what needs them, what goes on, what waits for a time. */
export function botSections(bots: readonly BotSummary[], view: BotListView): BotSection[] {
  return bots.map((bot) => {
    const isOpen = view.open === bot.taskId;
    const { words, strong, until } = botWords(bot, view.reach, isOpen, view.now);
    // Without an agent or the network it can say nothing, on its page and here.
    const off = bot.state === 'NEW' ? !view.reach.voice : !view.reach.online && !runningOf(bot.work);
    const sections = { bot, presence: off ? 'off' as const : bot.presence, words, ...(strong ? { strong } : {}) };
    if (view.folded.has(bot.id)) return { ...sections, lines: [], more: 0, done: [] };
    const { needs, now, next, today } = bot.work;
    const waits = (row: BotWorkRow) => Number(row.stage === 'LIMIT');
    const goesOn = [...now].sort((left, right) => waits(left) - waits(right));
    const roots = [...needs, ...goesOn];
    const chain = chainsOf(next, new Set(roots.map(({ taskId }) => taskId)));
    // One whose task before it is none of this bot's has a row of its own.
    const rows = [...roots, ...(chain.get(undefined) ?? [])];
    const whole = isOpen || view.shown.has(`more:${bot.id}`) || rows.some(({ taskId }) => taskId === view.open);
    const most = whole ? rows.length : needs.length + MORE_THAN_NEEDED;
    const answered = ({ taskId }: BotWorkRow) => view.asked?.taskId === taskId && view.asked.answered;
    const line = (row: BotWorkRow, inner?: true): WorkLine => {
      const waits = needs.includes(row) && !answered(row);
      const words = answered(row) ? 'Answered' : waits && row.asks && (view.asked?.taskId === row.taskId || row.stage !== 'NEEDS_APPROVAL') ? (view.asked?.taskId === row.taskId ? 'Needs your answer' : row.asks)
        : stageWords(row, { bot: bot.name, now: view.now, restsUntil: until, host: view.hostOf?.(row.repositoryId) });
      const sign = !waits ? undefined : FAILS.has(row.stage) ? 'failed' as const : row.asks || ASKS.has(row.stage) ? 'you' as const : undefined;
      return {
        row, then: inner ? [] : chain.get(row.taskId) ?? [], ...(inner ? { inner } : {}), words, ...(sign ? { sign } : {}), ...(waits ? { waits } : {}),
        // The sign says that it failed. Why something waits is read under its name, and work that goes on is one word.
        ...(sign === 'failed' && words === 'Failed' ? {} : sign || WAITS_FOR.has(row.stage) || row.collides ? { note: words } : { word: GOES_ON.has(row.stage) && !row.answers && !row.idle ? 'Working' : words })
      };
    };
    return {
      ...sections, more: Math.max(0, rows.length - most), done: today,
      lines: rows.slice(0, most).flatMap((row) => [
        line(row), ...(view.shown.has(`then:${row.taskId}`) ? (chain.get(row.taskId) ?? []).map((later) => line(later, true)) : [])
      ])
    };
  });
}

/** What waits for each task, also through another one that waits, in their order. */
function chainsOf(next: readonly BotWorkRow[], roots: ReadonlySet<string>): Map<string | undefined, BotWorkRow[]> {
  const waiting = new Map(next.map((row) => [row.taskId, row]));
  const chains = new Map<string | undefined, BotWorkRow[]>();
  for (const row of next) {
    let first = row.after?.taskId;
    for (const seen = new Set<string>(); first !== undefined && waiting.has(first) && !seen.has(first); first = waiting.get(first)!.after?.taskId) seen.add(first);
    const root = first !== undefined && roots.has(first) ? first : undefined;
    chains.set(root, [...chains.get(root) ?? [], row]);
  }
  return chains;
}

/** The rows that the keys walk through, from the top. */
export function sectionIds(sections: readonly BotSection[]): string[] {
  return sections.flatMap(({ bot, lines }) => [bot.taskId, ...lines.map(({ row }) => row.taskId)]);
}

/** What needs the person under one bot: its tasks, or the bot itself with a question of its own. */
export function waitingIds({ bot, strong, lines }: BotSection): string[] {
  return strong && !bot.work.needs.length ? [bot.taskId] : lines.filter(({ waits }) => waits).map(({ row }) => row.taskId);
}

/** Every task that stands under a bot, and so nowhere else in the list, and what a bot only asked agents. */
export function ledTasks(bots: readonly BotSummary[]): Set<string> {
  return new Set(bots.flatMap(({ work }) => [...[...work.needs, ...work.now, ...work.next, ...work.today].map(({ taskId }) => taskId), ...work.asked]));
}

/**
 * The sections as they stand while the person's pointer or keys are on the list: every row keeps its place and says its
 * new state there. One that is gone leaves, and one that is new comes last until they go.
 */
export function heldSections(shown: readonly BotSection[], next: readonly BotSection[]): BotSection[] {
  return next.map((section) => {
    const order = shown.find(({ bot }) => bot.id === section.bot.id)?.lines.map(({ row }) => row.taskId);
    if (!order) return section;
    const place = ({ row }: WorkLine) => (order.includes(row.taskId) ? order.indexOf(row.taskId) : order.length);
    return { ...section, lines: [...section.lines].sort((left, right) => place(left) - place(right)) };
  });
}
