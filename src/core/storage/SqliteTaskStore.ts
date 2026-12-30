import { pushProblem } from '../../shared/pushProblem';
import { validateAgentProfile, type CustomAgentProfile } from '../../shared/agentProfiles';
import { filesOfTask, filesSaid, saidInChat, type GivenFile } from '../chat/chatFiles';
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_TOTAL_BYTES } from '../../shared/attachments';
import { askedFor, isTurnUnderWay, mainChat, type ArrangeChatsRequest, type Chat, type ChatMessage } from '../../shared/chat';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentExecutionSettings,
  AgentItemRecord,
  AgentProtocolMessageReference,
  AgentRunMode,
  AgentServerInstance,
  AgentSessionRecord,
  ArtifactKind,
  ArtifactRecord,
  Board,
  BoardSnapshot,
  BoardDeliveryFacts,
  BoardTaskSummary,
  BranchPublicationRecord,
  CiRollupRecord,
  CreateBoardRequest,
  CreateDesignRequest,
  CreateTaskRequest,
  ImportTaskRequest,
  DuplicateDesignRequest,
  DesignConversationEntry,
  DesignDetailSnapshot,
  ConversationRecords,
  DesignConversationPage,
  DesignListItem,
  DesignReference,
  DesignRevision,
  DesignSourceAction,
  DesignTurn,
  DesignTurnCheckpoint,
  DesignTurnOutcome,
  RestoreDesignRevisionRequest,
  ListDesignConversationRequest,
  DomainEvent,
  GitSnapshotRecord,
  GitHubRepositoryRecord,
  InteractionRequestRecord,
  MergeSnapshotRecord,
  PullRequestSnapshotRecord,
  PreviewGenerationRecord,
  ReviewRollupRecord,
  Repository,
  RepositoryPreflight,
  RunRecord,
  Task,
  TaskAttachmentRecord,
  TaskDetailSnapshot,
  AttachmentContent,
  AttachmentDraftSnapshot,
  StageAttachmentBytesInput,
  StagedAttachmentRecord,
  TaskIteration,
  TaskSnapshot,
  UpdateBoardRequest,
  LocalWorktreeSetup,
  WorktreeRecord,
  WorktreeSetup
} from '../../shared/contracts';
import { DESIGN_LIMITS, designCanvasRevision, validateDesignPreviewTarget } from '../../shared/design';
import { startsFromExistingWork } from '../../shared/promptTemplates';
import {
  PULL_REQUEST_FEEDBACK_LIMITS,
  feedbackTurnFacts,
  reviewTurn,
  unresolvedDiscussionCount,
  type PullRequestFeedback,
  type PullRequestFeedbackSummary
} from '../../shared/pullRequestFeedback';
import {
  leavablePullRequestHeads,
  parseRemoteWorkReference,
  pullRequestRewrittenUnder,
  remoteWorkKey,
  taskRemoteSourceRef,
  type RemoteWorkRef,
  type TaskRemoteSource
} from '../../shared/remoteWork';
import { REVIEW_WALKTHROUGH_MAX_BYTES } from '../../shared/reviewWalkthrough';
import {
  REVIEW_FINDING_DECISION_LIMIT,
  REVIEW_REQUEST_ITEM_DECISION_LIMIT,
  TASK_STORE_SCHEMA_VERSION,
  ARTIFACT_KINDS,
  CODEX_RUNTIME_ID,
  baseMovedReason,
  completionPolicyRequiresMerge,
  completionPolicyRequiresPassingChecks,
  createInitialProjection,
  isDetachedRunMode,
  isDetachedSessionRole,
  isImplementationRunMode,
  effectiveReviewGateStatus,
  isEmptyReviewDraft,
  isTaskCreationToken,
  openReviewFindings,
  reviewDraftProblem,
  holdsUnshippedWork,
  verifiedChecksMatchMergeHead,
  type ReviewFindingDecision,
  type ReviewRequestItemDecision,
  type TaskReviewDraft,
  isListedRepository,
  isWorkRepository
} from '../../shared/contracts';
import { parseViewFilter } from '../../shared/personPreferences';
import {
  enforcePosixMode,
  isOwnedByCurrentUser,
  posixModeMatches
} from '../filesystem/secureFilesystem';
import { applyEventToState, createEmptyState, type StoreState } from '../projection/reducer';
import { createDomainEvent } from './domainEvent';
import {
  AttachmentAdoptionAmbiguousError,
  validateTaskAttachmentRecords,
  type StoredAttachmentContent,
  type VerifiedDraftAttachment,
  type VerifiedTaskAttachment
} from './TaskAttachmentStorage';
import { AttachmentStoreError } from './AttachmentErrors';
import {
  validateCurrentStoreRecords,
  validatePullRequestFeedbackSummary,
  validatePullRequestObservation,
  validateChat,
  validateChatMessage,
  validateTaskRemoteSource
} from './currentStoreValidation';
import {
  AppDatabase
} from './sqlite/AppDatabase';
import { listChange } from './sqlite/listChange';
import type { ManagedFileStore } from './sqlite/ManagedFileStore';
import { frozen, storedCopy } from './sqlite/runtimeStateChange';
import { sameRecord } from './sqlite/sameRecord';
import {
  TaskStateMapper,
  type PersistedTaskState
} from './sqlite/TaskStateMapper';
import {
  SqliteTaskAttachmentStore,
  deleteUnownedDraftAttachments,
  type PreparedSqliteAttachmentAppend,
  type PreparedSqliteAttachmentDraft
} from './sqlite/SqliteTaskAttachmentStore';
import { SqliteTaskArtifactStore } from './sqlite/SqliteTaskArtifactStore';
import type {
  TaskAgentRuntimeAccess,
  TaskAgentRuntimeSnapshot,
  TaskRuntimeEventSink
} from '../agent/AgentRuntimeStore';
import { UserFacingError } from '../../shared/userFacingError';

export interface CreateTaskStoreInput extends CreateTaskRequest {
  agentProfile?: CustomAgentProfile;
  /**
   * Internal idempotency source retained when the service persists runtime-
   * resolved settings. It is never copied into the durable task record.
   */
  creationFingerprintInput?: CreateTaskRequest;
  /** The issue the task was opened from, as the service read it from the platform. */
  remote?: RemoteTaskSourceInput;
  /** A chat without a task. */
  talk?: boolean;
  /** The bot whose talk with the person it is. */
  botId?: string;
  /** The bots' own checkout of the project (`Task.botCheckout`). */
  botCheckout?: true;
}

interface RemoteTaskSourceInput {
  /** The source without its artifact, which the store creates from `snapshot`. */
  source: Omit<TaskRemoteSource, 'snapshotArtifactId'>;
  /** The captured text agents read, stored as the task's `remote-source` artifact. */
  snapshot: string;
}

/** A pull request opened as a task: its managed worktree starts at the exact head. */
interface OpenRemoteWorktreeInput {
  branchName: string;
  worktreePath: string;
  baseRef?: string;
  baseSha: string;
  headSha: string;
}

export interface ImportedTaskEvidence {
  snapshot: Omit<GitSnapshotRecord, 'id' | 'taskId' | 'iterationId' | 'worktreeId' | 'capturedAt' | 'diffArtifactId'>;
  diffEvidence: string;
}

export interface ManagedDesignRepositoryInput {
  id: string;
  name: string;
  path: string;
  headSha: string;
  branch: string;
  checkedAt: string;
}

export interface CreateDesignBundleInput {
  agentProfile?: CustomAgentProfile;
  request: CreateDesignRequest;
  agentSettings: AgentExecutionSettings;
  repository: ManagedDesignRepositoryInput | Repository;
}

export interface CreateDesignBundleResult {
  task: Task;
  repository: Repository;
  turn: DesignTurn;
  references: DesignReference[];
}

export interface CreateInlineDesignTurnInput {
  designId: string;
  clientMessageId: string;
  message: string;
  referenceIds: string[];
  attachmentDraftId?: string;
}

export interface UpdateDesignTurnCheckpointInput {
  designId: string;
  turnId: string;
  checkpoint: DesignTurnCheckpoint;
}

export interface UpdateDesignOpenedCandidateInput {
  designId: string;
  turnId: string;
  candidate: NonNullable<DesignTurn['finalOpenedCandidate']>;
}

export interface SettleDesignTurnInput {
  designId: string;
  turnId: string;
  outcome: Exclude<DesignTurnOutcome, 'READY'>;
  failureReason?: string;
}

export interface DesignPreviewSettlementInput {
  designId: string;
  commitSha: string;
  routeId: string;
  settlement:
    | { kind: 'AGENT_TURN'; turnId: string; runId: string }
    | { kind: 'RESTORE'; actionId: string }
    | { kind: 'DUPLICATE'; actionId: string };
}

export interface BeginRestoreDesignActionResult {
  action?: Extract<DesignSourceAction, { kind: 'RESTORE' }>;
  revision?: Extract<DesignRevision, { changeSource: 'RESTORE' }>;
  sourceRevision: DesignRevision;
}

export interface BeginDuplicateDesignActionResult {
  action?: Extract<DesignSourceAction, { kind: 'DUPLICATE' }>;
  task: Task;
  sourceRevision: DesignRevision;
}

export interface DeleteTaskStorageResult {
  removedManagedRepository?: Repository;
}

export interface CreateForkedAlternativeTaskInput extends CreateTaskRequest {
  sourceTaskId: string;
  sourceRunId: string;
}

interface PrSyncInput {
  pullRequest: Omit<PullRequestSnapshotRecord, 'id' | 'observedAt'>;
  ci: Omit<CiRollupRecord, 'id' | 'observedAt'>;
  reviews: Omit<ReviewRollupRecord, 'id' | 'observedAt'>;
  merge: Omit<MergeSnapshotRecord, 'id' | 'observedAt'>;
  feedback?: PullRequestFeedback;
}

function completionPolicyAfterPullRequestSync(
  task: Task,
  pullRequestStatus: PullRequestSnapshotRecord['status']
): Task['completionPolicy'] {
  if (pullRequestStatus === 'UNLINKED') {
    return task.completionPolicy;
  }
  if (
    task.completionPolicy === 'LOCAL_ACCEPTANCE' ||
    task.completionPolicy === 'ARTIFACT_ACCEPTANCE'
  ) {
    return 'MERGED';
  }
  return task.completionPolicy;
}

function shouldCompleteFromPullRequestSync(
  task: Task,
  pullRequest: PullRequestSnapshotRecord,
  ci: CiRollupRecord,
  merge: MergeSnapshotRecord,
  git: GitSnapshotRecord | undefined
): boolean {
  if (!taskAllowsMergeCompletion(task, git, pullRequest.headRefOid)) {
    return false;
  }
  if (merge.status !== 'MERGED' || !completionPolicyRequiresMerge(task.completionPolicy)) {
    return false;
  }
  if (
    pullRequest.number !== merge.pullRequestNumber ||
    !pullRequest.headRefOid ||
    pullRequest.headRefOid !== merge.headSha
  ) {
    return false;
  }
  return (
    !completionPolicyRequiresPassingChecks(task.completionPolicy) ||
    verifiedChecksMatchMergeHead({
      ciStatus: ci.status,
      ciHeadSha: ci.headSha,
      ciPullRequestNumber: ci.pullRequestNumber,
      mergeHeadSha: merge.headSha,
      mergePullRequestNumber: merge.pullRequestNumber
    })
  );
}

// A task In progress completes on merge only when no turn is open or unsettled:
// a pull request opened as a task starts In progress, and merging it on the
// platform ends it. A failed, interrupted or lost turn stays the person's to settle.
const MERGE_COMPLETION_SETTLED_RUNS = new Set<Task['projection']['agentRun']>(['IDLE', 'COMPLETED']);

// Work the worktree held when last observed, such as fixes never pushed, keeps
// the task open: a merge someone else made does not ship it.
function taskAllowsMergeCompletion(task: Task, git: GitSnapshotRecord | undefined, pullRequestHeadSha: string | undefined): boolean {
  return (
    (['READY', 'REVIEW', 'IN_REVIEW'].includes(task.workflowPhase) ||
      (task.workflowPhase === 'IN_PROGRESS' && MERGE_COMPLETION_SETTLED_RUNS.has(task.projection.agentRun))) &&
    !(git && holdsUnshippedWork(git, pullRequestHeadSha)) &&
    task.projection.agentReview?.status !== 'RUNNING'
  );
}

const CREATE_TASK_COMPLETION_POLICIES: Task['completionPolicy'][] = [
  'ARTIFACT_ACCEPTANCE',
  'LOCAL_ACCEPTANCE',
  'MERGED',
  'MERGED_AND_VERIFIED',
  'MANUAL'
];
const ARTIFACT_BYTE_LIMITS: Readonly<Record<ArtifactKind, number>> = {
  'agent-prompt': 8 * 1024 * 1024,
  'agent-output': 32 * 1024 * 1024,
  'agent-diagnostics': 16 * 1024 * 1024,
  'agent-final': 8 * 1024 * 1024,
  'design-message': 1024 * 1024,
  diff: 32 * 1024 * 1024,
  'git-snapshot': 8 * 1024 * 1024,
  'pr-body': 256 * 1024,
  'remote-source': 256 * 1024,
  'pull-request-feedback': PULL_REQUEST_FEEDBACK_LIMITS.bytes,
  'review-walkthrough': REVIEW_WALKTHROUGH_MAX_BYTES,
  'page-picture': 5 * 1024 * 1024,
};
/** Of each project the newest configurations of a preview that the person approved. */
const APPROVED_PREVIEWS = 20;
const UUID_FILE_SEGMENT =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_FILE_SEGMENT_PATTERN = new RegExp(`^${UUID_FILE_SEGMENT}$`, 'u');

function validateBoardInput(
  input: CreateBoardRequest,
  repositories: readonly Repository[]
): Pick<Board, 'name' | 'repositoryIds' | 'workflowPhases' | 'locations'> {
  // The one check of a view's filter, which a signed-in person's views pass too.
  const { name, repositoryIds, workflowPhases, locations } = input;
  const view = parseViewFilter({ name, repositoryIds, workflowPhases, locations });
  const knownRepositoryIds = new Set(
    repositories
      .filter((repository) => isListedRepository(repository))
      .map((repository) => repository.id)
  );
  if (view.repositoryIds.some((repositoryId) => !knownRepositoryIds.has(repositoryId))) {
    throw new Error('Board references an unknown repository.');
  }
  return view;
}

function normalizeCreateTaskCompletionPolicy(
  value: CreateTaskRequest['completionPolicy']
): Task['completionPolicy'] {
  if (value === undefined) {
    return 'LOCAL_ACCEPTANCE';
  }
  if (CREATE_TASK_COMPLETION_POLICIES.includes(value)) {
    return value;
  }
  throw new Error(`Invalid completion policy: ${String(value)}`);
}

interface TaskCreationMetadata {
  token: string;
  fingerprint: string;
}

function designCreationMetadata(
  input: CreateDesignRequest
): TaskCreationMetadata {
  if (!isTaskCreationToken(input.creationToken)) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Design creation retry token is invalid.',
      400
    );
  }
  if (input.source !== undefined && (input.source === null ||
      !['BLANK', 'EXISTING_REPOSITORY'].includes(input.source.kind) ||
      (input.source.kind === 'EXISTING_REPOSITORY' &&
        (!UUID_FILE_SEGMENT_PATTERN.test(input.source.repositoryId) ||
          !isGitObjectId(input.source.expectedBaseSha) ||
          (input.source.baseRef !== undefined && (typeof input.source.baseRef !== 'string' || !input.source.baseRef.startsWith('refs/heads/'))))))) {
    throw new TaskCreationRequestError('TASK_CREATION_INVALID_REQUEST', 'Select a valid project and base.', 400);
  }
  const brief = input.brief.trim();
  const runtimeId = input.runtimeId;
  const model = normalizedOptionalString(input.model);
  const modelProvider = normalizedOptionalString(input.modelProvider);
  const reasoningEffort = normalizedOptionalString(input.reasoningEffort);
  if (
    !brief ||
    !isRuntimeId(runtimeId) ||
    Buffer.byteLength(brief, 'utf8') > 1024 * 1024 ||
    (input.model !== undefined && !model) ||
    (input.modelProvider !== undefined && !modelProvider) ||
    (input.reasoningEffort !== undefined && !reasoningEffort)
  ) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Design creation request is invalid.',
      400
    );
  }
  const canonicalRequest = stableJsonStringify({
    kind: input.source?.kind === 'EXISTING_REPOSITORY' ? 'DESIGN_REPOSITORY' : 'DESIGN_BLANK',
    ...(input.source?.kind === 'EXISTING_REPOSITORY' ? { source: input.source } : {}),
    ...(input.agentProfileId !== undefined ? { agentProfileId: input.agentProfileId } : {}),
    brief,
    runtimeId,
    model: model ?? null,
    modelProvider: modelProvider ?? null,
    reasoningEffort: reasoningEffort ?? null,
    attachmentDraftId: input.attachmentDraftId ?? null
  });
  if (!canonicalRequest) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Design creation request cannot be used for a safe retry.',
      400
    );
  }
  return {
    token: input.creationToken,
    fingerprint: createHash('sha256').update(canonicalRequest).digest('hex')
  };
}

function deriveDesignTitle(brief: string): string {
  const compact = brief.replace(/\s+/gu, ' ').trim();
  if (compact.length <= 60) return compact;
  return `${compact.slice(0, 57).trimEnd()}…`;
}

function validateInlineDesignTurnInput(input: CreateInlineDesignTurnInput): void {
  if (!isTaskCreationToken(input.clientMessageId)) {
    throw new Error('Design message id is invalid.');
  }
  if (!input.message.trim()) throw new Error('Design message is required.');
  if (Buffer.byteLength(input.message, 'utf8') > ARTIFACT_BYTE_LIMITS['design-message']) {
    throw new Error('Design message exceeds its durable byte limit.');
  }
  if (
    !Array.isArray(input.referenceIds) ||
    new Set(input.referenceIds).size !== input.referenceIds.length
  ) {
    throw new Error('Design reference selection is invalid.');
  }
  if (
    input.attachmentDraftId !== undefined &&
    !isTaskCreationToken(input.attachmentDraftId)
  ) {
    throw new Error('Design attachment draft id is invalid.');
  }
}

function normalizedOptionalString(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

function taskCreationMetadata(
  input: CreateTaskStoreInput
): TaskCreationMetadata | undefined {
  const fingerprintInput = input.creationFingerprintInput ?? input;
  if (
    input.creationFingerprintInput &&
    input.creationToken !== fingerprintInput.creationToken
  ) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Task creation retry metadata is inconsistent.',
      400
    );
  }
  if (fingerprintInput.creationToken === undefined) {
    return undefined;
  }
  if (!isTaskCreationToken(fingerprintInput.creationToken)) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Task creation retry token is invalid.',
      400
    );
  }

  let canonicalRequest: string | undefined;
  try {
    const requestedRuntimeId =
      fingerprintInput.runtimeId ??
      fingerprintInput.agentSettings?.runtimeId ??
      CODEX_RUNTIME_ID;
    const { runtimeId: _runtimeId, ...portableAgentSettings } =
      fingerprintInput.agentSettings ?? {};
    canonicalRequest = stableJsonStringify({
      title: fingerprintInput.title.trim(),
      prompt: fingerprintInput.prompt.trim(),
      repositoryId: fingerprintInput.repositoryId.trim(),
      completionPolicy: normalizeCreateTaskCompletionPolicy(
        fingerprintInput.completionPolicy
      ),
      runtimeId: requestedRuntimeId,
      agentSettings: { ...portableAgentSettings, runtimeId: requestedRuntimeId },
      ...(fingerprintInput.agentProfileId !== undefined ? { agentProfileId: fingerprintInput.agentProfileId } : {}),
      ...(fingerprintInput.issue !== undefined ? { issue: remoteWorkKey(fingerprintInput.issue) } : {}),
      attachmentDraftId: fingerprintInput.attachmentDraftId ?? null
    });
  } catch {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Task creation request cannot be used for a safe retry.',
      400
    );
  }
  if (!canonicalRequest) {
    throw new TaskCreationRequestError(
      'TASK_CREATION_INVALID_REQUEST',
      'Task creation request cannot be used for a safe retry.',
      400
    );
  }

  return {
    token: fingerprintInput.creationToken,
    fingerprint: createHash('sha256').update(canonicalRequest).digest('hex')
  };
}

