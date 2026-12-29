import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  TASK_STORE_SCHEMA_VERSION,
  remoteWorkNoun,
  type AgentInteractionDecision,
  type AgentRuntimeCatalog,
  type BoardSnapshot,
  type BoardTaskSummary,
  type CreateTaskRequest,
  type ExternalToolStatusReport,
  type ImportTaskRequest,
  type InteractionRequestRecord,
  type OpenPullRequestRequest,
  type RefinePromptRequest,
  type Repository,
  type RepositoryImpact,
  type TaskManagerAppSettings,
  type TaskReviewDraft,
  type UpdateAppSettingsRequest,
  type WorkflowPhase,
  type RepositoryArriving,
  type WorktreeBaseOption
} from '../../../shared/contracts';
import type { DesignCanvasApi } from '../../../shared/designCanvas';
import type { TaskManagerShellApi } from '../../../shared/shell';
import type { SoftwareUpdateState } from '../../../shared/softwareUpdate';
import type { HostStatus } from '../../../shared/host/desktopHost';
import { connectionsStore } from '../../api/connections';
import { isConnectionLost, isHostOffline, isHostReconnected } from '../../api/hostTransports';
import type { Place } from '../../model/placeHistory';
import type { LocalPlatform, NativeAdapters } from '../../api/platform/platform';
import { resolveModelExecutionSettings, selectModel } from '../../model/agentExecutionSettings';
import { eligibleDesignRuntimeCatalog, supportedDesignModels } from '../../model/designs';
import {
  buildRepositoryOptions,
  repositoryTaskCounts,
  resolveRepositorySetupState,
  resolveSelectedRepositoryId,
  type RepositoryOption
} from '../../model/repositories';
import { agentOffReason } from '../../model/runtimeReadiness';
import { createTaskDataReadCoordinator, type TaskDataReadCoordinator } from '../../model/taskDataReadCoordinator';
import type { AppView, LocalView } from '../../model/taskView';
import { createUpdateRefreshScheduler, taskDataRefreshPlan, type UpdateRefreshScheduler } from '../../model/updateRefreshScheduler';
import { DesignExternalLinkModal, RepositoryDisconnectModal } from '../AppOverlays';
import { type NotificationTone } from '../../parts/Toast';
import type { LocalDesigns } from '../DesignsPage';
import type { FoundThing } from '../Find';
import { engineView, useEngineStatus, type EngineView } from '../EngineStatus';
import type { FolderPlan, SetUpGitRequest } from '../../../shared/folderPlan';
import { FolderDialog, type FolderQuestion } from './FolderDialog';
import { SetUpGitDialog } from './SetUpGitDialog';
import { localNewTaskWait } from '../../model/localEngine';
import { HostContext } from '../hostContext';
import type { LocalColumnProps } from '../MainColumn';
import type { NewTaskLocalProps } from '../NewTaskPanel';
import type { ProjectMaker } from '../NewProjectDialog';
import { failureMessage } from '../../model/failureMessage';
import { failureNotice } from '../failure';
import { useNotify } from '../NotifyContext';
import { draftChat, localChatAgents, type KeptWords } from '../chat/chatHostBinding';
import { keepModelNames } from '../modelNames';
import { rememberChatProject } from '../chat/NewChat';
import { useDesignPreviewChat } from '../chat/useDesignPreviewChat';
import { ASK, ChatsPage, type ChatsPlace } from '../chat/ChatsPage';
import { useChatNotices } from '../chat/useChatNotices';
import { openProjectFile } from '../chat/openedFile';
import { useBotDesk } from '../bot/useBots';
import { ledTasks } from '../../model/bot/botList';
import { useMinute } from '../bot/useMinute';
import { botWaits, quietTasks, waitsAfter, type LocalBots } from '../../model/bot/botInbox';
import { previewProposalActions, usePreviewProposal } from '../usePreviewProposal';
import { PreviewsPage, type PreviewsPageState } from '../PreviewsPage';
import { SoftwareUpdateNotice } from '../SoftwareUpdateNotice';
import { ProgramDownloadNotices } from '../ProgramDownloadNotices';
import { downloadsStore } from '../../api/downloads';
import type { DetailTab } from '../TaskDetail';
import { opensOnChats } from '../../model/workspaceLayout';
import { taskGoal } from '../../../shared/promptTemplates';
import type { TaskRef } from '../useTaskActions';
import { forEach, sayArchived } from '../several';
import { useTaskDeletion } from '../useTaskDeletion';
import { useTaskDraftStore } from '../useTaskDraftStore';
import { useConnections } from '../useConnections';
import { NO_ACTIVE_SOURCES, promptRefinementSelection, withConnectionModels } from '../../model/connections';
import { setActiveConnection } from '../../api/connections';
import type { LocalWorkspace } from './localWorkspace';
import { useLocalDesigns } from './useLocalDesigns';
import { Presence } from '../../parts/presence';
import { SettingsSkeleton } from '../settingsList';

const AUTHORITATIVE_REFRESH_DELAY_MS = 50;
/** So long a page that goes waits for its last drafts to be written. */
const KEEP_DRAFTS_MS = 3_000;

const unavailableSoftwareUpdateState: SoftwareUpdateState = {
  status: 'unavailable',
  currentVersion: '',
  availableVersion: null,
  lastCheckedAt: null,
  progress: null,
  errorMessage: null
};
const emptyBoardSnapshot: BoardSnapshot = {
  schemaVersion: TASK_STORE_SCHEMA_VERSION,
  repositories: [],
  boards: [],
  tasks: [],
  interactionRequests: []
};

/** What a finished review says in a notice; a stopped review was the person's own doing. */
function reviewFinishedNotice(task: BoardTaskSummary): { message: string; tone: NotificationTone } | undefined {
  const title = task.title.length > 60 ? `${task.title.slice(0, 59).trimEnd()}…` : task.title;
  switch (task.projection.agentReview.effectiveStatus) {
    case 'PASSED': return { message: `Review passed for ${title}`, tone: 'success' };
    case 'NEEDS_CHANGES': return { message: `Review of ${title} needs changes`, tone: 'info' };
    case 'INCONCLUSIVE': return { message: `Review of ${title} was inconclusive`, tone: 'info' };
    case 'FAILED': return { message: `Review of ${title} failed`, tone: 'error' };
    default: return undefined;
  }
}

/** Where the person is in the app: the view, the task open on its page, and the one Forward opens. */
export interface LocalPosition {
  view: AppView;
  openTask?: TaskRef & { tab?: DetailTab };
}

/**
 * What This computer's workspace asks of the app around it: the way to elsewhere, and where the
 * person is when it acts. It is the same object for the app's life, so the workspace renders only
 * when its own state changes; what shows from where the person is, the app builds (`LocalParts`).
 */
export interface LocalNavigation {
  /** Where the person is now: read when acting, never to render. */
  now(): LocalPosition;
  /** The app's root, which takes the focus when a dialog closes and what opened it has gone. */
  root: RefObject<HTMLElement | null>;
  /** Opens a task of This computer's on its page; Back returns the focus to `trigger`. */
  showTask(taskId: string, options?: { trigger?: HTMLElement; tab?: DetailTab }): void;
  /** Shows the task New task made; the next draft starts afresh unless the task used its own text. */
  showCreated(taskId: string, options: { clearDraft: boolean; tab?: DetailTab }): void;
  /** A task of This computer's is gone: its page closes. */
  forgetTask(taskId: string): void;
  showView(view: AppView): void;
  /** Opens a page of Settings. */
  showSettings(section: 'repositories' | 'agents' | 'bots'): void;
  /** Opens Find. */
  find(): void;
  /** Back to the lists with no task open, New task closed and no place to go back to. */
  reset(): void;
}

