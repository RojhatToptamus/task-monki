import { describe, expect, it } from 'vitest';
import type { TaskInstruction, InteractionRequestRecord } from '../../shared/contracts';
import { makeAgentItemRecord, makeRunRecord } from '../../testSupport/rendererRecords';
import { conversationPreview, earlierHistory, reviewTurnOutcome, sessionEntries, sessionTurn, stepsSummary, workedMs, type SessionEntry, type SessionTurn } from './agentSession';

describe('agent session history', () => {
  it('shows normalized agent messages once without exposing generated user-prompt echoes', () => {
    const run = makeRunRecord({ status: 'COMPLETED', finalMessage: 'Work complete.' });
    const entries = sessionEntries(run, [
      makeAgentItemRecord({ type: 'USER_MESSAGE', payload: { text: 'Generated execution wrapper' } }),
      makeAgentItemRecord({ id: 'answer', type: 'AGENT_MESSAGE', status: 'IN_PROGRESS', payload: { text: 'Work complete.' } })
    ], []);
    expect(entries).toEqual([expect.objectContaining({ kind: 'message', author: 'Agent', text: 'Work complete.' })]);
    expect(entries[0]).not.toHaveProperty('status');
    expect(sessionEntries(run, [], [])).toEqual([expect.objectContaining({ kind: 'message', text: 'Work complete.' })]);
    expect(conversationPreview(sessionTurn(run, [
      makeAgentItemRecord({ type: 'USER_MESSAGE', payload: { text: 'Generated execution wrapper' } }),
      makeAgentItemRecord({ id: 'answer', type: 'AGENT_MESSAGE', payload: { text: 'Work complete.' } })
    ], []))).toBe('Work complete.');
    const aggregate = makeRunRecord({ status: 'COMPLETED', finalMessage: 'Found the cause.\nThe repair is ready.' });
    const streamed = [
      makeAgentItemRecord({ id: 'first', type: 'AGENT_MESSAGE', createdAt: '2026-07-19T12:01:00Z', payload: { text: 'Found the cause.' } }),
      makeAgentItemRecord({ id: 'second', type: 'AGENT_MESSAGE', createdAt: '2026-07-19T12:02:00Z', payload: { text: 'The repair is ready.' } })
    ];
    expect(sessionEntries(aggregate, streamed, []).map((entry) => entry.kind === 'message' ? entry.text : entry.kind))
      .toEqual(['Found the cause.', 'The repair is ready.']);
  });

  it('shows an answered interaction once, hides its linked provider echo, and keeps unrelated narrative', () => {
    const run = makeRunRecord({ status: 'COMPLETED' });
    const question: InteractionRequestRecord = {
      id: 'question', runtimeId: run.runtimeId, taskId: run.taskId, iterationId: run.iterationId, runId: run.id, sessionId: run.sessionId,
      serverInstanceId: 'server', providerRequestId: 1, providerItemId: 'question-tool', type: 'USER_INPUT', status: 'RESOLVED',
      request: { questions: [{ id: 'scope', header: 'Scope', question: 'Which warehouse?', isOther: true, isSecret: false }] },
      decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { scope: ['Vienna'] } },
      allowedActions: ['ANSWER'], policyWarnings: [], requestedAt: run.startedAt, respondedAt: run.startedAt,
      requestRawMessage: { serverInstanceId: 'server', sequence: 1, direction: 'INBOUND', recordedAt: run.startedAt, byteOffset: 0, byteLength: 1, sha256: 'hash' }
    };
    const entries = sessionEntries(run, [
      makeAgentItemRecord({ providerItemId: 'question-tool', type: 'DYNAMIC_TOOL_CALL', payload: { tool: 'request_user_input' } }),
      makeAgentItemRecord({ id: 'echo', providerItemId: 'echo', type: 'USER_MESSAGE', payload: { text: 'Vienna' } }),
      makeAgentItemRecord({ id: 'narrative', providerItemId: 'narrative', type: 'AGENT_MESSAGE', payload: { text: 'Vienna has no matching stock yet.' } })
    ], [], undefined, [], [question]);
    expect(entries.map((entry) => entry.kind)).toEqual(['interaction', 'message']);
    expect(entries[1]).toMatchObject({ text: 'Vienna has no matching stock yet.' });
    expect(entries[0]).toMatchObject({ interaction: { decision: { answers: { scope: ['Vienna'] } } } });
    expect(sessionEntries(run, [], [], undefined, [], [{ ...question, status: 'RESPONDING' }])).toEqual([]);
  });

  it('counts only the time a run worked, not the time it waited on the person', () => {
    const at = (minutes: number) => `2026-07-19T12:${String(minutes).padStart(2, '0')}:00Z`;
    // 20 minutes in all: a question open 12:02 to 12:10, an approval 12:08 to 12:12 overlapping it, one still open from 12:18.
    const waits = [
      { requestedAt: at(2), respondedAt: at(10) },
      { requestedAt: at(8), resolvedAt: at(12) },
      { requestedAt: at(18) }
    ];
    expect(workedMs(at(0), Date.parse(at(20)), waits)).toBe(8 * 60_000);
    expect(workedMs(at(0), Date.parse(at(20)))).toBe(20 * 60_000);
    expect(workedMs('not a time', Date.parse(at(20)))).toBeUndefined();

    const run = makeRunRecord({ id: 'asked', status: 'COMPLETED', startedAt: at(0), endedAt: at(20) });
    const question = (id: string, requestedAt: string, respondedAt: string, runId = run.id) => ({
      ...({} as InteractionRequestRecord), id, runId, type: 'USER_INPUT' as const, status: 'RESOLVED' as const, requestedAt, respondedAt
    });
    // A question in another run of the task does not shorten this one.
    expect(sessionTurn(run, [], [], { interactions: [question('q', at(1), at(16)), question('other', at(0), at(20), 'another-run')] }).durationMs)
      .toBe(5 * 60_000);
  });

  it('stops live activity after interruption while retaining the provider record unchanged', () => {
    const run = makeRunRecord({ status: 'INTERRUPTED' });
    const item = makeAgentItemRecord({ type: 'COMMAND_EXECUTION', status: 'IN_PROGRESS', payload: { command: 'npm test' } });
    expect(toolRows(sessionEntries(run, [item], []))).toEqual([
      expect.objectContaining({ status: 'failed', tone: 'neutral', label: 'Stopped' })
    ]);
    expect(item.status).toBe('IN_PROGRESS');
  });

  it('says a step the person declined was declined, never that it failed, and still names a real failure', () => {
    const run = makeRunRecord({ status: 'COMPLETED' });
    const step = (id: string, command: string) => makeAgentItemRecord({ id, providerItemId: `provider-${id}`, type: 'COMMAND_EXECUTION', status: 'FAILED', payload: { command } });
    const declined = { ...({} as InteractionRequestRecord), id: 'approval', runId: run.id, type: 'COMMAND_APPROVAL' as const, status: 'DECLINED' as const,
      providerItemId: 'provider-asked', decision: { interactionType: 'COMMAND_APPROVAL' as const, action: 'DECLINE' as const }, requestedAt: run.startedAt };
    // One agent reports the declined step as failed, another as declined.
    const reported = { ...step('reported', 'rm notes.txt'), status: 'DECLINED' as const };
    expect(toolRows(sessionEntries(run, [step('asked', 'touch notes.txt'), reported, step('broken', 'npm run missing')], [], undefined, [], [declined]))).toEqual([
      expect.objectContaining({ tone: 'neutral', label: 'Declined', detail: 'touch notes.txt' }),
      expect.objectContaining({ tone: 'neutral', label: 'Declined', detail: 'rm notes.txt' }),
      expect.objectContaining({ tone: 'error', label: 'Command failed' })
    ]);
  });

  it('does not claim file changes for a stored named tool without changed-file evidence', () => {
    const entries = sessionEntries(makeRunRecord({ status: 'COMPLETED' }), [
      makeAgentItemRecord({ type: 'FILE_CHANGE', status: 'COMPLETED', payload: { tool: 'todowrite', state: { input: { todos: [] } } } })
    ], []);
    expect(toolRows(entries)).toEqual([expect.objectContaining({ kind: 'tool', label: 'Tool', detail: 'todowrite' })]);
    expect(stepsSummary(entries[0]!.kind === 'steps' ? entries[0]!.steps : [])).toBe('Used 1 tool');
  });

  it('keeps tool starts between their surrounding messages when completion arrives later', () => {
    const run = makeRunRecord({ status: 'COMPLETED' });
    const entries = sessionEntries(run, [
      makeAgentItemRecord({ id: 'before', type: 'AGENT_MESSAGE', createdAt: '2026-07-19T12:01:00Z', payload: { text: 'I will check the files.' } }),
      makeAgentItemRecord({ id: 'tool', type: 'COMMAND_EXECUTION', status: 'COMPLETED', createdAt: '2026-07-19T12:02:00Z', providerCompletedAt: '2026-07-19T12:04:00Z', payload: { command: '/bin/zsh -c "npm test"', durationMs: 0 } }),
      makeAgentItemRecord({ id: 'after', type: 'AGENT_MESSAGE', createdAt: '2026-07-19T12:03:00Z', payload: { text: 'The check is finishing.' } }),
      makeAgentItemRecord({ id: 'file', type: 'FILE_CHANGE', status: 'COMPLETED', createdAt: '2026-07-19T12:05:00Z', payload: { changes: [{ path: '/tmp/worktree/src/hello.py', kind: 'add' }] } })
    ], [], '/tmp/worktree');
    expect(entries.map((entry) => entry.kind)).toEqual(['message', 'steps', 'message', 'steps']);
    expect(toolRows([entries[1]!])).toEqual([expect.objectContaining({ detail: 'npm test', metric: undefined })]);
    expect(toolRows([entries[3]!])).toEqual([expect.objectContaining({ detail: 'src/hello.py' })]);
  });

  it('opens each turn with what the user actually sent and steers in arrival order', () => {
    const first = makeRunRecord({ id: 'first', status: 'COMPLETED', startedAt: '2026-07-19T12:00:00Z', endedAt: '2026-07-19T12:02:30Z' });
    const items = [
      makeAgentItemRecord({ id: 'plan-note', runId: 'first', createdAt: '2026-07-19T12:00:10Z', payload: { text: 'Looking at the parser.' } }),
      makeAgentItemRecord({ id: 'read', runId: 'first', type: 'COMMAND_EXECUTION', createdAt: '2026-07-19T12:00:20Z', payload: { command: 'cat README.md', commandActions: [{ type: 'read', name: 'README.md', path: 'README.md' }] } }),
      makeAgentItemRecord({ id: 'done', runId: 'first', createdAt: '2026-07-19T12:02:00Z', payload: { text: 'The parser now accepts tabs.' } })
    ];
    const steer = instruction({ id: 'steer', mode: 'STEER', runId: 'first', status: 'SUBMITTED', text: 'Also keep spaces.', createdAt: '2026-07-19T12:00:15Z' });
    const turn = sessionTurn(first, items, [steer], { prompt: 'Fix the parser.' });
    expect(turn.opener).toMatchObject({ kind: 'prompt', text: 'Fix the parser.' });
    expect(turn.entries.map((entry) => entry.kind === 'message' ? `${entry.author}: ${entry.text}` : entry.kind)).toEqual([
      'Agent: Looking at the parser.', 'You: Also keep spaces.', 'steps', 'Agent: The parser now accepts tabs.'
    ]);
    expect(turn).toMatchObject({ state: 'completed', durationMs: 150_000, answer: 'The parser now accepts tabs.' });
    // An issue task without a request of its own starts from the issue, never from an empty message.
    expect(sessionTurn(first, [], [], { prompt: '', openedFrom: 'Started from issue #42' }).opener)
      .toMatchObject({ kind: 'marker', label: 'Started from issue #42' });
    expect(sessionTurn(first, [], [], { prompt: 'Keep the API.', openedFrom: 'Started from issue #42' }).opener)
      .toMatchObject({ kind: 'prompt', text: 'Keep the API.' });

    const retry = makeRunRecord({ id: 'retry', mode: 'RETRY', status: 'FAILED', startedAt: '2026-07-19T12:05:00Z', finalMessage: 'Partial notes.' });
    const retried = sessionTurn(retry, [], []);
    expect(retried.opener).toMatchObject({ kind: 'marker', label: 'Retried' });
    expect(retried.answer).toBeUndefined();
    const followUp = makeRunRecord({ id: 'follow-up', mode: 'FOLLOW_UP', status: 'RUNNING', startedAt: '2026-07-19T12:06:00Z' });
    expect(sessionTurn(followUp, [], [instruction({ id: 'ask', runId: 'follow-up', mode: 'FOLLOW_UP', text: 'Add a test.' })]).opener)
      .toMatchObject({ kind: 'prompt', text: 'Add a test.' });
    expect(sessionTurn(followUp, [], [instruction({ id: 'ask', runId: 'follow-up', mode: 'FOLLOW_UP', text: 'Add a test.' })]).opener)
      .not.toHaveProperty('from');
  });

  it('loads earlier history by page without leaving a turn outcome detached from its turn', () => {
    const turns = [turnWith('a', 30), turnWith('b', 50), turnWith('c', 100)];
    const latest = earlierHistory(turns, { first: turns.length, clip: 0 });
    expect(latest).toEqual({ first: 2, clip: 22 });
    // One page finishes the clipped turn, takes the whole turn before it, then starts the next.
    const page = earlierHistory(turns, latest);
    expect(page).toEqual({ first: 0, clip: 26 });
    expect(earlierHistory(turns, page)).toEqual({ first: 0, clip: 0 });
    // A page boundary that would show only an outcome keeps the turn's last entry with it.
    expect(earlierHistory([turnWith('x', 10), turnWith('y', 77)], { first: 2, clip: 0 })).toEqual({ first: 0, clip: 9 });
  });

  it('names the latest review verdict in the conversation, and never claims one for an earlier review', () => {
    const verdict = (value: 'PASSED' | 'NEEDS_CHANGES' | 'INCONCLUSIVE') => ({
      runId: 'review-2', status: 'STALE' as const,
      result: { schemaVersion: 'agent-review/v1' as const, verdict: value, summary: 'Summary.', findings: [] }
    });
    const turn = (id: string, state: SessionTurn['state']) => ({ state, run: { id } });

    expect(reviewTurnOutcome(turn('review-2', 'completed'), verdict('PASSED'))).toBe('Passed');
    // A verdict stays the verdict after follow-up work makes the review stale.
    expect(reviewTurnOutcome(turn('review-2', 'completed'), verdict('NEEDS_CHANGES'))).toBe('Needs changes');
    // An earlier review's verdict is no longer recorded: it is named as earlier, or by how it ended.
    expect(reviewTurnOutcome(turn('review-1', 'completed'), verdict('PASSED'))).toBe('Earlier review');
    expect(reviewTurnOutcome(turn('review-1', 'failed'), verdict('PASSED'))).toBe('Failed');
    // A live review is announced by the working line, not twice.
    expect(reviewTurnOutcome(turn('review-2', 'active'), verdict('PASSED'))).toBeUndefined();
    // The latest review without a structured result says its status, never "Earlier review".
    expect(reviewTurnOutcome(turn('review-2', 'completed'), { runId: 'review-2', status: 'INCONCLUSIVE' })).toBe('Inconclusive');
    expect(reviewTurnOutcome(turn('review-2', 'completed'), { runId: 'review-2', status: 'FAILED' })).toBe('Failed');
  });
});

