import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ChatListEntry } from '../../shared/chat';
import type { DesignListItem, Repository } from '../../shared/contracts';
import { testHost } from '../../testSupport/hostTestKit';
import { TEST_NOW } from '../../testSupport/rendererRecords';
import { formatDesignUpdatedAt } from '../model/designs';
import { Find } from './Find';
import type { FindStepGroup } from './findSteps';

const repositories: Repository[] = [{ id: 'repository-1', kind: 'FOLDER', name: 'billing', path: '/work/billing', status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW }];
const entry = (taskId: string, title: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry =>
  ({ taskId, chatId: taskId, title, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, answered: true, at: TEST_NOW, sides: [], ...overrides });
const when = formatDesignUpdatedAt(TEST_NOW);

function show(props: Partial<Parameters<typeof Find>[0]> & Pick<Parameters<typeof Find>[0], 'client'>) {
  const calls = { onChoose: vi.fn(), onClose: vi.fn() };
  render(<Find designs repositories={repositories} steps={[]} {...calls} {...props} />);
  const field = screen.getByRole('combobox');
  return {
    ...calls, field,
    type: (words: string) => fireEvent.change(field, { target: { value: words } }),
    active: () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent,
    rows: () => screen.getAllByRole('group').map((group) => `${group.getAttribute('aria-label') ?? ''}: ${[...group.querySelectorAll('[role=option]')].map((row) => row.textContent).join(', ')}`)
  };
}

it('finds a task by its words, shows where they stand, and opens the chosen one from the keyboard', async () => {
  const all = [entry('a', 'Round the tax'), entry('b', 'Name the total', { match: { in: 'WORDS', text: 'the tax total' }, archived: true })];
  const listChats = vi.fn(async ({ query }: { query?: string }) => (query === 'tax' ? all : query ? [] : [entry('c', 'Lint')]));
  const find = show({ client: testHost({ listChats, listDesigns: async () => [] }) });
  // The repository and the time tell two of one name apart.
  await waitFor(() => expect(find.active()).toBe(`Lintbilling, ${when}`));
  find.type('nothing');
  expect(await screen.findByText('Nothing found')).toBeTruthy();
  find.type('tax');
  await waitFor(() => expect(find.active()).toBe(`Round the taxbilling, ${when}`));
  fireEvent.keyDown(find.field, { key: 'ArrowDown' });
  expect(find.active()).toBe(`Name the totalthe tax totalArchived, ${when}`);
  fireEvent.keyDown(find.field, { key: 'Enter' });
  expect(find.onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'TASK', id: 'b', words: true });
  expect(find.onClose).toHaveBeenCalledOnce();
});

it('opens what was found for the words that stand there, also with Enter before the answer came', async () => {
  let answer!: (list: ChatListEntry[]) => void;
  const listChats = vi.fn(({ query }: { query?: string }) => (query ? new Promise<ChatListEntry[]>((resolve) => { answer = resolve; }) : Promise.resolve([entry('c', 'Lint')])));
  const run = vi.fn();
  const find = show({ client: testHost({ listChats, listDesigns: async () => [] }), steps: [{ key: 'pages', label: 'Go to', steps: [{ id: 'taxes', label: 'Taxes', run }] }] });
  await screen.findByText('Lint');
  find.type('tax');
  fireEvent.keyDown(find.field, { key: 'Enter' });
  expect(find.onChoose).not.toHaveBeenCalled();
  await act(async () => answer([entry('a', 'Round the tax')]));
  expect(find.onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'TASK', id: 'a' });
  // A step that fits too waits behind what was found.
  expect(run).not.toHaveBeenCalled();
});

it('names tasks, chats and Designs apart, the kind that changed last first, or the Designs on their page', async () => {
  const design = { id: 'd', title: 'Tax page', runtimeId: 'codex', status: 'READY', updatedAt: '2026-01-01T00:00:00.000Z', unread: false, answered: true } as DesignListItem;
  const client = testHost({
    listChats: async () => [entry('t', 'Why a map?', { kind: 'TALK', at: '2026-01-03T00:00:00.000Z' }), entry('a', 'Round the tax', { at: '2026-01-02T00:00:00.000Z' })],
    listDesigns: async () => [design]
  });
  const kinds = () => screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'));
  const { unmount } = render(<Find client={client} designs repositories={repositories} steps={[]} onChoose={vi.fn()} onClose={vi.fn()} />);
  await screen.findByText('Tax page');
  expect(kinds()).toEqual(['Chats', 'Tasks', 'Designs']);
  unmount();
  const find = show({ client, designsFirst: true });
  await screen.findByText('Tax page');
  expect(kinds()).toEqual(['Designs', 'Chats', 'Tasks']);
  fireEvent.click(screen.getByText('Tax page'));
  expect(find.onChoose).toHaveBeenCalledExactlyOnceWith({ kind: 'DESIGN', id: 'd' });
});

