import type { ChatListEntry } from '../../../shared/chat';
import type { DesignListItem } from '../../../shared/design';
import { displayApprovalCommand } from '../approvalCommand';

type RowFacts = Pick<ChatListEntry, 'title' | 'state' | 'needs' | 'command' | 'held' | 'failed' | 'unread' | 'answered' | 'pinned' | 'archived' | 'worktree' | 'at' | 'sides'>;

/** One row of the list beside a chat. A Design is a chat too, and has the same row. */
export interface ChatRow extends RowFacts {
  id: string;
  /** The repository, by which the list can be grouped. */
  repository?: string;
  /** It belongs to a task on the board. */
  task?: true;
  /** What stands at the row's end in place of its state, such as why it cannot go on. */
  note?: { text: string; tone?: 'blocked' };
  /** The only steps that its host takes from here; absent, all of them. */
  steps?: readonly ListStep[];
}

/** What a person does with a chat from the list. */
export type ListStep = 'pin' | 'rename' | 'mark' | 'task' | 'archive' | 'restore' | 'delete';

/** What stands in the place of a project's name where a chat has none. */
export const NO_PROJECT = 'No project';

export function chatRow(entry: ChatListEntry, name: string | undefined): ChatRow {
  const { taskId, chatId: _chat, repositoryId: _repository, noProject, kind, match: _match, ...facts } = entry;
  const repository = noProject ? NO_PROJECT : name;
  return { ...facts, id: taskId, ...(repository ? { repository } : {}), ...(kind === 'TASK' ? { task: true } : {}) };
}

export function designRow(design: DesignListItem, repository: string | undefined): ChatRow {
  const { status, needs } = design;
  return {
    id: design.id, title: design.title, at: design.updatedAt, unread: design.unread, answered: design.answered, sides: [],
    state: status === 'NEEDS_INPUT' || needs === 'FAILED' ? 'NEEDS_PERSON' : status === 'STARTING' || status === 'UPDATING' ? 'WORKING' : 'QUIET',
    ...(needs ? { needs } : status === 'NEEDS_INPUT' ? { needs: 'QUESTION' } : {}), ...(design.command ? { command: design.command } : {}),
    ...(design.worktree ? { worktree: true } : {}), ...(design.failed ? { failed: true } : {}), ...(design.pinned ? { pinned: design.pinned } : {}), ...(status === 'ARCHIVED' ? { archived: true } : {}),
    ...(repository ? { repository } : {})
  };
}

/** What a chat asks the person for, in one line. */
export function needsWords(row: Pick<ChatRow, 'needs' | 'command' | 'held'>): string | undefined {
  switch (row.needs) {
    case 'QUESTION': return 'Asks a question';
    case 'COMMAND': return `Asks to run ${(displayApprovalCommand(row.command) ?? '').split('\n')[0]}`;
    case 'FILES': return 'Asks to change files';
    case 'PERMISSION': return 'Asks for permission';
    case 'FAILED': return 'Did not finish';
    case 'HELD': return row.held === 'SIGNED_OUT' ? 'Needs you to sign in' : row.held === 'LIMIT' ? 'Stopped at a limit' : 'A message waits for you';
    case 'YES': return 'Another agent wrote here';
    default: return undefined;
  }
}

/** An agent works on it, or waits for an answer in the middle of its work. */
export function isBusy(row: Pick<ChatRow, 'state' | 'needs'>): boolean {
  return row.state === 'WORKING' || ['QUESTION', 'COMMAND', 'FILES', 'PERMISSION'].includes(row.needs ?? '');
}

export function mayRename(row: ChatRow | undefined): boolean {
  return Boolean(row && !row.archived && (!row.steps || row.steps.includes('rename')));
}

export interface RowWord {
  text: string;
  tone?: 'waiting' | 'blocked' | 'new';
}

/** The one word at a row's end. The open chat says its own state, so its row says none. */
export function rowWord(row: ChatRow, open: boolean): RowWord | undefined {
  if (row.note) return row.note;
  if (open) return undefined;
  if (row.needs === 'FAILED') return { text: 'Failed', tone: 'blocked' };
  if (row.state === 'NEEDS_PERSON') return { text: row.needs === 'HELD' ? 'Waiting' : 'Asks', tone: 'waiting' };
  if (row.state === 'WORKING') return { text: 'Working' };
  if (row.state === 'WAITING') return { text: 'Waiting' };
  if (row.unread) return { text: 'New', tone: 'new' };
  return row.failed ? { text: 'Failed' } : undefined;
}

