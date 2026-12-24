import type { GitSnapshotRecord, Task, WorktreeRecord } from '../../shared/contracts';
import { HANDOFF_COMMIT_LIMIT, type HandoffEvidence } from '../../shared/promptTemplates';
import { listTaskCommits } from '../git/TaskCommits';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';

/**
 * What Task Monki observed of the task's work, for the first prompt of a session that starts
 * without its conversation: the branch's commits since the base as Git lists them now,
 * how its last turn ended, and the checks last observed on its pull request. Only records Task
 * Monki keeps itself, never what a person or an agent said.
 */
export async function readHandoffEvidence(
  store: SqliteTaskStore,
  task: Pick<Task, 'id' | 'currentRunId' | 'currentIterationId'>,
  worktree: Pick<WorktreeRecord, 'worktreePath'>,
  gitSnapshot: Pick<GitSnapshotRecord, 'baseSha' | 'headSha'>
): Promise<HandoffEvidence> {
  const detail = await store.getTaskDetail(task.id);
  const lastTurn = task.currentRunId ? detail.runs.find((run) => run.id === task.currentRunId) : undefined;
  const checks = detail.ciRollups
    .filter((rollup) => rollup.iterationId === task.currentIterationId)
    .reduce<(typeof detail.ciRollups)[number] | undefined>((latest, rollup) => (!latest || rollup.observedAt > latest.observedAt ? rollup : latest), undefined);
  const commits = gitSnapshot.baseSha && gitSnapshot.headSha
    ? await listTaskCommits(worktree.worktreePath, gitSnapshot.baseSha, gitSnapshot.headSha, HANDOFF_COMMIT_LIMIT)
      .then(({ commits: listed, total }) => ({ total, listed: listed.map(({ sha, subject }) => ({ sha, subject })) }), () => undefined)
    : undefined;
  return {
    ...(commits ? { commits } : {}),
    ...(lastTurn ? { lastTurn: { status: lastTurn.status, recoveryState: lastTurn.recoveryState } } : {}),
    ...(checks ? { checks } : {})
  };
}
