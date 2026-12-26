import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../shared/chat';
import type { ReviewRequestItemDecision, ReviewRequestRecord } from '../../shared/contracts';
import { currentReviewRound, findingsWithAgent, requestItemQuote } from './reviewRounds';

const request = (reviewRunId: string): ReviewRequestRecord => ({ reviewRunId, items: [
  { number: 1, kind: 'FINDING', findingId: 'leak', severity: 'MAJOR', title: 'Listener leaks', path: 'feature.ts', line: 1 },
  { number: 2, kind: 'COMMENT', path: 'feature.ts', side: 'NEW', line: 1, text: 'Name the handler?\nIt reads as x.' }
] });
const message = (id: string, order: number, overrides: Partial<ChatMessage> = {}) =>
  ({ id, order, state: 'READ' as const, reviewRequest: request('review-1'), ...overrides });
const round = (messageId: string, answeredAt?: string) => ({
  messageId, at: '2026-10-10T10:00:00.000Z', request: request('review-1'),
  answers: [{ item: 1, outcome: 'FIXED' as const }, { item: 2, outcome: 'NOT_CHANGED' as const }],
  ...(answeredAt ? { answeredAt } : {})
});
const decision = (messageId: string, item: number, kind: 'ACCEPT' | 'REOPEN'): ReviewRequestItemDecision =>
  ({ id: `${messageId}:${item}:${kind}`, reviewRunId: 'review-1', messageId, item, kind, createdAt: '2026-10-10T11:00:00.000Z' });

describe('the round the Review tab shows answers for', () => {
  it('is the latest request sent after the gate\'s review, once its reply finished, with the items the person accepted there', () => {
    // A request that did not reach the agent, is held, or was left behind by going back was never a round, however late.
    const messages = [
      message('first', 1), message('second', 2), message('failed', 3, { state: 'NOT_SENT' }),
      message('held', 4, { state: 'WAITING', held: true }), message('aside', 5, { setAside: { version: 'version-1' } })
    ];
    const rounds = [round('first', '2026-10-10T10:10:00.000Z'), round('second', '2026-10-10T10:20:00.000Z')];
    const decisions = [decision('second', 1, 'ACCEPT'), decision('first', 2, 'ACCEPT'), decision('second', 2, 'ACCEPT'), decision('second', 2, 'REOPEN')];

    const view = currentReviewRound(messages, rounds, { runId: 'review-1', requestItemDecisions: decisions });
    expect(view).toMatchObject({ messageId: 'second', reviewRunId: 'review-1', answeredAt: '2026-10-10T10:20:00.000Z' });
    expect(view?.accepted).toEqual(new Set([1]));

    // While the latest reply runs, no earlier request stands in for it; another review has none of these.
    expect(currentReviewRound(messages, [round('first', '2026-10-10T10:10:00.000Z'), round('second')], { runId: 'review-1' })).toBeUndefined();
    expect(currentReviewRound(messages, rounds, { runId: 'review-2' })).toBeUndefined();
  });

  it('has a finding with the agent from the request until its turn ends, however it ends', () => {
    const runs = (status: 'RUNNING' | 'COMPLETED' | 'FAILED') => [{ id: 'run', status }];
    expect(findingsWithAgent([message('waits', 1, { state: 'WAITING' })], [], 'review-1')).toEqual(new Set(['leak']));
    expect(findingsWithAgent([message('works', 1, { runId: 'run' })], runs('RUNNING'), 'review-1')).toEqual(new Set(['leak']));
    for (const ended of ['COMPLETED', 'FAILED'] as const) expect(findingsWithAgent([message('ended', 1, { runId: 'run' })], runs(ended), 'review-1').size).toBe(0);
    expect(findingsWithAgent([message('unsent', 1, { state: 'NOT_SENT' })], [], 'review-1').size).toBe(0);
    expect(findingsWithAgent([message('other', 1)], [], 'review-2').size).toBe(0);
  });

  it('sends an answered item again starting from the first line of what it said', () => {
    expect(requestItemQuote(request('review-1').items[0]!)).toBe('> Listener leaks');
    expect(requestItemQuote(request('review-1').items[1]!)).toBe('> Name the handler?');
  });
});
