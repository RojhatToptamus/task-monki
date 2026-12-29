import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatPause } from '../../../shared/chat';
import { mainChat } from '../../../shared/chat';
import type { AgentItemRecord, RunRecord } from '../../../shared/contracts';
import {
  makeAgentItemRecord, makeChatMessage, makeChatRecords, makeInteractionRequest, makeQuestionRequest, makeRunRecord, makeTaskRecord
} from '../../../testSupport/rendererRecords';
import { workingStepOf } from '../../../shared/overviewRunActivity';
import type { LiveMessage } from '../agentSession';
import { chatThread, type ChatRecords, type ChatThread, type ChatThreadOptions } from './chatThread';

const at = (minute: number, second = 0) => `2026-07-19T12:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
const run = (overrides: Partial<RunRecord> = {}) => makeRunRecord({ chatId: 'task-1', providerTurnId: 'turn-1', ...overrides });
const command = (text: string, overrides: Partial<AgentItemRecord> = {}) =>
  makeAgentItemRecord({ id: `command-${text}`, type: 'COMMAND_EXECUTION', payload: { command: text }, ...overrides });

function thread(records: Partial<ChatRecords>, options: Partial<ChatThreadOptions> = {}, pause?: ChatPause): ChatThread {
  const detail = makeChatRecords(records);
  const chat = { ...detail.chats[0]!, ...(pause ? { pause } : {}) };
  return chatThread(detail, chat, { live: new Map(), takesNextStep: true, ...options });
}

/** Where each message stands: in the chat by itself, in a turn, above the field with its cause, or nowhere. */
function placeOf(view: ChatThread, id: string): string {
  const waits = view.waiting.find(({ message }) => message.id === id);
  if (waits) return `waits: ${waits.cause.kind}`;
  for (const block of view.blocks) {
    if (block.kind === 'message' && block.message.id === id) return block.starting ? 'on its way' : 'alone';
    if (block.kind === 'turn' && (block.turn.message?.id === id || block.turn.parts.some((part) => part.key === id))) return `in ${block.turn.run.id}`;
  }
  return 'nowhere';
}

describe('where a message stands', () => {
  const working = run({ status: 'RUNNING' });
  const opened = makeChatMessage({ runId: 'run-1' });
  const waiting = (overrides: Partial<ChatMessage> = {}) => makeChatMessage({ order: 2, state: 'WAITING', createdAt: at(1), ...overrides });

  it.each([
    ['goes out at once in a quiet chat', {}, waiting(), 'on its way'],
    ['joins a working agent that takes it at its next step', { runs: [working] }, waiting(), 'on its way'],
    ['waits for the turn\'s end where the person chose so', { runs: [working] }, waiting({ delivery: 'AFTER_TURN' }), 'waits: AFTER_TURN'],
    ['waits for the turn\'s end with files, which join no turn', { runs: [working] }, waiting({ attachmentIds: ['file-1'] }), 'waits: AFTER_TURN'],
    ['waits for the person\'s answer', { runs: [working], interactionRequests: [makeInteractionRequest()] }, waiting(), 'waits: AFTER_ANSWER'],
    ['waits for a review of the same files', { runs: [makeRunRecord({ id: 'review', mode: 'REVIEW' })] }, waiting(), 'waits: REVIEW'],
    ['waits for the person\'s yes when another agent wrote it', {}, waiting({ needsYes: true, sender: { chatId: 'task-2', title: 'Tax' } }), 'waits: NEEDS_YES'],
    ['waits for Resume once held', {}, waiting({ held: true }), 'waits: PAUSED'],
    ['stands alone when it could not be sent', {}, waiting({ state: 'NOT_SENT' }), 'alone'],
    ['stands alone when nobody knows whether it arrived', {}, waiting({ state: 'NOT_KNOWN' }), 'alone'],
    ['stands inside the turn it joined', { runs: [working] }, waiting({ state: 'HANDED_OVER', joined: true, runId: 'run-1' }), 'in run-1'],
    ['stands nowhere once the person went back before it', {}, waiting({ state: 'READ', setAside: { version: 'version-1' } }), 'nowhere']
  ] as const)('%s', (_name, records, message, place) => {
    const { runs = [], interactionRequests = [] } = records as Partial<ChatRecords>;
    const view = thread({ runs, interactionRequests, chatMessages: [opened, message] });
    expect(placeOf(view, message.id)).toBe(place);
    // Whatever goes out now can be stopped; what waits for the person cannot.
    expect(view.working).toBe(runs.some((candidate) => candidate.chatId) || place === 'on its way');
  });

  it('waits for an agent that takes nothing during its turn, and sends one after the other', () => {
    const second = waiting({ order: 3, id: 'second' });
    const busy = thread({ runs: [working], chatMessages: [opened, waiting()] }, { takesNextStep: false });
    expect(placeOf(busy, 'message-2')).toBe('waits: AFTER_TURN');
    const quiet = thread({ chatMessages: [waiting(), second] });
    expect([placeOf(quiet, 'message-2'), placeOf(quiet, 'second')]).toEqual(['on its way', 'waits: EARLIER']);
  });

  it('takes the host\'s word that other tasks hold every place, but never over a cause that the page sees itself', () => {
    const hostCauses = { 'message-2': { kind: 'CAPACITY' as const, working: 3 } };
    expect(thread({ chatMessages: [waiting()] }, { hostCauses }).waiting).toEqual([{ message: waiting(), cause: { kind: 'CAPACITY', working: 3 } }]);
    expect(placeOf(thread({ chatMessages: [waiting({ held: true })] }, { hostCauses }), 'message-2')).toBe('waits: PAUSED');
    // An old answer of the host does not hold back a message that goes to the working agent now.
    expect(placeOf(thread({ runs: [working], chatMessages: [opened, waiting()] }, { hostCauses }), 'message-2')).toBe('on its way');
  });

  it.each([[{}, true], [{ held: true }, false], [{ state: 'NOT_SENT' }, false]] as const)('never holds what the app says to a bot, also not before its turn begins (%o)', (change, works) => {
    const view = thread({ chatMessages: [waiting({ ...change, wake: { notices: ['Look at their projects.'], taskIds: [] } })] }, { bot: { said: [] } });
    expect([view.blocks, view.waiting, view.working]).toEqual([[], [], works]);
  });

  it('says why held messages are held', () => {
    const pause: ChatPause = { cause: 'LIMIT', until: at(30), at: at(1) };
    expect(thread({ chatMessages: [waiting({ held: true })] }, {}, pause).waiting[0]!.cause).toEqual({ kind: 'PAUSED', pause });
  });
});

describe('the turns of a chat', () => {
  it('shows its own turns in order and leaves out those of other chats, helpers and what was set aside', () => {
    const view = thread({
      runs: [
        run({ id: 'second', startedAt: at(5) }), run({ id: 'first', status: 'COMPLETED', startedAt: at(1) }),
        run({ id: 'left', status: 'COMPLETED', startedAt: at(3) }), run({ id: 'helper', mode: 'SUBAGENT', startedAt: at(6) }),
        run({ id: 'shortened', mode: 'COMPACTION', startedAt: at(6) }), run({ id: 'side', chatId: 'side-1', startedAt: at(6) })
      ],
      chatMessages: [
        makeChatMessage({ order: 1, runId: 'first', createdAt: at(1) }),
        makeChatMessage({ order: 2, runId: 'left', createdAt: at(3), setAside: { version: 'version-1' } }),
        makeChatMessage({ order: 3, id: 'left-too', createdAt: at(4), setAside: { version: 'version-1' } }),
        makeChatMessage({ order: 4, runId: 'second', createdAt: at(5) })
      ]
    });
    // What was left behind is one line where it stood, whatever number of messages it holds.
    expect(view.blocks.map((block) => (block.kind === 'aside' ? { version: block.version, count: block.count } : block.key)))
      .toEqual(['first', { version: 'version-1', count: 2 }, 'second']);
    expect(view.turn?.run.id).toBe('second');
  });

  it('puts a failure to start on the message, not on an empty turn beside it', () => {
    const failed = run({ status: 'FAILED', providerTurnId: undefined, terminalReason: 'Codex could not start.' });
    const message = makeChatMessage({ runId: 'run-1', state: 'NOT_SENT', detail: 'Codex could not start.' });
    expect(thread({ runs: [failed], chatMessages: [message] }).blocks.map((block) => block.kind)).toEqual(['message']);
    // Once the agent had the words, the turn stands and says why it ended.
    const ended = thread({ runs: [{ ...failed, providerTurnId: 'turn-1' }], chatMessages: [{ ...message, state: 'READ' }] });
    expect(ended.blocks).toMatchObject([{ kind: 'turn', turn: { message: { id: 'message-1' }, failure: { cause: 'OTHER' } } }]);
  });

  it('reads another person\'s private turn as one row that says nothing of what was said', () => {
    const items = [makeAgentItemRecord({ payload: { text: 'The secret plan.' } })];
    const view = thread({ runs: [run({ status: 'COMPLETED' })], agentItems: items, chatMessages: [makeChatMessage({ runId: 'run-1' })] }, { summaryRunIds: ['run-1'] });
    expect(view.turn).toMatchObject({ summary: {}, parts: [] });
    expect(view.turn!.answer).toBeUndefined();
  });
});

it('keeps a turn the same for as long as its own records are, and makes it anew with each of them', () => {
  const known: ChatThreadOptions['known'] = new Map();
  const records = makeChatRecords({
    runs: [run({ id: 'old', startedAt: at(0) }), run({ id: 'now', status: 'RUNNING', startedAt: at(5) })],
    chatMessages: [makeChatMessage({ runId: 'old' })], agentItems: [command('npm test', { runId: 'old' })]
  });
  const turns = (change: Partial<ChatRecords> = {}, live: ChatThreadOptions['live'] = new Map()) =>
    chatThread({ ...records, ...change }, records.chats[0]!, { live, takesNextStep: true, known }).blocks;
  const [old, now] = turns();
  // Another turn's words and records, and a message that waits, are nothing of the old one.
  const [same, written] = turns({ agentItems: [...records.agentItems, command('npm run lint', { runId: 'now' })], chatMessages: [...records.chatMessages, makeChatMessage({ id: 'next', order: 2, state: 'WAITING' })] },
    new Map([['now', [{ kind: 'MESSAGE', itemId: 'live', text: 'Done', at: at(6), from: 0 }]]]));
  expect(same).toBe(old);
  expect(written).not.toBe(now);
  for (const change of [
    { agentItems: [...records.agentItems, command('npm run lint', { runId: 'old' })] }, { chatMessages: [makeChatMessage({ runId: 'old', text: 'Another request' })] },
    { interactionRequests: [makeInteractionRequest({ runId: 'old' })] }, { runs: [{ ...records.runs[0]!, status: 'FAILED' as const }, records.runs[1]!] }
  ]) expect(turns(change)[0]).not.toBe(turns()[0]);
});

describe('what a working turn does now', () => {
  const now = (status: RunRecord['status'], items: AgentItemRecord[], extra: Partial<ChatRecords> = {}, live: LiveMessage[] = []) =>
    thread({ runs: [run({ status })], agentItems: items, ...extra }, { live: new Map([['run-1', live]]) }).turn!;
  const words = (turn: ReturnType<typeof now>) => turn.working?.words;

  it('names the step under way in the working line alone, with what it writes', () => {
    const turn = now('RUNNING', [
      command('git status', { createdAt: at(1), payload: { command: 'git status', status: 'completed', exitCode: 0 } }),
      command('npm test', { createdAt: at(2), status: 'IN_PROGRESS', payload: { command: 'npm test', aggregatedOutput: 'ok 1\nok 2' } })
    ]);
    expect(turn.working).toMatchObject({ state: 'running', words: 'Running npm test', output: expect.stringContaining('ok 2') });
    expect(turn.parts.map((part) => part.kind === 'steps' && part.words)).toEqual(['Ran git status']);
  });

  it('still names the step while words that the person sent meanwhile stand after it', () => {
    const joined = makeChatMessage({ id: 'joined', runId: 'run-1', joined: true, state: 'HANDED_OVER', text: 'Keep the cents.', createdAt: at(3) });
    const turn = now('RUNNING', [command('npm test', { createdAt: at(2), status: 'IN_PROGRESS', payload: { command: 'npm test' } })], { chatMessages: [joined] });
    expect(turn.working?.words).toBe('Running npm test');
    expect(turn.parts.map((part) => part.kind)).toEqual(['message']);
  });

  it('keeps what was said before a step before it, while the turn works and once its words are stored', () => {
    const sleep = (status: AgentItemRecord['status']) => command('sleep 12', { createdAt: at(2), status, payload: { command: 'sleep 12' } });
    const parts = (turn: ReturnType<typeof now>) => turn.parts.map((part) => (part.kind === 'message' ? part.text : part.kind === 'steps' ? part.words : part.kind));
    const before: LiveMessage = { kind: 'MESSAGE', itemId: 'first', text: 'Starting now.', at: at(3), begunAt: at(1), from: 0 };
    const running = now('RUNNING', [sleep('IN_PROGRESS')], {}, [before]);
    expect(words(running)).toBe('Running sleep 12');
    expect(parts(running)).toEqual(['Starting now.']);
    const after: LiveMessage = { kind: 'MESSAGE', itemId: 'second', text: 'It is', at: at(5), begunAt: at(4), from: 0 };
    const writing = now('RUNNING', [sleep('COMPLETED')], {}, [before, after]);
    expect(words(writing)).toBe('Writing');
    expect(parts(writing)).toEqual(['Starting now.', 'Ran sleep 12', 'It is']);
    // Words without the time of their start, as another computer sends them, stand last.
    expect(parts(now('RUNNING', [sleep('COMPLETED')], {}, [{ kind: 'MESSAGE', itemId: 'late', text: 'It is', at: at(1), from: 0 }]))).toEqual(['Ran sleep 12', 'It is']);
    // An agent's words can be stored all at once when its turn ends.
    const stored = (id: string, text: string, begun: number) =>
      makeAgentItemRecord({ id, providerItemId: id, payload: { text }, createdAt: at(9), updatedAt: at(9), providerStartedAt: at(begun), providerCompletedAt: at(begun, 3) });
    const thought = { ...stored('thought', 'I wait.', 3), type: 'REASONING_SUMMARY' as const };
    const done = now('COMPLETED', [sleep('COMPLETED'), stored('first', 'Starting now.', 1), thought, stored('second', 'It is over.', 4)]);
    expect(parts(done)).toEqual(['Starting now.', 'Ran sleep 12', 'It is over.']);
    expect(done.answer).toBe('It is over.');
    expect(done.parts[1]).toMatchObject({ steps: [{ kind: 'tool' }, { kind: 'reasoning', seconds: 3 }] });
  });

  it('says that it starts, thinks, writes or stops, and nothing while it waits for the person or once it ended', () => {
    const said = makeAgentItemRecord({ status: 'IN_PROGRESS', payload: { text: 'I will' } });
    expect(words(now('STARTING', []))).toBe('Starting');
    expect(words(now('RUNNING', []))).toBe('Thinking');
    expect(words(now('RUNNING', [said]))).toBe('Writing');
    expect(words(now('RUNNING', [], {}, [{ kind: 'MESSAGE', itemId: 'item', text: 'I will', at: at(1), from: 0 }]))).toBe('Writing');
    expect(words(now('INTERRUPTING', [said]))).toBe('Stopping');
    expect(now('AWAITING_USER_INPUT', [said], { interactionRequests: [makeQuestionRequest([{ question: 'Which?' }])] }).working).toBeUndefined();
    expect(now('COMPLETED', [said]).working).toBeUndefined();
    // Whether a lost agent works is not known, so nothing claims that it does.
    expect(now('RECOVERY_REQUIRED', [said])).toMatchObject({ failure: { cause: 'NO_ANSWER' } });
    expect(now('RECOVERY_REQUIRED', [said]).working).toBeUndefined();
  });

  it.each([
    ['a command that runs', [command('npm test', { status: 'IN_PROGRESS', payload: { command: 'npm test' } })], 'Running npm test'],
    ['words after a step', [command('npm test', { createdAt: at(1) }), makeAgentItemRecord({ createdAt: at(2), payload: { text: 'It is' } })], 'Writing'],
    ['nothing after a step', [command('npm test', { payload: { command: 'npm test', status: 'completed', exitCode: 0 } })], 'Thinking']
  ])('gives a list, which reads the stored records alone, the words of the chat: %s', (_name, items, said) => {
    expect([words(now('RUNNING', items)), workingStepOf(run({ status: 'RUNNING' }), items).words]).toEqual([said, said]);
  });
});

describe('what a group of finished steps did', () => {
  const file = (path: string) => makeAgentItemRecord({ id: path, type: 'FILE_CHANGE', payload: { changes: [{ path, kind: 'update' }] } });
  const read = (path: string) => command(`cat ${path}`, { payload: { command: `cat ${path}`, commandActions: [{ type: 'read', name: path, path }] } });
  const line = (items: AgentItemRecord[], overrides: Partial<RunRecord> = {}) => {
    const parts = thread({ runs: [run({ status: 'COMPLETED', ...overrides })], agentItems: items.map((item, index) => ({ ...item, createdAt: at(1, index) })) }).turn!.parts;
    return parts.map((part) => (part.kind === 'steps' ? part.words : part.kind));
  };
  const changes = { after: 'tree-2', before: 'tree-1', files: 1, additions: 1, deletions: 0 } as unknown as RunRecord['changes'];

  it('names one thing of a kind and counts several, each file once', () => {
    expect(line([read('README.md'), command('npm test')])).toEqual(['Read README.md, ran npm test']);
    expect(line([read('a.ts'), read('b.ts'), read('a.ts'), command('npm test'), command('npm run lint')])).toEqual(['Read 2 files, ran 2 commands']);
  });

  it('names what it looked for on the web and the pages it read', () => {
    const web = (id: string, payload: unknown) => makeAgentItemRecord({ id, type: 'WEB_SEARCH', payload });
    const search = web('search', { type: 'webSearch', query: 'vat rate for books', action: { type: 'search', query: 'vat rate for books' } });
    const page = (url: string) => web(url, { kind: 'fetch', title: 'Fetch', rawInput: { url } });
    expect(line([search, page('https://example.com/a')])).toEqual(['Searched for vat rate for books, read https://example.com/a']);
    expect(line([page('https://example.com/a'), page('https://example.com/b')])).toEqual(['Read 2 pages']);
  });

  it('leaves changed files to the turn\'s last row where Git counts them', () => {
    expect(line([file('src/a.ts'), command('npm test')])).toEqual(['Changed src/a.ts, ran npm test']);
    expect(line([file('src/a.ts'), command('npm test')], { changes })).toEqual(['Ran npm test']);
    expect(line([file('src/a.ts')], { changes })).toEqual([]);
  });

  it('names every command the person approved, and what was listed', () => {
    const list = command('ls -la', { providerItemId: 'list', payload: { command: 'ls -la', commandActions: [{ type: 'listFiles', path: null }] } });
    expect(line([list, read('README.md')])).toEqual(['Listed project files, read README.md']);
    const asked = makeInteractionRequest({ providerItemId: 'list', status: 'RESOLVED' });
    const { turn } = thread({ runs: [run({ status: 'COMPLETED' })], agentItems: [list], interactionRequests: [asked] });
    expect(turn!.parts).toMatchObject([{ words: 'Ran ls -la', steps: [{ row: { label: 'Ran', detail: 'ls -la' } }] }]);
  });

  it('says of its own tools what they did, with the chat by its name', () => {
    const chatNames = new Map([['task-2', 'Tax for books']]);
    const reads = (status: AgentItemRecord['status']) => makeAgentItemRecord({ id: 'reads', type: 'MCP_TOOL_CALL', status, payload: { title: 'mcp__task-monki-chats__read_chat', rawInput: { chat: 'task-2' } } });
    const told = (status: RunRecord['status'], item: AgentItemRecord['status'], options: Partial<ChatThreadOptions> = { chatNames }) => {
      const turn = thread({ runs: [run({ status })], agentItems: [reads(item)] }, options).turn!;
      return turn.working?.words ?? turn.parts.map((part) => part.kind === 'steps' && part.words).join();
    };
    expect(told('RUNNING', 'IN_PROGRESS')).toBe('Reading “Tax for books”');
    expect(told('COMPLETED', 'COMPLETED')).toBe('Read “Tax for books”');
    expect(told('COMPLETED', 'COMPLETED', {})).toBe('Read another chat');
    expect(told('INTERRUPTED', 'IN_PROGRESS')).toBe('Stopped reading “Tax for books”');
    expect(told('COMPLETED', 'FAILED')).toBe('Could not read “Tax for books”');
    // An answer goes to the chat whose agent opened the turn, which the call does not name.
    const opened = makeChatMessage({ runId: 'run-1', sender: { chatId: 'task-3', title: 'Prices' } });
    const answers = makeAgentItemRecord({ type: 'DYNAMIC_TOOL_CALL', payload: { tool: 'reply_to_chat', arguments: { message: 'Yes.' } } });
    expect(thread({ runs: [run({ status: 'COMPLETED' })], agentItems: [answers], chatMessages: [opened] }).turn!.parts).toMatchObject([{ words: 'Answered “Prices”' }]);
  });

  it('does not claim that a step was done which failed or was stopped', () => {
    const step = (id: string, status: AgentItemRecord['status'], type: AgentItemRecord['type'], payload: unknown) => makeAgentItemRecord({ id, status, type, payload });
    const missing = step('missing', 'FAILED', 'OTHER', { kind: 'read', locations: [{ path: 'src/gone.ts' }] });
    const refused = step('refused', 'FAILED', 'FILE_CHANGE', { kind: 'edit', locations: [{ path: 'src/a.ts' }] });
    const listOf = (items: AgentItemRecord[], status: RunRecord['status']) => thread({ runs: [run({ status })], agentItems: items }).turn!.parts
      .flatMap((part) => (part.kind === 'steps' ? part.steps.flatMap((entry) => (entry.kind === 'tool' ? [`${entry.row.label} ${entry.row.detail}`] : [])) : []));
    expect(line([missing])).toEqual(['Could not read src/gone.ts']);
    expect(line([missing, refused, command('npm test')], { changes })).toEqual(['2 steps failed, ran npm test']);
    expect(listOf([missing, refused], 'COMPLETED')).toEqual(['Could not read src/gone.ts', 'Could not edit src/a.ts']);
    const under = step('under', 'IN_PROGRESS', 'OTHER', { kind: 'read', locations: [{ path: 'README.md' }] });
    expect(line([under], { status: 'INTERRUPTED' })).toEqual(['Stopped reading README.md']);
    expect(listOf([under], 'INTERRUPTED')).toEqual(['Stopped reading README.md']);
  });

  it('does not claim that a declined command ran', () => {
    expect(line([command('rm -rf build', { status: 'DECLINED' })])).toEqual(['Declined rm -rf build']);
    // What its agent says of an outcome is no outcome.
    const { turn } = thread({ runs: [run({ status: 'COMPLETED' })], agentItems: [command('rm notes.md', { status: 'DECLINED', payload: { command: 'rm notes.md', aggregatedOutput: 'Command failed' } })] });
    expect(JSON.stringify(turn!.parts)).not.toContain('Command failed');
  });
});

it('blocks only the main chat for a review: side chats change no files', () => {
  const task = makeTaskRecord();
  const side = { ...mainChat(task), id: 'side-1', kind: 'SIDE' as const };
  const detail = makeChatRecords({
    task, chats: [mainChat(task), side], runs: [makeRunRecord({ id: 'review', mode: 'REVIEW' })],
    chatMessages: [makeChatMessage({ chatId: 'side-1', state: 'WAITING' })]
  });
  expect(placeOf(chatThread(detail, side, { live: new Map(), takesNextStep: true }), 'message-1')).toBe('on its way');
});
