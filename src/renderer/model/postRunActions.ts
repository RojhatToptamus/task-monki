import type { ImplementationRetryCause, RunRecord } from '../../shared/contracts';

const TERMINAL_OR_RECOVERY = new Set<RunRecord['status']>([
  'COMPLETED',
  'FAILED',
  'INTERRUPTED',
  'RECOVERY_REQUIRED',
  'LOST'
]);

const UNSUCCESSFUL_STATUSES = new Set<RunRecord['status']>([
  'FAILED',
  'INTERRUPTED',
  'RECOVERY_REQUIRED',
  'LOST'
]);

export interface PostRunActionState {
  canFollowUp: boolean;
  canContinue: boolean;
  canRetry: boolean;
  canForkAlternative: boolean;
  primaryRecoveryAction: 'continue' | 'retry' | 'none';
  continuationLabel: 'Follow up' | 'Continue work';
  continuationKind: 'follow-up' | 'recovery' | 'none';
}

/**
 * `retryCause`: why Task Monki's Git outcome blocked the completed turn, if it did. A turn that
 * changed nothing left a healthy session, so a plain message to it leads and Retry stays
 * available; a refused command leads with Retry.
 */
export function getPostRunActionState(
  run: Pick<RunRecord, 'status'>,
  retryCause?: ImplementationRetryCause
): PostRunActionState {
  const blocked = retryCause !== undefined;
  const canFollowUp = run.status === 'COMPLETED' && retryCause !== 'EXECUTION_REFUSED';
  const canContinue = blocked || UNSUCCESSFUL_STATUSES.has(run.status);
  const canRetry = blocked || UNSUCCESSFUL_STATUSES.has(run.status);
  const primaryRecoveryAction = !canContinue
    ? 'none'
    : run.status === 'FAILED' || retryCause === 'EXECUTION_REFUSED'
      ? 'retry'
      : 'continue';
  return {
    canFollowUp,
    canContinue,
    canRetry,
    canForkAlternative: TERMINAL_OR_RECOVERY.has(run.status),
    primaryRecoveryAction,
    continuationLabel: canFollowUp ? 'Follow up' : 'Continue work',
    continuationKind: canFollowUp ? 'follow-up' : canContinue ? 'recovery' : 'none'
  };
}

export type SendMode = 'QUEUE' | 'STEER' | 'CONTINUE' | 'RETRY';

const QUEUEABLE_STATUSES = new Set<RunRecord['status']>(['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT']);

/**
 * The ways a message can reach the agent through this run now, the default first: queued
 * behind or steered into the active turn, or a new turn once it ended. The task page's
 * composer and a teammate's request the driver passes on read the same answer.
 */
export function sendModes(input: {
  run: Pick<RunRecord, 'status'> | undefined;
  reviewActive: boolean;
  retryCause?: ImplementationRetryCause;
  steeringSupported: boolean;
  hasFiles?: boolean;
}): SendMode[] {
  const { run } = input;
  if (!run) return [];
  if (QUEUEABLE_STATUSES.has(run.status) && !input.reviewActive) {
    return ['QUEUE', ...(run.status === 'RUNNING' && input.steeringSupported && !input.hasFiles ? ['STEER' as const] : [])];
  }
  const actions = getPostRunActionState(run, input.retryCause);
  if (actions.primaryRecoveryAction === 'retry') return ['RETRY', 'CONTINUE'];
  if (actions.canFollowUp || actions.canContinue) return ['CONTINUE', ...(actions.canRetry ? ['RETRY' as const] : [])];
  return [];
}