function toolRows(entries: SessionEntry[]) {
  return entries.flatMap((entry) => entry.kind === 'steps' ? entry.steps.flatMap((step) => step.kind === 'tool' ? [step.row] : []) : []);
}

function turnWith(key: string, count: number): SessionTurn {
  const run = makeRunRecord({ id: key, status: 'COMPLETED' });
  return { key, run, state: 'completed', entries: Array.from({ length: count }, (_, index) => ({
    key: `${key}-${index}`, at: run.startedAt, kind: 'message' as const, author: 'Agent' as const, text: `${index}`
  })) };
}

describe('review rounds in the conversation', () => {
  it('opens with the request and takes the answers out of the reply', () => {
    const run = makeRunRecord({ id: 'fix', mode: 'FOLLOW_UP', status: 'COMPLETED' });
    const reviewRequest = {
      reviewRunId: 'review-1',
      items: [{ number: 1, kind: 'FINDING' as const, findingId: 'leak', severity: 'MAJOR' as const, title: 'Listener leaks' }]
    };
    const sent = instruction({ id: 'request', runId: 'fix', mode: 'FOLLOW_UP', text: 'Address the review.', reviewRequest });
    const reply = makeAgentItemRecord({ id: 'reply', runId: 'fix', payload: {
      text: 'Removed the listener.\n```task-monki-review-response\n[{"item": 1, "outcome": "FIXED"}]\n```'
    } });

    const turn = sessionTurn(run, [reply], [sent]);
    expect(turn.opener).toMatchObject({ kind: 'prompt', reviewRequest });
    expect(turn.entries).toEqual([expect.objectContaining({ kind: 'message', text: 'Removed the listener.', answers: [{ item: 1, outcome: 'FIXED' }] })]);
    expect(turn.answer).toBe('Removed the listener.');
    // A reply that is not to a request keeps its text as written.
    expect(sessionTurn(run, [reply], [{ ...sent, reviewRequest: undefined }]).entries[0]).toMatchObject({ text: expect.stringContaining('task-monki-review-response') });
  });
});

function instruction(overrides: Partial<TaskInstruction>): TaskInstruction {
  return {
    id: 'instruction-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sourceRunId: 'run-1',
    sessionId: 'session-1', order: 1, text: 'Next step.', mode: 'QUEUE', status: 'SUBMITTED',
    createdAt: '2026-07-19T12:00:00Z', updatedAt: '2026-07-19T12:00:00Z', ...overrides
  };
}
