import type { TaskDetailSnapshot } from '../../shared/contracts';
import { lastCompletedTurn } from '../../shared/finishedWork';
import type { TaskDetailPage } from '../../shared/taskDetailPage';

export type { TaskDetailPage, TaskDetailPaging } from '../../shared/taskDetailPage';

export interface TaskDetailPageOptions {
  /** The page ends just before this run; absent means the latest runs. */
  beforeRunId?: string;
  /** Runs per page. */
  runs?: number;
  /** Serialized size the page stays under; the window shrinks to fit. */
  maxBytes?: number;
  /** Task-level events (those of no run) kept, newest first. */
  taskEvents?: number;
}

const DEFAULT_RUNS = 12;
const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_TASK_EVENTS = 200;
/** Task-level events the task page reads its state from, kept on every page whatever their age. */
const DURABLE_TASK_EVENTS: ReadonlySet<string> = new Set(['PR_REPLIES_POSTED']);

/**
 * A bounded window of a task's detail: whole runs, newest first, with everything recorded
 * for them, plus the task's own records. Records of runs outside the window are left out;
 * `olderBeforeRunId` fetches the next older window. The window shrinks until the page fits
 * `maxBytes`; a single run larger than that keeps its newest agent items.
 */
export function pageTaskDetail(snapshot: TaskDetailSnapshot, options: TaskDetailPageOptions = {}): TaskDetailPage {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const ordered = [...snapshot.runs].sort((left, right) => runTime(left).localeCompare(runTime(right)));
  const end = options.beforeRunId ? ordered.findIndex((run) => run.id === options.beforeRunId) : ordered.length;
  if (end < 0) throw new Error('That run is not part of this task.');
  const taskEvents = snapshot.events.filter((event) => !event.runId);
  // The newest task-level events, and every one the page reads lasting state from: a discussion
  // answered long ago must not be offered again.
  const newest = new Set(taskEvents.slice(-(options.taskEvents ?? DEFAULT_TASK_EVENTS)));
  const keptTaskEvents = taskEvents.filter((event) => newest.has(event) || DURABLE_TASK_EVENTS.has(event.type));

  let count = Math.min(options.runs ?? DEFAULT_RUNS, end);
  for (;;) {
    const window = ordered.slice(end - count, end);
    let detail = windowDetail(snapshot, window, keptTaskEvents);
    let omittedAgentItems = 0;
    let bytes = byteLength(detail);
    if (bytes > maxBytes && count > 1) {
      count -= 1;
      continue;
    }
    if (bytes > maxBytes && window.length === 1) {
      ({ detail, omittedAgentItems } = trimAgentItems(detail, maxBytes));
      bytes = byteLength(detail);
    }
    const start = end - count;
    return {
      kind: 'FULL',
      detail,
      paging: {
        totalRuns: ordered.length,
        includedRuns: count,
        olderBeforeRunId: start > 0 ? ordered[start]!.id : null,
        omittedAgentItems,
        omittedTaskEvents: taskEvents.length - keptTaskEvents.length,
        bytes
      }
    };
  }
}

