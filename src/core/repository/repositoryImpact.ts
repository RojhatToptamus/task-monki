import type { RepositoryImpact, TaskSnapshot } from '../../shared/contracts';

const ACTIVE_RUN_STATUSES = new Set([
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING',
  'RECOVERY_REQUIRED'
]);

export function selectRepositoryImpact(
  snapshot: TaskSnapshot,
  repositoryId: string
): RepositoryImpact {
  const taskIds = new Set(
    snapshot.tasks
      .filter((task) => task.repositoryId === repositoryId)
      .map((task) => task.id)
  );
  const activeRunCount = snapshot.runs.filter(
    (run) => taskIds.has(run.taskId) && ACTIVE_RUN_STATUSES.has(run.status)
  ).length;
  return {
    repositoryId,
    taskCount: snapshot.tasks.filter((task) => taskIds.has(task.id) && !task.botCheckout).length,
    activeRunCount,
    blockingReason:
      activeRunCount > 0
        ? 'An agent is working in this project. Stop it first.'
        : undefined
  };
}
