import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../../shared/contracts';
import { getPostRunActionState, sendModes } from './postRunActions';

describe('getPostRunActionState', () => {
  it('uses Follow up as the normal completed-run action', () => {
    expect(getPostRunActionState({ status: 'COMPLETED' })).toEqual({
      canFollowUp: true,
      canContinue: false,
      canRetry: false,
      canForkAlternative: true,
      primaryRecoveryAction: 'none',
      continuationLabel: 'Follow up',
      continuationKind: 'follow-up'
    });
  });

  it('reserves Continue for recovery or unfinished terminal states', () => {
    expect(getPostRunActionState({ status: 'FAILED' })).toEqual({
      canFollowUp: false,
      canContinue: true,
      canRetry: true,
      canForkAlternative: true,
      primaryRecoveryAction: 'retry',
      continuationLabel: 'Continue work',
      continuationKind: 'recovery'
    });
  });

  it('makes Continue work primary for interrupted and uncertain outcomes', () => {
    for (const status of ['INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'] as const) {
      expect(getPostRunActionState({ status })).toMatchObject({
        canContinue: true,
        canRetry: true,
        canForkAlternative: true,
        primaryRecoveryAction: 'continue',
        continuationLabel: 'Continue work'
      });
    }
  });

  it('does not offer post-run actions while a run is active', () => {
    expect(getPostRunActionState({ status: 'RUNNING' })).toEqual({
      canFollowUp: false,
      canContinue: false,
      canRetry: false,
      canForkAlternative: false,
      primaryRecoveryAction: 'none',
      continuationLabel: 'Continue work',
      continuationKind: 'none'
    });
  });
});

describe('sendModes', () => {
  it('offers only the deliveries the run can take now, the default first', () => {
    const modes = (status: RunRecord['status'], options: { reviewActive?: boolean; steeringSupported?: boolean; hasFiles?: boolean } = {}) =>
      sendModes({ run: { status }, reviewActive: false, steeringSupported: false, ...options });
    expect(modes('RUNNING')).toEqual(['QUEUE']);
    expect(modes('RUNNING', { steeringSupported: true })).toEqual(['QUEUE', 'STEER']);
    expect(modes('RUNNING', { steeringSupported: true, hasFiles: true })).toEqual(['QUEUE']);
    expect(modes('AWAITING_APPROVAL', { steeringSupported: true })).toEqual(['QUEUE']);
    // Nothing joins a turn while a review of the work runs.
    expect(modes('RUNNING', { reviewActive: true })).toEqual([]);
    expect(modes('COMPLETED')).toEqual(['CONTINUE']);
    expect(modes('INTERRUPTED')).toEqual(['CONTINUE', 'RETRY']);
    expect(modes('FAILED')).toEqual(['RETRY', 'CONTINUE']);
    expect(sendModes({ run: undefined, reviewActive: false, steeringSupported: true })).toEqual([]);
  });
});