/** Deterministic JSON encoding with normal JSON omission/null semantics. */
function stableJsonStringify(
  value: unknown,
  ancestors: Set<object> = new Set()
): string | undefined {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return undefined;
  }
  if (typeof value === 'bigint') {
    throw new TypeError('BigInt is not valid JSON.');
  }
  if (ancestors.has(value)) {
    throw new TypeError('Circular data is not valid JSON.');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value
        .map((entry) => stableJsonStringify(entry, ancestors) ?? 'null')
        .join(',')}]`;
    }
    const fields: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const encoded = stableJsonStringify(
        (value as Record<string, unknown>)[key],
        ancestors
      );
      if (encoded !== undefined) {
        fields.push(`${JSON.stringify(key)}:${encoded}`);
      }
    }
    return `{${fields.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

function isCanonicalStoreTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

export type TaskCreationRequestErrorCode =
  | 'TASK_CREATION_INVALID_REQUEST'
  | 'TASK_CREATION_CONFLICT';

export class TaskCreationRequestError extends Error {
  readonly name = 'TaskCreationRequestError';

  constructor(
    readonly code: TaskCreationRequestErrorCode,
    message: string,
    readonly httpStatus: 400 | 409
  ) {
    super(message);
  }
}

type StoreLifecycle = 'NEW' | 'OPENING' | 'OPEN' | 'CLOSING' | 'CLOSED';

interface TaskTransactionState {
  state: StoreState;
}

export class SqliteTaskStore {
  private readonly baseDir: string;
  private readonly artifactFiles: SqliteTaskArtifactStore;
  private readonly attachmentFiles: SqliteTaskAttachmentStore;
  private readonly stateMapper: TaskStateMapper;
  private readonly transactionStateKey = {};
  private committedState: StoreState = createEmptyState();
  private publishedState: StoreState = this.committedState;
  /** The last state whose records were found to belong together. The next one is checked where it differs. */
  private checkedState?: StoreState;
  private readonly ownedRuntimeLists: OwnedRuntimeLists = { tasks: [], lists: new WeakMap() };
  private loaded = false;
  private lifecycle: StoreLifecycle = 'NEW';
  private initialization?: Promise<void>;
  private closePromise?: Promise<void>;
  private retainedAttachmentDraftIds = new Set<string>();
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private readonly mutationContext = new AsyncLocalStorage<TaskTransactionState>();
  private readonly ownedIoContext = new AsyncLocalStorage<boolean>();
  private readonly activeOwnedIo = new Set<Promise<unknown>>();
  private taskRuntime?: TaskAgentRuntimeAccess;

  constructor(
    private readonly database: AppDatabase,
    private readonly managedFiles: ManagedFileStore
  ) {
    this.baseDir = path.join(managedFiles.rootPath, 'task');
    this.artifactFiles = new SqliteTaskArtifactStore(managedFiles);
    this.attachmentFiles = new SqliteTaskAttachmentStore(database, managedFiles);
    this.stateMapper = new TaskStateMapper(database, managedFiles);
  }

  private get state(): StoreState {
    return (
      this.mutationContext.getStore()?.state ??
      this.database.getTransactionLocal<TaskTransactionState>(this.transactionStateKey)?.state ??
      this.committedState
    );
  }

  private set state(state: StoreState) {
    const mutation = this.mutationContext.getStore();
    if (mutation) {
      mutation.state = state;
      return;
    }
    this.committedState = state;
  }

  getStoreIdentity(): string {
    return createHash('sha256').update(this.managedFiles.rootPath).digest('hex');
  }

  getStorageRoot(): string {
    return this.managedFiles.rootPath;
  }

  /**
   * Binds the runtime store. The Task store reads its projection and never
   * writes runtime records to Task-owned tables.
   */
  bindAgentRuntime(runtime: TaskAgentRuntimeAccess): void {
    if (this.taskRuntime && this.taskRuntime !== runtime) {
      throw new Error('The Task store already has an agent runtime owner.');
    }
    this.taskRuntime = runtime;
  }

  /**
   * Creates the runtime-to-Task event boundary with the only safe lock order:
   * Task mutation serialization first, then the shared SQLite transaction.
   */
  createAgentRuntimeEventSink(): TaskRuntimeEventSink {
    const sink: TaskRuntimeEventSink = (event, operationId) =>
      this.recordAgentRuntimeEvent(event, operationId);
    sink.withTaskMutation = (operation) => this.serializePersistenceMutation(operation);
    return sink;
  }

  /**
   * Coordinates a mutation that spans this store and another store on the
   * same AppDatabase. The callback must not perform external I/O.
   */
  serializePersistenceMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.serializeMutation(operation);
  }

  refreshAgentRuntimeProjection(): Promise<void> {
    if (!this.taskRuntime) return Promise.resolve();
    return this.serializeMutation(async () => {
      await this.refreshAgentRuntimeProjectionInternal();
      if (!this.database.hasCurrentWriteTransaction()) this.publishCurrentState();
    });
  }

  private async refreshAgentRuntimeProjectionInternal(): Promise<void> {
    if (!this.taskRuntime) return;
    const projected = withTaskRuntimeProjection(this.state, await this.taskRuntime.snapshot(), this.ownedRuntimeLists);
    if (projected !== this.checkedState) validateTaskRelations(projected, this.checkedState);
    this.checkedState = projected;
    if (projected !== this.state) this.state = projected;
  }

  private publishCurrentState(): void {
    this.committedState = this.state;
    this.publishedState = this.state;
  }

  /** Registers durable composer drafts before the first store initialization. */
  retainAttachmentDrafts(draftIds: readonly string[]): void {
    if (this.loaded || this.initialization || this.lifecycle !== 'NEW') {
      throw new Error(
        'Attachment draft retention must be configured before task-store initialization.'
      );
    }
    this.retainedAttachmentDraftIds = new Set(draftIds);
  }

  async init(): Promise<void> {
    const admitted = this.mutationContext.getStore() || this.ownedIoContext.getStore();
    if ((this.lifecycle === 'CLOSING' || this.lifecycle === 'CLOSED') && !admitted) {
      throw new Error('Task store is closed.');
    }
    const initialization = this.ensureInitialized();
    if (admitted) {
      await initialization;
      return;
    }
    const admittedMutations = this.mutationQueue.catch(() => undefined);
    await initialization;
    await admittedMutations;
  }

  private ensureInitialized(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (this.initialization) return this.initialization;
    this.lifecycle = 'OPENING';
    const initialization = (async () => {
      try {
        await this.initialize();
        if (this.lifecycle === 'OPENING') this.lifecycle = 'OPEN';
      } catch (error) {
        if (this.lifecycle === 'OPENING') this.lifecycle = 'NEW';
        throw error;
      } finally {
        this.initialization = undefined;
      }
    })();
    this.initialization = initialization;
    return initialization;
  }

  private async initialize(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true, mode: 0o700 });
    const baseEntry = await fs.lstat(this.baseDir);
    if (
      !baseEntry.isDirectory() ||
      baseEntry.isSymbolicLink() ||
      !isOwnedByCurrentUser(baseEntry)
    ) {
      throw new Error('Task store root failed its directory integrity check.');
    }
    await enforcePosixMode(this.baseDir, 0o700);
    await this.attachmentFiles.init();
    await this.artifactFiles.init();
    const loaded = await this.stateMapper.load();
    for (const list of Object.values(loaded)) if (Array.isArray(list)) list.forEach(frozen);
    this.state = withEmptyTaskRuntimeProjection(loaded);
    validateLoadedTaskState(this.state);
    await this.attachmentFiles.reconcile(new Set([
      ...this.retainedAttachmentDraftIds,
      ...this.state.chats.flatMap((chat) => chat.draftAttachmentId ? [chat.draftAttachmentId] : [])
    ]));
    await this.stateMapper.retryPendingArtifactGarbageCollection();
    await this.reconcileArtifacts();
    this.publishCurrentState();
    this.loaded = true;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.lifecycle = 'CLOSING';
    this.closePromise = this.closeOwnedResources();
    return this.closePromise;
  }

  private async closeOwnedResources(): Promise<void> {
    await this.initialization?.catch(() => undefined);
    await this.mutationQueue.catch(() => undefined);
    await Promise.allSettled([...this.activeOwnedIo]);
    const closeResults = await Promise.allSettled([this.attachmentFiles.close()]);
    const failures = closeResults.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
    this.loaded = false;
    this.lifecycle = 'CLOSED';
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Task store shutdown did not complete cleanly.');
    }
  }

  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.mutationContext.getStore()) return operation();
    if (this.lifecycle === 'CLOSING' || this.lifecycle === 'CLOSED') {
      return Promise.reject(new Error('Task store is closed.'));
    }
    const initialization = this.ensureInitialized();
    const queued = this.mutationQueue.catch(() => undefined).then(async () => {
      await initialization;
      const transactionState =
        this.database.getTransactionLocal<TaskTransactionState>(this.transactionStateKey);
      const mutation = {
        state: transactionState?.state ?? this.publishedState
      };
      return this.mutationContext.run(mutation, operation);
    });
    this.mutationQueue = queued.catch(() => undefined);
    return queued;
  }

  private withOwnedIo<T>(operation: () => Promise<T>): Promise<T> {
    if (this.ownedIoContext.getStore()) return operation();
    if (this.lifecycle === 'CLOSING' || this.lifecycle === 'CLOSED') {
      return Promise.reject(new Error('Task store is closed.'));
    }
    const initialization = this.ensureInitialized();
    const admittedMutations = this.mutationContext.getStore()
      ? Promise.resolve()
      : this.mutationQueue.catch(() => undefined);
    const running = this.ownedIoContext.run(true, async () => {
      await initialization;
      await admittedMutations;
      return operation();
    });
    this.activeOwnedIo.add(running);
    void running.then(
      () => this.activeOwnedIo.delete(running),
      () => this.activeOwnedIo.delete(running)
    );
    return running;
  }
  private async reconcileArtifacts(): Promise<void> {
    const taskIds = new Set(this.state.tasks.map((task) => task.id));
    const artifactIds = new Set<string>();
    for (const artifact of this.state.artifacts) {
      validateArtifactRecord(artifact, taskIds);
      if (artifactIds.has(artifact.id)) {
        throw new Error('Task artifact records contain duplicate managed identifiers.');
      }
      artifactIds.add(artifact.id);
    }
    await this.artifactFiles.reconcile(this.state.artifacts);
  }

  /** The records as they are stored: frozen, so a reader changes only its own lists. */
  async snapshot(): Promise<TaskSnapshot> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    return Object.fromEntries(
      Object.entries(this.state).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value])
    ) as unknown as TaskSnapshot;
  }

  async getBoardSnapshot(): Promise<BoardSnapshot> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const state = this.state;
    return clone({
      schemaVersion: state.schemaVersion,
      repositories: state.repositories.filter(
        (repository) => isListedRepository(repository)
      ),
      boards: state.boards,
      tasks: state.tasks
        .filter((task) => task.kind === 'NORMAL' && !task.botCheckout)
        .map((task) => projectBoardTask(task, state)),
      interactionRequests: state.interactionRequests.filter(
        (interaction) =>
          (interaction.status === 'PENDING' || interaction.status === 'RESPONDING') &&
          state.tasks.some(
            (task) => task.id === interaction.taskId && task.kind === 'NORMAL'
          )
      )
    });
  }

  async listDesigns(query = ''): Promise<DesignListItem[]> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const state = this.state;
    const words = query.trim().toLocaleLowerCase();
    const designs = state.tasks.filter((task) => task.kind === 'DESIGN');
    const found = words ? await Promise.all(designs.map((task) => designHolds(state, task, words, this.readDesignMessage))) : undefined;
    return clone(
      designs
        .filter((_task, index) => !found || found[index])
        .map((task) => projectDesignListItem(state, task))
        .sort(
          (left, right) =>
            right.updatedAt.localeCompare(left.updatedAt) ||
            left.title.localeCompare(right.title)
        )
    );
  }

  async getDesignDetail(designId: string): Promise<DesignDetailSnapshot> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const state = this.state;
    const task = state.tasks.find(
      (candidate) => candidate.id === designId && candidate.kind === 'DESIGN'
    );
    if (!task) throw new Error('Design not found.');
    const repository = state.repositories.find(
      (candidate) => candidate.id === task.repositoryId
    );
    if (!repository) throw new Error('Design repository not found.');
    const revisions = state.designRevisions
      .filter((revision) => revision.designId === designId)
      .sort((left, right) => left.ordinal - right.ordinal);
    const conversationPage = await projectDesignConversationPage(state, task, {}, this.readDesignMessage);
    const visibleTurnIds = new Set(
      conversationPage.entries.map((entry) => entry.turn.id)
    );
    const unsettledEntries = await Promise.all(
      state.designTurns
        .filter(
          (turn) =>
            turn.designId === designId &&
            turn.outcome === undefined &&
            !visibleTurnIds.has(turn.id)
        )
        .map((turn) => projectDesignConversationEntry(state, task, turn, this.readDesignMessage))
    );
    const conversation = [...unsettledEntries, ...conversationPage.entries].sort(
      (left, right) => left.turn.order - right.turn.order
    );
    const turns = conversation.map((entry) => entry.turn);
    const previewAgent = projectDesignPreviewConversation(state, designId);
    const currentPreview = selectCurrentDesignPreview(state, designId, revisions.at(-1));
    const sourceTask = task.sourceDesignId
      ? state.tasks.find((candidate) => candidate.id === task.sourceDesignId)
      : undefined;
    const sourceRevision = task.sourceDesignRevisionId
      ? state.designRevisions.find(
          (candidate) => candidate.id === task.sourceDesignRevisionId
        )
      : undefined;
    return clone({
      schemaVersion: state.schemaVersion,
      design: projectDesignListItem(state, task),
      task,
      repository,
      turns,
      references: state.designReferences.filter(
        (reference) => reference.designId === designId
      ),
      attachments: await this.withFaults(state.attachments
        .filter((attachment) => attachment.taskId === designId)
        .sort((left, right) => left.ordinal - right.ordinal)),
      projectFiles: [],
      projectFilesTruncated: false,
      revisions,
      readyContext: await projectDesignReadyContext(state, task, revisions, this.readDesignMessage),
      conversation,
      previousConversationCursor: conversationPage.previousCursor,
      chat: projectDesignChat(state, task, conversation),
      currentIteration: state.iterations.find(
        (iteration) => iteration.id === task.currentIterationId
      ),
      currentWorktree: state.worktrees.find(
        (worktree) => worktree.id === task.currentWorktreeId
      ),
      currentRun: state.runs.find((run) => run.id === task.currentRunId),
      origin:
        task.sourceDesignId && task.sourceDesignRevisionId
          ? {
              designId: task.sourceDesignId,
              revisionId: task.sourceDesignRevisionId,
              designTitle: sourceTask?.title,
              revisionOrdinal: sourceRevision?.ordinal
            }
          : undefined,
      currentPreview,
      previewAgent,
      canvas: projectDesignCanvas(state, task, revisions, currentPreview),
      actions: projectDesignActions(state, task, revisions.at(-1), currentPreview)
    });
  }

  async listDesignConversation(
    input: ListDesignConversationRequest
  ): Promise<DesignConversationPage> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const state = this.state;
    const task = state.tasks.find(
      (candidate) => candidate.id === input.designId && candidate.kind === 'DESIGN'
    );
    if (!task) throw new Error('Design not found.');
    return clone(await projectDesignConversationPage(state, task, input, this.readDesignMessage));
  }

  async getTaskDetail(taskId: string): Promise<TaskDetailSnapshot> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const state = this.state;
    const task = state.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new Error('Task not found.');
    }

    const runs = state.runs.filter((record) => record.taskId === taskId);
    const agentItems = state.agentItems.filter((record) => record.taskId === taskId);
    const agentPlanRevisions = state.agentPlanRevisions.filter(
      (record) => record.taskId === taskId
    );
    const agentUsageSnapshots = state.agentUsageSnapshots.filter(
      (record) => record.taskId === taskId
    );
    const agentSettingsObservations = state.agentSettingsObservations.filter(
      (record) => record.taskId === taskId
    );
    const agentSubagentObservations = state.agentSubagentObservations.filter(
      (record) => record.taskId === taskId
    );
    const interactionRequests = state.interactionRequests.filter(
      (record) => record.taskId === taskId
    );
    const events = state.events.filter((record) => record.taskId === taskId);
    const serverIds = new Set<string>();
    const addServerReference = (
      reference: AgentProtocolMessageReference | undefined
    ) => {
      if (reference) serverIds.add(reference.serverInstanceId);
    };
    for (const run of runs) {
      if (run.serverInstanceId) serverIds.add(run.serverInstanceId);
      addServerReference(run.providerTerminalRawMessage);
    }
    for (const item of agentItems) addServerReference(item.rawMessage);
    for (const plan of agentPlanRevisions) addServerReference(plan.rawMessage);
    for (const usage of agentUsageSnapshots) addServerReference(usage.rawMessage);
    for (const settings of agentSettingsObservations) {
      addServerReference(settings.rawMessage);
    }
    for (const observation of agentSubagentObservations) {
      addServerReference(observation.rawMessage);
    }
    for (const interaction of interactionRequests) {
      serverIds.add(interaction.serverInstanceId);
      addServerReference(interaction.requestRawMessage);
      addServerReference(interaction.responseRawMessage);
    }
    for (const event of events) {
      if (event.serverInstanceId) serverIds.add(event.serverInstanceId);
    }

    const taskRecords = <T extends { taskId: string }>(records: readonly T[]): T[] =>
      records.filter((record) => record.taskId === taskId);
    return {
      schemaVersion: state.schemaVersion,
      task,
      repository: state.repositories.find(
        (repository) => repository.id === task.repositoryId
      ),
      chats: taskChats(state, task),
      chatMessages: taskRecords(state.chatMessages),
      chatDrafts: await this.chatDraftFiles(state.chats.filter((chat) => chat.taskId === taskId)),
      iterations: taskRecords(state.iterations),
      worktrees: taskRecords(state.worktrees),
      gitSnapshots: taskRecords(state.gitSnapshots),
      githubRepositories: taskRecords(state.githubRepositories),
      branchPublications: taskRecords(state.branchPublications),
      pullRequests: taskRecords(state.pullRequests),
      ciRollups: taskRecords(state.ciRollups),
      reviewRollups: taskRecords(state.reviewRollups),
      mergeSnapshots: taskRecords(state.mergeSnapshots),
      runs,
      agentServers: state.agentServers.filter((server) => serverIds.has(server.id)),
      agentSessions: taskRecords(state.agentSessions),
      agentItems,
      agentPlanRevisions,
      agentUsageSnapshots,
      agentSettingsObservations,
      agentSubagentObservations,
      interactionRequests,
      previewGenerations: taskRecords(state.previewGenerations),
      events,
      artifacts: taskRecords(state.artifacts),
      attachments: await this.withFaults(taskRecords(state.attachments)),
      textExcerpts: []
    };
  }

  async getRepository(repositoryId: string): Promise<Repository | undefined> {
    await this.init();
    return clone(
      this.state.repositories.find((repository) => repository.id === repositoryId)
    );
  }

  /** `noProject`: the app's own folder for chats without a project. */
  addRepository(preflight: RepositoryPreflight, { noProject = false } = {}): Promise<Repository> {
    return this.serializeMutation(async () => {
      if (preflight.status !== 'VALID' || !preflight.root || !preflight.headSha) {
        throw new Error(
          preflight.error ?? 'Repository validation must pass before it can be added.'
        );
      }
      const repositoryPath = path.resolve(preflight.root);
      const existing = this.state.repositories.find(
        (repository) => path.resolve(repository.path) === repositoryPath
      );
      if (existing) {
        if (existing.status === 'DISCONNECTED') {
          throw new UserFacingError(
            'This project is disconnected. Reconnect it instead.'
          );
        }
        return this.recordRepositoryPreflight(existing.id, preflight);
      }
      const now = new Date().toISOString();
      const repository: Repository = {
        id: randomUUID(),
        kind: 'FOLDER',
        name: noProject ? 'No project' : path.basename(repositoryPath) || repositoryPath,
        ...(noProject ? { noProject: true } : {}),
        path: repositoryPath,
        status: 'AVAILABLE',
        headSha: preflight.headSha,
        branch: preflight.branch,
        remotes: preflight.remotes,
        createdAt: now,
        updatedAt: now,
        checkedAt: preflight.checkedAt
      };
      this.state = {
        ...this.state,
        repositories: [repository, ...this.state.repositories]
      };
      await this.persistSnapshot();
      return clone(repository);
    });
  }

  recordRepositoryPreflight(
    repositoryId: string,
    preflight: RepositoryPreflight
  ): Promise<Repository> {
    return this.serializeMutation(async () => {
      const existing = this.state.repositories.find(
        (repository) => repository.id === repositoryId
      );
      if (!existing) {
        throw new Error('Repository not found.');
      }
      if (
        preflight.status === 'VALID' &&
        preflight.root &&
        this.state.repositories.some(
          (repository) =>
            repository.id !== repositoryId &&
            path.resolve(repository.path) === path.resolve(preflight.root!)
        )
      ) {
        throw new UserFacingError('This folder belongs to another project already.');
      }
      const repository: Repository = {
        ...existing,
        path:
          preflight.status === 'VALID' && preflight.root
            ? path.resolve(preflight.root)
            : existing.path,
        status:
          preflight.status === 'VALID'
            ? 'AVAILABLE'
            : preflight.status === 'MISSING'
              ? 'MISSING'
              : 'INVALID',
        headSha: preflight.status === 'VALID' ? preflight.headSha : existing.headSha,
        branch: preflight.status === 'VALID' ? preflight.branch : existing.branch,
        remotes: preflight.status === 'VALID' ? preflight.remotes : existing.remotes,
        error: preflight.status === 'VALID' ? undefined : preflight.error,
        updatedAt: new Date().toISOString(),
        checkedAt: preflight.checkedAt
      };
      this.state = {
        ...this.state,
        repositories: this.state.repositories.map((candidate) =>
          candidate.id === repositoryId ? repository : candidate
        )
      };
      await this.persistSnapshot();
      return clone(repository);
    });
  }

  disconnectRepository(repositoryId: string): Promise<Repository> {
    return this.serializeMutation(async () => {
      const existing = this.state.repositories.find(
        (repository) => repository.id === repositoryId
      );
      if (!existing) {
        throw new Error('Repository not found.');
      }
      if (existing.status === 'DISCONNECTED') {
        return clone(existing);
      }
      const repository: Repository = {
        ...existing,
        status: 'DISCONNECTED',
        error: undefined,
        updatedAt: new Date().toISOString()
      };
      this.state = {
        ...this.state,
        repositories: this.state.repositories.map((candidate) =>
          candidate.id === repositoryId ? repository : candidate
        )
      };
      await this.persistSnapshot();
      return clone(repository);
    });
  }

  createBoard(input: CreateBoardRequest): Promise<Board> {
    return this.serializeMutation(async () => {
      const values = validateBoardInput(input, this.state.repositories);
      const now = new Date().toISOString();
      const board: Board = {
        id: randomUUID(),
        ...values,
        createdAt: now,
        updatedAt: now
      };
      this.state = { ...this.state, boards: [board, ...this.state.boards] };
      await this.persistSnapshot();
      return clone(board);
    });
  }

  updateBoard(input: UpdateBoardRequest): Promise<Board> {
    return this.serializeMutation(async () => {
      const existing = this.state.boards.find((board) => board.id === input.boardId);
      if (!existing) {
        throw new Error('Board not found.');
      }
      const values = validateBoardInput(input, this.state.repositories);
      // Only what a view holds now, so what an earlier version kept with it goes.
      const board: Board = { id: existing.id, ...values, createdAt: existing.createdAt, updatedAt: new Date().toISOString() };
      this.state = {
        ...this.state,
        boards: this.state.boards.map((candidate) =>
          candidate.id === board.id ? board : candidate
        )
      };
      await this.persistSnapshot();
      return clone(board);
    });
  }

  deleteBoard(boardId: string): Promise<void> {
    return this.serializeMutation(async () => {
      if (!this.state.boards.some((board) => board.id === boardId)) {
        throw new Error('Board not found.');
      }
      this.state = {
        ...this.state,
        boards: this.state.boards.filter((board) => board.id !== boardId)
      };
      await this.persistSnapshot();
    });
  }

  createAttachmentDraft(): Promise<AttachmentDraftSnapshot> {
    return this.withOwnedIo(() => this.attachmentFiles.createDraft());
  }

  stageTaskAttachment(input: StageAttachmentBytesInput): Promise<StagedAttachmentRecord> {
    return this.withOwnedIo(() => this.attachmentFiles.stageBytes(input));
  }

  listAttachmentDraft(draftId: string): Promise<AttachmentDraftSnapshot> {
    return this.withOwnedIo(() => this.attachmentFiles.listDraft(draftId));
  }

  verifyAttachmentDraft(draftId: string): Promise<VerifiedDraftAttachment[]> {
    return this.withOwnedIo(() => this.attachmentFiles.verifyDraft(draftId));
  }

  discardAttachmentDraft(draftId: string): Promise<void> {
    return this.withOwnedIo(() => this.attachmentFiles.discardDraft(draftId));
  }

  async getTaskAttachments(taskId: string): Promise<TaskAttachmentRecord[]> {
    await this.init();
    return clone(
      this.state.attachments
        .filter((attachment) => attachment.taskId === taskId)
        .sort((left, right) => left.ordinal - right.ordinal)
    );
  }

  async getTurnAttachments(input: {
    taskId: string;
    mode: AgentRunMode;
    generationKey?: string;
    runId?: string;
  }): Promise<TaskAttachmentRecord[]> {
    await this.init();
    const task = this.state.tasks.find((candidate) => candidate.id === input.taskId);
    if (!task) throw new Error('Task not found.');
    if (task.kind === 'DESIGN' && input.mode === 'PREVIEW') return [];
    if (input.mode !== 'DESIGN') {
      const records = await this.getTaskAttachments(input.taskId);
      const message = input.runId ? this.state.chatMessages.find((item) => item.runId === input.runId && item.taskId === task.id) : undefined;
      if (!task.initialAttachmentIds) throw new Error('Task attachment selection is missing.');
      // A turn that no message opened, such as a review, reads what the task was given.
      const own = message ? message.attachmentIds ?? [] : task.initialAttachmentIds;
      return records.filter((file) => own.includes(file.id));
    }
    if (task.kind !== 'DESIGN' || !input.generationKey) {
      throw new Error('DESIGN attachments require a DesignTurn generation key.');
    }
    const turn = this.requireDesignTurn(task.id, input.generationKey);
    return clone(this.attachmentRecordsForDesignTurn(turn));
  }

  /** Those that can still be read: a damaged file stops no copy of the others. */
  private async usableFiles(records: readonly TaskAttachmentRecord[]): Promise<TaskAttachmentRecord[]> {
    const usable = await Promise.all(records.map((record) => this.attachmentFiles.verifyTask(record.taskId, [record]).then(() => true, () => false)));
    return records.filter((_, index) => usable[index]);
  }

  /** The files of a task or a Design as the page gets them: one that is gone or damaged says so. */
  private withFaults(records: readonly TaskAttachmentRecord[]): Promise<TaskAttachmentRecord[]> {
    return Promise.all(records.map(async (record) => {
      const fault = await this.attachmentFiles.fault(record);
      return fault ? { ...record, fault } : record;
    }));
  }

  /** The person's name for a file. It is asked for each path that a record leaves out, so it waits for nothing. */
  attachmentName(attachmentId: string): string | undefined {
    return this.state.attachments.find((file) => file.id === attachmentId)?.displayName;
  }

  /** The one folder that holds what the person gave to a task, and that its agents may read. */
  async taskFilesFolder(taskId: string): Promise<string> {
    await this.init();
    return this.attachmentFiles.taskFolder(taskId);
  }

  /** These files of a task, oldest first, as its agents get them named. */
  async givenFiles(taskId: string, ids: ReadonlySet<string>): Promise<GivenFile[]> {
    const files = (await this.getTaskAttachments(taskId)).filter((file) => ids.has(file.id));
    return Promise.all(files.map((file) => this.attachmentFiles.givenFile(file)));
  }

  /** Returns verified immutable task-owned files for provider delivery. */
  prepareRunAttachments(
    runId: string,
    taskId: string
  ): Promise<VerifiedTaskAttachment[]> {
    return this.withOwnedIo(async () => {
      const worktreePath = await this.requireRunAttachmentWorktree(runId, taskId);
      const run = this.state.runs.find(
        (candidate) => candidate.id === runId && candidate.taskId === taskId
      );
      if (!run) throw new Error('Run attachments do not belong to the selected task and run.');
      const records =
        run.mode === 'DESIGN'
          ? this.attachmentRecordsForDesignTurn(
              this.requireDesignTurn(taskId, run.generationKey ?? '')
            )
          : this.state.attachments.filter((attachment) => attachment.taskId === taskId && run.attachmentSelection.some((selected) => selected.attachmentId === attachment.id));
      if (records.length !== run.attachmentSelection.length) throw new Error('A selected run attachment is missing.');
      const attachments = await this.attachmentFiles.verifyTask(taskId, records);
      assertAttachmentsOutsideWorktree(attachments, worktreePath);
      return attachments;
    });
  }

  /**
   * Crash recovery verifies attachments for active runs without creating a
   * second filesystem representation.
   */
  reconcileRunAttachments(): Promise<{
    preparedRunIds: string[];
    failedRunIds: string[];
  }> {
    return this.withOwnedIo(() => this.reconcileRunAttachmentsOwned());
  }

  private async reconcileRunAttachmentsOwned(): Promise<{
    preparedRunIds: string[];
    failedRunIds: string[];
  }> {
    await this.init();
    const activeRuns = this.state.runs.filter((run) =>
      [
        'QUEUED',
        'STARTING',
        'RUNNING',
        'AWAITING_APPROVAL',
        'AWAITING_USER_INPUT',
        'INTERRUPTING',
        'RECOVERY_REQUIRED'
      ].includes(run.status)
    );
    const preparedRunIds: string[] = [];
    const failedRunIds: string[] = [];
    for (const run of activeRuns) {
      try {
        await this.prepareRunAttachments(run.id, run.taskId);
        preparedRunIds.push(run.id);
      } catch {
        failedRunIds.push(run.id);
      }
    }
    return { preparedRunIds, failedRunIds };
  }

  private async requireRunAttachmentWorktree(
    runId: string,
    taskId: string
  ): Promise<string> {
    await this.init();
    const run = this.state.runs.find((candidate) => candidate.id === runId);
    if (!run || run.taskId !== taskId) {
      throw new Error('Run attachments do not belong to the selected task and run.');
    }
    const worktree = this.state.worktrees.find(
      (candidate) => candidate.id === run.worktreeId && candidate.taskId === taskId
    );
    if (!worktree) {
      throw new Error('Run attachments do not have an authoritative worktree.');
    }
    return worktree.worktreePath;
  }

  readTaskAttachment(attachmentId: string): Promise<AttachmentContent> {
    return this.withOwnedIo(async () => {
      const record = this.state.attachments.find((attachment) => attachment.id === attachmentId);
      if (!record) {
        throw new AttachmentStoreError('ATTACHMENT_NOT_FOUND', 'Attachment not found.', 404);
      }
      const stored = await this.attachmentFiles.readTask(record);
      return { ...stored, bytes: exactArrayBuffer(stored.bytes) };
    });
  }

  readDraftAttachment(draftId: string, attachmentId: string): Promise<AttachmentContent> {
    return this.withOwnedIo(async () => {
      const stored = await this.attachmentFiles.readDraft(draftId, attachmentId);
      return { ...stored, bytes: exactArrayBuffer(stored.bytes) };
    });
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    await this.init();
    return clone(this.state.tasks.find((task) => task.id === taskId));
  }

  /** Domain-only ids used before the runtime projection is safe to join. */
  async listTaskIds(): Promise<string[]> {
    await this.init();
    return this.state.tasks.map((task) => task.id);
  }

  async getPreviewGeneration(generationId: string): Promise<PreviewGenerationRecord | undefined> {
    await this.init();
    return clone(
      this.state.previewGenerations.find((generation) => generation.id === generationId)
    );
  }

  async getPreviewGenerations(taskId?: string): Promise<PreviewGenerationRecord[]> {
    await this.init();
    return clone(
      this.state.previewGenerations.filter(
        (generation) => !taskId || generation.taskId === taskId
      )
    );
  }

  async savePreviewGeneration(
    generation: PreviewGenerationRecord
  ): Promise<PreviewGenerationRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      this.assertPreviewGenerationReferences(generation);
      const exists = this.state.previewGenerations.some(
        (candidate) => candidate.id === generation.id
      );
      this.state = {
        ...this.state,
        previewGenerations: [
          generation,
          ...this.state.previewGenerations.filter((candidate) => candidate.id !== generation.id)
        ]
      };
      await this.appendEventInternal(
        createDomainEvent({
          type: exists ? 'PREVIEW_GENERATION_UPDATED' : 'PREVIEW_GENERATION_CREATED',
          taskId: generation.taskId,
          iterationId: generation.iterationId,
          worktreeId: generation.worktreeId,
          previewGenerationId: generation.id,
          source: 'preview',
          payload: { state: generation.state }
        }),
        false
      );
      await this.persistSnapshot();
      return clone(generation);
    });
  }

  async cutoverPreviewGenerations(input: {
    candidate: PreviewGenerationRecord;
    replaced?: PreviewGenerationRecord;
    designSettlement?: DesignPreviewSettlementInput;
  }): Promise<{
    candidate: PreviewGenerationRecord;
    replaced?: PreviewGenerationRecord;
    revision?: DesignRevision;
  }> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      this.assertPreviewGenerationReferences(input.candidate);
      if (input.replaced) this.assertPreviewGenerationReferences(input.replaced);
      const storedCandidate = this.state.previewGenerations.find(
        (generation) => generation.id === input.candidate.id
      );
      const storedActive = this.state.previewGenerations.filter(
        (generation) =>
          generation.taskId === input.candidate.taskId &&
          generation.routingState === 'ACTIVE' &&
          generation.state === 'READY'
      );
      if (
        storedCandidate?.routingState !== 'CANDIDATE' ||
        input.candidate.routingState !== 'ACTIVE' ||
        input.candidate.replacesGenerationId !== input.replaced?.id ||
        storedActive.some((generation) => generation.id !== input.replaced?.id) ||
        (input.replaced &&
          (storedActive.length !== 1 ||
            input.replaced.taskId !== input.candidate.taskId ||
            input.replaced.routingState !== 'RETIRED'))
      ) {
        throw new Error('Preview cutover requires one active candidate and an optional retired generation for the same task.');
      }
      let candidate = input.candidate;
      let revision: DesignRevision | undefined;
      let settledTurn: DesignTurn | undefined;
      let settledActionId: string | undefined;
      if (input.designSettlement) {
        const settlement = input.designSettlement;
        const design = this.requireDesign(settlement.designId);
        const selectedRoute = candidate.routes.find(
          (route) => route.id === settlement.routeId && route.state === 'ATTACHED'
        );
        if (
          candidate.taskId !== design.id ||
          candidate.source.type !== 'EXACT_COMMIT' ||
          candidate.source.repositoryId !== design.repositoryId ||
          candidate.source.commitSha !== settlement.commitSha ||
          candidate.source.designRevisionId !== undefined ||
          !isGitObjectId(settlement.commitSha) ||
          !selectedRoute
        ) {
          throw new Error('Design Preview settlement ownership is inconsistent.');
        }
        const now = new Date().toISOString();
        const baseRevision = {
          id: randomUUID(),
          designId: design.id,
          ordinal:
            Math.max(
              0,
              ...this.state.designRevisions
                .filter((existing) => existing.designId === design.id)
                .map((existing) => existing.ordinal)
            ) + 1,
          commitSha: settlement.commitSha,
          routeId: selectedRoute.id,
          verificationGenerationId: candidate.id,
          target: design.designPreviewTarget,
          createdAt: now
        };
        const authority = settlement.settlement;
        if (authority.kind === 'AGENT_TURN') {
          const turn = this.requireDesignTurn(
            design.id,
            authority.turnId
          );
          const run = this.state.runs.find(
            (candidateRun) =>
              candidateRun.id === authority.runId &&
              candidateRun.taskId === design.id &&
              candidateRun.mode === 'DESIGN' &&
              candidateRun.generationKey === turn.id
          );
          if (
            !run ||
            run.status !== 'COMPLETED' ||
            turn.runId !== run.id ||
            turn.outcome !== undefined ||
            turn.checkpoint?.boundary !== 'PREVIEW_CANDIDATE_READY' ||
            turn.checkpoint.previewGenerationId !== candidate.id ||
            turn.checkpoint.commitSha !== settlement.commitSha ||
            this.state.designRevisions.some(
              (existing) =>
                existing.designId === design.id &&
                existing.changeSource === 'AGENT_TURN' &&
                (existing.turnId === turn.id || existing.runId === run.id)
            )
          ) {
            throw new Error('Design agent Preview settlement ownership is inconsistent.');
          }
          revision = {
            ...baseRevision,
            changeSource: 'AGENT_TURN',
            turnId: turn.id,
            runId: run.id
          };
          settledTurn = {
            ...turn,
            checkpoint: undefined,
            finalOpenedCandidate: undefined,
            outcome: 'READY',
            settledAt: now
          };
        } else {
          const action = this.state.designSourceActions.find(
            (candidateAction) =>
              candidateAction.id === authority.actionId &&
              candidateAction.kind === authority.kind
          );
          if (
            !action ||
            action.failureReason ||
            action.checkpoint.boundary !== 'PREVIEW_CANDIDATE_READY' ||
            action.checkpoint.previewGenerationId !== candidate.id ||
            (action.kind === 'RESTORE' &&
              (action.designId !== design.id ||
                action.checkpoint.targetCommitSha !== settlement.commitSha)) ||
            (action.kind === 'DUPLICATE' &&
              (action.targetDesignId !== design.id ||
                this.state.designRevisions.find(
                  (source) => source.id === action.sourceRevisionId
                )?.commitSha !== settlement.commitSha))
          ) {
            throw new Error('Design source Preview settlement ownership is inconsistent.');
          }
          revision =
            action.kind === 'RESTORE'
              ? {
                  ...baseRevision,
                  changeSource: 'RESTORE',
                  sourceRevisionId: action.sourceRevisionId,
                  clientActionId: action.clientActionId
                }
              : { ...baseRevision, changeSource: 'DUPLICATE' };
          settledActionId = action.id;
        }
        candidate = {
          ...candidate,
          source: { ...candidate.source, designRevisionId: revision.id }
        };
      } else if (
        input.candidate.source.type === 'EXACT_COMMIT' &&
        input.candidate.source.designRevisionId === undefined
      ) {
        throw new Error('An exact-commit Design cutover requires durable revision settlement.');
      }
      const updates = new Map(
        [candidate, input.replaced]
          .filter(Boolean)
          .map((generation) => [generation!.id, generation!])
      );
      this.state = {
        ...this.state,
        tasks: revision
          ? this.state.tasks.map((task) =>
              task.id === revision!.designId
                ? { ...task, updatedAt: revision!.createdAt }
                : task
            )
          : this.state.tasks,
        designTurns: settledTurn
          ? this.state.designTurns.map((turn) =>
              turn.id === settledTurn!.id ? settledTurn! : turn
            )
          : this.state.designTurns,
        designRevisions: revision
          ? [revision, ...this.state.designRevisions]
          : this.state.designRevisions,
        designSourceActions: settledActionId
          ? this.state.designSourceActions.filter(
              (action) => action.id !== settledActionId
            )
          : this.state.designSourceActions,
        previewGenerations: [
          candidate,
          ...(input.replaced ? [input.replaced] : []),
          ...this.state.previewGenerations.filter((generation) => !updates.has(generation.id))
        ]
      };
      for (const generation of updates.values()) {
        await this.appendEventInternal(
          createDomainEvent({
            type: 'PREVIEW_GENERATION_UPDATED',
            taskId: generation.taskId,
            iterationId: generation.iterationId,
            worktreeId: generation.worktreeId,
            previewGenerationId: generation.id,
            source: 'preview',
            payload: {
              state: generation.state,
              routingState: generation.routingState
            }
          }),
          false
        );
      }
      await this.persistSnapshot();
      return clone({ candidate, replaced: input.replaced, revision });
    });
  }

  async getRun(runId: string): Promise<RunRecord | undefined> {
    await this.init();
    if (this.taskRuntime) return this.taskRuntime.getRun(runId);
    return clone(this.state.runs.find((run) => run.id === runId));
  }

  async getRunByProviderTurnId(
    runtimeId: string,
    providerTurnId: string
  ): Promise<RunRecord | undefined> {
    await this.init();
    if (this.taskRuntime) {
      return this.taskRuntime.getRunByProviderTurnId(runtimeId, providerTurnId);
    }
    return clone(
      this.state.runs.find(
        (run) => run.runtimeId === runtimeId && run.providerTurnId === providerTurnId
      )
    );
  }

  async getActiveRunForSession(sessionId: string): Promise<RunRecord | undefined> {
    await this.init();
    if (this.taskRuntime) return this.taskRuntime.getActiveRunForSession(sessionId);
    return clone(
      this.state.runs.find(
        (run) =>
          run.sessionId === sessionId &&
          [
            'QUEUED',
            'STARTING',
            'RUNNING',
            'AWAITING_APPROVAL',
            'AWAITING_USER_INPUT',
            'INTERRUPTING'
          ].includes(run.status)
      )
    );
  }

  async getAgentServer(serverInstanceId: string): Promise<AgentServerInstance | undefined> {
    await this.init();
    return clone(this.state.agentServers.find((server) => server.id === serverInstanceId));
  }

  async getAgentSession(sessionId: string): Promise<AgentSessionRecord | undefined> {
    await this.init();
    if (this.taskRuntime) return this.taskRuntime.getAgentSession(sessionId);
    return clone(this.state.agentSessions.find((session) => session.id === sessionId));
  }

  async getAgentSessionByProviderId(
    runtimeId: string,
    providerSessionId: string
  ): Promise<AgentSessionRecord | undefined> {
    await this.init();
    if (this.taskRuntime) {
      return this.taskRuntime.getAgentSessionByProviderId(runtimeId, providerSessionId);
    }
    return clone(
      this.state.agentSessions.find(
        (session) =>
          session.runtimeId === runtimeId && session.providerSessionId === providerSessionId
      )
    );
  }

  async getInteractionRequestByProviderId(
    serverInstanceId: string,
    providerRequestId: string | number
  ): Promise<InteractionRequestRecord | undefined> {
    await this.init();
    if (this.taskRuntime) {
      return this.taskRuntime.getInteractionRequestByProviderId(
        serverInstanceId,
        providerRequestId
      );
    }
    return clone(
      this.state.interactionRequests.find(
        (request) =>
          request.serverInstanceId === serverInstanceId &&
          request.providerRequestId === providerRequestId
      )
    );
  }

  async getInteractionRequest(
    interactionRequestId: string
  ): Promise<InteractionRequestRecord | undefined> {
    await this.init();
    if (this.taskRuntime) {
      return this.taskRuntime.getInteractionRequest(interactionRequestId);
    }
    return clone(
      this.state.interactionRequests.find(
        (request) => request.id === interactionRequestId
      )
    );
  }

  async getAgentItemsForRun(runId: string): Promise<AgentItemRecord[]> {
    await this.init();
    if (this.taskRuntime) return this.taskRuntime.getAgentItemsForRun(runId);
    return clone(this.state.agentItems.filter((item) => item.runId === runId));
  }

  async getAgentItemByProviderId(
    runId: string,
    providerItemId: string
  ): Promise<AgentItemRecord | undefined> {
    await this.init();
    if (this.taskRuntime) {
      return this.taskRuntime.getAgentItemByProviderId(runId, providerItemId);
    }
    return clone(
      this.state.agentItems.find(
        (item) => item.runId === runId && item.providerItemId === providerItemId
      )
    );
  }

  async getRunsRequiringRecovery(options: {
    includeQueued?: boolean;
    runtimeId?: string;
  } = {}): Promise<RunRecord[]> {
    await this.init();
    const statuses: RunRecord['status'][] = [
      'RECOVERY_REQUIRED',
      'RUNNING',
      'STARTING',
      'AWAITING_APPROVAL',
      'AWAITING_USER_INPUT',
      'INTERRUPTING'
    ];
    if (options.includeQueued) statuses.push('QUEUED');
    return clone(
      this.state.runs.filter(
        (run) =>
          statuses.includes(run.status) &&
          (!options.runtimeId || run.runtimeId === options.runtimeId)
      )
    );
  }

  async getWorktree(worktreeId: string): Promise<WorktreeRecord | undefined> {
    await this.init();
    return clone(this.state.worktrees.find((worktree) => worktree.id === worktreeId));
  }

  async getPrimaryAgentSession(
    taskId: string,
    iterationId: string
  ): Promise<AgentSessionRecord | undefined> {
    await this.init();
    await this.refreshAgentRuntimeProjection();
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    const sessions = this.state.agentSessions.filter(
      (session) =>
        session.taskId === taskId &&
        session.iterationId === iterationId &&
        session.role === 'PRIMARY'
    );
    const currentSessionId =
      task?.currentIterationId === iterationId
        ? task.currentAgentSessionId
        : undefined;
    const current = currentSessionId
      ? sessions.find((session) => session.id === currentSessionId)
      : undefined;
    if (currentSessionId && !current) {
      throw new Error('Task current agent session ownership is inconsistent.');
    }
    return clone(
      current ??
        sessions
          .sort(
            (left, right) =>
              left.createdAt.localeCompare(right.createdAt) ||
              left.updatedAt.localeCompare(right.updatedAt)
          )
          .at(-1)
    );
  }

  async getCurrentIteration(taskId: string): Promise<TaskIteration | undefined> {
    await this.init();
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    return clone(this.state.iterations.find((iteration) => iteration.id === task?.currentIterationId));
  }

  async getCurrentWorktree(taskId: string): Promise<WorktreeRecord | undefined> {
    await this.init();
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    return clone(this.state.worktrees.find((worktree) => worktree.id === task?.currentWorktreeId));
  }

  async getLatestGitSnapshot(taskId: string): Promise<GitSnapshotRecord | undefined> {
    await this.init();
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    return clone(task ? latestGitSnapshot(this.state, task) : undefined);
  }

  /** One capture of the task's Git state; none when it belongs to another task. */
  async getGitSnapshot(taskId: string, snapshotId: string): Promise<GitSnapshotRecord | undefined> {
    await this.init();
    return clone(this.state.gitSnapshots.find((snapshot) => snapshot.id === snapshotId && snapshot.taskId === taskId));
  }

  /** The newest check rollup recorded for a pull request's head. */
  async findCiRollup(taskId: string, pullRequestNumber: number, headSha: string | undefined): Promise<CiRollupRecord | undefined> {
    await this.init();
    return clone(this.state.ciRollups.find((record) =>
      record.taskId === taskId && record.pullRequestNumber === pullRequestNumber && record.headSha === headSha));
  }

  /** The newest reading of what people said on a pull request. */
  async findPullRequestFeedback(taskId: string, pullRequestNumber: number): Promise<PullRequestFeedbackSummary | undefined> {
    await this.init();
    return clone(latestPullRequestFeedback(this.state, taskId, pullRequestNumber));
  }

  async getLatestPullRequest(taskId: string): Promise<PullRequestSnapshotRecord | undefined> {
    await this.init();
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    return clone(
      this.state.pullRequests
        .filter((pr) => pr.taskId === taskId && pr.iterationId === task?.currentIterationId)
        .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0]
    );
  }

  /** The task's newest event of one type, read without copying the rest of the store. */
  async getLatestTaskEvent(taskId: string, type: DomainEvent['type']): Promise<DomainEvent | undefined> {
    await this.init();
    let latest: DomainEvent | undefined;
    for (const event of this.state.events) {
      if (event.taskId === taskId && event.type === type && (!latest || event.receivedAt >= latest.receivedAt)) latest = event;
    }
    return clone(latest);
  }

  async createDesignBundle(
    input: CreateDesignBundleInput
  ): Promise<CreateDesignBundleResult> {
    return this.serializeMutation(async () => {
      await this.init();
      const retry = this.resolveDesignCreationRetryFromState(input.request);
      if (retry) return clone(retry);

      const metadata = designCreationMetadata(input.request);
      const brief = input.request.brief.trim();
      const runtimeId = input.request.runtimeId;
      if (input.agentSettings.runtimeId !== runtimeId) {
        throw new Error('Design runtime and execution settings runtime must match.');
      }
      if (!brief) throw new Error('Design brief is required.');
      if (input.agentProfile) validateAgentProfile(input.agentProfile);
      const now = new Date().toISOString();
      const selectedSource = input.request.source;
      const existingRepository = selectedSource?.kind === 'EXISTING_REPOSITORY'
        ? this.state.repositories.find((item) => item.id === selectedSource.repositoryId)
        : undefined;
      let repository: Repository;
      if (input.request.source?.kind === 'EXISTING_REPOSITORY') {
        if (!existingRepository || !isWorkRepository(existingRepository) ||
            existingRepository.status !== 'AVAILABLE' || existingRepository.id !== input.repository.id) {
          throw new UserFacingError('Select an available project.');
        }
        repository = existingRepository;
      } else {
        const candidate = input.repository;
        if (!UUID_FILE_SEGMENT_PATTERN.test(candidate.id) || !candidate.name.trim() ||
            !candidate.branch?.trim() || !candidate.headSha || !isGitObjectId(candidate.headSha) ||
            !candidate.checkedAt || !isCanonicalIsoTimestamp(candidate.checkedAt) ||
            this.state.repositories.some((item) => item.id === candidate.id ||
              sameAbsolutePath(path.resolve(item.path), path.resolve(candidate.path)))) {
          throw new Error('Managed Design repository identity is invalid or already registered.');
        }
        repository = {
          ...candidate, kind: 'DESIGN_MANAGED', path: path.resolve(candidate.path),
          status: 'AVAILABLE', remotes: [], createdAt: now, updatedAt: now
        } as Repository;
      }
      const task: Task = {
        id: randomUUID(),
        kind: 'DESIGN',
        ...(input.agentProfile ? { agentProfile: clone(input.agentProfile) } : {}),
        runtimeId,
        title: deriveDesignTitle(brief),
        prompt: brief,
        repositoryId: repository.id,
        creationToken: metadata.token,
        creationRequestFingerprint: metadata.fingerprint,
        workflowPhase: 'READY',
        resolution: 'NONE',
        completionPolicy: 'MANUAL',
        phaseVersion: 1,
        forkedAlternativeTaskIds: [],
        agentSettings: { ...input.agentSettings, runtimeId },
        createdAt: now,
        updatedAt: now,
        projection: createInitialProjection(now)
      };

      const previousState = this.state;
      let preparedDraft: PreparedSqliteAttachmentDraft | undefined;
      let attachmentRecords: TaskAttachmentRecord[] = [];
      try {
        if (input.request.attachmentDraftId) {
          preparedDraft = await this.attachmentFiles.prepareDraftForTask(
            input.request.attachmentDraftId,
            task.id
          );
          attachmentRecords = preparedDraft.records;
        }
        const references: DesignReference[] = attachmentRecords.map((attachment) => ({
          id: randomUUID(),
          designId: task.id,
          attachmentId: attachment.id,
          role: 'REFERENCE',
          state: 'ACTIVE',
          sourceDraftId: input.request.attachmentDraftId,
          createdAt: now
        }));
        const turn: DesignTurn = {
          id: randomUUID(),
          designId: task.id,
          clientMessageId: input.request.creationToken,
          order: 1,
          messageSource: 'TASK_PROMPT',
          attachmentDraftId: input.request.attachmentDraftId,
          referenceIds: references.map((reference) => reference.id),
          checkpoint: { boundary: 'QUEUED' },
          createdAt: now
        };
        this.state = {
          ...this.state,
          repositories: existingRepository ? this.state.repositories : [repository, ...this.state.repositories],
          tasks: [task, ...this.state.tasks],
          designTurns: [turn, ...this.state.designTurns],
          designReferences: [...references, ...this.state.designReferences],
          attachments: [...attachmentRecords, ...this.state.attachments]
        };
        this.state = applyEventToState(
          this.state,
          createDomainEvent({
            type: 'TASK_CREATED',
            taskId: task.id,
            source: 'ui',
            payload: {
              kind: task.kind,
              title: task.title,
              repositoryId: task.repositoryId,
              attachmentIds: attachmentRecords.map((attachment) => attachment.id),
              designTurnId: turn.id
            }
          })
        );
        await this.persistSnapshot();
        if (preparedDraft) {
          await this.attachmentFiles.finalizeDraftForTask(preparedDraft).catch(
            () => undefined
          );
        }
        return clone({ task, repository, turn, references });
      } catch (error) {
        this.state = previousState;
        if (preparedDraft) {
          try {
            await this.attachmentFiles.rollbackDraftForTask(preparedDraft);
          } catch (rollbackError) {
            throw new AttachmentAdoptionAmbiguousError(
              preparedDraft,
              error,
              rollbackError
            );
          }
        }
        throw error;
      }
    });
  }

  async updateDesignPreviewTarget(designId: string, target: import('../../shared/design').DesignPreviewTarget): Promise<void> {
    validateDesignPreviewTarget(target);
    await this.serializeMutation(async () => {
      const task = this.requireDesign(designId);
      if (task.workflowPhase === 'ARCHIVED' || this.state.designTurns.some((turn) =>
        turn.designId === designId && !turn.outcome && turn.runId)) {
        throw new UserFacingError('Stop the current Design update before changing its application.');
      }
      this.state = { ...this.state, tasks: this.state.tasks.map((item) => item.id === designId
        ? { ...item, designPreviewTarget: clone(target), updatedAt: new Date().toISOString() } : item) };
      await this.persistSnapshot();
    });
  }

  async acceptDesignWorkspaceSnapshot(designId: string, snapshotId: string): Promise<void> {
    await this.serializeMutation(async () => {
      const task = this.requireDesign(designId);
      const snapshot = this.state.gitSnapshots.find((item) => item.id === snapshotId);
      if (!snapshot || snapshot.taskId !== task.id || snapshot.worktreeId !== task.currentWorktreeId ||
          snapshot.iterationId !== task.currentIterationId || snapshot.conflictedCount || snapshot.operationInProgress) {
        throw new Error('The accepted Design workspace does not match its current Git state.');
      }
      this.state = { ...this.state, tasks: this.state.tasks.map((item) => item.id === designId
        ? { ...item, acceptedWorkspaceSnapshotId: snapshotId } : item) };
      await this.persistSnapshot();
    });
  }

  async completeRepositoryDesignDuplicate(actionId: string): Promise<void> {
    await this.serializeMutation(async () => {
      const action = this.state.designSourceActions.find((item) => item.id === actionId);
      if (!action || action.kind !== 'DUPLICATE' || action.checkpoint.boundary !== 'WORKTREE_CREATED') {
        throw new Error('The copied Design workspace is not prepared.');
      }
      const task = this.requireDesign(action.targetDesignId);
      if (!isWorkRepository(this.state.repositories.find((item) => item.id === task.repositoryId))) {
        throw new Error('Only a repository Design can complete without a copied Ready revision.');
      }
      this.state = { ...this.state, designSourceActions: this.state.designSourceActions.filter((item) => item.id !== actionId) };
      await this.persistSnapshot();
    });
  }

  async resolveDesignCreationRetry(
    request: CreateDesignRequest
  ): Promise<CreateDesignBundleResult | undefined> {
    await this.init();
    return clone(this.resolveDesignCreationRetryFromState(request));
  }

  async beginRestoreDesignAction(
    input: RestoreDesignRevisionRequest
  ): Promise<BeginRestoreDesignActionResult> {
    return this.serializeMutation(async () => {
      await this.init();
      validateDesignSourceActionRequest(input);
      const design = this.requireDesign(input.designId);
      if (isWorkRepository(this.state.repositories.find((item) => item.id === design.repositoryId))) {
        throw new UserFacingError('Use Duplicate from here to continue from a repository Design version.');
      }
      const sourceRevision = this.requireDesignRevision(
        input.designId,
        input.revisionId
      );
      const completed = this.state.designRevisions.find(
        (revision): revision is Extract<DesignRevision, { changeSource: 'RESTORE' }> =>
          revision.designId === design.id &&
          revision.changeSource === 'RESTORE' &&
          revision.clientActionId === input.clientActionId
      );
      if (completed) {
        if (completed.sourceRevisionId !== sourceRevision.id) {
          throw new Error('This Design action id was already used for another restore.');
        }
        return clone({ sourceRevision, revision: completed });
      }
      const existing = this.state.designSourceActions.find(
        (action) => action.clientActionId === input.clientActionId
      );
      if (existing) {
        if (
          existing.kind !== 'RESTORE' ||
          existing.designId !== design.id ||
          existing.sourceRevisionId !== sourceRevision.id
        ) {
          throw new Error('This Design action id was already used for another action.');
        }
        if (!existing.failureReason) return clone({ action: existing, sourceRevision });
        const retried: Extract<DesignSourceAction, { kind: 'RESTORE' }> = {
          ...existing,
          failureReason: undefined,
          updatedAt: new Date().toISOString()
        };
        this.state = {
          ...this.state,
          designSourceActions: this.state.designSourceActions.map((action) =>
            action.id === retried.id ? retried : action
          )
        };
        await this.persistSnapshot();
        return clone({ action: retried, sourceRevision });
      }
      this.assertDesignSourceActionCanStart(design.id);
      const latestRevision = this.latestDesignRevision(design.id);
      if (!latestRevision) throw new UserFacingError('This Design has no ready state to restore.');
      if (sourceRevision.id === latestRevision.id) {
        throw new UserFacingError('This is already the current ready state.');
      }
      const now = new Date().toISOString();
      const retainedActions = this.state.designSourceActions.filter(
        (action) =>
          !(
            action.kind === 'RESTORE' &&
            action.designId === design.id &&
            action.failureReason
          )
      );
      const action: Extract<DesignSourceAction, { kind: 'RESTORE' }> = {
        id: randomUUID(),
        designId: design.id,
        kind: 'RESTORE',
        clientActionId: input.clientActionId,
        sourceRevisionId: sourceRevision.id,
        checkpoint: { boundary: 'RECORDED' },
        createdAt: now,
        updatedAt: now
      };
      this.state = {
        ...this.state,
        designSourceActions: [action, ...retainedActions]
      };
      await this.persistSnapshot();
      return clone({ action, sourceRevision });
    });
  }

  async beginDuplicateDesignAction(
    input: DuplicateDesignRequest
  ): Promise<BeginDuplicateDesignActionResult> {
    return this.serializeMutation(async () => {
      await this.init();
      validateDesignSourceActionRequest(input);
      const design = this.requireDesign(input.designId);
      const sourceRevision = this.requireDesignRevision(
        input.designId,
        input.revisionId
      );
      const fingerprint = duplicateDesignFingerprint(input);
      const existing = this.state.designSourceActions.find(
        (action) => action.clientActionId === input.clientActionId
      );
      if (existing) {
        if (
          existing.kind !== 'DUPLICATE' ||
          existing.designId !== design.id ||
          existing.sourceRevisionId !== sourceRevision.id
        ) {
          throw new Error('This Design action id was already used for another action.');
        }
        const target = this.requireDesign(existing.targetDesignId);
        if (!existing.failureReason) {
          return clone({ action: existing, task: target, sourceRevision });
        }
        const retried: Extract<DesignSourceAction, { kind: 'DUPLICATE' }> = {
          ...existing,
          failureReason: undefined,
          updatedAt: new Date().toISOString()
        };
        this.state = {
          ...this.state,
          designSourceActions: this.state.designSourceActions.map((action) =>
            action.id === retried.id ? retried : action
          )
        };
        await this.persistSnapshot();
        return clone({ action: retried, task: target, sourceRevision });
      }
      const completed = this.state.tasks.find(
        (task) => task.creationToken === input.clientActionId
      );
      if (completed) {
        if (
          completed.kind !== 'DESIGN' ||
          completed.sourceDesignId !== design.id ||
          completed.sourceDesignRevisionId !== sourceRevision.id ||
          completed.creationRequestFingerprint !== fingerprint ||
          (this.state.repositories.find((item) => item.id === design.repositoryId)?.kind === 'DESIGN_MANAGED' &&
            !this.state.designRevisions.some((revision) => revision.designId === completed.id && revision.changeSource === 'DUPLICATE'))
        ) {
          throw new Error('This Design action id was already used for another duplicate.');
        }
        return clone({ task: completed, sourceRevision });
      }
      this.assertDesignSourceActionCanStart(design.id, true);
      if (
        this.state.designSourceActions.some(
          (action) => action.kind === 'DUPLICATE' && action.designId === design.id
        )
      ) {
        throw new UserFacingError('Delete the unfinished Design copy before duplicating again.');
      }

      const now = new Date().toISOString();
      const targetId = randomUUID();
      const sourceReferences = this.state.designReferences.filter(
        (reference) =>
          reference.designId === design.id &&
          (reference.state === 'ACTIVE' || reference.role === 'PROJECT_ASSET_SOURCE')
      );
      const sourceAttachments = sourceReferences.map((reference) => {
        const attachment = this.state.attachments.find(
          (candidate) =>
            candidate.id === reference.attachmentId && candidate.taskId === design.id
        );
        if (!attachment) throw new Error('Design duplicate reference bytes are unavailable.');
        return attachment;
      });
      const previousState = this.state;
      let attachments: TaskAttachmentRecord[] = [];
      try {
        attachments = await this.attachmentFiles.copyTaskAttachments(
          design.id,
          targetId,
          sourceAttachments
        );
        const attachmentBySource = new Map(
          sourceAttachments.map((attachment, index) => [attachment.id, attachments[index]!])
        );
        const references = sourceReferences.map<DesignReference>((reference) => ({
          ...reference,
          id: randomUUID(),
          designId: targetId,
          attachmentId: attachmentBySource.get(reference.attachmentId)!.id,
          sourceDraftId: undefined,
          firstDeliveredAt: undefined,
          createdAt: now,
          deactivatedAt: reference.state === 'INACTIVE' ? now : undefined
        }));
        const task: Task = {
          ...design,
          id: targetId,
          title: duplicateDesignTitle(design.title),
          creationToken: input.clientActionId,
          creationRequestFingerprint: fingerprint,
          sourceDesignId: design.id,
          sourceDesignRevisionId: sourceRevision.id,
          designPreviewTarget: sourceRevision.target ?? design.designPreviewTarget,
          acceptedWorkspaceSnapshotId: undefined,
          workflowPhase: 'READY',
          currentRunId: undefined,
          currentAgentSessionId: undefined,
          currentIterationId: undefined,
          currentWorktreeId: undefined,
          forkedAlternativeTaskIds: [],
          createdAt: now,
          updatedAt: now,
          projection: createInitialProjection(now)
        };
        const action: Extract<DesignSourceAction, { kind: 'DUPLICATE' }> = {
          id: randomUUID(),
          designId: design.id,
          kind: 'DUPLICATE',
          clientActionId: input.clientActionId,
          sourceRevisionId: sourceRevision.id,
          targetDesignId: task.id,
          checkpoint: { boundary: 'TARGET_CREATED' },
          createdAt: now,
          updatedAt: now
        };
        this.state = {
          ...this.state,
          tasks: [task, ...this.state.tasks],
          designReferences: [...references, ...this.state.designReferences],
          designSourceActions: [action, ...this.state.designSourceActions],
          attachments: [...attachments, ...this.state.attachments]
        };
        await this.persistSnapshot();
        return clone({ action, task, sourceRevision });
      } catch (error) {
        this.state = previousState;
        if (attachments.length > 0) {
          await this.attachmentFiles
            .discardTaskFiles(targetId)
            .catch(() => undefined);
        }
        throw error;
      }
    });
  }

  async updateDesignSourceAction(
    action: DesignSourceAction
  ): Promise<DesignSourceAction> {
    return this.serializeMutation(async () => {
      await this.init();
      const existing = this.state.designSourceActions.find(
        (candidate) => candidate.id === action.id
      );
      if (!existing || existing.kind !== action.kind) {
        throw new Error('Design source action not found.');
      }
      if (sameJsonValue(existing, action)) return clone(existing);
      assertDesignSourceActionTransition(existing, action, this.state);
      this.state = {
        ...this.state,
        designSourceActions: this.state.designSourceActions.map((candidate) =>
          candidate.id === action.id ? clone(action) : candidate
        )
      };
      await this.persistSnapshot();
      return clone(action);
    });
  }

  async failDesignSourceAction(actionId: string, reason: string): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      const action = this.state.designSourceActions.find(
        (candidate) => candidate.id === actionId
      );
      if (!action) return;
      const failureReason = boundedDesignActionReason(reason);
      if (action.failureReason === failureReason) return;
      const updated = {
        ...action,
        failureReason,
        updatedAt: new Date().toISOString()
      } satisfies DesignSourceAction;
      this.state = {
        ...this.state,
        designSourceActions: this.state.designSourceActions.map((candidate) =>
          candidate.id === action.id ? updated : candidate
        )
      };
      await this.persistSnapshot();
    });
  }

  /** Saves the person's unsent review with the task; an empty draft clears it. */
  async saveTaskReviewDraft(taskId: string, draft: TaskReviewDraft): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      const problem = reviewDraftProblem(draft);
      if (problem) throw new Error(problem);
      const task = this.state.tasks.find((record) => record.id === taskId);
      if (!task || task.kind !== 'NORMAL') throw new Error('Task not found.');
      const saved = isEmptyReviewDraft(draft) ? undefined : clone(draft);
      this.state = { ...this.state, tasks: this.state.tasks.map((record) => {
        if (record.id !== taskId) return record;
        const { reviewDraft: _previous, ...rest } = record;
        return saved ? { ...rest, reviewDraft: saved } : rest;
      }) };
      await this.persistSnapshot();
    });
  }

  /** One chat of a task: its own record, or a main chat that has stored nothing about itself yet. */
  async getChat(taskId: string, chatId: string = taskId): Promise<Chat | undefined> {
    await this.init();
    const stored = this.state.chats.find((chat) => chat.id === chatId && chat.taskId === taskId);
    if (stored) return clone(stored);
    const task = chatId === taskId ? this.state.tasks.find((candidate) => candidate.id === taskId) : undefined;
    return task ? mainChat(task) : undefined;
  }

  async listChatMessages(chatId: string): Promise<ChatMessage[]> {
    await this.init();
    return clone(this.state.chatMessages.filter((message) => message.chatId === chatId));
  }

  /** Chats with a message that waits and is not held, whose dispatch may have something to do. */
  async listWaitingChats(): Promise<Array<{ taskId: string; chatId: string; since: string }>> {
    await this.init();
    const waiting = new Map<string, { taskId: string; chatId: string; since: string }>();
    for (const message of this.state.chatMessages) {
      if (message.state !== 'WAITING' || message.held || message.needsYes || message.setAside) continue;
      const known = waiting.get(message.chatId);
      if (!known || message.createdAt < known.since) waiting.set(message.chatId, { taskId: message.taskId, chatId: message.chatId, since: message.createdAt });
    }
    return [...waiting.values()].sort((left, right) => left.since.localeCompare(right.since));
  }

  /**
   * Changes a chat and its messages in one transaction. `create` begins the chat where it does not
   * exist; `attachmentDraftId` moves a draft's files to the task and hands their ids to `change`.
   */
  async updateChat<T>(
    taskId: string,
    chatId: string,
    change: (draft: { chat: Chat; messages: ChatMessage[]; addedIds: string[] }) => T,
    options: { create?: Chat; attachmentDraftId?: string } = {}
  ): Promise<T> {
    return this.serializeMutation(async () => {
      await this.init();
      const task = this.state.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error('Task not found.');
      return this.withMessageAttachments(taskId, options.attachmentDraftId, (addedIds) => {
        const stored = this.state.chats.find((chat) => chat.id === chatId);
        if (stored && stored.taskId !== taskId) throw new Error('The chat does not belong to this task.');
        const chat = clone(stored ?? options.create ?? (chatId === taskId ? mainChat(task) : undefined));
        if (!chat || chat.id !== chatId) throw new UserFacingError('This chat is gone.');
        const before = new Map(this.state.chatMessages.filter((message) => message.chatId === chatId).map((message) => [message.id, message]));
        const drafts = [...before.values()].map((message) => ({ ...message }));
        const result = change({ chat, messages: drafts, addedIds });
        // A message that says the same as before stays the stored one, so a long chat costs a write only what changed.
        const messages = drafts.map((message) => {
          const known = before.get(message.id);
          return known && sameRecord(known, message) ? known : message;
        });
        const now = new Date().toISOString();
        const { chatMessages: said } = this.state;
        validateChat(chat as unknown as Record<string, unknown>);
        const availableIds = new Set(this.state.attachments.filter((file) => file.taskId === taskId).map((file) => file.id));
        for (const message of messages) {
          if (message === before.get(message.id)) continue;
          validateChatMessage(message as unknown as Record<string, unknown>);
          if (message.chatId !== chatId || message.taskId !== taskId) throw new Error('A message does not belong to its chat.');
          if (message.attachmentIds?.some((id) => !availableIds.has(id))) throw new Error('A message attachment does not belong to this task.');
          this.assertMessageAttachmentLimits(message.attachmentIds ?? []);
        }
        this.state = {
          ...this.state,
          chats: [...this.state.chats.filter((candidate) => candidate.id !== chatId), { ...chat, updatedAt: now }],
          chatMessages: [...this.state.chatMessages.filter((message) => message.chatId !== chatId), ...messages]
        };
        this.releaseFiles(taskId, said);
        return clone(result);
      });
    });
  }

  /** Takes these messages out of a chat, and what the app noted of these turns, whose records go in the same transaction. */
  async forgetTurns(taskId: string, runIds: ReadonlySet<string>, messageIds: ReadonlySet<string>): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      this.state = {
        ...this.state,
        chatMessages: this.state.chatMessages.filter((message) => message.taskId !== taskId || !messageIds.has(message.id)),
        events: this.state.events.filter((event) => event.taskId !== taskId || !event.runId || !runIds.has(event.runId))
      };
      await this.persistSnapshot();
    });
  }

  /** What the chat's agent does now, and whether the task is under review. Read often, so it copies only what it answers. */
  async readChatWork(taskId: string, chatId: string): Promise<{ turn?: RunRecord; ended?: RunRecord; asks: boolean; review: boolean }> {
    await this.init();
    await this.refreshAgentRuntimeProjectionInternal();
    const active = this.state.runs.filter((run) => run.taskId === taskId && isTurnUnderWay(run.status));
    const latest = (runs: readonly RunRecord[]) => runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT')
      .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined);
    const turn = latest(active);
    const ended = turn ? undefined : latest(this.state.runs.filter((run) => run.taskId === taskId));
    return {
      ...(turn ? { turn: clone(turn) } : {}),
      ...(ended ? { ended: clone(ended) } : {}),
      asks: Boolean(turn) && this.state.interactionRequests.some((request) =>
        request.runId === turn!.id && ['PENDING', 'RESPONDING'].includes(request.status)),
      review: active.some((run) => run.mode === 'REVIEW')
    };
  }

  /** The first message of a task is its goal. */
  async setTaskGoal(taskId: string, prompt: string): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      if (!this.state.tasks.some((task) => task.id === taskId && task.prompt !== prompt)) return;
      this.state = { ...this.state, tasks: this.state.tasks.map((task) =>
        task.id === taskId ? { ...task, prompt, updatedAt: new Date().toISOString() } : task) };
      await this.persistSnapshot();
    });
  }

  /** The agent, model and access the task's chat works with from now on. */
  async setTaskAgent(taskId: string, runtimeId: string, settings: AgentExecutionSettings): Promise<Task> {
    return this.serializeMutation(async () => {
      await this.init();
      const task = this.state.tasks.find((record) => record.id === taskId);
      if (!task) throw new Error('Task not found.');
      const agentSettings = { ...settings, runtimeId };
      if (task.runtimeId === runtimeId && sameJsonValue(task.agentSettings, agentSettings)) return clone(task);
      const updated = { ...task, runtimeId, agentSettings, updatedAt: new Date().toISOString() };
      this.state = { ...this.state, tasks: this.state.tasks.map((record) => record.id === taskId ? updated : record) };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  /** The session and the last turn the task's chat goes on from, as it returns to an older version. */
  async setTaskSession(taskId: string, sessionId: string, runId: string): Promise<void> {
    return this.changeTask(taskId, () => ({ currentAgentSessionId: sessionId, currentRunId: runId }));
  }

  async renameTask(taskId: string, title: string): Promise<void> {
    const name = title.replace(/\s+/gu, ' ').trim();
    if (!name || name.length > 200) throw new UserFacingError('A name has 1 to 200 characters.');
    return this.changeTask(taskId, () => ({ title: name, namedByFirstWords: undefined }));
  }

  /**
   * The name that came for a chat takes the place of its first words, once: never of a name that the person or an
   * agent gave before, and never after the task has a pull request, which has the title already. Whether it did.
   */
  async nameTaskFromAgent(taskId: string, name: string): Promise<boolean> {
    return this.serializeMutation(async () => {
      await this.init();
      const task = this.state.tasks.find((record) => record.id === taskId);
      if (!name || !task?.namedByFirstWords || this.state.pullRequests.some((pullRequest) => pullRequest.taskId === taskId && pullRequest.number !== undefined)) return false;
      const { namedByFirstWords: _, ...rest } = task;
      const named: Task = { ...rest, title: name, updatedAt: new Date().toISOString() };
      this.state = { ...this.state, tasks: this.state.tasks.map((record) => (record.id === taskId ? named : record)) };
      await this.persistSnapshot();
      return true;
    });
  }

  /** A chat without a task becomes one: it leaves the repository's own folder, and its next turn gets a worktree. `repositoryId`: the project that it goes to, in the same write. */
  async makeTalkTask(taskId: string, input: { title: string; prompt: string; repositoryId?: string }): Promise<void> {
    return this.changeTask(taskId, (task) => {
      if (task.kind !== 'TALK') throw new UserFacingError('This chat has a task already.');
      if (task.botId) throw new UserFacingError('A bot starts tasks, and its own chat never becomes one.');
      const repositoryId = input.repositoryId ?? task.repositoryId;
      if (!isListedRepository(this.state.repositories.find((repository) => repository.id === repositoryId))) throw new UserFacingError('This chat needs a project first.');
      return {
        repositoryId,
        kind: 'NORMAL', title: input.title, prompt: input.prompt, workflowPhase: 'READY', phaseVersion: task.phaseVersion + 1,
        currentIterationId: undefined, currentWorktreeId: undefined, currentAgentSessionId: undefined, currentRunId: undefined,
        projection: createInitialProjection(new Date().toISOString())
      };
    }, {
      // The person's own folder was never the task's: it is not removed with it, and an import of it finds no task here.
      worktrees: (worktree) => (worktree.ownership === 'EXTERNAL' ? { ...worktree, status: 'REMOVED', updatedAt: new Date().toISOString() } : worktree)
    });
  }

  /** `worktrees`: what becomes of the task's worktree records in the same write. */
  private async changeTask(taskId: string, change: (task: Task) => Partial<Task>, also: { worktrees?(worktree: WorktreeRecord): WorktreeRecord } = {}): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      const task = this.state.tasks.find((record) => record.id === taskId);
      if (!task) throw new Error('Task not found.');
      const updated = { ...task, ...change(task), updatedAt: new Date().toISOString() };
      this.state = {
        ...this.state, tasks: this.state.tasks.map((record) => record.id === taskId ? updated : record),
        ...(also.worktrees ? { worktrees: this.state.worktrees.map((worktree) => (worktree.taskId === taskId ? also.worktrees!(worktree) : worktree)) } : {})
      };
      await this.persistSnapshot();
    });
  }

  /** What the list of chats is made of: the store's own records, to read and not to change. */
  async readChatFacts(): Promise<ChatFacts> {
    await this.init();
    await this.refreshAgentRuntimeProjectionInternal();
    const { state } = this;
    return {
      tasks: state.tasks.filter((task) => task.kind !== 'DESIGN' && !task.botCheckout), repositories: state.repositories, worktrees: state.worktrees, chats: state.chats,
      messages: state.chatMessages, runs: state.runs.filter((run) => run.chatId),
      asking: state.interactionRequests.filter((request) => request.status === 'PENDING')
    };
  }

  /** Pins chats and Designs before another one, or last, or takes them off. The others keep their order. */
  async arrangeChats(input: ArrangeChatsRequest): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      const ids = [...new Set(input.taskIds)];
      const moved = ids.map((id) => this.state.tasks.find((task) => task.id === id));
      if (moved.some((task) => !task)) throw new UserFacingError('This chat is gone.');
      const main = new Map(this.state.chats.filter((chat) => chat.kind === 'MAIN').map((chat) => [chat.id, chat]));
      const kept = [...main.values()].filter((chat) => chat.pinned !== undefined && !ids.includes(chat.id))
        .sort((left, right) => left.pinned! - right.pinned!).map((chat) => chat.id);
      const at = input.before ? kept.indexOf(input.before) : -1;
      if (input.pinned) kept.splice(at < 0 ? kept.length : at, 0, ...ids);
      const places = new Map(kept.map((id, index) => [id, index + 1]));
      for (const task of moved) if (!main.has(task!.id)) main.set(task!.id, mainChat(task!));
      const arranged = [...main.values()].map((chat): Chat => {
        const { pinned, ...rest } = chat;
        const place = places.get(chat.id);
        return pinned === place ? chat : place === undefined ? rest : { ...rest, pinned: place };
      });
      this.state = { ...this.state, chats: [...arranged, ...this.state.chats.filter((chat) => chat.kind !== 'MAIN')] };
      await this.persistSnapshot();
    });
  }

  /** Removes a side chat with its messages, or only where `when` still holds. Its turns stay with the task's records. */
  async removeChat(taskId: string, chatId: string, when?: (chat: Chat, messages: readonly ChatMessage[]) => boolean): Promise<void> {
    if (chatId === taskId) throw new Error('A task keeps its main chat.');
    return this.serializeMutation(async () => {
      await this.init();
      const known = this.state.chats.find((chat) => chat.id === chatId && chat.taskId === taskId);
      if (when && !(known && when(known, this.state.chatMessages.filter((message) => message.chatId === chatId)))) return;
      const { chatMessages: said } = this.state;
      this.state = {
        ...this.state,
        chats: this.state.chats.filter((chat) => chat.id !== chatId || chat.taskId !== taskId),
        chatMessages: this.state.chatMessages.filter((message) => message.chatId !== chatId || message.taskId !== taskId)
      };
      if (known) this.releaseFiles(taskId, said);
      await this.persistWithoutDraftsOf(known ? [known] : []);
    });
  }

  /** Writes what is left where chats are gone, whose unsent files go with them. */
  private async persistWithoutDraftsOf(gone: readonly Chat[]): Promise<void> {
    const draftIds = gone.flatMap((chat) => chat.draftAttachmentId ?? []);
    if (!draftIds.length) return this.persistSnapshot();
    await this.database.write(async (transaction) => {
      await this.persistSnapshot();
      const storageKeys = deleteUnownedDraftAttachments(transaction, draftIds);
      transaction.afterCommitDeferred(async () => {
        await Promise.allSettled(storageKeys.map((storageKey) => this.managedFiles.deleteAfterReferenceCommit(storageKey)));
      });
    });
  }

  /**
   * Removes the files that a message carried in `before` and that nothing names any more: no message in any state or
   * version of a chat, no task and no Design. It runs in the write that took the last name away, and it judges no other file.
   */
  private releaseFiles(taskId: string, before: readonly ChatMessage[]): void {
    const carried = (messages: readonly ChatMessage[]) => messages.flatMap((message) => (message.taskId === taskId ? message.attachmentIds ?? [] : []));
    const { state } = this;
    const task = state.tasks.find((record) => record.id === taskId)!;
    const named = new Set([
      ...carried(state.chatMessages),
      ...filesOfTask(task, state.chats, state.chatMessages),
      ...state.designReferences.flatMap((reference) => (reference.designId === taskId ? [reference.attachmentId] : []))
    ]);
    const gone = new Set(carried(before).filter((id) => !named.has(id)));
    if (!gone.size) return;
    this.state = {
      ...state,
      attachments: state.attachments.filter((file) => !gone.has(file.id)),
      tasks: state.tasks.map((record) => (record === task && task.initialAttachmentIds
        ? { ...task, initialAttachmentIds: task.initialAttachmentIds.filter((id) => !gone.has(id)) } : record))
    };
  }

  /** The files that wait in each chat's unsent message. */
  private async chatDraftFiles(chats: readonly Chat[]): Promise<Record<string, AttachmentDraftSnapshot>> {
    const drafts = chats.filter((chat) => chat.draftAttachmentId);
    return Object.fromEntries(await Promise.all(drafts.map(async (chat) =>
      [chat.id, await this.attachmentFiles.listDraft(chat.draftAttachmentId!)] as const)));
  }

  private async withMessageAttachments<T>(taskId: string, draftId: string | undefined, update: (addedIds: string[]) => T): Promise<T> {
    const previousState = this.state;
    let prepared: PreparedSqliteAttachmentAppend | undefined;
    try {
      if (draftId) {
        prepared = await this.attachmentFiles.prepareDraftForExistingTask(draftId, taskId, this.state.attachments.filter((file) => file.taskId === taskId), 'MESSAGE');
        this.state = { ...this.state, attachments: [...this.state.attachments, ...prepared.records], chats: this.state.chats.map((chat) =>
          chat.taskId === taskId && chat.draftAttachmentId === draftId ? { ...chat, draftAttachmentId: undefined } : chat) };
      }
      const result = update(prepared?.records.map((file) => file.id) ?? []);
      await this.persistSnapshot();
      if (prepared) await this.attachmentFiles.finalizeDraftForExistingTask(prepared).catch(() => undefined);
      return result;
    } catch (error) {
      this.state = previousState;
      if (prepared) {
        try { await this.attachmentFiles.rollbackDraftForExistingTask(prepared); }
        catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Message adoption failed and prepared files could not be removed.'); }
      }
      throw error;
    }
  }

  private assertMessageAttachmentLimits(ids: string[]): void {
    const selected = new Set(ids);
    const byteCount = this.state.attachments.reduce((total, file) => total + (selected.has(file.id) ? file.byteCount : 0), 0);
    if (selected.size !== ids.length || ids.length > ATTACHMENT_MAX_COUNT || byteCount > ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new UserFacingError('Select at most 10 distinct files, totaling no more than 20 MB per message.');
    }
  }

  async renameDesign(designId: string, titleInput: string): Promise<Task> {
    return this.serializeMutation(async () => {
      await this.init();
      const design = this.requireDesign(designId);
      const title = titleInput.replace(/\s+/gu, ' ').trim();
      if (!title || title.length > 120) {
        throw new UserFacingError('Design name must contain 1 to 120 characters.');
      }
      if (design.title === title) return clone(design);
      const updated = { ...design, title, updatedAt: new Date().toISOString() };
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === design.id ? updated : task
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  async archiveDesign(designId: string): Promise<Task> {
    return this.serializeMutation(async () => {
      await this.init();
      const design = this.requireDesign(designId);
      if (design.workflowPhase === 'ARCHIVED') return clone(design);
      this.assertDesignSourceActionCanStart(design.id);
      if (
        this.state.designSourceActions.some(
          (action) =>
            action.designId === design.id ||
            (action.kind === 'DUPLICATE' && action.targetDesignId === design.id)
        )
      ) {
        throw new UserFacingError('Resolve the current Design action before archiving.');
      }
      const now = new Date().toISOString();
      const updated: Task = {
        ...design,
        workflowPhase: 'ARCHIVED',
        phaseVersion: design.phaseVersion + 1,
        updatedAt: now
      };
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === design.id ? updated : task
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  /** Undoes the archive of a Design. */
  async reopenDesign(designId: string): Promise<void> {
    return this.changeTask(designId, (task) => {
      if (task.kind !== 'DESIGN' || task.workflowPhase !== 'ARCHIVED') throw new UserFacingError('The Design is not archived.');
      return { workflowPhase: 'READY', phaseVersion: task.phaseVersion + 1 };
    });
  }

  async createInlineDesignTurn(
    input: CreateInlineDesignTurnInput
  ): Promise<DesignTurn> {
    return this.serializeMutation(async () => {
      await this.init();
      const design = this.requireDesign(input.designId);
      validateInlineDesignTurnInput(input);
      const existing = this.state.designTurns.find(
        (turn) =>
          turn.designId === design.id &&
          turn.clientMessageId === input.clientMessageId
      );
      if (existing) {
        await this.assertInlineDesignTurnRetry(existing, input);
        return clone(existing);
      }
      if (design.workflowPhase !== 'READY') {
        throw new UserFacingError('Archived Designs cannot accept new messages.');
      }
      if (
        this.state.designSourceActions.some(
          (action) =>
            action.designId === design.id ||
            (action.kind === 'DUPLICATE' && action.targetDesignId === design.id)
        )
      ) {
        throw new UserFacingError('Resolve the current Design action before sending a message.');
      }
      const queuedTurnCount = this.state.designTurns.filter(
        (turn) =>
          turn.designId === design.id &&
          turn.outcome === undefined &&
          !turn.runId
      ).length;
      if (queuedTurnCount >= DESIGN_LIMITS.queuedTurns) {
        throw new UserFacingError('This Design message queue is full.');
      }

      const now = new Date().toISOString();
      const selectedReferences = input.referenceIds.map((referenceId) =>
        this.state.designReferences.find(
          (reference) =>
            reference.id === referenceId &&
            reference.designId === design.id &&
            reference.state === 'ACTIVE'
        )
      );
      if (selectedReferences.some((reference) => !reference)) {
        throw new Error('A selected Design reference is not active.');
      }
      const referenceIds = [...input.referenceIds];
      const previousState = this.state;
      let prepared: PreparedSqliteAttachmentAppend | undefined;
      let artifact: ArtifactRecord | undefined;
      try {
        if (input.attachmentDraftId) {
          const existingRecords = this.state.attachments
            .filter((attachment) => attachment.taskId === design.id)
            .sort((left, right) => left.ordinal - right.ordinal);
          prepared = await this.attachmentFiles.prepareDraftForExistingTask(
            input.attachmentDraftId,
            design.id,
            existingRecords,
            'TASK'
          );
        }
        const addedReferences = (prepared?.records ?? []).map<DesignReference>(
          (attachment) => ({
            id: randomUUID(),
            designId: design.id,
            attachmentId: attachment.id,
            role: 'REFERENCE',
            state: 'ACTIVE',
            sourceDraftId: input.attachmentDraftId,
            createdAt: now
          })
        );
        artifact = await this.createArtifactRecord(
          design.id,
          'design-message',
          {},
          input.message
        );
        const order = this.state.designTurns.reduce(
          (highest, turn) => turn.designId === design.id ? Math.max(highest, turn.order) : highest,
          0
        ) + 1;
        const turn: DesignTurn = {
          id: randomUUID(),
          designId: design.id,
          clientMessageId: input.clientMessageId,
          order,
          messageSource: 'INLINE_MESSAGE',
          messageArtifactId: artifact.id,
          attachmentDraftId: input.attachmentDraftId,
          referenceIds: [...referenceIds, ...addedReferences.map((reference) => reference.id)],
          checkpoint: { boundary: 'QUEUED' },
          createdAt: now
        };
        this.state = {
          ...this.state,
          tasks: this.state.tasks.map((task) =>
            task.id === design.id ? { ...task, updatedAt: now } : task
          ),
          attachments: [...this.state.attachments, ...(prepared?.records ?? [])],
          designReferences: [...this.state.designReferences, ...addedReferences],
          designTurns: [turn, ...this.state.designTurns],
          artifacts: [artifact, ...this.state.artifacts]
        };
        await this.persistSnapshot();
        if (prepared) {
          await this.attachmentFiles
            .finalizeDraftForExistingTask(prepared)
            .catch(() => undefined);
        }
        return clone(turn);
      } catch (error) {
        this.state = previousState;
        if (artifact) await this.cleanupUnpublishedArtifacts([artifact]);
        if (prepared) {
          try {
            await this.attachmentFiles.rollbackDraftForExistingTask(prepared);
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'Design message failed and its prepared reference files could not be removed.'
            );
          }
        }
        throw error;
      }
    });
  }

  async resolveInlineDesignTurnRetry(
    input: CreateInlineDesignTurnInput
  ): Promise<DesignTurn | undefined> {
    await this.init();
    validateInlineDesignTurnInput(input);
    const existing = this.state.designTurns.find(
      (turn) =>
        turn.designId === input.designId &&
        turn.clientMessageId === input.clientMessageId
    );
    if (!existing) return undefined;
    await this.assertInlineDesignTurnRetry(existing, input);
    return clone(existing);
  }

  async addDesignReferences(input: {
    designId: string;
    attachmentDraftId: string;
  }): Promise<DesignReference[]> {
    return this.serializeMutation(async () => {
      await this.init();
      const design = this.requireDesign(input.designId);
      const retry = this.state.designReferences.filter(
        (reference) =>
          reference.designId === design.id &&
          reference.sourceDraftId === input.attachmentDraftId
      );
      if (retry.length > 0) {
        await this.attachmentFiles
          .discardDraft(input.attachmentDraftId)
          .catch(() => undefined);
        return clone(retry);
      }

      const existingRecords = this.state.attachments
        .filter((attachment) => attachment.taskId === design.id)
        .sort((left, right) => left.ordinal - right.ordinal);
      const previousState = this.state;
      let prepared: PreparedSqliteAttachmentAppend | undefined;
      try {
        prepared = await this.attachmentFiles.prepareDraftForExistingTask(
          input.attachmentDraftId,
          design.id,
          existingRecords,
          'TASK'
        );
        const now = new Date().toISOString();
        const references = prepared.records.map<DesignReference>((attachment) => ({
          id: randomUUID(),
          designId: design.id,
          attachmentId: attachment.id,
          role: 'REFERENCE',
          state: 'ACTIVE',
          sourceDraftId: input.attachmentDraftId,
          createdAt: now
        }));
        this.state = {
          ...this.state,
          tasks: this.state.tasks.map((task) =>
            task.id === design.id ? { ...task, updatedAt: now } : task
          ),
          attachments: [...this.state.attachments, ...prepared.records],
          designReferences: [...this.state.designReferences, ...references]
        };
        await this.persistSnapshot();
        await this.attachmentFiles
          .finalizeDraftForExistingTask(prepared)
          .catch(() => undefined);
        return clone(references);
      } catch (error) {
        this.state = previousState;
        if (prepared) {
          try {
            await this.attachmentFiles.rollbackDraftForExistingTask(prepared);
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'Reference adoption failed and its prepared files could not be removed.'
            );
          }
        }
        throw error;
      }
    });
  }

  async removeDesignReference(input: {
    designId: string;
    referenceId: string;
  }): Promise<DesignReference> {
    return this.serializeMutation(async () => {
      await this.init();
      this.requireDesign(input.designId);
      const reference = this.state.designReferences.find(
        (candidate) =>
          candidate.id === input.referenceId &&
          candidate.designId === input.designId
      );
      if (!reference) throw new Error('Design reference not found.');
      if (reference.state === 'INACTIVE') return clone(reference);
      const now = new Date().toISOString();
      const updated: DesignReference = {
        ...reference,
        state: 'INACTIVE',
        deactivatedAt: now
      };
      const previousState = this.state;
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === input.designId ? { ...task, updatedAt: now } : task
        ),
        designReferences: this.state.designReferences.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      try {
        await this.persistSnapshot();
      } catch (error) {
        this.state = previousState;
        throw error;
      }
      return clone(updated);
    });
  }

  async readDesignReferenceContent(
    designId: string,
    referenceId: string
  ): Promise<{
    reference: DesignReference;
    content: StoredAttachmentContent;
    sha256: string;
  }> {
    return this.withOwnedIo(async () => {
      await this.init();
      this.requireDesign(designId);
      const reference = this.state.designReferences.find(
        (candidate) =>
          candidate.id === referenceId && candidate.designId === designId
      );
      if (!reference || reference.state !== 'ACTIVE') {
        throw new Error('Active Design reference not found.');
      }
      const attachment = this.state.attachments.find(
        (candidate) =>
          candidate.id === reference.attachmentId && candidate.taskId === designId
      );
      if (!attachment) throw new Error('Design reference attachment not found.');
      return {
        reference: clone(reference),
        content: await this.attachmentFiles.readTask(attachment),
        sha256: attachment.sha256
      };
    });
  }

  async recordDesignReferenceAsset(input: {
    designId: string;
    referenceId: string;
    projectAssetPath: string;
  }): Promise<DesignReference> {
    return this.serializeMutation(async () => {
      await this.init();
      if (!isSafeDesignProjectPath(input.projectAssetPath)) {
        throw new Error('Design project asset path is invalid.');
      }
      this.requireDesign(input.designId);
      const reference = this.state.designReferences.find(
        (candidate) =>
          candidate.id === input.referenceId &&
          candidate.designId === input.designId &&
          candidate.state === 'ACTIVE'
      );
      if (!reference) throw new Error('Active Design reference not found.');
      if (reference.role === 'PROJECT_ASSET_SOURCE') {
        if (reference.projectAssetPath !== input.projectAssetPath) {
          throw new Error('Design reference already owns another project asset.');
        }
        return clone(reference);
      }
      const now = new Date().toISOString();
      const updated: DesignReference = {
        ...reference,
        role: 'PROJECT_ASSET_SOURCE',
        projectAssetPath: input.projectAssetPath
      };
      const previousState = this.state;
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === input.designId ? { ...task, updatedAt: now } : task
        ),
        designReferences: this.state.designReferences.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      try {
        await this.persistSnapshot();
      } catch (error) {
        this.state = previousState;
        throw error;
      }
      return clone(updated);
    });
  }

  async getRunByGenerationKey(
    taskId: string,
    generationKey: string
  ): Promise<RunRecord | undefined> {
    await this.init();
    const candidates = this.state.runs.filter(
      (run) =>
        run.taskId === taskId &&
        run.mode === 'DESIGN' &&
        run.generationKey === generationKey
    );
    const linkedRunId = this.state.designTurns.find(
      (turn) => turn.designId === taskId && turn.id === generationKey
    )?.runId;
    const retriedRunIds = new Set(
      candidates.flatMap((run) => (run.retryOfRunId ? [run.retryOfRunId] : []))
    );
    return clone(
      candidates.find((run) => run.id === linkedRunId) ??
        candidates.find((run) => !retriedRunIds.has(run.id))
    );
  }

  async linkDesignTurnRun(input: {
    designId: string;
    turnId: string;
    runId: string;
  }): Promise<DesignTurn> {
    return this.serializeMutation(async () => {
      await this.init();
      this.requireDesign(input.designId);
      const turn = this.requireDesignTurn(input.designId, input.turnId);
      const run = this.state.runs.find(
        (candidate) =>
          candidate.id === input.runId &&
          candidate.taskId === input.designId &&
          candidate.mode === 'DESIGN' &&
          candidate.generationKey === input.turnId
      );
      if (!run) throw new Error('Design turn Run ownership is inconsistent.');
      if (turn.runId && turn.runId !== run.id) {
        throw new Error('Design turn is already linked to another Run.');
      }
      if (turn.runId === run.id) return clone(turn);
      if (turn.outcome !== undefined || turn.checkpoint?.boundary !== 'QUEUED') {
        throw new Error('Only a queued unsettled Design turn can link its Run.');
      }
      const updated: DesignTurn = {
        ...turn,
        runId: run.id,
        checkpoint: { boundary: 'RUN_LINKED' }
      };
      this.state = {
        ...this.state,
        designTurns: this.state.designTurns.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  async updateDesignTurnCheckpoint(
    input: UpdateDesignTurnCheckpointInput
  ): Promise<DesignTurn> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const design = this.requireDesign(input.designId);
      const turn = this.requireDesignTurn(input.designId, input.turnId);
      if (turn.outcome !== undefined) {
        throw new Error('A settled Design turn cannot change its checkpoint.');
      }
      if (sameJsonValue(turn.checkpoint, input.checkpoint)) return clone(turn);
      const currentCheckpoint = turn.checkpoint;
      const priorPreviewCandidate =
        currentCheckpoint?.boundary === 'PREVIEW_CANDIDATE_READY'
          ? this.state.previewGenerations.find(
              (generation) => generation.id === currentCheckpoint.previewGenerationId
            )
          : undefined;
      const replacesUnavailablePreviewCandidate =
        currentCheckpoint?.boundary === 'PREVIEW_CANDIDATE_READY' &&
        input.checkpoint.boundary === 'PREVIEW_CANDIDATE_READY' &&
        currentCheckpoint.commitSha === input.checkpoint.commitSha &&
        (!priorPreviewCandidate ||
          priorPreviewCandidate.state === 'STOPPED' ||
          priorPreviewCandidate.state === 'FAILED');
      if (!replacesUnavailablePreviewCandidate) {
        assertDesignCheckpointTransition(turn.checkpoint, input.checkpoint);
      }
      this.assertDesignCheckpointOwnership(design, turn, input.checkpoint);
      const updated: DesignTurn = { ...turn, checkpoint: clone(input.checkpoint) };
      this.state = {
        ...this.state,
        designTurns: this.state.designTurns.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  async updateDesignOpenedCandidate(
    input: UpdateDesignOpenedCandidateInput
  ): Promise<DesignTurn> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const design = this.requireDesign(input.designId);
      const turn = this.requireDesignTurn(input.designId, input.turnId);
      if (turn.outcome !== undefined || !turn.runId) {
        throw new Error('Only an active Design turn can record an opened candidate.');
      }
      if (sameJsonValue(turn.finalOpenedCandidate, input.candidate)) {
        return clone(turn);
      }
      const run = this.state.runs.find(
        (candidate) =>
          candidate.id === turn.runId &&
          candidate.taskId === design.id &&
          candidate.mode === 'DESIGN' &&
          candidate.generationKey === turn.id &&
          [
            'QUEUED',
            'STARTING',
            'RUNNING',
            'AWAITING_APPROVAL',
            'AWAITING_USER_INPUT',
            'COMPLETED'
          ].includes(candidate.status)
      );
      const source = input.candidate.source;
      const worktree = this.state.worktrees.find(
        (candidate) =>
          candidate.id === source.worktreeId &&
          candidate.id === design.currentWorktreeId &&
          candidate.taskId === design.id &&
          candidate.repositoryId === design.repositoryId &&
          candidate.branchName === source.branchName
      );
      const generation = this.state.previewGenerations.find(
        (candidate) =>
          candidate.id === input.candidate.previewGenerationId &&
          candidate.taskId === design.id &&
          candidate.state === 'READY' &&
          candidate.routingState === 'CANDIDATE' &&
          candidate.source.type === 'EXACT_COMMIT' &&
          candidate.source.repositoryId === design.repositoryId &&
          candidate.source.commitSha === source.candidateCommitSha &&
          candidate.source.designRevisionId === undefined
      );
      if (
        !run ||
        (run.status === 'COMPLETED' &&
          !sameJsonValue(turn.finalOpenedCandidate?.source, source)) ||
        !worktree ||
        source.repositoryId !== design.repositoryId ||
        !isGitObjectId(source.expectedParentCommit) ||
        !isGitObjectId(source.treeSha) ||
        !isGitObjectId(source.candidateCommitSha) ||
        !generation
      ) {
        throw new Error('Opened Design candidate ownership is inconsistent.');
      }
      const updated: DesignTurn = {
        ...turn,
        finalOpenedCandidate: clone(input.candidate)
      };
      this.state = {
        ...this.state,
        designTurns: this.state.designTurns.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  async settleDesignTurn(input: SettleDesignTurnInput): Promise<DesignTurn> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const design = this.requireDesign(input.designId);
      const turn = this.requireDesignTurn(input.designId, input.turnId);
      const failureReason = normalizedOptionalString(input.failureReason);
      if (
        (input.outcome === 'FAILED' || input.outcome === 'NEEDS_ATTENTION') &&
        !failureReason
      ) {
        throw new Error('Failed Design turn settlement requires a reason.');
      }
      if (turn.outcome !== undefined) {
        if (
          turn.outcome === input.outcome &&
          turn.failureReason === failureReason
        ) {
          return clone(turn);
        }
        throw new Error('Design turn is already settled with a different outcome.');
      }
      if (input.outcome === 'NO_CHANGE') {
        const run = turn.runId
          ? this.state.runs.find((candidate) => candidate.id === turn.runId)
          : undefined;
        if (
          !run ||
          run.status !== 'COMPLETED' ||
          turn.checkpoint?.boundary !== 'POST_RUN_EVIDENCE_RECORDED' ||
          !this.state.designRevisions.some(
            (revision) => revision.designId === design.id
          )
        ) {
          throw new Error(
            'No-change settlement requires a completed evidenced Run and an existing ready revision.'
          );
        }
      }
      const now = new Date().toISOString();
      const updated: DesignTurn = {
        ...turn,
        checkpoint: undefined,
        finalOpenedCandidate: undefined,
        outcome: input.outcome,
        failureReason,
        settledAt: now
      };
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === design.id ? { ...task, updatedAt: now } : task
        ),
        designTurns: this.state.designTurns.map((candidate) =>
          candidate.id === updated.id ? updated : candidate
        )
      };
      await this.persistSnapshot();
      return clone(updated);
    });
  }

  async createTask(input: CreateTaskStoreInput): Promise<Task> {
    return this.serializeMutation(() => this.createTaskRecord(input, 'ui'));
  }

  async findTaskForExistingWork(input: {
    repositoryId: string; worktreePath: string; gitCommonDir: string; branchName: string;
  }): Promise<Task | undefined> {
    await this.init();
    return clone(this.findTaskForExistingWorkFromState(input));
  }

  private findTaskForExistingWorkFromState(input: {
    repositoryId: string; worktreePath: string; gitCommonDir: string; branchName: string;
  }): Task | undefined {
    const worktree = this.state.worktrees.find((candidate) => {
      if (candidate.status === 'REMOVED' || this.state.tasks.find((task) => task.id === candidate.taskId)?.kind === 'TALK') return false;
      if (sameAbsolutePath(candidate.worktreePath, input.worktreePath)) return true;
      const gitSnapshot = this.state.gitSnapshots.find((snapshot) => snapshot.worktreeId === candidate.id);
      return candidate.branchName === input.branchName && (
        candidate.repositoryId === input.repositoryId ||
        (gitSnapshot && sameAbsolutePath(gitSnapshot.gitCommonDir, input.gitCommonDir))
      );
    });
    return worktree ? this.state.tasks.find((task) => task.id === worktree.taskId) : undefined;
  }

  /** The task opened from this issue or pull request, or that delivered this pull request. */
  async findTaskForRemoteWork(ref: RemoteWorkRef): Promise<Task | undefined> {
    await this.init();
    return clone(this.findTaskForRemoteWorkFromState(ref));
  }

  /** The task of each of these issues and pull requests that has one, by `remoteWorkKey`. */
  async findTasksForRemoteWork(refs: readonly RemoteWorkRef[]): Promise<Map<string, Task>> {
    await this.init();
    return new Map([...this.tasksForRemoteWorkFromState(refs)].map(([key, task]) => [key, clone(task)]));
  }

  private findTaskForRemoteWorkFromState(ref: RemoteWorkRef): Task | undefined {
    return this.tasksForRemoteWorkFromState([ref]).get(remoteWorkKey(ref));
  }

  /**
   * One pass over the tasks, then, for a pull request no task was opened from,
   * one over the recorded pull requests, newest first: every sync adds one, so
   * each distinct URL is read once.
   */
  private tasksForRemoteWorkFromState(refs: readonly RemoteWorkRef[]): Map<string, Task> {
    const wanted = new Set(refs.map(remoteWorkKey));
    const found = new Map<string, Task>();
    for (const task of this.state.tasks) {
      const key = task.remoteSource ? remoteWorkKey(taskRemoteSourceRef(task.remoteSource)) : undefined;
      if (key && wanted.has(key) && !found.has(key)) found.set(key, task);
    }
    const delivered = new Set(refs.filter((ref) => ref.kind === 'PULL_REQUEST').map(remoteWorkKey).filter((key) => !found.has(key)));
    const read = new Set<string>();
    for (const pullRequest of this.state.pullRequests) {
      if (delivered.size === 0) break;
      if (!pullRequest.url || read.has(pullRequest.url)) continue;
      read.add(pullRequest.url);
      const linked = parseRemoteWorkReference(pullRequest.url);
      if (!linked?.repository || linked.kind !== 'PULL_REQUEST') continue;
      const key = remoteWorkKey({ repository: linked.repository, kind: linked.kind, number: linked.number });
      if (!delivered.delete(key)) continue;
      const task = this.state.tasks.find((candidate) => candidate.id === pullRequest.taskId);
      if (task) found.set(key, task);
    }
    return found;
  }

  /**
   * Opens a pull request as a task with its managed worktree record, or returns
   * the task that already holds it. The caller creates the worktree on disk.
   */
  openPullRequestTask(
    input: CreateTaskStoreInput & { remote: RemoteTaskSourceInput },
    worktree: (task: Task) => OpenRemoteWorktreeInput
  ): Promise<{ task: Task; created: boolean }> {
    return this.serializeMutation(async () => {
      await this.init();
      const existing = this.findTaskForRemoteWorkFromState(taskRemoteSourceRef(input.remote.source));
      if (existing) return { task: clone(existing), created: false };
      return { task: await this.createTaskRecord(input, 'ui', undefined, undefined, worktree), created: true };
    });
  }

  importTask(input: ImportTaskRequest, evidence: ImportedTaskEvidence): Promise<Task> {
    return this.serializeMutation(async () => {
      if (!evidence.snapshot.headSha || !evidence.snapshot.baseSha ||
          evidence.snapshot.branch !== input.branchName ||
          !sameAbsolutePath(evidence.snapshot.worktreePath, input.worktreePath)) {
        throw new Error('Import evidence does not match the selected checkout.');
      }
      const existing = this.findTaskForExistingWorkFromState({
        ...input, gitCommonDir: evidence.snapshot.gitCommonDir
      });
      if (existing) return clone(existing);
      return this.createTaskRecord(input, 'ui', undefined, evidence);
    });
  }

  async createForkedAlternativeTask(input: CreateForkedAlternativeTaskInput): Promise<Task> {
    return this.serializeMutation(() =>
      this.createTaskRecord(input, 'ui', {
        sourceTaskId: input.sourceTaskId,
        sourceRunId: input.sourceRunId
      })
    );
  }

  /**
   * Resolves an acknowledged create before callers touch a possibly-consumed
   * attachment draft. A token reused with different normalized input is a
   * conflict, never permission to return the first task.
   */
  async resolveTaskCreationRetry(input: CreateTaskRequest): Promise<Task | undefined> {
    await this.init();
    return clone(this.resolveTaskCreationRetryFromState(input));
  }

  async deleteTask(taskId: string): Promise<void> {
    return this.serializeMutation(async () => {
      await this.deleteTaskInternal(taskId);
    });
  }

  async deleteTaskAndReleaseManagedRepository(
    taskId: string
  ): Promise<DeleteTaskStorageResult> {
    return this.serializeMutation(() => this.deleteTaskInternal(taskId));
  }

  private async deleteTaskInternal(taskId: string): Promise<DeleteTaskStorageResult> {
    await this.init();

    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }
    if (
      task.kind === 'DESIGN' &&
      this.state.designTurns.some(
        (turn) => turn.designId === taskId && turn.outcome === undefined
      )
    ) {
      throw new UserFacingError('Design has an unsettled turn. Settle or cancel it before deletion.');
    }
    if (task.kind === 'DESIGN') {
      const relatedSourceAction = this.state.designSourceActions.find(
        (action) =>
          (action.designId === task.id ||
            (action.kind === 'DUPLICATE' && action.targetDesignId === task.id)) &&
          !action.failureReason
      );
      if (relatedSourceAction) {
        throw new UserFacingError('Design source recovery must finish before deletion.');
      }
      const copiedDesignToDeleteFirst = this.state.designSourceActions.find(
        (action) =>
          action.kind === 'DUPLICATE' &&
          action.designId === task.id &&
          action.targetDesignId !== task.id
      );
      if (copiedDesignToDeleteFirst) {
        throw new UserFacingError('Delete the unfinished Design copy before deleting its source.');
      }
    }
    const nonterminalPreviewGeneration = this.state.previewGenerations.find(
      (generation) =>
        generation.taskId === taskId && !['STOPPED', 'FAILED'].includes(generation.state)
    );
    if (nonterminalPreviewGeneration) {
      throw new Error(
        `Task has an active or unverified preview generation: ${nonterminalPreviewGeneration.id}. Stop or reconcile it before deletion.`
      );
    }

    const runIds = new Set(
      this.state.runs.filter((run) => run.taskId === taskId).map((run) => run.id)
    );
    const sessionIds = new Set(
      this.state.agentSessions
        .filter((session) => session.taskId === taskId)
        .map((session) => session.id)
    );
    const worktreeIds = new Set(
      this.state.worktrees
        .filter((worktree) => worktree.taskId === taskId)
        .map((worktree) => worktree.id)
    );
    const artifactsToDelete = this.state.artifacts.filter(
      (artifact) =>
        !TASK_RUNTIME_ARTIFACT_KINDS.has(artifact.kind) &&
        (artifact.taskId === taskId ||
          (artifact.runId ? runIds.has(artifact.runId) : false))
    );
    const attachmentsToDelete = this.state.attachments.filter(
      (attachment) => attachment.taskId === taskId
    );
    const artifactIds = new Set(artifactsToDelete.map((artifact) => artifact.id));
    const now = new Date().toISOString();
    const removedManagedRepository = this.state.repositories.find(
      (repository) =>
        repository.id === task.repositoryId &&
        repository.kind === 'DESIGN_MANAGED' &&
        !this.state.tasks.some(
          (candidate) =>
            candidate.id !== task.id && candidate.repositoryId === repository.id
        )
    );
    const previousState = this.state;
    try {
      this.state = {
        ...this.state,
      repositories: removedManagedRepository
        ? this.state.repositories.filter(
            (repository) => repository.id !== removedManagedRepository.id
          )
        : this.state.repositories,
      boards: removedManagedRepository
        ? this.state.boards.map((board) => ({
            ...board,
            repositoryIds: board.repositoryIds.filter(
              (repositoryId) => repositoryId !== removedManagedRepository.id
            ),
            updatedAt: now
          }))
        : this.state.boards,
      tasks: this.state.tasks
        .filter((candidate) => candidate.id !== taskId)
        .map((candidate) => removeTaskLink(candidate, taskId, now)),
      chats: this.state.chats.filter((record) => record.taskId !== taskId),
      chatMessages: this.state.chatMessages.filter((record) => record.taskId !== taskId),
      designTurns: this.state.designTurns.filter((turn) => turn.designId !== taskId),
      designReferences: this.state.designReferences.filter(
        (reference) => reference.designId !== taskId
      ),
      designRevisions: this.state.designRevisions.filter(
        (revision) => revision.designId !== taskId
      ),
      designSourceActions: this.state.designSourceActions.filter(
        (action) =>
          action.designId !== taskId &&
          (action.kind !== 'DUPLICATE' || action.targetDesignId !== taskId)
      ),
      iterations: this.state.iterations.filter((iteration) => iteration.taskId !== taskId),
      worktrees: this.state.worktrees.filter((worktree) => worktree.taskId !== taskId),
      gitSnapshots: this.state.gitSnapshots.filter((snapshot) => snapshot.taskId !== taskId),
      githubRepositories: this.state.githubRepositories.filter(
        (record) => record.taskId !== taskId
      ),
      branchPublications: this.state.branchPublications.filter(
        (record) => record.taskId !== taskId
      ),
      pullRequests: this.state.pullRequests.filter((record) => record.taskId !== taskId),
      ciRollups: this.state.ciRollups.filter((record) => record.taskId !== taskId),
      reviewRollups: this.state.reviewRollups.filter((record) => record.taskId !== taskId),
      mergeSnapshots: this.state.mergeSnapshots.filter((record) => record.taskId !== taskId),
      runs: this.state.runs.filter((run) => run.taskId !== taskId),
      agentSessions: this.state.agentSessions.filter((session) => session.taskId !== taskId),
      agentItems: this.state.agentItems.filter(
        (item) =>
          item.taskId !== taskId &&
          !runIds.has(item.runId) &&
          !sessionIds.has(item.sessionId)
      ),
      agentPlanRevisions: this.state.agentPlanRevisions.filter(
        (plan) =>
          plan.taskId !== taskId &&
          !runIds.has(plan.runId) &&
          !sessionIds.has(plan.sessionId)
      ),
      agentUsageSnapshots: this.state.agentUsageSnapshots.filter(
        (usage) =>
          usage.taskId !== taskId &&
          (usage.runId ? !runIds.has(usage.runId) : true) &&
          !sessionIds.has(usage.sessionId)
      ),
      agentSettingsObservations: this.state.agentSettingsObservations.filter(
        (observation) =>
          observation.taskId !== taskId && !sessionIds.has(observation.sessionId)
      ),
      agentSubagentObservations: this.state.agentSubagentObservations.filter(
        (observation) =>
          observation.taskId !== taskId &&
          !sessionIds.has(observation.sessionId) &&
          !sessionIds.has(observation.parentSessionId)
      ),
      interactionRequests: this.state.interactionRequests.filter(
        (request) =>
          request.taskId !== taskId &&
          !runIds.has(request.runId) &&
          !sessionIds.has(request.sessionId)
      ),
      previewGenerations: this.state.previewGenerations.filter(
        (record) => record.taskId !== taskId
      ),
      events: this.state.events.filter(
        (event) =>
          !eventBelongsToDeletedTask(event, taskId, {
            runIds,
            sessionIds,
            worktreeIds
          })
      ),
        artifacts: this.state.artifacts.filter((artifact) => !artifactIds.has(artifact.id)),
        attachments: this.state.attachments.filter(
          (attachment) => attachment.taskId !== taskId
        )
      };
      await this.persistWithoutDraftsOf(previousState.chats.filter((chat) => chat.taskId === taskId));
    } catch (error) {
      this.state = previousState;
      throw error;
    }
    await this.scheduleBestEffortAfterCommit(async () => {
      await this.attachmentFiles
        .discardTaskFiles(taskId)
        .catch(() => undefined);
    });
    return clone({ removedManagedRepository });
  }

  private async createTaskRecord(
    input: CreateTaskStoreInput,
    source: DomainEvent['source'],
    fork?: { sourceTaskId: string; sourceRunId: string },
    imported?: ImportedTaskEvidence,
    openedWorktree?: (task: Task) => OpenRemoteWorktreeInput
  ): Promise<Task> {
    await this.init();

    if (!fork) {
      const existing = this.resolveTaskCreationRetryFromState(input);
      if (existing) {
        return clone(existing);
      }
    }
    const remote = input.remote;
    if (remote) {
      // Only a new task opened from an item holds it: a pull request with its worktree, an issue without one.
      if (fork || imported || (remote.source.kind === 'PULL_REQUEST') !== Boolean(openedWorktree)) {
        throw new Error('A pull request opens with its worktree; an issue opens without one.');
      }
      // One task per remote item: choosing it again opens the task it already has.
      const existing = this.findTaskForRemoteWorkFromState(taskRemoteSourceRef(remote.source));
      if (existing) return clone(existing);
      // Checked as stored, before anything is written: a value the store could not load fails this action, not startup.
      try {
        validateTaskRemoteSource({ ...remote.source, snapshotArtifactId: randomUUID() });
      } catch {
        throw new Error('This item has a value Task Monki cannot record.');
      }
    }

    const now = new Date().toISOString();
    const sourceTask = fork
      ? this.state.tasks.find((candidate) => candidate.id === fork.sourceTaskId)
      : undefined;
    const sourceRun = fork
      ? this.state.runs.find(
          (candidate) =>
            candidate.id === fork.sourceRunId && candidate.taskId === fork.sourceTaskId
        )
      : undefined;
    if (fork && (!sourceTask || !sourceRun)) {
      throw new Error('Fork source task or run was not found.');
    }
    const creationMetadata = fork ? undefined : taskCreationMetadata(input);
    const runtimeId =
      input.runtimeId ?? input.agentSettings?.runtimeId ?? sourceTask?.runtimeId ?? CODEX_RUNTIME_ID;
    if (input.agentSettings?.runtimeId && input.agentSettings.runtimeId !== runtimeId) {
      throw new Error('Task runtime and execution settings runtime must match.');
    }
    const agentProfile = input.agentProfile ?? sourceTask?.agentProfile;
    if (agentProfile) validateAgentProfile(agentProfile);
    const task: Task = {
      id: randomUUID(),
      kind: input.talk ? 'TALK' : 'NORMAL',
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.botCheckout ? { botCheckout: true } : {}),
      ...(agentProfile ? { agentProfile: clone(agentProfile) } : {}),
      runtimeId,
      title: input.title.trim(),
      ...(input.namedByFirstWords ? { namedByFirstWords: true } : {}),
      prompt: input.prompt.trim(),
      repositoryId: input.repositoryId.trim(),
      creationToken: creationMetadata?.token,
      creationRequestFingerprint: creationMetadata?.fingerprint,
      workflowPhase: imported || openedWorktree ? 'IN_PROGRESS' : 'READY',
      resolution: 'NONE',
      completionPolicy: normalizeCreateTaskCompletionPolicy(input.completionPolicy),
      phaseVersion: 1,
      forkedAlternativeTaskIds: [],
      forkedFromTaskId: fork?.sourceTaskId,
      forkedFromRunId: fork?.sourceRunId,
      agentSettings: { ...input.agentSettings, runtimeId },
      createdAt: now,
      updatedAt: now,
      projection: createInitialProjection(now)
    };

    if (!task.title) {
      throw new UserFacingError('Task title is required.');
    }
    if (!task.prompt && !imported && !remote) {
      throw new UserFacingError('Task prompt is required.');
    }
    const repository = this.state.repositories.find(
      (candidate) => candidate.id === task.repositoryId
    );
    if (!repository) {
      throw new Error('Repository not found.');
    }
    if (!isWorkRepository(repository) || (repository.noProject && task.kind !== 'TALK')) {
      throw new Error('Normal task creation requires a registered repository.');
    }
    if (repository.status !== 'AVAILABLE') {
      throw new UserFacingError('The project is not available.');
    }

    if (fork && input.attachmentDraftId) {
      throw new Error('Forked alternatives inherit source attachments and cannot adopt a draft.');
    }

    const previousState = this.state;
    let preparedDraft: PreparedSqliteAttachmentDraft | undefined;
    let attachmentRecords: TaskAttachmentRecord[] = [];
    try {
      if (fork) {
        attachmentRecords = await this.attachmentFiles.copyTaskAttachments(
          fork.sourceTaskId,
          task.id,
          await this.usableFiles(filesUntil(this.state, sourceTask!, sourceRun!))
        );
      } else if (input.attachmentDraftId) {
        preparedDraft = await this.attachmentFiles.prepareDraftForTask(
          input.attachmentDraftId,
          task.id
        );
        attachmentRecords = preparedDraft.records;
      }

      task.initialAttachmentIds = attachmentRecords.map((file) => file.id);
      this.state = {
        ...this.state,
        tasks: [
          task,
          ...this.state.tasks.map((existing) =>
            fork && existing.id === fork.sourceTaskId
              ? {
                  ...existing,
                  forkedAlternativeTaskIds: uniqueIds([
                    ...existing.forkedAlternativeTaskIds,
                    task.id
                  ]),
                  updatedAt: now
                }
              : existing
          )
        ],
        attachments: [...attachmentRecords, ...this.state.attachments]
      };

      this.state = applyEventToState(
        this.state,
        createDomainEvent({
          type: 'TASK_CREATED',
          taskId: task.id,
          source,
          payload: {
            title: task.title,
            repositoryId: task.repositoryId,
            forkedFromTaskId: task.forkedFromTaskId,
            forkedFromRunId: task.forkedFromRunId,
            attachmentIds: attachmentRecords.map((attachment) => attachment.id)
          }
        })
      );

      // An alternative keeps the issue through its prompt; only the opened task holds the source.
      if (remote) {
        const snapshot = await this.createTextArtifact(task.id, 'remote-source', remote.snapshot);
        this.state = {
          ...this.state,
          tasks: this.state.tasks.map((candidate) => candidate.id === task.id
            ? { ...candidate, remoteSource: { ...remote.source, snapshotArtifactId: snapshot.id } }
            : candidate)
        };
      }

      if (fork) {
        this.state = applyEventToState(
          this.state,
          createDomainEvent({
            type: 'TASK_ALTERNATIVE_CREATED',
            taskId: fork.sourceTaskId,
            runId: fork.sourceRunId,
            source,
            payload: {
              alternativeTaskId: task.id,
              alternativeTitle: task.title
            }
          })
        );
      }

      if (imported) {
        const { snapshot, diffEvidence } = imported;
        const { iteration, worktree } = await this.createIterationAndWorktreeInternal({
          task,
          worktreePath: snapshot.worktreePath,
          branchName: snapshot.branch!,
          baseRef: snapshot.baseRef,
          baseSha: snapshot.baseSha!,
          ownership: 'EXTERNAL',
          headSha: snapshot.headSha
        }, false);
        await this.recordGitSnapshotInternal({
          ...snapshot, taskId: task.id, iterationId: iteration.id, worktreeId: worktree.id
        }, diffEvidence, false);
      }
      if (openedWorktree) {
        const created = this.state.tasks.find((candidate) => candidate.id === task.id)!;
        await this.createIterationAndWorktreeInternal({ task: created, ...openedWorktree(created), ownership: 'MANAGED' }, false);
      }
      await this.persistSnapshot();
    } catch (error) {
      const unpublishedArtifacts = this.state.artifacts.filter((artifact) => artifact.taskId === task.id);
      this.state = previousState;
      await this.cleanupUnpublishedArtifacts(unpublishedArtifacts);
      if (preparedDraft) {
        try {
          await this.attachmentFiles.rollbackDraftForTask(preparedDraft);
        } catch (rollbackError) {
          throw new AttachmentAdoptionAmbiguousError(
            preparedDraft,
            error,
            rollbackError
          );
        }
      } else if (fork && attachmentRecords.length > 0) {
        await this.attachmentFiles
          .discardTaskFiles(task.id)
          .catch(() => undefined);
      }
      throw error;
    }
    if (preparedDraft) {
      await this.attachmentFiles.finalizeDraftForTask(preparedDraft).catch(
        () => undefined
      );
    }
    return clone(this.state.tasks.find((candidate) => candidate.id === task.id)!);
  }

  private requireDesign(designId: string): Task {
    const design = this.state.tasks.find(
      (task) => task.id === designId && task.kind === 'DESIGN'
    );
    if (!design) throw new Error('Design not found.');
    return design;
  }

  private requireDesignRevision(
    designId: string,
    revisionId: string
  ): DesignRevision {
    const revision = this.state.designRevisions.find(
      (candidate) =>
        candidate.id === revisionId && candidate.designId === designId
    );
    if (!revision) throw new Error('Design ready state not found.');
    return revision;
  }

  private latestDesignRevision(designId: string): DesignRevision | undefined {
    return this.state.designRevisions
      .filter((revision) => revision.designId === designId)
      .sort((left, right) => left.ordinal - right.ordinal)
      .at(-1);
  }

  private assertDesignSourceActionCanStart(
    designId: string,
    allowArchived = false
  ): void {
    const design = this.requireDesign(designId);
    if (!allowArchived && design.workflowPhase !== 'READY') {
      throw new UserFacingError('Archived Designs cannot change source.');
    }
    if (
      this.state.designTurns.some(
        (turn) => turn.designId === design.id && turn.outcome === undefined
      ) ||
      this.state.designSourceActions.some(
        (action) => action.designId === design.id && !action.failureReason
      )
    ) {
      throw new UserFacingError('Wait for the current Design work to finish.');
    }
  }

  private requireDesignTurn(designId: string, turnId: string): DesignTurn {
    const turn = this.state.designTurns.find(
      (candidate) => candidate.id === turnId && candidate.designId === designId
    );
    if (!turn) throw new Error('Design turn not found.');
    return turn;
  }

  private attachmentRecordsForDesignTurn(
    turn: DesignTurn
  ): TaskAttachmentRecord[] {
    return turn.referenceIds.map((referenceId) => {
      const reference = this.state.designReferences.find(
        (candidate) =>
          candidate.id === referenceId && candidate.designId === turn.designId
      );
      const attachment = reference
        ? this.state.attachments.find(
            (candidate) =>
              candidate.id === reference.attachmentId &&
              candidate.taskId === turn.designId
          )
        : undefined;
      if (!reference || !attachment) {
        throw new Error('Design turn reference attachment is unavailable.');
      }
      return attachment;
    });
  }

  private async assertInlineDesignTurnRetry(
    existing: DesignTurn,
    input: CreateInlineDesignTurnInput
  ): Promise<void> {
    const artifact = existing.messageArtifactId
      ? this.state.artifacts.find(
          (candidate) => candidate.id === existing.messageArtifactId
        )
      : undefined;
    const storedMessage = artifact
      ? await this.artifactText(artifact)
      : undefined;
    const adoptedReferenceIds = input.attachmentDraftId
      ? existing.referenceIds.filter((referenceId) =>
          this.state.designReferences.some(
            (reference) =>
              reference.id === referenceId &&
              reference.designId === input.designId &&
              reference.sourceDraftId === input.attachmentDraftId
          )
        )
      : [];
    const expectedReferenceIds = [...input.referenceIds, ...adoptedReferenceIds];
    if (
      existing.messageSource !== 'INLINE_MESSAGE' ||
      storedMessage !== input.message ||
      existing.attachmentDraftId !== input.attachmentDraftId ||
      existing.referenceIds.length !== expectedReferenceIds.length ||
      existing.referenceIds.some(
        (referenceId, index) => referenceId !== expectedReferenceIds[index]
      )
    ) {
      throw new Error('This Design message id was already used for different content.');
    }
  }

  private resolveDesignCreationRetryFromState(
    request: CreateDesignRequest
  ): CreateDesignBundleResult | undefined {
    const metadata = designCreationMetadata(request);
    const existing = this.state.tasks.find(
      (task) => task.creationToken === metadata.token
    );
    if (!existing) return undefined;
    if (
      existing.kind !== 'DESIGN' ||
      existing.creationRequestFingerprint !== metadata.fingerprint
    ) {
      throw new TaskCreationRequestError(
        'TASK_CREATION_CONFLICT',
        'This creation retry token was already used for a different request.',
        409
      );
    }
    const repository = this.state.repositories.find(
      (candidate) => candidate.id === existing.repositoryId
    );
    const turn = this.state.designTurns.find(
      (candidate) =>
        candidate.designId === existing.id &&
        candidate.messageSource === 'TASK_PROMPT' &&
        candidate.order === 1
    );
    if (!repository || !turn) {
      throw new Error('Stored Design creation bundle is incomplete.');
    }
    return {
      task: existing,
      repository,
      turn,
      references: this.state.designReferences.filter(
        (reference) => reference.designId === existing.id
      )
    };
  }

  private assertDesignCheckpointOwnership(
    design: Task,
    turn: DesignTurn,
    checkpoint: DesignTurnCheckpoint
  ): void {
    if (checkpoint.boundary === 'QUEUED') return;
    if (checkpoint.boundary === 'RUN_LINKED') {
      const run = turn.runId
        ? this.state.runs.find(
            (candidate) =>
              candidate.id === turn.runId &&
              candidate.taskId === design.id &&
              candidate.mode === 'DESIGN' &&
              candidate.generationKey === turn.id
          )
        : undefined;
      if (!run) throw new Error('Design checkpoint Run ownership is inconsistent.');
      return;
    }
    if (checkpoint.boundary === 'POST_RUN_EVIDENCE_RECORDED') {
      const run = turn.runId
        ? this.state.runs.find((candidate) => candidate.id === turn.runId)
        : undefined;
      const snapshot = this.state.gitSnapshots.find(
        (candidate) =>
          candidate.id === checkpoint.gitSnapshotId &&
          candidate.taskId === design.id &&
          candidate.worktreeId === design.currentWorktreeId &&
          candidate.id === run?.afterGitSnapshotId
      );
      if (!snapshot) {
        throw new Error('Design checkpoint Git evidence ownership is inconsistent.');
      }
      return;
    }
    if (checkpoint.boundary === 'PREVIEW_CANDIDATE_READY') {
      const generation = this.state.previewGenerations.find(
        (candidate) =>
          candidate.id === checkpoint.previewGenerationId &&
          candidate.taskId === design.id &&
          candidate.state === 'READY' &&
          candidate.routingState === 'CANDIDATE' &&
          candidate.source.type === 'EXACT_COMMIT' &&
          candidate.source.repositoryId === design.repositoryId &&
          candidate.source.commitSha === checkpoint.commitSha &&
          candidate.source.designRevisionId === undefined
      );
      if (!generation) {
        throw new Error('Design checkpoint Preview ownership is inconsistent.');
      }
      return;
    }
    const source = checkpoint.source;
    const worktree = this.state.worktrees.find(
      (candidate) =>
        candidate.id === source.worktreeId &&
        candidate.id === design.currentWorktreeId &&
        candidate.taskId === design.id &&
        candidate.repositoryId === design.repositoryId &&
        candidate.branchName === source.branchName
    );
    if (
      source.repositoryId !== design.repositoryId ||
      !worktree ||
      !isGitObjectId(source.expectedParentCommit) ||
      !isGitObjectId(source.treeSha) ||
      ('candidateCommitSha' in source &&
        source.candidateCommitSha !== undefined &&
        !isGitObjectId(source.candidateCommitSha))
    ) {
      throw new Error('Design checkpoint source ownership is inconsistent.');
    }
  }

  private assertPreviewGenerationReferences(generation: PreviewGenerationRecord): void {
    const existing = this.state.previewGenerations.find(
      (candidate) => candidate.id === generation.id
    );
    const task = this.state.tasks.find((candidate) => candidate.id === generation.taskId);
    const source = generation.source;
    const revision = source.designRevisionId
      ? this.state.designRevisions.find((candidate) => candidate.id === source.designRevisionId)
      : undefined;
    const contextMatches = task?.kind === 'DESIGN' && source.repositoryId === task.repositoryId &&
      this.state.worktrees.some(worktree => worktree.id === generation.worktreeId && worktree.taskId === task.id && worktree.iterationId === generation.iterationId && worktree.repositoryId === task.repositoryId) &&
      this.state.iterations.some(iteration => iteration.id === generation.iterationId && iteration.taskId === task.id) &&
      (!source.designRevisionId || revision?.designId === task.id && revision.commitSha === source.commitSha);
    const ownershipChanged = existing && (
      existing.taskId !== generation.taskId || existing.iterationId !== generation.iterationId ||
      existing.worktreeId !== generation.worktreeId ||
      existing.runtimeAttemptId !== undefined && existing.runtimeAttemptId !== generation.runtimeAttemptId ||
      !sameJsonValue(existing.source, generation.source));
    if (!contextMatches || ownershipChanged) {
      throw new Error('Design preview references missing or mismatched task authority.');
    }
  }

  private resolveTaskCreationRetryFromState(
    input: CreateTaskStoreInput
  ): Task | undefined {
    const metadata = taskCreationMetadata(input);
    if (!metadata) {
      return undefined;
    }
    const existing = this.state.tasks.find(
      (candidate) => candidate.creationToken === metadata.token
    );
    if (!existing) {
      return undefined;
    }
    if (
      existing.kind === 'DESIGN' ||
      existing.creationRequestFingerprint !== metadata.fingerprint
    ) {
      throw new TaskCreationRequestError(
        'TASK_CREATION_CONFLICT',
        'This task creation retry token was already used for a different request.',
        409
      );
    }
    return existing;
  }

  /**
   * Publishes the Task-owned link to a session that already exists in the
   * runtime store. Provider session state is never persisted by the Task store.
   */
  async recordAgentSessionCreated(
    session: AgentSessionRecord
  ): Promise<AgentSessionRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const stored = this.state.agentSessions.find(
        (candidate) => candidate.id === session.id
      );
      if (!stored || JSON.stringify(stored) !== JSON.stringify(session)) {
        throw new Error(
          'Agent session must exist in the runtime store before Task ownership is linked.'
        );
      }
      const task = this.state.tasks.find(
        (candidate) => candidate.id === session.taskId
      );
      const iteration = this.state.iterations.find(
        (candidate) => candidate.id === session.iterationId
      );
      const worktree = this.state.worktrees.find(
        (candidate) => candidate.id === session.worktreeId
      );
      if (
        !task ||
        !iteration ||
        iteration.taskId !== task.id ||
        !worktree ||
        worktree.taskId !== task.id ||
        worktree.iterationId !== iteration.id ||
        (!isSideSession(session) && worktree.worktreePath !== session.worktreePath)
      ) {
        throw new Error('Agent session Task ownership is inconsistent.');
      }
      if (!isDetachedSessionRole(session.role) && session.runtimeId !== task.runtimeId) {
        throw new Error('Primary Task work must use the Task runtime.');
      }
      const alreadyPublished = this.state.events.some(
        (event) =>
          event.type === 'AGENT_SESSION_CREATED' &&
          event.agentSessionId === session.id
      );
      if (alreadyPublished) return clone(stored);

      const now = new Date().toISOString();
      const currentRun = task.currentRunId
        ? this.state.runs.find((run) => run.id === task.currentRunId)
        : undefined;
      // A replacement session becomes current with its run. Until then, keep
      // the existing session and run pointers as one consistent pair.
      if (
        session.role === 'PRIMARY' &&
        (!task.currentRunId || currentRun?.sessionId === session.id)
      ) {
        this.state = {
          ...this.state,
          tasks: this.state.tasks.map((candidate) =>
            candidate.id === task.id
              ? {
                  ...candidate,
                  currentAgentSessionId: session.id,
                  updatedAt: now
                }
              : candidate
          )
        };
      }
      await this.appendEventInternal(
        createDomainEvent({
          type: 'AGENT_SESSION_CREATED',
          taskId: task.id,
          iterationId: iteration.id,
          worktreeId: worktree.id,
          agentSessionId: session.id,
          source: 'provider',
          payload: {
            runtimeId: session.runtimeId,
            role: session.role,
            worktreePath: session.worktreePath
          }
        }),
        false
      );
      await this.persistSnapshot();
      return clone(stored);
    });
  }

  /**
   * Publishes Task workflow state for a run that the runtime store has already
   * created. The run and its artifacts remain runtime-owned.
   */
  async recordAgentRunStarted(run: RunRecord): Promise<RunRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const stored = this.state.runs.find((candidate) => candidate.id === run.id);
      if (!stored || JSON.stringify(stored) !== JSON.stringify(run)) {
        throw new Error(
          'Agent run must exist in the runtime store before Task workflow is linked.'
        );
      }
      const task = this.state.tasks.find((candidate) => candidate.id === run.taskId);
      const session = this.state.agentSessions.find(
        (candidate) => candidate.id === run.sessionId
      );
      if (!task || !session) {
        throw new Error('Agent run Task ownership is inconsistent.');
      }
      if (
        session.taskId !== task.id ||
        session.iterationId !== run.iterationId ||
        session.worktreeId !== run.worktreeId ||
        session.runtimeId !== run.runtimeId
      ) {
        throw new Error('Agent run session ownership is inconsistent.');
      }
      if ((task.kind === 'DESIGN') !== (run.mode === 'DESIGN') && !(task.kind === 'DESIGN' && run.mode === 'PREVIEW')) {
        throw new Error('DESIGN runs and Design tasks must use each other exclusively.');
      }
      if (run.mode === 'DESIGN') {
        const turn = run.generationKey
          ? this.state.designTurns.find(
              (candidate) =>
                candidate.id === run.generationKey &&
                candidate.designId === task.id &&
                candidate.outcome === undefined
            )
          : undefined;
        if (!turn) {
          throw new Error('DESIGN run requires an unsettled DesignTurn generation key.');
        }
      }
      const alreadyPublished = this.state.events.some(
        (event) => event.type === 'AGENT_RUN_STARTED' && event.runId === run.id
      );
      if (alreadyPublished) return clone(stored);

      // A review is a gate of the Review phase: work that existed before the task, an imported
      // checkout or an opened pull request, moves there when its review starts before any turn.
      const reviewedWorktree = this.state.worktrees.find((worktree) => worktree.id === task.currentWorktreeId && worktree.id === run.worktreeId);
      if (run.mode === 'REVIEW' && task.workflowPhase === 'IN_PROGRESS' && !task.currentRunId &&
          reviewedWorktree && startsFromExistingWork(task, reviewedWorktree)) {
        await this.transitionTaskInternal(task.id, 'REVIEW', 'Agent review requested for existing work.', false);
      }
      const bindsCurrentTask = !isDetachedRunMode(run.mode);
      // A message alone does not move finished work (`TURN_FILES_CHANGED` does); a request from its review does.
      const reviewRequest = this.state.chatMessages.some((message) => message.runId === run.id && message.reviewRequest);
      const advancesWorkflow = bindsCurrentTask && run.mode !== 'DESIGN' &&
        (reviewRequest || !['REVIEW', 'IN_REVIEW', 'DONE'].includes(task.workflowPhase));
      const now = new Date().toISOString();
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((candidate) =>
          candidate.id === task.id
            ? {
                ...candidate,
                workflowPhase: advancesWorkflow
                  ? 'IN_PROGRESS'
                  : candidate.workflowPhase,
                currentRunId: bindsCurrentTask ? run.id : candidate.currentRunId,
                currentAgentSessionId: bindsCurrentTask
                  ? run.sessionId
                  : candidate.currentAgentSessionId,
                currentIterationId: bindsCurrentTask
                  ? run.iterationId
                  : candidate.currentIterationId,
                currentWorktreeId: bindsCurrentTask
                  ? run.worktreeId
                  : candidate.currentWorktreeId,
                phaseVersion: advancesWorkflow
                  ? candidate.phaseVersion + 1
                  : candidate.phaseVersion,
                updatedAt: now
              }
            : candidate
        )
      };
      if (advancesWorkflow) {
        await this.appendEventInternal(
          createDomainEvent({
            type: 'TRANSITION_REQUESTED',
            taskId: task.id,
            iterationId: run.iterationId,
            runId: run.id,
            worktreeId: run.worktreeId,
            agentSessionId: run.sessionId,
            serverInstanceId: run.serverInstanceId,
            source: 'ui',
            payload: { fromPhase: task.workflowPhase, toPhase: 'IN_PROGRESS' }
          }),
          false
        );
      }
      const reviewedSnapshot = run.beforeGitSnapshotId
        ? this.state.gitSnapshots.find(
            (snapshot) => snapshot.id === run.beforeGitSnapshotId
          )
        : undefined;
      await this.appendEventInternal(
        createDomainEvent({
          type: 'AGENT_RUN_STARTED',
          taskId: task.id,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: {
            mode: run.mode,
            ...(reviewRequest ? { reviewRequest: true } : {}),
            generationKey: run.generationKey,
            requestedSettings: run.requestedSettings,
            beforeGitSnapshotId: run.beforeGitSnapshotId,
            reviewedHeadSha: reviewedSnapshot?.headSha,
            reviewedDirtyFingerprint: reviewedSnapshot?.dirtyFingerprint
          }
        }),
        false
      );
      await this.persistSnapshot();
      return clone(stored);
    });
  }

  /** Records a decision on the current review's findings. */
  async recordReviewFindingDecision(
    taskId: string,
    decide: (task: Task) => ReviewFindingDecision
  ): Promise<ReviewFindingDecision> {
    return this.recordReviewDecision(taskId, {
      type: 'AGENT_REVIEW_FINDING_DECIDED',
      recorded: (review) => review.findingDecisions,
      limit: REVIEW_FINDING_DECISION_LIMIT,
      decide: (task) => decide(clone(task))
    });
  }

  /** Records the person's decision on the agent's answer to a request item, against the task's messages and runs. */
  async recordReviewRequestItemDecision(
    taskId: string,
    decide: (task: Task, messages: readonly ChatMessage[], runs: readonly RunRecord[]) => ReviewRequestItemDecision
  ): Promise<ReviewRequestItemDecision> {
    return this.recordReviewDecision(taskId, {
      type: 'REVIEW_REQUEST_ITEM_DECIDED',
      recorded: (review) => review.requestItemDecisions,
      limit: REVIEW_REQUEST_ITEM_DECISION_LIMIT,
      decide: (task) => decide(
        clone(task),
        clone(this.state.chatMessages.filter((message) => message.taskId === task.id)),
        clone(this.state.runs.filter((run) => run.taskId === task.id))
      )
    });
  }

  /**
   * Records a decision of the person's on the current review. `decide` runs
   * inside the serialized mutation against the task as it is now, so its checks
   * and the recorded event cannot interleave with a new request or a new review.
   * It throws to refuse, as a review past its decision limit does.
   */
  private recordReviewDecision<T>(taskId: string, input: {
    type: 'AGENT_REVIEW_FINDING_DECIDED' | 'REVIEW_REQUEST_ITEM_DECIDED';
    recorded(review: NonNullable<Task['projection']['agentReview']>): readonly unknown[] | undefined;
    limit: number;
    decide(task: Task): T;
  }): Promise<T> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const task = this.state.tasks.find((candidate) => candidate.id === taskId);
      if (!task || task.kind !== 'NORMAL') throw new Error('Task not found.');
      const decision = input.decide(task);
      const review = task.projection.agentReview;
      const reviewRun = this.state.runs.find((run) => run.id === review?.runId && run.taskId === task.id && run.mode === 'REVIEW');
      if (!review || !reviewRun) throw new UserFacingError('This review is no longer current.');
      if ((input.recorded(review) ?? []).length >= input.limit) {
        throw new UserFacingError('This review has reached its decision limit. Run the review again.');
      }
      await this.appendEventInternal(
        createDomainEvent({
          type: input.type,
          taskId: task.id,
          iterationId: reviewRun.iterationId,
          worktreeId: reviewRun.worktreeId,
          source: 'ui',
          payload: { decision }
        }),
        false
      );
      await this.persistSnapshot();
      return clone(decision);
    });
  }

  async createIterationAndWorktree(input: {
    task: Task;
    branchName: string;
    worktreePath: string;
    baseRef?: string;
    baseSha: string;
    ownership?: WorktreeRecord['ownership'];
    headSha?: string;
  }): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    return this.serializeMutation(() =>
      this.createIterationAndWorktreeInternal(input)
    );
  }

  private async createIterationAndWorktreeInternal(input: {
    task: Task;
    branchName: string;
    worktreePath: string;
    baseRef?: string;
    baseSha: string;
    ownership?: WorktreeRecord['ownership'];
    headSha?: string;
  }, persist = true): Promise<{ iteration: TaskIteration; worktree: WorktreeRecord }> {
    await this.init();

    const now = new Date().toISOString();
    const iteration: TaskIteration = {
      id: randomUUID(),
      taskId: input.task.id,
      actionRequestId: randomUUID(),
      generationKey: randomUUID(),
      status: 'ACTIVE',
      branchName: input.branchName,
      baseRef: input.baseRef,
      baseSha: input.baseSha,
      createdAt: now,
      updatedAt: now
    };
    const worktree: WorktreeRecord = {
      id: randomUUID(),
      taskId: input.task.id,
      iterationId: iteration.id,
      repositoryId: input.task.repositoryId,
      ownership: input.ownership ?? 'MANAGED',
      worktreePath: input.worktreePath,
      branchName: input.branchName,
      baseRef: input.baseRef,
      baseSha: input.baseSha,
      headSha: input.headSha,
      status: input.ownership === 'EXTERNAL' ? 'PRESENT' : 'CREATING',
      createdAt: now,
      updatedAt: now
    };
    const storedIteration = { ...iteration, worktreeId: worktree.id };

    this.state = {
      ...this.state,
      iterations: [storedIteration, ...this.state.iterations],
      worktrees: [worktree, ...this.state.worktrees],
      tasks: this.state.tasks.map((existing) =>
        existing.id === input.task.id
          ? {
              ...existing,
              currentIterationId: storedIteration.id,
              currentWorktreeId: worktree.id,
              updatedAt: now
            }
          : existing
      )
    };

    if (worktree.ownership === 'EXTERNAL') {
      await this.appendEventInternal(createDomainEvent({
        type: 'WORKTREE_ATTACHED', taskId: input.task.id,
        iterationId: storedIteration.id, worktreeId: worktree.id, source: 'ui',
        payload: { branchName: worktree.branchName, worktreePath: worktree.worktreePath }
      }), false);
    } else {
      await this.appendEvent(
        createDomainEvent({
          type: 'TASK_ITERATION_CREATED',
          taskId: input.task.id,
          iterationId: storedIteration.id,
          worktreeId: worktree.id,
          source: 'ui',
          payload: {
            branchName: input.branchName,
            worktreePath: input.worktreePath,
            baseSha: input.baseSha
          }
        }),
        false
      );

      await this.appendEvent(
        createDomainEvent({
          type: 'WORKTREE_CREATE_REQUESTED',
          taskId: input.task.id,
          iterationId: storedIteration.id,
          worktreeId: worktree.id,
          source: 'git',
          payload: {
            branchName: input.branchName,
            worktreePath: input.worktreePath,
            baseSha: input.baseSha
          }
        }),
        false
      );
    }
    if (persist) await this.persistSnapshot();
    return { iteration: clone(storedIteration), worktree: clone(worktree) };
  }

  /** `removedBy`: the person had the folder removed, which its history says apart from a folder that got lost. */
  async updateWorktree(
    worktree: WorktreeRecord,
    eventType: 'WORKTREE_CREATED' | 'WORKTREE_VERIFIED' | 'WORKTREE_FAILED',
    removedBy?: 'PERSON'
  ): Promise<WorktreeRecord> {
    return this.serializeMutation(() =>
      this.updateWorktreeInternal(worktree, eventType, true, removedBy)
    );
  }

  private async updateWorktreeInternal(
    worktree: WorktreeRecord,
    eventType: 'WORKTREE_CREATED' | 'WORKTREE_VERIFIED' | 'WORKTREE_FAILED',
    persist = true,
    removedBy?: 'PERSON'
  ): Promise<WorktreeRecord> {
    await this.init();
    const now = new Date().toISOString();
    // Its setup is written by itself alone, also while another look at the worktree is under way.
    const { setup: _seen, ...seen } = worktree;
    const setup = this.state.worktrees.find((candidate) => candidate.id === worktree.id)?.setup;
    const stored: WorktreeRecord = {
      ...seen,
      ...(setup ? { setup } : {}),
      updatedAt: now,
      lastVerifiedAt: eventType === 'WORKTREE_FAILED' ? worktree.lastVerifiedAt : now
    };

    this.state = {
      ...this.state,
      worktrees: this.state.worktrees.map((candidate) =>
        candidate.id === stored.id ? stored : candidate
      )
    };

    await this.appendEvent(
      createDomainEvent({
        type: eventType,
        taskId: stored.taskId,
        iterationId: stored.iterationId,
        worktreeId: stored.id,
        source: 'git',
        payload: {
          status: stored.status,
          branchName: stored.branchName,
          worktreePath: stored.worktreePath,
          headSha: stored.headSha,
          error: stored.error,
          ...(stored.damaged ? { damaged: true } : {}),
          ...(removedBy ? { removedBy } : {})
        }
      }),
      false
    );
    if (persist) await this.persistSnapshot();
    return clone(stored);
  }

  /** How a worktree's setup stands; undefined where its repository has none. Its history says its start and its end. */
  async updateWorktreeSetup(worktreeId: string, setup: WorktreeSetup | undefined): Promise<WorktreeRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      const found = this.state.worktrees.find((candidate) => candidate.id === worktreeId);
      if (!found) throw new Error('Worktree not found.');
      const { setup: before, ...rest } = found;
      const stored: WorktreeRecord = { ...rest, ...(setup ? { setup } : {}) };
      this.state = { ...this.state, worktrees: this.state.worktrees.map((candidate) => (candidate.id === worktreeId ? stored : candidate)) };
      const { status } = setup ?? {};
      if (status && status !== 'WAITING' && status !== before?.status) {
        await this.appendEvent(createDomainEvent({
          type: status === 'RUNNING' ? 'WORKTREE_SETUP_STARTED' : 'WORKTREE_SETUP_ENDED',
          taskId: stored.taskId, iterationId: stored.iterationId, worktreeId, source: status === 'SKIPPED' ? 'ui' : 'git',
          payload: { status, ...(setup!.exitCode !== undefined ? { exitCode: setup!.exitCode } : {}), ...(setup!.reason ? { reason: setup!.reason } : {}) }
        }), false);
      }
      await this.persistSnapshot();
      return clone(stored);
    });
  }

  saveWorktreeSetup(repositoryId: string, worktreeSetup: LocalWorktreeSetup): Promise<Repository> {
    return this.changeRepository(repositoryId, () => ({ worktreeSetup }));
  }

  /** Keeps what the person approved to run as a preview of this project (`previewKey`). */
  rememberApprovedPreview(repositoryId: string, key: string): Promise<Repository> {
    return this.changeRepository(repositoryId, ({ approvedPreviews = [] }) => ({
      approvedPreviews: [...approvedPreviews.filter((known) => known !== key), key].slice(-APPROVED_PREVIEWS)
    }));
  }

  private changeRepository(repositoryId: string, change: (repository: Repository) => Partial<Repository>): Promise<Repository> {
    return this.serializeMutation(async () => {
      const existing = this.state.repositories.find((repository) => repository.id === repositoryId);
      if (!existing) throw new Error('Repository not found.');
      const repository: Repository = { ...existing, ...change(existing), updatedAt: new Date().toISOString() };
      this.state = { ...this.state, repositories: this.state.repositories.map((candidate) => (candidate.id === repositoryId ? repository : candidate)) };
      await this.persistSnapshot();
      return clone(repository);
    });
  }

  /**
   * The diff base of a task's managed worktree after its branch moved on: the
   * merge base the platform diffs a pull request against, or a base commit
   * Task Monki merged in. The iteration's copy of the base moves with it, and
   * both stay ancestors of the head.
   */
  async updateWorktreeBase(
    worktreeId: string,
    base: { baseRef: string; baseSha: string; headSha?: string }
  ): Promise<WorktreeRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      const worktree = this.state.worktrees.find((candidate) => candidate.id === worktreeId);
      const task = worktree ? this.state.tasks.find((candidate) => candidate.id === worktree.taskId) : undefined;
      if (!worktree || task?.kind !== 'NORMAL' || worktree.ownership !== 'MANAGED' ||
          task.currentWorktreeId !== worktree.id || !isGitObjectId(base.baseSha) || (base.headSha !== undefined && !isGitObjectId(base.headSha))) {
        throw new Error('Only the current managed worktree of a task can change its base.');
      }
      const now = new Date().toISOString();
      this.state = {
        ...this.state,
        iterations: this.state.iterations.map((iteration) => iteration.id === worktree.iterationId
          ? { ...iteration, baseRef: base.baseRef, baseSha: base.baseSha, updatedAt: now }
          : iteration)
      };
      return this.updateWorktreeInternal({
        ...worktree,
        baseRef: base.baseRef,
        baseSha: base.baseSha,
        ...(base.headSha ? { headSha: base.headSha } : {})
      }, 'WORKTREE_VERIFIED');
    });
  }

  async updateExistingWorktree(
    worktree: WorktreeRecord,
    evidence: ImportedTaskEvidence
  ): Promise<WorktreeRecord> {
    return this.serializeMutation(async () => {
      await this.init();
      const current = this.state.worktrees.find((candidate) => candidate.id === worktree.id);
      const previous = this.state.gitSnapshots.find((candidate) => candidate.worktreeId === worktree.id);
      if (!current || current.ownership !== 'EXTERNAL' || worktree.ownership !== 'EXTERNAL' ||
          current.taskId !== worktree.taskId || current.iterationId !== worktree.iterationId ||
          current.repositoryId !== worktree.repositoryId || current.branchName !== worktree.branchName ||
          !previous?.gitCommonDir || previous.gitCommonDir !== evidence.snapshot.gitCommonDir ||
          evidence.snapshot.branch !== worktree.branchName || evidence.snapshot.worktreePath !== worktree.worktreePath ||
          evidence.snapshot.baseSha !== worktree.baseSha || evidence.snapshot.baseRef !== worktree.baseRef ||
          evidence.snapshot.headSha !== worktree.headSha) {
        throw new Error('External checkout identity or comparison is inconsistent.');
      }
      const duplicate = this.findTaskForExistingWorkFromState({
        repositoryId: worktree.repositoryId, worktreePath: worktree.worktreePath,
        branchName: worktree.branchName, gitCommonDir: previous.gitCommonDir
      });
      if (duplicate && duplicate.id !== worktree.taskId) {
        throw new UserFacingError('This checkout is already attached to another task.');
      }
      const previousState = this.state;
      try {
        const stored = await this.updateWorktreeInternal(worktree, 'WORKTREE_VERIFIED', false);
        this.state = {
          ...this.state,
          iterations: this.state.iterations.map((iteration) => iteration.id === worktree.iterationId
            ? { ...iteration, baseRef: worktree.baseRef, baseSha: worktree.baseSha }
            : iteration)
        };
        await this.recordGitSnapshotInternal({
          ...evidence.snapshot, taskId: worktree.taskId,
          iterationId: worktree.iterationId, worktreeId: worktree.id
        }, evidence.diffEvidence, false);
        await this.persistSnapshot();
        return stored;
      } catch (error) {
        const unpublished = this.state.artifacts.filter((artifact) =>
          !previousState.artifacts.some((previousArtifact) => previousArtifact.id === artifact.id));
        this.state = previousState;
        await this.cleanupUnpublishedArtifacts(unpublished);
        throw error;
      }
    });
  }

  async recordGitSnapshot(snapshot: Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId'>, diffEvidence: string): Promise<GitSnapshotRecord> {
    return this.serializeMutation(() =>
      this.recordGitSnapshotInternal(snapshot, diffEvidence)
    );
  }

  private async recordGitSnapshotInternal(
    snapshot: Omit<GitSnapshotRecord, 'id' | 'capturedAt' | 'diffArtifactId'>,
    diffEvidence: string,
    persist = true
  ): Promise<GitSnapshotRecord> {
    await this.init();

    const previous = this.state.gitSnapshots.find((candidate) => candidate.worktreeId === snapshot.worktreeId);
    const comparisonChanged = Boolean(previous &&
      (previous.baseSha !== snapshot.baseSha || previous.baseRef !== snapshot.baseRef));
    const diffArtifact = await this.createTextArtifact(snapshot.taskId, 'diff', diffEvidence);
    const stored: GitSnapshotRecord = {
      id: randomUUID(),
      ...snapshot,
      capturedAt: new Date().toISOString(),
      diffArtifactId: diffArtifact.id
    };

    this.state = {
      ...this.state,
      gitSnapshots: [stored, ...this.state.gitSnapshots]
    };

    await this.appendEvent(
      createDomainEvent({
        type: 'DIFF_ARTIFACT_CREATED',
        taskId: stored.taskId,
        iterationId: stored.iterationId,
        worktreeId: stored.worktreeId,
        source: 'storage',
        payload: { artifactId: diffArtifact.id, byteCount: diffArtifact.byteCount }
      }),
      false
    );

    await this.appendEvent(
      createDomainEvent({
        type: 'GIT_SNAPSHOT_CAPTURED',
        taskId: stored.taskId,
        iterationId: stored.iterationId,
        worktreeId: stored.worktreeId,
        source: 'git',
        payload: { ...stored, comparisonChanged }
      }),
      false
    );

    try {
      if (persist) await this.persistSnapshot();
    } catch (error) {
      await this.cleanupUnpublishedArtifacts([diffArtifact]);
      throw error;
    }
    return clone(stored);
  }

  async transitionTask(taskId: string, toPhase: Task['workflowPhase'], reason: string): Promise<Task> {
    return this.serializeMutation(() =>
      this.transitionTaskInternal(taskId, toPhase, reason)
    );
  }

  private async transitionTaskInternal(
    taskId: string,
    toPhase: Task['workflowPhase'],
    reason: string,
    persist = true
  ): Promise<Task> {
    await this.init();

    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }

    const now = new Date().toISOString();
    this.state = {
      ...this.state,
      tasks: this.state.tasks.map((candidate) =>
        candidate.id === taskId
          ? {
              ...candidate,
              workflowPhase: toPhase,
              resolution: toPhase === 'DONE' ? 'COMPLETED' : candidate.resolution,
              phaseVersion: candidate.phaseVersion + 1,
              updatedAt: now
            }
          : candidate
      )
    };

    await this.appendEvent(
      createDomainEvent({
        type: 'TRANSITION_COMPLETED',
        taskId,
        iterationId: task.currentIterationId,
        worktreeId: task.currentWorktreeId,
        source: 'ui',
        payload: { fromPhase: task.workflowPhase, toPhase, reason }
      }),
      false
    );
    if (persist) await this.persistSnapshot();

    const updated = this.state.tasks.find((candidate) => candidate.id === taskId);
    if (!updated) {
      throw new Error(`Task not found after transition: ${taskId}`);
    }
    return clone(updated);
  }

  async recordBlockedTransition(task: Task, toPhase: Task['workflowPhase'], reason: string): Promise<void> {
    await this.appendEvent(
      createDomainEvent({
        type: 'TRANSITION_BLOCKED',
        taskId: task.id,
        iterationId: task.currentIterationId,
        worktreeId: task.currentWorktreeId,
        source: 'projection',
        payload: { fromPhase: task.workflowPhase, toPhase, reason }
      })
    );
  }

  async recordGitHubPreflight(
    record: Omit<GitHubRepositoryRecord, 'id' | 'checkedAt'>
  ): Promise<GitHubRepositoryRecord> {
    return this.serializeMutation(() => this.recordGitHubPreflightInternal(record));
  }

  private async recordGitHubPreflightInternal(
    record: Omit<GitHubRepositoryRecord, 'id' | 'checkedAt'>
  ): Promise<GitHubRepositoryRecord> {
    await this.init();
    const stored: GitHubRepositoryRecord = {
      id: randomUUID(),
      ...record,
      checkedAt: new Date().toISOString()
    };
    this.state = {
      ...this.state,
      githubRepositories: [stored, ...this.state.githubRepositories]
    };
    await this.appendEvent(
      createDomainEvent({
        type: 'GITHUB_PREFLIGHT_COMPLETED',
        taskId: stored.taskId,
        iterationId: stored.iterationId,
        worktreeId: stored.worktreeId,
        source: 'github',
        payload: stored
      }),
      false
    );
    await this.persistSnapshot();
    return clone(stored);
  }

  async recordBranchPublishRequested(
    task: Task,
    worktree: WorktreeRecord,
    remoteName: string,
    headSha: string,
    remoteUrl?: string,
    /** An opened pull request's branch, when the push goes there instead of the task branch. */
    remoteBranch?: string,
    /** That branch's head as last observed, which the push is leased on. */
    previousRemoteSha?: string
  ): Promise<BranchPublicationRecord> {
    const branchName = remoteBranch ?? worktree.branchName;
    return this.recordBranchPublication({
      taskId: task.id,
      iterationId: worktree.iterationId,
      worktreeId: worktree.id,
      remoteName,
      ...(remoteUrl ? { remoteUrl } : {}),
      branchName,
      remoteRef: `${remoteName}/${branchName}`,
      headSha,
      ...(previousRemoteSha ? { previousRemoteSha } : {}),
      status: 'PUSHING'
    });
  }

  async recordBranchPublication(
    record: Omit<BranchPublicationRecord, 'id' | 'requestedAt' | 'updatedAt'>
  ): Promise<BranchPublicationRecord> {
    return this.serializeMutation(() => this.recordBranchPublicationInternal(record));
  }

  private async recordBranchPublicationInternal(
    record: Omit<BranchPublicationRecord, 'id' | 'requestedAt' | 'updatedAt'>
  ): Promise<BranchPublicationRecord> {
    await this.init();
    const now = new Date().toISOString();
    const stored: BranchPublicationRecord = {
      id: randomUUID(),
      ...record,
      requestedAt: now,
      updatedAt: now
    };
    this.state = {
      ...this.state,
      branchPublications: [stored, ...this.state.branchPublications]
    };
    const eventType = branchPublicationEventType(stored.status);
    await this.appendEvent(
      createDomainEvent({
        type: eventType,
        taskId: stored.taskId,
        iterationId: stored.iterationId,
        worktreeId: stored.worktreeId,
        source: 'github',
        payload: stored
      }),
      false
    );
    await this.persistSnapshot();
    return clone(stored);
  }

  async recordPullRequestCreateRequested(task: Task, worktree: WorktreeRecord): Promise<void> {
    await this.appendEvent(
      createDomainEvent({
        type: 'PR_CREATE_REQUESTED',
        taskId: task.id,
        iterationId: worktree.iterationId,
        worktreeId: worktree.id,
        source: 'github',
        payload: { branchName: worktree.branchName }
      })
    );
  }

  async recordPullRequestBodyArtifact(task: Task, content: string): Promise<ArtifactRecord> {
    return this.serializeMutation(() =>
      this.recordPullRequestBodyArtifactInternal(task, content)
    );
  }

  private async recordPullRequestBodyArtifactInternal(
    task: Task,
    content: string
  ): Promise<ArtifactRecord> {
    const artifact = await this.createTextArtifact(task.id, 'pr-body', content);
    await this.appendEvent(
      createDomainEvent({
        type: 'PR_BODY_ARTIFACT_CREATED',
        taskId: task.id,
        iterationId: task.currentIterationId,
        worktreeId: task.currentWorktreeId,
        source: 'storage',
        payload: { artifactId: artifact.id, byteCount: artifact.byteCount }
      }),
      false
    );
    try {
      await this.persistSnapshot();
    } catch (error) {
      await this.cleanupUnpublishedArtifacts([artifact]);
      throw error;
    }
    return clone(artifact);
  }

  async recordPullRequestSync(input: PrSyncInput): Promise<PullRequestSnapshotRecord> {
    return this.serializeMutation(() => this.recordPullRequestSyncInternal(input));
  }

  /**
   * A reading taken while `after` was the task's newest one (its id), recorded only while it still
   * is: a reading another step recorded meanwhile is newer, and this one is dropped (undefined).
   */
  async recordPullRequestReading(input: PrSyncInput, after: string): Promise<PullRequestSnapshotRecord | undefined> {
    return this.serializeMutation(async () => {
      if ((await this.getLatestPullRequest(input.pullRequest.taskId))?.id !== after) return undefined;
      return this.recordPullRequestSyncInternal(input);
    });
  }

  private async recordPullRequestSyncInternal(
    input: PrSyncInput
  ): Promise<PullRequestSnapshotRecord> {
    await this.init();
    const observedAt = new Date().toISOString();
    const pullRequest: PullRequestSnapshotRecord = {
      id: randomUUID(),
      ...input.pullRequest,
      observedAt
    };
    const ci: CiRollupRecord = {
      id: randomUUID(),
      ...input.ci,
      observedAt
    };
    const feedback = await this.pullRequestFeedbackSummary(pullRequest, input.feedback);
    const reviews: ReviewRollupRecord = {
      id: randomUUID(),
      ...input.reviews,
      ...(feedback.summary ? { feedback: feedback.summary } : {}),
      observedAt
    };
    const merge: MergeSnapshotRecord = {
      id: randomUUID(),
      ...input.merge,
      observedAt
    };
    try {
      validatePullRequestObservation({ pullRequest, ci, reviews, merge });
    } catch {
      if (feedback.artifact) await this.cleanupUnpublishedArtifacts([feedback.artifact]);
      throw new Error('The platform reported a pull request value Task Monki cannot record.');
    }

    this.state = {
      ...this.state,
      tasks: this.state.tasks.map((task) => {
        if (task.id !== pullRequest.taskId) {
          return task;
        }
        const completionPolicy = completionPolicyAfterPullRequestSync(task, pullRequest.status);
        return completionPolicy === task.completionPolicy
          ? task
          : {
              ...task,
              completionPolicy,
              updatedAt: observedAt,
              phaseVersion: task.phaseVersion + 1
            };
      }),
      pullRequests: [pullRequest, ...this.state.pullRequests],
      ciRollups: [ci, ...this.state.ciRollups],
      reviewRollups: [reviews, ...this.state.reviewRollups],
      mergeSnapshots: [merge, ...this.state.mergeSnapshots]
    };

    await this.appendEvent(
      createDomainEvent({
        type: 'PR_SNAPSHOT_CAPTURED',
        taskId: pullRequest.taskId,
        iterationId: pullRequest.iterationId,
        worktreeId: pullRequest.worktreeId,
        source: 'github',
        payload: pullRequest
      }),
      false
    );
    await this.appendEvent(
      createDomainEvent({
        type: 'CI_ROLLUP_CAPTURED',
        taskId: ci.taskId,
        iterationId: ci.iterationId,
        worktreeId: ci.worktreeId,
        source: 'github',
        payload: ci
      }),
      false
    );
    await this.appendEvent(
      createDomainEvent({
        type: 'REVIEW_ROLLUP_CAPTURED',
        taskId: reviews.taskId,
        iterationId: reviews.iterationId,
        worktreeId: reviews.worktreeId,
        source: 'github',
        payload: reviews
      }),
      false
    );
    const taskBeforeMerge = this.state.tasks.find((task) => task.id === merge.taskId);
    const shouldComplete = taskBeforeMerge
      ? shouldCompleteFromPullRequestSync(taskBeforeMerge, pullRequest, ci, merge, latestGitSnapshot(this.state, taskBeforeMerge))
      : false;
    await this.appendEvent(
      createDomainEvent({
        type: 'MERGE_SNAPSHOT_CAPTURED',
        taskId: merge.taskId,
        iterationId: merge.iterationId,
        worktreeId: merge.worktreeId,
        source: 'github',
        payload: merge
      }),
      false
    );

    if (shouldComplete) {
      const now = new Date().toISOString();
      this.state = {
        ...this.state,
        tasks: this.state.tasks.map((task) =>
          task.id === merge.taskId
            ? {
                ...task,
                workflowPhase: 'DONE',
                resolution: 'COMPLETED',
                updatedAt: now,
                phaseVersion: task.phaseVersion + 1
              }
            : task
        )
      };
    }

    try {
      await this.persistSnapshot();
    } catch (error) {
      if (feedback.artifact) await this.cleanupUnpublishedArtifacts([feedback.artifact]);
      throw error;
    }
    return clone(pullRequest);
  }

  /**
   * What a review observation keeps of its feedback. Unchanged feedback keeps
   * the artifact it has; feedback that could not be read, or does not fit,
   * keeps the last reading of the same pull request.
   */
  private async pullRequestFeedbackSummary(
    pullRequest: PullRequestSnapshotRecord,
    feedback: PullRequestFeedback | undefined
  ): Promise<{ summary?: PullRequestFeedbackSummary; artifact?: ArtifactRecord }> {
    const previous = latestPullRequestFeedback(this.state, pullRequest.taskId, pullRequest.number);
    if (!feedback || feedback.number !== pullRequest.number) return { summary: previous };
    const digest = createHash('sha256').update(JSON.stringify({ ...feedback, capturedAt: undefined })).digest('hex');
    // Unchanged feedback keeps its artifact and summary, and is not written out again.
    if (previous?.digest === digest) return { summary: previous };
    const content = JSON.stringify(feedback);
    if (Buffer.byteLength(content, 'utf8') > PULL_REQUEST_FEEDBACK_LIMITS.bytes) return { summary: previous };
    const candidate: PullRequestFeedbackSummary = {
      artifactId: randomUUID(),
      digest,
      unresolvedCount: unresolvedDiscussionCount(feedback.discussions),
      discussionCount: feedback.discussions.length,
      reviewers: feedback.reviewers,
      ...feedbackTurnFacts(feedback)
    };
    try {
      validatePullRequestFeedbackSummary(candidate);
    } catch {
      return { summary: previous };
    }
    const artifact = await this.createTextArtifact(pullRequest.taskId, 'pull-request-feedback', content);
    return { artifact, summary: { ...candidate, artifactId: artifact.id } };
  }

  async appendEvent(event: DomainEvent, persist = true): Promise<void> {
    if (!persist && !this.mutationContext.getStore()) {
      throw new Error('Non-publishing store events are internal to a serialized mutation.');
    }
    return this.serializeMutation(() => this.appendEventInternal(event, persist));
  }

  /**
   * Persists the Task projection of a normalized provider event after the
   * runtime store has accepted the same idempotent operation.
   */
  async recordAgentRuntimeEvent(
    event: DomainEvent,
    operationId: string
  ): Promise<void> {
    if (!operationId.trim()) {
      throw new Error('Agent runtime event operation id is required.');
    }
    return this.serializeMutation(async () => {
      await this.init();
      if (
        this.state.events.some(
          (candidate) =>
            candidate.payload &&
            (candidate.payload as { runtimeOperationId?: unknown })
              .runtimeOperationId === operationId
        )
      ) {
        return;
      }
      await this.refreshAgentRuntimeProjectionInternal();
      await this.appendEventInternal(
        {
          ...event,
          payload: {
            ...(event.payload ?? {}),
            runtimeOperationId: operationId
          }
        },
        true
      );
    });
  }

  private async appendEventInternal(event: DomainEvent, persist: boolean): Promise<void> {
    await this.init();
    this.state = applyEventToState(this.state, event);
    if (persist) {
      await this.persistSnapshot();
    }
  }

  async appendArtifact(artifactId: string, chunk: string): Promise<void> {
    return this.serializeMutation(() => this.appendArtifactInternal(artifactId, chunk));
  }

  private async appendArtifactInternal(artifactId: string, chunk: string): Promise<void> {
    await this.init();

    const artifact = this.state.artifacts.find((candidate) => candidate.id === artifactId);
    if (!artifact) {
      throw new Error(`Artifact not found: ${artifactId}`);
    }
    if (TASK_RUNTIME_ARTIFACT_KINDS.has(artifact.kind)) {
      throw new Error('Agent runtime artifacts can only be changed by the runtime store.');
    }

    const current = await this.artifactFiles.read(
      artifact,
      ARTIFACT_BYTE_LIMITS[artifact.kind]
    );
    const contents = appendBoundedArtifactBytes(artifact, current, Buffer.from(chunk, 'utf8'));
    const updated = await this.publishArtifactRevision(artifact, contents);
    this.state = {
      ...this.state,
      artifacts: this.state.artifacts.map((candidate) =>
        candidate.id === artifactId ? updated : candidate
      )
    };
    try {
      await this.persistSnapshot();
    } catch (error) {
      await this.cleanupUnpublishedArtifacts([updated]);
      throw error;
    }
  }

  async writeTextArtifact(taskId: string, kind: ArtifactKind, content: string): Promise<ArtifactRecord> {
    return this.serializeMutation(() =>
      this.writeTextArtifactInternal(taskId, kind, content)
    );
  }

  private async writeTextArtifactInternal(
    taskId: string,
    kind: ArtifactKind,
    content: string
  ): Promise<ArtifactRecord> {
    await this.init();
    if (TASK_RUNTIME_ARTIFACT_KINDS.has(kind)) {
      throw new Error('Agent runtime artifacts can only be changed by the runtime store.');
    }

    const stored = await this.createTextArtifact(taskId, kind, content);
    try {
      await this.persistSnapshot();
    } catch (error) {
      await this.cleanupUnpublishedArtifacts([stored]);
      throw error;
    }
    return clone(stored);
  }

  /**
   * Keeps a review's checked walkthrough as an artifact of its run, once: a run
   * that has one gets it back, so an outcome projected again after a restart
   * writes nothing new. A walkthrough past its limit is refused before any byte
   * is written, and nothing is returned.
   */
  async recordReviewWalkthrough(reviewRunId: string, content: string): Promise<ArtifactRecord | undefined> {
    return this.serializeMutation(async () => {
      await this.init();
      await this.refreshAgentRuntimeProjectionInternal();
      const run = this.state.runs.find((candidate) => candidate.id === reviewRunId);
      if (run?.mode !== 'REVIEW') throw new Error('A walkthrough belongs to a review run of a task.');
      const existing = this.state.artifacts.find((artifact) => artifact.runId === run.id && artifact.kind === 'review-walkthrough');
      if (existing) return clone(existing);
      const limit = ARTIFACT_BYTE_LIMITS['review-walkthrough'];
      // The document is never cut: whatever does not fit whole is not kept.
      if (Buffer.byteLength(content, 'utf8') > limit - artifactTruncationMarker('review-walkthrough', limit).byteLength) {
        return undefined;
      }
      const artifact = await this.createArtifactRecord(run.taskId, 'review-walkthrough', { runId: run.id }, content);
      this.state = { ...this.state, artifacts: [artifact, ...this.state.artifacts] };
      try {
        await this.persistSnapshot();
      } catch (error) {
        await this.cleanupUnpublishedArtifacts([artifact]);
        throw error;
      }
      return clone(artifact);
    });
  }

  /** Keeps pictures of a task's page under the ids that its look gives them, and lets others of it go, in one step. */
  async replacePagePictures(taskId: string, pictures: ReadonlyArray<{ id: string; bytes: Buffer }>, gone: readonly string[]): Promise<void> {
    return this.serializeMutation(async () => {
      await this.init();
      const kept: ArtifactRecord[] = [];
      try {
        for (const { id, bytes } of pictures) kept.push(await this.createArtifactRecord(taskId, 'page-picture', { id }, bytes));
        const goes = (artifact: ArtifactRecord) => artifact.kind === 'page-picture' && artifact.taskId === taskId && gone.includes(artifact.id);
        this.state = { ...this.state, artifacts: [...kept, ...this.state.artifacts.filter((artifact) => !goes(artifact))] };
        await this.persistSnapshot();
      } catch (error) {
        await this.cleanupUnpublishedArtifacts(kept);
        throw error;
      }
    });
  }

  readPagePicture(taskId: string, pictureId: string): Promise<Buffer> {
    return this.serializeMutation(async () => {
      const artifact = this.state.artifacts.find((candidate) => candidate.id === pictureId && candidate.taskId === taskId && candidate.kind === 'page-picture');
      if (!artifact) throw new UserFacingError('This picture is gone.');
      return this.artifactFiles.read(artifact, ARTIFACT_BYTE_LIMITS['page-picture']);
    });
  }

  private async createTextArtifact(
    taskId: string,
    kind: ArtifactKind,
    content: string
  ): Promise<ArtifactRecord> {

    const stored = await this.createArtifactRecord(taskId, kind, {}, content);

    this.state = {
      ...this.state,
      artifacts: [stored, ...this.state.artifacts]
    };
    return stored;
  }

  readArtifact(artifactId: string): Promise<string> {
    // The file bytes and recorded byte count are one durable unit. Use the
    // store's exclusive queue so an append cannot change either during a read.
    return this.serializeMutation(async () => {
      const artifact = this.state.artifacts.find((candidate) => candidate.id === artifactId);
      if (!artifact) {
        throw new Error(`Artifact not found: ${artifactId}`);
      }
      return this.artifactText(artifact);
    });
  }

  private async artifactText(artifact: ArtifactRecord): Promise<string> {
    return new TextDecoder('utf-8', { fatal: true }).decode(await this.artifactFiles.read(artifact, ARTIFACT_BYTE_LIMITS[artifact.kind]));
  }

  /** A Design keeps its messages as files. One that is gone or damaged says so in its place, and the rest of the chat stands. */
  private readonly readDesignMessage = (artifact: ArtifactRecord): Promise<string> =>
    this.artifactText(artifact).catch(() => '(This message cannot be read. Its file is missing or damaged.)');

  private async cleanupUnpublishedArtifacts(
    artifacts: readonly ArtifactRecord[]
  ): Promise<void> {
    const publishedPaths = new Set(
      this.publishedState.artifacts.map((artifact) => `${artifact.id}:${artifact.path}`)
    );
    const unpublished = artifacts.filter(
      (artifact) => !publishedPaths.has(`${artifact.id}:${artifact.path}`)
    );
    if (unpublished.length === 0) return;
    await Promise.allSettled(
      unpublished.map((artifact) => this.artifactFiles.deleteRevision(artifact))
    );
  }

  async getArtifactPath(artifactId: string): Promise<string> {
    await this.init();
    const artifact = this.state.artifacts.find((candidate) => candidate.id === artifactId);
    if (!artifact) {
      throw new Error(`Artifact not found: ${artifactId}`);
    }
    return artifact.path;
  }

  private async createArtifactRecord(
    taskId: string,
    kind: ArtifactKind,
    ids: { id?: string; runId?: string } = {},
    content: string | Buffer = ''
  ): Promise<ArtifactRecord> {
    if (!UUID_FILE_SEGMENT_PATTERN.test(taskId)) {
      throw new Error('Task artifact owner id is invalid.');
    }
    const task = this.state.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }
    if (ids.runId && !UUID_FILE_SEGMENT_PATTERN.test(ids.runId)) {
      throw new Error('Task artifact run id is invalid.');
    }
    const now = new Date().toISOString();
    const id = ids.id ?? randomUUID();
    const published = await this.artifactFiles.publish(id, typeof content === 'string' ? boundedArtifactBytes(kind, content) : content);
    return {
      id,
      taskId,
      runId: ids.runId,
      kind,
      path: published.path,
      byteCount: published.byteCount,
      createdAt: now,
      updatedAt: now
    };
  }

  private async publishArtifactRevision(
    artifact: ArtifactRecord,
    contents: Uint8Array
  ): Promise<ArtifactRecord> {
    const published = await this.artifactFiles.publish(artifact.id, contents);
    return {
      ...artifact,
      path: published.path,
      byteCount: published.byteCount,
      updatedAt: new Date().toISOString()
    };
  }

  private persistSnapshot(): Promise<void> {
    return this.persist();
  }

  private async persist(): Promise<void> {
    const next = this.state;
    await this.database.write(async (transaction) => {
      const staged = transaction.getLocal<TaskTransactionState>(this.transactionStateKey);
      const previous = staged?.state ?? this.publishedState;
      keepWrittenRecords(previous, next);
      this.stateMapper.persist(
        transaction,
        ...withoutTaskRuntimeProjections(previous, next)
      );
      transaction.setLocal(this.transactionStateKey, { state: next });
      transaction.afterCommit(() => {
        this.committedState = next;
        this.publishedState = next;
      });
      transaction.afterRollback(() => {
        this.committedState = this.publishedState;
      });
    });
  }

  private scheduleBestEffortAfterCommit(operation: () => Promise<void>): Promise<void> {
    return this.database.write((transaction) => {
      transaction.afterCommitDeferred(() => operation().catch(() => undefined));
    });
  }
}

