import { useRef, useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { PreviewsPage, type PreviewsPageState } from './PreviewsPage';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { piece } from '../parts/piece';

const api = { listApplicationPreviews: vi.fn(), openApplicationPreview: vi.fn(), stopApplicationPreview: vi.fn() };
const open = vi.fn();
function Workspace() {
  const [state, setState] = useState<PreviewsPageState>({ query: '' });
  const scrollPosition = useRef(0);
  return <PreviewsPage state={state} onStateChange={setState} scrollPosition={scrollPosition} onOpen={open} />;
}
const active: ApplicationPreviewInstance = {
  taskId: 'inventory-task', worktreeId: 'inventory-worktree', isCurrentWorktree: true, title: 'Stock alerts', kind: 'task', repositoryName: 'Inventory', branch: 'feature/alerts',
  projectDirectory: '/worktrees/inventory', approvalPending: false,
  status: { name: 'inventory', url: 'http://inventory.localhost', busy: false,
    active: { id: 'serving', type: 'command', state: 'ready', startedAt: '', sources: [] },
    latest: { id: 'failed-update', type: 'command', state: 'failed', startedAt: '', sources: [] } }
};
const stopped: ApplicationPreviewInstance = {
  ...active, taskId: 'design-task', worktreeId: 'design-worktree', title: 'Editor toolbar', kind: 'design', repositoryName: 'Fieldnotes', branch: 'design/toolbar',
  status: { name: 'fieldnotes', busy: false, latest: { id: 'stopped', type: 'static', state: 'stopped', startedAt: '', sources: [] } }
};
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

const render = renderWithHost(testHost(api));

it('groups and searches real instances, opens the serving attempt after a failed update, and retains the list through a refresh failure', async () => {
  api.listApplicationPreviews.mockResolvedValue([active, stopped]);
  api.openApplicationPreview.mockResolvedValue({ opened: true, url: active.status.url });
  render(<Workspace />);
  await screen.findByRole('button', { name: 'Open preview: Stock alerts' });
  expect(screen.getByText('Update failed')).toBeTruthy();
  expect(screen.getByText('Previous attempt serving')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open app' }));
  await waitFor(() => expect(api.openApplicationPreview).toHaveBeenCalledWith({ taskId: 'inventory-task', worktreeId: 'inventory-worktree', attemptId: 'serving' }));
  // What runs stands before what is stopped, and each leads to its owner.
  expect(within(screen.getByRole('region', { name: 'Running' })).getByText('Stock alerts')).toBeTruthy();
  fireEvent.click(within(screen.getByRole('region', { name: 'Stopped' })).getByRole('button', { name: 'Open Design: Editor toolbar' }));
  expect(open.mock.calls.at(-1)?.[0]).toEqual(stopped);
  const search = screen.getByRole('searchbox', { name: 'Search previews' });
  fireEvent.change(search, { target: { value: 'missing-preview' } });
  const clear = screen.getByRole('button', { name: 'Clear the search' });
  clear.focus();
  fireEvent.click(clear);
  expect(document.activeElement).toBe(search);
  expect(screen.getByRole('button', { name: 'Open Design: Editor toolbar' })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'feature/alerts' } });
  expect(screen.queryByText('Editor toolbar')).toBeNull();
  api.listApplicationPreviews.mockRejectedValueOnce(new Error('Runtime disconnected'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh previews' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This was the last known state');
  expect(screen.getByText('Stock alerts')).toBeTruthy();
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

// Catches a page that takes the keyboard's place away each time it reads by itself.
it('keeps the focus on Refresh while it reads by itself', async () => {
  vi.useFakeTimers();
  render(<Workspace />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const refresh = screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh previews' });
  refresh.focus();
  api.listApplicationPreviews.mockReturnValue(new Promise(() => undefined));
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(api.listApplicationPreviews).toHaveBeenCalledTimes(2);
  expect(refresh.disabled).toBe(false);
  expect(document.activeElement).toBe(refresh);
});

it('does not start another read after the page closes with a request pending', async () => {
  vi.useFakeTimers();
  let resolve: (value: ApplicationPreviewInstance[]) => void = () => undefined;
  api.listApplicationPreviews.mockReturnValue(new Promise<ApplicationPreviewInstance[]>(done => { resolve = done; }));
  const view = render(<Workspace />);
  expect(api.listApplicationPreviews).toHaveBeenCalledTimes(1);
  view.unmount();
  await act(async () => { resolve([active]); await vi.advanceTimersByTimeAsync(10_000); });
  expect(api.listApplicationPreviews).toHaveBeenCalledTimes(1);
});

it('opens the selected earlier worktree without substituting the task’s current preview', async () => {
  const earlier: ApplicationPreviewInstance = {
    ...active, worktreeId: 'earlier-worktree', isCurrentWorktree: false, branch: 'earlier/alerts',
    status: { ...active.status, active: { ...active.status.active!, id: 'earlier-serving' } }
  };
  api.listApplicationPreviews.mockResolvedValue([active, earlier]);
  api.openApplicationPreview.mockResolvedValue({ opened: true, url: earlier.status.url });
  render(<Workspace />);
  const identity = await screen.findByRole('button', { name: 'Open task: Stock alerts (earlier/alerts)' });
  fireEvent.click(within(identity.closest('section')!).getByRole('button', { name: 'Open app' }));
  await waitFor(() => expect(api.openApplicationPreview).toHaveBeenCalledWith({
    taskId: 'inventory-task', worktreeId: 'earlier-worktree', attemptId: 'earlier-serving'
  }));
  fireEvent.click(identity);
  expect(open.mock.calls.at(-1)?.[0]).toEqual(earlier);
});


it('restores the exact row after returning to a delayed inventory without stealing focus from another control', async () => {
  const earlier: ApplicationPreviewInstance = {
    ...active, worktreeId: 'earlier-worktree', isCurrentWorktree: false, branch: 'earlier/alerts'
  };
  const instances = [active, earlier];
  let finishRead: (value: ApplicationPreviewInstance[]) => void = () => undefined;
  api.listApplicationPreviews.mockResolvedValueOnce(instances).mockImplementation(
    () => new Promise<ApplicationPreviewInstance[]>(resolve => { finishRead = resolve; })
  );
  function NavigableWorkspace() {
    const [state, setState] = useState<PreviewsPageState>({ query: '' });
    const [detail, setDetail] = useState(false);
    const scrollPosition = useRef(0);
    const root = useRef<HTMLDivElement>(null);
    return <div {...piece('app')} ref={root} tabIndex={-1}>
      {detail ? <button onClick={() => { setDetail(false); root.current?.focus(); }}>Back</button>
        : <PreviewsPage state={state} onStateChange={setState} scrollPosition={scrollPosition}
          onOpen={() => setDetail(true)} />}
    </div>;
  }
  render(<NavigableWorkspace />);
  const name = 'Open task: Stock alerts (earlier/alerts)';
  fireEvent.click(await screen.findByRole('button', { name }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  // What was read before stands at once, with its row focused, while the inventory is read again.
  expect(document.activeElement).toBe(screen.getByRole('button', { name }));
  await act(async () => finishRead(instances));
  expect(document.activeElement).toBe(screen.getByRole('button', { name }));

  fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  const search = screen.getByRole('searchbox', { name: 'Search previews' });
  search.focus();
  await act(async () => finishRead(instances));
  expect(document.activeElement).toBe(search);
});

it('stops the preview that the card shows, and says on that card why it did not', async () => {
  api.listApplicationPreviews.mockResolvedValue([active, { ...active, taskId: 'other', worktreeId: 'earlier', isCurrentWorktree: false, title: 'Earlier tree' }]);
  api.stopApplicationPreview.mockRejectedValueOnce(new Error('It changed. Look again.')).mockResolvedValue({});
  render(<Workspace />);
  const stop = await screen.findByRole('button', { name: 'Stop Stock alerts' });
  // The host stops what the task has now, so an earlier tree offers none.
  expect(screen.queryByRole('button', { name: 'Stop Earlier tree' })).toBeNull();
  fireEvent.click(stop);
  expect(await screen.findByText('It changed. Look again.')).toBeTruthy();
  expect(api.stopApplicationPreview).toHaveBeenCalledWith({ taskId: 'inventory-task', expected: { active: 'serving', candidate: null, latest: 'failed-update' } });
  const reads = api.listApplicationPreviews.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Stop Stock alerts' }));
  await waitFor(() => expect(api.listApplicationPreviews.mock.calls.length).toBeGreaterThan(reads));
  expect(screen.queryByText('It changed. Look again.')).toBeNull();
});
