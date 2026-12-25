import type {
  AgentReviewFindingSeverity,
  AgentReviewGateProjection,
  AgentReviewGateStatus
} from './agentReviewFindings';
import { isDetachedRunMode } from './agent';
import type { GitHostRepositoryId } from './gitHostRepository';
import type { TaskReviewDraft } from './reviewDraft';
import type { ReviewRequestRecord } from './reviewRounds';
import type { PersonActor, RecordActor } from './collab/actor';
import type {
  AgentExecutionSettings,
  AgentItemRecord,
  AgentPlanRevisionRecord,
  AgentReviewTarget,
  AgentRetryStrategy,
  AgentRecoveryState,
  AgentRuntimeId,
  AgentRunMode,
  AgentRunStatus,
  AgentServerInstance,
  AgentSessionControlSet,
  AgentSessionControlValue,
  AgentSessionRecord,
  AgentSettingsObservationRecord,
  AgentSubagentObservationRecord,
  AgentUsageSnapshotRecord,
  InteractionRequestRecord
} from './agent';
import type {
  PreviewGenerationRecord
} from './preview';
import type {
  AttachmentSubmissionRecord,
  AttachmentDraftSnapshot,
  TaskAttachmentRecord
} from './attachments';
import type {
  DesignActionAvailability,
  DesignCanvasProjection,
  DesignConversationEntry,
  DesignListItem,
  DesignReference,
  DesignRevision,
  DesignTurn
} from './design';

export * from './agent';
export * from './agentReviewFindings';
export * from './reviewDraft';
export * from './reviewRounds';
export * from './reviewWalkthrough';
export * from './taskCommits';
export * from './agentRuntime';
export * from './attachments';
export * from './discourse';
export * from './design';
export * from './preview';
export * from './remoteWork';
export * from './pullRequestFeedback';
export * from './pullRequestActions';

export interface DesignRepositoryInspection {
  repository: Repository;
  bases: WorktreeBaseOption[];
}
export interface DesignRepositorySetup {
  application?: import('./applicationPreview').ApplicationPreviewSnapshot;
  description?: import('previewhost').PreviewDescription;
  blocker?: string;
  workspaceChanged?: boolean;
  workspaceSnapshotId?: string;
}

export const TASK_STORE_SCHEMA_VERSION = 1 as const;

const TASK_CREATION_TOKEN = /^[A-Za-z0-9_-]{16,128}$/u;

/** Opaque renderer-generated idempotency key for task creation retries. */
export function isTaskCreationToken(value: unknown): value is string {
  return typeof value === 'string' && TASK_CREATION_TOKEN.test(value);
}

export type WorkflowPhase =
  | 'BACKLOG'
  | 'READY'
  | 'IN_PROGRESS'
  | 'REVIEW'
  | 'IN_REVIEW'
  | 'DONE'
  | 'BLOCKED'
  | 'CANCELED'
  | 'ARCHIVED';

export type Resolution =
  | 'NONE'
  | 'COMPLETED'
  | 'CANCELED'
  | 'NOT_PLANNED'
  | 'DUPLICATE'
  | 'SUPERSEDED';

export type CompletionPolicy =
  | 'ARTIFACT_ACCEPTANCE'
  | 'LOCAL_ACCEPTANCE'
  | 'MERGED'
  | 'MERGED_AND_VERIFIED'
  | 'MANUAL';

export function completionPolicyRequiresMerge(policy: CompletionPolicy): boolean {
  return policy === 'MERGED' || policy === 'MERGED_AND_VERIFIED';
}

export function completionPolicyRequiresPassingChecks(policy: CompletionPolicy): boolean {
  return policy === 'MERGED_AND_VERIFIED';
}

export interface VerifiedChecksEvidence {
  ciStatus?: CiChecksStatus;
  ciHeadSha?: string;
  ciPullRequestNumber?: number;
  mergeHeadSha?: string;
  mergePullRequestNumber?: number;
}

export function verifiedChecksMatchMergeHead(evidence: VerifiedChecksEvidence): boolean {
  return (
    evidence.ciStatus === 'PASSING' &&
    typeof evidence.ciPullRequestNumber === 'number' &&
    evidence.ciPullRequestNumber === evidence.mergePullRequestNumber &&
    Boolean(
      evidence.ciHeadSha &&
        evidence.mergeHeadSha &&
        evidence.ciHeadSha === evidence.mergeHeadSha
    )
  );
}

export const PULL_REQUEST_TITLE_MAX_LENGTH = 256;

export function normalizePullRequestTitle(
  title: string | null | undefined,
  fallback: string
): string {
  return (
    compactPullRequestTitle(title) ||
    compactPullRequestTitle(fallback) ||
    'Task Monki PR'
  );
}

function compactPullRequestTitle(title: string | null | undefined): string {
  return (title ?? '').replace(/\s+/g, ' ').trim().slice(0, PULL_REQUEST_TITLE_MAX_LENGTH).trim();
}

export type RequestedActionStatus =
  | 'NONE'
  | 'REQUESTED'
  | 'STARTING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCEL_REQUESTED'
  | 'CANCELED';

export type RepositoryPreflightStatus = 'VALID' | 'MISSING' | 'INVALID' | 'UNKNOWN';

export type HealthStatus = 'HEALTHY' | 'INFO' | 'WARNING' | 'ERROR' | 'BLOCKED';

export type WorktreeStatus =
  | 'NOT_CREATED'
  | 'CREATING'
  | 'PRESENT'
  | 'LOCKED'
  | 'PRUNABLE'
  | 'MISSING'
  | 'REMOVING'
  | 'REMOVED'
  | 'ERROR'
  | 'UNKNOWN';

export type GitStatus =
  | 'NOT_INSPECTED'
  | 'CLEAN'
  | 'DIRTY'
  | 'COMMITTED_UNPUSHED'
  | 'PUSHED'
  | 'CONFLICTED'
  | 'DIVERGED'
  | 'UNAVAILABLE'
  | 'UNKNOWN';

/**
 * A repository's delivery check. Delivery records `NOT_CONNECTED` when it runs with no loan; a loan
 * refused stops the call before it records anything. `FORK` and `LFS_FILES`: Task Monki does not push
 * there, or this commit, and nothing was tried: the person pushes the committed work.
 */
export type GitHubRepositoryStatus =
  | 'NOT_CHECKED'
  | 'READY'
  | 'MISSING_REMOTE'
  | 'NOT_CONNECTED'
  | 'FORK'
  | 'LFS_FILES'
  | 'ERROR'
  | 'UNKNOWN';

export type BranchPublicationStatus =
  | 'NOT_PUSHED'
  | 'PUSHING'
  | 'PUSHED'
  | 'FAILED'
  | 'AMBIGUOUS'
  | 'UNKNOWN';

export type PullRequestStatus =
  | 'UNLINKED'
  | 'NOT_CREATED'
  | 'OPEN_DRAFT'
  | 'OPEN_READY'
  | 'CLOSED_UNMERGED'
  | 'MERGED'
  | 'UNKNOWN';

export type CiChecksStatus =
  | 'NOT_APPLICABLE'
  | 'NO_CHECKS'
  | 'PENDING'
  | 'PASSING'
  | 'FAILING'
  | 'CANCELED'
  | 'BLOCKED'
  | 'STALE'
  | 'UNKNOWN';

export type GitHubCheckStatus = 'passed' | 'failed' | 'pending' | 'skipped' | 'canceled';

export interface GitHubCheckDetailRecord {
  name: string;
  status: GitHubCheckStatus;
  state?: string;
  workflow?: string;
  link?: string;
  description?: string;
  event?: string;
  startedAt?: string;
  completedAt?: string;
}