/**
 * Makes each record that `next` wrote the store's own, frozen copy, so that neither the writer's own objects nor a
 * reader can change what is stored.
 */
function keepWrittenRecords(previous: StoreState, next: StoreState): void {
  for (const [key, list] of Object.entries(next)) {
    if (!Array.isArray(list)) continue;
    const records = list as Array<{ id: string }>;
    for (const { record } of listChange(previous[key as keyof StoreState] as unknown as Array<{ id: string }>, records).written) {
      if (!Object.isFrozen(record)) records[records.indexOf(record)] = storedCopy(record);
    }
  }
}

const TASK_RUNTIME_ARTIFACT_KINDS = new Set<ArtifactKind>([
  'agent-prompt',
  'agent-output',
  'agent-diagnostics',
  'agent-final'
]);

/** What a projection found out about the runtime's lists: it holds as long as they and the tasks here are the same. */
interface OwnedRuntimeLists {
  tasks: readonly Task[];
  /** The records of the tasks here, by the runtime's list. */
  lists: WeakMap<readonly object[], readonly object[]>;
  artifacts?: { runtime: readonly ArtifactRecord[]; result: ArtifactRecord[] };
}

/** Whether a task came or went. */
function otherTasks(before: readonly Task[], after: readonly Task[]): boolean {
  const { written, removed } = listChange(before, after);
  return removed.length > 0 || written.some((change) => !change.before);
}

