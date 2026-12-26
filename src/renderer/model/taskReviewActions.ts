import type { GitSnapshotRecord, RunRecord, Task, WorktreeRecord } from '../../shared/contracts';
import { startsFromExistingWork } from '../../shared/promptTemplates';
import { isTurnUnderWay } from '../../shared/chat';
import { isImplementationRunMode } from '../../shared/contracts';
import { isCompletedCurrentImplementationRun } from './nextAction';
import { isClosedPhase, isReviewPhase } from './taskPhase';

export function canReviewExistingWork(task: Task, worktree?: WorktreeRecord): boolean {
  return startsFromExistingWork(task, worktree) && !task.currentRunId &&
    task.projection.worktree === 'PRESENT' &&
    !['CONFLICTED', 'UNAVAILABLE', 'UNKNOWN'].includes(task.projection.git);
}

export function shouldShowMoveToReviewHeaderAction(
  task: Pick<Task, 'currentRunId' | 'workflowPhase' | 'projection'>,
  run: Pick<RunRecord, 'id' | 'mode' | 'status'> | undefined
): boolean {
  return (
    isCompletedCurrentImplementationRun(task, run) &&
    !isReviewPhase(task.workflowPhase) &&
    !isClosedPhase(task.workflowPhase)
  );
}

/**
 * Whether the person can take what a turn left into Review although it was stopped or failed: it changed files, and
 * the host moves the task on their word alone.
 */
export function canMoveUnfinishedWorkToReview(
  task: Pick<Task, 'currentRunId' | 'workflowPhase'>,
  run: Pick<RunRecord, 'id' | 'mode' | 'status'> | undefined,
  git: Pick<GitSnapshotRecord, 'committedDiffFileCount' | 'workingDiffFileCount'> | undefined
): boolean {
  return Boolean(
    run && run.id === task.currentRunId && isImplementationRunMode(run.mode) && run.status !== 'COMPLETED' && !isTurnUnderWay(run.status) &&
    !isReviewPhase(task.workflowPhase) && !isClosedPhase(task.workflowPhase) &&
    git && git.committedDiffFileCount + git.workingDiffFileCount > 0
  );
}
