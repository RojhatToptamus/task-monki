import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DesignListItem } from '../../shared/contracts';
import { testHost } from '../../testSupport/hostTestKit';
import { TEST_NOW } from '../../testSupport/rendererRecords';
import { DesignsPage, type LocalDesigns } from './DesignsPage';
import { NotifyProvider } from './NotifyContext';

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

const design = (id: string, title: string, overrides: Partial<DesignListItem> = {}): DesignListItem =>
  ({ id, title, runtimeId: 'codex', status: 'READY', updatedAt: TEST_NOW, unread: false, answered: true, ...overrides });

/** The page over a host that keeps what the list's steps do. */
function show(first: DesignListItem[]) {
  let kept = first;
  const change = (id: string, patch: Partial<DesignListItem>) => { kept = kept.map((one) => (one.id === id ? { ...one, ...patch } : one)); };
  const ops = {
    arrangeChats: vi.fn(async ({ taskIds, pinned }: { taskIds: string[]; pinned: boolean }) => taskIds.forEach((id, index) => change(id, { pinned: pinned ? index + 1 : undefined }))),
    renameDesign: vi.fn(async ({ designId, title }: { designId: string; title: string }) => change(designId, { title })),
    archiveDesign: vi.fn(async ({ designId }: { designId: string }) => change(designId, { status: 'ARCHIVED' })),
    reopenDesign: vi.fn(async ({ designId }: { designId: string }) => change(designId, { status: 'READY' })),
    deleteTask: vi.fn(async ({ taskId }: { taskId: string }) => { kept = kept.filter((one) => one.id !== taskId); }),
    updateChat: vi.fn(async ({ taskId, read }: { taskId: string; read?: boolean }) => change(taskId, { unread: !read }))
  };
  const host = testHost(ops);
  const notices: Array<{ message: string; undo?: () => void }> = [];
  const open = vi.fn();
  function Page() {
    const [designs, setDesigns] = useState(first);
    const [selected, setSelected] = useState(first[0]!.id);
    const [bar, setBar] = useState<HTMLElement | null>(null);
    const [creating, setCreating] = useState(false);
    const local: LocalDesigns = {
      host,
      workspace: { selectedDesignId: selected, models: [], runtimes: [], draft: null, loading: true, desktopCanvasAvailable: false, onCreateDesign: vi.fn() } as unknown as LocalDesigns['workspace'],
      list: {
        designs, read: true, repositoryName: () => 'storefront', find: vi.fn(), refresh: async () => setDesigns(kept),
        open: (id) => { open(id); setSelected(id); }
      }
    };
    return <NotifyProvider value={(message, _tone, action) => { notices.push({ message, ...(action ? { undo: action.onSelect } : {}) }); }}>
      <header ref={setBar} />
      <DesignsPage thisComputer local={local} openLink={vi.fn()} creating={creating} onCreating={setCreating} covered={false} slot={bar} fallbackFocusRef={{ current: null }} />
    </NotifyProvider>;
  }
  render(<Page />);
  return { ops, notices, open };
}

const groups = () => screen.queryAllByRole('region').map((group) =>
  `${group.getAttribute('aria-label')}: ${[...group.querySelectorAll('[data-row]')].map((row) => row.textContent).join(', ')}`);
const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-row]')].find((candidate) => candidate.textContent!.startsWith(name))!;
const step = async (name: string, item: string) => {
  fireEvent.contextMenu(row(name));
  const choice = await screen.findByRole('menuitem', { name: item });
  await act(async () => { fireEvent.click(choice); });
};

it('gives Designs the same list, with their own states in the same words', () => {
  show([design('a', 'Kitchen timer'), design('b', 'Sign-up', { status: 'UPDATING' }), design('c', 'Checkout', { status: 'NEEDS_INPUT', needs: 'QUESTION' }), design('d', 'Receipt', { unread: true })]);
  expect(groups()).toEqual(['Needs you: CheckoutAsks a question', 'Older: Kitchen timer, ReceiptNew, Sign-upWorking']);
  expect(row('Kitchen timer').getAttribute('aria-current')).toBe('page');
});

it('pins, renames, archives with Undo, and shows New Design where the open one went away', async () => {
  const { ops, notices, open } = show([design('a', 'Kitchen timer'), design('b', 'Sign-up')]);
  await step('Sign-up', 'Pin');
  expect(ops.arrangeChats).toHaveBeenCalledExactlyOnceWith({ taskIds: ['b'], pinned: true });
  expect(groups()[0]).toBe('Pinned: Sign-up');
  await step('Sign-up', 'Rename');
  const field = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(field, { target: { value: 'Sign-up page' } });
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
  expect(ops.renameDesign).toHaveBeenCalledExactlyOnceWith({ designId: 'b', title: 'Sign-up page' });

  await step('Kitchen timer', 'Archive');
  expect(ops.archiveDesign).toHaveBeenCalledExactlyOnceWith({ designId: 'a' });
  expect(row('Kitchen timer')).toBeUndefined();
  expect(screen.getByRole('heading', { name: 'New Design' })).toBeTruthy();
  expect(notices.at(-1)!.message).toBe('Design archived.');
  await act(async () => notices.at(-1)!.undo!());
  expect(ops.reopenDesign).toHaveBeenCalledExactlyOnceWith({ designId: 'a' });
  await waitFor(() => expect(open).toHaveBeenLastCalledWith('a'));
});

it('puts the caret into the field for a new Design with each press on New, also where the page shows it already', async () => {
  show([design('a', 'Kitchen timer')]);
  const add = screen.getByRole('button', { name: 'New Design' });
  for (const _press of ['opens it', 'shows it already']) {
    add.focus();
    fireEvent.click(add);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New Design' })));
  }
});

it('deletes a Design of its own with its files, and leaves those in a repository', async () => {
  const { ops } = show([design('a', 'Kitchen timer'), design('b', 'Checkout', { repositoryId: 'repository-1' })]);
  for (const [name, id, removeWorktree] of [['Kitchen timer', 'a', true], ['Checkout', 'b', false]] as const) {
    await step(name, 'Delete…');
    const dialog = within(screen.getByRole('dialog', { name: `Delete “${name}”?` }));
    expect(dialog.getByText(/What a repository holds of it stays/u)).toBeTruthy();
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Delete Design' })); });
    expect(ops.deleteTask).toHaveBeenLastCalledWith({ taskId: id, removeWorktree });
  }
});
