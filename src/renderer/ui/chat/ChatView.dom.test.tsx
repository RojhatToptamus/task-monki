import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { mainChat, type ChatPause } from '../../../shared/chat';
import type { RunRecord, WorktreeRecord, WorktreeSetup } from '../../../shared/contracts';
import { LEFT_RUNNING } from '../../../shared/agent';
import { CLAUDE_ID, claudeState, codexState } from '../../../testSupport/agentCatalog';
import { chatAgents, ChatPageHost, testChatHost, type TestChatHost } from '../../../testSupport/chatTestKit';
import { renderWithHost, testHost } from '../../../testSupport/hostTestKit';
import {
  makeAgentItemRecord, makeChatMessage, makeChatRecords, makeInteractionRequest, makeQuestionRequest, makeRunRecord, makeTaskRecord
} from '../../../testSupport/rendererRecords';
import type { ChatRecords } from '../../model/chat/chatThread';
import { blockedReason } from '../../../shared/turnFailure';
import { comingTime } from '../../model/formatting';
import { ChatView, type ChatViewProps } from './ChatView';
import type { ChatHost } from './chatHost';
import { NotifyProvider } from '../NotifyContext';
import { Dialog } from '../../parts/Dialog';
import { SETUP_STOPPED } from '../../../shared/worktreeSetup';
import { pieces } from '../../parts/piece';
import { TextField } from '../../parts/TextField';
import { waits } from '../../test/rank';

afterEach(() => vi.useRealTimers());

const render = renderWithHost(testHost({}));
const notify = vi.fn();
const task = makeTaskRecord();
const run = (overrides: Partial<RunRecord> = {}) => makeRunRecord({ chatId: task.id, providerTurnId: 'turn-1', ...overrides });
const opened = makeChatMessage({ runId: 'run-1', text: 'Round the total.' });
/** A chat whose agent works on the first message. */
const working = (overrides: Partial<ChatRecords> = {}) => makeChatRecords({ runs: [run()], chatMessages: [opened], ...overrides });
/** A chat whose agent answered the first message. */
const answered = (overrides: Partial<ChatRecords> = {}) => makeChatRecords({
  runs: [run({ status: 'COMPLETED', endedAt: '2026-07-19T12:05:00.000Z' })], chatMessages: [opened],
  agentItems: [makeAgentItemRecord({ payload: { text: 'It rounds per line now.' } })], ...overrides
});

function show(detail: ChatRecords, { host: overrides = {}, draft, ...props }: Partial<Omit<ChatViewProps, 'host'>> & { host?: Partial<ChatHost>; draft?: string } = {}) {
  const host: TestChatHost = testChatHost(overrides);
  if (draft) host.place(task.id).write(draft);
  const page = (records: ChatRecords) => (
    <NotifyProvider value={notify}>
      <ChatPageHost host={host}>{(kept) => <ChatView detail={records} chatId={task.id} host={kept} label="Chat" {...props} />}</ChatPageHost>
    </NotifyProvider>
  );
  const view = render(page(detail));
  return { host, writing: host.writing, unmount: view.unmount, read: (records: ChatRecords) => view.rerender(page(records)) };
}
/** A host whose chat has words that are not sent. */
function written(text: string): TestChatHost {
  const host = testChatHost();
  host.place(task.id).write(text);
  return host;
}
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const write = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string) => act(async () => { fireEvent.keyDown(field(), { key }); });
const click = (name: string | RegExp, role = 'button') => act(async () => { fireEvent.click(screen.getByRole(role, { name })); });

it('shows a text that the app wrote for the agent in a few words, and opens to all of it', async () => {
  const says = 'The check “test” failed. This is the end of its log: find the cause and repair it.';
  const sent = makeChatMessage({ runId: 'run-1', text: 'BEGIN CHECK LOGS\nnot ok 1', fromBot: { botId: 'bot-1', name: 'Monki', noteIds: [], says } });
  show(working({ chatMessages: [sent] }));
  expect(screen.getByText(new RegExp(`^${says.replace('.', '\\.')}`, 'u'))).toBeTruthy();
  expect(screen.queryByText(/BEGIN CHECK LOGS/u)).toBeNull();
  await click('Show');
  expect(screen.getByText(/BEGIN CHECK LOGS/u)).toBeTruthy();
});

describe('while the agent works', () => {
  it('takes a message, which then stands in the chat and says until when it is not read', async () => {
    const { writing, read } = show(working());
    write('Keep the cents.');
    await press('Enter');
    expect(writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: task.id, text: 'Keep the cents.', delivery: 'NEXT_STEP' }));
    const joined = makeChatMessage({ order: 2, text: 'Keep the cents.', joined: true, runId: 'run-1', state: 'HANDED_OVER' });
    read(working({ chatMessages: [opened, joined] }));
    expect(screen.getByText('Keep the cents.')).toBeTruthy();
    expect(screen.getByText('Waiting to be read')).toBeTruthy();
    read(working({ chatMessages: [opened, { ...joined, state: 'READ' }] }));
    expect(screen.queryByText('Waiting to be read')).toBeNull();
  });

  it('stops with the button or with Escape pressed twice, never with one press', async () => {
    const { writing } = show(working());
    await press('Escape');
    expect(writing.stop).not.toHaveBeenCalled();
    await press('Escape');
    expect(writing.stop).toHaveBeenCalledExactlyOnceWith(task.id);
    await click('Stop');
    expect(writing.stop).toHaveBeenCalledTimes(2);
  });

  it('offers to end an agent that does not stop, and not before it had time to', async () => {
    vi.useFakeTimers();
    const { writing } = show(working({ runs: [run({ status: 'INTERRUPTING' })] }));
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(screen.queryByRole('button', { name: 'End it' })).toBeNull();
    await act(async () => vi.advanceTimersByTime(5_000));
    await click('End it');
    expect(writing.stop).toHaveBeenCalledExactlyOnceWith(task.id, { force: true });
  });

  it('says how many other chats end with the agent, where one program runs them', async () => {
    vi.useFakeTimers();
    show(working({ runs: [run({ status: 'INTERRUPTING' })] }), { host: { endsWith: async () => 2 } });
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(screen.getByRole('button', { name: 'End it and 2 other chats' })).toBeTruthy();
  });
});

