import { describe, expect, it } from 'vitest';
import type { RunRecord } from './contracts';
import { AGENT_CLOSED_REASON, AGENT_ENDED_REASON, APP_CLOSED_REASON, blockedReason, failureWords, FILES_CHANGED_REASON, readingFailure, saysBlocked, turnFailure } from './turnFailure';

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
    ['Connect an AI account to start.', 'SIGNED_OUT'],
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

  it('reads what a provider blocked as that, whatever its own words name beside it', () => {
    expect(failed(blockedReason())).toEqual({ cause: 'BLOCKED' });
    const said = 'Your request was flagged. You are not logged in to the trusted access program. 429';
    expect(failed(blockedReason(said))).toEqual({ cause: 'BLOCKED', detail: said });
    expect(failureWords(failed(blockedReason(said))!, 'Grok', { time: () => '' })).toEqual({ words: 'Grok did not take this message. Its provider blocked it.', step: 'EDIT', detail: said });
  });

  it.each([
    ["Sonnet 5.6's safeguards flagged this message.", true], ['The request violates our usage policy.', true], ['fable-5.2 declined this request (cyber). Retry with opus-5.6?', true],
    ['You hit your usage limit.', false], ['The user refused permission to run tool', false], ['The connection was blocked by a proxy.', false], ['Which safeguards does the export need?', false]
  ])('tells the refusal of a provider from other words: %s', (words, blocked) => expect(saysBlocked(words)).toBe(blocked));

  it('says when a limit ends, where the words name the time', () => {
    expect(failed('Claude AI usage limit reached|1798200000')?.until).toBe(new Date(1_798_200_000_000).toISOString());
    expect(failed('Your weekly limit resets at 2026-12-28T09:00:00Z.')?.until).toBe('2026-12-28T09:00:00.000Z');
    expect(failed('Your session limit resets at 3pm.')?.until).toBeUndefined();
  });
});

describe('why a run that only reads did not finish', () => {
  const why = (terminalReason: string, status: RunRecord['status'] = 'FAILED') =>
    readingFailure({ status, terminalReason, recoveryState: 'NONE' }, 'OpenCode', { time: () => '3:00 AM' });

  it.each([
    ['Internal error: Free usage limit reached. Please try again later.', { words: 'OpenCode reached its limit', step: 'AGENT' }],
    ['The model gpt-9 does not exist.', { words: 'This model does not exist any more', step: 'MODEL' }],
    ['Sign in with your own OpenCode, then retry.', { words: 'OpenCode is signed out', step: 'SIGN_IN' }],
    [AGENT_ENDED_REASON, { words: 'OpenCode ended without an answer' }],
    [blockedReason('Flagged.'), { words: 'OpenCode’s provider blocked this' }],
    [FILES_CHANGED_REASON, { words: FILES_CHANGED_REASON }],
    // An error of its program is no sentence for a person.
    ['Internal error: {"code":-32603,"stack":"at prompt (acp.js:1)"}', { words: 'OpenCode could not finish' }]
  ])('reads %j in a person\'s words, with the step that helps', (reason, said) => expect(why(reason)).toEqual(said));

  it('names a limit\'s end only while it comes', () => {
    const ends = (at: number) => why(`Usage limit reached. (until ${new Date(at).toISOString()})`)?.words;
    expect(ends(Date.now() + 3_600_000)).toBe('OpenCode’s limit ends at 3:00 AM');
    expect(ends(Date.now() - 3_600_000)).toBe('OpenCode reached its limit');
  });
});