/** What This computer's workspace puts in the app's frame, each part against its own host. */
export interface LocalParts {
  /** Its board's tasks, as last read. */
  tasks: readonly BoardTaskSummary[];
  /** Its first read has not answered. */
  loading: boolean;
  refresh(): Promise<void>;
  /** What stands for its parts while its engine is not ready, for whichever of them shows. */
  engine?: EngineView;
  /** Why it cannot create a task now, said on New task while nothing else can take one. */
  newTaskWait?: string;
  error?: string;
  /** Its repositories, which a saved view may name. */
  repositoryOptions: RepositoryOption[];
  /** Its pages in the rail, and its software update beside Settings. */
  rail: { showDesigns(): void };
  railNotice: ReactNode;
  /** The page of one of its own views but Designs, which the app's own page shows. */
  page(view: Exclude<LocalView, 'designs'>, slot?: HTMLElement | null): ReactNode;
  /** The chat and the Design that its own pages have open, and the way back to one of them (`Place`), while it is still there. */
  open?: { chat: ChatsPlace; designId?: string; has(place: Place): boolean; show(place: Place): void };
  /** What Find looks through beside its host, and where a thing that it found opens; absent until its workspace has loaded. */
  find?: { repositories: readonly Repository[]; open(found: FoundThing): void };
  /** Its bots, where it has them: what waits for the person at them, which of their tasks ask nothing by themselves, and what waits for another task. */
  bots?: LocalBots;
  /** Writes the drafts that still wait for a pause, as the page goes: whether its host has them all. */
  keepDrafts?(): Promise<boolean>;
  /** Begins a new chat, or goes to the main bot and its field. */
  chats: { begin(): void; bot(): void; beginBot(): void };
  /** Its Designs, once its workspace has loaded, which the Designs page lists beside runners'. */
  designs?: LocalDesigns;
  /** Its part of the lists and Settings, once its workspace has loaded. */
  column?: Omit<LocalColumnProps, 'teamSignedIn' | 'bots'>;
  /** New task's part, while This computer has somewhere to create; it creates while its engine is ready. */
  newTask?: NewTaskLocalProps;
  overlays: ReactNode;
  /** One of its dialogs is open. */
  modalOpen: boolean;
  /** A repository is being added: the open task's page waits. */
  busy: boolean;
}

/**
 * This computer's workspace, mounted only where the platform has This computer: its board
 * snapshot, settings, runtimes and tools, software updates and first launch, repositories, its
 * own pages, and its engine's screen. It gives the app its parts and the context a task's page on
 * This computer reads; the rest of the app never calls This computer's host.
 */
export interface LocalWorkspaceProps {
  local: LocalPlatform;
  shell?: TaskManagerShellApi;
  canvas?: DesignCanvasApi;
  native: NativeAdapters;
  navigation: LocalNavigation;
  children(parts: LocalParts): ReactNode;
}

/** What the workspace gives the app each time it renders: its parts, and what a task's page on This computer reads. */
export interface LocalWorkspaceState {
  parts: LocalParts;
  workspace: LocalWorkspace;
}

/** How long the person pauses before This computer writes their draft. */
const LOCAL_DRAFT_DELAY_MS = 250;

/**
 * The workspace itself, in its own chunk (`LocalWorkspaceLoader`): it renders nothing of its own,
 * and gives the app what it holds through `publish` as it renders, so the app's frame stays where
 * it is while the chunk arrives.
 */