describe('the line that says what happens now', () => {
  const command = (output: string | null) => makeAgentItemRecord({ id: 'test', type: 'COMMAND_EXECUTION', status: 'IN_PROGRESS', payload: { command: 'npm test', aggregatedOutput: output } });
  const mark = () => screen.getByText('Thinking').previousElementSibling;

  it('opens only once there is output, stays open then, and its mark goes on without a new start', () => {
    const { read } = show(working());
    const moving = mark();
    expect(screen.getByText('Thinking').closest('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thinking' })).toBeNull();
    read(working({ agentItems: [command(null)] }));
    expect(screen.queryByRole('button', { name: 'Running npm test' })).toBeNull();
    read(working({ agentItems: [command('12 passed')] }));
    fireEvent.click(screen.getByRole('button', { name: 'Running npm test' }));
    expect(screen.getByText('12 passed')).toBeTruthy();
    // The next step has written nothing yet. What the person opened keeps its place, with the way to close it.
    read(working());
    const press = screen.getByRole('button', { name: 'Thinking' });
    expect(press.getAttribute('aria-expanded')).toBe('true');
    press.focus();
    fireEvent.click(press);
    expect(screen.queryByRole('button', { name: 'Thinking' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Chat' }));
    expect(mark()).toBe(moving);
  });
});

describe('the messages that wait above the field', () => {
  const later = makeChatMessage({ order: 2, text: 'Then lint.', state: 'WAITING', delivery: 'AFTER_TURN' });
  const held = (pause: ChatPause) => makeChatRecords({ chats: [{ ...mainChat(task), pause }], chatMessages: [makeChatMessage({ state: 'WAITING', held: true })] });

  it('are changed in the field, which holds them meanwhile, and the words that stood there come back', async () => {
    const { writing } = show(working({ chatMessages: [opened, later] }), { draft: 'Half a thought' });
    expect(screen.getByText('When Codex is done')).toBeTruthy();
    await click('Edit');
    expect(field().value).toBe('Then lint.');
    expect(writing.hold).toHaveBeenLastCalledWith({ id: later.id, editing: true });
    write('Then lint and format.');
    await press('Enter');
    expect(writing.edit).toHaveBeenCalledExactlyOnceWith({ id: later.id, text: 'Then lint and format.', expected: 'Then lint.' });
    expect(writing.send).not.toHaveBeenCalled();
    // The change itself lets the message go: before it arrives, the old words must not.
    expect(writing.hold).not.toHaveBeenCalledWith({ id: later.id, editing: false });
    expect(field().value).toBe('Half a thought');
    await click('Edit');
    await click('Cancel');
    expect(writing.hold).toHaveBeenLastCalledWith({ id: later.id, editing: false });
  });

  it('are held once, however often the page is read while the person changes them', async () => {
    const host = testChatHost();
    const page = () => <ChatPageHost host={{ ...host, agents: chatAgents() }}>{(kept) => <ChatView detail={working({ chatMessages: [opened, { ...later }] })} chatId={task.id} host={kept} label="Chat" />}</ChatPageHost>;
    const view = render(page());
    await click('Edit');
    write('Then lint and format.');
    for (let read = 0; read < 3; read += 1) view.rerender(page());
    expect(host.writing.hold.mock.calls).toEqual([[{ id: later.id, editing: true }]]);
    expect(field().value).toBe('Then lint and format.');
    // The person looks at another chat: the old words must not go out in the place of the changed ones.
    view.unmount();
    expect(host.writing.hold).toHaveBeenCalledOnce();
  });

  it('keep the changed words in the field with the reason where the change came too late', async () => {
    const { writing } = show(working({ chatMessages: [opened, later] }));
    writing.edit.mockRejectedValueOnce(new Error('The agent has it already.'));
    await click('Edit');
    write('Then format.');
    await press('Enter');
    expect(screen.getByRole('alert').textContent).toBe('The agent has it already.');
    expect(field().value).toBe('Then format.');
  });

  it('wait for the agent that works, also once another one is chosen for them', () => {
    show(working({ chats: [{ ...mainChat(task), settings: { runtimeId: 'claude-agent-acp', model: 'opus' } }], chatMessages: [opened, later] }));
    expect(screen.getByRole('button', { name: /^Model: Opus in Claude/u })).toBeTruthy();
    expect(screen.getByText('When Codex is done')).toBeTruthy();
  });

  it('are taken back with Remove', async () => {
    const { writing } = show(working({ chatMessages: [opened, later] }));
    await click('Remove');
    expect(writing.edit).toHaveBeenCalledExactlyOnceWith({ id: later.id });
  });

  it('are resumed by the person after a stop, a failure or a restart, and a refusal says why', async () => {
    const { writing } = show(held({ cause: 'STOPPED', at: task.createdAt }));
    writing.resume.mockRejectedValueOnce(new Error('Another turn is starting.'));
    await click('Resume');
    expect(notify).toHaveBeenCalledWith('Another turn is starting.', 'error', undefined);
    await click('Resume');
    expect(writing.resume).toHaveBeenCalledTimes(2);
  });

  it('lead to the sign-in while the agent is signed out, and go on once it is ready or another one is chosen', async () => {
    const signIn = vi.fn();
    const signedOut = held({ cause: 'SIGNED_OUT', runtimeId: 'codex', at: task.createdAt });
    const agents = { ...chatAgents(), runtimes: [codexState('Sign in to Codex'), claudeState()] };
    const { unmount } = show(signedOut, { host: { signIn, agents } });
    expect(screen.getByText('Codex is signed out')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    await click('Sign in');
    expect(signIn).toHaveBeenCalledOnce();
    unmount();
    const other = show({ ...signedOut, chats: [{ ...signedOut.chats[0]!, settings: { runtimeId: CLAUDE_ID, model: 'opus' } }] }, { host: { signIn, agents } });
    await click('Resume');
    expect(other.writing.resume).toHaveBeenCalledExactlyOnceWith(task.id);
    other.unmount();
    show(signedOut, { host: { signIn } });
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('go to another agent that is ready with one press while a limit holds them', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const { host, writing, unmount } = show(held({ cause: 'LIMIT', runtimeId: 'codex', until, at: task.createdAt }));
    await click('Send with Claude');
    expect(host.update).toHaveBeenCalledExactlyOnceWith({ chatId: task.id, settings: expect.objectContaining({ runtimeId: CLAUDE_ID, model: 'opus' }) });
    expect(writing.resume).toHaveBeenCalledExactlyOnceWith(task.id);
    unmount();
    // The limit is over: the same agent can take them.
    show(held({ cause: 'LIMIT', runtimeId: 'codex', until: '2026-07-19T12:00:00.000Z', at: task.createdAt }));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('go out by themselves when the limit ends, if the person says so, who can take it back', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const limit = held({ cause: 'LIMIT', runtimeId: 'codex', until, at: task.createdAt });
    const first = show(limit, { host: { goesOnByItself: true } });
    await click(`Go on at ${comingTime(until)}`);
    expect(first.host.update).toHaveBeenCalledExactlyOnceWith({ chatId: task.id, goesOn: true });
    first.unmount();
    const planned = show({ ...limit, chats: [{ ...limit.chats[0]!, goesOn: { at: until, runId: 'run-1' } }] }, { host: { goesOnByItself: true } });
    expect(screen.getByText(`Goes on at ${comingTime(until)}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Go on at/u })).toBeNull();
    await click('Cancel');
    expect(planned.host.update).toHaveBeenCalledExactlyOnceWith({ chatId: task.id, goesOn: false });
    planned.unmount();
    // A host that cannot do it offers nothing.
    show(limit);
    expect(screen.queryByRole('button', { name: /^Go on at/u })).toBeNull();
  });

  it('can start at once where only the agents of other tasks hold them back, which the host alone knows', async () => {
    const quiet = makeChatRecords({ chatMessages: [makeChatMessage({ state: 'WAITING' })] });
    const { writing } = show(quiet, { host: { waits: async () => ({ 'message-1': { kind: 'CAPACITY', working: 3 } }) } });
    expect(await screen.findByText('3 agents work now')).toBeTruthy();
    await click('Start now');
    expect(writing.startNow).toHaveBeenCalledExactlyOnceWith(task.id);
  });

  it('from another chat\'s agent go to the agent only with the person\'s yes, and are not the person\'s to reword', async () => {
    const { writing } = show(makeChatRecords({ chatMessages: [makeChatMessage({ state: 'WAITING', needsYes: true, sender: { chatId: 'task-2', title: 'Tax' }, text: 'Drop the cents.' })] }));
    expect(screen.getByText('Drop the cents.').firstChild!.textContent).toBe('Tax');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    await click('Allow');
    expect(writing.allow).toHaveBeenCalledExactlyOnceWith('message-1');
  });
});

describe('going back to an earlier message', () => {
  const second = makeChatMessage({ order: 2, id: 'second', runId: 'run-2', text: 'Name it total.', createdAt: '2026-07-19T12:10:00.000Z' });
  const twoTurns = makeChatRecords({
    runs: [run({ status: 'COMPLETED' }), run({ id: 'run-2', status: 'COMPLETED', startedAt: '2026-07-19T12:10:00.000Z' })], chatMessages: [opened, second]
  });
  const going = { messages: 1, files: [{ path: 'src/total.ts', own: false }, { path: 'README.md', own: true }] };
  const goBack = async () => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Edit and go back' })[1]!); });
  const aside = () => [...document.querySelectorAll(pieces('chat-block'))].map((block) => block.hasAttribute('inert'));

  it('says what goes, warns before it takes the person\'s own changes, and sends the words from that place', async () => {
    const { writing } = show(twoTurns);
    writing.versions.preview.mockResolvedValue({ ...going, files: [...going.files, { path: '.env', own: false, kept: true }] });
    await goBack();
    expect(field().value).toBe('Name it total.');
    expect(screen.getByText('This message and its answer go to an older version')).toBeTruthy();
    // Only what stands from that message on is left behind.
    expect(aside()).toEqual([false, true]);
    // The files stay unless the person chooses otherwise.
    expect(screen.getByRole('radio', { name: 'Keep the files', checked: true })).toBeTruthy();
    expect(screen.queryByText(/^Takes back/u)).toBeNull();
    await click('Files go back too', 'radio');
    expect(screen.getByRole('status').textContent).toBe('Takes back your own change in README.md');
    expect(screen.getByText('.env stays as it is: no version could bring it back')).toBeTruthy();
    write('Name it sum.');
    await press('Enter');
    expect(writing.versions.goBack).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messageId: 'second', text: 'Name it sum.', restoreFiles: true }));
    expect(writing.send).not.toHaveBeenCalled();
    expect(aside()).toEqual([false, false]);
  });

  it.each([['Escape', () => press('Escape')], ['Cancel', () => click('Cancel')]])('changes nothing with %s, and the words that stood in the field come back', async (_name, leave) => {
    const { writing } = show(twoTurns, { draft: 'Half a thought' });
    writing.versions.preview.mockResolvedValue(going);
    await goBack();
    // Another message chosen meanwhile does not take the place of those words.
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Edit and go back' })[0]!); });
    expect(field().value).toBe('Round the total.');
    await leave();
    expect(field().value).toBe('Half a thought');
    expect(aside()).toEqual([false, false]);
    expect(writing.versions.goBack).not.toHaveBeenCalled();
  });

  it('leaves the field as it was where the host cannot say what would go', async () => {
    const { writing } = show(twoTurns, { draft: 'Half a thought' });
    writing.versions.preview.mockRejectedValue(new Error('No tree was kept.'));
    await goBack();
    expect(field().value).toBe('Half a thought');
    expect(aside()).toEqual([false, false]);
  });

  it('leaves a way to return to what was set aside', async () => {
    const { writing } = show(makeChatRecords({ chatMessages: [{ ...second, setAside: { version: 'version-1' } }] }));
    expect(screen.queryByText('Name it total.')).toBeNull();
    await click('Return to it');
    expect(writing.versions.returnTo).toHaveBeenCalledExactlyOnceWith('version-1');
  });
});

describe('a turn that ended badly', () => {
  const failed = (terminalReason: string, status: RunRecord['status'] = 'FAILED') => working({ runs: [run({ status, terminalReason, endedAt: '2026-07-19T12:05:00.000Z' })] });

  it('goes on with one press where trying again can help', async () => {
    const { writing } = show(failed('The model gave no answer.'));
    expect(screen.getByRole('alert').textContent).toBe('Codex failed');
    expect(screen.getByText('The model gave no answer.')).toBeTruthy();
    await click('Continue');
    expect(writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: task.id, text: 'Continue' }));
  });

  it('says that the provider blocked the message, in whose words, and leads back to the message alone', async () => {
    const { writing } = show(failed(blockedReason('Flagged under our usage policy.')));
    writing.versions.preview.mockResolvedValue({ messages: 1, files: [] });
    expect(screen.getByRole('alert').textContent).toBe('Codex did not take this message. Its provider blocked it.');
    expect(screen.getByText('Flagged under our usage policy.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await click('Edit');
    expect(field().value).toBe(opened.text);
    expect(writing.send).not.toHaveBeenCalled();
  });

  it('leads to the sign-in where the agent is signed out', async () => {
    const signIn = vi.fn();
    show(failed('You are not signed in.'), { host: { signIn } });
    await click('Sign in');
    expect(signIn).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it.each([['its limit is reached', 'You have hit your usage limit.', 'Use another agent'], ['its model is gone', 'The model gpt-old does not exist.', 'Choose a model']])(
    'opens the models where %s, and the choice is the chat\'s from then on', async (_name, reason, step) => {
      const { host } = show(failed(reason));
      await click(step);
      const models = screen.getByRole('dialog', { name: 'Model' });
      await act(async () => { fireEvent.click(within(models).getByRole('option', { name: 'Opus in Claude' })); });
      expect(host.update).toHaveBeenCalledWith({ chatId: task.id, settings: expect.objectContaining({ runtimeId: 'claude-agent-acp', model: 'opus' }) });
    });

  it('offers one step where a message waits after it, not two that do the same', async () => {
    const waits = makeChatMessage({ order: 2, text: 'Then lint.', state: 'WAITING', held: true });
    const { writing } = show({ ...failed('The model gave no answer.'), chats: [{ ...mainChat(task), pause: { cause: 'FAILED', at: task.createdAt } }], chatMessages: [opened, waits] });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await click('Resume');
    expect(writing.resume).toHaveBeenCalledExactlyOnceWith(task.id);
  });

  it('sends the words again where they perhaps never arrived, and does not go on without them', async () => {
    const { writing } = show({ ...failed('Task Monki closed during this turn.'), chatMessages: [{ ...opened, state: 'NOT_KNOWN' }] });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await click('Send again');
    expect(writing.resend).toHaveBeenCalledExactlyOnceWith(opened.id);
  });

  it('that the person stopped is no failure', () => {
    show(failed('Stopped by the person.', 'INTERRUPTED'));
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});

describe('what a turn did', () => {
  const command = (id: string, line: string, output: string, exitCode = 0) => makeAgentItemRecord({
    id, providerItemId: id, type: 'COMMAND_EXECUTION', status: exitCode ? 'FAILED' : 'COMPLETED', payload: { command: line, exitCode, aggregatedOutput: output }
  });
  const did = (...steps: ReturnType<typeof command>[]) => show(answered({ agentItems: [...steps, makeAgentItemRecord({ payload: { text: 'Done.' }, createdAt: '2026-07-19T12:04:00.000Z' })] }));

  it('opens to its steps, and a step to what it printed', () => {
    did(command('lint', 'npm run lint', 'clean'), command('test', 'npm test', '12 passed'));
    const line = screen.getByRole('button', { name: 'Ran 2 commands' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(line);
    fireEvent.click(within(document.getElementById(line.getAttribute('aria-controls')!)!).getByRole('button', { name: /npm test$/u }));
    expect(screen.getByRole('group', { name: 'Output' }).textContent).toBe('12 passed');
  });

  it('opens with one press to what its one step printed, and says that the step failed', () => {
    did(command('test', 'npm test', '2 failed', 1));
    fireEvent.click(screen.getByRole('button', { name: 'Ran npm test, which failed' }));
    expect(screen.getByRole('group', { name: 'Output' }).textContent).toBe('2 failed');
  });

  it('says that a command went on after the turn, beside its answer', () => {
    did({ ...command('build', 'npm run build', ''), payload: { command: 'npm run build', [LEFT_RUNNING]: true } });
    expect(screen.getByText('Left a command running')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the answer' })).toBeTruthy();
  });

  it('opens nothing where the line of its one step says everything', () => {
    did(command('read', 'cat missing.txt', '', 1));
    expect(screen.getByText('Ran cat missing.txt, which failed').closest('button')).toBeNull();
  });

  it('ends in the files as Git counts them, which open the turn\'s own diff', async () => {
    const changes = { files: 2, additions: 1, deletions: 1, after: 'tree-2' } as RunRecord['changes'];
    const readTurnDiff = vi.fn(async () => 'diff --git a/src/total.ts b/src/total.ts\n--- a/src/total.ts\n+++ b/src/total.ts\n@@ -1 +1 @@\n-old line\n+new line\n' +
      'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-a\n+b\n');
    show(answered({ runs: [run({ status: 'COMPLETED', changes })] }), { host: { readTurnDiff } });
    await click('2 files changed, 1 lines added, 1 removed');
    expect(readTurnDiff).toHaveBeenCalledExactlyOnceWith('run-1');
    // The first file stands open; the others wait for a press.
    expect(screen.getByRole('group', { name: 'Changes in README.md' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Changes in src/total.ts' })).toBeNull();
    await click(/total\.ts/u);
    expect(screen.getByRole('group', { name: 'Changes in src/total.ts' }).textContent).toContain('new line');
  });

  it('can go on in a task of its own from an answer', async () => {
    const { writing } = show(answered());
    fireEvent.contextMenu(screen.getByText('It rounds per line now.'));
    await click('Branch into a new task', 'menuitem');
    expect(writing.versions.branch).toHaveBeenCalledExactlyOnceWith('run-1');
  });
});

describe('where a chat opens', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is the first words of what is asked before the work starts, and the end of what was said after that', () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(3_000);
    const { read } = show(makeChatRecords({}), { empty: <p>Round the total once.</p> });
    const thread = screen.getByRole('region', { name: 'Chat' });
    expect(thread.scrollTop).toBe(0);
    expect(screen.getByRole('button', { name: 'Go to the end' })).toBeTruthy();
    read(answered());
    expect(thread.scrollTop).toBe(3_000);
  });
});

describe('the page keys in the field', () => {
  const size = (element: HTMLElement, clientHeight: number, scrollHeight: number) => {
    Object.defineProperty(element, 'clientHeight', { value: clientHeight, configurable: true });
    Object.defineProperty(element, 'scrollHeight', { value: scrollHeight, configurable: true });
  };

  it('turn the pages of the chat, and leave the keys and the caret in the field', () => {
    show(answered(), { draft: 'Half a thought' });
    const thread = screen.getByRole('region', { name: 'Chat' });
    size(thread, 500, 3_000);
    thread.scrollTop = 1_000;
    field().focus();
    field().setSelectionRange(4, 4);
    expect(fireEvent.keyDown(field(), { key: 'PageUp' })).toBe(false);
    expect(thread.scrollTop).toBeLessThan(600);
    // A box around the field that is a little higher inside scrolls nothing for it.
    size(field().parentElement!, 100, 120);
    fireEvent.keyDown(field(), { key: 'PageDown' });
    expect(thread.scrollTop).toBe(1_000);
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe(4);
  });

  it('stay in a dialog that the chat opened: neither the page nor the search behind it moves', () => {
    show(answered(), { above: <Dialog title="Commit" onClose={vi.fn()}><TextField lines={3} label="Description" value="" onChange={vi.fn()} /></Dialog> });
    const thread = screen.getByRole('region', { name: 'Chat' });
    size(thread, 500, 3_000);
    thread.scrollTop = 1_000;
    const words = screen.getByRole('textbox', { name: 'Description' });
    expect(fireEvent.keyDown(words, { key: 'PageUp' })).toBe(true);
    expect(fireEvent.keyDown(words, { key: 'f', metaKey: true })).toBe(true);
    expect(thread.scrollTop).toBe(1_000);
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('stay with a long message that scrolls that way itself', () => {
    show(answered(), { draft: 'A long message' });
    const thread = screen.getByRole('region', { name: 'Chat' });
    size(thread, 500, 3_000);
    size(field(), 100, 400);
    thread.scrollTop = 1_000;
    field().scrollTop = 0;
    expect(fireEvent.keyDown(field(), { key: 'PageDown' })).toBe(true);
    expect(thread.scrollTop).toBe(1_000);
    // At its top there is nothing above it, so the key goes on to the chat.
    fireEvent.keyDown(field(), { key: 'PageUp' });
    expect(thread.scrollTop).toBeLessThan(600);
  });
});

describe('the keys in the thread', () => {
  const open = () => {
    show(answered());
    const thread = screen.getByRole('region', { name: 'Chat' });
    Object.defineProperty(thread, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(thread, 'scrollHeight', { value: 3_000, configurable: true });
    // As the styles say it: what fades out at the foot, and one line of words.
    thread.style.setProperty('scroll-padding-bottom', '64px');
    (thread.firstElementChild as HTMLElement).style.lineHeight = '22px';
    thread.scrollTop = 1_000;
    return thread;
  };
  /** Whether the app took the key. Else the browser would move by a number of pixels that a growing turn makes wrong. */
  const takes = (element: HTMLElement, key: string, held = {}) => !fireEvent.keyDown(element, { key, ...held });

  it('lead to its start and its end, not a number of pixels away', () => {
    const thread = open();
    expect(takes(thread, 'Home')).toBe(true);
    expect(thread.scrollTop).toBe(0);
    expect(takes(thread, 'End')).toBe(true);
    expect(thread.scrollTop).toBe(3_000);
  });

  it('turn a page by what could be read of it, so no line is seen only as it fades out', () => {
    const thread = open();
    for (const [key, held] of [['PageDown', {}], [' ', {}]] as const) {
      thread.scrollTop = 1_000;
      expect(takes(thread, key, held)).toBe(true);
      expect(thread.scrollTop).toBe(1_000 + 500 - 64 - 22);
    }
    expect(takes(thread, ' ', { shiftKey: true })).toBe(true);
    expect(thread.scrollTop).toBe(1_000);
    // A long message in a small window leaves less of the thread than the fade is high. The page still goes the way of the key.
    Object.defineProperty(thread, 'clientHeight', { value: 68, configurable: true });
    expect(takes(thread, 'PageUp')).toBe(true);
    expect(thread.scrollTop).toBe(1_000 - 22);
  });

  it('stay with what has them: a button its space bar, and a box its own scroll', () => {
    const thread = open();
    const button = screen.getByRole('button', { name: 'Copy the answer' });
    expect(takes(button, ' ')).toBe(false);
    expect(takes(button, 'PageDown')).toBe(true);
    const box = button.parentElement!;
    box.style.overflowY = 'auto';
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 400, configurable: true });
    expect(takes(button, 'PageDown')).toBe(false);
    // It has nothing above it, so that way the thread moves.
    thread.scrollTop = 1_000;
    expect(takes(button, 'PageUp')).toBe(true);
    expect(thread.scrollTop).toBeLessThan(1_000);
    expect(takes(button, 'Home', { ctrlKey: true })).toBe(false);
  });
});

describe('a reply to a part of an answer', () => {
  const place = { left: 20, right: 90, top: 100, bottom: 120, width: 70, height: 20, x: 20, y: 100, toJSON: () => '' };
  beforeEach(() => {
    Range.prototype.getClientRects = () => [place] as unknown as DOMRectList;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ ...place, left: 0, right: 600, top: 0, bottom: 400, width: 600, height: 400 });
  });
  afterEach(() => vi.restoreAllMocks());
  const select = async (words: string) => {
    const text = screen.getByText(words).firstChild!;
    fireEvent.pointerDown(document.body);
    window.getSelection()!.setBaseAndExtent(text, 0, text, words.length);
    fireEvent.pointerUp(document.body);
    await act(() => new Promise((shown) => requestAnimationFrame(() => shown(undefined))));
  };
  const written = () => waitFor(() => expect(document.activeElement).toBe(field()));
  const QUOTE = '> It rounds per line now.\n\n';

  it('goes under what the person wrote already, as a quote with the caret after it', async () => {
    show(answered(), { draft: 'One more thing.' });
    await select('It rounds per line now.');
    // It comes by itself, so it takes neither the words nor the keys.
    expect(window.getSelection()!.toString()).toBe('It rounds per line now.');
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Reply' }));
    await click('Reply');
    await written();
    expect(field().value).toBe(`One more thing.\n\n${QUOTE}`);
    expect(field().selectionStart).toBe(field().value.length);
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });

  it('is there by key and in the menu of the answer too', async () => {
    show(answered());
    await select('It rounds per line now.');
    fireEvent.keyDown(document.body, { code: 'Digit9', key: '(', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(field().value).toBe(QUOTE));
    write('');
    await select('It rounds per line now.');
    fireEvent.contextMenu(screen.getByText('It rounds per line now.'));
    await click(/^Reply/u, 'menuitem');
    await waitFor(() => expect(field().value).toBe(QUOTE));
  });

  it('stands at the line where the selection ends, or under a longer cell of that row where it would cover words of it', async () => {
    const top = async (longer: number) => {
      Range.prototype.getClientRects = () => [{ ...place, right: longer, bottom: 200, height: 100 }, { ...place, left: 140, right: 160 }] as unknown as DOMRectList;
      await select('It rounds per line now.');
      return Number.parseFloat(screen.getByLabelText('Selected words').style.top);
    };
    show(answered());
    expect(await top(90)).toBeLessThan(150);
    expect(await top(135)).toBeGreaterThanOrEqual(200);
  });

  it('stands beside the button that leads to the end, not under it', async () => {
    show(answered());
    const thread = screen.getByRole('region', { name: 'Chat' });
    Object.defineProperty(thread, 'scrollHeight', { value: 3_000, configurable: true });
    Object.defineProperty(thread, 'clientHeight', { value: 400, configurable: true });
    fireEvent.keyDown(thread, { key: 'End' });
    thread.scrollTop = 800;
    fireEvent.scroll(thread);
    const back = { ...place, left: 284, right: 316, top: 356, bottom: 388 };
    screen.getByRole('button', { name: 'Go to the end' }).closest<HTMLElement>(pieces('chat-end'))!.getBoundingClientRect = () => back;
    Range.prototype.getClientRects = () => [{ ...place, left: 20, right: 290, top: 320, bottom: 340 }] as unknown as DOMRectList;
    await select('It rounds per line now.');
    const { left, top } = screen.getByLabelText('Selected words').style;
    expect(Number.parseFloat(top)).toBeGreaterThanOrEqual(340);
    expect(Number.parseFloat(left) + 64).toBeLessThanOrEqual(back.left);
  });

  it('is not offered for the person\'s own words, nor while the selection goes', async () => {
    show(answered());
    await select('Round the total.');
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
    await select('It rounds per line now.');
    expect(await screen.findByRole('button', { name: 'Reply' })).toBeTruthy();
    window.getSelection()!.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull());
  });
});

describe('a message that did not arrive', () => {
  it('says why, and goes out again or back into the field', async () => {
    const { writing } = show(makeChatRecords({ chatMessages: [makeChatMessage({ state: 'NOT_SENT', detail: 'Codex could not start.' })] }));
    expect(screen.getByRole('alert').textContent).toBe('Not sent: Codex could not start.');
    await click('Send again');
    expect(writing.resend).toHaveBeenCalledExactlyOnceWith('message-1');
    await click('Remove');
    expect(writing.edit).toHaveBeenCalledExactlyOnceWith({ id: 'message-1' });
  });

  it('keeps the words of Git one press away', async () => {
    show(makeChatRecords({ chatMessages: [makeChatMessage({ state: 'NOT_SENT', detail: 'Git failed.', output: 'fatal: not a valid object name' })] }));
    expect(screen.getByRole('alert').textContent).toBe('Not sent: Git failed.');
    const words = screen.getByText('fatal: not a valid object name').closest('details')!;
    expect(words.open).toBe(false);
    fireEvent.click(screen.getByText('Details'));
    expect(words.open).toBe(true);
  });

  it('goes out with other words as the same message, so its files stay with it, and leaves the draft alone', async () => {
    const { writing } = show(makeChatRecords({ chatMessages: [makeChatMessage({ state: 'NOT_SENT', attachmentIds: ['file-1'] })] }), { draft: 'Half a thought' });
    await click('Edit');
    expect(field().value).toBe('Round the total.');
    write('Round each line.');
    await press('Enter');
    expect(writing.edit).toHaveBeenCalledExactlyOnceWith({ id: 'message-1', text: 'Round each line.', expected: 'Round the total.' });
    expect(writing.resend).toHaveBeenCalledExactlyOnceWith('message-1');
    expect(field().value).toBe('Half a thought');
  });
});

describe('one step for one thing', () => {
  const held = makeChatMessage({ order: 2, id: 'waiting', state: 'WAITING', text: 'Then lint.', delivery: 'AFTER_TURN' });

  it('has no way to begin again while the first message waits', () => {
    const waits = show(makeChatRecords({ chatMessages: [makeChatMessage({ state: 'WAITING', held: true })] }), { empty: <button type="button">Start work</button> });
    expect(screen.queryByRole('button', { name: 'Start work' })).toBeNull();
    waits.read(makeChatRecords({}));
    expect(screen.getByRole('button', { name: 'Start work' })).toBeTruthy();
  });

  it('stands above the field while it takes long to arrive, and nothing shows it twice', async () => {
    vi.useFakeTimers();
    const { writing, read } = show(answered());
    writing.send.mockReturnValue(new Promise<void>(() => undefined));
    write('And lint.');
    await press('Enter');
    expect(screen.queryByText('Sending')).toBeNull();
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(screen.getByText('Sending')).toBeTruthy();
    // The page can read the message before the host's answer is here.
    read(answered({ chatMessages: [opened, makeChatMessage({ order: 2, id: writing.send.mock.calls[0]![0].id, state: 'WAITING', text: 'And lint.' })] }));
    expect(screen.queryByText('Sending')).toBeNull();
    expect(screen.getAllByText('And lint.')).toHaveLength(1);
  });

  it('goes on after a failure once, however often it is pressed, and not beside a message that waits', async () => {
    const failed = { runs: [run({ status: 'FAILED', terminalReason: 'No answer.', endedAt: '2026-07-19T12:05:00.000Z' })] };
    const { writing, read } = show(working(failed), { host: {} });
    let stored!: () => void;
    writing.send.mockReturnValue(new Promise<void>((resolve) => { stored = resolve; }));
    await click('Continue');
    await click('Continue');
    expect(writing.send).toHaveBeenCalledTimes(1);
    await act(async () => stored());
    read(working({ ...failed, chatMessages: [opened, held] }));
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('changes a waiting message beside the draft, also when the page goes and comes back', async () => {
    const host = written('Half a thought');
    const page = () => render(<ChatView detail={working({ chatMessages: [opened, held] })} chatId={task.id} host={host} label="Chat" />);
    const first = page();
    await click('Edit');
    expect(field().value).toBe('Then lint.');
    write('Then lint and build.');
    first.unmount();
    // Another chat was open meanwhile. The change goes on where it stood, and the draft waits behind it.
    page();
    expect(field().value).toBe('Then lint and build.');
    // Escape takes back nothing that was changed.
    await press('Escape');
    expect(field().value).toBe('Then lint and build.');
    await click('Cancel');
    expect(field().value).toBe('Half a thought');
  });

  it('has one old message in the field at a time', async () => {
    const turns = [opened, { ...held, held: true as const }];
    const { writing } = show(answered({ chatMessages: turns }));
    writing.versions.preview.mockResolvedValue({ messages: 1, files: [] });
    await click('Edit');
    await click('Edit and go back');
    write('Round it down.');
    await press('Enter');
    expect(writing.versions.goBack).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messageId: 'message-1', text: 'Round it down.' }));
    expect(writing.edit).not.toHaveBeenCalled();
  });
});

it('offers to go on when the limit ends on the turn that it stopped, while nothing else waits', async () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const ended = run({ status: 'FAILED', terminalReason: `You've hit your session limit. (until ${until})` });
  const { host, unmount } = show(answered({ runs: [ended], chatMessages: [opened] }), { host: { goesOnByItself: true } });
  expect(screen.getByText('Codex reached its limit')).toBeTruthy();
  await click(`Go on at ${comingTime(until)}`);
  expect(host.update).toHaveBeenCalledExactlyOnceWith({ chatId: task.id, goesOn: true });
  unmount();
  show(answered({ chats: [{ ...mainChat(task), goesOn: { at: until, runId: ended.id, tries: 1 } }], runs: [ended], chatMessages: [opened] }), { host: { goesOnByItself: true } });
  expect(screen.getByText(`Tries again at ${comingTime(until)}`)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
});

it('names the end of a limit once, above what waits for it', () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const ended = run({ status: 'FAILED', terminalReason: `You've hit your session limit. (until ${until})` });
  const waiting = makeChatMessage({ order: 2, id: 'waiting', state: 'WAITING', held: true, text: 'Then run the tests.' });
  show(answered({ chats: [{ ...mainChat(task), pause: { cause: 'LIMIT', runtimeId: 'codex', until, at: task.createdAt } }], runs: [ended], chatMessages: [opened, waiting] }), { host: { goesOnByItself: true } });
  expect(screen.getAllByText(/limit/u).map((said) => said.textContent)).toEqual(['Codex reached its limit', 'Held at the limit']);
  expect(screen.queryByRole('button', { name: 'Use another agent' })).toBeNull();
  expect(screen.getAllByRole('button', { name: /^Go on at/u })).toHaveLength(1);
});

it('offers nothing to someone who only reads the chat', () => {
  const waiting = makeChatMessage({ order: 2, id: 'waiting', state: 'WAITING', held: true, text: 'Then lint.' });
  const unsent = makeChatMessage({ order: 3, id: 'unsent', state: 'NOT_SENT', text: 'And build.' });
  const chat = { ...mainChat(task), fresh: true as const, pause: { cause: 'STOPPED', at: '2026-07-19T12:00:00.000Z' } as ChatPause };
  show(answered({ chats: [chat], chatMessages: [opened, waiting, unsent] }), { host: { mainIsRead: true } });
  for (const name of ['Resume', 'Edit', 'Remove', 'Send again', 'Keep them', 'Edit and go back']) expect(screen.queryByRole('button', { name })).toBeNull();
});

it('leaves access, and the agent where it has no list of them, to a runner\'s operator', async () => {
  const limit = { ...mainChat(task), pause: { cause: 'LIMIT', at: '2026-07-19T12:00:00.000Z' } as ChatPause };
  const waiting = makeChatMessage({ state: 'WAITING', held: true });
  const { agents: _none, ...host } = testChatHost();
  render(<NotifyProvider value={notify}><ChatPageHost host={{ ...host, operated: true }}>{(kept) => <ChatView detail={makeChatRecords({ chats: [limit], chatMessages: [waiting] })} chatId={task.id} host={kept} label="Chat" />}</ChatPageHost></NotifyProvider>);
  expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Use another agent' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Access/u })).toBeNull();
});

it('says that words for another model wait for the turn\'s end', () => {
  const chat = { ...mainChat(task), settings: { runtimeId: 'codex', model: 'gpt-5.5-mini' } };
  const next = makeChatMessage({ order: 2, id: 'next', state: 'WAITING', text: 'Now quickly.' });
  show(working({ chats: [chat], runs: [run({ requestedSettings: { runtimeId: 'codex', model: 'gpt-5.5' } })], chatMessages: [opened, next] }));
  expect(screen.getByText('When Codex is done')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
});

describe('what the agent asks', () => {
  it('is answered by words in the field, and those for later still wait', async () => {
    const request = makeQuestionRequest([{ question: 'Which currency?', options: [{ label: 'Euro', description: '' }] }]);
    const { writing } = show(working({ interactionRequests: [request] }));
    write('Swiss francs');
    await press('Enter');
    expect(writing.answer).toHaveBeenCalledExactlyOnceWith(request, { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { 'question-1': ['Swiss francs'] } });
    expect(writing.send).not.toHaveBeenCalled();
    write('Then lint.');
    await act(async () => { fireEvent.keyDown(field(), { key: 'Enter', metaKey: true }); });
    expect(writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Then lint.', delivery: 'AFTER_TURN' }));
  });

  it('is refused with a reason that the agent reads next', async () => {
    const request = makeInteractionRequest();
    const { writing } = show(working({ interactionRequests: [request] }));
    await click('No, because…');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), { target: { value: 'Use pnpm here.' } });
    await click('Send no');
    expect(writing.answer).toHaveBeenCalledExactlyOnceWith(request, { interactionType: 'COMMAND_APPROVAL', action: 'DECLINE' });
    expect(writing.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Use pnpm here.' }));
    expect(writing.answer.mock.invocationCallOrder[0]).toBeLessThan(writing.send.mock.invocationCallOrder[0]!);
  });

  it('stays refused where only the reason was not sent, which then stands in the field', async () => {
    const { writing } = show(working({ interactionRequests: [makeInteractionRequest()] }));
    writing.send.mockRejectedValueOnce(new Error('The runner is away.'));
    await click('No, because…');
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), { target: { value: 'Use pnpm here.' } });
    await click('Send no');
    expect(screen.getByText('The runner is away.')).toBeTruthy();
    expect(field().value).toBe('Use pnpm here.');
  });
});

// A page holds as much as it may carry, so one turn with long outputs can be all of it.
it('reads earlier messages until the chat fills its place, one page at a time', () => {
  const grew: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { grew.push(callback); } observe() {} disconnect() {} });
  const onLoad = vi.fn();
  const page = (props: Partial<ChatViewProps>) => <ChatPageHost host={testChatHost()}>{(kept) => <ChatView detail={answered()} chatId={task.id} host={kept} label="Chat" {...props} />}</ChatPageHost>;
  const grow = () => act(() => { for (const callback of grew) callback(); });
  const view = render(page({ earlier: { loading: false, onLoad } }));
  expect(onLoad).toHaveBeenCalledTimes(1);
  view.rerender(page({ earlier: { loading: true, onLoad } }));
  grow();
  expect(onLoad).toHaveBeenCalledTimes(1);
  // The page came, and the chat is still shorter than its place.
  view.rerender(page({ earlier: { loading: false, onLoad } }));
  grow();
  expect(onLoad).toHaveBeenCalledTimes(2);
  const scroller = screen.getByRole('region', { name: 'Chat' });
  Object.defineProperties(scroller, { scrollHeight: { value: 4_000, configurable: true }, clientHeight: { value: 800 } });
  grow();
  expect(onLoad).toHaveBeenCalledTimes(2);
  // What could not be read is not asked for over and over, by the thread or by Find.
  vi.stubGlobal('CSS', { escape: String });
  Object.defineProperties(scroller, { scrollHeight: { value: 100 } });
  view.rerender(page({ earlier: { loading: false, failed: true, onLoad } }));
  grow();
  fireEvent.keyDown(scroller, { key: 'f', metaKey: true });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find in this chat' }), { target: { value: 'nowhere' } });
  expect(onLoad).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Not found')).toBeTruthy();
  vi.unstubAllGlobals();
});

// Catches a chat that let go of its end: the browser tells of the scroll that the app made itself a frame late, when more
// words had come, and it read as a scroll of the person.
it('stays at the end however fast words come, and where the person scrolled to once they went up', () => {
  const settled: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { settled.push(callback); } observe() {} disconnect() {} });
  show(answered());
  const scroller = screen.getByRole('region', { name: 'Chat' });
  let [height, top, tall] = [2_000, 0, 500];
  Object.defineProperties(scroller, {
    clientHeight: { get: () => tall }, scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: (next: number) => { top = Math.max(0, Math.min(next, height - tall)); } }
  });
  const draw = () => act(() => { for (const callback of settled) callback(); });
  const tell = () => fireEvent.scroll(scroller);
  const left = () => height - top - tall;
  draw();
  for (let word = 0; word < 5; word += 1) {
    height += 200;
    tell();
    draw();
    expect(left()).toBe(0);
  }
  expect(scroller.dataset.atEnd).toBe('true');

  // What waits leaves the field, so the view grows, and the browser moves it before the thread knows of its size.
  tall = 580;
  scroller.scrollTop = height - tall - 21;
  tell();
  draw();
  expect([left(), scroller.dataset.atEnd]).toEqual([0, 'true']);
  tall = 500;
  tell();
  draw();
  expect(left()).toBe(0);

  // Up by less than a line, while more comes: they stay there.
  scroller.scrollTop -= 12;
  tell();
  const there = top;
  height += 200;
  draw();
  tell();
  expect([top, scroller.dataset.atEnd]).toEqual([there, 'false']);

  // Back at the end that they see, with more words behind it already.
  scroller.scrollTop = height - 500;
  height += 200;
  tell();
  draw();
  expect([left(), scroller.dataset.atEnd]).toEqual([0, 'true']);
  // A thread that became shorter brings them to its end, and they stay there.
  height -= 300;
  scroller.scrollTop = top;
  tell();
  draw();
  height += 100;
  draw();
  expect(left()).toBe(0);
  vi.unstubAllGlobals();
});

describe('seeing a chat', () => {
  describe('after an absence', () => {
    /** The new turn begins so far over the upper edge of the view, whose thread is 2,000 high and shows 500 at its end. */
    const begins = (above: number) => {
      vi.stubGlobal('CSS', { escape: String });
      const own = HTMLElement.prototype.getBoundingClientRect;
      const spies = [
        vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2_000), vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500),
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.dataset.run ? { ...own.call(this), top: -above } as DOMRect : own.call(this); }),
      ];
      onTestFinished(() => {
        for (const spy of spies) spy.mockRestore();
        vi.unstubAllGlobals();
      });
    };
    const thread = () => screen.getByRole('region', { name: 'Chat' });
    const unread = { chats: [{ ...mainChat(task), readAt: '2026-07-19T11:00:00.000Z' }] };

    it('begins at the first answer that the person has not seen, and offers the way to its end', () => {
      begins(700);
      show(answered(unread));
      expect(thread().dataset.atEnd).toBe('false');
      // A quarter of the view shows what stood there before.
      expect(thread().scrollTop).toBe(2_000 - 700 - 125);
    });

    it('stands at its end where all that is new shows there', () => {
      begins(-100);
      show(answered(unread));
      expect(thread().dataset.atEnd).toBe('true');
    });

    it('does the same as the person comes back to the window, and moves nothing for a turn that ends before their eyes', () => {
      begins(700);
      let away = false;
      const hidden = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => away);
      onTestFinished(() => hidden.mockRestore());
      const goes = (next: boolean) => act(() => { away = next; document.dispatchEvent(new Event('visibilitychange')); });
      const opens = Date.now();
      const after = (minutes: number) => new Date(opens + minutes * 60_000).toISOString();
      const ended = (minutes: number, readAt: string) => answered({ chats: [{ ...mainChat(task), readAt }], runs: [run({ status: 'COMPLETED', endedAt: after(minutes) })] });
      const { read } = show(working(unread));
      read(ended(1, after(-1)));
      expect(thread().dataset.atEnd).toBe('true');
      goes(true);
      read(ended(3, after(2)));
      expect(thread().dataset.atEnd).toBe('true');
      vi.spyOn(Date, 'now').mockReturnValue(opens + 5 * 60_000);
      onTestFinished(() => { vi.mocked(Date.now).mockRestore(); });
      goes(false);
      expect(thread().dataset.atEnd).toBe('false');
    });
  });

  it('marks what ended as seen only while it is on the screen, and once', async () => {
    const read = (overrides: Partial<ChatViewProps>) => show(answered(), overrides).host.update;
    await waitFor(() => expect(read({ seen: true })).toHaveBeenCalledExactlyOnceWith({ chatId: task.id, read: true }));
    expect(read({ seen: false })).not.toHaveBeenCalled();
    const chats = [{ ...mainChat(task), readAt: '2026-07-19T12:06:00.000Z' }];
    expect(show(answered({ chats }), { seen: true }).host.update).not.toHaveBeenCalled();
  });

  it('is all that a teammate can do with a chat that another person drives', () => {
    show(answered({ interactionRequests: [makeInteractionRequest()] }), { host: { mainIsRead: true, answersWith: 'Waiting for Dana' }, foot: <p>Dana drives</p> });
    expect(screen.getByText('It rounds per line now.')).toBeTruthy();
    expect(screen.getByText('Dana drives')).toBeTruthy();
    expect(screen.getByText('Waiting for Dana')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit and go back' })).toBeNull();
    expect(waits(screen.getByRole<HTMLButtonElement>('button', { name: 'Yes' }))).toBe(true);
  });
});

