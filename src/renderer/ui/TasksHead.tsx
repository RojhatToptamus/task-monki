import type { Board } from '../../shared/contracts';
import type { TasksView } from '../model/taskView';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Mark } from '../parts/Mark';
import { Tabs } from '../parts/Tabs';

/** The Tasks page's built-in views, in tab order. Saved views follow them. */
const TASKS_VIEWS: Array<{ view: TasksView; label: string }> = [
  { view: 'board', label: 'All' },
  { view: 'active', label: 'Running' },
  { view: 'review', label: 'In review' },
  { view: 'done', label: 'Done' }
];

export function tasksTabId(view: TasksView, board?: Board): string {
  return board ? `tasks-view-board-${board.id}` : `tasks-view-${view}`;
}

/**
 * The head of the Tasks page: its views as tabs. The built-in ones come first, saved ones follow with their marker, and the
 * last control adds one.
 */
export function tasksHead({
  view,
  board,
  boards,
  onShowTasksView,
  onShowBoard,
  onNewBoard,
  onEditBoard
}: {
  view: TasksView;
  board?: Board | undefined;
  boards: Board[];
  onShowTasksView(view: TasksView): void;
  onShowBoard?: ((boardId: string) => void) | undefined;
  onNewBoard?: (() => void) | undefined;
  onEditBoard?: ((board: Board) => void) | undefined;
}) {
  return {
    title: 'Tasks',
    actions: board && onEditBoard ? <Button onPress={() => onEditBoard(board)}>Edit view</Button> : null,
    tabs: <>
      <Tabs label="Task views" value={board ? tasksTabId('board', board) : tasksTabId(view)} onChange={(id) => {
        const saved = boards.find((candidate) => tasksTabId('board', candidate) === id);
        if (saved) onShowBoard?.(saved.id);
        else onShowTasksView(TASKS_VIEWS.find((item) => tasksTabId(item.view) === id)!.view);
      }} options={[
        ...TASKS_VIEWS.map((item) => ({ value: tasksTabId(item.view), label: item.label })),
        ...boards.map((saved) => ({ value: tasksTabId('board', saved), label: saved.name, marker: <Mark color={saved.color} /> }))
      ].map((option) => ({ ...option, id: option.value, panelId: 'tasks-view-panel' }))} />
      {onNewBoard ? <IconButton icon="plus" label="New view" onPress={onNewBoard} /> : null}
    </>
  };
}