export type ReviewStatus =
  | 'NOT_APPLICABLE'
  | 'NOT_REQUESTED'
  | 'REQUESTED'
  | 'PENDING'
  | 'CHANGES_REQUESTED'
  | 'APPROVED'
  | 'SATISFIED'
  | 'STALE'
  | 'UNKNOWN';

export type MergeStatus =
  | 'NOT_APPLICABLE'
  | 'NOT_MERGED'
  | 'COMPUTING'
  | 'MERGEABLE'
  | 'BLOCKED'
  | 'QUEUED'
  | 'MERGED'
  | 'CLOSED_UNMERGED'
  | 'UNKNOWN';

/**
 * The reason a transition the person asked for records when it gives none of its own: it says
 * the guard passed, not why the task moved, so a page names the phase instead.
 */
export const GUARDED_TRANSITION_REASON = 'Guarded transition accepted.';

/**
 * The phase an archived task was archived from, by its last move into the archive: the one phase
 * Reopen returns it to.
 */
export function phaseArchivedFrom(events: readonly Pick<DomainEvent, 'type' | 'payload' | 'receivedAt'>[]): WorkflowPhase | undefined {
  let latest: { at: string; from: unknown } | undefined;
  for (const event of events) {
    const payload = event.payload as { fromPhase?: unknown; toPhase?: unknown } | null;
    if (event.type !== 'TRANSITION_COMPLETED' || payload?.toPhase !== 'ARCHIVED' || payload.fromPhase === 'ARCHIVED') continue;
    if (!latest || event.receivedAt > latest.at) latest = { at: event.receivedAt, from: payload.fromPhase };
  }
  return typeof latest?.from === 'string' ? latest.from as WorkflowPhase : undefined;
}

/** The longest a failed pull request read holds the next one. */
const REFRESH_HOLD_MAX_MINUTES = 4;

/**
 * Until when a pull request is not read again after reads of it that failed: a minute after the
 * first, doubling with each failure since the last read that landed, to at most four, to the whole
 * minute. Core refuses Refresh until then, so a refusal that persists is not asked again every few
 * seconds, by anyone; the page shows the same time.
 */
export function pullRequestRefreshHold(events: readonly Pick<DomainEvent, 'type' | 'payload' | 'receivedAt'>[], lastRead?: string): Date | undefined {
  const failures = events.filter((event) => event.type === 'GITHUB_SYNC_FAILED' && (event.payload as { operation?: unknown }).operation === 'pull-request-refresh' &&
    (!lastRead || event.receivedAt > lastRead));
  if (failures.length === 0) return undefined;
  const last = Math.max(...failures.map((event) => Date.parse(event.receivedAt)));
  const minutes = Math.min(2 ** (failures.length - 1), REFRESH_HOLD_MAX_MINUTES);
  return new Date(Math.ceil((last + minutes * 60_000) / 60_000) * 60_000);
}

/**
 * Why the task's worktree takes no other base now; undefined while it may. Before the agent's
 * first turn, a worktree Task Monki prepared is prepared again from another base; once any turn
 * ran in it, the task is archived and created again instead. A side question, a review or a
 * preview is not a turn of the task's agent.
 */
export function worktreeBaseChangeBlocker(
  task: Pick<Task, 'id' | 'remoteSource'>,
  worktree: Pick<WorktreeRecord, 'ownership' | 'status'> | undefined,
  runs: readonly Pick<RunRecord, 'taskId' | 'mode'>[]
): string | undefined {
  if (!worktree || worktree.ownership !== 'MANAGED' || worktree.status !== 'PRESENT') return 'Prepare the worktree first.';
  if (task.remoteSource?.kind === 'PULL_REQUEST') return 'The task starts from its pull request\'s head.';
  if (runs.some((run) => run.taskId === task.id && !isDetachedRunMode(run.mode))) {
    return 'The agent has already worked here. Create a new task to start from another branch.';
  }
  return undefined;
}

