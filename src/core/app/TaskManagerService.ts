import type { ApplicationPreviewInstance } from '../../shared/applicationPreview';
import { ApplicationPreviewService } from '../preview/ApplicationPreviewService';
import type { PreviewHostLaunch } from '../preview/PreviewHost';
import { DesignPreviewService } from '../design/DesignPreviewService';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readHandoffEvidence } from '../prompt/HandoffEvidence';
import { readTaskUserContext } from '../prompt/TaskUserContext';
import { validateDesignPreviewTarget, type InspectDesignRepositoryRequest, type UpdateDesignPreviewTargetRequest } from '../../shared/design';
import {
  resolveAgentProfile,
  type SaveAgentProfileRequest
} from '../../shared/agentProfiles';
import type {
  DomainEvent,
  GitHubCheckDetailRecord,
  TaskInstruction,
  InstructionAttachments,
  QueueTaskInstructionRequest,
  EditTaskInstructionRequest,
  SendTaskInstructionRequest,
  SaveTaskAgentDraftRequest,
  SaveTaskReviewDraftRequest,
  SaveTaskPromptRequest,
  Board,
  BoardSnapshot,
  AcceptPreviewRecipeDraftRequest,
  AcceptPreviewRecipeDraftResult,
  CancelRunRequest,
  CancelDesignTurnRequest,
  CancelPromptRefinementRequest,
  ContinueRunRequest,
  CreateDeliveryCommitRequest,
  CreateBoardRequest,
  CreateTaskRequest,
  ExistingWorktree,
  ImportPreview,
  PreviewImportRequest,
  ImportTaskRequest,
  ReconnectWorktreeRequest,
  UpdateWorktreeComparisonRequest,
  CreateDesignRequest,
  AddDesignReferencesRequest,
  RemoveDesignReferenceRequest,
  ImportDesignReferenceAssetRequest,
  DeleteTaskRequest,
  DeleteTaskResult,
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
  SendPreviewAgentMessageRequest,
  StopPreviewAgentRequest,
  GetPreviewRecipeGenerationRequest,
  DecideReviewFindingRequest,
  DecideReviewRequestItemRequest,
  ReviewFindingDecision,
  ReviewRequestItemDecision,
  AskSideQuestionRequest,
  SideQuestionModelChoice,
  EndSideThreadRequest,
  StopSideQuestionRequest,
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
  TurnReceipt,
  StartRunRequest,
  Task,
  TaskDetailSnapshot,
  TaskSnapshot,
  TransitionTaskRequest,
  ReopenTaskRequest,
  WorktreeRecord,
  RefreshEvidenceRequest,
  CreatePullRequestRequest,
  RefreshGitHubRequest,
  RespondToInteractionRequest,
  RetryRunRequest,
  RestartDesignPreviewRequest,
  RestoreDesignRevisionRequest,
  DuplicateDesignRequest,
  RenameDesignRequest,
  ArchiveDesignRequest,
  ListDesignConversationRequest,
  SaveDesignDraftRequest,
  StartReviewRequest,
  SteerRunRequest,
  SubmitDesignTurnRequest,
  AgentExecutionSettings,
  AgentRunMode,
  TaskManagerAppSettings,
  UpdateAppSettingsRequest,
  UpdateAgentNativeSessionRequest,
  UpdateAgentNativeSessionResult,
  UpdateBoardRequest,
  ExternalToolStatusReport,
  TestExternalToolRequest,
  ExternalToolProbeResult,
  InspectOpenTargetRequest,
  ReadWorktreeFileRequest,
  WorktreeFileRead,
  InteractionRequestRecord,
  ImplementationRetryCause,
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
  TASK_INSTRUCTION_MAX_LENGTH,
  TASK_INSTRUCTION_QUEUE_LIMIT,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_TOTAL_BYTES,
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  effectiveReviewFindings,
  getImplementationRetryReason,
  isImplementationRunMode,
  normalizePullRequestTitle,
  GUARDED_TRANSITION_REASON,
  phaseArchivedFrom,
  pullRequestRefreshHold,
  worktreeBaseChangeBlocker,
  isWorkRepository,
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
  type ReplyToPullRequestResult
} from '../../shared/pullRequestActions';
import { discussionSummary, parsePullRequestFeedback, type PullRequestDiscussion, type PullRequestFeedback } from '../../shared/pullRequestFeedback';
import {
  designNetworkAccessPolicy,
  projectAgentExecutionSupport
} from '../../shared/agentExecutionSupport';
import type {
  AgentOwnerScope,
  AgentRunScope,
  AgentRuntimePurpose
} from '../../shared/agentRuntime';
import { AGENT_RUNTIME_LIMITS } from '../../shared/agentRuntime';
import {
  PromptRefinementTerminationUnconfirmedError,
  PromptRefinementService,
  type PromptRefinementRunRequest
} from '../prompt/PromptRefinementService';
import type {
  ConfirmDiscourseWaveContextRequest,
  CreateDiscourseConversationRequest,
  DeleteDiscourseConversationRequest,
  DeleteDiscourseDraftRequest,
  ListDiscourseConversationsRequest,
  ListDiscourseMessagesRequest,
  GetDiscourseMessageByClientIdRequest,
  PreviewDiscourseContextRequest,
  RenameDiscourseConversationRequest,
  SaveDiscourseDraftRequest,
  SendDiscourseMessageRequest,
  SetDiscourseConversationArchivedRequest,
  SetDiscourseConversationReadRequest,
  SetPinnedDiscourseContextRequest,
  StopDiscourseWaveRequest,
  TombstoneDiscourseMessageRequest
} from '../../shared/discourse';
import { lstat, open as openFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { commitIdentityEnvironment } from '../git/commitIdentity';
import { UNTRUSTED_CHECKOUT_GIT_ENV, configureGitExecutablePath, git, gitSucceeds, isGitObjectId, type GitExecutionOptions } from '../git/gitCli';
import { GitIgnoreChecks } from '../git/gitIgnores';
import { buildDiffEvidence, captureExistingWorkEvidence, inspectExistingWorkSnapshot, inspectGitSnapshot, inspectGitWorkingTreeFingerprint, type PullRequestHead } from '../git/GitSnapshotService';
import { ReviewSnapshotStore, type ReviewChangeIndex } from '../git/ReviewSnapshotStore';
import { isTaskCommit, listTaskCommits, readTaskCommitDiff } from '../git/TaskCommits';
import type { ReadTaskCommitDiffRequest, ReadTaskCommitsRequest, TaskCommitDiffResult, TaskCommitsResult } from '../../shared/taskCommits';
import { currentGitHostCredential, GitHostTokenRefusedError } from '../githost/GitHostLender';
import { GitHubService } from '../github/GitHubService';
import { publishBranch, pushesLfsFiles, reconcileBranchPublication, type PublishedBranch } from '../remote/BranchPublisher';
import { deliveryRemote, type DeliveryRemote, type DeliveryTarget, type PullRequestAddress, type PullRequestDelivery, type PullRequestSync } from '../remote/PullRequestDelivery';
import { buildPullRequestBody } from '../remote/pullRequestBody';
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
  type RemoteWorkRef,
  type SyncPullRequestRequest,
  type TaskRemoteSource
} from '../../shared/remoteWork';
import {
  buildContinuationPrompt,
  buildForkAlternativeTaskPrompt,
  buildHandoffPrompt,
  buildInitialRunPrompt,
  buildRetryPrompt,
  buildSteerInstruction,
  startsFromExistingWork
} from '../../shared/promptTemplates';
import { inspectExistingWorktree, listGitWorktrees, WorktreeService } from '../worktree/WorktreeService';
import { inspectImportPreview } from '../git/ImportPreview';
import { inspectRepositoryWorktreePreparation, requireValidRepository, validateRepositoryPath } from '../repository/RepositoryPreflight';
import { selectRepositoryImpact } from '../repository/repositoryImpact';
import { AppEventBus } from '../runner/AppEventBus';
import { createDomainEvent } from '../storage/domainEvent';
import { SqliteTaskStore, TaskCreationRequestError, type CreateTaskStoreInput } from '../storage/SqliteTaskStore';
import { redactCredentialText } from '../agent/AgentCredentialRedaction';
import { AgentOrchestrator } from '../agent/AgentOrchestrator';
import { AgentMutationAmbiguousError, type AgentRuntimeAdapter } from '../agent/AgentRuntimeAdapter';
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
import {
  PreviewAgentCoordinator,
  resolvePreviewAgentExecution
} from '../preview/agent/PreviewAgentCoordinator';
import { AgentReviewCoordinator } from '../review/AgentReviewCoordinator';
import type { AgentReviewOutput } from '../review/AgentReviewContract';
import { checkReviewWalkthrough } from '../review/ReviewWalkthrough';
import { SideQuestionCoordinator } from '../sideQuestion/SideQuestionCoordinator';
import { ReadOnlySnapshotService } from '../git/ReadOnlySnapshotService';
import { runHoldsTaskWorktree, TASK_MESSAGE_HISTORY_LIMIT } from '../../shared/sideQuestions';
import { assertReviewRequestRecord, latestReviewRequest, parseReviewResponse, type ReadReviewChangesRequest, type ReviewChangesResult, type ReviewRequestRecord, type ReviewResponseAnswer } from '../../shared/reviewRounds';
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
import type { DiscourseStore } from '../discourse/DiscourseStore';
import { DiscourseService } from '../discourse/DiscourseService';
import {
  assertBrowserDevRuntimeIsolation,
  browserDevExecutionPolicy,
  executionPresetSettings,
  hasBrowserDevRuntimeIsolation
} from '../agent/BrowserDevAgentBoundary';
import {
  assertContinuable,
  assertForkable,
  assertRetryable,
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
import { DiscourseRuntimeHost } from './DiscourseRuntimeHost';
import {
  builtInRuntimeExecutableOverrides,
  createBuiltInAgentRuntimes,
  type BundledClaudeAdapter,
  findCodexRuntimeAdapter
} from './AgentRuntimeComposition';
import { ProgramDownloads } from '../programs/ProgramDownloads';
import { DESIGN_BROWSER, type ProgramDownloadRequest, type ProgramDownloadStates } from '../../shared/programs';
import { DesignSourceService } from '../design/DesignSourceService';
import { DesignUpdateCoordinator } from '../design/DesignUpdateCoordinator';
import type { DesignDraftStore } from '../design/DesignDraftStore';
import {
  AgentBrowserRuntime,
  DESIGN_BROWSER_PROGRAMS,
  type DesignBrowserOwner
} from '../design/AgentBrowserRuntime';
import { ClientToolBridge } from '../agent/clientTools/ClientToolBridge';
import { runReplyText } from '../agent/runReply';
import {
  INSPECT_DESIGN_TOOL_DEFINITION,
  safeDesignClientToolFailure
} from '../design/DesignClientToolContract';
import { parseInspectDesignOperation } from '../design/AgentBrowserRuntime';
import type { DesignCanvasRouteIdentity } from '../../shared/designCanvas';
import { type HostOperations, type PreviewSecretsMethods } from '../../shared/host/operations';
import { ConnectionService, type ConnectionKeyAccess } from '../connections/ConnectionService';
import { MemoryConnectionStore, type ConnectionStore } from '../connections/ConnectionStore';
import { connectionUsage, HOLDING_RUNTIME_STATUSES, type RunningConnectionRun } from '../connections/connectionUsage';
import { ConnectionRefusedError } from '../agent/AgentConnectionRefusal';
import { createRuntimeReadiness } from '../agent/AgentRuntimeReadiness';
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
  type SubmitConnectionCodeRequest
} from '../../shared/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { AgentRuntimeCatalog, AgentRuntimeState } from '../../shared/agent';
import { UserFacingError } from '../../shared/userFacingError';

/** The change index a review was given, without the prompt's text: what its walkthrough is checked against. */
type ReviewWalkthroughIndex = { status: 'READY'; files: Extract<ReviewChangeIndex, { status: 'READY' }>['files'] } | Extract<ReviewWalkthroughState, { status: 'UNAVAILABLE' }>;
/** Reviews whose index is kept at once; more run together only past this many. */
const MAX_KEPT_REVIEW_INDEXES = 8;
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
  repositoryPath: string;
  provider: RemoteProvider;
  repository: { owner: string; name: string };
}

/** The label of a turn's start once the host holds its message: background work, as an observation is. */
const TURN_START = 'Turn start';
/** The label of a task's agent warm-up ahead of the person's next message: background work, like an observation. */
const TASK_WARM = 'Agent warm-up';

