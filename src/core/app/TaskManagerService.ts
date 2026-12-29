import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { ApplicationPreviewService } from '../preview/ApplicationPreviewService';
import type { PreviewHostLaunch } from '../preview/PreviewHost';
import { DesignPreviewService } from '../design/DesignPreviewService';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateDesignEntryPath, validateDesignPreviewTarget, type InspectDesignRepositoryRequest, type UpdateDesignPreviewTargetRequest } from '../../shared/design';
import {
  resolveAgentProfile,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import type {
  DomainEvent,
  GitHubCheckDetailRecord,
  SaveTaskReviewDraftRequest,
  Board,
  BoardSnapshot,
  AcceptPreviewRecipeDraftRequest,
  AcceptPreviewRecipeDraftResult,
  CancelRunRequest,
  CancelDesignTurnRequest,
  CancelPromptRefinementRequest,
  CreateDeliveryCommitRequest,
  ReadPendingCommitRequest,
  CreateBoardRequest,
  CreateTaskRequest,
  ExistingWorktree,
  ImportPreview,
  PreviewImportRequest,
  ImportTaskRequest,
  ReconnectWorktreeRequest,
  RemoveWorktreeRequest,
  RunWorktreeSetupRequest,
  WorktreeSetup,
  UpdateWorktreeComparisonRequest,
  CreateDesignRequest,
  AddDesignReferencesRequest,
  RemoveDesignReferenceRequest,
  ImportDesignReferenceAssetRequest,
  DeleteTaskRequest,
  DeleteTaskResult,
  ReadIgnoredFilesRequest,
  DesignDetailSnapshot,
  DesignRepositoryInspection,
  DesignRepositorySetup,
  DesignConversationPage,
  DesignDraftRecord,
  DesignListItem,
  DeleteDesignDraftRequest,
  DisconnectRepositoryRequest,
  DiscardPreviewRecipeDraftRequest,
  GitHubRepositoryRecord,
  GitSnapshotRecord,
  GitHubPreflightRequest,
  GetPreviewRecipeGenerationRequest,
  DecideReviewFindingRequest,
  DecideReviewRequestItemRequest,
  ReviewFindingDecision,
  ReviewRequestItemDecision,
  PrepareWorktreeRequest,
  InspectWorktreePreparationRequest,
  PrepareWorktreeResult,
  WorktreePreparationCreateInspection,
  WorktreePreparationInspection,
  PublishBranchRequest,
  BranchPublicationRecord,
  PullRequestSnapshotRecord,
  ReadArtifactRequest,
  ReadProtocolMessageRequest,
  RefinePromptRequest,
  RefinePromptResponse,
  ReconnectRepositoryRequest,
  Repository,
  RepositoryImpact,
  RepositoryPreflight,
  RunRecord,
  Task,
  TaskIteration,
  TaskDetailSnapshot,
  TaskSnapshot,
  TransitionTaskRequest,
  ReopenTaskRequest,
  WorktreeRecord,
  RefreshEvidenceRequest,
  CreatePullRequestRequest,
  PullRequestDescription,
  ReadPullRequestDescriptionRequest,
  RefreshGitHubRequest,
  RespondToInteractionRequest,
  RestartDesignPreviewRequest,
  RestoreDesignRevisionRequest,
  DuplicateDesignRequest,
  RenameDesignRequest,
  ArchiveDesignRequest,
  ListDesignConversationRequest,
  SaveDesignDraftRequest,
  StartReviewRequest,
  SubmitDesignTurnRequest,
  AgentExecutionSettings,
  TaskManagerAppSettings,
  UpdateAppSettingsRequest,
  UpdateAgentNativeSessionRequest,
  UpdateAgentNativeSessionResult,
  UpdateBoardRequest,
  GetGitHubRepositoryRequest,
  RepositoryArriving,
  WorktreeBaseOption,
  ExternalToolStatusReport,
  TestExternalToolRequest,
  ExternalToolProbeResult,
  InspectOpenTargetRequest,
  ReadWorktreeFileRequest,
  WorktreeFileRead,
  OpenTargetInspection,
  OpenTargetRef,
  ExecuteOpenTargetActionRequest,
  OpenTargetActionResult,
  OpenPreviewRequest,
  OpenPreviewResult,
  PreviewRecipeGenerationSnapshot,
  PreviewRecipeValidation,
  ReadDesignDraftAttachmentRequest,
  ValidatePreviewRecipeDraftRequest,
  AttachmentContent,
  AttachmentDraftSnapshot,
  AgentAttachmentSelection,
  DiscardTaskAttachmentDraftRequest,
  ReadTaskAttachmentRequest,
  StageTaskAttachmentBatchRequest
} from '../../shared/contracts';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_TOTAL_BYTES,
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  effectiveReviewFindings,
  isImplementationRunMode,
  normalizePullRequestTitle,
  PULL_REQUEST_DESCRIPTION_MAX_LENGTH,
  GUARDED_TRANSITION_REASON,
  phaseArchivedFrom,
  pullRequestRefreshHold,
  worktreeBaseChangeBlocker,
  isWorkRepository,
  type CreateProjectRequest,
} from '../../shared/contracts';
import { agentOptionValues, roleReadiness, type AgentRuntimeDescriptor, type AgentRuntimeId } from '../../shared/agent';
import {
  CHECK_LOG_LIMITS,
  assertMergePullRequestRequest,
  assertReplyToPullRequestRequest,
  assertResolvePullRequestDiscussionRequest,
  boundCheckLog,
  holdsUnshippedWork,
  type MarkPullRequestReadyRequest,
  type MergePullRequestRequest,
  type MergePullRequestUpdateRequest,
  type PullRequestCheckLog,
  type PullRequestMergeOptions,
  type PullRequestUpdate,
  type ReadPullRequestCheckLogsRequest,
  type ReadPullRequestMergeOptionsRequest,
  type ReplyToPullRequestRequest,
  type ResolvePullRequestDiscussionRequest,
  type RerunPullRequestChecksRequest,
  type RerunPullRequestChecksResult,
  type ReplyToPullRequestResult,
  withLastChoice
} from '../../shared/pullRequestActions';
import { discussionSummary, parsePullRequestFeedback, type PullRequestDiscussion, type PullRequestFeedback } from '../../shared/pullRequestFeedback';
import {
  designNetworkAccessPolicy,
  projectAgentExecutionSupport,
  type AgentExecutionOperation
} from '../../shared/agentExecutionSupport';
import type {
  AgentOwnerScope,
  AgentRunScope,
  AgentRuntimePurpose
} from '../../shared/agentRuntime';
import {
  PromptRefinementTerminationUnconfirmedError,
  PromptRefinementService,
  type PromptRefinementRunRequest
} from '../prompt/PromptRefinementService';
import { lstat, open as openFile, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commitIdentityEnvironment } from '../git/commitIdentity';
import { GIT_HOOKS_OFF_ENV, UNATTENDED_GIT_ENV, UNTRUSTED_CHECKOUT_GIT_ENV, configureGitExecutablePath, git, gitCommonDirOf, gitSucceeds, isGitObjectId, type GitExecutionOptions } from '../git/gitCli';
import { GitIgnoreChecks } from '../git/gitIgnores';
import { buildDiffEvidence, captureExistingWorkEvidence, inspectExistingWorkSnapshot, inspectGitSnapshot, inspectGitWorkingTreeFingerprint, stillLeftOut, type GitObservation, type PullRequestHead } from '../git/GitSnapshotService';
import { rawContents, ReviewSnapshotStore, unstage, type ReviewChangeIndex } from '../git/ReviewSnapshotStore';
import { COMMIT_MESSAGE_MAX_LENGTH, type CommitChoice, type PendingCommit, type PendingCommitFile } from '../../shared/pendingCommit';
import { isTaskCommit, listTaskCommits, readTaskCommitDiff } from '../git/TaskCommits';
import type { ReadTaskCommitDiffRequest, ReadTaskCommitsRequest, TaskCommitDiffResult, TaskCommitsResult } from '../../shared/taskCommits';
import { currentGitHostCredential, GitHostTokenRefusedError } from '../githost/GitHostLender';
import { GitHubService } from '../github/GitHubService';
import { stepDelivery } from '../github/stepDelivery';
import { publishBranch, pushesLfsFiles, reconcileBranchPublication, type PublishedBranch } from '../remote/BranchPublisher';
import { deliveryRemote, type DeliveryRemote, type DeliveryTarget, type PullRequestAddress, type PullRequestDelivery, type PullRequestSync } from '../remote/PullRequestDelivery';
import { buildPullRequestBody } from '../remote/pullRequestBody';
import { readPullRequestTemplate } from '../remote/pullRequestTemplate';
import { GitHubRemoteWork } from '../github/GitHubRemoteWork';
import { GitLabRemoteWork } from '../gitlab/GitLabRemoteWork';
import { GitLabService } from '../gitlab/GitLabService';
import { RemoteWorkService, listingRemote, type CapturedRemoteWork } from '../remote/RemoteWorkService';
import {
  fetchRemoteObjects,
  hasCommit,
  isAncestor,
  listCheckoutRemoteRepositories,
  mergeBase as findMergeBase,
  remoteFetchUrl,
  singlePushRepository,
  requireCheckoutRemote
} from '../remote/RemoteCheckout';
import { remoteWorkMessage, safeCliMessage } from '../remote/RemoteWorkError';
import {
  INVISIBLE_CHARACTERS,
  folderRemote,
  formatRemoteWorkNumber,
  leavablePullRequestHeads,
  parseRemoteWorkReference,
  remoteWorkNoun,
  sameRemoteRepository,
  taskRemoteSourceRef,
  type ListRemoteWorkRequest,
  type OpenPullRequestRequest,
  type RemoteProvider,
  type RemoteRepositoryOption,
  type RemoteRepositoryRef,
  type RemoteWorkListing,
  type RemoteWorkSnapshot,
  type RemoteWorkRef,
  type SyncPullRequestRequest,
  type TaskRemoteSource,
  type RemoteChange
} from '../../shared/remoteWork';
import { startsFromExistingWork, taskGoal } from '../../shared/promptTemplates';
import { loginShellPath } from '../process/loginShellPath';
import { listSetupFiles, setUpWorktree } from '../worktree/worktreeSetup';
import { inspectExistingWorktree, listGitWorktrees, worktreeProblem, WorktreeService } from '../worktree/WorktreeService';
import { flushWorktree } from '../worktree/worktreeDamage';
import { inspectImportPreview } from '../git/ImportPreview';
import { keepNoProjectFolder, makeProjectFolder, projectPlace } from '../repository/ProjectFolder';
import { planFolder, setUpGit } from '../repository/FolderToRepository';
import type { FolderPlan, SetUpGitRequest } from '../../shared/folderPlan';
import { checkOutGitHubRepository } from '../repository/GitHubCheckout';
import { defaultBranchOf, inspectRepositoryWorktreePreparation, requireValidRepository, validateRepositoryPath } from '../repository/RepositoryPreflight';
import { selectRepositoryImpact } from '../repository/repositoryImpact';
import { AppEventBus } from '../runner/AppEventBus';
import { createDomainEvent } from '../storage/domainEvent';
import { SqliteTaskStore, type CreateTaskStoreInput } from '../storage/SqliteTaskStore';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { AgentOrchestrator, isSideChatMode } from '../agent/AgentOrchestrator';
import { type AgentRuntimeAdapter } from '../agent/AgentRuntimeAdapter';
import { AgentRuntimeRegistry } from '../agent/AgentRuntimeRegistry';
import type {
  AgentRuntimeStore,
  TaskAgentRuntimeAccess
} from '../agent/AgentRuntimeStore';
import type { CodexAppServerAdapter } from '../agent/codex/CodexAppServerAdapter';
import {
  mergeAppSettings,
  type AppSettingsStorage
} from '../settings/AppSettingsStore';
import { ExternalToolResolver, openAppleToolsInstaller } from '../tools/ExternalToolResolver';
import { OpenTargetService, type OpenTargetHost } from '../open/OpenTargetService';
import type { DesignPreviewContext } from '../design/DesignPreviewService';
import { PreviewRecipeGenerationService } from '../preview/generation/PreviewRecipeGenerationService';
import { PreviewAgent, resolvePreviewAgentExecution } from '../preview/agent/PreviewAgent';
import { ReadingRunFailedError } from '../agent/ReadingRunFailedError';
import { AgentReviewCoordinator } from '../review/AgentReviewCoordinator';
import type { AgentReviewOutput } from '../review/AgentReviewContract';
import { checkReviewWalkthrough } from '../review/ReviewWalkthrough';
import { accessIn, chatTitleFrom, COMPACT_COMMAND, isTurnUnderWay, waitingInOrder } from '../../shared/chat';
import { canRemoveWorktree, lastCompletedTurn, summaryTurn } from '../../shared/finishedWork';
import { inspectGitDiffEvidence } from '../../shared/diffEvidence';
import { SETUP_STOPPED, setsUpWorktrees, setupNeedsPerson, worktreeSetupProblem, type SaveWorktreeSetupRequest } from '../../shared/worktreeSetup';
import { sameFiles } from '../../shared/gitContent';
import { searchRepositoryFiles } from '../git/searchRepositoryFiles';
import { ChatLinks } from '../chat/ChatLinks';
import { ChatService, ChatStartDeferred, type ChatMessageOrigin } from '../chat/ChatService';
import { CHAT_TOOL_DEFINITIONS } from '../chat/ChatToolContract';
import { ChatVersions } from '../chat/ChatVersions';
import { chatRuns } from '../chat/chatConversation';
import { askSubject, ChatSubjects } from '../chat/ChatSubjects';
import { ChatNames } from '../chat/ChatNames';
import { ChatTurns, START_LABEL } from '../chat/ChatTurns';
import { TurnChangeCounter } from '../chat/TurnChangeCounter';
import { KeepAwake } from '../agent/KeepAwake';
import { turnFailure } from '../../shared/turnFailure';
import type {
  ChatMessage,
  ChatPause,
  ChatRequest,
  ChatWaitCause,
  ChatCommand,
  ArrangeChatsRequest,
  ChatListEntry,
  EditChatMessageRequest,
  GoBackInChatRequest,
  GoingBackPreview,
  ReturnToChatVersionRequest,
  StartTalkRequest,
  ResendChatMessageRequest,
  SendChatMessageRequest,
  StopChatRequest,
  UpdateChatRequest
} from '../../shared/chat';
import { ReadOnlySnapshotService } from '../git/ReadOnlySnapshotService';
import type { RevertChangeRequest, RevertedChange, UndoRevertRequest } from '../../shared/revert';
import { latestReviewRequest, parseReviewResponse, type ReadReviewChangesRequest, type ReviewChangesResult, type ReviewRequestRecord, type ReviewResponseAnswer } from '../../shared/reviewRounds';
import type { ReviewWalkthroughState } from '../../shared/reviewWalkthrough';
import type {
  PreviewUrlHost,
  ResolvedPreviewRoute
} from '../design/DesignPreviewRoute';
import {
  toAgentAttachmentSelection,
  toAgentTurnAttachments,
  type AgentTurnAttachment
} from '../agent/AgentAttachmentDelivery';
import { AttachmentStoreError } from '../storage/AttachmentErrors';
import {
  assertBrowserDevRuntimeIsolation,
  browserDevExecutionPolicy,
  browserDevSettingsViolations,
  executionPresetSettings,
  hasBrowserDevRuntimeIsolation
} from '../agent/BrowserDevAgentBoundary';
import {
  followUpSettings,
  mergeRunSettings,
  portableSecuritySettings,
  withoutConnection
} from './AgentRunSettingsPolicy';
import {
  ACTIVE_AGENT_RUN_STATUSES,
  assertPublishReady,
  taskDeletionBlocker,
  transitionBlocker
} from './TaskTransitionPolicy';
import { RuntimeOperationGate } from './RuntimeOperationGate';
import { projectTaskDetailForClient } from './TaskDetailClientProjection';
import {
  builtInRuntimeExecutableOverrides,
  createBuiltInAgentRuntimes,
  type BundledClaudeAdapter,
  findCodexRuntimeAdapter
} from './AgentRuntimeComposition';
import { ProgramDownloads } from '../programs/ProgramDownloads';
import type { ServerProgram } from '../programs/serverProgram';
import type { ServerStepDelivery, ServerSystem } from '../../shared/host/desktopHost';
import { DESIGN_BROWSER, type ProgramDownloadRequest, type ProgramDownloadStates } from '../../shared/programs';
import { DesignSourceService } from '../design/DesignSourceService';
import { DesignUpdateCoordinator } from '../design/DesignUpdateCoordinator';
import type { DesignDraftStore } from '../design/DesignDraftStore';
import {
  AgentBrowserRuntime,
  BROWSER_PROGRAMS,
  type PageBrowser
} from '../browser/AgentBrowserRuntime';
import type { AgentReading, BotStores, BotTaskRequest, BotWorkPort, BranchChecks, DeleteTalkWrite, LookBrowser, LookPreview, PreviewReport } from '../bot/BotHost';
import { BotService } from '../bot/BotService';
import { codexHomeOf } from '../agent/codex/codexBotHome';
import type { BotLead } from '../../shared/bot';
import { ClientToolBridge, type ClientToolCall } from '../agent/clientTools/ClientToolBridge';
import { BOT_CLIENT_TOOLS } from '../agent/clientTools/ClientToolSets';
import { runReplyText } from '../agent/runReply';
import {
  INSPECT_DESIGN_TOOL_DEFINITION,
  parseInspectDesignOperation,
  safeDesignClientToolFailure
} from '../design/DesignClientToolContract';
import type { DesignCanvasRouteIdentity } from '../../shared/designCanvas';
import { type HostOperations, type PreviewSecretsMethods } from '../../shared/host/operations';
import { ConnectionService, type ConnectionKeyAccess } from '../connections/ConnectionService';
import { MemoryConnectionStore, type ConnectionStore } from '../connections/ConnectionStore';
import { connectionUsage, HOLDING_RUNTIME_STATUSES, type RunningConnectionRun } from '../connections/connectionUsage';
import {
  storedConnectionId,
  systemConnectionId,
  type CancelConnectionSignInRequest,
  type ConnectionIdRequest,
  type ConnectionSummary,
  type ActiveConnections,
  type SetActiveConnectionRequest,
  type ListConnectionsRequest,
  type StartConnectionSignInRequest,
  type SubmitConnectionCodeRequest,
  isSystemConnectionId
} from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { pushFailure, pushProblem } from '../../shared/pushProblem';
import { UserFacingError } from '../../shared/userFacingError';
import { HostError } from '../../shared/host/errors';

/** The change index a review was given, without the prompt's text: what its walkthrough is checked against. */
type ReviewWalkthroughIndex = { status: 'READY'; files: Extract<ReviewChangeIndex, { status: 'READY' }>['files'] } | Extract<ReviewWalkthroughState, { status: 'UNAVAILABLE' }>;
/** Reviews whose index is kept at once; more run together only past this many. */
const MAX_KEPT_REVIEW_INDEXES = 8;
const SETUP_CLOSED = 'Task Monki was closed during the setup.';
/** How long going back waits for the stopped turn to end. */
const CHAT_QUIET_WAIT_MS = 30_000;
/** A bot waits for each of its questions to Git, so none takes long. */
const BOT_GIT_MS = 10_000;
/** Why a task on a Local only folder delivers nothing. */
const LOCAL_ONLY_DELIVERY = 'This repository has no GitHub or GitLab remote.';

type TaskManagerLifecycleState =
  | 'NEW'
  | 'INITIALIZING'
  | 'READY'
  | 'SHUTTING_DOWN'
  | 'STOPPED';

interface TaskActionWork {
  label: string;
  work: Promise<unknown>;
}

async function settleOwnedWork(
  work: PromiseLike<unknown> | undefined
): Promise<PromiseSettledResult<void>> {
  try {
    await work;
    return { status: 'fulfilled', value: undefined };
  } catch (reason) {
    return { status: 'rejected', reason };
  }
}

/** The Git host repository a call on this computer reaches, for its loan, and the checkout it runs in. */
export interface GitHostTarget {
  /** Empty where the call makes the folder. */
  repositoryPath: string;
  provider: RemoteProvider;
  repository: { owner: string; name: string };
}

/** The label of a task's agent warm-up ahead of the person's next message: background work, like an observation. */
const TASK_WARM = 'Agent warm-up';
/** The label of a review that a bot starts: nobody pressed for it, so the person's next step waits for its start and is not refused. */
const BOT_REVIEW = 'Review of a bot';
/** The labels of what keeps a Design's unsent words: the page does it by itself, so it waits for a person's step, and their next step waits for it. */
const DRAFT_SAVE = 'Design draft save';
const DRAFT_DELETE = 'Design draft deletion';

const ENDED_PHASES: ReadonlySet<Task['workflowPhase']> = new Set(['DONE', 'CANCELED', 'ARCHIVED']);

/** The order in which agents are tried that can speak for a bot. */
const BOT_VOICES = ['claude-agent-acp', 'codex'];

export class TaskManagerService implements BotWorkPort {
  private readonly previewOpenHost?: PreviewUrlHost;
  private readonly gitHostAccess?: (op: string, input: unknown, run: () => Promise<unknown>) => Promise<unknown>;
  private readonly stepDelivery: PullRequestDelivery | undefined;
  readonly events: AppEventBus;
  private readonly agents: AgentOrchestrator;
  private readonly promptRefiner: PromptRefinementService;
  private readonly runtimeRegistry: AgentRuntimeRegistry;
  /** A person's AI accounts and keys on this host, and which one each turn runs on. */
  private readonly connections: ConnectionService;
  /** Where the host records why its own work stopped. */
  private readonly log?: (message: string) => void;
  private readonly readLoginPath: () => Promise<string>;
  /** Read as the first setup needs it, and kept while the app runs. */
  private loginPath?: Promise<string>;
  /** Connections' work as the service became ready; shutdown waits for it. */
  private connectionStartup: Promise<void> = Promise.resolve();
  /** How often Disconnect has asked each non-task turn to stop, for each ask's own operation id. */
  private readonly connectionStops = new Map<string, number>();
  /** What each refinement under way was billed to as its turn started, by request; gone once it answers. */
  private readonly refinementBilling = new Map<string, import('../../shared/connections').ConnectionBilling>();
  private readonly agentRuntimeStore: AgentRuntimeStore;
  private readonly taskRuntime: TaskAgentRuntimeAccess;
  private readonly codexAdapter?: CodexAppServerAdapter;
  private readonly worktrees: WorktreeService;
  private readonly designWorktrees?: WorktreeService;
  private readonly designSource?: DesignSourceService;
  private readonly designUpdates?: DesignUpdateCoordinator;
  private readonly designBrowser?: PageBrowser;
  private readonly downloads?: ProgramDownloads;
  private readonly serverProgram?: ServerProgram;
  /** Looks for Git while the system's installer is open for it. */
  private gitWatch?: NodeJS.Timeout;
  private readonly clientToolBridge: ClientToolBridge;
  private readonly previewAgent: PreviewAgent;
  private readonly reviews: AgentReviewCoordinator;
  private readonly snapshots: ReadOnlySnapshotService;
  private readonly reviewSnapshots: ReviewSnapshotStore;
  /**
   * What each review this process started was given to describe, from its start, so its end checks the
   * walkthrough without reading the diff again inside the runtime's event queue, and a review asked for
   * none says why. A few at most; one not here (an app restarted mid-review) is read again.
   */
  private readonly reviewIndexes = new Map<string, { base?: string; tree?: string; index: ReviewWalkthroughIndex }>();
  /** What was reverted last in each task, for its one step back. It ends with the app. */
  private readonly reverted = new Map<string, { id: string; worktreeId: string; paths: readonly string[]; before: string; after: string }>();
  /** Every message of every chat, from its storage to its agent. */
  private readonly chats: ChatService;
  /** The person's bots, where this host has any. */
  readonly bots?: BotService;
  private readonly botStores?: BotStores;
  private readonly chatTurns: ChatTurns;
  private readonly chatNames: ChatNames;
  private readonly noProjectRoot: string;
  private readonly chatLinks: ChatLinks;
  private readonly chatVersions: ChatVersions;
  private readonly turnChanges: TurnChangeCounter;
  private readonly keepAwake?: KeepAwake;
  private readonly designDrafts?: DesignDraftStore;
  /** Each Git host's delivery, by the host a repository's record names. */
  private readonly delivery: Readonly<Record<RemoteProvider, PullRequestDelivery>>;
  private readonly remoteWork: RemoteWorkService;
  private readonly appSettingsStore: AppSettingsStorage;
  private readonly externalToolResolver: ExternalToolResolver;
  private readonly openTargets: OpenTargetService;
  /** Whether Git ignores a worktree's path, asked together for one worktree. */
  private readonly ignoreChecks = new GitIgnoreChecks();
  private readonly applications: ApplicationPreviewService;
  private readonly designPreviews: DesignPreviewService;
  private readonly previewRecipeGenerator: PreviewRecipeGenerationService;
  private readonly previewEnabled: boolean;
  private readonly browserDevAgentBoundary: boolean;
  private readonly allowCandidateDesignModels: boolean;
  private readonly runtimeExecutableOverrides: Readonly<Record<string, string | undefined>>;
  private readonly runtimeOperations = new RuntimeOperationGate();
  private readonly postRunEvidenceTasks = new Map<string, Promise<void>>();
  /** A run's Git outcome decision under way: a second capture of the same run waits for it, then finds it decided. */
  private readonly outcomeDecisions = new Map<string, Promise<void>>();
  private readonly disposeAgentEventListener: () => void;
  private readonly agentProviderStartupDisabledReason?: string;
  private readonly taskActionLocks = new Map<string, TaskActionWork>();
  private readonly designCreationLocks = new Map<string, Promise<unknown>>();
  private readonly activeControlActions = new Set<Promise<unknown>>();
  private readonly activeAttachmentDrafts = new Set<string>();
  private lifecycleState: TaskManagerLifecycleState = 'NEW';
  private initWork?: Promise<void>;
  private shutdownWork?: Promise<void>;
  private appSettings: TaskManagerAppSettings = DEFAULT_TASK_MANAGER_APP_SETTINGS;

  constructor(
    private readonly store: SqliteTaskStore,
    agentCwd: string,
    events = new AppEventBus(),
    options: {
      /** Where tasks' worktrees go; the app's is `taskWorktreeRoot`. */
      worktreeRoot: string;
      /** Where the code each review read is kept; under the profile in the app. */
      reviewSnapshotRoot?: string;
      /** The empty folder of the chats without a project; under the profile in the app. */
      noProjectRoot?: string;
      gitPath?: string;
      codexPath?: string;
      acpExecutablePaths?: Partial<Record<string, string>>;
      agentCwd?: string;
      appSettingsStore: AppSettingsStorage;
      agentRuntimeAdapters?: readonly AgentRuntimeAdapter[];
      agentRuntimeStore: AgentRuntimeStore;
      taskRuntimeAccess: TaskAgentRuntimeAccess;
      defaultAgentRuntimeId?: string;
      openTargetHost?: OpenTargetHost;
      previewRecipeGenerator?: PreviewRecipeGenerationService;
      previewRoot?: string;
      /** How the preview host's process starts. */
      previewHost: PreviewHostLaunch;
      /**
       * How a call that reaches a Git host borrows its access where this host lends per call itself
       * (This computer): the dispatcher runs each such operation in it, and recovery reads an
       * interrupted delivery on GitHub as a refresh does. Unset where the host lends none.
       */
      gitHostAccess?: (op: string, input: unknown, run: () => Promise<unknown>) => Promise<unknown>;
      /**
       * GitHub's delivery on a person's server, where access comes only with a step of a page. Recovery then
       * leaves an interrupted delivery to the next step, and a new task starts from the base on GitHub, which
       * nobody pulls there.
       */
      stepDelivery?: PullRequestDelivery;
      previewOpenHost?: PreviewUrlHost;
      previewEnabled?: boolean;
      allowAgentNetworkAccess?: boolean;
      agentProviderStartupDisabledReason?: string;
      designRepositoryRoot?: string;
      designWorktreeRoot?: string;
      designSkillRoot?: string;
      designDraftStore?: DesignDraftStore;
      /** Keeps this computer awake, or lets it sleep again; absent where the host cannot. */
      keepAwake?: (on: boolean) => void;
      /** Where the host records why its own work stopped, such as a Design candidate. */
      log?: (message: string) => void;
      /** The PATH of the person's terminal, for the command of a worktree's setup. */
      loginPath?: () => Promise<string>;
      designBrowserRuntime?: PageBrowser;
      designBrowserScratchRoot?: string;
      designBrowserSocketRoot?: string;
      clientToolMcpExecutablePath: string;
      clientToolMcpServerPath: string;
      clientToolCredentialRoot?: string;
      /** Development qualification only; tests an unqualified model and its image-result path. */
      allowCandidateDesignModels?: boolean;
      /** Where connections are recorded: the profile's SQLite store; memory without one. */
      connectionStore?: ConnectionStore;
      /**
       * This computer's connections: each managed connection's home is below `root`, a key
       * connection's key is main's (`keys`), and a browser sign-in's page opens in the person's
       * browser. Absent, every turn runs on its runtime's system connection.
       */
      connections?: {
        root: string;
        keys?: ConnectionKeyAccess;
        openSignInPage?: (url: string) => Promise<void>;
      };
      /** Where the agents' programs and Design's browser are downloaded to. Without it, only what this computer has runs. */
      programsRoot?: string;
      /** The stores of the person's bots, where this host has any. */
      bots?: BotStores;
      /** Where an agent has a home for the bots, without anything of the person. */
      botHomes?: string;
      /** Builds the program of a person's own server, where this host's app can install one. */
      serverProgram?: ServerProgram;
      /** The Claude adapter that ships with the app. */
      claudeAdapter?: BundledClaudeAdapter;
    }
  ) {
    agentCwd = options.agentCwd ?? (agentCwd || process.cwd());
    this.log = options.log;
    this.readLoginPath = options.loginPath ?? (() => loginShellPath((message, error) => this.log?.(`${message} ${error instanceof Error ? error.message : String(error)}`)));
    this.browserDevAgentBoundary = options.allowAgentNetworkAccess === false;
    this.allowCandidateDesignModels = options.allowCandidateDesignModels === true;
    this.agentProviderStartupDisabledReason =
      options.agentProviderStartupDisabledReason;
    this.runtimeExecutableOverrides = builtInRuntimeExecutableOverrides(
      options.codexPath,
      options.acpExecutablePaths
    );
    this.events = events;
    this.appSettingsStore = options.appSettingsStore;
    this.externalToolResolver = new ExternalToolResolver({
      cwd: agentCwd,
      overrides: {
        git: options.gitPath
      }
    });
    this.openTargets = new OpenTargetService(options.openTargetHost);
    this.previewOpenHost = options.previewOpenHost;
    this.gitHostAccess = options.gitHostAccess;
    this.stepDelivery = options.stepDelivery;
    const previewRoot = path.join(options.previewRoot ?? process.env.TASK_MANAGER_PREVIEW_ROOT ?? path.join(store.getStorageRoot(), 'previews'), 'previewhost');
    this.applications = new ApplicationPreviewService({
      root: previewRoot,
      launch: options.previewHost,
      openHost: options.previewOpenHost,
      repositoryPath: async worktree => (await this.requireRepository(worktree.repositoryId)).path,
      previewTitle: async name => {
        const snapshot = await store.snapshot();
        const worktree = snapshot.worktrees.find(item => `tm-${item.id}` === name);
        return snapshot.tasks.find(task => task.id === worktree?.taskId)?.title ?? 'another preview';
      },
      authorizeDesign: spec => this.designPreviews.authorizes(spec),
      onApproval: name => this.previewChanged(name),
      ...(options.bots ? {
        onApproved: async ({ repositoryId }, key) => {
          await store.rememberApprovedPreview(repositoryId, key).catch((error: unknown) => options.log?.(`An approved preview was not kept: ${String(error)}`));
        },
        filesOf: async name => {
          const { worktrees, tasks } = await store.snapshot();
          const worktree = worktrees.find(item => `tm-${item.id}` === name);
          // Only a preview itself writes into the bots' own checkout, so its commit names what was started.
          return tasks.find(({ id }) => id === worktree?.taskId)?.botCheckout ? worktree?.headSha : worktree && this.reviewSnapshots.capture(worktree.worktreePath);
        }
      } : {}),
      onSettled: name => this.previewChanged(name)
    });
    this.previewEnabled = options.previewEnabled === true;
    this.designPreviews = new DesignPreviewService(store, events, () => this.applications.host(),
      options.previewRoot ?? process.env.TASK_MANAGER_PREVIEW_ROOT ?? path.join(store.getStorageRoot(), 'previews'),
      options.log ? { log: options.log } : {});
    this.agentRuntimeStore = options.agentRuntimeStore;
    const taskRuntime = options.taskRuntimeAccess;
    this.taskRuntime = taskRuntime;
    store.bindAgentRuntime(taskRuntime);
    const designOwners =
      options.designRepositoryRoot && options.designWorktreeRoot
        ? { repositoryRoot: options.designRepositoryRoot, worktreeRoot: options.designWorktreeRoot }
        : undefined;
    if (!designOwners && (options.designRepositoryRoot || options.designWorktreeRoot)) {
      throw new Error('Design Mode requires its managed repository and worktree roots together.');
    }
    this.previewRecipeGenerator =
      options.previewRecipeGenerator ?? new PreviewRecipeGenerationService();
    // The Preview agent and the bridge are wired before the orchestrator exists; they reach it lazily.
    this.previewAgent = new PreviewAgent({
      store,
      agents: { assertSideChatFilesUnchanged: (runId) => this.agents.assertSideChatFilesUnchanged(runId) },
      events,
      applications: this.applications,
      proposals: this.previewRecipeGenerator,
      requireContext: (taskId) => this.requireTaskPreviewContext(taskId),
      defaultSettings: () => this.previewAgentDefaultSettings()
    });
    this.reviews = new AgentReviewCoordinator({ store, events });
    this.serverProgram = options.serverProgram;
    this.downloads = options.programsRoot ? new ProgramDownloads({
      root: options.programsRoot,
      onChange: (id) => this.events.emit({ type: 'download.updated', scope: { kind: 'APP' }, payload: { id }, at: new Date().toISOString() }),
      ...(options.log ? { log: options.log } : {})
    }) : undefined;
    const clientToolScratchRoot = options.clientToolCredentialRoot ??
      path.join(store.getStorageRoot(), 'client-tool-credentials');
    this.clientToolBridge = new ClientToolBridge({
      executablePath: options.clientToolMcpExecutablePath,
      serverPath: options.clientToolMcpServerPath,
      scratchRoot: clientToolScratchRoot,
      runtimeStore: this.agentRuntimeStore,
      handlers: [
        {
          definition: INSPECT_DESIGN_TOOL_DEFINITION,
          call: async ({ runId, arguments: value }) => {
            try {
              const { text, image } = await this.inspectDesignForAgent({ runId, operation: parseInspectDesignOperation(value) });
              return { text, ...(image ? { images: [image] } : {}) };
            } catch (error) {
              throw new Error(safeDesignClientToolFailure(error));
            }
          }
        },
        ...this.previewAgent.handlers(),
        ...CHAT_TOOL_DEFINITIONS.map((definition) => ({
          definition,
          call: (input: ClientToolCall) => this.chatLinks.handlers().find((handler) => handler.definition.name === definition.name)!.call(input)
        })),
        ...BOT_CLIENT_TOOLS.definitions.map((definition) => ({
          definition,
          call: (input: ClientToolCall) => this.bots!.callTool(definition.name, input)
        }))
      ]
    });
    const runtimeAdapters = options.agentRuntimeAdapters ??
      createBuiltInAgentRuntimes(store, taskRuntime, this.agentRuntimeStore, events, {
        cwd: agentCwd,
        codexExecutable: options.codexPath,
        acpExecutablePaths: options.acpExecutablePaths,
        browserDevBoundary: this.browserDevAgentBoundary,
        designSkillRoot: options.designSkillRoot,
        clientToolBridge: this.clientToolBridge,
        chatTools: () => this.appSettings.agentsUseChats,
        ...(options.botHomes ? { botHomes: options.botHomes } : {}),
        // Each runtime resolves its own connections' launches, as it starts their processes.
        connectionResolver: (runtimeId) => (connectionId) => this.connections.resolverFor(runtimeId)(connectionId),
        ...(this.downloads ? { downloads: this.downloads } : {}),
        ...(options.claudeAdapter ? { claudeAdapter: options.claudeAdapter } : {})
      });
    this.codexAdapter = findCodexRuntimeAdapter(runtimeAdapters);
    this.runtimeRegistry = new AgentRuntimeRegistry(
      runtimeAdapters,
      options.defaultAgentRuntimeId ?? runtimeAdapters[0].descriptor.id
    );
      this.connections = new ConnectionService({
        store: options.connectionStore ?? new MemoryConnectionStore(),
        events,
        runtimes: this.runtimeRegistry,
        ...(options.connections?.root ? { root: options.connections.root } : {}),
        ...(options.connections?.keys ? { keys: options.connections.keys } : {}),
        ...(this.downloads ? { downloads: this.downloads } : {}),
        onDownloaded: (runtimeId) => this.restartRuntime(runtimeId),
        ...(options.connections?.openSignInPage ? { openSignInPage: options.connections.openSignInPage } : {}),
        usage: () => this.connectionUsage(),
        stopTurns: (runs) => this.stopConnectionTurns(runs),
        catalogs: {
          read: async (adapter, launch) => (await this.runtimeRegistry.readConnectionModels(adapter, launch)) === 'BUSY' ? 'BUSY' : 'READ',
          forget: (connectionId) => this.runtimeRegistry.forgetConnectionModels(connectionId)
        },
        ...(options.agentProviderStartupDisabledReason ? { providerStartupDisabledReason: options.agentProviderStartupDisabledReason } : {}),
        ...(options.log ? { log: options.log } : {})
      });
    this.agents = new AgentOrchestrator(
      store,
      this.agentRuntimeStore,
      events,
      this.runtimeRegistry,
      {
        allowNetworkAccess: options.allowAgentNetworkAccess,
        providerStartupDisabledReason: options.agentProviderStartupDisabledReason,
        allowCandidateDesignModels: this.allowCandidateDesignModels,
        ownsReadOnlySnapshot: (candidate) => this.snapshots.owns(candidate),
        concurrentTurns: () => this.appSettings.concurrentAgents,
        reviewWalkthrough: (run, review) => this.keepReviewWalkthrough(run, review),
        connections: {
          resolveConnectionId: (runtimeId, named) => this.connections.sourceFor(runtimeId, named),
          admitTurn: (input) => this.connections.admitTurn(input),
          movesSession: (session, connectionId) => this.connections.movesSession(session, connectionId),
          turnRefused: (input) => this.connections.turnRefused(input),
          turnTaken: (input) => this.connections.turnTaken(input)
        }
      }
    );
    this.promptRefiner = new PromptRefinementService((request) =>
      this.startPromptRefinementRuntimeTurn(request)
    );
    this.worktrees = new WorktreeService(options.worktreeRoot);
    // Snapshots sit beside the managed worktrees. Hosts can share a worktree root, so each
    // profile sweeps only its own snapshot directory.
    this.snapshots = new ReadOnlySnapshotService({
      root: path.join(this.worktrees.getRootDir(), 'snapshots', store.getStoreIdentity().slice(0, 16))
    });
    this.reviewSnapshots = new ReviewSnapshotStore(
      options.reviewSnapshotRoot ?? path.join(this.worktrees.getRootDir(), 'review-snapshots', store.getStoreIdentity().slice(0, 16))
    );
    this.noProjectRoot = options.noProjectRoot ?? path.join(this.worktrees.getRootDir(), 'no-project', store.getStoreIdentity().slice(0, 16));
    const subjects = new ChatSubjects((artifactId) => this.readArtifact({ artifactId }));
    this.botStores = options.bots;
    this.bots = options.bots && new BotService({
      stores: options.bots,
      work: this.botWork(),
      voice: {
        noProject: () => this.noProject(),
        voice: () => this.withRuntimeOperation(() => this.botVoice()),
        endTurn: (runId) => this.agents.interruptRun(runId, 'This turn was long enough.'),
        used: (taskId) => this.usedOfLimit(taskId),
        goOn: () => void this.chats.pumpAll(),
        deleteTalk: (taskId, write) => this.deleteBotTalk(taskId, write)
      },
      agentHomes: async () => ({
        claude: [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), ...await this.connections.homes('claude-agent-acp')],
        codex: [codexHomeOf(process.env), ...await this.connections.homes('codex')]
      }),
      browser: () => (options.designBrowserRuntime ? { missing: 'SYSTEM' } : this.lookBrowser()),
      downloadBrowser: () => this.startProgramDownload({ id: DESIGN_BROWSER }),
      // An event can be sent within a transaction. What follows from it reads and writes after that one, so it stands in none.
      onEvent: (listener) => {
        const outside = AsyncLocalStorage.snapshot();
        return events.on((event) => outside(listener, event));
      },
      keepAwake: (on) => this.keepAwake?.keepFor(on),
      changed: (update) => events.emit({ type: 'bot.updated', scope: { kind: 'APP' }, payload: update, at: new Date().toISOString() }),
      log: (line) => options.log?.(line),
      now: () => new Date()
    });
    this.chatTurns = new ChatTurns({
      store,
      agents: this.agents,
      copies: this.snapshots,
      trees: this.reviewSnapshots,
      readArtifact: (artifactId) => this.readArtifact({ artifactId }),
      withTask: (taskId, label, action) => this.withQueuedTaskAction(taskId, label, () => this.withRuntimeOperation(action)),
      awaitProgram: (runtimeId, connectionId) => this.connections.awaitProgram(runtimeId, connectionId),
      assertAgent: async (runtimeId, reads) => {
        await this.assertAgentRuntimeAvailable();
        this.assertRuntimeEnabled(runtimeId);
        const adapter = this.runtimeRegistry.require(runtimeId);
        await this.assertRuntimeAllowedInCurrentSurface(adapter);
        const support = reads && projectAgentExecutionSupport(await adapter.capabilities(), reads);
        if (support && !support.supported) throw new UserFacingError(`${support.reason} Choose another agent.`);
      },
      agentInstead: async (runtimeId, reads) => {
        if (!this.runtimeRegistry.has(runtimeId) || await this.canDo(runtimeId, reads)) return undefined;
        if (reads === 'BOT') return this.botVoice();
        const { defaultRuntimeId, defaultModel, defaultModelProvider, defaultReasoningEffort } = this.appSettings;
        if (await this.canDo(defaultRuntimeId, reads)) {
          return { runtimeId: defaultRuntimeId, model: defaultModel ?? undefined, modelProvider: defaultModelProvider ?? undefined, reasoningEffort: defaultReasoningEffort ?? undefined };
        }
        for (const { descriptor } of this.runtimeRegistry.list()) {
          if (await this.canDo(descriptor.id, reads) && await this.connections.sourceFor(descriptor.id)) return { runtimeId: descriptor.id };
        }
        return undefined;
      },
      reopen: (task) => this.reopenForMessage(task),
      setUpWorktree: (taskId, stopped) => this.setUpWorktree(taskId, stopped),
      prepareWorktree: (task) => this.prepareChatWorktree(task),
      prepareRepository: (task) => this.prepareChatRepository(task),
      refreshEvidence: (taskId) => this.refreshEvidenceInternal({ taskId }),
      settleLastTurn: (runId) => this.ensurePostRunEvidence(runId),
      leavesSession: (sessionId, settings) => this.leavesSession(sessionId, settings),
      subject: (detail, subject) => subjects.read(detail, subject),
      chatFacts: (chatId) => this.chatLinks.facts(chatId),
      preview: this.previewAgent,
      // An agent that reads in a process without the app's tools has none in a chat without a task, as in the Preview's.
      chatTools: async (runtimeId, reads) => this.appSettings.agentsUseChats &&
        (!reads || projectAgentExecutionSupport(await this.runtimeRegistry.require(runtimeId).capabilities(), 'PREVIEW_AGENT').supported),
      ...(this.bots ? { bots: this.bots } : {}),
      firstTurnStarted: (task, run, words) => this.chatNames.firstTurnStarted(task, run, words),
      pauseAfter: (run) => chatPauseAfter(run)
    });
    this.chatNames = new ChatNames({ store, runtimes: this.runtimeRegistry, events });
    this.turnChanges = new TurnChangeCounter({
      trees: this.reviewSnapshots,
      getRun: (runId) => store.getRun(runId),
      worktreePath: async (worktreeId) => (await store.getWorktree(worktreeId))?.worktreePath,
      store: async (runId, changes) => {
        const run = await this.taskRuntime.updateRun(runId, { changes }, `turn-changes:${runId}:${changes.at}`);
        this.events.emit({ type: 'run.state.updated', taskId: run.taskId, iterationId: run.iterationId, runId, worktreeId: run.worktreeId,
          payload: { changes }, at: changes.at });
      },
      changed: (run) => this.recordTurnFilesChanged(run),
      ...(options.log ? { log: options.log } : {})
    });
    // Where agents are off, the records of runs are made up: no turn works.
    if (options.keepAwake && !options.agentProviderStartupDisabledReason) {
      this.keepAwake = new KeepAwake({
        store: this.agentRuntimeStore, allowed: () => this.appSettings.keepAwake !== false, set: options.keepAwake
      });
    }
    this.chats = new ChatService({
      store, turns: this.chatTurns, events, personWrote: () => this.chatLinks.personWrote(), ...(options.log ? { log: options.log } : {})
    });
    this.chatLinks = new ChatLinks({
      store, chats: this.chats, trees: this.reviewSnapshots, events,
      readArtifact: (artifactId) => this.readArtifact({ artifactId }),
      sendToChat: (input, origin) => this.sendChatMessage(input, origin),
      enabled: () => this.appSettings.agentsUseChats,
      ...(options.log ? { log: options.log } : {})
    });
    this.chatVersions = new ChatVersions({
      store, trees: this.reviewSnapshots,
      chats: { send: (input) => this.sendChatMessage(input), stop: (input) => this.chats.stop(input) },
      goal: async (taskId, words) => this.keepGoal(await this.requireTask(taskId), words),
      quiet: (taskId) => this.untilChatIsQuiet(taskId),
      withTask: (taskId, label, action) => this.withQueuedTaskAction(taskId, label, action),
      filesChanged: async (taskId) => {
        await this.refreshEvidenceInternal({ taskId });
        this.events.emit({ type: 'task.updated', taskId, payload: await this.requireTask(taskId), at: new Date().toISOString() });
      }
    });
    if (designOwners) {
      this.designWorktrees = new WorktreeService(designOwners.worktreeRoot);
      this.designSource = new DesignSourceService({
        repositoryRoot: designOwners.repositoryRoot,
        worktreeRoot: designOwners.worktreeRoot
      });
      if (!options.designDraftStore) {
        throw new Error('Design Mode requires a Design draft store.');
      }
      this.designDrafts = options.designDraftStore;
      this.designBrowser =
        options.designBrowserRuntime ??
        createDesignBrowserRuntime({
          downloads: this.downloads,
          scratchRoot: options.designBrowserScratchRoot,
          socketRoot: options.designBrowserSocketRoot
        });
      if (!options.designBrowserRuntime) this.downloads?.needs(DESIGN_BROWSER, BROWSER_PROGRAMS);
      this.designUpdates = new DesignUpdateCoordinator({
        store,
        agents: this.agents,
        previews: this.designPreviews,
        source: this.designSource,
        browser: this.designBrowser,
        events: this.events,
        resolveExecutionSettings: async (task) => this.designExecutionSettings(task.runtimeId, task.agentSettings),
        refreshGitEvidence: (designId) => this.refreshDesignGitEvidence(designId),
        ensurePostRunEvidence: (runId) => this.ensurePostRunEvidence(runId),
        ensureDesignWorktree: (designId) => this.ensureDesignWorktree(designId),
        prepareTurn: async (detail, before) => (await this.inspectDesignSetup(detail, before)).blocker
      });
    }
    // Each platform's delivery and remote work call its API with the token each operation borrows.
    this.delivery = { GITHUB: this.stepDelivery ?? new GitHubService(), GITLAB: new GitLabService() };
    this.remoteWork = new RemoteWorkService({ GITHUB: new GitHubRemoteWork(), GITLAB: new GitLabRemoteWork() });
    this.disposeAgentEventListener = this.events.on((event) => {
      if (event.type === 'run.activity' && event.runId) this.turnChanges.touched(event.runId);
      if (event.type === 'chat.message.read' && event.scope.kind === 'TASK') {
        const { chatId, messageId } = event.payload as { chatId: string; messageId: string };
        void this.chats.read(event.scope.taskId, chatId, messageId).catch(() => undefined);
      }
      if (event.type === 'chat.named' && event.scope.kind === 'TASK') {
        const { sessionId, name } = event.payload as { sessionId: string; name: string };
        void this.chatNames.take(event.scope.taskId, sessionId, name).catch(() => undefined);
      }
      // An agent that asks the person gives its place to the next one.
      if (event.type === 'interaction.updated') void this.chats.pumpAll();
      if (event.type === 'run.terminal' && event.runId) {
        this.trackPostRunEvidence(event.runId);
        void this.designUpdates?.handleRunTerminal(event.runId).catch(() => undefined);
        this.scheduleDeferredCodexRuntimeRestart(event.runId);
      }
    });
  }

  /**
   * Opens the stores, then recovers what an earlier process left (CRASH_RECOVERY.md). `opened` is
   * called between the two: from then on a read that needs only the stores can be answered, while
   * recovery still asks Git, the remotes and the agents' programs.
   */
  init(opened?: () => void): Promise<void> {
    if (this.lifecycleState === 'READY') return Promise.resolve();
    if (this.initWork) return this.initWork;
    if (
      this.lifecycleState === 'SHUTTING_DOWN' ||
      this.lifecycleState === 'STOPPED'
    ) {
      return Promise.reject(new UserFacingError('Task Monki is closing.'));
    }
    this.lifecycleState = 'INITIALIZING';
    const work = this.withRuntimeLifecycleChange(() => this.initializeInternal(opened))
      .then(() => {
        this.assertInitializing();
        this.lifecycleState = 'READY';
        // From here on: until recovery ends, a run's record can be of a turn that ended with the last process.
        this.keepAwake?.start();
        // What was read meanwhile is read again: recovery changed records without an event for each.
        this.events.emit({ type: 'projection.updated', scope: { kind: 'APP' }, payload: {}, at: new Date().toISOString() });
        // Once ready, since a Disconnect a stop cut short stops turns as Stop does: it finishes,
        // and each runtime's own login is checked once. Nothing waits on either.
        this.connectionStartup = this.connections.startup()
          .catch((error: unknown) => this.log?.(`Connections did not finish starting: ${error instanceof Error ? error.message : String(error)}`));
      })
      .catch((error: unknown) => {
        if (this.lifecycleState === 'INITIALIZING') {
          this.lifecycleState = 'NEW';
        }
        throw error;
      })
      .finally(() => {
        if (this.initWork === work) this.initWork = undefined;
      });
    this.initWork = work;
    return work;
  }

  private async initializeInternal(opened?: () => void): Promise<void> {
    let designDrafts: DesignDraftRecord[] = [];
    if (this.designDrafts) {
      await this.designDrafts.init();
      designDrafts = await this.designDrafts.list();
    }
    const attachmentDraftIds = designDrafts.flatMap((draft) =>
      draft.attachmentDraftId ? [draft.attachmentDraftId] : []
    );
    if (attachmentDraftIds.length > 0) this.store.retainAttachmentDrafts(attachmentDraftIds);
    await this.downloads?.clean();
    await this.agentRuntimeStore.init();
    this.assertInitializing();
    await this.clientToolBridge.recover();
    this.assertInitializing();
    await this.store.init();
    this.assertInitializing();
    await this.chats.recover();
    await this.endLostSetups();
    this.assertInitializing();
    await this.reconcileOrphanedTaskRuntime();
    this.assertInitializing();
    if (this.designDrafts) {
      await this.reconcileDesignDrafts(designDrafts);
    }
    this.assertInitializing();
    this.codexAdapter?.setClientToolHandler((input) => this.clientToolBridge.invoke(input));
    this.appSettings = await this.loadBoundarySafeAppSettings();
    this.assertInitializing();
    // Connections' records, before any turn: no provider starts for them.
    await this.connections.init();
    this.assertInitializing();
    await this.assertRuntimeEnablementValid(this.appSettings);
    this.assertInitializing();
    // Nothing above runs a program. Everything below may, so it holds no read of the stores.
    opened?.();
    if (this.designSource) {
      const stored = await this.store.snapshot();
      await this.designSource.reconcileOrphanedRepositories(stored.repositories);
      this.assertInitializing();
    }
    if (this.designBrowser) {
      await this.designBrowser.recover()
        .catch((error: unknown) => this.log?.(`Design's browser was not cleaned up: ${error instanceof Error ? error.message : String(error)}`));
      this.assertInitializing();
    }
    await this.applyRuntimeSettings({
      updateAgentRuntimeIds: this.runtimeRegistry
        .list()
        .map((adapter) => adapter.descriptor.id)
    });
    this.assertInitializing();
    if (this.previewEnabled) {
      await this.applications.init();
      await this.designPreviews.init();

    }
    if (!this.agentProviderStartupDisabledReason) {
      await this.reconcileTaskStateOnStartup();
      this.assertInitializing();
    }
    await this.agents.initialize(
      [this.appSettings.defaultRuntimeId],
      new Set(this.appSettings.disabledRuntimeIds)
    );
    this.assertInitializing();
    // Snapshots are process-owned. Read-only turn recovery above has verified the ones
    // it needed; none survives into this process.
    await this.sweepSnapshotsOnStartup().catch(() => undefined);
    this.assertInitializing();
    if (this.agentProviderStartupDisabledReason) return;
    const snapshot = await this.store.snapshot();
    this.assertInitializing();
    const recoveryTaskIds = new Set(
      snapshot.runs
        .filter((run) => run.recoveryState !== 'NONE')
        .map((run) => run.taskId)
    );
    await Promise.all(
      [...recoveryTaskIds].map((taskId) =>
        this.refreshEvidenceInternal({ taskId }).catch(() => undefined)
      )
    );
    this.assertInitializing();
    const recovered = await this.store.snapshot();
    // Every completed turn whose Git outcome the last process did not record is decided now.
    const undecidedImplementationRuns = recovered.tasks.flatMap((task) => {
      const run = recovered.runs.find((candidate) => candidate.id === task.currentRunId);
      return run && isImplementationRunMode(run.mode) && run.status === 'COMPLETED' && task.workflowPhase === 'IN_PROGRESS' &&
        !recovered.events.some((event) => event.runId === run.id && event.type === 'IMPLEMENTATION_OUTCOME_READY') ? [run.id] : [];
    });
    await Promise.allSettled(
      undecidedImplementationRuns.map((runId) =>
        this.ensurePostRunEvidence(runId)
      )
    );
    this.assertInitializing();
    await this.reconcileDesignWorkspaces();
    this.assertInitializing();
    await this.designUpdates?.recoverSourceActions();
    this.assertInitializing();
    await this.designUpdates?.recover();
    this.assertInitializing();
  }

  private async reconcileOrphanedTaskRuntime(): Promise<void> {
    const [storedTaskIds, runtimeState] = await Promise.all([
      this.store.listTaskIds(),
      this.agentRuntimeStore.snapshot()
    ]);
    const taskIds = new Set(storedTaskIds);
    const orphanedTaskIds = new Set<string>();
    for (const record of [...runtimeState.sessions, ...runtimeState.runs]) {
      if (record.owner.kind === 'TASK' && !taskIds.has(record.owner.taskId)) {
        orphanedTaskIds.add(record.owner.taskId);
      }
    }
    for (const taskId of orphanedTaskIds) {
      await this.agentRuntimeStore.purgeTask(taskId);
    }
  }

  private async reconcileTaskStateOnStartup(): Promise<void> {
    const snapshot = await this.store.snapshot();
    for (const task of snapshot.tasks) {
      const worktree = snapshot.worktrees.find(
        (candidate) => candidate.id === task.currentWorktreeId
      );
      if (!worktree || ['REMOVED', 'REMOVING'].includes(worktree.status)) {
        continue;
      }
      // The Design owner completes interrupted initial workspace creation.
      if (task.kind === 'DESIGN' && worktree.status === 'CREATING') continue;
      const repository = snapshot.repositories.find(
        (candidate) => candidate.id === worktree.repositoryId
      );
      if (!repository || repository.status !== 'AVAILABLE') {
        if (worktree.status === 'CREATING') {
          await this.store.updateWorktree(
            {
              ...worktree,
              status: 'ERROR',
              error:
                'Task Monki closed before the worktree was ready, and the project is missing.',
              updatedAt: new Date().toISOString()
            },
            'WORKTREE_FAILED'
          );
        }
        continue;
      }

      let storedWorktree: WorktreeRecord;
      try {
        const worktreeOwner =
          task.kind === 'DESIGN' ? this.requireDesignWorktrees() : this.worktrees;
        const verified = await worktreeOwner.verify(worktree, repository.path);
        storedWorktree = sameWorktreeObservation(worktree, verified)
          ? worktree
          : await this.store.updateWorktree(verified, 'WORKTREE_VERIFIED');
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        try {
          await this.store.recordRepositoryPreflight(
            repository.id,
            await validateRepositoryPath(repository.path)
          );
        } catch {
          // The worktree error remains authoritative for this task even if the
          // repository observation cannot be published atomically.
        }
        await this.store.updateWorktree(
          {
            ...worktree,
            status: 'ERROR',
            error:
              worktree.status === 'CREATING'
                ? `The worktree could not be finished after a restart: ${detail}`
                : `The worktree could not be read after a restart: ${detail}`,
            updatedAt: new Date().toISOString()
          },
          'WORKTREE_FAILED'
        );
        continue;
      }
      if (storedWorktree.status !== 'PRESENT') continue;

      try {
        await this.refreshEvidenceInternal(
          { taskId: task.id },
          {
            persistOnlyIfChanged: true,
            verifiedWorktree: storedWorktree
          }
        );
      } catch {
        continue;
      }
      if (this.stepDelivery) continue;
      // What an interrupted delivery left is read on GitHub with the access a refresh borrows here.
      const asRefresh = <T>(work: () => Promise<T>) => this.borrowing('refreshGitHub', { taskId: task.id }, work);
      await asRefresh(() => this.reconcilePendingBranchPublication(task, storedWorktree)).catch(
        () => undefined
      );
      try {
        await asRefresh(() => this.reconcilePendingPullRequest(task, storedWorktree));
      } catch (error) {
        await this.recordGitHubSyncFailure(task, storedWorktree, 'pull-request-recovery', error);
      }
    }
  }

  private async reconcilePendingBranchPublication(
    task: Task,
    worktree: WorktreeRecord
  ): Promise<BranchPublicationRecord | undefined> {
    const snapshot = await this.store.snapshot();
    const latestPublication = latestForIteration(
      snapshot.branchPublications,
      worktree.iterationId,
      'updatedAt'
    );
    const latestRequest = latestEventForIteration(
      snapshot,
      task.id,
      worktree.iterationId,
      'BRANCH_PUBLISH_REQUESTED'
    );
    const hasPendingAttempt =
      latestPublication?.status === 'PUSHING' ||
      latestPublication?.status === 'AMBIGUOUS' ||
      Boolean(
        latestRequest &&
          (!latestPublication ||
            latestRequest.receivedAt > latestPublication.updatedAt)
      );
    if (!hasPendingAttempt) return undefined;

    const latestRepository = latestForIteration(
      snapshot.githubRepositories,
      worktree.iterationId,
      'checkedAt'
    );
    const observed = recordablePublication(await reconcileBranchPublication({
      task,
      worktree,
      remoteName:
        latestPublication?.remoteName ??
        latestRepository?.remoteName ??
        'origin',
      expectedHeadSha: latestPublication?.headSha,
      remoteUrl: await recordedPushTarget(worktree, latestPublication),
      // A push to an opened pull request went to that request's branch, last seen at its recorded head.
      remoteBranch: latestPublication && latestPublication.branchName !== worktree.branchName
        ? latestPublication.branchName : undefined,
      // Recorded when the push was requested, or by the push before it; a later observation could be the push itself.
      previousRemoteSha: latestPublication?.previousRemoteSha ??
        lastPushedHead(snapshot.branchPublications, task.id, latestPublication?.branchName ?? worktree.branchName),
      failureDetail:
        originalBranchPublishFailure(latestPublication) ??
        (!latestPublication
          ? 'The earlier publication request did not persist its attempted head.'
          : undefined)
    }));
    if (
      latestPublication &&
      sameBranchPublicationObservation(latestPublication, observed)
    ) {
      return latestPublication;
    }
    const stored = await this.store.recordBranchPublication(observed);
    this.emitGitHubUpdate(task.id, worktree, stored);
    return stored;
  }

  private async reconcilePendingBranchPublicationBeforeMutation(
    task: Task,
    worktree: WorktreeRecord
  ): Promise<BranchPublicationRecord | undefined> {
    const reconciled = await this.reconcilePendingBranchPublication(
      task,
      worktree
    );
    if (reconciled?.status === 'AMBIGUOUS') {
      throw publicationFailed(reconciled);
    }
    return reconciled;
  }

  private async reconcilePendingPullRequest(
    task: Task,
    worktree: WorktreeRecord
  ): Promise<PullRequestSnapshotRecord | undefined> {
    const snapshot = await this.store.snapshot();
    const request = latestEventForIteration(
      snapshot,
      task.id,
      worktree.iterationId,
      'PR_CREATE_REQUESTED'
    );
    const latest = latestForIteration(
      snapshot.pullRequests,
      worktree.iterationId,
      'observedAt'
    );
    if (!request || (latest && latest.observedAt >= request.receivedAt)) {
      return undefined;
    }
    const delivery = await this.deliveryFor(task);
    const sync = await delivery.findOpenPullRequest(worktree, await this.deliveryTarget(task, worktree, delivery.provider));
    if (!sync) return undefined;
    const pullRequest = await this.store.recordPullRequestSync(sync);
    this.emitGitHubUpdate(task.id, worktree, pullRequest);
    const currentTask = await this.requireTask(task.id);
    if (
      ['OPEN_DRAFT', 'OPEN_READY'].includes(pullRequest.status) &&
      ['READY', 'IN_PROGRESS', 'REVIEW'].includes(currentTask.workflowPhase)
    ) {
      await this.store.transitionTask(
        task.id,
        'IN_REVIEW',
        'GitHub confirmed a matching open pull request after restart.'
      );
    }
    return pullRequest;
  }

  async getAppSettings(): Promise<TaskManagerAppSettings> {
    this.appSettings = await this.loadBoundarySafeAppSettings();
    return structuredClone(this.appSettings);
  }

  saveAgentProfile(input: SaveAgentProfileRequest): Promise<TaskManagerAppSettings> {
    return this.withControlAction(async () => {
      this.appSettings = await this.appSettingsStore.saveAgentProfile(input);
      return structuredClone(this.appSettings);
    });
  }

  deleteAgentProfile(profileId: string): Promise<TaskManagerAppSettings> {
    return this.withControlAction(async () => {
      this.appSettings = await this.appSettingsStore.deleteAgentProfile(profileId);
      return structuredClone(this.appSettings);
    });
  }

  updateAppSettings(
    input: UpdateAppSettingsRequest
  ): Promise<TaskManagerAppSettings> {
    return this.withControlAction(async () => {
      // A computer that got its Git during the setup has its bot before the app opens on it.
      if (input.firstLaunchSetupCompleted) await this.bots?.ensureMain();
      const settings = await this.updateAppSettingsInternal(input);
      // With more places, what waits for one goes out.
      if (input.concurrentAgents !== undefined) void this.chats.pumpAll();
      this.keepAwake?.settle();
      return settings;
    });
  }

  private async updateAppSettingsInternal(
    input: UpdateAppSettingsRequest
  ): Promise<TaskManagerAppSettings> {
    return this.withRuntimeLifecycleChange(() =>
      this.updateAppSettingsLocked(input)
    );
  }

  private async updateAppSettingsLocked(
    input: UpdateAppSettingsRequest
  ): Promise<TaskManagerAppSettings> {
    const current = await this.appSettingsStore.get();
    for (const runtimeId of [
      input.defaultRuntimeId,
      input.promptRefinementRuntimeId,
      input.previewRecipeGenerationRuntimeId,
      input.reviewRuntimeId
    ]) {
      if (runtimeId) {
        const adapter = this.runtimeRegistry.require(runtimeId);
        if (this.browserDevAgentBoundary) {
          assertBrowserDevRuntimeIsolation(
            adapter.descriptor,
            await adapter.capabilities()
          );
        }
      }
    }
    if (input.promptRefinementRuntimeId) {
      const adapter = this.runtimeRegistry.require(input.promptRefinementRuntimeId);
      const capabilities = await adapter.capabilities();
      const support = projectAgentExecutionSupport(
        capabilities,
        'PROMPT_REFINEMENT'
      );
      if (!support.supported) throw new UserFacingError(support.reason);
    }
    if (input.reviewRuntimeId) {
      const adapter = this.runtimeRegistry.require(input.reviewRuntimeId);
      const capabilities = await adapter.capabilities();
      const support = projectAgentExecutionSupport(capabilities, 'REVIEW');
      if (!support.supported) throw new UserFacingError(support.reason);
    }
    for (const [runtimeId, options] of Object.entries(input.runtimeOptions ?? {})) {
      this.assertDeclaredOptions(this.runtimeRegistry.require(runtimeId).descriptor, options);
    }
    const prospective = mergeAppSettings(current, input);
    await this.assertRuntimeEnablementValid(prospective, current);
    if (
      input.previewRecipeGenerationRuntimeId !== undefined ||
      input.previewRecipeGenerationModel !== undefined ||
      input.previewRecipeGenerationModelProvider !== undefined
    ) {
      const runtimeId =
        prospective.previewRecipeGenerationRuntimeId ?? prospective.defaultRuntimeId;
      await resolvePreviewAgentExecution(this.runtimeRegistry.require(runtimeId), {
        runtimeId,
        model: prospective.previewRecipeGenerationModel ?? undefined,
        modelProvider: prospective.previewRecipeGenerationModelProvider ?? undefined
      });
    }
    const newlyDisabledRuntimeIds = prospective.disabledRuntimeIds.filter(
      (runtimeId) => !current.disabledRuntimeIds.includes(runtimeId)
    );
    const newlyEnabledRuntimeIds = current.disabledRuntimeIds.filter(
      (runtimeId) => !prospective.disabledRuntimeIds.includes(runtimeId)
    );
    const stoppedRuntimeIds: TaskManagerAppSettings['disabledRuntimeIds'] = [];
    try {
      for (const runtimeId of newlyDisabledRuntimeIds) {
        stoppedRuntimeIds.push(runtimeId);
        await this.runtimeRegistry.require(runtimeId).shutdown();
      }
      this.appSettings = await this.appSettingsStore.update(input);
    } catch (cause) {
      const recoveryFailures = await this.runtimeRegistry.initialize(stoppedRuntimeIds);
      if (recoveryFailures.length > 0) {
        throw new AggregateError(
          [cause, ...recoveryFailures.map((failure) => failure.error)],
          'The agent could not be turned off.'
        );
      }
      throw cause;
    }
    const affectsRuntimeAvailability = input.disabledRuntimeIds !== undefined;
    const updatedAgentRuntimeIds = [...new Set([...Object.keys(input.runtimeExecutablePaths ?? {}), ...Object.keys(input.runtimeOptions ?? {})])];
    const runtimeConfigurationChanged = updatedAgentRuntimeIds.length > 0;
    if (input.externalExecutables || runtimeConfigurationChanged) {
      try {
        await this.applyRuntimeSettings({
          updateAgentRuntimeIds: updatedAgentRuntimeIds,
          activeRuntimeIds: await this.activeAgentRuntimeIds()
        });
      } catch {
        // The setting is still saved; provider/tool status reports the runtime failure.
      }
    }
    await Promise.allSettled(Object.keys(input.runtimeExecutablePaths ?? {}).map((runtimeId) => this.connections.recheckRuntime(runtimeId)));
    await this.initializeEnabledRuntimes(newlyEnabledRuntimeIds);
    if (affectsRuntimeAvailability || runtimeConfigurationChanged) {
      this.events.emit({
        type: 'runtime.updated',
        scope: { kind: 'APP' },
        payload: await this.getAgentRuntimeCatalogUnlocked(),
        at: new Date().toISOString()
      });
    }
    return structuredClone(this.appSettings);
  }

  async getExternalToolStatus(): Promise<ExternalToolStatusReport> {
    this.appSettings = await this.appSettingsStore.get();
    return this.externalToolResolver.getStatus(this.appSettings.externalExecutables);
  }

  /** Opens the system's installer for Git, and says with `tool.updated` once Git runs. Asked again, the watch under way goes on. */
  async installGit(): Promise<void> {
    if ((await this.getExternalToolStatus()).tools.git.install?.kind !== 'SYSTEM_DIALOG') return;
    await openAppleToolsInstaller();
    const ends = Date.now() + GIT_INSTALL_MS;
    this.gitWatch ??= setInterval(() => void this.watchGit(ends), GIT_WATCH_MS).unref();
  }

  private async watchGit(ends: number): Promise<void> {
    if (Date.now() < ends && (await this.getExternalToolStatus()).tools.git.status !== 'ok') return;
    clearInterval(this.gitWatch);
    this.gitWatch = undefined;
    this.events.emit({ type: 'tool.updated', scope: { kind: 'APP' }, payload: null, at: new Date().toISOString() });
  }

  async testExternalTool(input: TestExternalToolRequest): Promise<ExternalToolProbeResult> {
    this.appSettings = await this.appSettingsStore.get();
    return this.externalToolResolver.probe(
      input.tool,
      this.appSettings.externalExecutables,
      input
    );
  }

  async inspectOpenTarget(input: InspectOpenTargetRequest): Promise<OpenTargetInspection> {
    return this.openTargets.inspect(input, this.openTargetContext());
  }

  async executeOpenTargetAction(
    input: ExecuteOpenTargetActionRequest
  ): Promise<OpenTargetActionResult> {
    return this.withControlAction(() => this.executeOpenTargetActionInternal(input));
  }

  private async executeOpenTargetActionInternal(
    input: ExecuteOpenTargetActionRequest
  ): Promise<OpenTargetActionResult> {
    return this.openTargets.execute(input, this.openTargetContext());
  }

  /** A text file in a task's worktree, read only, for the unchanged lines around a captured change. */
  async readWorktreeFile(input: ReadWorktreeFileRequest): Promise<WorktreeFileRead> {
    return this.openTargets.readWorktreeFile(input, this.openTargetContext());
  }

  private openTargetContext() {
    return {
      getRepository: (id: string) => this.store.getRepository(id),
      getWorktree: (id: string) => this.store.getWorktree(id),
      getPreviewSource: async (target: Extract<OpenTargetRef, { type: 'previewSource' }>) => {
        const worktree = await this.applicationWorktree(target.taskId);
        const status = await (await this.applications.host()).get(this.applications.name(worktree));
        const attempt = [status.active, status.candidate, status.latest, ...(status.history ?? [])]
          .find(candidate => candidate?.id === target.attemptId);
        if (!attempt) throw new Error('The preview attempt does not belong to this task.');
        const source = Number.isInteger(target.sourceIndex) && target.sourceIndex >= 0
          ? attempt.sources[target.sourceIndex] : undefined;
        if (!source) throw new UserFacingError('The preview source is unavailable.');
        return source;
      },
      gitIgnores: (worktreePath: string, relativePath: string) => this.ignoreChecks.ignores(worktreePath, relativePath)
    };
  }

  /** Adds a folder with a Git checkout, whatever its remotes. */
  async addRepository(repositoryPath: string): Promise<Repository> {
    const preflight = await validFolder(repositoryPath);
    const repository = await this.store.addRepository(preflight);
    this.emitRepositoryUpdate(repository);
    return repository;
  }

  planFolder({ path: folder }: { path: string }): Promise<FolderPlan> {
    return planFolder(folder);
  }

  setUpGit(input: SetUpGitRequest): Promise<string> {
    return this.withControlAction(() => setUpGit(input, this.appSettings.commitIdentity));
  }

  readProjectPlace(): Promise<string> {
    return this.withControlAction(async () => {
      const { repositories, tasks } = await this.store.snapshot();
      return projectPlace(repositories, tasks);
    });
  }

  /** The folder and its commit first, then the repository, then the chat: a step that fails leaves what the next try takes up. */
  createProject(input: CreateProjectRequest): Promise<Repository> {
    return this.withControlAction(async () => {
      const folder = await makeProjectFolder(String(input.path ?? ''), this.appSettings.commitIdentity);
      const repository = await this.addRepository(folder);
      if (input.taskId) await this.makeTalkTask({ taskId: input.taskId, repositoryId: repository.id });
      return repository;
    });
  }

  getGitHubRepository(input: GetGitHubRepositoryRequest): Promise<Repository> {
    return this.withControlAction(async () => {
      const repository = gitHubName(input.repository).join('/');
      const { repositories, tasks } = await this.store.snapshot();
      return this.addRepository(await checkOutGitHubRepository(repository, projectPlace(repositories, tasks), (percent) => this.events.emit({
        type: 'repository.arriving', scope: { kind: 'APP' }, payload: { repository, percent } satisfies RepositoryArriving, at: new Date().toISOString()
      })));
    });
  }

  /** The empty folder of the chats without a project, whole, and its record. */
  async noProject(): Promise<Repository> {
    await keepNoProjectFolder(this.noProjectRoot);
    return this.store.addRepository(await validFolder(this.noProjectRoot), { noProject: true });
  }

  async getRepositoryImpact(repositoryId: string): Promise<RepositoryImpact> {
    await this.requireRepository(repositoryId);
    return selectRepositoryImpact(await this.store.snapshot(), repositoryId);
  }

  async disconnectRepository(input: DisconnectRepositoryRequest): Promise<Repository> {
    if (!input.confirmed) {
      throw new Error('Repository disconnect requires explicit confirmation.');
    }
    const impact = await this.getRepositoryImpact(input.repositoryId);
    if (impact.blockingReason) {
      throw new UserFacingError(impact.blockingReason);
    }
    const repository = await this.store.disconnectRepository(input.repositoryId);
    this.emitRepositoryUpdate(repository);
    return repository;
  }

  async reconnectRepository(input: ReconnectRepositoryRequest): Promise<Repository> {
    const existing = await this.requireRepository(input.repositoryId);
    if (existing.status === 'AVAILABLE') {
      throw new UserFacingError('Disconnect the project before changing its path.');
    }
    const impact = selectRepositoryImpact(await this.store.snapshot(), existing.id);
    if (impact.blockingReason) {
      throw new UserFacingError(impact.blockingReason);
    }
    const repository = await this.store.recordRepositoryPreflight(existing.id, await validFolder(input.path));
    this.emitRepositoryUpdate(repository);
    return repository;
  }

  async refreshRepository(repositoryId: string): Promise<Repository> {
    const existing = await this.requireRepository(repositoryId);
    if (existing.status === 'DISCONNECTED') {
      throw new UserFacingError('Reconnect the project first.');
    }
    const repository = await this.store.recordRepositoryPreflight(
      existing.id,
      await validateRepositoryPath(existing.path)
    );
    this.emitRepositoryUpdate(repository);
    return repository;
  }

  async createBoard(input: CreateBoardRequest): Promise<Board> {
    const board = await this.store.createBoard(input);
    this.emitBoardUpdate('board.updated', board);
    return board;
  }

  async updateBoard(input: UpdateBoardRequest): Promise<Board> {
    const board = await this.store.updateBoard(input);
    this.emitBoardUpdate('board.updated', board);
    return board;
  }

  async deleteBoard(boardId: string): Promise<void> {
    await this.store.deleteBoard(boardId);
    this.emitBoardUpdate('board.deleted', { id: boardId });
  }

  async getAgentRuntimeCatalog() {
    return this.withRuntimeOperation(() => this.getAgentRuntimeCatalogUnlocked());
  }

  /** Settings › Agents: each connection and its state, checked against its runtime when the page opens (`check`). */
  async listConnections(input?: ListConnectionsRequest): Promise<ConnectionSummary[]> {
    return this.connections.list({ check: input?.check === true });
  }

  /** What each agent, and Design, still downloads on this computer. */
  async listProgramDownloads(): Promise<ProgramDownloadStates> {
    return this.downloads?.states() ?? {};
  }

  /** Starts a download; `download.updated` says how it goes, and an agent's connections are checked on it once it ended. */
  async startProgramDownload(input: ProgramDownloadRequest): Promise<void> {
    if (!this.downloads?.state(input.id)) return;
    const ended = input.id === DESIGN_BROWSER ? this.downloads.download(input.id) : this.connections.download(input.id);
    void ended.catch(() => undefined);
  }

  /** Does on GitHub what a person's server asks for in a step of its page, in the loan for its repository. */
  answerServerStep({ repository, branches, method, ask }: ServerStepDelivery): Promise<unknown> {
    const [owner, name] = gitHubName(repository);
    return stepDelivery({ owner, name }, branches)(method, ask);
  }

  /** The program of a server, as one archive that main sends there and removes. */
  async buildServerProgram(system: ServerSystem): Promise<string> {
    if (!this.serverProgram) throw new Error('This host builds no program for a server.');
    return this.serverProgram.build(system);
  }

  async cancelProgramDownload(input: ProgramDownloadRequest): Promise<void> {
    await this.downloads?.cancel(input.id);
  }

  /** Starts a plan connection's sign-in in its own home; a browser sign-in's page opens in the person's browser. */
  async startConnectionSignIn(input: StartConnectionSignInRequest): Promise<ConnectionSummary> {
    return this.connections.startSignIn(input);
  }

  /** A code pasted from the sign-in page, which goes only to that sign-in's process. */
  async submitConnectionCode(input: SubmitConnectionCodeRequest): Promise<ConnectionSummary> {
    return this.connections.submitCode(input);
  }

  async cancelConnectionSignIn(input: CancelConnectionSignInRequest): Promise<ConnectionSummary> {
    return this.connections.cancelSignIn(input);
  }

  /** Stops the connection's turns as Stop does, holds their tasks' queues and signs it out; its home stays. */
  async disconnectConnection(input: ConnectionIdRequest): Promise<ConnectionSummary> {
    return this.connections.disconnect(input.connectionId);
  }

  /** Removes a connection's home, where no unarchived task has a session on it. */
  async forgetConnection(input: ConnectionIdRequest): Promise<ConnectionSummary> {
    return this.connections.forget(input.connectionId);
  }

  /** Each provider's active source: what a turn that names no connection runs on. */
  async getActiveConnections(): Promise<ActiveConnections> {
    return this.connections.activeSources();
  }

  /**
   * Chooses a provider's active source: one of its connections, or `system:<runtime>`, the
   * person's own login. It does not sign in; a task's next turn runs on it, in a new session.
   */
  async setActiveConnection(input: SetActiveConnectionRequest): Promise<ActiveConnections> {
    return this.connections.setActiveSource(input?.runtimeId, input?.connectionId);
  }

  private usageOf(runtimeId: AgentRuntimeId, connectionId: string): Pick<ConnectionCatalog, 'usage'> {
    const windows = this.runtimeRegistry.has(runtimeId) ? this.runtimeRegistry.require(runtimeId).usageWindows?.(connectionId) : undefined;
    return windows?.length ? { usage: [...windows] } : {};
  }

  /**
   * The picker's models, by connection, each with whether a turn can start on it now: a
   * managed connection's from its own state, kept from its last start and never read by starting
   * its process; a system connection's from its runtime's catalog and readiness, as the picker read
   * them before.
   */
  async getConnectionCatalog(): Promise<ConnectionCatalog[]> {
    return this.withRuntimeOperation(() => this.getConnectionCatalogUnlocked());
  }

  private async getConnectionCatalogUnlocked(): Promise<ConnectionCatalog[]> {
    const [summaries, runtimeCatalog] = await Promise.all([this.connections.list(), this.getAgentRuntimeCatalogUnlocked()]);
    const kept = new Map(this.runtimeRegistry.getConnectionCatalogs().map((catalog) => [catalog.connectionId, catalog]));
    const managed = summaries
      .filter((summary) => summary.kind !== 'system' && this.runtimeRegistry.has(summary.runtimeId))
      .map((summary): ConnectionCatalog => {
        const role = roleReadiness(this.appSettings, this.runtimeRegistry.require(summary.runtimeId).descriptor);
        const readiness = role.ready ? this.connections.readiness(summary) : { startable: false, unavailableReason: role.reason };
        return {
          ...(kept.get(summary.id) ?? { connectionId: summary.id, runtimeId: summary.runtimeId, models: [] }),
          state: summary.state,
          ...this.usageOf(summary.runtimeId, summary.id),
          ...readiness
        };
      });
    const system = runtimeCatalog.runtimes.flatMap((runtime): ConnectionCatalog[] => {
      const runtimeId = runtime.preflight.runtime.id;
      const connectionId = systemConnectionId(runtimeId);
      const own = summaries.find((summary) => summary.id === connectionId);
      const readiness = runtime.preflight.readiness;
      // A turn on the own login, once connected, waits for its agent's download.
      const waits = own?.state === 'connected' && this.downloads?.state(runtimeId) !== undefined;
      return [{
        connectionId,
        runtimeId,
        models: runtime.models.map((model) => ({ ...model, connectionId })),
        refreshedAt: runtime.refreshedAt,
        ...this.usageOf(runtimeId, connectionId),
        state: own?.state ?? (readiness.canStart ? 'connected' : 'disconnected'),
        startable: readiness.canStart || waits,
        ...(readiness.canStart || waits ? {} : { unavailableReason: readiness.detail ?? readiness.summary })
      }];
    });
    return [...managed, ...system];
  }

  /**
   * Main keeps a key the person added through the desktop's own bridge: the host checks it
   * once by its runtime's account reading. Not an operation: no key crosses the host's port.
   */
  async connectionKeyAdded(connectionId: string): Promise<ConnectionSummary> {
    return this.connections.keyAdded(connectionId);
  }

  /**
   * Whether a stop would spoil something: a turn that runs or asks, or a message that would go out by
   * itself, which is held after a restart. One that is held already loses nothing.
   */
  async hasWork(): Promise<boolean> {
    const [runtime, tasks] = await Promise.all([this.agentRuntimeStore.snapshot(), this.store.snapshot()]);
    return runtime.runs.some(({ status }) => isTurnUnderWay(status) && status !== 'RECOVERY_REQUIRED') || waitingInOrder(tasks.chatMessages).length > 0;
  }

  /** The ports of this computer that the person's browser may reach from another: a running preview's, and a sign-in's. */
  async browserPorts(): Promise<number[]> {
    return [...this.connections.signInPorts(), ...await this.applications.ports()];
  }

  /** Each connection's turns now, and the unarchived tasks with a session on it. */
  private async connectionUsage() {
    const [runtime, tasks] = await Promise.all([this.agentRuntimeStore.snapshot(), this.store.snapshot()]);
    const phases = new Map(tasks.tasks.map((task) => [task.id, task.workflowPhase as string]));
    return connectionUsage(runtime, (taskId) => phases.get(taskId));
  }

  /** Disconnect stops a connection's turns as Stop does: a task's holds its queue. */
  /**
   * Disconnect stops a connection's turns as each owner's Stop does: a task's as the task's
   * Stop, holding its queue; a refinement's by its own cancel; a Preview recipe turn
   * by its runtime turn's interruption, which its workflow then settles.
   */
  private async stopConnectionTurns(runs: ReadonlyArray<RunningConnectionRun>): Promise<void> {
    for (const run of runs) {
      try {
        if (run.taskId) {
          await this.cancelRun({ runId: run.runId });
          continue;
        }
        if (run.ownerKind === 'PROMPT_REFINEMENT' && run.requestId) await this.cancelPromptRefinement({ requestId: run.requestId });
        const attempt = (this.connectionStops.get(run.runId) ?? 0) + 1;
        this.connectionStops.set(run.runId, attempt);
        await this.withRuntimeOperation(() => this.agents.interruptTurn(run.runId, 'The AI account was disconnected.', `connection-disconnect:${run.runId}:${attempt}`));
      } catch (error) {
        this.log?.(`Disconnect could not stop run ${run.runId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Bounded: only the runs of Disconnects under way are counted.
    if (this.connectionStops.size > 256) this.connectionStops.clear();
  }

  /**
   * A turn's connection, admitted before anything starts. A refused one holds the task's
   * queued messages, as an expired connection does: none would reach the agent.
   */
  /**
   * Whether a turn's connection or account is not its session's: such a turn starts a new session,
   * and its prompt is the handoff's. A switched active source applies from each task's next turn this way.
   */
  private async leavesSession(sessionId: string | undefined, settings: AgentExecutionSettings): Promise<boolean> {
    const session = sessionId ? await this.taskRuntime.getAgentSession(sessionId) : undefined;
    if (!session) return false;
    return this.connections.movesSession(session, await this.connections.sourceFor(session.runtimeId, settings.connectionId));
  }

  private async getAgentRuntimeCatalogUnlocked() {
    const catalog = await this.agents.getRuntimeCatalog(new Set(this.appSettings.disabledRuntimeIds));
    if (!this.browserDevAgentBoundary) return catalog;
    // An option the boundary does not allow keeps its default here, and says so.
    return { ...catalog, runtimes: catalog.runtimes.map((runtime) => ({ ...runtime, optionsHeld: 'Desktop app only' })) };
  }

  async discoverAgentRuntimeModels(runtimeId: AgentRuntimeId) {
    return this.withRuntimeOperation(() =>
      this.agents.discoverAgentRuntimeModels(
        runtimeId,
        new Set(this.appSettings.disabledRuntimeIds)
      )
    );
  }

  async updateAgentNativeSession(
    input: UpdateAgentNativeSessionRequest
  ): Promise<UpdateAgentNativeSessionResult> {
    if (
      !input ||
      typeof input.taskId !== 'string' ||
      !input.taskId ||
      typeof input.sessionId !== 'string' ||
      !input.sessionId ||
      typeof input.runtimeId !== 'string' ||
      !input.runtimeId ||
      typeof input.controlId !== 'string' ||
      !input.controlId ||
      typeof input.revision !== 'string' ||
      !input.revision ||
      !['string', 'boolean'].includes(typeof input.value)
    ) {
      throw new Error(
        'A task, session, and runtime are required for native session updates.'
      );
    }
    return this.withTaskAction(input.taskId, 'Provider session update', () =>
      this.withRuntimeOperation(async () => {
        const session = await this.taskRuntime.getAgentSession(input.sessionId);
        if (!session || session.taskId !== input.taskId) {
          throw new Error('Agent session ownership does not match the selected task.');
        }
        if (session.runtimeId !== input.runtimeId) {
          throw new Error(
            `Agent session ${session.id} belongs to ${session.runtimeId}, not ${input.runtimeId}.`
          );
        }
        const snapshot = await this.taskRuntime.snapshot();
        if (
          snapshot.runs.some(
            (run) =>
              run.sessionId === session.id &&
              [
                'QUEUED',
                'STARTING',
                'RUNNING',
                'AWAITING_APPROVAL',
                'AWAITING_USER_INPUT',
                'INTERRUPTING',
                'RECOVERY_REQUIRED'
              ].includes(run.status)
          )
        ) {
          throw new Error(
            'Provider-native session settings cannot change during an active or recovery-required run.'
          );
        }
        if (!['IDLE', 'NOT_LOADED'].includes(session.status)) {
          throw new Error(
            `Agent session ${session.id} is ${session.status} and cannot be configured.`
          );
        }

        this.assertRuntimeEnabled(input.runtimeId);
        const adapter = this.runtimeRegistry.require(input.runtimeId);
        await this.assertAgentRuntimeAvailable();
        await this.assertRuntimeAllowedInCurrentSurface(adapter);
        if (!adapter.applySessionControl) {
          throw new Error(
            `${adapter.descriptor.displayName} does not expose typed provider session controls.`
          );
        }
        if (session.status === 'NOT_LOADED') {
          if (!session.providerSessionId) {
            throw new Error(`Agent session ${session.id} has no provider session ID.`);
          }
          await adapter.attachSession({
            localSessionId: session.id,
            providerSessionId: session.providerSessionId
          });
        }

        const updated = await adapter.applySessionControl({
          localSessionId: session.id,
          controlId: input.controlId,
          value: input.value,
          revision: input.revision
        });
        return {
          taskId: session.taskId,
          sessionId: session.id,
          runtimeId: session.runtimeId,
          native: updated.native,
          controls: updated.controls
        };
      })
    );
  }

  async listTasks(): Promise<TaskSnapshot> {
    return this.store.snapshot();
  }

  async getBoardSnapshot(): Promise<BoardSnapshot> {
    return this.store.getBoardSnapshot();
  }

  async getTaskDetail(taskId: string): Promise<TaskDetailSnapshot> {
    await this.requireNormalTask(taskId, 'Task details');
    const detail = projectTaskDetailForClient(await this.store.getTaskDetail(taskId));
    return {
      ...detail,
      postRunEvidencePendingRunIds: detail.runs
        .filter((run) => this.postRunEvidenceTasks.has(run.id))
        .map((run) => run.id)
    };
  }

  async stageTaskAttachmentBatch(
    input: StageTaskAttachmentBatchRequest
  ): Promise<AttachmentDraftSnapshot> {
    const attachments = input?.attachments;
    if (!Array.isArray(attachments) || attachments.length === 0) {
      throw new AttachmentStoreError(
        'ATTACHMENT_INVALID_REQUEST',
        'At least one attachment is required.',
        400
      );
    }
    if (attachments.length > ATTACHMENT_MAX_COUNT) {
      throw new AttachmentStoreError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        `A task can have at most ${ATTACHMENT_MAX_COUNT} attachments.`,
        413
      );
    }
    let totalBytes = 0;
    for (const attachment of attachments) {
      if (!(attachment?.bytes instanceof ArrayBuffer)) {
        throw new AttachmentStoreError(
          'ATTACHMENT_INVALID_REQUEST',
          'Attachment bytes are required.',
          400
        );
      }
      totalBytes += attachment.bytes.byteLength;
      if (totalBytes > ATTACHMENT_MAX_TOTAL_BYTES) {
        throw new AttachmentStoreError(
          'ATTACHMENT_TOTAL_TOO_LARGE',
          'Attachments exceed the per-task size limit.',
          413
        );
      }
    }

    const draft = await this.store.createAttachmentDraft();
    try {
      for (const attachment of attachments) {
        await this.store.stageTaskAttachment({
          draftId: draft.id,
          clientToken: attachment.clientToken,
          displayName: attachment.displayName,
          declaredMediaType: attachment.declaredMediaType,
          bytes: new Uint8Array(attachment.bytes.slice(0))
        });
      }
      return this.store.listAttachmentDraft(draft.id);
    } catch (error) {
      await this.store.discardAttachmentDraft(draft.id).catch(() => undefined);
      throw error;
    }
  }

  discardTaskAttachmentDraft(
    input: DiscardTaskAttachmentDraftRequest
  ): Promise<void> {
    return this.withAttachmentDraft(input.draftId, () =>
      this.store.discardAttachmentDraft(input.draftId)
    );
  }

  readTaskAttachment(input: ReadTaskAttachmentRequest): Promise<AttachmentContent> {
    return input.draftId ? this.store.readDraftAttachment(input.draftId, input.attachmentId) : this.store.readTaskAttachment(input.attachmentId);
  }

  getAttachmentDraft(draftId: string): Promise<AttachmentDraftSnapshot> {
    return this.store.listAttachmentDraft(draftId);
  }

  async createTask(input: CreateTaskRequest): Promise<Task> {
    const task = await this.withRuntimeOperation(() => this.createTaskLocked(input));
    // Every client lists the new task at once, a retried creation's too.
    this.events.emit({ type: 'task.updated', taskId: task.id, payload: task, at: new Date().toISOString() });
    return task;
  }

  /** Runs a step of this service itself as a call of this host: one that reaches a Git host borrows for it. */
  private borrowing<T>(op: string, input: unknown, run: () => Promise<T>): Promise<T> {
    return this.gitHostAccess ? this.gitHostAccess(op, input, run) as Promise<T> : run();
  }

  /** What a bot does goes the way of a press on the page, which the host lends its Git host access for. */
  private botWork(): BotWorkPort {
    return new Proxy<BotWorkPort>(this, {
      get: (service, name) => {
        const method = Reflect.get(service, name) as unknown;
        if (typeof method !== 'function') return method;
        // A push is a step of a pull request, and borrows as one.
        const op = name === 'publishBranch' ? 'createPullRequest' : String(name);
        return (input: unknown, ...rest: unknown[]) => this.borrowing(op, input, async () => method.call(service, input, ...rest) as unknown);
      }
    });
  }

  /**
   * New work of a bot, without a turn. Its first message goes out when the bot sends it. Its agent asks the person: what
   * more it may do, a right of the person lends to each turn (`BotTurnPort.lend`), so no request of a bot can name more.
   */
  async createBotTask({ reads, repositoryId, ...input }: BotTaskRequest, lead?: (task: Task) => Promise<void>): Promise<Task> {
    return this.withControlAction(async () => {
      const project = repositoryId ?? (await this.noProject()).id;
      const runtimeId = input.runtimeId ?? input.agentSettings?.runtimeId ?? this.appSettings.defaultRuntimeId;
      input = { ...input, runtimeId, agentSettings: { ...input.agentSettings, runtimeId, ...await this.askingAccess(runtimeId) } };
      const task = await this.borrowing('createTask', { ...input, repositoryId: project }, () => this.withRuntimeOperation(() => this.createTaskLocked({ ...input, repositoryId: project }, reads === true, lead)));
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: task, at: new Date().toISOString() });
      return task;
    });
  }

  /** The access with which this agent asks the person before it goes further. */
  private async askingAccess(runtimeId: string): Promise<AgentExecutionSettings> {
    const adapter = this.runtimeRegistry.require(runtimeId);
    const asking = (await adapter.capabilities()).executionPolicy.presets.find(({ approvalPolicy, approvalsReviewer, repositoryMutation }) =>
      approvalPolicy === 'on-request' && approvalsReviewer === 'user' && repositoryMutation !== 'DENY');
    if (!asking) throw new UserFacingError(`${adapter.descriptor.displayName} cannot ask before it runs something, so no bot can start it.`);
    return executionPresetSettings(asking);
  }

  async copyFiles(attachmentIds: readonly string[]): Promise<string> {
    const files = await Promise.all(attachmentIds.map((id) => this.store.readTaskAttachment(id)));
    return (await this.stageTaskAttachmentBatch({
      attachments: files.map(({ displayName, mediaType, bytes }) => ({ clientToken: randomUUID(), displayName, declaredMediaType: mediaType, bytes }))
    })).id;
  }

  listExistingWorktrees(repositoryId: string): Promise<ExistingWorktree[]> {
    return this.withControlAction(async () => {
      const repository = await this.requireAvailableRepository(repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      const entries = await listGitWorktrees(repository.path);
      const gitCommonDir = await realpath(path.resolve(repository.path,
        (await git(repository.path, ['rev-parse', '--git-common-dir'])).trim()));
      // A task's own worktree is no checkout to import: the task is there already.
      const taskRoot = await realpath(this.worktrees.getRootDir()).catch(() => this.worktrees.getRootDir());
      const result: ExistingWorktree[] = [];
      for (const entry of entries) {
        // A bare repository is no checkout at all.
        if (entry.bare || path.dirname(path.resolve(entry.path)) === taskRoot) continue;
        const problem = worktreeProblem(entry);
        if (problem || !entry.branch) {
          result.push({ worktreePath: entry.path, branchName: entry.branch, ...problem });
          continue;
        }
        try {
          const worktreePath = await realpath(entry.path);
          const existing = await this.store.findTaskForExistingWork({ repositoryId, worktreePath, gitCommonDir, branchName: entry.branch });
          result.push({
            // A bare repository, as a Git host's here is, has no primary checkout: its first entry is itself.
            worktreePath, branchName: entry.branch, isPrimary: entry === entries[0], existingTaskId: existing?.id,
            existingTask: existing ? { title: existing.title, workflowPhase: existing.workflowPhase } : undefined
          });
        } catch (error) {
          result.push({
            worktreePath: entry.path, branchName: entry.branch,
            unavailableReason: error instanceof Error ? error.message : String(error)
          });
        }
      }
      // What cannot be used stands last, in Git's order as the rest.
      return [...result.filter((item) => !item.unavailableReason), ...result.filter((item) => item.unavailableReason)];
    });
  }

  previewImport(input: PreviewImportRequest): Promise<ImportPreview> {
    return this.withControlAction(async () => {
      const repository = await this.requireAvailableRepository(input.repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      if (!input.branchName?.trim()) throw new Error('A named branch is required.');
      const observed = await inspectExistingWorktree(repository.path, input.worktreePath, input.branchName);
      return inspectImportPreview({ ...observed, baseRef: input.baseRef, repositoryBranch: repository.branch });
    });
  }

  importTask(input: ImportTaskRequest): Promise<Task> {
    return this.withControlAction(async () => {
      const repository = await this.requireAvailableRepository(input.repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      if (!input.branchName?.trim()) throw new Error('A named branch is required.');
      const observed = await inspectExistingWorktree(repository.path, input.worktreePath, input.branchName);
      const existing = await this.store.findTaskForExistingWork({ repositoryId: repository.id, ...observed });
      if (existing) return existing;
      const baseRef = input.baseRef?.trim();
      if (!baseRef) throw new UserFacingError('Choose a comparison branch or commit.');
      const baseSha = (await git(observed.worktreePath, [
        'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`
      ])).trim();
      const evidence = await captureExistingWorkEvidence({ ...observed, baseRef, baseSha });
      if (evidence.snapshot.conflictedCount || evidence.snapshot.operationInProgress) {
        throw new UserFacingError('Finish the merge or rebase in this checkout first.');
      }
      const current = await inspectExistingWorktree(repository.path, observed.worktreePath, observed.branchName);
      if (current.headSha !== evidence.snapshot.headSha || current.gitCommonDir !== observed.gitCommonDir) {
        throw new UserFacingError('The checkout changed meanwhile. Try again.');
      }
      const runtimeId = this.requireImportRuntime(input);
      const task = await this.store.importTask({
        ...input, worktreePath: observed.worktreePath, baseRef, runtimeId,
        agentSettings: this.newTaskSettings(runtimeId, input.agentSettings)
      }, evidence);
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: task, at: new Date().toISOString() });
      return task;
    });
  }

  /** Open issues or pull requests of one of a checkout's GitHub or GitLab repositories. Read-only. */
  listRemoteWork(input: ListRemoteWorkRequest): Promise<RemoteWorkListing> {
    return this.withControlAction(async () => {
      if (input?.kind !== 'ISSUE' && input?.kind !== 'PULL_REQUEST') throw new UserFacingError('Choose issues or pull requests.');
      const repository = await this.requireAvailableRepository(input.repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      return this.remoteWork.list(repository, input, (refs) => this.store.findTasksForRemoteWork(refs));
    });
  }

  async readRemoteWork({ repositoryId, kind, number }: Parameters<BotWorkPort['readRemoteWork']>[0]): Promise<RemoteWorkSnapshot> {
    return this.borrowing('listRemoteWork', { repositoryId }, () => this.withControlAction(async () => this.remoteWork.read(await this.requireAvailableRepository(repositoryId), kind, number)));
  }

  readPullRequestChange({ repositoryId, number }: Parameters<BotWorkPort['readPullRequestChange']>[0]): Promise<RemoteChange> {
    return this.borrowing('listRemoteWork', { repositoryId }, () => this.withControlAction(async () => this.remoteWork.readChange(await this.requireAvailableRepository(repositoryId), number)));
  }

  /**
   * Opens a pull request as an idle In progress task: a managed worktree at the
   * exact head the platform reports, compared with its merge base. Nothing runs
   * and nothing is published; the task that already holds it is returned.
   */
  openPullRequest(input: OpenPullRequestRequest): Promise<Task> {
    return this.withControlAction(async () => {
      const repository = await this.requireAvailableRepository(input?.repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      const ref = input.pullRequest;
      if (ref?.kind !== 'PULL_REQUEST' || !Number.isSafeInteger(ref.number) || ref.number < 1) {
        throw new UserFacingError('Choose a pull request.');
      }
      const existing = await this.store.findTaskForRemoteWork(ref);
      if (existing) return existing;
      const runtimeId = this.requireImportRuntime(input);
      const fetched = await this.remoteWork.fetchPullRequest(repository, ref);
      const { task, created } = await this.store.openPullRequestTask({
        title: input.title?.trim() || fetched.source.title,
        prompt: '',
        repositoryId: repository.id,
        runtimeId,
        agentSettings: this.newTaskSettings(runtimeId, input.agentSettings),
        remote: { source: fetched.source, snapshot: fetched.snapshot }
      }, (opened) => ({
        ...this.worktrees.buildSpecFromBase(opened, { baseRef: fetched.pullRequest.baseRefName, baseSha: fetched.mergeBaseSha }),
        headSha: fetched.pullRequest.headSha
      }));
      if (!created) return task;
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: task, at: new Date().toISOString() });
      // A checkout failure stays on the task's worktree, where Recover can retry it.
      await this.checkOutOpenedPullRequest(task.id).catch(() => undefined);
      return this.requireTask(task.id);
    });
  }

  private checkOutOpenedPullRequest(taskId: string): Promise<void> {
    return this.withTaskAction(taskId, 'Worktree preparation', async () => {
      const task = await this.requireTask(taskId);
      const repository = await this.requireAvailableRepository(task.repositoryId);
      const worktree = await this.store.getCurrentWorktree(task.id);
      if (!worktree) throw new Error('The pull request worktree was not recorded.');
      await this.resumeWorktreePreparation(task, worktree, repository);
      await this.recordLinkedPullRequestStatus(task).catch((error: unknown) =>
        this.recordGitHubSyncFailure(task, worktree, 'pull-request-open', error));
    });
  }

  /**
   * Moves a clean pull request task to the pull request's current head: a fast
   * forward, or, when the pull request was rewritten and this branch holds no
   * commits of its own, its new head. Local commits are never discarded.
   */
  syncPullRequest(input: SyncPullRequestRequest): Promise<Task> {
    return this.withTaskAction(input?.taskId, 'Branch sync', async () => {
      const task = await this.requireTaskWithPostRunEvidence(input.taskId);
      this.assertNormalTask(task, 'Branch sync');
      const source = task.remoteSource;
      if (source?.kind !== 'PULL_REQUEST' || !source.pullRequest) {
        throw new UserFacingError('Only a task opened from a pull request can sync with it.');
      }
      this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, 'syncing the branch');
      const repository = await this.requireAvailableRepository(task.repositoryId);
      const worktree = await this.requireWorktree(task);
      const before = await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
      if (before.stagedCount || before.unstagedCount || before.untrackedCount || before.conflictedCount || before.operationInProgress) {
        throw new UserFacingError('Commit or discard your changes first.');
      }
      const noun = remoteWorkNoun(source.provider, 'PULL_REQUEST');
      const { pullRequest, mergeBaseSha } = await this.remoteWork.refetchPullRequest(repository, source);
      if (pullRequest.snapshot.state !== 'OPEN' || !mergeBaseSha) {
        await this.recordLinkedPullRequestStatus(task).catch(() => undefined);
        throw new UserFacingError(`The ${noun} is ${pullRequest.snapshot.state === 'MERGED' ? 'merged' : 'closed'}.`);
      }
      const local = before.headSha;
      const head = pullRequest.headSha;
      if (!local) throw new UserFacingError('The worktree has no commit.');
      if (local !== head && !await isAncestor(worktree.worktreePath, head, local)) {
        if (await isAncestor(worktree.worktreePath, local, head)) {
          await git(worktree.worktreePath, ['merge', '--ff-only', head], { timeout: 60_000, env: UNTRUSTED_CHECKOUT_GIT_ENV });
        } else {
          const snapshot = await this.store.snapshot();
          const publications = snapshot.branchPublications.filter((record) => record.taskId === task.id);
          const latestPublication = latestForIteration(publications, task.currentIterationId, 'updatedAt');
          if (latestPublication?.status === 'PUSHING' || latestPublication?.status === 'AMBIGUOUS') {
            throw new UserFacingError(`A push to the ${noun} is not confirmed yet. Refresh first.`);
          }
          const leavable = leavablePullRequestHeads(
            source.pullRequest.headSha, snapshot.pullRequests.filter((record) => record.taskId === task.id), publications);
          if (!leavable.includes(local)) {
            throw new UserFacingError(`This branch and the ${noun} both changed. Push or remove the local commits first.`);
          }
          // Rewritten history: record a base both commits descend from before the branch moves,
          // so an interruption leaves a worktree that still verifies.
          const shared = await findMergeBase(worktree.worktreePath, local, head);
          if (!shared) throw new UserFacingError(`The ${noun} has no common history with this branch.`);
          await this.store.updateWorktreeBase(worktree.id, { baseRef: worktree.baseRef ?? pullRequest.baseRefName, baseSha: shared });
          await git(worktree.worktreePath, ['reset', '--keep', head], { timeout: 60_000, env: UNTRUSTED_CHECKOUT_GIT_ENV });
        }
      }
      const moved = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
      await this.store.updateWorktreeBase(worktree.id, { baseRef: pullRequest.baseRefName, baseSha: mergeBaseSha, headSha: moved });
      await this.recordLinkedPullRequestStatus(await this.requireTask(task.id)).catch((error: unknown) =>
        this.recordGitHubSyncFailure(task, worktree, 'pull-request-sync', error));
      await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
      const updated = await this.requireTask(task.id);
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: updated, at: new Date().toISOString() });
      return updated;
    });
  }

  /**
   * The Git host a task's repository delivers to, read from its record: a folder added by hand reaches its
   * remote on GitHub or GitLab (`folderRemote`). None for a Local only folder or a Design's own
   * repository.
   */
  private async gitHostOf(repository: Repository | undefined): Promise<RemoteProvider | undefined> {
    if (repository?.kind !== 'FOLDER') return undefined;
    return folderRemote(await listCheckoutRemoteRepositories(repository.path).catch(() => []))?.provider;
  }

  /**
   * The delivery of the Git host a task's repository names, or none where it reaches no host. A
   * folder's is read from its remotes, so an operation reads it once and passes it, or its
   * provider, to each step that needs it.
   */
  private async deliveryOf(task: Task): Promise<PullRequestDelivery | undefined> {
    const provider = await this.gitHostOf(await this.store.getRepository(task.repositoryId));
    return provider && this.delivery[provider];
  }

  /** The delivery of the Git host a task's repository names; a step on a Local only task is refused. */
  private async deliveryFor(task: Task): Promise<PullRequestDelivery> {
    const delivery = await this.deliveryOf(task);
    if (!delivery) throw new UserFacingError(LOCAL_ONLY_DELIVERY);
    return delivery;
  }

  /** Where a task opened from an issue pushes: `origin`, else the remote that is the issue's repository. */
  private async linkedPushRemote(task: Task, worktree: WorktreeRecord): Promise<RemoteRepositoryOption | undefined> {
    const source = task.remoteSource;
    if (source?.kind !== 'ISSUE') return undefined;
    const base = taskRemoteSourceRef(source).repository;
    const remotes = (await listCheckoutRemoteRepositories(worktree.worktreePath))
      .filter((remote) => remote.provider === base.provider && remote.host === base.host);
    const remote = remotes.find((candidate) => candidate.remoteName === 'origin') ??
      remotes.find((candidate) => sameRemoteRepository(candidate, base));
    if (!remote) throw new UserFacingError(`No remote of this checkout can publish to ${base.path}.`);
    return remote;
  }

  /**
   * Whether a task's branch would go to a fork: another repository than the task's issue's, else one
   * the host calls a fork, where the pull request would open in the fork itself. Asked before the
   * first push, which decides the repository.
   */
  private async deliversToFork(task: Task, delivery: PullRequestDelivery, remote: RemoteRepositoryRef): Promise<boolean> {
    if (task.remoteSource) return !sameRemoteRepository(remote, taskRemoteSourceRef(task.remoteSource).repository);
    return !await this.firstDeliveryRepository(task.id, delivery.provider) && delivery.isFork(remote);
  }

  /**
   * A commit with Git LFS files, which Task Monki does not push: refused before any push, as the
   * delivery check says, until the remote branch holds it, because the person pushed it. Then that
   * push is the publication. Undefined for any other commit.
   */
  private async personsLfsPush(
    task: Task, worktree: WorktreeRecord, check: GitHubRepositoryRecord, headSha: string,
    push: { remoteHeads: ReadonlyArray<string | undefined>; remoteUrl?: string; remoteBranch?: string }
  ): Promise<Awaited<ReturnType<typeof reconcileBranchPublication>> | undefined> {
    if (!await pushesLfsFiles({ cwd: worktree.worktreePath, base: worktree.baseSha, head: headSha, remoteHeads: push.remoteHeads })) return undefined;
    const landed = await reconcileBranchPublication({
      task, worktree, remoteName: check.remoteName ?? 'origin', remoteUrl: push.remoteUrl, remoteBranch: push.remoteBranch, expectedHeadSha: headSha
    });
    if (landed.status === 'PUSHED') return landed;
    const { id: _id, checkedAt: _checkedAt, ...checked } = check;
    const refused = await this.store.recordGitHubPreflight({
      ...checked, status: 'LFS_FILES', headSha, error: 'This change holds Git LFS files, which Task Monki does not push.'
    });
    this.emitGitHubUpdate(task.id, worktree, refused);
    throw new UserFacingError(refused.error ?? 'The push failed.');
  }

  /**
   * The repository a task first delivered to: the one the ready check before its first landed push
   * named. A push that never landed decides nothing, so a remote fixed after a failed first attempt
   * is used. Task Monki recorded both, so a remote changed since cannot move the task.
   */
  private async firstDeliveryRepository(taskId: string, provider: RemoteProvider): Promise<RemoteRepositoryRef | undefined> {
    const snapshot = await this.store.snapshot();
    const landed = snapshot.branchPublications
      .filter((publication) => publication.taskId === taskId && publication.status === 'PUSHED')
      .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt))[0];
    if (!landed) return undefined;
    const checked = snapshot.githubRepositories
      .filter((record) => record.taskId === taskId && record.status === 'READY' && record.host && record.owner && record.repo &&
        record.checkedAt <= landed.requestedAt)
      .sort((left, right) => right.checkedAt.localeCompare(left.checkedAt))[0];
    return checked ? { provider, host: checked.host!, path: `${checked.owner}/${checked.repo}` } : undefined;
  }

  /**
   * Where a managed task's branch is pushed: from the task's repository's own Git directory, through
   * the remote preflight chose, which must push to one place as Git rewrites its address. That place
   * is the repository the task first delivered to, or before then the one preflight named.
   * The push goes to that verified address, not to the remote read again by name.
   */
  private async verifiedPushUrl(task: Task, worktree: WorktreeRecord, preflight: GitHubRepositoryRecord, provider: RemoteProvider): Promise<string> {
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const [own, checkout] = await Promise.all([gitCommonDirOf(repository.path), gitCommonDirOf(worktree.worktreePath)]);
    if (!own || own !== checkout) throw new UserFacingError('The worktree no longer uses the task\'s repository. Inspect it before publishing.');
    const remoteName = preflight.remoteName ?? 'origin';
    const expected = await this.firstDeliveryRepository(task.id, provider) ?? (preflight.host && preflight.owner && preflight.repo
      ? { provider, host: preflight.host, path: `${preflight.owner}/${preflight.repo}` } : undefined);
    const pushed = await singlePushRepository(worktree.worktreePath, remoteName).catch(() => undefined);
    if (!expected || !pushed || !sameRemoteRepository(pushed.repository, expected)) {
      throw new UserFacingError(`${remoteName} must push to ${expected?.path ?? 'the task\'s repository'} alone, by the repository's own address. Inspect the remote before publishing.`);
    }
    return pushed.url;
  }

  /**
   * The repository a task's pull request belongs to: the one it was opened from, or the issue's. A
   * managed task of the repository's own opens it where its branch first went, named, never as the
   * checkout's remotes resolve now; undefined before that, and for an external checkout. `provider`:
   * the task's delivery's, as the operation read it.
   */
  private async deliveryTarget(task: Task, worktree: WorktreeRecord, provider: RemoteProvider): Promise<DeliveryTarget | undefined> {
    if (!task.remoteSource) {
      if (worktree.ownership !== 'MANAGED') return undefined;
      const repository = await this.firstDeliveryRepository(task.id, provider);
      return repository ? { repository } : undefined;
    }
    return { repository: taskRemoteSourceRef(task.remoteSource).repository };
  }

  /**
   * Publishes a pull request task's new commits to the pull request's own branch:
   * same repository only, fast-forward only, after the explicit Push update.
   */
  private async pushPullRequestUpdate(task: Task, committed: boolean): Promise<PullRequestSnapshotRecord> {
    const source = task.remoteSource;
    if (source?.kind !== 'PULL_REQUEST' || !source.pullRequest) throw new Error('The task was not opened from a pull request.');
    const noun = remoteWorkNoun(source.provider, 'PULL_REQUEST');
    if (source.pullRequest.crossRepository) {
      throw new UserFacingError(`This ${noun} comes from a fork. Task Monki does not push to forks.`);
    }
    this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, `pushing to the ${noun}`);
    const worktree = await this.requireWorktree(task);
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const reconciled = await this.reconcilePendingBranchPublicationBeforeMutation(task, worktree);
    const latestGit = await this.ensureCommittedPublishableGit(task, committed);
    if (!latestGit.headSha) throw new UserFacingError('The branch’s last commit could not be read. Refresh, then push again.');
    if (latestGit.status === 'CONFLICTED' || latestGit.operationInProgress) throw new UserFacingError('Finish the merge or rebase in Git first.');
    if (latestGit.behindCount > 0) throw new UserFacingError(`The ${noun} has newer commits. Sync the branch first.`);
    if (latestGit.aheadCount === 0 || (reconciled?.status === 'PUSHED' && reconciled.headSha === latestGit.headSha)) {
      // Nothing to push: the step is a read of the pull request alone.
      await this.assertPullRequestReadDue(task);
      return this.recordLinkedPullRequestStatus(task);
    }
    const pullRequestRepository = taskRemoteSourceRef(source).repository;
    const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repository.path), pullRequestRepository);
    const pushed = await singlePushRepository(repository.path, remote.remoteName);
    if (!pushed || !sameRemoteRepository(pushed.repository, pullRequestRepository)) {
      throw new UserFacingError(`${remote.remoteName} must push to ${source.repositoryPath} and nowhere else. Inspect the remote before pushing.`);
    }
    const delivery = await this.deliveryFor(task);
    const preflight = await this.store.recordGitHubPreflight(await delivery.preflight(task, worktree, deliveryRemote(remote)));
    this.emitGitHubUpdate(task.id, worktree, preflight);
    if (preflight.status !== 'READY') throw new UserFacingError(preflight.error ?? `Preflight is ${preflight.status}.`);
    const previousHead = (await this.store.getLatestPullRequest(task.id))?.headRefOid ?? source.pullRequest.headSha;
    const landed = await this.personsLfsPush(task, worktree, preflight, latestGit.headSha, { remoteHeads: [previousHead], remoteBranch: source.pullRequest.headRefName });
    if (!landed) await this.store.recordBranchPublishRequested(
      task, worktree, remote.remoteName, latestGit.headSha, undefined, source.pullRequest.headRefName, previousHead);
    const { refused, ...publication } = landed ? { ...landed, refused: undefined } : await publishBranch({
      task,
      worktree,
      remoteName: remote.remoteName,
      expectedHeadSha: latestGit.headSha,
      remoteBranch: source.pullRequest.headRefName,
      previousRemoteSha: previousHead,
      refusal: (output) => delivery.pushRefusal?.(output)
    });
    const stored = await this.store.recordBranchPublication(recordablePublication(publication));
    this.emitGitHubUpdate(task.id, worktree, stored);
    if (stored.status !== 'PUSHED') throw publicationFailed(stored, refused);
    const recorded = await this.store.getLatestPullRequest(task.id);
    const read = await this.readAfterPush(task, worktree, recorded, async () => this.recordLinkedPullRequestStatus(await this.requireTask(task.id), stored.headSha, delivery));
    await this.refreshEvidenceInternal({ taskId: task.id });
    return 'kept' in read ? read.kept : read.read;
  }

  /**
   * Refresh for a task opened from a pull request: the worktree as it is now,
   * the platform's view, the head's commits fetched when the checkout lacks
   * them so the branch's relation to it is exact, then Git evidence against
   * that head. Nothing in the worktree moves.
   */
  private async refreshOpenedPullRequest(task: Task, worktree: WorktreeRecord): Promise<PullRequestSnapshotRecord> {
    try {
      const repository = await this.requireAvailableRepository(task.repositoryId);
      // The worktree's evidence is recorded first, a finished turn's and any edit made since: a merge
      // the reading reports completes the task only when the worktree holds nothing the pull request
      // lacks. A worktree that cannot be read leaves its last capture standing.
      const currentTask = await this.requireTask(task.id);
      if (currentTask.currentRunId) await this.ensurePostRunEvidence(currentTask.currentRunId);
      await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true }).catch(() => undefined);
      const stored = await this.recordLinkedPullRequestStatus(task);
      // The worktree is compared with the head just read; without it the last known head stands in.
      if (stored.headRefOid && !await hasCommit(repository.path, stored.headRefOid)) {
        await this.fetchPullRequestHead(repository.path, task.remoteSource!).catch(() => undefined);
      }
      // An unchanged worktree keeps its snapshot: a refresh is not new work to capture.
      await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
      return stored;
    } catch (error) {
      await this.recordGitHubSyncFailure(task, worktree, 'pull-request-refresh', error);
      throw error;
    }
  }

  /**
   * PR, check, review and merge evidence for the pull request a task was opened
   * from. After a push the platform reports the new head a moment later, so the
   * read waits briefly for `expectedHeadSha` before it is recorded.
   */
  private async recordLinkedPullRequestStatus(task: Task, expectedHeadSha?: string, known?: PullRequestDelivery): Promise<PullRequestSnapshotRecord> {
    const source = task.remoteSource;
    if (source?.kind !== 'PULL_REQUEST') throw new Error('The task was not opened from a pull request.');
    const worktree = await this.requireWorktree(task);
    const delivery = known ?? await this.deliveryFor(task);
    return this.observePullRequest(task, worktree, delivery, source.number, await this.deliveryTarget(task, worktree, delivery.provider),
      expectedHeadSha ? (sync) => sync.pullRequest.headRefOid === expectedHeadSha : undefined);
  }

  /**
   * Reads a pull request and records the reading. After a step on it the
   * platform reports the change a moment later, so the read waits briefly, up
   * to three more reads, for `landed`; then it records what it last read.
   * What people said is read once, with the first read; the waits read the
   * status alone.
   */
  private async observePullRequest(
    task: Task,
    worktree: WorktreeRecord,
    delivery: PullRequestDelivery,
    number: number,
    target: DeliveryTarget | undefined,
    landed?: (sync: PullRequestSync) => boolean
  ): Promise<PullRequestSnapshotRecord> {
    const first = await delivery.viewPullRequest(worktree, number, target);
    let sync = first;
    for (let attempt = 1; landed && !landed(sync) && attempt <= 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
      sync = await delivery.viewPullRequest(worktree, number, target, { feedback: false });
    }
    const stored = await this.store.recordPullRequestSync(
      sync === first ? sync : { ...sync, ...(first.feedback ? { feedback: first.feedback } : {}) });
    this.emitGitHubUpdate(task.id, worktree, stored);
    return stored;
  }

  /**
   * A read of the pull request after a push this call made. The push was the step: a read that
   * fails keeps the pull request on record (`kept`) and records its own failure, once, never as a
   * push that did not happen. With no pull request on record, the failure is the step's.
   */
  private async readAfterPush<T>(
    task: Task, worktree: WorktreeRecord, recorded: PullRequestSnapshotRecord | undefined, read: () => Promise<T>
  ): Promise<{ read: T } | { kept: PullRequestSnapshotRecord }> {
    try {
      return { read: await read() };
    } catch (error) {
      if (!recorded) throw error;
      await this.recordGitHubSyncFailure(task, worktree, 'pull-request-refresh', error);
      return { kept: recorded };
    }
  }

  /**
   * Refuses a read of the task's pull request while reads of it that failed hold it
   * (`pullRequestRefreshHold`): GitHub is not asked again until then, whoever asks.
   */
  private async assertPullRequestReadDue(task: Task): Promise<void> {
    const events = (await this.store.snapshot()).events.filter((event) => event.taskId === task.id);
    const until = pullRequestRefreshHold(events, (await this.store.getLatestPullRequest(task.id))?.observedAt);
    const wait = until ? until.getTime() - Date.now() : 0;
    if (wait <= 0) return;
    // The cause is the last read's own, in the words that already name who puts it right.
    const last = events.filter((event) => event.type === 'GITHUB_SYNC_FAILED').at(-1)?.payload as { error?: unknown } | undefined;
    const cause = typeof last?.error === 'string' && last.error ? last.error : 'The last read of the pull request failed.';
    throw new UserFacingError(`${/[.!?]$/u.test(cause) ? cause : `${cause}.`} Refresh again in ${Math.ceil(wait / 1000)} s.`);
  }

  private async recordGitHubSyncFailure(task: Task, worktree: WorktreeRecord, operation: string, error: unknown): Promise<void> {
    await this.store.appendEvent(createDomainEvent({
      type: 'GITHUB_SYNC_FAILED',
      taskId: task.id,
      iterationId: worktree.iterationId,
      worktreeId: worktree.id,
      source: 'github',
      payload: { operation, error: remoteWorkMessage(error) }
    })).catch(() => undefined);
  }

  /** The head of the pull request a task was opened from, as last observed, and the head it was opened at. */
  private async pullRequestHead(task: Task): Promise<PullRequestHead | undefined> {
    const source = task.remoteSource;
    if (source?.kind !== 'PULL_REQUEST' || !source.pullRequest) return undefined;
    const latest = await this.store.getLatestPullRequest(task.id);
    return {
      ref: this.remoteWork.pullRequestHeadRef(source.provider, source.number),
      sha: latest?.headRefOid ?? source.pullRequest.headSha,
      knownSha: source.pullRequest.headSha
    };
  }

  /** `lead`: stored in the same step as the new task. */
  private async createTaskLocked(input: CreateTaskRequest, talk = false, lead?: (task: Task) => Promise<void>): Promise<Task> {
    const create = (created: CreateTaskStoreInput): Promise<Task> => (lead ? this.store.serializePersistenceMutation(() => this.botStores!.database.write(async () => {
      const task = await this.store.createTask(created);
      await lead(task);
      return task;
    })) : this.store.createTask(created));
    if (
      input.runtimeId &&
      input.agentSettings?.runtimeId &&
      input.runtimeId !== input.agentSettings.runtimeId
    ) {
      throw new Error('Task runtime and execution settings runtime must match.');
    }
    // A new task that names no runtime takes the default connection's, else the default runtime.
    const configuredDefaultRuntime = this.runtimeRegistry.has(this.appSettings.defaultRuntimeId)
      ? this.appSettings.defaultRuntimeId
      : this.runtimeRegistry.defaultRuntimeId;
    const runtimeId =
      input.runtimeId ?? input.agentSettings?.runtimeId ?? configuredDefaultRuntime;
    const adapter = this.runtimeRegistry.require(runtimeId);
    const requestedInput: CreateTaskRequest = {
      ...input,
      runtimeId,
      agentSettings: { ...input.agentSettings, runtimeId }
    };
    const creationSettings = this.newTaskSettings(runtimeId, requestedInput.agentSettings);
    const acknowledgedTask = await this.store.resolveTaskCreationRetry(requestedInput);
    if (acknowledgedTask) {
      return acknowledgedTask;
    }
    // An issue is read now, from the platform, and kept as the task's quoted context.
    let captured: CapturedRemoteWork | undefined;
    if (requestedInput.issue) {
      const existing = await this.store.findTaskForRemoteWork(requestedInput.issue);
      if (existing) return existing;
      const repository = await this.requireAvailableRepository(requestedInput.repositoryId);
      if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
      captured = await this.remoteWork.captureIssue(repository, requestedInput.issue);
    }
    // The request crossed IPC: the task holds only what Task Monki captured, never a source the request names.
    const storedInput: CreateTaskStoreInput = {
      ...requestedInput,
      ...(captured ? { title: requestedInput.title.trim() || captured.source.title } : {}),
      remote: captured,
      ...(talk ? { talk } : {})
    };
    const agentProfile = resolveAgentProfile((await this.appSettingsStore.get()).agentProfiles, input.agentProfileId);
    this.assertRuntimeEnabled(runtimeId);
    await this.assertRuntimeAllowedInCurrentSurface(adapter);
    if (!requestedInput.attachmentDraftId) {
      const settings = await prepareTaskCreationSettings(
        adapter,
        creationSettings,
        [],
        this.browserDevAgentBoundary
      );
      return create({
        ...storedInput,
        agentSettings: settings,
        creationFingerprintInput: requestedInput,
        agentProfile
      });
    }
    return this.withAttachmentDraft(requestedInput.attachmentDraftId, async () => {
      // The first request may complete between the initial lookup and entry to
      // this critical section. Resolve it before reading a draft that successful
      // task creation has intentionally consumed.
      const acknowledgedInsideLock = await this.store.resolveTaskCreationRetry(requestedInput);
      if (acknowledgedInsideLock) {
        return acknowledgedInsideLock;
      }
      const draft = await this.store.listAttachmentDraft(requestedInput.attachmentDraftId!);
      const settings = await prepareTaskCreationSettings(
        adapter,
        creationSettings,
        draft.attachments,
        this.browserDevAgentBoundary
      );
      return create({
        ...storedInput,
        agentSettings: settings,
        creationFingerprintInput: requestedInput,
        agentProfile
      });
    });
  }

  listDesigns(input: { query?: string } = {}): Promise<DesignListItem[]> {
    return this.store.listDesigns(input.query);
  }

  async getDesign(designId: string): Promise<DesignDetailSnapshot> {
    const detail = await this.store.getDesignDetail(designId);
    let project: { files: import('../../shared/design').DesignProjectFile[]; truncated: boolean } = { files: [], truncated: false };
    if (detail.currentWorktree?.status === 'PRESENT') {
      project = await this.requireDesignSource().listProjectFiles({
        designId, repository: detail.repository, worktree: detail.currentWorktree
      }).catch((error) => {
        if (!isWorkRepository(detail.repository)) throw error;
        return project;
      });
    }
    const repositorySetup = isWorkRepository(detail.repository)
      ? await this.inspectDesignSetup(detail) : undefined;
    return {
      ...detail,
      ...(repositorySetup?.blocker && detail.task.workflowPhase !== 'ARCHIVED' && !designRunActive(detail.currentRun) && !detail.turns.some((turn) => turn.runId && !turn.outcome)
        ? { design: { ...detail.design, status: 'NEEDS_ATTENTION' as const } } : {}),
      repositorySetup,
      ...(repositorySetup && !designRunActive(detail.currentRun) && !detail.turns.some((turn) => turn.runId && !turn.outcome) && detail.canvas.state === 'UPDATING'
        ? { canvas: { state: 'EMPTY' as const, detail: repositorySetup.blocker ?? 'Start Design to build and inspect the first preview.' } } : {}),
      projectFiles: project.files, projectFilesTruncated: project.truncated
    };
  }

  async inspectDesignRepository(input: InspectDesignRepositoryRequest): Promise<DesignRepositoryInspection> {
    const repository = await this.requireAvailableRepository(input.repositoryId);
    if (!isWorkRepository(repository)) throw new Error('Select a registered repository.');
    return { repository, bases: await this.basesOf(repository) };
  }

  /**
   * What a new task can start from. Nobody pulls on a person's server, so there a step of the page fetches the
   * Git host's branches first, and a base that is behind its own there starts from the commit there.
   */
  private async basesOf(repository: Repository): Promise<WorktreeBaseOption[]> {
    if (this.stepDelivery && currentGitHostCredential()) await fetchHostBranches(repository.path).catch(() => undefined);
    const { tasks, worktrees } = await this.store.snapshot();
    const hidden = new Set(worktrees.filter(({ taskId }) => tasks.some((task) => task.id === taskId && task.botCheckout)).map(({ branchName }) => `refs/heads/${branchName}`));
    const bases = (await inspectRepositoryWorktreePreparation(repository.path)).filter(({ refName }) => !refName || !hidden.has(refName));
    if (this.stepDelivery) await takeHostTips(repository.path, bases);
    return bases;
  }

  async updateDesignPreviewTarget(input: UpdateDesignPreviewTargetRequest): Promise<DesignDetailSnapshot> {
    validateDesignPreviewTarget(input.target);
    return this.withTaskAction(input.designId, 'Design application selection', async () => {
      const updates = await this.requireDesignUpdates();
      await updates.withExclusiveAccess(input.designId, async () => {
        const task = await this.requireRepositoryPreviewTask(input.designId, 'Design application selection');
        if (task.kind !== 'DESIGN') throw new UserFacingError('Select an application for a Design.');
        const context = await this.requireDesignPreviewContext(input.designId);
        const description = await this.designPreviews.inspectConfiguration(context);
        const spec = description.spec;
        const service = spec.type === 'environment' ? spec.services[input.target.routeId] : undefined;
        if (input.target.routeId !== 'app' && !(service && ['static', 'command', 'attach', 'preview'].includes(service.type)) &&
          !(spec.type === 'compose' && spec.services.some(value => value.id === input.target.routeId))) {
          throw new UserFacingError('The selected application is not declared by this configuration.');
        }
        await this.store.updateDesignPreviewTarget(input.designId, input.target);
      });
      this.emitDesignUpdate(input.designId, { reason: 'application-selected' });
      return this.getDesign(input.designId);
    });
  }

  startDesign(input: import('../../shared/design').StartDesignRequest): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Start Design', async () => {
      const updates = await this.requireDesignUpdates();
      await updates.withExclusiveAccess(input.designId, async () => {
        const detail = await this.store.getDesignDetail(input.designId);
        if (detail.task.workflowPhase === 'ARCHIVED' || designRunActive(detail.currentRun)) {
          throw new Error('This Design cannot start another turn.');
        }
        if (input.acceptWorkspaceSnapshotId) {
          const state = await this.store.snapshot();
          const selected = state.gitSnapshots.find((item) => item.id === input.acceptWorkspaceSnapshotId);
          const accepted = state.gitSnapshots.find((item) => item.id === detail.task.acceptedWorkspaceSnapshotId);
          const current = await this.refreshDesignGitEvidence(input.designId);
          if (!accepted || accepted.headSha !== current.headSha || accepted.branch !== current.branch) {
            throw new UserFacingError('The Design’s folder is on another branch or commit. Check out the earlier one, then continue.');
          }
          if (!selected || selected.taskId !== detail.task.id || !sameDesignWorkspace(selected, current)) {
            throw new UserFacingError('The Design’s files changed again. Look at the changes, then continue.');
          }
          await this.store.acceptDesignWorkspaceSnapshot(input.designId, current.id);
        }
      });
      await updates.dispatch(input.designId);
      return this.getDesign(input.designId);
    });
  }

  private async inspectDesignSetup(detail: DesignDetailSnapshot, observation?: GitSnapshotRecord): Promise<DesignRepositorySetup> {
    if (!isWorkRepository(detail.repository)) return {};
    try {
      if (!detail.currentWorktree || !detail.currentIteration || detail.currentWorktree.status !== 'PRESENT') {
        return { blocker: 'The Design’s folder is missing. Restore it first.' };
      }
      const workspace = await this.inspectDesignWorkspace(detail, observation);
      if (workspace.blocker) return { ...workspace, application: await this.applications.read(detail.currentWorktree) };
      const application = await this.applications.read(detail.currentWorktree);
      if (!application.hasConfigurationFile) return { application, blocker: 'Save a preview.yaml configuration before starting Design.' };
      const description = await this.designPreviews.inspectConfiguration({ task: detail.task, iteration: detail.currentIteration, worktree: detail.currentWorktree });
      const target = detail.task.designPreviewTarget;
      if (!target) return { application, description, blocker: 'Select the application to design.' };
      return { application, description, ...(application.approval ? { blocker: 'Review the requested application access.' } : {}) };

    } catch (error) {
      return { blocker: error instanceof Error ? error.message : 'Preview setup is unavailable.' };
    }
  }

  private async inspectDesignWorkspace(
    detail: DesignDetailSnapshot,
    observation?: GitSnapshotRecord
  ): Promise<DesignRepositorySetup> {
    const settling = detail.turns.some((turn) => turn.runId && !turn.outcome);
    const before = observation ?? (designRunActive(detail.currentRun) || settling ? undefined : await this.refreshDesignGitEvidence(detail.task.id));
    if (before) {
      if (!before.headSha || before.conflictedCount || before.operationInProgress || ['UNAVAILABLE', 'UNKNOWN'].includes(before.status)) {
        return { blocker: 'Finish the merge or rebase in the Design’s folder first.' };
      }
      const state = await this.store.snapshot();
      const accepted = state.gitSnapshots.find((item) => item.id === detail.task.acceptedWorkspaceSnapshotId);
      if (!accepted || accepted.headSha !== before.headSha || accepted.branch !== before.branch) {
        return { blocker: 'The Design’s folder is on another branch or commit. Check out the earlier one, then continue.' };
      }
      if (!sameDesignWorkspace(accepted, before)) {
        return { blocker: 'The Design’s files changed outside Task Monki. Look at the changes, then continue.', workspaceChanged: true, workspaceSnapshotId: before.id };
      }
    }
    return {};
  }

  listDesignConversation(
    input: ListDesignConversationRequest
  ): Promise<DesignConversationPage> {
    return this.store.listDesignConversation(input);
  }

  async getDesignDraft(designId: string): Promise<DesignDraftRecord | null> {
    await this.requireDesignTask(designId, 'Design draft read');
    const draft = await this.requireDesignDrafts().get(designId);
    if (!draft) return null;
    return this.resolveDesignDraftAttachments(draft);
  }

  async readDesignDraftAttachment(
    input: ReadDesignDraftAttachmentRequest
  ): Promise<AttachmentContent> {
    await this.requireDesignTask(input.designId, 'Design draft attachment read');
    const draft = await this.requireDesignDrafts().get(input.designId);
    const attachmentDraft = draft?.attachmentDraftId
      ? await this.store.listAttachmentDraft(draft.attachmentDraftId)
      : undefined;
    const attachment = attachmentDraft?.attachments.find(
      (candidate) => candidate.id === input.attachmentId
    );
    if (!draft?.attachmentDraftId || !attachment) {
      throw new AttachmentStoreError(
        'ATTACHMENT_NOT_FOUND',
        'Design draft attachment not found.',
        404
      );
    }
    return this.store.readDraftAttachment(draft.attachmentDraftId, attachment.id);
  }

  saveDesignDraft(input: SaveDesignDraftRequest): Promise<DesignDraftRecord> {
    return this.withQueuedTaskAction(input.designId, DRAFT_SAVE, async () => {
      const task = await this.requireDesignTask(input.designId, DRAFT_SAVE);
      const save = async () => {
        const referenceIds = await this.designDraftSelection(input.designId, input.referenceIds);
        if (input.attachmentDraftId) {
          await this.validateDesignAttachmentDraft(task, input.attachmentDraftId);
        }
        const previous = await this.requireDesignDrafts().get(input.designId);
        const saved = await this.requireDesignDrafts().save({ ...input, referenceIds });
        if (
          previous?.attachmentDraftId &&
          previous.attachmentDraftId !== saved.attachmentDraftId
        ) {
          await this.store
            .discardAttachmentDraft(previous.attachmentDraftId)
            .catch(() => undefined);
        }
        return this.resolveDesignDraftAttachments(saved);
      };
      return input.attachmentDraftId
        ? this.withAttachmentDraft(input.attachmentDraftId, save)
        : save();
    });
  }

  deleteDesignDraft(input: DeleteDesignDraftRequest): Promise<void> {
    return this.withQueuedTaskAction(input.designId, DRAFT_DELETE, async () => {
      await this.requireDesignTask(input.designId, DRAFT_DELETE);
      const draft = await this.requireDesignDrafts().get(input.designId);
      await this.requireDesignDrafts().delete(input);
      if (draft?.attachmentDraftId) {
        await this.store
          .discardAttachmentDraft(draft.attachmentDraftId)
          .catch(() => undefined);
      }
    });
  }

  createDesign(
    input: CreateDesignRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withRuntimeOperation(() =>
      this.withDesignCreation(input.creationToken, () =>
        this.createDesignLocked(input)
      )
    );
  }

  private async createDesignLocked(
    input: CreateDesignRequest
  ): Promise<DesignDetailSnapshot> {
    const acknowledged = await this.store.resolveDesignCreationRetry(input);
    if (acknowledged) {
      if (this.designUpdates) {
        await this.ensureDesignWorktree(acknowledged.task.id).catch(() => undefined);
        const updates = await this.requireDesignUpdates().catch(() => undefined);
        await updates?.dispatch(acknowledged.task.id).catch(() => undefined);
      }
      return this.getDesign(acknowledged.task.id);
    }

    const agentProfile = resolveAgentProfile((await this.appSettingsStore.get()).agentProfiles, input.agentProfileId);
    const designUpdates = await this.requireDesignUpdates();
    const adapter = this.runtimeRegistry.require(input.runtimeId);
    this.assertRuntimeEnabled(input.runtimeId);
    await this.assertRuntimeAllowedInCurrentSurface(adapter);
    const source = this.requireDesignSource();
    const create = async (
      attachments: readonly Pick<
        AgentAttachmentSelection,
        'kind' | 'mediaType' | 'byteCount' | 'sha256'
      >[]
    ) => {
      const execution = await prepareDesignCreationExecution(
        adapter,
        this.designExecutionSettings(input.runtimeId, {
          runtimeId: input.runtimeId,
          model: input.model,
          modelProvider: input.modelProvider,
          reasoningEffort: input.reasoningEffort
        }),
        attachments,
        this.allowCandidateDesignModels
      );
      if (input.source?.kind === 'EXISTING_REPOSITORY') {
        const selected = input.source;
        const inspection = await this.inspectDesignRepository({ repositoryId: selected.repositoryId });
        const base = inspection.bases.find((item) => item.refName === selected.baseRef);
        if (!base || base.sha !== selected.expectedBaseSha) {
          throw new UserFacingError('The selected base changed. Refresh the branches and select the base again.');
        }
        return this.store.serializePersistenceMutation(async () => {
          const bundle = await this.store.createDesignBundle({ request: input, agentProfile,
            agentSettings: execution.settings, repository: inspection.repository });
          const spec = this.requireDesignWorktrees().buildSpecFromBase(bundle.task, {
            baseRef: base.refName?.slice('refs/heads/'.length), baseSha: base.sha
          });
          await this.store.createIterationAndWorktree({ task: bundle.task, ...spec });
          return bundle;
        });
      }
      const repositoryInput = await source.prepareBlankRepository({
        creationToken: input.creationToken
      });
      try {
        return await this.store.createDesignBundle({
          request: input,
          agentProfile,
          agentSettings: execution.settings,
          repository: repositoryInput
        });
      } catch (error) {
        const stored = await this.store.snapshot();
        await source
          .reconcileOrphanedRepositories(stored.repositories)
          .catch(() => undefined);
        throw error;
      }
    };
    const bundle = input.attachmentDraftId
      ? await this.withAttachmentDraft(input.attachmentDraftId, async () => {
          const draft = await this.store.listAttachmentDraft(input.attachmentDraftId!);
          return create(draft.attachments);
        })
      : await create([]);
    await this.ensureDesignWorktree(bundle.task.id, true);
    await designUpdates.dispatch(bundle.task.id).catch(() => undefined);
    this.emitDesignUpdate(bundle.task.id, { reason: 'created' });
    return this.getDesign(bundle.task.id);
  }

  submitDesignTurn(
    input: SubmitDesignTurnRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design update', () =>
      this.withRuntimeOperation(async () => {
        const designUpdates = await this.requireDesignUpdates();
        const retry = await this.store.resolveInlineDesignTurnRetry(input);
        if (retry) {
          await designUpdates.dispatch(input.designId).catch(() => undefined);
          return this.getDesign(input.designId);
        }
        const task = await this.requireDesignTask(input.designId, 'Design update');
        const accept = async () => {
          let attachments: readonly Pick<
            AgentAttachmentSelection,
            'kind' | 'mediaType' | 'byteCount' | 'sha256'
          >[] = [];
          if (input.attachmentDraftId) {
            const draft = await this.requireDesignDrafts().get(input.designId);
            if (draft?.attachmentDraftId !== input.attachmentDraftId) {
              throw new Error('The attached files do not belong to this Design draft.');
            }
            attachments = (
              await this.validateDesignAttachmentDraft(task, input.attachmentDraftId)
            ).attachments;
          } else {
            await this.assertDesignTaskSupported(task, attachments);
          }
          await this.store.createInlineDesignTurn(input);
        };
        if (input.attachmentDraftId) {
          await this.withAttachmentDraft(input.attachmentDraftId, accept);
        } else {
          await accept();
        }
        await designUpdates.dispatch(input.designId).catch(() => undefined);
        this.emitDesignUpdate(input.designId, { reason: 'message-accepted' });
        return this.getDesign(input.designId);
      })
    );
  }

  private inspectDesignForAgent(
    input: Parameters<DesignUpdateCoordinator['inspectDesign']>[0]
  ): ReturnType<DesignUpdateCoordinator['inspectDesign']> {
    if (!this.designUpdates) {
      throw new UserFacingError('Designs are not available here.');
    }
    return this.designUpdates.inspectDesign(input);
  }

  addDesignReferences(
    input: AddDesignReferencesRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Reference addition', () =>
      this.withRuntimeOperation(() =>
        this.withAttachmentDraft(input.attachmentDraftId, async () => {
          await this.requireDesignUpdates();
          const task = await this.requireDesignTask(input.designId, 'Reference addition');
          const draft = await this.store.listAttachmentDraft(input.attachmentDraftId);
          await this.assertDesignTaskSupported(task, draft.attachments);
          await this.store.addDesignReferences(input);
          this.emitDesignUpdate(input.designId, { reason: 'references-added' });
          return this.getDesign(input.designId);
        })
      )
    );
  }

  removeDesignReference(
    input: RemoveDesignReferenceRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Reference removal', async () => {
      await this.requireDesignTask(input.designId, 'Reference removal');
      await this.store.removeDesignReference(input);
      this.emitDesignUpdate(input.designId, {
        reason: 'reference-removed',
        referenceId: input.referenceId
      });
      return this.getDesign(input.designId);
    });
  }

  importDesignReferenceAsset(
    input: ImportDesignReferenceAssetRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Asset import', async () => {
      const designUpdates = await this.requireDesignUpdates();
      return designUpdates.withExclusiveAccess(input.designId, async () => {
        const detail = await this.store.getDesignDetail(input.designId);
        this.assertNoActiveTaskRun(
          await this.store.snapshot(),
          input.designId,
          'importing a project asset'
        );
        if (
          detail.turns.some(
            (turn) => turn.outcome === undefined && turn.runId === undefined
          )
        ) {
          throw new UserFacingError('Wait for queued Design messages before importing a project asset.');
        }
        if (!detail.currentWorktree) {
          throw new UserFacingError('The Design workspace is not ready.');
        }
        if (detail.repository.kind !== 'DESIGN_MANAGED') {
          throw new UserFacingError('Ask the agent to incorporate references using this application’s asset conventions.');
        }
        const stored = await this.store.readDesignReferenceContent(
          input.designId,
          input.referenceId
        );
        const receipt = await this.requireDesignSource().importProjectAsset({
          designId: input.designId,
          repository: detail.repository,
          worktree: detail.currentWorktree,
          displayName: stored.content.displayName,
          bytes: stored.content.bytes,
          sha256: stored.sha256
        });
        try {
          await this.store.recordDesignReferenceAsset({
            ...input,
            projectAssetPath: receipt.relativePath
          });
        } catch (error) {
          try {
            await this.requireDesignSource().rollbackProjectAsset(receipt);
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'The asset link failed and the copied project file could not be removed.'
            );
          }
          throw error;
        }
        await this.refreshDesignGitEvidence(input.designId);
        this.emitDesignUpdate(input.designId, {
          reason: 'reference-imported',
          referenceId: input.referenceId
        });
        return this.getDesign(input.designId);
      });
    });
  }

  cancelDesignTurn(
    input: CancelDesignTurnRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withRuntimeOperation(async () => {
      const designUpdates = await this.requireDesignUpdates();
      await designUpdates.cancelTurn(input.designId, input.turnId);
      return this.getDesign(input.designId);
    });
  }

  restartDesignPreview(
    input: RestartDesignPreviewRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design Preview restart', () =>
      this.withRuntimeOperation(async () => {
        const designUpdates = await this.requireDesignUpdates();
        await designUpdates.restartReadyRevision(input.designId, input.revisionId);
        return this.getDesign(input.designId);
      })
    );
  }

  restoreDesignRevision(
    input: RestoreDesignRevisionRequest
  ): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design restore', () =>
      this.withRuntimeOperation(async () => {
        await this.requireDesignUpdates().then((updates) =>
          updates.restoreRevision(input)
        );
        return this.getDesign(input.designId);
      })
    );
  }

  duplicateDesign(input: DuplicateDesignRequest): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design duplicate', () =>
      this.withRuntimeOperation(async () => {
        const targetDesignId = await this.requireDesignUpdates().then((updates) =>
          updates.duplicateDesign(input)
        );
        return this.getDesign(targetDesignId);
      })
    );
  }

  renameDesign(input: RenameDesignRequest): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design rename', async () => {
      await this.store.renameDesign(input.designId, input.title);
      this.emitDesignUpdate(input.designId, { reason: 'renamed' });
      return this.getDesign(input.designId);
    });
  }

  archiveDesign(input: ArchiveDesignRequest): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design archive', async () => {
      const updates = await this.requireDesignUpdates();
      return updates.withExclusiveAccess(input.designId, async () => {
        const detail = await this.store.getDesignDetail(input.designId);
        if (!detail.actions.canArchive) throw new UserFacingError('Stop the current Design update before archiving.');
        if ((await this.store.snapshot()).runs.some((run) => run.taskId === input.designId && run.mode === 'PREVIEW' && ACTIVE_AGENT_RUN_STATUSES.has(run.status))) {
          throw new UserFacingError('Stop the Preview agent before archiving.');
        }
        await this.designPreviews.stopTask(input.designId);
        await this.agents.releaseTask(input.designId);
        await this.store.archiveDesign(input.designId);
        this.emitDesignUpdate(input.designId, { reason: 'archived' });
        return this.getDesign(input.designId);
      });
    });
  }

  reopenDesign(input: ArchiveDesignRequest): Promise<DesignDetailSnapshot> {
    return this.withTaskAction(input.designId, 'Design archive', async () => {
      await this.store.reopenDesign(input.designId);
      this.emitDesignUpdate(input.designId, { reason: 'reopened' });
      return this.getDesign(input.designId);
    });
  }

  async refinePrompt(input: RefinePromptRequest): Promise<RefinePromptResponse> {
    return this.withRuntimeOperation(() => this.refinePromptLocked(input));
  }

  private async refinePromptLocked(
    input: RefinePromptRequest
  ): Promise<RefinePromptResponse> {
    await this.assertAgentRuntimeAvailable();
    const repository = await this.requireAvailableRepository(input.repositoryId);
    // Refinement runs on the connection Settings names, on its runtime.
    const configuredRuntimeId =
      this.appSettings.promptRefinementRuntimeId ??
      this.appSettings.defaultRuntimeId;
    const runtimeId = input.runtimeId ?? configuredRuntimeId;
    this.assertRuntimeEnabled(runtimeId);
    const useConfiguredModel = runtimeId === configuredRuntimeId;
    const adapter = this.runtimeRegistry.require(runtimeId);
    await this.assertRuntimeAllowedInCurrentSurface(adapter);
    const refinementSupport = projectAgentExecutionSupport(
      await adapter.capabilities(),
      'PROMPT_REFINEMENT'
    );
    if (!refinementSupport.supported) throw new UserFacingError(refinementSupport.reason);
    const attachments = input.attachmentDraftId
      ? toAgentTurnAttachments(
          await this.store.verifyAttachmentDraft(input.attachmentDraftId)
        )
      : [];
    // The refinement runs on its provider's active source, which resolves its model too.
    const refinementConnectionId = await this.connections.sourceFor(runtimeId);
    const refinementExecution = await adapter.resolveExecution({
      settings: {
        runtimeId,
        ...(refinementConnectionId ? { connectionId: refinementConnectionId } : {}),
        model:
          input.model ??
          (useConfiguredModel ? this.appSettings.promptRefinementModel : undefined),
        modelProvider:
          input.modelProvider ??
          (useConfiguredModel
            ? this.appSettings.promptRefinementModelProvider
            : undefined),
        sandbox: 'READ_ONLY',
        networkAccess: false,
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      },
      attachments
    });
    const refinementSettings = {
      ...refinementExecution.settings,
      ...(refinementConnectionId ? { connectionId: refinementConnectionId } : {})
    };
    const targetModel = await this.resolvePromptRefinementTargetModel(input);
    let refined: RefinePromptResponse;
    const requestId = input.requestId?.trim() || randomUUID();
    try {
      refined = await this.promptRefiner.refine({
        requestId,
        repositoryPath: repository.path,
        input: input.input,
        title: input.title,
        refinementModel: refinementExecution.model,
        settings: refinementSettings,
        targetModel,
        attachments
      });
    } catch (error) {
      this.refinementBilling.delete(requestId);
      throw error;
    }
    const billing = this.refinementBilling.get(requestId);
    this.refinementBilling.delete(requestId);
    if (billing) refined = { ...refined, billing };
    this.events.emit({
      type: 'prompt.refined',
      taskId: 'prompt-preview',
      payload: refined,
      at: new Date().toISOString()
    });
    return refined;
  }

  cancelPromptRefinement(input: CancelPromptRefinementRequest): Promise<void> {
    return this.withRuntimeOperation(async () => {
      await this.promptRefiner.cancel(input.requestId);
    });
  }

  private async startPromptRefinementRuntimeTurn(
    input: PromptRefinementRunRequest
  ) {
    return this.startTransientReadOnlyRuntimeTurn({
      owner: { kind: 'PROMPT_REFINEMENT', requestId: input.requestId },
      scope: { kind: 'PROMPT_REFINEMENT', requestId: input.requestId },
      runtimeId: input.refinementModel.runtimeId,
      model: input.refinementModel.model,
      settings: input.settings,
      primaryCwd: input.repositoryPath,
      readRootKind: 'REPOSITORY',
      purpose: 'PROMPT_REFINEMENT',
      generationKey: input.requestId,
      operationId: `prompt-refinement:${input.requestId}`,
      instruction: input.instruction,
      attachments: input.attachments,
      timeoutMs: 90_000,
      label: 'Prompt refinement',
      terminationError: (cause) =>
        new PromptRefinementTerminationUnconfirmedError(cause),
      isTerminationError: (cause) =>
        cause instanceof PromptRefinementTerminationUnconfirmedError
    });
  }

  private async startTransientReadOnlyRuntimeTurn(input: {
    owner: AgentOwnerScope;
    scope: AgentRunScope;
    runtimeId: AgentRuntimeId;
    model: string;
    settings: AgentExecutionSettings;
    primaryCwd: string;
    readRootKind: 'REPOSITORY' | 'EMPTY_MANAGED';
    purpose: AgentRuntimePurpose;
    generationKey: string;
    operationId: string;
    instruction: string;
    attachments: readonly AgentTurnAttachment[];
    timeoutMs: number;
    label: string;
    terminationError(cause: unknown): Error;
    isTerminationError(cause: unknown): boolean;
  }) {
    const sessionId = randomUUID();
    const runId = randomUUID();
    const executionContext = await this.agents.buildExecutionContext(
      input.runtimeId,
      {
        sessionId,
        primaryCwd: input.primaryCwd,
        readRoots: [
          {
            canonicalPath: input.primaryCwd,
            kind: input.readRootKind
          },
          // The files of a draft lie in one folder of their own.
          ...await Promise.all([...new Set(input.attachments.map((file) => path.dirname(file.path)))]
            .map(async (folder) => ({ canonicalPath: await realpath(folder), kind: 'GIVEN_FILES' as const })))
        ],
        modelSettings: input.settings,
        clientOperationId: input.operationId
      }
    );
    const prepared = await this.agents.prepareTurn({
      sessionId,
      runId,
      owner: input.owner,
      scope: input.scope,
      runtimeId: input.runtimeId,
      model: input.model,
      purpose: input.purpose,
      generationKey: input.generationKey,
      executionContext,
      prompt: input.instruction,
      priority: 'TASK_FOREGROUND',
      clientOperationId: input.operationId,
      createdAt: new Date().toISOString(),
      attachmentSelection: toAgentAttachmentSelection(input.attachments)
    });
    if (input.owner.kind === 'PROMPT_REFINEMENT' && prepared.run.billing) {
      this.refinementBilling.set(input.owner.requestId, structuredClone(prepared.run.billing));
    }
    try {
      const started = await this.agents.startPreparedTurnNow(
        prepared.queueEntry.id,
        `${input.operationId}:start`,
        input.attachments
      );
      if (started.status === 'RECOVERY_REQUIRED') {
        throw input.terminationError(
          new Error(
            started.terminalReason ?? 'The provider start result requires recovery.'
          )
        );
      }
    } catch (cause) {
      if (input.isTerminationError(cause)) throw cause;
      const run = await this.agentRuntimeStore.getRun(runId).catch(() => undefined);
      if (!run || !['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(run.status)) {
        throw input.terminationError(cause);
      }
      try {
        await this.agents.finishRuntimeTurn(runId);
      } catch (cleanupCause) {
        throw input.terminationError(cleanupCause);
      }
      if (await this.agentRuntimeStore.getRun(runId).catch(() => undefined)) {
        throw input.terminationError(cause);
      }
      throw cause;
    }

    const stopAndConfirm = async (reason: string, suffix: string) => {
      const stopped = await this.agents.interruptTurn(
        runId,
        reason,
        `${input.operationId}:${suffix}`
      );
      if (['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(stopped.status)) {
        return;
      }
      if (stopped.status === 'RECOVERY_REQUIRED') {
        throw input.terminationError(
          new Error(stopped.terminalReason ?? 'The provider stop result is uncertain.')
        );
      }
      if (
        stopped.status === 'INTERRUPTING' &&
        stopped.interruptDelivery === 'AMBIGUOUS'
      ) {
        throw input.terminationError(
          new Error(
            stopped.terminalReason ??
              'The provider accepted work, but Task Monki could not confirm that it stopped.'
          )
        );
      }
      try {
        const terminal = await this.agents.waitForRuntimeTurn(runId, 15_000);
        if (!['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(terminal.run.status)) {
          throw new Error(`${input.label} stop ended with ${terminal.run.status}.`);
        }
      } catch (cause) {
        throw input.terminationError(cause);
      }
    };
    let stopWork: Promise<void> | undefined;
    const stopAndConfirmOnce = (reason: string, suffix: string) => {
      stopWork ??= stopAndConfirm(reason, suffix);
      return stopWork;
    };

    const result = this.agents
      .waitForRuntimeTurn(runId, input.timeoutMs)
      .then(({ run, output }) => {
        if (run.status !== 'COMPLETED') {
          throw new ReadingRunFailedError(this.runtimeRegistry.require(input.runtimeId).descriptor.displayName, run);
        }
        return {
          output,
          attachmentSubmissions: [...(run.attachmentSubmissions ?? [])]
        };
      })
      .catch(async (error: unknown) => {
        const run = await this.agentRuntimeStore.getRun(runId);
        if (
          run &&
          !['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(run.status)
        ) {
          await stopAndConfirmOnce(
            `${input.label} timed out or was canceled.`,
            'stop'
          );
        }
        throw error;
      })
      .finally(() => this.agents.finishRuntimeTurn(runId));

    return {
      result,
      cancel: () => stopAndConfirmOnce(`${input.label} was canceled.`, 'cancel')
    };
  }

  private async resolvePromptRefinementTargetModel(input: RefinePromptRequest) {
    const targetRuntimeId = input.targetRuntimeId ?? this.appSettings.defaultRuntimeId;
    try {
      this.assertRuntimeEnabled(targetRuntimeId);
      const targetAdapter = this.runtimeRegistry.require(targetRuntimeId);
      const resolved = await targetAdapter.resolveExecution({
        settings: {
          runtimeId: targetRuntimeId,
          model: input.targetModel,
          modelProvider: input.targetModelProvider,
          sandbox: 'READ_ONLY',
          networkAccess: false,
          approvalPolicy: 'never',
          approvalsReviewer: 'user'
        },
        // This lookup supplies capability context to the refiner. Attachment
        // compatibility remains enforced when the task actually runs.
        attachments: []
      });
      return resolved.model;
    } catch {
      return undefined;
    }
  }

  async inspectWorktreePreparation(
    input: InspectWorktreePreparationRequest
  ): Promise<WorktreePreparationInspection> {
    const task = await this.requireNormalTask(input.taskId, 'Manual worktree preparation');
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const existing = await this.store.getCurrentWorktree(task.id);
    if (existing && !['REMOVED', 'REMOVING'].includes(existing.status)) {
      // Before the first turn it offers the bases again (`worktreeBaseChangeBlocker`).
      if (!await this.baseChangeBlocker(task, existing)) return this.inspectNewWorktreePreparation(task, repository);
      return {
        mode: 'RECOVER',
        taskId: task.id,
        repositoryName: repository.name,
        worktree: existing
      };
    }
    return this.inspectNewWorktreePreparation(task, repository);
  }

  async prepareWorktree(input: PrepareWorktreeRequest): Promise<PrepareWorktreeResult> {
    if (input.intent !== 'CREATE' && input.intent !== 'RECOVER') {
      throw new Error('Worktree preparation requires an explicit CREATE or RECOVER intent.');
    }
    return this.withTaskAction(input.taskId, 'Worktree preparation', async () => {
      const task = await this.requireTask(input.taskId);
      if (task.kind !== 'DESIGN') return this.prepareWorktreeUnlocked(input);
      if (input.intent !== 'RECOVER') throw new UserFacingError('Select the repository base when creating a Design.');
      const updates = await this.requireDesignUpdates();
      return updates.withExclusiveAccess(task.id, async () => {
        const detail = await this.store.getDesignDetail(task.id);
        if (designRunActive(detail.currentRun) || task.workflowPhase === 'ARCHIVED') throw new UserFacingError('Stop the Design before recovering its workspace.');
        const recorded = detail.currentWorktree;
        if (!recorded || recorded.ownership !== 'MANAGED') throw new UserFacingError('The recorded Design worktree is unavailable.');
        const accepted = (await this.store.snapshot()).gitSnapshots.find((item) => item.id === task.acceptedWorkspaceSnapshotId);
        if (isWorkRepository(detail.repository) && !accepted?.headSha) throw new Error('The accepted Design source is unavailable.');
        const owner = this.requireDesignWorktrees();
        const observed = await owner.verify(recorded, detail.repository.path);
        if (observed.status === 'PRESENT') {
          const stored = await this.store.updateWorktree(observed, 'WORKTREE_VERIFIED');
          await this.refreshDesignGitEvidence(task.id);
          this.emitDesignUpdate(task.id, { reason: 'workspace-recovered' });
          return { outcome: 'PREPARED', worktree: stored };
        }
        if (observed.status !== 'MISSING') throw new Error('Recover is available only for a missing worktree. Existing bytes were preserved.');
        const created = await owner.create({ ...recorded, headSha: accepted?.headSha ?? recorded.headSha }, detail.repository.path);
        const stored = await this.store.updateWorktree(created, 'WORKTREE_CREATED');
        const snapshot = await this.refreshDesignGitEvidence(task.id);
        if (isWorkRepository(detail.repository)) await this.store.acceptDesignWorkspaceSnapshot(task.id, snapshot.id);
        this.emitDesignUpdate(task.id, { reason: 'workspace-recovered' });
        return { outcome: 'PREPARED', worktree: stored };
      });
    });
  }

  /**
   * The Git host repository a call on This computer reaches, and the checkout it runs in, for its
   * loan: the repository its input names, the one a task was opened from, the checkout's own on the
   * platform its delivery uses (`origin`, else its first remote there), or the one a listing reads
   * (`listingRemote`). Undefined where a folder reaches none, so it borrows nothing.
   */
  async gitHostTarget(input: {
    taskId?: string;
    repositoryId?: string;
    remote?: RemoteRepositoryRef;
    query?: string;
    issue?: RemoteWorkRef;
    pullRequest?: RemoteWorkRef;
    /** One on GitHub by its name, where the call is about no folder yet. */
    repository?: string;
  }): Promise<GitHostTarget | undefined> {
    if (input.repository) {
      const [owner, name] = gitHubName(input.repository);
      return { repositoryPath: '', provider: 'GITHUB', repository: { owner, name } };
    }
    const task = input.taskId ? await this.store.getTask(input.taskId) : undefined;
    const repositoryId = task?.repositoryId ?? input.repositoryId;
    if (!repositoryId) return undefined;
    const repository = await this.requireAvailableRepository(repositoryId);
    if (repository.kind !== 'FOLDER') return undefined;
    const remotes = () => listCheckoutRemoteRepositories(repository.path);
    const listed = async () => {
      const all = await remotes();
      try {
        return all.length > 0 ? listingRemote(all, input) : undefined;
      } catch {
        // The listing says which remote it lacks; its default borrows meanwhile.
        return input.remote ?? all[0];
      }
    };
    const named = task?.remoteSource ? taskRemoteSourceRef(task.remoteSource).repository
      : input.issue?.repository ?? input.pullRequest?.repository ?? (task ? input.remote ?? folderRemote(await remotes()) : await listed());
    if (!named) return undefined;
    // A GitLab project's namespace may hold groups within groups: the name is its last segment.
    const split = named.path.lastIndexOf('/');
    return { repositoryPath: repository.path, provider: named.provider, repository: { owner: named.path.slice(0, split), name: named.path.slice(split + 1) } };
  }

  private async prepareWorktreeUnlocked(
    input: PrepareWorktreeRequest
  ): Promise<PrepareWorktreeResult> {
    const task = await this.requireTask(input.taskId);
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const found = await this.store.getCurrentWorktree(task.id);
    const existing = found && !['REMOVED', 'REMOVING'].includes(found.status) ? found : undefined;
    // A prepared worktree is kept, unless it takes another base before the first turn.
    if (existing && input.intent === 'CREATE' && await this.baseChangeBlocker(task, existing)) {
      return { outcome: 'BASE_ALREADY_BOUND', worktree: existing };
    }
    if (existing && input.intent !== 'CREATE') {
      const verified = await this.worktrees.verify(existing, repository.path);
      // A folder known to be gone is not found gone again.
      const stored = verified.status === 'MISSING' && sameWorktreeObservation(existing, verified)
        ? existing
        : await this.store.updateWorktree(verified, 'WORKTREE_VERIFIED');
      if (stored.status === 'PRESENT') {
        await this.refreshEvidenceInternal(
          { taskId: task.id },
          { persistOnlyIfChanged: true, verifiedWorktree: stored }
        );
        return { outcome: 'PREPARED', worktree: stored };
      }
      if (!['MISSING', 'PRUNABLE'].includes(stored.status) || existing.ownership === 'EXTERNAL') {
        throw new UserFacingError(stored.error ?? `The worktree is ${stored.status.toLowerCase()}. Resolve its Git state before restoring it.`);
      }
      await this.validateAndRecordRepository(task);
      return {
        outcome: 'PREPARED',
        worktree: await this.resumeWorktreePreparation(task, stored, repository)
      };
    }

    if (input.intent !== 'CREATE') {
      throw new UserFacingError('Prepare the worktree first.');
    }

    const inspection = await this.inspectNewWorktreePreparation(task, repository);
    const selectedBase = inspection.bases.find(
      (candidate) => candidate.refName === input.baseRef
    );
    if (!selectedBase || selectedBase.sha !== input.expectedBaseSha) {
      return {
        outcome: 'BASE_CHANGED',
        inspection
      };
    }
    return this.bindWorktree(task, repository, { baseRef: selectedBase.refName?.slice('refs/heads/'.length), baseSha: selectedBase.sha }, existing);
  }

  /** Makes the task's worktree from this base, in place of one that nothing was done in. */
  private async bindWorktree(task: Task, repository: Repository, base: { baseRef?: string; baseSha: string }, existing?: WorktreeRecord): Promise<PrepareWorktreeResult> {
    if (existing && existing.baseRef === base.baseRef && existing.baseSha === base.baseSha) return { outcome: 'BASE_ALREADY_BOUND', worktree: existing };
    await this.validateAndRecordRepository(task);
    if (existing) await this.releaseUnusedWorktree(task, existing, repository.path);
    return { outcome: 'PREPARED', worktree: await this.createAndPrepareWorktree(task, this.worktrees.buildSpecFromBase(task, base)) };
  }

  private async inspectNewWorktreePreparation(
    task: Task,
    repository: Repository
  ): Promise<WorktreePreparationCreateInspection> {
    const bases = await this.basesOf(repository);
    return {
      mode: 'CREATE',
      taskId: task.id,
      repositoryName: repository.name,
      bases
    };
  }

  private async resumeWorktreePreparation(
    task: Task,
    worktree: WorktreeRecord,
    repository: Repository
  ): Promise<WorktreeRecord> {
    try {
      const source = task.remoteSource;
      const expected = worktree.headSha ?? worktree.baseSha;
      // A pull request's recorded head may not be in the checkout any more; fetching it again
      // restores exactly that commit, or fails when the platform no longer has it.
      if (source?.kind === 'PULL_REQUEST' && !await hasCommit(repository.path, expected)) {
        await this.fetchPullRequestHead(repository.path, source);
        if (!await hasCommit(repository.path, expected)) {
          throw new UserFacingError(`The ${remoteWorkNoun(source.provider, 'PULL_REQUEST')} no longer has the recorded commit. Delete this task and open it again.`);
        }
      }
      const created = await this.worktrees.create(worktree, repository.path,
        { repair: true, ...(source?.kind === 'PULL_REQUEST' ? { env: UNTRUSTED_CHECKOUT_GIT_ENV } : {}) });
      const stored = await this.askForSetup(await this.store.updateWorktree(created, 'WORKTREE_CREATED'), repository);
      await this.refreshEvidenceInternal({ taskId: task.id });
      this.events.emit({
        type: 'worktree.updated',
        taskId: task.id,
        iterationId: stored.iterationId,
        worktreeId: stored.id,
        payload: stored,
        at: new Date().toISOString()
      });
      return stored;
    } catch (error) {
      const failed: WorktreeRecord = {
        ...worktree,
        status: 'ERROR',
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString()
      };
      await this.store.updateWorktree(failed, 'WORKTREE_FAILED');
      throw error;
    }
  }

  /** Fetches the head of the pull request a task was opened from into the repository's objects. */
  private async fetchPullRequestHead(repositoryPath: string, source: TaskRemoteSource): Promise<void> {
    const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repositoryPath), taskRemoteSourceRef(source).repository);
    await fetchRemoteObjects(repositoryPath, remote, [this.remoteWork.pullRequestHeadRef(source.provider, source.number)]);
  }

  /** Why the task's worktree takes no other base now (`worktreeBaseChangeBlocker`). */
  private async baseChangeBlocker(task: Task, worktree: WorktreeRecord): Promise<string | undefined> {
    return worktreeBaseChangeBlocker(task, worktree, (await this.store.snapshot()).runs);
  }

  /**
   * Before the agent's first turn, removes the task's worktree and its branch, both still at their
   * base, so the task is prepared again from another base in a new iteration. A change or a commit a
   * person made in it is refused, never discarded.
   */
  private async releaseUnusedWorktree(task: Task, worktree: WorktreeRecord, repositoryPath: string): Promise<void> {
    const blocker = await this.baseChangeBlocker(task, worktree);
    if (blocker) throw new UserFacingError(blocker);
    const verified = await this.worktrees.verify(worktree, repositoryPath);
    if (verified.status !== 'PRESENT') throw new UserFacingError(verified.error ?? 'Restore the worktree first.');
    const removed = await this.worktrees.removeUntouched(verified, repositoryPath, await this.leftOutOf(worktree));
    await this.store.updateWorktree(removed, 'WORKTREE_VERIFIED');
  }

  private async createAndPrepareWorktree(
    task: Task,
    spec: {
      branchName: string;
      worktreePath: string;
      baseRef?: string;
      baseSha: string;
    }
  ): Promise<WorktreeRecord> {
    const { worktree } = await this.store.createIterationAndWorktree({
      task,
      branchName: spec.branchName,
      worktreePath: spec.worktreePath,
      baseRef: spec.baseRef,
      baseSha: spec.baseSha
    });

    try {
      const repository = await this.requireAvailableRepository(task.repositoryId);
      const created = await this.worktrees.create(worktree, repository.path);
      const stored = await this.askForSetup(await this.store.updateWorktree(created, 'WORKTREE_CREATED'), repository);
      await this.refreshEvidenceInternal({ taskId: task.id });
      this.events.emit({
        type: 'worktree.updated',
        taskId: task.id,
        iterationId: stored.iterationId,
        worktreeId: stored.id,
        payload: stored,
        at: new Date().toISOString()
      });
      return stored;
    } catch (error) {
      const failed: WorktreeRecord = {
        ...worktree,
        status: 'ERROR',
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString()
      };
      await this.store.updateWorktree(failed, 'WORKTREE_FAILED');
      throw error;
    }
  }

  /**
   * Sends the person's words to a chat. The message is stored before this answers; its turn starts
   * after, or joins the one under way. The first message that stands in a task's chat is its goal.
   */
  async sendChatMessage(input: SendChatMessageRequest, origin?: ChatMessageOrigin): Promise<ChatMessage> {
    return this.withControlAction(async () => {
      this.assertAgentProviderAvailable();
      const task = await this.requireTask(input.taskId);
      if (task.kind === 'DESIGN' && input.side !== 'PREVIEW' && (input.chatId ?? task.id) === task.id) {
        throw new Error('A Design takes its messages with its own updates.');
      }
      if (input.side === 'PREVIEW') this.assertPreviewEnabled();
      if (input.subject !== undefined) input = { ...input, subject: askSubject(input.subject) };
      const first = (input.chatId ?? task.id) === task.id && (await this.store.listChatMessages(task.id)).every((message) => message.setAside || message.sender);
      if (first && task.kind === 'NORMAL' && !origin?.sender) {
        // A branch has its copies from what was said before it: they are no part of the person's next words.
        const given = (await this.store.getChat(task.id))?.origin ? [] : task.initialAttachmentIds ?? [];
        input = { ...input, attachmentIds: input.attachmentIds ?? given };
        await this.keepGoal(task, input.text);
      }
      return this.chats.send(input, origin);
    });
  }

  async tellRunningTurn({ taskId, id, text }: Pick<SendChatMessageRequest, 'taskId' | 'id' | 'text'>, origin: ChatMessageOrigin): Promise<boolean> {
    return this.withControlAction(async () => {
      const chat = await this.store.getChat(taskId, taskId);
      if (!chat || !(await this.chatTurns.state(chat)).takesNextStep) return false;
      await this.chats.send({ taskId, id, text }, origin);
      await this.chats.settled(taskId);
      const message = (await this.store.listChatMessages(taskId)).find((candidate) => candidate.id === id);
      // The turn ended meanwhile, or its agent refused the words: they would open a turn that nobody asked for.
      if (message?.state === 'WAITING') await this.chats.edit({ taskId, id });
      return message?.joined === true && message.state !== 'WAITING';
    });
  }

  takeBack({ taskId, id }: { taskId: string; id: string }): Promise<void> {
    return this.withControlAction(() => this.chats.edit({ taskId, id }));
  }

  private async keepGoal(task: Task, words: string): Promise<void> {
    if (task.kind === 'NORMAL' && words.trim() && !task.remoteSource) await this.store.setTaskGoal(task.id, words.trim());
  }

  /** Reads something of a project on its Git host for a bot, with a loan of its own. Nothing where the project has no host. */
  private async readHost<T>(repositoryId: string, read: (repository: Repository, remote: RemoteRepositoryOption) => Promise<T>): Promise<T | undefined> {
    const repository = await this.requireAvailableRepository(repositoryId);
    const remote = folderRemote(await listCheckoutRemoteRepositories(repository.path));
    if (!remote) return undefined;
    return this.borrowing('refreshGitHub', { repositoryId }, () => read(repository, remote));
  }

  hasPlaceForReview(): Promise<boolean> {
    return this.chatTurns.hasPlace('REVIEW');
  }

  readGit(folder: string, args: readonly string[]): Promise<string> {
    return git(folder, [...args], { timeout: BOT_GIT_MS, env: UNATTENDED_GIT_ENV });
  }

  async defaultTip(repositoryId: string, fresh = false): Promise<{ branch: string; commit: string }> {
    const { path: folder } = await this.requireAvailableRepository(repositoryId);
    const branch = await defaultBranchOf(folder);
    const newest = fresh ? await this.readHost(repositoryId, (_repository, remote) => fetchedBranchTip(folder, remote, branch)) : undefined;
    return { branch, commit: newest ?? await knownTip(folder, branch) };
  }

  branchChecks(repositoryId: string, commit?: string): Promise<BranchChecks | undefined> {
    return this.readHost(repositoryId, async ({ path: folder }, remote) =>
      this.delivery[remote.provider].commitChecks(remote, commit ?? await remoteBranchTip(folder, remote, await defaultBranchOf(folder)) ?? ''));
  }

  countIssues(repositoryId: string, label?: string): Promise<number | undefined> {
    return this.readHost(repositoryId, (_repository, remote) => this.delivery[remote.provider].countIssues(remote, label));
  }

  /** The fullest window of the agent that speaks in this chat, of those that count all of its models. */
  private async usedOfLimit(taskId: string): Promise<number | undefined> {
    const { runtimeId, agentSettings } = await this.requireTask(taskId);
    const source = agentSettings?.connectionId ?? await this.connections.sourceFor(runtimeId) ?? systemConnectionId(runtimeId);
    const now = new Date().toISOString();
    const windows = (this.usageOf(runtimeId, source).usage ?? []).filter(({ model, resetsAt }) => !model && resetsAt > now);
    return windows.length ? Math.max(...windows.map(({ usedPercent }) => usedPercent)) : undefined;
  }

  /** Those of these agents that can do this work, each with the connection that its next turn runs on. */
  private async connectedAgents(runtimeIds: Iterable<string>, work: AgentExecutionOperation): Promise<ConnectionCatalog[]> {
    const catalogs = await this.getConnectionCatalogUnlocked();
    const able: ConnectionCatalog[] = [];
    for (const runtimeId of new Set(runtimeIds)) {
      const source = await this.connections.sourceFor(runtimeId) ?? systemConnectionId(runtimeId);
      const catalog = catalogs.find(({ connectionId }) => connectionId === source);
      if (catalog?.startable && await this.canDo(runtimeId, work)) able.push(catalog);
    }
    return able;
  }

  /** With which agent a new bot speaks: the person's own choice for new work where that can, else the first connected one. */
  private async botVoice(): Promise<AgentExecutionSettings | undefined> {
    const able = await this.connectedAgents([this.appSettings.defaultRuntimeId, ...BOT_VOICES], 'BOT');
    // The state of an own login can be from before the person signed in, so a turn on it is tried where no other agent is connected.
    const chosen = able.find(({ state }) => state === 'connected') ?? able[0];
    return chosen && {
      runtimeId: chosen.runtimeId, ...(chosen.models.find(({ isDefault }) => isDefault)?.supportedReasoningEfforts.includes('medium') ? { reasoningEffort: 'medium' } : {})
    };
  }

  async readAgents(models?: string): Promise<AgentReading[]> {
    return this.withRuntimeOperation(async () => {
      const read = async () => [await this.getAgentRuntimeCatalogUnlocked(), await this.getConnectionCatalogUnlocked()] as const;
      let [catalog, connections] = await read();
      const unread = (runtimeId: string) => catalog.runtimes.some(({ preflight: { runtime, capabilities, readiness } }) => runtime.id === runtimeId && readiness.canStart &&
        capabilities.modelCatalog.activation === 'EXPLICIT' && readiness.checks.modelCatalog !== 'AVAILABLE');
      if (models !== undefined && unread(models)) {
        await this.agents.discoverAgentRuntimeModels(models, new Set(this.appSettings.disabledRuntimeIds));
        [catalog, connections] = await read();
      }
      return Promise.all(catalog.runtimes.map(async ({ preflight: { runtime, capabilities } }): Promise<AgentReading> => {
        const agent = runtime.id;
        const connectionId = await this.connections.sourceFor(agent) ?? systemConnectionId(agent);
        const connection = connections.find((candidate) => candidate.connectionId === connectionId);
        const shown = connection?.models.filter(({ hidden }) => !hidden) ?? [];
        const known = shown.length > 0 && !(isSystemConnectionId(connectionId) && unread(agent));
        const can = (work: AgentExecutionOperation) => projectAgentExecutionSupport(capabilities, work).supported;
        // A program can start although the last turn on its account was refused.
        const refused = connection?.state === 'expired' || connection?.state === 'error';
        const ready = connection?.startable === true && !refused;
        const { presets } = capabilities.executionPolicy;
        return {
          agent, name: runtime.displayName, connectionId, ready, ...(this.appSettings.disabledRuntimeIds.includes(agent) ? { off: true as const } : {}),
          ...(ready ? {} : { unready: connection?.unavailableReason ?? (refused ? 'It is signed out.' : 'It is not connected.') }),
          ...(connection?.usage ? { windows: connection.usage } : {}),
          can: [...(capabilities.attachmentDelivery.maturity === 'unsupported' ? [] : ['IMAGES' as const]), ...(can('REVIEW') ? ['REVIEW' as const] : []), ...(can('READING_CHAT') ? ['READ_ONLY' as const] : [])],
          ...(known ? {
            models: shown.map((model) => ({
              id: model.model, name: model.displayName || model.model, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}), ...(model.isDefault ? { standard: true as const } : {}),
              efforts: model.supportedReasoningEfforts, ...(model.defaultReasoningEffort ? { usualEffort: model.defaultReasoningEffort } : {}), images: model.inputModalities.some((modality) => modality.toLowerCase() === 'image')
            }))
          } : {}),
          presets: this.browserDevAgentBoundary ? presets.filter((preset) => !browserDevSettingsViolations(executionPresetSettings(preset)).length) : presets,
          lacks: Object.fromEntries(shown.flatMap(({ model, unavailablePresetIds }) => (unavailablePresetIds ? [[model, unavailablePresetIds]] : [])))
        };
      }));
    });
  }

  private async canDo(runtimeId: string, work: AgentExecutionOperation): Promise<boolean> {
    if (!this.runtimeRegistry.has(runtimeId)) return false;
    const adapter = this.runtimeRegistry.require(runtimeId);
    return roleReadiness(this.appSettings, adapter.descriptor).ready && projectAgentExecutionSupport(await adapter.capabilities(), work).supported;
  }

  /** It holds the task only while it asks and starts: until the page is there, the person can go on working in it. */
  async previewForLook(taskId: string, may: boolean, signal: AbortSignal, approved?: string): Promise<LookPreview> {
    const asked = await this.withQueuedTaskAction(taskId, 'Application preview', async () => {
      await this.applicationWorktree(taskId);
      const { task, worktree } = await this.requirePreviewContext(taskId);
      const running = await this.applications.running(worktree);
      if (running) return running;
      const known = (await this.requireRepository(task.repositoryId)).approvedPreviews ?? [];
      const start = await this.applications.startKnown(worktree, may ? known : [], signal, approved);
      if (may || !('why' in start) || start.why !== 'NOT_APPROVED') return start;
      return { ...start, words: 'No preview of these files runs, and the right to start one is missing.' };
    });
    return 'ready' in asked ? asked.ready : asked;
  }

  async withoutSecrets(text: string): Promise<string> {
    return redactCredentialText(text);
  }

  async previewReport(taskId: string): Promise<PreviewReport | undefined> {
    if (!await this.store.getCurrentWorktree(taskId)) return undefined;
    return this.applications.report(await this.applicationWorktree(taskId));
  }

  async tryTask({ taskId, path: place }: { taskId: string; path: string }, signal: AbortSignal): Promise<{ url: string; opened: boolean } | Extract<LookPreview, { kind: 'NOT_YET' }>> {
    validateDesignEntryPath(place);
    const preview = await this.previewForLook(taskId, true, signal);
    return preview.kind === 'RUNS' ? this.applications.open(await this.applicationWorktree(taskId), preview.attemptId, undefined, place) : preview;
  }

  async servesFiles(taskId: string): Promise<boolean> {
    const worktree = await this.store.getCurrentWorktree(taskId);
    return worktree?.status === 'PRESENT' && await this.applications.running(worktree) !== undefined;
  }

  servesLook(attemptId: string): Promise<boolean> {
    return this.applications.serves(attemptId);
  }

  async endLook(taskId: string, attemptId: string): Promise<void> {
    // A task that is gone took its preview with it.
    const worktree = await this.store.getCurrentWorktree(taskId).catch(() => undefined);
    if (worktree) await this.applications.endLook(worktree, attemptId);
  }

  private lookBrowser(): LookBrowser {
    const download = this.downloads?.state(DESIGN_BROWSER);
    if (download) return { missing: 'DOWNLOAD', bytes: download.bytes, ...(download.percent === undefined ? {} : { runs: true }) };
    return this.designBrowser && this.downloads?.entry('chrome') ? { pages: this.designBrowser } : { missing: 'SYSTEM' };
  }

  /** A task that no list shows, so that its worktree, setup and preview are made and removed as every other one's. */
  async lookCheckout(repositoryId: string, { branch, commit }: { branch: string; commit: string }, signal: AbortSignal): Promise<string> {
    const { path: folder } = await this.requireAvailableRepository(repositoryId);
    const task = (await this.store.snapshot()).tasks.find((candidate) => candidate.botCheckout && candidate.repositoryId === repositoryId) ??
      await this.store.createTask({ title: 'Default branch', prompt: 'Shows how a page was before a change.', repositoryId, botCheckout: true, agentSettings: { runtimeId: this.appSettings.defaultRuntimeId } });
    await this.withQueuedTaskAction(task.id, 'Checkout', () => this.withRuntimeOperation(async () => {
      if (!await this.store.getCurrentWorktree(task.id)) {
        await this.createAndPrepareWorktree(task, this.worktrees.buildSpecFromBase(task, { baseRef: branch, baseSha: commit }));
        return;
      }
      const { worktree } = await this.prepareWorktreeUnlocked({ taskId: task.id, intent: 'RECOVER' }) as { worktree: WorktreeRecord };
      if (worktree.headSha === commit) return;
      // Nobody works in this folder. What Git ignores stays, so an installation is only brought up to date.
      const write = { timeout: 120_000, env: GIT_HOOKS_OFF_ENV };
      await git(worktree.worktreePath, ['reset', '--quiet', '--hard', commit], write);
      await git(worktree.worktreePath, ['clean', '--quiet', '-fd'], write);
      await this.askForSetup(await this.store.updateWorktreeBase(worktree.id, { baseRef: branch, baseSha: commit, headSha: commit }), await this.requireRepository(repositoryId));
    }));
    await this.setUpWorktree(task.id, () => signal.aborted);
    return task.id;
  }

  /** A question in a side chat. The first one begins it, with the memory the main chat has now. */
  async sendSideChatMessage(input: SendChatMessageRequest & { side: 'SIDE' }): Promise<ChatMessage> {
    if (!input.chatId || input.chatId === input.taskId) throw new Error('A side chat has its own ID.');
    return this.sendChatMessage({ ...input, side: 'SIDE' });
  }

  stopSideChat(input: ChatRequest & { chatId: string }): Promise<void> {
    return this.stopChat(input);
  }

  editChatMessage(input: EditChatMessageRequest): Promise<void> {
    return this.withControlAction(() => this.chats.edit(input));
  }

  holdChatMessage(input: { taskId: string; id: string; editing: boolean }): Promise<void> {
    return this.withControlAction(() => this.chats.holdForEdit(input));
  }

  resendChatMessage(input: ResendChatMessageRequest): Promise<void> {
    return this.withControlAction(() => this.chats.resend(input));
  }

  resumeChat(input: ChatRequest): Promise<void> {
    return this.withControlAction(() => this.chats.resume(input));
  }

  /** Stop is never behind anything: it takes no lock. */
  stopChat(input: StopChatRequest): Promise<void> {
    return this.withControlAction(() => this.chats.stop(input));
  }

  /** Ends a turn whose agent may do something else now, and lets the chat go on (`ChatService.startOver`). */
  startOver(input: { taskId: string; id: string }, origin?: Pick<ChatMessageOrigin, 'fromBot'>): Promise<void> {
    return this.withControlAction(() => this.chats.startOver(input, origin));
  }

  async hasReviewer(agent: string): Promise<boolean> {
    if (!this.runtimeRegistry.has(agent)) return false;
    return (await this.runtimeRegistry.require(agent).capabilities()).executionPolicy.presets.some(({ approvalsReviewer }) => approvalsReviewer === 'auto_review');
  }

  /**
   * The same access with the agent's own reviewer in the person's place. Nothing where the agent has none, where this
   * model does not take it, or where that is not known. The sandbox and the network stay as they are.
   */
  async reviewedAccess(settings: AgentExecutionSettings): Promise<AgentExecutionSettings | undefined> {
    const { runtimeId, model, modelProvider } = settings;
    if (!runtimeId || !this.runtimeRegistry.has(runtimeId)) return undefined;
    const { executionPolicy } = await this.runtimeRegistry.require(runtimeId).capabilities();
    const { presets } = this.browserDevAgentBoundary ? browserDevExecutionPolicy(executionPolicy) : executionPolicy;
    const reviewed = presets.find((preset) => preset.approvalsReviewer === 'auto_review' && preset.approvalPolicy === settings.approvalPolicy && preset.sandbox === settings.sandbox);
    if (!reviewed) return undefined;
    const source = await this.connections.sourceFor(runtimeId, settings.connectionId) ?? systemConnectionId(runtimeId);
    // After a start of the app nobody read the agent's models yet, and what its first model does says nothing of the others.
    if (reviewed.someModels && !await this.knowModels(runtimeId, source)) return undefined;
    const models = (await this.getConnectionCatalogUnlocked()).find(({ connectionId }) => connectionId === source)?.models ?? [];
    const chosen = model && model !== 'default' ? models.find((candidate) => candidate.model === model && (!modelProvider || candidate.modelProvider === modelProvider)) : models.find(({ isDefault }) => isDefault);
    const takesIt = chosen ? !chosen.unavailablePresetIds?.includes(reviewed.id) : !reviewed.someModels;
    return takesIt ? { ...settings, approvalsReviewer: reviewed.approvalsReviewer } : undefined;
  }

  /** Has an agent say which models it has on this connection, where it did not yet. Whether they are known now. */
  private async knowModels(runtimeId: string, connectionId: string): Promise<boolean> {
    try {
      if (connectionId === systemConnectionId(runtimeId)) await this.agents.discoverAgentRuntimeModels(runtimeId, new Set(this.appSettings.disabledRuntimeIds));
      else if (!this.runtimeRegistry.getConnectionCatalogs().some((catalog) => catalog.connectionId === connectionId && catalog.models.length)) await this.connections.recheckRuntime(runtimeId);
      return true;
    } catch (error) {
      this.log?.(`The models of ${runtimeId} are not known: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Starts what waits for a free place now, past the limit of agents at once. */
  startChatNow(input: ChatRequest): Promise<void> {
    return this.withControlAction(async () => {
      const chatId = input.chatId ?? input.taskId;
      this.chatTurns.startBeyondLimit(chatId);
      this.chats.pump(input.taskId, chatId);
    });
  }

  updateChat(input: UpdateChatRequest, origin?: Pick<ChatMessageOrigin, 'fromBot'>): Promise<void> {
    return this.withControlAction(() => this.chats.update(input, origin));
  }

  removeChat(input: { taskId: string; chatId: string }): Promise<void> {
    return this.withControlAction(async () => {
      await this.chats.remove(input);
      await this.snapshots.remove(input.taskId, input.chatId).catch(() => undefined);
    });
  }

  countChatsEndingWith(input: ChatRequest): Promise<number> {
    return this.chats.endsWith(input);
  }

  readChatWaits(input: ChatRequest): Promise<Record<string, ChatWaitCause>> {
    return this.chats.waitCauses(input.taskId, input.chatId);
  }

  allowChatMessage(input: ResendChatMessageRequest): Promise<void> {
    return this.withControlAction(() => this.chats.allow(input));
  }

  previewGoingBack(input: { taskId: string; messageId: string }): Promise<GoingBackPreview> {
    return this.withControlAction(() => this.chatVersions.preview(input));
  }

  goBackInChat(input: GoBackInChatRequest): Promise<ChatMessage> {
    return this.withControlAction(() => this.chatVersions.goBack(input));
  }

  returnToChatVersion(input: ReturnToChatVersionRequest): Promise<void> {
    return this.withControlAction(() => this.chatVersions.returnTo(input));
  }

  /** One turn's diff between the files before and after it; absent where it is too large or not kept. */
  async readTurnDiff(input: { taskId: string; runId: string }): Promise<{ diff?: string }> {
    const run = await this.store.getRun(input.runId);
    const worktree = run?.taskId === input.taskId ? await this.store.getWorktree(run.worktreeId) : undefined;
    if (!run?.changes?.after || !worktree) return {};
    const diff = await this.reviewSnapshots.diffBetween(worktree.worktreePath, run.changes.before, run.changes.after);
    return typeof diff === 'string' ? { diff } : {};
  }

  /** What `/` offers: the app's own commands, and those of the agent the chat is with. */
  async listChatCommands(input: ChatRequest): Promise<ChatCommand[]> {
    const chatId = input.chatId ?? input.taskId;
    const [task, chat] = await Promise.all([this.requireTask(input.taskId), this.store.getChat(input.taskId, chatId)]);
    const sessionId = chat?.sessionId ?? task.currentAgentSessionId;
    const detail = sessionId ? await this.store.getTaskDetail(task.id) : undefined;
    const session = detail?.agentSessions.find((candidate) => candidate.id === sessionId);
    const turns = detail?.runs.filter((run) => run.sessionId === sessionId) ?? [];
    // Between turns alone, and once there is something to shorten; it reads the same for every agent.
    const canCompact = turns.some((run) => run.providerTurnId) && !turns.some((run) => isTurnUnderWay(run.status));
    const theirs = (session ? await this.agents.listCommands(session).catch(() => []) : [])
      .filter((command) => command.name !== COMPACT_COMMAND || canCompact)
      .map((command) => (command.name === COMPACT_COMMAND ? { ...command, description: 'Shorten its memory' } : command));
    const own: ChatCommand[] = [
      ...(chatId === input.taskId ? [{ name: 'side', description: 'Side chat', own: true as const }, { name: 'back', description: 'Change an earlier message', own: true as const }] : []),
      { name: 'clear', description: 'Start the next message fresh', own: true }
    ];
    return [...own, ...theirs.filter((command) => !own.some((known) => known.name === command.name))];
  }

  /** Files of the chat's folder by a part of their path, the closest first. */
  async searchChatFiles(input: { taskId: string; query: string }): Promise<string[]> {
    const task = await this.requireTask(input.taskId);
    const worktree = await this.store.getCurrentWorktree(task.id);
    const folder = worktree?.status === 'PRESENT' ? worktree.worktreePath : (await this.requireAvailableRepository(task.repositoryId)).path;
    return searchRepositoryFiles(folder, String(input.query ?? ''));
  }

  listChats(input: { query?: string }): Promise<ChatListEntry[]> {
    return this.chatLinks.list(input);
  }

  async arrangeChats(input: ArrangeChatsRequest): Promise<void> {
    return this.withControlAction(async () => {
      await this.store.arrangeChats(input);
      const at = new Date().toISOString();
      for (const taskId of input.taskIds) this.events.emit({ type: 'chat.updated', taskId, payload: { chatId: taskId }, at });
    });
  }

  async renameTask(input: { taskId: string; title: string }): Promise<void> {
    return this.withControlAction(async () => {
      await this.store.renameTask(input.taskId, input.title);
      this.events.emit({ type: 'task.updated', taskId: input.taskId, payload: await this.requireTask(input.taskId), at: new Date().toISOString() });
    });
  }

  /** A chat about a repository without a task. Its agent reads the repository's own folder and changes nothing. */
  async startTalk(input: StartTalkRequest): Promise<{ taskId: string }> {
    return this.withControlAction(async () => {
      const words = input.text.trim();
      const title = chatTitleFrom(words) || 'New chat';
      const repositoryId = input.repositoryId ?? (await this.noProject()).id;
      const task = await this.withRuntimeOperation(() => this.createTaskLocked({
        repositoryId, title, namedByFirstWords: true, prompt: words || title, creationToken: input.id,
        ...(input.settings?.runtimeId ? { runtimeId: input.settings.runtimeId } : {}),
        ...(input.settings ? { agentSettings: input.settings } : {}), ...(input.attachmentDraftId ? { attachmentDraftId: input.attachmentDraftId } : {})
      }, true));
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: task, at: new Date().toISOString() });
      await this.sendChatMessage({
        taskId: task.id, id: input.id, text: input.text,
        ...(task.initialAttachmentIds?.length ? { attachmentIds: task.initialAttachmentIds } : {}),
        ...(input.references?.length ? { references: input.references } : {})
      });
      return { taskId: task.id };
    });
  }

  /** Gives a chat without a task its own branch and files, in the project `repositoryId` where it had none. The chat goes on there with its memory. */
  async makeTalkTask(input: { taskId: string; repositoryId?: string }): Promise<void> {
    return this.withControlAction(async () => {
      await this.chats.stop({ taskId: input.taskId });
      await this.untilChatIsQuiet(input.taskId);
      await this.withQueuedTaskAction(input.taskId, 'Making a task of the chat', async () => {
        const detail = await this.store.getTaskDetail(input.taskId);
        const { task } = detail;
        const last = chatRuns(detail, task.id).at(-1);
        const first = detail.chatMessages.filter((message) => message.chatId === task.id && !message.sender).sort((left, right) => left.order - right.order)[0];
        await this.store.makeTalkTask(task.id, {
          title: task.title, prompt: first?.text || task.prompt, ...(input.repositoryId ? { repositoryId: input.repositoryId } : {})
        });
        await this.store.updateChat(task.id, task.id, ({ chat }) => {
          if (last) chat.startsFrom = { taskId: task.id, chatId: task.id, sessionId: last.sessionId, runId: last.id };
        });
        await this.withRuntimeOperation(async () => this.prepareChatWorktree(await this.requireTask(task.id)));
        this.events.emit({ type: 'task.updated', taskId: task.id, payload: await this.requireTask(task.id), at: new Date().toISOString() });
      });
    });
  }

  /** A new task that goes on from a turn's answer: with the agent's memory until then, on its own branch with the files of that turn. */
  async branchChat(input: { taskId: string; runId: string }): Promise<{ taskId: string }> {
    return this.withControlAction(async () => {
      const detail = await this.store.getTaskDetail(input.taskId);
      const { task } = detail;
      const run = chatRuns(detail, task.id).find((candidate) => candidate.id === input.runId);
      const source = detail.worktrees.find((candidate) => candidate.id === run?.worktreeId);
      if (task.kind !== 'NORMAL' || run?.status !== 'COMPLETED' || !source) throw new UserFacingError('A branch starts at a finished answer of a task.');
      await this.requireAvailableRepository(task.repositoryId);
      const branch = await this.store.createForkedAlternativeTask({
        title: branchTitle(task.title, (await this.store.snapshot()).tasks.map((other) => other.title)), prompt: taskGoal(task).trim() || task.title,
        repositoryId: task.repositoryId, runtimeId: run.runtimeId,
        // A turn can have had more access than its task, for itself alone.
        agentSettings: { ...withoutConnection(run.requestedSettings), ...(run.runtimeId === task.runtimeId ? accessIn(task.agentSettings) : {}) }, completionPolicy: task.completionPolicy, sourceTaskId: task.id, sourceRunId: run.id
      });
      await this.withQueuedTaskAction(branch.id, 'Making the branch', () => this.withRuntimeOperation(async () => {
        await this.validateAndRecordRepository(branch);
        const worktree = await this.createAndPrepareWorktree(branch, this.worktrees.buildSpecFromBase(branch, { baseRef: source.baseRef, baseSha: source.baseSha }));
        const tree = run.changes?.after ?? run.changes?.before;
        if (tree) await this.reviewSnapshots.restore(worktree.worktreePath, await this.reviewSnapshots.capture(worktree.worktreePath), tree);
        await this.store.updateChat(branch.id, branch.id, ({ chat }) => {
          chat.origin = { taskId: task.id, chatId: task.id, sessionId: run.sessionId, runId: run.id };
          chat.startsFrom = chat.origin;
          chat.cameFrom = { chatId: task.id, title: task.title };
        });
        await this.refreshEvidenceInternal({ taskId: branch.id });
      }));
      this.events.emit({ type: 'task.updated', taskId: branch.id, payload: await this.requireTask(branch.id), at: new Date().toISOString() });
      return { taskId: branch.id };
    });
  }

  /** Waits for the turn under way to end after its stop. */
  private async untilChatIsQuiet(taskId: string): Promise<void> {
    const until = Date.now() + CHAT_QUIET_WAIT_MS;
    for (;;) {
      await this.chats.settled(taskId);
      const { turn } = await this.store.readChatWork(taskId, taskId);
      if (!turn || turn.status === 'RECOVERY_REQUIRED') {
        if (turn) return;
        const last = (await this.requireTask(taskId)).currentRunId;
        if (last) await this.awaitPostRunEvidence(last);
        return;
      }
      if (Date.now() > until) throw new UserFacingError('The agent has not stopped yet. Try again when it has.');
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }

  /** The bot's lead of a task, where it leads it now. */
  private async leadOf(taskId: string): Promise<BotLead | undefined> {
    const lead = await this.botStores?.bots.get('leads', taskId);
    return lead?.state === 'LEADS' ? lead : undefined;
  }

  /**
   * What a task of a bot starts from: the default branch as its Git host has it now, whatever the person has checked out.
   * Their branches and their folder stay as they are. Without a Git host there is no merge that brings it the work which
   * it waited for, so it starts from the branch of that.
   */
  private async baseOfLedTask(task: Task, lead: BotLead): Promise<{ baseRef: string; baseSha: string }> {
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const branch = await defaultBranchOf(repository.path);
    const remote = folderRemote(await listCheckoutRemoteRepositories(repository.path));
    if (!remote) {
      const waited = lead.afterTaskId ? await this.store.getCurrentWorktree(lead.afterTaskId) : undefined;
      const tip = waited?.repositoryId === repository.id ? await git(repository.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${waited.branchName}^{commit}`]).then((sha) => sha.trim(), () => undefined) : undefined;
      return tip ? { baseRef: waited!.branchName, baseSha: tip } : { baseRef: branch, baseSha: await knownTip(repository.path, branch) };
    }
    const newest = await this.borrowing('prepareWorktree', { taskId: task.id, intent: 'CREATE' }, () => fetchedBranchTip(repository.path, remote, branch)).catch(() => undefined);
    if (newest) return { baseRef: branch, baseSha: newest };
    const baseSha = await knownTip(repository.path, branch);
    await this.botStores!.bots.log({
      botId: lead.botId, taskId: task.id, repositoryId: repository.id, at: new Date().toISOString(), kind: 'STARTED', words: task.title,
      note: `Its Git host did not answer, so it starts from ${branch} as this computer last saw it`
    });
    return { baseRef: branch, baseSha };
  }

  /** The task's worktree for its next turn: verified, restored where it is missing, or made from the current branch, or from the default one for the task of a bot. */
  private async prepareChatWorktree(task: Task): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    const found = await this.store.getCurrentWorktree(task.id);
    const existing = found && !['REMOVED', 'REMOVING'].includes(found.status) ? found : undefined;
    let result: PrepareWorktreeResult;
    const led = !existing && await this.leadOf(task.id);
    if (existing) result = await this.prepareWorktreeUnlocked({ taskId: task.id, intent: 'RECOVER' });
    else if (led) result = await this.bindWorktree(task, await this.requireAvailableRepository(task.repositoryId), await this.baseOfLedTask(task, led));
    else {
      const { bases } = await this.inspectNewWorktreePreparation(task, await this.requireAvailableRepository(task.repositoryId));
      const base = bases.find((candidate) => candidate.current) ?? bases[0]!;
      result = await this.prepareWorktreeUnlocked({ taskId: task.id, intent: 'CREATE', baseRef: base.refName, expectedBaseSha: base.sha });
    }
    if (result.outcome === 'BASE_CHANGED') throw new UserFacingError('The branch moved while the worktree was made. Send the message again.');
    return this.chatWorkspace(task.id, result.worktree);
  }

  /** A folder that was just made is prepared before the next message works in it. */
  private async askForSetup(worktree: WorktreeRecord, repository: Repository): Promise<WorktreeRecord> {
    if (!worktree.setup && !setsUpWorktrees(repository)) return worktree;
    return this.store.updateWorktreeSetup(worktree.id, setsUpWorktrees(repository) ? { environment: {}, status: 'WAITING' } : undefined);
  }

  /**
   * Prepares a new worktree as the person saved it for its repository, before the first message works in it. What fails,
   * and the code of a pull request, wait for the person. The agents' programs can change meanwhile.
   */
  private async setUpWorktree(taskId: string, stopped: () => boolean): Promise<void> {
    const known = await this.requireTask(taskId);
    const has = async () => (await this.store.getCurrentWorktree(taskId))?.setup;
    if (!setsUpWorktrees(await this.store.getRepository(known.repositoryId)) && !await has()) return;
    await this.withQueuedTaskAction(taskId, START_LABEL, async () => {
      const task = await this.requireTask(taskId);
      const { worktree } = await this.withRuntimeOperation(() => this.prepareChatWorktree(task));
      const repository = await this.requireAvailableRepository(task.repositoryId);
      // The person took the setup away since.
      if (worktree.setup?.status === 'WAITING' && !setsUpWorktrees(repository)) return;
      if (setupNeedsPerson(worktree.setup, task)) throw new ChatStartDeferred({ cause: 'FAILED', detail: 'The worktree is not set up.' });
      if (worktree.setup?.status !== 'WAITING') return;
      const running: WorktreeSetup = { ...worktree.setup, status: 'RUNNING', startedAt: new Date().toISOString() };
      const tell = async (setup: WorktreeSetup) => this.emitSetup(await this.store.updateWorktreeSetup(worktree.id, setup));
      await tell(running);
      const stop = new AbortController();
      const watch = setInterval(() => { if (stopped() || this.lifecycleState === 'SHUTTING_DOWN') stop.abort(); }, 200);
      let telling = Promise.resolve();
      try {
        const { failed, ...ended } = await setUpWorktree({
          setup: repository.worktreeSetup!, repositoryPath: repository.path, worktreePath: worktree.worktreePath, signal: stop.signal,
          loginPath: () => (this.loginPath ??= this.readLoginPath()),
          onLog: (log) => { telling = telling.then(() => tell({ ...running, log })).catch(() => undefined); }
        });
        await telling;
        const reason = !stop.signal.aborted ? failed : this.lifecycleState === 'SHUTTING_DOWN' ? SETUP_CLOSED : SETUP_STOPPED;
        await tell({ ...running, ...ended, status: reason ? 'FAILED' : 'SUCCEEDED', ...(reason ? { reason } : {}), endedAt: new Date().toISOString() });
        if (reason) throw new ChatStartDeferred({ cause: stop.signal.aborted ? 'STOPPED' : 'FAILED', detail: reason });
      } finally {
        clearInterval(watch);
      }
    });
  }

  /** The person's word on a setup that waits for it: run it, or work without it. What waited in the chat goes on. */
  async runWorktreeSetup({ taskId, intent }: RunWorktreeSetupRequest): Promise<WorktreeRecord> {
    return this.withTaskAction(taskId, 'Worktree setup', async () => {
      const task = await this.requireNormalTask(taskId, 'Worktree setup');
      const { id, setup } = await this.requireWorktree(task);
      if (!setup || !setupNeedsPerson(setup, task)) throw new UserFacingError('The setup does not wait for you.');
      const { environment } = setup;
      const stored = await this.store.updateWorktreeSetup(id, intent === 'SKIP' ? { environment, status: 'SKIPPED' } : { environment, status: 'WAITING', allowed: true });
      this.emitSetup(stored);
      return stored;
    }).then(async (stored) => {
      if (await this.store.getChat(taskId, taskId)) await this.chats.resume({ taskId });
      return stored;
    });
  }

  private emitSetup(worktree: WorktreeRecord): void {
    this.events.emit({ type: 'worktree.updated', taskId: worktree.taskId, iterationId: worktree.iterationId, worktreeId: worktree.id, payload: worktree, at: new Date().toISOString() });
  }

  async saveWorktreeSetup({ repositoryId, files, command }: SaveWorktreeSetupRequest): Promise<Repository> {
    const problem = worktreeSetupProblem({ files, command });
    if (problem) throw new UserFacingError(problem);
    if (!isWorkRepository(await this.requireRepository(repositoryId))) throw new Error('A Design has no setup.');
    const repository = await this.store.saveWorktreeSetup(repositoryId, { files: [...files], command: command.trim() });
    this.emitRepositoryUpdate(repository);
    return repository;
  }

  async listSetupFiles(repositoryId: string): Promise<string[]> {
    return listSetupFiles((await this.requireAvailableRepository(repositoryId)).path);
  }

  /** A setup that ran as the app closed did not end: the person decides on it again. */
  private async endLostSetups(): Promise<void> {
    for (const { id, setup } of (await this.store.snapshot()).worktrees) {
      if (setup?.status === 'RUNNING') await this.store.updateWorktreeSetup(id, { ...setup, status: 'FAILED', reason: SETUP_CLOSED, endedAt: new Date().toISOString() });
    }
  }

  /** A chat without a task reads the repository's own folder, whatever branch it is on. */
  private async prepareChatRepository(task: Task): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    if ((await this.requireRepository(task.repositoryId)).noProject) await this.noProject();
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const existing = await this.store.getCurrentWorktree(task.id);
    if (existing) return this.chatWorkspace(task.id, existing);
    const { bases } = await this.inspectNewWorktreePreparation(task, repository);
    const current = bases.find((candidate) => candidate.current) ?? bases[0]!;
    const created = await this.store.createIterationAndWorktree({
      task, branchName: current.displayName, worktreePath: repository.path, baseSha: current.sha, ownership: 'EXTERNAL', headSha: current.sha
    });
    return created;
  }

  private async chatWorkspace(taskId: string, worktree: WorktreeRecord): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    if (worktree.status !== 'PRESENT') throw worktreeNotReady(worktree);
    const iteration = await this.store.getCurrentIteration(taskId);
    if (!iteration || iteration.id !== worktree.iterationId) throw new Error('The worktree does not match the current state of the task.');
    return { iteration, worktree };
  }

  /** A message to an archived task takes it out of the archive, to the state it was archived from. */
  private async reopenForMessage(task: Task): Promise<Task> {
    const toPhase = phaseArchivedFrom((await this.store.snapshot()).events.filter((event) => event.taskId === task.id)) ?? 'IN_PROGRESS';
    const reopened = await this.store.transitionTask(task.id, toPhase, GUARDED_TRANSITION_REASON);
    this.events.emit({ type: 'task.updated', taskId: task.id, payload: reopened, at: new Date().toISOString() });
    return reopened;
  }

  async saveTaskReviewDraft(input: SaveTaskReviewDraftRequest): Promise<void> {
    return this.withControlAction(() => this.store.saveTaskReviewDraft(input.taskId, input.draft));
  }

  /** Stops one run by its id, such as a review. A chat's turn stops with its chat (`stopChat`). */
  async cancelRun(input: CancelRunRequest): Promise<void> {
    return this.withControlAction(async () => {
      const run = await this.store.getRun(input.runId);
      if (!run) return;
      if (run.chatId && run.mode !== 'DESIGN' && await this.store.getChat(run.taskId, run.chatId)) return this.chats.stop({ taskId: run.taskId, chatId: run.chatId });
      return this.withRuntimeOperation(() => this.agents.interruptRun(run.id));
    });
  }

  /**
   * The person's latest request after a review, and the agent's answer to each item
   * as its finished reply states them. A reply still running, or without the block,
   * answers nothing.
   */
  private async reviewRound(taskId: string, reviewRunId: string): Promise<{ record: ReviewRequestRecord; answers: ReviewResponseAnswer[] } | undefined> {
    const detail = await this.store.getTaskDetail(taskId);
    const message = latestReviewRequest(detail.chatMessages, reviewRunId);
    if (!message?.reviewRequest) return undefined;
    const run = detail.runs.find((candidate) => candidate.id === message.runId);
    const reply = run?.status === 'COMPLETED' ? await runReplyText(run, (id) => this.agentRuntimeStore.readArtifact(id)) : '';
    return { record: message.reviewRequest, answers: reply ? parseReviewResponse(reply, message.reviewRequest).answers : [] };
  }

  /**
   * The task's agent process up and its session loaded ahead of the person's next message, as the
   * open page or composer asks. Only when nothing else holds the task, no turn runs, the next turn
   * would continue the open session, and the runtime has a process slot free: it never stops another
   * process, and a message sent meanwhile waits for it rather than loading the session again.
   * Otherwise it does nothing.
   */
  async warmTask(input: { taskId: string }): Promise<void> {
    if (this.taskActionLocks.has(input.taskId)) return;
    await this.withTaskAction(input.taskId, TASK_WARM, () => this.withRuntimeOperation(async () => {
      const detail = await this.store.getTaskDetail(input.taskId);
      const { task } = detail;
      const run = detail.runs.find((candidate) => candidate.id === task.currentRunId);
      if (task.kind !== 'NORMAL' || !run || ACTIVE_AGENT_RUN_STATUSES.has(run.status)) return;
      const chat = await this.store.getChat(task.id);
      const next = chat?.settings ?? task.agentSettings;
      if (chat?.fresh || (next?.runtimeId ?? run.runtimeId) !== run.runtimeId || await this.leavesSession(run.sessionId, followUpSettings(task, run, next, false))) return;
      await this.agents.warmSession(run.runtimeId, run.sessionId);
    })).catch((error: unknown) => this.log?.(`Warming task ${input.taskId}'s agent did not finish: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * Applies the tools' paths, and each listed runtime's executable and options. Given
   * the runtimes at work, each other one restarts on them now; at startup none has started yet.
   */
  private async applyRuntimeSettings(input: {
    updateAgentRuntimeIds: readonly string[];
    activeRuntimeIds?: ReadonlySet<string>;
  }): Promise<ExternalToolStatusReport> {
    const status = await this.externalToolResolver.getStatus(
      this.appSettings.externalExecutables
    );
    configureGitExecutablePath(executableForRuntime(status.tools.git));
    const updatedRuntimeIds = new Set(input.updateAgentRuntimeIds);
    await Promise.all(
      this.runtimeRegistry.list().map(async (adapter) => {
        if (!updatedRuntimeIds.has(adapter.descriptor.id) || !adapter.configureRuntime) return;
        if (this.browserDevAgentBoundary && !hasBrowserDevRuntimeIsolation(await adapter.capabilities())) return;
        // One named at startup wins over the one named in Settings › Agents.
        const configured = this.appSettings.runtimeExecutablePaths[adapter.descriptor.id];
        const executable = this.runtimeExecutableOverrides[adapter.descriptor.id] ?? configured ?? undefined;
        await adapter.configureRuntime({
          executable,
          options: this.runtimeOptionsOf(adapter.descriptor),
          restart: input.activeRuntimeIds !== undefined && !input.activeRuntimeIds.has(adapter.descriptor.id)
            && !this.appSettings.disabledRuntimeIds.includes(adapter.descriptor.id)
        });
      })
    );
    return status;
  }

  /** Starts a runtime again on what was downloaded for it: without it, none of its turns ran. Its unfinished ones recover as at startup. */
  private restartRuntime(runtimeId: string): Promise<void> {
    return this.withRuntimeLifecycleChange(async () => {
      await this.applyRuntimeSettings({ updateAgentRuntimeIds: [runtimeId], activeRuntimeIds: new Set() });
      if (!this.appSettings.disabledRuntimeIds.includes(runtimeId)) await this.initializeEnabledRuntimes([runtimeId]);
      this.events.emit({ type: 'runtime.updated', scope: { kind: 'APP' }, payload: await this.getAgentRuntimeCatalogUnlocked(), at: new Date().toISOString() });
    });
  }

  private async initializeEnabledRuntimes(
    runtimeIds: readonly TaskManagerAppSettings['defaultRuntimeId'][]
  ): Promise<void> {
    if (runtimeIds.length === 0 || this.agentProviderStartupDisabledReason) return;
    const eligible: TaskManagerAppSettings['disabledRuntimeIds'] = [];
    for (const runtimeId of runtimeIds) {
      const adapter = this.runtimeRegistry.require(runtimeId);
      if (
        this.browserDevAgentBoundary &&
        !hasBrowserDevRuntimeIsolation(await adapter.capabilities())
      ) {
        continue;
      }
      eligible.push(runtimeId);
    }
    await this.runtimeRegistry.initialize(eligible);
  }

  /** A runtime's declared options as it runs them: each as set, else its default. */
  private runtimeOptionsOf(descriptor: AgentRuntimeDescriptor): Record<string, string> {
    return agentOptionValues(descriptor, this.appSettings.runtimeOptions[descriptor.id]);
  }

  /**
   * The settings, with each option the browser development boundary does not allow set back to its
   * default where it differs: such an option runs a process outside the boundary.
   */
  private async loadBoundarySafeAppSettings(): Promise<TaskManagerAppSettings> {
    const stored = await this.appSettingsStore.get();
    if (!this.browserDevAgentBoundary) return stored;
    const reset = Object.fromEntries(this.runtimeRegistry.list().flatMap(({ descriptor }) => {
      const values = stored.runtimeOptions[descriptor.id] ?? {};
      const outside = (descriptor.options ?? []).filter((option) => !option.browserDev && (values[option.id] ?? option.default) !== option.default);
      return outside.length ? [[descriptor.id, Object.fromEntries(outside.map((option) => [option.id, option.default]))]] : [];
    }));
    return Object.keys(reset).length ? this.appSettingsStore.update({ runtimeOptions: reset }) : stored;
  }

  /** Refuses an option its runtime does not declare, a value outside its choices, and one the browser development boundary does not allow. */
  private assertDeclaredOptions(descriptor: AgentRuntimeDescriptor, options: Readonly<Record<string, string>>): void {
    for (const [id, value] of Object.entries(options)) {
      const option = descriptor.options?.find((candidate) => candidate.id === id);
      if (!option) throw new Error(`${descriptor.displayName} has no option ${id}.`);
      const values = option.type === 'choice' ? (option.choices ?? []).map((choice) => choice.value) : ['on', 'off'];
      if (!values.includes(value)) throw new Error(`${option.label} cannot be ${value}.`);
      if (this.browserDevAgentBoundary && !option.browserDev && value !== option.default) {
        throw new UserFacingError(`${option.label} runs outside the browser development server's loopback boundary. Use the desktop app to change it.`);
      }
    }
  }

  private async assertRuntimeEnablementValid(
    prospective: TaskManagerAppSettings,
    current?: TaskManagerAppSettings
  ): Promise<void> {
    // A role whose agent is off holds its work with that reason; turning one off is not refused for it.
    for (const runtimeId of [...prospective.disabledRuntimeIds, prospective.defaultRuntimeId, prospective.promptRefinementRuntimeId,
      prospective.previewRecipeGenerationRuntimeId, prospective.reviewRuntimeId]) {
      if (runtimeId) this.runtimeRegistry.require(runtimeId);
    }
    for (const runtimeId of Object.keys(prospective.runtimeExecutablePaths)) {
      const adapter = this.runtimeRegistry.require(runtimeId);
      if (!adapter.configureRuntime) {
        throw new Error(
          `${adapter.descriptor.displayName} does not use a provider runtime executable path.`
        );
      }
    }

    const newlyDisabled = new Set(
      prospective.disabledRuntimeIds.filter(
        (runtimeId) => !current?.disabledRuntimeIds.includes(runtimeId)
      )
    );
    if (newlyDisabled.size === 0) return;
    const runtimeSnapshot = await this.agentRuntimeStore.snapshot();
    const sessionRuntime = new Map(
      runtimeSnapshot.sessions.map((session) => [session.id, session.runtimeId] as const)
    );
    const activeRun = runtimeSnapshot.runs.find((run) => {
      const runtimeId = sessionRuntime.get(run.sessionId);
      return runtimeId && newlyDisabled.has(runtimeId) && HOLDING_RUNTIME_STATUSES.has(run.status);
    });
    if (activeRun) {
      const runtimeId = sessionRuntime.get(activeRun.sessionId)!;
      const runtime = this.runtimeRegistry.require(runtimeId).descriptor.displayName;
      throw new UserFacingError(
        `${runtime} cannot be turned off until its run ends.`
      );
    }
  }

  private assertRuntimeEnabled(runtimeId: TaskManagerAppSettings['defaultRuntimeId']): void {
    const readiness = roleReadiness(this.appSettings, this.runtimeRegistry.require(runtimeId).descriptor);
    if (!readiness.ready) throw new UserFacingError(`${readiness.reason}. Turn it on in Settings › Agents.`);
  }

  private async activeAgentRuntimeIds(): Promise<Set<AgentRuntimeId>> {
    const snapshot = await this.agentRuntimeStore.snapshot();
    const sessionRuntime = new Map(
      snapshot.sessions.map((session) => [session.id, session.runtimeId] as const)
    );
    const runtimeIds = new Set<AgentRuntimeId>(
      snapshot.runs
        .filter((run) => HOLDING_RUNTIME_STATUSES.has(run.status))
        .flatMap((run) => {
          const runtimeId = sessionRuntime.get(run.sessionId);
          return runtimeId ? [runtimeId] : [];
        })
    );
    return runtimeIds;
  }

  async startReview(input: StartReviewRequest, origin?: { botId: string }): Promise<RunRecord> {
    return this.withTaskAction(input.taskId, origin ? BOT_REVIEW : 'Agent review', () =>
      this.withRuntimeOperation(async () => {
        await this.assertAgentRuntimeAvailable();
        let task = await this.requireTask(input.taskId);
        this.assertNormalTask(task, 'Agent review');
        const runId = input.runId ?? task.currentRunId;
        if (runId) await this.ensurePostRunEvidence(runId);
        task = await this.requireTask(input.taskId);
        const snapshot = await this.store.snapshot();
        this.assertNoActiveTaskRun(snapshot, task.id, 'starting a review');
        const run = runId ? await this.requireRunForTask(runId, task.id) : undefined;
        const iteration = snapshot.iterations.find(
          (candidate) => candidate.id === (run?.iterationId ?? task.currentIterationId)
        );
        const worktree = snapshot.worktrees.find(
          (candidate) => candidate.id === (run?.worktreeId ?? task.currentWorktreeId)
        );
        if (!iteration || !worktree) {
          throw new Error('The source run no longer has a valid task iteration.');
        }
        if (!run && (!startsFromExistingWork(task, worktree) || task.currentRunId)) {
          throw new UserFacingError('Let the agent finish a run first.');
        }
        const importedBeforeFirstRun = startsFromExistingWork(task, worktree) && !task.currentRunId && !run;
        if (
          (run && (run.id !== task.currentRunId || !isImplementationRunMode(run.mode) || isTurnUnderWay(run.status))) ||
          // Both review phases hold a review: In review is Review with a pull request open.
          (task.workflowPhase !== 'REVIEW' && task.workflowPhase !== 'IN_REVIEW' &&
            !(importedBeforeFirstRun && task.workflowPhase === 'IN_PROGRESS'))
        ) {
          throw new UserFacingError('Move the task to Review first.');
        }
        const gitSnapshot = await this.refreshEvidenceInternal({ taskId: task.id });
        if (importedBeforeFirstRun) {
          const blockedReason = transitionBlocker(task, 'REVIEW', {
            hasWorktree: true, worktreeOwnership: worktree.ownership,
            hasGitSnapshot: true, gitStatus: gitSnapshot.status
          });
          if (blockedReason) throw new UserFacingError(blockedReason);
          if (gitSnapshot.operationInProgress) throw new UserFacingError('Finish the merge or rebase in Git first.');
        }
        const configuredReviewRuntimeId =
          this.appSettings.reviewRuntimeId ?? task.runtimeId;
        const reviewRuntimeId = input.settings?.runtimeId ?? configuredReviewRuntimeId;
        this.assertRuntimeEnabled(reviewRuntimeId);
        const reviewAdapter = this.runtimeRegistry.require(reviewRuntimeId);
        const reviewSupport = projectAgentExecutionSupport(
          await reviewAdapter.capabilities(),
          'REVIEW'
        );
        if (!reviewSupport.supported) throw new UserFacingError(reviewSupport.reason);
        const useConfiguredReviewModel = reviewRuntimeId === configuredReviewRuntimeId;
        const configuredReviewSettings: AgentExecutionSettings = {
          ...(useConfiguredReviewModel && this.appSettings.reviewModel
            ? { model: this.appSettings.reviewModel }
            : {}),
          ...(useConfiguredReviewModel && this.appSettings.reviewModelProvider
            ? { modelProvider: this.appSettings.reviewModelProvider }
            : {}),
          ...(useConfiguredReviewModel && this.appSettings.reviewReasoningEffort
            ? { reasoningEffort: this.appSettings.reviewReasoningEffort }
            : {}),
          ...input.settings,
          runtimeId: reviewRuntimeId
        };
        const settings =
          run && reviewRuntimeId === run.runtimeId
            ? followUpSettings(task, run, configuredReviewSettings, true)
            : mergeRunSettings({
                readOnly: true,
                settings: [
                  ...(run ? [portableSecuritySettings(run.requestedSettings)] :
                    [reviewRuntimeId === task.runtimeId ? task.agentSettings : portableSecuritySettings(task.agentSettings)]),
                  configuredReviewSettings
                ]
              });
        // The exact code the review reads is kept under its run before the run starts, so its
        // walkthrough is checked against it and later rounds can show what changed since it.
        const reviewRunId = randomUUID();
        const reviewedTree = await this.keepReviewedTree(task.id, reviewRunId, worktree.worktreePath, gitSnapshot);
        try {
          const changeIndex = reviewedTree && gitSnapshot.baseSha
            ? await this.reviewSnapshots.changeIndex(worktree.worktreePath, gitSnapshot.baseSha, reviewedTree)
            : undefined;
          this.keepReviewIndex(reviewRunId, {
            base: gitSnapshot.baseSha,
            tree: reviewedTree,
            index: changeIndex?.status === 'READY' ? { status: 'READY', files: changeIndex.files } : changeIndex ?? { status: 'UNAVAILABLE', reason: 'NOT_RECORDED' }
          });
          const previousReview = task.projection.agentReview;
          const previousRequest = previousReview?.runId ? await this.reviewRound(task.id, previousReview.runId) : undefined;
          return await this.agents.startReview({
            runId: reviewRunId,
            task,
            iteration,
            worktree,
            sourceRun: run,
            previousReview: previousReview?.result
              ? {
                  verdict: previousReview.result.verdict,
                  // The reviewer's own summary; the gate's may only say the review went out of date.
                  summary: previousReview.result.summary || previousReview.summary,
                  findings: effectiveReviewFindings(previousReview.result, previousReview.findingDecisions ?? []),
                  ...(previousRequest ? { request: previousRequest } : {})
                }
              : undefined,
            // Every change since the task's base: a commit made during the task stays in the review.
            target: input.target ?? {
              type: 'CUSTOM',
              instructions: `Review all committed changes from ${worktree.baseSha} to HEAD. Also review staged, unstaged, and untracked changes.${gitSnapshot.leftOut?.length ? ` Do not review ${fileList(gitSnapshot.leftOut)}, which the person keeps out of the commits.` : ''}`
            },
            settings,
            generationKey: gitSnapshot.dirtyFingerprint,
            beforeGitSnapshotId: gitSnapshot.id,
            ...(reviewedTree
              ? { reviewedCode: { tree: reviewedTree, ...(reviewedTree === gitSnapshot.treeSha && gitSnapshot.changeId ? { changeId: gitSnapshot.changeId } : {}), ...(changeIndex?.status === 'READY' ? { changeIndex: changeIndex.text } : {}) } }
              : {})
          });
        } catch (error) {
          // A review that never started keeps no code: its pin would hold the tree from every prune.
          this.reviewIndexes.delete(reviewRunId);
          if (reviewedTree && !(await this.store.getRun(reviewRunId))) {
            await this.reviewSnapshots.unpin(worktree.worktreePath, task.id, reviewRunId).catch(() => undefined);
          }
          throw error;
        }
      })
    );
  }

  /**
   * Keeps the worktree's content, as the review will read it, under the review's
   * run. A capture that does not match the Git snapshot the review starts from
   * is dropped: a review is only ever linked to code it read.
   */
  private async keepReviewedTree(
    taskId: string,
    reviewRunId: string,
    worktreePath: string,
    gitSnapshot: GitSnapshotRecord
  ): Promise<string | undefined> {
    try {
      const tree = await this.reviewSnapshots.capture(worktreePath, { leaveOut: gitSnapshot.leftOut ?? [] });
      if ((await inspectGitWorkingTreeFingerprint(worktreePath, gitSnapshot.leftOut)) !== gitSnapshot.dirtyFingerprint) return undefined;
      await this.reviewSnapshots.pin(worktreePath, taskId, reviewRunId, tree);
      return tree;
    } catch {
      return undefined;
    }
  }

  /**
   * Checks the walkthrough a completed review wrote against the change it read,
   * from the base of the Git snapshot it started from to the tree it read, and
   * against the findings it wrote with it, and keeps what holds as the review
   * run's artifact. Runs inside the review's outcome, so both are recorded
   * together; a restart that projects the outcome again gets the same artifact
   * back. A walkthrough that cannot be kept never holds back the outcome.
   */
  private async keepReviewWalkthrough(run: RunRecord, review: AgentReviewOutput): Promise<ReviewWalkthroughState> {
    // It runs inside the task runtime's event queue, so it reads no diff its start already read.
    const given = this.reviewIndexes.get(run.id);
    this.reviewIndexes.delete(run.id);
    const value = review.walkthrough;
    // A review given nothing to describe (its code not kept, or too large to list) was asked for none.
    if (value === undefined) return given?.index.status === 'UNAVAILABLE' ? given.index : { status: 'UNAVAILABLE', reason: 'NOT_WRITTEN' };
    try {
      const gate = (await this.store.getTask(run.taskId))?.projection.agentReview;
      // Only an outcome the gate takes keeps one: its own review, not out of date.
      const tree = gate?.runId === run.id && gate.status !== 'STALE' ? gate.reviewedTreeSha : undefined;
      const base = await this.reviewBase(run);
      const worktree = await this.store.getWorktree(run.worktreeId);
      if (!tree || !base || !worktree) return { status: 'UNAVAILABLE', reason: 'NOT_RECORDED' };
      const index = given?.base === base && given.tree === tree && given.index.status === 'READY'
        ? given.index
        : await this.reviewSnapshots.changeIndex(worktree.worktreePath, base, tree);
      if (index.status === 'UNAVAILABLE') return index;
      const findingIds = new Set(review.result?.findings.map((finding) => finding.id));
      const checked = checkReviewWalkthrough(value, { reviewRunId: run.id, base, tree, files: index.files }, findingIds);
      if (checked.status === 'UNAVAILABLE') return checked;
      const artifact = await this.store.recordReviewWalkthrough(run.id, JSON.stringify(checked.walkthrough));
      if (!artifact) return { status: 'UNAVAILABLE', reason: 'TOO_LARGE' };
      return { status: 'STORED', reviewRunId: run.id, artifactId: artifact.id };
    } catch {
      return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    }
  }

  private keepReviewIndex(reviewRunId: string, given: { base?: string; tree?: string; index: ReviewWalkthroughIndex }): void {
    this.reviewIndexes.set(reviewRunId, given);
    for (const oldest of this.reviewIndexes.keys()) {
      if (this.reviewIndexes.size <= MAX_KEPT_REVIEW_INDEXES) break;
      this.reviewIndexes.delete(oldest);
    }
  }

  /** What changed from the code a review of this task read to the worktree now. */
  async readReviewChanges(input: ReadReviewChangesRequest): Promise<ReviewChangesResult> {
    const { task, review, worktree, recordedTree } = await this.requireReviewOfTask(input, 'Review changes');
    if (!worktree) return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    const latest = await this.store.getLatestGitSnapshot(task.id);
    return this.reviewSnapshots.changesSince(worktree.worktreePath, task.id, review.id, recordedTree, latest?.worktreeId === worktree.id ? latest.leftOut : undefined);
  }

  /** The change a review of this task read: from the base of the Git snapshot it started from to the code it read. */
  async readReviewedDiff(input: ReadReviewChangesRequest): Promise<ReviewChangesResult> {
    const { task, review, worktree, recordedTree } = await this.requireReviewOfTask(input, 'Reviewed changes');
    if (!worktree) return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    const base = await this.reviewBase(review);
    if (!base) return { status: 'UNAVAILABLE', reason: 'NOT_RECORDED' };
    return this.reviewSnapshots.reviewedDiff(worktree.worktreePath, task.id, review.id, base, recordedTree);
  }

  /** The commits of a capture of the task, from the base it compares against to the head it captured. */
  async listTaskCommits(input: ReadTaskCommitsRequest): Promise<TaskCommitsResult> {
    const capture = await this.requireCaptureOfTask(input, 'Commits');
    if (!capture) return { status: 'UNAVAILABLE' };
    return listTaskCommits(capture.worktreePath, capture.base, capture.head)
      .then((listed): TaskCommitsResult => ({ status: 'READY', ...listed }), (): TaskCommitsResult => ({ status: 'UNAVAILABLE' }));
  }

  /** One commit's change, read only for one of the capture's own commits. */
  async readTaskCommitDiff(input: ReadTaskCommitDiffRequest): Promise<TaskCommitDiffResult> {
    const capture = await this.requireCaptureOfTask(input, 'Commit changes');
    const own = capture && await isTaskCommit(capture.worktreePath, capture.base, capture.head, input.sha).catch(() => undefined);
    if (!capture || own === undefined) return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    if (!own) throw new Error('This commit is not part of the task.');
    return readTaskCommitDiff(capture.worktreePath, input.sha);
  }

  /**
   * The base a review compared against: that of the Git snapshot it started from.
   * Its walkthrough is checked, and its Guide read, from this base to the code it read.
   */
  private async reviewBase(review: Pick<RunRecord, 'taskId' | 'beforeGitSnapshotId'>): Promise<string | undefined> {
    return review.beforeGitSnapshotId ? (await this.store.getGitSnapshot(review.taskId, review.beforeGitSnapshotId))?.baseSha : undefined;
  }

  /** A capture of the task with its base, its head and a folder to read them in: its worktree, or the repository's own once that is gone. */
  private async requireCaptureOfTask(input: ReadTaskCommitsRequest, action: string) {
    const task = await this.requireNormalTask(input.taskId, action);
    const snapshot = typeof input.gitSnapshotId === 'string' ? await this.store.getGitSnapshot(task.id, input.gitSnapshotId) : undefined;
    if (!snapshot) throw new Error('This capture is not part of the task.');
    const worktree = await this.store.getWorktree(snapshot.worktreeId);
    const folder = worktree?.status === 'PRESENT' ? worktree.worktreePath
      : worktree?.status === 'MISSING' ? (await this.store.getRepository(worktree.repositoryId))?.path : undefined;
    return folder && snapshot.baseSha && snapshot.headSha
      ? { worktreePath: folder, base: snapshot.baseSha, head: snapshot.headSha }
      : undefined;
  }

  /**
   * A review run of the task, with its worktree when it is present, and the tree
   * the review gate recorded for it while the review is the gate's.
   */
  private async requireReviewOfTask(input: ReadReviewChangesRequest, action: string) {
    const task = await this.requireNormalTask(input.taskId, action);
    const review = typeof input.reviewRunId === 'string' ? await this.store.getRun(input.reviewRunId) : undefined;
    if (!review || review.taskId !== task.id || review.mode !== 'REVIEW') throw new Error('This review is not part of the task.');
    const worktree = await this.store.getWorktree(review.worktreeId);
    const gate = task.projection.agentReview;
    return {
      task,
      review,
      worktree: worktree?.status === 'PRESENT' ? worktree : undefined,
      recordedTree: gate?.runId === review.id ? gate.reviewedTreeSha : undefined
    };
  }

  /**
   * Puts one file, or one change in it, back to what the shown comparison starts from. It acts only on what the person saw:
   * the file must be as it was in the capture that they read. The change is one of the worktree's as any other from then on,
   * so the evidence is read again and a review of the code before it is out of date.
   */
  revertChange(input: RevertChangeRequest): Promise<RevertedChange> {
    return this.withTaskAction(input.taskId, 'Reverting a change', async () => {
      const { task, worktree } = await this.requireOwnFiles(input.taskId);
      const seen = await this.store.getGitSnapshot(task.id, input.gitSnapshotId);
      if (!seen?.treeSha || seen.worktreeId !== worktree.id || !seen.baseSha || !seen.headSha) throw new UserFacingError('These changes cannot be reverted any more. Refresh, then try again.');
      const paths = [input.path, ...(input.previousPath ? [input.previousPath] : [])];
      if (paths.some((file) => typeof file !== 'string' || !file || file.includes('\0'))) throw new Error('A file of the task is required.');
      const { headSha, operationInProgress, conflictedCount } = await inspectGitSnapshot(worktree);
      if (operationInProgress || conflictedCount) throw new UserFacingError('Finish the merge or rebase in Git first.');
      const now = await this.reviewSnapshots.capture(worktree.worktreePath);
      const committed = input.comparison.kind === 'uncommitted' || input.change?.uncommitted;
      const leftOut = paths.some((file) => seen.leftOut?.includes(file));
      // What changed since a review is compared without the files that the person left out, so the page showed another content.
      if (leftOut && input.comparison.kind === 'since-review') throw new UserFacingError(`You left ${input.path} out of the commits. Compare all changes to revert it.`);
      const same = leftOut ? await this.showsAsNow(seen, worktree, input.path) : await this.reviewSnapshots.samePaths(worktree.worktreePath, seen.treeSha, now, paths);
      if (!same || (committed && headSha !== seen.headSha)) {
        await this.refreshEvidenceInternal({ taskId: task.id });
        throw new UserFacingError(`${input.path} changed since you saw it. Look at it again.`);
      }
      // A very large new file is in no kept tree, so it could not come back.
      if (await this.reviewSnapshots.omits(worktree.worktreePath, paths)) throw new UserFacingError(`${input.path} is too large to undo this. Delete it in its folder.`);
      const from = committed ? seen.headSha : input.comparison.kind === 'since-review' ? await this.reviewedTree(input.taskId, input.comparison.reviewRunId) : seen.baseSha;
      const after = await this.reviewSnapshots.treeWithout(worktree.worktreePath, now, from, { path: input.path, ...(input.previousPath ? { previousPath: input.previousPath } : {}) }, input.change);
      await this.putFiles(task.id, worktree, now, after, paths);
      const id = randomUUID();
      await this.reviewSnapshots.pinReverted(worktree.worktreePath, task.id, now, after);
      this.reverted.set(task.id, { id, worktreeId: worktree.id, paths, before: now, after });
      return { id };
    });
  }

  /** Undoes the last `revertChange` of a task, while the files are as it left them. */
  undoRevert(input: UndoRevertRequest): Promise<void> {
    return this.withTaskAction(input.taskId, 'Undoing', async () => {
      const { task, worktree } = await this.requireOwnFiles(input.taskId);
      const last = this.reverted.get(task.id);
      if (!last || last.id !== input.id || last.worktreeId !== worktree.id) throw new UserFacingError('This cannot be undone any more.');
      const now = await this.reviewSnapshots.capture(worktree.worktreePath);
      if (!await this.reviewSnapshots.samePaths(worktree.worktreePath, last.after, now, last.paths)) throw new UserFacingError(`${last.paths[0]} changed since. It stays as it is.`);
      await this.putFiles(task.id, worktree, now, await this.reviewSnapshots.treeWithPaths(worktree.worktreePath, now, last.before, last.paths), last.paths);
      this.reverted.delete(task.id);
    });
  }

  /**
   * Whether a file is still as the diff of a snapshot showed it, by Git's ids and modes. The snapshot's tree holds a file that
   * the person left out of the commits as the last commit has it, and only the diff shows it as it was.
   */
  private async showsAsNow(seen: GitSnapshotRecord, worktree: WorktreeRecord, file: string): Promise<boolean> {
    if (!seen.diffArtifactId) return false;
    const facts = (diff: string) => JSON.stringify(inspectGitDiffEvidence(diff).files.find(({ path }) => path === file)?.blocks
      .map(({ source, lines }) => [source, ...lines.filter(({ kind }) => kind === 'meta').map(({ content }) => content)]));
    const [shown, now] = [facts(await this.readArtifact({ artifactId: seen.diffArtifactId })), facts(await buildDiffEvidence(worktree))];
    return shown !== undefined && shown === now;
  }

  /** The task and its worktree while a person can write into it: Task Monki's own, with no agent at work there and the task not ended. */
  private async requireOwnFiles(taskId: string): Promise<{ task: Task; worktree: WorktreeRecord }> {
    const task = await this.requireNormalTask(taskId, 'Reverting a change');
    if (ENDED_PHASES.has(task.workflowPhase)) throw new UserFacingError('This task has ended.');
    this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, 'reverting a change');
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership !== 'MANAGED') throw new UserFacingError('This checkout is yours. Revert the change there.');
    if (worktree.status !== 'PRESENT') throw worktreeNotReady(worktree);
    return { task, worktree };
  }

  private async reviewedTree(taskId: string, reviewRunId: string): Promise<string> {
    const { review, worktree, recordedTree } = await this.requireReviewOfTask({ taskId, reviewRunId }, 'Reverting a change');
    const read = worktree && await this.reviewSnapshots.changesSince(worktree.worktreePath, taskId, review.id, recordedTree);
    if (read?.status !== 'READY') throw new UserFacingError('The code that the review read was not kept. Compare all changes, then revert it there.');
    return read.tree;
  }

  /** Writes `after` in the place of `now` and reads the evidence again. */
  private async putFiles(taskId: string, worktree: WorktreeRecord, now: string, after: string, paths: readonly string[]): Promise<void> {
    if (now === after) throw new UserFacingError(`${paths[0]} is as it was already.`);
    const { kept } = await this.reviewSnapshots.restorePlan(worktree.worktreePath, now, after);
    // What no version holds is never written over.
    if (kept.length) throw new UserFacingError(`Something else stands at ${kept[0]} now. Move it, then try again.`);
    await this.reviewSnapshots.restore(worktree.worktreePath, now, after);
    await unstage(worktree.worktreePath, paths, { env: GIT_HOOKS_OFF_ENV });
    await this.refreshEvidenceInternal({ taskId });
  }

  decideReviewFinding(input: DecideReviewFindingRequest): Promise<ReviewFindingDecision> {
    return this.withTaskAction(input.taskId, 'Review finding decision', async () => {
      await this.requireNormalTask(input.taskId, 'Review finding decision');
      return this.reviews.decide(input);
    });
  }

  decideReviewRequestItem(input: DecideReviewRequestItemRequest): Promise<ReviewRequestItemDecision> {
    return this.withTaskAction(input.taskId, 'Review answer decision', async () => {
      await this.requireNormalTask(input.taskId, 'Review answer decision');
      return this.reviews.decideRequestItem(input);
    });
  }

  /** Startup also clears registrations an earlier process left in available repositories. */
  private async sweepSnapshotsOnStartup(): Promise<void> {
    const { repositories } = await this.store.snapshot();
    const available = repositories
      .filter((repository) => isWorkRepository(repository) && repository.status === 'AVAILABLE')
      .map((repository) => repository.path);
    await this.snapshots.sweep(available);
  }

  /** `by`: the app answers by a right of a bot. No caller of the host can say so. */
  respondToInteraction(input: RespondToInteractionRequest, by?: 'APP') {
    return this.withTaskAction(input.taskId, 'Interaction response', () =>
      this.withRuntimeOperation(() => this.agents.respondToInteraction(input, by))
    );
  }

  shutdown(): Promise<void> {
    if (this.shutdownWork) return this.shutdownWork;
    if (this.lifecycleState === 'STOPPED') return Promise.resolve();
    this.lifecycleState = 'SHUTTING_DOWN';
    this.keepAwake?.stop();
    const runtimeDrain = this.runtimeOperations.close();
    const promptRefinementShutdown = this.promptRefiner.beginShutdown();
    this.previewRecipeGenerator.shutdown();
    clearInterval(this.gitWatch);
    const chatsShutdown = this.chats.close();
    this.turnChanges.close();
    const downloadsShutdown = Promise.all([this.downloads?.shutdown(), this.serverProgram?.shutdown()]).then(() => undefined);
    const pendingInitialization = this.initWork;
    const pendingTaskActions = [...this.taskActionLocks.values()].map(
      ({ work }) => work
    );
    const pendingControlActions = [...this.activeControlActions];
    const pendingRuntimeLifecycle = runtimeDrain.lifecycle;
    const pendingRuntimeOperations = runtimeDrain.operations;
    const work = this.completeShutdown(
      pendingInitialization,
      pendingTaskActions,
      pendingControlActions,
      pendingRuntimeLifecycle,
      [...pendingRuntimeOperations, downloadsShutdown, chatsShutdown],
      promptRefinementShutdown
    )
      .finally(() => {
        this.lifecycleState = 'STOPPED';
        if (this.shutdownWork === work) this.shutdownWork = undefined;
      });
    this.shutdownWork = work;
    return work;
  }

  private async completeShutdown(
    pendingInitialization: Promise<void> | undefined,
    pendingTaskActions: Promise<unknown>[],
    pendingControlActions: Promise<unknown>[],
    pendingRuntimeLifecycle: Promise<void>,
    pendingRuntimeOperations: Promise<void>[],
    promptRefinementShutdown: Promise<void>
  ): Promise<void> {
    const promptRefinementDrain = settleOwnedWork(promptRefinementShutdown);
    await Promise.allSettled([
      pendingInitialization ?? Promise.resolve(),
      ...pendingTaskActions,
      ...pendingControlActions,
      pendingRuntimeLifecycle,
      ...pendingRuntimeOperations,
      promptRefinementDrain
    ]);

    const cleanupResults = [
      // A sign-in in progress ends with its process; its connection stays where it was.
      await settleOwnedWork(this.connectionStartup),
      await settleOwnedWork(this.connections.shutdown()),
      await settleOwnedWork(this.designUpdates?.beginShutdown()),
      await settleOwnedWork(this.agents.shutdown()),
      await settleOwnedWork(this.snapshots.sweep()),
      await settleOwnedWork(this.clientToolBridge.shutdown()),
      await settleOwnedWork(this.drainPostRunEvidence()),
      await settleOwnedWork(this.previewEnabled ? this.designPreviews.shutdown() : undefined),
      await settleOwnedWork(this.applications.close())
    ];
    this.disposeAgentEventListener();
    cleanupResults.push(
      ...(await Promise.all([
        settleOwnedWork(this.agentRuntimeStore.close()),
        settleOwnedWork(this.store.close())
      ]))
    );
    cleanupResults.push(await promptRefinementDrain);
    const failed = cleanupResults.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failed) throw failed.reason;
  }

  /** A task's application preview changed in a way only Previewhost saw: a review waits, or an attempt settled. */
  private async previewChanged(name: string): Promise<void> {
    const worktree = (await this.store.snapshot()).worktrees.find(item => `tm-${item.id}` === name);
    if (worktree) this.events.emit({ type: 'preview.updated', taskId: worktree.taskId, worktreeId: worktree.id, payload: {}, at: new Date().toISOString() });
  }

  private async applicationWorktree(taskId: string): Promise<WorktreeRecord> {
    this.assertPreviewEnabled();
    const task = await this.requireRepositoryPreviewTask(taskId, 'Application preview');
    return this.requireWorktree(task);
  }

  private withApplicationMutation<T>(taskId: string, operation: 'configure' | 'repair' | 'cleanup', action: () => Promise<T>): Promise<T> {
    return this.withTaskAction(taskId, 'Application preview', async () => {
      if ((await this.requireTask(taskId)).kind !== 'DESIGN') return action();
      return (await this.requireDesignUpdates()).withExclusiveAccess(taskId, async () => {
        const detail = await this.store.getDesignDetail(taskId);
        if (designRunActive(detail.currentRun) || operation !== 'configure' && detail.turns.some(turn => !turn.outcome)) {
          throw new UserFacingError('Stop the Design agent first.');
        }
        if (operation === 'configure' && (await this.store.getPreviewGenerations(taskId)).some(generation => generation.state === 'READY' || generation.routingState === 'CANDIDATE' && !['STOPPED', 'FAILED'].includes(generation.state))) {
          throw new UserFacingError('Stop the Design preview before editing its workspace configuration.');
        }
        if (operation !== 'cleanup') {
          const workspace = await this.inspectDesignWorkspace(detail);
          if (workspace.blocker) throw new UserFacingError(workspace.blocker);
        }
        return action();
      });
    });
  }

  listApplicationPreviews: HostOperations['listApplicationPreviews'] = async () => {
    this.assertPreviewEnabled();
    const [snapshot, previews] = await Promise.all([this.store.snapshot(), this.applications.list()]);
    const worktrees = new Map(snapshot.worktrees.map(worktree => [this.applications.name(worktree), worktree]));
    const tasks = new Map(snapshot.tasks.map(task => [task.id, task]));
    const repositories = new Map(snapshot.repositories.map(repository => [repository.id, repository]));
    return previews.flatMap((status): ApplicationPreviewInstance[] => {
      const worktree = worktrees.get(status.name);
      const task = worktree && tasks.get(worktree.taskId);
      if (task?.botCheckout) return [];
      const repository = worktree && repositories.get(worktree.repositoryId);
      if (!worktree || !task || !repository) return [];
      return [{
        taskId: task.id,
        worktreeId: worktree.id,
        isCurrentWorktree: task.currentWorktreeId === worktree.id,
        title: task.title,
        kind: task.kind === 'DESIGN' ? 'design' : 'task',
        repositoryName: repository.name,
        branch: worktree.branchName,
        projectDirectory: worktree.worktreePath,
        status,
        approvalPending: this.applications.hasPendingApproval(status.name)
      }];
    });
  };

  getApplicationPreview: HostOperations['getApplicationPreview'] = async ({ taskId }) => {
    const snapshot = await this.applications.read(await this.applicationWorktree(taskId));
    if ((await this.requireTask(taskId)).kind !== 'DESIGN') return snapshot;
    return { ...snapshot, designAttempts: (await this.store.getPreviewGenerations(taskId)).flatMap(generation => generation.runtimeAttemptId ? [generation.runtimeAttemptId] : []) };
  };

  private async assertEditableApplicationAttempt(taskId: string, attemptId: string): Promise<void> {
    if ((await this.store.getPreviewGenerations(taskId)).some(generation => generation.runtimeAttemptId === attemptId)) {
      throw new UserFacingError('Open preview.yaml from the Design’s folder to edit it.');
    }
  }

  readApplicationPreviewFile: HostOperations['readApplicationPreviewFile'] = async input => ({
    ...await this.applications.readFile(await this.applicationWorktree(input.taskId)),
    ...(input.draftId ? { original: this.previewRecipeGenerator.reviewedFile(input.taskId, input.draftId) } : {})
  });

  saveApplicationPreviewFile: HostOperations['saveApplicationPreviewFile'] = input => this.withApplicationMutation(input.taskId, 'configure', async () => {
    const saved = await this.applications.saveFile(await this.applicationWorktree(input.taskId), input.original, input.text);
    if ((await this.requireTask(input.taskId)).kind !== 'DESIGN') await this.refreshEvidenceInternal({ taskId: input.taskId });
    return saved;
  });

  chooseApplicationPreviewFile: HostOperations['chooseApplicationPreviewFile'] = input => this.withApplicationMutation(input.taskId, 'configure', async () =>
    this.applications.chooseFile(await this.applicationWorktree(input.taskId), input.keep, input.files));

  startRetainedApplicationPreview: HostOperations['startRetainedApplicationPreview'] = input => this.withApplicationMutation(input.taskId, 'configure', async () =>
    this.applications.startRetained(await this.applicationWorktree(input.taskId),
      (attemptId) => this.assertEditableApplicationAttempt(input.taskId, attemptId)));

  inspectApplicationPreviewSetup: HostOperations['inspectApplicationPreviewSetup'] = async input =>
    this.applications.inspectSetup(await this.applicationWorktree(input.taskId));

  connectApplicationPreviewSource: HostOperations['connectApplicationPreviewSource'] = input => this.withApplicationMutation(input.taskId, 'configure', async () => {
    if (input.attemptId) await this.assertEditableApplicationAttempt(input.taskId, input.attemptId);
    return this.applications.connectSource(await this.applicationWorktree(input.taskId), input);
  });

  startApplicationPreview: HostOperations['startApplicationPreview'] = input =>
    this.withApplicationMutation(input.taskId, 'configure', async () => {
      await this.applicationWorktree(input.taskId);
      const context = await this.requirePreviewContext(input.taskId);
      return this.applications.start(context.worktree);
    });

  approveApplicationPreview: HostOperations['approveApplicationPreview'] = input => this.withControlAction(async () =>
    this.applications.approve(await this.applicationWorktree(input.taskId), input.attemptId));

  stopApplicationPreview: HostOperations['stopApplicationPreview'] = input => this.withApplicationMutation(input.taskId, 'cleanup', async () => {
    const worktree = await this.applicationWorktree(input.taskId);
    await (await this.applications.host()).stop(this.applications.name(worktree), { expected: input.expected });
    if ((await this.requireTask(input.taskId)).kind === 'DESIGN') await this.designPreviews.stopTask(input.taskId);
    return this.applications.read(worktree);
 });

  cancelApplicationPreview: HostOperations['cancelApplicationPreview'] = input => this.withControlAction(async () => {
    const worktree = await this.applicationWorktree(input.taskId);
    return this.applications.cancel(worktree, input.attemptId);
 });

  openApplicationPreview: HostOperations['openApplicationPreview'] = async input => {
    this.assertPreviewEnabled();
    const task = await this.requireTask(input.taskId);
    const worktree = input.worktreeId ? await this.store.getWorktree(input.worktreeId) : await this.requireWorktree(task);
    if (!worktree || worktree.taskId !== task.id) throw new Error('The worktree does not belong to this task.');
    if (task.kind === 'DESIGN') {
      const generation = (await this.store.getPreviewGenerations(task.id)).find(candidate =>
        candidate.worktreeId === worktree.id && candidate.runtimeAttemptId === input.attemptId);
      if (generation) {
        const routeId = input.service ?? task.designPreviewTarget?.routeId ?? generation.routes.find(route => route.state === 'ATTACHED')?.id;
        if (!routeId) throw new Error('Design route is unavailable.');
        return this.openDesignPreview({ taskId: task.id, generationId: generation.id, routeId });
      }
    }
    return this.applications.open(worktree, input.attemptId, input.service);
  };

  readApplicationPreviewLogs: HostOperations['readApplicationPreviewLogs'] = async input => {
    const worktree = await this.applicationWorktree(input.taskId);
    return (await this.applications.host()).logs(this.applications.name(worktree), input.attemptId,
      { source: input.source, after: input.after, maxBytes: input.maxBytes });
  };

  /** A run's configuration, read leaving Previewhost's source roots as they were. */
  inspectApplicationPreviewConfiguration: HostOperations['inspectApplicationPreviewConfiguration'] = async input =>
    this.applications.inspectConfiguration(await this.applicationWorktree(input.taskId), input.attemptId, input.changes);

  rerunApplicationPreviewJob: HostOperations['rerunApplicationPreviewJob'] = input => this.withApplicationMutation(input.taskId, 'repair', async () =>
    this.applications.rerunJob(await this.applicationWorktree(input.taskId), input.attemptId, input.job));

  deleteApplicationPreviewData: HostOperations['deleteApplicationPreviewData'] = input => this.withApplicationMutation(input.taskId, 'repair', async () => {
    const worktree = await this.applicationWorktree(input.taskId);
    await (await this.applications.host()).deleteData(this.applications.name(worktree), { expected: input.expected });
    return this.applications.read(worktree);
 });

  get previewSecrets(): PreviewSecretsMethods {
    const secrets = this.applications.secrets;
    return {
      has: input => this.withControlAction(() => secrets.has(input)),
      status: () => this.withControlAction(() => secrets.status()),
      list: input => this.withControlAction(() => secrets.list(input)),
      unlock: input => this.withControlAction(() => secrets.unlock(input)),
      lock: () => this.withControlAction(() => secrets.lock()),
      remember: () => this.withControlAction(() => secrets.remember()),
      forget: () => this.withControlAction(() => secrets.forget()),
      create: input => this.withControlAction(() => secrets.create(input)),
      update: input => this.withControlAction(() => secrets.update(input)),
      remove: input => this.withControlAction(() => secrets.remove(input))
    };
  }

  async getPreviewRecipeGeneration(
    input: GetPreviewRecipeGenerationRequest
  ): Promise<PreviewRecipeGenerationSnapshot> {
    this.assertPreviewEnabled();
    await this.requireRepositoryPreviewTask(input.taskId, 'Preview recipe generation');
    return this.previewRecipeGenerator.get(input.taskId);
  }

  /** After a side chat's turn: what it read must be unchanged, or the turn failed and its proposal goes. */
  private async settleSideChatTurn(run: RunRecord): Promise<void> {
    const failure = await this.agents.verifySideChatFiles(run.id);
    if (!failure || run.mode !== 'PREVIEW') return;
    this.previewRecipeGenerator.discard(run.taskId);
    this.events.emit({ type: 'preview.recipe-generation.updated', taskId: run.taskId,
      payload: this.previewRecipeGenerator.get(run.taskId), at: new Date().toISOString() });
  }

  async validatePreviewRecipeDraft(
    input: ValidatePreviewRecipeDraftRequest
  ): Promise<PreviewRecipeValidation> {
    this.assertPreviewEnabled();
    await this.requireRepositoryPreviewTask(input.taskId, 'Preview recipe validation');
    return this.previewRecipeGenerator.validate(input.taskId, input.draftId, input.yaml);
  }

  acceptPreviewRecipeDraft(
    input: AcceptPreviewRecipeDraftRequest
  ): Promise<AcceptPreviewRecipeDraftResult> {
    this.assertPreviewEnabled();
    return this.withApplicationMutation(input.taskId, 'configure', async () => {
      await this.requireRepositoryPreviewTask(input.taskId, 'Preview recipe acceptance');
      const detail = await this.store.getTaskDetail(input.taskId);
      const previewRuns = detail.runs.filter((run) => run.mode === 'PREVIEW');
      if (previewRuns.some((run) => ACTIVE_AGENT_RUN_STATUSES.has(run.status))) {
        throw new UserFacingError('Wait for the Preview agent to finish before saving its proposal.');
      }
      // A turn that could not start read no files.
      const latest = previewRuns.filter((run) => run.providerTurnId).sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
      if (latest) await this.agents.assertSideChatFilesUnchanged(latest.id);
      const context = await this.requirePreviewContext(input.taskId);
      const recipePath = await this.previewRecipeGenerator.writeAcceptedRecipe({
        taskId: input.taskId,
        draftId: input.draftId,
        yaml: input.yaml,
        worktreePath: context.worktree.worktreePath
      });
      this.previewRecipeGenerator.completeAcceptance(input.taskId);
      this.previewAgent.publishProposals(context);
      if (context.task.kind === 'DESIGN') {
        const observed = await this.refreshDesignGitEvidence(input.taskId);
        await this.store.acceptDesignWorkspaceSnapshot(input.taskId, observed.id);
      } else await this.refreshEvidenceInternal({ taskId: input.taskId });
      return { recipePath };
    });
  }

  async discardPreviewRecipeDraft(
    input: DiscardPreviewRecipeDraftRequest
  ): Promise<PreviewRecipeGenerationSnapshot> {
    this.assertPreviewEnabled();
    await this.requireRepositoryPreviewTask(input.taskId, 'Preview recipe discard');
    const context = await this.requirePreviewContext(input.taskId);
    const state = this.previewRecipeGenerator.discard(input.taskId);
    this.previewAgent.publishProposals(context);
    return state;
  }

  /** Runtime, model and provider defaults for the Preview agent, from Settings. */
  private previewAgentDefaultSettings(): AgentExecutionSettings {
    // Its connection is its provider's active source, which its turn resolves.
    return {
      runtimeId: this.appSettings.previewRecipeGenerationRuntimeId ?? this.appSettings.defaultRuntimeId,
      model: this.appSettings.previewRecipeGenerationModel ?? undefined,
      modelProvider: this.appSettings.previewRecipeGenerationModelProvider ?? undefined
    };
  }

  /** The verified worktree of a task, or of a repository Design, that the Preview conversation reads. */
  private async requireTaskPreviewContext(taskId: string) {
    await this.requireRepositoryPreviewTask(taskId, 'Preview agent');
    return this.requirePreviewContext(taskId);
  }

  openDesignPreview(input: OpenPreviewRequest): Promise<OpenPreviewResult> {
    return this.withControlAction(async () => {
      await this.assertCurrentDesignPreviewRoute(input);
      const url = await this.designPreviews.resolveExternalUrl(input);
      await this.previewOpenHost?.openExternal(url);
      return { url, opened: !!this.previewOpenHost };
    });
  }

  /** Main-process-only route resolution for the isolated Design canvas: the revision it asks for, while current. */
  async resolveDesignCanvasRoute(input: DesignCanvasRouteIdentity): Promise<ResolvedPreviewRoute> {
    this.assertPreviewEnabled();
    const task = await this.requireTask(input.taskId);
    if (task.kind !== 'DESIGN') {
      throw new Error('The in-app canvas is available only for Designs.');
    }
    return this.designPreviews.resolveDesignCanvasRoute(input);
  }

  private async assertCurrentDesignPreviewRoute(input: OpenPreviewRequest): Promise<void> {
    this.assertPreviewEnabled();
    const task = await this.requireTask(input.taskId);
    if (task.kind !== 'DESIGN') {
      throw new Error('The in-app canvas is available only for Designs.');
    }
    const detail = await this.store.getDesignDetail(task.id);
    const isProjectedTarget =
      detail.canvas.target?.generationId === input.generationId &&
      detail.canvas.target.routeId === input.routeId;
    const isLastReadyTarget =
      detail.currentPreview?.id === input.generationId &&
      detail.currentPreview.state === 'READY' &&
      detail.currentPreview.routingState === 'ACTIVE' &&
      detail.currentPreview.routes.some(
        (route) => route.id === input.routeId && route.state === 'ATTACHED'
      );
    if (!isProjectedTarget && !isLastReadyTarget) {
      throw new Error('The Design canvas route is not current.');
    }
  }

  private async assertAgentRuntimeAvailable(): Promise<void> {
    this.assertAgentProviderAvailable();
  }

  private async assertRuntimeAllowedInCurrentSurface(
    adapter: AgentRuntimeAdapter
  ): Promise<void> {
    if (!this.browserDevAgentBoundary) {
      return;
    }
    assertBrowserDevRuntimeIsolation(
      adapter.descriptor,
      await adapter.capabilities()
    );
  }

  async refreshEvidence(input: RefreshEvidenceRequest): Promise<GitSnapshotRecord> {
    const pending = this.taskActionLocks.get(input.taskId);
    if (pending?.label === 'Git observation') return pending.work as Promise<GitSnapshotRecord>;
    // A completed turn whose Git outcome is still open is decided first.
    return this.withTaskAction(input.taskId, 'Git observation', async () => {
      await this.requireTaskWithPostRunEvidence(input.taskId);
      return this.refreshEvidenceInternal(input, { persistOnlyIfChanged: true });
    });
  }

  reconnectWorktree(input: ReconnectWorktreeRequest): Promise<WorktreeRecord> {
    return this.withTaskAction(input.taskId, 'Checkout reconnect', () =>
      this.updateExistingCheckout(input.taskId, { worktreePath: input.worktreePath }));
  }

  updateWorktreeComparison(input: UpdateWorktreeComparisonRequest): Promise<WorktreeRecord> {
    return this.withTaskAction(input.taskId, 'Comparison update', () =>
      this.updateExistingCheckout(input.taskId, { baseRef: input.baseRef }));
  }

  private async updateExistingCheckout(
    taskId: string,
    update: { worktreePath?: string; baseRef?: string }
  ): Promise<WorktreeRecord> {
    const task = await this.requireTaskWithPostRunEvidence(taskId);
    this.assertNormalTask(task, 'External checkout update');
    const state = await this.store.snapshot();
    this.assertNoActiveTaskRun(state, taskId, 'updating this checkout');
    for (const run of state.runs.filter((candidate) => candidate.taskId === taskId)) {
      await this.awaitPostRunEvidence(run.id);
    }
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership !== 'EXTERNAL') throw new Error('Only imported checkouts can be reconnected or change comparison.');
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const observed = await inspectExistingWorktree(repository.path, update.worktreePath ?? worktree.worktreePath, worktree.branchName);
    const baseRef = update.baseRef === undefined ? worktree.baseRef : update.baseRef.trim();
    if (!baseRef) throw new UserFacingError('Choose a comparison branch or commit.');
    const baseSha = update.baseRef === undefined ? worktree.baseSha : (await git(observed.worktreePath, [
      'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`
    ])).trim();
    const evidence = await captureExistingWorkEvidence({ ...observed, baseRef, baseSha });
    if (evidence.snapshot.conflictedCount || evidence.snapshot.operationInProgress) {
      throw new UserFacingError('Finish the merge or rebase in this checkout first.');
    }
    const current = await inspectExistingWorktree(repository.path, observed.worktreePath, worktree.branchName);
    if (current.headSha !== evidence.snapshot.headSha || current.gitCommonDir !== evidence.snapshot.gitCommonDir) {
      throw new UserFacingError('The checkout changed meanwhile. Try again.');
    }
    const stored = await this.store.updateExistingWorktree({
      ...worktree, worktreePath: observed.worktreePath, headSha: current.headSha,
      baseRef, baseSha, status: 'PRESENT', error: undefined
    }, evidence);
    this.events.emit({ type: 'task.updated', taskId, payload: await this.requireTask(taskId), at: new Date().toISOString() });
    return stored;
  }

  private async refreshEvidenceInternal(
    input: RefreshEvidenceRequest,
    options: {
      persistOnlyIfChanged?: boolean;
      verifiedWorktree?: WorktreeRecord;
      /** What the person just left out of a commit, in place of what they left out before. */
      leftOut?: readonly string[];
    } = {}
  ): Promise<GitSnapshotRecord> {
    const task = await this.requireTask(input.taskId);
    let storedWorktree = options.verifiedWorktree;
    if (!storedWorktree) {
      const repository = await this.requireAvailableRepository(task.repositoryId);
      const worktree = await this.requireWorktree(task);
      if (worktree.ownership === 'EXTERNAL') options = { ...options, persistOnlyIfChanged: true };
      const owner =
        task.kind === 'DESIGN' ? this.requireDesignWorktrees() : this.worktrees;
      const verified = await owner.verify(worktree, repository.path);
      storedWorktree =
        options.persistOnlyIfChanged &&
        sameWorktreeObservation(worktree, verified)
          ? worktree
          : await this.store.updateWorktree(verified, 'WORKTREE_VERIFIED');
    }
    if (storedWorktree.status !== 'PRESENT') {
      throw worktreeNotReady(storedWorktree);
    }

    const external = storedWorktree.ownership === 'EXTERNAL';
    const latest = await this.store.getLatestGitSnapshot(task.id);
    const leftOut = external ? [] : await stillLeftOut(storedWorktree.worktreePath, options.leftOut ?? (latest?.worktreeId === storedWorktree.id ? latest.leftOut ?? [] : []));
    const snapshot = external ? {
      ...await inspectExistingWorkSnapshot(storedWorktree),
      taskId: task.id, iterationId: storedWorktree.iterationId, worktreeId: storedWorktree.id
    } : {
      ...await inspectGitSnapshot(storedWorktree, { pullRequestHead: await this.pullRequestHead(task), leftOut }),
      ...(leftOut.length ? { leftOut } : {})
    };
    if (options.persistOnlyIfChanged && latest?.iterationId === storedWorktree.iterationId && sameGitObservation(latest, snapshot)) {
      return latest;
    }
    const trees = await this.readTrees(snapshot, latest);
    const diffEvidence = external
      ? (await captureExistingWorkEvidence(storedWorktree, snapshot)).diffEvidence
      : await buildDiffEvidence(storedWorktree);
    const storedSnapshot = await this.store.recordGitSnapshot({ ...snapshot, ...trees }, diffEvidence);
    this.events.emit({
      type: 'git.updated',
      taskId: task.id,
      iterationId: storedSnapshot.iterationId,
      worktreeId: storedSnapshot.worktreeId,
      payload: storedSnapshot,
      at: new Date().toISOString()
    });
    return storedSnapshot;
  }

  /**
   * The files of a worktree as one tree, and with those left out as another where there are any. Nothing is captured for
   * it unless they moved and are not committed: the last reading knows them where nothing moved, and the commit where all
   * is committed.
   */
  private async readTrees(now: GitObservation & { taskId: string; worktreeId: string; leftOut?: readonly string[] }, latest: GitSnapshotRecord | undefined): Promise<Pick<GitSnapshotRecord, 'treeSha' | 'wholeTreeSha' | 'changeId'>> {
    if (latest?.treeSha && latest.worktreeId === now.worktreeId && latest.headSha === now.headSha && latest.dirtyFingerprint === now.dirtyFingerprint) {
      return {
        treeSha: latest.treeSha, ...(latest.wholeTreeSha ? { wholeTreeSha: latest.wholeTreeSha } : {}),
        ...(latest.changeId && latest.baseSha === now.baseSha ? { changeId: latest.changeId } : await this.readChangeId(now, latest.treeSha))
      };
    }
    const committed = now.stagedCount === 0 && now.unstagedCount === 0 && now.untrackedCount === 0 && now.conflictedCount === 0;
    try {
      const treeSha = committed
        ? (await git(now.worktreePath, ['rev-parse', '--verify', 'HEAD^{tree}'])).trim()
        : await this.reviewSnapshots.capture(now.worktreePath, { leaveOut: now.leftOut ?? [] });
      return {
        treeSha, ...(now.leftOut?.length ? { wholeTreeSha: await this.reviewSnapshots.capture(now.worktreePath) } : {}), ...await this.readChangeId(now, treeSha)
      };
    } catch {
      // Files that Git cannot put into a tree now, as in a conflict, are compared by their state.
      return {};
    }
  }

  /** Only a bot compares the change of its tasks while their base moves, and Git takes its time to name one. */
  private async readChangeId({ taskId, worktreePath, baseSha }: GitObservation & { taskId: string }, treeSha: string): Promise<Pick<GitSnapshotRecord, 'changeId'>> {
    const changeId = baseSha && await this.leadOf(taskId) && await this.reviewSnapshots.changeId(worktreePath, baseSha, treeSha);
    return changeId ? { changeId } : {};
  }

  /** What a commit of the task's folder would hold now. Nothing where there is nothing to decide: no file changed, or a merge is to be finished. */
  async readPendingCommit(input: ReadPendingCommitRequest): Promise<PendingCommit | null> {
    return this.withTaskAction(input.taskId, 'Delivery', async () => {
      const { task, worktree } = await this.requireCommittable(input.taskId);
      const read = await this.pendingCommit(task, worktree);
      if (read.merge || !read.pending.files.length) return null;
      // Who commits is asked before the person looks, never over what they look at.
      await this.commitOptions(task, worktree);
      return read.pending;
    });
  }

  async createDeliveryCommit(input: CreateDeliveryCommitRequest): Promise<GitSnapshotRecord> {
    return this.withTaskAction(input.taskId, 'Delivery', async () => {
      const { task, worktree } = await this.requireCommittable(input.taskId);
      const committed = await this.commitWorktree(task, worktree, input.commit);
      return await this.adoptMergedBase(task) ? this.refreshEvidenceInternal({ taskId: task.id }) : committed;
    });
  }

  private async requireCommittable(taskId: string): Promise<{ task: Task; worktree: WorktreeRecord }> {
    const task = await this.requireTaskWithPostRunEvidence(taskId);
    this.assertNormalTask(task, 'Delivery');
    this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, 'creating a delivery commit');
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership === 'EXTERNAL') {
      throw new UserFacingError('Commit your changes in your editor or in Git first.');
    }
    return { task, worktree };
  }

  /** The folder as it is now, against its last commit: what a commit would hold, with the content of each path. */
  private async pendingCommit(task: Task, worktree: WorktreeRecord): Promise<{
    pending: PendingCommit; contents: ReadonlyMap<string, string | undefined>; leftOut: readonly string[]; merge: boolean;
  }> {
    const folder = worktree.worktreePath;
    const evidence = await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
    const merge = evidence.operationInProgress === 'merge';
    if (merge) await assertMergeResolved(worktree);
    else if (evidence.operationInProgress || ['CONFLICTED', 'UNAVAILABLE', 'UNKNOWN'].includes(evidence.status)) {
      throw new UserFacingError('Git cannot commit now. Finish the merge or rebase, or refresh the checkout.');
    }
    const [head, tree] = await Promise.all([
      git(folder, ['rev-parse', '--verify', 'HEAD^{tree}']).then((output) => output.trim()),
      this.reviewSnapshots.capture(folder, { whole: true })
    ]);
    const [contents, changes, before, folders] = await Promise.all([
      this.reviewSnapshots.contentsBetween(folder, head, tree),
      this.reviewSnapshots.filesBetween(folder, head, tree),
      git(folder, ['ls-tree', '-r', '--name-only', '-z', head]).then((output) => new Set(output.split('\0'))),
      git(folder, ['ls-files', '--others', '--exclude-standard', '--directory', '-z']).then((output) => output.split('\0').filter((name) => name.endsWith('/')))
    ]);
    const leftOut = evidence.leftOut ?? [];
    const out = new Set(leftOut);
    const review = task.projection.agentReview;
    return {
      contents, leftOut, merge,
      pending: {
        seen: `${evidence.headSha}:${tree}`,
        message: merge ? await mergeMessage(folder) : task.title,
        files: changes.map((file): PendingCommitFile => {
          const inside = folders.find((name) => file.path.startsWith(name));
          return {
            path: file.path,
            ...(file.previousPath ? { previousPath: file.previousPath } : {}),
            status: file.previousPath ? 'renamed' : contents.get(file.path) === undefined ? 'deleted' : before.has(file.path) ? 'modified' : 'added',
            ...(inside ? { folder: inside } : {}),
            additions: file.additions,
            deletions: file.deletions,
            ...(out.has(file.path) ? { leftOut: true } : {})
          };
        }),
        reviewed: Boolean(evidence.treeSha && review?.reviewedTreeSha === evidence.treeSha && ['PASSED', 'NEEDS_CHANGES', 'INCONCLUSIVE'].includes(review.status))
      }
    };
  }

  /**
   * Commits what the person chose of a managed worktree, as they saw it: where a file of it moved since, nothing is
   * committed. Without a choice, as for a runner's task or a merge Git stopped on, it holds everything but what was
   * left out before. Files left out stay as they are, and are remembered. A task commit of what a review read carries
   * the review over to the commit. A merge commit does not: it holds commits no review here has read.
   */
  private async commitWorktree(task: Task, worktree: WorktreeRecord, choice?: CommitChoice): Promise<GitSnapshotRecord> {
    const folder = worktree.worktreePath;
    // Task Monki commits on the task's own branch, never on whatever the worktree has out since.
    if (worktree.ownership === 'MANAGED') await assertTaskBranchCheckedOut(worktree);
    const { pending, contents, leftOut: before, merge } = await this.pendingCommit(task, worktree);
    if (!merge && !contents.size) throw new UserFacingError('There is nothing to commit.');
    const out = new Set(choice?.leaveOut ?? pending.files.filter((file) => file.leftOut).map((file) => file.path));
    // A file that moved is left out as a whole: neither its new place nor the end of its old one goes in.
    const paths = pending.files.filter((file) => out.has(file.path)).flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]);
    if (choice && (merge || !await this.sameAsSeen(folder, choice.seen, pending.seen, new Set(paths)))) throw new HostError('CONFLICT', FILES_CHANGED);
    // One that is not in the folder now stays left out for when it comes back.
    const leftOut = [...before.filter((path) => !contents.has(path)), ...paths];
    if (!merge && paths.length === contents.size) {
      if (!choice) throw new UserFacingError('There is nothing to commit.');
      return this.refreshEvidenceInternal({ taskId: task.id }, { leftOut });
    }
    const message = (choice?.message ?? pending.message).trim();
    if (!message || message.length > COMMIT_MESSAGE_MAX_LENGTH) throw new UserFacingError('Write a message for the commit.');
    const options = await this.commitOptions(task, worktree);
    const write = typeof options === 'number' ? { timeout: options } : options;
    // As a review reads the folder, which takes no very large new file: what it read is what goes in now, or it is not.
    const reviewable = merge || !task.projection.agentReview?.reviewedTreeSha ? undefined : await this.reviewSnapshots.capture(folder, { leaveOut: paths });
    if (paths.length) {
      // The agent may have staged one of them.
      await unstage(folder, paths, write);
      await git(folder, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...write, stdin: ['.', ...paths.map((path) => `:(top,exclude,literal)${path}`)].join('\0') });
    } else {
      await git(folder, ['add', '-A'], write);
    }
    // What stands in the index now is what the person saw, file by file, or nothing is committed.
    const staged = rawContents(await git(folder, ['diff-index', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', 'HEAD']));
    const gone = new Set(paths);
    const chosen = [...contents].filter(([path]) => !gone.has(path));
    if (staged.size !== chosen.length || chosen.some(([path, content]) => !staged.has(path) || staged.get(path) !== content)) {
      throw new HostError('CONFLICT', FILES_CHANGED);
    }
    const indexed = (await git(folder, ['write-tree'], write)).trim();
    await git(folder, ['commit', '-F', '-'], { ...write, stdin: message });
    // The files too: a commit that holds them beside a folder where a power cut emptied them reads as the person's change.
    await flushWorktree(worktree, folder);
    if (!merge) {
      const [headSha, treeSha] = (await git(folder, ['rev-parse', 'HEAD', 'HEAD^{tree}'])).trim().split('\n');
      // The committed tree is what was reviewed; edits after the commit change this fingerprint.
      const dirtyFingerprint = await inspectGitWorkingTreeFingerprint(folder, leftOut);
      await this.store.appendEvent(
        createDomainEvent({
          type: 'DELIVERY_COMMIT_CREATED',
          taskId: task.id,
          iterationId: worktree.iterationId,
          worktreeId: worktree.id,
          source: 'git',
          // A hook of the repository can commit something else than what stood in the index.
          payload: { headSha, treeSha: reviewable && treeSha === indexed ? reviewable : treeSha, dirtyFingerprint, branchName: worktree.branchName }
        })
      );
    }
    return this.refreshEvidenceInternal({ taskId: task.id }, { leftOut });
  }

  /** Whether the folder is as the person saw it, but for what they leave out: a log that goes on holds no commit back. */
  private async sameAsSeen(folder: string, seen: string, now: string, leftOut: ReadonlySet<string>): Promise<boolean> {
    if (seen === now) return true;
    const [[seenHead, seenTree], [head, tree]] = [seen.split(':'), now.split(':')];
    if (seenHead !== head || !isGitObjectId(seenTree) || !isGitObjectId(tree)) return false;
    try {
      return [...(await this.reviewSnapshots.contentsBetween(folder, seenTree, tree)).keys()].every((path) => leftOut.has(path));
    } catch {
      return false;
    }
  }

  /** A Git write that commits in a task's worktree, as the person (`commitIdentityEnvironment`). */
  private async commitOptions(task: Task, worktree: WorktreeRecord): Promise<number | GitExecutionOptions> {
    return taskGitOptions(task, await commitIdentityEnvironment(worktree.worktreePath, this.appSettings.commitIdentity));
  }

  async preflightGitHub(input: GitHubPreflightRequest) {
    const task = await this.requireTask(input.taskId);
    this.assertNormalTask(task, 'Preflight');
    return this.preflightDelivery(task, await this.requireWorktree(task), await this.deliveryOf(task));
  }

  /** The delivery check, recorded: where the branch goes and whether Task Monki may push it there. A fork is refused whatever was committed. */
  private async preflightDelivery(task: Task, worktree: WorktreeRecord, delivery: PullRequestDelivery | undefined) {
    const stored = await this.store.recordGitHubPreflight(delivery
      ? await this.checkDelivery(task, worktree, delivery)
      : { taskId: task.id, iterationId: worktree.iterationId, worktreeId: worktree.id, status: 'MISSING_REMOTE', error: LOCAL_ONLY_DELIVERY });
    this.emitGitHubUpdate(task.id, worktree, stored);
    return stored;
  }

  private async checkDelivery(task: Task, worktree: WorktreeRecord, delivery: PullRequestDelivery): ReturnType<PullRequestDelivery['preflight']> {
    const linked = await this.linkedPushRemote(task, worktree);
    const fork = (remote: DeliveryRemote) => ({
      taskId: task.id, iterationId: worktree.iterationId, worktreeId: worktree.id, ...remote,
      status: 'FORK' as const, error: `${remote.owner}/${remote.repo} is a fork, which Task Monki does not deliver to.`
    });
    // The loan is for the issue's repository, so another one is refused before anything reaches the host.
    if (linked && await this.deliversToFork(task, delivery, linked)) return fork(deliveryRemote(linked));
    const checked = await delivery.preflight(task, worktree, linked && deliveryRemote(linked));
    const { status, remoteName, remoteUrl, host, owner, repo } = checked;
    if (linked || status !== 'READY' || !remoteName || !remoteUrl || !host || !owner || !repo) return checked;
    return await this.deliversToFork(task, delivery, { provider: delivery.provider, host, path: `${owner}/${repo}` })
      ? fork({ remoteName, remoteUrl, host, owner, repo }) : checked;
  }

  async publishBranch(input: PublishBranchRequest) {
    return this.withTaskAction(input.taskId, 'Delivery', async () => {
        return this.publishBranchUnlocked(input);
    });
  }

  /**
   * A delivery commit this makes is authored and committed by the person the loan it runs in names.
   * `known`: the task's delivery, where the operation already read it.
   */
  private async publishBranchUnlocked(input: PublishBranchRequest, known?: PullRequestDelivery, still?: () => Promise<void>) {
    const task = await this.requireTaskWithPostRunEvidence(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    // A pull request task publishes only to its pull request's branch, through Push update.
    if (task.remoteSource?.kind === 'PULL_REQUEST') throw new UserFacingError('Use Push update to publish to the pull request.');
    const snapshot = await this.store.snapshot();
    this.assertNoActiveTaskRun(snapshot, task.id, 'publishing the branch');
    const worktree = await this.requireWorktree(task);
    await this.linkedPushRemote(task, worktree);
    const reconciled = await this.reconcilePendingBranchPublicationBeforeMutation(
      task,
      worktree
    );

    const latestGit = await this.ensureCommittedPublishableGit(task);
    assertPublishReady(latestGit, worktree.ownership);
    if (!latestGit.headSha) {
      throw new UserFacingError('The branch’s last commit could not be read. Refresh, then push again.');
    }
    if (
      reconciled?.status === 'PUSHED' &&
      reconciled.headSha === latestGit.headSha
    ) {
      await this.refreshEvidenceInternal({ taskId: task.id });
      return reconciled;
    }

    const delivery = known ?? await this.deliveryOf(task);
    const githubReady = await this.preflightDelivery(task, worktree, delivery);
    if (!delivery || githubReady.status !== 'READY') {
      throw new UserFacingError(githubReady.error ?? `Preflight is ${githubReady.status}.`);
    }

    let remoteUrl: string | undefined;
    if (worktree.ownership === 'EXTERNAL') {
      // The repository the push reaches must be the one preflight selected.
      const pushed = await singlePushRepository(worktree.worktreePath, githubReady.remoteName ?? 'origin');
      const selected = githubReady.host && githubReady.owner && githubReady.repo
        ? { provider: delivery.provider, host: githubReady.host, path: `${githubReady.owner}/${githubReady.repo}` }
        : undefined;
      if (!pushed || !selected || !sameRemoteRepository(pushed.repository, selected)) {
        throw new UserFacingError('Select one push destination in the selected repository. Inspect the remote settings before publishing.');
      }
      remoteUrl = pushed.url;
    }

    // A managed task's branch goes only to the repository it first delivered to, by that address.
    const pushUrl = worktree.ownership === 'MANAGED' ? await this.verifiedPushUrl(task, worktree, githubReady, delivery.provider) : undefined;
    // Where the branch is on the remote by Task Monki's own records: its last push, and its pull request's
    // observed head. Refs in the checkout are not read, since whatever works in it can move them.
    const pullRequest = await this.store.getLatestPullRequest(task.id);
    const lastPushed = lastPushedHead(snapshot.branchPublications, task.id, worktree.branchName);
    const remoteHeads = [lastPushed, pullRequest?.headRefName === worktree.branchName ? pullRequest.headRefOid : undefined];

    const landed = await this.personsLfsPush(task, worktree, githubReady, latestGit.headSha, { remoteHeads, remoteUrl });
    if (landed) {
      const stored = await this.store.recordBranchPublication(recordablePublication(landed));
      this.emitGitHubUpdate(task.id, worktree, stored);
      await this.refreshEvidenceInternal({ taskId: task.id });
      return stored;
    }

    await still?.();
    // The push goes to the URL as configured; records keep it without the credentials it can carry.
    await this.store.recordBranchPublishRequested(
      task,
      worktree,
      githubReady.remoteName ?? 'origin',
      latestGit.headSha,
      remoteUrl && recordedPushUrl(remoteUrl)
    );
    const { refused, ...publication } = await publishBranch({
      task,
      worktree,
      remoteName: githubReady.remoteName,
      remoteUrl,
      ...(pushUrl ? { pushUrl } : {}),
      previousRemoteSha: lastPushed,
      expectedHeadSha: latestGit.headSha,
      expectedGitCommonDir: latestGit.gitCommonDir,
      refusal: (output) => delivery.pushRefusal?.(output)
    });
    const stored = await this.store.recordBranchPublication(recordablePublication(publication));
    this.emitGitHubUpdate(task.id, worktree, stored);
    if (stored.status !== 'PUSHED') throw publicationFailed(stored, refused);
    await this.refreshEvidenceInternal({ taskId: task.id });
    return stored;
  }

  /** What the description of the task's new pull request begins as, for the person to change. */
  async readPullRequestDescription(input: ReadPullRequestDescriptionRequest): Promise<PullRequestDescription> {
    const task = await this.requireTask(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    const [worktree, delivery] = await Promise.all([this.requireWorktree(task), this.deliveryFor(task)]);
    return { description: await this.proposePullRequestDescription(task, worktree, delivery.provider, true) };
  }

  private async proposePullRequestDescription(task: Task, worktree: WorktreeRecord, provider: RemoteProvider, closeIssue: boolean): Promise<string> {
    const [detail, template] = await Promise.all([
      this.store.getTaskDetail(task.id),
      // A repository whose template cannot be read has the standard text.
      worktree.baseSha ? readPullRequestTemplate(worktree.worktreePath, worktree.baseSha, provider).catch(() => undefined) : undefined
    ]);
    const review = task.projection.agentReview;
    const turn = summaryTurn(task, chatRuns(detail, task.id));
    return buildPullRequestBody({
      issueLine: issueReferenceLine(task, closeIssue),
      // The agent's answers to a review request are data for the app.
      agentSummary: turn && parseReviewResponse(await runReplyText(turn, (id) => this.agentRuntimeStore.readArtifact(id)), { items: [] }).prose,
      worktreePath: worktree.worktreePath,
      openFindings: review && (review.status === 'PASSED' || review.status === 'NEEDS_CHANGES')
        ? effectiveReviewFindings(review.result, review.findingDecisions ?? []).filter((finding) => finding.state === 'OPEN').length
        : undefined,
      template
    });
  }

  /**
   * Delivers the task: commits, pushes, and opens a draft pull request or finds the open one.
   */
  async createPullRequest(input: CreatePullRequestRequest, still?: () => Promise<void>): Promise<PullRequestSnapshotRecord> {
    return this.withTaskAction(input.taskId, 'Delivery', async () => {
        return this.createPullRequestUnlocked(input, still);
    });
  }

  /** `still` is asked right before the push and before a new pull request, and stops both by throwing: a right of a bot can end while all is prepared. */
  private async createPullRequestUnlocked(
    input: CreatePullRequestRequest,
    still?: () => Promise<void>
  ): Promise<PullRequestSnapshotRecord> {
    if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > PULL_REQUEST_DESCRIPTION_MAX_LENGTH)) {
      throw new UserFacingError(`A description has at most ${PULL_REQUEST_DESCRIPTION_MAX_LENGTH.toLocaleString('en')} characters.`);
    }
    const task = await this.requireTaskWithPostRunEvidence(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    if (task.remoteSource?.kind === 'PULL_REQUEST') return this.pushPullRequestUpdate(task, Boolean(input.committed));
    const activeSnapshot = await this.store.snapshot();
    this.assertNoActiveTaskRun(activeSnapshot, task.id, 'opening a pull request');
    const worktree = await this.requireWorktree(task);
    await this.linkedPushRemote(task, worktree);
    const delivery = await this.deliveryFor(task);
    let baseRef = worktree.baseRef;
    if (worktree.ownership === 'EXTERNAL') {
      const observed = await this.refreshEvidenceInternal({ taskId: task.id });
      const existing = await delivery.findOpenPullRequest(worktree);
      if (existing) {
        const stored = await this.store.recordPullRequestSync(existing);
        this.emitGitHubUpdate(task.id, worktree, stored);
        if (stored.headRefOid === observed.headSha) return stored;
        baseRef = existing.pullRequest.baseRefName;
      } else {
        baseRef = await delivery.pullRequestBase(worktree, input.baseBranch);
      }
    }
    await this.reconcilePendingBranchPublicationBeforeMutation(task, worktree);
    let latestGit: GitSnapshotRecord | undefined =
      await this.ensureCommittedPublishableGit(task, Boolean(input.committed));
    let snapshot = await this.store.snapshot();
    let latestPublication = latestForIteration(
      snapshot.branchPublications,
      task.currentIterationId,
      'updatedAt'
    );

    const pushes = latestPublication?.status !== 'PUSHED' || latestPublication.headSha !== latestGit.headSha;
    if (pushes) {
      latestPublication = await this.publishBranchUnlocked({ taskId: task.id }, delivery, still);
      snapshot = await this.store.snapshot();
      latestGit = latestForIteration(snapshot.gitSnapshots, task.currentIterationId, 'capturedAt');
    }
    assertPublishReady(latestGit, worktree.ownership);
    const title = normalizePullRequestTitle(input.title, task.title);

    const prBodyContent = input.description ?? await this.proposePullRequestDescription(task, worktree, delivery.provider, input.closeIssue !== false);
    const bodyArtifact = await this.store.recordPullRequestBodyArtifact(task, prBodyContent);
    // A task opened from an issue opens its pull request in the issue's repository; any other, where
    // its branch was just pushed. Read after the push, which records that repository first.
    const target = await this.deliveryTarget(task, worktree, delivery.provider);

    await this.store.recordPullRequestCreateRequested(task, worktree);
    // With its pull request open, Push update's step is the push: a read that fails after a push this
    // call made keeps the pull request on record and is reported on its own, never as a push that did
    // not happen. Without a push, the read is the whole step, and its failure is the step's.
    const recorded = pushes ? await this.store.getLatestPullRequest(task.id) : undefined;
    const open = (recorded?.status === 'OPEN_DRAFT' || recorded?.status === 'OPEN_READY') && recorded.headRefName === worktree.branchName
      ? recorded
      : undefined;
    let found: PullRequestSync | undefined;
    if (open) {
      const read = await this.readAfterPush(task, worktree, open, () => delivery.findOpenPullRequest(worktree, target));
      if ('kept' in read) return read.kept;
      found = read.read;
    }
    if (!found) await still?.();
    const sync = found ?? await delivery.createOrFindDraftPullRequest({
      worktree,
      baseRef,
      body: prBodyContent,
      title,
      target
    });
    sync.pullRequest.bodyArtifactId = bodyArtifact.id;
    const pullRequest = await this.store.recordPullRequestSync(sync);
    this.emitGitHubUpdate(task.id, worktree, pullRequest);

    if (pullRequest.status === 'OPEN_DRAFT' || pullRequest.status === 'OPEN_READY') {
      await this.store.transitionTask(task.id, 'IN_REVIEW', 'GitHub confirmed a matching open pull request.');
    }

    return pullRequest;
  }

  /** `whole`: fails where the comments could not all be read. Without it the ones from before stay, which is enough for a page and not for a merge. */
  async refreshGitHub(input: RefreshGitHubRequest, whole = false): Promise<PullRequestSnapshotRecord | undefined> {
    this.assertAcceptingWork();
    const task = await this.requireTask(input.taskId);
    this.assertNormalTask(task, 'Refresh');
    const worktree = await this.requireWorktree(task);
    // The task's own pull request is read outside the task's action lock (`readOwnPullRequest`). One
    // it was opened from, or an imported checkout's, is read with the worktree: a step that holds the task.
    if (task.remoteSource?.kind !== 'PULL_REQUEST' && worktree.ownership !== 'EXTERNAL') return this.readOwnPullRequest(task, worktree, whole);
    return this.withTaskAction(input.taskId, 'Refresh', async () => {
      const task = await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Refresh');
      const worktree = await this.requireWorktree(task);
      await this.assertPullRequestReadDue(task);
      if (task.remoteSource?.kind === 'PULL_REQUEST') return this.refreshOpenedPullRequest(task, worktree);
      // An imported checkout: its evidence, then its pull request, or one found for its branch.
      const latest = await this.store.getLatestPullRequest(task.id);
      try {
        await this.refreshEvidenceInternal({ taskId: task.id });
        const delivery = await this.deliveryFor(task);
        const target = await this.deliveryTarget(task, worktree, delivery.provider);
        const sync = latest?.number || latest?.url
          ? await delivery.viewPullRequest(worktree, latest.number ?? latest.url ?? worktree.branchName, target)
          : await delivery.findOpenPullRequest(worktree, target);
        if (!sync) return undefined;
        const currentTask = await this.requireTask(task.id);
        if (currentTask.currentRunId) {
          await this.ensurePostRunEvidence(currentTask.currentRunId);
        }
        const stored = await this.store.recordPullRequestSync(sync);
        this.emitGitHubUpdate(task.id, worktree, stored);
        return stored;
      } catch (error) {
        await this.recordGitHubSyncFailure(task, worktree, 'pull-request-refresh', error);
        throw error;
      }
    });
  }

  /**
   * A read of the task's own pull request that holds no other step: Stop, an answer to the agent or a
   * message never waits on GitHub. Only the record is ordered with the other steps' readings: one
   * recorded while this read was under way is newer, and this one is dropped for it.
   */
  private async readOwnPullRequest(task: Task, worktree: WorktreeRecord, whole: boolean): Promise<PullRequestSnapshotRecord | undefined> {
    await this.assertPullRequestReadDue(task);
    const latest = await this.store.getLatestPullRequest(task.id);
    if (!latest || (!latest.number && !latest.url)) return undefined;
    try {
      const delivery = await this.deliveryFor(task);
      const target = await this.deliveryTarget(task, worktree, delivery.provider);
      const sync = await delivery.viewPullRequest(worktree, latest.number ?? latest.url ?? worktree.branchName, target);
      // A merge read here completes the task only once the finished turn's evidence is recorded.
      const currentTask = await this.requireTask(task.id);
      if (currentTask.currentRunId) await this.ensurePostRunEvidence(currentTask.currentRunId);
      const stored = await this.store.recordPullRequestReading(sync, latest.id);
      if (stored) this.emitGitHubUpdate(task.id, worktree, stored);
      // Another reading came in between, which can hold older comments: this one is made again.
      if (whole && !stored) return await this.readOwnPullRequest(await this.requireTask(task.id), worktree, whole);
      if (whole && sync.pullRequest.status !== 'MERGED' && (!sync.feedback || sync.feedback.truncated)) throw new UserFacingError('The comments on the pull request could not all be read.');
      if (!stored) return this.store.getLatestPullRequest(task.id);
      return stored;
    } catch (error) {
      await this.recordGitHubSyncFailure(task, worktree, 'pull-request-refresh', error);
      throw error;
    }
  }

  /** Marks the task's draft pull request ready for review; the person's step on the platform. */
  async markPullRequestReady(input: MarkPullRequestReadyRequest): Promise<PullRequestSnapshotRecord> {
    return this.withTaskAction(input.taskId, 'Ready for review', async () => {
        const task = await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Ready for review');
      const action = await this.pullRequestAction(task);
      if (action.latest.status !== 'OPEN_DRAFT') throw new UserFacingError(`The ${action.noun} is not a draft.`);
      this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, `marking the ${action.noun} ready`);
      await action.delivery.markReadyForReview(action.worktree, action.address);
      // The platform took the step; a read that fails afterwards leaves it to the next refresh.
      return this.recordPullRequestAfterAction(task, action, (sync) => !sync.pullRequest.isDraft).catch(() => action.latest);
    });
  }

  /**
   * How the platform lets the task's pull request merge, and on GitHub whether the person may merge
   * it now: read-only, for the merge dialog. The person is the account the link lent this read as.
   */
  async readPullRequestMergeOptions(input: ReadPullRequestMergeOptionsRequest): Promise<PullRequestMergeOptions> {
    const task = await this.requireTask(input.taskId);
    const action = await this.pullRequestAction(task);
    const options = await action.delivery.readMergeOptions(action.worktree, action.address, { login: currentGitHostCredential()?.login });
    const { tasks, events } = await this.store.snapshot();
    const ofProject = new Set(tasks.filter(({ repositoryId }) => repositoryId === task.repositoryId).map(({ id }) => id));
    // A merge that a bot asked for by a right is no choice of the person.
    const chosen = events.filter(({ type, taskId, payload }) => type === 'PR_MERGE_REQUESTED' && ofProject.has(taskId) && !(payload as { botId?: string }).botId)
      .sort((left, right) => left.receivedAt.localeCompare(right.receivedAt)).map(({ payload }) => (payload as { method?: unknown }).method);
    return withLastChoice(options, chosen);
  }

  /**
   * Merges the head the person saw, and only that head. Task Monki's own
   * evidence must agree first: the pull request is open and ready, and the
   * worktree holds nothing it does not, so no local work is left behind.
   */
  async mergePullRequest(input: MergePullRequestRequest, origin?: { botId: string }, still?: () => Promise<void>): Promise<PullRequestSnapshotRecord> {
    assertMergePullRequestRequest(input);
    return this.withTaskAction(input.taskId, 'Merge', async () => {
        const task = await this.requireTaskWithPostRunEvidence(input.taskId);
      this.assertNormalTask(task, 'Merge');
      const action = await this.pullRequestAction(task);
      const { latest, noun, worktree } = action;
      if (latest.status === 'OPEN_DRAFT') throw new UserFacingError(`Mark the ${noun} ready for review before merging.`);
      if (latest.status !== 'OPEN_READY') throw new UserFacingError(`The ${noun} is not open.`);
      if (latest.headRefOid !== input.expectedHeadSha) throw new UserFacingError(`The ${noun} changed since it was read. Refresh, then merge.`);
      this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, `merging the ${noun}`);
      // The worktree as it is now, not as last read: an edit since then is work the merge would leave behind.
      const observed = await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
      if (holdsUnshippedWork(observed, latest.headRefOid)) {
        throw new UserFacingError(`The worktree has changes the ${noun} does not. Push or discard them first.`);
      }
      const options = await action.delivery.readMergeOptions(worktree, action.address);
      if (!options.methods.includes(input.method)) throw new UserFacingError('This repository does not allow that merge method.');
      const deleteBranch = input.deleteBranch && options.canDeleteBranch ? options.head : undefined;
      await still?.();
      // The request is recorded first; after a crash, the platform says whether it merged.
      await this.store.appendEvent(createDomainEvent({
        type: 'PR_MERGE_REQUESTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'github',
        payload: { number: latest.number, headSha: input.expectedHeadSha, method: input.method, deleteBranch: Boolean(deleteBranch), ...origin }
      }));
      await action.delivery.mergePullRequest(worktree, action.address, {
        method: input.method,
        expectedHeadSha: input.expectedHeadSha,
        ...(options.base ? { base: options.base } : {}),
        ...(deleteBranch ? { deleteBranch } : {})
      });
      // The merge landed; a read that fails afterwards must not report it refused. The next refresh records it.
      return this.recordPullRequestAfterAction(task, action, (sync) => sync.pullRequest.status === 'MERGED').catch(() => latest);
    });
  }

  /**
   * Posts the person's replies to the discussions Task Monki read on the task's
   * pull request, resolves the threads they chose, and asks reviewers again.
   * Each reply is the person's own words as they approved them; one that the
   * platform refuses does not stop the rest.
   */
  async replyToPullRequest(input: ReplyToPullRequestRequest): Promise<ReplyToPullRequestResult> {
    assertReplyToPullRequestRequest(input);
    return this.withTaskAction(input.taskId, 'Replies', async () => {
      const task = await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Replies');
      const action = await this.openPullRequestAction(task);
      const { latest, noun, worktree, address, delivery } = action;
      const feedback = await this.latestPullRequestFeedback(task.id, latest.number);
      if (!feedback) throw new UserFacingError(`Refresh the ${noun} first.`);
      const discussions = new Map(feedback.discussions.map((discussion) => [discussion.id, discussion]));
      if (input.replies.some((reply) => !discussions.has(reply.discussionId))) {
        throw new UserFacingError('A reply names a discussion Task Monki has not read. Refresh, then reply.');
      }
      const reviewers = new Set(feedback.reviewers.map((reviewer) => reviewer.name));
      if (input.requestReviewFrom.some((name) => !reviewers.has(name))) {
        throw new UserFacingError(`Ask only people who reviewed this ${noun}.`);
      }
      // A reply on GitLab already notifies the reviewer; there is nothing to ask again.
      const requestReviewers = delivery.requestReviewers?.bind(delivery);
      if (input.requestReviewFrom.length > 0 && !requestReviewers) {
        throw new UserFacingError('Reviewers are asked again on the platform.');
      }
      const result: ReplyToPullRequestResult = { posted: 0, resolved: 0, requested: [], failed: [] };
      const replied: string[] = [];
      for (const reply of input.replies.filter((candidate) => discussions.get(candidate.discussionId)!.kind === 'THREAD')) {
        const discussion = discussions.get(reply.discussionId)!;
        try {
          await delivery.replyToDiscussion(worktree, address, discussion.id, reply.body.trim());
          result.posted += 1;
        } catch (error) {
          result.failed.push({ discussionId: discussion.id, error: remoteWorkMessage(error) });
          continue;
        }
        replied.push(discussion.id);
        if (reply.resolve && discussion.resolvable && !discussion.resolved) {
          try {
            await delivery.resolveDiscussion(worktree, address, discussion.id);
            result.resolved += 1;
          } catch (error) {
            result.failed.push({ discussionId: discussion.id, replied: true, error: `Replied, but the thread was not resolved: ${remoteWorkMessage(error)}` });
          }
        }
      }
      // A review or a comment has no thread to reply in: their answers share one comment, each under what it answers.
      const remarks = input.replies.filter((candidate) => discussions.get(candidate.discussionId)!.kind !== 'THREAD');
      if (remarks.length > 0) {
        const body = remarks
          .map((reply) => `${quotedDiscussion(discussions.get(reply.discussionId)!)}\n\n${reply.body.trim()}`)
          .join('\n\n');
        try {
          await delivery.commentOnPullRequest(worktree, address, body);
          result.posted += remarks.length;
          replied.push(...remarks.map((reply) => reply.discussionId));
        } catch (error) {
          for (const reply of remarks) result.failed.push({ discussionId: reply.discussionId, error: remoteWorkMessage(error) });
        }
      }
      if (requestReviewers && input.requestReviewFrom.length > 0) {
        try {
          await requestReviewers(worktree, address, input.requestReviewFrom);
          result.requested = [...input.requestReviewFrom];
        } catch (error) {
          result.failed.push({ reviewer: input.requestReviewFrom.join(', '), error: remoteWorkMessage(error) });
        }
      }
      if (result.posted > 0 || result.requested.length > 0) {
        await this.store.appendEvent(createDomainEvent({
          type: 'PR_REPLIES_POSTED',
          taskId: task.id,
          iterationId: worktree.iterationId,
          worktreeId: worktree.id,
          source: 'github',
          // The discussions answered: a review's answer is a comment of its own, so only this says it was answered.
          payload: { number: latest.number, posted: result.posted, resolved: result.resolved, requested: result.requested, replied }
        }));
      }
      // The replies are the platform's now; reading it again shows them where they landed.
      await this.recordPullRequestAfterAction(task, action).catch(() => undefined);
      return result;
    });
  }

  /**
   * Resolves one thread Task Monki read on the task's pull request, or reopens
   * it: the person's call, made where the thread is read.
   */
  async resolvePullRequestDiscussion(input: ResolvePullRequestDiscussionRequest): Promise<void> {
    assertResolvePullRequestDiscussionRequest(input);
    return this.withTaskAction(input.taskId, 'Replies', async () => {
      const task = await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Replies');
      const action = await this.openPullRequestAction(task);
      const { latest, worktree, address, delivery } = action;
      const feedback = await this.latestPullRequestFeedback(task.id, latest.number);
      const discussion = feedback?.discussions.find((candidate) => candidate.id === input.discussionId);
      if (!discussion?.resolvable) throw new UserFacingError('This thread is new. Refresh, then try again.');
      try {
        await delivery.resolveDiscussion(worktree, address, discussion.id, input.resolved);
      } catch (error) {
        throw new UserFacingError(remoteWorkMessage(error));
      }
      await this.store.appendEvent(createDomainEvent({
        type: 'PR_REPLIES_POSTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'github',
        payload: { number: latest.number, posted: 0, resolved: input.resolved ? 1 : 0, reopened: input.resolved ? 0 : 1, requested: [], replied: [] }
      }));
      // The thread's new state is the platform's now; reading it again shows it.
      await this.recordPullRequestAfterAction(task, action).catch(() => undefined);
    });
  }

  /**
   * Runs the current head's failed checks again where the platform ran them,
   * for a check that failed by chance: the person's click, recorded first.
   */
  async rerunPullRequestChecks(input: RerunPullRequestChecksRequest): Promise<RerunPullRequestChecksResult> {
    if (!input || typeof input.taskId !== 'string') throw new Error('The checks are not valid.');
    return this.withTaskAction(input.taskId, 'Re-run checks', async () => {
      const task = await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Re-run checks');
      const action = await this.openPullRequestAction(task);
      const { latest, worktree, address, delivery } = action;
      const failed = await this.failedChecks(task, latest);
      if (failed.length === 0) throw new UserFacingError('No check failed on the last commit. Refresh, then try again.');
      let started: number;
      try {
        started = await delivery.rerunFailedChecks(worktree, address, failed, latest.headRefOid);
      } catch (error) {
        throw new UserFacingError(remoteWorkMessage(error));
      }
      if (started === 0) throw new UserFacingError('These checks run outside the platform. Re-run them from their pages.');
      await this.store.appendEvent(createDomainEvent({
        type: 'PR_CHECKS_RERUN_REQUESTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'github',
        payload: { number: latest.number, headSha: latest.headRefOid, started }
      }));
      // The platform lists none for a moment, then queues them; the reading after waits briefly for one
      // to leave the failed list. A failed check of another system stays failed, so this cannot wait on all.
      await this.recordPullRequestAfterAction(task, action, (sync) => sync.ci.totalCount > 0 && sync.ci.failingCount < failed.length)
        .catch(() => undefined);
      return { started };
    });
  }

  /**
   * The end of each failing check's log for the pull request's current head,
   * read-only and bounded. The platform serves only its own jobs' logs, so a
   * check of another system takes none of the few reads.
   */
  async readPullRequestCheckLogs(input: ReadPullRequestCheckLogsRequest): Promise<PullRequestCheckLog[]> {
    const task = await this.requireTask(input.taskId);
    const { delivery, worktree, address, latest } = await this.pullRequestAction(task);
    const failing = await this.failedChecks(task, latest);
    const logs: PullRequestCheckLog[] = [];
    if (failing.length === 0) return logs;
    // One reading of the platform's jobs serves every check: one that is none of them answers at once.
    const readCheckLog = await delivery.checkLogReader(worktree, address, latest.headRefOid);
    let reads = CHECK_LOG_LIMITS.checks;
    // Side by side, a few at a time: a check the platform serves no log for answers at once and is passed over.
    for (let next = 0; reads > 0 && next < failing.length;) {
      const batch = failing.slice(next, next + reads);
      next += batch.length;
      const read = await Promise.all(batch.map((check) => readCheckLog(check).then(
        (raw) => ({ check, served: raw !== undefined, raw }),
        () => ({ check, served: true, raw: undefined })
      )));
      for (const { check, served, raw } of read) {
        if (!served) continue;
        reads -= 1;
        // The log goes to the agent, so a token it printed is redacted; only the end is kept, so only
        // the end is redacted, before the last cut can split a token: a job's log can run to megabytes.
        const bounded = raw === undefined ? undefined : boundCheckLog(raw.text, redactCredentialText, raw.cut);
        if (!bounded?.text) continue;
        logs.push({ name: check.name, ...(check.link ? { link: check.link } : {}), truncated: bounded.truncated, text: bounded.text });
      }
    }
    return logs;
  }

  /**
   * Brings what the worktree lacks into its branch with a merge Task Monki
   * makes: the pull request's newer commits, or its base that moved ahead,
   * fetched as objects only. Uncommitted work is committed first, as Push
   * update commits it. When Git stops on conflicts the merge stays in progress
   * and the files are returned for the agent to resolve; Push update finishes it.
   */
  /** Whether the pull request holds the commit at which its base stands on the platform now. The platform's own word for a merge says nothing of it, unless the project asks for it. */
  async holdsNewestBase({ taskId }: { taskId: string }): Promise<boolean> {
    return this.borrowing('mergePullRequestUpdate', { taskId }, () => this.readsNewestBase(taskId));
  }

  private async readsNewestBase(taskId: string): Promise<boolean> {
    const task = await this.requireTask(taskId);
    const { latest, noun, worktree } = await this.openPullRequestAction(task);
    const { path: folder } = await this.requireAvailableRepository(task.repositoryId);
    const location = parseRemoteWorkReference(latest.url)?.repository;
    if (!location || !latest.baseRefName || !latest.headRefOid) throw new Error(`The base of the ${noun} is not recorded.`);
    const tip = await fetchedBranchTip(folder, requireCheckoutRemote(await listCheckoutRemoteRepositories(folder), location), latest.baseRefName);
    if (!tip) throw new UserFacingError(`Could not read ${latest.baseRefName} on the platform.`);
    return isAncestor(worktree.worktreePath, tip, latest.headRefOid);
  }

  async mergePullRequestUpdate(input: MergePullRequestUpdateRequest): Promise<PullRequestUpdate> {
    if (input?.from !== 'PULL_REQUEST' && input?.from !== 'BASE') throw new Error('The update is not valid.');
    return this.withTaskAction(input.taskId, 'Branch update', async () => {
      const task = await this.requireTaskWithPostRunEvidence(input.taskId);
      this.assertNormalTask(task, 'Branch update');
      const action = await this.openPullRequestAction(task);
      const { latest, noun, worktree } = action;
      // Task Monki writes no commit in a checkout it does not own, as for a delivery commit.
      if (worktree.ownership === 'EXTERNAL') throw new UserFacingError('Merge updates into an imported checkout in your editor or Git client.');
      // A fork's branch is its author's: a merge made here could never be pushed.
      if (task.remoteSource?.kind === 'PULL_REQUEST' && task.remoteSource.pullRequest?.crossRepository) {
        throw new UserFacingError(`This ${noun} comes from a fork. Task Monki does not push to forks.`);
      }
      this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, 'merging the update');
      const repository = await this.requireAvailableRepository(task.repositoryId);
      const location = parseRemoteWorkReference(latest.url)?.repository;
      if (!location) throw new Error(`The ${noun} is not recorded.`);
      const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repository.path), location);
      let sha: string | undefined;
      let ref: string;
      let fetchRef: string;
      if (input.from === 'BASE') {
        if (!latest.baseRefName) throw new UserFacingError(`The ${noun} names no base branch.`);
        ref = latest.baseRefName;
        fetchRef = `refs/heads/${latest.baseRefName}`;
        sha = await remoteBranchTip(repository.path, remote, latest.baseRefName);
      } else {
        ref = latest.headRefName ?? `the ${noun}`;
        sha = latest.headRefOid;
        fetchRef = this.remoteWork.pullRequestHeadRef(action.delivery.provider, latest.number);
      }
      if (!isGitObjectId(sha)) throw new UserFacingError(`Could not read ${ref} on the platform.`);
      await fetchRemoteObjects(repository.path, remote, [fetchRef]);
      if (!await hasCommit(repository.path, sha)) throw new UserFacingError(`${ref} changed while it was being read. Refresh, then try again.`);
      const before = await this.refreshEvidenceInternal({ taskId: task.id });
      if (before.operationInProgress || before.conflictedCount) throw new UserFacingError('Finish the current Git operation first.');
      if (await isAncestor(worktree.worktreePath, sha, 'HEAD')) return { sha, ref, commits: 0, conflicts: [] };
      const counted = Number((await git(worktree.worktreePath, ['rev-list', '--count', `HEAD..${sha}`])).trim());
      // A head that merged its base on the platform brings the base's commits in. The base branch's tip is
      // recorded with the update, so the task's base moves to the newest base commit the branch then holds.
      const baseTip = input.from === 'BASE' || !latest.baseRefName ? undefined
        : await fetchedBranchTip(repository.path, remote, latest.baseRefName).catch(() => undefined);
      // The worktree's own work goes in first, committed as Push update commits it, so the merge holds it.
      if (before.stagedCount || before.unstagedCount || before.untrackedCount) {
        if (input.committed) throw new HostError('CONFLICT', FILES_CHANGED);
        await this.commitWorktree(task, worktree);
      }
      const options = await this.commitOptions(task, worktree);
      // What is merged is recorded first: Push update finishes a merge Git stops on, and reads this
      // to know which base it brought in.
      await this.store.appendEvent(createDomainEvent({
        type: 'BRANCH_UPDATE_REQUESTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'git',
        payload: { from: input.from, ref, sha, ...(baseTip ? { baseRef: latest.baseRefName, baseSha: baseTip } : {}) }
      }));
      // The message names what came in, as the platform's own update does; never the worktree's local branch.
      const message = input.from === 'BASE'
        ? `Merge branch '${ref}'${latest.headRefName ? ` into ${latest.headRefName}` : ''}`
        : latest.headRefName
          ? `Merge branch '${latest.headRefName}' of ${location.host}/${location.path}`
          : `Merge ${location.path}${formatRemoteWorkNumber(action.delivery.provider, 'PULL_REQUEST', latest.number)}`;
      const conflicts = await this.mergeIntoWorktree(task, worktree, sha, ref, message, options);
      if (conflicts.length === 0) await this.adoptMergedBase(task);
      await this.refreshEvidenceInternal({ taskId: task.id });
      const updated = await this.requireTask(task.id);
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: updated, at: new Date().toISOString() });
      return { sha, ref, commits: Number.isFinite(counted) ? counted : 0, conflicts };
    });
  }

  /**
   * Merges a fetched commit into the worktree's branch, with hooks as for a
   * delivery commit, and fast forward when it can whatever the person's merge
   * settings say. Returns the files Git stopped on, leaving the merge in
   * progress, when each is text Git merged line by line; a merge that needs a
   * version chosen, or failed for any other reason, is undone.
   */
  private async mergeIntoWorktree(
    task: Task, worktree: WorktreeRecord, sha: string, ref: string, message: string, options: number | GitExecutionOptions
  ): Promise<string[]> {
    try {
      await git(worktree.worktreePath, ['merge', '--ff', '--no-edit', '-m', message, sha], options);
      await flushWorktree(worktree, worktree.worktreePath);
      return [];
    } catch (error) {
      const conflicts = await unmergedFiles(worktree.worktreePath);
      if (conflicts.length > 0) {
        // The agent edits conflict markers; keeping one side of a binary, a deletion or a link is the person's choice.
        const choices = conflicts.filter((file) => !file.lines).map((file) => file.path);
        if (choices.length === 0) return conflicts.map((file) => file.path);
        await git(worktree.worktreePath, ['merge', '--abort'], taskGitOptions(task));
        throw new UserFacingError(`${fileList(choices)} cannot be merged line by line. Merge ${ref} in your editor or Git client.`);
      }
      if (await gitSucceeds(worktree.worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) {
        await git(worktree.worktreePath, ['merge', '--abort'], taskGitOptions(task));
      }
      throw new UserFacingError(`Git could not merge ${ref}: ${safeCliMessage(error)}`);
    }
  }

  /**
   * Makes the newest base commit the branch holds the task's base, so the diff
   * shows only the task's own changes: a base Task Monki merged in, or the one
   * a pull request's head brought when it merged its base on the platform. The
   * latest update's record names the base branch's tip it read; the base is
   * where the branch meets it. A merge Git stopped on holds that base only
   * after Push update finishes it, and a merge interrupted before its base was
   * adopted is adopted then. The base only moves forward.
   */
  private async adoptMergedBase(task: Task): Promise<boolean> {
    const worktree = await this.requireWorktree(task);
    const tip = updateBaseTip(await this.store.getLatestTaskEvent(task.id, 'BRANCH_UPDATE_REQUESTED'), worktree.id);
    const base = tip ? await findMergeBase(worktree.worktreePath, tip.sha, 'HEAD').catch(() => undefined) : undefined;
    if (!tip || !base || base === worktree.baseSha || !await isAncestor(worktree.worktreePath, worktree.baseSha, base)) {
      return false;
    }
    // The head moves with the base: recovery recreates a head that descends from it.
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    await this.store.updateWorktreeBase(worktree.id, { baseRef: worktree.baseRef ?? tip.ref, baseSha: base, headSha });
    return true;
  }

  /**
   * A new task's settings: a connection it names is its own (`system:<runtime>` the person's
   * own login, stored as none); one that names none runs each turn on its provider's active source.
   */
  private newTaskSettings(runtimeId: string, settings: AgentExecutionSettings | undefined): AgentExecutionSettings {
    const { connectionId: named, ...rest } = settings ?? {};
    const connectionId = named === undefined ? undefined : storedConnectionId(runtimeId, named);
    return { ...rest, runtimeId, ...(connectionId ? { connectionId } : {}) };
  }

  /** The runtime of work brought in from a checkout or a pull request: the request's, else the default. */
  private requireImportRuntime(input: { runtimeId?: string; agentSettings?: { runtimeId?: string } }): string {
    const runtimeId = input.runtimeId ?? input.agentSettings?.runtimeId ?? this.appSettings.defaultRuntimeId;
    this.runtimeRegistry.require(runtimeId);
    if (input.agentSettings?.runtimeId && input.agentSettings.runtimeId !== runtimeId) {
      throw new Error('Task runtime and execution settings runtime must match.');
    }
    return runtimeId;
  }

  /** The checks that failed for the pull request's current head, as last read. */
  private async failedChecks(task: Task, pullRequest: { number: number; headRefOid?: string }): Promise<GitHubCheckDetailRecord[]> {
    const ci = await this.store.findCiRollup(task.id, pullRequest.number, pullRequest.headRefOid);
    return ci?.checkDetails.filter((check) => check.status === 'failed') ?? [];
  }

  /** The pull request a task delivers through, as Task Monki last recorded it, and the platform that serves it. */
  private async pullRequestAction(task: Task): Promise<{
    worktree: WorktreeRecord;
    delivery: PullRequestDelivery;
    address: PullRequestAddress;
    latest: PullRequestSnapshotRecord & { number: number; url: string };
    noun: string;
  }> {
    const worktree = await this.requireWorktree(task);
    const delivery = await this.deliveryFor(task);
    const noun = remoteWorkNoun(delivery.provider, 'PULL_REQUEST');
    const latest = await this.store.getLatestPullRequest(task.id);
    if (!latest?.number || !latest.url) throw new UserFacingError(`The task has no ${noun}.`);
    return {
      worktree,
      delivery,
      address: { number: latest.number, url: latest.url },
      latest: latest as PullRequestSnapshotRecord & { number: number; url: string },
      noun
    };
  }

  /** The task's pull request for a step that needs it open. */
  private async openPullRequestAction(task: Task): ReturnType<TaskManagerService['pullRequestAction']> {
    const action = await this.pullRequestAction(task);
    if (action.latest.status !== 'OPEN_DRAFT' && action.latest.status !== 'OPEN_READY') throw new UserFacingError(`The ${action.noun} is not open.`);
    return action;
  }

  /**
   * Reads the pull request again after a step on it and records what the
   * platform reports; the platform may take a moment to show the step's result.
   */
  private async recordPullRequestAfterAction(
    task: Task,
    action: Awaited<ReturnType<TaskManagerService['pullRequestAction']>>,
    landed?: (sync: PullRequestSync) => boolean
  ): Promise<PullRequestSnapshotRecord> {
    const stored = await this.observePullRequest(task, action.worktree, action.delivery, action.latest.number,
      await this.deliveryTarget(task, action.worktree, action.delivery.provider), landed);
    if (task.remoteSource?.kind === 'PULL_REQUEST') {
      await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true }).catch(() => undefined);
    }
    return stored;
  }

  /** The last reading of what people said on the task's pull request. */
  private async latestPullRequestFeedback(taskId: string, number: number): Promise<PullRequestFeedback | undefined> {
    const summary = await this.store.findPullRequestFeedback(taskId, number);
    return summary ? parsePullRequestFeedback(await this.store.readArtifact(summary.artifactId), number) : undefined;
  }

  async transitionTask(input: TransitionTaskRequest): Promise<Task> {
    return this.withTaskAction(input.taskId, 'Workflow transition', async () => {
      const task = ['REVIEW', 'IN_REVIEW', 'DONE'].includes(input.toPhase)
        ? await this.requireTaskWithPostRunEvidence(input.taskId)
        : await this.requireTask(input.taskId);
      this.assertNormalTask(task, 'Workflow transition');
      // The turn's Git outcome, decided just now, may already have moved it there.
      if (input.toPhase === 'REVIEW' && task.workflowPhase === 'REVIEW') return task;
      const currentWorktree = task.currentWorktreeId ? await this.store.getWorktree(task.currentWorktreeId) : undefined;
      if (input.toPhase === 'REVIEW' && currentWorktree?.ownership === 'EXTERNAL') {
        await this.refreshEvidenceInternal({ taskId: task.id });
      }
      const snapshot = await this.store.snapshot();
      this.assertNoActiveTaskRun(snapshot, task.id, 'changing this task');
      if (input.toPhase === 'ARCHIVED') await this.stopSideChats(snapshot, task.id);
      const latestGit = snapshot.gitSnapshots
        .filter((candidate) => candidate.taskId === task.id && candidate.iterationId === task.currentIterationId)
        .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0];
      const latestPr = snapshot.pullRequests
        .filter((candidate) => candidate.taskId === task.id && candidate.iterationId === task.currentIterationId)
        .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
      const latestCi = snapshot.ciRollups
        .filter((candidate) => candidate.taskId === task.id && candidate.iterationId === task.currentIterationId)
        .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
      const latestMerge = snapshot.mergeSnapshots
        .filter((candidate) => candidate.taskId === task.id && candidate.iterationId === task.currentIterationId)
        .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
      const currentRun = task.currentRunId
        ? snapshot.runs.find((candidate) => candidate.id === task.currentRunId)
        : undefined;

      const blockedReason = transitionBlocker(task, input.toPhase, {
        hasWorktree: Boolean(task.currentWorktreeId),
        worktreeOwnership: currentWorktree?.ownership,
        currentRun,
        hasGitSnapshot: Boolean(latestGit),
        ...(latestGit ? { hasTaskChanges: latestGit.committedDiffFileCount + latestGit.workingDiffFileCount > 0 } : {}),
        gitStatus: latestGit?.status ?? task.projection.git,
        gitHeadSha: latestGit?.headSha,
        gitDirtyFingerprint: latestGit?.dirtyFingerprint,
        pullRequestStatus: latestPr?.status,
        pullRequestHeadSha: latestPr?.headRefOid,
        ciStatus: latestCi?.status ?? task.projection.ciChecks,
        ciHeadSha: latestCi?.headSha,
        ciPullRequestNumber: latestCi?.pullRequestNumber,
        mergeStatus: latestMerge?.status,
        mergeHeadSha: latestMerge?.headSha,
        mergePullRequestNumber: latestMerge?.pullRequestNumber,
        ...(task.workflowPhase === 'ARCHIVED' ? { archivedFrom: phaseArchivedFrom(snapshot.events.filter((event) => event.taskId === task.id)) } : {})
      });
      if (blockedReason) {
        await this.store.recordBlockedTransition(task, input.toPhase, blockedReason);
        throw new UserFacingError(blockedReason);
      }

      // A message that waits would open the task again by itself.
      if (input.toPhase === 'ARCHIVED') await this.chats.rest(task.id);
      const transitioned = await this.store.transitionTask(task.id, input.toPhase, GUARDED_TRANSITION_REASON);
      if (input.toPhase === 'ARCHIVED') {
        await this.stopArchivedTaskWork(task, currentWorktree);
        // Startup and shutdown sweeps retry a removal that fails here.
        await this.snapshots.remove(task.id).catch(() => undefined);
      }
      // Whoever follows the task hears that it moved, as another window does.
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: transitioned, at: new Date().toISOString() });
      return transitioned;
    });
  }

  /** Ends the turns of a task's side chats, which hold nothing of the task. */
  private async stopSideChats(snapshot: TaskSnapshot, taskId: string): Promise<void> {
    const working = snapshot.runs.filter((run) => run.taskId === taskId && isSideChatMode(run.mode) && ACTIVE_AGENT_RUN_STATUSES.has(run.status));
    await Promise.all(working.map((run) => this.cancelRun({ runId: run.id })));
  }

  /**
   * An archived task keeps its records and its worktree, and nothing of it runs: its preview stops
   * with its data kept, and its agent's sessions are released. Reopen starts each again when it is
   * next used.
   */
  private async stopArchivedTaskWork(task: Task, worktree: WorktreeRecord | undefined): Promise<void> {
    if (this.previewEnabled && worktree) await this.applications.stopForArchive(worktree);
    await this.withRuntimeOperation(() => this.agents.releaseTask(task.id));
  }

  /** Reopen undoes Archive: the task goes back to the phase it was archived from, under that phase's guard. */
  async reopenTask(input: ReopenTaskRequest): Promise<Task> {
    const task = await this.requireTask(input.taskId);
    if (task.workflowPhase !== 'ARCHIVED') throw new UserFacingError('The task is not archived.');
    const toPhase = phaseArchivedFrom((await this.store.snapshot()).events.filter((event) => event.taskId === task.id));
    if (!toPhase) throw new UserFacingError('Task Monki has no record of where this task was archived from. Create it again instead.');
    return this.transitionTask({ taskId: task.id, toPhase });
  }

  /**
   * Gives back the room that a finished task's folder takes. The task, its history, its reviews and its branch stay, and
   * the folder comes back with Restore worktree or the next message.
   */
  async removeWorktree(input: RemoveWorktreeRequest): Promise<WorktreeRecord> {
    return this.withTaskAction(input.taskId, 'Worktree removal', () =>
      this.withRuntimeOperation(async () => {
        const task = await this.requireNormalTask(input.taskId, 'Worktree removal');
        const blocker = taskDeletionBlocker(task, await this.store.snapshot());
        if (blocker) throw new UserFacingError(blocker);
        const worktree = await this.requireWorktree(task);
        if (!canRemoveWorktree(task, worktree)) throw new UserFacingError('Only the worktree of a finished task can be removed.');
        const repository = await this.requireAvailableRepository(worktree.repositoryId);
        // Nothing stops for a removal that is refused, and the record has the last commit, which it is restored from.
        const leftOut = await this.leftOutOf(worktree);
        await this.worktrees.inspectRemoval(worktree, repository.path, { ...leftOut, restorable: true });
        await this.refreshEvidenceInternal({ taskId: task.id }, { persistOnlyIfChanged: true });
        await this.stopArchivedTaskWork(task, worktree);
        await this.snapshots.remove(task.id).catch(() => undefined);
        const stored = await this.store.updateWorktree(await this.worktrees.free(await this.requireWorktree(task), repository.path, leftOut), 'WORKTREE_VERIFIED', 'PERSON');
        this.events.emit({ type: 'task.updated', taskId: task.id, payload: await this.requireTask(task.id), at: new Date().toISOString() });
        return stored;
      })
    );
  }

  /** What the person left out of the commits of this worktree, as its removal names it. */
  private async leftOutOf(worktree: WorktreeRecord): Promise<{ leftOut: readonly string[] }> {
    const latest = await this.store.getLatestGitSnapshot(worktree.taskId);
    return { leftOut: latest?.worktreeId === worktree.id ? latest.leftOut ?? [] : [] };
  }

  /** What the person is shown before a worktree goes with its task. */
  async readIgnoredFiles(input: ReadIgnoredFilesRequest): Promise<string[]> {
    const task = await this.requireTask(input.taskId);
    const { worktrees } = await this.store.snapshot();
    const found = await Promise.all(worktrees.filter((worktree) => worktree.taskId === task.id && worktree.ownership === 'MANAGED')
      .map(async (worktree) => this.worktrees.ignoredFiles(worktree, (await this.requireAvailableRepository(worktree.repositoryId)).path)));
    return [...new Set(found.flat())];
  }

  async deleteTask(input: DeleteTaskRequest): Promise<DeleteTaskResult> {
    return this.deleteTaskWith(input);
  }

  private async deleteBotTalk(taskId: string, write: DeleteTalkWrite): Promise<void> {
    await this.stopChat({ taskId });
    await this.untilChatIsQuiet(taskId);
    await this.deleteTaskWith({ taskId }, write);
  }

  /** `botWrite`: the talk of a bot goes, in one write with the bot. */
  private async deleteTaskWith(input: DeleteTaskRequest, botWrite?: DeleteTalkWrite): Promise<DeleteTaskResult> {
    return this.withTaskAction(input.taskId, 'Task deletion', () =>
      this.withRuntimeOperation(async () => {
        const task = await this.requireTask(input.taskId);
        if (task.kind === 'DESIGN') {
          const designUpdates = await this.requireDesignUpdates();
          return designUpdates.withExclusiveAccess(task.id, async () => {
            const currentTask = await this.requireTask(task.id);
            const snapshot = await this.store.snapshot();
            const blockedReason = taskDeletionBlocker(currentTask, snapshot);
            if (blockedReason) throw new UserFacingError(blockedReason);
            return this.deleteDesignTaskUnlocked(currentTask, snapshot, input.removeWorktree);
          });
        }

        const snapshot = await this.store.snapshot();
        const blockedReason = taskDeletionBlocker(task, snapshot, botWrite !== undefined);
        if (blockedReason) throw new UserFacingError(blockedReason);

        if (input.removeWorktree && snapshot.worktrees.some(
          (worktree) => worktree.taskId === task.id && worktree.ownership === 'EXTERNAL' && worktree.status !== 'REMOVED'
        )) {
          throw new UserFacingError('An external checkout cannot be removed. Delete only the Task Monki task.');
        }
        const removal = { givenUp: input.ignoredFiles ?? [] };
        const removed = input.removeWorktree ? snapshot.worktrees.filter((worktree) => worktree.taskId === task.id && worktree.ownership === 'MANAGED') : [];
        // Nothing stops for a deletion that is refused.
        for (const worktree of removed) await this.worktrees.inspectRemoval(worktree, (await this.requireAvailableRepository(worktree.repositoryId)).path, { ...await this.leftOutOf(worktree), ...removal });

        // Preview cleanup is part of deletion authority. The store keeps its
        // resource ledger intact if any process or workspace identity is ambiguous.
        if (this.previewEnabled) {
          for (const worktree of snapshot.worktrees.filter(item => item.taskId === task.id)) await this.applications.retireWorktree(worktree);
        }
        this.previewRecipeGenerator.clearTask(task.id);
        await this.agents.releaseTask(task.id);
        // Startup and shutdown sweeps retry a removal that fails here.
        await this.snapshots.remove(task.id).catch(() => undefined);
        // The code its reviews read goes with the task.
        for (const repositoryId of new Set(snapshot.worktrees.filter((worktree) => worktree.taskId === task.id).map((worktree) => worktree.repositoryId))) {
          const repository = snapshot.repositories.find((candidate) => candidate.id === repositoryId);
          if (repository) await this.reviewSnapshots.removeTask(repository.path, task.id).catch(() => undefined);
        }

        for (const worktree of removed) await this.worktrees.remove(worktree, (await this.requireAvailableRepository(worktree.repositoryId)).path, { ...await this.leftOutOf(worktree), ...removal });

        const deleteStored = () => this.store.deleteTask(task.id);
        await this.store.serializePersistenceMutation(() => (botWrite ? botWrite(deleteStored) : deleteStored()));
        await this.agentRuntimeStore.purgeTask(task.id).catch(() => undefined);
        const result: DeleteTaskResult = { taskId: task.id, removedWorktree: removed.length > 0 };
        this.events.emit({
          type: 'task.deleted',
          taskId: task.id,
          payload: result,
          at: new Date().toISOString()
        });
        return result;
      })
    );
  }

  private async deleteDesignTaskUnlocked(
    task: Task,
    snapshot: TaskSnapshot,
    removeWorktree = false
  ): Promise<DeleteTaskResult> {
    if (
      snapshot.designTurns.some(
        (turn) => turn.designId === task.id && turn.outcome === undefined
      )
    ) {
      throw new UserFacingError('Wait for the Design agent to finish first.');
    }
    const activeSourceAction = snapshot.designSourceActions.find(
      (action) =>
        (action.designId === task.id ||
          (action.kind === 'DUPLICATE' && action.targetDesignId === task.id)) &&
        !action.failureReason
    );
    if (activeSourceAction) {
      throw new UserFacingError('Wait for the current Design action to finish before deleting it.');
    }
    const unfinishedCopy = snapshot.designSourceActions.find(
      (action) =>
        action.kind === 'DUPLICATE' &&
        action.designId === task.id &&
        action.targetDesignId !== task.id
    );
    if (unfinishedCopy) {
      throw new UserFacingError('Delete the unfinished Design copy before deleting its source.');
    }
    const worktreeOwner = this.requireDesignWorktrees();
    const source = this.requireDesignSource();
    if (removeWorktree) {
      for (const worktree of snapshot.worktrees.filter((item) => item.taskId === task.id)) {
        const repository = await this.requireAvailableRepository(worktree.repositoryId);
        if (isWorkRepository(repository)) {
          await worktreeOwner.inspectRemoval(worktree, repository.path, { preserveIgnored: true });
        }
      }
    }

    await this.designPreviews.stopTask(task.id);
    for (const worktree of snapshot.worktrees.filter(item => item.taskId === task.id)) await this.applications.retireWorktree(worktree);
    this.previewRecipeGenerator.clearTask(task.id);
    await this.agents.deleteTaskProviderHistory(task);

    let removedWorktree = false;
    for (const worktree of snapshot.worktrees.filter(
      (candidate) => candidate.taskId === task.id
    )) {
      const repository = await this.requireAvailableRepository(worktree.repositoryId);
      if (repository.kind === 'DESIGN_MANAGED') {
        await worktreeOwner.removeOwnedManaged(worktree, repository);
        removedWorktree = true;
      } else if (removeWorktree) {
        await worktreeOwner.remove(worktree, repository.path, { preserveIgnored: true });
        removedWorktree = true;
      }
    }

    const designDraft = await this.designDrafts?.get(task.id).catch(() => null);
    const released = await this.store.serializePersistenceMutation(() =>
      this.store.deleteTaskAndReleaseManagedRepository(task.id)
    );
    await this.agentRuntimeStore.purgeTask(task.id).catch(() => undefined);
    await this.designDrafts?.deleteForDesign(task.id).catch(() => undefined);
    if (designDraft?.attachmentDraftId) {
      await this.store
        .discardAttachmentDraft(designDraft.attachmentDraftId)
        .catch(() => undefined);
    }
    if (released.removedManagedRepository) {
      await source.removeManagedRepository(released.removedManagedRepository);
    }
    const result: DeleteTaskResult = { taskId: task.id, removedWorktree,
      ...(!removedWorktree ? { retainedWorktrees: snapshot.worktrees.filter((item) => item.taskId === task.id).map((item) => ({ path: item.worktreePath, branchName: item.branchName })) } : {}) };
    this.events.emit({
      type: 'task.deleted',
      scope: { kind: 'DESIGN', designId: task.id },
      payload: result,
      at: new Date().toISOString()
    });
    return result;
  }

  async readArtifact(input: ReadArtifactRequest): Promise<string> {
    if (await this.agentRuntimeStore.getArtifact(input.artifactId)) {
      return this.agentRuntimeStore.readArtifact(input.artifactId);
    }
    return this.store.readArtifact(input.artifactId);
  }

  readProtocolMessage(input: ReadProtocolMessageRequest) {
    return this.agentRuntimeStore.readProtocolMessage(input.reference);
  }

  private async validateAndRecordRepository(task: Task): Promise<RepositoryPreflight> {
    const repository = await this.requireAvailableRepository(task.repositoryId);
    const preflight = await validateRepositoryPath(repository.path);
    await this.store.recordRepositoryPreflight(repository.id, preflight);
    await this.store.appendEvent(
      createDomainEvent({
        type: 'REPOSITORY_PREFLIGHT_COMPLETED',
        taskId: task.id,
        source: 'repository',
        payload: preflight
      })
    );

    requireValidRepository(preflight);
    return preflight;
  }

  private async capturePostRunEvidence(runId: string): Promise<void> {
    const run = await this.store.getRun(runId);
    if (
      !run ||
      !['IMPLEMENTATION', 'FOLLOW_UP', 'REVIEW', 'DESIGN'].includes(run.mode)
    ) {
      return;
    }
    if (isImplementationRunMode(run.mode)) await this.turnChanges.settle(run.id);
    const snapshot = await this.refreshEvidenceInternal({ taskId: run.taskId });
    await this.taskRuntime.updateRun(
      run.id,
      { afterGitSnapshotId: snapshot.id },
      `post-run-git-snapshot:${run.id}:${snapshot.id}`
    );
    if (!isImplementationRunMode(run.mode)) return;
    if (run.status === 'COMPLETED') {
      await this.reconcileImplementationOutcome(run, snapshot);
      await this.recordReviewRequestAnswer(run);
    } else if (!isTurnUnderWay(run.status)) await this.reconcileImplementationOutcome(run, snapshot);
  }

  /** A finished reply to a review request, with the items whose answer the agent left to the person. */
  private async recordReviewRequestAnswer(run: RunRecord): Promise<void> {
    const detail = await this.store.getTaskDetail(run.taskId);
    const message = detail.chatMessages.find((item) => item.runId === run.id && item.reviewRequest);
    const request = message?.reviewRequest;
    if (!message || !request?.reviewRunId) return;
    const completed = detail.runs.find((candidate) => candidate.id === run.id) ?? run;
    const reply = await runReplyText(completed, (id) => this.agentRuntimeStore.readArtifact(id));
    const { answers } = parseReviewResponse(reply, request);
    await this.store.appendEvent(
      createDomainEvent({
        type: 'REVIEW_REQUEST_ANSWERED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        source: 'provider',
        payload: {
          reviewRunId: request.reviewRunId,
          messageId: message.id,
          needsDecision: answers.filter((answer) => answer.outcome === 'NEEDS_DECISION').length,
          decisionItems: answers.filter((answer) => answer.outcome === 'NEEDS_DECISION').map((answer) => answer.item)
        }
      })
    );
  }

  /**
   * Task Monki's Git outcome of a completed implementation turn, decided once from its post-run
   * snapshot: with changes against its base the task enters Review, without any it stays where it
   * is. A provider's completion leaves the phase alone. A turn that was stopped or failed decides one
   * thing: where it left the files as the last completed turn did, that turn's work is in Review again.
   */
  private async reconcileImplementationOutcome(
    run: RunRecord,
    after: GitSnapshotRecord
  ): Promise<void> {
    const decision = (this.outcomeDecisions.get(run.id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.decideImplementationOutcome(run, after));
    this.outcomeDecisions.set(run.id, decision);
    try {
      await decision;
    } finally {
      if (this.outcomeDecisions.get(run.id) === decision) this.outcomeDecisions.delete(run.id);
    }
  }

  private async decideImplementationOutcome(
    run: RunRecord,
    after: GitSnapshotRecord
  ): Promise<void> {
    const state = await this.store.snapshot();
    const task = state.tasks.find((candidate) => candidate.id === run.taskId);
    if (!task || task.currentRunId !== run.id || isTurnUnderWay(run.status) ||
        state.events.some((event) => event.runId === run.id && event.type === 'IMPLEMENTATION_OUTCOME_READY')) {
      return;
    }
    const before = state.gitSnapshots.find((candidate) => candidate.id === run.beforeGitSnapshotId);
    if (!before) throw new Error(`Run ${run.id} is missing its pre-run Git evidence.`);
    const turnChanged = !sameFiles(before, after);
    if (turnChanged) await this.recordTurnFilesChanged(run);
    if (run.status !== 'COMPLETED') {
      const done = lastCompletedTurn(task, state.runs.filter((candidate) => candidate.taskId === task.id));
      const left = state.gitSnapshots.find((candidate) => candidate.id === done?.afterGitSnapshotId);
      if (!left || !sameFiles(left, after)) return;
    }
    // A turn that only answered moves nothing: there is still nothing to review, or it was reviewable before.
    const current = await this.requireTask(task.id);
    if (current.workflowPhase !== 'IN_PROGRESS' || (after.committedDiffFileCount === 0 && after.workingDiffFileCount === 0)) return;
    await this.store.appendEvent(
      createDomainEvent({
        type: 'IMPLEMENTATION_OUTCOME_READY',
        taskId: task.id,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        source: 'git',
        // Whether this turn changed the worktree: History names a turn by it.
        payload: { beforeGitSnapshotId: before.id, afterGitSnapshotId: after.id, turnChanged }
      })
    );
    // Every reader learns the phase the outcome set, whichever path decided it.
    const decided = await this.store.getTask(task.id);
    if (decided) this.events.emit({ type: 'task.updated', taskId: decided.id, payload: decided, at: new Date().toISOString() });
  }

  /** Work that was finished is worked on again: a turn changed its files. */
  private async recordTurnFilesChanged(run: RunRecord): Promise<void> {
    const task = await this.requireTask(run.taskId);
    if (task.currentRunId !== run.id || !['REVIEW', 'IN_REVIEW', 'DONE'].includes(task.workflowPhase)) return;
    await this.store.appendEvent(createDomainEvent({
      type: 'TURN_FILES_CHANGED', taskId: task.id, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
      agentSessionId: run.sessionId, source: 'git', payload: {}
    }));
    const moved = await this.store.getTask(task.id);
    if (moved) this.events.emit({ type: 'task.updated', taskId: moved.id, payload: moved, at: new Date().toISOString() });
  }

  private scheduleDeferredCodexRuntimeRestart(runId: string): void {
    const codex = this.codexAdapter;
    if (!codex || this.runtimeOperations.isClosing) {
      return;
    }
    void this.enqueueRuntimeLifecycle(async () => {
      const run = await this.store.getRun(runId);
      if (run?.runtimeId !== codex.descriptor.id) {
        return;
      }
      await codex.applyPendingRuntimeConfigIfIdle();
    }).catch(() => undefined);
  }

  private trackPostRunEvidence(runId: string): void {
    if (this.postRunEvidenceTasks.has(runId)) {
      return;
    }
    const capture = this.capturePostRunEvidence(runId);
    let pending!: Promise<void>;
    pending = (async () => {
      // A failed capture leaves the turn In Progress without an outcome: the task page says its
      // changes are unknown, and Move to review or the next evidence refresh decides again.
      await capture.catch((error: unknown) => {
        this.log?.(`Run ${runId}'s post-run Git evidence was not captured: ${error instanceof Error ? error.message : String(error)}`);
      });
      const run = await this.store.getRun(runId).catch(() => undefined);
      if (this.postRunEvidenceTasks.get(runId) === pending) {
        this.postRunEvidenceTasks.delete(runId);
      }
      if (run) {
        this.events.emit({
          type: 'run.state.updated',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          payload: { afterGitSnapshotId: run.afterGitSnapshotId },
          at: new Date().toISOString()
        });
      }
    })().catch(() => undefined);
    this.postRunEvidenceTasks.set(runId, pending);
    void pending.then(() => this.chatTurnEnded(runId)).catch((error: unknown) => this.log?.(`The chat of run ${runId} did not go on: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** Settles the messages of a turn that ended, and lets the chats that wait look again. */
  private async chatTurnEnded(runId: string): Promise<void> {
    const run = await this.store.getRun(runId);
    if (!run || this.runtimeOperations.isClosing) return;
    if (isSideChatMode(run.mode)) await this.settleSideChatTurn(run);
    if (run.chatId && run.mode !== 'DESIGN') await this.chats.turnEnded((await this.store.getRun(runId)) ?? run, run.chatId);
    // Its place is free, and a review that ended lets its task's chat go on.
    await this.chats.pumpAll();
    if (run.chatId === run.taskId && (run.changes?.files ?? 0) > 0) {
      await this.chatLinks.checkConflicts(run.taskId).catch((error: unknown) => this.log?.(`Conflicts of ${run.taskId} were not checked: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  private async awaitPostRunEvidence(runId: string): Promise<void> {
    await this.postRunEvidenceTasks.get(runId)?.catch(() => undefined);
  }

  private async ensurePostRunEvidence(runId: string): Promise<void> {
    await this.awaitPostRunEvidence(runId);
    const run = await this.store.getRun(runId);
    if (
      !run ||
      (!isImplementationRunMode(run.mode) && run.mode !== 'DESIGN') ||
      run.status !== 'COMPLETED'
    ) {
      return;
    }
    let completedRun = run;
    const state = await this.store.snapshot();
    const task = state.tasks.find((candidate) => candidate.id === completedRun.taskId);
    if (task?.currentRunId !== completedRun.id) {
      return;
    }
    const existingAfterId = completedRun.afterGitSnapshotId;
    let after = state.gitSnapshots.find(
      (candidate) => candidate.id === existingAfterId
    );
    if (!after) {
      await this.capturePostRunEvidence(completedRun.id);
      const capturedRun = await this.store.getRun(completedRun.id);
      if (!capturedRun) {
        throw new Error(`Run not found after post-run evidence capture: ${runId}.`);
      }
      completedRun = capturedRun;
      const refreshed = await this.store.snapshot();
      const capturedAfterId = completedRun.afterGitSnapshotId;
      after = refreshed.gitSnapshots.find(
        (candidate) => candidate.id === capturedAfterId
      );
    }
    if (!after) {
      throw new Error(`Run ${completedRun.id} is missing its post-run Git evidence.`);
    }
    if (isImplementationRunMode(completedRun.mode)) {
      await this.reconcileImplementationOutcome(completedRun, after);
    }
  }

  private async requireTaskWithPostRunEvidence(taskId: string): Promise<Task> {
    let task = await this.requireTask(taskId);
    if (task.currentRunId) {
      await this.ensurePostRunEvidence(task.currentRunId);
      task = await this.requireTask(taskId);
    }
    return task;
  }

  private async drainPostRunEvidence(): Promise<void> {
    while (this.postRunEvidenceTasks.size > 0) {
      await Promise.allSettled([...this.postRunEvidenceTasks.values()]);
    }
  }

  private async requireTask(taskId: string): Promise<Task> {
    const task = await this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }
    return task;
  }

  private async requireRepositoryPreviewTask(taskId: string, action: string): Promise<Task> {
    const task = await this.requireTask(taskId);
    if (task.kind === 'DESIGN' && task.workflowPhase === 'ARCHIVED') {
      throw new UserFacingError(`${action} is not available for an archived Design.`);
    }
    if (!isWorkRepository(await this.requireRepository(task.repositoryId))) {
      throw new Error(`${action} requires a registered repository.`);
    }
    return task;
  }

  private async requireNormalTask(taskId: string, action: string): Promise<Task> {
    const task = await this.requireTask(taskId);
    this.assertNormalTask(task, action);
    return task;
  }

  private assertNormalTask(task: Task, action: string): void {
    if (task.kind === 'DESIGN') {
      throw new UserFacingError(`${action} is not available for a Design.`);
    }
  }

  private async requireAvailableRepository(repositoryId: string): Promise<Repository> {
    const repository = await this.requireRepository(repositoryId);
    if (repository.status !== 'AVAILABLE') {
      throw new UserFacingError(`The project ${repository.name} is ${repository.status.toLowerCase()}.`);
    }
    return repository;
  }

  private async requireRepository(repositoryId: string): Promise<Repository> {
    const repository = await this.store.getRepository(repositoryId);
    if (!repository) {
      throw new Error(`Repository not found: ${repositoryId}`);
    }
    return repository;
  }

  private async requireRunForTask(runId: string, taskId: string): Promise<RunRecord> {
    const run = await this.store.getRun(runId);
    if (!run || run.taskId !== taskId) {
      throw new Error(`Run ${runId} does not belong to task ${taskId}.`);
    }
    return run;
  }

  private async requireWorktree(task: Task): Promise<WorktreeRecord> {
    const worktree = await this.store.getCurrentWorktree(task.id);
    if (!worktree) {
      throw new UserFacingError('Prepare the worktree first.');
    }
    return worktree;
  }

  private async reconcileDesignWorkspaces(): Promise<void> {
    if (!this.designUpdates) return;
    for (const design of await this.store.listDesigns()) {
      if (design.status === 'ARCHIVED') continue;
      try {
        await this.ensureDesignWorktree(design.id);
      } catch (error) {
        const detail = await this.store.getDesignDetail(design.id);
        const unsettled = detail.turns.find((turn) => turn.outcome === undefined);
        if (unsettled && !unsettled.runId) {
          await this.store.settleDesignTurn({
            designId: design.id,
            turnId: unsettled.id,
            outcome: 'NEEDS_ATTENTION',
            failureReason:
              error instanceof Error
                ? error.message
                : 'Task Monki could not restore the Design workspace.'
          });
        }
        this.emitDesignUpdate(design.id, { reason: 'workspace-recovery-failed' });
      }
    }
  }

  private async ensureDesignWorktree(designId: string, allowCreate = false): Promise<WorktreeRecord> {
    const owner = this.requireDesignWorktrees();
    const task = await this.requireTask(designId);
    if (task.kind !== 'DESIGN') throw new Error('Design workspace owner is invalid.');
    const repository = await this.requireAvailableRepository(task.repositoryId);
    if (!repository.headSha) {
      throw new Error('Managed Design repository is unavailable.');
    }
    let worktree = await this.store.getCurrentWorktree(task.id);
    if (!worktree || ['REMOVED', 'REMOVING'].includes(worktree.status)) {
      if (isWorkRepository(repository) && !task.sourceDesignRevisionId) {
        throw new UserFacingError('Recover the recorded Design workspace before continuing.');
      }
      const snapshot = await this.store.snapshot();
      const latestOwnRevision = snapshot.designRevisions
        .filter((revision) => revision.designId === task.id)
        .sort((left, right) => left.ordinal - right.ordinal)
        .at(-1);
      const duplicateBase = latestOwnRevision ?? (task.sourceDesignRevisionId
        ? snapshot.designRevisions.find(
            (revision) => revision.id === task.sourceDesignRevisionId
          )
        : undefined);
      if ((task.sourceDesignRevisionId || latestOwnRevision) && !duplicateBase) {
        throw new Error('The copied Design source revision is unavailable.');
      }
      const spec = owner.buildSpecFromBase(task, {
        baseRef: duplicateBase ? undefined : repository.branch,
        baseSha: duplicateBase?.commitSha ?? repository.headSha
      });
      ({ worktree } = await this.store.createIterationAndWorktree({
        task,
        branchName: spec.branchName,
        worktreePath: spec.worktreePath,
        baseRef: spec.baseRef,
        baseSha: spec.baseSha
      }));
    }
    try {
      const observed = await owner.verify(worktree, repository.path);
      const prepared = observed.status === 'MISSING' && (repository.kind === 'DESIGN_MANAGED' || allowCreate || worktree.status === 'CREATING')
        ? await owner.create(worktree, repository.path)
        : observed;
      const stored = await this.store.updateWorktree(prepared, 'WORKTREE_CREATED');
      if (stored.status !== 'PRESENT') {
        throw worktreeNotReady(stored);
      }
      const observedGit = await this.refreshEvidenceInternal(
        { taskId: task.id },
        { persistOnlyIfChanged: true, verifiedWorktree: stored }
      );
      if (isWorkRepository(repository) && !task.acceptedWorkspaceSnapshotId) {
        const detail = await this.store.getDesignDetail(task.id);
        if (!detail.turns.some((turn) => turn.runId) && !detail.revisions.length && observedGit.headSha === stored.baseSha && observedGit.status === 'CLEAN') {
          await this.store.acceptDesignWorkspaceSnapshot(task.id, observedGit.id);
        }
      }
      this.events.emit({
        type: 'worktree.updated',
        scope: { kind: 'DESIGN', designId: task.id },
        iterationId: stored.iterationId,
        worktreeId: stored.id,
        payload: stored,
        at: new Date().toISOString()
      });
      return stored;
    } catch (error) {
      await this.store.updateWorktree(
        {
          ...worktree,
          status: 'ERROR',
          error: error instanceof Error ? error.message : String(error),
          updatedAt: new Date().toISOString()
        },
        'WORKTREE_FAILED'
      );
      throw error;
    }
  }

  private async requireDesignPreviewContext(
    designId: string
  ): Promise<DesignPreviewContext> {
    const task = await this.requireTask(designId);
    if (task.kind !== 'DESIGN') throw new Error('Design not found.');
    const worktree = await this.ensureDesignWorktree(designId);
    const iteration = await this.store.getCurrentIteration(designId);
    if (!iteration || iteration.id !== worktree.iterationId) {
      throw new Error('Design worktree does not match its current iteration.');
    }
    return { task: await this.requireTask(designId), iteration, worktree };
  }

  private async refreshDesignGitEvidence(
    designId: string
  ): Promise<GitSnapshotRecord> {
    const context = await this.requireDesignPreviewContext(designId);
    return this.refreshEvidenceInternal(
      { taskId: designId },
      { verifiedWorktree: context.worktree }
    );
  }

  private requireDesignWorktrees(): WorktreeService {
    if (!this.designWorktrees) {
      throw new Error('Design workspaces are not configured in this Task Monki host.');
    }
    return this.designWorktrees;
  }

  private requireDesignSource(): DesignSourceService {
    if (!this.designSource) {
      throw new Error('Managed Design repositories are not configured in this Task Monki host.');
    }
    return this.designSource;
  }

  private requireDesignDrafts(): DesignDraftStore {
    if (!this.designDrafts) {
      throw new Error('Design drafts are not configured in this Task Monki host.');
    }
    return this.designDrafts;
  }

  private async resolveDesignDraftAttachments(
    draft: DesignDraftRecord
  ): Promise<DesignDraftRecord> {
    if (!draft.attachmentDraftId) {
      return { ...draft, attachmentDraft: undefined };
    }
    try {
      return {
        ...draft,
        attachmentDraft: await this.store.listAttachmentDraft(draft.attachmentDraftId)
      };
    } catch (error) {
      if (
        error instanceof AttachmentStoreError &&
        error.code === 'ATTACHMENT_DRAFT_NOT_FOUND'
      ) {
        return {
          ...draft,
          attachmentDraftId: undefined,
          attachmentDraft: undefined
        };
      }
      throw error;
    }
  }

  /**
   * The references that a draft can still name. One that was removed since it was chosen is left out:
   * the draft belongs to the page that writes it, so nothing else changes it or its revision.
   */
  private async designDraftSelection(
    designId: string,
    referenceIds: readonly string[]
  ): Promise<string[]> {
    if (
      !Array.isArray(referenceIds) ||
      new Set(referenceIds).size !== referenceIds.length
    ) {
      throw new Error('Design draft reference selection is invalid.');
    }
    const detail = await this.store.getDesignDetail(designId);
    const states = new Map(detail.references.map((reference) => [reference.id, reference.state]));
    if (referenceIds.some((referenceId) => !states.has(referenceId))) {
      throw new Error('A selected Design draft reference does not belong to this Design.');
    }
    return referenceIds.filter((referenceId) => states.get(referenceId) === 'ACTIVE');
  }

  private async validateDesignAttachmentDraft(
    task: Task,
    attachmentDraftId: string
  ): Promise<AttachmentDraftSnapshot> {
    const [draft, existing] = await Promise.all([
      this.store.listAttachmentDraft(attachmentDraftId),
      this.store.getTaskAttachments(task.id)
    ]);
    if (existing.length + draft.attachments.length > ATTACHMENT_MAX_COUNT) {
      throw new AttachmentStoreError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        `A Design can have at most ${ATTACHMENT_MAX_COUNT} references.`,
        413
      );
    }
    const totalBytes = [...existing, ...draft.attachments].reduce(
      (total, attachment) => total + attachment.byteCount,
      0
    );
    if (totalBytes > ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new AttachmentStoreError(
        'ATTACHMENT_TOTAL_TOO_LARGE',
        'Design references exceed the total size limit.',
        413
      );
    }
    await this.assertDesignTaskSupported(task, draft.attachments);
    return draft;
  }

  private async reconcileDesignDrafts(drafts: readonly DesignDraftRecord[]): Promise<void> {
    const snapshot = await this.store.snapshot();
    const designIds = new Set(
      snapshot.tasks.filter((task) => task.kind === 'DESIGN').map((task) => task.id)
    );
    const adoptedAttachmentDrafts = new Set(
      snapshot.designTurns.flatMap((turn) =>
        turn.attachmentDraftId
          ? [`${turn.designId}\u0000${turn.attachmentDraftId}`]
          : []
      )
    );
    for (const draft of drafts) {
      if (!designIds.has(draft.designId)) {
        await this.requireDesignDrafts().deleteForDesign(draft.designId);
        if (draft.attachmentDraftId) {
          await this.store
            .discardAttachmentDraft(draft.attachmentDraftId)
            .catch(() => undefined);
        }
        continue;
      }
      if (!draft.attachmentDraftId) continue;
      if (
        adoptedAttachmentDrafts.has(
          `${draft.designId}\u0000${draft.attachmentDraftId}`
        )
      ) {
        // The task snapshot is authoritative once the turn owns this staging id.
        // A crash can occur before the renderer clears its saved composer draft.
        await this.requireDesignDrafts().deleteForDesign(draft.designId);
        await this.store.discardAttachmentDraft(draft.attachmentDraftId);
        continue;
      }
      try {
        await this.store.listAttachmentDraft(draft.attachmentDraftId);
      } catch (error) {
        if (
          !(error instanceof AttachmentStoreError) ||
          error.code !== 'ATTACHMENT_DRAFT_NOT_FOUND'
        ) {
          throw error;
        }
        await this.requireDesignDrafts().save({
          designId: draft.designId,
          expectedRevision: draft.recordRevision,
          body: draft.body,
          referenceIds: draft.referenceIds
        });
      }
    }
  }

  private async requireDesignTask(designId: string, action: string): Promise<Task> {
    const task = await this.requireTask(designId);
    if (task.kind !== 'DESIGN') throw new Error(`${action} requires a Design.`);
    return task;
  }

  private async requireDesignUpdates(): Promise<DesignUpdateCoordinator> {
    this.assertPreviewEnabled();
    this.assertAgentProviderAvailable();
    if (!this.designUpdates) {
      throw new UserFacingError('Designs are not available here.');
    }
    return this.designUpdates;
  }

  private async assertDesignTaskSupported(
    task: Task,
    attachments: readonly Pick<
      AgentAttachmentSelection,
      'kind' | 'mediaType' | 'byteCount' | 'sha256'
    >[]
  ): Promise<void> {
    const adapter = this.runtimeRegistry.require(task.runtimeId);
    this.assertRuntimeEnabled(task.runtimeId);
    await this.assertRuntimeAllowedInCurrentSurface(adapter);
    await prepareDesignCreationExecution(
      adapter,
      this.designExecutionSettings(task.runtimeId, task.agentSettings),
      attachments,
      this.allowCandidateDesignModels
    );
  }

  /** A Design's execution settings under its agent's options. */
  private designExecutionSettings(runtimeId: AgentRuntimeId, settings: AgentExecutionSettings): AgentExecutionSettings {
    const adapter = this.runtimeRegistry.require(runtimeId);
    return adapter.executionSettings?.(this.runtimeOptionsOf(adapter.descriptor), settings) ?? settings;
  }

  private emitDesignUpdate(designId: string, payload: unknown): void {
    this.events.emit({
      type: 'design.updated',
      scope: { kind: 'DESIGN', designId },
      payload,
      at: new Date().toISOString()
    });
  }

  private withDesignCreation<T>(
    creationToken: string,
    action: () => Promise<T>
  ): Promise<T> {
    const previous = this.designCreationLocks.get(creationToken) ?? Promise.resolve();
    const work = previous.catch(() => undefined).then(action);
    this.designCreationLocks.set(creationToken, work);
    return work.finally(() => {
      if (this.designCreationLocks.get(creationToken) === work) {
        this.designCreationLocks.delete(creationToken);
      }
    });
  }

  private async requirePreviewContext(taskId: string) {
    const task = await this.requireTask(taskId);
    if (task.kind === 'DESIGN') return this.requireDesignPreviewContext(taskId);
    const worktree = await this.requireWorktree(task);
    const repository = await this.requireAvailableRepository(worktree.repositoryId);
    const verified = await this.worktrees.verify(worktree, repository.path);
    const storedWorktree = await this.store.updateWorktree(verified, 'WORKTREE_VERIFIED');
    if (storedWorktree.status !== 'PRESENT') {
      throw worktreeNotReady(storedWorktree);
    }
    const iteration = await this.store.getCurrentIteration(task.id);
    if (!iteration || iteration.id !== storedWorktree.iterationId) {
      throw new Error('Preview worktree does not match the current task iteration.');
    }
    return { task, iteration, worktree: storedWorktree };
  }

  private emitGitHubUpdate(taskId: string, worktree: WorktreeRecord, payload: unknown): void {
    this.events.emit({
      type: 'github.updated',
      taskId,
      iterationId: worktree.iterationId,
      worktreeId: worktree.id,
      payload,
      at: new Date().toISOString()
    });
  }

  private emitRepositoryUpdate(repository: Repository): void {
    this.events.emit({
      type: 'repository.updated',
      scope: { kind: 'APP' },
      payload: repository,
      at: new Date().toISOString()
    });
  }

  private emitBoardUpdate(
    type: 'board.updated' | 'board.deleted',
    payload: unknown
  ): void {
    this.events.emit({
      type,
      scope: { kind: 'APP' },
      payload,
      at: new Date().toISOString()
    });
  }

  /** `committed`: the person decided on what was not committed, so nothing they have not seen goes in with a push. */
  private async ensureCommittedPublishableGit(task: Task, committed = false): Promise<GitSnapshotRecord> {
    let latestGit = await this.refreshEvidenceInternal({ taskId: task.id });
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership === 'EXTERNAL') {
      if (latestGit.operationInProgress || latestGit.stagedCount || latestGit.unstagedCount || latestGit.untrackedCount || latestGit.conflictedCount) {
        throw new UserFacingError('Commit your changes in your editor or in Git first.');
      }
      return latestGit;
    }
    const merge = latestGit.operationInProgress === 'merge';
    if (merge || latestGit.status === 'DIRTY') {
      // A merge with files left to resolve says which, before anything else.
      if (merge) await assertMergeResolved(worktree);
      else if (committed) throw new HostError('CONFLICT', FILES_CHANGED);
      this.assertNoActiveTaskRun(await this.store.snapshot(), task.id, 'creating a delivery commit');
      latestGit = await this.commitWorktree(task, worktree);
    }
    return await this.adoptMergedBase(task) ? this.refreshEvidenceInternal({ taskId: task.id }) : latestGit;
  }

  private async withTaskAction<T>(
    taskId: string,
    label: string,
    action: () => Promise<T>
  ): Promise<T> {
    this.assertAcceptingWork();
    const observation = this.taskActionLocks.get(taskId);
    if (observation && ['Git observation', 'Preview agent completion', START_LABEL, TASK_WARM, BOT_REVIEW, DRAFT_SAVE, DRAFT_DELETE].includes(observation.label) && label !== observation.label) {
      // Background work must finish before the next user action, which revalidates its inputs
      // against its result: evidence checks, the start of a turn whose message the host holds or of
      // a review that a bot asks for, and the unsent words that a page keeps.
      await observation.work.catch(() => undefined);
      this.assertAcceptingWork();
    }
    const current = this.taskActionLocks.get(taskId);
    if (current) {
      throw new UserFacingError(`${current.label} is already running for this task.`);
    }
    const entry: TaskActionWork = { label, work: Promise.resolve() };
    const work = Promise.resolve().then(action);
    entry.work = work;
    this.taskActionLocks.set(taskId, entry);
    try {
      return await work;
    } finally {
      if (this.taskActionLocks.get(taskId) === entry) {
        this.taskActionLocks.delete(taskId);
      }
    }
  }

  /** A task action that waits for the task's current action instead of refusing. */
  private async withQueuedTaskAction<T>(
    taskId: string,
    label: string,
    action: () => Promise<T>
  ): Promise<T> {
    while (this.taskActionLocks.has(taskId)) {
      await this.taskActionLocks.get(taskId)!.work.catch(() => undefined);
    }
    return this.withTaskAction(taskId, label, action);
  }

  private withRuntimeOperation<T>(action: () => Promise<T>): Promise<T> {
    this.assertAcceptingWork();
    return this.runtimeOperations.runOperation(action);
  }

  private withRuntimeLifecycleChange<T>(action: () => Promise<T>): Promise<T> {
    return this.runtimeOperations.runLifecycleChange(action);
  }

  private enqueueRuntimeLifecycle<T>(action: () => Promise<T>): Promise<T> {
    return this.runtimeOperations.enqueueLifecycleChange(action);
  }

  private withControlAction<T>(action: () => Promise<T>): Promise<T> {
    this.assertAcceptingWork();
    const work = Promise.resolve().then(action);
    this.activeControlActions.add(work);
    void work.then(
      () => this.activeControlActions.delete(work),
      () => this.activeControlActions.delete(work)
    );
    return work;
  }

  private assertInitializing(): void {
    if (this.lifecycleState !== 'INITIALIZING') {
      throw new UserFacingError('Task Monki is closing.');
    }
  }

  private assertAcceptingWork(): void {
    if (
      this.lifecycleState === 'SHUTTING_DOWN' ||
      this.lifecycleState === 'STOPPED'
    ) {
      throw new UserFacingError('Task Monki is closing.');
    }
  }

  private assertAgentProviderAvailable(): void {
    if (this.agentProviderStartupDisabledReason) {
      throw new UserFacingError(this.agentProviderStartupDisabledReason);
    }
  }

  private assertPreviewEnabled(): void {
    if (!this.previewEnabled) {
      throw new UserFacingError('Previews are not available here.');
    }
  }

  private async withAttachmentDraft<T>(
    draftId: string,
    action: () => Promise<T>
  ): Promise<T> {
    if (this.activeAttachmentDrafts.has(draftId)) {
      throw new AttachmentStoreError(
        'ATTACHMENT_CONFLICT',
        'Files are still being added. Try again in a moment.',
        409
      );
    }
    this.activeAttachmentDrafts.add(draftId);
    try {
      return await action();
    } finally {
      this.activeAttachmentDrafts.delete(draftId);
    }
  }

  private assertNoActiveTaskRun(
    snapshot: TaskSnapshot,
    taskId: string,
    action: string,
    options: { exceptRunId?: string } = {}
  ): void {
    // A side chat reads a copy of the worktree, so it leaves the files to other work.
    const activeRun = snapshot.runs.find(
      (run) =>
        run.taskId === taskId &&
        run.id !== options.exceptRunId &&
        ACTIVE_AGENT_RUN_STATUSES.has(run.status) &&
        !isSideChatMode(run.mode)
    );
    if (!activeRun) {
      return;
    }
    if (activeRun.mode === 'REVIEW') {
      throw new UserFacingError(`Wait for the agent review to finish before ${action}.`);
    }
    throw new UserFacingError(`Stop or let the active agent run finish before ${action}.`);
  }
}

/**
 * How a new pull request names the issue its task was opened from. A closing
 * keyword closes the issue when the pull request merges into the default
 * branch; the platform decides that, not the agent finishing.
 */
function issueReferenceLine(task: Task, closeIssue: boolean): string | undefined {
  const source = task.remoteSource;
  if (source?.kind !== 'ISSUE') return undefined;
  return `${closeIssue ? 'Closes' : 'Related to'} ${formatRemoteWorkNumber(source.provider, 'ISSUE', source.number)}`;
}

/**
 * What a reply answers when it cannot sit in a thread of its own: the
 * discussion's author and its first line as the reply dialog showed it, never
 * markup the platform would render.
 */
function quotedDiscussion(discussion: PullRequestDiscussion): string {
  return `> @${discussion.comments[0]?.author ?? 'someone'}: ${discussionSummary(discussion)}`;
}

function executableForRuntime(result: ExternalToolProbeResult): string {
  return result.resolvedPath ?? result.executable;
}

async function prepareTaskCreationSettings(
  adapter: AgentRuntimeAdapter,
  requestedSettings: AgentExecutionSettings,
  attachments: readonly Pick<
    AgentAttachmentSelection,
    'kind' | 'mediaType' | 'byteCount' | 'sha256'
  >[],
  browserDevBoundary: boolean
): Promise<AgentExecutionSettings> {
  const { settings } = await prepareAgentExecutionSettings(
    adapter,
    requestedSettings,
    attachments,
    'DEFAULT',
    browserDevBoundary
  );
  // The task keeps the connection its person chose, as a session names it.
  const connectionId = storedConnectionId(adapter.descriptor.id, settings.connectionId);
  const { connectionId: _named, ...unconnected } = settings;
  if (attachments.length === 0) {
    // Task capture is local and must remain available while a runtime is
    // offline. Model/catalog resolution is definitive at turn start.
    return { ...unconnected, ...(connectionId ? { connectionId } : {}) };
  }
  const resolved = await adapter.resolveExecution({ settings, attachments });
  assertResolvedExecutionRuntime(adapter, resolved);
  return { ...resolved.settings, ...(connectionId ? { connectionId } : {}) };
}

async function prepareDesignCreationExecution(
  adapter: AgentRuntimeAdapter,
  requestedSettings: AgentExecutionSettings,
  attachments: readonly Pick<
    AgentAttachmentSelection,
    'kind' | 'mediaType' | 'byteCount' | 'sha256'
  >[],
  allowCandidateDesignModel = false
) {
  const { capabilities, settings } = await prepareAgentExecutionSettings(
    adapter,
    requestedSettings,
    attachments,
    'AUTONOMOUS_WRITE'
  );
  const runtimeSupport = projectAgentExecutionSupport(capabilities, 'DESIGN');
  if (!runtimeSupport.supported) throw new UserFacingError(runtimeSupport.reason);
  const resolved = await adapter.resolveExecution({ settings, attachments });
  assertResolvedExecutionRuntime(adapter, resolved);
  if (resolved.settings.networkAccess !== settings.networkAccess) {
    throw new Error(
      `${adapter.descriptor.displayName} did not apply the selected Design network access.`
    );
  }
  const requestedModel = requestedSettings.model?.trim();
  if (requestedModel && resolved.model.model !== requestedModel) {
    throw new Error(
      `${adapter.descriptor.displayName} did not resolve the selected Design model.`
    );
  }
  const requestedModelProvider = requestedSettings.modelProvider?.trim();
  if (
    requestedModelProvider &&
    resolved.model.modelProvider !== requestedModelProvider
  ) {
    throw new Error(
      `${adapter.descriptor.displayName} did not resolve the selected Design model provider.`
    );
  }
  const modelSupport = projectAgentExecutionSupport(capabilities, 'DESIGN', {
    model: resolved.model,
    allowCandidateDesignModel
  });
  if (!modelSupport.supported) throw new UserFacingError(modelSupport.reason);
  return resolved;
}

async function prepareAgentExecutionSettings(
  adapter: AgentRuntimeAdapter,
  requestedSettings: AgentExecutionSettings,
  attachments: readonly Pick<
    AgentAttachmentSelection,
    'kind' | 'mediaType' | 'byteCount' | 'sha256'
  >[],
  presetKind: 'DEFAULT' | 'AUTONOMOUS_WRITE' = 'DEFAULT',
  /** The browser development server defaults to a preset it permits, as its catalog shows. */
  browserDevBoundary = false
): Promise<{
  capabilities: Awaited<ReturnType<AgentRuntimeAdapter['capabilities']>>;
  settings: AgentExecutionSettings;
}> {
  if (
    requestedSettings.runtimeId !== undefined &&
    requestedSettings.runtimeId !== adapter.descriptor.id
  ) {
    throw new Error('Agent runtime and execution settings runtime must match.');
  }
  const capabilities = await adapter.capabilities();
  const policy = browserDevBoundary
    ? browserDevExecutionPolicy(capabilities.executionPolicy)
    : capabilities.executionPolicy;
  const preset =
    presetKind === 'AUTONOMOUS_WRITE'
      ? policy.presets.find(
          (candidate) =>
            candidate.repositoryMutation === 'ALLOW' &&
            candidate.approvalPolicy.toLocaleLowerCase() === 'never'
        )
      : policy.presets.find(
          (candidate) => candidate.id === policy.defaultPresetId
        );
  if (!preset) {
    throw new Error(
      presetKind === 'AUTONOMOUS_WRITE'
        ? `${adapter.descriptor.displayName} does not expose an approval-free write policy required by Design Mode.`
        : `${adapter.descriptor.displayName} does not expose a valid default execution policy.`
    );
  }
  if (
    attachments.length > 0 &&
    capabilities.attachmentDelivery.maturity === 'unsupported'
  ) {
    throw new UserFacingError(
      `${adapter.descriptor.displayName} does not support managed task attachments.`
    );
  }
  const explicitSettings = Object.fromEntries(
    Object.entries(requestedSettings).filter(([, value]) => value !== undefined)
  ) as AgentExecutionSettings;
  const presetSettings = executionPresetSettings(preset);
  if (presetKind === 'AUTONOMOUS_WRITE') {
    const networkPolicy = designNetworkAccessPolicy(capabilities);
    const requestedNetwork = requestedSettings.networkAccess;
    if (
      requestedNetwork !== undefined &&
      (typeof requestedNetwork !== 'boolean' ||
        (networkPolicy !== 'OPTIONAL' &&
          requestedNetwork !== (networkPolicy === 'REQUIRED')))
    ) {
      throw new Error(
        `${adapter.descriptor.displayName} does not support the selected Design network access.`
      );
    }
    presetSettings.networkAccess = requestedNetwork ?? (networkPolicy === 'REQUIRED');
  }
  const settings: AgentExecutionSettings = {
    ...(presetKind === 'AUTONOMOUS_WRITE'
      ? { ...explicitSettings, ...presetSettings }
      : { ...presetSettings, ...explicitSettings }),
    runtimeId: adapter.descriptor.id
  };
  return { capabilities, settings };
}

function assertResolvedExecutionRuntime(
  adapter: AgentRuntimeAdapter,
  resolved: Awaited<ReturnType<AgentRuntimeAdapter['resolveExecution']>>
): void {
  if (
    resolved.settings.runtimeId !== adapter.descriptor.id ||
    resolved.model.runtimeId !== adapter.descriptor.id
  ) {
    throw new Error(
      `${adapter.descriptor.displayName} returned execution settings for another runtime.`
    );
  }
}

function latestForIteration<T extends { iterationId: string }>(
  rows: T[],
  iterationId: string | undefined,
  dateKey: keyof T
): T | undefined {
  return rows
    .filter((row) => row.iterationId === iterationId)
    .sort((a, b) => String(b[dateKey]).localeCompare(String(a[dateKey])))[0];
}

function sameWorktreeObservation(
  stored: WorktreeRecord,
  observed: WorktreeRecord
): boolean {
  return (
    stored.status === observed.status &&
    stored.headSha === observed.headSha &&
    stored.error === observed.error
  );
}

const FILES_CHANGED = 'The files changed. Look at them again.';

/** The message Git wrote for the merge under way, without its comment lines that name the conflicts. */
async function mergeMessage(folder: string): Promise<string> {
  const file = path.resolve(folder, (await git(folder, ['rev-parse', '--git-path', 'MERGE_MSG'])).trim());
  return (await git(folder, ['stripspace', '--strip-comments'], { stdin: await readFile(file, 'utf8').catch(() => 'Merge') })).trim();
}

/**
 * A merge Git stopped on is finished once every file it left conflicted is text that holds no conflict
 * marker; a file that needs a version chosen is the person's to resolve.
 */
async function assertMergeResolved(worktree: WorktreeRecord): Promise<void> {
  const conflicts = await unmergedFiles(worktree.worktreePath);
  const choices = conflicts.filter((file) => !file.lines).map((file) => file.path);
  if (choices.length > 0) throw new UserFacingError(`Resolve ${fileList(choices)} in your editor or Git client before pushing.`);
  const marked: string[] = [];
  for (const file of conflicts) {
    if (await holdsConflictMarker(path.join(worktree.worktreePath, file.path))) marked.push(file.path);
  }
  if (marked.length > 0) throw new UserFacingError(`Resolve the conflicts in ${fileList(marked)} before pushing.`);
}

function sameGitObservation(
  stored: GitSnapshotRecord,
  observed: Omit<
    GitSnapshotRecord,
    'id' | 'capturedAt' | 'diffArtifactId'
  >
): boolean {
  const {
    id: _id,
    capturedAt: _capturedAt,
    diffArtifactId: _diffArtifactId,
    treeSha: _treeSha,
    wholeTreeSha: _wholeTreeSha,
    changeId: _changeId,
    ...storedObservation
  } = stored;
  const normalizedObserved = Object.fromEntries(
    Object.entries(observed).filter(([, value]) => value !== undefined)
  );
  return isDeepStrictEqual(storedObservation, normalizedObserved);
}

/**
 * A push URL as records keep it: an https URL loses the user and password it
 * can carry, a token among them. Other URLs name a login, not a secret.
 */
function recordedPushUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^/?#]*@/iu, '$1');
}

/** A publication that failed or is not clear: one sentence, with Git's words behind it. A refusal of the loan's token stays one. */
function publicationFailed({ error }: BranchPublicationRecord, refused?: GitHostTokenRefusedError): Error {
  const problem = pushProblem(error ?? 'The push failed.');
  const failed = new UserFacingError(pushFailure(problem), { detail: problem.output });
  return refused ? new GitHostTokenRefusedError(failed) : failed;
}

/** A publication as records keep it and the person reads it: without credentials. */
function recordablePublication<T extends { remoteUrl?: string; error?: string }>(publication: T): T {
  return {
    ...publication,
    ...(publication.remoteUrl ? { remoteUrl: recordedPushUrl(publication.remoteUrl) } : {}),
    ...(publication.error ? { error: redactCredentialText(publication.error) } : {})
  };
}

/**
 * Where a recorded push went, with the credentials its remote is configured
 * with, so an interrupted push is checked where it was sent: records keep the
 * URL without them.
 */
async function recordedPushTarget(worktree: WorktreeRecord, publication: BranchPublicationRecord | undefined): Promise<string | undefined> {
  const recorded = publication?.remoteUrl;
  if (!recorded) return undefined;
  const configured = await singlePushRepository(worktree.worktreePath, publication.remoteName).catch(() => undefined);
  return configured && recordedPushUrl(configured.url) === recorded ? configured.url : recorded;
}

function sameBranchPublicationObservation(
  stored: BranchPublicationRecord,
  observed: Omit<
    BranchPublicationRecord,
    'id' | 'requestedAt' | 'updatedAt'
  >
): boolean {
  const {
    id: _id,
    requestedAt: _requestedAt,
    updatedAt: _updatedAt,
    ...storedObservation
  } = stored;
  const normalizedObserved = Object.fromEntries(
    Object.entries(observed).filter(([, value]) => value !== undefined)
  );
  return isDeepStrictEqual(storedObservation, normalizedObserved);
}

/** Where Task Monki's own last push left a branch on its remote. */
function lastPushedHead(publications: readonly BranchPublicationRecord[], taskId: string, branchName: string): string | undefined {
  return publications
    .filter((record) => record.taskId === taskId && record.branchName === branchName && record.status === 'PUSHED')
    .reduce<BranchPublicationRecord | undefined>((latest, record) => !latest || record.updatedAt > latest.updatedAt ? record : latest, undefined)?.headSha;
}

function originalBranchPublishFailure(
  publication: BranchPublicationRecord | undefined
): string | undefined {
  if (!publication?.error) return undefined;
  if (publication.status === 'PUSHING') return publication.error;
  if (publication.status !== 'AMBIGUOUS') return undefined;
  const marker = ' Original push error: ';
  const markerIndex = publication.error.indexOf(marker);
  return markerIndex >= 0
    ? publication.error.slice(markerIndex + marker.length)
    : undefined;
}

function latestEventForIteration(
  snapshot: TaskSnapshot,
  taskId: string,
  iterationId: string,
  type: TaskSnapshot['events'][number]['type']
): TaskSnapshot['events'][number] | undefined {
  return snapshot.events
    .filter(
      (event) =>
        event.taskId === taskId &&
        event.iterationId === iterationId &&
        event.type === type
    )
    .sort((left, right) =>
      right.receivedAt.localeCompare(left.receivedAt)
    )[0];
}

/** A managed worktree has the task's own branch out: Task Monki writes and publishes only that one. */
async function assertTaskBranchCheckedOut(worktree: WorktreeRecord): Promise<void> {
  const head = await git(worktree.worktreePath, ['symbolic-ref', '--quiet', 'HEAD']).then((value) => value.trim(), () => undefined);
  if (head !== `refs/heads/${worktree.branchName}`) {
    throw new UserFacingError(`The worktree is not on the task's branch ${worktree.branchName}. Check it out again before committing.`);
  }
}

/** Git writes in a task's worktree. An opened pull request's hooks are its author's code: they do not run. */
function taskGitOptions(task: Task, identity: Record<string, string> = {}): number | GitExecutionOptions {
  if (task.remoteSource?.kind === 'PULL_REQUEST') return { timeout: 120_000, env: { ...UNTRUSTED_CHECKOUT_GIT_ENV, ...identity } };
  return Object.keys(identity).length ? { timeout: 120_000, env: identity } : 120_000;
}

/**
 * The base branch's tip a branch update of this worktree recorded: the base it
 * merged, or the tip read beside the pull request's head it merged.
 */
function updateBaseTip(event: DomainEvent | undefined, worktreeId: string): { sha: string; ref: string } | undefined {
  if (event?.worktreeId !== worktreeId) return undefined;
  const payload = event.payload as { from?: unknown; ref?: unknown; sha?: unknown; baseRef?: unknown; baseSha?: unknown } | undefined;
  const [ref, sha] = payload?.from === 'BASE' ? [payload.ref, payload.sha] : [payload?.baseRef, payload?.baseSha];
  return typeof sha === 'string' && isGitObjectId(sha) && typeof ref === 'string' ? { sha, ref } : undefined;
}

/** A repository's owner and name on GitHub, as the person writes them. */
function gitHubName(given: unknown): [owner: string, name: string] {
  const [, owner, name] = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)([A-Za-z0-9._-]{1,100})$/u.exec(String(given)) ?? [];
  if (!owner || !name) throw new UserFacingError('Write it as owner/name.');
  return [owner, name];
}

/** A branch's commit on the remote, as the remote reports it now. */
async function remoteBranchTip(repositoryPath: string, remote: RemoteRepositoryOption, branch: string): Promise<string | undefined> {
  const url = await remoteFetchUrl(repositoryPath, remote);
  const sha = (await git(repositoryPath, ['ls-remote', '--', url, `refs/heads/${branch}`], { timeout: 60_000, env: { GIT_TERMINAL_PROMPT: '0' } }))
    .split(/\s+/u)[0];
  return isGitObjectId(sha) ? sha : undefined;
}

/** Brings the branches of the folder's Git host as it knows them (`refs/remotes`) up to date. None of the folder's own moves. */
async function fetchHostBranches(repositoryPath: string): Promise<void> {
  const remote = folderRemote(await listCheckoutRemoteRepositories(repositoryPath));
  if (remote) await fetchRemoteObjects(repositoryPath, remote, [`+refs/heads/*:refs/remotes/${remote.remoteName}/*`]);
}

/** Gives each base that is behind its branch on the Git host, as last fetched, the commit there. One with commits of its own stays. */
async function takeHostTips(repositoryPath: string, bases: WorktreeBaseOption[]): Promise<void> {
  const remote = folderRemote(await listCheckoutRemoteRepositories(repositoryPath));
  if (!remote) return;
  const prefix = `refs/remotes/${remote.remoteName}/`;
  const tips = new Map((await git(repositoryPath, ['for-each-ref', '--format=%(refname) %(objectname)', prefix])).split('\n')
    .map((line) => [`refs/heads/${line.split(' ')[0]!.slice(prefix.length)}`, line.split(' ')[1]!]));
  for (const base of bases) {
    const tip = base.refName && tips.get(base.refName);
    if (tip && tip !== base.sha && await isAncestor(repositoryPath, base.sha, tip)) base.sha = tip;
  }
}

/** A branch's commit as this computer last saw it on its Git host, or else its own. */
async function knownTip(repositoryPath: string, branch: string): Promise<string> {
  const remote = folderRemote(await listCheckoutRemoteRepositories(repositoryPath));
  const refs = [...(remote ? [`refs/remotes/${remote.remoteName}/${branch}`] : []), `refs/heads/${branch}`];
  const tips = new Map((await git(repositoryPath, ['for-each-ref', '--format=%(refname) %(objectname)', ...refs])).split('\n').filter(Boolean).map((line) => line.split(' ') as [string, string]));
  const tip = refs.map((ref) => tips.get(ref)).find(Boolean);
  if (!tip) throw new UserFacingError(`The branch ${branch} has no commit here.`);
  return tip;
}

/** A branch's commit on the remote, fetched as objects only when the checkout lacks it. */
async function fetchedBranchTip(repositoryPath: string, remote: RemoteRepositoryOption, branch: string): Promise<string | undefined> {
  const sha = await remoteBranchTip(repositoryPath, remote, branch);
  if (!sha) return undefined;
  if (!await hasCommit(repositoryPath, sha)) await fetchRemoteObjects(repositoryPath, remote, [`refs/heads/${branch}`]);
  return await hasCommit(repositoryPath, sha) ? sha : undefined;
}

/**
 * The files Git lists as unmerged in a worktree, each marked by whether Git
 * merged it line by line: a text file both sides changed, where it writes
 * conflict markers. A deletion on one side, a binary, a link or a submodule
 * leaves a version to choose instead.
 */
async function unmergedFiles(worktreePath: string): Promise<Array<{ path: string; lines: boolean }>> {
  // Each entry reads `<mode> <object> <stage>\t<path>`; stage 2 is this branch's side, stage 3 the merged one's.
  const sides = new Map<string, Map<string, string>>();
  for (const entry of (await git(worktreePath, ['ls-files', '-u', '-z'])).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, , stage] = entry.slice(0, tab).split(' ');
    const file = entry.slice(tab + 1);
    sides.set(file, (sides.get(file) ?? new Map<string, string>()).set(stage ?? '', mode ?? ''));
  }
  const regular = (mode: string | undefined) => mode === '100644' || mode === '100755';
  return Promise.all([...sides].map(async ([file, modes]) => ({
    path: file,
    lines: regular(modes.get('2')) && regular(modes.get('3')) && await isTextFile(path.join(worktreePath, file))
  })));
}

/** Whether a file is text as Git judges it: a regular file with no NUL byte in its first 8,000 bytes. */
async function isTextFile(filePath: string): Promise<boolean> {
  if (!(await lstat(filePath).catch(() => undefined))?.isFile()) return false;
  const file = await openFile(filePath, 'r');
  try {
    const buffer = Buffer.alloc(8_000);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return !buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await file.close();
  }
}

/**
 * Whether a file still holds a conflict marker: a line that starts `<<<<<<< `
 * or `>>>>>>> `. It is read in parts, so a large file costs no more memory than
 * a small one.
 */
async function holdsConflictMarker(filePath: string): Promise<boolean> {
  // Git writes markers into files only: a deletion, a link or a directory holds none.
  if (!(await lstat(filePath).catch(() => undefined))?.isFile()) return false;
  const file = await openFile(filePath, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    // A marker cut between two reads is found with the next one; the file's start is a line's start.
    let carried = '\n';
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return false;
      const text = carried + buffer.toString('latin1', 0, bytesRead);
      if (text.includes('\n<<<<<<< ') || text.includes('\n>>>>>>> ')) return true;
      carried = text.slice(-8);
    }
  } finally {
    await file.close();
  }
}

/** File names as an error states them: up to three, then how many more, with no character a reader would not see. */
function fileList(files: readonly string[]): string {
  const names = files.map((file) => file.replace(INVISIBLE_CHARACTERS, '').replace(/[\u0000-\u001f\u007f]/gu, ' '));
  if (names.length <= 3) return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** How often Git is looked for while the system's installer is open for it. */
const GIT_WATCH_MS = 5_000;
/** How long that installer is given, so one that was closed is not watched for. */
const GIT_INSTALL_MS = 60 * 60_000;

function createDesignBrowserRuntime({ downloads, scratchRoot, socketRoot }: {
  downloads?: ProgramDownloads;
  scratchRoot?: string;
  socketRoot?: string;
}): PageBrowser {
  if (!downloads || !scratchRoot || !socketRoot) {
    throw new Error('Design Mode requires a programs root, a scratch root, and a socket root.');
  }
  return new AgentBrowserRuntime({
    programs: () => ({ agentBrowser: downloads.entry('agent-browser'), chrome: downloads.entry('chrome') }),
    scratchRoot,
    socketRoot
  });
}

function designRunActive(run: RunRecord | undefined): boolean {
  return Boolean(run && ['QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING', 'RECOVERY_REQUIRED'].includes(run.status));
}

function sameDesignWorkspace(left: GitSnapshotRecord, right: GitSnapshotRecord): boolean {
  return left.worktreeId === right.worktreeId && left.headSha === right.headSha &&
    left.branch === right.branch && left.gitCommonDir === right.gitCommonDir &&
    left.dirtyFingerprint === right.dirtyFingerprint && left.stagedCount === right.stagedCount &&
    !right.conflictedCount && !right.operationInProgress;
}

/** Why no step can run in a worktree that is not present: what is wrong with it, or how it comes back. */
function worktreeNotReady(worktree: WorktreeRecord): UserFacingError {
  if (worktree.status === 'ERROR' && worktree.error) return new UserFacingError(worktree.error);
  return new UserFacingError(worktree.ownership === 'EXTERNAL' ? 'Reconnect the checkout first.' : 'Restore the worktree first.');
}

/** A folder's preflight, which must find a Git checkout there. */
async function validFolder(folderPath: string): Promise<RepositoryPreflight> {
  // A path for a server is typed, as in a shell there.
  const preflight = await validateRepositoryPath(folderPath.replace(/^~(?=$|\/)/u, os.homedir()));
  if (preflight.status === 'MISSING') throw new UserFacingError('There is no folder at this path.');
  requireValidRepository(preflight);
  return preflight;
}

/** "Rounding (branch)", then "Rounding (branch 2)": each branch has a name of its own. */
function branchTitle(title: string, taken: readonly string[]): string {
  const stem = title.replace(/ \(branch(?: \d+)?\)$/u, '');
  for (let number = 1; ; number += 1) {
    const name = `${stem} (branch${number > 1 ? ` ${number}` : ''})`;
    if (!taken.includes(name)) return name;
  }
}

/** What holds the waiting messages of a chat whose turn ended badly. */
function chatPauseAfter(run: RunRecord): Omit<ChatPause, 'at'> {
  const failure = turnFailure(run);
  const words = failure?.detail ? { detail: failure.detail } : {};
  switch (failure?.cause) {
    case 'STOPPED': return { cause: 'STOPPED' };
    case 'LIMIT': return { cause: 'LIMIT', runtimeId: run.runtimeId, ...words, ...(failure.until ? { until: failure.until } : {}) };
    case 'SIGNED_OUT': return { cause: 'SIGNED_OUT', runtimeId: run.runtimeId, ...words };
    case 'APP_CLOSED': return { cause: 'APP_CLOSED' };
    default: return { cause: 'FAILED', ...words };
  }
}
