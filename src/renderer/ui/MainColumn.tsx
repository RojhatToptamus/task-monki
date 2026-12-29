import type { ComponentProps, ReactNode } from 'react';
import type { HostClient } from '../api/hostClient';
import type {
  AgentInteractionDecision,
  Board,
  InteractionRequestRecord,
  Repository
} from '../../shared/contracts';
import type { RepositorySetupState } from '../model/repositories';
import type { ListedTask } from '../model/taskList';
import { Bone, Skeleton } from '../parts/Skeleton';
import { tasksHead, tasksTabId } from './TasksHead';
import { InboxSkeleton, inboxSubtitle, TaskBoard, TaskCardGrid, TaskInbox, type TaskTarget } from './TaskLists';
import { SettingsView, thisComputerAgents, type AppearanceSettingsProps, type SettingsSection, type LocalSettingsProps } from './SettingsView';
import type { TeamSettingsProps } from './team/TeamSettings';
import type { LocalBots } from '../model/bot/botInbox';
import type { RunnerIdentities } from '../api/runnerConnections';
import { FirstLaunchSetup } from './FirstLaunchSetup';
import { Page } from '../parts/Page';
import { EmptyBoard } from './team/EmptyBoard';
import { isTasksView, type NavView, type TasksView } from '../model/taskView';
import { Notice } from '../parts/Notice';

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
  onArchiveAll?(taskIds: string[], working: number): Promise<void>;
  onRequestDelete?(taskId: string): void;
  onRename?(taskId: string, title: string): Promise<unknown>;
  repositorySetupState: RepositorySetupState;
  setup: Omit<ComponentProps<typeof FirstLaunchSetup>, 'state' | 'agents'>;
  settings: Omit<LocalSettingsProps, 'host'>;
  /** What its bots ask, and what they know of its tasks. */
  bots?: LocalBots;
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
  /** The page of Settings that shows; a new request opens it there again. */
  settings: { section?: SettingsSection; requests: number; onSection(section: SettingsSection): void };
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
  settings,
  wait,
  onSetUpTeam
}: MainColumnProps) {
  const taskTitles = new Map(items.map((item) => [item.id, item.task.title]));
  // Setup stands in for the lists until this computer is set up, unless the team is signed in and this
  // computer has no repository yet, or is still reading its own: then the lists show the team's
  // runner tasks.
  const setupState = local?.repositorySetupState;
  const waitContent = wait && 'content' in wait ? wait.content : undefined;
  const status = wait && 'status' in wait ? wait.status : undefined;
  const reading = Boolean(wait && 'reading' in wait);
  // Holding the team's tasks while This computer's are missing, the lists say no count and no all-clear.
  const whole = !wait;
  // Setup reads This computer's repositories and tools, so it waits with the rest of its parts:
  // under its own head where it is known to stand, under the lists' while that is not yet read.
  const setupStands = Boolean(setupState && setupState !== 'complete' && !((waitContent || reading) && setupState === 'loading')) && view !== 'settings'
    && !(local?.teamSignedIn && (setupState === 'needsRepository' || setupState === 'loading'));
  const cards = local ? {
    host: local.host, repositories: local.repositories,
    ...(local.onArchive && local.onRequestDelete ? { onArchive: local.onArchive, onRequestDelete: local.onRequestDelete } : {}),
    ...(local.onArchiveAll ? { onArchiveAll: local.onArchiveAll } : {}),
    ...(local.onRename ? { onRename: local.onRename } : {})
  } : undefined;
  const failed = error ? <Notice>{error}</Notice> : null;
  const notice = failed || (wait && 'notice' in wait) ? <>{wait && 'notice' in wait ? wait.notice : null}{failed}</> : null;

  if (setupStands && local && setupState) {
    return (
      <Page title="Set up Task Monki" width="form" notice={notice}>
        {waitContent ?? <FirstLaunchSetup state={setupState} {...local.setup} agents={thisComputerAgents({ ...local.settings, host: local.host })} />}
      </Page>
    );
  }
  if (view === 'settings') {
    return (
      <SettingsView
        key={settings.requests}
        {...(settings.section ? { initialSection: settings.section } : {})}
        onSection={settings.onSection}
        {...(local ? { local: { ...local.settings, host: local.host } } : {})}
        {...(team ? { team } : {})}
        {...(runnerIdentities ? { runnerIdentities } : {})}
        appearance={appearance}
        notice={failed}
      />
    );
  }
  if (!isTasksView(view)) {
    return (
      <Page title="Inbox" width="work" status={status} notice={notice} busy={reading}
        subtitle={waitContent ? undefined : reading ? <Bone size="short" /> : inboxSubtitle(items, personId, local?.bots)}>
        {waitContent ?? (reading ? <InboxSkeleton /> : (
          <TaskInbox
            items={items}
            personId={personId}
            {...(cards ? { local: cards } : {})}
            {...(local?.bots ? { bots: local.bots } : {})}
            {...(local?.onRespondToInteraction ? { interactionRequests: local.interactionRequests, onRespondToInteraction: local.onRespondToInteraction } : {})}
            onSelect={onSelect}
          />
        ))}
      </Page>
    );
  }
  // The view's own lists; while they are read, the same lists stand as their skeleton (DESIGN.md §6.6).
  const lists = view === 'board' ? (
    <TaskBoard items={items} {...(board ? { board } : {})} taskTitles={taskTitles} whole={whole} reading={reading} {...(local?.bots ? { waitsAfter: local.bots.after } : {})}
      // A saved view with no task filters them out; only the whole board is a team's first run.
      {...(!board && onSetUpTeam ? { empty: <EmptyBoard {...(team?.session ? { session: team.session } : {})} onSetUp={onSetUpTeam} /> } : {})}
      {...(cards ? { local: cards } : {})} onSelect={onSelect} />
  ) : <TaskCardGrid items={items} taskTitles={taskTitles} view={view} whole={whole} reading={reading} {...(cards ? { local: cards } : {})} onSelect={onSelect} />;
  return (
    <Page {...tasksHead({ view, board, boards, onShowTasksView, onShowBoard, onNewBoard, onEditBoard })} status={status} notice={notice} busy={reading}
      panel={{ id: 'tasks-view-panel', tab: tasksTabId(view, board) }}>
      {waitContent ?? (reading ? <Skeleton>{lists}</Skeleton> : lists)}
    </Page>
  );
}
