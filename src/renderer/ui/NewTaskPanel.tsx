import type { CustomAgentProfile } from '../../shared/agentProfiles';
import { AgentProfileSelect } from './AgentProfileSelect';
import { AccessMenu } from './AccessMenu';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject
} from 'react';
import { X } from 'lucide-react';
import { AgentMark } from './UiIcons';
import { SUBMIT_SHORTCUT, Tooltip } from './Tooltip';
import { StackedLabel } from './StackedLabel';
import { usePending } from './pending';
import type {
  AgentExecutionSettings,
  AgentModel,
  AgentRuntimeState,
  CreateTaskRequest,
  ExistingWorktree,
  ImportTaskRequest,
  ImportPreview,
  ListRemoteWorkRequest,
  OpenPullRequestRequest,
  PreviewImportRequest,
  RefinePromptRequest,
  RefinePromptResponse,
  RemoteRepositoryRef,
  RemoteWorkListing,
  RemoteWorkSummary,
  Repository
} from '../../shared/contracts';
import { remoteWorkLabel, remoteWorkNoun } from '../../shared/contracts';
import { gitHubFullName } from '../../shared/gitHostRepository';
import {
  type AttachmentDraftSnapshot,
  type ClipboardAttachmentImage,
  type DiscardTaskAttachmentDraftRequest,
  type StageTaskAttachmentBatchRequest
} from '../../shared/attachments';
import {
  presetNetworkAccess,
  settingsForExecutionPolicyPreset
} from '../model/agentPermissions';
import {
  creationRequiresUnchangedRetry,
  getOrCreateTaskCreationToken,
} from '../model/taskAttachmentComposer';
import {
  resolveReasoningEffort,
  selectModel
} from '../model/agentExecutionSettings';
import { runtimeReadinessView } from '../model/runtimeReadiness';
import { activeSource, connectionRuntimeState, nothingToRun, type ActiveConnections } from '../model/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import { useOpenConnections } from './useConnections';
import {
  defaultPlace, placeKey, repositoryRows, rowPlaces, THIS_COMPUTER_PLACE, type RepositoryRow
} from '../model/repositoryRows';
import { useDialogFocusBoundary } from './dialogFocus';
import { usePresenceProps } from './presence';
import { changeWithMotion, type ExpandMotion } from './expandMotion';
import { ExpandToggle, isExpandShortcut } from './ExpandToggle';
import { readNewTaskExpanded, readTaskPlace, writeNewTaskExpanded, writeTaskPlace } from '../model/newTaskLayout';
import {
  AgentModelSelector,
  type ModelDiscoveryStatus
} from './AgentModelSelector';
import { failureMessage } from './ErrorDetail';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { Bone } from './Skeleton';
import { useTaskAttachments } from './useTaskAttachments';
import { ImportWorkFields, branchTaskTitle } from './ImportWorkFields';
import { RemoteWorkFields } from './RemoteWorkFields';
import { folderWorkProvider } from '../model/remoteWork';
import type { HubAccount } from '../api/platform/platform';
import { unanswered } from '../api/hubHost';
import type { HubSession } from './team/useHubSession';
import { chatTitleFrom } from '../../shared/chat';
import { creationUnconfirmed, localBlock } from '../model/newTaskReasons';
import { runnerTaskCreation, type CreatedTask, type RunnerTaskCreation } from '../model/runnerTaskCreation';
import { runnerTaskBlock, type RunnerPlace } from '../model/runnerTask';
import { emptyRepositoriesNote, type EmptyStep } from '../model/teamRepositories';
import type { RemoteRefinePromptInput } from '../../shared/host/operations/remoteInputs';
import { TASK_DESCRIPTION_PLACEHOLDER, TaskPlaceField, TaskRepositoryField } from './team/RunnerTaskFields';
import { creatableTeams, useTeamRepositories } from './team/useTeamRepositories';
import { useRunnerHub } from './team/useRunnerHub';
import { useRunnerCatalog } from './team/useRunnerCatalog';
import { readRunnerConnectionsAgain, useRunnerConnections } from './team/hubRunnerConnections';
import { ActionError, BusyButton, useAction } from './useAction';
import { runnerPicker, type RunnerPicker } from '../model/runnerConnections';
import { firstTurnChoice } from '../model/teamDriving';
import { moveSegment } from './segmentedKeys';
import { useHubAccount } from './team/useHubAccount';

/** Where a new task starts: a description, an issue, a pull request, or a local checkout. */
type TaskSource = 'new' | 'issue' | 'pull' | 'checkout';

/**
 * The team's part of New task: its sign-in and hub, and where the app goes from here. A task in a
 * team's repository runs on This computer, local and private, or on one of the team's runners
 * through the hub, where the team sees it.
 */
export interface NewTaskRunner {
  /** The person's account with the team's hub. */
  hub: HubAccount;
  /** The app's session with the team's hub while signed in. */
  session?: HubSession;
  /** Shows Settings at `section`, else the team's first: Team to sign in, Account to link GitHub. */
  onGoToSettings(section?: `team:${string}`): void;
  /** Shows the task the hub just created on a runner. */
  onCreated(task: CreatedTask): Promise<void> | void;
  /**
   * The app's runner creations, held beside the draft: a creation that got no answer is still the
   * same command when New task opens again with the same text.
   */
  creation: RunnerTaskCreation;
}

/** The modal grows to its writing size and back on the drawer curve, its head held at its corner. */
const PANEL_MOTION: ExpandMotion = { duration: '--motion-slow', easing: '--ease-drawer', scale: true };

export interface NewTaskTextDraft {
  agentProfileId?: string;
  title: string;
  prompt: string;
}

const NO_REPOSITORIES: Repository[] = [];
const NO_ROWS: RepositoryRow[] = [];
const NO_MODELS: AgentModel[] = [];
const NO_RUNTIMES: AgentRuntimeState[] = [];
const NO_ACTIVE: ActiveConnections = {};
/** A runner that offers no model choice, or before its choices are read. */
const NO_PICKER: RunnerPicker = { models: NO_MODELS, runtimes: NO_RUNTIMES };
const NO_PRESETS: never[] = [];
const CONNECT = 'Connect an agent';