/** `state` with what tasks see of the runtime's records, or `state` itself where that is what it has. */
function withTaskRuntimeProjection(
  state: StoreState,
  runtime: TaskAgentRuntimeSnapshot,
  owned: OwnedRuntimeLists
): StoreState {
  if (otherTasks(owned.tasks, state.tasks)) owned.lists = new WeakMap();
  owned.tasks = state.tasks;
  let taskIds: Set<string> | undefined;
  /** The records of the tasks that are here: the list itself where it holds no others. */
  const own = <T extends { taskId: string }>(records: readonly T[]): T[] => {
    let mine = owned.lists.get(records) as T[] | undefined;
    if (!mine) {
      const ids = taskIds ??= new Set(state.tasks.map((task) => task.id));
      mine = (records.every((record) => ids.has(record.taskId)) ? records : records.filter((record) => ids.has(record.taskId))) as T[];
      owned.lists.set(records, mine);
    }
    return mine;
  };
  const runs = own(runtime.runs);
  const referencesById = new Map(
    state.designReferences.map((reference) => [reference.id, reference])
  );
  const runsById = new Map((state.designTurns.length ? runs : []).map((run) => [run.id, run]));
  const deliveredAtByReferenceId = new Map<string, string>();
  for (const turn of state.designTurns) {
    if (!turn.runId) continue;
    const run = runsById.get(turn.runId);
    if (
      run?.mode !== 'DESIGN' ||
      run.taskId !== turn.designId ||
      run.generationKey !== turn.id
    ) {
      continue;
    }
    for (const referenceId of turn.referenceIds) {
      const reference = referencesById.get(referenceId);
      if (!reference || reference.firstDeliveredAt) continue;
      const submittedAt = run.attachmentSubmissions?.find(
        (submission) => submission.attachmentId === reference.attachmentId
      )?.submittedAt;
      const current = deliveredAtByReferenceId.get(referenceId);
      if (submittedAt && (!current || submittedAt < current)) {
        deliveredAtByReferenceId.set(referenceId, submittedAt);
      }
    }
  }

  const runtimeArtifacts = own(runtime.artifacts);
  const artifacts = owned.artifacts?.result === state.artifacts && owned.artifacts.runtime === runtimeArtifacts ? state.artifacts : [
    ...state.artifacts.filter((artifact) => !TASK_RUNTIME_ARTIFACT_KINDS.has(artifact.kind)),
    ...runtimeArtifacts
  ];
  owned.artifacts = { runtime: runtimeArtifacts, result: sameList(artifacts, state.artifacts) ? state.artifacts : artifacts };
  const projected: StoreState = {
    ...state,
    designReferences: deliveredAtByReferenceId.size
      ? state.designReferences.map((reference) => {
          const firstDeliveredAt = deliveredAtByReferenceId.get(reference.id);
          return firstDeliveredAt ? frozen({ ...reference, firstDeliveredAt }) : reference;
        })
      : state.designReferences,
    runs,
    agentServers: runtime.agentServers as AgentServerInstance[],
    agentSessions: own(runtime.agentSessions),
    agentItems: own(runtime.agentItems),
    agentPlanRevisions: own(runtime.agentPlanRevisions),
    agentUsageSnapshots: own(runtime.agentUsageSnapshots),
    agentSettingsObservations: own(runtime.agentSettingsObservations),
    agentSubagentObservations: own(runtime.agentSubagentObservations),
    interactionRequests: own(runtime.interactionRequests),
    artifacts: owned.artifacts.result
  };
  return (Object.keys(projected) as Array<keyof StoreState>).every((key) => projected[key] === state[key]) ? state : projected;
}

