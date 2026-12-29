import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, type Board, type CreateBoardRequest } from '../../shared/contracts';
import { unanswered } from '../api/hubHost';
import { hubStores } from '../api/hubPreferences';
import { hostWords } from '../api/hostClient';
import type { AppPlace, Appearance, Platform, Preferences, SavedViews, Servers } from '../api/platform/platform';
import { engineWait } from '../model/localEngine';
import { newTaskEntry } from '../model/newTaskEntry';
import { runnerTaskCreation } from '../model/runnerTaskCreation';
import { NO_PLACES, step, visit, type Place, type PlaceHistory } from '../model/placeHistory';
import { boardTasks, listCounts, selectBoardItems } from '../model/taskList';
import { appViewOf, isLocalView, isTasksView, type AppView, type TasksView } from '../model/taskView';
import { opensOnChats } from '../model/workspaceLayout';
import { Button } from '../parts/Button';
import { Window } from '../parts/Window';
import { RAIL, RailItem } from './AppNavigation';
import { DesignsPage } from './DesignsPage';
import { BoardEditorModal } from './AppOverlays';
import { LocalWorkspaceLoader } from './local/LocalWorkspaceLoader';
import { LocalRailItems } from './local/LocalRail';
import type { LocalNavigation, LocalParts, LocalPosition } from './local/LocalWorkspaceRoot';
import { MainColumn, type ListsWait } from './MainColumn';
import { NewTaskPanel, type NewTaskTextDraft } from './NewTaskPanel';
import { TaskPageSkeleton } from './TaskPageSkeleton';
import { Page } from '../parts/Page';
import { Skeleton } from '../parts/Skeleton';
import { keysName, keysPressed, type Keys } from '../parts/shortcut';
import { useNotify } from './NotifyContext';
import { settingsSections, type SettingsSection } from './SettingsView';
import { Find } from './Find';
import type { FindStep, FindStepGroup } from './findSteps';
import { LIST_KEYS, writeInNew } from './chat/listFrame';
import { GitHostLinksProvider } from './gitHostLinks';
import type { DetailTab } from './TaskDetail';
import type { TaskTarget } from './TaskLists';
import { TaskPage } from './TaskPage';
import { taskNavigationReturnTarget } from './taskNavigationFocus';
import { offersTeam, useHubAccount } from './team/useHubAccount';
import { creatableTeams, useTeamRepositories } from './team/useTeamRepositories';
import { HubSessionContext, useHubSession, type HubSession } from './team/useHubSession';
import { applyThemeToRoot, resolveThemePreset, type ThemePreset } from './theme';
import { useInputModality } from './useInputModality';
import { AgentsDialog } from './AgentsDialog';
import { thisComputerAgents } from './SettingsView';
import { OpenConnectionsContext, OpenModelsContext, type OpenConnections } from './useConnections';
import { ComputerMenu, LeaveWordsDialog, ServersContext } from './servers';
import { WritingDesk, WritingDeskProvider } from './chat/writing';
import type { TaskPageEffect, TaskRef } from './useTaskActions';
import { Presence } from '../parts/presence';
import { failureNotice, refusalCode } from './failure';
import { refusalStep } from '../model/teamDriving';
import { FailureStep } from '../parts/Notice';

/** The task open in the frame, by its host and its id; a link names only its id until the lists place it. */
interface ShownTask {
  taskId: string;
  hostId?: string;
  /** The tab its page opens on, such as Preview from the Previews page. */
  tab?: DetailTab;
}

const NO_DRAFT: NewTaskTextDraft = { title: '', prompt: '' };
const NO_BOARDS: Board[] = [];
/** What the page starts in (`index.html`), shown in Appearance until the platform has read the person's own. */
const UNREAD_APPEARANCE: Appearance = { theme: DEFAULT_TASK_MANAGER_APP_SETTINGS.theme, themePreset: DEFAULT_TASK_MANAGER_APP_SETTINGS.themePreset };

/**
 * The saved views over the lists, wherever they are kept: what the store knows at once, then as it last listed them, read
 * again when they change elsewhere, and after the person saves or deletes one (`reload`, which
 * resolves once that newest list shows). Another store's list never shows as this one's.
 */
function useSavedViews(views: SavedViews | undefined) {
  const [listed, setListed] = useState<{ views?: SavedViews; boards: Board[] }>({ boards: NO_BOARDS });
  const known = useMemo(() => views?.known?.() ?? NO_BOARDS, [views]);
  const reads = useRef(0);
  const reload = useCallback(async () => {
    if (!views) return;
    const read = ++reads.current;
    try {
      const next = await views.list();
      if (read === reads.current) setListed({ views, boards: next });
    } catch {
      // Shown as they were; the next change reads them again.
    }
  }, [views]);
  useEffect(() => {
    if (!views) return;
    void reload();
    const stop = views.onChange(() => void reload());
    return () => {
      // An answer after the app has gone sets nothing.
      reads.current += 1;
      stop();
    };
  }, [reload, views]);
  return { boards: listed.views === views ? listed.boards : known, reload };
}

/**
 * The person's appearance: what the platform knows at once, then what it reads, and read again
 * when it changes elsewhere. A change applies once kept; a failure is announced.
 */
function useAppearance(preferences: Preferences | undefined): [Appearance | undefined, (change: Partial<Appearance>) => Promise<void>] {
  const notify = useNotify();
  const [appearance, setAppearance] = useState<Appearance | undefined>(() => preferences?.known?.());
  useEffect(() => {
    if (!preferences) return;
    let current = true;
    let reads = 0;
    const read = () => {
      const read = ++reads;
      preferences.read().then((next) => {
        if (current && read === reads) setAppearance(next);
      }, () => undefined);
    };
    read();
    const stop = preferences.onChange(read);
    return () => {
      current = false;
      stop();
    };
  }, [preferences]);
  const change = useCallback(async (next: Partial<Appearance>) => {
    if (!preferences) return;
    try {
      setAppearance(await preferences.write(next));
    } catch (caught) {
      const { message, action } = failureNotice(caught, 'Failed to update settings.');
      notify(message, 'error', action);
    }
  }, [notify, preferences]);
  return [appearance, change];
}

