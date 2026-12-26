import type { ComponentProps, ReactNode } from 'react';
import type { HostClient } from '../api/hostClient';
import type {
  AgentInteractionDecision,
  Board,
  InteractionRequestRecord,
  Repository
} from '../../shared/contracts';
import { shouldShowTaskRepository } from '../model/boards';
import type { RepositorySetupState } from '../model/repositories';
import type { ListedTask } from '../model/taskList';
import { AccessibleTab } from './AccessibleTabs';
import { Icon } from './Icon';
import { Bone, Skeleton } from './Skeleton';
import { Tooltip } from './Tooltip';
import { InboxSkeleton, inboxSubtitle, TaskBoard, TaskCardGrid, TaskInbox, type TaskTarget } from './TaskLists';
import { SettingsView, thisComputerAgents, type AppearanceSettingsProps, type SettingsSection, type LocalSettingsProps } from './SettingsView';
import type { TeamSettingsProps } from './team/TeamSettings';
import type { RunnerIdentities } from '../api/runnerConnections';
import { FirstLaunchSetup } from './FirstLaunchSetup';
import { HeadStatus, PageHead } from './PageHead';
import { EmptyBoard } from './team/EmptyBoard';
import { isTasksView, type NavView, type TasksView } from '../model/taskView';
import { Notice } from './Notice';

/**
 * This computer's part of the lists page: its setup until a repository is ready, its repositories,
 * its card menus and inline answers, and its own settings. The browser has none of it.
 */