function sameList(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left === right || (left.length === right.length && left.every((item, index) => item === right[index]));
}

/** What the task tables hold of two states. Where both have the same artifacts, so do the results. */
function withoutTaskRuntimeProjections(previous: StoreState, next: StoreState): [PersistedTaskState, PersistedTaskState] {
  const before = withoutTaskRuntimeProjection(previous);
  return [before, withoutTaskRuntimeProjection(next, previous.artifacts === next.artifacts ? before.artifacts : undefined)];
}

function withoutTaskRuntimeProjection(state: StoreState, artifacts?: ArtifactRecord[]): PersistedTaskState {
  return {
    schemaVersion: state.schemaVersion,
    repositories: state.repositories,
    boards: state.boards,
    tasks: state.tasks,
    chats: state.chats,
    chatMessages: state.chatMessages,
    designTurns: state.designTurns,
    designReferences: state.designReferences,
    designRevisions: state.designRevisions,
    designSourceActions: state.designSourceActions,
    iterations: state.iterations,
    worktrees: state.worktrees,
    gitSnapshots: state.gitSnapshots,
    githubRepositories: state.githubRepositories,
    branchPublications: state.branchPublications,
    pullRequests: state.pullRequests,
    ciRollups: state.ciRollups,
    reviewRollups: state.reviewRollups,
    mergeSnapshots: state.mergeSnapshots,
    previewGenerations: state.previewGenerations,
    events: state.events,
    artifacts: artifacts ?? state.artifacts.filter((artifact) => !TASK_RUNTIME_ARTIFACT_KINDS.has(artifact.kind)),
    attachments: state.attachments
  };
}

