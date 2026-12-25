import type { RunRecord } from '../../shared/contracts';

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

/** A turn that ended normally takes the next message, whether or not it changed a file; one that did not offers its recovery. */
export function getPostRunActionState(run: Pick<RunRecord, 'status'>): PostRunActionState {
  const canFollowUp = run.status === 'COMPLETED';
  const canContinue = UNSUCCESSFUL_STATUSES.has(run.status);
  const canRetry = canContinue;
  const primaryRecoveryAction = !canContinue ? 'none' : run.status === 'FAILED' ? 'retry' : 'continue';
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
  steeringSupported: boolean;
  hasFiles?: boolean;
}): SendMode[] {
  const { run } = input;
  if (!run) return [];
  if (QUEUEABLE_STATUSES.has(run.status) && !input.reviewActive) {
    return ['QUEUE', ...(run.status === 'RUNNING' && input.steeringSupported && !input.hasFiles ? ['STEER' as const] : [])];
  }
  const actions = getPostRunActionState(run);
  if (actions.primaryRecoveryAction === 'retry') return ['RETRY', 'CONTINUE'];
  if (actions.canFollowUp || actions.canContinue) return ['CONTINUE', ...(actions.canRetry ? ['RETRY' as const] : [])];
  return [];
}