interface NewTaskPanelProps {
  agentProfiles?: readonly CustomAgentProfile[];
  /**
   * This computer's part: its repositories, agents and steps, given while it can create a task.
   * Without `onCreate`, New task offers the teams' runners alone. `repositoryId` is the
   * repository used last, by its record id or row key.
   */
  repositoryId?: string;
  repositories?: Repository[];
  models?: AgentModel[];
  runtimes?: AgentRuntimeState[];
  /** This computer's agents have not answered yet: only the choice of one, and what it holds, waits for them. */
  agentsReading?: boolean;
  defaultAgentSettings?: AgentExecutionSettings;
  /** This computer's connections, by which the picker groups models; once read. */
  connections?: readonly ConnectionSummary[];
  /** Each connection's models and own readiness. */
  connectionCatalogs?: readonly ConnectionCatalog[];
  /** Each provider's active source, which a new task runs on. */
  activeConnections?: ActiveConnections;
  refineDisabledReason?: string;
  /**
   * Why an agent is off (`roleReadiness`): one chosen, as Implementation's may be, stays chosen
   * and holds Create with that reason; nothing falls back, and choosing one that is on releases it.
   */
  agentOff?(runtimeId: string): string | undefined;
  /** `start`: its first turn begins at once. */
  onCreate?(input: CreateTaskRequest, options: { start: boolean }): Promise<void>;
  onImport?(input: ImportTaskRequest): Promise<void>;
  onListExistingWorktrees?(repositoryId: string): Promise<ExistingWorktree[]>;
  onPreviewImport?(input: PreviewImportRequest): Promise<ImportPreview>;
  onOpenExistingTask?(taskId: string): Promise<void>;
  onListRemoteWork?(input: ListRemoteWorkRequest): Promise<RemoteWorkListing>;
  onOpenPullRequest?(input: OpenPullRequestRequest): Promise<void>;
  onRefinePrompt?(
    input: Pick<
      RefinePromptRequest,
      | 'requestId'
      | 'repositoryId'
      | 'input'
      | 'title'
      | 'attachmentDraftId'
      | 'targetRuntimeId'
      | 'targetModel'
      | 'targetModelProvider'
    >
  ): Promise<RefinePromptResponse>;
  onCancelPromptRefinement?(requestId: string): Promise<void>;
  onStageAttachmentBatch?(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft?(input: DiscardTaskAttachmentDraftRequest): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onDiscoverAgentRuntimeModels?(runtimeId: string): Promise<void>;
  /** The teams' repositories and runners, where the app offers a team. */
  runner?: NewTaskRunner;
  /** Adds a folder the person chooses to This computer; a failure says so itself. */
  onAddRepository?(): Promise<void>;
  addingRepository?: boolean;
  initialTextDraft?: NewTaskTextDraft;
  onTextDraftChange?(draft: NewTaskTextDraft): void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  fallbackReturnFocusRef: RefObject<HTMLElement | null>;
  onClose(): void;
}

/** This computer's part of New task, given while it can create a task. */
export type NewTaskLocalProps = Pick<NewTaskPanelProps,
  | 'agentProfiles' | 'repositoryId' | 'repositories' | 'models' | 'runtimes' | 'agentsReading' | 'defaultAgentSettings' | 'connections' | 'connectionCatalogs' | 'activeConnections' | 'refineDisabledReason' | 'agentOff'
  | 'onCreate' | 'onImport' | 'onListExistingWorktrees' | 'onPreviewImport' | 'onOpenExistingTask' | 'onListRemoteWork'
  | 'onOpenPullRequest' | 'onRefinePrompt' | 'onCancelPromptRefinement' | 'onStageAttachmentBatch' | 'onDiscardAttachmentDraft'
  | 'onReadClipboardImage' | 'onDiscoverAgentRuntimeModels' | 'onAddRepository' | 'addingRepository'>;

export function NewTaskPanel({
  agentProfiles = [],
  repositoryId = '',
  repositories = NO_REPOSITORIES,
  models: localModels = NO_MODELS,
  runtimes: localRuntimes = NO_RUNTIMES,
  agentsReading: localAgentsReading = false,
  defaultAgentSettings: localDefaults,
  connections: localConnections,
  connectionCatalogs: localCatalogs,
  activeConnections: localActive = NO_ACTIVE,
  refineDisabledReason,
  agentOff,
  onCreate,
  onImport,
  onListExistingWorktrees,
  onPreviewImport,
  onOpenExistingTask,
  onListRemoteWork,
  onOpenPullRequest,
  onRefinePrompt,
  onCancelPromptRefinement,
  onStageAttachmentBatch,
  onDiscardAttachmentDraft,
  onReadClipboardImage,
  onDiscoverAgentRuntimeModels,
  runner,
  onAddRepository,
  addingRepository,
  initialTextDraft,
  onTextDraftChange,
  returnFocusRef,
  fallbackReturnFocusRef,
  onClose
}: NewTaskPanelProps) {
  const [agentProfileId, setAgentProfileId] = useState(initialTextDraft?.agentProfileId);
  const [title, setTitle] = useState(initialTextDraft?.title ?? '');
  const [prompt, setPrompt] = useState(initialTextDraft?.prompt ?? '');
  const [source, setSource] = useState<TaskSource>('new');
  // Whether This computer takes tasks here, decided as the panel opens: nothing the app learns
  // later moves a task to another place. Its part locks when it can no longer create.
  const [thisComputer] = useState(() => Boolean(onCreate));
  const localClosed = !onCreate;
  // The teams' part: what their runners honour, from the app's session with the team's hub.
  const runnerStatus = useHubAccount(runner?.hub)?.status;
  const hubSession = runnerStatus?.state === 'SIGNED_IN' ? runner?.session : undefined;
  const [ownCreation] = useState(() => runnerTaskCreation(unanswered));
  const runnerHub = useRunnerHub(hubSession, runner?.creation ?? ownCreation);
  // The repositories of the teams the person may create a task in.
  const creatingTeams = creatableTeams(hubSession?.member?.memberships);
  // Read once the hub said who the person is, so a team not yet known is not read as none.
  const teamLists = useTeamRepositories(hubSession?.member ? hubSession.client : undefined, creatingTeams);
  // This computer's folders, and the teams' repositories.
  const rows = useMemo(() => repositoryRows({
    ...(thisComputer ? { repositories } : {}),
    ...(teamLists.lists ? { teams: teamLists.lists } : {})
  }), [thisComputer, repositories, teamLists.lists]);
  // Each row's places: This computer, and its team's runners.
  const runners = runnerHub.runners;
  const placesOf = useCallback((row: RepositoryRow) => rowPlaces(row, { thisComputer, runners: runners ?? [] }), [thisComputer, runners]);
  // A row with nowhere to run is left out, but a team's, whose missing runner the form's reason names.
  const offeredRows = useMemo(() => rows.filter((row) => row.team || placesOf(row).length > 0), [rows, placesOf]);
  // The list is shown whole: the teams' lists and runners, once known.
  // Without This computer it waits for the sign-in too, which the form names when it is not done.
  const signedOut = runnerStatus && runnerStatus.state !== 'SIGNED_IN' ? runnerStatus : undefined;
  const teamsSettled = hubSession ? Boolean((teamLists.lists || teamLists.error) && (runners || runnerHub.error)) : thisComputer || Boolean(signedOut);
  // This computer's rows do not wait for the teams': a team's rows join the list when its session and
  // lists arrive, so an open picker is never disabled, and closed, under the person meanwhile.
  const rowsSettled = thisComputer || teamsSettled;
  const shownRows = rowsSettled ? offeredRows : NO_ROWS;
  // The repository: the one the person chose, else the one used last, else the first. One chosen
  // stays chosen when it is no longer listed (its team's session ended), and the form says why.
  const [chosenRow, setChosenRow] = useState<RepositoryRow>();
  const row = chosenRow ? shownRows.find((candidate) => candidate.key === chosenRow.key) ?? chosenRow
    : shownRows.find((candidate) => candidate.key === repositoryId || candidate.local?.repository?.id === repositoryId) ?? shownRows[0];
  const rowKey = row?.key;
  // Where it runs: the place remembered for the repository, else This computer, else its team's first
  // runner online, taken once as the repository is first shown; then whatever the person chose.
  // Nothing the hub says later moves it: a runner away, or no longer listed, holds Create instead.
  const [chosenPlaces, setChosenPlaces] = useState<Readonly<Record<string, string>>>({});
  const places = row ? placesOf(row) : [];
  const takenPlace = row ? chosenPlaces[row.key] : undefined;
  const firstPlace = row && takenPlace === undefined ? defaultPlace(places, readTaskPlace(row.key)) : undefined;
  // Taken while rendering, as soon as there is one to take.
  if (row && firstPlace !== undefined) setChosenPlaces((previous) => ({ ...previous, [row.key]: firstPlace }));
  const chosenPlace = takenPlace ?? firstPlace;
  const place = places.find((candidate) => placeKey(candidate) === chosenPlace);
  // On a runner: the place chosen is one; or a row This computer does not work, whose team's runner
  // is missing, or one chosen that is no longer listed; or the browser, which has no This computer.
  const localOffered = places.some((candidate) => candidate.kind === 'THIS_COMPUTER');
  const onRunner = place ? place.kind === 'RUNNER'
    : !(thisComputer && (!row || localOffered) && (chosenPlace === undefined || chosenPlace === THIS_COMPUTER_PLACE));
  const runnerClient = onRunner ? hubSession : undefined;
  const runnerRow = onRunner ? row?.team : undefined;
  const placeRunners = places.flatMap((candidate) => (candidate.kind === 'RUNNER' ? [candidate.runner] : []));
  const placeRunner = place?.kind === 'RUNNER' ? place.runner : undefined;
  const runnerPlace: RunnerPlace = { repositoryChosen: Boolean(runnerRow), runners: placeRunners, ...(placeRunner ? { runner: placeRunner } : {}) };
  // This computer's record of the repository, once it has one.
  const localRepository = onRunner ? undefined : row?.local?.repository;
  // A task on a runner needs the team's sign-in; without This computer, every task does.
  const runnerSignIn = !thisComputer || onRunner ? signedOut : undefined;
  // The picker offers what the host the task is created on offers: This computer's
  // catalog, or the runner's beside the person's own connections there, as a Runner task's page has it.
  const runnerHostId = onRunner ? placeRunner?.hostId : undefined;
  const runnerCatalogRead = useRunnerCatalog(runnerClient, runnerHostId);
  const { catalog: runnerCatalog, settled: runnerCatalogSettled } = runnerCatalogRead;
  const runnerOwn = useRunnerConnections(runnerClient, runnerHostId);
  const runnerTaskRuntime = runnerCatalog?.runtimes[0];
  const picker = useMemo<RunnerPicker>(() => (!onRunner ? {
    models: localModels, runtimes: localRuntimes,
    ...(localConnections ? { connections: localConnections, activeConnections: localActive } : {}),
    ...(localCatalogs ? { connectionCatalogs: localCatalogs } : {})
  } : runnerTaskRuntime ? runnerPicker(runnerCatalog!.runtimes, runnerOwn) : NO_PICKER),
  [onRunner, localModels, localRuntimes, localConnections, localActive, localCatalogs, runnerTaskRuntime, runnerCatalog, runnerOwn]);
  const { models, runtimes, connections, connectionCatalogs, activeConnections = NO_ACTIVE } = picker;
  // A runner whose models could not be read says why where its model would be, with Retry (DESIGN.md 5).
  // A task created meanwhile runs on the runner's default, chosen again on its page before its first turn.
  const runnerModelsFailed = onRunner && models.length === 0 ? runnerCatalogRead.error ?? runnerOwn?.error ?? runnerOwn?.catalogError : undefined;
  const connectionsRead = useAction();
  const modelsRetrying = runnerCatalogRead.retrying || Boolean(connectionsRead.running);
  const modelsRetryShown = usePending(modelsRetrying);
  const retryRunnerModels = () => {
    if (runnerCatalogRead.error) runnerCatalogRead.retry();
    if ((runnerOwn?.error || runnerOwn?.catalogError) && hubSession && runnerHostId) void connectionsRead.run(() => readRunnerConnectionsAgain(hubSession, runnerHostId));
  };
  const runnerModelsNote = runnerModelsFailed ? <ActionError error={new Error(runnerModelsFailed)}
    action={<BusyButton className="ghost-button button--sm" label="Retry" state={{ busy: modelsRetrying, pending: modelsRetryShown }} onClick={retryRunnerModels} />} /> : null;
  // A runner's picker opens on the model its operator marks default; the choice goes with the creation.
  const defaultAgentSettings = onRunner ? undefined : localDefaults;
  const agentsReading = !onRunner && localAgentsReading;
  // Opened before they answered, its buttons keep their places whatever the agents can do.
  const [agentsAwaited] = useState(localAgentsReading);
  // The agents open over New task, from the picker or the empty state: what is written here stays.
  const openConnections = useOpenConnections();
  const empty = rowsSettled && teamsSettled && shownRows.length === 0 && !teamLists.error && !runnerSignIn;
  // Why nothing is listed and its one step: on This computer, choosing a folder; else as the hub knows it.
  const emptyNote: { words: string; step?: EmptyStep } | undefined = !empty ? undefined : thisComputer
    ? { words: 'No repositories' }
    : emptyRepositoriesNote(teamLists.lists ?? [], (organizationId) =>
      hubSession?.member?.memberships.some((membership) => membership.organizationId === organizationId && membership.role !== 'member') ?? false);
  const emptySettings = emptyNote?.step && emptyNote.step.kind !== 'RETRY' ? emptyNote.step : undefined;
  const goesToSettings = Boolean(runnerSignIn || emptySettings);
  // Opened while the teams' lists were read, the form keeps its size and the place's field, whatever they then offer.
  const [placeHeld] = useState(() => Boolean(hubSession && !teamsSettled));
  // The form stands from the start, for the person to write in: only creating waits for the
  // repositories, and for what a chosen runner offers.
  // With nothing to create in, a form already open stays, and its foot says why.
  const fieldsShown = !runnerSignIn && (!empty || placeHeld);
  const placeRead = Boolean(fieldsShown && rowsSettled && shownRows.length > 0 && (!onRunner || (runnerClient && runnerCatalogSettled)));
  const runnerRead = onRunner && placeRead;
  // Why the runners, or the teams' repositories, could not be read; Retry reads what failed again.
  const runnerProblem = runnerHub.error ?? teamLists.error;
  const retryRunner = () => {
    if (runnerHub.error) runnerHub.retry();
    if (teamLists.error) teamLists.reload();
  };
  const importing = !onRunner && source === 'checkout';
  const remoteKind = source === 'issue' ? 'ISSUE' as const : source === 'pull' ? 'PULL_REQUEST' as const : undefined;
  // A runner lists, opens and refines through the hub, on the runner chosen for the task;
  // a runner that is away does none of them, and the form's reason says so.
  const runnerReachable = Boolean(runnerRead && placeRunner?.state === 'ONLINE');
  // The team's repository by its id and the `owner/name` its list shows, as the hub checks it.
  const runnerRepositoryName = runnerRow ? gitHubFullName(runnerRow.repository) : '';
  const listWork = onRunner ? (runnerReachable && placeRunner ? ({ repositoryId, kind, query }: ListRemoteWorkRequest) => runnerHub.listWork(placeRunner.hostId, {
    repositoryId, repositoryName: runnerRepositoryName, kind, ...(query !== undefined ? { query } : {})
  }) : undefined) : onListRemoteWork;
  const refineWith = onRunner ? (runnerReachable && placeRunner
    ? (input: Omit<RemoteRefinePromptInput, 'repositoryName'>) => runnerHub.refine(placeRunner.hostId, { ...input, repositoryName: runnerRepositoryName }) : undefined)
    : onRefinePrompt;
  const [remoteQuery, setRemoteQuery] = useState('');
  const [remoteRepository, setRemoteRepository] = useState<RemoteRepositoryRef>();
  const [remoteSelected, setRemoteSelected] = useState<RemoteWorkSummary>();
  const [remoteRefresh, setRemoteRefresh] = useState(0);
  const [remoteListing, setRemoteListing] = useState<{ scope: string; query: string; data?: RemoteWorkListing; error?: string }>();
  // Text written for an issue or pull request stays apart from the New work draft; choosing another item clears it.
  const [remoteTitle, setRemoteTitle] = useState<string>();
  const [issuePrompt, setIssuePrompt] = useState('');
  const [checkoutPath, setCheckoutPath] = useState('');
  const [checkoutQuery, setCheckoutQuery] = useState('');
  const [checkoutRefresh, setCheckoutRefresh] = useState(0);
  const [comparison, setComparison] = useState<'local' | 'head' | 'commit'>('local');
  const [commitRef, setCommitRef] = useState('');
  const [importTitle, setImportTitle] = useState<string>();
  const [previewResult, setPreviewResult] = useState<{
    repositoryId: string;
    worktreePath: string;
    branchName: string;
    baseRef?: string;
    data?: ImportPreview;
    error?: string;
  }>();
  const [checkouts, setCheckouts] = useState<{
    repositoryId: string;
    items: ExistingWorktree[];
    error?: string;
  }>();
  const [runtimeId, setRuntimeId] = useState(
    defaultAgentSettings?.runtimeId ??
      runtimes.find((runtime) => runtime.preflight.readiness.canStart)?.preflight.runtime.id ??
      runtimes[0]?.preflight.runtime.id ??
      ''
  );
  const [modelId, setModelId] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [permissionPresetId, setPermissionPresetId] = useState('');
  const [networkAccess, setNetworkAccess] = useState(false);
  const permissionRuntimeRef = useRef('');
  const [error, setError] = useState<string | undefined>();
  const [isRefining, setIsRefining] = useState(false);
  const [modelDiscoveryStatus, setModelDiscoveryStatus] =
    useState<ModelDiscoveryStatus>('idle');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitPending = usePending(isSubmitting);
  const [creationOutcomeUnknown, setCreationOutcomeUnknown] = useState(false);
  // A Runner creation the hub did not confirm, and why: what to say follows the sign-in.
  const [runnerUnconfirmed, setRunnerUnconfirmed] = useState<string>();
  const [isClosing, setIsClosing] = useState(false);
  // A writing size for a long description; imported work has none, so it keeps the usual size.
  const [expandedPreference, setExpandedPreference] = useState(readNewTaskExpanded);
  // Runner's description is written as New work's is, so it takes the same writing size while
  // its form shows; a Runner with nothing to fill in has nothing to expand, but keeps the size the
  // person chose until they collapse it.
  const expandable = source === 'new' && repositories.length > 0 && fieldsShown;
  const expanded = expandedPreference && source === 'new';
  const panelRef = useRef<HTMLFormElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const startsRef = useRef(false);
  const createsOnlyRef = useRef(false);
  const submittingRef = useRef(false);
  const activeRefinementRef = useRef<
    { requestId: string; inputFingerprint: string; cancel(): Promise<void> } | undefined
  >(undefined);
  const taskCreationTokenRef = useRef<string | undefined>(undefined);
  const returnFocusAfterCloseRef = useRef(true);
  // Refinement remains a reversible proposal instead of overwriting user input.
  const [proposal, setProposal] = useState<{
    prompt: string;
    titleSuggestion: string;
    inputFingerprint: string;
  }>();
  const [refinementWarning, setRefinementWarning] = useState<{
    message: string;
    inputFingerprint: string;
  }>();
  const [restorable, setRestorable] = useState<string>();

  // Chosen before the frame that shows it, so its chip never draws one model and then another.
  useLayoutEffect(() => {
    if (agentsReading) return;
    const availableRuntimeIds = new Set(
      runtimes.map((runtime) => runtime.preflight.runtime.id)
    );
    const nextRuntimeId = availableRuntimeIds.has(runtimeId)
      ? runtimeId
      : defaultAgentSettings?.runtimeId && availableRuntimeIds.has(defaultAgentSettings.runtimeId)
        ? defaultAgentSettings.runtimeId
        : runtimes.find((runtime) => runtime.preflight.readiness.canStart)?.preflight.runtime.id ??
          runtimes[0]?.preflight.runtime.id ??
          '';
    if (nextRuntimeId !== runtimeId) {
      setRuntimeId(nextRuntimeId);
      return;
    }
    const scopedModels = models.filter((candidate) => candidate.runtimeId === nextRuntimeId);
    if (scopedModels.some((candidate) => candidate.id === modelId)) {
      return;
    }
    const defaultModel = selectModel(
      scopedModels,
      defaultAgentSettings?.model,
      nextRuntimeId,
      defaultAgentSettings?.modelProvider
    );
    if (defaultModel) {
      setModelId(defaultModel.id);
      setReasoningEffort(
        defaultAgentSettings?.reasoningEffort ?? defaultModel.defaultReasoningEffort ?? ''
      );
    } else {
      setModelId('');
      setReasoningEffort('');
    }
  }, [agentsReading, defaultAgentSettings, modelId, models, runtimeId, runtimes]);

  // The runtime as a turn on the chosen connection meets it: that connection's own readiness.
  // A new task names no connection: it runs on its runtime's active source.
  const chosenConnection = activeSource(connections, activeConnections, runtimeId);
  const runtimeState = runtimes.find(
    (runtime) => runtime.preflight.runtime.id === runtimeId
  );
  const selectedRuntime = runtimeState
    ? connectionRuntimeState(runtimeState, chosenConnection, connectionCatalogs?.find((catalog) => catalog.connectionId === chosenConnection?.id))
    : undefined;
  const selectedRuntimeReadiness = runtimeReadinessView(selectedRuntime);
  const modelCatalogFailed =
    selectedRuntime?.preflight.readiness.checks.modelCatalog === 'FAILED';
  const executionPolicy = selectedRuntime?.preflight.capabilities.executionPolicy;
  // A runner's operator sets its tasks' access: New task offers it only for This computer.
  const permissionPresets = onRunner ? NO_PRESETS : executionPolicy?.presets ?? NO_PRESETS;
  const permissionPreset =
    permissionPresets.find((preset) => preset.id === permissionPresetId) ??
    permissionPresets.find(
      (preset) => preset.id === executionPolicy?.defaultPresetId
    ) ??
    permissionPresets[0];

  useLayoutEffect(() => {
    const defaultPresetId =
      executionPolicy?.defaultPresetId ?? permissionPresets[0]?.id ?? '';
    if (
      permissionRuntimeRef.current !== runtimeId ||
      !permissionPresets.some((preset) => preset.id === permissionPresetId)
    ) {
      permissionRuntimeRef.current = runtimeId;
      setPermissionPresetId(defaultPresetId);
      setNetworkAccess(false);
    }
  }, [executionPolicy?.defaultPresetId, permissionPresetId, permissionPresets, runtimeId]);

  // One not read yet refuses none.
  const runtimeSupportsAttachments = agentsReading || Boolean(
    selectedRuntime &&
      selectedRuntime.preflight.capabilities.attachmentDelivery.maturity !== 'unsupported'
  );
  const effectiveAttachmentsEnabled = !onRunner && (source === 'new' || source === 'issue') && runtimeSupportsAttachments
    && Boolean(onStageAttachmentBatch);
  const runtimeModels = models.filter((candidate) => candidate.runtimeId === runtimeId);
  const selectedModel = runtimeModels.find((candidate) => candidate.id === modelId);
  const effectiveReasoningEffort =
    resolveReasoningEffort(selectedModel, reasoningEffort) ?? '';
  // A checkout is imported from a folder This computer works.
  const selectedRepositoryId = localRepository?.id ?? '';
  const checkoutOptions = checkouts?.repositoryId === selectedRepositoryId ? checkouts : undefined;
  const selectedCheckout = checkoutOptions?.items.find((item) => item.worktreePath === checkoutPath);
  const effectiveImportTitle = importTitle ?? branchTaskTitle(selectedCheckout?.branchName);
  const requestedBaseRef = comparison === 'head' ? 'HEAD' : comparison === 'commit' ? commitRef.trim() : undefined;
  const currentPreview = importing && previewResult?.repositoryId === selectedRepositoryId &&
    previewResult.worktreePath === selectedCheckout?.worktreePath && previewResult.branchName === selectedCheckout?.branchName && previewResult.baseRef === requestedBaseRef
      ? previewResult : undefined;
  const importDisabledReason = !selectedCheckout ? 'Select a checkout.'
    : selectedCheckout.unavailableReason
    ?? (selectedCheckout.existingTaskId ? undefined
      : comparison === 'commit' && !commitRef.trim() ? 'Enter a branch or commit.'
      : currentPreview?.error ?? currentPreview?.data?.unavailableReason
      ?? (!currentPreview?.data ? 'Checking changes…' : !effectiveImportTitle.trim() ? 'Enter a title.' : undefined));
  useEffect(() => {
    if (!importing || !selectedCheckout?.branchName || selectedCheckout.unavailableReason ||
        selectedCheckout.existingTaskId || !onPreviewImport || (comparison === 'commit' && !requestedBaseRef)) return;
    let canceled = false;
    const request = { repositoryId: selectedRepositoryId, worktreePath: selectedCheckout.worktreePath,
      branchName: selectedCheckout.branchName, baseRef: requestedBaseRef };
    const timer = window.setTimeout(() => {
      void onPreviewImport(request).then(
        (data) => { if (!canceled) setPreviewResult({ ...request, data }); },
        (caught: unknown) => { if (!canceled) setPreviewResult({ ...request,
          error: failureMessage(caught, 'Could not inspect this checkout.') }); }
      );
    }, comparison === 'commit' ? 250 : 0);
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [importing, selectedRepositoryId, selectedCheckout, comparison, requestedBaseRef, onPreviewImport]);
  useEffect(() => {
    if (!importing || !selectedRepositoryId || !onListExistingWorktrees) return;
    let canceled = false;
    void onListExistingWorktrees(selectedRepositoryId).then(
      (items) => {
        if (!canceled) {
          setCheckouts({ repositoryId: selectedRepositoryId, items });
          const available = items.filter((item) => !item.unavailableReason);
          if (available.length === 1) setCheckoutPath(available[0]!.worktreePath);
        }
      },
      (caught: unknown) => {
        if (!canceled) setCheckouts({
          repositoryId: selectedRepositoryId,
          items: [],
          error: failureMessage(caught, 'Could not list checkouts.')
        });
      }
    );
    return () => { canceled = true; };
  }, [importing, selectedRepositoryId, onListExistingWorktrees, checkoutRefresh]);
  // The repository, place, kind and remote a listing is for, here or on a runner; the query narrows it.
  // A row's key names it in both places: a team's repository by its id, This computer's record by its row.
  const workRepositoryId = onRunner ? runnerRow?.repository.id ?? '' : row && localOffered ? row.key : '';
  const remoteScope = remoteKind && workRepositoryId
    ? JSON.stringify([chosenPlace ?? '', workRepositoryId, remoteKind, remoteRepository ?? null]) : undefined;
  const remoteSearch = remoteQuery.trim();
  const currentRemoteListing = remoteListing?.scope === remoteScope && remoteListing?.query === remoteSearch ? remoteListing : undefined;
  // While the next query loads, the last results for the same scope stay in place.
  const shownRemoteListing = currentRemoteListing ?? (remoteListing?.data && remoteListing.scope === remoteScope ? remoteListing : undefined);
  // A listing is for what it lists, on the runner that lists it while it is reachable: the hub's
  // session, rebuilt on every directory change, lists nothing again.
  const canListWork = Boolean(listWork);
  const listingHostId = onRunner ? placeRunner?.hostId : undefined;
  const readListing = useEffectEvent((request: ListRemoteWorkRequest) => listWork!(request));
  useEffect(() => {
    if (!remoteKind || !workRepositoryId || !canListWork || !remoteScope) return;
    let canceled = false;
    // A runner lists its repository's GitHub repository alone, so it takes no other remote.
    const request: ListRemoteWorkRequest = {
      repositoryId: workRepositoryId, kind: remoteKind,
      ...(remoteRepository && !onRunner ? { remote: remoteRepository } : {}),
      ...(remoteSearch ? { query: remoteSearch } : {})
    };
    // Typing searches the platform; a short pause keeps one request per word.
    const timer = window.setTimeout(() => {
      void readListing(request).then(
        (data) => {
          if (canceled) return;
          setRemoteListing({ scope: remoteScope, query: remoteSearch, data });
          // A pasted link or number names one item: choose it.
          if (data.exact && data.items.length === 1) chooseRemote(data.items[0]);
        },
        (caught: unknown) => {
          if (!canceled) setRemoteListing({ scope: remoteScope, query: remoteSearch, error: failureMessage(caught, 'GitHub or GitLab did not answer.') });
        }
      );
    }, remoteSearch ? 300 : 0);
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [remoteKind, workRepositoryId, remoteRepository, remoteSearch, remoteScope, canListWork, listingHostId, onRunner, remoteRefresh]);
  const folderProvider = folderWorkProvider(localRepository);
  const remoteProvider = shownRemoteListing?.data?.remote?.provider ?? (onRunner ? undefined : folderProvider) ?? 'GITHUB';
  const effectiveRemoteTitle = remoteTitle ?? remoteSelected?.title ?? '';
  // A runner that is away lists nothing: the list says so in place of waiting for it.
  const listingHeld = onRunner && remoteKind && placeRunner?.state === 'OFFLINE' ? runnerTaskBlock(runnerPlace, '', '') : undefined;
  // A list that could not be read says why in place; the footer adds nothing to it.
  const remoteFooterQuiet = !remoteSelected && Boolean(listingHeld ?? currentRemoteListing?.error ?? currentRemoteListing?.data?.unavailable);
  const remoteDisabledReason = !remoteKind ? undefined
    : !remoteSelected ? `Choose ${remoteKind === 'ISSUE' ? 'an issue' : `a ${remoteWorkNoun(remoteProvider, remoteKind)}`}.`
    : remoteSelected.existingTaskId ? undefined
    : !effectiveRemoteTitle.trim() ? 'Enter a title.' : undefined;
  const composerLocked =
    localClosed || isSubmitting || isRefining || creationOutcomeUnknown;
  // What the person may not change now, wherever the task goes.
  const locked = onRunner ? isSubmitting || isRefining || creationOutcomeUnknown : composerLocked;
  // The submit's label and its busy label in one cell, so its width holds (DESIGN.md 6.3); busy once the wait lasts.
  const newTitle = title.trim() || chatTitleFrom(prompt);
  // New work and an issue on This computer can begin at once, where the agent runs.
  const startsHere = !onRunner && (source === 'new' || source === 'issue') && !creationOutcomeUnknown;
  const submitLabels: [string, string] = importing ? ['Import', 'Importing…']
    : source === 'pull' && !(onRunner && creationOutcomeUnknown) ? ['Open', 'Opening…']
      : startsHere ? ['Start work', 'Starting…'] : [creationOutcomeUnknown ? 'Retry creation' : 'Create task', 'Creating…'];
  const lastLabels = [...submitLabels, ...(agentsAwaited && startsHere && openConnections ? [CONNECT] : [])];
  const submitLabel = <StackedLabel shown={submitPending ? submitLabels[1] : submitLabels[0]} labels={lastLabels} centred />;
  const chooseRemote = (item: RemoteWorkSummary | undefined) => {
    setRemoteSelected(item);
    setRemoteTitle(undefined);
    setError(undefined);
  };

  const updateTitle = (value: string) => {
    setTitle(value);
    onTextDraftChange?.({ agentProfileId, title: value, prompt });
  };

  const updatePrompt = (value: string) => {
    setPrompt(value);
    onTextDraftChange?.({ agentProfileId, title, prompt: value });
  };
  // Files are staged on this computer; New task on a runner alone (the browser's) takes none.
  const attachments = useTaskAttachments({
    blocked: composerLocked,
    model: selectedModel,
    onReadClipboardImage,
    ...(onStageAttachmentBatch && onDiscardAttachmentDraft ? {
      enabled: effectiveAttachmentsEnabled,
      onStageBatch: onStageAttachmentBatch,
      onDiscard: (draftId: string) => onDiscardAttachmentDraft({ draftId })
    } : { enabled: false as const })
  });
  const {
    activeItems: activeAttachmentItems,
    busy: attachmentsBusy,
    hasErrors: attachmentsHaveErrors,
    isReadingClipboardImage,
    overflowError: attachmentOverflowError,
    modelError: attachmentModelError,
    closedRef: panelClosedRef,
    paste: pasteAttachments,
    dragEnter: enterAttachmentDrag,
    dragOver: continueAttachmentDrag,
    dragLeave: leaveAttachmentDrag,
    drop: dropAttachments,
    close: closeAttachments
  } = attachments;
  const effectiveNetworkAccess = presetNetworkAccess(permissionPreset, networkAccess);
  const selectedModelRejectsImages = Boolean(attachmentModelError);
  const selectedRuntimeRejectsAttachments =
    activeAttachmentItems.length > 0 && !effectiveAttachmentsEnabled;
  const canDeferModelSelection = Boolean(
    selectedRuntime &&
      !selectedRuntime.preflight.readiness.canStart &&
      activeAttachmentItems.length === 0
  );

  // Why Create task waits, beside the actions. A runners read that failed says so in place.
  // Attachments stay on This computer: a runner takes only a title and a description. A creation with
  // no answer goes again as it went, whatever the runners list now.
  const runnerReason = runnerProblem ? undefined
    : !runnerHub.connected || !runnerHub.runners || !teamLists.lists ? 'Connecting…'
      : creationOutcomeUnknown ? undefined
        : activeAttachmentItems.length > 0 ? 'Remove the files first'
          : isRefining ? 'Refining'
            : !remoteKind ? runnerTaskBlock(runnerPlace, title, prompt)
              : remoteSelected?.existingTaskId ? undefined
                // A runner away, or no item chosen yet, comes before what is written beside one.
                : (!placeRunner || placeRunner.state === 'OFFLINE' ? runnerTaskBlock(runnerPlace, '', '') : remoteDisabledReason)
                  ?? runnerTaskBlock(runnerPlace, effectiveRemoteTitle, issuePrompt, { promptOptional: true });
  // This computer's own reasons, the text's in the words Runner uses for the same draft.
  // Nothing on This computer can run it: no connection, no system login and no other agent that is
  // on. The agent chosen, when it is off, holds Create with that reason.
  const noConnection = !onRunner && !agentsReading && (source === 'new' || source === 'issue')
    && nothingToRun(connections, runtimes.filter((runtime) => !agentOff?.(runtime.preflight.runtime.id)), connectionCatalogs, activeConnections);
  const agentHeld = onRunner ? undefined : agentOff?.(runtimeId);
  const macReason = onRunner || isSubmitting || creationOutcomeUnknown || noConnection ? undefined
    : source === 'new' || (source === 'issue' && !remoteDisabledReason && !remoteSelected?.existingTaskId) ? agentHeld ?? localBlock(
      source === 'new' ? { prompt } : undefined, {
        repositoryChosen: localOffered,
        refining: isRefining,
        models: agentsReading ? 'loading' : modelDiscoveryStatus !== 'idle' ? modelDiscoveryStatus : modelCatalogFailed ? 'failed' : 'idle',
        agentChosen: Boolean(runtimeId),
        modelSettled: Boolean(selectedModel) || canDeferModelSelection,
        attachments: attachmentsBusy ? 'busy' : attachmentsHaveErrors ? 'failed'
          : selectedRuntimeRejectsAttachments || selectedModelRejectsImages ? 'refused' : 'idle'
      }) : undefined;
  // A Runner creation with no answer, opened again: where it would be.
  const earlierRunnerCreation = onRunner && runnerClient && !creationOutcomeUnknown ? runner?.creation.pending() : undefined;

  const closePanel = useCallback(() => {
    if (panelClosedRef.current || submittingRef.current) return;
    setIsClosing(true);
    const activeRefinement = activeRefinementRef.current;
    activeRefinementRef.current = undefined;
    if (activeRefinement) {
      setIsRefining(false);
      void activeRefinement.cancel()
        .catch(() => undefined)
        .finally(() => {
          closeAttachments();
          onClose();
        });
      return;
    }
    closeAttachments();
    onClose();
  }, [closeAttachments, onClose, panelClosedRef]);

  const changeExpanded = (next: boolean, animate: boolean) => changeWithMotion(animate ? panelRef.current : undefined, () => {
    setExpandedPreference(next);
    writeNewTaskExpanded(next);
  }, PANEL_MOTION);

  // Creating a task is a short, focused form: a modal keeps focus inside it.
  // Escape gives back the writing size before it closes the modal.
  // The fields come once the repositories are known: opened before that, the dialog gave its first
  // control the focus, and the title takes it as the fields appear, unless the person is already
  // writing in a field.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (fieldsShown && !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) titleInputRef.current?.focus();
  }, [fieldsShown]);
  const presence = usePresenceProps();
  useDialogFocusBoundary({
    dialogRef: panelRef,
    initialFocusRef: titleInputRef,
    fallbackReturnFocusRef,
    busy: isSubmitting,
    onClose: expanded ? () => changeExpanded(false, false) : closePanel,
    returnFocus: returnFocusRef?.current,
    shouldReturnFocus: () => returnFocusAfterCloseRef.current
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // Create task alone leaves the start for later; every other way to send the form starts the work.
    startsRef.current = startsHere && !createsOnlyRef.current;
    if (submittingRef.current) {
      return;
    }
    setError(undefined);
    if (onRunner) {
      await createOnRunner();
      return;
    }
    if (!row || !localOffered) {
      setError('Select a repository before creating a task.');
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);
    let creationNeedsUnchangedRetry = false;
    let created = false;
    try {
      if (remoteKind && remoteSelected?.existingTaskId && onOpenExistingTask) {
        await onOpenExistingTask(remoteSelected.existingTaskId);
        created = true;
        return;
      }
      if (!localRepository) throw new Error('Choose a repository.');
      const repositoryId = localRepository.id;
      // Work opened from a pull request or a checkout keeps the agent settings chosen here, over the defaults.
      const { connectionId: _named, ...defaults } = defaultAgentSettings ?? {};
      const chosenSettings: AgentExecutionSettings = {
        ...defaults,
        runtimeId: runtimeId || undefined,
        model: selectedModel?.model,
        modelProvider: selectedModel?.modelProvider,
        reasoningEffort: effectiveReasoningEffort || undefined,
        ...(permissionPreset ? settingsForExecutionPolicyPreset(permissionPreset, {
          networkAccess: effectiveNetworkAccess
        }) : {})
      };
      if (source === 'pull') {
        if (!remoteSelected || remoteDisabledReason || !onOpenPullRequest) throw new Error(remoteDisabledReason ?? 'Choose a pull request.');
        await onOpenPullRequest({
          repositoryId,
          pullRequest: remoteSelected.ref,
          title: effectiveRemoteTitle,
          runtimeId: runtimeId || undefined,
          agentSettings: chosenSettings
        });
        created = true;
        return;
      }
      if (importing) {
        if (!selectedCheckout || selectedCheckout.unavailableReason || !onImport) {
          throw new Error('Select an available checkout.');
        }
        if (selectedCheckout.existingTaskId && onOpenExistingTask) {
          await onOpenExistingTask(selectedCheckout.existingTaskId);
        } else {
          if (importDisabledReason || !currentPreview?.data) throw new Error(importDisabledReason ?? 'Choose what to compare with.');
          await onImport({
            repositoryId,
            worktreePath: selectedCheckout.worktreePath,
            branchName: selectedCheckout.branchName!,
            baseRef: currentPreview.data.baseRef,
            title: effectiveImportTitle,
            prompt: '',
            runtimeId: runtimeId || undefined,
            agentSettings: chosenSettings
          });
        }
        created = true;
        return;
      }
      const attachmentDraftId = await attachments.prepareForCreate();
      if (!permissionPreset) {
        throw new Error('This agent cannot start tasks here. Choose another.');
      }
      const permissionSettings = settingsForExecutionPolicyPreset(permissionPreset, {
        networkAccess: effectiveNetworkAccess
      });
      if (source === 'issue' && (!remoteSelected || remoteDisabledReason)) {
        throw new Error(remoteDisabledReason ?? 'Choose an issue.');
      }
      try {
        await onCreate?.({
          ...(source === 'issue' && remoteSelected
            ? { title: effectiveRemoteTitle, prompt: issuePrompt, issue: remoteSelected.ref }
            : { title: newTitle, prompt }),
          agentProfileId,
          repositoryId,
          creationToken: getOrCreateTaskCreationToken(taskCreationTokenRef),
          attachmentDraftId,
          agentSettings: {
            runtimeId: runtimeId || undefined,
            model: selectedModel?.model,
            modelProvider: selectedModel?.modelProvider,
            reasoningEffort: effectiveReasoningEffort || undefined,
            ...permissionSettings
          },
          runtimeId: runtimeId || undefined
        }, { start: startsRef.current });
        created = true;
        writeTaskPlace(row.key, THIS_COMPUTER_PLACE);
      } catch (caught) {
        creationNeedsUnchangedRetry = creationRequiresUnchangedRetry(caught);
        await attachments.markCreateFailed(creationNeedsUnchangedRetry);
        if (creationNeedsUnchangedRetry) {
          setCreationOutcomeUnknown(true);
        }
        throw caught;
      }
    } catch (caught) {
      const detail = failureMessage(caught, 'Could not create task.');
      setError(creationNeedsUnchangedRetry ? creationUnconfirmed({ retry: true, detail }) : detail);
    } finally {
      submittingRef.current = false;
      if (!panelClosedRef.current) {
        setIsSubmitting(false);
      }
      if (created) {
        returnFocusAfterCloseRef.current = false;
        closePanel();
      }
    }
  };

  /**
   * Creates the task through the hub, then shows it there: from a description, from an issue, or a
   * pull request opened as one. An item a task already holds opens that task.
   */
  const createOnRunner = async () => {
    if (!runner || (!(runnerRow && placeRunner) && !creationOutcomeUnknown) || runnerReason) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setRunnerUnconfirmed(undefined);
    let created = false;
    try {
      const repositoryId = runnerRow?.repository.id ?? '';
      const repositoryName = runnerRepositoryName;
      if (row && placeRunner) writeTaskPlace(row.key, placeRunner.hostId);
      const holder = remoteKind ? remoteSelected?.existingTaskId : undefined;
      // The model chosen here, which the runner resolves for its creator; none where it offers none.
      const choice = runnerTaskRuntime && selectedModel ? firstTurnChoice({
        runtimeId, model: selectedModel.model, ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {})
      }, runnerTaskRuntime.preflight.runtime.id) : undefined;
      const chosen = choice ? { choice } : {};
      // With no answer the task may exist: the creation goes again as it went, never rebuilt.
      const task = holder ? { hostId: placeRunner!.hostId, taskId: holder }
        : creationOutcomeUnknown ? await runnerHub.resend()
          : await runnerHub.create(placeRunner!.hostId, remoteKind && remoteSelected ? {
            title: effectiveRemoteTitle, prompt: remoteKind === 'ISSUE' ? issuePrompt : '', repositoryId, repositoryName,
            ...(remoteKind === 'ISSUE' ? { issue: remoteSelected.ref.number } : { pullRequest: remoteSelected.ref.number }), ...chosen
          } : { title: newTitle, prompt, repositoryId, repositoryName, ...chosen });
      created = true;
      await runner.onCreated(task);
    } catch (caught) {
      if (!created) {
        const lost = unanswered(caught);
        const detail = failureMessage(caught, 'The task was not created.');
        setCreationOutcomeUnknown(lost);
        if (lost) setRunnerUnconfirmed(detail);
        else setError(detail);
      }
    } finally {
      submittingRef.current = false;
      if (!panelClosedRef.current) setIsSubmitting(false);
      if (created) {
        returnFocusAfterCloseRef.current = false;
        closePanel();
      }
    }
  };

  const goToSettings = () => {
    returnFocusAfterCloseRef.current = false;
    closePanel();
    runner?.onGoToSettings(emptySettings?.kind === 'TEAM' ? `team:${emptySettings.organizationId}` : undefined);
  };
  // Another repository or place: what was chosen in the last one's lists is not the next one's.
  const forgetChoices = () => {
    setError(undefined);
    setCheckoutPath('');
    setCheckoutQuery('');
    setComparison('local');
    setCommitRef('');
    setPreviewResult(undefined);
    setRemoteRepository(undefined);
    setRemoteQuery('');
    chooseRemote(undefined);
  };
  const changeRow = (key: string) => {
    const next = shownRows.find((candidate) => candidate.key === key);
    if (!next || key === rowKey) return;
    setChosenRow(next);
    forgetChoices();
  };
  const changePlace = (key: string) => {
    if (!row || key === chosenPlace) return;
    setChosenPlaces((previous) => ({ ...previous, [row.key]: key }));
    forgetChoices();
  };

  const refine = async () => {
    if (!refineWith) return;
    setError(undefined);
    if (refineReason) {
      setError(refineReason);
      return;
    }
    if (!workRepositoryId) {
      setError('Select a repository before refining the description.');
      return;
    }
    setProposal(undefined);
    setRestorable(undefined);
    setRefinementWarning(undefined);
    const inputFingerprint = currentRefinementFingerprint;
    const requestId = createPromptRefinementRequestId();
    const refiningRunner = onRunner;
    const refiningOn = placeRunner?.hostId;
    const cancel = onRunner ? () => (refiningOn ? runnerHub.cancelRefinement(refiningOn, requestId) : Promise.resolve())
      : () => onCancelPromptRefinement?.(requestId) ?? Promise.resolve();
    activeRefinementRef.current = { requestId, inputFingerprint, cancel };
    setIsRefining(true);
    try {
      // Files stay on This computer: a runner refines the words alone.
      const attachmentDraftId = onRunner ? undefined : await attachments.prepareForCreate();
      if (
        activeRefinementRef.current?.requestId !== requestId ||
        panelClosedRef.current
      ) {
        if (!onRunner) await attachments.markCreateFailed(false);
        return;
      }
      // A runner refines on its operator's model, for the model its tasks run on.
      const refined = await (refiningRunner ? refineWith({ requestId, repositoryId: workRepositoryId, input: prompt, ...(title.trim() ? { title } : {}) }) : refineWith({
        requestId,
        repositoryId: selectedRepositoryId,
        input: prompt,
        title,
        attachmentDraftId,
        targetRuntimeId: runtimeId || undefined,
        targetModel: selectedModel?.model,
        targetModelProvider: selectedModel?.modelProvider
      }));
      if (
        activeRefinementRef.current?.requestId !== requestId ||
        panelClosedRef.current
      ) {
        return;
      }
      if (refined.warning) {
        setRefinementWarning({ message: refined.warning, inputFingerprint });
      }
      if (refined.source === 'unchanged-fallback') {
        return;
      }
      // Present as a proposal instead of overwriting the user's input.
      setProposal({
        prompt: refined.prompt,
        titleSuggestion: refined.titleSuggestion,
        inputFingerprint
      });
    } catch (caught) {
      if (activeRefinementRef.current?.requestId === requestId) {
        setError(failureMessage(caught, 'Could not refine prompt.'));
      }
    } finally {
      if (activeRefinementRef.current?.requestId === requestId) {
        activeRefinementRef.current = undefined;
        setIsRefining(false);
      }
    }
  };

  const currentRefinementFingerprint = refinementInputFingerprint({
    repositoryId: workRepositoryId,
    title,
    prompt,
    runtimeId: onRunner ? '' : runtimeId,
    modelId: onRunner ? '' : modelId,
    attachmentRevision: onRunner ? 0 : attachments.contentRevision
  });
  // Why Refine waits: This computer's reason, or a runner away.
  const refineReason = onRunner ? (placeRunner?.state === 'OFFLINE' ? `${placeRunner.name} is offline` : undefined) : agentsReading ? 'Loading models…' : refineDisabledReason;
  const currentProposal =
    proposal?.inputFingerprint === currentRefinementFingerprint ? proposal : undefined;
  const currentRefinementWarning =
    refinementWarning?.inputFingerprint === currentRefinementFingerprint
      ? refinementWarning.message
      : undefined;

  const acceptProposal = () => {
    if (!currentProposal) {
      return;
    }
    setRestorable(prompt); // keep the pre-refine prompt retrievable
    const nextTitle = title || currentProposal.titleSuggestion;
    setPrompt(currentProposal.prompt);
    setTitle(nextTitle);
    onTextDraftChange?.({ agentProfileId, title: nextTitle, prompt: currentProposal.prompt });
    setProposal(undefined);
  };

  const revertProposal = () => setProposal(undefined);

  const restoreOriginal = () => {
    if (restorable === undefined) {
      return;
    }
    updatePrompt(restorable);
    setRestorable(undefined);
  };

  const createDisabled = onRunner
    ? isSubmitting || !runnerRead || (!(runnerRow && placeRunner) && !creationOutcomeUnknown) || Boolean(runnerReason) || !runnerHub.connected || Boolean(runnerProblem)
    : agentsReading ? true
    : importing
    ? localClosed || isSubmitting || Boolean(importDisabledReason)
    : source === 'pull'
      ? localClosed || isSubmitting || Boolean(remoteDisabledReason)
    :
    localClosed ||
    noConnection ||
    Boolean(agentHeld) ||
    isSubmitting ||
    isRefining ||
    modelDiscoveryStatus !== 'idle' ||
    modelCatalogFailed ||
    (source === 'issue' ? Boolean(remoteDisabledReason) : !prompt.trim()) ||
    !localOffered ||
    !runtimeId ||
    (!selectedModel && !canDeferModelSelection) ||
    attachmentsBusy ||
    attachmentsHaveErrors ||
    selectedRuntimeRejectsAttachments ||
    selectedModelRejectsImages;
  // A runner starts work from its repository's GitHub issues and pull requests too, never a checkout
  // of This computer's; This computer reads them where the folder has a host it delivers to, and imports a
  // checkout from a folder it works.
  const sources: TaskSource[] = onRunner ? (fieldsShown ? ['new', 'issue', 'pull'] : ['new']) : [
    'new',
    ...(folderProvider && onListRemoteWork ? ['issue' as const] : []),
    ...(folderProvider && onListRemoteWork && onOpenPullRequest ? ['pull' as const] : []),
    ...(onImport && localRepository ? ['checkout' as const] : [])
  ];
  // A source the chosen repository does not have starts as new work.
  if (!onRunner && !sources.includes(source)) setSource('new');
  // The head names the dialog when it holds no choice: New task, or New team task without This computer.
  const headingShown = sources.length < 2;
  const dialogName = thisComputer ? 'New task' : 'New team task';
  const changeSource = (value: TaskSource) => {
    if (value === source) return;
    setSource(value);
    setPreviewResult(undefined);
    setError(undefined);
    // Issues and pull requests are separate lists; a choice in one is not kept for the other.
    setRemoteQuery('');
    chooseRemote(undefined);
  };
  // What opening a pull request does, wherever the task goes.
  const pullOpens = remoteSelected?.crossRepository
    ? 'No agent starts. Task Monki cannot push to this fork.' : 'No agent starts.';
  // An issue's or a pull request's list, and a pull request's title, wherever the task goes.
  const remoteFields = remoteKind ? (
    <RemoteWorkFields key={`${chosenPlace ?? ''}:${workRepositoryId}:${remoteKind}`} kind={remoteKind} provider={remoteProvider}
      listing={listingHeld ? undefined : shownRemoteListing?.data} loading={!listingHeld && !currentRemoteListing} error={listingHeld ?? currentRemoteListing?.error}
      problemId="remote-work-problem"
      selected={remoteSelected} locked={locked} query={remoteQuery} onQuery={setRemoteQuery}
      onSelect={chooseRemote} repositoryName={row?.name}
      onRemote={(remote) => { setRemoteRepository(remote); chooseRemote(undefined); }}
      {...(listingHeld ? {} : { onRetry: () => { setRemoteListing(undefined); setRemoteRefresh((value) => value + 1); } })}
    />
  ) : null;
  const pullTitle = source === 'pull' && remoteSelected && !remoteSelected.existingTaskId ? (
    <div className="field">
      <span className="field__header"><label htmlFor="pull-task-title">Title</label>{effectiveRemoteTitle !== remoteSelected.title ?
        <button type="button" className="field__restore" disabled={locked} onClick={() => setRemoteTitle(undefined)}>Use {remoteWorkNoun(remoteProvider, 'PULL_REQUEST')} title</button> : null}</span>
      <input id="pull-task-title" value={effectiveRemoteTitle} disabled={locked}
        onChange={(event) => setRemoteTitle(event.target.value)} />
    </div>
  ) : null;
  // Refine, and going back to what was written before it, beside the description.
  const refineActions = <>
    {restorable !== undefined && !proposal ? (
      <button className="field__restore" type="button" disabled={locked || isRefining} onClick={restoreOriginal}>
        Restore original
      </button>
    ) : null}
    <button
      className="field__refine"
      type="button"
      disabled={locked || isRefining || Boolean(refineReason) || !prompt.trim() || !workRepositoryId || Boolean(currentProposal)}
      aria-busy={isRefining}
      title={refineReason}
      onClick={() => void refine()}
    >
      <AgentMark size={13} />
      <span className={`field__refine-label${isRefining ? ' tm-shimmer' : ''}`}>
        {isRefining ? 'Refining' : 'Refine'}
      </span>
    </button>
  </>;
  const proposalShown = currentProposal ? <RefinementProposal refined={currentProposal.prompt}
    onAccept={acceptProposal} onRevert={revertProposal} /> : null;
  // The model and access chips: in the description's toolbar for new work, in
  // their own row for imported work, which has no description.
  const runChips = <>
    {agentsReading || (onRunner && !runnerCatalogSettled) ? <Bone size="short" /> : onRunner && models.length === 0 ? null : <AgentModelSelector
      label="Model"
      presentation="compact"
      runtimeId={runtimeId}
      modelId={modelId}
      reasoningEffort={effectiveReasoningEffort}
      models={models}
      runtimes={runtimes}
      {...(connections ? { connections, activeConnections } : {})}
      {...(connectionCatalogs ? { catalogs: connectionCatalogs } : {})}
      {...(agentOff && !onRunner ? { runtimeUnavailableReason: (runtime: AgentRuntimeState) => agentOff(runtime.preflight.runtime.id) } : {})}
      // This computer's form says why its agent cannot run, beside the fields or in the footer.
      runtimeStated={!onRunner}
      disabled={locked}
      onDiscoverModels={onRunner ? undefined : onDiscoverAgentRuntimeModels}
      onDiscoveryStatusChange={setModelDiscoveryStatus}
      onSelectionChange={(nextRuntimeId, nextModelId, kept) => {
        const nextModel = models.find((candidate) => candidate.runtimeId === nextRuntimeId && candidate.id === nextModelId);
        setRuntimeId(nextRuntimeId);
        setModelId(nextModel?.id ?? '');
        // None kept: the new model's default (`effectiveReasoningEffort`).
        setReasoningEffort(kept ?? '');
      }}
      onReasoningEffortChange={setReasoningEffort}
    />}
    {permissionPresets.length ? <AccessMenu
      presets={permissionPresets}
      selected={permissionPreset}
      networkOn={effectiveNetworkAccess}
      disabled={composerLocked}
      onPresetChange={(preset) => setPermissionPresetId(preset.id)}
      onNetworkChange={setNetworkAccess}
    /> : null}
  </>;
  return (
    <div {...presence} className={`tm-modal tm-modal--top newtask-modal${isClosing ? ' newtask-modal--closing' : ''}`} role="presentation">
      <button
        type="button"
        className="tm-modal__scrim"
        aria-label="Close new task"
        tabIndex={-1}
        disabled={isSubmitting}
        onClick={closePanel}
      />
      <form
        id="new-task-panel-content"
        ref={panelRef}
        className={`newtask-modal__panel${expanded ? ' newtask-modal__panel--expanded' : ''}`}
        role="dialog"
        aria-modal="true"
        onDragEnter={enterAttachmentDrag}
        onDragOver={continueAttachmentDrag}
        onDragLeave={leaveAttachmentDrag}
        onDrop={dropAttachments}
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && remoteKind && remoteQuery) {
            event.preventDefault();
            event.stopPropagation();
            setRemoteQuery('');
            return;
          }
          if (event.key === 'Escape' && importing && checkoutQuery) {
            event.preventDefault();
            event.stopPropagation();
            setCheckoutQuery('');
            event.currentTarget.querySelector<HTMLInputElement>('input[aria-label="Filter checkouts"]')?.focus();
            return;
          }
          if (expandable && isExpandShortcut(event)) {
            event.preventDefault();
            changeExpanded(!expanded, false);
            return;
          }
          if (
            event.key !== 'Enter' ||
            (!event.metaKey && !event.ctrlKey) ||
            event.nativeEvent.isComposing
          ) {
            return;
          }
          event.preventDefault();
          if (!createDisabled) {
            event.currentTarget.requestSubmit();
          }
        }}
        {...(headingShown ? { 'aria-labelledby': 'new-task-heading' } : { 'aria-label': dialogName })}
        tabIndex={-1}
      >
        <header className="newtask-modal__header">
          {!headingShown ? <div className="newtask-modal__choices">
            <div className="segmented" role="group" aria-label="Task source" onKeyDown={moveSegment}>
              {sources.map((value) => (
                <button key={value} type="button" className="segmented__btn"
                  aria-pressed={source === value}
                  disabled={locked || attachmentsBusy || activeAttachmentItems.length > 0}
                  title={activeAttachmentItems.length > 0 ? 'Remove the files first.' : undefined}
                  onClick={() => changeSource(value)}>
                  {value === 'new' ? 'New work' : value === 'issue' ? 'Issue'
                    : value === 'pull' ? remoteWorkLabel(remoteProvider, 'PULL_REQUEST') : 'Checkout'}
                </button>
              ))}
            </div>
          </div> : <div className="newtask-modal__heading">
            {/* Without This computer: its title says who sees the task. */}
            <strong id="new-task-heading">{dialogName}</strong>
          </div>}
          <div className="newtask-modal__head-actions">
            {expandable ? <ExpandToggle expanded={expanded} onToggle={(animate) => changeExpanded(!expanded, animate)} /> : null}
            <Tooltip label="Close" shortcut="Esc">
              <button type="button" className="tm-iconbtn" aria-label="Close" disabled={isSubmitting} onClick={closePanel}>
                <X aria-hidden="true" size={16} />
              </button>
            </Tooltip>
          </div>
        </header>

        <div className="newtask-modal__body">
          <section className="newtask-section" aria-label="Task essentials" aria-busy={(fieldsShown && !placeRead) || undefined}>
            {runnerSignIn ? <p className="newtask-runner__note">
              {runnerSignIn.state === 'SIGNING_IN' && runnerSignIn.signIn
                ? `Waiting for approval on ${new URL(runnerSignIn.signIn.verificationUrl).host}` : 'Not signed in'}
            </p> : emptyNote && !fieldsShown ? <p className="newtask-runner__note">{emptyNote.words}</p> : <>
              {runnerProblem && hubSession ? <div id="runner-task-problem" className="tm-error tm-error--action" role="alert">
                <span>{runnerProblem}</span>
                <button type="button" className="ghost-button button--sm" onClick={retryRunner}>Retry</button>
              </div> : null}
              {/* One list, This computer's and the teams' merged; where it runs follows the repository. */}
              {!(importing && selectedCheckout?.existingTaskId) && !(remoteKind && remoteSelected?.existingTaskId) ? <>
                <TaskRepositoryField idPrefix="new-task" rows={shownRows} {...(runnerHub.teams ? { teams: runnerHub.teams } : {})}
                  rowKey={rowKey} disabled={locked || !rowsSettled} onRowChange={changeRow}
                  {...(!onRunner ? {} : { sharedWith: (runnerRow && runnerHub.teams?.get(runnerRow.organizationId)) ?? (teamsSettled ? undefined : <Bone size="short" />) })} />
                <TaskPlaceField idPrefix="new-task" places={places} placeKey={chosenPlace} held={placeHeld} disabled={locked || places.length === 0} onPlaceChange={changePlace} />
              </> : null}
            {remoteFields}
            {pullTitle}
            {importing ? (
              <ImportWorkFields key={selectedRepositoryId} checkouts={checkoutOptions} selected={selectedCheckout} locked={composerLocked}
                query={checkoutQuery} onQuery={setCheckoutQuery}
                onSelect={(value) => {
                  if (value === checkoutPath) return;
                  setCheckoutPath(value); setPreviewResult(undefined); setError(undefined);
                }}
                comparison={comparison} onComparison={(value) => {
                  if (value === comparison) return;
                  setComparison(value); setPreviewResult(undefined); setError(undefined);
                }}
                commitRef={commitRef} onCommitRef={(value) => {
                  if (value === commitRef) return;
                  setCommitRef(value); setPreviewResult(undefined); setError(undefined);
                }}
                preview={currentPreview?.data} previewError={currentPreview?.error}
                title={effectiveImportTitle} onTitle={setImportTitle} repositoryName={row?.name}
                onRetry={() => { setCheckouts(undefined); setPreviewResult(undefined); setCheckoutRefresh((value) => value + 1); }}
              />
            ) : null}
            {source === 'new' || (source === 'issue' && remoteSelected && !remoteSelected.existingTaskId) ? <>
            <div className="field">
              <span className="field__header"><label htmlFor="task-title">Title</label>{source === 'issue' && remoteSelected && effectiveRemoteTitle !== remoteSelected.title ?
                <button type="button" className="field__restore" disabled={locked} onClick={() => setRemoteTitle(undefined)}>Use issue title</button> : null}</span>
              <input
                id="task-title"
                ref={titleInputRef}
                value={source === 'issue' ? effectiveRemoteTitle : title}
                placeholder={source === 'issue' ? undefined : 'Named by its first words'}
                onChange={(event) => source === 'issue' ? setRemoteTitle(event.target.value) : updateTitle(event.target.value)}
                disabled={locked}
              />
            </div>

            <div className={`field field--prompt${source === 'issue' ? ' field--instructions' : ''}`}>
              <span className="field__header">
                <span className="field__label">
                  <label htmlFor="task-description">{source === 'issue' ? 'Instructions' : 'Description'}</label>
                </span>
                {source === 'new' && (onRunner || onRefinePrompt) ? <span className="field__header-actions">{refineActions}</span> : null}
              </span>
              <AttachmentComposerShell
                // A runner takes no files yet; files attached on This computer still show, to be removed.
                attachments={onRunner && attachments.items.length === 0 ? undefined : attachments}
                canAdd={!onRunner}
                toolbarStart={runChips}
                attachmentLabel="Task attachments"
                toolbarAction={onRunner ? undefined :
                  <AgentProfileSelect
                    profiles={agentProfiles}
                    value={agentProfileId}
                    disabled={locked}
                    onChange={(profileId) => {
                      setAgentProfileId(profileId);
                      onTextDraftChange?.({ title, prompt, agentProfileId: profileId });
                    }}
                  />
                }
                className={isRefining ? 'field__prompt-shell--running' : ''}
                bindDropTarget={false}
                removeDisabled={locked}
                hint={
                  !onRunner && !runtimeSupportsAttachments ? 'This agent takes no files'
                    : isReadingClipboardImage ? 'Reading clipboard image…' : undefined
                }
              >
                <textarea
                  id="task-description"
                  value={source === 'issue' ? issuePrompt : prompt}
                  onChange={(event) => source === 'issue' ? setIssuePrompt(event.target.value) : updatePrompt(event.target.value)}
                  onPaste={pasteAttachments}
                  placeholder={source === 'issue' ? 'Anything the issue leaves out' : TASK_DESCRIPTION_PLACEHOLDER}
                  disabled={locked || isRefining}
                />
              </AttachmentComposerShell>
              {runnerModelsNote}
              {attachmentOverflowError ? (
                <p
                  className="task-attachment-message task-attachment-message--error"
                  role="alert"
                >
                  {attachmentOverflowError}
                </p>
              ) : null}
              {selectedModelRejectsImages && !onRunner ? (
                <p
                  className="task-attachment-message task-attachment-message--error"
                  role="alert"
                >
                  {attachmentModelError}
                </p>
              ) : null}
              {selectedRuntimeRejectsAttachments && !onRunner ? (
                <p
                  className="task-attachment-message task-attachment-message--error"
                  role="alert"
                >
                  This agent takes no files. Remove them or choose another agent.
                </p>
              ) : null}
              {source === 'new' ? proposalShown : null}
            </div>
            </> : null}
            </>}
          </section>

          {/* Work with no description, a checkout or a pull request, keeps the chips in a row of their own. */}
          {fieldsShown && ((importing && !selectedCheckout?.existingTaskId) || (remoteKind === 'PULL_REQUEST' && remoteSelected && !remoteSelected.existingTaskId))
            ? onRunner && models.length === 0 ? runnerModelsNote : (
              <div className="tm-chip-row newtask-run">
                <span className="newtask-run__label">Agent</span>
                {runChips}
              </div>
            ) : null}

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          {onRunner && runnerUnconfirmed ? (
            <p className="form-error" role="alert">
              {runnerClient ? creationUnconfirmed({ retry: true, detail: runnerUnconfirmed })
                : creationUnconfirmed({ retry: false, where: 'the Tasks page', detail: runnerUnconfirmed })}
            </p>
          ) : null}
          {earlierRunnerCreation ? (
            <p className="form-warning" role="status">
              {creationUnconfirmed({ retry: false, where: 'the Tasks page', subject: 'Your last team task' })}
            </p>
          ) : null}
          {source === 'new' && currentRefinementWarning ? (
            <p className="form-warning">{currentRefinementWarning}</p>
          ) : null}
          {/* Creating still works; only starting waits for the runtime, so this is a warning. With no agent at all, the footer says it. */}
          {!onRunner && fieldsShown && !noConnection && (source === 'new' || source === 'issue') && selectedRuntime && !selectedRuntimeReadiness.canStart ? (
            <div className="form-warning form-warning--action">
              <p>
                {selectedRuntimeReadiness.detail}
                {selectedRuntimeReadiness.nextAction && !openConnections ? ` ${selectedRuntimeReadiness.nextAction}.` : ''}
              </p>
              {openConnections ? <button type="button" className="outline-button button--sm" onClick={() => openConnections(runtimeId)}>{`Connect ${selectedRuntime.preflight.runtime.displayName}`}</button> : null}
            </div>
          ) : null}
          {!onRunner && (source === 'new' || source === 'issue') && selectedRuntime?.preflight.readiness.status === 'DEGRADED' ? (
            <p className="form-warning">{selectedRuntimeReadiness.detail}</p>
          ) : null}
        </div>

        <footer className="newtask-modal__footer">
          {emptyNote && fieldsShown ? <p className="tm-form-reason" role="status">{emptyNote.words}</p>
          : onRunner ? runnerRead && !runnerProblem ? listingHeld ? null : runnerReason ? <p id="runner-task-reason" className="tm-form-reason" role="status">
            {runnerReason}
          </p> : remoteKind && remoteSelected?.existingTaskId ? null
            : source === 'pull' && !creationOutcomeUnknown ? <p className="tm-form-reason" role="status">{pullOpens}</p>
            : !createDisabled && !creationOutcomeUnknown ? (
              <span className="newtask-modal__hint" aria-hidden="true"><kbd>{SUBMIT_SHORTCUT}</kbd> to create</span>
            ) : null : null
          : !fieldsShown ? null
          : importing ? <p className="tm-form-reason" role="status">
            {importDisabledReason ?? (selectedCheckout?.existingTaskId ? 'This checkout already has a task.' : 'No agent starts, and no files move.')}
          </p> : source === 'pull' ? <p className="tm-form-reason" role="status">
            {remoteSelected?.existingTaskId || remoteFooterQuiet ? '' : remoteDisabledReason ?? pullOpens}
          </p> : source === 'issue' && (remoteDisabledReason || remoteSelected?.existingTaskId) ? <p className="tm-form-reason" role="status">
            {remoteSelected?.existingTaskId || remoteFooterQuiet ? '' : remoteDisabledReason}
          </p> : noConnection ? <p id="new-task-reason" className="tm-form-reason" role="status">Connect an AI account to start.</p>
          : macReason ? <p id="new-task-reason" className="tm-form-reason" role="status">{macReason}</p>
          : !createDisabled && !creationOutcomeUnknown ? (
            <span className="newtask-modal__hint" aria-hidden="true"><kbd>{SUBMIT_SHORTCUT}</kbd> {startsHere ? 'to start' : 'to create'}</span>
          ) : null}
          <div className="newtask-modal__footer-actions">
            <button
              type="button"
              className="outline-button"
              disabled={isSubmitting}
              onClick={closePanel}
            >
              {creationOutcomeUnknown ? 'Close' : 'Cancel'}
            </button>
            {goesToSettings ? (
              <button type="button" className="primary-button" onClick={goToSettings}>Go to Settings</button>
            ) : emptyNote?.step?.kind === 'RETRY' ? (
              <button type="button" className="primary-button" onClick={() => teamLists.reload()}>Try again</button>
            ) : empty ? thisComputer && onAddRepository ? (
              <button type="button" className="primary-button" disabled={addingRepository} onClick={() => void onAddRepository()}>Choose folder</button>
            ) : null : onRunner ? runnerClient && !(remoteKind && remoteSelected?.existingTaskId) ? (
              <button className="primary-button" type="submit" disabled={createDisabled && !isSubmitting} aria-busy={isSubmitting || undefined}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                aria-describedby={runnerProblem ? 'runner-task-problem' : listingHeld ? 'remote-work-problem' : runnerReason ? 'runner-task-reason' : undefined}
                aria-label={creationOutcomeUnknown ? undefined : source === 'pull' ? 'Open pull request'
                  : runnerRow ? `Create task in ${runnerRow.repository.name}` : 'Create task'}>
                {submitLabel}
              </button>
            ) : null
            : !(importing && selectedCheckout?.existingTaskId) && !(remoteKind && remoteSelected?.existingTaskId) ? <>
            {startsHere && (agentsAwaited || !noConnection || !openConnections) ? (
              // Not a submit button: the first of a form is what Enter in one of its fields presses.
              <button type="button" className="outline-button" disabled={createDisabled || isSubmitting}
                onClick={(event) => {
                  createsOnlyRef.current = true;
                  event.currentTarget.form?.requestSubmit();
                  createsOnlyRef.current = false;
                }}
                aria-describedby={macReason || noConnection ? 'new-task-reason' : undefined}
                aria-label={row ? `Create task in ${row.name}` : 'Create task'}>Create task</button>
            ) : null}
            {noConnection && openConnections ? (
              <button type="button" className="primary-button" onClick={() => openConnections(runtimeId)}><StackedLabel shown={CONNECT} labels={agentsAwaited ? lastLabels : [CONNECT]} centred /></button>
            ) : <button
              className="primary-button"
              type="submit"
              disabled={createDisabled && !isSubmitting}
              aria-busy={isSubmitting || undefined}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              aria-describedby={macReason || noConnection ? 'new-task-reason' : undefined}
              aria-label={
                creationOutcomeUnknown ? undefined : importing ? 'Import' : startsHere ? row ? `Start work in ${row.name}` : 'Start work' : source === 'pull' ? `Open ${remoteWorkNoun(remoteProvider, 'PULL_REQUEST')}` : row
                  ? `Create task in ${row.name}`
                  : 'Create task'
              }
            >
              {submitLabel}
            </button>}</> : null}
          </div>
        </footer>
      </form>
    </div>
  );
}

export function refinementInputFingerprint(input: {
  repositoryId: string;
  title: string;
  prompt: string;
  runtimeId: string;
  modelId: string;
  attachmentRevision: number;
}): string {
  return JSON.stringify(input);
}

function createPromptRefinementRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `prompt-refine-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function RefinementProposal({
  refined,
  onAccept,
  onRevert
}: {
  refined: string;
  onAccept(): void;
  onRevert(): void;
}) {
  return (
    <div className="field__proposal" role="group" aria-label="Refined description proposal">
      <div className="field__proposal-head">
        <span className="field__proposal-title">Refined description</span>
      </div>
      <p className="field__proposal-body">{refined}</p>
      <div className="field__proposal-actions">
        <button type="button" className="outline-button" onClick={onRevert}>
          Revert
        </button>
        <button type="button" className="primary-button" onClick={onAccept}>
          Accept
        </button>
      </div>
    </div>
  );
}