export class TaskManagerService {
  private readonly previewOpenHost?: PreviewUrlHost;
  private readonly gitHostAccess?: (op: string, input: unknown, run: () => Promise<unknown>) => Promise<unknown>;
  readonly events: AppEventBus;
  private readonly agents: AgentOrchestrator;
  private readonly promptRefiner: PromptRefinementService;
  private readonly runtimeRegistry: AgentRuntimeRegistry;
  /** A person's AI accounts and keys on this host, and which one each turn runs on. */
  private readonly connections: ConnectionService;
  /** Where the host records why its own work stopped. */
  private readonly log?: (message: string) => void;
  /** Connections' work as the service became ready; shutdown waits for it. */
  private connectionStartup: Promise<void> = Promise.resolve();
  /** How often Disconnect has asked each non-task turn to stop, for each ask's own operation id. */
  private readonly connectionStops = new Map<string, number>();
  /** What each refinement under way was billed to as its turn started, by request; gone once it answers. */
  private readonly refinementBilling = new Map<string, import('../../shared/connections').ConnectionBilling>();
  private readonly agentRuntimeStore: AgentRuntimeStore;
  private readonly taskRuntime: TaskAgentRuntimeAccess;
  private readonly discourseHost?: DiscourseRuntimeHost;
  private readonly codexAdapter?: CodexAppServerAdapter;
  private readonly worktrees: WorktreeService;
  private readonly designWorktrees?: WorktreeService;
  private readonly designSource?: DesignSourceService;
  private readonly designUpdates?: DesignUpdateCoordinator;
  private readonly designBrowser?: DesignBrowserOwner;
  private readonly downloads?: ProgramDownloads;
  /** Looks for Git while the system's installer is open for it. */
  private gitWatch?: NodeJS.Timeout;
  private readonly clientToolBridge: ClientToolBridge;
  private readonly previewAgent: PreviewAgentCoordinator;
  private readonly reviews: AgentReviewCoordinator;
  private readonly snapshots: ReadOnlySnapshotService;
  private readonly reviewSnapshots: ReviewSnapshotStore;
  /**
   * What each review this process started was given to describe, from its start, so its end checks the
   * walkthrough without reading the diff again inside the runtime's event queue, and a review asked for
   * none says why. A few at most; one not here (an app restarted mid-review) is read again.
   */
  private readonly reviewIndexes = new Map<string, { base?: string; tree?: string; index: ReviewWalkthroughIndex }>();
  private readonly sideQuestions: SideQuestionCoordinator;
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
      gitPath?: string;
      codexPath?: string;
      acpExecutablePaths?: Partial<Record<string, string>>;
      agentCwd?: string;
      appSettingsStore: AppSettingsStorage;
      agentRuntimeAdapters?: readonly AgentRuntimeAdapter[];
      agentRuntimeStore: AgentRuntimeStore;
      taskRuntimeAccess: TaskAgentRuntimeAccess;
      discourseStore?: DiscourseStore;
      discourseWorkspaceRoot?: string;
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
      previewOpenHost?: PreviewUrlHost;
      previewEnabled?: boolean;
      allowAgentNetworkAccess?: boolean;
      agentProviderStartupDisabledReason?: string;
      designRepositoryRoot?: string;
      designWorktreeRoot?: string;
      designSkillRoot?: string;
      designDraftStore?: DesignDraftStore;
      /** Where the host records why its own work stopped, such as a Design candidate. */
      log?: (message: string) => void;
      designBrowserRuntime?: DesignBrowserOwner;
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
      /** The Claude adapter that ships with the app. */
      claudeAdapter?: BundledClaudeAdapter;
    }
  ) {
    agentCwd = options.agentCwd ?? (agentCwd || process.cwd());
    this.log = options.log;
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
    // The coordinator and the bridge are wired before the orchestrator exists; they reach it lazily.
    this.previewAgent = new PreviewAgentCoordinator({
      store,
      agents: {
        startTurn: (input) => this.agents.startTurn(input),
        interruptRun: (runId) => this.agents.interruptRun(runId),
        assertPreviewRepositoryUnchanged: (runId) => this.agents.assertPreviewRepositoryUnchanged(runId)
      },
      runtimes: { require: (runtimeId) => this.runtimeRegistry.require(runtimeId) },
      events,
      applications: this.applications,
      proposals: this.previewRecipeGenerator,
      requireContext: (taskId) => this.requireTaskPreviewContext(taskId),
      defaultSettings: () => this.previewAgentDefaultSettings(),
      assertRuntimeUsable: async (adapter) => {
        this.assertRuntimeEnabled(adapter.descriptor.id);
        await this.assertRuntimeAllowedInCurrentSurface(adapter);
      }
    });
    this.reviews = new AgentReviewCoordinator({ store, events });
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
              return await this.inspectDesignForAgent({ runId, operation: parseInspectDesignOperation(value) });
            } catch (error) {
              throw new Error(safeDesignClientToolFailure(error));
            }
          }
        },
        ...this.previewAgent.handlers()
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
        reviewWalkthrough: (run, review) => this.keepReviewWalkthrough(run, review),
        connections: {
          resolveConnectionId: (runtimeId, named) => this.connections.sourceFor(runtimeId, named),
          admitTurn: (input) => this.admitTurnConnection(input),
          movesSession: (session, connectionId) => this.connections.movesSession(session, connectionId),
          turnRefused: async (input) => {
            const refused = await this.connections.turnRefused(input);
            if (input.taskId) await this.holdTaskQueue(input.taskId, refused.message).catch(() => undefined);
            return refused;
          }
        }
      }
    );
    this.promptRefiner = new PromptRefinementService((request) =>
      this.startPromptRefinementRuntimeTurn(request)
    );
    if (options.discourseStore) {
      this.discourseHost = new DiscourseRuntimeHost({
        taskStore: this.store,
        runtimeStore: this.agentRuntimeStore,
        discourseStore: options.discourseStore,
        agents: this.agents,
        events: this.events,
        runtimeOperations: this.runtimeOperations,
        workspaceRoot: options.discourseWorkspaceRoot,
        providerStartupDisabledReason: this.agentProviderStartupDisabledReason,
        // Each agent's runtime as its connection is ready, never the person's own login's.
        getRuntimeCatalog: async () => this.connectionRuntimeCatalog(
          await this.getAgentRuntimeCatalogUnlocked(),
          (runtimeId) => this.connections.activeConnectionOf(runtimeId)
        ),
        discoverRuntimeModels: (runtimeId) =>
          this.agents.discoverAgentRuntimeModels(runtimeId, new Set(this.appSettings.disabledRuntimeIds)),
        getAppSettings: () => this.appSettings,
        connectionFor: (runtimeId) => this.connections.sourceFor(runtimeId)
      });
    }
    this.worktrees = new WorktreeService(options.worktreeRoot);
    // Snapshots sit beside the managed worktrees. Hosts can share a worktree root, so each
    // profile sweeps only its own snapshot directory.
    this.snapshots = new ReadOnlySnapshotService({
      root: path.join(this.worktrees.getRootDir(), 'snapshots', store.getStoreIdentity().slice(0, 16))
    });
    this.reviewSnapshots = new ReviewSnapshotStore(
      options.reviewSnapshotRoot ?? path.join(this.worktrees.getRootDir(), 'review-snapshots', store.getStoreIdentity().slice(0, 16))
    );
    this.sideQuestions = new SideQuestionCoordinator({
      store,
      agents: {
        startSideQuestion: (input) => this.agents.startSideQuestion(input),
        interruptRun: (runId) => this.withRuntimeOperation(() => this.agents.interruptRun(runId))
      },
      snapshots: this.snapshots,
      readArtifact: (artifactId) => this.readArtifact({ artifactId }),
      events,
      questionSettings: (detail, choice) => this.sideQuestionSettings(detail, choice),
      assertRuntimeEnabled: (runtimeId) => this.assertRuntimeEnabled(runtimeId),
      withTaskLock: (taskId, action) =>
        this.withQueuedTaskAction(taskId, 'Side question', () =>
          this.withRuntimeOperation(async () => {
            await this.assertAgentRuntimeAvailable();
            return action();
          }))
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
      if (!options.designBrowserRuntime) this.downloads?.needs(DESIGN_BROWSER, DESIGN_BROWSER_PROGRAMS);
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
    this.delivery = { GITHUB: new GitHubService(), GITLAB: new GitLabService() };
    this.remoteWork = new RemoteWorkService({ GITHUB: new GitHubRemoteWork(), GITLAB: new GitLabRemoteWork() });
    this.disposeAgentEventListener = this.events.on((event) => {
      if (event.type === 'run.terminal' && event.runId) {
        this.trackPostRunEvidence(event.runId);
        void this.sideQuestions.handleRunTerminal(event.runId).catch(() => undefined);
        void this.designUpdates?.handleRunTerminal(event.runId).catch(() => undefined);
        void this.dispatchPreviewAgentQueue(event.runId);
        this.scheduleDeferredCodexRuntimeRestart(event.runId);
      }
    });
  }

  init(): Promise<void> {
    if (this.lifecycleState === 'READY') return Promise.resolve();
    if (this.initWork) return this.initWork;
    if (
      this.lifecycleState === 'SHUTTING_DOWN' ||
      this.lifecycleState === 'STOPPED'
    ) {
      return Promise.reject(new UserFacingError('Task Monki is closing.'));
    }
    this.lifecycleState = 'INITIALIZING';
    const work = this.withRuntimeLifecycleChange(() => this.initializeInternal())
      .then(() => {
        this.assertInitializing();
        this.lifecycleState = 'READY';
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

  private async initializeInternal(): Promise<void> {
    let designDrafts: DesignDraftRecord[] = [];
    if (this.designDrafts) {
      await this.designDrafts.init();
      designDrafts = await this.designDrafts.list();
    }
    const discourseDrafts = await this.discourseHost?.service.listDrafts() ?? [];
    const attachmentDraftIds = [...designDrafts, ...discourseDrafts].flatMap((draft) =>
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
    await this.recoverTaskInstructions();
    this.assertInitializing();
    await this.reconcileOrphanedTaskRuntime();
    this.assertInitializing();
    if (this.designDrafts) {
      await this.reconcileDesignDrafts(designDrafts);
    }
    this.assertInitializing();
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
    this.codexAdapter?.setClientToolHandler((input) => this.clientToolBridge.invoke(input));
    this.appSettings = await this.loadBoundarySafeAppSettings();
    this.assertInitializing();
    // Connections' records, before any turn: no provider starts for them.
    await this.connections.init();
    this.assertInitializing();
    await this.assertRuntimeEnablementValid(this.appSettings);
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
    await this.discourseHost?.initialize();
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
      return run && awaitsImplementationOutcome(task, run) ? [run.id] : [];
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
                'Task Monki closed before the worktree was ready, and the repository is missing.',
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
      // What an interrupted delivery left is read on GitHub with the access a refresh borrows here.
      const asRefresh = <T>(work: () => Promise<T>) => (this.gitHostAccess ? this.gitHostAccess('refreshGitHub', { taskId: task.id }, work) as Promise<T> : work());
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
      // Recorded when the push was requested; a later observation could be the push itself.
      previousRemoteSha: latestPublication?.previousRemoteSha,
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
      throw new UserFacingError(
        reconciled.error ??
          'It is not clear whether the last push arrived. Check the branch on the remote, then push again.'
      );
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
    return this.withControlAction(() => this.updateAppSettingsInternal(input));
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
    const consented = Object.entries(input.runtimeOptions ?? {}).filter(([runtimeId, options]) =>
      this.runtimeRegistry.require(runtimeId).descriptor.options?.some((option) => option.type === 'consent' && option.id in options))
      .map(([runtimeId]) => runtimeId);
    const recheckedRuntimeIds = new Set([...Object.keys(input.runtimeExecutablePaths ?? {}), ...consented]);
    await Promise.allSettled([...recheckedRuntimeIds].map((runtimeId) => this.connections.recheckRuntime(runtimeId)));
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
      throw new UserFacingError('Disconnect the repository before changing its path.');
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
      throw new UserFacingError('Reconnect the repository first.');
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

  /**
   * The picker's models, by connection, each with whether a turn can start on it now: a
   * managed connection's from its own state, kept from its last start and never read by starting
   * its process; a system connection's from its runtime's catalog and readiness, as the picker read
   * them before.
   */
  async getConnectionCatalog(): Promise<ConnectionCatalog[]> {
    const [summaries, runtimeCatalog] = await Promise.all([
      this.connections.list(),
      this.withRuntimeOperation(() => this.getAgentRuntimeCatalogUnlocked())
    ]);
    const kept = new Map(this.runtimeRegistry.getConnectionCatalogs().map((catalog) => [catalog.connectionId, catalog]));
    const managed = summaries
      .filter((summary) => summary.kind !== 'system' && this.runtimeRegistry.has(summary.runtimeId))
      .map((summary): ConnectionCatalog => {
        const role = roleReadiness(this.appSettings, this.runtimeRegistry.require(summary.runtimeId).descriptor);
        const readiness = role.ready ? this.connections.readiness(summary) : { startable: false, unavailableReason: role.reason };
        return {
          ...(kept.get(summary.id) ?? { connectionId: summary.id, runtimeId: summary.runtimeId, models: [] }),
          state: summary.state,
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
        state: own?.state ?? (readiness.canStart ? 'connected' : 'disconnected'),
        startable: readiness.canStart || waits,
        ...(readiness.canStart || waits ? {} : { unavailableReason: readiness.detail ?? readiness.summary })
      }];
    });
    return [...managed, ...system];
  }

  /**
   * A runtime catalog as work on connections reads it: each runtime whose turns run on a
   * connection Task Monki signs in takes that connection's readiness and its own models, never the
   * person's own login's; a runtime on its system connection keeps its own. Models of a connection
   * not read yet are its runtime's, the same model ids.
   */
  private async connectionRuntimeCatalog(
    catalog: AgentRuntimeCatalog,
    connectionFor: (runtimeId: string) => string | undefined
  ): Promise<AgentRuntimeCatalog> {
    const managed = catalog.runtimes.map((runtime) => connectionFor(runtime.preflight.runtime.id));
    if (managed.every((connectionId) => !connectionId)) return catalog;
    const summaries = await this.connections.list();
    const kept = new Map(this.runtimeRegistry.getConnectionCatalogs().map((entry) => [entry.connectionId, entry]));
    const runtimes = catalog.runtimes.map((runtime, index): AgentRuntimeState => {
      const connectionId = managed[index];
      if (!connectionId) return runtime;
      const summary = summaries.find((candidate) => candidate.id === connectionId);
      const readiness = summary
        ? this.connections.readiness(summary)
        : { startable: false, unavailableReason: 'That AI account is not connected. Choose another in Settings.' };
      const models = kept.get(connectionId)?.refreshedAt
        ? kept.get(connectionId)!.models.map(({ connectionId: _connection, ...model }) => model)
        : runtime.models;
      return {
        ...runtime,
        preflight: {
          ...runtime.preflight,
          readiness: readiness.startable
            ? createRuntimeReadiness('READY', `${runtime.preflight.runtime.displayName} runs on a connected AI account.`)
            : createRuntimeReadiness('AUTHENTICATION_REQUIRED', readiness.unavailableReason ?? 'Sign in again, then retry.')
        },
        models: readiness.startable ? models : []
      };
    });
    return { ...catalog, runtimes, models: runtimes.flatMap((runtime) => runtime.models) };
  }

  /**
   * Main keeps a key the person added through the desktop's own bridge: the host checks it
   * once by its runtime's account reading. Not an operation: no key crosses the host's port.
   */
  async connectionKeyAdded(connectionId: string): Promise<ConnectionSummary> {
    return this.connections.keyAdded(connectionId);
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
   * Stop, holding its queue; a refinement's by its own cancel; a Discourse or Preview recipe turn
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
  private async admitTurnConnection(input: { runtimeId: string; connectionId?: string; taskId?: string }) {
    try {
      return await this.connections.admitTurn(input);
    } catch (error) {
      if (error instanceof ConnectionRefusedError && input.taskId) {
        await this.holdTaskQueue(input.taskId, error.message).catch(() => undefined);
      }
      throw error;
    }
  }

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

  listDiscourseConversations(input: ListDiscourseConversationsRequest = {}) {
    return this.requireDiscourseService().listConversations(input);
  }

  getDiscourseConversation(conversationId: string) {
    return this.requireDiscourseService().getConversation(conversationId);
  }

  listDiscourseMessages(input: ListDiscourseMessagesRequest) {
    return this.requireDiscourseService().listMessages(input);
  }

  getDiscourseMessageByClientId(input: GetDiscourseMessageByClientIdRequest) {
    return this.requireDiscourseService().getMessageByClientId(input);
  }

  getDiscourseMentionCatalog() {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().getMentionCatalog()
    );
  }

  createDiscourseConversation(input: CreateDiscourseConversationRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().createConversation(input)
    );
  }

  sendDiscourseMessage(input: SendDiscourseMessageRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().sendMessage(input)
    );
  }

  resumeDiscourseAcceptedSend(input: import('../../shared/discourse').ResumeDiscourseAcceptedSendRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().resumeAcceptedSend(input)
    );
  }

  cancelDiscourseAcceptedSend(input: import('../../shared/discourse').CancelDiscourseAcceptedSendRequest) {
    return this.requireDiscourseService().cancelAcceptedSend(input);
  }

  tombstoneDiscourseMessage(input: TombstoneDiscourseMessageRequest) {
    return this.requireDiscourseService().tombstoneMessage(input);
  }

  setPinnedDiscourseContext(input: SetPinnedDiscourseContextRequest) {
    return this.requireDiscourseService().setPinnedContext(input);
  }

  previewDiscourseContext(input: PreviewDiscourseContextRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().previewContext(input)
    );
  }

  saveDiscourseDraft(input: SaveDiscourseDraftRequest) {
    return this.requireDiscourseService().saveDraft(input);
  }

  listDiscourseDrafts() {
    return this.requireDiscourseService().listDrafts();
  }

  deleteDiscourseDraft(input: DeleteDiscourseDraftRequest) {
    return this.requireDiscourseService().deleteDraft(input);
  }

  renameDiscourseConversation(input: RenameDiscourseConversationRequest) {
    return this.requireDiscourseService().renameConversation(input);
  }

  setDiscourseConversationRead(input: SetDiscourseConversationReadRequest) {
    return this.requireDiscourseService().setConversationRead(input);
  }

  setDiscourseConversationArchived(input: SetDiscourseConversationArchivedRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().setConversationArchived(input)
    );
  }

  deleteDiscourseConversation(input: DeleteDiscourseConversationRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().deleteConversation(input)
    );
  }

  stopDiscourseWave(input: StopDiscourseWaveRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().stopWave(input)
    );
  }

  confirmDiscourseWaveContext(input: ConfirmDiscourseWaveContextRequest) {
    return this.withRuntimeOperation(() =>
      this.requireDiscourseService().confirmWaveContext(input)
    );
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
    if (input.conversationId) {
      if (input.draftId) throw new Error('Invalid conversation attachment request.');
      return this.requireDiscourseService().readAttachment(input.conversationId, input.attachmentId);
    }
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
        if (path.dirname(path.resolve(entry.path)) === taskRoot) continue;
        try {
          if (entry.bare || entry.detached || !entry.branch) throw new UserFacingError('Select a checkout on a named branch.');
          if (entry.locked || entry.prunable) throw new UserFacingError('Git has this checkout locked or cannot find it.');
          const worktreePath = await realpath(entry.path);
          const existing = await this.store.findTaskForExistingWork({ repositoryId, worktreePath, gitCommonDir, branchName: entry.branch });
          result.push({
            // A bare repository, as a Git host's here is, has no primary checkout: its first entry is itself.
            worktreePath, branchName: entry.branch, isPrimary: entry === entries[0] && !entry.bare, existingTaskId: existing?.id,
            existingTask: existing ? { title: existing.title, workflowPhase: existing.workflowPhase } : undefined
          });
        } catch (error) {
          result.push({
            worktreePath: entry.path, branchName: entry.branch,
            unavailableReason: error instanceof Error ? error.message : String(error)
          });
        }
      }
      return result;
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
  private async pushPullRequestUpdate(task: Task): Promise<PullRequestSnapshotRecord> {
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
    const latestGit = await this.ensureCommittedPublishableGit(task);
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
    const { refused, gitOutput, ...publication } = landed ? { ...landed, refused: undefined, gitOutput: undefined } : await publishBranch({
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
    if (stored.status !== 'PUSHED') throw publicationFailed(stored, { refused, gitOutput });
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

  private async createTaskLocked(input: CreateTaskRequest): Promise<Task> {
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
      remote: captured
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
      return this.store.createTask({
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
      return this.store.createTask({
        ...storedInput,
        agentSettings: settings,
        creationFingerprintInput: requestedInput,
        agentProfile
      });
    });
  }

  listDesigns(): Promise<DesignListItem[]> {
    return this.store.listDesigns();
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
    return { repository, bases: await inspectRepositoryWorktreePreparation(repository.path) };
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
    return this.withTaskAction(input.designId, 'Design draft save', async () => {
      const task = await this.requireDesignTask(input.designId, 'Design draft save');
      const save = async () => {
        await this.validateDesignDraftSelection(input.designId, input.referenceIds);
        if (input.attachmentDraftId) {
          await this.validateDesignAttachmentDraft(task, input.attachmentDraftId);
        }
        const previous = await this.requireDesignDrafts().get(input.designId);
        const saved = await this.requireDesignDrafts().save(input);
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
    return this.withTaskAction(input.designId, 'Design draft deletion', async () => {
      await this.requireDesignTask(input.designId, 'Design draft deletion');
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
      const draft = await this.requireDesignDrafts().get(input.designId);
      if (draft?.referenceIds.includes(input.referenceId)) {
        await this.requireDesignDrafts().save({
          designId: input.designId,
          expectedRevision: draft.recordRevision,
          body: draft.body,
          referenceIds: draft.referenceIds.filter(
            (referenceId) => referenceId !== input.referenceId
          ),
          attachmentDraftId: draft.attachmentDraftId
        });
      }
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
          }
        ],
        modelSettings: input.settings,
        clientOperationId: input.operationId,
        attachments: input.attachments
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
          throw new UserFacingError(
            run.terminalReason ?? `${input.label} ended with ${run.status}.`
          );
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
  }): Promise<GitHostTarget | undefined> {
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
      const stored = await this.store.updateWorktree(verified, 'WORKTREE_VERIFIED');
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
    const baseRef = selectedBase.refName?.slice('refs/heads/'.length);
    if (existing && existing.baseRef === baseRef && existing.baseSha === selectedBase.sha) return { outcome: 'BASE_ALREADY_BOUND', worktree: existing };
    await this.validateAndRecordRepository(task);
    if (existing) await this.releaseUnusedWorktree(task, existing, repository.path);
    const spec = this.worktrees.buildSpecFromBase(task, { baseRef, baseSha: selectedBase.sha });
    return { outcome: 'PREPARED', worktree: await this.createAndPrepareWorktree(task, spec) };
  }

  private async inspectNewWorktreePreparation(
    task: Task,
    repository: Repository
  ): Promise<WorktreePreparationCreateInspection> {
    const bases = await inspectRepositoryWorktreePreparation(repository.path);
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
        source?.kind === 'PULL_REQUEST' ? { env: UNTRUSTED_CHECKOUT_GIT_ENV } : {});
      const stored = await this.store.updateWorktree(created, 'WORKTREE_CREATED');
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
    const removed = await this.worktrees.removeUntouched(verified, repositoryPath);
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
      const stored = await this.store.updateWorktree(created, 'WORKTREE_CREATED');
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

  async startRun(input: StartRunRequest): Promise<RunRecord> {
    return this.withTaskAction(input.taskId, 'Agent run', async () => {
      await this.awaitAgentProgram(input.taskId, input.settings?.connectionId);
      return this.startRunUnlocked(input);
    });
  }

  private startRunUnlocked(input: StartRunRequest): Promise<RunRecord> {
    return this.withRuntimeOperation(
      async () => {
        await this.assertAgentRuntimeAvailable();
        let task = await this.requireTask(input.taskId);
        this.assertNormalTask(task, 'Agent work');
        // IPC input is untrusted even though the TypeScript contract excludes review.
        const mode = (input.mode ?? 'IMPLEMENTATION') as AgentRunMode;
        if (mode === 'REVIEW') {
          throw new UserFacingError('Start a code review with the review action.');
        }
        if (input.reviewRequest !== undefined) {
          if (mode !== 'IMPLEMENTATION' || !input.instruction?.trim()) throw new Error('A review request starts implementation with its instruction.');
          assertReviewRequestRecord(input.reviewRequest);
        }
        if (task.currentRunId) {
          if (isImplementationRunMode(mode)) {
            await this.awaitPostRunEvidence(task.currentRunId);
          } else {
            await this.ensurePostRunEvidence(task.currentRunId);
          }
          task = await this.requireTask(input.taskId);
        }
        const retryReason = getImplementationRetryReason(task);
        if (retryReason && !isImplementationRunMode(mode)) {
          throw new UserFacingError(retryReason);
        }
        this.assertRuntimeEnabled(task.runtimeId);
        const snapshot = await this.store.snapshot();
        this.assertNoActiveTaskRun(snapshot, task.id, 'starting agent work');
        const existingWorktree = await this.store.getCurrentWorktree(task.id);
        if (!existingWorktree) {
          throw new UserFacingError('Prepare the worktree first.');
        }
        if (existingWorktree.repositoryId !== task.repositoryId) {
          throw new Error('The prepared worktree repository does not match its task.');
        }
        const repository = await this.requireAvailableRepository(task.repositoryId);
        const verifiedWorktree = await this.worktrees.verify(
          existingWorktree,
          repository.path
        );
        const worktree = await this.store.updateWorktree(
          verifiedWorktree,
          'WORKTREE_VERIFIED'
        );
        if (worktree.status !== 'PRESENT') {
          throw new UserFacingError(
            worktree.error ??
              'Prepare or restore the worktree first.'
          );
        }
        return this.startPreparedRun({
          task,
          worktree,
          mode,
          settings: input.settings,
          instruction: input.instruction,
          reviewRequest: input.reviewRequest
        });
      }
    );
  }

  /**
   * The request that starts a turn on existing work, or one sent from the Review
   * tab before the task's first turn, is that turn's authored message: later
   * turns read it from the task's instructions, a review request's items read as
   * a request card, and the agent's answers are read like any follow-up's. It is
   * recorded before the turn starts, under the run ID the turn is admitted with,
   * so a run whose turn then fails to start still carries it. A start refused
   * before any run was admitted leaves no message: no turn carries it, and the
   * request stays where the person wrote it.
   */
  private async startTurnWithMessage(turn: Parameters<AgentOrchestrator['startTurn']>[0], text: string,
    reviewRequest?: ReviewRequestRecord): Promise<RunRecord> {
    const runId = randomUUID();
    const sessionId = randomUUID();
    const record = await this.addInstruction(randomUUID(), turn.task,
      { id: runId, iterationId: turn.iteration.id, worktreeId: turn.worktree.id, sessionId, requestedSettings: turn.settings },
      text, 'FOLLOW_UP', 'SENDING', undefined, undefined, reviewRequest, runId);
    let run: RunRecord;
    try {
      run = await this.agents.startTurn({ ...turn, runId, createSessionId: sessionId });
    } catch (error) {
      await this.store.getRun(runId)
        .then((admitted) => this.settleTurnMessage(record, admitted, error instanceof Error ? error.message : String(error)))
        .catch(() => undefined);
      throw error;
    }
    await this.settleTurnMessage(record, run).catch(() => undefined);
    return run;
  }

  /**
   * The message belongs to the run that was admitted, in the session it runs in;
   * without a run, nothing carries it. A receipt that cannot be written leaves the
   * message sending, which restart recovery settles by the stored run.
   */
  private async settleTurnMessage(record: TaskInstruction, run: RunRecord | undefined, detail?: string): Promise<void> {
    await this.store.updateTaskInstructions(record.taskId, (records) => {
      const index = records.findIndex((item) => item.id === record.id);
      const current = records[index];
      if (!current) throw new Error('Instruction receipt is missing.');
      if (!run) records.splice(index, 1);
      else Object.assign(current, { status: 'SUBMITTED', detail, runId: run.id, sessionId: run.sessionId, updatedAt: new Date().toISOString() });
    });
    this.emitInstructionUpdate(record.taskId);
  }

  private async startPreparedRun(input: {
    task: Task;
    worktree: WorktreeRecord;
    mode?: Exclude<AgentRunMode, 'REVIEW'>;
    settings?: AgentExecutionSettings;
    instruction?: string;
    reviewRequest?: ReviewRequestRecord;
  }): Promise<RunRecord> {
    await this.assertAgentRuntimeAvailable();
    const { task, worktree } = input;
    this.assertRuntimeEnabled(task.runtimeId);
    const iteration = await this.store.getCurrentIteration(task.id);
    if (!iteration) {
      throw new Error('Task iteration was not created.');
    }
    if (iteration.id !== worktree.iterationId) {
      throw new Error('Prepared worktree does not match the current task iteration.');
    }
    const snapshot = await this.refreshEvidenceInternal({ taskId: task.id });
    const mode = input.mode ?? 'IMPLEMENTATION';
    const readOnlyMode = mode === 'ANALYSIS';
    const settings = mergeRunSettings({
      readOnly: readOnlyMode,
      settings: [task.agentSettings, input.settings]
    });
    // An opened pull request may start from the request the person saved for it;
    // an imported checkout always takes the instruction confirmed with its warning.
    const explicitRequest = input.instruction?.trim() || (worktree.ownership === 'EXTERNAL' ? '' : task.prompt.trim());
    if (startsFromExistingWork(task, worktree) && !readOnlyMode && !explicitRequest) {
      throw new UserFacingError('Say what the agent should do.');
    }
    // A turn on another connection or account than the task's open session.
    const handoff = await this.leavesSession(task.currentAgentSessionId, settings);
    const userContext = await readTaskUserContext(this.store, task.id);
    const prompt = handoff
      ? buildHandoffPrompt({
        task, worktree, gitSnapshot: snapshot, evidence: await readHandoffEvidence(this.store, task, worktree, snapshot),
        readOnlyMode, instruction: input.instruction, userContext
      })
      : buildInitialRunPrompt({ task, worktree, settings, readOnlyMode, instruction: input.instruction, userContext });
    assertCompleteRunPrompt(prompt);
    const turn = {
      task,
      iteration,
      worktree,
      mode,
      prompt,
      settings,
      generationKey: snapshot.dirtyFingerprint,
      beforeGitSnapshotId: snapshot.id,
      ...(handoff ? { freshSession: true } : {})
    };
    return input.instruction?.trim() && (input.reviewRequest || startsFromExistingWork(task, worktree))
      ? this.startTurnWithMessage(turn, input.instruction, input.reviewRequest)
      : this.agents.startTurn(turn);
  }

  async saveTaskPrompt(input: SaveTaskPromptRequest): Promise<void> {
    return this.withTaskAction(input.taskId, 'Save task prompt', async () => {
      await this.store.saveTaskPrompt(input);
      this.emitInstructionUpdate(input.taskId);
    });
  }

  async saveTaskAgentDraft(input: SaveTaskAgentDraftRequest): Promise<void> {
    return this.withControlAction(() => this.store.saveTaskAgentDraft(input.taskId, input.text, input.attachmentDraftId));
  }

  async saveTaskReviewDraft(input: SaveTaskReviewDraftRequest): Promise<void> {
    return this.withControlAction(() => this.store.saveTaskReviewDraft(input.taskId, input.draft));
  }

  async queueTaskInstruction(input: QueueTaskInstructionRequest): Promise<TaskInstruction> {
    return this.withTaskAction(input.taskId, 'Queue instruction', async () => {
      const existing = await this.existingInstruction(input.id, input.taskId, input.instruction, 'QUEUE', input);
      if (existing) return existing;
      const { task, run } = await this.requireInstructionTarget(input.taskId, input.runId);
      if (run.status !== 'RUNNING') {
        throw new UserFacingError('The run changed. Review the current action before sending.');
      }
      const instruction = await this.addInstruction(input.id, task, run, input.instruction, 'QUEUE', 'QUEUED', input);
      this.emitInstructionUpdate(task.id);
      return instruction;
    });
  }

  async editTaskInstruction(input: EditTaskInstructionRequest): Promise<void> {
    return this.withTaskAction(input.taskId, 'Edit queued instruction', async () => {
      const text = input.instruction === undefined ? undefined : this.instructionText(input.instruction);
      const detail = await this.store.getTaskDetail(input.taskId);
      const instruction = detail.taskInstructions.find((record) => record.id === input.id);
      if (!instruction || !await this.isPendingInstruction(instruction)) {
        throw new UserFacingError('This message was already sent or removed.');
      }
      // An edit keeps some of the message's own files, never another message's.
      if (input.attachmentIds?.some((id) => !(instruction.attachmentIds ?? []).includes(id))) {
        throw new Error('A message keeps only its own files.');
      }
      if (text !== undefined) {
        await this.validateInstructionAttachments(detail.task,
          detail.runs.find((run) => run.id === instruction.sourceRunId), {
            attachmentDraftId: input.attachmentDraftId,
            attachmentIds: input.attachmentIds ?? instruction.attachmentIds
          });
      }
      await this.store.updateTaskInstructions(input.taskId, (records, addedIds) => {
        const index = records.findIndex((record) => record.id === input.id);
        const instruction = records[index];
        if (!instruction || !['QUEUED', 'HELD', 'FAILED'].includes(instruction.status)) {
          throw new UserFacingError('This message was already sent or removed.');
        }
        if (input.expected !== undefined && instruction.text !== input.expected) throw new UserFacingError('The message changed since it was read.');
        if (text === undefined) records.splice(index, 1);
        else records[index] = { ...instruction, text, attachmentIds: [...(input.attachmentIds ?? instruction.attachmentIds ?? []), ...addedIds], attachmentDraftId: input.attachmentDraftId ?? instruction.attachmentDraftId, updatedAt: new Date().toISOString() };
      }, undefined, input.attachmentDraftId);
      this.emitInstructionUpdate(input.taskId);
    });
  }

  async sendTaskInstruction(input: SendTaskInstructionRequest): Promise<TurnReceipt> {
    return this.withAdmittedTurn(input.taskId, 'Send held instruction', (admit) => this.withRuntimeOperation(async () => {
      const record = (await this.store.getTaskDetail(input.taskId)).taskInstructions.find((item) => item.id === input.id);
      if (!record) throw new UserFacingError('That message is gone.');
      // A Preview message goes to the read-only Preview agent, never to the task's agent.
      if (record.role === 'PREVIEW') throw new UserFacingError('Send this message from the Preview agent.');
      if (!await this.isPendingInstruction(record)) return this.instructionRun(record);
      const { task, run } = await this.requireInstructionTarget(input.taskId, input.runId);
      assertContinuable(run);
      if (record.iterationId !== task.currentIterationId || record.worktreeId !== task.currentWorktreeId) {
        throw new UserFacingError('This message was for an earlier worktree. Remove it and write a new one.');
      }
      await this.holdTaskQueue(task.id, 'Send the other messages when you are ready.');
      const claimed = await this.claimInstruction(record, run, false);
      this.emitInstructionUpdate(task.id);
      admit({ taskId: task.id, runId: claimed.runId! });
      return this.deliverInstruction(claimed, () => claimed.mode === 'RETRY'
        ? this.retryRunUnlocked({ taskId: task.id, runId: run.id, instruction: claimed.text, strategy: 'SAME_SESSION' }, claimed.runId)
        : this.continueRunUnlocked({ taskId: task.id, runId: run.id, instruction: claimed.text }, claimed.runId));
    }));
  }

  private async isPendingInstruction(record: TaskInstruction): Promise<boolean> {
    // Questions in Ask are answered by their own runs; they never become instructions
    // for the task's agent.
    if (record.role === 'SIDE') return false;
    return ['QUEUED', 'HELD'].includes(record.status) ||
      (record.status === 'FAILED' && record.mode !== 'STEER' && record.runId !== undefined && !await this.store.getRun(record.runId));
  }

  private async validateInstructionAttachments(task: Task, run: Pick<RunRecord, 'requestedSettings'> | undefined, files: InstructionAttachments,
    settings?: AgentExecutionSettings): Promise<void> {
    const records = await this.store.getTaskAttachments(task.id);
    const selectedIds = new Set([...(task.initialAttachmentIds ?? []), ...(files.attachmentIds ?? [])]);
    const selected = records.filter((file) => selectedIds.has(file.id));
    if (selected.length !== selectedIds.size) throw new Error('A selected attachment does not belong to this task.');
    const draft = files.attachmentDraftId ? await this.store.listAttachmentDraft(files.attachmentDraftId) : undefined;
    const attachments = [...selected, ...(draft?.attachments ?? [])];
    if (attachments.length > ATTACHMENT_MAX_COUNT || attachments.reduce((sum, file) => sum + file.byteCount, 0) > ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new UserFacingError('The message and initial prompt can include at most 10 files, totaling no more than 20 MB.');
    }
    if (attachments.length === 0) return;
    await prepareTaskCreationSettings(this.runtimeRegistry.require(task.runtimeId),
      { ...task.agentSettings, ...run?.requestedSettings, ...settings, runtimeId: task.runtimeId }, attachments,
      this.browserDevAgentBoundary);
  }

  private instructionText(text: string): string {
    if (typeof text !== 'string' || !text.trim() || text.length > TASK_INSTRUCTION_MAX_LENGTH) {
      throw new UserFacingError(`Write an instruction of at most ${TASK_INSTRUCTION_MAX_LENGTH.toLocaleString()} characters.`);
    }
    return text.trim();
  }

  private async requireInstructionTarget(taskId: string, runId: string) {
    const task = await this.requireNormalTask(taskId, 'Agent instruction');
    const run = await this.requireRunForTask(runId, taskId);
    if (!isImplementationRunMode(run.mode) || task.currentRunId !== run.id ||
        task.currentIterationId !== run.iterationId || task.currentWorktreeId !== run.worktreeId ||
        ['DONE', 'CANCELED', 'ARCHIVED'].includes(task.workflowPhase)) {
      throw new UserFacingError('The task changed. Open its current implementation before sending.');
    }
    return { task, run };
  }

  private async existingInstruction(id: string, taskId: string, text: string, mode: TaskInstruction['mode'], files?: import('../../shared/contracts').InstructionAttachments) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
      throw new Error('A valid instruction ID is required.');
    }
    const record = (await this.store.getTaskDetail(taskId)).taskInstructions.find((item) => item.id === id);
    if (record && (record.text !== this.instructionText(text) || record.mode !== mode || record.attachmentDraftId !== files?.attachmentDraftId)) {
      throw new Error('This instruction ID has already been used for different content.');
    }
    return record;
  }

  /**
   * Adds a message written against `run`. One being sent names the run that carries
   * it: a live instruction joins `run`, and any other message starts a new run,
   * under `reservedRunId` when the caller reserved one.
   */
  private async addInstruction(id: string, task: Task, run: Pick<RunRecord, 'id' | 'iterationId' | 'worktreeId' | 'sessionId' | 'requestedSettings'>,
    text: string, mode: TaskInstruction['mode'], status: TaskInstruction['status'], files?: InstructionAttachments, settings?: AgentExecutionSettings,
    reviewRequest?: ReviewRequestRecord, reservedRunId?: string): Promise<TaskInstruction> {
    const trimmed = this.instructionText(text);
    if (files?.attachmentDraftId || files?.attachmentIds?.length) await this.validateInstructionAttachments(task, run, files, settings);
    return this.store.updateTaskInstructions(task.id, (records, addedIds) => {
      if (records.some((item) => item.id === id)) throw new Error('Instruction already exists.');
      if (status === 'QUEUED' && records.filter((item) => ['QUEUED', 'HELD'].includes(item.status)).length >= TASK_INSTRUCTION_QUEUE_LIMIT) {
        throw new UserFacingError(`Keep at most ${TASK_INSTRUCTION_QUEUE_LIMIT} queued messages.`);
      }
      if (records.length >= TASK_MESSAGE_HISTORY_LIMIT) {
        throw new UserFacingError('This task holds no more messages. Start a new task.');
      }
      const now = new Date().toISOString();
      const record: TaskInstruction = {
        id, taskId: task.id, iterationId: run.iterationId, worktreeId: run.worktreeId,
        sourceRunId: run.id, sessionId: run.sessionId,
        order: Math.max(0, ...records.map((item) => item.order)) + 1,
        attachmentDraftId: files?.attachmentDraftId, attachmentIds: [...(files?.attachmentIds ?? []), ...addedIds],
        text: trimmed, mode, status, createdAt: now, updatedAt: now,
        ...(reviewRequest ? { reviewRequest } : {}),
        ...(status === 'SENDING' ? { runId: reservedRunId ?? (mode === 'STEER' ? run.id : randomUUID()) } : {})
      };
      records.push(record);
      return record;
    }, status === 'QUEUED' ? trimmed : undefined, files?.attachmentDraftId);
  }

  private async claimInstruction(record: TaskInstruction, source: RunRecord, automatic: boolean): Promise<TaskInstruction> {
    return this.store.updateTaskInstructions(record.taskId, (records) => {
      const pending = records.find((item) => item.id === record.id);
      if (!pending || !(automatic ? pending.status === 'QUEUED' : ['QUEUED', 'HELD', 'FAILED'].includes(pending.status))) {
        throw new UserFacingError('That message is no longer queued.');
      }
      const runId = pending.status === 'FAILED' ? pending.runId! : randomUUID();
      Object.assign(pending, { status: 'SENDING', sourceRunId: source.id, runId,
        detail: undefined, updatedAt: new Date().toISOString() });
      // Advance only the same FIFO chain. Other queues stay held under their original owner.
      if (automatic) for (const next of records) {
        if (next.status === 'QUEUED' && next.sourceRunId === source.id && next.sessionId === source.sessionId) {
          next.sourceRunId = runId;
          next.updatedAt = pending.updatedAt;
        }
      }
      return pending;
    });
  }

  private async instructionRun(record: TaskInstruction): Promise<RunRecord> {
    const run = record.runId ? await this.store.getRun(record.runId) : undefined;
    if (!run) throw new UserFacingError(record.detail ?? 'This message was not sent. Write it again.');
    return run;
  }

  private async deliverInstruction(record: TaskInstruction, deliver: () => Promise<RunRecord>): Promise<RunRecord> {
    try {
      const run = await deliver();
      await this.setInstructionReceipt(record, 'SUBMITTED', undefined, run.id);
      if (run.id !== record.runId || run.sessionId !== record.sessionId) {
        await this.holdTaskQueue(record.taskId, 'The conversation changed. Check the queued messages.');
      }
      return run;
    } catch (error) {
      const admitted = record.runId ? await this.store.getRun(record.runId) : undefined;
      await this.setInstructionReceipt(record, admitted ? 'SUBMITTED' : 'FAILED', (error instanceof Error ? error.message : String(error)), record.runId, false);
      await this.holdTaskQueue(record.taskId, 'The message could not be sent. Check the queued messages.');
      throw error;
    }
  }

  private async setInstructionReceipt(record: TaskInstruction, status: TaskInstruction['status'], detail?: string, runId = record.runId, clearDraft = true) {
    await this.store.updateTaskInstructions(record.taskId, (records) => {
      const current = records.find((item) => item.id === record.id);
      if (!current) throw new Error('Instruction receipt is missing.');
      Object.assign(current, { status, detail, runId, updatedAt: new Date().toISOString() });
    }, clearDraft && status === 'SUBMITTED' && record.mode !== 'QUEUE' ? record.text : undefined);
    this.emitInstructionUpdate(record.taskId);
  }

  private async holdTaskQueue(taskId: string, detail: string): Promise<void> {
    const pending = (await this.store.getTaskDetail(taskId)).taskInstructions.some((item) => item.role !== 'PREVIEW' && item.status === 'QUEUED');
    if (!pending) return;
    await this.store.updateTaskInstructions(taskId, (records) => {
      for (const record of records) if (record.role !== 'PREVIEW' && record.status === 'QUEUED') {
        Object.assign(record, { status: 'HELD', detail, updatedAt: new Date().toISOString() });
      }
    });
    this.emitInstructionUpdate(taskId);
  }

  private emitInstructionUpdate(taskId: string): void {
    this.events.emit({ type: 'task.updated', taskId, payload: { instructionsChanged: true }, at: new Date().toISOString() });
  }

  private async recoverTaskInstructions(): Promise<void> {
    const snapshot = await this.store.snapshot();
    const taskIds = new Set(snapshot.taskInstructions.filter((item) => ['QUEUED', 'SENDING'].includes(item.status)).map((item) => item.taskId));
    for (const taskId of taskIds) {
      await this.store.updateTaskInstructions(taskId, (records) => {
        for (const record of records) {
          if (record.status === 'QUEUED') {
            Object.assign(record, { status: 'HELD', detail: 'Task Monki restarted. Send this message when you are ready.' });
          } else if (record.status === 'SENDING') {
            const admitted = snapshot.runs.some((run) => run.id === record.runId);
            Object.assign(record, record.mode === 'STEER'
              ? { status: 'UNCERTAIN', detail: 'Task Monki closed while sending. Check the conversation before you send it again.' }
              : { status: admitted ? 'SUBMITTED' : 'FAILED', detail: admitted ? undefined : 'Task Monki closed before this message was sent.' });
          }
        }
      });
    }
  }

  private async dispatchTaskQueue(runId: string): Promise<void> {
    const run = await this.store.getRun(runId);
    if (!run || !isImplementationRunMode(run.mode)) return;
    const waiting = (await this.store.getTaskDetail(run.taskId)).taskInstructions.some((item) => item.status === 'QUEUED' && item.sourceRunId === runId);
    if (!waiting) return;
    try {
      await this.withRuntimeOperation(async () => {
        await this.withQueuedTaskAction(run.taskId, 'Queued instruction', async () => {
          await this.ensurePostRunEvidence(runId);
          const detail = await this.store.getTaskDetail(run.taskId);
          const next = detail.taskInstructions.filter((item) => item.status === 'QUEUED' && item.sourceRunId === runId).sort((a, b) => a.order - b.order)[0];
          if (!next) return;
          const current = detail.runs.find((item) => item.id === runId);
          if (!current || current.status !== 'COMPLETED' || !current.afterGitSnapshotId ||
              current.recoveryState === 'REQUIRES_USER_ACTION' || next.sourceRunId !== runId ||
              next.sessionId !== current.sessionId || next.iterationId !== detail.task.currentIterationId ||
              next.worktreeId !== detail.task.currentWorktreeId || detail.task.currentRunId !== runId ||
              getImplementationRetryReason(detail.task) || !['IN_PROGRESS', 'REVIEW'].includes(detail.task.workflowPhase) ||
              detail.runs.some((item) =>
                ACTIVE_AGENT_RUN_STATUSES.has(item.status) && runHoldsTaskWorktree(item, detail.taskInstructions)) ||
              detail.interactionRequests.some((item) => ['PENDING', 'RESPONDING'].includes(item.status))) {
            await this.holdTaskQueue(run.taskId, 'The run stopped. Send each message when you are ready.');
            return;
          }
          const claimed = await this.claimInstruction(next, current, true);
          await this.deliverInstruction(claimed, () => this.continueRunUnlocked({
            taskId: run.taskId, runId, instruction: claimed.text
          }, claimed.runId));
        });
      });
    } catch (error) {
      await this.holdTaskQueue(run.taskId, (error instanceof Error ? error.message : String(error))).catch(() => undefined);
    }
  }

  async cancelRun(input: CancelRunRequest): Promise<void> {
    return this.withRuntimeOperation(async () => {
      const run = await this.store.getRun(input.runId);
      if (!run) return;
      await this.holdTaskQueue(run.taskId, 'Stopped. Send each message when you are ready.');
      const cancelCurrentRun = async () => {
        const current = await this.store.getRun(input.runId);
        if (!current || current.taskId !== run.taskId) return;
        await this.agents.interruptRun(current.id);
      };
      const activeTaskAction = this.taskActionLocks.get(run.taskId);
      if (
        activeTaskAction &&
        (run.status === 'QUEUED' || run.status === 'STARTING')
      ) {
        await cancelCurrentRun();
        return;
      }
      return this.withTaskAction(run.taskId, 'Agent cancellation', async () => {
        await cancelCurrentRun();
      });
    });
  }

  async steerRun(input: SteerRunRequest): Promise<void> {
    if (input.attachmentDraftId || input.attachmentIds?.length) throw new UserFacingError('Files cannot join a running response. Queue the message instead.');
    return this.withTaskAction(input.taskId, 'Agent steering', () => this.withRuntimeOperation(async () => {
      const id = input.clientMessageId ?? randomUUID();
      const existing = await this.existingInstruction(id, input.taskId, input.instruction, 'STEER');
      if (existing) {
        if (existing.status === 'SUBMITTED') return;
        throw new UserFacingError(existing.detail ?? 'It is not clear whether the agent got this. Check the conversation before you send it again.');
      }
      const { task, run } = await this.requireInstructionTarget(input.taskId, input.runId);
      if (run.status !== 'RUNNING') throw new UserFacingError('The agent is no longer working.');
      const snapshot = await this.store.snapshot();
      const worktree = snapshot.worktrees.find((candidate) => candidate.id === run.worktreeId);
      const record = await this.addInstruction(id, task, run, input.instruction, 'STEER', 'SENDING');
      try {
        await this.agents.steerRun(run.id, buildSteerInstruction({
          instruction: record.text, worktreePath: worktree?.worktreePath
        }), id);
      } catch (error) {
        await this.setInstructionReceipt(record, error instanceof AgentMutationAmbiguousError ? 'UNCERTAIN' : 'FAILED',
          error instanceof Error ? error.message : String(error));
        if (error instanceof AgentMutationAmbiguousError) await this.holdTaskQueue(task.id, 'The message may not have arrived.');
        throw error;
      }
      await this.setInstructionReceipt(record, 'SUBMITTED');
    }));
  }

  /**
   * The person's latest request after a review, and the agent's answer to each item
   * as its finished reply states them. A reply still running, or without the block,
   * answers nothing.
   */
  private async reviewRound(taskId: string, reviewRunId: string): Promise<{ record: ReviewRequestRecord; answers: ReviewResponseAnswer[] } | undefined> {
    const detail = await this.store.getTaskDetail(taskId);
    const instruction = latestReviewRequest(detail.taskInstructions, reviewRunId);
    if (!instruction?.reviewRequest) return undefined;
    const run = detail.runs.find((candidate) => candidate.id === instruction.runId);
    const reply = run?.status === 'COMPLETED' ? await runReplyText(run, (id) => this.agentRuntimeStore.readArtifact(id)) : '';
    return { record: instruction.reviewRequest, answers: reply ? parseReviewResponse(reply, instruction.reviewRequest).answers : [] };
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
      if (await this.leavesSession(run.sessionId, followUpSettings(task, run, undefined, false))) return;
      await this.agents.warmSession(run.runtimeId, run.sessionId);
    })).catch((error: unknown) => this.log?.(`Warming task ${input.taskId}'s agent did not finish: ${error instanceof Error ? error.message : String(error)}`));
  }

  async continueRun(input: ContinueRunRequest): Promise<TurnReceipt> {
    return this.withAdmittedTurn(input.taskId, 'Agent follow-up', (admit) => this.withRuntimeOperation(() =>
      this.submitAuthoredTurn(input, 'FOLLOW_UP', (runId) => this.continueRunUnlocked(input, runId), admit)));
  }

  private async continueRunUnlocked(input: ContinueRunRequest, reservedRunId?: string): Promise<RunRecord> {
    await this.assertAgentRuntimeAvailable();
    await this.awaitPostRunEvidence(input.runId);
    const { task, run, iteration, worktree } = await this.requireContinuationContext(
      input.taskId,
      input.runId
    );
    this.assertNormalTask(task, 'Agent follow-up');
    this.assertRuntimeEnabled(task.runtimeId);
    const snapshot = await this.store.snapshot();
    assertContinuable(run);
    this.assertNoActiveTaskRun(snapshot, task.id, 'starting follow-up work', {
      exceptRunId: run.id
    });
    const gitSnapshot = await this.refreshEvidenceInternal({ taskId: task.id });
    const settings = followUpSettings(task, run, input.settings, false);
    const handoff = await this.leavesSession(run.sessionId, settings);
    const userContext = await readTaskUserContext(this.store, task.id);
    const prompt = handoff
      ? buildHandoffPrompt({
        task, worktree, gitSnapshot, evidence: await readHandoffEvidence(this.store, task, worktree, gitSnapshot), instruction: input.instruction, userContext
      })
      : buildContinuationPrompt({ userContext, task, worktree, run, gitSnapshot, instruction: input.instruction });
    assertCompleteRunPrompt(prompt);
    await this.agents.resolveRecoveryRunForReplacement(run.id);
    return this.agents.startTurn({
      runId: reservedRunId,
      task,
      iteration,
      worktree,
      ...(handoff ? { freshSession: true } : { sessionId: run.sessionId }),
      mode: 'FOLLOW_UP',
      prompt,
      settings,
      generationKey: gitSnapshot.dirtyFingerprint,
      beforeGitSnapshotId: gitSnapshot.id,
      continuedFromRunId: run.id
    });
  }

  async retryRun(input: RetryRunRequest): Promise<TurnReceipt> {
    if (input.strategy === 'FORK' && (input.attachmentDraftId || input.attachmentIds?.length)) throw new UserFacingError('Send these files in a message first.');
    return this.withAdmittedTurn(input.taskId, 'Agent retry', (admit) => this.withRuntimeOperation(async () => {
      if (input.strategy === 'FORK') {
        await this.holdTaskQueue(input.taskId, 'A fork was started. Check the queued messages.');
        return this.retryRunUnlocked(input);
      }
      return this.submitAuthoredTurn(input, 'RETRY', (runId) => this.retryRunUnlocked(input, runId), admit);
    }));
  }

  private async retryRunUnlocked(input: RetryRunRequest, reservedRunId?: string): Promise<RunRecord> {
    await this.assertAgentRuntimeAvailable();
    await this.awaitPostRunEvidence(input.runId);
    const { task, run, iteration, worktree } = await this.requireContinuationContext(
      input.taskId,
      input.runId
    );
    this.assertNormalTask(task, 'Agent retry');
    this.assertRuntimeEnabled(task.runtimeId);
    const snapshot = await this.store.snapshot();
    this.assertNoActiveTaskRun(snapshot, task.id, 'retrying agent work', {
      exceptRunId: run.id
    });
    if (input.strategy === 'FORK') {
      assertForkable(run);
      await this.agents.resolveRecoveryRunForReplacement(run.id);
      return this.startForkedAlternative({
        sourceTaskId: task.id,
        sourceRun: run,
        sourceWorktree: worktree,
        instruction: input.instruction,
        settings: input.settings
      });
    }
    assertRetryable(run, Boolean(getImplementationRetryReason(task)));
    const gitSnapshot = await this.refreshEvidenceInternal({ taskId: task.id });
    const settings = followUpSettings(task, run, input.settings, false);
    const handoff = await this.leavesSession(run.sessionId, settings);
    const userContext = await readTaskUserContext(this.store, task.id);
    // A retry's guidance is its message.
    const prompt = handoff
      ? buildHandoffPrompt({
        task, worktree, gitSnapshot, evidence: await readHandoffEvidence(this.store, task, worktree, gitSnapshot), instruction: input.instruction, userContext
      })
      : buildRetryPrompt({ userContext, task, worktree, run, gitSnapshot, instruction: input.instruction });
    assertCompleteRunPrompt(prompt);
    await this.agents.resolveRecoveryRunForReplacement(run.id);
    return this.agents.startTurn({
      runId: reservedRunId,
      task,
      iteration,
      worktree,
      ...(handoff ? { freshSession: true } : { sessionId: run.sessionId }),
      mode: 'RETRY',
      prompt,
      settings,
      generationKey: gitSnapshot.dirtyFingerprint,
      beforeGitSnapshotId: gitSnapshot.id,
      retryOfRunId: run.id
    });
  }

  private async submitAuthoredTurn(input: ContinueRunRequest, mode: 'FOLLOW_UP' | 'RETRY',
    start: (reservedRunId?: string) => Promise<RunRecord>, admit: (receipt: TurnReceipt) => void): Promise<RunRecord> {
    const id = input.clientMessageId ?? randomUUID();
    if ((input.attachmentDraftId || input.attachmentIds?.length) && !input.instruction?.trim()) throw new UserFacingError('Write a message to send with these files.');
    if (input.reviewRequest !== undefined) {
      if (mode !== 'FOLLOW_UP' || !input.instruction?.trim()) throw new Error('A review request is sent as a follow-up message.');
      assertReviewRequestRecord(input.reviewRequest);
    }
    const existing = input.instruction?.trim()
      ? await this.existingInstruction(id, input.taskId, input.instruction, mode, input)
      : undefined;
    if (existing && (existing.status !== 'FAILED' || (existing.runId && await this.store.getRun(existing.runId)))) {
      return this.instructionRun(existing);
    }
    const { task, run } = await this.requireInstructionTarget(input.taskId, input.runId);
    if (existing && (!existing.runId || existing.sourceRunId !== run.id || existing.sessionId !== run.sessionId ||
        existing.iterationId !== task.currentIterationId || existing.worktreeId !== task.currentWorktreeId)) {
      throw new UserFacingError('This message was for an earlier conversation. Write a new one.');
    }
    await this.holdTaskQueue(task.id, 'A new turn was requested. Send the other messages when you are ready.');
    if (!input.instruction?.trim()) return start();
    // A failed admission has no provider turn to replay; reuse its owned files and reserved run ID.
    const record = existing ? await this.store.updateTaskInstructions(task.id, (records) => {
      const current = records.find((item) => item.id === existing.id)!;
      Object.assign(current, { status: 'SENDING', detail: undefined, updatedAt: new Date().toISOString() });
      return current;
    }) : await this.addInstruction(id, task, run, input.instruction, mode, 'SENDING', input, input.settings, input.reviewRequest);
    // The message is the host's now: every client shows it while its turn starts, and its sender hears.
    this.emitInstructionUpdate(task.id);
    admit({ taskId: task.id, runId: record.runId! });
    return this.deliverInstruction(record, () => start(record.runId));
  }

  private async startForkedAlternative(input: {
    sourceTaskId: string;
    sourceRun: RunRecord;
    sourceWorktree: WorktreeRecord;
    instruction?: string;
    settings?: AgentExecutionSettings;
  }): Promise<RunRecord> {
    const sourceTask = await this.requireTask(input.sourceTaskId);
    const alternativeNumber = (sourceTask.forkedAlternativeTaskIds?.length ?? 0) + 1;
    const runtimeId = input.settings?.runtimeId ?? sourceTask.runtimeId;
    this.assertRuntimeEnabled(runtimeId);
    // An alternative continues the turn it forks, as a retry does: on that turn's model and effort.
    const alternativeSettings: AgentExecutionSettings = {
      ...followUpSettings(sourceTask, input.sourceRun, input.settings, false),
      runtimeId
    };
    const adapter = this.runtimeRegistry.require(runtimeId);
    await this.assertRuntimeAllowedInCurrentSurface(adapter);
    const sourceAttachments = (await this.store.getTaskAttachments(sourceTask.id)).filter((attachment) =>
      input.sourceRun.attachmentSelection.some((selected) => selected.attachmentId === attachment.id));
    const resolvedAlternativeSettings = await prepareTaskCreationSettings(
      adapter,
      alternativeSettings,
      sourceAttachments,
      this.browserDevAgentBoundary
    );
    const alternativePrompt = buildForkAlternativeTaskPrompt({
      userContext: await readTaskUserContext(this.store, sourceTask.id, { throughRunId: input.sourceRun.id }),
      task: sourceTask,
      run: input.sourceRun,
      worktree: input.sourceWorktree,
      instruction: input.instruction
    });
    assertCompleteRunPrompt(alternativePrompt);
    const alternativeTask = await this.store.createForkedAlternativeTask({
      title: `Alternative #${alternativeNumber}: ${sourceTask.title}`,
      prompt: alternativePrompt,
      repositoryId: sourceTask.repositoryId,
      runtimeId,
      agentSettings: resolvedAlternativeSettings,
      sourceTaskId: sourceTask.id,
      sourceRunId: input.sourceRun.id
    });
    try {
      const spec = this.worktrees.buildSpecFromBase(alternativeTask, {
        baseRef: input.sourceWorktree.baseRef,
        baseSha: input.sourceWorktree.baseSha
      });
      const alternativeWorktree = await this.createAndPrepareWorktree(alternativeTask, spec);
      return await this.startPreparedRun({
        task: alternativeTask,
        worktree: alternativeWorktree,
        mode: 'IMPLEMENTATION',
        settings: resolvedAlternativeSettings
      });
    } catch (error) {
      await this.markForkedAlternativeSetupFailed(alternativeTask.id, error);
      throw error;
    }
  }

  private async markForkedAlternativeSetupFailed(
    taskId: string,
    error: unknown
  ): Promise<void> {
    const reason = `Fork alternative setup failed: ${error instanceof Error ? error.message : String(error)}`;
    try {
      await this.store.transitionTask(taskId, 'BLOCKED', reason);
    } catch {
      // Preserve the original setup failure for the caller.
    }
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

  async startReview(input: StartReviewRequest): Promise<RunRecord> {
    return this.withTaskAction(input.taskId, 'Agent review', () =>
      this.withRuntimeOperation(async () => {
        await this.assertAgentRuntimeAvailable();
        let task = await this.requireTask(input.taskId);
        this.assertNormalTask(task, 'Agent review');
        const runId = input.runId ?? task.currentRunId;
        if (runId) await this.ensurePostRunEvidence(runId);
        task = await this.requireTask(input.taskId);
        const implementationRetryReason = getImplementationRetryReason(task);
        if (implementationRetryReason) {
          throw new UserFacingError(implementationRetryReason);
        }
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
          (run && (run.id !== task.currentRunId || !isImplementationRunMode(run.mode) || run.status !== 'COMPLETED')) ||
          // Both review phases hold a review: In review is Review with a pull request open.
          (task.workflowPhase !== 'REVIEW' && task.workflowPhase !== 'IN_REVIEW' &&
            !(importedBeforeFirstRun && task.workflowPhase === 'IN_PROGRESS'))
        ) {
          throw new UserFacingError(
            'The last run did not finish. Continue or retry it first.'
          );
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
          await this.holdTaskQueue(task.id, 'The review started. Check the queued messages.');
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
              instructions: `Review all committed changes from ${worktree.baseSha} to HEAD. Also review staged, unstaged, and untracked changes.`
            },
            settings,
            generationKey: gitSnapshot.dirtyFingerprint,
            beforeGitSnapshotId: gitSnapshot.id,
            ...(reviewedTree
              ? { reviewedCode: { tree: reviewedTree, ...(changeIndex?.status === 'READY' ? { changeIndex: changeIndex.text } : {}) } }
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
      const tree = await this.reviewSnapshots.capture(worktreePath);
      if ((await inspectGitWorkingTreeFingerprint(worktreePath)) !== gitSnapshot.dirtyFingerprint) return undefined;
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
    return this.reviewSnapshots.changesSince(worktree.worktreePath, task.id, review.id, recordedTree);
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

  /** A capture of the task with its base, its head and the worktree it was taken in, while that worktree is present. */
  private async requireCaptureOfTask(input: ReadTaskCommitsRequest, action: string) {
    const task = await this.requireNormalTask(input.taskId, action);
    const snapshot = typeof input.gitSnapshotId === 'string' ? await this.store.getGitSnapshot(task.id, input.gitSnapshotId) : undefined;
    if (!snapshot) throw new Error('This capture is not part of the task.');
    const worktree = await this.store.getWorktree(snapshot.worktreeId);
    return worktree?.status === 'PRESENT' && snapshot.baseSha && snapshot.headSha
      ? { worktreePath: worktree.worktreePath, base: snapshot.baseSha, head: snapshot.headSha }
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

  askSideQuestion(input: AskSideQuestionRequest): Promise<TaskInstruction> {
    this.assertAgentProviderAvailable();
    // A control action, not a task action: preparing a snapshot must not hold the task
    // lock, so the implementation agent stays controllable meanwhile.
    return this.withControlAction(async () => {
      await this.requireNormalTask(input.taskId, 'Side question');
      return this.sideQuestions.ask(input);
    });
  }

  stopSideQuestion(input: StopSideQuestionRequest): Promise<void> {
    return this.withControlAction(() => this.sideQuestions.stop(input));
  }

  endSideThread(input: EndSideThreadRequest): Promise<void> {
    return this.withControlAction(() => this.sideQuestions.endThread(input));
  }

  /**
   * A side question goes to the task's own runtime and model: the task settings with
   * the latest implementation run's selection, made read-only with approval policy never.
   */
  private sideQuestionSettings(detail: TaskDetailSnapshot, choice?: SideQuestionModelChoice): AgentExecutionSettings {
    // A chosen model answers on its own terms: nothing of the task's model carries over.
    if (choice) return mergeRunSettings({ readOnly: true, settings: [choice] });
    const latestImplementation = detail.runs
      .filter((run) => isImplementationRunMode(run.mode) && run.runtimeId === detail.task.runtimeId)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .at(-1);
    return mergeRunSettings({
      readOnly: true,
      settings: [
        detail.task.agentSettings,
        latestImplementation ? withoutConnection(latestImplementation.requestedSettings) : undefined,
        { runtimeId: detail.task.runtimeId }
      ]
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

  respondToInteraction(input: RespondToInteractionRequest) {
    return this.withTaskAction(input.taskId, 'Interaction response', () =>
      this.withRuntimeOperation(() => this.agents.respondToInteraction(input))
    );
  }

  shutdown(): Promise<void> {
    if (this.shutdownWork) return this.shutdownWork;
    if (this.lifecycleState === 'STOPPED') return Promise.resolve();
    this.lifecycleState = 'SHUTTING_DOWN';
    const runtimeDrain = this.runtimeOperations.close();
    const promptRefinementShutdown = this.promptRefiner.beginShutdown();
    this.previewRecipeGenerator.shutdown();
    clearInterval(this.gitWatch);
    const downloadsShutdown = this.downloads?.shutdown() ?? Promise.resolve();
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
      [...pendingRuntimeOperations, downloadsShutdown],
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
      await settleOwnedWork(this.discourseHost?.beginShutdown()),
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
        settleOwnedWork(this.discourseHost?.closeStores()),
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

  private requireDiscourseService(): DiscourseService {
    if (!this.discourseHost) {
      throw new Error('Discourse storage is not configured for this Task Monki service.');
    }
    return this.discourseHost.service;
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

  saveApplicationPreviewFile: HostOperations['saveApplicationPreviewFile'] = input => this.withApplicationMutation(input.taskId, 'configure', async () =>
    this.applications.saveFile(await this.applicationWorktree(input.taskId), input.original, input.text));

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

  sendPreviewAgentMessage(input: SendPreviewAgentMessageRequest): Promise<TaskInstruction> {
    this.assertPreviewEnabled();
    this.assertAgentProviderAvailable();
    return this.withTaskAction(input.taskId, 'Preview agent message', () =>
      this.withRuntimeOperation(async () => {
        const task = await this.requireRepositoryPreviewTask(input.taskId, 'Preview agent');
        // A Design turn edits the workspace the read-only analysis compares against.
        if (task.kind === 'DESIGN' && designRunActive(task.currentRunId ? await this.store.getRun(task.currentRunId) : undefined)) {
          throw new UserFacingError('Wait for the Design turn to finish.');
        }
        return this.previewAgent.send(input);
      })
    );
  }

  stopPreviewAgent(input: StopPreviewAgentRequest): Promise<void> {
    this.assertPreviewEnabled();
    return this.withTaskAction(input.taskId, 'Preview agent stop', () =>
      this.withRuntimeOperation(() => this.previewAgent.stop(input.taskId))
    );
  }

  /**
   * Sends the next queued Preview message once its turn has ended. A turn that changed the
   * worktree, or could not be checked, fails and holds the queue with the reason, as does
   * any error here: no message waits behind a finished turn.
   */
  private async dispatchPreviewAgentQueue(runId: string): Promise<void> {
    const run = await this.store.getRun(runId).catch(() => undefined);
    if (!run || run.mode !== 'PREVIEW') return;
    try {
      await this.withRuntimeOperation(async () => {
        await this.withQueuedTaskAction(run.taskId, 'Preview agent completion', async () => {
          const integrityFailure = await this.agents.verifyPreviewRepositoryBoundary(runId);
          if (integrityFailure) {
            this.previewRecipeGenerator.discard(run.taskId);
            this.events.emit({ type: 'preview.recipe-generation.updated', taskId: run.taskId,
              payload: this.previewRecipeGenerator.get(run.taskId), at: new Date().toISOString() });
            await this.previewAgent.hold(run.taskId, `${integrityFailure} Send each message when you are ready.`);
          } else {
            await this.previewAgent.dispatch(runId);
          }
          this.events.emit({ type: 'run.state.updated', taskId: run.taskId, runId, payload: {}, at: new Date().toISOString() });
        });
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.previewAgent.hold(run.taskId, `${reason} Send each message when you are ready.`).catch(() => undefined);
    }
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
      const latest = previewRuns.sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
      if (latest) await this.agents.assertPreviewRepositoryUnchanged(latest.id);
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
      }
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
    const snapshot = external ? {
      ...await inspectExistingWorkSnapshot(storedWorktree),
      taskId: task.id, iterationId: storedWorktree.iterationId, worktreeId: storedWorktree.id
    } : await inspectGitSnapshot(storedWorktree, { pullRequestHead: await this.pullRequestHead(task) });
    if (options.persistOnlyIfChanged) {
      const latest = await this.store.getLatestGitSnapshot(task.id);
      if (latest?.iterationId === storedWorktree.iterationId && sameGitObservation(latest, snapshot)) {
        return latest;
      }
    }
    const diffEvidence = external
      ? (await captureExistingWorkEvidence(storedWorktree, snapshot)).diffEvidence
      : await buildDiffEvidence(storedWorktree);
    const storedSnapshot = await this.store.recordGitSnapshot(snapshot, diffEvidence);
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

  async createDeliveryCommit(input: CreateDeliveryCommitRequest): Promise<GitSnapshotRecord> {
    return this.withTaskAction(input.taskId, 'Delivery', () =>
      this.createDeliveryCommitUnlocked(input)
    );
  }

  private async createDeliveryCommitUnlocked(
    input: CreateDeliveryCommitRequest
  ): Promise<GitSnapshotRecord> {
    const task = await this.requireTaskWithPostRunEvidence(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    this.assertImplementationOutcomeReady(task);
    const snapshot = await this.store.snapshot();
    this.assertNoActiveTaskRun(snapshot, task.id, 'creating a delivery commit');
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership === 'EXTERNAL') {
      throw new UserFacingError('Commit your changes in your editor or in Git first.');
    }
    const latestGit = await this.refreshEvidenceInternal({ taskId: task.id });
    if (
      latestGit.status === 'CONFLICTED' ||
      latestGit.status === 'DIVERGED' ||
      latestGit.status === 'UNAVAILABLE' ||
      latestGit.status === 'UNKNOWN'
    ) {
      throw new UserFacingError('Git cannot commit now. Finish the merge or rebase, or refresh the checkout.');
    }
    if (latestGit.workingDiffFileCount === 0 && latestGit.stagedCount === 0 && latestGit.untrackedCount === 0) {
      throw new UserFacingError('There is nothing to commit.');
    }
    return this.commitWorktree(task, worktree, 'TASK');
  }

  /**
   * Commits everything in a managed worktree as Task Monki's own commit: the
   * task's changes, or a merge Git stopped on once its conflicts are resolved.
   * Callers check the Git state first; a diverged branch is exactly when a
   * merge is needed. A task commit carries a review of its tree over to the
   * commit. A merge commit does not: it holds commits no review here has read.
   */
  private async commitWorktree(task: Task, worktree: WorktreeRecord, kind: 'TASK' | 'MERGE'): Promise<GitSnapshotRecord> {
    // Task Monki commits on the task's own branch, never on whatever the worktree has out since.
    if (worktree.ownership === 'MANAGED') await assertTaskBranchCheckedOut(worktree);
    const options = await this.commitOptions(task, worktree);
    await git(worktree.worktreePath, ['add', '-A'], options);
    if (kind === 'MERGE') {
      // The message the merge wrote, without Git's comment lines naming the conflicts.
      await git(worktree.worktreePath, ['commit', '--no-edit', '--cleanup=strip'], options);
      return this.refreshEvidenceInternal({ taskId: task.id });
    }
    const hasStagedChanges = !(await gitSucceeds(worktree.worktreePath, ['diff', '--cached', '--quiet']));
    if (!hasStagedChanges) {
      throw new UserFacingError('There is nothing to commit.');
    }
    await git(worktree.worktreePath, ['commit', '-m', `Task: ${task.title}`], options);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    // The committed tree is what was reviewed; edits after the commit change this fingerprint.
    const dirtyFingerprint = await inspectGitWorkingTreeFingerprint(worktree.worktreePath);
    await this.store.appendEvent(
      createDomainEvent({
        type: 'DELIVERY_COMMIT_CREATED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'git',
        payload: { headSha, dirtyFingerprint, branchName: worktree.branchName }
      })
    );
    return this.refreshEvidenceInternal({ taskId: task.id });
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
  private async publishBranchUnlocked(input: PublishBranchRequest, known?: PullRequestDelivery) {
    const task = await this.requireTaskWithPostRunEvidence(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    this.assertImplementationOutcomeReady(task);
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
    const lastPushed = snapshot.branchPublications
      .filter((record) => record.taskId === task.id && record.branchName === worktree.branchName && record.status === 'PUSHED')
      .reduce<BranchPublicationRecord | undefined>((latest, record) => !latest || record.updatedAt > latest.updatedAt ? record : latest, undefined);
    const remoteHeads = [lastPushed?.headSha, pullRequest?.headRefName === worktree.branchName ? pullRequest.headRefOid : undefined];

    const landed = await this.personsLfsPush(task, worktree, githubReady, latestGit.headSha, { remoteHeads, remoteUrl });
    if (landed) {
      const stored = await this.store.recordBranchPublication(recordablePublication(landed));
      this.emitGitHubUpdate(task.id, worktree, stored);
      await this.refreshEvidenceInternal({ taskId: task.id });
      return stored;
    }

    // The push goes to the URL as configured; records keep it without the credentials it can carry.
    await this.store.recordBranchPublishRequested(
      task,
      worktree,
      githubReady.remoteName ?? 'origin',
      latestGit.headSha,
      remoteUrl && recordedPushUrl(remoteUrl)
    );
    const { refused, gitOutput, ...publication } = await publishBranch({
      task,
      worktree,
      remoteName: githubReady.remoteName,
      remoteUrl,
      ...(pushUrl ? { pushUrl } : {}),
      expectedHeadSha: latestGit.headSha,
      expectedGitCommonDir: latestGit.gitCommonDir,
      refusal: (output) => delivery.pushRefusal?.(output)
    });
    const stored = await this.store.recordBranchPublication(recordablePublication(publication));
    this.emitGitHubUpdate(task.id, worktree, stored);
    if (stored.status !== 'PUSHED') throw publicationFailed(stored, { refused, gitOutput });
    await this.refreshEvidenceInternal({ taskId: task.id });
    return stored;
  }

  /**
   * Delivers the task: commits, pushes, and opens a draft pull request or finds the open one.
   */
  async createPullRequest(input: CreatePullRequestRequest): Promise<PullRequestSnapshotRecord> {
    return this.withTaskAction(input.taskId, 'Delivery', async () => {
        return this.createPullRequestUnlocked(input);
    });
  }

  private async createPullRequestUnlocked(
    input: CreatePullRequestRequest
  ): Promise<PullRequestSnapshotRecord> {
    const task = await this.requireTaskWithPostRunEvidence(input.taskId);
    this.assertNormalTask(task, 'Delivery');
    this.assertImplementationOutcomeReady(task);
    if (task.remoteSource?.kind === 'PULL_REQUEST') return this.pushPullRequestUpdate(task);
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
      await this.ensureCommittedPublishableGit(task);
    let snapshot = await this.store.snapshot();
    let latestPublication = latestForIteration(
      snapshot.branchPublications,
      task.currentIterationId,
      'updatedAt'
    );

    const pushes = latestPublication?.status !== 'PUSHED' || latestPublication.headSha !== latestGit.headSha;
    if (pushes) {
      latestPublication = await this.publishBranchUnlocked({ taskId: task.id }, delivery);
      snapshot = await this.store.snapshot();
      latestGit = latestForIteration(snapshot.gitSnapshots, task.currentIterationId, 'capturedAt');
    }
    assertPublishReady(latestGit, worktree.ownership);
    const title = normalizePullRequestTitle(input.title, task.title);

    const prBodyContent = buildPullRequestBody({
      task,
      gitDiffStat: latestGit.diffStat,
      agentSummary: snapshot.runs.find((run) => run.id === task.currentRunId)?.finalMessage,
      issueLine: issueReferenceLine(task, input.closeIssue !== false)
    });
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

  async refreshGitHub(input: RefreshGitHubRequest): Promise<PullRequestSnapshotRecord | undefined> {
    this.assertAcceptingWork();
    const task = await this.requireTask(input.taskId);
    this.assertNormalTask(task, 'Refresh');
    const worktree = await this.requireWorktree(task);
    // The task's own pull request is read outside the task's action lock (`readOwnPullRequest`). One
    // it was opened from, or an imported checkout's, is read with the worktree: a step that holds the task.
    if (task.remoteSource?.kind !== 'PULL_REQUEST' && worktree.ownership !== 'EXTERNAL') return this.readOwnPullRequest(task, worktree);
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
  private async readOwnPullRequest(task: Task, worktree: WorktreeRecord): Promise<PullRequestSnapshotRecord | undefined> {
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
      if (!stored) return this.store.getLatestPullRequest(task.id);
      this.emitGitHubUpdate(task.id, worktree, stored);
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
    return action.delivery.readMergeOptions(action.worktree, action.address, { login: currentGitHostCredential()?.login });
  }

  /**
   * Merges the head the person saw, and only that head. Task Monki's own
   * evidence must agree first: the pull request is open and ready, and the
   * worktree holds nothing it does not, so no local work is left behind.
   */
  async mergePullRequest(input: MergePullRequestRequest): Promise<PullRequestSnapshotRecord> {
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
      // The request is recorded first; after a crash, the platform says whether it merged.
      await this.store.appendEvent(createDomainEvent({
        type: 'PR_MERGE_REQUESTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'github',
        payload: { number: latest.number, headSha: input.expectedHeadSha, method: input.method, deleteBranch: Boolean(deleteBranch) }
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
        this.assertImplementationOutcomeReady(task);
        await this.commitWorktree(task, worktree, 'TASK');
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
      if (
        input.toPhase === 'ARCHIVED' &&
        snapshot.runs.some((run) =>
          run.taskId === task.id && run.mode === 'SIDE_QUESTION' && ACTIVE_AGENT_RUN_STATUSES.has(run.status))
      ) {
        throw new UserFacingError('Wait for the answer in Ask, or stop it, before archiving this task.');
      }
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

      await this.holdTaskQueue(task.id, 'The task moved on. Check the queued messages.');
      const transitioned = await this.store.transitionTask(task.id, input.toPhase, GUARDED_TRANSITION_REASON);
      if (input.toPhase === 'ARCHIVED') {
        await this.stopArchivedTaskWork(task, currentWorktree);
        // Startup and shutdown sweeps retry a removal that fails here.
        await this.sideQuestions.removeTask(task.id).catch(() => undefined);
      }
      // Whoever follows the task hears that it moved, as another window does.
      this.events.emit({ type: 'task.updated', taskId: task.id, payload: transitioned, at: new Date().toISOString() });
      return transitioned;
    });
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

  async deleteTask(input: DeleteTaskRequest): Promise<DeleteTaskResult> {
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
        const blockedReason = taskDeletionBlocker(task, snapshot);
        if (blockedReason) throw new UserFacingError(blockedReason);

        if (input.removeWorktree && snapshot.worktrees.some(
          (worktree) => worktree.taskId === task.id && worktree.ownership === 'EXTERNAL'
        )) {
          throw new UserFacingError('An external checkout cannot be removed. Delete only the Task Monki task.');
        }

        // Preview cleanup is part of deletion authority. The store keeps its
        // resource ledger intact if any process or workspace identity is ambiguous.
        if (this.previewEnabled) {
          for (const worktree of snapshot.worktrees.filter(item => item.taskId === task.id)) await this.applications.retireWorktree(worktree);
        }
        this.previewRecipeGenerator.clearTask(task.id);
        await this.agents.releaseTask(task.id);
        // Startup and shutdown sweeps retry a removal that fails here.
        await this.sideQuestions.removeTask(task.id).catch(() => undefined);
        // The code its reviews read goes with the task.
        for (const repositoryId of new Set(snapshot.worktrees.filter((worktree) => worktree.taskId === task.id).map((worktree) => worktree.repositoryId))) {
          const repository = snapshot.repositories.find((candidate) => candidate.id === repositoryId);
          if (repository) await this.reviewSnapshots.removeTask(repository.path, task.id).catch(() => undefined);
        }

        let removedWorktree = false;
        if (input.removeWorktree) {
          const worktrees = snapshot.worktrees.filter(
            (worktree) => worktree.taskId === task.id
          );
          for (const worktree of worktrees) {
            const repository = await this.requireAvailableRepository(
              worktree.repositoryId
            );
            await this.worktrees.remove(worktree, repository.path);
            removedWorktree = true;
          }
        }

        await this.store.serializePersistenceMutation(() =>
          this.store.deleteTask(task.id)
        );
        await this.agentRuntimeStore.purgeTask(task.id).catch(() => undefined);
        const result: DeleteTaskResult = { taskId: task.id, removedWorktree };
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
      !['IMPLEMENTATION', 'FOLLOW_UP', 'RETRY', 'REVIEW', 'DESIGN'].includes(run.mode)
    ) {
      return;
    }
    const snapshot = await this.refreshEvidenceInternal({ taskId: run.taskId });
    await this.taskRuntime.updateRun(
      run.id,
      { afterGitSnapshotId: snapshot.id },
      `post-run-git-snapshot:${run.id}:${snapshot.id}`
    );
    if (isImplementationRunMode(run.mode) && run.status === 'COMPLETED') {
      await this.reconcileImplementationOutcome(run, snapshot);
      await this.recordReviewRequestAnswer(run);
    }
  }

  /** A finished reply to a review request, with the items whose answer the agent left to the person. */
  private async recordReviewRequestAnswer(run: RunRecord): Promise<void> {
    const detail = await this.store.getTaskDetail(run.taskId);
    const instruction = detail.taskInstructions.find((item) => item.runId === run.id && item.reviewRequest);
    const request = instruction?.reviewRequest;
    if (!instruction || !request?.reviewRunId) return;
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
          instructionId: instruction.id,
          needsDecision: answers.filter((answer) => answer.outcome === 'NEEDS_DECISION').length,
          decisionItems: answers.filter((answer) => answer.outcome === 'NEEDS_DECISION').map((answer) => answer.item)
        }
      })
    );
  }

  /**
   * Task Monki's Git outcome of a completed implementation turn, decided once from its post-run
   * snapshot: the task enters Review, or stays In Progress blocked with its cause. A provider's
   * completion leaves the phase alone, so a turn waits In Progress until this is recorded.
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
    if (!task || !awaitsImplementationOutcome(task, run)) {
      return;
    }
    const before = state.gitSnapshots.find(
      (candidate) => candidate.id === run.beforeGitSnapshotId
    );
    if (!before) {
      throw new Error(`Run ${run.id} is missing its pre-run Git evidence.`);
    }
    const blocker = implementationOutcomeBlocker(
      before,
      after,
      state.interactionRequests.find((interaction) => isRejectedExecutionInteraction(interaction, run.id))
    );
    await this.store.appendEvent(
      createDomainEvent({
        type: blocker ? 'IMPLEMENTATION_OUTCOME_BLOCKED' : 'IMPLEMENTATION_OUTCOME_READY',
        taskId: task.id,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        source: 'git',
        payload: {
          ...blocker,
          beforeGitSnapshotId: before.id,
          afterGitSnapshotId: after.id,
          // Whether this turn changed the worktree, whatever the outcome: History names a turn by it.
          turnChanged: before.headSha !== after.headSha || before.dirtyFingerprint !== after.dirtyFingerprint
        }
      })
    );
    // Every reader learns the phase the outcome set, whichever path decided it.
    const decided = await this.store.getTask(task.id);
    if (decided) this.events.emit({ type: 'task.updated', taskId: decided.id, payload: decided, at: new Date().toISOString() });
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
    void pending.then(() => this.dispatchTaskQueue(runId)).catch(() => undefined);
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

  private assertImplementationOutcomeReady(task: Task): void {
    const reason = getImplementationRetryReason(task);
    if (reason) {
      throw new UserFacingError(reason);
    }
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
      throw new UserFacingError(`Repository ${repository.name} is ${repository.status.toLowerCase()}.`);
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

  private async requireContinuationContext(taskId: string, runId: string) {
    const [task, snapshot] = await Promise.all([
      this.requireTask(taskId),
      this.store.snapshot()
    ]);
    const run = snapshot.runs.find(
      (candidate) => candidate.id === runId && candidate.taskId === taskId
    );
    if (!run) {
      throw new Error(`Run ${runId} does not belong to task ${taskId}.`);
    }
    const iteration = snapshot.iterations.find(
      (candidate) => candidate.id === run.iterationId
    );
    const worktree = snapshot.worktrees.find(
      (candidate) => candidate.id === run.worktreeId
    );
    if (!iteration || !worktree) {
      throw new Error('The source run no longer has a valid task iteration.');
    }
    return { task, run, iteration, worktree };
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

  private async validateDesignDraftSelection(
    designId: string,
    referenceIds: readonly string[]
  ): Promise<void> {
    if (
      !Array.isArray(referenceIds) ||
      new Set(referenceIds).size !== referenceIds.length
    ) {
      throw new Error('Design draft reference selection is invalid.');
    }
    const detail = await this.store.getDesignDetail(designId);
    const activeReferenceIds = new Set(
      detail.references
        .filter((reference) => reference.state === 'ACTIVE')
        .map((reference) => reference.id)
    );
    if (referenceIds.some((referenceId) => !activeReferenceIds.has(referenceId))) {
      throw new Error('A selected Design draft reference is not active.');
    }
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

  private async ensureCommittedPublishableGit(task: Task): Promise<GitSnapshotRecord> {
    let latestGit = await this.refreshEvidenceInternal({ taskId: task.id });
    const worktree = await this.requireWorktree(task);
    if (worktree.ownership === 'EXTERNAL' && (latestGit.operationInProgress || latestGit.stagedCount ||
        latestGit.unstagedCount || latestGit.untrackedCount || latestGit.conflictedCount)) {
      throw new UserFacingError('Commit your changes in your editor or in Git first.');
    }
    if (worktree.ownership === 'MANAGED') {
      // A merge Git stopped on is finished here, once every file it left conflicted is text that holds
      // no conflict marker; a file that needs a version chosen is the person's to resolve.
      if (latestGit.operationInProgress === 'merge') {
        const conflicts = await unmergedFiles(worktree.worktreePath);
        const choices = conflicts.filter((file) => !file.lines).map((file) => file.path);
        if (choices.length > 0) throw new UserFacingError(`Resolve ${fileList(choices)} in your editor or Git client before pushing.`);
        const marked: string[] = [];
        for (const file of conflicts) {
          if (await holdsConflictMarker(path.join(worktree.worktreePath, file.path))) marked.push(file.path);
        }
        if (marked.length > 0) throw new UserFacingError(`Resolve the conflicts in ${fileList(marked)} before pushing.`);
        latestGit = await this.commitWorktree(task, worktree, 'MERGE');
      }
      if (await this.adoptMergedBase(task)) latestGit = await this.refreshEvidenceInternal({ taskId: task.id });
    }
    if (latestGit.status === 'DIRTY') {
      return this.createDeliveryCommitUnlocked({ taskId: task.id });
    }
    return latestGit;
  }

  private async withTaskAction<T>(
    taskId: string,
    label: string,
    action: (background: () => void) => Promise<T>
  ): Promise<T> {
    this.assertAcceptingWork();
    const observation = this.taskActionLocks.get(taskId);
    if (observation && ['Git observation', 'Preview agent completion', TURN_START, TASK_WARM].includes(observation.label) && label !== observation.label) {
      // Background work must finish before the next user action, which revalidates its inputs
      // against its result: evidence checks, and the start of a turn whose message the host holds.
      await observation.work.catch(() => undefined);
      this.assertAcceptingWork();
    }
    const current = this.taskActionLocks.get(taskId);
    if (current) {
      throw new UserFacingError(`${current.label} is already running for this task.`);
    }
    const entry: TaskActionWork = { label, work: Promise.resolve() };
    // What goes on once its caller has heard is background work: the next action waits for it.
    const work = Promise.resolve().then(() => action(() => { entry.label = TURN_START; }));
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

  /**
   * A person's message as a task action: its caller hears once `admit` says the host holds the
   * message, and its turn goes on starting under the task's lock, as background work the next action
   * waits for. A start that fails lands on the message (`deliverInstruction`), not on the caller.
   * Where nothing is admitted (Continue without words, a message already sent, a fork), the caller
   * hears when the work ends.
   */
  private withAdmittedTurn(taskId: string, label: string,
    work: (admit: (receipt: TurnReceipt) => void) => Promise<RunRecord>): Promise<TurnReceipt> {
    return new Promise((resolve, reject) => {
      let admitted = false;
      this.withTaskAction(taskId, label, async (background) => {
        await this.awaitAgentProgram(taskId);
        return work((receipt) => {
          admitted = true;
          background();
          resolve(receipt);
        });
      }).then((run) => resolve({ taskId: run.taskId, runId: run.id }), (error: unknown) => {
        if (!admitted) reject(error);
      });
    });
  }

  /** Waits for the download of a connected agent whose program is missing: its restart needs the lock that the turn takes next. */
  private async awaitAgentProgram(taskId: string, connectionId?: string): Promise<void> {
    const task = await this.store.getTask(taskId);
    if (task) await this.connections.awaitProgram(task.runtimeId, connectionId ?? task.agentSettings?.connectionId);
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
    // A side question that reads a snapshot leaves the live worktree to other work.
    const activeRun = snapshot.runs.find(
      (run) =>
        run.taskId === taskId &&
        run.id !== options.exceptRunId &&
        ACTIVE_AGENT_RUN_STATUSES.has(run.status) &&
        runHoldsTaskWorktree(run, snapshot.taskInstructions)
    );
    if (!activeRun) {
      return;
    }
    if (activeRun.mode === 'REVIEW') {
      throw new UserFacingError(`Wait for the agent review to finish before ${action}.`);
    }
    if (activeRun.mode === 'SIDE_QUESTION') {
      throw new UserFacingError(`Wait for the answer in Ask, or stop it, before ${action}.`);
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

function isDeclinedInteractionAction(action: string | undefined): boolean {
  return action === 'DECLINE' || action === 'DECLINE_FOR_SESSION';
}

function isRejectedExecutionInteraction(
  interaction: Pick<
    InteractionRequestRecord,
    'runId' | 'type' | 'status' | 'decision'
  >,
  runId: string
): boolean {
  return (
    interaction.runId === runId &&
    ['COMMAND_APPROVAL', 'FILE_CHANGE_APPROVAL', 'PERMISSION_APPROVAL'].includes(
      interaction.type
    ) &&
    ((interaction.status === 'DECLINED' &&
      isDeclinedInteractionAction(interaction.decision?.action)) ||
      (interaction.status === 'CANCELED' && interaction.decision?.action === 'CANCEL'))
  );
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

function assertCompleteRunPrompt(prompt: string): void {
  if (Buffer.byteLength(prompt, 'utf8') > AGENT_RUNTIME_LIMITS.maxArtifactBytes) {
    throw new UserFacingError('The complete instruction exceeds the runtime prompt limit. Shorten the instruction before starting work.');
  }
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

/** A publication as records keep it and the person reads it: without credentials. */
/** A publication that failed: its record's words, or Git's behind the failure. A refusal of the loan's token stays one. */
function publicationFailed(stored: BranchPublicationRecord, { refused, gitOutput }: Pick<PublishedBranch, 'refused' | 'gitOutput'>): Error {
  const failed = gitOutput ? new UserFacingError('The push failed.', { detail: stored.error }) : new UserFacingError(stored.error ?? 'The push failed.');
  return refused ? new GitHostTokenRefusedError(failed) : failed;
}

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

/** A checkout's Git common directory, resolved, or undefined when Git cannot say. */
async function gitCommonDirOf(checkoutPath: string): Promise<string | undefined> {
  try {
    return await realpath(path.resolve(checkoutPath, (await git(checkoutPath, ['rev-parse', '--git-common-dir'])).trim()));
  } catch {
    return undefined;
  }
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

/** A branch's commit on the remote, as the remote reports it now. */
async function remoteBranchTip(repositoryPath: string, remote: RemoteRepositoryOption, branch: string): Promise<string | undefined> {
  const url = await remoteFetchUrl(repositoryPath, remote);
  const sha = (await git(repositoryPath, ['ls-remote', '--', url, `refs/heads/${branch}`], { timeout: 60_000, env: { GIT_TERMINAL_PROMPT: '0' } }))
    .split(/\s+/u)[0];
  return isGitObjectId(sha) ? sha : undefined;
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
}): DesignBrowserOwner {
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
  const preflight = await validateRepositoryPath(folderPath);
  requireValidRepository(preflight);
  return preflight;
}

/**
 * Why a completed implementation turn is not ready for review, by Task Monki's own Git evidence:
 * a worktree with no change against its base has nothing to review, whatever the agent said;
 * a run that changed nothing after a refused command did not do its work.
 */
function implementationOutcomeBlocker(
  before: GitSnapshotRecord,
  after: GitSnapshotRecord,
  rejectedExecution: InteractionRequestRecord | undefined
): { reason: string; cause: ImplementationRetryCause } | undefined {
  if (rejectedExecution && before.headSha === after.headSha && before.dirtyFingerprint === after.dirtyFingerprint) {
    const outcome = rejectedExecution.status === 'CANCELED' ? 'canceled' : 'declined';
    return {
      reason: `A command was ${outcome}, and no files changed.`,
      cause: 'EXECUTION_REFUSED'
    };
  }
  return after.committedDiffFileCount === 0 && after.workingDiffFileCount === 0
    ? { reason: 'The agent finished without changing any files.', cause: 'NO_CHANGE' }
    : undefined;
}

/**
 * A completed current implementation turn whose Git outcome is not recorded yet: its task is still
 * In Progress and not blocked. Its post-run capture is pending, failed, or was cut short by a stop.
 */
function awaitsImplementationOutcome(task: Task, run: Pick<RunRecord, 'id' | 'mode' | 'status'>): boolean {
  return task.currentRunId === run.id &&
    isImplementationRunMode(run.mode) &&
    run.status === 'COMPLETED' &&
    task.workflowPhase === 'IN_PROGRESS' &&
    !getImplementationRetryReason(task);
}