function validateArtifactRecord(
  artifact: ArtifactRecord,
  taskIds: ReadonlySet<string>
): void {
  if (
    !artifact ||
    typeof artifact !== 'object' ||
    !UUID_FILE_SEGMENT_PATTERN.test(artifact.id) ||
    !UUID_FILE_SEGMENT_PATTERN.test(artifact.taskId) ||
    (artifact.runId !== undefined && !UUID_FILE_SEGMENT_PATTERN.test(artifact.runId)) ||
    !ARTIFACT_KINDS.includes(artifact.kind) ||
    !Number.isSafeInteger(artifact.byteCount) ||
    artifact.byteCount < 0 ||
    artifact.byteCount > ARTIFACT_BYTE_LIMITS[artifact.kind] ||
    !isCanonicalStoreTimestamp(artifact.createdAt) ||
    !isCanonicalStoreTimestamp(artifact.updatedAt) ||
    artifact.updatedAt < artifact.createdAt ||
    !taskIds.has(artifact.taskId)
  ) {
    throw new Error('Task artifact record failed its integrity check.');
  }
}

function boundedArtifactBytes(kind: ArtifactKind, content: string): Buffer {
  const bytes = Buffer.from(content, 'utf8');
  const limit = ARTIFACT_BYTE_LIMITS[kind];
  const marker = artifactTruncationMarker(kind, limit);
  const contentLimit = limit - marker.byteLength;
  if (bytes.byteLength <= contentLimit) return bytes;
  return Buffer.concat([
    truncateUtf8Buffer(bytes, contentLimit),
    marker
  ]);
}

function appendBoundedArtifactBytes(
  artifact: ArtifactRecord,
  current: Buffer,
  incoming: Buffer
): Buffer {
  if (current.byteLength !== artifact.byteCount) {
    throw new Error('Stored task artifact changed before append.');
  }
  if (incoming.byteLength === 0) return current;
  const limit = ARTIFACT_BYTE_LIMITS[artifact.kind];
  const marker = artifactTruncationMarker(artifact.kind, limit);
  if (
    current.byteLength >= marker.byteLength &&
    current.subarray(current.byteLength - marker.byteLength).equals(marker)
  ) {
    return current;
  }
  const contentLimit = limit - marker.byteLength;
  if (current.byteLength > contentLimit) {
    throw new Error('Stored task artifact exceeds its appendable content budget.');
  }
  const available = contentLimit - current.byteLength;
  const appended = incoming.byteLength <= available
    ? incoming
    : Buffer.concat([truncateUtf8Buffer(incoming, available), marker]);
  return Buffer.concat([current, appended]);
}

function artifactTruncationMarker(kind: ArtifactKind, limit: number): Buffer {
  return Buffer.from(
    `\n[Task Monki truncated ${kind} after ${limit} retained bytes.]\n`,
    'utf8'
  );
}

function truncateUtf8Buffer(bytes: Buffer, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (bytes.byteLength <= maxBytes) return bytes;
  let end = maxBytes;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  while (end > Math.max(0, maxBytes - 4)) {
    const candidate = bytes.subarray(0, end);
    try {
      decoder.decode(candidate);
      return candidate;
    } catch {
      end -= 1;
    }
  }
  throw new Error('Task artifact content is not valid UTF-8.');
}

function sameAbsolutePath(left: string, right: string): boolean {
  return path.isAbsolute(left) && path.isAbsolute(right) && path.relative(left, right) === '';
}

function isSafeDesignProjectPath(value: string): boolean {
  return (
    value.length > 0 &&
    Buffer.byteLength(value, 'utf8') <= 1_024 &&
    value.startsWith('assets/') &&
    !path.posix.isAbsolute(value) &&
    !value.includes('\\') &&
    path.posix.normalize(value) === value &&
    value !== '..' &&
    !value.startsWith('../')
  );
}

function withEmptyTaskRuntimeProjection(state: PersistedTaskState): StoreState {
  return {
    ...state,
    runs: [],
    agentServers: [],
    agentSessions: [],
    agentItems: [],
    agentPlanRevisions: [],
    agentUsageSnapshots: [],
    agentSettingsObservations: [],
    agentSubagentObservations: [],
    interactionRequests: []
  };
}

function validateLoadedTaskState(current: StoreState): void {
  validateCurrentStoreRecords(current);
  validateTaskRelations(current);
  validatePersistedRepositoryReferences(current);
  validatePersistedBoards(current);
  validatePersistedTaskCreationMetadata(current);
  validatePersistedAttachments(current);
}

/**
 * Checks that the records of tasks and of their agents belong together. After `checked`, a state that did, only the
 * changed records are checked, by the same rules, in a state of their own with all that they refer to. Where such a
 * part does not hold together, or records went away or moved to another owner, the whole state decides.
 */
function validateTaskRelations(state: StoreState, checked?: StoreState): void {
  const part = checked && changedPart(state, checked);
  if (part) {
    try {
      validateTaskRelationsOf(part, hasRuntimeProjection(state));
      return;
    } catch {
      // The part can lack a record that it needs. The whole state cannot.
    }
  }
  validateTaskRelationsOf(state, hasRuntimeProjection(state));
}

function validateTaskRelationsOf(state: StoreState, withRuntime: boolean): void {
  validatePersistedRelationships(state, withRuntime);
  validatePersistedDesignRelationships(state, withRuntime);
  validatePersistedRuntimeIdentity(state);
}

function hasRuntimeProjection(state: StoreState): boolean {
  return state.runs.length > 0 || state.agentSessions.length > 0 || state.interactionRequests.length > 0;
}

/** The lists whose records refer to each other, all of one task or Design. */
const RELATED_LISTS = [
  'repositories', 'tasks', 'chatMessages', 'designTurns', 'designReferences', 'designRevisions', 'designSourceActions',
  'iterations', 'worktrees', 'runs', 'agentServers', 'agentSessions', 'agentItems', 'agentPlanRevisions',
  'agentUsageSnapshots', 'agentSettingsObservations', 'agentSubagentObservations', 'interactionRequests', 'gitSnapshots',
  'githubRepositories', 'branchPublications', 'pullRequests', 'ciRollups', 'reviewRollups', 'mergeSnapshots',
  'previewGenerations', 'artifacts', 'attachments'
] as const satisfies ReadonlyArray<keyof StoreState>;
type RelatedList = (typeof RELATED_LISTS)[number];
type RelatedRecord = { id: string } & Record<string, unknown>;

/** What a record says about where it belongs. While these stay the same, the records that refer to it stay valid. */
const PLACE_FIELDS = [
  'taskId', 'designId', 'repositoryId', 'iterationId', 'worktreeId', 'worktreePath', 'ownership', 'sessionId', 'runId',
  'parentSessionId', 'serverInstanceId', 'runtimeId', 'kind', 'mode', 'role', 'origin', 'generationKey', 'retryOfRunId', 'clientMessageId'
] as const;

/** The fields that name a record of another list. Reviews and evidence name theirs deeper in a record. */
const REFERENCE_FIELDS: ReadonlyArray<readonly [string, RelatedList]> = [
  ['repositoryId', 'repositories'], ['taskId', 'tasks'], ['iterationId', 'iterations'], ['currentIterationId', 'iterations'],
  ['worktreeId', 'worktrees'], ['currentWorktreeId', 'worktrees'], ['sessionId', 'agentSessions'], ['parentSessionId', 'agentSessions'],
  ['currentAgentSessionId', 'agentSessions'], ['runId', 'runs'], ['parentRunId', 'runs'], ['sourceRunId', 'runs'],
  ['reviewRunId', 'runs'], ['currentRunId', 'runs'], ['messageId', 'chatMessages'], ['serverInstanceId', 'agentServers'],
  ['promptArtifactId', 'artifacts'], ['outputArtifactId', 'artifacts'], ['diagnosticArtifactId', 'artifacts'],
  ['finalArtifactId', 'artifacts'], ['diffArtifactId', 'artifacts'], ['bodyArtifactId', 'artifacts'],
  ['snapshotArtifactId', 'artifacts'], ['artifactId', 'artifacts'], ['beforeGitSnapshotId', 'gitSnapshots'],
  ['afterGitSnapshotId', 'gitSnapshots'], ['reviewedGitSnapshotId', 'gitSnapshots']
];

/** What only one record of all tasks may have: a second one is found although only one of the two changed. */
const SINGLE_KEYS: Partial<Record<RelatedList, (record: never) => string | undefined>> = {
  tasks: (task: Task) => task.remoteSource && remoteWorkKey(taskRemoteSourceRef(task.remoteSource)),
  agentSessions: (session: AgentSessionRecord) => session.providerSessionId && `${session.runtimeId}\u0000${session.providerSessionId}`,
  runs: (run: RunRecord) => run.providerTurnId && `${run.runtimeId}\u0000${run.providerTurnId}`,
  interactionRequests: (request: InteractionRequestRecord) => interactionOccurrenceIdentity(request)
};

/** The changed records of `state` with all that they refer to, or nothing where only the whole state can tell. */
function changedPart(state: StoreState, checked: StoreState): StoreState | undefined {
  const part = new Map(RELATED_LISTS.map((key) => [key, new Set<RelatedRecord>()]));
  const designs = new Set<string>();
  const open: Array<{ key: RelatedList; record: RelatedRecord }> = [];
  const listOf = (key: RelatedList) => state[key] as unknown as readonly RelatedRecord[];
  const add = (key: RelatedList, record: RelatedRecord) => {
    if (part.get(key)!.has(record)) return;
    part.get(key)!.add(record);
    open.push({ key, record });
    const design = record.designId ?? (key === 'tasks' && record.kind === 'DESIGN' ? record.id : undefined);
    if (typeof design === 'string') designs.add(design);
  };
  for (const key of RELATED_LISTS) {
    const { written, removed } = listChange(checked[key] as unknown as readonly RelatedRecord[], listOf(key));
    if (removed.length) return undefined;
    for (const { record, before } of written) {
      if (before && (PLACE_FIELDS.some((field) => before[field] !== undefined && before[field] !== record[field]) ||
        // The decisions on a review's answers name the items of the request that a message sent.
        !sameRecord(before.reviewRequest, record.reviewRequest))) return undefined;
      add(key, record);
      const keyOf = SINGLE_KEYS[key] as ((record: RelatedRecord) => string | undefined) | undefined;
      const single = keyOf?.(record);
      if (!single || (before && keyOf?.(before) === single)) continue;
      const other = listOf(key).find((candidate) => candidate !== record && keyOf?.(candidate) === single);
      if (other) add(key, other);
    }
  }
  const follow = (from: RelatedList, value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) return value.forEach((entry) => follow(from, entry));
    const fields = value as Record<string, unknown>;
    for (const [field, key] of REFERENCE_FIELDS) {
      // A turn names the one before it, and so on to the first. Only what a subagent reports depends on such a link.
      if (field === 'parentRunId' && from !== 'agentSubagentObservations') continue;
      const id = fields[field];
      const record = typeof id === 'string' ? listOf(key).find((candidate) => candidate.id === id) : undefined;
      if (record) add(key, record);
    }
    // What a review, its evidence, a remote source or a protocol message names.
    for (const key of ['projection', 'agentReview', 'findingDecisions', 'requestItemDecisions', 'walkthrough', 'reviewRequest', 'feedback', 'remoteSource', 'rawMessage', 'requestRawMessage', 'responseRawMessage']) {
      follow(from, fields[key]);
    }
  };
  const followAll = () => {
    for (let next = open.pop(); next; next = open.pop()) follow(next.key, next.record);
  };
  followAll();
  // A Design is checked as a whole: the order of its turns and its revisions concerns all of them.
  if (designs.size) {
    for (const key of RELATED_LISTS) {
      for (const record of listOf(key)) {
        if (designs.has(String(record.taskId ?? record.designId ?? record.id))) add(key, record);
      }
    }
    followAll();
  }
  return { ...state, ...Object.fromEntries([...part].map(([key, records]) => [key, [...records]])) } as StoreState;
}

/** A task's remote source names its own captured text, and only one task claims an item. */
function validatePersistedRelationships(state: StoreState, withRuntime: boolean): void {
  const tasks = indexUniqueRecords(state.tasks, 'tasks');
  const iterations = indexUniqueRecords(state.iterations, 'iterations');
  const worktrees = indexUniqueRecords(state.worktrees, 'worktrees');
  const sessions = indexUniqueRecords(state.agentSessions, 'agentSessions');
  const runs = indexUniqueRecords(state.runs, 'runs');
  const artifacts = indexUniqueRecords(state.artifacts, 'artifacts');
  const gitSnapshots = indexUniqueRecords(state.gitSnapshots, 'gitSnapshots');
  const githubRepositories = indexUniqueRecords(
    state.githubRepositories,
    'githubRepositories'
  );
  const branchPublications = indexUniqueRecords(
    state.branchPublications,
    'branchPublications'
  );
  const pullRequests = indexUniqueRecords(state.pullRequests, 'pullRequests');
  const ciRollups = indexUniqueRecords(state.ciRollups, 'ciRollups');
  const reviewRollups = indexUniqueRecords(state.reviewRollups, 'reviewRollups');
  const mergeSnapshots = indexUniqueRecords(state.mergeSnapshots, 'mergeSnapshots');
  indexUniqueRecords(state.interactionRequests, 'interactionRequests');

  for (const iteration of state.iterations) {
    const worktree = iteration.worktreeId
      ? worktrees.get(iteration.worktreeId)
      : undefined;
    if (
      !tasks.has(iteration.taskId) ||
      (iteration.worktreeId &&
        (!worktree ||
          worktree.taskId !== iteration.taskId ||
          worktree.iterationId !== iteration.id))
    ) {
      invalidPersistedRelationship('iteration ownership');
    }
  }

  for (const worktree of state.worktrees) {
    const iteration = iterations.get(worktree.iterationId);
    if (
      !tasks.has(worktree.taskId) ||
      !iteration ||
      iteration.taskId !== worktree.taskId
    ) {
      invalidPersistedRelationship('worktree ownership');
    }
  }

  for (const session of state.agentSessions) {
    const iteration = iterations.get(session.iterationId);
    const worktree = worktrees.get(session.worktreeId);
    if (
      !tasks.has(session.taskId) ||
      !iteration ||
      iteration.taskId !== session.taskId ||
      !worktree ||
      worktree.taskId !== session.taskId ||
      worktree.iterationId !== session.iterationId ||
      // A side chat reads a copy of the worktree, and an imported checkout can be connected again elsewhere.
      (worktree.ownership !== 'EXTERNAL' && !isSideSession(session) && worktree.worktreePath !== session.worktreePath)
    ) {
      invalidPersistedRelationship('agent session ownership');
    }
  }

  for (const run of state.runs) {
    const iteration = iterations.get(run.iterationId);
    const worktree = worktrees.get(run.worktreeId);
    const session = sessions.get(run.sessionId);
    if (
      !tasks.has(run.taskId) ||
      !iteration ||
      iteration.taskId !== run.taskId ||
      !worktree ||
      worktree.taskId !== run.taskId ||
      worktree.iterationId !== run.iterationId ||
      !session ||
      session.taskId !== run.taskId ||
      session.iterationId !== run.iterationId ||
      session.worktreeId !== run.worktreeId
    ) {
      invalidPersistedRelationship('run ownership');
    }
    assertRunArtifact(artifacts, run, run.promptArtifactId, 'agent-prompt');
    assertRunArtifact(artifacts, run, run.outputArtifactId, 'agent-output');
    assertRunArtifact(
      artifacts,
      run,
      run.diagnosticArtifactId,
      'agent-diagnostics'
    );
    if (run.finalArtifactId) {
      assertRunArtifact(artifacts, run, run.finalArtifactId, 'agent-final');
    }
    if (run.beforeGitSnapshotId) {
      assertRunGitSnapshot(gitSnapshots, run, run.beforeGitSnapshotId);
    }
    if (run.afterGitSnapshotId) {
      assertRunGitSnapshot(gitSnapshots, run, run.afterGitSnapshotId);
    }
  }

  for (const artifact of state.artifacts) {
    const run = artifact.runId ? runs.get(artifact.runId) : undefined;
    if (
      !tasks.has(artifact.taskId) ||
      (withRuntime &&
        artifact.runId &&
        (!run || run.taskId !== artifact.taskId))
    ) {
      invalidPersistedRelationship('artifact ownership');
    }
  }

  for (const item of state.agentItems) {
    if (!item.outputArtifactId) continue;
    const artifact = artifacts.get(item.outputArtifactId);
    if (
      !artifact ||
      artifact.taskId !== item.taskId ||
      artifact.runId !== item.runId
    ) {
      invalidPersistedRelationship('agent item output artifact ownership');
    }
  }

  for (const snapshot of gitSnapshots.values()) {
    const worktree = assertEvidenceOwnership(
      tasks,
      iterations,
      worktrees,
      snapshot,
      'git snapshot ownership'
    );
    if (worktree.ownership !== 'EXTERNAL' && snapshot.worktreePath !== worktree.worktreePath) {
      invalidPersistedRelationship('git snapshot ownership');
    }
    if (snapshot.diffArtifactId) {
      assertTaskArtifact(
        artifacts,
        snapshot.taskId,
        snapshot.diffArtifactId,
        'diff',
        'git snapshot artifact ownership'
      );
    }
  }

  for (const [records, label] of [
    [githubRepositories, 'GitHub repository ownership'],
    [branchPublications, 'branch publication ownership'],
    [pullRequests, 'pull request ownership'],
    [ciRollups, 'CI rollup ownership'],
    [reviewRollups, 'review rollup ownership'],
    [mergeSnapshots, 'merge snapshot ownership']
  ] as const) {
    for (const record of records.values()) {
      assertEvidenceOwnership(tasks, iterations, worktrees, record, label);
    }
  }

  for (const pullRequest of pullRequests.values()) {
    if (pullRequest.bodyArtifactId) {
      assertTaskArtifact(
        artifacts,
        pullRequest.taskId,
        pullRequest.bodyArtifactId,
        'pr-body',
        'pull request body artifact ownership'
      );
    }
  }

  for (const review of reviewRollups.values()) {
    if (review.feedback) {
      assertTaskArtifact(
        artifacts,
        review.taskId,
        review.feedback.artifactId,
        'pull-request-feedback',
        'pull request feedback artifact ownership'
      );
    }
  }

  // One task holds each issue or pull request, with its own captured text.
  const remoteKeys = new Set<string>();
  for (const task of tasks.values()) {
    if (!task.remoteSource) continue;
    assertTaskArtifact(artifacts, task.id, task.remoteSource.snapshotArtifactId, 'remote-source', 'task remote source');
    const key = remoteWorkKey(taskRemoteSourceRef(task.remoteSource));
    if (remoteKeys.has(key)) invalidPersistedRelationship('task remote source');
    remoteKeys.add(key);
  }

  const messages = new Map(state.chatMessages.map((message) => [message.id, message]));
  for (const task of state.tasks) {
    const iteration = task.currentIterationId
      ? iterations.get(task.currentIterationId)
      : undefined;
    const worktree = task.currentWorktreeId
      ? worktrees.get(task.currentWorktreeId)
      : undefined;
    const session = task.currentAgentSessionId
      ? sessions.get(task.currentAgentSessionId)
      : undefined;
    const run = task.currentRunId ? runs.get(task.currentRunId) : undefined;
    if (withRuntime) {
      assertAgentReviewOwnership(runs, artifacts, gitSnapshots, messages, task);
    }
    if (
      (task.currentIterationId && (!iteration || iteration.taskId !== task.id)) ||
      (task.currentWorktreeId &&
        (!worktree ||
          worktree.taskId !== task.id ||
          (iteration && worktree.iterationId !== iteration.id))) ||
      (withRuntime && task.currentAgentSessionId &&
        (!session ||
          session.taskId !== task.id ||
          (iteration && session.iterationId !== iteration.id) ||
          (worktree && session.worktreeId !== worktree.id))) ||
      (withRuntime && task.currentRunId &&
        (!run ||
          run.taskId !== task.id ||
          (iteration && run.iterationId !== iteration.id) ||
          (worktree && run.worktreeId !== worktree.id) ||
          (session && run.sessionId !== session.id)))
    ) {
      invalidPersistedRelationship('task current record');
    }
  }
}