/**
 * The app, the only root on every platform: the rail, navigation, frame and overlays, the
 * lists, New task, Settings and the task page, over the platform `main.tsx` built. This computer's
 * workspace is mounted only where the platform has This computer; the rest never calls its host.
 */
export function App({ platform }: { platform: Platform }) {
  // What a person writes stays, whichever page shows.
  const [desk] = useState(() => new WritingDesk());
  const { hub } = platform;
  const localHostId = platform.local?.host.facts.hostId;
  // A page loaded for a runner's Design opens on it.
  // A link to a team's settings opens them, as the hub sends the person back from GitHub.
  // Else the page opens where its address points: a task, such as a pull request's, or a view.
  const { location } = platform;
  const [view, setView] = useState<AppView>(() => (platform.designFrames?.designId ? 'designs' : platform.initialSettings ? 'settings'
    : appViewOf(location?.read().view) ?? (platform.local && opensOnChats() ? 'chats' : 'board')));
  const [shown, setShown] = useState<ShownTask | undefined>(() => {
    const task = location?.read().task;
    return task ? { taskId: task } : undefined;
  });
  const [history, setHistory] = useState(NO_PLACES);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(platform.initialSettings);
  const [selectedBoardId, setSelectedBoardId] = useState<string>();
  const [boardEditor, setBoardEditor] = useState<Board | 'new'>();
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskTextDraft, setNewTaskTextDraft] = useState<NewTaskTextDraft>(NO_DRAFT);
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [creatingDesign, setCreatingDesign] = useState(false);
  // Settings opens at a section on request (New task's Go to Settings opens the team's first: Team
  // to sign in, Account to link GitHub); each request also asks the section's next step for the focus.
  const [settingsRequests, setSettingsRequests] = useState(platform.initialSettings ? 1 : 0);
  const [previewThemePreset, setPreviewThemePreset] = useState<ThemePreset | null>(null);
  const newTaskButtonRef = useRef<HTMLButtonElement>(null);
  const appRootRef = useRef<HTMLDivElement>(null);
  const taskNavigationReturnFocusRef = useRef<HTMLElement | null>(null);
  const taskNavigationReturnIdRef = useRef<string | undefined>(undefined);
  const lastTasksViewRef = useRef<{ view: TasksView; boardId?: string }>({ view: 'board' });

  // The person's account with the team's hub and, while signed in, the app's one session with it:
  // the lists, a runner task's page and New task's Runner all read it.
  const account = useHubAccount(hub);
  const session = useHubSession(account?.client, hub.onSignedOut, platform.native.readClipboardImage);
  const teamScope = useMemo(() => (session ? {
    session, openPreview: hub.openPreview, onSignedOut: hub.onSignedOut, reconnectGitHub: () => void hub.openHubPage('github-link')
  } : undefined), [hub, session]);
  // A failure that needs the person's GitHub account offers to link it again, wherever it shows.
  const failureStep = useCallback((error: Error) => (teamScope && refusalStep(refusalCode(error) ?? '') === 'RECONNECT_GITHUB'
    ? <Button onPress={teamScope.reconnectGitHub}>Reconnect GitHub</Button> : undefined), [teamScope]);
  // Runner creations live beside the New task draft: a creation with no answer is still the same
  // creation when New task opens again with the same text.
  const [runnerCreation] = useState(() => runnerTaskCreation(unanswered));
  // A runner task needs the hub: signing out closes it, so signing in again does not reopen it.
  const needsHub = (task: { hostId?: string } | undefined) => Boolean(task?.hostId && task.hostId !== localHostId);
  if (!account?.client && needsHub(shown)) setShown(undefined);

  // A person signed in to a hub keeps their saved views and appearance there, on every client;
  // signed out, the platform's own keep them (This computer's); neither until where the account
  // stands is known, so the first frame never shows one and then the other.
  const signedInStores = useMemo(
    () => (account?.client ? hubStores(account.client, platform.preferencesCache) : undefined),
    [account?.client, platform.preferencesCache]
  );
  // Signed out, the page keeps nothing of the person's.
  const signedOut = account?.status.state === 'SIGNED_OUT';
  useEffect(() => {
    if (signedOut) platform.preferencesCache?.clear();
  }, [platform.preferencesCache, signedOut]);
  const follow = session?.subscribe;
  useEffect(() => (signedInStores && follow ? follow({ signal: signedInStores.signal }) : undefined), [follow, signedInStores]);
  const views = account ? signedInStores?.views ?? platform.views : undefined;
  const { boards, reload: reloadViews } = useSavedViews(views);
  const [appearance, changeAppearance] = useAppearance(account ? signedInStores?.preferences ?? platform.preferences : undefined);
  useLayoutEffect(() => {
    if (!appearance) return;
    applyThemeToRoot(document.documentElement, previewThemePreset ?? resolveThemePreset(appearance.themePreset), appearance.theme);
  }, [appearance, previewThemePreset]);

  // The window's own controls and its smallest size follow the page's zoom, which every change of size can bring.
  const shell = platform.window;
  useEffect(() => {
    if (!shell) return;
    let pendingFrame: number | undefined;
    const syncWindowChrome = () => {
      if (pendingFrame !== undefined) window.cancelAnimationFrame(pendingFrame);
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = undefined;
        shell.syncWindowChrome();
      });
    };
    syncWindowChrome();
    window.addEventListener('resize', syncWindowChrome);
    window.visualViewport?.addEventListener('resize', syncWindowChrome);
    return () => {
      window.removeEventListener('resize', syncWindowChrome);
      window.visualViewport?.removeEventListener('resize', syncWindowChrome);
      if (pendingFrame !== undefined) window.cancelAnimationFrame(pendingFrame);
    };
  }, [shell]);

  // The address follows where the person is, and Back and Forward move them: the browser's
  // history is the system kept in step. A move that came from the address pushes nothing.
  const placeTask = shown?.taskId;
  useEffect(() => {
    if (!location) return;
    const place: AppPlace = placeTask ? { task: placeTask } : view === 'board' ? {} : { view };
    if (!samePlace(location.read(), place)) location.push(place);
  }, [location, placeTask, view]);
  useEffect(() => location?.onChange((place) => {
    setShown(place.task ? { taskId: place.task } : undefined);
    setView(appViewOf(place.view) ?? 'board');
  }), [location]);

  // Where the person is, for This computer's workspace to read when it acts; it renders nothing
  // from it (the frame builds what shows from where the person is).
  const position = useRef<LocalPosition>({ view });
  useLayoutEffect(() => {
    position.current = {
      view,
      ...(shown?.hostId ? { openTask: { hostId: shown.hostId, taskId: shown.taskId, ...(shown.tab ? { tab: shown.tab } : {}) } } : {})
    };
  });
  // The ways to elsewhere touch only state setters and refs, so they are made once: the workspace
  // renders when its own state changes, never because the app's did.
  const [moves] = useState(() => {
    const showTask = (task: ShownTask & TaskRef, trigger?: HTMLElement) => {
      if (trigger) taskNavigationReturnFocusRef.current = trigger;
      taskNavigationReturnIdRef.current = task.taskId;
      setShown(task);
    };
    const showView = (next: AppView) => {
      if (isTasksView(next)) lastTasksViewRef.current = { view: next };
      setView(next);
      setShown(undefined);
      setCreatingDesign(false);
      if (next !== 'settings') {
        setPreviewThemePreset(null);
        setSettingsSection(undefined);
      }
      setSelectedBoardId(undefined);
    };
    const navigation: LocalNavigation = {
      now: () => position.current,
      root: appRootRef,
      showTask: (taskId, options) => {
        if (localHostId) showTask({ hostId: localHostId, taskId, ...(options?.tab ? { tab: options.tab } : {}) }, options?.trigger);
      },
      showCreated: (taskId, { clearDraft, tab }) => {
        if (!localHostId) return;
        taskNavigationReturnFocusRef.current = newTaskButtonRef.current;
        if (clearDraft) setNewTaskTextDraft(NO_DRAFT);
        showTask({ hostId: localHostId, taskId, ...(tab ? { tab } : {}) });
      },
      forgetTask: (taskId) => {
        setShown((task) => (task?.hostId === localHostId && task?.taskId === taskId ? undefined : task));
      },
      showView,
      showSettings: (section) => {
        showView('settings');
        setSettingsSection(section);
        setSettingsRequests((count) => count + 1);
      },
      find: () => setFinding(true),
      reset: () => {
        setShown(undefined);
        setFinding(false);
        setHistory(NO_PLACES);
        setNewTaskOpen(false);
      }
    };
    const showTab = (tab: DetailTab) => setShown((task) => (task && task.tab !== tab ? { ...task, tab } : task));
    return { showTask, showView, showTab, navigation };
  });
  const { showTask, showView, showTab, navigation } = moves;
  const shared: AppViewShared = {
    platform, view, shown, history, settingsSection, selectedBoardId, views, viewsAtHub: Boolean(signedInStores), boards, reloadViews, boardEditor, newTaskOpen, newTaskTextDraft, taskModalOpen, finding, creatingDesign,
    settingsRequests, appearance, session, teamOffered: offersTeam(hub, account), runnerCreation,
    refs: { newTaskButtonRef, appRootRef, taskNavigationReturnFocusRef, taskNavigationReturnIdRef, lastTasksViewRef },
    setShown, setHistory, setSettingsSection, setSelectedBoardId, setView, setBoardEditor, setNewTaskOpen, setNewTaskTextDraft, setTaskModalOpen, setFinding, setCreatingDesign,
    setSettingsRequests, setPreviewThemePreset, changeAppearance, showTask, showView, showTab
  };
  const frame = (local?: LocalParts) => <AppView shared={shared} local={local} />;
  return (
    <WritingDeskProvider value={desk}><HubSessionContext.Provider value={teamScope}><FailureStep.Provider value={failureStep}>
      {platform.local ? (
        <LocalWorkspaceLoader local={platform.local} {...(shell ? { shell } : {})} {...(platform.designCanvas ? { canvas: platform.designCanvas } : {})}
          native={platform.native} navigation={navigation}>
          {frame}
        </LocalWorkspaceLoader>
      ) : frame()}
    </FailureStep.Provider></HubSessionContext.Provider></WritingDeskProvider>
  );
}