export type ChatOrder = 'TIME' | 'REPOSITORY';

export interface ChatGroup {
  /** Its name, and what a folded one is remembered by. */
  label: string;
  rows: readonly ChatRow[];
}

export const NEEDS_YOU = 'Needs you';
export const PINNED = 'Pinned';
const NO_REPOSITORY = 'No repository';

/**
 * The list in its groups: those that need the person, the pinned ones in the person's own order, and
 * the rest by time or by repository. The open chat stays where it is, whatever it needs. `rows` come
 * with the last change first.
 */
export function chatGroups(rows: readonly ChatRow[], { order, open, now }: { order: ChatOrder; open?: string; now: Date }): ChatGroup[] {
  const needs: ChatRow[] = [];
  const pinned: ChatRow[] = [];
  const rest = new Map<string, ChatRow[]>();
  const groupOf = order === 'TIME' ? timeGroup(now) : (row: ChatRow) => row.repository ?? NO_REPOSITORY;
  for (const row of rows) {
    if (row.state === 'NEEDS_PERSON' && row.id !== open) needs.push(row);
    else if (row.pinned) pinned.push(row);
    else {
      const label = groupOf(row);
      const group = rest.get(label);
      if (group) group.push(row);
      else rest.set(label, [row]);
    }
  }
  const others = [...rest].map(([label, members]) => ({ label, rows: members }));
  const last = ({ label }: ChatGroup) => Number(label === NO_REPOSITORY || label === NO_PROJECT);
  if (order === 'REPOSITORY') others.sort((left, right) => last(left) - last(right) || left.label.localeCompare(right.label));
  return [
    { label: NEEDS_YOU, rows: needs },
    { label: PINNED, rows: pinned.sort((left, right) => left.pinned! - right.pinned!) },
    ...others
  ].filter((group) => group.rows.length);
}

function timeGroup(now: Date): (row: ChatRow) => string {
  const start = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).toISOString();
  const [today, yesterday, week] = [start(0), start(1), start(7)];
  return ({ at }) => (at >= today! ? 'Today' : at >= yesterday! ? 'Yesterday' : at >= week! ? 'Last 7 days' : 'Older');
}

/**
 * The groups as they stand while the person's pointer or keys are on the list: every row keeps its
 * place and shows its new state there. One that is gone leaves, and one that is new waits, unless it is
 * the chat that the person opens.
 */
export function heldGroups(shown: readonly ChatGroup[], next: readonly ChatGroup[], open: string | undefined): ChatGroup[] {
  const now = new Map(next.flatMap((group) => group.rows.map((row) => [row.id, row] as const)));
  if (open && now.has(open) && !shown.some((group) => group.rows.some((row) => row.id === open))) return [...next];
  return shown.map((group) => ({ ...group, rows: group.rows.flatMap((row) => now.get(row.id) ?? []) })).filter((group) => group.rows.length);
}

/** `next` with every row that did not change as it was, so only the others are drawn again. */
export function keepRows(before: readonly ChatRow[], next: readonly ChatRow[]): ChatRow[] {
  const known = new Map(before.map((row) => [row.id, row]));
  return next.map((row) => {
    const same = known.get(row.id);
    return same && JSON.stringify(same) === JSON.stringify(row) ? same : row;
  });
}

export interface ChatNotice {
  taskId: string;
  title: string;
  body: string;
}

/** What is worth a word outside the app since the list was last read: a chat that now needs the person, or whose turn ended unseen. */
export function chatNotices(before: readonly ChatListEntry[], after: readonly ChatListEntry[], seen: (taskId: string) => boolean): ChatNotice[] {
  const known = new Map(before.map((entry) => [entry.taskId, entry]));
  return after.flatMap((entry) => {
    const earlier = known.get(entry.taskId);
    if (!earlier || seen(entry.taskId)) return [];
    const needs = entry.state === 'NEEDS_PERSON' && (earlier.state !== 'NEEDS_PERSON' || earlier.needs !== entry.needs) ? needsWords(entry) : undefined;
    const ended = earlier.state === 'WORKING' && entry.state === 'QUIET' && entry.unread ? 'Finished' : undefined;
    const body = needs ?? ended;
    return body ? [{ taskId: entry.taskId, title: entry.title, body }] : [];
  });
}
