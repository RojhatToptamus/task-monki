import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Board } from '../../shared/contracts';
import { TooltipProvider } from '../parts/Tooltip';
import { Page } from '../parts/Page';
import { tasksHead } from './TasksHead';

const view: Board = { id: 'mine', name: 'Only mine', repositoryIds: [], workflowPhases: [], locations: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

it('has its lists and the saved views as tabs, then the step for a new view, and changes only the saved view that shows', () => {
  const steps = { onShowTasksView: vi.fn(), onShowBoard: vi.fn(), onNewBoard: vi.fn(), onEditBoard: vi.fn() };
  const head = (board?: Board) => <TooltipProvider><Page {...tasksHead({ view: 'board', board, boards: [view], ...steps, newTask: null })} /></TooltipProvider>;
  const { rerender } = render(head());
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All', 'Running', 'In review', 'Done', 'Only mine']);
  expect(screen.queryByRole('button', { name: 'Edit view' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'In review' }));
  expect(steps.onShowTasksView).toHaveBeenCalledExactlyOnceWith('review');
  fireEvent.click(screen.getByRole('tab', { name: 'Only mine' }));
  expect(steps.onShowBoard).toHaveBeenCalledExactlyOnceWith('mine');
  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  expect(steps.onNewBoard).toHaveBeenCalledOnce();
  rerender(head(view));
  expect(screen.getByRole('tab', { name: 'Only mine', selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit view' }));
  expect(steps.onEditBoard).toHaveBeenCalledExactlyOnceWith(view);
});