/** Back and Forward, as in every window that shows one page after another. */
const BACK_KEYS: Keys = { code: 'BracketLeft', name: '[' };
const FORWARD_KEYS: Keys = { code: 'BracketRight', name: ']' };
/** The main bot, from everywhere. */
const BOT_KEYS: Keys = { code: 'KeyJ', name: 'J' };

/** Whether two addresses name one place: the same task, or with none the same view, the board by default. */
function samePlace(a: AppPlace, b: AppPlace): boolean {
  return a.task || b.task ? a.task === b.task : (a.view ?? 'board') === (b.view ?? 'board');
}

/** What the frame takes from the app's state, beside This computer's parts. */
interface AppViewShared {
  platform: Platform;
  view: AppView;
  shown?: ShownTask;
  /** The places that the person saw, for Back and Forward. */
  history: PlaceHistory;
  /** The page of Settings that shows, once the person or a link chose one. */
  settingsSection?: SettingsSection;
  selectedBoardId?: string;
  /** Where the saved views are kept now: the hub's for a person signed in (`viewsAtHub`), else This computer's. */
  views?: SavedViews;
  viewsAtHub: boolean;
  boards: Board[];
  /** Lists the saved views again; resolves once that list shows. */
  reloadViews(): Promise<void>;
  boardEditor?: Board | 'new';
  newTaskOpen: boolean;
  newTaskTextDraft: NewTaskTextDraft;
  taskModalOpen: boolean;
  /** Find lies over the page. */
  finding: boolean;
  /** The page of the Designs shows the field of a new one. */
  creatingDesign: boolean;
  /** How often a link or a step opened Settings at a page of it. */
  settingsRequests: number;
  appearance?: Appearance;
  session?: HubSession;
  teamOffered: boolean;
  runnerCreation: ReturnType<typeof runnerTaskCreation>;
  refs: {
    newTaskButtonRef: RefObject<HTMLButtonElement | null>;
    appRootRef: RefObject<HTMLDivElement | null>;
    taskNavigationReturnFocusRef: RefObject<HTMLElement | null>;
    taskNavigationReturnIdRef: RefObject<string | undefined>;
    lastTasksViewRef: RefObject<{ view: TasksView; boardId?: string }>;
  };
  setShown(task: ShownTask | undefined): void;
  setHistory(update: PlaceHistory | ((current: PlaceHistory) => PlaceHistory)): void;
  setSettingsSection(section: SettingsSection | undefined): void;
  setSelectedBoardId(boardId: string | undefined): void;
  setView(view: AppView): void;
  setBoardEditor(board: Board | 'new' | undefined): void;
  setNewTaskOpen(open: boolean): void;
  setNewTaskTextDraft(draft: NewTaskTextDraft): void;
  setTaskModalOpen(open: boolean): void;
  setFinding(open: boolean): void;
  setCreatingDesign(creating: boolean): void;
  setSettingsRequests(update: (current: number) => number): void;
  setPreviewThemePreset(preset: ThemePreset | null): void;
  changeAppearance(change: Partial<Appearance>): Promise<void>;
  showTask(task: ShownTask & TaskRef, trigger?: HTMLElement): void;
  showView(view: AppView): void;
  /** The tab of the open task that shows now. */
  showTab(tab: DetailTab): void;
}

