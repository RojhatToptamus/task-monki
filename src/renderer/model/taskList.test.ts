import { describe, expect, it } from 'vitest';
import { createInitialProjection, type Board, type Task, type WorkflowPhase } from '../../shared/contracts';
import {
  boardTasks,
  listColumn,
  listCounts,
  listedAttention,
  listedCardVM,
  listInbox,
  listMixesLocations,
  listView,
  selectBoardItems,
  type RunnerTaskSource
} from './taskList';
import { BOARD_COLUMNS } from './taskView';

const column = (key: string) => BOARD_COLUMNS.find((candidate) => candidate.key === key)!;
const runnerTask = (taskId: string, overrides: Partial<RunnerTaskSource> = {}): RunnerTaskSource => ({
  taskId, title: taskId, workflowPhase: 'IN_PROGRESS', createdBy: null, driver: null,
  host: { hostId: 'linux-runner', name: 'linux-runner', state: 'ONLINE', lastSeenAt: null }, requests: { waiting: 0, toCheck: 0 }, attention: null, ...overrides
});

describe('one list of tasks on this computer and on runners', () => {
  // The hub's directory lists a runner's Design beside its tasks; the board, the inbox and the counts do not.
  it('lists no runner\'s Design among the tasks', () => {
    const items = boardTasks({ directory: [runnerTask('runner-task'), runnerTask('runner-design', { kind: 'DESIGN', workflowPhase: 'READY', attention: 'NEEDS_INPUT' })] });
    expect(items.map((item) => item.id)).toEqual(['runner-task']);
    expect(listInbox(items, undefined).map((item) => item.id)).not.toContain('runner-design');
  });

  it('lists runner tasks by the phase their directory entry carries, after this computer\'s, in each view', () => {
    const items = [
      ...boardTasks({ local: [localTask('local-review', 'REVIEW'), localTask('local-ready', 'READY')] }),
      ...boardTasks({ directory: [runnerTask('runner-review', { workflowPhase: 'IN_REVIEW' }), runnerTask('runner-reserved', { workflowPhase: null }), runnerTask('runner-archived', { workflowPhase: 'ARCHIVED' })] })
    ];
    // Each entry is named by its host and its id; a board without This computer, as the browser's, holds the directory alone.
    expect(items.map((item) => item.hostId)).toEqual(['local', 'local', 'linux-runner', 'linux-runner', 'linux-runner']);
    expect(boardTasks({ directory: [runnerTask('runner-review')] }).map((item) => item.location)).toEqual(['RUNNER']);
    expect(listColumn(items, column('review')).map((item) => item.id)).toEqual(['local-review', 'runner-review']);
    // A task the hub reserved before its runner applied it waits to start.
    expect(listColumn(items, column('ready')).map((item) => item.id)).toEqual(['local-ready', 'runner-reserved']);
    expect(listView(items, 'review').map((item) => item.id)).toEqual(['local-review', 'runner-review']);
    expect(listView(items, 'done').map((item) => item.id)).toEqual(['runner-archived']);
  });

  it('says where a task lives only in a view that mixes both, and a runner that is offline always', () => {
    const [runner] = boardTasks({ directory: [runnerTask('runner')] });
    const [local] = boardTasks({ local: [localTask('local', 'IN_PROGRESS')] });
    expect(listMixesLocations([runner!])).toBe(false);
    expect(listMixesLocations([runner!, local!])).toBe(true);
    expect(listedCardVM(runner!, { mixed: false }).runner).toBeUndefined();
    expect(listedCardVM(runner!, { mixed: true }).runner).toEqual({ name: 'linux-runner' });
    expect(listedCardVM(local!, { mixed: true, repositoryName: 'billing', showRepo: false }).meta).toBe('billing');
    // Away, its runner is named whatever the view, its state word after its name.
    const [offline] = boardTasks({ directory: [runnerTask('offline', { host: { hostId: 'linux-runner', name: 'linux-runner', state: 'OFFLINE', offline: 'STOPPED', lastSeenAt: null } })] });
    expect(listedCardVM(offline!, { mixed: false }).runner).toEqual({ name: 'linux-runner', state: 'Stopped' });
  });

  it('names a runner task\'s state from the directory: its agent waiting, a request, or its phase', () => {
    const vm = (overrides: Partial<RunnerTaskSource>) => listedCardVM(boardTasks({ directory: [runnerTask('one', overrides)] })[0]!, { mixed: false });
    expect(vm({}).stateLabel).toBe('In progress');
    expect(vm({ attention: 'NEEDS_APPROVAL' }).stateLabel).toBe('Needs approval');
    expect(vm({ requests: { waiting: 1, toCheck: 0 } }).stateLabel).toBe('1 request waiting');
    // The lane, or the view, already says the phase; another word for it still shows.
    const inLane = (workflowPhase: WorkflowPhase, columnKey: string, overrides: Partial<RunnerTaskSource> = {}) =>
      listedCardVM(boardTasks({ directory: [runnerTask('one', { workflowPhase, ...overrides })] })[0]!, { mixed: false, columnKey }).showState;
    expect([inLane('IN_PROGRESS', 'progress'), inLane('BACKLOG', 'ready'), inLane('REVIEW', 'review'), inLane('DONE', 'done')]).toEqual([false, false, false, false]);
    expect([inLane('ARCHIVED', 'done'), inLane('REVIEW', 'review', { attention: 'NEEDS_APPROVAL' })]).toEqual([true, true]);
  });

  it('counts what waits on the person in both kinds: a runner task\'s agent only for its driver, a request for anyone', () => {
    const items = [
      ...boardTasks({ local: [{ ...localTask('local-approval', 'IN_PROGRESS'), projection: { ...createInitialProjection('2026-10-01T00:00:00.000Z'), agentRun: 'AWAITING_APPROVAL' } }] }),
      ...boardTasks({ directory: [
        runnerTask('driven-by-me', { attention: 'NEEDS_INPUT', driver: { personId: 'usr_sam', displayName: 'Sam' } }),
        runnerTask('driven-by-dana', { attention: 'NEEDS_APPROVAL', driver: { personId: 'usr_dana', displayName: 'Dana' } }),
        runnerTask('request', { requests: { waiting: 0, toCheck: 1 } })
      ] })
    ];
    expect(listInbox(items, 'usr_sam').map((item) => item.id)).toEqual(['local-approval', 'driven-by-me', 'request']);
    expect(listCounts(items, 'usr_sam').inbox).toBe(3);
    expect(listedAttention(items[1]!, 'usr_sam')).toMatchObject({ label: 'Needs input', kind: 'question' });
    expect(listedAttention(items[3]!, 'usr_sam')).toMatchObject({ label: 'Ready to check', kind: 'review' });
    // A teammate's request waiting on the driver is a raised hand, not the agent's question.
    const [waiting] = boardTasks({ directory: [runnerTask('waiting', { requests: { waiting: 2, toCheck: 0 } })] });
    expect(listedAttention(waiting!, 'usr_sam')).toMatchObject({ label: '2 requests waiting', kind: 'request' });
  });

  it('holds a saved view\'s locations, and keeps runner tasks out of a view that names this computer\'s repositories', () => {
    const items = [
      ...boardTasks({ local: [localTask('local', 'READY', 'repository-a')] }),
      ...boardTasks({ directory: [runnerTask('runner', { workflowPhase: 'READY' })] })
    ];
    const board = (overrides: Partial<Board>): Board => ({
      id: 'view', name: 'View', color: 'NEUTRAL', repositoryIds: [], workflowPhases: [], locations: [], createdAt: '', updatedAt: '', ...overrides
    });
    const ids = (overrides: Partial<Board>) => selectBoardItems(items, board(overrides)).map((item) => item.id);
    expect(ids({})).toEqual(['local', 'runner']);
    expect(ids({ locations: ['RUNNER'] })).toEqual(['runner']);
    expect(ids({ locations: ['LOCAL'] })).toEqual(['local']);
    expect(ids({ repositoryIds: ['repository-a'] })).toEqual(['local']);
    expect(ids({ workflowPhases: ['IN_REVIEW'] })).toEqual([]);
    expect(ids({ workflowPhases: ['READY'], locations: ['RUNNER'] })).toEqual(['runner']);
  });
});

function localTask(id: string, workflowPhase: Task['workflowPhase'], repositoryId = 'repository-a'): Task {
  return {
    id, kind: 'NORMAL', title: id, prompt: '', repositoryId, runtimeId: 'codex', workflowPhase, resolution: 'NONE',
    completionPolicy: 'MANUAL', phaseVersion: 1, agentSettings: {}, projection: createInitialProjection('2026-10-01T00:00:00.000Z'),
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: `2026-10-0${id.length % 9 + 1}T00:00:00.000Z`
  } as Task;
}
