import type { TaskKind } from '../../shared/collab/domain';
import type { Board, TaskLocationValue, WorkflowPhase } from '../../shared/contracts';
import type { Tone as TaskTone } from './viewTypes';
import { selectBoardTasks } from './boards';
import { attentionStatus } from './teamDriving';
import { teamRequestNote, teamTaskStatus } from './teamRequests';
import { runnerStateWords, strandedStatus, teamPhaseStatus, type TeamTaskSource } from './team';
import { describeTaskAttention, isAttentionTask, type TaskAttentionDescriptor } from './taskAttention';
import {
  BOARD_COLUMNS,
  buildTaskCardVM,
  columnTasks,
  isTaskWorkInFlight,
  stateRestatesColumn,
  tasksForView,
  type BoardColumnDef,
  type NavView,
  type TaskCardOptions,
  type TaskCardSource,
  type TaskCardVM
} from './taskView';

/** A task the hub's directory lists for the person: on a runner, read through the hub. */
/** `kind`: a runner's Design, which the directory lists beside its tasks, is no task of the board's. */
export type RunnerTaskSource = TeamTaskSource & { organizationId?: string; kind?: TaskKind; host: { hostId: string } };

/**
 * One task in the app's lists, wherever it lives: a task on this computer, with everything the
 * app records, or a task on a runner, with only what the hub's directory says of it. A task is
 * named by its host and its id: This computer's host id is `local`.
 */
export type ListedTask =
  | { location: 'LOCAL'; id: string; hostId: 'local'; task: TaskCardSource }
  | { location: 'RUNNER'; id: string; hostId: string; task: RunnerTaskSource };

/**
 * The app's one list, for every root: This computer's tasks from its board snapshot where
 * the app has This computer, then the tasks the hub's directory shares with the person.
 */
export function boardTasks(sources: { local?: readonly TaskCardSource[]; directory?: readonly RunnerTaskSource[] }): ListedTask[] {
  return [
    ...(sources.local ?? []).map((task): ListedTask => ({ location: 'LOCAL', id: task.id, hostId: 'local', task })),
    ...(sources.directory ?? []).filter((task) => task.kind !== 'DESIGN')
      .map((task): ListedTask => ({ location: 'RUNNER', id: task.taskId, hostId: task.host.hostId, task }))
  ];
}

/** Whether the tasks shown hold both locations: only then does a card say where its task lives. */
export function listMixesLocations(items: readonly ListedTask[]): boolean {
  return new Set(items.map((item) => item.location)).size > 1;
}

const locals = (items: readonly ListedTask[]) =>
  items.flatMap((item) => (item.location === 'LOCAL' ? [item.task] : []));
const runners = (items: readonly ListedTask[]) =>
  items.filter((item): item is Extract<ListedTask, { location: 'RUNNER' }> => item.location === 'RUNNER');

/**
 * The phase a runner task is listed under, from the directory. One the hub reserved before its
 * runner applied it has none yet: it waits to start, so it lists as Backlog.
 */
function runnerPhase(task: RunnerTaskSource): WorkflowPhase {
  return task.workflowPhase ?? 'BACKLOG';
}

/**
 * A board column's tasks: this computer's by their projection, newest first, then the runners' by
 * the phase their directory entry carries, in the hub's order (the directory has no times).
 */
export function listColumn(items: readonly ListedTask[], column: BoardColumnDef): ListedTask[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return [
    ...columnTasks(locals(items), column).map((task) => byId.get(task.id)!),
    ...runners(items).filter((item) => column.phases.includes(runnerPhase(item.task)))
  ];
}

/** What is archived rests beside the lists, and in them only where a saved view asks for it. */
export function partArchived(items: readonly ListedTask[], board?: Board): { items: ListedTask[]; archived: ListedTask[] } {
  if (board?.workflowPhases.includes('ARCHIVED')) return { items: [...items], archived: [] };
  const isArchived = (item: ListedTask) => item.task.workflowPhase === 'ARCHIVED';
  return { items: items.filter((item) => !isArchived(item)), archived: items.filter(isArchived) };
}