export const DOMAIN_EVENT_TYPES = [
  'TASK_CREATED',
  'TASK_ALTERNATIVE_CREATED',
  'TASK_ITERATION_CREATED',
  'TRANSITION_REQUESTED',
  'TRANSITION_COMPLETED',
  'TRANSITION_BLOCKED',
  'WORKTREE_CREATE_REQUESTED',
  'WORKTREE_CREATED',
  'WORKTREE_ATTACHED',
  'WORKTREE_VERIFIED',
  'WORKTREE_FAILED',
  'WORKTREE_SETUP_STARTED',
  'WORKTREE_SETUP_ENDED',
  /** A start that waited for the worktree's setup did not go: its person, and why. */
  'START_DROPPED',
  'GIT_SNAPSHOT_CAPTURED',
  'DELIVERY_COMMIT_CREATED',
  'REVIEW_REQUEST_ANSWERED',
  'REVIEW_REQUEST_ITEM_DECIDED',
  'REVIEW_SNAPSHOT_RECORDED',
  'DIFF_ARTIFACT_CREATED',
  'GITHUB_PREFLIGHT_COMPLETED',
  'BRANCH_UPDATE_REQUESTED',
  'BRANCH_PUBLISH_REQUESTED',
  'BRANCH_PUBLISHED',
  'BRANCH_PUBLISH_FAILED',
  'PR_CREATE_REQUESTED',
  'PR_MERGE_REQUESTED',
  'PR_REPLIES_POSTED',
  'PR_CHECKS_RERUN_REQUESTED',
  'PR_BODY_ARTIFACT_CREATED',
  'PR_SNAPSHOT_CAPTURED',
  'CI_ROLLUP_CAPTURED',
  'REVIEW_ROLLUP_CAPTURED',
  'MERGE_SNAPSHOT_CAPTURED',
  'GITHUB_SYNC_FAILED',
  'AGENT_SESSION_CREATED',
  'AGENT_RUN_STARTED',
  'AGENT_ACTIVITY_RECEIVED',
  'AGENT_PLAN_REVISED',
  'AGENT_USAGE_UPDATED',
  'AGENT_SETTINGS_OBSERVED',
  'AGENT_SUBAGENT_DISCOVERED',
  'AGENT_SUBAGENT_UPDATED',
  'AGENT_SUBAGENT_RELATIONSHIP_UNRESOLVED',
  'AGENT_PROTOCOL_INCIDENT',
  'AGENT_ITEM_UPDATED',
  'AGENT_INTERACTION_REQUESTED',
  'AGENT_INTERACTION_RESOLVED',
  'AGENT_RUN_COMPLETED',
  'AGENT_RUN_FAILED',
  'AGENT_RUN_INTERRUPTED',
  /** Task Monki's Git outcome of a completed implementation turn: it enters Review, or it is blocked. */
  'IMPLEMENTATION_OUTCOME_READY',
  'IMPLEMENTATION_OUTCOME_BLOCKED',
  'AGENT_MUTATION_AMBIGUOUS',
  'AGENT_REVIEW_FINDING_DECIDED',
  'AGENT_RUNTIME_LOST',
  'AGENT_RUNTIME_RECONCILED',
  'CANCEL_REQUESTED',
  'ARTIFACT_CREATED',
  'PROJECTION_UPDATED',
  'REPOSITORY_PREFLIGHT_COMPLETED',
  'PREVIEW_GENERATION_CREATED',
  'PREVIEW_GENERATION_UPDATED',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export const ARTIFACT_KINDS = [
  'agent-prompt',
  'agent-output',
  'agent-diagnostics',
  'agent-final',
  'design-message',
  'diff',
  'git-snapshot',
  'pr-body',
  'remote-source',
  'pull-request-feedback',
  'review-walkthrough',
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export interface Finding {
  id: string;
  code: string;
  severity: HealthStatus;
  message: string;
  createdAt: string;
  clearedAt?: string;
}

export interface StatusProjection {
  requestedAction: RequestedActionStatus;
  agentRun: AgentRunStatus | 'IDLE';
  repositoryPreflight: RepositoryPreflightStatus;
  worktree: WorktreeStatus;
  git: GitStatus;
  githubRepository: GitHubRepositoryStatus;
  branchPublication: BranchPublicationStatus;
  githubPullRequest: PullRequestStatus;
  githubPullRequestNumber?: number;
  githubPullRequestUrl?: string;
  ciChecks: CiChecksStatus;
  reviews: ReviewStatus;
  /**
   * Local agent diff-review gate, independent from GitHub PR reviews.
   */
  agentReview?: AgentReviewGateProjection;
  merge: MergeStatus;
  health: HealthStatus;
  summary: string;
  /**
   * Task Monki-owned outcome for a provider-completed implementation that
   * cannot advance until replacement implementation work starts.
   */
  implementationRetry?: {
    runId: string;
    reason: string;
    cause: ImplementationRetryCause;
  };
  findings: Finding[];
  updatedAt: string;
}

export const TASK_INSTRUCTION_MAX_LENGTH = 65_536;
export const TASK_INSTRUCTION_QUEUE_LIMIT = 20;

export interface InstructionAttachments {
  attachmentDraftId?: string;
  attachmentIds?: string[];
}

/** Authored intent and admission only. Execution/delivery of linked turns belongs to RunRecord. */
export interface TaskInstruction extends InstructionAttachments {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  sourceRunId: string;
  sessionId: string;
  order: number;
  text: string;
  mode: 'QUEUE' | 'FOLLOW_UP' | 'RETRY' | 'STEER';
  status: 'QUEUED' | 'HELD' | 'SENDING' | 'SUBMITTED' | 'FAILED' | 'UNCERTAIN';
  /**
   * The conversation this message belongs to; absent for the task's primary agent session.
   * PREVIEW is the Preview agent conversation. SIDE is a question in Ask, thread
   * `threadId`, answered by its own read-only SIDE_QUESTION run (`runId`); it never joins
   * the main conversation.
   */
  role?: 'PREVIEW' | 'SIDE';
  /** SIDE only: the side thread (one per open side panel) the question belongs to. */
  threadId?: string;
  /**
   * SIDE only: present when the answer reads a read-only snapshot of the worktree taken at
   * this time, because implementation work was changing the live checkout. Absent when the
   * question reads the live checkout.
   */
  snapshotTakenAt?: string;
  /** SIDE only: untracked files left out of that snapshot by its size limits. */
  snapshotOmittedFileCount?: number;
  /** SIDE only: what the question is about, when it was asked from a finding or from lines of the diff. */
  subject?: AskSubject;
  /** A follow-up sent from the Review tab: the request item by item, which the agent answers by number. */
  reviewRequest?: ReviewRequestRecord;
  /** Reserved before admission; may be absent from runtime storage after a crash. */
  runId?: string;
  detail?: string;
  /**
   * The verified person whose words this is: the requester for a message made from a
   * request, otherwise the person who wrote it. Absent for this profile's local user.
   */
  author?: PersonActor;
  /**
   * A request's message only: the verified driver whose command passed it on, the requester too
   * when they drive. Its turn is theirs. Absent, the turn names no one.
   */
  sentBy?: PersonActor;
  /** The hub request this message was made from; it carries the requester as `author`. */
  requestId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QueueTaskInstructionRequest extends InstructionAttachments {
  taskId: string;
  runId: string;
  id: string;
  instruction: string;
}

export interface EditTaskInstructionRequest extends InstructionAttachments {
  taskId: string;
  id: string;
  /** Omit to remove a pending instruction. */
  instruction?: string;
  /** Its words as the person changing or removing it read them: words changed since are left as they are. */
  expected?: string;
}

export interface SendTaskInstructionRequest {
  taskId: string;
  id: string;
  runId: string;
}

export interface SaveTaskPromptRequest extends InstructionAttachments {
  taskId: string;
  prompt: string;
  draftOnly?: boolean;
}

export interface SaveTaskAgentDraftRequest {
  taskId: string;
  text?: string;
  attachmentDraftId?: string | null;
}

export interface Task {
  id: string;
  agentDraft?: string;
  /** The person's unsent review: comments, chosen suggestions and the note. */
  reviewDraft?: TaskReviewDraft;
  promptDraft?: string;
  agentAttachmentDraftId?: string;
  initialAttachmentIds?: string[];
  kind: 'NORMAL' | 'DESIGN';
  /** Selected instructions, independent of later library edits. Historical turns retain their prompt artifacts. */
  agentProfile?: import('./agentProfiles').CustomAgentProfile;
  /** Immutable agent-runtime binding for this task. */
  runtimeId: AgentRuntimeId;
  title: string;
  prompt: string;
  repositoryId: string;
  /**
   * Present only for tasks created through an idempotent client request.
   * Internally-created alternatives intentionally omit it.
   */
  creationToken?: string;
  /** SHA-256 of the normalized request paired with `creationToken`. */
  creationRequestFingerprint?: string;
  workflowPhase: WorkflowPhase;
  resolution: Resolution;
  completionPolicy: CompletionPolicy;
  phaseVersion: number;
  currentRunId?: string;
  currentAgentSessionId?: string;
  currentIterationId?: string;
  currentWorktreeId?: string;
  forkedAlternativeTaskIds: string[];
  forkedFromTaskId?: string;
  forkedFromRunId?: string;
  /** Historical source links for a copied Design. */
  sourceDesignId?: string;
  sourceDesignRevisionId?: string;
  designPreviewTarget?: import('./design').DesignPreviewTarget;
  acceptedWorkspaceSnapshotId?: string;
  /** The GitHub or GitLab issue or pull request the task was opened from. Immutable. */
  remoteSource?: import('./remoteWork').TaskRemoteSource;
  agentSettings: AgentExecutionSettings;
  createdAt: string;
  updatedAt: string;
  projection: StatusProjection;
}

export interface TaskIteration {
  id: string;
  taskId: string;
  actionRequestId: string;
  generationKey: string;
  status: 'ACTIVE' | 'SUPERSEDED' | 'COMPLETED' | 'CANCELED';
  branchName: string;
  baseRef?: string;
  baseSha: string;
  worktreeId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeRecord {
  id: string;
  taskId: string;
  iterationId: string;
  repositoryId: string;
  ownership: 'MANAGED' | 'EXTERNAL';
  worktreePath: string;
  branchName: string;
  baseRef?: string;
  baseSha: string;
  headSha?: string;
  status: WorktreeStatus;
  error?: string;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt?: string;
  /**
   * The repository's setup as this worktree took it when it was prepared, absent where the
   * repository has none: written only by setup itself.
   */
  setup?: WorktreeSetup;
}

/**
 * What a worktree's setup ran with and how it went. `environment`: the repository's plain
 * variables, which its turns' processes and its preview runs also get while the worktree exists.
 * `status` is absent where the repository has variables but no script. A failed one holds the first
 * turn until it runs again and succeeds, or the driver starts without it (`SKIPPED`).
 */
export interface WorktreeSetup {
  environment: Record<string, string>;
  status?: WorktreeSetupStatus;
  /** What the script printed, its last part, without credentials; or why it could not run. */
  log?: string;
  exitCode?: number;
  startedAt?: string;
  endedAt?: string;
}

export const WORKTREE_SETUP_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED'] as const;
export type WorktreeSetupStatus = (typeof WORKTREE_SETUP_STATUSES)[number];

export interface GitSnapshotRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  worktreePath: string;
  repoRoot: string;
  gitCommonDir: string;
  headSha?: string;
  branch?: string;
  baseRef?: string;
  baseSha?: string;
  upstreamRef?: string;
  upstreamSha?: string;
  aheadCount: number;
  behindCount: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  operationInProgress?: string;
  commitsAheadOfBase: number;
  committedDiffFileCount: number;
  workingDiffFileCount: number;
  diffStat: string;
  dirtyFingerprint: string;
  status: GitStatus;
  capturedAt: string;
  diffArtifactId?: string;
}

export interface RunRecord {
  id: string;
  /** Copied from the owning session so recovery never depends on a default runtime. */
  runtimeId: AgentRuntimeId;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  sessionId: string;
  serverInstanceId?: string;
  providerTurnId?: string;
  mode: AgentRunMode;
  origin: import('./agent').AgentRunOrigin;
  parentRunId?: string;
  generationKey?: string;
  retryOfRunId?: string;
  continuedFromRunId?: string;
  status: AgentRunStatus;
  recoveryState: AgentRecoveryState;
  requestedSettings: AgentExecutionSettings;
  observedSettings?: AgentExecutionSettings;
  promptArtifactId: string;
  outputArtifactId: string;
  diagnosticArtifactId: string;
  beforeGitSnapshotId?: string;
  afterGitSnapshotId?: string;
  terminalReason?: string;
  providerTerminalSource?: 'TURN_COMPLETED_NOTIFICATION' | 'RECOVERY_RESUME_RESPONSE';
  providerTerminalRawMessage?: import('./agent').AgentProtocolMessageReference;
  startedAt: string;
  lastEventAt?: string;
  endedAt?: string;
  finalArtifactId?: string;
  eventCount: number;
  lastEventType?: string;
  finalMessage?: string;
  /** Derived from the canonical runtime run. It contains no path or bytes. */
  attachmentSelection: import('./attachments').AgentAttachmentSelection[];
  attachmentSubmissions?: AttachmentSubmissionRecord[];
  /** What the run was billed to when it started; absent where the run records none. */
  billing?: import('./connections').ConnectionBilling;
}

export interface GitHubRepositoryRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  remoteName?: string;
  remoteUrl?: string;
  host?: string;
  owner?: string;
  repo?: string;
  status: GitHubRepositoryStatus;
  /** The commit an `LFS_FILES` check is of; another commit may hold none. */
  headSha?: string;
  error?: string;
  checkedAt: string;
}

export interface BranchPublicationRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  remoteName: string;
  /** Destination of an external-checkout push, without the user and password an https URL can carry, retained for recovery. */
  remoteUrl?: string;
  branchName: string;
  remoteRef: string;
  headSha?: string;
  /**
   * An opened pull request's branch head when the push was requested. The push
   * is leased on it, and finding the branch still there proves the push did not land.
   */
  previousRemoteSha?: string;
  status: BranchPublicationStatus;
  error?: string;
  requestedAt: string;
  updatedAt: string;
}

export interface PullRequestSnapshotRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  number?: number;
  url?: string;
  status: PullRequestStatus;
  state?: 'OPEN' | 'CLOSED' | 'MERGED' | string;
  isDraft?: boolean;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  mergedAt?: string | null;
  title?: string;
  bodyArtifactId?: string;
  observedAt: string;
  raw?: unknown;
}

