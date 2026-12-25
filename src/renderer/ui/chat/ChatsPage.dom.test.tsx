import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mainChat, type ChatListEntry } from '../../../shared/chat';
import type { Repository, TaskDetailSnapshot } from '../../../shared/contracts';
import type { TaskDetailPage } from '../../../shared/taskDetailPage';
import { chatAgents } from '../../../testSupport/chatTestKit';
import { testHost, type OperationStubs } from '../../../testSupport/hostTestKit';
import { makeChatMessage, makeChatRecords, makeRunRecord, makeTaskRecord, TEST_NOW } from '../../../testSupport/rendererRecords';
import type { ChatRecords } from '../../model/chat/chatThread';
import { ChatJump } from './ChatJump';
import { ChatsPage, type ChatsPlace } from './ChatsPage';

beforeEach(() => window.localStorage.clear());

const repository = (id: string, name: string): Repository =>
  ({ id, kind: 'FOLDER', name, path: `/work/${name}`, status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW });
const repositories = [repository('repository-1', 'billing'), repository('repository-2', 'website')];
const entry = (taskId: string, title: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry =>
  ({ taskId, chatId: taskId, title, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, at: TEST_NOW, sides: [], ...overrides });

const talk = makeTaskRecord({ id: 'talk-1', kind: 'TALK', title: 'Why a map?' });
const page = (records: Partial<ChatRecords> & { task: ChatRecords['task'] }): TaskDetailPage => {
  const none = Object.fromEntries(['iterations', 'gitSnapshots', 'githubRepositories', 'branchPublications', 'pullRequests', 'ciRollups', 'reviewRollups', 'mergeSnapshots',
    'agentServers', 'agentUsageSnapshots', 'agentSettingsObservations', 'agentSubagentObservations', 'previewGenerations', 'artifacts', 'textExcerpts'].map((key) => [key, []]));
  return {
    kind: 'FULL', detail: { ...none, ...makeChatRecords(records) } as unknown as TaskDetailSnapshot,
    paging: { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
  };
};
const started = page({
  task: talk, runs: [makeRunRecord({ taskId: talk.id, chatId: talk.id, status: 'COMPLETED', mode: 'ANALYSIS' })],
  chatMessages: [makeChatMessage({ chatId: talk.id, taskId: talk.id, runId: 'run-1', text: 'Why a map?' })]
});

function show(ops: OperationStubs, initial: ChatsPlace = {}) {
  const host = testHost({ updateChat: vi.fn(async () => undefined), warmTask: vi.fn(async () => undefined), readChatWaits: async () => ({}), ...ops });
  const calls = { onOpenTask: vi.fn(), onFind: vi.fn(), onEffect: vi.fn() };
  const places: ChatsPlace[] = [];
  function Page() {
    const [place, setPlace] = useState(initial);
    const [bar, setBar] = useState<HTMLElement | null>(null);
    places.push(place);
    return <>
      <header ref={setBar} />
      <ChatsPage client={host} repositories={repositories} agents={chatAgents()} agentsReading={false} defaultSettings={{ runtimeId: 'codex', model: 'gpt-5.5' }} place={place} onPlace={setPlace}
        titlebarSlot={bar} fallbackFocus={{ current: null }} {...calls} />
    </>;
  }
  render(<Page />);
  return { host, ...calls, place: () => places.at(-1) };
}
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.tm-chats__row')];
const press = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
const list = () => within(screen.getByRole('navigation', { name: 'Chats' }));

it('deletes a chat without a task only after a second yes, and goes to a new one', async () => {
  const deleteTask = vi.fn(async () => ({ taskId: talk.id, removedWorktree: false }));
  const { place } = show({ listChats: async () => [], getTaskDetail: async () => started, deleteTask }, { taskId: talk.id });
  fireEvent.keyDown(await screen.findByRole('button', { name: 'More' }), { key: 'ArrowDown' });
  await press(await screen.findByRole('menuitem', { name: 'Delete chat' }));
  expect(deleteTask).not.toHaveBeenCalled();
  await press(within(screen.getByRole('dialog', { name: 'Delete chat?' })).getByRole('button', { name: 'Delete chat' }));
  // The repository's own folder is never a worktree to remove.
  expect(deleteTask).toHaveBeenCalledWith({ taskId: talk.id, removeWorktree: false });
  expect(place()).toEqual({});
});

describe('the list of chats', () => {
  const entries = [
    entry('a', 'Round the tax', { unread: true }),
    entry('b', 'Name the total', { state: 'NEEDS_PERSON', needs: 'QUESTION', repositoryId: 'repository-2', sides: [
      { chatId: 'side-1', title: 'What is net?', state: 'QUIET', unread: true }, { chatId: 'side-2', title: 'Settled', state: 'QUIET', unread: false }
    ] }),
    entry('c', 'Lint', { state: 'WORKING', since: TEST_NOW })
  ];

  it('begins with those that wait for the person, says what for, and what is unread', async () => {
    show({ listChats: async () => entries });
    await list().findByText('Needs you');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Name the total.*Asks a question/u), 'What is net?, unread', expect.stringMatching(/^Round the tax, unread/u), expect.stringMatching(/^Lint/u)
    ]);
    // Names of repositories stand only where the chats are of several.
    expect(rows()[0]!.textContent).toContain('website');
    expect(list().getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Chats', 'Needs you', 'Recent']);
  });

  it('is walked with the arrow keys, around its ends, and opens a chat or its side chat', async () => {
    const { place } = show({ listChats: async () => entries, getTaskDetail: () => new Promise(() => undefined) });
    await list().findByText('Needs you');
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    rows()[0]!.focus();
    press('ArrowUp');
    expect(document.activeElement).toBe(rows()[3]);
    press('ArrowDown');
    press('ArrowDown');
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.click(document.activeElement!);
    expect(place()).toEqual({ taskId: 'b', sideChatId: 'side-1' });
  });

  it('marks the open chat and shows nothing of it as unread', async () => {
    show({ listChats: async () => entries, getTaskDetail: () => new Promise(() => undefined) }, { taskId: 'a' });
    const row = await list().findByRole('button', { name: /^Round the tax/u });
    expect(row.getAttribute('aria-current')).toBe('page');
    expect(row.textContent).not.toContain('unread');
  });

  it('is read again when a chat changes', async () => {
    const listChats = vi.fn(async () => [] as ChatListEntry[]);
    const { host } = show({ listChats });
    expect(await list().findByText('No chats yet')).toBeTruthy();
    listChats.mockResolvedValue([entry('a', 'Round the tax')]);
    act(() => host.emit({ type: 'chat.updated', scope: { kind: 'TASK', taskId: 'a' }, payload: { chatId: 'a' }, at: TEST_NOW }));
    expect(await list().findByRole('button', { name: /^Round the tax/u })).toBeTruthy();
  });

  it('hides and comes back from the keyboard and its button', async () => {
    show({ listChats: async () => entries });
    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true });
    expect(screen.queryByRole('navigation', { name: 'Chats' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the list of chats' }));
    expect(list().getByRole('heading', { name: 'Chats' })).toBeTruthy();
  });
});

describe('a new chat', () => {
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'New chat' });
  const send = () => act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }); });

  it('is about the chosen repository, and opens with its first message', async () => {
    const startTalk = vi.fn(async (_input: object) => ({ taskId: talk.id }));
    const { place } = show({ startTalk, getTaskDetail: async () => started });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Repository: billing' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'website' }));
    fireEvent.change(field(), { target: { value: 'Why a map?' } });
    await send();
    expect(startTalk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ repositoryId: 'repository-2', text: 'Why a map?', settings: expect.objectContaining({ runtimeId: 'codex' }) }));
    expect(place()).toEqual({ taskId: talk.id });
    expect(await screen.findByRole('heading', { name: 'Why a map?' })).toBeTruthy();
  });

  it('keeps its words and its id where it could not start, so the next try makes no second chat', async () => {
    const startTalk = vi.fn(async (_input: { id: string }) => ({ taskId: talk.id }));
    startTalk.mockRejectedValueOnce(new Error('The folder is gone.'));
    show({ startTalk, getTaskDetail: () => new Promise(() => undefined) });
    fireEvent.change(field(), { target: { value: 'Why a map?' } });
    await send();
    expect(screen.getByRole('alert').textContent).toBe('The folder is gone.');
    expect(field().value).toBe('Why a map?');
    await send();
    expect(startTalk.mock.calls[0]![0].id).toBe(startTalk.mock.calls[1]![0].id);
  });
});

