import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../shared/chat';
import type { InteractionRequestRecord } from '../../shared/contracts';
import { makeAgentItemRecord, makeRunRecord } from '../../testSupport/rendererRecords';
import { conversationAnswer, conversationPreview, plainProse, sessionEntries, sessionTurn, workedMs, type SessionEntry } from './agentSession';

describe('agent session history', () => {
  it('keeps the markdown of a finished answer, and gives its plain words to a place that shows only the first of them', () => {
    const answer = 'Rounded in `cartTotal`.\n\nBoth tests pass:\n\n- `npm test`';
    const turn = { answer, state: 'completed' } as unknown as Parameters<typeof conversationAnswer>[0];
    expect(conversationAnswer(turn)).toBe(answer);
    expect(plainProse(answer)).toBe('Rounded in cartTotal.\nBoth tests pass:\nnpm test');
    expect(conversationAnswer({ ...turn, state: 'active' })).toBeUndefined();
  });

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

  it('does not claim file changes for a stored named tool without changed-file evidence', () => {
    const entries = sessionEntries(makeRunRecord({ status: 'COMPLETED' }), [
      makeAgentItemRecord({ type: 'FILE_CHANGE', status: 'COMPLETED', payload: { tool: 'todowrite', state: { input: { todos: [] } } } })
    ], []);
    expect(toolRows(entries)).toEqual([expect.objectContaining({ kind: 'tool', label: 'Used', detail: 'todowrite' })]);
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

  it('opens each turn with the message that began it, and puts the ones that joined where they were sent', () => {
    const first = makeRunRecord({ id: 'first', status: 'COMPLETED', startedAt: '2026-07-19T12:00:00Z', endedAt: '2026-07-19T12:02:30Z' });
    const items = [
      makeAgentItemRecord({ id: 'plan-note', runId: 'first', createdAt: '2026-07-19T12:00:10Z', payload: { text: 'Looking at the parser.' } }),
      makeAgentItemRecord({ id: 'read', runId: 'first', type: 'COMMAND_EXECUTION', createdAt: '2026-07-19T12:00:20Z', payload: { command: 'cat README.md', commandActions: [{ type: 'read', name: 'README.md', path: 'README.md' }] } }),
      makeAgentItemRecord({ id: 'done', runId: 'first', createdAt: '2026-07-19T12:02:00Z', payload: { text: 'The parser now accepts tabs.' } })
    ];
    const opened = message({ id: 'opened', runId: 'first', text: 'Fix the parser.' });
    const joined = message({ id: 'joined', runId: 'first', joined: true, text: 'Also keep spaces.', createdAt: '2026-07-19T12:00:15Z' });
    const left = message({ id: 'left', runId: 'first', joined: true, text: 'Left behind.', setAside: { version: 'version-1' } });
    const turn = sessionTurn(first, items, [joined, left, opened]);
    expect(turn.opener).toMatchObject({ kind: 'prompt', text: 'Fix the parser.' });
    expect(turn.opener).not.toHaveProperty('from');
    expect(turn.entries.map((entry) => entry.kind === 'message' ? `${entry.author}: ${entry.text}` : entry.kind)).toEqual([
      'Agent: Looking at the parser.', 'You: Also keep spaces.', 'steps', 'Agent: The parser now accepts tabs.'
    ]);
    expect(turn).toMatchObject({ state: 'completed', durationMs: 150_000, answer: 'The parser now accepts tabs.' });
    // What a failed turn said last is no answer.
    expect(sessionTurn({ ...first, status: 'FAILED' }, items, [opened]).answer).toBeUndefined();
  });

  it('says of a joined message only what is not settled yet: waiting to be read, or perhaps not received', () => {
    const run = makeRunRecord({ status: 'RUNNING' });
    const said = (state: ChatMessage['state']) => sessionEntries(run, [], [message({ joined: true, state })])[0];
    expect(said('HANDED_OVER')).toMatchObject({ status: 'Waiting to be read' });
    expect(said('NOT_KNOWN')).toMatchObject({ status: 'Perhaps not received', resendId: 'message-1' });
    expect(said('READ')).not.toHaveProperty('status');
  });
});

function toolRows(entries: SessionEntry[]) {
  return entries.flatMap((entry) => entry.kind === 'steps' ? entry.steps.flatMap((step) => step.kind === 'tool' ? [step.row] : []) : []);
}

describe('review rounds in the conversation', () => {
  it('opens with the request and takes the answers out of the reply', () => {
    const run = makeRunRecord({ id: 'fix', mode: 'FOLLOW_UP', status: 'COMPLETED' });
    const reviewRequest = {
      reviewRunId: 'review-1',
      items: [{ number: 1, kind: 'FINDING' as const, findingId: 'leak', severity: 'MAJOR' as const, title: 'Listener leaks' }]
    };
    const sent = message({ id: 'request', runId: 'fix', text: 'Address the review.', reviewRequest });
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

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'message-1', chatId: 'task-1', taskId: 'task-1', order: 1, text: 'Next step.', delivery: 'NEXT_STEP', state: 'READ',
    createdAt: '2026-07-19T12:00:00Z', updatedAt: '2026-07-19T12:00:00Z', ...overrides
  };
}
