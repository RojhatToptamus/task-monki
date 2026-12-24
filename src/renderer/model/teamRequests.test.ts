import { describe, expect, it } from 'vitest';
import type { TaskDetailSnapshot } from '../../shared/contracts';
import { makeRunRecord, makeTaskRecord } from '../../testSupport/rendererRecords';
import type { TeamRequest } from '../api/hubClient';
import { requestAction, requestDelivery, requestOnItsWay, requestsOwed, requestStatus, requestToTake, teamTaskStatus } from './teamRequests';

const request = (overrides: Partial<TeamRequest> = {}): TeamRequest => ({
  id: 'req-1', mine: false, status: 'OPEN', authorName: 'Sam', authorRemoved: false, text: 'Round the total down.', context: null,
  reply: null, replyBy: null, mode: null, followsRequestId: null, judged: false, createdAt: 1, updatedAt: 1, ...overrides
});

function detail(runs: ReturnType<typeof makeRunRecord>[], currentRunId = runs[0]?.id, workflowPhase?: TaskDetailSnapshot['task']['workflowPhase']): TaskDetailSnapshot {
  return { task: makeTaskRecord({ currentRunId, ...(workflowPhase ? { workflowPhase } : {}) }), runs } as unknown as TaskDetailSnapshot;
}

describe('team requests', () => {
  it('lets only the driver decide on a waiting request, and only its author check it once its turn ended', () => {
    expect(requestAction(request(), true)).toBe('decide');
    expect(requestAction(request(), false)).toBeUndefined();
    // A removed author's request stays as a record nobody passes on.
    expect(requestAction(request({ authorRemoved: true }), true)).toBeUndefined();
    expect(requestAction(request({ status: 'READY_TO_CHECK', mine: true }), false)).toBe('judge');
    expect(requestAction(request({ status: 'NOT_FINISHED', mine: true }), true)).toBe('judge');
    expect(requestAction(request({ status: 'READY_TO_CHECK', mine: false }), true)).toBeUndefined();
    expect(requestAction(request({ status: 'READY_TO_CHECK', mine: true, judged: true }), false)).toBeUndefined();
    expect(requestAction(request({ status: 'SENT', mine: true }), false)).toBeUndefined();
  });

  it('gives the Now panel the person\'s own check before any decision, then the oldest waiting, never one whose author left', () => {
    const waiting = [
      request({ id: 'newer', createdAt: 3 }), request({ id: 'left', authorRemoved: true, createdAt: 1 }), request({ id: 'older', createdAt: 2 })
    ];
    expect(requestToTake({ requests: waiting, driving: true })).toMatchObject({ request: { id: 'older' }, action: 'decide' });
    expect(requestsOwed({ requests: waiting, driving: true })).toEqual({ waiting: 2, toCheck: 0 });
    // The driver who wrote a request before taking the wheel checks it first.
    const check = request({ id: 'mine', mine: true, status: 'READY_TO_CHECK', createdAt: 9 });
    expect(requestToTake({ requests: [...waiting, check], driving: true })).toMatchObject({ request: { id: 'mine' }, action: 'judge' });
    // Not driving, nothing waits on a decision of theirs.
    expect(requestToTake({ requests: waiting, driving: false })).toBeUndefined();
    expect(requestsOwed({ requests: [...waiting, check], driving: false })).toEqual({ waiting: 0, toCheck: 1 });
  });

  it('holds the next request while the last is on its way, until the message it made is on record', () => {
    const passed = (status: TeamRequest['status']) => [request({ id: 'passed', status }), request({ id: 'next' })];
    expect(requestOnItsWay(passed('ACCEPTING'), [])).toBe(true);
    expect(requestOnItsWay(passed('SENT'), [])).toBe(true);
    expect(requestOnItsWay(passed('QUEUED'), [{ requestId: 'passed' }])).toBe(false);
    expect(requestOnItsWay(passed('READY_TO_CHECK'), [])).toBe(false);
  });

  it('colours a state for the person who owes the next step', () => {
    expect(requestStatus(request(), true)).toEqual({ label: 'Waiting', tone: 'action' });
    expect(requestStatus(request(), false)).toEqual({ label: 'Waiting', tone: 'neutral' });
    expect(requestStatus(request({ status: 'READY_TO_CHECK', mine: true }), false)).toEqual({ label: 'Ready to check', tone: 'action' });
    expect(requestStatus(request({ status: 'READY_TO_CHECK' }), true)).toEqual({ label: 'Ready to check', tone: 'neutral' });
    expect(requestStatus(request({ status: 'FAILED' }), true)).toEqual({ label: 'Not delivered', tone: 'error' });
  });

  it('passes a request on the way the run takes a message now, and says why when it cannot', () => {
    const running = makeRunRecord({ id: 'run-1', status: 'RUNNING' });
    expect(requestDelivery(detail([running]))).toEqual({ mode: 'QUEUE', runId: 'run-1', label: 'Queue for agent' });
    expect(requestDelivery(detail([makeRunRecord({ id: 'run-1', status: 'COMPLETED' })]))).toEqual({ mode: 'CONTINUE', runId: 'run-1', label: 'Send to agent' });
    expect(requestDelivery(detail([makeRunRecord({ id: 'run-1', status: 'INTERRUPTED' })]))).toEqual({ mode: 'CONTINUE', runId: 'run-1', label: 'Send to agent' });
    const review = makeRunRecord({ id: 'run-2', mode: 'REVIEW', status: 'RUNNING' });
    expect(requestDelivery(detail([makeRunRecord({ id: 'run-1', status: 'AWAITING_APPROVAL' }), review], 'run-1')))
      .toEqual({ reason: 'Wait for the review to finish' });
    expect(requestDelivery(detail([]))).toEqual({ reason: 'The agent has not started' });
    // A request still waiting on an archived task can be declined, not passed on.
    expect(requestDelivery(detail([makeRunRecord({ id: 'run-1', status: 'COMPLETED' })], 'run-1', 'ARCHIVED'))).toEqual({ reason: 'The task is archived' });
  });

  it('states the step a person owes in place of the phase, a check before a decision', () => {
    const review = { label: 'Review', tone: 'action' as const };
    expect(teamTaskStatus(review, { waiting: 0, toCheck: 0 })).toBe(review);
    expect(teamTaskStatus(review, { waiting: 2, toCheck: 0 })).toEqual({ label: '2 requests waiting', tone: 'action' });
    expect(teamTaskStatus(review, { waiting: 3, toCheck: 1 })).toEqual({ label: 'Ready to check', tone: 'action' });
  });
});