/** The finished tasks on this computer that go to the archive together, and those of them that an agent still works on, which stay. */
export function archivable(done: readonly ListedTask[]): { ids: string[]; working: number } {
  const finished = locals(done).filter((task) => task.workflowPhase !== 'ARCHIVED');
  const free = finished.filter((task) => !isTaskWorkInFlight(task));
  return { ids: free.map((task) => task.id), working: finished.length - free.length };
}

/** Running, In review and Done: a runner task by its phase, as its board column has it. */
const VIEW_COLUMN: Partial<Record<NavView, BoardColumnDef['key']>> = { active: 'progress', review: 'review', done: 'done' };

export function listView(items: readonly ListedTask[], view: NavView): ListedTask[] {
  const local = tasksForView(locals(items), view);
  const byId = new Map(items.map((item) => [item.id, item]));
  const column = BOARD_COLUMNS.find((candidate) => candidate.key === VIEW_COLUMN[view]);
  return [
    ...local.map((task) => byId.get(task.id)!),
    ...runners(items).filter((item) => !column || column.phases.includes(runnerPhase(item.task)))
  ];
}

/** A saved view's tasks: its locations, then its repositories (this computer's) and phases. */
export function selectBoardItems(items: readonly ListedTask[], board: Board | undefined): ListedTask[] {
  if (!board) return [...items];
  const locations = new Set<TaskLocationValue>(board.locations);
  const held = items.filter((item) => locations.size === 0 || locations.has(item.location));
  const local = new Set(selectBoardTasks(locals(held), board).map((task) => task.id));
  return held.filter((item) => item.location === 'LOCAL'
    ? local.has(item.id)
    // A runner task is in none of this computer's repositories; a view naming some holds none of them.
    : board.repositoryIds.length === 0 && (board.workflowPhases.length === 0 || board.workflowPhases.includes(runnerPhase(item.task))));
}

export interface ListedCardVM extends TaskCardVM {
  location: TaskLocationValue;
  /** A Runner card's place, where a local card names its repository: its runner, and its state word while away. */
  runner?: RunnerPlaceVM;
}

/** Where a Runner task runs, as a list names it: the runner, and while it is away its state word. */
export interface RunnerPlaceVM {
  name: string;
  state?: string;
}

/**
 * A Runner task's place in a list: named where the list mixes locations, and always while its runner
 * is away, with the state word after its name (one vocabulary, DESIGN.md §5).
 */
export function runnerPlace(task: Pick<TeamTaskSource, 'host'>, mixed: boolean, now = new Date()): RunnerPlaceVM | undefined {
  const away = task.host.state !== 'ONLINE';
  if (!away && !mixed) return undefined;
  return { name: task.host.name, ...(away ? { state: runnerStateWords(task.host, now) } : {}) };
}

/**
 * A card for either location. A runner task's word is its directory's: the agent waiting
 * on its driver, a request waiting on this person, or its phase. Its runner is named where a
 * local card names its repository: when the view mixes locations, and always while it is offline.
 */
/**
 * A runner task's word, on its card and on its page when the page has no detail: until it is
 * archived, that its revoked runner took it out of reach (nothing of it moves again); else what waits
 * on the person (the agent's request, a request), else its phase.
 */
export function teamCardStatus(task: Pick<TeamTaskSource, 'attention' | 'workflowPhase' | 'requests' | 'host'>): { label: string; tone: TaskTone } {
  return strandedStatus(task) ?? attentionStatus(task.attention) ?? teamTaskStatus(teamPhaseStatus(task.workflowPhase), task.requests);
}

export function listedCardVM(
  item: ListedTask,
  options: TaskCardOptions & { mixed: boolean }
): ListedCardVM {
  if (item.location === 'LOCAL') {
    // In a view mixing locations, a local card names its repository, as a runner card its runner.
    return { ...buildTaskCardVM(item.task, { ...options, showRepo: options.showRepo || options.mixed }), location: 'LOCAL' };
  }
  const task = item.task;
  const status = teamCardStatus(task);
  const place = runnerPlace(task, options.mixed);
  // The phase's word is its lane's name ("Backlog / Ready", "Review"), which the lane already says.
  const lane = BOARD_COLUMNS.find((column) => column.key === options.columnKey);
  return {
    id: item.id,
    title: task.title,
    meta: undefined,
    ...(place ? { runner: place } : {}),
    repositoryId: '',
    stateLabel: status.label,
    stateTone: status.tone,
    stateInFlight: false,
    showState: status.label !== lane?.label && !stateRestatesColumn(status.label, options.columnKey),
    archived: task.workflowPhase === 'ARCHIVED',
    location: 'RUNNER'
  };
}