it('does the steps of the app, finds them by the beginnings of their words, and shows their keys', async () => {
  const run = vi.fn();
  const step = (id: string, label: string, more = {}) => ({ id, label, run: () => run(id), ...more });
  const steps: FindStepGroup[] = [
    { key: 'new', steps: [step('task', 'New task', { held: 'This computer is starting' }), step('chat', 'New chat', { keys: 'Ctrl+N' })] },
    { key: 'pages', label: 'Go to', steps: [step('inbox', 'Inbox')] },
    { key: 'settings', label: 'Settings', steps: [step('models', 'Models'), step('tools', 'Tools')] },
    { key: 'appearance', label: 'Mode', steps: [step('dark', 'Dark', { finds: 'theme' })] }
  ];
  const find = show({ client: testHost({ listChats: async ({ query }: { query?: string }) => (query ? [] : [entry('a', 'Round the tax')]), listDesigns: async () => [] }), steps });
  await screen.findByText('Round the tax');
  expect(find.rows()).toEqual([`Tasks: Round the taxbilling, ${when}`, ': New taskThis computer is starting, New chatCtrl+N', 'Go to: Inbox', 'Settings: Models, Tools', 'Mode: Dark']);
  find.type('sett');
  await waitFor(() => expect(find.rows()).toEqual(['Settings: Models, Tools']));
  // Escape clears the words first, and then it closes.
  fireEvent.keyDown(find.field, { key: 'Escape' });
  await waitFor(() => expect(find.active()).toBe(`Round the taxbilling, ${when}`));
  expect(find.onClose).not.toHaveBeenCalled();
  // Words within a word are no beginning of one.
  find.type('ox');
  expect(await screen.findByText('Nothing found')).toBeTruthy();
  // The first row waits, so Enter takes the one that can be done.
  find.type('new');
  await waitFor(() => expect(find.active()).toBe('New chatCtrl+N'));
  fireEvent.keyDown(find.field, { key: 'Enter' });
  expect(run).toHaveBeenCalledExactlyOnceWith('chat');
  expect(find.onClose).toHaveBeenCalledOnce();
});

it('keeps the steps near when much is found, with the rest behind one row', async () => {
  const many = Array.from({ length: 20 }, (_, index) => entry(`t${index}`, `Round ${index}`));
  const find = show({ client: testHost({ listChats: async () => many, listDesigns: async () => [] }), steps: [{ key: 'new', steps: [{ id: 'new', label: 'Round up', run: vi.fn() }] }] });
  await screen.findByText('Round 0');
  expect(screen.getAllByRole('option')).toHaveLength(8);
  fireEvent.click(screen.getByText('14 more'));
  expect(screen.getAllByRole('option')).toHaveLength(21);
  expect(find.onClose).not.toHaveBeenCalled();
});

it('shows nothing of the list before all of it is there, and the steps also where nothing can be read', async () => {
  let answer!: (list: ChatListEntry[]) => void;
  const steps: FindStepGroup[] = [{ key: 'pages', label: 'Go to', steps: [{ id: 'inbox', label: 'Inbox', run: vi.fn() }] }];
  const { unmount } = render(<Find client={testHost({ listChats: () => new Promise<ChatListEntry[]>((resolve) => { answer = resolve; }), listDesigns: async () => [] })} designs repositories={repositories} steps={steps} onChoose={vi.fn()} onClose={vi.fn()} />);
  await act(async () => undefined);
  // The steps would move down as the tasks come over them.
  expect(screen.queryByText('Inbox')).toBeNull();
  await act(async () => answer([entry('a', 'Round the tax')]));
  expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual([`Round the taxbilling, ${when}`, 'Inbox']);
  unmount();
  show({ client: testHost({ listChats: async () => { throw new Error('away'); }, listDesigns: async () => [] }), steps });
  expect(await screen.findByText('Inbox')).toBeTruthy();
});
