import { describe, expect, it } from 'vitest';
import type { RunRecord } from './contracts';
import { AGENT_CLOSED_REASON, APP_CLOSED_REASON, turnFailure } from './turnFailure';

const failed = (terminalReason?: string, status: RunRecord['status'] = 'FAILED') =>
  turnFailure({ status, terminalReason, recoveryState: 'NONE' });

describe('why a turn ended badly', () => {
  // Each cause has its own step for the person: one read wrong offers the wrong one.
  it.each([
    ['You’ve hit your usage limit. Try again later.', 'LIMIT'],
    ['429 Too Many Requests', 'LIMIT'],
    ['unexpected status 401 Unauthorized', 'SIGNED_OUT'],
    ['Sign in to ChatGPT again, then retry.', 'SIGNED_OUT'],
    ['Add your OpenAI key again, then retry.', 'SIGNED_OUT'],
    ['Sign in with your own Codex, then retry.', 'SIGNED_OUT'],
    ['The model gpt-9 does not exist.', 'MODEL_NOT_FOUND'],
    ['stream disconnected before completion', 'NO_NETWORK'],
    ['The process exited with code 1', 'AGENT_CLOSED'],
    ['The tests could not run.', 'OTHER']
  ] as const)('reads "%s" as %s and keeps the words', (words, cause) => {
    expect(failed(words)).toEqual({ cause, detail: words });
  });

  it('knows a stop, the app\'s own end and a lost agent without words, and nothing of a turn that ended well', () => {
    expect(failed('interrupted', 'INTERRUPTED')).toEqual({ cause: 'STOPPED' });
    // An agent can call a turn interrupted whose program ended under it.
    expect(failed(APP_CLOSED_REASON, 'INTERRUPTED')).toEqual({ cause: 'APP_CLOSED' });
    expect(failed(AGENT_CLOSED_REASON, 'INTERRUPTED')).toEqual({ cause: 'AGENT_CLOSED' });
    expect(failed(undefined, 'LOST')).toEqual({ cause: 'AGENT_CLOSED' });
    expect(failed('Done.', 'COMPLETED')).toBeUndefined();
  });

  it('says when a limit ends, where the words name the time', () => {
    expect(failed('Claude AI usage limit reached|1798200000')?.until).toBe(new Date(1_798_200_000_000).toISOString());
    expect(failed('Your weekly limit resets at 2026-12-28T09:00:00Z.')?.until).toBe('2026-12-28T09:00:00.000Z');
    expect(failed('Your session limit resets at 3pm.')?.until).toBeUndefined();
  });
});