/**
 * What a task waits on this person for, wherever it lives. A runner task waits on its driver
 * when its agent asks, and on anyone with a request waiting for their decision or check.
 */
export function listedAttention(item: ListedTask, personId: string | undefined): TaskAttentionDescriptor | undefined {
  if (item.location === 'LOCAL') return describeTaskAttention(item.task);
  const task = item.task;
  if (task.attention && personId && task.driver?.personId === personId) {
    return task.attention === 'NEEDS_INPUT'
      ? { label: 'Needs input', kind: 'question', tone: 'warning' }
      : { label: 'Needs approval', kind: 'approval', tone: 'warning' };
  }
  // A request waiting on the driver is a raised hand; the author's own to check reads as a review.
  const request = teamRequestNote(task.requests);
  if (request) return { label: request.label, kind: task.requests.toCheck > 0 ? 'review' : 'request', tone: 'warning' };
  return undefined;
}

/** What the bots of this computer ask in the Inbox themselves, and their tasks that ask nothing there. */
export interface InboxOfBots<Wait = unknown> { waits: readonly Wait[]; quiet: ReadonlySet<string> }

/** How many things wait on the person, in both locations: the number of the Inbox in the rail. */
export const countInbox = (items: readonly ListedTask[], personId: string | undefined, bots?: InboxOfBots): number => listInbox(items, personId, bots).length + (bots?.waits.length ?? 0);

/** The tasks waiting on the person, this computer's first as the app orders them, then the runners'. */
export function listInbox(items: readonly ListedTask[], personId: string | undefined, bots?: InboxOfBots): ListedTask[] {
  return items.filter((item) => item.location === 'LOCAL' ? isAttentionTask(item.task) && !bots?.quiet.has(item.id) : Boolean(listedAttention(item, personId)));
}

/** One thing in the Inbox: what a bot asks, or a task. */
export type InboxEntry<Wait> = { key: string; wait: Wait; item?: undefined } | { key: string; item: ListedTask; wait?: undefined };

/** What the first card leads with, and what stands under it in rows. */
export interface InboxOrder<Wait> {
  lead: InboxEntry<Wait>;
  groups: ReadonlyArray<{ name: string; entries: ReadonlyArray<InboxEntry<Wait>> }>;
}

/**
 * One thing leads the Inbox: the first that asks, or else the first of the rest. What led it (`led`) goes on to lead while it
 * waits, so nothing takes its place under the hands of the person. The others stand by what they want: an answer, a look, or the last step.
 */
export function inboxOrder<Wait extends { key: string; question?: unknown }>(
  items: readonly ListedTask[], personId: string | undefined, bots: InboxOfBots<Wait> | undefined, led?: string
): InboxOrder<Wait> | undefined {
  const asks: InboxEntry<Wait>[] = [];
  const looks: InboxEntry<Wait>[] = [];
  const ends: InboxEntry<Wait>[] = [];
  for (const wait of bots?.waits ?? []) (wait.question ? asks : ends).push({ key: wait.key, wait });
  for (const item of listInbox(items, personId, bots)) {
    const { kind } = listedAttention(item, personId)!;
    (kind === 'finish' ? ends : kind === 'approval' || kind === 'question' || kind === 'request' ? asks : looks).push({ key: item.id, item });
  }
  const all = [...asks, ...looks, ...ends];
  const lead = all.find(({ key }) => key === led) ?? all[0];
  if (!lead) return undefined;
  const groups = [{ name: 'Also waiting for you', entries: asks }, { name: 'To look at', entries: looks }, { name: 'To finish', entries: ends }]
    .map(({ name, entries }) => ({ name, entries: entries.filter((entry) => entry !== lead) })).filter(({ entries }) => entries.length);
  return { lead, groups };
}
