import type { ReactNode } from 'react';
import type { Board } from '../../shared/contracts';
import { Menu, type MenuItem } from '../parts/Menu';

/**
 * The head of the Tasks page: its title with New task, and beside the title what the board is narrowed to. Its menu has the
 * projects, then the saved views, and the way to make one or change the one that shows.
 */
export function tasksHead({ board, projects, boards, onShowBoard, onNewBoard, onEditBoard, newTask }: {
  /** What shows, where that is not everything: a project or a saved view. */
  board?: Board | undefined;
  /** Each project as a view of its own, where there is more than one. */
  projects: readonly Board[];
  boards: readonly Board[];
  onShowBoard?: ((boardId: string | undefined) => void) | undefined;
  onNewBoard?: (() => void) | undefined;
  onEditBoard?: ((board: Board) => void) | undefined;
  newTask: ReactNode;
}) {
  const all = projects.length ? 'All projects' : 'All tasks';
  const saved = board && boards.some(({ id }) => id === board.id) ? board : undefined;
  const choice = (view: Board, separated = false): MenuItem => ({ id: view.id, label: view.name, pressed: view.id === board?.id, separated, onSelect: () => onShowBoard?.(view.id) });
  const items: MenuItem[] = [
    { id: 'all', label: all, pressed: !board, onSelect: () => onShowBoard?.(undefined) },
    ...projects.map((project) => choice(project)),
    ...boards.map((view, index) => choice(view, index === 0)),
    ...(saved && onEditBoard ? [{ id: 'edit', label: 'Edit this view…', separated: true, onSelect: () => onEditBoard(saved) }] : []),
    ...(onNewBoard ? [{ id: 'new', label: 'New view…', separated: !(saved && onEditBoard), onSelect: onNewBoard }] : [])
  ];
  return {
    title: 'Tasks',
    beside: items.length > 1 ? <Menu look="chip" align="start" side="bottom" selection="single" label="Tasks to show" trigger={board?.name ?? all} items={items} /> : null,
    actions: newTask
  };
}
