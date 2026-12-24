import { describe, expect, it } from 'vitest';
import { makeRunRecord as runFixture } from '../../testSupport/rendererRecords';
import { canStopTaskRun, selectProgressRun, turnWorkingSince } from './runProgress';

describe('implementation run controls', () => {
  it('offers Stop only before submission or after provider acknowledgement', () => {
    expect(canStopTaskRun(runFixture({ status: 'QUEUED', providerTurnId: undefined }))).toBe(
      true
    );
    expect(canStopTaskRun(runFixture({ status: 'STARTING', providerTurnId: undefined }))).toBe(
      false
    );
    expect(canStopTaskRun(runFixture({ status: 'STARTING', providerTurnId: 'turn-sending' }))).toBe(
      false
    );
    expect(canStopTaskRun(runFixture({ status: 'RUNNING', providerTurnId: 'turn-1' }))).toBe(
      true
    );
    expect(canStopTaskRun(runFixture({ status: 'INTERRUPTING', providerTurnId: 'turn-1' }))).toBe(
      false
    );
  });

  it('keeps detached review separate from the implementation summary', () => {
    const run = runFixture({ mode: 'FOLLOW_UP' });
    const review = runFixture({ id: 'review', mode: 'REVIEW', startedAt: '2099-01-01T00:00:00Z' });
    expect(selectProgressRun(review, [run, review])).toBe(run);
    expect(selectProgressRun(undefined, [])).toBeUndefined();
  });
});

// A queued turn's run starts later than its message: counted from there, the time would jump back.
describe('the working line of a turn', () => {
  it('counts from when the person sent the turn, never from a later start', () => {
    const run = runFixture({ id: 'run-2', startedAt: '2026-11-30T10:08:23.000Z' });
    const message = { runId: 'run-2', createdAt: '2026-11-30T10:07:58.000Z' };
    expect(turnWorkingSince(run, [message])).toBe(message.createdAt);
    expect(turnWorkingSince(run, [{ ...message, runId: 'run-1' }])).toBe(run.startedAt);
    expect(turnWorkingSince(run, [{ ...message, createdAt: '2026-11-30T10:09:00.000Z' }])).toBe(run.startedAt);
    expect(turnWorkingSince(undefined, [message])).toBe('');
  });
});
