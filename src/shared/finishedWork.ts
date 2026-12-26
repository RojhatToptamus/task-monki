import { isTurnUnderWay } from './chat';
import { isImplementationRunMode, type RunRecord, type Task } from './contracts';

/**
 * The turn whose finished work a task holds: the last completed one of its main chat in this iteration. A later turn
 * that was stopped or failed earned nothing of its own, and takes nothing of this one's away.
 */
export function lastCompletedTurn(task: Pick<Task, 'currentIterationId'>, runs: readonly RunRecord[]): RunRecord | undefined {
  return runs
    .filter((run) => isImplementationRunMode(run.mode) && run.status === 'COMPLETED' && run.iterationId === task.currentIterationId)
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt > last.startedAt ? run : last), undefined);
}

/**
 * Whether a task in `phase` holds finished work after `run`, its current turn. A completed turn is one. In Review the
 * work stands however the turn ended: a turn that changes a file moves the task out of Review (`TURN_FILES_CHANGED`),
 * so one that ended there left the work as it was, or the person moved the task there with what the turn left.
 */
export function holdsFinishedWork(phase: Task['workflowPhase'], run: Pick<RunRecord, 'mode' | 'status'> | undefined): boolean {
  if (!run || !isImplementationRunMode(run.mode)) return false;
  return run.status === 'COMPLETED' || ((phase === 'REVIEW' || phase === 'IN_REVIEW') && !isTurnUnderWay(run.status));
}
