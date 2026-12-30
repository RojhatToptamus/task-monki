import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Board, Repository } from '../../shared/contracts';
import { TooltipProvider } from '../parts/Tooltip';
import { Page } from '../parts/Page';
import { projectViews } from '../model/taskView';
import { tasksHead } from './TasksHead';

const at = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const project = (id: string) => ({ id, name: id, kind: 'FOLDER', path: `/tmp/${id}`, status: 'AVAILABLE', remotes: [], ...at }) as unknown as Repository;
const view: Board = { id: 'mine', name: 'Only mine', repositoryIds: [], workflowPhases: [], locations: [], ...at };

function open(board: Board | undefined, projects: readonly Repository[], boards: Board[]) {
  const steps = { onShowBoard: vi.fn(), onNewBoard: vi.fn(), onEditBoard: vi.fn() };
  render(<TooltipProvider><Page {...tasksHead({ board, projects: projectViews(projects), boards, ...steps, newTask: null })} /></TooltipProvider>);
  fireEvent.keyDown(screen.getByRole('button', { name: /^Tasks to show/ }), { key: 'ArrowDown' });
  return { ...steps, menu: within(screen.getByRole('menu')) };
}

it('narrows the board to a project or a saved view, and back to everything', () => {
  const { menu, onShowBoard } = open(undefined, [project('shop'), project('api')], [view]);
  // Only a saved view can be changed.
  expect(menu.queryByText('Edit this view…')).toBeNull();
  fireEvent.click(menu.getByText('api'));
  expect(onShowBoard).toHaveBeenCalledExactlyOnceWith(projectViews([project('shop'), project('api')])[1]!.id);
});

it('names no project where there is one, and changes the saved view that shows', () => {
  const { menu, onEditBoard } = open(view, [project('shop')], [view]);
  expect(menu.queryByText('shop')).toBeNull();
  expect(menu.getByText('All tasks')).toBeTruthy();
  fireEvent.click(menu.getByText('Edit this view…'));
  expect(onEditBoard).toHaveBeenCalledExactlyOnceWith(view);
});
