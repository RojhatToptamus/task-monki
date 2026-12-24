import type { AgentRuntimeRunRecord, AgentRuntimeSessionRecord } from '../../shared/agentRuntime';
import { effectiveConnectionId } from '../../shared/connections';

/** What a connection is used by now: the turns Disconnect stops, and the tasks Forget would orphan. */
export interface ConnectionUsage {
  /** Turns running on the connection, any owner's. */
  runningTurns: number;
  /** Turns whose recovery waits, which hold their agent on as running ones do. */
  recoveringTurns: number;
  /** Their runs, by owner, for each owner's own Stop. */
  runningRuns: RunningConnectionRun[];
  /** Unarchived tasks with a session on the connection. */
  unarchivedTasks: number;
}

/** A turn under way on a connection, with what its owner's own Stop needs. */
export interface RunningConnectionRun {
  runId: string;
  /** A task's turn, which Stop ends as the task's Stop does. */
  taskId?: string;
  ownerKind?: AgentRuntimeRunRecord['owner']['kind'];
  /** A refinement's request, which its own cancel ends. */
  requestId?: string;
}

/** Statuses whose turn is under way, which Disconnect stops. */
export const RUNNING_RUNTIME_STATUSES: ReadonlySet<AgentRuntimeRunRecord['status']> = new Set([
  'QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING'
]);

/** Statuses whose run holds its agent on: those under way, and those whose recovery waits. */
export const HOLDING_RUNTIME_STATUSES: ReadonlySet<AgentRuntimeRunRecord['status']> = new Set([...RUNNING_RUNTIME_STATUSES, 'RECOVERY_REQUIRED']);

/** Each connection's usage, from the runtime store's records and the tasks' phases. */
export function connectionUsage(
  state: { sessions: readonly AgentRuntimeSessionRecord[]; runs: readonly AgentRuntimeRunRecord[] },
  taskPhase: (taskId: string) => string | undefined
): Map<string, ConnectionUsage> {
  const usage = new Map<string, ConnectionUsage>();
  const entry = (connectionId: string) => {
    let value = usage.get(connectionId);
    if (!value) usage.set(connectionId, value = { runningTurns: 0, recoveringTurns: 0, runningRuns: [], unarchivedTasks: 0 });
    return value;
  };
  const sessions = new Map(state.sessions.map((session) => [session.id, session]));
  const tasksBy = new Map<string, Set<string>>();
  for (const session of state.sessions) {
    if (session.owner.kind !== 'TASK') continue;
    const connectionId = effectiveConnectionId(session.runtimeId, session.connectionId);
    const tasks = tasksBy.get(connectionId) ?? new Set<string>();
    tasks.add(session.owner.taskId);
    tasksBy.set(connectionId, tasks);
  }
  for (const [connectionId, tasks] of tasksBy) {
    entry(connectionId).unarchivedTasks = [...tasks].filter((taskId) => {
      const phase = taskPhase(taskId);
      return phase !== undefined && phase !== 'ARCHIVED';
    }).length;
  }
  for (const run of state.runs) {
    if (!HOLDING_RUNTIME_STATUSES.has(run.status)) continue;
    const session = sessions.get(run.sessionId);
    if (!session) continue;
    const value = entry(effectiveConnectionId(session.runtimeId, session.connectionId));
    if (!RUNNING_RUNTIME_STATUSES.has(run.status)) {
      value.recoveringTurns += 1;
      continue;
    }
    value.runningTurns += 1;
    value.runningRuns.push({
      runId: run.id,
      ownerKind: run.owner.kind,
      ...(run.owner.kind === 'TASK' ? { taskId: run.owner.taskId } : {}),
      ...(run.owner.kind === 'PROMPT_REFINEMENT' ? { requestId: run.owner.requestId } : {})
    });
  }
  return usage;
}