export interface CiRollupRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  pullRequestNumber?: number;
  headSha?: string;
  status: CiChecksStatus;
  requiredStatus: CiChecksStatus;
  totalCount: number;
  pendingCount: number;
  passingCount: number;
  failingCount: number;
  skippedCount: number;
  canceledCount: number;
  checkDetails: GitHubCheckDetailRecord[];
  observedAt: string;
  raw?: unknown;
}

export interface ReviewRollupRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  pullRequestNumber?: number;
  headSha?: string;
  status: ReviewStatus;
  reviewDecision?: string;
  /** What people said on the pull request, as last read; kept from the previous observation when a read fails. */
  feedback?: import('./pullRequestFeedback').PullRequestFeedbackSummary;
  observedAt: string;
  raw?: unknown;
}

export interface MergeSnapshotRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  pullRequestNumber?: number;
  headSha?: string;
  status: MergeStatus;
  mergedAt?: string | null;
  observedAt: string;
  raw?: unknown;
}

/** Which artifact it is, as a task's detail names it: a client reads it by its id (`readArtifact`), never by where its host keeps it. */
export interface ArtifactDescriptor {
  id: string;
  taskId: string;
  runId?: string;
  kind: ArtifactKind;
  byteCount: number;
  createdAt: string;
  updatedAt: string;
}

/** An artifact as its host's store records it: with the file that holds it. */
export interface ArtifactRecord extends ArtifactDescriptor {
  path: string;
}

export interface DomainEvent {
  id: string;
  type: DomainEventType;
  taskId: string;
  iterationId?: string;
  runId?: string;
  agentSessionId?: string;
  serverInstanceId?: string;
  agentItemId?: string;
  interactionRequestId?: string;
  worktreeId?: string;
  previewGenerationId?: string;
  source:
    | 'ui'
    | 'provider'
    | 'process'
    | 'storage'
    | 'repository'
    | 'projection'
    | 'git'
    | 'github'
    | 'prompt'
    | 'preview';
  sourceEventId: string;
  /** Who caused the event, when the host knows from a verified source; `source` says which subsystem recorded it. */
  actor?: RecordActor;
  occurredAt: string;
  receivedAt: string;
  payload: unknown;
}

export interface RepositoryPreflight {
  path: string;
  status: RepositoryPreflightStatus;
  root?: string;
  headSha?: string;
  branch?: string;
  remotes: Array<{ name: string; url: string; direction: 'fetch' | 'push' }>;
  error?: string;
  checkedAt: string;
}

export type RepositoryStatus = 'AVAILABLE' | 'MISSING' | 'INVALID' | 'DISCONNECTED';

/**
 * Durable repository identity. The filesystem path is mutable connection metadata.
 * - `GIT_HOST`: a Git host's repository, named by `gitHost.id`, worked from its `checkout`.
 * - `FOLDER`: a folder a person added by hand, Local only or on a Git host: no row of a Git
 *   host's list names it.
 * - `DESIGN_MANAGED`: a Design's own repository.
 */
export interface Repository {
  id: string;
  kind: 'GIT_HOST' | 'FOLDER' | 'DESIGN_MANAGED';
  /** A `GIT_HOST` repository's Git host and its id there; owner and name are labels, refreshed by each fetch's loan. */
  gitHost?: GitHostRepositoryRecord;
  name: string;
  path: string;
  status: RepositoryStatus;
  headSha?: string;
  branch?: string;
  remotes: RepositoryPreflight['remotes'];
  error?: string;
  createdAt: string;
  updatedAt: string;
  checkedAt?: string;
}

/** A Git host's repository as This computer's or a runner's record names it: every step reads its host here. */
export interface GitHostRepositoryRecord {
  provider: import('./remoteWork').RemoteProvider;
  id: GitHostRepositoryId;
  owner: string;
  name: string;
}