/** The frame and what shows in it: the same on every platform, with This computer's parts where it has them. */
function AppView({ shared, local }: { shared: AppViewShared; local: LocalParts | undefined }) {
  const { platform, view, shown, session, boards, refs } = shared;
  const notify = useNotify();
  useInputModality();
  const [taskTitlebarSlot, setTaskTitlebarSlot] = useState<HTMLDivElement | null>(null);
  const taskDetailHeadingRef = useRef<HTMLHeadingElement>(null);
  const newTaskReturnFocusRef = useRef<HTMLElement | null>(null);
  // With nothing kept from before, whether the lists or this computer's setup comes is not known yet.
  const [neverRead] = useState(() => Boolean(platform.local) && !shared.appearance);
  const localHostId = platform.local?.host.facts.hostId;
  /** The computer changes though words are not saved on its host: the person decides. */
  const [losing, setLosing] = useState<{ answer(leaves: boolean): void }>();

  // One list: This computer's tasks and, while the team is signed in, its runners'.
  const listedTasks = useMemo(
    () => boardTasks({ ...(local ? { local: local.tasks } : {}), ...(session ? { directory: session.tasks } : {}) }),
    [local?.tasks, session]
  );
  const selectedBoard = boards.find((board) => board.id === shared.selectedBoardId);
  const visibleTasks = useMemo(
    () => selectBoardItems(listedTasks, view === 'board' ? selectedBoard : undefined),
    [listedTasks, selectedBoard, view]
  );
  // The teams' repositories are read as the session starts, so New task has them as it opens.
  useTeamRepositories(session?.member ? session.client : undefined, creatableTeams(session?.member?.memberships));
  const personId = session?.member?.user.id;
  const invitations = session?.member?.invitations.length ?? 0;
  const navCounts = listCounts(listedTasks, personId, local?.bots);

  // The open task, by its host: a link's from the lists, which are read once more for one just
  // created that they do not list yet; one they then do not list shows nothing.
  const listedHostId = shown && !shown.hostId ? listedTasks.find((task) => task.id === shown.taskId)?.hostId : undefined;
  const openTask: (TaskRef & { tab?: DetailTab }) | undefined = shown && (shown.hostId ?? listedHostId)
    ? { ...shown, hostId: (shown.hostId ?? listedHostId)! } : undefined;
  const linkWaits = shown && !openTask && session?.loaded ? shown.taskId : undefined;
  const reload = session?.reload;
  const { setShown } = shared;
  useEffect(() => {
    if (!linkWaits || !reload) return;
    let current = true;
    void reload().then((list) => {
      if (current && list && !list.some((task) => task.taskId === linkWaits)) setShown(undefined);
    });
    return () => {
      current = false;
    };
  }, [linkWaits, reload, setShown]);
  const localTask = Boolean(openTask && openTask.hostId === localHostId);

  // New task offers This computer while it can create, and Runner where the person may create on one
  // of the team's runners.
  const newTaskOffer = newTaskEntry({
    loading: Boolean(local?.loading),
    localCanCreate: Boolean(local?.newTask?.onCreate),
    teamCanCreate: Boolean(session?.runners.length)
  });

  const newTaskClosed = newTaskOffer === 'closed';
  // Waiting, New task keeps its place and says why on hover and focus (DESIGN.md 6.1).
  const newTaskWait = newTaskClosed ? local?.newTaskWait : undefined;

  const selectTask = (target: TaskTarget, trigger?: HTMLElement) => {
    refs.taskNavigationReturnFocusRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    shared.showTask({ hostId: target.hostId, taskId: target.id }, trigger);
  };
  // From an open task to the view it was opened from, with the focus where it was.
  const closeTask = () => {
    setShown(undefined);
    focusOpener();
  };
  const focusOpener = () => {
    if (view === 'previews') {
      // The preview list restores its row after the inventory request completes.
      refs.appRootRef.current?.focus({ preventScroll: true });
      return;
    }
    window.requestAnimationFrame(() => {
      taskNavigationReturnTarget(
        refs.taskNavigationReturnFocusRef.current,
        refs.taskNavigationReturnIdRef.current,
        document.querySelectorAll<HTMLElement>('[data-task-id]'),
        refs.appRootRef.current
      )?.focus({ preventScroll: true });
    });
  };
  const showBoard = (boardId: string) => {
    refs.lastTasksViewRef.current = { view: 'board', boardId };
    shared.setSelectedBoardId(boardId);
    shared.setView('board');
    setShown(undefined);
  };
  // The rail's Tasks item returns to the view the user last chose there.
  const showTasks = () => {
    const last = refs.lastTasksViewRef.current;
    if (last.boardId && boards.some((board) => board.id === last.boardId)) showBoard(last.boardId);
    else shared.showView(last.view);
  };
  const openSettingsAt = (section?: SettingsSection) => {
    shared.showView('settings');
    shared.setSettingsSection(section);
    shared.setSettingsRequests((count) => count + 1);
  };
  // This computer's agents open over the page; without This computer, Settings has the runners'.
  const [agentsShown, setAgentsShown] = useState<{ runtimeId?: string | undefined }>();
  const agentsHere = local?.column ? thisComputerAgents({ ...local.column.settings, host: local.column.host }) : undefined;
  const openConnections: OpenConnections = (runtimeId) => (agentsHere ? setAgentsShown({ runtimeId }) : openSettingsAt('agents'));
  const openModels = agentsHere ? () => openSettingsAt('models') : undefined;
  const openRepositories = () => openSettingsAt('repositories');
  const openNewTask = () => {
    newTaskReturnFocusRef.current = refs.newTaskButtonRef.current;
    shared.setNewTaskOpen(true);
  };

  // Back and Forward lead through the places that the person saw. A task, chat, Design or saved view that is gone is skipped.
  const place: Place = openTask ? { view, task: { hostId: openTask.hostId, taskId: openTask.taskId }, ...(openTask.tab ? { tab: openTask.tab } : {}) }
    : { view, ...(view === 'board' && selectedBoard ? { boardId: selectedBoard.id } : {}), ...(view === 'settings' && shared.settingsSection ? { section: shared.settingsSection } : {}),
      ...(view === 'chats' && local?.open ? { chat: local.open.chat } : {}), ...(view === 'designs' && local?.open?.designId ? { designId: local.open.designId } : {}) };
  // On its way to the bot it is at no place yet.
  const arrives = view === 'chats' && Boolean(local?.open?.chat.main);
  const placeNow = (shown && !openTask) || arrives ? undefined : JSON.stringify(place);
  const { setHistory } = shared;
  useEffect(() => { if (placeNow) setHistory((history) => visit(history, JSON.parse(placeNow) as Place)); }, [placeNow, setHistory]);
  const there = (seen: Place) => (seen.task ? listedTasks.some((item) => item.id === seen.task!.taskId) || Boolean(session?.tasks.some((task) => task.taskId === seen.task!.taskId))
    : seen.boardId ? boards.some((board) => board.id === seen.boardId) : isLocalView(seen.view) ? Boolean(local) && (local?.open?.has(seen) ?? true) : true);
  const canGo = (by: -1 | 1) => Boolean(step(shared.history, by, there));
  const go = (by: -1 | 1) => {
    const next = step(shared.history, by, there);
    if (!next) return;
    const { task, tab, boardId, section, chat, designId } = next.place;
    shared.setHistory(next.history);
    if (task) shared.setShown({ ...task, ...(tab ? { tab: tab as DetailTab } : {}) });
    else if (boardId) showBoard(boardId);
    else if (next.place.view === 'settings') openSettingsAt(section as SettingsSection | undefined);
    else shared.showView(next.place.view);
    if (task) shared.setView(next.place.view);
    if (chat || designId) local?.open?.show(next.place);
    if (shown && !task) focusOpener();
    // What had the focus went with its page.
    else window.requestAnimationFrame(() => { if (document.activeElement === document.body) refs.appRootRef.current?.focus({ preventScroll: true }); });
  };
  const appModalOpen = Boolean(local?.modalOpen || shared.boardEditor || agentsShown);
  const keysBlocked = appModalOpen || shared.newTaskOpen || shared.taskModalOpen;
  useEffect(() => {
    if (keysBlocked) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const by = keysPressed(event, BACK_KEYS) ? -1 : keysPressed(event, FORWARD_KEYS) ? 1 : undefined;
      // An editor with the focus takes these keys for its own.
      if (!by || event.defaultPrevented) return;
      event.preventDefault();
      go(by);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Cmd+K finds a chat and Cmd+N begins one, from everywhere but a dialog and a page whose own list does it.
  const chats = appModalOpen || shared.newTaskOpen || !local || (!shown && (view === 'chats' || view === 'designs')) ? undefined : local.chats;
  useEffect(() => {
    if (!chats) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'k' && key !== 'n') return;
      event.preventDefault();
      shared.setFinding(key === 'k');
      if (key === 'n') chats.begin();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const toBot = appModalOpen || shared.newTaskOpen ? undefined : local?.chats.bot;
  useEffect(() => {
    if (!toBot) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !keysPressed(event, BOT_KEYS)) return;
      event.preventDefault();
      toBot();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toBot]);

  const saveView = async (input: CreateBoardRequest) => {
    const editing = shared.boardEditor;
    const views = shared.views;
    if (!views) return;
    try {
      const board = editing && editing !== 'new'
        ? await views.update({ ...input, boardId: editing.id })
        : await views.create(input);
      await shared.reloadViews();
      shared.setBoardEditor(undefined);
      showBoard(board.id);
    } catch (caught) {
      const { message, action } = failureNotice(caught, 'Could not save board.');
      notify(message, 'error', action);
      throw caught;
    }
  };
  const deleteView = async (boardId: string) => {
    try {
      if (!shared.views) return;
      await shared.views.delete(boardId);
      await shared.reloadViews();
      shared.setBoardEditor(undefined);
      shared.setSelectedBoardId(undefined);
    } catch (caught) {
      const { message, action } = failureNotice(caught, 'Could not delete board.');
      notify(message, 'error', action);
      throw caught;
    }
  };

  /** What the open task's page asks of the frame, about the task it still shows. */
  const onTaskEffect = async (effect: TaskPageEffect) => {
    const shows = (task: TaskRef) => openTask?.hostId === task.hostId && openTask.taskId === task.taskId;
    switch (effect.kind) {
      case 'changed':
        await local?.refresh();
        return;
      case 'open':
        // Another task in its place, such as an alternative a fork started.
        if (!shows(effect.from) && (openTask || view !== 'chats')) return;
        if (effect.hostId === localHostId) await local?.refresh();
        shared.showTask({ hostId: effect.hostId, taskId: effect.taskId, ...(effect.tab ? { tab: effect.tab } : {}) });
        return;
      case 'closed':
        if (!shows(effect)) return;
        if (!effect.deleted) {
          // Back to the lists, with the focus where Back puts it.
          closeTask();
          return;
        }
        setShown(undefined);
        // Its card goes as the lists are read again, so the focus goes to the app, as a dialog's
        // does when what opened it has gone.
        window.requestAnimationFrame(() => refs.appRootRef.current?.focus({ preventScroll: true }));
        if (effect.hostId === localHostId) await local?.refresh();
        return;
      case 'modal':
        shared.setTaskModalOpen(effect.open);
    }
  };

  const backgroundModalOpen = appModalOpen || shared.taskModalOpen || Boolean(losing);
  // While This computer's engine is not ready only its parts say so, under their own heads: its
  // tasks' pages, its own pages and settings, and the lists, where the team's tasks stay usable.
  const engine = local?.engine;
  // The page goes with a change of the computer: drafts that wait for a pause are written first, and
  // words that its host could not take are lost only if the person says so.
  const going = (change: Servers['show']): Servers['show'] => async (name) => {
    const kept = await local?.keepDrafts?.() ?? true;
    if (kept || await new Promise<boolean>((answer) => setLosing({ answer }))) await change(name);
  };
  const servers = platform.servers && { ...platform.servers, add: going((name) => platform.servers!.add(name!)), show: going(platform.servers.show), forget: going((name) => platform.servers!.forget(name!)) };
  // Where This computer keeps the saved views and the appearance (signed out), they are read as they
  // were while its engine is not ready, and changed once it is; the hub's do not wait for it.
  const storesWait = shared.viewsAtHub ? undefined : engine?.content;
  const ownPage = (title: string | undefined, content: ReactNode) => (
    <Page title={title}>{content}</Page>
  );
  // The lists hold only This computer's tasks while no hub session lists the team's. With no engine
  // to wait for, they stand as their skeleton until their first read answers: This computer's, or
  // where it is not on the page, the team's.
  const listsWait: ListsWait | undefined = engine ? (session ? engine.mixed : { content: engine.content })
    : local?.loading && session?.loaded ? { status: engineWait({ state: 'starting' }).mixed }
      : (local ? local.loading : session && !session.loaded) ? { reading: true } : undefined;
  const error = local?.error ?? session?.error;
  const showsView = !openTask;
  // Designs where a host makes them and this platform can show them: This computer, or a runner of the person's team.
  const runnersOfferDesigns = Boolean(platform.designCanvas ?? platform.designFrames) && Boolean(session?.runners.length || session?.tasks.some((task) => task.kind === 'DESIGN'));
  const offersDesigns = Boolean(local && platform.local?.designs) || runnersOfferDesigns;
  const designsShow = view === 'designs' && offersDesigns && (!engine || runnersOfferDesigns);
  const newTaskLeads = !shown && isTasksView(view) && !engine;
  // The bot comes once this computer is set up.
  const setsUp = arrives && Boolean(local?.column && local.column.repositorySetupState !== 'complete');
  // A page with a list has its own bar and its own New.
  const listPage = !shown && (designsShow || (view === 'chats' && Boolean(local) && !engine && !setsUp));
  const rail = (
    <>
      <RailItem {...RAIL.inbox} count={navCounts.inbox} active={showsView && view === 'inbox'} onClick={() => shared.showView('inbox')} />
      <RailItem {...RAIL.tasks} active={Boolean(openTask) || isTasksView(view)} onClick={showTasks} />
      {local ? <RailItem {...RAIL.chats} active={showsView && view === 'chats'} onClick={() => shared.showView('chats')} /> : null}
      {offersDesigns ? (
        <RailItem {...RAIL.designs} active={showsView && view === 'designs'}
          onClick={local ? local.rail.showDesigns : () => shared.showView('designs')} />
      ) : null}
      {local ? <LocalRailItems navigation={{ view, openTask, showView: shared.showView }} /> : null}
    </>
  );
  const railFoot = (
    <>
      {local?.railNotice}
      <RailItem
        {...RAIL.settings}
        count={invitations}
        countNoun="invitation"
        active={showsView && view === 'settings'}
        onClick={() => {
          // A team waiting to be joined opens Settings at Account, where it is answered.
          if (invitations) openSettingsAt('account');
          else shared.showView('settings');
        }}
      />
    </>
  );
  const team = shared.teamOffered ? { hub: platform.hub, ...(session ? { session } : {}), focusRequest: shared.settingsRequests } : undefined;
  const localHost = platform.local?.host;
  const answerLosing = (leaves: boolean) => {
    losing?.answer(leaves);
    setLosing(undefined);
  };
  const overlays = (
    <>
      <Presence>{losing ? (
        <LeaveWordsDialog host={platform.local ? hostWords(platform.local.host.facts) : ''} onStay={() => answerLosing(false)} onLeave={() => answerLosing(true)} />
      ) : null}</Presence>
      <Presence>{shared.finding && localHost && local?.find ? (
        <Find client={localHost} designs={Boolean(platform.local?.designs)} {...(local.bots ? { bots: local.bots.bots } : {})} repositories={local.find.repositories} designsFirst={showsView && view === 'designs'}
          steps={findSteps()} onChoose={local.find.open} onClose={() => shared.setFinding(false)} />
      ) : null}</Presence>
      <Presence>{shared.newTaskOpen ? (
        <NewTaskPanel
          {...(local?.newTask ?? {})}
          runner={shared.teamOffered ? {
            hub: platform.hub,
            ...(session ? { session } : {}),
            creation: shared.runnerCreation,
            onGoToSettings: (section) => openSettingsAt(section ?? 'team'),
            onCreated: (created) => {
              shared.setNewTaskTextDraft(NO_DRAFT);
              shared.showTask(created);
            }
          } : undefined}
          initialTextDraft={shared.newTaskTextDraft}
          onTextDraftChange={shared.setNewTaskTextDraft}
          returnFocusRef={newTaskReturnFocusRef}
          fallbackReturnFocusRef={refs.appRootRef}
          onClose={() => shared.setNewTaskOpen(false)}
        />
      ) : null}</Presence>
      {local?.overlays}
      <Presence>{agentsShown && agentsHere ? (
        <AgentsDialog local={agentsHere} runtimeId={agentsShown.runtimeId} onClose={() => setAgentsShown(undefined)} />
      ) : null}</Presence>
      <Presence>{shared.boardEditor ? (
        <BoardEditorModal
          key={shared.boardEditor === 'new' ? 'new' : shared.boardEditor.id}
          board={shared.boardEditor === 'new' ? undefined : shared.boardEditor}
          repositories={local?.repositoryOptions ?? []}
          offersLocations={Boolean(local && session)}
          onCancel={() => shared.setBoardEditor(undefined)}
          onSave={saveView}
          onDelete={deleteView}
          fallbackReturnFocusRef={refs.appRootRef}
        />
      ) : null}</Presence>
    </>
  );
  /** What a person can do from Find: the steps of the window, its places and the other themes, each with the keys that do the same. */
  function findSteps(): FindStepGroup[] {
    const to = (run: () => void) => () => {
      run();
      // What had the focus went with its page.
      window.requestAnimationFrame(() => { if (document.activeElement === document.body) refs.appRootRef.current?.focus({ preventScroll: true }); });
    };
    const page = (item: { label: string }, open: () => void, finds?: string): FindStep => ({ id: `page:${item.label}`, label: item.label, run: to(open), ...(finds ? { finds } : {}) });
    const mainBot = engine ? undefined : local?.bots?.bots.find(({ main, state }) => main && state !== 'OFF');
    const newKeys = keysName(LIST_KEYS.begin);
    // The keys that begin something new make a Design where the Designs show.
    const onDesigns = showsView && view === 'designs';
    const themes: Array<[Appearance['theme'], string]> = [['light', 'Light'], ['dark', 'Dark'], ['device', 'Device']];
    const settings = settingsSections({ local: Boolean(platform.local), server: Boolean(platform.local?.host.facts.server), servers: servers !== undefined, team: shared.teamOffered, signedIn: Boolean(session), memberships: session?.member?.memberships });
    return [
      ...(mainBot ? [{ key: 'bot', steps: [
        { id: 'bot', label: `Go to ${mainBot.name}`, keys: keysName(BOT_KEYS), run: local!.chats.bot },
        ...(mainBot.state === 'ON' ? [{ id: 'away', label: 'Going away…', finds: 'permission allow night', run: local!.bots!.goAway }] : []),
        { id: 'new-bot', label: 'New bot', run: to(local!.chats.beginBot) }
      ] }] : []),
      { key: 'new', steps: [
        ...(newTaskClosed && !newTaskWait ? [] : [{ id: 'new-task', label: 'New task', ...(newTaskWait ? { held: newTaskWait } : {}), run: openNewTask }]),
        ...(local && !engine ? [{ id: 'new-chat', label: 'New chat', ...(onDesigns ? {} : { keys: newKeys }), run: () => { local.chats.begin(); writeInNew(); } }] : []),
        ...(local?.designs?.workspace.onCreateDesign && platform.local?.designs && !engine ? [{ id: 'new-design', label: 'New Design', ...(onDesigns ? { keys: newKeys } : {}), run: () => {
          if (!onDesigns) local.rail.showDesigns();
          shared.setCreatingDesign(true);
          writeInNew();
        } }] : [])
      ] },
      { key: 'pages', label: 'Go to', steps: [
        page(RAIL.inbox, () => shared.showView('inbox')),
        page(RAIL.tasks, showTasks, 'board'),
        ...(local ? [page(RAIL.chats, () => shared.showView('chats'))] : []),
        ...(offersDesigns ? [page(RAIL.designs, local ? local.rail.showDesigns : () => shared.showView('designs'))] : []),
        ...(local ? [page(RAIL.previews, () => shared.showView('previews'))] : [])
      ] },
      { key: 'settings', label: 'Settings', steps: settings.groups.flat().map(({ id, label }) => ({
        id: `settings:${id}`, label, run: to(() => openSettingsAt(id)),
        // The mode in use is no step of its own, but its name still leads somewhere.
        ...(id === 'appearance' ? { finds: 'theme mode light dark device' } : {})
      })) },
      ...(shared.appearance && !storesWait ? [{ key: 'appearance', label: 'Mode', steps: themes.filter(([theme]) => theme !== shared.appearance?.theme).map(([theme, label]): FindStep => (
        { id: `theme:${theme}`, label, stays: true, finds: 'theme appearance', run: () => void shared.changeAppearance({ theme }) })) }] : [])
    ];
  }
  const page = openTask ? (
    localTask && engine ? ownPage(listedTasks.find((item) => item.id === openTask.taskId)?.task.title ?? 'Task', engine.content) : (
      <TaskPage key={`${openTask.hostId}:${openTask.taskId}`} hostId={openTask.hostId} taskId={openTask.taskId} onEffect={onTaskEffect}
        headingRef={taskDetailHeadingRef} titlebarSlot={taskTitlebarSlot}
        {...(openTask.tab ? { initialTab: openTask.tab } : {})} onTab={shared.showTab}
        covered={appModalOpen || shared.newTaskOpen || Boolean(local?.busy)} />
    )
  ) : shown ? (
    <TaskPageSkeleton tab={shown.tab} titlebarSlot={taskTitlebarSlot} />
  ) : neverRead && local?.loading && !engine && view !== 'settings' && (!isLocalView(view) || !local.open || arrives) ? (
    <Page busy><Skeleton /></Page>
  ) : designsShow ? (
    <DesignsPage
      thisComputer={Boolean(platform.local?.designs)}
      {...(platform.local?.designs && local?.designs && !engine ? { local: local.designs } : {})}
      {...(session ? { session } : {})}
      {...(platform.designFrames ? { frames: platform.designFrames } : {})}
      openLink={(url) => platform.native.openExternal?.(url)}
      creating={shared.creatingDesign}
      onCreating={shared.setCreatingDesign}
      slot={taskTitlebarSlot}
      covered={Boolean(shared.boardEditor) || shared.taskModalOpen || shared.newTaskOpen || shared.finding || Boolean(local?.modalOpen)}
      fallbackFocusRef={refs.appRootRef}
    />
  ) : isLocalView(view) && local && engine ? (
    ownPage(view === 'chats' ? 'Chats' : view === 'designs' ? 'Designs' : 'Previews', engine.content)
  ) : (view === 'previews' || (view === 'chats' && !setsUp)) && local ? (
    local.page(view, taskTitlebarSlot)
  ) : (
    <MainColumn
      view={isLocalView(view) ? 'board' : view}
      board={selectedBoard}
      boards={boards}
      onShowTasksView={shared.showView}
      onShowBoard={showBoard}
      {...(storesWait || !shared.views ? {} : {
        onNewBoard: () => shared.setBoardEditor('new'),
        // The view as kept, with any repositories it names that This computer does not know.
        onEditBoard: (shown: Board) => shared.setBoardEditor(boards.find((board) => board.id === shown.id) ?? shown)
      })}
      items={visibleTasks}
      {...(personId ? { personId } : {})}
      {...(error ? { error } : {})}
      onSelect={selectTask}
      {...(team ? { team } : {})}
      {...(platform.runnerIdentities ? { runnerIdentities: platform.runnerIdentities } : {})}
      settings={{ requests: shared.settingsRequests, onSection: shared.setSettingsSection, ...(shared.settingsSection ? { section: shared.settingsSection } : {}) }}
      appearance={{
        appearance: shared.appearance ?? UNREAD_APPEARANCE,
        onChange: shared.changeAppearance,
        onPreviewThemePreset: shared.setPreviewThemePreset,
        ...(storesWait ? { cover: storesWait } : {})
      }}
      {...(local?.column ? { local: { ...local.column, teamSignedIn: Boolean(session), ...(local.bots ? { bots: local.bots } : {}) } } : {})}
      {...(listsWait ? { wait: listsWait } : {})}
      onSetUpTeam={(organizationId) => openSettingsAt(`team:${organizationId}`)}
    />
  );
  return (
    // A connection that is not connected links to Settings › Agents from the pickers and New task.
    <OpenConnectionsContext.Provider value={openConnections}>
    <OpenModelsContext.Provider value={openModels}>
    <ServersContext.Provider value={servers}>
    <GitHostLinksProvider {...(platform.local?.gitHosts ? { bridge: platform.local.gitHosts } : {})} openSettings={openRepositories}>
    <Window
      rootRef={refs.appRootRef}
      {...(platform.window ? { windowChrome: platform.window.windowChromePlatform } : {})}
      inert={backgroundModalOpen || shared.newTaskOpen}
      back={{ shortcut: keysName(BACK_KEYS), disabled: !canGo(-1), onClick: () => go(-1) }}
      forward={{ shortcut: keysName(FORWARD_KEYS), disabled: !canGo(1), onClick: () => go(1) }}
      {...(openTask || listPage ? { titlebarSlot: setTaskTitlebarSlot } : {})}
      computer={servers ? <ComputerMenu servers={servers} onSettings={() => openSettingsAt('servers')} /> : null}
      newTask={listPage ? undefined : (
        // The top bar has no filled button where the page has its own main step (DESIGN.md §4).
        <Button ref={refs.newTaskButtonRef} look={newTaskLeads ? 'main' : 'plain'} icon="plus" held={newTaskWait} disabled={newTaskClosed && !newTaskWait} onPress={openNewTask}>New task</Button>
      )}
      rail={rail}
      railFoot={railFoot}
      overlays={overlays}
    >
      {page}
    </Window>
    </GitHostLinksProvider>
    </ServersContext.Provider>
    </OpenModelsContext.Provider>
    </OpenConnectionsContext.Provider>
  );
}