export interface LocalColumnProps {
  /** This computer's host, which its cards' menus and its settings reach. */
  host: HostClient;
  /** Signed in to a team, the lists show runner tasks even with no repository on this computer. */
  teamSignedIn: boolean;
  repositories: Repository[];
  interactionRequests: InteractionRequestRecord[];
  /** Its cards' menus and Inbox answers, while its engine can act on them. */
  onRespondToInteraction?(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onArchive?(taskId: string): void;
  onRequestDelete?(taskId: string): void;
  repositorySetupState: RepositorySetupState;
  setup: Omit<ComponentProps<typeof FirstLaunchSetup>, 'state' | 'agents'>;
  settings: Omit<LocalSettingsProps, 'host'>;
}

interface MainColumnProps {
  view: NavView;
  board?: Board;
  boards: Board[];
  onShowTasksView(view: TasksView): void;
  onShowBoard?(boardId: string): void;
  /** Saved views are this computer's: it adds and edits them. */
  onNewBoard?(): void;
  onEditBoard?(board: Board): void;
  /** The tasks on this computer and, while the team is signed in, on its runners. */
  items: ListedTask[];
  /** The signed-in person, whose runner tasks' requests and agent wait on them. */
  personId?: string;
  error?: string;
  onSelect(target: TaskTarget, trigger?: HTMLElement): void;
  local?: LocalColumnProps;
  /** The team's hub, where the app offers one: Settings' Team, or Account and each team. */
  team?: TeamSettingsProps;
  /** The desktop's pins of runners' host keys, for Agents' Team cards. */
  runnerIdentities?: RunnerIdentities;
  /** The person's appearance: Settings › Appearance. */
  appearance: AppearanceSettingsProps;
  /** Settings opens at this section; a new request (its count) opens it there again. */
  settingsRequest?: { section: SettingsSection; count: number };
  /** This computer's engine while it is not ready. */
  wait?: ListsWait;
  /** The empty board's step: a team's section in Settings. */
  onSetUpTeam?(organizationId: string): void;
}

/**
 * The lists while This computer's engine is not ready: in place of their content while they hold
 * only its tasks; a status on the title's line, or one notice above the team's tasks, while they hold those too.
 * `reading`: no engine to wait for, and the team's tasks are not read yet: the lists stand as their skeleton.
 */
export type ListsWait = { content: ReactNode } | { status: string } | { notice: ReactNode } | { reading: true };

/** The Tasks page's built-in views, in tab order. Saved views follow them. */
const TASKS_VIEWS: Array<{ view: TasksView; label: string }> = [
  { view: 'board', label: 'All' },
  { view: 'active', label: 'Running' },
  { view: 'review', label: 'In review' },
  { view: 'done', label: 'Done' }
];

export function MainColumn({
  view,
  board,
  boards,
  onShowTasksView,
  onShowBoard,
  onNewBoard,
  onEditBoard,
  items,
  personId,
  error,
  onSelect,
  local,
  team,
  runnerIdentities,
  appearance,
  settingsRequest,
  wait,
  onSetUpTeam
}: MainColumnProps) {
  const tasksPage = isTasksView(view);
  const taskTitles = new Map(items.map((item) => [item.id, item.task.title]));
  // Setup stands in for the lists until this computer is set up, unless the team is signed in and this
  // computer has no repository yet, or is still reading its own: then the lists show the team's
  // runner tasks.
  const setupState = local?.repositorySetupState;
  const waitContent = wait && 'content' in wait ? <div className="tm-engine-page">{wait.content}</div> : undefined;
  const waitStatus = wait && 'status' in wait ? wait.status : undefined;
  const reading = Boolean(wait && 'reading' in wait);
  // Holding the team's tasks while This computer's are missing, the lists say no count and no all-clear.
  const whole = !wait;
  // Setup reads This computer's repositories and tools, so it waits with the rest of its parts:
  // under its own head where it is known to stand, under the lists' while that is not yet read.
  const setupStands = Boolean(setupState && setupState !== 'complete' && !((waitContent || reading) && setupState === 'loading')) && view !== 'settings'
    && !(local?.teamSignedIn && (setupState === 'needsRepository' || setupState === 'loading'));
  const showRepositorySetup = setupStands && !waitContent;
  const cards = local ? {
    host: local.host, repositories: local.repositories,
    ...(local.onArchive && local.onRequestDelete ? { onArchive: local.onArchive, onRequestDelete: local.onRequestDelete } : {})
  } : undefined;

  // The view's own lists; while they are read, the same lists stand as their skeleton (DESIGN.md §6.6).
  const lists = <>
    {view === 'board' ? (
      <TaskBoard items={items} taskTitles={taskTitles} showRepository={shouldShowTaskRepository(board)} whole={whole} reading={reading}
        // A saved view with no task filters them out; only the whole board is a team's first run.
        {...(!board && onSetUpTeam ? { empty: <EmptyBoard {...(team?.session ? { session: team.session } : {})} onSetUp={onSetUpTeam} /> } : {})}
        {...(cards ? { local: cards } : {})} onSelect={onSelect} />
    ) : null}
    {view === 'active' || view === 'review' || view === 'done' ? (
      <TaskCardGrid items={items} taskTitles={taskTitles} view={view} whole={whole} reading={reading} {...(cards ? { local: cards } : {})} onSelect={onSelect} />
    ) : null}
  </>;

  return (
    <main className="tm-main">
      {setupStands ? (
        <PageHead title="Set up Task Monki" />
      ) : tasksPage ? (
        <TasksHead
          status={waitStatus}
          view={view}
          board={board}
          boards={boards}
          onShowTasksView={onShowTasksView}
          {...(onShowBoard ? { onShowBoard } : {})}
          {...(onNewBoard ? { onNewBoard } : {})}
          {...(onEditBoard ? { onEditBoard } : {})}
        />
      ) : view === 'inbox' ? (
        <PageHead title="Inbox" subtitle={waitContent ? undefined : reading ? <Bone size="short" /> : inboxSubtitle(items, personId)} status={waitStatus} />
      ) : null}

      {wait && 'notice' in wait && view !== 'settings' ? wait.notice : null}
      <Notice place="page">{error}</Notice>

      {showRepositorySetup && local && setupState ? <FirstLaunchSetup state={setupState} {...local.setup} agents={thisComputerAgents({ ...local.settings, host: local.host })} /> : null}
      {setupStands && waitContent ? waitContent : null}
      {!setupStands && tasksPage ? (
        <div className="tm-main__panel" id="tasks-view-panel" role="tabpanel" aria-labelledby={tasksTabId(view, board)} aria-busy={reading || undefined}>
      {waitContent ?? (reading ? <Skeleton>{lists}</Skeleton> : lists)}
        </div>
      ) : null}
      {!setupStands && view === 'inbox' && waitContent ? waitContent : null}
      {!setupStands && reading && view === 'inbox' ? <InboxSkeleton /> : null}
      {!setupStands && !waitContent && !reading && view === 'inbox' ? (
        <TaskInbox
          items={items}
          personId={personId}
          {...(cards ? { local: cards } : {})}
          {...(local?.onRespondToInteraction ? { interactionRequests: local.interactionRequests, onRespondToInteraction: local.onRespondToInteraction } : {})}
          onSelect={onSelect}
        />
      ) : null}
      {!setupStands && view === 'settings' ? (
        <SettingsView
          key={settingsRequest?.count ?? 0}
          {...(settingsRequest ? { initialSection: settingsRequest.section } : {})}
          {...(local ? { local: { ...local.settings, host: local.host } } : {})}
          {...(team ? { team } : {})}
          {...(runnerIdentities ? { runnerIdentities } : {})}
          appearance={appearance}
        />
      ) : null}
    </main>
  );
}

function tasksTabId(view: TasksView, board?: Board): string {
  return board ? `tasks-view-board-${board.id}` : `tasks-view-${view}`;
}

/**
 * The Tasks page: one title, then the views as tabs. The built-in views come
 * first; saved views follow with their marker, and the last control adds one.
 */
function TasksHead({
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
      <div className="tm-main__head">
        <div className="tm-main__head-copy">
          <h1 className="tm-main__title">Tasks</h1>
        </div>
        {status ? <HeadStatus status={status} /> : null}
        {board && onEditBoard ? (
          <button type="button" className="ghost-button button--sm tm-main__head-action" onClick={() => onEditBoard(board)}>
            Edit view
          </button>
        ) : null}
      </div>
      <div className="tm-main__tabbar">
        <div className="tm-tabs" role="tablist" aria-label="Task views">
          {TASKS_VIEWS.map((item) => (
            <AccessibleTab
              key={item.view}
              id={tasksTabId(item.view)}
              panelId="tasks-view-panel"
              label={item.label}
              selected={!board && view === item.view}
              onSelect={() => onShowTasksView(item.view)}
            />
          ))}
          {boards.map((saved) => (
            <AccessibleTab
              key={saved.id}
              id={tasksTabId('board', saved)}
              panelId="tasks-view-panel"
              label={saved.name}
              marker={<span className="tm-board-color" data-board-color={saved.color.toLowerCase()} aria-hidden="true" />}
              selected={board?.id === saved.id}
              onSelect={() => onShowBoard?.(saved.id)}
            />
          ))}
        </div>
        {onNewBoard ? (
          <Tooltip label="New view">
            <button type="button" className="tm-iconbtn tm-main__tab-add" aria-label="New view" onClick={onNewBoard}>
              <Icon name="plus" size={13} />
            </button>
          </Tooltip>
        ) : null}
      </div>
    </>
  );
}
