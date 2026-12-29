import type {
  GitSnapshotRecord,
  RunRecord,
  Task,
  TaskSnapshot,
  WorktreeRecord
} from '../../shared/contracts';
import {
  completionPolicyRequiresMerge,
  completionPolicyRequiresPassingChecks,
  isImplementationRunMode,
  verifiedChecksMatchMergeHead
} from '../../shared/contracts';
import { startsFromExistingWork } from '../../shared/promptTemplates';
import { UserFacingError } from '../../shared/userFacingError';

export const ACTIVE_AGENT_RUN_STATUSES: ReadonlySet<RunRecord['status']> = new Set([
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING',
  'RECOVERY_REQUIRED'
]);

export interface TaskTransitionEvidence {
  hasWorktree: boolean;
  worktreeOwnership?: 'MANAGED' | 'EXTERNAL';
  currentRun?: Pick<RunRecord, 'id' | 'mode' | 'status'>;
  hasGitSnapshot?: boolean;
  /** Whether the task's worktree differs from its base, committed or not. */
  hasTaskChanges?: boolean;
  gitStatus?: Task['projection']['git'];
  gitHeadSha?: string;
  gitDirtyFingerprint?: string;
  pullRequestStatus?: Task['projection']['githubPullRequest'];
  pullRequestHeadSha?: string;
  ciStatus?: Task['projection']['ciChecks'];
  ciHeadSha?: string;
  ciPullRequestNumber?: number;
  mergeStatus?: Task['projection']['merge'];
  mergeHeadSha?: string;
  mergePullRequestNumber?: number;
  /** For an archived task, the phase it was archived from (`phaseArchivedFrom`). */
  archivedFrom?: Task['workflowPhase'];
}

/** A bot's talk with the person is a task without work, and only the bot's own end takes it away. */
export const BOT_TALK_STAYS = 'This chat belongs to a bot, and stays as long as the bot does.';

export function taskDeletionBlocker(
  task: Task,
  snapshot: TaskSnapshot,
  withItsBot = false
): string | undefined {
  if (task.botId && !withItsBot) return BOT_TALK_STAYS;
  const activeRuns = snapshot.runs.filter(
    (run) => run.taskId === task.id && ACTIVE_AGENT_RUN_STATUSES.has(run.status)
  );
  if (activeRuns.length > 0) {
    return 'The agent is working. Stop it first.';
  }

  const activeInteraction = snapshot.interactionRequests.find(
    (request) =>
      request.taskId === task.id &&
      ['PENDING', 'RESPONDING'].includes(request.status)
  );
  if (activeInteraction) {
    return 'The agent waits for your answer. Answer it or stop the agent first.';
  }

  return undefined;
}

export function transitionBlocker(
  task: Task,
  toPhase: Task['workflowPhase'],
  evidence: TaskTransitionEvidence
): string | undefined {
  if (task.botId) return BOT_TALK_STAYS;
  // Reopen undoes Archive: out of the archive a task goes back to the phase it left, under that
  // phase's own guard below.
  if (task.workflowPhase === 'ARCHIVED' && toPhase !== 'ARCHIVED' && toPhase !== evidence.archivedFrom) {
    return 'Reopen the task first.';
  }
  if (toPhase === 'IN_PROGRESS') {
    return evidence.hasWorktree
      ? undefined
      : 'Prepare the worktree first.';
  }
  if (toPhase === 'REVIEW') {
    if (!evidence.hasWorktree) {
      return 'Prepare the worktree first.';
    }
    // Existing work, an imported checkout or an opened pull request, is reviewable before its first run.
    if (startsFromExistingWork(task, evidence.worktreeOwnership ? { ownership: evidence.worktreeOwnership } : undefined) &&
      !task.currentRunId && !evidence.currentRun) {
      return evidence.hasGitSnapshot && !['CONFLICTED', 'UNAVAILABLE', 'UNKNOWN'].includes(evidence.gitStatus ?? 'UNKNOWN')
        ? undefined : 'Refresh the checkout first.';
    }
    if (
      !evidence.currentRun ||
      evidence.currentRun.id !== task.currentRunId ||
      ACTIVE_AGENT_RUN_STATUSES.has(evidence.currentRun.status) ||
      !isImplementationRunMode(evidence.currentRun.mode)
    ) {
      return 'Let the agent finish first.';
    }
    return evidence.hasTaskChanges === false ? 'No files changed yet.' : undefined;
  }
  if (toPhase === 'IN_REVIEW') {
    if (
      evidence.pullRequestStatus !== 'OPEN_DRAFT' &&
      evidence.pullRequestStatus !== 'OPEN_READY'
    ) {
      return 'It needs an open pull request first.';
    }
    if (
      evidence.gitHeadSha &&
      evidence.pullRequestHeadSha &&
      evidence.gitHeadSha !== evidence.pullRequestHeadSha
    ) {
      return 'The pull request does not have the latest commit. Push it first.';
    }
    return undefined;
  }
  if (toPhase === 'DONE') {
    if (
      completionPolicyRequiresMerge(task.completionPolicy) &&
      evidence.mergeStatus !== 'MERGED'
    ) {
      return 'Merge the pull request first.';
    }
    if (
      completionPolicyRequiresPassingChecks(task.completionPolicy) &&
      !verifiedChecksMatchMergeHead({
        ciStatus: evidence.ciStatus,
        ciHeadSha: evidence.ciHeadSha,
        ciPullRequestNumber: evidence.ciPullRequestNumber,
        mergeHeadSha: evidence.mergeHeadSha,
        mergePullRequestNumber: evidence.mergePullRequestNumber
      })
    ) {
      return 'The merged pull request’s checks must pass first.';
    }
    return undefined;
  }
  if (toPhase === 'ARCHIVED') {
    return activeTaskOperationBlocker(task);
  }
  return undefined;
}

export function assertPublishReady(
  latestGit: GitSnapshotRecord | undefined,
  ownership: WorktreeRecord['ownership'] = 'MANAGED'
): asserts latestGit is GitSnapshotRecord {
  if (!latestGit) {
    throw new UserFacingError('Refresh the checkout first.');
  }
  if (latestGit.status === 'DIRTY') {
    throw new UserFacingError(
      'Commit the changes first.'
    );
  }
  if (latestGit.status === 'CONFLICTED' || latestGit.status === 'UNAVAILABLE') {
    throw new UserFacingError(latestGit.status === 'CONFLICTED' ? 'Resolve the Git conflicts first.' : 'Git could not read the worktree. Refresh it first.');
  }
  if (latestGit.status === 'DIVERGED') {
    throw new UserFacingError('The branch and its remote both changed. Bring in the remote commits first.');
  }
  if (latestGit.status === 'UNKNOWN') {
    throw new UserFacingError('Refresh the checkout first.');
  }
  // An external checkout's review comparison is not its PR target.
  // GitHub checks the new PR's diff against the explicitly selected target.
  if (ownership === 'MANAGED' && (latestGit.commitsAheadOfBase <= 0 || latestGit.committedDiffFileCount <= 0)) {
    throw new UserFacingError(
      'There are no commits to open a pull request with.'
    );
  }
}

function activeTaskOperationBlocker(task: Task): string | undefined {
  if (
    ACTIVE_AGENT_RUN_STATUSES.has(
      task.projection.agentRun as RunRecord['status']
    )
  ) {
    return 'The agent is working. Stop it first.';
  }
  if (
    ['REQUESTED', 'STARTING', 'CANCEL_REQUESTED'].includes(
      task.projection.requestedAction
    )
  ) {
    return 'The agent is starting or stopping. Try again in a moment.';
  }
  return undefined;
}