function windowDetail(
  snapshot: TaskDetailSnapshot,
  window: TaskDetailSnapshot['runs'],
  taskEvents: TaskDetailSnapshot['events']
): TaskDetailSnapshot {
  // Every page holds what the task's controls act on, however many turns, side questions or
  // previews came after it: the task's current run, which its steps name, the last completed one,
  // whose result it shows, and the current agent review with the one before it (what changed since), with their records and the worktree record
  // the review read.
  const review: { runId?: string; reviewedGitSnapshotId?: string } | undefined = snapshot.task.projection?.agentReview;
  const reviewRun = review?.runId ? snapshot.runs.find((run) => run.id === review.runId) : undefined;
  const reviews = snapshot.runs.filter((run) => run.mode === 'REVIEW').sort((left, right) => runTime(left).localeCompare(runTime(right)));
  const previousReview = reviewRun ? reviews[reviews.indexOf(reviewRun) - 1] : undefined;
  const currentRun = snapshot.task.currentRunId ? snapshot.runs.find((run) => run.id === snapshot.task.currentRunId) : undefined;
  const pinned = [currentRun, lastCompletedTurn(snapshot.task, snapshot.runs), reviewRun, previousReview].filter((run): run is TaskDetailSnapshot['runs'][number] => Boolean(run));
  const runs = [...window, ...pinned.filter((run, index) => !window.includes(run) && pinned.indexOf(run) === index)];
  const runIds = new Set(runs.map((run) => run.id));
  const allRunIds = new Set(snapshot.runs.map((run) => run.id));
  const sessionIds = new Set(runs.map((run) => run.sessionId).filter(Boolean));
  const snapshotIds = new Set([
    ...runs.flatMap((run) => [run.beforeGitSnapshotId, run.afterGitSnapshotId]),
    review?.reviewedGitSnapshotId
  ].filter(Boolean));
  const ofRun = <T extends { runId?: string | null }>(records: T[]) => records.filter((record) => !record.runId || runIds.has(record.runId));
  const ofSession = <T extends { sessionId?: string | null }>(records: T[]) =>
    records.filter((record) => !record.sessionId || sessionIds.has(record.sessionId));
  // The worktree as the clients read it now: the current iteration's newest snapshot, whichever
  // run recorded it, chosen by time (the store lists the newest first).
  const latestGitSnapshot = snapshot.gitSnapshots
    .filter((git) => git.iterationId === snapshot.task.currentIterationId)
    .reduce<TaskDetailSnapshot['gitSnapshots'][number] | undefined>((latest, git) => (!latest || git.capturedAt > latest.capturedAt ? git : latest), undefined);
  const agentItems = snapshot.agentItems.filter((item) => runIds.has(item.runId));
  const events = [...snapshot.events.filter((event) => event.runId && runIds.has(event.runId)), ...taskEvents];
  const included = {
    runs: runIds,
    agentItems: new Set(agentItems.map((item) => item.id)),
    events: new Set(events.map((event) => event.id))
  };
  return {
    ...snapshot,
    textExcerpts: snapshot.textExcerpts.filter((excerpt) => included[excerpt.collection].has(excerpt.recordId)),
    runs: snapshot.runs.filter((run) => runIds.has(run.id)),
    agentSessions: snapshot.agentSessions.filter((session) => sessionIds.has(session.id)),
    agentItems,
    agentPlanRevisions: ofRun(snapshot.agentPlanRevisions),
    agentUsageSnapshots: ofRun(snapshot.agentUsageSnapshots),
    agentSettingsObservations: ofRun(snapshot.agentSettingsObservations),
    agentSubagentObservations: ofSession(snapshot.agentSubagentObservations),
    interactionRequests: ofRun(snapshot.interactionRequests),
    artifacts: ofRun(snapshot.artifacts),
    // A message belongs to the turn that carries it. One that no turn on record carries, because it
    // waits, was not sent or its start was refused, stands on every page, and so does a review's request.
    chatMessages: snapshot.chatMessages.filter((message) =>
      !message.runId || runIds.has(message.runId) || !allRunIds.has(message.runId) || message.reviewRequest !== undefined
    ),
    gitSnapshots: snapshot.gitSnapshots.filter((git) => snapshotIds.has(git.id) || git === latestGitSnapshot),
    events
  };
}

/** Keeps the newest agent items of the page's single run that fit the budget. */
function trimAgentItems(detail: TaskDetailSnapshot, maxBytes: number): { detail: TaskDetailSnapshot; omittedAgentItems: number } {
  const withoutItems = byteLength({ ...detail, agentItems: [] });
  const kept: TaskDetailSnapshot['agentItems'] = [];
  let bytes = withoutItems;
  for (const item of [...detail.agentItems].reverse()) {
    const size = byteLength(item) + 1;
    if (bytes + size > maxBytes) break;
    kept.unshift(item);
    bytes += size;
  }
  const keptIds = new Set(kept.map((item) => item.id));
  return {
    detail: {
      ...detail,
      agentItems: kept,
      textExcerpts: detail.textExcerpts.filter((excerpt) => excerpt.collection !== 'agentItems' || keptIds.has(excerpt.recordId))
    },
    omittedAgentItems: detail.agentItems.length - kept.length
  };
}

/** Runs by start time; a run that has not started yet is the newest. */
function runTime(run: TaskDetailSnapshot['runs'][number]): string {
  return run.startedAt ?? '\uffff';
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}