it('names every control and region for a screen reader, in each state of the chat', () => {
  const file = makeAgentItemRecord({ id: 'read', type: 'COMMAND_EXECUTION', payload: { command: 'npm test', status: 'completed', aggregatedOutput: 'ok' } });
  const states: ChatRecords[] = [
    answered({ agentItems: [file, makeAgentItemRecord({ payload: { text: 'Done:\n\n```\ncode\n```' } })], runs: [run({ status: 'COMPLETED', changes: { files: 2, additions: 5, deletions: 1 } as RunRecord['changes'] })] }),
    working({ interactionRequests: [makeInteractionRequest()], chatMessages: [opened, makeChatMessage({ order: 2, state: 'WAITING', delivery: 'AFTER_TURN' })] }),
    working({ interactionRequests: [makeQuestionRequest([{ question: 'Which?', options: [{ label: 'A', description: '' }] }, { question: 'Why?' }])] })
  ];
  for (const detail of states) {
    const { container, unmount } = render(<ChatPageHost host={written('Words')}>{(host) => <ChatView detail={detail} chatId={task.id} host={host} label="Chat" />}</ChatPageHost>);
    for (const role of ['button', 'textbox', 'region', 'radio', 'group']) expect(screen.queryAllByRole(role, { name: '' })).toEqual([]);
    // Every message says who wrote it.
    expect(within(container).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(expect.arrayContaining(['You', 'Codex']));
    unmount();
  }
});

describe('the setup of a new worktree', () => {
  const asked = makeChatMessage({ text: 'Round the total.', state: 'WAITING', held: true });
  const setUp = (setup: WorktreeSetup, overrides: Partial<ChatRecords> = {}) => makeChatRecords({
    task: { ...task, currentWorktreeId: 'worktree-1' }, worktrees: [{ id: 'worktree-1', setup } as WorktreeRecord],
    chats: [{ ...mainChat(task), pause: { cause: 'FAILED', at: task.createdAt } }], chatMessages: [asked], ...overrides
  });

  it('says that it runs, and opens only once the command wrote something', async () => {
    const running: WorktreeSetup = { environment: {}, status: 'RUNNING', startedAt: new Date().toISOString() };
    const starting = { chats: [mainChat(task)], chatMessages: [makeChatMessage({ text: 'Round the total.', state: 'WAITING', runId: 'run-1' })] };
    const { read } = show(setUp(running, starting));
    expect(screen.getByText('Setting up the worktree')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Setting up the worktree' })).toBeNull();
    read(setUp({ ...running, log: 'added 12 packages' }, starting));
    await click('Setting up the worktree');
    expect(screen.getByText('added 12 packages')).toBeTruthy();
  });

  it('asks once what to do after a failure, and offers no Resume that would fail again', async () => {
    const runSetup = vi.fn(async () => undefined);
    const { read } = show(setUp({ environment: {}, status: 'FAILED', reason: 'Git does not ignore .env on this branch.' }), { host: { runSetup } });
    expect(screen.getByText('Git does not ignore .env on this branch.')).toBeTruthy();
    expect(screen.getByText('After the setup')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    await click('Run setup again');
    await click('Go on without setup');
    expect(runSetup.mock.calls).toEqual([['RUN'], ['SKIP']]);
    expect(screen.getByRole('alert')).toBeTruthy();
    // What the person stopped is no failure.
    read(setUp({ environment: {}, status: 'FAILED', reason: SETUP_STOPPED }));
    expect(screen.getByText(SETUP_STOPPED)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks before it runs the code of a pull request, and of no other task', () => {
    const waits: WorktreeSetup = { environment: {}, status: 'WAITING' };
    const pull = { ...task, currentWorktreeId: 'worktree-1', remoteSource: { kind: 'PULL_REQUEST', number: 8 } as NonNullable<typeof task.remoteSource> };
    const { read } = show(setUp(waits, { task: pull }), { host: { runSetup: vi.fn(async () => undefined) } });
    expect(screen.getByRole('button', { name: 'Run setup' })).toBeTruthy();
    read(setUp(waits));
    expect(screen.queryByRole('button', { name: 'Run setup' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });
});
