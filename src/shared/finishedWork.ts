import { isTurnUnderWay } from './chat';
import { isImplementationRunMode, type RunRecord, type Task, type WorktreeRecord } from './contracts';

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
 * The turn whose words say best what the work is about: of those that `lastCompletedTurn` chooses from, the one that
 * changed the most lines. The last turn often only answers a question or repairs a detail.
 */
export function summaryTurn(task: Pick<Task, 'currentIterationId'>, runs: readonly RunRecord[]): RunRecord | undefined {
  const lines = (run: RunRecord) => (run.changes ? run.changes.additions + run.changes.deletions : 0);
  return runs
    .filter((run) => isImplementationRunMode(run.mode) && run.status === 'COMPLETED' && run.iterationId === task.currentIterationId && (run.finalMessage?.trim() || run.finalArtifactId))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .reduce<RunRecord | undefined>((most, run) => (!most || lines(run) >= lines(most) ? run : most), undefined);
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

/** Whether a task's folder can go while the task stays: its work is over, or merged, and the folder is Task Monki's own. */
export function canRemoveWorktree(task: Pick<Task, 'kind' | 'workflowPhase' | 'projection'>, worktree: Pick<WorktreeRecord, 'ownership' | 'status'> | undefined): boolean {
  const { merge, githubPullRequest } = task.projection;
  const over = ['DONE', 'CANCELED', 'ARCHIVED'].includes(task.workflowPhase) || merge === 'MERGED' || githubPullRequest === 'MERGED';
  return task.kind === 'NORMAL' && over && worktree?.ownership === 'MANAGED' && worktree.status === 'PRESENT';
}

/** The files that a sentence names; the rest are counted. */
const NAMED_FILES = 3;

/** Files in a sentence: `.env, data/ and 2 more`. */
export function filesNamed(files: readonly string[]): string {
  const names = files.length > NAMED_FILES ? [...files.slice(0, NAMED_FILES), `${files.length - NAMED_FILES} more`] : [...files];
  const last = names.pop() ?? '';
  return `${names.length ? `${names.join(', ')} and ` : ''}${last}`;
}

/** The same, with the words for files that are in the folder and in no commit. */
export function ignoredFilesNamed(files: readonly string[]): string {
  return `${filesNamed(files)}, which Git ignores`;
}
