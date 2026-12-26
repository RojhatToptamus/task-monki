import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WorktreePreparationCreateInspection } from '../../shared/contracts';
import { PrepareWorktreeModal } from './AppOverlays';
import { pick } from '../../testSupport/pick';

const inspection: WorktreePreparationCreateInspection = {
  mode: 'CREATE', taskId: 'task-1', repositoryName: 'Backend',
  bases: [
    { refName: 'refs/heads/main', displayName: 'main', sha: 'a'.repeat(40), current: true },
    { refName: 'refs/heads/feature', displayName: 'feature', sha: 'b'.repeat(40), current: false }
  ]
};

describe('Worktree preparation confirmation', () => {
  it('focuses the base choice, shows the chosen commit, and requires an explicit submit', async () => {
    const onConfirm = vi.fn();
    const onSelectBase = vi.fn();
    const props = {
      inspection, taskTitle: 'Backend changes', selectedBaseRef: 'refs/heads/main', busy: false,
      onConfirm, onSelectBase, onCancel: vi.fn(), fallbackReturnFocusRef: createRef<HTMLElement>()
    };
    const view = render(<PrepareWorktreeModal {...props} />);
    // The task, then its repository, each its own fact.
    expect(screen.getByText('Backend changes').tagName).toBe('SPAN');
    expect(screen.getByText('Backend').closest('.tm-prepare-worktree__repo')?.querySelector('svg')).not.toBeNull();
    const select = screen.getByRole('combobox', { name: 'Base branch' });
    await waitFor(() => expect(document.activeElement).toBe(select));
    await pick(select, /^feature/u);
    expect(onSelectBase).toHaveBeenCalledWith('refs/heads/feature');
    expect(onConfirm).not.toHaveBeenCalled();
    view.rerender(<PrepareWorktreeModal {...props} selectedBaseRef="refs/heads/feature" />);
    expect(screen.getByText('b'.repeat(40))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare worktree' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('returns focus to the trigger captured before asynchronous inspection blurred it', async () => {
    const triggerView = render(<button type="button">Set up worktree</button>);
    const trigger = screen.getByRole('button', { name: 'Set up worktree' });
    trigger.focus();
    trigger.blur();
    const onCancel = vi.fn();
    const view = render(<PrepareWorktreeModal
      inspection={inspection} taskTitle="Backend changes" selectedBaseRef="refs/heads/main"
      busy={false} onConfirm={vi.fn()} onSelectBase={vi.fn()} onCancel={onCancel}
      fallbackReturnFocusRef={createRef<HTMLElement>()} returnFocus={trigger}
    />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox')));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
    view.unmount();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    triggerView.unmount();
  });

  it('blocks dismissal and repeated submission during preparation, then permits retry with the failure visible', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const props = {
      inspection, taskTitle: 'Backend changes', selectedBaseRef: 'refs/heads/main', busy: true,
      onConfirm, onCancel, onSelectBase: vi.fn(), fallbackReturnFocusRef: createRef<HTMLElement>()
    };
    const view = render(<PrepareWorktreeModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preparing…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<PrepareWorktreeModal {...props} busy={false} error="Selected branch moved. Review the new commit." />);
    expect(screen.getByRole('alert').textContent).toContain('Selected branch moved');
    fireEvent.click(screen.getByRole('button', { name: 'Prepare worktree' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