function assertAgentReviewOwnership(
  runs: ReadonlyMap<string, RunRecord>,
  artifacts: ReadonlyMap<string, ArtifactRecord>,
  gitSnapshots: ReadonlyMap<string, GitSnapshotRecord>,
  messages: ReadonlyMap<string, ChatMessage>,
  task: Task
): void {
  const review = task.projection.agentReview;
  if (!review) return;

  const reviewRun = review.runId ? runs.get(review.runId) : undefined;
  if (
    review.runId &&
    (!reviewRun || reviewRun.taskId !== task.id || reviewRun.mode !== 'REVIEW')
  ) {
    invalidPersistedRelationship('task agent review ownership');
  }

  if (review.sourceRunId) {
    const sourceRun = runs.get(review.sourceRunId);
    if (
      !reviewRun ||
      !sourceRun ||
      sourceRun.taskId !== task.id ||
      sourceRun.iterationId !== reviewRun.iterationId ||
      sourceRun.worktreeId !== reviewRun.worktreeId ||
      !isImplementationRunMode(sourceRun.mode)
    ) {
      invalidPersistedRelationship('task agent review source ownership');
    }
  }

  if (review.reviewedGitSnapshotId) {
    const snapshot = gitSnapshots.get(review.reviewedGitSnapshotId);
    if (
      !reviewRun ||
      !snapshot ||
      snapshot.taskId !== task.id ||
      snapshot.iterationId !== reviewRun.iterationId ||
      snapshot.worktreeId !== reviewRun.worktreeId
    ) {
      invalidPersistedRelationship('task agent review snapshot ownership');
    }
  }

  if (review.finalArtifactId) {
    const artifact = artifacts.get(review.finalArtifactId);
    if (
      !reviewRun ||
      !artifact ||
      artifact.taskId !== task.id ||
      artifact.runId !== reviewRun.id ||
      artifact.kind !== 'agent-final'
    ) {
      invalidPersistedRelationship('task agent review artifact ownership');
    }
  }

  for (const decision of review.findingDecisions ?? []) {
    if (!reviewRun || decision.reviewRunId !== reviewRun.id) {
      invalidPersistedRelationship('task agent review decision ownership');
    }
  }

  // A decision on an answer names a request the task's own messages sent after this review, and one of its items.
  for (const decision of review.requestItemDecisions ?? []) {
    const request = messages.get(decision.messageId);
    if (
      !reviewRun ||
      decision.reviewRunId !== reviewRun.id ||
      request?.taskId !== task.id ||
      request.reviewRequest?.reviewRunId !== reviewRun.id ||
      !request.reviewRequest.items.some((item) => item.number === decision.item)
    ) {
      invalidPersistedRelationship('task agent review answer decision ownership');
    }
  }

  // A stored walkthrough, this review's or an earlier one kept as context, is its review run's artifact.
  if (review.walkthrough?.status === 'STORED') {
    const walkthroughRun = runs.get(review.walkthrough.reviewRunId);
    if (!walkthroughRun || walkthroughRun.taskId !== task.id || walkthroughRun.mode !== 'REVIEW') {
      invalidPersistedRelationship('task agent review walkthrough ownership');
    }
    assertRunArtifact(artifacts, walkthroughRun, review.walkthrough.artifactId, 'review-walkthrough');
  }
}

function indexUniqueRecords<T extends { id: string }>(
  records: readonly T[],
  collection: string
): Map<string, T> {
  const indexed = new Map<string, T>();
  for (const record of records) {
    if (indexed.has(record.id)) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: ${collection} contains duplicate identifiers.`
      );
    }
    indexed.set(record.id, record);
  }
  return indexed;
}

function assertRunArtifact(
  artifacts: ReadonlyMap<string, ArtifactRecord>,
  run: RunRecord,
  artifactId: string,
  kind: ArtifactKind
): void {
  const artifact = artifacts.get(artifactId);
  if (
    !artifact ||
    artifact.taskId !== run.taskId ||
    artifact.runId !== run.id ||
    artifact.kind !== kind
  ) {
    invalidPersistedRelationship('run artifact ownership');
  }
}

function assertTaskArtifact(
  artifacts: ReadonlyMap<string, ArtifactRecord>,
  taskId: string,
  artifactId: string,
  kind: ArtifactKind,
  label: string
): void {
  const artifact = artifacts.get(artifactId);
  if (
    !artifact ||
    artifact.taskId !== taskId ||
    artifact.runId !== undefined ||
    artifact.kind !== kind
  ) {
    invalidPersistedRelationship(label);
  }
}

function assertRunGitSnapshot(
  snapshots: ReadonlyMap<string, GitSnapshotRecord>,
  run: RunRecord,
  snapshotId: string
): void {
  const snapshot = snapshots.get(snapshotId);
  if (
    !snapshot ||
    snapshot.taskId !== run.taskId ||
    snapshot.iterationId !== run.iterationId ||
    snapshot.worktreeId !== run.worktreeId
  ) {
    invalidPersistedRelationship('run git snapshot ownership');
  }
}

function assertEvidenceOwnership(
  tasks: ReadonlyMap<string, Task>,
  iterations: ReadonlyMap<string, TaskIteration>,
  worktrees: ReadonlyMap<string, WorktreeRecord>,
  record: { taskId: string; iterationId: string; worktreeId: string },
  label: string
): WorktreeRecord {
  const iteration = iterations.get(record.iterationId);
  const worktree = worktrees.get(record.worktreeId);
  if (
    !tasks.has(record.taskId) ||
    !iteration ||
    iteration.taskId !== record.taskId ||
    !worktree ||
    worktree.taskId !== record.taskId ||
    worktree.iterationId !== record.iterationId
  ) {
    invalidPersistedRelationship(label);
  }
  return worktree;
}

function invalidPersistedRelationship(label: string): never {
  throw new Error(
    `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: ${label} is inconsistent.`
  );
}

function validatePersistedRuntimeIdentity(state: StoreState): void {
  const tasks = new Map(state.tasks.map((task) => [task.id, task]));
  const sessions = new Map(state.agentSessions.map((session) => [session.id, session]));
  const runs = new Map(state.runs.map((run) => [run.id, run]));
  const providerSessionOwners = new Set<string>();
  const providerTurnOwners = new Set<string>();
  const interactionOccurrences = new Set<string>();
  const serverIds = new Set<string>();
  for (const server of state.agentServers) {
    if (
      !isRuntimeId(server.runtimeId) ||
      !server.id ||
      serverIds.has(server.id)
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: agent server runtime identity is inconsistent.`
      );
    }
    serverIds.add(server.id);
  }
  // A task's agent is the one its chat is with now: its earlier sessions and turns can be another's.
  for (const task of state.tasks) {
    if (!isRuntimeId(task.runtimeId) || task.agentSettings.runtimeId !== task.runtimeId) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: task runtime ownership is inconsistent.`
      );
    }
  }
  for (const session of state.agentSessions) {
    const task = tasks.get(session.taskId);
    if (
      !task ||
      !isRuntimeId(session.runtimeId) ||
      session.requestedSettings.runtimeId !== session.runtimeId ||
      (session.observedSettings?.runtimeId !== undefined &&
        session.observedSettings.runtimeId !== session.runtimeId)
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: session runtime ownership is inconsistent.`
      );
    }
    if (session.providerSessionId) {
      const providerKey = `${session.runtimeId}\u0000${session.providerSessionId}`;
      if (providerSessionOwners.has(providerKey)) {
        throw new Error(
          `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: provider session identity is duplicated within a runtime.`
        );
      }
      providerSessionOwners.add(providerKey);
    }
  }
  for (const run of state.runs) {
    const task = tasks.get(run.taskId);
    const session = sessions.get(run.sessionId);
    if (
      !task ||
      !session ||
      !isRuntimeId(run.runtimeId) ||
      run.runtimeId !== session.runtimeId ||
      run.requestedSettings.runtimeId !== run.runtimeId ||
      (run.observedSettings?.runtimeId !== undefined &&
        run.observedSettings.runtimeId !== run.runtimeId)
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: run runtime ownership is inconsistent.`
      );
    }
    if (run.serverInstanceId) {
      assertServerRuntime(state, run.runtimeId, run.serverInstanceId, 'Persisted run');
    }
    if (run.providerTurnId) {
      const providerKey = `${run.runtimeId}\u0000${run.providerTurnId}`;
      if (providerTurnOwners.has(providerKey)) {
        throw new Error(
          `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: provider turn identity is duplicated within a runtime.`
        );
      }
      providerTurnOwners.add(providerKey);
    }
  }
  for (const interaction of state.interactionRequests) {
    const occurrence = interactionOccurrenceIdentity(interaction);
    if (interactionOccurrences.has(occurrence)) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: interaction occurrence identity is duplicated.`
      );
    }
    interactionOccurrences.add(occurrence);
    const run = runs.get(interaction.runId);
    const session = sessions.get(interaction.sessionId);
    if (
      !run ||
      !session ||
      interaction.runtimeId !== run.runtimeId ||
      interaction.runtimeId !== session.runtimeId ||
      interaction.taskId !== run.taskId ||
      interaction.taskId !== session.taskId ||
      interaction.iterationId !== run.iterationId ||
      interaction.iterationId !== session.iterationId ||
      interaction.sessionId !== run.sessionId ||
      (['PENDING', 'RESPONDING'].includes(interaction.status) &&
        interaction.serverInstanceId !== run.serverInstanceId) ||
      interaction.requestRawMessage.serverInstanceId !== interaction.serverInstanceId ||
      (interaction.responseRawMessage !== undefined &&
        interaction.responseRawMessage.serverInstanceId !== interaction.serverInstanceId)
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: interaction runtime ownership is inconsistent.`
      );
    }
    assertServerRuntime(
      state,
      interaction.runtimeId,
      interaction.serverInstanceId,
      'Persisted interaction'
    );
    assertProtocolReferenceRuntime(
      state,
      interaction.runtimeId,
      interaction.requestRawMessage,
      'Persisted interaction request'
    );
    if (interaction.responseRawMessage) {
      assertProtocolReferenceRuntime(
        state,
        interaction.runtimeId,
        interaction.responseRawMessage,
        'Persisted interaction response'
      );
    }
  }
  for (const record of state.agentPlanRevisions) {
    assertRuntimeOwnedAgentRecord(
      state,
      record,
      'Persisted agent plan revision',
      true
    );
  }
  for (const record of state.agentUsageSnapshots) {
    assertRuntimeOwnedAgentRecord(state, record, 'Persisted agent usage snapshot');
  }
  for (const record of state.agentSettingsObservations) {
    assertRuntimeOwnedAgentRecord(
      state,
      record,
      'Persisted agent settings observation'
    );
    if (record.settings.runtimeId !== record.runtimeId) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: settings observation runtime is inconsistent.`
      );
    }
  }
  for (const item of state.agentItems) {
    const run = runs.get(item.runId);
    if (
      !run ||
      run.taskId !== item.taskId ||
      run.iterationId !== item.iterationId ||
      run.sessionId !== item.sessionId
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: agent item ownership is inconsistent.`
      );
    }
    if (item.rawMessage) {
      assertProtocolReferenceRuntime(
        state,
        run.runtimeId,
        item.rawMessage,
        'Persisted agent item'
      );
    }
  }
  for (const observation of state.agentSubagentObservations) {
    // Historical provider observations can contradict an app-owned session's
    // role. Validate their owners without adopting the reported relationship.
    const child = sessions.get(observation.sessionId);
    const parent = sessions.get(observation.parentSessionId);
    const parentRun = observation.parentRunId
      ? runs.get(observation.parentRunId)
      : undefined;
    if (
      !child ||
      !parent ||
      observation.runtimeId !== child.runtimeId ||
      observation.runtimeId !== parent.runtimeId ||
      observation.taskId !== child.taskId ||
      observation.taskId !== parent.taskId ||
      observation.iterationId !== child.iterationId ||
      observation.iterationId !== parent.iterationId ||
      (observation.parentRunId &&
        (!parentRun || parentRun.sessionId !== parent.id))
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: subagent observation ownership is inconsistent.`
      );
    }
    assertProtocolReferenceRuntime(
      state,
      observation.runtimeId,
      observation.rawMessage,
      'Persisted subagent observation'
    );
  }
}

/** A review, a side chat or the Preview's chat, or a subagent of one: work beside the task's own. */
function belongsToDetachedLineage(
  session: AgentSessionRecord,
  sessions: ReadonlyMap<string, AgentSessionRecord>,
  detached: (role: AgentSessionRecord['role']) => boolean = isDetachedSessionRole
): boolean {
  if (detached(session.role)) return true;
  if (session.role !== 'SUBAGENT') return false;

  const visited = new Set<string>([session.id]);
  let child = session;
  while (child.role === 'SUBAGENT' && child.parentSessionId) {
    const parent = sessions.get(child.parentSessionId);
    if (
      !parent ||
      visited.has(parent.id) ||
      parent.taskId !== child.taskId ||
      parent.iterationId !== child.iterationId ||
      parent.worktreeId !== child.worktreeId ||
      parent.runtimeId !== child.runtimeId
    ) {
      return false;
    }
    if (detached(parent.role)) return true;
    visited.add(parent.id);
    child = parent;
  }
  return false;
}

function assertRuntimeOwnedAgentRecord(
  state: StoreState,
  record: {
    taskId: string;
    iterationId: string;
    sessionId: string;
    runId?: string;
    runtimeId: string;
    rawMessage?: AgentProtocolMessageReference;
  },
  label: string,
  requireRun = false
): void {
  const session = state.agentSessions.find(
    (candidate) => candidate.id === record.sessionId
  );
  if (
    !session ||
    !isRuntimeId(record.runtimeId) ||
    session.taskId !== record.taskId ||
    session.iterationId !== record.iterationId ||
    session.runtimeId !== record.runtimeId
  ) {
    throw new Error(`${label} ownership does not match its agent session.`);
  }
  if (requireRun && !record.runId) {
    throw new Error(`${label} must belong to an agent run.`);
  }
  if (record.runId) {
    const run = state.runs.find((candidate) => candidate.id === record.runId);
    if (
      !run ||
      run.taskId !== record.taskId ||
      run.iterationId !== record.iterationId ||
      run.sessionId !== record.sessionId ||
      run.runtimeId !== record.runtimeId
    ) {
      throw new Error(`${label} ownership does not match its agent run.`);
    }
  }
  if (record.rawMessage) {
    assertProtocolReferenceRuntime(
      state,
      record.runtimeId,
      record.rawMessage,
      label
    );
  }
}

function validatePersistedBoards(state: StoreState): void {
  const boardIds = new Set<string>();
  for (const board of state.boards) {
    try {
      if (typeof board.id !== 'string' || !board.id || boardIds.has(board.id)) {
        throw new Error('invalid board id');
      }
      if (typeof board.createdAt !== 'string' || typeof board.updatedAt !== 'string') {
        throw new Error('invalid board timestamps');
      }
      const valid = validateBoardInput(board, state.repositories);
      // What the store writes: each location once, in the app's order.
      if (valid.locations.length !== board.locations.length) throw new Error('invalid board locations');
      if (valid.locations.some((location, index) => board.locations[index] !== location)) {
        throw new Error('invalid board locations');
      }
      boardIds.add(board.id);
    } catch {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: boards contains an invalid record.`
      );
    }
  }
}

function validatePersistedRepositoryReferences(state: StoreState): void {
  const repositoryIds = new Set<string>();
  for (const repository of state.repositories) {
    if (
      typeof repository.id !== 'string' ||
      !repository.id ||
      repositoryIds.has(repository.id) ||
      typeof repository.path !== 'string' ||
      !repository.path ||
      !['FOLDER', 'DESIGN_MANAGED'].includes(repository.kind) ||
      !['AVAILABLE', 'MISSING', 'INVALID', 'DISCONNECTED'].includes(repository.status)
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: repositories contains an invalid record.`
      );
    }
    repositoryIds.add(repository.id);
  }
  if (
    state.tasks.some(
      (task) =>
        !repositoryIds.has(task.repositoryId) ||
        !Array.isArray(task.forkedAlternativeTaskIds) ||
        !task.forkedAlternativeTaskIds.every((taskId) => typeof taskId === 'string')
    ) ||
    state.worktrees.some((worktree) => !repositoryIds.has(worktree.repositoryId))
  ) {
    throw new Error(
      `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: a task or worktree references an unknown repository.`
    );
  }
}

function validatePersistedDesignRelationships(state: StoreState, withRuntime: boolean): void {
  const tasks = new Map(state.tasks.map((task) => [task.id, task]));
  const repositories = new Map(
    state.repositories.map((repository) => [repository.id, repository])
  );
  const artifacts = indexUniqueRecords(state.artifacts, 'artifacts');
  const attachments = indexUniqueRecords(state.attachments, 'attachments');
  const runs = indexUniqueRecords(state.runs, 'runs');
  const references = indexUniqueRecords(state.designReferences, 'designReferences');
  const turns = indexUniqueRecords(state.designTurns, 'designTurns');
  const revisions = indexUniqueRecords(state.designRevisions, 'designRevisions');
  const sourceActions = indexUniqueRecords(
    state.designSourceActions,
    'designSourceActions'
  );
  const designRunsByGeneration = new Map<string, RunRecord[]>();

  for (const task of state.tasks) {
    const repository = repositories.get(task.repositoryId);
    const copiedDesign =
      task.sourceDesignId !== undefined &&
      task.sourceDesignRevisionId !== undefined;
    if (
      task.kind === 'DESIGN' &&
      (!repository ||
        !['READY', 'ARCHIVED'].includes(task.workflowPhase) ||
        task.completionPolicy !== 'MANUAL' ||
        !hasDesignRuntimeSettings(task.runtimeId, task.agentSettings) ||
        ((task.sourceDesignId === undefined) !==
          (task.sourceDesignRevisionId === undefined)) ||
        (!state.designTurns.some((turn) => turn.designId === task.id) &&
          !copiedDesign))
    ) {
      invalidPersistedRelationship('Design task ownership');
    }
    if (
      task.kind !== 'DESIGN' &&
      (task.sourceDesignId !== undefined || task.sourceDesignRevisionId !== undefined)
    ) {
      invalidPersistedRelationship('copied Design task ownership');
    }
    if (copiedDesign) {
      const sourceTask = tasks.get(task.sourceDesignId!);
      const sourceRevision = revisions.get(task.sourceDesignRevisionId!);
      if (
        (sourceTask && sourceTask.kind !== 'DESIGN') ||
        (sourceRevision && sourceRevision.designId !== task.sourceDesignId)
      ) {
        invalidPersistedRelationship('copied Design source ownership');
      }
    }
    if (task.designPreviewTarget !== undefined) {
      if (task.kind !== 'DESIGN' || !isWorkRepository(repository)) invalidPersistedRelationship('Design application target');
      validateDesignPreviewTarget(task.designPreviewTarget);
    }
    if (task.acceptedWorkspaceSnapshotId !== undefined) {
      const accepted = state.gitSnapshots.find((item) => item.id === task.acceptedWorkspaceSnapshotId);
      if (task.kind !== 'DESIGN' || !accepted || accepted.taskId !== task.id ||
          accepted.worktreeId !== task.currentWorktreeId || accepted.iterationId !== task.currentIterationId) {
        invalidPersistedRelationship('accepted Design workspace observation');
      }
    }
    if (task.kind === 'DESIGN' && isWorkRepository(repository) &&
        state.worktrees.some((item) => item.taskId === task.id && item.ownership !== 'MANAGED')) {
      invalidPersistedRelationship('Design managed worktree');
    }
    if (task.kind === 'NORMAL' && !isWorkRepository(repository)) {
      invalidPersistedRelationship('normal task repository ownership');
    }
  }
  for (const repository of state.repositories) {
    if (repository.kind !== 'DESIGN_MANAGED') continue;
    const owners = state.tasks.filter((task) => task.repositoryId === repository.id);
    if (owners.length < 1 || owners.some((owner) => owner.kind !== 'DESIGN')) {
      invalidPersistedRelationship('managed Design repository ownership');
    }
  }

  // A Design's only detached work is its Preview conversation, which may use another runtime and model.
  const sessionsById = new Map(state.agentSessions.map((session) => [session.id, session]));
  const designPreviewLineage = (session: AgentSessionRecord | undefined) =>
    session !== undefined && belongsToDetachedLineage(session, sessionsById, (role) => role === 'PREVIEW');
  for (const session of state.agentSessions) {
    const task = tasks.get(session.taskId);
    if (
      task?.kind === 'DESIGN' &&
      !designPreviewLineage(session) &&
      (!hasDesignRuntimeSettings(task.runtimeId, session.requestedSettings) ||
        hasContradictoryDesignRuntime(task.runtimeId, session.observedSettings))
    ) {
      invalidPersistedRelationship('Design session execution policy');
    }
  }

  for (const run of state.runs) {
    const task = tasks.get(run.taskId);
    if (!task) continue;
    const runSession = sessionsById.get(run.sessionId);
    if (
      task.kind === 'DESIGN' &&
      !designPreviewLineage(runSession) &&
      (!hasDesignRuntimeSettings(task.runtimeId, run.requestedSettings) ||
        hasContradictoryDesignRuntime(task.runtimeId, run.observedSettings))
    ) {
      invalidPersistedRelationship('Design Run execution policy');
    }
    if (run.mode === 'DESIGN') {
      const turn = run.generationKey ? turns.get(run.generationKey) : undefined;
      const key = `${run.taskId}:${run.generationKey ?? ''}`;
      if (
        task.kind !== 'DESIGN' ||
        !turn ||
        turn.designId !== task.id
      ) {
        invalidPersistedRelationship('Design Run generation ownership');
      }
      const generationRuns = designRunsByGeneration.get(key) ?? [];
      generationRuns.push(run);
      designRunsByGeneration.set(key, generationRuns);
    } else if (task.kind === 'DESIGN' && run.origin !== 'PROVIDER_SUBAGENT' &&
        !(run.mode === 'PREVIEW' && runSession?.role === 'PREVIEW')) {
      invalidPersistedRelationship('Design Run mode');
    }
  }
  for (const generationRuns of designRunsByGeneration.values()) {
    if (generationRuns.length === 1) continue;
    const generationRunIds = new Map(
      generationRuns.map((run) => [run.id, run])
    );
    const roots = generationRuns.filter((run) => !run.retryOfRunId);
    const childByParentRunId = new Map<string, RunRecord>();
    if (roots.length !== 1) {
      invalidPersistedRelationship('Design Run generation ownership');
    }
    for (const run of generationRuns) {
      if (!run.retryOfRunId) continue;
      const retried = generationRunIds.get(run.retryOfRunId);
      if (
        !retried ||
        retried.status !== 'FAILED' ||
        retried.providerTurnId !== undefined ||
        retried.sessionId === run.sessionId ||
        childByParentRunId.has(retried.id)
      ) {
        invalidPersistedRelationship('Design Run generation ownership');
      }
      childByParentRunId.set(retried.id, run);
    }
    const visited = new Set<string>();
    let current = roots[0]!;
    while (!visited.has(current.id)) {
      visited.add(current.id);
      const child = childByParentRunId.get(current.id);
      if (!child) break;
      current = child;
    }
    const turn = turns.get(current.generationKey ?? '');
    if (
      visited.size !== generationRuns.length ||
      (turn?.runId !== undefined && turn.runId !== current.id)
    ) {
      invalidPersistedRelationship('Design Run generation ownership');
    }
  }

  const turnsByDesign = new Map<string, DesignTurn[]>();
  for (const turn of state.designTurns) {
    const design = tasks.get(turn.designId);
    if (design?.kind !== 'DESIGN') {
      invalidPersistedRelationship('Design turn owner');
    }
    const hasValidMessageLineage =
      turn.messageSource === 'TASK_PROMPT'
        ? design.sourceDesignId === undefined &&
          turn.order === 1 &&
          turn.messageArtifactId === undefined &&
          turn.clientMessageId === design.creationToken
        : turn.order >= 1 &&
          turn.messageArtifactId !== undefined &&
          (design.sourceDesignId !== undefined || turn.order > 1);
    if (
      !hasValidMessageLineage ||
      new Set(turn.referenceIds).size !== turn.referenceIds.length ||
      (turn.attachmentDraftId !== undefined &&
        !turn.referenceIds.some(
          (referenceId) =>
            references.get(referenceId)?.sourceDraftId === turn.attachmentDraftId
        ))
    ) {
      invalidPersistedRelationship('Design turn lineage');
    }
    const ownerTurns = turnsByDesign.get(turn.designId) ?? [];
    if (
      ownerTurns.some(
        (existing) =>
          existing.clientMessageId === turn.clientMessageId ||
          existing.order === turn.order
      )
    ) {
      invalidPersistedRelationship('Design turn ordering');
    }
    ownerTurns.push(turn);
    turnsByDesign.set(turn.designId, ownerTurns);

    if (turn.messageArtifactId) {
      assertTaskArtifact(
        artifacts,
        turn.designId,
        turn.messageArtifactId,
        'design-message',
        'Design message artifact ownership'
      );
    }
    if (
      turn.referenceIds.some((referenceId) => {
        const reference = references.get(referenceId);
        return !reference || reference.designId !== turn.designId;
      })
    ) {
      invalidPersistedRelationship('Design turn reference ownership');
    }
    if (withRuntime && turn.runId) {
      const run = runs.get(turn.runId);
      if (
        !run ||
        run.taskId !== turn.designId ||
        run.mode !== 'DESIGN' ||
        run.generationKey !== turn.id
      ) {
        invalidPersistedRelationship('Design turn Run ownership');
      }
    }
    if (withRuntime) {
      validatePersistedDesignCheckpoint(state, design, turn, runs.get(turn.runId ?? ''));
    }
  }
  for (const ownerTurns of turnsByDesign.values()) {
    const orders = ownerTurns.map((turn) => turn.order).sort((a, b) => a - b);
    const unsettled = ownerTurns.filter((turn) => turn.outcome === undefined);
    if (
      orders.some((order, index) => order !== index + 1) ||
      unsettled.filter((turn) => turn.runId !== undefined).length > 1 ||
      unsettled.filter((turn) => turn.runId === undefined).length >
        DESIGN_LIMITS.queuedTurns
    ) {
      invalidPersistedRelationship('Design turn sequence');
    }
  }

  for (const reference of state.designReferences) {
    const design = tasks.get(reference.designId);
    const attachment = attachments.get(reference.attachmentId);
    if (
      design?.kind !== 'DESIGN' ||
      !attachment ||
      attachment.taskId !== design.id ||
      (reference.projectAssetPath !== undefined &&
        !isSafeDesignProjectPath(reference.projectAssetPath)) ||
      (withRuntime &&
        reference.firstDeliveredAt !== undefined &&
        !state.designTurns.some((turn) => {
          if (!turn.referenceIds.includes(reference.id) || !turn.runId) return false;
          const run = runs.get(turn.runId);
          return run?.attachmentSubmissions?.some(
            (submission) =>
              submission.attachmentId === reference.attachmentId &&
              submission.submittedAt === reference.firstDeliveredAt
          );
        }))
    ) {
      invalidPersistedRelationship('Design reference ownership');
    }
  }
  for (const attachment of state.attachments) {
    const task = tasks.get(attachment.taskId);
    if (task?.kind !== 'DESIGN') continue;
    if (
      state.designReferences.filter(
        (reference) => reference.attachmentId === attachment.id
      ).length !== 1
    ) {
      invalidPersistedRelationship('Design attachment reference ownership');
    }
  }

  const revisionsByDesign = new Map<string, DesignRevision[]>();
  for (const revision of state.designRevisions) {
    const design = tasks.get(revision.designId);
    if (design?.kind !== 'DESIGN') {
      invalidPersistedRelationship('Design revision ownership');
    }
    const ownerRevisions = revisionsByDesign.get(revision.designId) ?? [];
    if (ownerRevisions.some((existing) => existing.ordinal === revision.ordinal)) {
      invalidPersistedRelationship('Design revision identity');
    }
    if (revision.changeSource === 'AGENT_TURN') {
      const turn = turns.get(revision.turnId);
      const run = runs.get(revision.runId);
      if (
        !turn ||
        turn.designId !== design.id ||
        turn.outcome !== 'READY' ||
        (withRuntime &&
          (!run ||
            run.taskId !== design.id ||
            run.id !== turn.runId ||
            run.mode !== 'DESIGN')) ||
        ownerRevisions.some(
          (existing) =>
            existing.changeSource === 'AGENT_TURN' &&
            (existing.turnId === revision.turnId || existing.runId === revision.runId)
        )
      ) {
        invalidPersistedRelationship('Design agent revision ownership');
      }
    } else if (revision.changeSource === 'RESTORE') {
      const sourceRevision = revisions.get(revision.sourceRevisionId);
      if (
        !sourceRevision ||
        sourceRevision.designId !== design.id ||
        sourceRevision.ordinal >= revision.ordinal ||
        state.designRevisions.some(
          (candidate) =>
            candidate.id !== revision.id &&
            candidate.changeSource === 'RESTORE' &&
            candidate.designId === revision.designId &&
            candidate.clientActionId === revision.clientActionId
        )
      ) {
        invalidPersistedRelationship('Design restore revision ownership');
      }
    } else if (
      revision.ordinal !== 1 ||
      !design.sourceDesignId ||
      !design.sourceDesignRevisionId
    ) {
      invalidPersistedRelationship('Design duplicate revision ownership');
    }
    ownerRevisions.push(revision);
    revisionsByDesign.set(revision.designId, ownerRevisions);
  }

  const sourceActionClientIds = new Set<string>();
  for (const action of sourceActions.values()) {
    const design = tasks.get(action.designId);
    const sourceRevision = revisions.get(action.sourceRevisionId);
    if (
      design?.kind !== 'DESIGN' ||
      !sourceRevision ||
      sourceRevision.designId !== design.id ||
      sourceActionClientIds.has(action.clientActionId)
    ) {
      invalidPersistedRelationship('Design source action ownership');
    }
    sourceActionClientIds.add(action.clientActionId);
    if (action.kind === 'DUPLICATE') {
      const target = tasks.get(action.targetDesignId);
      if (
        target?.kind !== 'DESIGN' ||
        target.sourceDesignId !== design.id ||
        target.sourceDesignRevisionId !== sourceRevision.id ||
        target.creationToken !== action.clientActionId
      ) {
        invalidPersistedRelationship('Design duplicate action ownership');
      }
    }
  }
  for (const ownerRevisions of revisionsByDesign.values()) {
    const ordinals = ownerRevisions
      .map((revision) => revision.ordinal)
      .sort((a, b) => a - b);
    if (ordinals.some((ordinal, index) => ordinal !== index + 1)) {
      invalidPersistedRelationship('Design revision sequence');
    }
  }

  for (const generation of state.previewGenerations) {
    if (generation.source.type !== 'EXACT_COMMIT') continue;
    const task = tasks.get(generation.taskId);
    const repository = repositories.get(generation.source.repositoryId);
    const revision = generation.source.designRevisionId
      ? revisions.get(generation.source.designRevisionId)
      : undefined;
    if (
      task?.kind !== 'DESIGN' ||
      repository?.id !== task.repositoryId ||
      (generation.routingState === 'ACTIVE' &&
        generation.state === 'READY' &&
        !revision) ||
      (revision &&
        (revision.designId !== task.id ||
          revision.commitSha !== generation.source.commitSha))
    ) {
      invalidPersistedRelationship('Design Preview source ownership');
    }
  }
}

/**
 * A Design's Preview conversation, kept apart from its Design turns like a task's Preview.
 * Only its most recent turns are projected, matching the Design detail's bounded history.
 */
function projectDesignPreviewConversation(state: StoreState, designId: string): ConversationRecords {
  const runs = state.runs
    .filter((run) => run.taskId === designId && run.mode === 'PREVIEW')
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .slice(-DESIGN_PREVIEW_AGENT_RUN_LIMIT);
  const runIds = new Set(runs.map((run) => run.id));
  const ofRuns = <T extends { taskId: string; runId?: string }>(records: readonly T[]) =>
    records.filter((record) => record.taskId === designId && runIds.has(record.runId ?? ''));
  const chats = state.chats.filter((chat) => chat.taskId === designId && chat.kind === 'PREVIEW');
  const chatIds = new Set(chats.map((chat) => chat.id));
  return {
    runs,
    items: ofRuns(state.agentItems),
    chats,
    messages: state.chatMessages.filter((message) =>
      chatIds.has(message.chatId) && (!message.runId || runIds.has(message.runId) || message.state !== 'READ')),
    interactions: ofRuns(state.interactionRequests),
    sessions: state.agentSessions.filter((session) => session.taskId === designId && session.role === 'PREVIEW'),
    plans: ofRuns(state.agentPlanRevisions)
  };
}

const DESIGN_PREVIEW_AGENT_RUN_LIMIT = 20;

function hasDesignRuntimeSettings(
  runtimeId: string,
  settings: AgentExecutionSettings
): boolean {
  return settings.runtimeId === runtimeId;
}

function hasContradictoryDesignRuntime(
  runtimeId: string,
  settings: AgentExecutionSettings | undefined
): boolean {
  return settings?.runtimeId !== undefined && settings.runtimeId !== runtimeId;
}

function validatePersistedDesignCheckpoint(
  state: StoreState,
  design: Task,
  turn: DesignTurn,
  run: RunRecord | undefined
): void {
  const checkpoint = turn.checkpoint;
  if (turn.outcome !== undefined) {
    if (checkpoint || turn.finalOpenedCandidate) {
      invalidPersistedRelationship('settled Design turn checkpoint');
    }
    return;
  }
  if (!checkpoint) invalidPersistedRelationship('unsettled Design turn checkpoint');
  if (checkpoint.boundary === 'QUEUED') {
    if (turn.runId) invalidPersistedRelationship('queued Design turn Run link');
    return;
  }
  if (!run) invalidPersistedRelationship('Design checkpoint Run ownership');
  if (turn.finalOpenedCandidate) {
    const opened = turn.finalOpenedCandidate;
    const source = opened.source;
    const worktree = state.worktrees.find(
      (candidate) =>
        candidate.id === source.worktreeId &&
        candidate.id === design.currentWorktreeId &&
        candidate.taskId === design.id &&
        candidate.repositoryId === design.repositoryId &&
        candidate.branchName === source.branchName
    );
    const generation = state.previewGenerations.find(
      (candidate) => candidate.id === opened.previewGenerationId
    );
    if (
      source.repositoryId !== design.repositoryId ||
      !worktree ||
      !generation ||
      generation.taskId !== design.id ||
      generation.source.type !== 'EXACT_COMMIT' ||
      generation.source.repositoryId !== design.repositoryId ||
      generation.source.commitSha !== source.candidateCommitSha ||
      generation.source.designRevisionId !== undefined ||
      !(
        (generation.state === 'READY' && generation.routingState === 'CANDIDATE') ||
        generation.state === 'STOPPING' ||
        generation.state === 'STOPPED' ||
        generation.state === 'FAILED' ||
        generation.state === 'CLEANUP_INCOMPLETE'
      )
    ) {
      invalidPersistedRelationship('opened Design candidate ownership');
    }
  }
  if (checkpoint.boundary === 'RUN_LINKED') return;
  if (checkpoint.boundary === 'POST_RUN_EVIDENCE_RECORDED') {
    const snapshot = state.gitSnapshots.find(
      (candidate) =>
        candidate.id === checkpoint.gitSnapshotId &&
        candidate.taskId === design.id &&
        candidate.worktreeId === design.currentWorktreeId &&
        candidate.id === run.afterGitSnapshotId
    );
    if (!snapshot) invalidPersistedRelationship('Design checkpoint Git evidence ownership');
    return;
  }
  if (checkpoint.boundary === 'PREVIEW_CANDIDATE_READY') {
    const generation = state.previewGenerations.find(
      (candidate) => candidate.id === checkpoint.previewGenerationId
    );
    if (!generation) return;
    const sourceMatches =
      generation.taskId === design.id &&
      generation.source.type === 'EXACT_COMMIT' &&
      generation.source.repositoryId === design.repositoryId &&
      generation.source.commitSha === checkpoint.commitSha &&
      generation.source.designRevisionId === undefined;
    const readyCandidate =
      generation.state === 'READY' && generation.routingState === 'CANDIDATE';
    const unavailableCandidate =
      generation.state === 'STOPPED' || generation.state === 'FAILED';
    if (!sourceMatches || (!readyCandidate && !unavailableCandidate)) {
      invalidPersistedRelationship('Design checkpoint Preview ownership');
    }
    return;
  }

  const source = checkpoint.source;
  const worktree = state.worktrees.find(
    (candidate) =>
      candidate.id === source.worktreeId &&
      candidate.id === design.currentWorktreeId &&
      candidate.taskId === design.id &&
      candidate.repositoryId === design.repositoryId &&
      candidate.branchName === source.branchName
  );
  if (source.repositoryId !== design.repositoryId || !worktree) {
    invalidPersistedRelationship('Design checkpoint source ownership');
  }
}

function assertServerRuntime(
  state: StoreState,
  runtimeId: string,
  serverInstanceId: string,
  label: string
): void {
  const server = state.agentServers.find(
    (candidate) => candidate.id === serverInstanceId
  );
  if (!server || server.runtimeId !== runtimeId) {
    throw new Error(`${label} server runtime ownership is inconsistent.`);
  }
}

function assertProtocolReferenceRuntime(
  state: StoreState,
  runtimeId: string,
  reference: AgentProtocolMessageReference,
  label: string
): void {
  assertServerRuntime(state, runtimeId, reference.serverInstanceId, label);
}