describe('an open chat', () => {
  it('becomes a task once something was said in it', async () => {
    const makeTalkTask = vi.fn(async () => undefined);
    const { onEffect } = show({ makeTalkTask, getTaskDetail: async () => started }, { taskId: talk.id });
    await press(await screen.findByRole('button', { name: 'Make it a task' }));
    expect(makeTalkTask).toHaveBeenCalledExactlyOnceWith({ taskId: talk.id });
    expect(onEffect).toHaveBeenCalledWith({ kind: 'changed' });
  });

  it('has nothing to make a task of before its first message', async () => {
    show({ getTaskDetail: async () => page({ task: talk }) }, { taskId: talk.id });
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Make it a task' })).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Side chat' })).toBeNull();
  });

  it('is renamed in place with Enter, and keeps its name with Escape', async () => {
    const renameTask = vi.fn(async () => undefined);
    show({ renameTask, getTaskDetail: async () => started }, { taskId: talk.id });
    const name = async () => {
      fireEvent.keyDown(await screen.findByRole('button', { name: 'More' }), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
      return screen.findByRole('textbox', { name: 'Name' });
    };
    const first = await name();
    fireEvent.change(first, { target: { value: 'Maps' } });
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(await screen.findByRole('heading', { name: 'Why a map?', level: 1 })).toBeTruthy();
    expect(renameTask).not.toHaveBeenCalled();
    const second = await name();
    fireEvent.change(second, { target: { value: 'Maps' } });
    await act(async () => { fireEvent.keyDown(second, { key: 'Enter' }); });
    expect(renameTask).toHaveBeenCalledExactlyOnceWith({ taskId: talk.id, title: 'Maps' });
  });

  it('of a task starts its work with what the task asks and its files', async () => {
    const task = makeTaskRecord({ id: 'task-1', title: 'Round the tax', prompt: 'Round per line.', initialAttachmentIds: ['file-1'] });
    const sendChatMessage = vi.fn(async () => undefined);
    const { onOpenTask } = show({ sendChatMessage, getTaskDetail: async () => page({ task, chats: [mainChat(task)] }) }, { taskId: task.id });
    await press(await screen.findByRole('button', { name: 'Start work' }));
    expect(sendChatMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: 'task-1', text: expect.stringContaining('Round per line.'), attachmentIds: ['file-1'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith('task-1');
  });

  it('opens a side chat beside it from the keyboard, which closes the same way', async () => {
    show({ getTaskDetail: async () => started }, { taskId: talk.id });
    await screen.findByRole('button', { name: 'Side chat' });
    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('complementary', { name: 'Side chat' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'b', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Side chat' })).toBeNull());
  });
});

it('finds a chat by its words and opens the chosen one from the keyboard', async () => {
  const all = [entry('a', 'Round the tax'), entry('b', 'Name the total', { match: 'the tax total' })];
  const listChats = vi.fn(async ({ query }: { query?: string }) => (query === 'tax' ? all : query ? [] : [entry('c', 'Lint')]));
  const onChoose = vi.fn();
  const onClose = vi.fn();
  render(<ChatJump client={testHost({ listChats })} onChoose={onChoose} onClose={onClose} />);
  const field = screen.getByRole('combobox', { name: 'Find a chat or a task' });
  const active = () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent;
  await waitFor(() => expect(active()).toBe('Lint'));
  fireEvent.change(field, { target: { value: 'nothing' } });
  expect(await screen.findByText('Nothing found')).toBeTruthy();
  fireEvent.change(field, { target: { value: 'tax' } });
  await waitFor(() => expect(active()).toBe('Round the tax'));
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(active()).toBe('Name the totalthe tax total');
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('b');
  expect(onClose).toHaveBeenCalledOnce();
});

it('opens what was found for the words that stand there, also with Enter before the answer came', async () => {
  let answer!: (list: ChatListEntry[]) => void;
  const listChats = vi.fn(({ query }: { query?: string }) => (query ? new Promise<ChatListEntry[]>((resolve) => { answer = resolve; }) : Promise.resolve([entry('c', 'Lint')])));
  const onChoose = vi.fn();
  render(<ChatJump client={testHost({ listChats })} onChoose={onChoose} onClose={() => undefined} />);
  const field = screen.getByRole('combobox', { name: 'Find a chat or a task' });
  await screen.findByText('Lint');
  fireEvent.change(field, { target: { value: 'tax' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(onChoose).not.toHaveBeenCalled();
  await act(async () => answer([entry('a', 'Round the tax')]));
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('a');
});