export function LocalWorkspaceRoot({ local, shell, canvas, native, navigation: nav, publish, takeDesignsRequest }: Omit<LocalWorkspaceProps, 'children'> & {
  publish(state: LocalWorkspaceState): void;
  /** Designs was asked for while this chunk loaded: it opens as the rail's Designs opens it. */
  takeDesignsRequest(): boolean;
}) {
  const { host, engine } = local;
  const { ops, native: hostNative } = host;
  // This computer's connections, read once for its pickers and New task; Settings checks them.
  const connectionStore = connectionsStore(host);
  // Connections, their models and each provider's active source: one reading, followed by `connection.updated`.
  const { connections, catalogs: connectionCatalogs, active: activeConnections = NO_ACTIVE_SOURCES } = useConnections(connectionStore);
  const notify = useNotify();
  const engineStatus = useEngineStatus(engine);
  const [snapshot, setSnapshot] = useState<BoardSnapshot>(emptyBoardSnapshot);
  const [isLoading, setIsLoading] = useState(true);
  // Whether its settings were ever read: until then setup's state is not known, whatever the defaults say.
  const [settingsRead, setSettingsRead] = useState(false);
  // While the engine starts, its reads wait for it and every surface stands as one still read (DESIGN.md 6.6).
  // A server can need longer, and says what it waits for.
  const engineScreen: Exclude<HostStatus, { state: 'ready' }> | undefined =
    engineStatus.state === 'ready' || (engineStatus.state === 'starting' && !engineStatus.server) ? undefined : engineStatus;
  const [error, setError] = useState<string | undefined>();
  // Each time This computer's host starts again, or after calls it never answered, it is read afresh.
  const [hostReads, setHostReads] = useState(0);
  const [isAddingRepository, setIsAddingRepository] = useState(false);
  /** A server's folders cannot be chosen here, so its path is typed. */
  const [folderAsked, setFolderAsked] = useState<FolderQuestion>();
  /** A folder without a history was chosen as a project. */
  const [gitAsked, setGitAsked] = useState<{ plan: FolderPlan; setUp(request: SetUpGitRequest): Promise<void> }>();
  const [repositoryDisconnect, setRepositoryDisconnect] = useState<{ repository: Repository; impact: RepositoryImpact }>();
  const [appSettings, setAppSettings] = useState<TaskManagerAppSettings>(DEFAULT_TASK_MANAGER_APP_SETTINGS);
  const [softwareUpdateState, setSoftwareUpdateState] = useState<SoftwareUpdateState>(unavailableSoftwareUpdateState);
  const [externalToolStatus, setExternalToolStatus] = useState<ExternalToolStatusReport>();
  const [runtimeCatalog, setRuntimeCatalog] = useState<AgentRuntimeCatalog>();
  const [runtimesReading, setRuntimesReading] = useState(true);
  const [previewsPageState, setPreviewsPageState] = useState<PreviewsPageState>({ query: '', filter: 'all' });
  const previewsScrollPosition = useRef(0);
  const saveAgentDraftText = useCallback((key: string, { text, references }: KeptWords) => ops.updateChat({ ...draftChat(key), draft: text, draftReferences: references ?? [] }), [ops]);
  const saveReviewDraft = useCallback((taskId: string, draft: TaskReviewDraft) => ops.saveTaskReviewDraft({ taskId, draft }), [ops]);
  // A draft is written once the person pauses, not on every keystroke; sending writes it first.
  const agentDrafts = useTaskDraftStore(saveAgentDraftText, { delayMs: LOCAL_DRAFT_DELAY_MS, waits: isConnectionLost });
  const reviewDrafts = useTaskDraftStore(saveReviewDraft, { delayMs: LOCAL_DRAFT_DELAY_MS, waits: isConnectionLost });
  const navRef = useRef(nav);
  navRef.current = nav;

  const designs = useLocalDesigns({ host, canvas, notify, showing: () => {
    const { view, openTask } = navRef.current.now();
    return !openTask && view === 'designs';
  } });
  const selectedDesignIdRef = designs.selectedDesignIdRef;
  // Chats deleted while the window is open: Back does not lead to them.
  const deletedRef = useRef(new Set<string>());

  /** A step the person took failed: said where they are, whatever the engine's state. */
  const reportActionError = useCallback((caught: unknown, fallback: string) => {
    const { message, action } = failureNotice(caught, fallback);
    setError(message);
    notify(message, 'error', action);
    return message;
  }, [notify]);
  /**
   * A read the workspace makes on its own failed. With no host to answer it, the engine's state
   * stands in for This computer's parts and says why; the next read tries again.
   */
  const reportReadError = useCallback((caught: unknown, fallback: string) => {
    if (!isHostOffline(caught)) reportActionError(caught, fallback);
  }, [reportActionError]);
  const taskDataCoordinatorRef = useRef<TaskDataReadCoordinator | undefined>(undefined);
  if (!taskDataCoordinatorRef.current) {
    taskDataCoordinatorRef.current = createTaskDataReadCoordinator({
      readBoard: () => ops.getBoardSnapshot(),
      applyBoard: (next) => setSnapshot(next),
      reportBoardError: (caught) => reportReadError(caught, 'The tasks could not be refreshed.')
    });
  }
  const taskDataCoordinator = taskDataCoordinatorRef.current;
  // The board reads its events schedule, which a step's own read joins.
  const boardReads = useRef<UpdateRefreshScheduler>(undefined);
  const refresh = useCallback(() => boardReads.current?.now() ?? taskDataCoordinator.refreshBoard(), [taskDataCoordinator]);
  const updateAppSettings = useCallback(
    // A setting applies on change and shows its own effect; only a failure is announced.
    async (patch: UpdateAppSettingsRequest) => {
      try {
        const nextSettings = await ops.updateAppSettings(patch);
        setAppSettings(nextSettings);
        if (patch.externalExecutables) {
          setExternalToolStatus(await ops.getExternalToolStatus());
        }
        return nextSettings;
      } catch (caught) {
        reportActionError(caught, 'Failed to update settings.');
        return undefined;
      }
    },
    [ops, reportActionError]
  );
  /** A step on the window's software update, which the installed desktop app has. */
  const softwareUpdate = useCallback(async (step: (window: TaskManagerShellApi) => Promise<SoftwareUpdateState | void>, failure: string) => {
    try {
      if (!shell) throw new Error('Software updates are available in the installed desktop app.');
      const next = await step(shell);
      if (next) setSoftwareUpdateState(next);
    } catch (caught) {
      reportActionError(caught, failure);
    }
  }, [reportActionError, shell]);
  const checkForSoftwareUpdates = useCallback(() => softwareUpdate((window) => window.checkForSoftwareUpdates(), 'Could not check for updates.'), [softwareUpdate]);
  const downloadSoftwareUpdate = useCallback(() => softwareUpdate((window) => window.downloadSoftwareUpdate(), 'Could not download the update.'), [softwareUpdate]);
  const installSoftwareUpdate = useCallback(() => softwareUpdate((window) => window.installSoftwareUpdate(), 'Could not install the update.'), [softwareUpdate]);
  // Recheck's reads: a failure goes back to the Recheck that asked.
  const refreshExternalToolStatus = useCallback(async () => {
    setExternalToolStatus(await ops.getExternalToolStatus());
  }, [ops]);
  const refreshAgentRuntimes = useCallback(async () => {
    setRuntimeCatalog(await ops.getAgentRuntimeCatalog());
  }, [ops]);
  const discoverAgentRuntimeModels = useCallback(async (runtimeId: string) => {
    const runtime = await ops.discoverAgentRuntimeModels(runtimeId);
    setRuntimeCatalog((current) => {
      if (!current) return current;
      const runtimeIndex = current.runtimes.findIndex((candidate) => candidate.preflight.runtime.id === runtimeId);
      if (runtimeIndex < 0) return current;
      const runtimes = [...current.runtimes];
      runtimes[runtimeIndex] = runtime;
      return { ...current, runtimes, models: runtimes.flatMap((candidate) => candidate.models), refreshedAt: runtime.refreshedAt };
    });
  }, [ops]);
  const testExternalTool = useCallback(async (input: Parameters<typeof ops.testExternalTool>[0]) => {
    const result = await ops.testExternalTool(input);
    await refreshExternalToolStatus();
    return result;
  }, [ops, refreshExternalToolStatus]);

  useEffect(() => {
    if (!shell) return;
    let canceled = false;
    const unsubscribe = shell.onSoftwareUpdateState((state) => {
      if (!canceled) setSoftwareUpdateState(state);
    });
    void shell.getSoftwareUpdateState()
      .then((state) => {
        if (!canceled) setSoftwareUpdateState(state);
      })
      .catch((caught: unknown) => {
        if (!canceled) reportReadError(caught, 'Could not read the update status.');
      });
    return () => {
      canceled = true;
      unsubscribe();
    };
  }, [reportReadError, shell]);

  const refreshDesignList = designs.refreshDesignList;
  useEffect(() => {
    let canceled = false;
    const failed = (caught: unknown) => {
      if (!canceled && !isHostOffline(caught)) setError(failureMessage(caught, 'The tasks could not be loaded.'));
    };
    // The lists need the board and the settings. The agents and the tools are asked of their own
    // programs, which takes longer, so nothing else waits for them.
    void Promise.all([ops.getAppSettings(), refresh()]).then(([settings]) => {
      if (canceled) return;
      setAppSettings(settings);
      setSettingsRead(true);
      // What failed against the host before is not this host's to report.
      if (hostReads > 0) setError(undefined);
    }).catch(failed).finally(() => { if (!canceled) setIsLoading(false); });
    void refreshDesignList();
    void ops.getAgentRuntimeCatalog().then((catalog) => {
      if (canceled) return;
      setRuntimeCatalog(catalog);
      setRuntimesReading(false);
    }, (caught: unknown) => {
      failed(caught);
      // With no host to answer, the next one is asked.
      if (!canceled && !isHostOffline(caught)) setRuntimesReading(false);
    });
    void ops.getExternalToolStatus().then((tools) => { if (!canceled) setExternalToolStatus(tools); }).catch(failed);
    return () => {
      canceled = true;
    };
  }, [hostReads, ops, refresh, refreshDesignList]);
  // Back from a restart, This computer's connections are read again with the rest of its state.
  useEffect(() => {
    if (hostReads > 0) void connectionStore.refresh();
  }, [hostReads, connectionStore]);

  useEffect(() => {
    const schedule = (delayMs: number, read: () => Promise<unknown>) => createUpdateRefreshScheduler({
      delayMs,
      refresh: async () => { await read(); },
      setTimer: (callback, ms) => window.setTimeout(callback, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number)
    });
    const boardRefresh = schedule(AUTHORITATIVE_REFRESH_DELAY_MS, taskDataCoordinator.refreshBoard);
    boardReads.current = boardRefresh;
    const runtimeCatalogRefresh = schedule(100, async () => setRuntimeCatalog(await ops.getAgentRuntimeCatalog()));
    const unsubscribe = host.onEvent((event) => {
      if (isHostReconnected(event)) setHostReads((count) => count + 1);
      if (event.type === 'task.deleted' && event.scope.kind === 'TASK') deletedRef.current.add(event.scope.taskId);
      // The open Design's own events are its workspace's (useLocalDesigns).
      const selectedDesignId = selectedDesignIdRef.current;
      if (event.scope.kind === 'DESIGN' || (event.scope.kind === 'TASK' && event.scope.taskId === selectedDesignId)) return;
      if (event.type === 'runtime.updated') runtimeCatalogRefresh.request();
      if (event.type === 'tool.updated') void refreshExternalToolStatus().catch(() => undefined);
      if (taskDataRefreshPlan(event, { open: false }).board) boardRefresh.request();
    });
    return () => {
      unsubscribe();
      boardRefresh.dispose();
      if (boardReads.current === boardRefresh) boardReads.current = undefined;
      runtimeCatalogRefresh.dispose();
    };
  }, [host, ops, selectedDesignIdRef, taskDataCoordinator]);

  const selectedRepositoryId = appSettings.selectedRepositoryId ?? '';
  const repositoryOptions = useMemo(
    () => buildRepositoryOptions({ repositories: snapshot.repositories, tasks: snapshot.tasks }),
    [snapshot.repositories, snapshot.tasks]
  );
  const activeRepositoryId = resolveSelectedRepositoryId(repositoryOptions, selectedRepositoryId);
  const repositorySetupState = resolveRepositorySetupState({
    loading: isLoading || !settingsRead,
    options: repositoryOptions,
    activeRepositoryId,
    firstLaunchSetupCompleted: appSettings.firstLaunchSetupCompleted
  });
  // New task lists the person's GitHub repositories and This computer's folders itself.
  const canCreateTask = repositorySetupState === 'complete';
  const taskCounts = useMemo(() => repositoryTaskCounts(snapshot.tasks), [snapshot.tasks]);

  useEffect(() => {
    if (activeRepositoryId && activeRepositoryId !== selectedRepositoryId) {
      void updateAppSettings({ selectedRepositoryId: activeRepositoryId });
    }
  }, [activeRepositoryId, selectedRepositoryId, updateAppSettings]);

  /** The tasks that a bot leads. It reads their reviews itself, and tells the person what is left for them. */
  const ledRef = useRef<ReadonlySet<string>>(new Set());
  // A review that finishes says so wherever the person is, but not where its result shows; the Inbox keeps what it asks of them.
  const reviewStatusesRef = useRef<Map<string, string> | undefined>(undefined);
  useEffect(() => {
    const previous = reviewStatusesRef.current;
    reviewStatusesRef.current = new Map(snapshot.tasks.map((task) => [task.id, task.projection.agentReview.status]));
    if (!previous) return;
    for (const task of snapshot.tasks) {
      if (previous.get(task.id) !== 'RUNNING' || ledRef.current.has(task.id)) continue;
      const { openTask } = navRef.current.now();
      if (openTask?.taskId === task.id && (openTask.tab === 'overview' || openTask.tab === 'review') && document.hasFocus()) continue;
      const notice = reviewFinishedNotice(task);
      if (notice) notify(notice.message, notice.tone);
    }
  }, [snapshot.tasks, notify]);

  // A task of This computer's that its board no longer lists closes: read
  // as each board arrives, against where the person is then, so a list read before a task opened
  // (one New task just made, an alternative a fork just started) never closes it.
  const hostId = host.facts.hostId;
  useEffect(() => {
    if (isLoading) return;
    const { openTask } = navRef.current.now();
    if (openTask?.hostId === hostId && !snapshot.tasks.some((listed) => listed.id === openTask.taskId)) navRef.current.forgetTask(openTask.taskId);
  }, [hostId, isLoading, snapshot.tasks]);

  const disabledRuntimeIds = useMemo(() => new Set(appSettings.disabledRuntimeIds), [appSettings.disabledRuntimeIds]);
  const enabledRuntimes = useMemo(
    () => runtimeCatalog?.runtimes.filter((runtime) => !disabledRuntimeIds.has(runtime.preflight.runtime.id)) ?? [],
    [disabledRuntimeIds, runtimeCatalog?.runtimes]
  );
  const enabledRuntimeIds = useMemo(() => new Set(enabledRuntimes.map((runtime) => runtime.preflight.runtime.id)), [enabledRuntimes]);
  const runtimeModels = runtimeCatalog?.models ?? [];
  const enabledRuntimeModels = useMemo(
    () => runtimeModels.filter((model) => enabledRuntimeIds.has(model.runtimeId)),
    [enabledRuntimeIds, runtimeModels]
  );
  const designRuntimeCatalog = useMemo(
    () => runtimeCatalog ? eligibleDesignRuntimeCatalog({ ...runtimeCatalog, runtimes: enabledRuntimes, models: enabledRuntimeModels }) : undefined,
    [enabledRuntimeModels, enabledRuntimes, runtimeCatalog]
  );
  const defaultDesignSettings = useMemo(
    () => designRuntimeCatalog
      ? resolveModelExecutionSettings(
          supportedDesignModels(designRuntimeCatalog.runtimes, designRuntimeCatalog.models),
          appSettings.defaultModel,
          appSettings.defaultReasoningEffort,
          designRuntimeCatalog.defaultRuntimeId,
          appSettings.defaultModelProvider
        )
      : undefined,
    [appSettings.defaultModel, appSettings.defaultModelProvider, appSettings.defaultReasoningEffort, designRuntimeCatalog]
  );
  // Refinement runs on the connection Settings names for it, and waits on that connection's own
  // readiness, not on its runtime's own login's.
  // Each provider's active source: what every turn that names no connection runs on.
  const refinementSelection = promptRefinementSelection(runtimeCatalog?.runtimes ?? [], appSettings, connections, activeConnections, connectionCatalogs);
  const promptRefinementRuntime = refinementSelection.runtime;
  const refineDisabledReason = refinementSelection.unavailableReason;
  // New task opens on Implementation's agent even while that agent is off, when it lists no models:
  // an agent that is off holds Create while it is chosen, and nothing falls back.
  const defaultTaskSettings = useMemo(
    // Until the agents answer, it is what Settings names.
    () => runtimesReading ? {
      runtimeId: appSettings.defaultRuntimeId, model: appSettings.defaultModel, modelProvider: appSettings.defaultModelProvider, reasoningEffort: appSettings.defaultReasoningEffort
    } : resolveModelExecutionSettings(
      runtimeModels,
      appSettings.defaultModel,
      appSettings.defaultReasoningEffort,
      appSettings.defaultRuntimeId,
      appSettings.defaultModelProvider
    ) ?? { runtimeId: appSettings.defaultRuntimeId },
    [appSettings.defaultModel, appSettings.defaultModelProvider, appSettings.defaultReasoningEffort, appSettings.defaultRuntimeId, runtimeModels, runtimesReading]
  );


  // New task opens on the repository used last (DESIGN.md: repositories live in Settings).
  const rememberRepository = (repositoryId: string) => {
    if (repositoryId && repositoryId !== activeRepositoryId) {
      void updateAppSettings({ selectedRepositoryId: repositoryId });
    }
  };
  // The bases of any repository on this computer, which a new Design asks for too.
  const listBases = useCallback(async (repositoryId: string) => (await ops.inspectDesignRepository({ repositoryId })).bases, [ops]);
  const createTask = async (input: CreateTaskRequest, { start, base }: { start: boolean; base?: WorktreeBaseOption }) => {
    try {
      const created = await ops.createTask(input);
      rememberRepository(input.repositoryId);
      // Its worktree is made at once on a base that the person chose, so the choice is kept without a first message. The
      // work never starts from another one.
      const prepared = !base || await ops.prepareWorktree({ taskId: created.id, intent: 'CREATE', ...(base.refName ? { baseRef: base.refName } : {}), expectedBaseSha: base.sha }).then(
        (result) => {
          if (result.outcome !== 'BASE_CHANGED') return true;
          notify(`${base.displayName} moved meanwhile. Choose the base in the task's menu.`, 'error');
          return false;
        },
        (caught: unknown) => { reportActionError(caught, 'The worktree could not be prepared.'); return false; }
      );
      // The task is made, whatever comes of its first message, which waits in its chat then.
      if (start && prepared) {
        await ops.sendChatMessage({
          taskId: created.id, id: crypto.randomUUID(), text: taskGoal(created), ...(created.initialAttachmentIds?.length ? { attachmentIds: created.initialAttachmentIds } : {})
        }).catch((caught: unknown) => reportActionError(caught, 'The work did not start.'));
      }
      await taskDataCoordinator.refreshBoard();
      // A task from an issue used its own text, so the New work draft stays.
      nav.showCreated(created.id, { clearDraft: !input.issue, ...(start ? { tab: 'agent' } : {}) });
    } catch (caught) {
      reportActionError(caught, 'Could not create task.');
      throw caught;
    }
  };
  const importTask = async (input: ImportTaskRequest) => {
    try {
      const imported = await ops.importTask(input);
      rememberRepository(input.repositoryId);
      await taskDataCoordinator.refreshBoard();
      nav.showCreated(imported.id, { clearDraft: true });
    } catch (caught) {
      reportActionError(caught, 'Could not import existing work.');
      throw caught;
    }
  };
  const openPullRequest = async (input: OpenPullRequestRequest) => {
    try {
      const opened = await ops.openPullRequest(input);
      rememberRepository(input.repositoryId);
      await taskDataCoordinator.refreshBoard();
      nav.showCreated(opened.id, { clearDraft: false });
    } catch (caught) {
      reportActionError(caught, `Could not open the ${remoteWorkNoun(input.pullRequest.repository.provider, 'PULL_REQUEST')}.`);
      throw caught;
    }
  };
  const refinementModel = () => selectModel(
    enabledRuntimeModels,
    appSettings.promptRefinementModel,
    promptRefinementRuntime?.preflight.runtime.id,
    appSettings.promptRefinementModelProvider
  );
  const refinePrompt = async (input: RefinePromptRequest) => {
    const model = refinementModel();
    // The composer owns feedback and ignores results after its request closes.
    return ops.refinePrompt({
      ...input,
      runtimeId: model?.runtimeId ?? promptRefinementRuntime?.preflight.runtime.id,
      model: model?.model,
      modelProvider: model?.modelProvider ?? appSettings.promptRefinementModelProvider
    });
  };
  const cancelPromptRefinement = async (requestId: string) => {
    const model = refinementModel();
    try {
      await ops.cancelPromptRefinement({ requestId, runtimeId: model?.runtimeId ?? promptRefinementRuntime?.preflight.runtime.id });
    } catch (caught) {
      // A failed stop still needs attention after the composer has closed.
      reportActionError(caught, 'Could not stop prompt refinement.');
      throw caught;
    }
  };
  // A repository Design's setup talks with the Preview agent as a task's Preview tab does.
  useEffect(() => { if (runtimeCatalog) keepModelNames(withConnectionModels(runtimeCatalog.models, connectionCatalogs)); }, [runtimeCatalog, connectionCatalogs]);
  const designAgents = useMemo(() => localChatAgents({ catalog: runtimeCatalog, connections, connectionCatalogs, activeConnections, discover: discoverAgentRuntimeModels, usual: defaultTaskSettings }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtimeCatalog, connections, connectionCatalogs, activeConnections, defaultTaskSettings]);
  const designPreviewChat = useDesignPreviewChat({ client: host, detail: designs.detail, words: agentDrafts, agents: designAgents, agentsReading: runtimesReading, refresh });
  // The Chats page keeps its place while the person looks elsewhere.
  const [chatsPlace, setChatsPlace] = useState<ChatsPlace>(() => (opensOnChats() ? { main: true } : {}));
  // The app opened on the bot. Where there is none, it goes to the person's tasks.
  const opening = useRef(Boolean(chatsPlace.main));
  const goInChats = useCallback((next: ChatsPlace) => {
    if (opening.current && !next.taskId) navRef.current.showView('board');
    opening.current = false;
    setChatsPlace(next);
  }, []);
  const chatsPlaceRef = useRef(chatsPlace);
  chatsPlaceRef.current = chatsPlace;
  useChatNotices({ client: host, enabled: appSettings.chatNotifications, watching: () => {
    const { view, openTask } = navRef.current.now();
    return openTask ? openTask.taskId : view === 'chats' ? chatsPlaceRef.current.taskId : undefined;
  }, onOpen: (taskId) => {
    setChatsPlace({ taskId });
    navRef.current.showView('chats');
  } });
  const designProposal = usePreviewProposal(host, designs.selectedDesignId);

  // A task's steps from the lists, where its card offers them; its page holds the rest (TaskPage).
  const transitionTask = async (taskId: string, toPhase: WorkflowPhase) => {
    setError(undefined);
    try {
      await ops.transitionTask({ taskId, toPhase });
      // A card's move shows on the board; an archived one leaves it (DESIGN.md 6.5), and Undo reopens it where it was.
      if (toPhase === 'ARCHIVED') notify('Task archived.', 'success', { label: 'Undo', onSelect: () => void reopenTask(taskId) });
      await refresh();
    } catch (caught) {
      reportActionError(caught, 'The task did not move.');
    }
  };
  const reopenTask = async (taskId: string) => {
    setError(undefined);
    try {
      await ops.reopenTask({ taskId });
      await refresh();
    } catch (caught) {
      reportActionError(caught, 'Could not reopen the task.');
    }
  };
  /** Several to the archive with one press, as the chat list does it, and back with another. */
  const archiveAll = async (taskIds: string[], working: number) => {
    setError(undefined);
    const { done, failure } = await forEach(taskIds, (taskId) => ops.transitionTask({ taskId, toPhase: 'ARCHIVED' }));
    await refresh();
    if (failure) reportActionError(failure.reason, 'A task was not archived.');
    sayArchived(notify, { One: 'Task', many: 'tasks' }, { gone: done.length, working, undo: () => void reopenAll(done) });
  };
  const reopenAll = async (taskIds: string[]) => {
    const { failure } = await forEach(taskIds, (taskId) => ops.reopenTask({ taskId }));
    await refresh();
    if (failure) reportActionError(failure.reason, 'Could not reopen a task.');
  };
  // Deleting a task from its card; its page deletes it as its own step.
  const boardDeletion = useTaskDeletion(ops, {
    onError: reportActionError,
    onDeleted: async (taskId) => {
      navRef.current.forgetTask(taskId);
      await refresh();
    }
  });
  // The Inbox row keeps the request for another try; the failure is said here.
  const respondToInteraction = async (interaction: InteractionRequestRecord, decision: AgentInteractionDecision) => {
    setError(undefined);
    try {
      await ops.respondToInteraction({ taskId: interaction.taskId, runId: interaction.runId, interactionRequestId: interaction.id, decision });
    } catch (caught) {
      reportActionError(caught, 'Could not answer the request.');
      throw caught;
    }
    await refresh();
  };

  const chromePlatform = shell?.windowChromePlatform;
  const revealLabel = chromePlatform === 'macos' ? 'Reveal in Finder'
    : chromePlatform === 'windows' ? 'Reveal in File Explorer'
      : 'Reveal in file manager';
  const revealRepository = useCallback(async (repositoryId: string) => {
    try {
      const result = await ops.executeOpenTargetAction({ target: { type: 'repository', repositoryId }, action: 'reveal' });
      if (!result.ok) notify(result.message ?? 'Could not reveal the project.', 'error');
    } catch (caught) {
      reportActionError(caught, 'Could not reveal the project.');
    }
  }, [notify, ops, reportActionError]);
  /** Adds a folder that the person chooses by hand. `shown`: the place where they chose it shows the project from then on, so no notice says it again. */
  const addFolder = useCallback(async (shown: boolean) => {
    setError(undefined);
    const take = async (folder: string) => {
      const repository = await ops.addRepository(folder);
      rememberChatProject(repository.id, host.facts);
      await refresh();
      if (!shown) notify(`Added ${repository.name}.`, 'success');
    };
    const add = async (folder: string) => {
      const plan = await ops.planFolder({ path: folder });
      if (plan.kind === 'REPOSITORY') return take(folder);
      // The person sees first what its first commit would hold.
      setGitAsked({ plan, setUp: async (request) => { await take(await ops.setUpGit(request)); } });
      return undefined;
    };
    if (host.facts.server) {
      const get: FolderQuestion['get'] = async (repository, { signal, onPercent }) => {
        const stop = host.onEvent(({ type, payload }) => {
          const arriving = type === 'repository.arriving' ? payload as RepositoryArriving : undefined;
          if (arriving?.repository === repository) onPercent(arriving.percent);
        });
        try {
          const added = await ops.getGitHubRepository({ repository }, { signal });
          await refresh();
          notify(`Added ${added.name}.`, 'success');
        } finally {
          stop();
        }
      };
      const place = await ops.readProjectPlace().catch(() => '~/code');
      return setFolderAsked({ title: `Add a project on ${host.facts.name}`, step: 'Add', busy: 'Adding…', take: add, get, place });
    }
    setIsAddingRepository(true);
    try {
      const selectedPath = await hostNative.chooseRepositoryFolder();
      if (selectedPath) await add(selectedPath);
    } catch (caught) {
      reportActionError(caught, 'Could not add the folder.');
    } finally {
      setIsAddingRepository(false);
    }
  }, [host.facts, hostNative, notify, ops, refresh, reportActionError]);
  const addRepository = useCallback(() => addFolder(false), [addFolder]);
  const addShownRepository = useCallback(() => addFolder(true), [addFolder]);
  const projects = useMemo<ProjectMaker>(() => ({
    place: () => ops.readProjectPlace(),
    // The picker shows this computer.
    ...(host.facts.server ? {} : { choose: () => hostNative.chooseRepositoryFolder() }),
    add: addShownRepository,
    create: async (path, taskId) => {
      const project = await ops.createProject({ path, ...(taskId ? { taskId } : {}) });
      // The next task and the next chat go there too, unless the person says otherwise.
      rememberChatProject(project.id, host.facts);
      void updateAppSettings({ selectedRepositoryId: project.id });
      await refresh();
      return project;
    }
  }), [addShownRepository, host.facts, hostNative, ops, refresh, updateAppSettings]);
  const refreshRepository = useCallback(async (repositoryId: string) => {
    setError(undefined);
    try {
      const repository = await ops.refreshRepository(repositoryId);
      await refresh();
      notify(`${repository.name} refreshed.`, 'success');
    } catch (caught) {
      reportActionError(caught, 'Could not refresh the project.');
    }
  }, [notify, ops, refresh, reportActionError]);
  const reconnectRepository = useCallback(async (repositoryId: string) => {
    setError(undefined);
    const reconnect = async (folder: string) => {
      const repository = await ops.reconnectRepository({ repositoryId, path: folder });
      await refresh();
      notify(`${repository.name} reconnected.`, 'success');
    };
    if (host.facts.server) return setFolderAsked({ title: `Reconnect a project on ${host.facts.name}`, step: 'Reconnect', busy: 'Reconnecting…', take: reconnect });
    try {
      const selectedPath = await hostNative.chooseRepositoryFolder();
      if (selectedPath) await reconnect(selectedPath);
    } catch (caught) {
      reportActionError(caught, 'Could not reconnect the project.');
    }
  }, [host.facts, hostNative, notify, ops, refresh, reportActionError]);
  const requestRepositoryDisconnect = useCallback(async (repositoryId: string) => {
    setError(undefined);
    try {
      const impact = await ops.getRepositoryImpact(repositoryId);
      const repository = snapshot.repositories.find((candidate) => candidate.id === repositoryId);
      if (!repository) throw new Error('Repository not found.');
      setRepositoryDisconnect({ repository, impact });
    } catch (caught) {
      reportActionError(caught, 'The project’s tasks could not be read.');
    }
  }, [ops, reportActionError, snapshot.repositories]);
  // The dialog says why a disconnection failed.
  const confirmRepositoryDisconnect = useCallback(async () => {
    if (!repositoryDisconnect || repositoryDisconnect.impact.blockingReason) return;
    await ops.disconnectRepository({ repositoryId: repositoryDisconnect.repository.id, confirmed: true });
    setRepositoryDisconnect(undefined);
    await refresh();
    notify(`${repositoryDisconnect.repository.name} disconnected.`, 'success');
  }, [notify, ops, refresh, repositoryDisconnect]);
  // Finish setup says why it could not finish.
  const finishFirstLaunchSetup = useCallback(async () => {
    const latestToolStatus = await ops.getExternalToolStatus();
    setExternalToolStatus(latestToolStatus);
    if (latestToolStatus.tools.git.status !== 'ok') throw new Error('Task Monki needs Git. Install it, then recheck.');
    setAppSettings(await ops.updateAppSettings({ firstLaunchSetupCompleted: true }));
    navRef.current.reset();
    // The bot stands there from now on. Where there is none, the person's tasks do.
    opening.current = true;
    setChatsPlace({ main: true });
    navRef.current.showView('chats');
    setError(undefined);
  }, [ops]);

  // Designs opens one way: at once while This computer's engine answers, or starts and answers
  // what waits for it, else as soon as it does, whether Designs was asked for while the engine
  // was down or while this workspace's code loaded.
  const engineAnswers = !engineScreen;
  const designsPending = useRef(false);
  const openDesigns = designs.openDesignWorkspace;
  const showDesigns = () => {
    nav.showView('designs');
    if (engineAnswers) void openDesigns();
    else designsPending.current = true;
  };
  useEffect(() => {
    if (takeDesignsRequest()) designsPending.current = true;
    if (!engineAnswers || !designsPending.current) return;
    designsPending.current = false;
    const { view, openTask } = navRef.current.now();
    if (view === 'designs' && !openTask) void openDesigns();
  }, [engineAnswers, openDesigns, takeDesignsRequest]);
  const modalOpen = Boolean(boardDeletion.open || repositoryDisconnect || folderAsked || gitAsked || designs.externalLinkRequest);
  const workspace: LocalWorkspace = {
    host,
    settings: appSettings,
    usualAgent: defaultTaskSettings,
    ...(runtimeCatalog ? { catalog: runtimeCatalog } : {}),
    agentsReading: runtimesReading,
    discoverModels: discoverAgentRuntimeModels,
    refreshCatalog: async () => setRuntimeCatalog(await ops.getAgentRuntimeCatalog()),
    agentDrafts,
    reviewDrafts,
    listed: (taskId) => {
      const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
      const repository = snapshot.repositories.find((candidate) => candidate.id === task?.repositoryId)?.name;
      return task && { task, ...(repository ? { repository } : {}) };
    },
    ...(connections ? { connections } : {}),
    ...(connectionCatalogs ? { connectionCatalogs } : {}),
    activeConnections
  };

  // This computer's Designs, which the Designs page lists beside runners'.
  const designsWorkspace: LocalDesigns['workspace'] = {
    onUpdateProject: (detail) => designs.applyDesignActionDetail(detail, false),
    repositories: snapshot.repositories,
    onInspectRepository: (repositoryId) => ops.inspectDesignRepository({ repositoryId }),
    agentProfiles: appSettings.agentProfiles,
    selectedDesignId: designs.selectedDesignId,
    project: designs.detail,
    ...(designPreviewChat ? { previewAgent: designPreviewChat } : {}),
    previewProposals: designs.selectedDesignId ? previewProposalActions({ ops, refresh }, designProposal) : undefined,
    draft: designs.draft,
    models: designRuntimeCatalog?.models ?? [],
    runtimes: designRuntimeCatalog?.runtimes ?? [],
    agentsReading: runtimesReading,
    defaultAgentSettings: defaultDesignSettings,
    loading: designs.loading,
    error: designs.error,
    desktopCanvasAvailable: Boolean(canvas),
    canvasOccluded: modalOpen,
    onCreateDesign: designs.createDesign,
    onSubmitRefinement: designs.submitDesignRefinement,
    onStageAttachmentBatch: ops.stageTaskAttachmentBatch,
    onDiscardAttachmentDraft: ops.discardTaskAttachmentDraft,
    onReadClipboardImage: hostNative.readClipboardImage,
    onReadDesignDraftAttachment: (designId, attachmentId) => ops.readDesignDraftAttachment({ designId, attachmentId }),
    onReadAttachment: (attachmentId) => ops.readTaskAttachment({ attachmentId }),
    onAddReferences: designs.addDesignReferences,
    onRemoveReference: designs.removeDesignReference,
    onImportReferenceAsset: designs.importDesignReferenceAsset,
    onStopTurn: designs.stopDesignTurn,
    onLoadEarlier: designs.loadEarlierDesignConversation,
    onSaveDraft: designs.saveDesignDraft,
    onDeleteDraft: designs.deleteDesignDraft,
    onDiscoverAgentRuntimeModels: discoverAgentRuntimeModels,
    onRespondToInteraction: designs.respondToDesignInteraction,
    onRefreshCanvas: designs.refreshDesignCanvas,
    onRestartCanvas: designs.restartDesignCanvas,
    onSelectRevision: designs.showDesignRevision,
    onOpenCanvas: async (taskId, generationId, routeId) => {
        const result = await ops.openDesignPreview({ taskId, generationId, routeId });
        if (!result.opened) native.openExternal?.(result.url);
      },
    onOpenDesignLocation: designs.openDesignLocation,
    onRestoreRevision: designs.restoreDesignRevision,
    onDuplicateDesign: designs.duplicateDesign,
    onReadTurnDiff: async (designId, runId) => (await ops.readTurnDiff({ taskId: designId, runId })).diff,
    onSeen: async (designId) => {
      await ops.updateChat({ taskId: designId, read: true });
      await designs.refreshDesignList();
    },
    onShowCanvas: designs.showDesignCanvas,
    onHideCanvas: designs.hideDesignCanvas,
    onPictureCanvas: designs.pictureDesignCanvas,
    onCoverCanvas: designs.coverDesignCanvas,
    onRetryLoad: designs.retryLoad
  };

  const previewsPage = (
    <PreviewsPage
      state={previewsPageState}
      onStateChange={setPreviewsPageState}
      scrollPosition={previewsScrollPosition}
      onOpen={(instance, trigger) => {
        if (instance.kind === 'design') {
          nav.showView('designs');
          void designs.refreshDesignList();
          void designs.loadDesign(instance.taskId, { select: true, showLoading: true });
        } else {
          nav.showTask(instance.taskId, { trigger, tab: instance.isCurrentWorktree ? 'preview' : 'overview' });
        }
      }}
    />
  );

  const engineCover = engineScreen ? engineView(engineScreen, {
    ...(engine ? { engine } : {}),
    ...(shell ? {
      update: {
        state: softwareUpdateState,
        check: () => void checkForSoftwareUpdates(),
        download: () => void downloadSoftwareUpdate(),
        install: () => void installSoftwareUpdate()
      }
    } : {})
  }) : undefined;
  const newTaskWait = canCreateTask && !engineScreen ? undefined : localNewTaskWait({
    ...(engineScreen ? { engine: engineScreen } : isLoading ? { engine: { state: 'starting' as const } } : {}),
    setup: repositorySetupState
  });
  const desk = useBotDesk(engineScreen ? undefined : host).value;
  ledRef.current = useMemo(() => ledTasks(desk?.bots ?? []), [desk]);
  const minute = useMinute();
  const mainBot = desk?.bots.find(({ main, state }) => main && state !== 'OFF');
  const bots = useMemo((): LocalBots | undefined => {
    if (!desk?.bots.length) return undefined;
    const waits = botWaits(desk, { project: (id) => snapshot.repositories.find((repository) => repository.id === id)?.name }, minute);
    return {
      bots: desk.bots, waits, quiet: quietTasks(desk, waits), after: waitsAfter(desk),
      open: (taskId) => { setChatsPlace({ taskId }); navRef.current.showView('chats'); },
      goAway: () => {
        if (!mainBot) return;
        setChatsPlace({ main: true });
        navRef.current.showView('chats');
        ops.askForAway({ botId: mainBot.id }).catch((caught: unknown) => reportActionError(caught, 'The card could not be made.'));
      }
    };
  }, [desk, minute, mainBot, ops, reportActionError, snapshot.repositories]);
  const beginBot = () => {
    setChatsPlace({ newBot: ASK });
    nav.showView('chats');
  };
  const parts: LocalParts = {
    tasks: snapshot.tasks,
    loading: isLoading,
    refresh,
    ...(engineCover ? { engine: engineCover } : {}),
    ...(newTaskWait ? { newTaskWait } : {}),
    ...(error ? { error } : {}),
    repositoryOptions,
    rail: { showDesigns },
    railNotice: <>
      <ProgramDownloadNotices store={downloadsStore(host)} runtimes={runtimeCatalog?.runtimes ?? []} />
      <SoftwareUpdateNotice state={softwareUpdateState} onDownload={() => void downloadSoftwareUpdate()} onInstall={() => void installSoftwareUpdate()} />
    </>,
    page: (view, slot) => (view === 'chats' ? (
      <ChatsPage client={host} repositories={isLoading ? undefined : snapshot.repositories} projects={projects} agents={designAgents} agentsReading={runtimesReading} defaultSettings={defaultTaskSettings} place={chatsPlace} onPlace={goInChats}
          onOpenTask={(taskId, tab) => nav.showTask(taskId, { tab: tab ?? 'agent' })} onFind={nav.find} slot={slot} fallbackFocus={nav.root} onProject={() => nav.showSettings('repositories')} onAgents={() => nav.showSettings('agents')} onBotSettings={() => nav.showSettings('bots')}
          onEffect={async (effect) => {
            if (effect.kind === 'changed') await refresh();
            else if (effect.kind === 'closed') setChatsPlace({});
          }} />
    ) : <HostContext.Provider value={host}>{previewsPage}</HostContext.Provider>),
    open: {
      chat: chatsPlace,
      ...(designs.selectedDesignId ? { designId: designs.selectedDesignId } : {}),
      has: ({ chat, designId }) => (chat?.taskId ? !deletedRef.current.has(chat.taskId) : !designId || designs.designs.some((design) => design.id === designId)),
      show: ({ chat, designId }) => {
        if (chat) setChatsPlace(chat);
        if (designId && designId !== designs.selectedDesignId) void designs.loadDesign(designId, { select: true, showLoading: true });
      }
    },
    ...(bots ? { bots } : {}),
    find: {
      repositories: snapshot.repositories,
      open: ({ kind, id, words, said, repositoryId }) => {
        if (kind === 'SAID' || kind === 'NOTE') {
          setChatsPlace(kind === 'SAID' ? { taskId: id, shows: { words: said! } } : { main: true, shows: { note: id } });
          nav.showView('chats');
        } else if (kind === 'FILE') {
          openProjectFile(host, repositoryId!, id).catch((caught: unknown) => reportActionError(caught, 'The file could not be opened.'));
        } else if (kind === 'DESIGN') {
          nav.showView('designs');
          void designs.loadDesign(id, { select: true, showLoading: true });
        } else if (kind === 'TASK' && nav.now().view !== 'chats') nav.showTask(id, words ? { tab: 'agent' } : {});
        else {
          setChatsPlace({ taskId: id });
          nav.showView('chats');
        }
      }
    },
    keepDrafts: async () => (await Promise.all([agentDrafts.flushAll(KEEP_DRAFTS_MS), reviewDrafts.flushAll(KEEP_DRAFTS_MS)])).every(Boolean),
    chats: {
      begin: () => {
        setChatsPlace({});
        nav.showView('chats');
      },
      bot: () => {
        setChatsPlace({ main: true });
        nav.showView('chats');
      },
      beginBot
    },
    designs: {
      workspace: designsWorkspace,
      host,
      list: {
        designs: designs.designs,
        read: designs.listed.done,
        ...(designs.listed.error ? { error: designs.listed.error } : {}),
        repositoryName: (id) => snapshot.repositories.find((repository) => repository.id === id)?.name,
        open: (designId) => void designs.loadDesign(designId, { select: true, showLoading: true }),
        find: nav.find,
        refresh: designs.refreshDesignList
      }
    },
    column: {
      host,
      repositories: snapshot.repositories,
      interactionRequests: snapshot.interactionRequests,
      // While its engine is not ready, its cards and Inbox rows are read, not acted on.
      ...(engineScreen ? {} : {
        onRespondToInteraction: respondToInteraction,
        onArchive: (taskId: string) => void transitionTask(taskId, 'ARCHIVED'),
        onArchiveAll: archiveAll,
        onRequestDelete: (taskId: string) => void boardDeletion.request(taskId),
        onRename: async (taskId: string, title: string) => {
          await ops.renameTask({ taskId, title }).catch((caught: unknown) => reportActionError(caught, 'Could not rename the task.'));
          await refresh();
        }
      }),
      repositorySetupState,
      setup: {
        externalToolStatus,
        onInstallGit: ops.installGit,
        repositories: snapshot.repositories,
        addingRepository: isAddingRepository,
        onAddRepository: addShownRepository,
        onFinishSetup: finishFirstLaunchSetup,
        onRefreshExternalTools: refreshExternalToolStatus,
        onRefreshAgentRuntimes: refreshAgentRuntimes
      },
      settings: {
        ...(engineCover ? { cover: engineCover.content } : isLoading ? { cover: <SettingsSkeleton /> } : {}),
        repositories: snapshot.repositories,
        taskCounts,
        appSettings,
        onSetAppSettings: updateAppSettings,
        onSaveAgentProfile: async (input) => {
          setAppSettings(await ops.saveAgentProfile(input));
        },
        onDeleteAgentProfile: async (profileId) => {
          setAppSettings(await ops.deleteAgentProfile(profileId));
        },
        onInstallGit: ops.installGit,
        softwareUpdateState,
        onCheckForSoftwareUpdates: checkForSoftwareUpdates,
        onDownloadSoftwareUpdate: downloadSoftwareUpdate,
        onInstallSoftwareUpdate: installSoftwareUpdate,
        externalToolStatus,
        agentRuntimesLoading: runtimesReading,
        onRefreshExternalTools: refreshExternalToolStatus,
        onRefreshAgentRuntimes: refreshAgentRuntimes,
        onDiscoverAgentRuntimeModels: discoverAgentRuntimeModels,
        onTestExternalTool: testExternalTool,
        models: runtimeModels,
        runtimes: runtimeCatalog?.runtimes ?? [],
        agents: designAgents,
        onNewBot: beginBot,
        addingRepository: isAddingRepository,
        onAddRepository: addRepository,
        revealLabel,
        onRefreshRepository: refreshRepository,
        onReconnectRepository: reconnectRepository,
        onDisconnectRepository: requestRepositoryDisconnect,
        onRevealRepository: revealRepository,
        ...(local.connectionKeys ? { connectionKeys: local.connectionKeys } : {}),
        // A source becomes its provider's active one; the store takes the host's answer.
        onChooseSource: (runtimeId: string, connectionId: string) => setActiveConnection(host, { runtimeId, connectionId })
      }
    },
    // New task keeps what the person chose across an engine restart; only creating waits for it.
    ...(canCreateTask ? {
      newTask: {
        projects,
        server: host.facts.server,
        onAddRepository: addRepository,
        addingRepository: isAddingRepository,
        agentProfiles: appSettings.agentProfiles,
        repositoryId: activeRepositoryId,
        repositories: snapshot.repositories,
        // Its picker groups models by connection, with each connection's own.
        models: connections ? withConnectionModels(runtimeModels, connectionCatalogs) : runtimeModels,
        runtimes: runtimeCatalog?.runtimes ?? [],
        agentsReading: runtimesReading,
        agentOff: (runtimeId: string) => agentOffReason(appSettings, runtimeCatalog?.runtimes ?? [], runtimeId),
        defaultAgentSettings: defaultTaskSettings,
        ...(connectionCatalogs ? { connectionCatalogs } : {}),
        activeConnections,
        refineDisabledReason,
        onListBases: listBases,
        ...(engineScreen ? {} : { onCreate: createTask, onImport: importTask, onOpenPullRequest: openPullRequest }),
        onPreviewImport: ops.previewImport,
        ...(host.facts.server ? {} : { onListRemoteWork: ops.listRemoteWork }),
        onListExistingWorktrees: ops.listExistingWorktrees,
        onOpenExistingTask: async (taskId) => { nav.showTask(taskId); },
        onRefinePrompt: refinePrompt,
        onCancelPromptRefinement: cancelPromptRefinement,
        onStageAttachmentBatch: ops.stageTaskAttachmentBatch,
        onDiscardAttachmentDraft: ops.discardTaskAttachmentDraft,
        onReadClipboardImage: hostNative.readClipboardImage,
        onDiscoverAgentRuntimeModels: discoverAgentRuntimeModels,
        ...(connections ? { connections } : {})
      } satisfies NewTaskLocalProps
    } : {}),
    overlays: (
      <>
        <Presence>{boardDeletion.dialog(nav.root)}</Presence>
        <Presence>{folderAsked ? <FolderDialog question={folderAsked} onClose={() => setFolderAsked(undefined)} /> : null}</Presence>
        <Presence>{gitAsked ? <SetUpGitDialog plan={gitAsked.plan} onClose={() => setGitAsked(undefined)} onSetUp={async (request) => { await gitAsked.setUp(request); setGitAsked(undefined); }} /> : null}</Presence>
        <Presence>{repositoryDisconnect ? (
          <RepositoryDisconnectModal
            repository={repositoryDisconnect.repository}
            impact={repositoryDisconnect.impact}
            onCancel={() => setRepositoryDisconnect(undefined)}
            onConfirm={confirmRepositoryDisconnect}
            fallbackReturnFocusRef={nav.root}
          />
        ) : null}</Presence>
        <Presence>{designs.externalLinkRequest ? (
          <DesignExternalLinkModal
            key={designs.externalLinkRequest.pendingId}
            destinationHost={designs.externalLinkRequest.destinationHost}
            onCancel={() => designs.dismissExternalLink(designs.externalLinkRequest!)}
            onConfirm={() => designs.approveExternalLink(designs.externalLinkRequest!)}
            fallbackReturnFocusRef={nav.root}
          />
        ) : null}</Presence>
      </>
    ),
    modalOpen,
    busy: isAddingRepository
  };
  useLayoutEffect(() => {
    publish({ parts, workspace });
  });
  return null;
}
