import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mainChat, type ChatListEntry } from '../../../shared/chat';
import type { Repository, TaskDetailSnapshot } from '../../../shared/contracts';
import type { TaskDetailPage } from '../../../shared/taskDetailPage';
import { RECONNECTED } from '../../api/hostTransports';
import { chatAgents } from '../../../testSupport/chatTestKit';
import { testHost, type OperationStubs } from '../../../testSupport/hostTestKit';
import { makeChatMessage, makeChatRecords, makeRunRecord, makeTaskRecord, TEST_NOW } from '../../../testSupport/rendererRecords';
import type { ChatRecords } from '../../model/chat/chatThread';
import type { ProjectMaker } from '../NewProjectDialog';
import { NotifyProvider } from '../NotifyContext';
import { ChatsPage, type ChatsPlace } from './ChatsPage';
import { WritingDesk, WritingDeskProvider } from './writing';
import { savedListView } from '../../model/workspaceLayout';
import { pieces } from '../../parts/piece';

beforeEach(() => window.localStorage.clear());

const repository = (id: string, name: string): Repository =>
  ({ id, kind: 'FOLDER', name, path: `/work/${name}`, status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW });
const repositories = [repository('repository-1', 'billing'), repository('repository-2', 'website')];
const entry = (taskId: string, title: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry =>
  ({ taskId, chatId: taskId, title, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, answered: true, at: TEST_NOW, sides: [], ...overrides });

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

function show(ops: OperationStubs, initial: ChatsPlace = {}, maker: Partial<ProjectMaker> = {}, known = repositories) {
  const host = testHost({ updateChat: vi.fn(async () => undefined), warmTask: vi.fn(async () => undefined), readChatWaits: async () => ({}), ...ops });
  const calls = { onOpenTask: vi.fn(), onProject: vi.fn(), onBotSettings: vi.fn(), onAgents: vi.fn(), onFind: vi.fn(), onEffect: vi.fn() };
  const notices: Array<{ message: string; undo?: () => void }> = [];
  const places: ChatsPlace[] = [];
  const projects: ProjectMaker = { place: async () => '~/code', choose: async () => undefined, create: vi.fn(never), ...maker };
  const desk = new WritingDesk();
  function Page() {
    const [place, setPlace] = useState(initial);
    places.push(place);
    return <NotifyProvider value={(message, _tone, action) => { notices.push({ message, ...(action ? { undo: action.onSelect } : {}) }); }}>
      <ChatsPage client={host} repositories={known} projects={projects} agents={chatAgents()} agentsReading={false} defaultSettings={{ runtimeId: 'codex', model: 'gpt-5.5' }} place={place} onPlace={setPlace}
        fallbackFocus={{ current: null }} {...calls} />
    </NotifyProvider>;
  }
  render(<WritingDeskProvider value={desk}><Page /></WritingDeskProvider>);
  return { host, ...calls, notices, place: () => places.at(-1) };
}
const rows = () => [...document.querySelectorAll<HTMLButtonElement>(pieces('list-row'))];
const press = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
const list = () => within(screen.getByRole('navigation', { name: 'Chats' }));

const row = (name: string) => rows().find((candidate) => candidate.textContent!.startsWith(name))!;
const groups = () => list().queryAllByRole('region').map((group) =>
  `${group.getAttribute('aria-label')}: ${[...group.querySelectorAll(`[data-row] ${pieces('list-name')}`)].map((title) => title.textContent).join(', ')}`);
const menuOf = async (name: string) => {
  fireEvent.contextMenu(row(name));
  return (await screen.findAllByRole('menuitem')).map((item) => item.getAttribute('aria-label'));
};
const choose = async (item: string) => press(await screen.findByRole('menuitem', { name: item }));
const never = () => new Promise<never>(() => undefined);

describe('the list of chats', () => {
  const entries = [
    entry('a', 'Round the tax', { unread: true }),
    entry('b', 'Name the total', { state: 'NEEDS_PERSON', needs: 'COMMAND', command: 'npm install', repositoryId: 'repository-2', sides: [
      { chatId: 'side-1', title: 'What is net?', state: 'QUIET', unread: true }, { chatId: 'side-2', title: 'Settled', state: 'QUIET', unread: false }
    ] }),
    entry('c', 'Lint', { state: 'WORKING' })
  ];

  it('begins with those that wait for the person and says every state in words', async () => {
    show({ listChats: async () => entries });
    await list().findByText('Needs you');
    expect(rows().map((candidate) => candidate.textContent)).toEqual(['Name the totalAsks to run npm install', 'What is net?New', 'Round the taxNew', 'LintWorking']);
  });

  it('is walked with the arrow keys, around its ends, and opens a chat or its side chat', async () => {
    const { place } = show({ listChats: async () => entries, getTaskDetail: never });
    await list().findByText('Needs you');
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
    rows()[0]!.focus();
    key('ArrowUp');
    expect(document.activeElement).toBe(rows()[3]);
    key('ArrowDown');
    key('ArrowDown');
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.click(document.activeElement!);
    expect(place()).toEqual({ taskId: 'b', sideChatId: 'side-1' });
  });

  it('marks the open chat, says nothing of its state, and goes on to the next one and to the one that asks', async () => {
    const { place } = show({ listChats: async () => entries, getTaskDetail: never }, { taskId: 'a' });
    await waitFor(() => expect(row('Round the tax').getAttribute('aria-current')).toBe('page'));
    expect(row('Round the tax').textContent).toBe('Round the tax');
    fireEvent.keyDown(document.body, { code: 'BracketRight', ctrlKey: true, shiftKey: true });
    expect(place()).toEqual({ taskId: 'c' });
    fireEvent.keyDown(document.body, { code: 'KeyA', ctrlKey: true, altKey: true });
    expect(place()).toEqual({ taskId: 'b' });
  });

  it('is read again when a chat changes, and says what it cannot read with a way to try again', async () => {
    const listChats = vi.fn(async () => [] as ChatListEntry[]);
    const { host } = show({ listChats });
    expect(await list().findByText('No chats yet')).toBeTruthy();
    listChats.mockRejectedValueOnce(new Error('The folder is gone.'));
    const change = () => act(() => host.emit({ type: 'chat.updated', scope: { kind: 'TASK', taskId: 'a' }, payload: { chatId: 'a' }, at: TEST_NOW }));
    change();
    expect((await list().findByRole('alert')).textContent).toContain('The folder is gone.');
    listChats.mockResolvedValue([entry('a', 'Round the tax')]);
    await press(list().getByRole('button', { name: 'Try again' }));
    expect(row('Round the tax')).toBeTruthy();
    expect(list().queryByRole('alert')).toBeNull();
    // After the host came back, nothing the page holds is current.
    listChats.mockResolvedValue([entry('a', 'Round the total')]);
    act(() => host.emit(RECONNECTED));
    expect(await list().findByText('Round the total')).toBeTruthy();
  });

  it('holds every row where it is while the pointer is on it', async () => {
    const listChats = vi.fn(async () => entries);
    const { host } = show({ listChats });
    await list().findByText('Needs you');
    const before = groups();
    fireEvent.pointerEnter(screen.getByRole('navigation', { name: 'Chats' }));
    listChats.mockResolvedValue([{ ...entries[2]!, state: 'NEEDS_PERSON', needs: 'QUESTION' }, entries[0]!, { ...entries[1]!, state: 'QUIET', unread: true }]);
    act(() => host.emit({ type: 'chat.updated', scope: { kind: 'TASK', taskId: 'a' }, payload: { chatId: 'a' }, at: TEST_NOW }));
    await waitFor(() => expect(within(row('Lint')).getByRole('img', { name: 'Needs you' })).toBeTruthy());
    expect(groups()).toEqual(before);
    fireEvent.pointerLeave(screen.getByRole('navigation', { name: 'Chats' }));
    expect(groups()[0]).toBe('Needs you: Lint');
  });

  it('keeps the name a press began on when it offers the whole of a cut one, so the click is not lost', async () => {
    show({ listChats: async () => entries });
    await list().findByText('Needs you');
    const name = row('Lint').querySelector(pieces('list-name'))!;
    Object.defineProperty(name, 'scrollWidth', { value: 1 });
    expect(row('Lint').querySelector('[data-state]')).toBeNull();
    fireEvent.pointerEnter(name);
    // What offers it lies on the row, and nothing of the row is replaced.
    expect(row('Lint').querySelector('[data-state]')).toBeTruthy();
    expect(row('Lint').querySelector(pieces('list-name'))).toBe(name);
  });

  it('hides and comes back from the keyboard and its button, and is remembered', async () => {
    show({ listChats: async () => entries });
    await list().findByText('Needs you');
    const away = () => Boolean(screen.getByRole('navigation', { name: 'Chats', hidden: true }).closest('[inert]'));
    fireEvent.keyDown(document.body, { code: 'KeyB', ctrlKey: true });
    expect(away()).toBe(true);
    expect(savedListView('chats').closed).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show the list of chats' }));
    expect(away()).toBe(false);
  });

  // Two places that say one name are one too many, and none leaves the person without it.
  it('says the name of the open chat while no list shows it, and for a screen reader always', async () => {
    show({ listChats: async () => entries, getTaskDetail: async () => started }, { taskId: entries[0]!.taskId });
    await list().findByText('Needs you');
    const name = () => screen.getByRole('heading', { level: 1, name: entries[0]!.title });
    const seen = () => !name().matches(pieces('unseen'));
    expect(seen()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Hide the list of chats' }));
    expect(seen()).toBe(true);
  });

  it('groups by repository, folds a group, and keeps both', async () => {
    show({ listChats: async () => entries.map((one) => ({ ...one, state: 'QUIET' as const })) });
    await waitFor(() => expect(groups()).toHaveLength(1));
    fireEvent.keyDown(list().getByRole('button', { name: 'Group chats' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'By project' }));
    expect(groups()).toEqual(['billing: Round the tax, Lint', 'website: Name the total']);
    fireEvent.click(list().getByRole('button', { name: 'billing' }));
    expect(groups()).toEqual(['billing: ', 'website: Name the total']);
    expect(savedListView('chats')).toMatchObject({ order: 'REPOSITORY', folded: ['billing'] });
  });
});

describe('the steps on a chat', () => {
  const quiet = [entry('a', 'Round the tax'), entry('b', 'Name the total'), entry('c', 'Lint', { kind: 'TALK' })];
  /** A host that keeps what the steps do. */
  const kept = (first: ChatListEntry[]) => {
    let entries = first;
    const change = (id: string, patch: Partial<ChatListEntry>) => { entries = entries.map((one) => (one.taskId === id ? { ...one, ...patch } : one)); };
    return {
      listChats: vi.fn(async ({ query }: { query?: string }) => entries.filter((one) => !query || one.title.toLowerCase().includes(query.toLowerCase()))),
      arrangeChats: vi.fn(async ({ taskIds, pinned, before }: { taskIds: string[]; pinned: boolean; before?: string }) => {
        const others = entries.filter((one) => one.pinned && !taskIds.includes(one.taskId)).sort((left, right) => left.pinned! - right.pinned!).map((one) => one.taskId);
        others.splice(before ? others.indexOf(before) : others.length, 0, ...(pinned ? taskIds : []));
        entries = entries.map((one) => { const { pinned: _was, ...rest } = one; const at = others.indexOf(one.taskId); return at < 0 ? rest : { ...rest, pinned: at + 1 }; });
      }),
      renameTask: vi.fn(async ({ taskId, title }: { taskId: string; title: string }) => change(taskId, { title })),
      transitionTask: vi.fn(async ({ taskId }: { taskId: string }) => change(taskId, { archived: true })),
      reopenTask: vi.fn(async ({ taskId }: { taskId: string }) => { entries = entries.map((one) => { if (one.taskId !== taskId) return one; const { archived: _was, ...rest } = one; return rest; }); }),
      readIgnoredFiles: vi.fn(async () => ['.env']),
      deleteTask: vi.fn(async ({ taskId }: { taskId: string }) => { entries = entries.filter((one) => one.taskId !== taskId); return { taskId, removedWorktree: false }; }),
      updateChat: vi.fn(async ({ taskId, read }: { taskId: string; read?: boolean }) => change(taskId, { unread: !read })),
      getTaskDetail: never
    };
  };

  it('are the same with a right click, in the row\'s menu and in the title of the open chat', async () => {
    show(kept(quiet), { taskId: 'a' });
    await list().findByRole('button', { name: /^Round the tax/u });
    const steps = await menuOf('Round the tax');
    expect(steps).toEqual(['Pin', 'Rename', 'Mark as unread', 'Open task', 'Archive', 'Delete…']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    for (const button of [() => { fireEvent.pointerEnter(row('Round the tax').parentElement!); return screen.getByRole('button', { name: 'Steps for Round the tax' }); }, () => screen.getByRole('button', { name: 'More' })]) {
      fireEvent.keyDown(button(), { key: 'ArrowDown' });
      expect((await screen.findAllByRole('menuitem')).map((item) => item.getAttribute('aria-label'))).toEqual(steps);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    }
    // A chat without a task has none to open.
    expect(await menuOf('Lint')).not.toContain('Open task');
  });

  it('pin a chat, and move it among the pinned ones with the keys', async () => {
    const ops = kept(quiet);
    show(ops);
    await list().findByRole('button', { name: /^Lint/u });
    for (const name of ['Lint', 'Round the tax']) {
      await menuOf(name);
      await choose('Pin');
    }
    await waitFor(() => expect(groups()[0]).toBe('Pinned: Lint, Round the tax'));
    act(() => row('Round the tax').focus());
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp', altKey: true }); });
    expect(ops.arrangeChats).toHaveBeenLastCalledWith({ taskIds: ['a'], pinned: true, before: 'c' });
    expect(groups()[0]).toBe('Pinned: Round the tax, Lint');
  });

  it('rename in place with a double click, and keep the name with Escape', async () => {
    const ops = kept(quiet);
    show(ops);
    fireEvent.doubleClick(await list().findByRole('button', { name: /^Lint/u }));
    const field = () => screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(field(), { target: { value: 'Never' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(ops.renameTask).not.toHaveBeenCalled();
    fireEvent.doubleClick(row('Lint'));
    fireEvent.change(field(), { target: { value: 'Lint the code' } });
    await act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }); });
    expect(ops.renameTask).toHaveBeenCalledExactlyOnceWith({ taskId: 'c', title: 'Lint the code' });
    expect(row('Lint the code')).toBeTruthy();
  });

  it('archive the open chat at once, undo it, and bring it back to the page', async () => {
    const ops = kept(quiet);
    const { place, notices } = show(ops, { taskId: 'b' });
    await list().findByRole('button', { name: /^Lint/u });
    await act(async () => { fireEvent.keyDown(document.body, { code: 'KeyA', ctrlKey: true, shiftKey: true }); });
    expect(ops.transitionTask).toHaveBeenCalledExactlyOnceWith({ taskId: 'b', toPhase: 'ARCHIVED' });
    expect(row('Name the total')).toBeUndefined();
    expect(place()).toEqual({});
    expect(notices.at(-1)!.message).toBe('Chat archived.');
    await act(async () => notices.at(-1)!.undo!());
    await waitFor(() => expect(place()).toEqual({ taskId: 'b' }));
    expect(row('Name the total')).toBeTruthy();
  });

  it('are for every chosen row, leave out those that work, and say so', async () => {
    const ops = kept([...quiet, entry('d', 'Busy', { state: 'WORKING' })]);
    const { notices } = show(ops);
    await list().findByRole('button', { name: /^Lint/u });
    fireEvent.click(row('Name the total'), { ctrlKey: true });
    fireEvent.click(row('Busy'), { shiftKey: true });
    expect(list().getByRole('status').textContent).toBe('3 chosen');
    expect(await menuOf('Lint')).toEqual(['Pin 3 chats', 'Mark 3 chats as unread', 'Archive 3 chats', 'Delete 3 chats…']);
    await choose('Archive 3 chats');
    await waitFor(() => expect(notices.at(-1)?.message).toBe('2 chats archived. 1 is still running.'));
    expect(groups().join()).toBe('Older: Round the tax, Busy');
  });

  it('put a refused one back and say why', async () => {
    const ops = kept(quiet);
    ops.transitionTask.mockRejectedValueOnce(new Error('A message waits.'));
    const { notices } = show(ops);
    await list().findByRole('button', { name: /^Lint/u });
    await menuOf('Lint');
    await choose('Archive');
    await waitFor(() => expect(notices).toEqual([{ message: 'A message waits.' }]));
    expect(row('Lint')).toBeTruthy();
  });

  it('delete only after a second yes that says what stays, and a worktree only when the person says so', async () => {
    const ops = kept([{ ...quiet[0]!, worktree: true }, { ...quiet[1]!, worktree: true }, quiet[2]!]);
    const { place } = show(ops, { taskId: 'a' });
    await list().findByRole('button', { name: /^Lint/u });
    await menuOf('Round the tax');
    await choose('Delete…');
    expect(ops.deleteTask).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('dialog', { name: 'Delete “Round the tax”?' }));
    expect(dialog.getByText(/Its task goes with it.*Branches, commits and pull requests stay/u)).toBeTruthy();
    await press(dialog.getByRole('button', { name: 'Delete chat' }));
    expect(ops.deleteTask).toHaveBeenCalledExactlyOnceWith({ taskId: 'a', removeWorktree: false });
    expect(place()).toEqual({});
    await menuOf('Name the total');
    await choose('Delete…');
    // What no commit has is named before the person says yes.
    fireEvent.click(await screen.findByRole('checkbox', { name: /^Also delete its worktree.*with \.env, which Git ignores/u }));
    await press(screen.getByRole('button', { name: 'Delete chat' }));
    expect(ops.deleteTask).toHaveBeenLastCalledWith({ taskId: 'b', removeWorktree: true, ignoredFiles: ['.env'] });
  });

  it('bring one back from the archive, where a search finds it', async () => {
    const ops = kept([...quiet, entry('d', 'Old tax', { archived: true }), entry('e', 'Old lint', { archived: true })]);
    show(ops);
    await press(await list().findByRole('button', { name: 'Archived' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search archived chats' }), { target: { value: 'tax' } });
    await waitFor(() => expect(rows().map((one) => one.textContent)).toEqual(['Old tax']));
    expect(await menuOf('Old tax')).toEqual(['Restore', 'Delete…']);
    await choose('Restore');
    await waitFor(() => expect(list().getByText('Nothing found')).toBeTruthy());
    await press(list().getByRole('button', { name: 'Archived' }));
    expect(row('Old tax')).toBeTruthy();
  });
});

describe('a new chat', () => {
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'New chat' });
  const send = () => act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }); });

  it('is about the chosen project, and opens with its first message', async () => {
    const startTalk = vi.fn(async (_input: object) => ({ taskId: talk.id }));
    const { place } = show({ startTalk, getTaskDetail: async () => started });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Project: billing' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'website' }));
    fireEvent.change(field(), { target: { value: 'Why a map?' } });
    await send();
    expect(startTalk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ repositoryId: 'repository-2', text: 'Why a map?', settings: expect.objectContaining({ runtimeId: 'codex' }) }));
    expect(place()).toEqual({ taskId: talk.id });
    expect(await screen.findByRole('heading', { name: 'Why a map?' })).toBeTruthy();
  });

  const items = async (name: string) => {
    fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'ArrowDown' });
    return [...(await screen.findByRole('menu')).querySelectorAll('[role^=menuitem]')].map((item) => item.textContent);
  };

  it('can have no project, but only by the person\'s word where there is one', async () => {
    const startTalk = vi.fn(async (_input: object) => ({ taskId: talk.id }));
    show({ startTalk, getTaskDetail: async () => started });
    expect(await items('Project: billing')).toEqual(['billing', 'website', 'No project', 'New project…']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'No project' }));
    fireEvent.change(field(), { target: { value: 'A timer for tea?' } });
    await send();
    expect(startTalk.mock.calls[0]![0]).not.toHaveProperty('repositoryId');
    // The next one has the code again.
    await press(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByRole('button', { name: 'Project: billing' })).toBeTruthy();
  });

  it('starts without a project where the person has none, and is about a new one as soon as it is made', async () => {
    const create = vi.fn(async () => repositories[0]!);
    show({}, {}, { create }, []);
    expect(await items('Project: No project')).toEqual(['No project', 'New project…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New project…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New project' }));
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Create project' }).disabled).toBe(true);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: 'tea/timer' } });
    await press(dialog.getByRole('button', { name: 'Create project' }));
    expect(create).toHaveBeenCalledExactlyOnceWith('~/code/teatimer', undefined);
    expect(window.localStorage.getItem('task-monki.new-chat.repository')).toBe('repository-1');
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

  it('takes what was written while it started along, unless the person went to another chat', async () => {
    const starts: Array<() => void> = [];
    const startTalk = vi.fn((_input: object) => new Promise<{ taskId: string }>((resolve) => { starts.push(() => resolve({ taskId: talk.id })); }));
    const { place } = show({ startTalk, getTaskDetail: async () => started, listChats: async () => [entry('a', 'Round the tax')] });
    const write = async (words: string, next: string) => {
      fireEvent.change(field(), { target: { value: words } });
      await send();
      fireEvent.change(field(), { target: { value: next } });
      // The chat that starts gets no second message as a chat of its own.
      await send();
    };
    await write('Why a map?', 'And why now?');
    await press(row('Round the tax'));
    await act(async () => starts[0]!());
    expect(place()).toEqual({ taskId: 'a' });
    await press(screen.getByRole('button', { name: 'New chat' }));
    expect(field().value).toBe('And why now?');
    await write('Which file?', 'And which line?');
    await act(async () => starts[1]!());
    expect(place()).toEqual({ taskId: talk.id });
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })).value).toBe('And which line?');
    expect(startTalk).toHaveBeenCalledTimes(2);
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

  it('asks for a project first where it has none, and goes on in it as a task', async () => {
    const { detail } = started as Extract<TaskDetailPage, { kind: 'FULL' }>;
    const loose = { ...started, detail: { ...detail, repository: { ...repositories[0]!, id: talk.repositoryId, name: 'No project', noProject: true } } } as TaskDetailPage;
    const makeTalkTask = vi.fn(async () => undefined);
    const create = vi.fn<ProjectMaker['create']>().mockRejectedValueOnce(new Error('This folder already exists and has files in it.')).mockResolvedValue(repositories[0]!);
    const { onEffect } = show({ makeTalkTask, getTaskDetail: async () => loose }, { taskId: talk.id }, { create, choose: async () => '/work' });
    await press(await screen.findByRole('button', { name: 'Make it a task' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New project' }));
    const [name, folder] = ['Name', 'Folder'].map((label) => dialog.getByRole<HTMLInputElement>('textbox', { name: label }));
    expect([name!.value, folder!.value]).toEqual(['why-a-map', '~/code/why-a-map']);
    fireEvent.change(name!, { target: { value: 'map' } });
    await press(dialog.getByRole('button', { name: 'Choose' }));
    expect([name!.value, folder!.value]).toEqual(['map', '/work/map']);
    fireEvent.change(folder!, { target: { value: '/elsewhere/tree-map' } });
    expect(name!.value).toBe('tree-map');
    await press(dialog.getByRole('button', { name: 'Make it a task' }));
    expect(dialog.getByText('This folder already exists and has files in it.')).toBeTruthy();
    fireEvent.change(name!, { target: { value: 'map' } });
    await press(dialog.getByRole('button', { name: 'Make it a task' }));
    expect(create.mock.calls).toEqual([['/elsewhere/tree-map', talk.id], ['/elsewhere/map', talk.id]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onEffect).toHaveBeenCalledWith({ kind: 'changed' });
    expect(makeTalkTask).not.toHaveBeenCalled();
  });

  it('has nothing to make a task of before its first message', async () => {
    show({ getTaskDetail: async () => page({ task: talk }) }, { taskId: talk.id });
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Make it a task' })).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Side chat' })).toBeNull();
  });

  it('is renamed in place with Enter, and keeps its name with Escape', async () => {
    const renameTask = vi.fn(async () => undefined);
    show({ renameTask, listChats: async () => [entry(talk.id, 'Why a map?', { kind: 'TALK' })], getTaskDetail: async () => started }, { taskId: talk.id });
    await list().findByRole('button', { name: /^Why a map/u });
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
