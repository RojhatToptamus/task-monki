import { describe, expect, it } from 'vitest';
import { makeRunRecord, makeTaskRecord } from '../../testSupport/rendererRecords';
import { shouldShowMoveToReviewHeaderAction } from './taskReviewActions';

describe('shouldShowMoveToReviewHeaderAction', () => {
  it.each([
    ['ANALYSIS', false],
    ['COMPACTION', false],
    ['IMPLEMENTATION', true]
  ] as const)('returns %s completion eligibility as %s', (mode, expected) => {
    const task = makeTaskRecord({
      currentRunId: 'current-run',
      workflowPhase: 'IN_PROGRESS'
    });
    const run = makeRunRecord({
      id: 'current-run',
      mode,
      status: 'COMPLETED'
    });

    expect(shouldShowMoveToReviewHeaderAction(task, run)).toBe(expected);
  });

});