/** A repository tasks work in: a Git host's or a folder; never a Design's own. */
export function isWorkRepository(repository: Pick<Repository, 'kind'> | undefined): boolean {
  return repository?.kind === 'GIT_HOST' || repository?.kind === 'FOLDER';
}

export interface RepositoryImpact {
  repositoryId: string;
  taskCount: number;
  activeRunCount: number;
  blockingReason?: string;
}

/** A saved filter over authoritative tasks; boards never own task membership. */
export const BOARD_COLORS = [
  'NEUTRAL',
  'BLUE',
  'AMBER',
  'GREEN',
  'ROSE',
  'VIOLET'
] as const;

export type BoardColor = (typeof BOARD_COLORS)[number];

/**
 * Where a task lives: on this computer, local and private, or on one of the team's runners,
 * read through the hub. A saved view may hold either or both.
 */
export const TASK_LOCATIONS = ['LOCAL', 'RUNNER'] as const;

export type TaskLocationValue = (typeof TASK_LOCATIONS)[number];

export interface Board {
  id: string;
  name: string;
  color: BoardColor;
  /** This computer's repositories it holds; none holds them all. Runner tasks belong to none of them. */
  repositoryIds: string[];
  workflowPhases: WorkflowPhase[];
  /** The locations it holds; none holds both. */
  locations: TaskLocationValue[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateBoardRequest {
  name: string;
  color: BoardColor;
  repositoryIds: string[];
  workflowPhases: WorkflowPhase[];
  locations: TaskLocationValue[];
}

export interface UpdateBoardRequest extends CreateBoardRequest {
  boardId: string;
}

export interface DisconnectRepositoryRequest {
  repositoryId: string;
  confirmed: boolean;
}

export interface ReconnectRepositoryRequest {
  repositoryId: string;
  path: string;
}

export interface TaskSnapshot {
  schemaVersion: typeof TASK_STORE_SCHEMA_VERSION;
  repositories: Repository[];
  boards: Board[];
  tasks: Task[];
  taskInstructions: TaskInstruction[];
  designTurns: DesignTurn[];
  designReferences: DesignReference[];
  designRevisions: DesignRevision[];
  designSourceActions: import('./design').DesignSourceAction[];
  iterations: TaskIteration[];
  worktrees: WorktreeRecord[];
  gitSnapshots: GitSnapshotRecord[];
  githubRepositories: GitHubRepositoryRecord[];
  branchPublications: BranchPublicationRecord[];
  pullRequests: PullRequestSnapshotRecord[];
  ciRollups: CiRollupRecord[];
  reviewRollups: ReviewRollupRecord[];
  mergeSnapshots: MergeSnapshotRecord[];
  runs: RunRecord[];
  agentServers: AgentServerInstance[];
  agentSessions: AgentSessionRecord[];
  agentItems: AgentItemRecord[];
  agentPlanRevisions: AgentPlanRevisionRecord[];
  agentUsageSnapshots: AgentUsageSnapshotRecord[];
  agentSettingsObservations: AgentSettingsObservationRecord[];
  agentSubagentObservations: AgentSubagentObservationRecord[];
  interactionRequests: InteractionRequestRecord[];
  previewGenerations: PreviewGenerationRecord[];
  events: DomainEvent[];
  artifacts: ArtifactRecord[];
  attachments: TaskAttachmentRecord[];
}

/** The records of one task's Preview conversation, apart from its own agent work. */
export interface PreviewAgentConversationRecords {
  runs: RunRecord[];
  items: AgentItemRecord[];
  instructions: TaskInstruction[];
  interactions: InteractionRequestRecord[];
  sessions: AgentSessionRecord[];
  plans: AgentPlanRevisionRecord[];
}

export interface DesignDetailSnapshot {
  repositorySetup?: DesignRepositorySetup;
  schemaVersion: typeof TASK_STORE_SCHEMA_VERSION;
  design: DesignListItem;
  task: Task;
  repository: Repository;
  turns: DesignTurn[];
  references: DesignReference[];
  attachments: TaskAttachmentRecord[];
  projectFiles: import('./design').DesignProjectFile[];
  projectFilesTruncated: boolean;
  revisions: DesignRevision[];
  readyContext: import('./design').DesignReadyContextEntry[];
  conversation: DesignConversationEntry[];
  previousConversationCursor?: string;
  interactions: InteractionRequestRecord[];
  sessions: AgentSessionRecord[];
  items: AgentItemRecord[];
  currentIteration?: TaskIteration;
  currentWorktree?: WorktreeRecord;
  currentRun?: RunRecord;
  currentSession?: AgentSessionRecord;
  currentPreview?: PreviewGenerationRecord;
  /**
   * The Design's detached Preview conversation on its workspace, which drafts `preview.yaml`.
   * Its runs, questions and messages never appear in `turns`, `interactions` or `sessions`.
   */
  previewAgent?: PreviewAgentConversationRecords;
  origin?: import('./design').DesignOrigin;
  canvas: DesignCanvasProjection;
  actions: DesignActionAvailability;
}

export interface BoardAgentReviewSummary {
  status: AgentReviewGateStatus;
  runId?: string;
  hasResult: boolean;
  /** Open findings by severity, after the person's decisions. */
  findingCounts: Partial<Record<AgentReviewFindingSeverity, number>>;
  /** `effectiveReviewGateStatus` of the review: the status once every decision applies, which can differ from `status` both ways. */
  effectiveStatus: AgentReviewGateStatus;
  /** The agent answered the request after this review; true when an item waits on the person's decision. */
  requestAnswered?: import('./agentReviewFindings').ReviewRequestAnswerState;
}

export type BoardStatusProjection = Pick<
  StatusProjection,
  | 'agentRun'
  | 'worktree'
  | 'git'
  | 'githubPullRequest'
  | 'githubPullRequestNumber'
  | 'githubPullRequestUrl'
  | 'ciChecks'
  | 'reviews'
  | 'merge'
  | 'branchPublication'
  | 'health'
  | 'summary'
  | 'implementationRetry'
  | 'updatedAt'
> & {
  agentReview: BoardAgentReviewSummary;
};

/** The facts behind a delivery state, read from the task's latest pull request evidence. */
export interface BoardDeliveryFacts {
  /** The checks that failed for the pull request's head: the first three names, and how many failed. */
  failingChecks?: { names: string[]; count: number };
  /** Who asked for changes and how many threads are unresolved. */
  feedback?: Pick<import('./pullRequestFeedback').PullRequestFeedbackSummary, 'unresolvedCount' | 'reviewers'>;
  /** The platform holds the merge back on a base that moved. */
  baseMoved?: { base: string; reason: 'BEHIND' | 'CONFLICTS' };
  /** Why the last push failed, as recorded. */
  pushError?: string;
  /** Whose move a pull request with requested changes waits on (`reviewTurn`). */
  turn?: 'AUTHOR' | 'REVIEWERS';
  /**
   * A merge in progress in the task's own worktree beside an open pull request,
   * as PR Status reads it: Push update finishes it. Git counts the files it
   * stopped on as conflicted until then, resolved or not.
   */
  mergeInProgress?: boolean;
}

export interface BoardTaskSummary {
  id: string;
  title: string;
  repositoryId: string;
  workflowPhase: WorkflowPhase;
  completionPolicy: CompletionPolicy;
  currentRunId?: string;
  forkedFromTaskId?: string;
  updatedAt: string;
  projection: BoardStatusProjection;
  /** The pull request it was opened from was rewritten under a worktree with nothing of its own (`pullRequestRewrittenUnder`). */
  pullRequestRewritten?: boolean;
  /** What a delivery that waits on the person turns on, for the Inbox to say beside its word. */
  delivery?: BoardDeliveryFacts;
}

export interface BoardSnapshot {
  schemaVersion: typeof TASK_STORE_SCHEMA_VERSION;
  repositories: Repository[];
  boards: Board[];
  tasks: BoardTaskSummary[];
  interactionRequests: InteractionRequestRecord[];
}

export type ClientTextExcerptAvailability =
  | { kind: 'BOUNDED_ARTIFACT'; artifactId: string }
  | { kind: 'NOT_AVAILABLE' };

export interface ClientTextExcerpt {
  collection: 'runs' | 'agentItems' | 'events';
  recordId: string;
  fieldPath: string;
  originalByteCount: number;
  displayedByteCount: number;
  availableContent: ClientTextExcerptAvailability;
}

export interface TaskDetailSnapshot {
  agentAttachmentDraft?: AttachmentDraftSnapshot;
  taskInstructions: TaskInstruction[];
  schemaVersion: typeof TASK_STORE_SCHEMA_VERSION;
  task: Task;
  repository?: Repository;
  iterations: TaskIteration[];
  worktrees: WorktreeRecord[];
  gitSnapshots: GitSnapshotRecord[];
  githubRepositories: GitHubRepositoryRecord[];
  branchPublications: BranchPublicationRecord[];
  pullRequests: PullRequestSnapshotRecord[];
  ciRollups: CiRollupRecord[];
  reviewRollups: ReviewRollupRecord[];
  mergeSnapshots: MergeSnapshotRecord[];
  runs: RunRecord[];
  agentServers: AgentServerInstance[];
  agentSessions: AgentSessionRecord[];
  agentItems: AgentItemRecord[];
  agentPlanRevisions: AgentPlanRevisionRecord[];
  agentUsageSnapshots: AgentUsageSnapshotRecord[];
  agentSettingsObservations: AgentSettingsObservationRecord[];
  agentSubagentObservations: AgentSubagentObservationRecord[];
  interactionRequests: InteractionRequestRecord[];
  previewGenerations: PreviewGenerationRecord[];
  events: DomainEvent[];
  artifacts: ArtifactDescriptor[];
  attachments: TaskAttachmentRecord[];
  textExcerpts: ClientTextExcerpt[];
  /** Process-owned post-run captures that have not settled yet. Never persisted. */
  postRunEvidencePendingRunIds?: string[];
}

export interface CreateTaskRequest {
  agentProfileId?: string;
  title: string;
  prompt: string;
  repositoryId: string;
  /** Stable across retries of one logical create action. */
  creationToken?: string;
  completionPolicy?: CompletionPolicy;
  runtimeId?: AgentRuntimeId;
  agentSettings?: AgentExecutionSettings;
  attachmentDraftId?: string;
  /** An issue the task works on. Its text is captured when the task is created. */
  issue?: import('./remoteWork').RemoteWorkRef;
}

export interface ExistingWorktree {
  worktreePath: string;
  branchName?: string;
  isPrimary?: boolean;
  unavailableReason?: string;
  existingTaskId?: string;
  existingTask?: Pick<Task, 'title' | 'workflowPhase'>;
}

export interface PreviewImportRequest {
  repositoryId: string;
  worktreePath: string;
  branchName: string;
  /** Omit to compare with the repository's local default branch. */
  baseRef?: string;
}

export interface ImportPreview {
  baseRef: string;
  baseSha: string;
  headSha: string;
  commitCount: number;
  commits: Array<{ sha: string; subject: string }>;
  fileCount: number;
  files: Array<{ path: string; status: string; additions?: number; deletions?: number }>;
  unavailableReason?: string;
}

export interface ImportTaskRequest {
  repositoryId: string;
  worktreePath: string;
  branchName: string;
  baseRef: string;
  title: string;
  prompt: string;
  runtimeId?: AgentRuntimeId;
  agentSettings?: AgentExecutionSettings;
}

export interface ReconnectWorktreeRequest {
  taskId: string;
  worktreePath: string;
}

export interface UpdateWorktreeComparisonRequest {
  taskId: string;
  baseRef: string;
}

export interface StartRunRequest {
  taskId: string;
  instruction?: string;
  mode?: Exclude<AgentRunMode, 'REVIEW'>;
  settings?: AgentExecutionSettings;
  /** A request from the Review tab that starts the task's first turn: the instruction item by item. */
  reviewRequest?: ReviewRequestRecord;
}

export interface CancelRunRequest {
  runId: string;
}

export interface SteerRunRequest extends InstructionAttachments {
  clientMessageId?: string;
  taskId: string;
  runId: string;
  instruction: string;
}

export interface ContinueRunRequest extends InstructionAttachments {
  clientMessageId?: string;
  taskId: string;
  runId: string;
  instruction?: string;
  /** Sent from the Review tab with its instruction: the request item by item. */
  reviewRequest?: ReviewRequestRecord;
  settings?: AgentExecutionSettings;
}

export interface RetryRunRequest extends InstructionAttachments {
  clientMessageId?: string;
  taskId: string;
  runId: string;
  strategy: AgentRetryStrategy;
  instruction?: string;
  settings?: AgentExecutionSettings;
}

/**
 * What a follow-up, a retry or a sent message answers: the task its turn runs in and the run that
 * carries it. A message answers once the host holds it (SENDING), under the run reserved for it;
 * its turn starts after, and a start that fails lands on the message as FAILED.
 */
export interface TurnReceipt {
  taskId: string;
  runId: string;
}

export interface StartReviewRequest {
  taskId: string;
  runId?: string;
  target?: AgentReviewTarget;
  settings?: AgentExecutionSettings;
}

/** A side question to the task's implementation agent, idempotent by `messageId`. */
export interface AskSideQuestionRequest {
  taskId: string;
  /** Lowercase UUID generated by the renderer for the open side panel. */
  threadId: string;
  /** Lowercase UUID; repeating it returns the recorded question. */
  messageId: string;
  text: string;
  /**
   * The runtime, model and reasoning effort that answer this question, independent of the
   * main conversation; the task's own when absent. The answer is read-only whatever it is.
   */
  model?: SideQuestionModelChoice;
  subject?: AskSubject;
}

/**
 * What an Ask question is about: a finding of the task's current review; a line
 * range of the current diff (the old side's numbers on removed lines); a section
 * of the review gate's walkthrough, by its index; a changed file; or a thread
 * of the task's pull request.
 */
export type AskSubject =
  | { kind: 'FINDING'; reviewRunId: string; findingId: string }
  | { kind: 'LINES'; path: string; side: 'NEW' | 'OLD'; line: number; endLine?: number }
  | { kind: 'STAGE'; reviewRunId: string; section: number }
  | { kind: 'FILE'; path: string }
  | { kind: 'THREAD'; discussionId: string };

/** `connectionId`: the task session's connection, which Ask runs on; absent, the runtime's own login. */
export type SideQuestionModelChoice = Pick<AgentExecutionSettings, 'model' | 'modelProvider' | 'reasoningEffort' | 'connectionId'> & {
  runtimeId: AgentRuntimeId;
};

export interface StopSideQuestionRequest {
  taskId: string;
  runId: string;
}

export interface EndSideThreadRequest {
  taskId: string;
  threadId: string;
}

export interface UpdateAgentNativeSessionRequest {
  taskId: string;
  sessionId: string;
  runtimeId: AgentRuntimeId;
  controlId: string;
  value: AgentSessionControlValue;
  revision: string;
}

export interface UpdateAgentNativeSessionResult {
  taskId: string;
  sessionId: string;
  runtimeId: AgentRuntimeId;
  native: import('./agent').AgentJsonValue;
  controls: AgentSessionControlSet;
}

export interface RespondToInteractionRequest {
  taskId: string;
  runId: string;
  interactionRequestId: string;
  decision: import('./agent').AgentInteractionDecision;
}

export interface InspectWorktreePreparationRequest {
  taskId: string;
}

export interface WorktreeBaseOption {
  /** Canonical local branch ref. Absent only for the current detached HEAD. */
  refName?: string;
  displayName: string;
  sha: string;
  current: boolean;
}

export interface WorktreePreparationCreateInspection {
  mode: 'CREATE';
  taskId: string;
  repositoryName: string;
  bases: WorktreeBaseOption[];
}

export interface WorktreePreparationRecoveryInspection {
  mode: 'RECOVER';
  taskId: string;
  repositoryName: string;
  worktree: WorktreeRecord;
}

export type WorktreePreparationInspection =
  | WorktreePreparationCreateInspection
  | WorktreePreparationRecoveryInspection;

export type PrepareWorktreeRequest =
  | {
      taskId: string;
      intent: 'CREATE';
      /** Canonical local branch ref. Absent only for the inspected detached HEAD. */
      baseRef?: string;
      expectedBaseSha: string;
    }
  | {
      taskId: string;
      intent: 'RECOVER';
    };

/**
 * After a worktree's setup failed: run it again, with the repository's setup as it is saved
 * now, or start the first turn without it.
 */
export interface RunWorktreeSetupRequest {
  taskId: string;
  intent: 'RUN' | 'SKIP';
}

export type PrepareWorktreeResult =
  | { outcome: 'PREPARED'; worktree: WorktreeRecord }
  | {
      outcome: 'BASE_CHANGED';
      inspection: WorktreePreparationCreateInspection;
    }
  | { outcome: 'BASE_ALREADY_BOUND'; worktree: WorktreeRecord };

export interface RefreshEvidenceRequest {
  taskId: string;
}

export interface CreateDeliveryCommitRequest {
  taskId: string;
}

export interface TransitionTaskRequest {
  taskId: string;
  toPhase: WorkflowPhase;
}

/** Reopen undoes Archive: the host returns the task to the phase it was archived from (`phaseArchivedFrom`). */
export interface ReopenTaskRequest {
  taskId: string;
}

export interface DeleteTaskRequest {
  taskId: string;
  removeWorktree?: boolean;
}

export interface DeleteTaskResult {
  taskId: string;
  removedWorktree: boolean;
  /** A Design's workspaces in the person's own repository, which its deletion leaves in place. */
  retainedWorktrees?: Array<{ path: string; branchName: string }>;
}

export interface ReadArtifactRequest {
  artifactId: string;
  /** The task it is a record of: a hub's read names it, and the host checks it. */
  taskId?: string;
}

export interface ReadProtocolMessageRequest {
  /** The task one of whose records names the message: through a hub, only such a message is read. */
  taskId: string;
  reference: import('./agent').AgentProtocolMessageReference;
}

export interface ProtocolMessageRecord {
  raw: string;
  metadata?: Record<string, unknown>;
}

export interface RefinePromptRequest {
  requestId?: string;
  repositoryId: string;
  input: string;
  title?: string;
  attachmentDraftId?: string;
  runtimeId?: AgentRuntimeId;
  model?: string;
  modelProvider?: import('./agent').AgentModelProviderId;
  targetRuntimeId?: AgentRuntimeId;
  targetModel?: string;
  targetModelProvider?: import('./agent').AgentModelProviderId;
}

export interface CancelPromptRefinementRequest {
  requestId: string;
  runtimeId?: AgentRuntimeId;
}

export interface PromptRefinementEvidence {
  repositoryInspection: 'none' | 'focused' | 'expanded';
  repositoryFilesInspected: string[];
  attachmentIdsInspected: string[];
  attachmentIdsReferenced: string[];
}

export interface RefinePromptResponse {
  prompt: string;
  titleSuggestion: string;
  source: 'model' | 'unchanged-fallback';
  evidence: PromptRefinementEvidence;
  warning?: string;
  /** What the refinement's turn was billed to, recorded as it started; absent where none ran. */
  billing?: import('./connections').ConnectionBilling;
}

export interface UpdateAppSettingsRequest {
  discourseDefaults?: import('./discourse').DiscourseDefaults;
  theme?: import('./agent').TaskManagerThemePreference;
  themePreset?: import('./agent').TaskManagerThemePreset;
  autoInstallUpdatesOnQuit?: boolean;
  firstLaunchSetupCompleted?: boolean;
  disabledRuntimeIds?: import('./agent').AgentRuntimeId[];
  defaultRuntimeId?: import('./agent').AgentRuntimeId;
  defaultModel?: string | null;
  defaultModelProvider?: import('./agent').AgentModelProviderId | null;
  defaultReasoningEffort?: string | null;
  promptRefinementModel?: string | null;
  promptRefinementRuntimeId?: import('./agent').AgentRuntimeId | null;
  promptRefinementModelProvider?: import('./agent').AgentModelProviderId | null;
  previewRecipeGenerationModel?: string | null;
  previewRecipeGenerationRuntimeId?: import('./agent').AgentRuntimeId | null;
  previewRecipeGenerationModelProvider?: import('./agent').AgentModelProviderId | null;
  reviewModel?: string | null;
  reviewRuntimeId?: import('./agent').AgentRuntimeId | null;
  reviewModelProvider?: import('./agent').AgentModelProviderId | null;
  reviewReasoningEffort?: string | null;
  sideQuestionModel?: string | null;
  sideQuestionRuntimeId?: import('./agent').AgentRuntimeId | null;
  sideQuestionModelProvider?: import('./agent').AgentModelProviderId | null;
  sideQuestionReasoningEffort?: string | null;
  externalExecutables?: Partial<import('./agent').ExternalExecutablePathSettings>;
  runtimeExecutablePaths?: Record<import('./agent').AgentRuntimeId, string | null>;
  /** One agent's declared options, merged over those it has. */
  runtimeOptions?: Record<import('./agent').AgentRuntimeId, Record<string, string>>;
  commitIdentity?: import('./taskCommits').GitIdentity;
  selectedRepositoryId?: string | null;
}

export type ExternalToolId = 'git';
export type ExternalToolResolutionSource = 'env' | 'override' | 'settings' | 'auto';
/** It ran; no executable was found where it was looked for; or one was found and did not answer its version. */
export type ExternalToolProbeStatus = 'ok' | 'missing' | 'error';

export interface ExternalToolProbeResult {
  tool: ExternalToolId;
  label: string;
  required: boolean;
  source: ExternalToolResolutionSource;
  configuredPath: string | null;
  executable: string;
  resolvedPath: string | null;
  status: ExternalToolProbeStatus;
  version: string | null;
  error: string | null;
  /** How this computer gets it, while it is missing. */
  install?: ExternalToolInstall;
}

/** The system's own installer, which Task Monki opens; or the maker's page, with the package manager's command where one was found. */
export type ExternalToolInstall = { kind: 'SYSTEM_DIALOG' } | { kind: 'PAGE'; url: string; command?: string };

export interface ExternalToolStatusReport {
  tools: Record<ExternalToolId, ExternalToolProbeResult>;
  refreshedAt: string;
}

export interface TestExternalToolRequest {
  tool: ExternalToolId;
  executablePath?: string | null;
}

export type OpenTargetAppId =
  | 'vscode'
  | 'vscode-insiders'
  | 'cursor'
  | 'windsurf'
  | 'sublime'
  | 'intellij-idea'
  | 'xcode'
  | 'default';

export interface OpenTargetDetectedApp {
  id: OpenTargetAppId;
  label: string;
}

export type OpenTargetRef =
  | {
      type: 'previewSource';
      taskId: string;
      attemptId: string;
      sourceIndex: number;
    }
  | {
      type: 'repository';
      repositoryId: string;
    }
  | {
      type: 'worktree';
      worktreeId: string;
      taskId?: string;
    }
  | {
      type: 'worktreeFile';
      worktreeId: string;
      relativePath: string;
      taskId?: string;
      line?: number;
      column?: number;
    };

export interface InspectOpenTargetRequest {
  target: OpenTargetRef;
}

export interface OpenTargetInspection {
  target: {
    type: OpenTargetRef['type'];
    kind: 'file' | 'directory' | 'other' | 'missing';
  };
  apps: OpenTargetDetectedApp[];
  preferredAppId: OpenTargetAppId;
  revealLabel: string;
  canOpen: boolean;
  canReveal: boolean;
  canOpenTerminal: boolean;
  canCopyFileContents: boolean;
  copyFileContentsDisabledReason?: string;
  disabledReason?: string;
}

export type OpenTargetAction =
  | 'open'
  | 'reveal'
  | 'openTerminal'
  | 'copyPath'
  | 'copyFileContents';

export interface ExecuteOpenTargetActionRequest {
  target: OpenTargetRef;
  action: OpenTargetAction;
  appId?: OpenTargetAppId;
}

export interface OpenTargetActionResult {
  ok: boolean;
  message?: string;
  clipboardText?: string;
}

/**
 * The worktree files read at once on This computer, and checked at once against Git's ignore rules:
 * as many as one `git check-ignore` takes.
 */
export const WORKTREE_FILES_AT_ONCE = 256;

/** A file in a task's worktree, read as text to show the unchanged lines around a captured change. */
export interface ReadWorktreeFileRequest {
  taskId: string;
  worktreeId: string;
  /** Relative to the worktree root; a path that leaves the worktree is refused. */
  relativePath: string;
}

export type WorktreeFileRead =
  | {
      status: 'TEXT';
      /** The file's UTF-8 text, exactly as stored (a byte order mark and line endings kept). */
      text: string;
      /**
       * Git's blob id for the bytes read, the SHA-1 of "blob <size>\0<bytes>", so a
       * caller can tell whether the file is the version a captured diff shows.
       */
      blobSha1: string;
    }
  | { status: 'MISSING' | 'NOT_FILE' | 'BINARY' | 'TOO_LARGE' };

export interface GitHubPreflightRequest {
  taskId: string;
}

export interface PublishBranchRequest {
  taskId: string;
}

export interface CreatePullRequestRequest {
  taskId: string;
  title?: string;
  /** Target for a new imported-work PR. An existing PR keeps its own target. */
  baseBranch?: string;
  /** For a task opened from an issue: close it when the new pull request merges. */
  closeIssue?: boolean;
}

export interface RefreshGitHubRequest {
  taskId: string;
}

export type AppEventScope =
  | { kind: 'APP' }
  | { kind: 'TASK'; taskId: string }
  | { kind: 'DESIGN'; designId: string }
  | { kind: 'DISCOURSE'; conversationId: string; waveId?: string; jobId?: string };

export interface AppUpdateEvent {
  type:
    | 'task.updated'
    | 'run.started'
    | 'run.output'
    | 'run.activity'
    | 'run.state.updated'
    | 'run.diagnostic'
    | 'run.terminal'
    | 'interaction.updated'
    | 'repository.updated'
    | 'board.updated'
    | 'board.deleted'
    | 'worktree.updated'
    | 'git.updated'
    | 'github.updated'
    | 'prompt.refined'
    | 'runtime.updated'
    | 'projection.updated'
    | 'finding.updated'
    | 'preview.updated'
    | 'preview.recipe-generation.updated'
    | 'preview.log.updated'
    | 'task.deleted'
    | 'design.updated'
    | 'discourse.summary.updated'
    | 'discourse.message.appended'
    | 'discourse.wave.updated'
    | 'discourse.job.updated'
    | 'discourse.delta'
    | 'connection.updated'
    | 'download.updated'
    | 'tool.updated';
  scope: AppEventScope;
  iterationId?: string;
  runId?: string;
  worktreeId?: string;
  previewGenerationId?: string;
  payload: unknown;
  at: string;
}

/**
 * What a `run.output` event carries: text a turn streamed, already redacted and appended to the
 * run's output artifact. `MESSAGE` is the agent's reply, under the provider item it belongs to (the
 * `providerItemId` its stored item will have); `OTHER` is everything else it streamed: reasoning,
 * command output, a plan, a diff. Telemetry: no workflow decision reads it.
 */
export interface RunOutputPayload {
  kind: 'MESSAGE' | 'OTHER';
  itemId?: string;
  text: string;
}

/** At most this much text rides one `run.output` event, so each stays a small frame on every client transport, a hub's too. */
export const RUN_OUTPUT_EVENT_MAX_BYTES = 8 * 1024;

/** An event about one task, whose scope follows from its task. */
export type TaskAppUpdateEvent = Omit<AppUpdateEvent, 'scope'> & {
  taskId: string;
};

/** The task an event is about, a Design being one; undefined for any other event. */
export function eventTaskId({ scope }: Pick<AppUpdateEvent, 'scope'>): string | undefined {
  return scope.kind === 'TASK' ? scope.taskId : scope.kind === 'DESIGN' ? scope.designId : undefined;
}

export function createInitialProjection(now: string): StatusProjection {
  return {
    requestedAction: 'NONE',
    agentRun: 'IDLE',
    repositoryPreflight: 'UNKNOWN',
    worktree: 'NOT_CREATED',
    git: 'NOT_INSPECTED',
    githubRepository: 'NOT_CHECKED',
    branchPublication: 'NOT_PUSHED',
    githubPullRequest: 'UNLINKED',
    ciChecks: 'NOT_APPLICABLE',
    reviews: 'NOT_APPLICABLE',
    agentReview: { status: 'NOT_RUN' },
    merge: 'NOT_APPLICABLE',
    health: 'INFO',
    summary: 'Not started.',
    findings: [],
    updatedAt: now
  };
}

/**
 * Why Task Monki's Git evidence keeps a completed implementation turn out of Review: the worktree
 * holds no change against its base, or the agent was refused a command and the turn changed nothing.
 */
export const IMPLEMENTATION_RETRY_CAUSES = ['NO_CHANGE', 'EXECUTION_REFUSED'] as const;
export type ImplementationRetryCause = (typeof IMPLEMENTATION_RETRY_CAUSES)[number];

/** The current run's blocked outcome, if any. */
export function currentImplementationRetry(
  task: {
    currentRunId?: string;
    projection: Pick<StatusProjection, 'implementationRetry'>;
  }
): StatusProjection['implementationRetry'] {
  const retry = task.projection.implementationRetry;
  return retry && retry.runId === task.currentRunId ? retry : undefined;
}

/**
 * The words a blocked outcome is named by: a turn that changed nothing is not a failure to retry,
 * and Send comes first after it; a refused command needs a retry.
 */
export function implementationRetryTitle(cause: ImplementationRetryCause | undefined): string {
  return cause === 'NO_CHANGE' ? 'No files changed' : 'Needs retry';
}

export function getImplementationRetryReason(
  task: Parameters<typeof currentImplementationRetry>[0]
): string | undefined {
  return currentImplementationRetry(task)?.reason;
}
