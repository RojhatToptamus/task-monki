import type { Board } from '../../shared/contracts';
import type { TasksView } from '../model/taskView';
import { PageHead } from '../parts/Page';
import { Icon } from '../parts/Icon';
import { Tabs } from '../parts/Tabs';
import { Tooltip } from '../parts/Tooltip';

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
 * The Tasks page: one title, then the views as tabs. The built-in views come
 * first; saved views follow with their marker, and the last control adds one.
 */
export function TasksHead({
  status,
  view,
  board,
  boards,
  onShowTasksView,
  onShowBoard,
  onNewBoard,
  onEditBoard
}: {
  status?: string | undefined;
  view: TasksView;
  board?: Board;
  boards: Board[];
  onShowTasksView(view: TasksView): void;
  onShowBoard?(boardId: string): void;
  onNewBoard?(): void;
  onEditBoard?(board: Board): void;
}) {
  return (
    <>
      <PageHead title="Tasks" status={status} actions={board && onEditBoard ? (
        <button type="button" className="ghost-button button--sm" onClick={() => onEditBoard(board)}>Edit view</button>
      ) : null} />
      <div className="tm-main__tabbar">
        <Tabs label="Task views" value={board ? tasksTabId('board', board) : tasksTabId(view)} onChange={(id) => {
          const saved = boards.find((candidate) => tasksTabId('board', candidate) === id);
          if (saved) onShowBoard?.(saved.id);
          else onShowTasksView(TASKS_VIEWS.find((item) => tasksTabId(item.view) === id)!.view);
        }} options={[
          ...TASKS_VIEWS.map((item) => ({ value: tasksTabId(item.view), label: item.label })),
          ...boards.map((saved) => ({ value: tasksTabId('board', saved), label: saved.name, marker: <span className="tm-board-color" data-board-color={saved.color.toLowerCase()} aria-hidden="true" /> }))
        ].map((option) => ({ ...option, id: option.value, panelId: 'tasks-view-panel' }))} />
        {onNewBoard ? (
          <Tooltip label="New view">
            <button type="button" className="tm-iconbtn tm-iconbtn--sm tm-main__tab-add" aria-label="New view" onClick={onNewBoard}>
              <Icon name="plus" size={13} />
            </button>
          </Tooltip>
        ) : null}
      </div>
    </>
  );
}