function isRuntimeId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function validatePersistedTaskCreationMetadata(state: StoreState): void {
  const tokens = new Set<string>();
  for (const task of state.tasks) {
    const token = task.creationToken;
    const fingerprint = task.creationRequestFingerprint;
    const hasToken = token !== undefined;
    const hasFingerprint = fingerprint !== undefined;
    if (!hasToken && !hasFingerprint) {
      continue;
    }
    if (
      !hasToken ||
      !hasFingerprint ||
      !isTaskCreationToken(token) ||
      typeof fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(fingerprint) ||
      tokens.has(token) ||
      task.forkedFromTaskId !== undefined ||
      task.forkedFromRunId !== undefined
    ) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: tasks contains invalid creation retry metadata.`
      );
    }
    tokens.add(token);
  }
}

function validatePersistedAttachments(state: StoreState): void {
  const taskIds = new Set(state.tasks.map((task) => task.id));
  const attachmentIds = new Set<string>();
  const byTask = new Map<string, TaskAttachmentRecord[]>();
  for (const attachment of state.attachments) {
    if (!taskIds.has(attachment.taskId) || attachmentIds.has(attachment.id)) {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: attachments contains an invalid record.`
      );
    }
    attachmentIds.add(attachment.id);
    byTask.set(attachment.taskId, [
      ...(byTask.get(attachment.taskId) ?? []),
      attachment
    ]);
  }
  for (const [taskId, attachments] of byTask) {
    try {
      validateTaskAttachmentRecords(attachments, taskId);
      if (state.tasks.find((task) => task.id === taskId)?.kind === 'DESIGN' &&
          (attachments.length > ATTACHMENT_MAX_COUNT ||
           attachments.reduce((total, file) => total + file.byteCount, 0) > ATTACHMENT_MAX_TOTAL_BYTES)) {
        throw new Error('Design reference collection exceeds its limits.');
      }
    } catch {
      throw new Error(
        `Task Monki store schema ${TASK_STORE_SCHEMA_VERSION} is invalid: attachments contains an invalid record.`
      );
    }
  }
}

function removeTaskLink(task: Task, deletedTaskId: string, now: string): Task {
  const forkedAlternativeTaskIds = task.forkedAlternativeTaskIds.filter(
    (alternativeTaskId) => alternativeTaskId !== deletedTaskId
  );
  const removedAlternative =
    forkedAlternativeTaskIds.length !== task.forkedAlternativeTaskIds.length;
  const removedSource = task.forkedFromTaskId === deletedTaskId;

  if (!removedAlternative && !removedSource) {
    return task;
  }

  return {
    ...task,
    forkedAlternativeTaskIds,
    forkedFromTaskId: removedSource ? undefined : task.forkedFromTaskId,
    forkedFromRunId: removedSource ? undefined : task.forkedFromRunId,
    updatedAt: now
  };
}

function eventBelongsToDeletedTask(
  event: DomainEvent,
  taskId: string,
  ids: {
    runIds: Set<string>;
    sessionIds: Set<string>;
    worktreeIds: Set<string>;
  }
): boolean {
  if (event.taskId === taskId) {
    return true;
  }
  if (event.runId && ids.runIds.has(event.runId)) {
    return true;
  }
  if (event.agentSessionId && ids.sessionIds.has(event.agentSessionId)) {
    return true;
  }
  if (event.worktreeId && ids.worktreeIds.has(event.worktreeId)) {
    return true;
  }
  return false;
}

export interface ChatFacts {
  tasks: readonly Task[];
  repositories: readonly Repository[];
  worktrees: readonly WorktreeRecord[];
  chats: readonly Chat[];
  messages: readonly ChatMessage[];
  runs: readonly RunRecord[];
  /** Requests that wait for an answer. */
  asking: readonly InteractionRequestRecord[];
}

function clone<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function projectDesignListItem(state: StoreState, task: Task): DesignListItem {
  const turns = state.designTurns
    .filter((turn) => turn.designId === task.id)
    .sort((left, right) => left.order - right.order);
  const latestTurn = turns.at(-1);
  const currentTurn = turns.find((turn) => turn.outcome === undefined) ?? latestTurn;
  const latestRevision = state.designRevisions
    .filter((revision) => revision.designId === task.id)
    .sort((left, right) => left.ordinal - right.ordinal)
    .at(-1);
  const runId = currentTurn?.runId;
  const run = runId
    ? state.runs.find((candidate) => candidate.id === runId)
    : undefined;
  const needsInput = state.interactionRequests.some(
    (interaction) =>
      interaction.taskId === task.id &&
      (interaction.status === 'PENDING' || interaction.status === 'RESPONDING')
  );
  const activeRun =
    run &&
    [
      'QUEUED',
      'STARTING',
      'RUNNING',
      'AWAITING_APPROVAL',
      'AWAITING_USER_INPUT',
      'INTERRUPTING',
      'RECOVERY_REQUIRED'
    ].includes(run.status);
  const sourceAction = state.designSourceActions.find(
    (action) =>
      action.designId === task.id ||
      (action.kind === 'DUPLICATE' && action.targetDesignId === task.id)
  );
  const currentPreview = selectCurrentDesignPreview(state, task.id, latestRevision);
  const previewNeedsRestart = Boolean(
    latestRevision &&
      !(
        currentPreview?.state === 'READY' &&
        currentPreview.routingState === 'ACTIVE'
      )
  );
  const status: DesignListItem['status'] = task.workflowPhase === 'ARCHIVED'
    ? 'ARCHIVED'
    : sourceAction?.failureReason
      ? 'NEEDS_ATTENTION'
      : needsInput
        ? 'NEEDS_INPUT'
        : (currentTurn?.runId && !currentTurn.outcome) || activeRun
          ? latestRevision ? 'UPDATING' : 'STARTING'
          : (currentTurn && !currentTurn.runId && !currentTurn.outcome &&
              isWorkRepository(state.repositories.find((repository) => repository.id === task.repositoryId))) ||
        currentTurn?.outcome === 'FAILED' ||
        currentTurn?.outcome === 'NEEDS_ATTENTION' ||
        (currentTurn?.outcome === 'CANCELED' && !latestRevision) ||
        previewNeedsRestart
      ? 'NEEDS_ATTENTION'
      : sourceAction || (currentTurn && currentTurn.outcome === undefined)
        ? latestRevision
          ? 'UPDATING'
          : 'STARTING'
        : latestRevision
          ? 'READY'
          : 'STARTING';
  const updatedAt = [
    task.createdAt,
    latestTurn?.settledAt,
    latestTurn?.createdAt,
    latestRevision?.createdAt,
    run?.lastEventAt,
    run?.endedAt
  ]
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1)!;
  const chat = state.chats.find((candidate) => candidate.id === task.id);
  const worksIn = isWorkRepository(state.repositories.find((repository) => repository.id === task.repositoryId));
  const worktree = state.worktrees.find((candidate) => candidate.id === task.currentWorktreeId);
  const ended = latestTurn?.settledAt;
  const unread = Boolean(ended && (!chat?.readAt || ended > chat.readAt));
  const failed = latestTurn?.outcome === 'FAILED' || latestTurn?.outcome === 'NEEDS_ATTENTION';
  const asks = needsInput ? state.interactionRequests.find((request) => request.taskId === task.id && request.status === 'PENDING') : undefined;
  return {
    id: task.id,
    title: task.title,
    runtimeId: task.runtimeId,
    ...(worksIn ? { repositoryId: task.repositoryId } : {}),
    ...(worksIn && worktree?.status === 'PRESENT' ? { worktree: true } : {}),
    status,
    latestRevision,
    updatedAt,
    unread,
    answered: Boolean(ended),
    ...(asks ? askedFor(asks) : failed && unread ? { needs: 'FAILED' } : {}),
    ...(failed ? { failed: true } : {}),
    ...(chat?.pinned ? { pinned: chat.pinned } : {})
  };
}

/** What the person had given to a task's chat when this turn ended: nothing that came later, was set aside, or belongs to a side chat. */
function filesUntil(state: StoreState, task: Task, run: RunRecord): TaskAttachmentRecord[] {
  const began = new Map(state.runs.filter((item) => item.taskId === task.id).map((item) => [item.id, item.startedAt]));
  const said = saidInChat(state, task.id).said.filter((message) => {
    const at = message.runId ? began.get(message.runId) : undefined;
    return at !== undefined && at <= run.startedAt;
  });
  const ids = filesSaid({ task, chats: state.chats, chatMessages: state.chatMessages }, { said, whole: false });
  return state.attachments.filter((file) => file.taskId === task.id && ids.has(file.id)).sort((left, right) => left.ordinal - right.ordinal);
}

type ReadDesignMessage = (artifact: ArtifactRecord) => Promise<string>;

async function projectDesignConversationPage(
  state: StoreState,
  task: Task,
  input: Pick<ListDesignConversationRequest, 'beforeCursor' | 'limit'>,
  readMessage: ReadDesignMessage
): Promise<DesignConversationPage> {
  const limit = input.limit ?? DESIGN_LIMITS.transcriptPageSize;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > DESIGN_LIMITS.transcriptPageSize
  ) {
    throw new Error('Design conversation page limit is invalid.');
  }
  const beforeOrder = decodeDesignConversationCursor(input.beforeCursor);
  const allTurns = state.designTurns
    .filter(
      (turn) =>
        turn.designId === task.id &&
        (beforeOrder === undefined || turn.order < beforeOrder)
    )
    .sort((left, right) => left.order - right.order);
  const turns = allTurns.slice(-limit);
  const entries = await Promise.all(
    turns.map((turn) => projectDesignConversationEntry(state, task, turn, readMessage))
  );
  return {
    entries,
    chat: projectDesignChat(state, task, entries),
    ...(allTurns.length > turns.length && turns[0]
      ? { previousCursor: encodeDesignConversationCursor(turns[0].order) }
      : {})
  };
}

/** Whether a Design's name, repository, or a word in its chat holds what the person looks for. */
async function designHolds(state: StoreState, task: Task, words: string, readMessage: ReadDesignMessage): Promise<boolean> {
  const holds = (text: string | undefined) => Boolean(text?.toLocaleLowerCase().includes(words));
  const repository = state.repositories.find((candidate) => candidate.id === task.repositoryId);
  if (holds(task.title) || holds(task.prompt) || (isWorkRepository(repository) && holds(repository?.name))) return true;
  for (const turn of state.designTurns.filter((candidate) => candidate.designId === task.id)) {
    if (holds(state.runs.find((run) => run.id === turn.runId)?.finalMessage)) return true;
    const message = state.artifacts.find((artifact) => artifact.id === turn.messageArtifactId);
    if (message && holds(await readMessage(message))) return true;
  }
  return false;
}

async function projectDesignConversationEntry(
  state: StoreState,
  task: Task,
  turn: DesignTurn,
  readMessage: ReadDesignMessage
): Promise<DesignConversationEntry> {
  const run = turn.runId
    ? state.runs.find((candidate) => candidate.id === turn.runId)
    : undefined;
  const artifact = turn.messageArtifactId
    ? state.artifacts.find((candidate) => candidate.id === turn.messageArtifactId)
    : undefined;
  return {
    turn,
    userMessage:
      turn.messageSource === 'TASK_PROMPT'
        ? task.prompt
        : artifact
          ? await readMessage(artifact)
          : '',
    assistantMessage: run?.finalMessage,
    readyRevision:
      turn.outcome === 'READY'
        ? state.designRevisions.find(
            (revision) =>
              revision.designId === task.id &&
              revision.changeSource === 'AGENT_TURN' &&
              revision.turnId === turn.id
          )
        : undefined
  };
}

/** A Design's turns as the chat they are: each opened by the person's message, with what its agent did and asked. */
function projectDesignChat(state: StoreState, task: Task, entries: readonly DesignConversationEntry[]): ConversationRecords {
  const wanted = new Set(entries.flatMap(({ turn }) => (turn.runId ? [turn.runId] : [])));
  const runs = state.runs.filter((run) => wanted.has(run.id)).map((run) => ({ ...run, chatId: task.id }));
  const runIds = new Set(runs.map((run) => run.id));
  const sessionIds = new Set(runs.map((run) => run.sessionId));
  const files = new Map(state.designReferences.filter((reference) => reference.designId === task.id).map((reference) => [reference.id, reference.attachmentId]));
  const messages = entries.flatMap(({ turn, userMessage }): ChatMessage[] => {
    const started = turn.runId !== undefined && runIds.has(turn.runId);
    if (turn.outcome === 'CANCELED' && !started) return [];
    return [{
      id: turn.id, chatId: task.id, taskId: task.id, order: turn.order, text: userMessage, delivery: 'AFTER_TURN',
      state: started ? 'READ' : turn.outcome === undefined ? 'WAITING' : 'NOT_SENT',
      attachmentIds: turn.referenceIds.flatMap((id) => files.get(id) ?? []),
      ...(turn.runId ? { runId: turn.runId } : {}), ...(!started && turn.failureReason ? { detail: turn.failureReason } : {}),
      createdAt: turn.createdAt, updatedAt: turn.settledAt ?? turn.createdAt
    }];
  });
  const items: AgentItemRecord[] = [];
  let room: number = DESIGN_LIMITS.activityBytes;
  // The newest first, and those of one moment in the order in which they came.
  for (const item of state.agentItems.filter((candidate) => runIds.has(candidate.runId)).sort((left, right) => left.createdAt.localeCompare(right.createdAt)).reverse()) {
    room -= JSON.stringify(item).length;
    if (room < 0) break;
    items.push(item);
  }
  return {
    runs, messages, items: items.reverse(),
    chats: [state.chats.find((chat) => chat.id === task.id) ?? mainChat(task)],
    interactions: state.interactionRequests.filter((request) => runIds.has(request.runId)),
    sessions: state.agentSessions.filter((session) => sessionIds.has(session.id)),
    plans: state.agentPlanRevisions.filter((plan) => runIds.has(plan.runId))
  };
}

async function projectDesignReadyContext(
  state: StoreState,
  task: Task,
  revisions: readonly DesignRevision[],
  readMessage: ReadDesignMessage
): Promise<DesignDetailSnapshot['readyContext']> {
  return Promise.all(
    revisions.slice(-DESIGN_LIMITS.readyContextEntries).map(async (revision) => {
      const sourceRevision = resolveSourceReadyRevision(state, task, revision);
      return {
        revision,
        userRequest: sourceRevision
          ? await readDesignRevisionRequest(state, sourceRevision, readMessage)
          : undefined,
        sourceRevisionOrdinal:
          revision.changeSource === 'RESTORE'
            ? state.designRevisions.find(
                (candidate) => candidate.id === revision.sourceRevisionId
              )?.ordinal
            : undefined
      };
    })
  );
}

function resolveSourceReadyRevision(
  state: StoreState,
  task: Task,
  revision: DesignRevision
): DesignRevision | undefined {
  let current: DesignRevision | undefined = revision;
  const visited = new Set<string>();
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.changeSource === 'AGENT_TURN') return current;
    if (current.changeSource === 'RESTORE') {
      const sourceRevisionId: string = current.sourceRevisionId;
      current = state.designRevisions.find(
        (candidate) => candidate.id === sourceRevisionId
      );
      continue;
    }
    current = task.sourceDesignRevisionId
      ? state.designRevisions.find(
          (candidate) => candidate.id === task.sourceDesignRevisionId
        )
      : undefined;
  }
  return undefined;
}

async function readDesignRevisionRequest(
  state: StoreState,
  revision: DesignRevision,
  readMessage: ReadDesignMessage
): Promise<string | undefined> {
  if (revision.changeSource !== 'AGENT_TURN') return undefined;
  const turn = state.designTurns.find(
    (candidate) => candidate.id === revision.turnId
  );
  const task = state.tasks.find((candidate) => candidate.id === revision.designId);
  if (!turn || !task) return undefined;
  if (turn.messageSource === 'TASK_PROMPT') return task.prompt;
  const artifact = turn.messageArtifactId
    ? state.artifacts.find((candidate) => candidate.id === turn.messageArtifactId)
    : undefined;
  return artifact ? readMessage(artifact) : undefined;
}

/** A conversation page's cursor: the page before it ends just before the turn of `order`. */
function encodeDesignConversationCursor(order: number): string {
  return Buffer.from(`order:${order}`, 'utf8').toString('base64url');
}

function decodeDesignConversationCursor(cursor: string | undefined): number | undefined {
  if (!cursor) return undefined;
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const match = /^order:(\d+)$/u.exec(decoded);
  const order = match ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(order) || order < 1) {
    throw new Error('Design conversation cursor is invalid.');
  }
  return order;
}

function selectCurrentDesignPreview(
  state: StoreState,
  designId: string,
  latestRevision: DesignRevision | undefined
): PreviewGenerationRecord | undefined {
  if (!latestRevision) return undefined;
  const matching = state.previewGenerations
    .filter(
      (generation) =>
        generation.taskId === designId &&
        generation.source.type === 'EXACT_COMMIT' &&
        generation.source.designRevisionId !== undefined
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return (
    matching.find(
      (generation) =>
        generation.routingState === 'ACTIVE' && generation.state === 'READY'
    ) ?? matching.find(
      (generation) =>
        generation.source.type === 'EXACT_COMMIT' &&
        generation.source.designRevisionId === latestRevision.id
    )
  );
}

function projectDesignCanvas(
  state: StoreState,
  task: Task,
  revisions: DesignRevision[],
  currentPreview: PreviewGenerationRecord | undefined
): DesignDetailSnapshot['canvas'] {
  const latestRevision = revisions.at(-1);
  const previewRevisionId =
    currentPreview?.source.type === 'EXACT_COMMIT'
      ? currentPreview.source.designRevisionId
      : undefined;
  const previewRevision = revisions.find(
    (revision) => revision.id === previewRevisionId
  );
  const sourceFailure = state.designSourceActions.find(
    (action) =>
      (action.designId === task.id ||
        (action.kind === 'DUPLICATE' && action.targetDesignId === task.id)) &&
      action.failureReason
  )?.failureReason;
  const route =
    currentPreview?.routingState === 'ACTIVE' && currentPreview.state === 'READY'
      ? currentPreview.routes.find(
          (candidate) =>
            candidate.id === previewRevision?.routeId && candidate.state === 'ATTACHED'
        ) ?? currentPreview.routes.find(
          (candidate) => candidate.state === 'ATTACHED'
        )
      : undefined;
  const progressTarget = selectDesignCandidateCanvasTarget(state, task.id);
  if (progressTarget) {
    return {
      state: 'PREVIEWING',
      target: progressTarget,
      detail: 'The Design agent is checking this working preview. It is not Ready yet.'
    };
  }
  if (currentPreview && route) {
    return {
      state: 'READY',
      target: {
        generationId: currentPreview.id,
        routeId: route.id,
        revision: designCanvasRevision(currentPreview.id, true),
        revisionId:
          currentPreview.source.type === 'EXACT_COMMIT'
            ? currentPreview.source.designRevisionId
            : undefined
      },
      detail: sourceFailure
    };
  }
  if (latestRevision) {
    return {
      state: 'RESTART_REQUIRED',
      detail: 'The last ready revision needs a new Preview process.'
    };
  }
  if (
    state.designTurns.some(
      (turn) => turn.designId === task.id && turn.outcome === undefined
    )
  ) {
    return { state: 'UPDATING' };
  }
  return { state: 'EMPTY', detail: sourceFailure };
}

function selectDesignCandidateCanvasTarget(
  state: StoreState,
  designId: string
): NonNullable<DesignDetailSnapshot['canvas']['target']> | undefined {
  const turns = state.designTurns
    .filter(
      (turn) =>
        turn.designId === designId &&
        turn.outcome === undefined &&
        turn.finalOpenedCandidate
    )
    .sort((left, right) => right.order - left.order);
  for (const turn of turns) {
    const run = state.runs.find((candidate) => candidate.id === turn.runId);
    if (!run || ['INTERRUPTING', 'INTERRUPTED', 'FAILED', 'LOST', 'RECOVERY_REQUIRED'].includes(run.status)) {
      continue;
    }
    const opened = turn.finalOpenedCandidate!;
    const generation = state.previewGenerations.find(
      (candidate) => candidate.id === opened.previewGenerationId
    );
    if (
      !generation ||
      generation.taskId !== designId ||
      generation.state !== 'READY' ||
      generation.routingState !== 'CANDIDATE' ||
      generation.source.type !== 'EXACT_COMMIT' ||
      generation.source.designRevisionId !== undefined ||
      generation.source.commitSha !== opened.source.candidateCommitSha
    ) {
      continue;
    }
    const route = generation.routes.find((candidate) => candidate.state === 'ATTACHED' &&
      (!opened.target || candidate.id === opened.target.routeId));
    if (route) return { generationId: generation.id, routeId: route.id, revision: designCanvasRevision(generation.id, false) };
  }
  return undefined;
}

function projectDesignActions(
  state: StoreState,
  task: Task,
  latestRevision: DesignRevision | undefined,
  currentPreview: PreviewGenerationRecord | undefined
): DesignDetailSnapshot['actions'] {
  const unsettledTurns = state.designTurns
    .filter((turn) => turn.designId === task.id && turn.outcome === undefined)
    .sort((left, right) => left.order - right.order);
  const queuedTurnCount = unsettledTurns.filter((turn) => !turn.runId).length;
  const relatedSourceActions = state.designSourceActions.filter(
    (action) =>
      action.designId === task.id ||
      (action.kind === 'DUPLICATE' && action.targetDesignId === task.id)
  );
  const viewingEarlierRevision = Boolean(
    latestRevision &&
      currentPreview?.source.type === 'EXACT_COMMIT' &&
      currentPreview.source.designRevisionId !== latestRevision.id
  );
  const canRefine =
    task.workflowPhase === 'READY' &&
    queuedTurnCount < DESIGN_LIMITS.queuedTurns &&
    relatedSourceActions.length === 0 &&
    !viewingEarlierRevision;
  const previewIsReady =
    currentPreview?.routingState === 'ACTIVE' && currentPreview.state === 'READY';
  const currentRun = task.currentRunId
    ? state.runs.find((run) => run.id === task.currentRunId)
    : undefined;
  const activeRun =
    currentRun &&
    [
      'QUEUED',
      'STARTING',
      'RUNNING',
      'AWAITING_APPROVAL',
      'AWAITING_USER_INPUT',
      'INTERRUPTING',
      'RECOVERY_REQUIRED'
    ].includes(currentRun.status)
      ? currentRun
      : undefined;
  const stopTurn = activeRun
    ? unsettledTurns.find((turn) => turn.runId === activeRun.id || turn.id === activeRun.generationKey)
    : unsettledTurns.find((turn) => !turn.runId);
  const canStop = Boolean(stopTurn && activeRun?.status !== 'INTERRUPTING');
  const hasActiveSourceAction = relatedSourceActions.some(
    (action) => !action.failureReason
  );
  const sourceIdle = unsettledTurns.length === 0 && !activeRun && !hasActiveSourceAction;
  const sourceActionFree = relatedSourceActions.length === 0;
  const isFailedDuplicateTarget = relatedSourceActions.some(
    (action) =>
      action.kind === 'DUPLICATE' &&
      action.targetDesignId === task.id &&
      Boolean(action.failureReason)
  );
  const canDelete = sourceIdle && (sourceActionFree || isFailedDuplicateTarget);
  return {
    canRefine,
    refineDisabledReason: canRefine
      ? undefined
      : task.workflowPhase !== 'READY'
        ? 'This Design is archived.'
        : viewingEarlierRevision
          ? 'Return to the current version before you send a change.'
        : relatedSourceActions.length > 0
          ? 'Resolve the unfinished Design action before sending a message.'
          : 'The Design message queue is full.',
    queuedTurnCount,
    canStop,
    stopTurnId: canStop ? stopTurn?.id : undefined,
    canRestart: Boolean(task.workflowPhase !== 'ARCHIVED' && latestRevision && !previewIsReady),
    canRestore: Boolean(
      state.repositories.find((item) => item.id === task.repositoryId)?.kind === 'DESIGN_MANAGED' &&
      latestRevision &&
        sourceIdle &&
        task.workflowPhase === 'READY' &&
        !relatedSourceActions.some((action) => action.kind === 'DUPLICATE')
    ),
    canDuplicate: Boolean(latestRevision && sourceIdle && sourceActionFree),
    canArchive: sourceIdle && sourceActionFree && task.workflowPhase === 'READY',
    canDelete,
    deleteDisabledReason: canDelete
      ? undefined
      : relatedSourceActions.length > 0
        ? 'Resolve or remove the unfinished Design action before deletion.'
        : 'Stop and settle the current Design turn before deletion.'
  };
}

function validateDesignSourceActionRequest(input: {
  designId: string;
  revisionId: string;
  clientActionId: string;
}): void {
  if (
    !UUID_FILE_SEGMENT_PATTERN.test(input.designId) ||
    !UUID_FILE_SEGMENT_PATTERN.test(input.revisionId) ||
    !isTaskCreationToken(input.clientActionId)
  ) {
    throw new Error('Design action request is invalid.');
  }
}

function duplicateDesignFingerprint(input: DuplicateDesignRequest): string {
  return createHash('sha256')
    .update(
      stableJsonStringify({
        kind: 'DESIGN_DUPLICATE',
        designId: input.designId,
        revisionId: input.revisionId
      })!
    )
    .digest('hex');
}

function duplicateDesignTitle(title: string): string {
  const suffix = ' copy';
  return title.length + suffix.length <= 120
    ? `${title}${suffix}`
    : `${title.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
}

function boundedDesignActionReason(reason: string): string {
  const trimmed = reason.trim() || 'The Design source action did not finish.';
  return trimmed.length <= 1_000 ? trimmed : `${trimmed.slice(0, 997)}...`;
}

function assertDesignSourceActionTransition(
  current: DesignSourceAction,
  next: DesignSourceAction,
  state: StoreState
): void {
  if (
    current.kind !== next.kind ||
    current.id !== next.id ||
    current.designId !== next.designId ||
    current.clientActionId !== next.clientActionId ||
    current.sourceRevisionId !== next.sourceRevisionId ||
    current.createdAt !== next.createdAt ||
    current.failureReason !== next.failureReason ||
    (current.kind === 'DUPLICATE' &&
      (next.kind !== 'DUPLICATE' || current.targetDesignId !== next.targetDesignId)) ||
    !isCanonicalIsoTimestamp(next.updatedAt)
  ) {
    throw new Error('Design source action ownership cannot change.');
  }
  const allowed =
    current.kind === 'RESTORE'
      ? {
          RECORDED: ['SOURCE_CAPTURED'],
          SOURCE_CAPTURED: ['COMMIT_PUBLISHED'],
          COMMIT_PUBLISHED: ['WORKTREE_MATERIALIZED'],
          WORKTREE_MATERIALIZED: ['PREVIEW_CANDIDATE_READY'],
          PREVIEW_CANDIDATE_READY: ['PREVIEW_CANDIDATE_READY']
        }
      : {
          TARGET_CREATED: ['WORKTREE_CREATED'],
          WORKTREE_CREATED: ['PREVIEW_CANDIDATE_READY'],
          PREVIEW_CANDIDATE_READY: ['PREVIEW_CANDIDATE_READY']
        };
  const nextBoundary = next.checkpoint.boundary;
  if (!(allowed[current.checkpoint.boundary] as readonly string[]).includes(nextBoundary)) {
    throw new Error(
      `Invalid Design source action transition: ${current.checkpoint.boundary} -> ${nextBoundary}`
    );
  }
  if (
    current.checkpoint.boundary === 'PREVIEW_CANDIDATE_READY' &&
    next.checkpoint.boundary === 'PREVIEW_CANDIDATE_READY'
  ) {
    const priorGenerationId = current.checkpoint.previewGenerationId;
    const prior = state.previewGenerations.find(
      (generation) => generation.id === priorGenerationId
    );
    if (prior && !['STOPPED', 'FAILED'].includes(prior.state)) {
      throw new Error('A live Design source candidate cannot be replaced.');
    }
  }
}

function assertDesignCheckpointTransition(
  current: DesignTurnCheckpoint | undefined,
  next: DesignTurnCheckpoint
): void {
  const allowed: Record<DesignTurnCheckpoint['boundary'], DesignTurnCheckpoint['boundary'][]> = {
    QUEUED: ['RUN_LINKED'],
    RUN_LINKED: ['POST_RUN_EVIDENCE_RECORDED'],
    POST_RUN_EVIDENCE_RECORDED: ['SOURCE_CAPTURED', 'PREVIEW_CANDIDATE_READY'],
    SOURCE_CAPTURED: ['REF_UPDATED_INDEX_PENDING'],
    REF_UPDATED_INDEX_PENDING: ['INDEX_REPAIRED'],
    INDEX_REPAIRED: ['PREVIEW_CANDIDATE_READY'],
    PREVIEW_CANDIDATE_READY: []
  };
  if (!current || !allowed[current.boundary].includes(next.boundary)) {
    throw new Error(
      `Invalid Design turn checkpoint transition: ${current?.boundary ?? 'NONE'} -> ${next.boundary}`
    );
  }
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return stableJsonStringify(left) === stableJsonStringify(right);
}

function isGitObjectId(value: string): boolean {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}

function isCanonicalIsoTimestamp(value: string): boolean {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/** The newest Git evidence of a task's current iteration. */
function latestGitSnapshot(state: StoreState, task: Task): GitSnapshotRecord | undefined {
  return state.gitSnapshots
    .filter((snapshot) => snapshot.taskId === task.id && snapshot.iterationId === task.currentIterationId)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0];
}

/** The newest reading of what people said on a pull request; each observation carries the last one forward. */
function latestPullRequestFeedback(state: StoreState, taskId: string, pullRequestNumber: number | undefined): PullRequestFeedbackSummary | undefined {
  return state.reviewRollups.find((record) => record.taskId === taskId && record.pullRequestNumber === pullRequestNumber)?.feedback;
}

/** The opened pull request was rewritten under a worktree with nothing of its own, as PR Status reads it. */
function boardPullRequestRewritten(task: Task, state: StoreState): boolean {
  const opened = task.remoteSource?.kind === 'PULL_REQUEST' ? task.remoteSource.pullRequest : undefined;
  if (!opened || task.projection.git !== 'DIVERGED') return false;
  const publications = state.branchPublications.filter((record) => record.taskId === task.id);
  const pushed = publications.filter((record) => record.iterationId === task.currentIterationId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  return pullRequestRewrittenUnder({
    leavableHeads: leavablePullRequestHeads(opened.headSha, state.pullRequests.filter((record) => record.taskId === task.id), publications),
    localHead: latestGitSnapshot(state, task)?.headSha,
    diverged: true,
    pushUnconfirmed: pushed?.status === 'AMBIGUOUS'
  });
}

/**
 * The facts behind a delivery state the person owes a step on, read only for
 * a task whose projection asks: the latest records are first in each list.
 */
function boardDeliveryFacts(task: Task, state: StoreState): BoardDeliveryFacts | undefined {
  const projection = task.projection;
  const failing = projection.ciChecks === 'FAILING' || projection.ciChecks === 'BLOCKED';
  const changes = projection.reviews === 'CHANGES_REQUESTED';
  const blocked = projection.merge === 'BLOCKED';
  const pushFailed = projection.branchPublication === 'FAILED' || projection.branchPublication === 'AMBIGUOUS';
  // A merge in progress beside an open pull request, read from the Git evidence PR Status reads: in the
  // task's own worktree, Push update finishes it. An imported checkout's merge is its owner's.
  const merging = (projection.githubPullRequest === 'OPEN_DRAFT' || projection.githubPullRequest === 'OPEN_READY') &&
    state.worktrees.find((worktree) => worktree.id === task.currentWorktreeId)?.ownership === 'MANAGED' &&
    latestGitSnapshot(state, task)?.operationInProgress === 'merge';
  if (projection.githubPullRequest === 'MERGED' || (!failing && !changes && !blocked && !pushFailed && !merging)) return undefined;
  const number = projection.githubPullRequestNumber;
  const own = (record: { taskId: string }) => record.taskId === task.id;
  const pullRequest = state.pullRequests.find((record) => own(record) && record.number === number);
  const ci = failing ? state.ciRollups.find((record) => own(record) && record.pullRequestNumber === number) : undefined;
  const feedback = changes ? latestPullRequestFeedback(state, task.id, number) : undefined;
  const merge = blocked ? state.mergeSnapshots.find((record) => own(record) && record.pullRequestNumber === number) : undefined;
  const reason = merge ? baseMovedReason(merge.raw) : undefined;
  const pushed = pushFailed ? state.branchPublications.find(own)?.error : undefined;
  const pushError = pushed && pushProblem(pushed).said.split('\n')[0]!.slice(0, 200);
  const failed = ci?.checkDetails?.filter((check) => check.status === 'failed') ?? [];
  const turn = feedback ? reviewTurn(feedback) : undefined;
  const facts: BoardDeliveryFacts = {
    ...(failed.length ? { failingChecks: { names: failed.slice(0, 3).map((check) => check.name), count: failed.length } } : {}),
    ...(feedback ? { feedback: { unresolvedCount: feedback.unresolvedCount, reviewers: feedback.reviewers } } : {}),
    ...(turn ? { turn } : {}),
    ...(reason && pullRequest?.baseRefName ? { baseMoved: { base: pullRequest.baseRefName, reason } } : {}),
    ...(pushError ? { pushError } : {}),
    ...(merging ? { mergeInProgress: true } : {})
  };
  return Object.keys(facts).length > 0 ? facts : undefined;
}

function projectBoardTask(task: Task, state: StoreState): BoardTaskSummary {
  const review = task.projection.agentReview;
  const findingCounts: BoardTaskSummary['projection']['agentReview']['findingCounts'] = {};
  for (const finding of openReviewFindings(review?.result, review?.findingDecisions ?? [])) {
    findingCounts[finding.severity] = (findingCounts[finding.severity] ?? 0) + 1;
  }
  return {
    id: task.id,
    title: task.title,
    repositoryId: task.repositoryId,
    workflowPhase: task.workflowPhase,
    completionPolicy: task.completionPolicy,
    currentRunId: task.currentRunId,
    forkedFromTaskId: task.forkedFromTaskId,
    updatedAt: task.updatedAt,
    projection: {
      agentRun: task.projection.agentRun,
      worktree: task.projection.worktree,
      ...(task.projection.worktreeDamaged ? { worktreeDamaged: true as const } : {}),
      git: task.projection.git,
      githubPullRequest: task.projection.githubPullRequest,
      githubPullRequestNumber: task.projection.githubPullRequestNumber,
      githubPullRequestUrl: task.projection.githubPullRequestUrl,
      ciChecks: task.projection.ciChecks,
      reviews: task.projection.reviews,
      merge: task.projection.merge,
      branchPublication: task.projection.branchPublication,
      health: task.projection.health,
      summary: task.projection.summary,
      updatedAt: task.projection.updatedAt,
      agentReview: {
        status: review?.status ?? 'NOT_RUN',
        runId: review?.runId,
        hasResult: Boolean(review?.result),
        findingCounts,
        effectiveStatus: effectiveReviewGateStatus(review),
        ...(review?.requestAnswer ? { requestAnswered: review.requestAnswer } : {})
      }
    },
    ...(boardPullRequestRewritten(task, state) ? { pullRequestRewritten: true } : {}),
    ...((delivery) => delivery ? { delivery } : {})(boardDeliveryFacts(task, state))
  };
}

function exactArrayBuffer(value: Uint8Array): ArrayBuffer {
  return Uint8Array.from(value).buffer;
}

function uniqueIds(values: string[]): string[] {
  return [...new Set(values)];
}

function branchPublicationEventType(
  status: BranchPublicationRecord['status']
): Extract<
  DomainEvent['type'],
  'BRANCH_PUBLISH_REQUESTED' | 'BRANCH_PUBLISHED' | 'BRANCH_PUBLISH_FAILED'
> {
  if (status === 'PUSHED') {
    return 'BRANCH_PUBLISHED';
  }
  if (status === 'PUSHING') {
    return 'BRANCH_PUBLISH_REQUESTED';
  }
  return 'BRANCH_PUBLISH_FAILED';
}

function interactionOccurrenceIdentity(
  interaction: Pick<
    InteractionRequestRecord,
    'serverInstanceId' | 'providerRequestId' | 'requestRawMessage'
  >
): string {
  return JSON.stringify([
    interaction.serverInstanceId,
    typeof interaction.providerRequestId,
    interaction.providerRequestId,
    interaction.requestRawMessage.sequence
  ]);
}

function assertAttachmentsOutsideWorktree(
  attachments: readonly VerifiedTaskAttachment[],
  worktreePath: string
): void {
  const worktree = path.resolve(worktreePath);
  for (const attachment of attachments) {
    const candidate = path.resolve(attachment.absolutePath);
    const relative = path.relative(worktree, candidate);
    if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..')) {
      throw new AttachmentStoreError(
        'ATTACHMENT_STORAGE_ERROR',
        'Managed attachments must stay outside the task worktree.',
        409
      );
    }
  }
}

/** A task's chats, the main one first, which exists before anything was stored about it. */
function taskChats(state: StoreState, task: Task): Chat[] {
  const stored = state.chats.filter((chat) => chat.taskId === task.id);
  return stored.some((chat) => chat.kind === 'MAIN')
    ? [...stored].sort((left, right) => Number(right.kind === 'MAIN') - Number(left.kind === 'MAIN'))
    : [mainChat(task), ...stored];
}

/** A side chat's session works in a copy of the worktree, not in the worktree itself. */
function isSideSession(session: Pick<AgentSessionRecord, 'role'>): boolean {
  return session.role === 'SIDE' || session.role === 'PREVIEW';
}
