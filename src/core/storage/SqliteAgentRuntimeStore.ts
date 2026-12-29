import { systemConnectionId } from '../../shared/connections';
import crypto, { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonicalPath } from '../filesystem/secureFilesystem';
import type {
  AgentItemRecord,
  AgentProtocolMessageReference,
  AgentRunMode,
  AgentPlanRevisionRecord,
  AgentServerInstance,
  AgentSessionRecord,
  AgentSettingsObservationRecord,
  AgentSubagentObservationRecord,
  AgentUsageSnapshotRecord,
  InteractionRequestRecord
} from '../../shared/agent';
import {
  AGENT_RUNTIME_LIMITS,
  AGENT_RUNTIME_STORE_SCHEMA_VERSION,
  agentOwnerScopeKey,
  type AgentOwnerScope,
  type AgentRuntimeArtifactKind,
  type AgentRuntimeArtifactRecord,
  type AgentRuntimeEventRecord,
  type AgentRuntimeInteractionRecord,
  type AgentRuntimeItemRecord,
  type AgentRuntimePlanRevisionRecord,
  type AgentRuntimeRunRecord,
  type AgentRuntimeSessionRecord,
  type AgentRuntimeSettingsObservationRecord,
  type AgentRuntimeStoreState,
  type AgentRuntimeSubagentObservationRecord,
  type AgentRuntimeTelemetryKind,
  type AgentRuntimeTelemetryRecord,
  type AgentRuntimeUsageSnapshotRecord,
  type AgentSchedulerPriority,
  type AgentSchedulerQueueEntry
} from '../../shared/agentRuntime';
import {
  assertAccessEpochMatches,
  assertAgentOwnerScope,
  assertAgentRuntimePurposeScope,
  assertAgentRunScope,
  createAgentSessionAccessEpoch
} from '../agent/AgentRuntimeOwnership';
import { validateAgentServerTransition } from '../agent/AgentServerLifecycle';
import { AgentProtocolJournal } from '../agent/journal/AgentProtocolJournal';
import type {
  AgentRuntimeStore,
  CreateTaskRuntimeRunInput,
  CreateTaskRuntimeSessionInput,
  CreateRuntimeInteractionInput,
  CreateRuntimeItemInput,
  CreateRuntimePlanRevisionInput,
  CreateAgentRuntimeServerInput,
  CreateObservedRuntimeRunInput,
  PreparedRuntimeTurnRecords,
  PrepareRuntimeTurnStoreInput,
  CreateRuntimeRunInput,
  CreateRuntimeSessionInput,
  CreateRuntimeSettingsObservationInput,
  CreateRuntimeSubagentObservationInput,
  CreateRuntimeUsageSnapshotInput,
  RuntimeInteractionUpdate,
  TaskAgentRuntimeAccess,
  TaskAgentRuntimeSnapshot,
  TaskCreateObservedSubagentRunInput,
  TaskObserveSubagentInput,
  TaskRuntimeEventSink
} from '../agent/AgentRuntimeStore';
import type { ArtifactRecord, DomainEvent, RunRecord } from '../../shared/contracts';
import { reduceRun } from '../projection/reducer';
import { createDomainEvent } from './domainEvent';
import type {
  AppDatabase,
  AppDatabaseTransaction,
  SqlReader
} from './sqlite/AppDatabase';
import { AgentRuntimeStateMapper, insertRuntimeEvents } from './sqlite/AgentRuntimeStateMapper';
import {
  changedNothing,
  draftOf,
  frozen,
  runtimeStateChange,
  type RuntimeCollection,
  type RuntimeStateChange
} from './sqlite/runtimeStateChange';
import type {
  ManagedFileReference,
  ManagedFileStore
} from './sqlite/ManagedFileStore';
import { sameRecord } from './sqlite/sameRecord';

const MAX_UNREFERENCED_TERMINAL_AGENT_SERVERS = 8;
const RUNTIME_RECEIPT_DOMAIN = 'AGENT_RUNTIME';
const GLOBAL_RUNTIME_SHUTDOWN_RECEIPT_OWNER = 'app:shutdown';
const GLOBAL_RUNTIME_TELEMETRY_RECEIPT_OWNER = 'app:telemetry';
const HASH = /^[a-f0-9]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const TELEMETRY_KINDS = new Set<AgentRuntimeTelemetryKind>([
  'SERVER',
  'ITEM',
  'INTERACTION',
  'PLAN',
  'USAGE',
  'SETTINGS',
  'SUBAGENT',
  'PROTOCOL_REFERENCE'
]);
const RUNTIME_EVENT_TYPES = new Set<AgentRuntimeEventRecord['type']>([
  'SESSION_CREATED',
  'SESSION_UPDATED',
  'RUN_CREATED',
  'RUN_UPDATED',
  'ARTIFACT_CREATED',
  'ARTIFACT_UPDATED',
  'TELEMETRY_RECORDED',
  'ITEM_UPSERTED',
  'INTERACTION_CREATED',
  'INTERACTION_UPDATED',
  'PLAN_RECORDED',
  'USAGE_RECORDED',
  'SETTINGS_RECORDED',
  'SUBAGENT_RECORDED',
  'QUEUE_ENQUEUED',
  'QUEUE_LEASED',
  'QUEUE_RELEASED',
  'QUEUE_CANCELED',
  'QUEUE_SETTLED',
  'SHUTDOWN_LATCHED',
  'SHUTDOWN_CLEARED'
]);
const SERVER_STATUSES = new Set<AgentServerInstance['status']>([
  'STARTING',
  'READY',
  'RUNNING',
  'DEGRADED',
  'STOPPING',
  'EXITED',
  'FAILED',
  'LOST'
]);
const ATTACHMENT_TRANSPORTS = new Set([
  'native-image',
  'native-file',
  'embedded-resource',
  'managed-path'
] as const);
const ATTACHMENT_CORRELATION_KINDS = new Set([
  'provider-turn',
  'provider-message',
  'client-request'
] as const);

const RUN_STATUS_TRANSITIONS: Record<AgentRuntimeRunRecord['status'], readonly AgentRuntimeRunRecord['status'][]> = {
  QUEUED: ['STARTING', 'INTERRUPTED', 'FAILED', 'RECOVERY_REQUIRED'],
  STARTING: ['RUNNING', 'INTERRUPTING', 'COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'],
  RUNNING: ['AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING', 'COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'],
  AWAITING_APPROVAL: ['RUNNING', 'INTERRUPTING', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'],
  AWAITING_USER_INPUT: ['RUNNING', 'INTERRUPTING', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'],
  INTERRUPTING: ['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'],
  RECOVERY_REQUIRED: ['STARTING', 'RUNNING', 'COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'],
  LOST: ['RECOVERY_REQUIRED', 'COMPLETED', 'FAILED', 'INTERRUPTED'],
  COMPLETED: ['RECOVERY_REQUIRED'],
  FAILED: ['RECOVERY_REQUIRED'],
  INTERRUPTED: ['RECOVERY_REQUIRED']
};

const DELIVERY_TRANSITIONS: Record<AgentRuntimeRunRecord['delivery'], readonly AgentRuntimeRunRecord['delivery'][]> = {
  NOT_SENT: ['SENDING', 'NOT_DELIVERED'],
  SENDING: ['ACKNOWLEDGED', 'NOT_DELIVERED', 'AMBIGUOUS', 'TERMINAL'],
  ACKNOWLEDGED: ['TERMINAL', 'AMBIGUOUS'],
  AMBIGUOUS: ['ACKNOWLEDGED', 'TERMINAL', 'NOT_DELIVERED'],
  NOT_DELIVERED: [],
  TERMINAL: []
};
const SESSION_STATUS_TRANSITIONS: Record<
  AgentRuntimeSessionRecord['status'],
  readonly AgentRuntimeSessionRecord['status'][]
> = {
  NOT_MATERIALIZED: ['NOT_LOADED', 'IDLE', 'ACTIVE', 'SYSTEM_ERROR', 'DELETED'],
  NOT_LOADED: ['IDLE', 'ACTIVE', 'SYSTEM_ERROR', 'ARCHIVED', 'DELETED'],
  IDLE: ['ACTIVE', 'NOT_LOADED', 'SYSTEM_ERROR', 'ARCHIVED', 'DELETED'],
  ACTIVE: [
    'IDLE',
    'AWAITING_APPROVAL',
    'AWAITING_USER_INPUT',
    'NOT_LOADED',
    'SYSTEM_ERROR',
    'DELETED'
  ],
  AWAITING_APPROVAL: ['ACTIVE', 'IDLE', 'NOT_LOADED', 'SYSTEM_ERROR', 'DELETED'],
  AWAITING_USER_INPUT: ['ACTIVE', 'IDLE', 'NOT_LOADED', 'SYSTEM_ERROR', 'DELETED'],
  SYSTEM_ERROR: ['IDLE', 'ACTIVE', 'NOT_LOADED', 'DELETED'],
  ARCHIVED: ['IDLE', 'DELETED'],
  DELETED: [],
  UNKNOWN: ['IDLE', 'ACTIVE', 'NOT_LOADED', 'SYSTEM_ERROR', 'ARCHIVED', 'DELETED']
};

export interface SqliteAgentRuntimeStoreOptions {
  now?: () => string;
  createId?: () => string;
}

/** The state that a write changes, and the events that it appends. No state holds events: they are in the database alone. */
type RuntimeDraft = AgentRuntimeStoreState & { events: AgentRuntimeEventRecord[] };

interface RuntimeTransactionState {
  state: AgentRuntimeStoreState;
}

interface RecordRuntimeTelemetryInput {
  id: string;
  kind: AgentRuntimeTelemetryKind;
  owner?: AgentOwnerScope;
  sessionId?: string;
  runId?: string;
  serverInstanceId?: string;
  providerIdentity?: string;
  clientOperationId: string;
  payload: unknown;
  observedAt: string;
}

interface RuntimeMetadataRecord {
  record_revision: number | bigint;
  next_event_ordinal: number | bigint;
  next_queue_ordinal: number | bigint;
  shutdown_latched: number | bigint;
}

interface RuntimeOwnerRecord {
  owner_kind: string | null;
  task_id: string | null;
  generation_id: string | null;
  request_id: string | null;
}

interface RuntimeOperationReceiptRow {
  owner_id?: string;
  client_operation_id?: string;
  request_fingerprint: string;
  result_json: string;
  created_at: string;
}

interface RuntimeOperationReceiptResult {
  type: AgentRuntimeEventRecord['type'];
  sessionId?: string;
  runId?: string;
  queueEntryId?: string;
  artifactId?: string;
}

interface RuntimeOperationReceiptInput extends RuntimeOperationReceiptResult {
  owner: AgentOwnerScope | undefined;
  operationId: string;
  requestFingerprint: string;
  createdAt: string;
}

export class SqliteAgentRuntimeStore implements AgentRuntimeStore {
  private readonly protocolJournal: AgentProtocolJournal;
  private readonly stateMapper: AgentRuntimeStateMapper;
  private readonly transactionStateKey = {};
  private readonly taskProjections = new WeakMap<AgentRuntimeStoreState, TaskRuntimeProjection>();
  private readonly artifactsDir: string;
  private committedState = emptyState();
  private initPromise?: Promise<void>;
  private closePromise?: Promise<void>;
  private readonly activeProtocolOperations = new Set<Promise<unknown>>();
  private readonly runStatusListeners = new Set<(runs: readonly AgentRuntimeRunRecord[]) => void>();
  private readonly now: () => string;
  private readonly createId: () => string;

  constructor(
    private readonly database: AppDatabase,
    private readonly managedFiles: ManagedFileStore,
    protocolJournalRoot: string,
    options: SqliteAgentRuntimeStoreOptions = {}
  ) {
    this.protocolJournal = new AgentProtocolJournal(protocolJournalRoot);
    this.stateMapper = new AgentRuntimeStateMapper(database, managedFiles);
    this.artifactsDir = managedFiles.rootPath;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? (() => randomUUID());
  }

  private get state(): AgentRuntimeStoreState {
    return (
      this.database.getTransactionLocal<RuntimeTransactionState>(this.transactionStateKey)
        ?.state ?? this.committedState
    );
  }

  private set state(value: AgentRuntimeStoreState) {
    this.committedState = value;
  }

  private currentState(): AgentRuntimeStoreState {
    return this.state;
  }

  /** What tasks see of the records of `state`, as far as it was read. A write hands it on to the state it makes. */
  private taskProjection(state: AgentRuntimeStoreState): TaskRuntimeProjection {
    const existing = this.taskProjections.get(state);
    if (existing) return existing;
    const created: TaskRuntimeProjection = { records: new WeakMap(), lists: new Map() };
    this.taskProjections.set(state, created);
    return created;
  }

  private assertManagedFilePublicationAllowed(): void {
    if (this.database.hasCurrentWriteTransaction()) {
      throw new Error(
        'Agent runtime artifact bytes must be published before opening a database transaction.'
      );
    }
  }

  private async publishInitialRunArtifacts(input: {
    run: Pick<
      AgentRuntimeRunRecord,
      | 'id'
      | 'owner'
      | 'promptArtifactId'
      | 'outputArtifactId'
      | 'diagnosticArtifactId'
    >;
    operationId: string;
    prompt: string;
    now: string;
  }): Promise<AgentRuntimeArtifactRecord[]> {
    const prepared: AgentRuntimeArtifactRecord[] = [];
    try {
      for (const entry of initialArtifactEntries(input.run, input.prompt)) {
        const encoded = encodeArtifactContent(entry.content);
        const reference = await this.managedFiles.publish(
          artifactStorageKey(entry.id, 1),
          encoded.bytes
        );
        const artifactOperationId = derivedOperationId(input.operationId, entry.kind);
        prepared.push({
          id: entry.id,
          owner: clone(input.run.owner),
          runId: input.run.id,
          kind: entry.kind,
          clientOperationId: artifactOperationId,
          requestFingerprint: requestFingerprint({
            id: entry.id,
            runId: input.run.id,
            kind: entry.kind,
            contentSha256: reference.sha256,
            byteCount: reference.byteCount
          }),
          storageKey: reference.storageKey,
          contentSha256: reference.sha256,
          byteCount: reference.byteCount,
          recordRevision: 1,
          createdAt: input.now,
          updatedAt: input.now
        });
      }
      return prepared;
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences(prepared);
      throw error;
    }
  }

  private async deletePreparedFilesWithoutReferences(
    prepared: readonly (AgentRuntimeArtifactRecord | ManagedFileReference)[]
  ): Promise<void> {
    if (prepared.length === 0) return;
    const unreferenced = await this.database.read((reader) =>
      prepared.filter(
        (item) =>
          !reader.get(
            'SELECT 1 AS present FROM managed_files WHERE storage_key = ? LIMIT 1',
            [item.storageKey]
          )
      )
    );
    await Promise.all(
      unreferenced.map((item) =>
        this.managedFiles.deleteAfterReferenceCommit(item.storageKey)
      )
    );
  }

  async init(): Promise<void> {
    if (this.closePromise) {
      throw new Error('Agent runtime store is closed.');
    }
    return this.ensureInitialized();
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initialize().catch((error) => {
        this.initPromise = undefined;
        throw error;
      });
    }
    return this.initPromise;
  }

  close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = this.closeOwnedResources();
    }
    return this.closePromise;
  }

  private async closeOwnedResources(): Promise<void> {
    await this.initPromise?.catch(() => undefined);
    await this.drainProtocolOperations();
    await this.protocolJournal.close();
  }

  /** The records as they are stored: frozen, so a reader changes only its own lists. */
  async snapshot(): Promise<AgentRuntimeStoreState> {
    await this.init();
    return draftOf(this.currentState());
  }

  onRunStatus(listener: (runs: readonly AgentRuntimeRunRecord[]) => void): () => void {
    this.runStatusListeners.add(listener);
    listener(this.committedState.runs);
    return () => this.runStatusListeners.delete(listener);
  }

  async createAgentServer(
    input: CreateAgentRuntimeServerInput
  ): Promise<AgentServerInstance> {
    return this.mutate((draft, transaction) => {
      if (draft.servers.length >= AGENT_RUNTIME_LIMITS.maxServerInstances) {
        throw new Error('Agent runtime server-instance limit reached.');
      }
      const id = this.createId();
      requireSafeId(id, 'server id');
      if (draft.servers.some((server) => server.id === id)) {
        throw new Error(`Agent runtime server already exists: ${id}`);
      }
      const server: AgentServerInstance = {
        ...clone(input),
        id,
        status: 'STARTING',
        argv: [...input.argv],
        protocolJournalPath: this.protocolJournal.pathFor(id),
        startedAt: this.now()
      };
      assertAgentServer(server);
      draft.servers.unshift(server);
      return server;
    });
  }

  async getAgentServer(
    serverInstanceId: string
  ): Promise<AgentServerInstance | undefined> {
    await this.init();
    return clone(
      this.currentState().servers.find((server) => server.id === serverInstanceId)
    );
  }

  async listAgentServers(): Promise<AgentServerInstance[]> {
    await this.init();
    return clone(this.currentState().servers);
  }

  async updateAgentServer(
    serverInstanceId: string,
    update: Partial<
      Pick<
        AgentServerInstance,
        | 'status'
        | 'pid'
        | 'runtimeVersion'
        | 'schemaVersion'
        | 'schemaHash'
        | 'initializedAt'
        | 'lastHealthAt'
        | 'disconnectedAt'
        | 'exitedAt'
        | 'exitCode'
        | 'signal'
        | 'exitReason'
      >
    >
  ): Promise<AgentServerInstance> {
    return this.mutate((draft) => {
      const index = draft.servers.findIndex(
        (server) => server.id === serverInstanceId
      );
      if (index < 0) {
        throw new Error(`Agent runtime server not found: ${serverInstanceId}`);
      }
      const existing = draft.servers[index]!;
      validateAgentServerTransition(existing.status, update.status);
      const stored = { ...existing, ...clone(update) };
      assertAgentServer(stored);
      draft.servers[index] = stored;
      return stored;
      // Only a server that ended can be one that nothing needs any more.
    }, update.status !== undefined && isTerminalAgentServerStatus(update.status));
  }

  async appendProtocolMessage(
    serverInstanceId: string,
    direction: AgentProtocolMessageReference['direction'],
    raw: string,
    metadata?: Record<string, unknown>
  ): Promise<AgentProtocolMessageReference> {
    return this.withProtocolJournal(() => {
      if (!this.currentState().servers.some((server) => server.id === serverInstanceId)) {
        throw new Error('Protocol journal server instance is not owned by this runtime.');
      }
      return this.protocolJournal.append(serverInstanceId, direction, raw, metadata);
    });
  }

  async readProtocolMessage(reference: AgentProtocolMessageReference) {
    return this.withProtocolJournal(() => {
      if (
        !this.currentState().servers.some(
          (server) => server.id === reference.serverInstanceId
        )
      ) {
        throw new Error('Protocol journal server instance is not owned by this runtime.');
      }
      return this.protocolJournal.read(reference);
    });
  }

  /** Flushes every journal append queued before this call for a stable backup copy. */
  flushProtocolJournals(): Promise<void> {
    return this.withProtocolJournal(() => this.protocolJournal.flush());
  }

  async createSession(input: CreateRuntimeSessionInput): Promise<AgentRuntimeSessionRecord> {
    return this.mutate((draft) =>
      insertRuntimeSession(draft, input, this.now(), this.createId)
    );
  }

  async createRun(input: CreateRuntimeRunInput): Promise<AgentRuntimeRunRecord> {
    return this.createRunWithLifecycle(input, {
      status: 'QUEUED',
      delivery: 'NOT_SENT',
      recoveryState: 'NONE',
      providerObserved: false
    });
  }

  async createObservedRun(
    input: CreateObservedRuntimeRunInput
  ): Promise<AgentRuntimeRunRecord> {
    if (!input.providerTurnId || !input.serverInstanceId) {
      throw new Error('An observed agent runtime run requires provider delivery evidence.');
    }
    requireTimestamp(input.startedAt);
    return this.createRunWithLifecycle(input, {
      status: 'RUNNING',
      delivery: 'ACKNOWLEDGED',
      recoveryState: 'NONE',
      startedAt: input.startedAt,
      providerObserved: true
    });
  }

  async prepareRuntimeTurn(
    input: PrepareRuntimeTurnStoreInput
  ): Promise<PreparedRuntimeTurnRecords> {
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const existingArtifacts = this.state.artifacts.filter(
      (artifact) => artifact.runId === input.run.id
    );
    const prepared = existingArtifacts.length === 0
      ? await this.publishInitialRunArtifacts({
          run: input.run,
          operationId: input.run.clientOperationId,
          prompt: input.prompt,
          now: this.now()
        })
      : [];
    try {
      return await this.mutate((draft, transaction) => {
      const now = this.now();
      const session = 'expectedRevision' in input.session
        ? requireSession(draft, input.session.id)
        : insertRuntimeSession(draft, input.session, now, this.createId);
      if ('expectedRevision' in input.session) {
        if (session.recordRevision !== input.session.expectedRevision) {
          throw new Error('Agent runtime session changed before turn preparation.');
        }
        if (draft.runs.some((run) => run.sessionId === session.id &&
          run.id !== input.run.id && !isTerminalRuntimeStatus(run.status))) {
          throw new Error('Agent runtime session already has unfinished work.');
        }
      }
      const run = insertRuntimeRun(
        draft,
        input.run,
        {
          status: 'QUEUED',
          delivery: 'NOT_SENT',
          recoveryState: 'NONE',
          providerObserved: false
        },
        now,
        this.createId
      );
      const artifacts = draft.artifacts.filter((artifact) => artifact.runId === run.id);
      if (artifacts.length === 0) {
        appendInitialRunArtifacts({
          draft,
          run,
          createId: this.createId,
          artifacts: prepared
        });
      } else {
        assertCompleteInitialRunArtifacts(artifacts, run, input.prompt);
      }
      const queueEntry = insertQueueEntry(
        draft,
        run,
        input.priority,
        input.queueOperationId,
        input.notBefore,
        now,
        this.createId
      );
      return { session, run, queueEntry };
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences(prepared);
      throw error;
    }
  }

  private createRunWithLifecycle(
    input: CreateRuntimeRunInput,
    initial: Pick<
      AgentRuntimeRunRecord,
      'status' | 'delivery' | 'recoveryState' | 'startedAt'
    > & { providerObserved: boolean }
  ): Promise<AgentRuntimeRunRecord> {
    return this.mutate((draft) =>
      insertRuntimeRun(draft, input, initial, this.now(), this.createId)
    );
  }

  async getSession(sessionId: string): Promise<AgentRuntimeSessionRecord | undefined> {
    await this.init();
    return clone(this.state.sessions.find((session) => session.id === sessionId));
  }

  async getSessionByProviderId(
    providerSessionId: string,
    runtimeId?: string
  ): Promise<AgentRuntimeSessionRecord | undefined> {
    await this.init();
    return clone(
      [...this.state.sessions].reverse().find(
        (session) =>
          session.providerSessionId === providerSessionId &&
          (runtimeId === undefined || session.runtimeId === runtimeId)
      )
    );
  }

  async updateSession(
    sessionId: string,
    expectedRevision: number,
    update: Partial<
      Pick<
        AgentRuntimeSessionRecord,
        | 'providerSessionId'
        | 'providerSessionTreeId'
        | 'executionContext'
        | 'accessEpoch'
        | 'parentSessionId'
        | 'forkedFromSessionId'
        | 'providerParentSessionId'
        | 'providerForkedFromSessionId'
        | 'parentRunId'
        | 'status'
        | 'materialized'
        | 'requestedSettings'
        | 'observedSettings'
        | 'relationshipState'
        | 'relationshipDetail'
        | 'providerNickname'
        | 'providerRole'
        | 'delegatedPrompt'
        | 'agentPath'
        | 'subagentStatus'
        | 'lastAttachedAt'
      >
    >,
    operationId: string
  ): Promise<AgentRuntimeSessionRecord> {
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const index = draft.sessions.findIndex((session) => session.id === sessionId);
      if (index < 0) throw new Error(`Agent runtime session not found: ${sessionId}`);
      const existing = draft.sessions[index]!;
      const fingerprint = requestFingerprint({ sessionId, update });
      const replay = replayedOperation(transaction, {
        owner: existing.owner,
        operationId,
        type: 'SESSION_UPDATED',
        sessionId,
        requestFingerprint: fingerprint
      });
      if (replay) return existing;
      if (existing.recordRevision !== expectedRevision) {
        throw new Error('Agent runtime session changed before the requested update.');
      }
      const changesAccessIdentity =
        update.executionContext !== undefined || update.accessEpoch !== undefined;
      if (
        changesAccessIdentity &&
        (update.executionContext === undefined || update.accessEpoch === undefined)
      ) {
        throw new Error(
          'Agent runtime execution context and access epoch must change together.'
        );
      }
      if (
        changesAccessIdentity &&
        (existing.materialized ||
          draft.runs.some(
            (run) =>
              run.sessionId === existing.id &&
              // A new Task can create its first provider session while its
              // exact selected run is still QUEUED/NOT_SENT. Shared turns can
              // already be STARTING/SENDING. Both states precede admission.
              (run.providerTurnId !== undefined ||
                (run.delivery !== 'NOT_SENT' &&
                  !(run.delivery === 'SENDING' && run.status === 'STARTING')))
          ))
      ) {
        throw new Error(
          'Agent runtime access identity is immutable after provider delivery.'
        );
      }
      const canReplaceReviewSessionIdentity =
        existing.owner.kind === 'TASK' &&
        existing.role === 'REVIEW' &&
        draft.runs
          .filter((run) => run.sessionId === existing.id)
          .every((run) => run.providerTurnId === undefined);
      if (
        update.status &&
        update.status !== existing.status &&
        !SESSION_STATUS_TRANSITIONS[existing.status].includes(update.status)
      ) {
        throw new Error(
          `Invalid agent runtime session transition: ${existing.status} -> ${update.status}`
        );
      }
      if (
        update.providerSessionId !== undefined &&
        existing.providerSessionId !== undefined &&
        update.providerSessionId !== existing.providerSessionId &&
        !canReplaceReviewSessionIdentity
      ) {
        throw new Error('Agent runtime provider session identity is immutable.');
      }
      const providerSessionOwners = update.providerSessionId === undefined
        ? []
        : draft.sessions.filter(
            (session) =>
              session.id !== existing.id &&
              session.runtimeId === existing.runtimeId &&
              session.providerSessionId === update.providerSessionId
          );
      const replacedProviderSessionOwner =
        providerSessionOwners.length === 1 &&
        isUndeliveredSessionReplacement(
          draft,
          existing,
          providerSessionOwners[0]!
        )
          ? providerSessionOwners[0]
          : undefined;
      if (
        providerSessionOwners.length > 0 &&
        !replacedProviderSessionOwner
      ) {
        throw new Error('Agent runtime provider session identity is already assigned.');
      }
      if (
        update.providerSessionTreeId !== undefined &&
        existing.providerSessionTreeId !== undefined &&
        update.providerSessionTreeId !== existing.providerSessionTreeId &&
        !canReplaceReviewSessionIdentity
      ) {
        throw new Error('Agent runtime provider session tree identity is immutable.');
      }
      if (update.lastAttachedAt) requireTimestamp(update.lastAttachedAt);
      const stored: AgentRuntimeSessionRecord = {
        ...existing,
        ...clone(update),
        requestedSettings: update.requestedSettings
          ? { ...clone(update.requestedSettings), runtimeId: existing.runtimeId }
          : existing.requestedSettings,
        observedSettings: update.observedSettings
          ? { ...clone(update.observedSettings), runtimeId: existing.runtimeId }
          : 'observedSettings' in update
            ? undefined
            : existing.observedSettings,
        recordRevision: existing.recordRevision + 1,
        updatedAt: this.now()
      };
      // A chat goes on in its session with another model. Its access stays, and the record of it names the model.
      const { model } = stored.requestedSettings;
      if (!changesAccessIdentity && model && model !== existing.requestedSettings.model) {
        stored.accessEpoch = createAgentSessionAccessEpoch({
          owner: stored.owner,
          sessionId: stored.id,
          epoch: existing.accessEpoch.epoch,
          runtimeId: stored.runtimeId,
          model,
          executionContext: existing.executionContext,
          createdAt: existing.accessEpoch.createdAt
        });
      }
      if (changesAccessIdentity) {
        if (
          stored.accessEpoch.epoch !== existing.accessEpoch.epoch ||
          stored.accessEpoch.createdAt !== existing.accessEpoch.createdAt
        ) {
          throw new Error(
            'Agent runtime access identity cannot change its durable epoch.'
          );
        }
        assertAccessEpochMatches({
          epoch: stored.accessEpoch,
          owner: stored.owner,
          sessionId: stored.id
        });
        assertExecutionContextMatchesEpoch(stored);
      }
      const canClearMaterializationFence =
        existing.materialized &&
        !stored.materialized &&
        draft.runs.some((run) => run.sessionId === existing.id) &&
        !draft.runs.some(
          (run) => run.sessionId === existing.id && run.providerTurnId !== undefined
        );
      if (
        typeof stored.materialized !== 'boolean' ||
        (existing.materialized && !stored.materialized && !canClearMaterializationFence)
      ) {
        throw new Error('Agent runtime session materialization cannot be reversed.');
      }
      draft.sessions[index] = stored;
      if (replacedProviderSessionOwner) {
        const replacedIndex = draft.sessions.findIndex(
          (session) => session.id === replacedProviderSessionOwner.id
        );
        const released: AgentRuntimeSessionRecord = {
          ...replacedProviderSessionOwner,
          providerSessionId: undefined,
          providerSessionTreeId: undefined,
          status: 'NOT_LOADED',
          recordRevision: replacedProviderSessionOwner.recordRevision + 1,
          updatedAt: stored.updatedAt
        };
        draft.sessions[replacedIndex] = released;
        appendEvent(draft, this.createId, released.updatedAt, {
          type: 'SESSION_UPDATED',
          owner: released.owner,
          sessionId: released.id,
          operationId: `${operationId}:release-replaced-provider-session`,
          payload: {
            status: released.status,
            materialized: released.materialized,
            requestFingerprint: requestFingerprint({
              sessionId: released.id,
              replacedBySessionId: stored.id
            })
          }
        });
      }
      appendEvent(draft, this.createId, stored.updatedAt, {
        type: 'SESSION_UPDATED',
        owner: stored.owner,
        sessionId: stored.id,
        operationId,
        payload: {
          status: stored.status,
          materialized: stored.materialized,
          requestFingerprint: fingerprint
        }
      });
      return stored;
    });
  }

  async getRun(runId: string): Promise<AgentRuntimeRunRecord | undefined> {
    await this.init();
    return clone(this.state.runs.find((run) => run.id === runId));
  }

  async getRunByProviderTurnId(
    providerTurnId: string,
    runtimeId?: string
  ): Promise<AgentRuntimeRunRecord | undefined> {
    await this.init();
    return clone(
      this.state.runs.find(
        (run) =>
          run.providerTurnId === providerTurnId &&
          (runtimeId === undefined || this.runtimeIdForRun(run) === runtimeId)
      )
    );
  }

  async listRunsByOwner(owner: AgentOwnerScope): Promise<AgentRuntimeRunRecord[]> {
    await this.init();
    assertAgentOwnerScope(owner);
    const key = agentOwnerScopeKey(owner);
    return clone(this.state.runs.filter((run) => agentOwnerScopeKey(run.owner) === key));
  }

  async getActiveRunForSession(
    sessionId: string
  ): Promise<AgentRuntimeRunRecord | undefined> {
    await this.init();
    return clone(
      this.state.runs.find(
        (run) => run.sessionId === sessionId && isActiveRuntimeStatus(run.status)
      )
    );
  }

  async getRunsRequiringRecovery(
    options: {
      includeQueued?: boolean;
      runtimeId?: string;
      owner?: AgentOwnerScope;
    } = {}
  ): Promise<AgentRuntimeRunRecord[]> {
    await this.init();
    const ownerKey = options.owner ? agentOwnerScopeKey(options.owner) : undefined;
    return clone(
      this.state.runs.filter((run) => {
        const requiresRecovery =
          run.status === 'RECOVERY_REQUIRED' ||
          isActiveRuntimeStatus(run.status) ||
          (options.includeQueued === true && run.status === 'QUEUED');
        return (
          requiresRecovery &&
          (ownerKey === undefined || agentOwnerScopeKey(run.owner) === ownerKey) &&
          (options.runtimeId === undefined ||
            this.runtimeIdForRun(run) === options.runtimeId)
        );
      })
    );
  }

  async createArtifact(input: {
    id: string;
    owner: AgentOwnerScope;
    runId: string;
    kind: AgentRuntimeArtifactKind;
    clientOperationId: string;
    content: string;
  }): Promise<AgentRuntimeArtifactRecord> {
    requireSafeId(input.id, 'artifact id');
    requireOperationId(input.clientOperationId);
    assertAgentOwnerScope(input.owner);
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const run = requireRun(this.state, input.runId);
    assertArtifactBelongsToRun(input, run);
    const content = encodeArtifactContent(input.content);
    const fingerprint = requestFingerprint({
      id: input.id,
      owner: input.owner,
      runId: input.runId,
      kind: input.kind,
      contentSha256: content.sha256,
      byteCount: content.bytes.byteLength
    });
    if (
      await this.database.read((reader) =>
        replayedOperation(reader, {
          owner: input.owner,
          operationId: input.clientOperationId,
          type: 'ARTIFACT_CREATED',
          artifactId: input.id,
          requestFingerprint: fingerprint
        })
      )
    ) {
      return clone(requireArtifact(this.state, input.id));
    }
    const reference = await this.managedFiles.publish(
      artifactStorageKey(input.id, 1),
      content.bytes
    );
    try {
      return await this.mutate((draft, transaction) => {
        const run = requireRun(draft, input.runId);
        assertArtifactBelongsToRun(input, run);
        const replay = replayedOperation(transaction, {
          owner: input.owner,
          operationId: input.clientOperationId,
          type: 'ARTIFACT_CREATED',
          artifactId: input.id,
          requestFingerprint: fingerprint
        });
        if (replay) return requireArtifact(draft, input.id);
        if (draft.artifacts.some((artifact) => artifact.id === input.id)) {
          throw new Error(`Agent runtime artifact already exists: ${input.id}`);
        }
        if (draft.artifacts.length >= AGENT_RUNTIME_LIMITS.maxArtifacts) {
          throw new Error('Agent runtime artifact limit reached.');
        }
        const now = this.now();
        const artifact: AgentRuntimeArtifactRecord = {
          id: input.id,
          owner: clone(input.owner),
          runId: input.runId,
          kind: input.kind,
          clientOperationId: input.clientOperationId,
          requestFingerprint: fingerprint,
          storageKey: reference.storageKey,
          contentSha256: reference.sha256,
          byteCount: reference.byteCount,
          recordRevision: 1,
          createdAt: now,
          updatedAt: now
        };
        draft.artifacts.push(artifact);
        appendEvent(draft, this.createId, now, {
          type: 'ARTIFACT_CREATED',
          owner: artifact.owner,
          runId: artifact.runId,
          artifactId: artifact.id,
          operationId: input.clientOperationId,
          payload: {
            kind: artifact.kind,
            contentSha256: artifact.contentSha256,
            byteCount: artifact.byteCount,
            requestFingerprint: fingerprint
          }
        });
        return artifact;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences([reference]);
      throw error;
    }
  }

  async updateArtifact(input: {
    artifactId: string;
    expectedRevision: number;
    clientOperationId: string;
    content: string;
  }): Promise<AgentRuntimeArtifactRecord> {
    requireOperationId(input.clientOperationId);
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const content = encodeArtifactContent(input.content);
    const fingerprint = requestFingerprint({
      artifactId: input.artifactId,
      expectedRevision: input.expectedRevision,
      contentSha256: content.sha256,
      byteCount: content.bytes.byteLength
    });
    const current = requireArtifact(this.state, input.artifactId);
    if (
      await this.database.read((reader) =>
        replayedOperation(reader, {
          owner: current.owner,
          operationId: input.clientOperationId,
          type: 'ARTIFACT_UPDATED',
          artifactId: input.artifactId,
          requestFingerprint: fingerprint
        })
      )
    ) {
      return clone(requireArtifact(this.state, input.artifactId));
    }
    if (current.recordRevision !== input.expectedRevision) {
      throw new Error('Agent runtime artifact changed before the requested update.');
    }
    const revision = current.recordRevision + 1;
    const reference = await this.managedFiles.publish(
      artifactStorageKey(current.id, revision),
      content.bytes
    );
    let stored: AgentRuntimeArtifactRecord;
    try {
      stored = await this.mutate((draft, transaction) => {
        const existingArtifact = requireArtifact(draft, input.artifactId);
        const replay = replayedOperation(transaction, {
          owner: existingArtifact.owner,
          operationId: input.clientOperationId,
          type: 'ARTIFACT_UPDATED',
          artifactId: input.artifactId,
          requestFingerprint: fingerprint
        });
        if (replay) return requireArtifact(draft, input.artifactId);
        const index = draft.artifacts.findIndex(
          (candidate) => candidate.id === input.artifactId
        );
        if (index < 0) {
          throw new Error(`Agent runtime artifact not found: ${input.artifactId}`);
        }
        const existing = draft.artifacts[index]!;
        if (existing.recordRevision !== input.expectedRevision) {
          throw new Error('Agent runtime artifact changed before the requested update.');
        }
        const stored: AgentRuntimeArtifactRecord = {
          ...existing,
          clientOperationId: input.clientOperationId,
          requestFingerprint: fingerprint,
          storageKey: reference.storageKey,
          contentSha256: reference.sha256,
          byteCount: reference.byteCount,
          recordRevision: revision,
          updatedAt: this.now()
        };
        draft.artifacts[index] = stored;
        appendEvent(draft, this.createId, stored.updatedAt, {
          type: 'ARTIFACT_UPDATED',
          owner: stored.owner,
          runId: stored.runId,
          artifactId: stored.id,
          operationId: input.clientOperationId,
          payload: {
            kind: stored.kind,
            contentSha256: stored.contentSha256,
            byteCount: stored.byteCount,
            requestFingerprint: fingerprint
          }
        });
        return stored;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences([reference]);
      throw error;
    }
    await this.stateMapper.retryPendingGarbageCollection();
    return stored;
  }

  async appendArtifact(
    artifactId: string,
    chunk: string,
    operationId: string
  ): Promise<AgentRuntimeArtifactRecord> {
    requireOperationId(operationId);
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const bytes = Buffer.from(chunk, 'utf8');
    const fingerprint = requestFingerprint({
      artifactId,
      chunkSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      byteCount: bytes.byteLength
    });
    const currentArtifact = requireArtifact(this.state, artifactId);
    if (
      await this.database.read((reader) =>
        replayedOperation(reader, {
          owner: currentArtifact.owner,
          operationId,
          type: 'ARTIFACT_UPDATED',
          artifactId,
          requestFingerprint: fingerprint
        })
      )
    ) {
      return clone(requireArtifact(this.state, artifactId));
    }
    const current = await this.managedFiles.read(
      managedReference(currentArtifact),
      AGENT_RUNTIME_LIMITS.maxArtifactBytes
    );
    const combined = Buffer.concat([current, bytes]);
    if (combined.byteLength > AGENT_RUNTIME_LIMITS.maxArtifactBytes) {
      throw new Error('Agent runtime artifact exceeds its safety limit.');
    }
    const revision = currentArtifact.recordRevision + 1;
    const reference = await this.managedFiles.publish(
      artifactStorageKey(currentArtifact.id, revision),
      combined
    );
    let stored: AgentRuntimeArtifactRecord;
    try {
      stored = await this.mutate((draft, transaction) => {
        const existingArtifact = requireArtifact(draft, artifactId);
        if (
          replayedOperation(transaction, {
            owner: existingArtifact.owner,
            operationId,
            type: 'ARTIFACT_UPDATED',
            artifactId,
            requestFingerprint: fingerprint
          })
        ) {
          return requireArtifact(draft, artifactId);
        }
        const index = draft.artifacts.findIndex(
          (candidate) => candidate.id === artifactId
        );
        if (index < 0) {
          throw new Error(`Agent runtime artifact not found: ${artifactId}`);
        }
        const existing = draft.artifacts[index]!;
        if (existing.kind !== 'OUTPUT' && existing.kind !== 'DIAGNOSTIC') {
          throw new Error('Only streamed Agent runtime artifacts can be appended.');
        }
        if (existing.recordRevision !== currentArtifact.recordRevision) {
          throw new Error('Agent runtime artifact changed before the requested append.');
        }
        const stored: AgentRuntimeArtifactRecord = {
          ...existing,
          clientOperationId: operationId,
          requestFingerprint: fingerprint,
          storageKey: reference.storageKey,
          contentSha256: reference.sha256,
          byteCount: reference.byteCount,
          recordRevision: revision,
          updatedAt: this.now()
        };
        draft.artifacts[index] = stored;
        appendEvent(draft, this.createId, stored.updatedAt, {
          type: 'ARTIFACT_UPDATED',
          owner: stored.owner,
          runId: stored.runId,
          artifactId: stored.id,
          operationId,
          payload: {
            kind: stored.kind,
            appendedByteCount: bytes.byteLength,
            contentSha256: stored.contentSha256,
            byteCount: stored.byteCount,
            requestFingerprint: fingerprint
          }
        });
        return stored;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences([reference]);
      throw error;
    }
    await this.stateMapper.retryPendingGarbageCollection();
    return stored;
  }

  async writeFinalArtifact(input: {
    artifactId: string;
    owner: AgentOwnerScope;
    runId: string;
    clientOperationId: string;
    content: string;
  }): Promise<AgentRuntimeArtifactRecord> {
    requireSafeId(input.artifactId, 'artifact id');
    requireOperationId(input.clientOperationId);
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const currentRun = requireRun(this.state, input.runId);
    const content = encodeArtifactContent(input.content);
    if (currentRun.finalArtifactId) {
      const existing = requireArtifact(this.state, currentRun.finalArtifactId);
      if (existing.contentSha256 !== content.sha256) {
        throw new Error('Agent runtime final artifact already exists with different content.');
      }
      return clone(existing);
    }
    const reference = await this.managedFiles.publish(
      artifactStorageKey(input.artifactId, 1),
      content.bytes
    );
    try {
      return await this.mutate((draft, transaction) => {
        const run = requireRun(draft, input.runId);
        if (agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(input.owner)) {
          throw new Error('Agent runtime final artifact ownership does not match its run.');
        }
        const fingerprint = requestFingerprint({
          artifactId: input.artifactId,
          owner: input.owner,
          runId: input.runId,
          contentSha256: content.sha256,
          byteCount: content.bytes.byteLength
        });
        if (
          replayedOperation(transaction, {
            owner: input.owner,
            operationId: input.clientOperationId,
            type: 'ARTIFACT_CREATED',
            runId: input.runId,
            artifactId: input.artifactId,
            requestFingerprint: fingerprint
          })
        ) {
          return requireArtifact(draft, input.artifactId);
        }
        if (run.finalArtifactId) {
          const existing = requireArtifact(draft, run.finalArtifactId);
          if (existing.contentSha256 !== content.sha256) {
            throw new Error(
              'Agent runtime final artifact already exists with different content.'
            );
          }
          return existing;
        }
        if (draft.artifacts.some((candidate) => candidate.id === input.artifactId)) {
          throw new Error(`Agent runtime artifact already exists: ${input.artifactId}`);
        }
        if (draft.artifacts.length >= AGENT_RUNTIME_LIMITS.maxArtifacts) {
          throw new Error('Agent runtime artifact limit reached.');
        }
        const now = this.now();
        const stored: AgentRuntimeArtifactRecord = {
          id: input.artifactId,
          owner: clone(input.owner),
          runId: input.runId,
          kind: 'FINAL',
          clientOperationId: input.clientOperationId,
          requestFingerprint: fingerprint,
          storageKey: reference.storageKey,
          contentSha256: reference.sha256,
          byteCount: reference.byteCount,
          recordRevision: 1,
          createdAt: now,
          updatedAt: now
        };
        draft.artifacts.push(stored);
        replaceRun(draft, {
          ...run,
          finalArtifactId: stored.id,
          recordRevision: run.recordRevision + 1
        });
        appendEvent(draft, this.createId, now, {
          type: 'ARTIFACT_CREATED',
          owner: stored.owner,
          runId: stored.runId,
          artifactId: stored.id,
          operationId: input.clientOperationId,
          payload: {
            kind: stored.kind,
            contentSha256: stored.contentSha256,
            byteCount: stored.byteCount,
            requestFingerprint: fingerprint
          }
        });
        return stored;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences([reference]);
      throw error;
    }
  }

  async getArtifact(artifactId: string): Promise<AgentRuntimeArtifactRecord | undefined> {
    await this.init();
    return clone(this.state.artifacts.find((artifact) => artifact.id === artifactId));
  }

  async readArtifact(artifactId: string): Promise<string> {
    await this.init();
    const artifact = this.state.artifacts.find((candidate) => candidate.id === artifactId);
    if (!artifact) throw new Error(`Agent runtime artifact not found: ${artifactId}`);
    const bytes = await this.managedFiles.read(
      managedReference(artifact),
      AGENT_RUNTIME_LIMITS.maxArtifactBytes
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  async recordTelemetry(
    input: RecordRuntimeTelemetryInput
  ): Promise<AgentRuntimeTelemetryRecord> {
    // A caller already inside an application transaction must update the
    // transaction-local state so the complete operation can commit or roll back.
    if (this.database.hasCurrentWriteTransaction()) {
      return this.recordTelemetryInCurrentTransaction(input);
    }
    await this.init();
    return this.recordTelemetryDirect(clone(input));
  }

  private recordTelemetryInCurrentTransaction(
    input: RecordRuntimeTelemetryInput
  ): Promise<AgentRuntimeTelemetryRecord> {
    return this.mutate((draft) => {
      requireSafeId(input.id, 'telemetry id');
      requireOperationId(input.clientOperationId);
      requireTimestamp(input.observedAt);
      assertTelemetryPayload(input.payload);
      if (input.owner) assertAgentOwnerScope(input.owner);
      const fingerprint = requestFingerprint(input);
      const operationOwner = input.owner ? agentOwnerScopeKey(input.owner) : 'app';
      const existing = draft.telemetryRecords.find(
        (record) =>
          `${record.owner ? agentOwnerScopeKey(record.owner) : 'app'}:${record.clientOperationId}` ===
          `${operationOwner}:${input.clientOperationId}`
      );
      if (existing) {
        if (existing.requestFingerprint !== fingerprint) {
          throw new Error('Agent runtime telemetry operation conflicts with its durable request.');
        }
        return existing;
      }
      if (draft.telemetryRecords.some((record) => record.id === input.id)) {
        throw new Error(`Agent runtime telemetry already exists: ${input.id}`);
      }
      if (draft.telemetryRecords.length >= AGENT_RUNTIME_LIMITS.maxTelemetryRecords) {
        throw new Error('Agent runtime telemetry limit reached.');
      }
      assertTelemetryReferences(draft, input);
      const record: AgentRuntimeTelemetryRecord = {
        ...clone(input),
        requestFingerprint: fingerprint,
        createdAt: this.now()
      };
      draft.telemetryRecords.push(record);
      appendEvent(draft, this.createId, record.createdAt, {
        type: 'TELEMETRY_RECORDED',
        owner: record.owner,
        runId: record.runId,
        sessionId: record.sessionId,
        operationId: record.clientOperationId,
        payload: {
          telemetryId: record.id,
          kind: record.kind,
          requestFingerprint: record.requestFingerprint
        }
      });
      return record;
    });
  }

  private async recordTelemetryDirect(
    input: RecordRuntimeTelemetryInput
  ): Promise<AgentRuntimeTelemetryRecord> {
    requireSafeId(input.id, 'telemetry id');
    if (!TELEMETRY_KINDS.has(input.kind)) {
      throw new Error('Agent runtime telemetry kind is invalid.');
    }
    requireOperationId(input.clientOperationId);
    requireTimestamp(input.observedAt);
    assertTelemetryPayload(input.payload);
    if (input.owner) assertAgentOwnerScope(input.owner);
    const fingerprint = requestFingerprint(input);
    const owner = runtimeOwnerColumns(input.owner);

    const stored = await this.database.write((transaction) => {
      const receiptReplay = replayedOperation(transaction, {
        owner: input.owner,
        operationId: input.clientOperationId,
        type: 'TELEMETRY_RECORDED',
        requestFingerprint: fingerprint
      });
      const replay = transaction.get<{
        request_fingerprint: string;
        payload_json: string;
      }>(
        `SELECT request_fingerprint, payload_json
         FROM runtime_telemetry
         WHERE coalesce(owner_kind, 'APP') = ?
           AND coalesce(task_id, '') = ?
           AND coalesce(generation_id, '') = ?
           AND coalesce(request_id, '') = ?
           AND client_operation_id = ?`,
        [
          owner.owner_kind ?? 'APP',
          owner.task_id ?? '',
          owner.generation_id ?? '',
          owner.request_id ?? '',
          input.clientOperationId
        ]
      );
      if (replay) {
        if (replay.request_fingerprint !== fingerprint) {
          throw new Error('Agent runtime telemetry operation conflicts with its durable request.');
        }
        const record = parseStoredTelemetry(replay.payload_json);
        if (!receiptReplay) {
          persistRuntimeOperationReceipt(transaction, {
            owner: record.owner,
            operationId: record.clientOperationId,
            type: 'TELEMETRY_RECORDED',
            sessionId: record.sessionId,
            runId: record.runId,
            requestFingerprint: record.requestFingerprint,
            createdAt: record.createdAt
          });
        }
        return record;
      }
      if (receiptReplay) {
        throw new Error('Agent runtime telemetry receipt target is missing.');
      }
      if (
        transaction.get('SELECT 1 AS present FROM runtime_telemetry WHERE id = ?', [input.id])
      ) {
        throw new Error(`Agent runtime telemetry already exists: ${input.id}`);
      }

      const state = this.committedState;
      if (state.telemetryRecords.length >= AGENT_RUNTIME_LIMITS.maxTelemetryRecords) {
        throw new Error('Agent runtime telemetry limit reached.');
      }
      assertTelemetryReferencesInDatabase(transaction, input, owner);

      const metadata = transaction.get<RuntimeMetadataRecord>(
        `SELECT record_revision, next_event_ordinal, next_queue_ordinal, shutdown_latched
         FROM store_metadata WHERE domain = 'RUNTIME'`
      );
      if (
        !metadata ||
        Number(metadata.record_revision) !== state.revision ||
        Number(metadata.next_event_ordinal) !== state.nextEventOrdinal ||
        Number(metadata.next_queue_ordinal) !== state.nextQueueOrdinal ||
        (metadata.shutdown_latched === 1 || metadata.shutdown_latched === 1n) !==
          state.shutdownLatched
      ) {
        throw new Error('Runtime persistence metadata does not match its in-memory projection.');
      }

      const createdAt = this.now();
      requireTimestamp(createdAt);
      const record: AgentRuntimeTelemetryRecord = {
        ...input,
        requestFingerprint: fingerprint,
        createdAt
      };
      const event: AgentRuntimeEventRecord = {
        id: this.createId(),
        ordinal: state.nextEventOrdinal,
        type: 'TELEMETRY_RECORDED',
        owner: record.owner,
        runId: record.runId,
        sessionId: record.sessionId,
        operationId: record.clientOperationId,
        occurredAt: createdAt,
        payload: {
          telemetryId: record.id,
          kind: record.kind,
          requestFingerprint: record.requestFingerprint
        }
      };
      requireSafeId(event.id, 'runtime event id');

      transaction.run(
        `INSERT INTO runtime_telemetry (
           id, kind, owner_kind, task_id, generation_id, request_id,
           session_id, run_id, server_instance_id,
           provider_identity, client_operation_id, request_fingerprint,
           observed_at, created_at, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.kind,
          owner.owner_kind,
          owner.task_id,
          owner.generation_id,
          owner.request_id,
          record.sessionId ?? null,
          record.runId ?? null,
          record.serverInstanceId ?? null,
          record.providerIdentity ?? null,
          record.clientOperationId,
          record.requestFingerprint,
          record.observedAt,
          record.createdAt,
          JSON.stringify(record)
        ]
      );
      insertRuntimeEvents(transaction, [event], event.ordinal + 1);
      persistRuntimeOperationReceipts(transaction, [event]);
      const nextRevision = state.revision + 1;
      const nextEventOrdinal = state.nextEventOrdinal + 1;
      const metadataUpdate = transaction.run(
        `UPDATE store_metadata
         SET record_revision = ?, next_event_ordinal = ?, updated_at = ?
         WHERE domain = 'RUNTIME'`,
        [nextRevision, nextEventOrdinal, new Date().toISOString()]
      );
      if (Number(metadataUpdate.changes) !== 1) {
        throw new Error('Runtime persistence metadata is missing.');
      }

      transaction.afterCommit(() => {
        state.telemetryRecords.push(frozen(record));
        state.revision = nextRevision;
        state.nextEventOrdinal = nextEventOrdinal;
      });
      return record;
    });
    return clone(stored);
  }

  async listTelemetryByOwner(owner: AgentOwnerScope): Promise<AgentRuntimeTelemetryRecord[]> {
    await this.init();
    const ownerKey = agentOwnerScopeKey(owner);
    return clone(
      this.state.telemetryRecords.filter(
        (record) => record.owner && agentOwnerScopeKey(record.owner) === ownerKey
      )
    );
  }

  async updateRun(
    runId: string,
    expectedRevision: number,
    update: Partial<
      Pick<
        AgentRuntimeRunRecord,
        | 'serverInstanceId'
        | 'providerTurnId'
        | 'status'
        | 'delivery'
        | 'interruptDelivery'
        | 'recoveryState'
        | 'observedSettings'
        | 'terminalReason'
        | 'providerTerminalSource'
        | 'repositoryIntegrity'
        | 'finalArtifactId'
        | 'startedAt'
        | 'stopRequestedAt'
        | 'lastEventAt'
        | 'endedAt'
        | 'attachmentSubmissions'
        | 'providerTerminalRawMessage'
        | 'taskDetails'
      >
    >,
    operationId: string
  ): Promise<AgentRuntimeRunRecord> {
    return this.mutate((draft, transaction) =>
      updateRuntimeRunRecord(
        draft,
        transaction,
        runId,
        expectedRevision,
        update,
        operationId,
        this.now(),
        this.createId
      )
    );
  }

  async upsertItem(input: CreateRuntimeItemInput): Promise<AgentRuntimeItemRecord> {
    return this.mutate((draft, transaction) => {
      requireOperationId(input.clientOperationId);
      const run = requireOwnedRun(draft, input.owner, input.runId, input.sessionId);
      const fingerprint = requestFingerprint(input);
      if (
        replayedOperation(transaction, {
          owner: run.owner,
          operationId: input.clientOperationId,
          type: 'ITEM_UPSERTED',
          runId: input.runId,
          requestFingerprint: fingerprint
        })
      ) {
        return requireItemByProviderId(draft, input.runId, input.providerItemId);
      }
      const index = draft.items.findIndex(
        (item) =>
          item.runId === input.runId &&
          item.providerItemId === input.providerItemId
      );
      const existing = index >= 0 ? draft.items[index] : undefined;
      if (existing && input.id && input.id !== existing.id) {
        throw new Error('Agent runtime item identity changed across observations.');
      }
      const status = input.status === 'FAILED' && wasRefused(draft, input) ? 'DECLINED' : input.status;
      if (!existing && draft.items.length >= AGENT_RUNTIME_LIMITS.maxTypedRecords) {
        throw new Error('Agent runtime typed-record limit reached.');
      }
      if (existing) validateItemTransition(existing.status, status);
      if (input.outputArtifactId) {
        const artifact = requireArtifact(draft, input.outputArtifactId);
        if (artifact.runId !== run.id || artifact.owner.kind !== run.owner.kind ||
          agentOwnerScopeKey(artifact.owner) !== agentOwnerScopeKey(run.owner)) {
          throw new Error('Agent runtime item output artifact does not match its run.');
        }
      }
      assertOptionalProtocolReference(draft, input.rawMessage, run, 'item');
      const now = this.now();
      const stored: AgentRuntimeItemRecord = existing
        ? {
            ...existing,
            ...clone(input),
            status,
            id: existing.id,
            requestFingerprint: fingerprint,
            recordRevision: existing.recordRevision + 1,
            createdAt: existing.createdAt,
            updatedAt: now
          }
        : {
            ...clone(input),
            status,
            id: input.id ?? this.createId(),
            requestFingerprint: fingerprint,
            recordRevision: 1,
            createdAt: now,
            updatedAt: now
          };
      requireSafeId(stored.id, 'item id');
      if (existing) draft.items[index] = stored;
      else draft.items.push(stored);
      appendEvent(draft, this.createId, now, {
        type: 'ITEM_UPSERTED',
        owner: stored.owner,
        sessionId: stored.sessionId,
        runId: stored.runId,
        operationId: stored.clientOperationId,
        payload: {
          recordId: stored.id,
          providerItemId: stored.providerItemId,
          status: stored.status,
          requestFingerprint: fingerprint
        }
      });
      return stored;
    });
  }

  async listItemsForRun(runId: string): Promise<AgentRuntimeItemRecord[]> {
    await this.init();
    return clone(this.state.items.filter((item) => item.runId === runId));
  }

  async getItemByProviderId(
    runId: string,
    providerItemId: string
  ): Promise<AgentRuntimeItemRecord | undefined> {
    await this.init();
    return clone(
      this.state.items.find(
        (item) => item.runId === runId && item.providerItemId === providerItemId
      )
    );
  }

  async createInteraction(
    input: CreateRuntimeInteractionInput
  ): Promise<AgentRuntimeInteractionRecord> {
    return this.mutate((draft, transaction) => {
      requireOperationId(input.clientOperationId);
      const run = requireOwnedRun(draft, input.owner, input.runId, input.sessionId);
      const session = requireSession(draft, input.sessionId);
      if (run.serverInstanceId !== input.serverInstanceId) {
        throw new Error('Agent runtime interaction server does not match its run.');
      }
      assertProtocolReference(
        draft,
        input.requestRawMessage,
        run,
        input.serverInstanceId,
        'interaction request'
      );
      const fingerprint = requestFingerprint(input);
      const sameOccurrence = draft.interactions.find(
        (interaction) =>
          interaction.serverInstanceId === input.serverInstanceId &&
          interaction.providerRequestId === input.providerRequestId &&
          interaction.requestRawMessage.sequence === input.requestRawMessage.sequence
      );
      if (sameOccurrence) {
        if (
          replayedOperation(transaction, {
            owner: run.owner,
            operationId: input.clientOperationId,
            type: 'INTERACTION_CREATED',
            runId: input.runId,
            requestFingerprint: fingerprint
          })
        ) {
          return sameOccurrence;
        }
        throw new Error('Duplicate agent runtime interaction conflicts with its first occurrence.');
      }
      if (
        draft.interactions.some(
          (interaction) =>
            interaction.serverInstanceId === input.serverInstanceId &&
            interaction.providerRequestId === input.providerRequestId &&
            isActiveInteractionStatus(interaction.status)
        )
      ) {
        throw new Error('Provider reused an active agent runtime interaction id.');
      }
      if (draft.interactions.length >= AGENT_RUNTIME_LIMITS.maxTypedRecords) {
        throw new Error('Agent runtime typed-record limit reached.');
      }
      const now = this.now();
      const stored: AgentRuntimeInteractionRecord = {
        ...clone(input),
        id: this.createId(),
        status: 'PENDING',
        requestFingerprint: fingerprint,
        recordRevision: 1,
        requestedAt: now
      };
      requireSafeId(stored.id, 'interaction id');
      draft.interactions.push(stored);
      const awaiting =
        stored.type === 'USER_INPUT' ? 'AWAITING_USER_INPUT' : 'AWAITING_APPROVAL';
      if (run.status === 'RUNNING') {
        replaceRun(draft, {
          ...run,
          status: awaiting,
          recordRevision: run.recordRevision + 1,
          lastEventAt: now
        });
      } else if (run.status !== awaiting) {
        throw new Error('Agent runtime interaction requires an active provider run.');
      }
      if (['ACTIVE', 'IDLE', 'NOT_LOADED'].includes(session.status)) {
        replaceSession(draft, {
          ...session,
          status: awaiting,
          recordRevision: session.recordRevision + 1,
          updatedAt: now
        });
      } else if (session.status !== awaiting && session.status !== 'NOT_LOADED') {
        throw new Error('Agent runtime interaction requires an active provider session.');
      }
      appendEvent(draft, this.createId, now, {
        type: 'INTERACTION_CREATED',
        owner: stored.owner,
        sessionId: stored.sessionId,
        runId: stored.runId,
        operationId: stored.clientOperationId,
        payload: {
          recordId: stored.id,
          type: stored.type,
          requestFingerprint: fingerprint
        }
      });
      return stored;
    });
  }

  async getInteraction(
    id: string
  ): Promise<AgentRuntimeInteractionRecord | undefined> {
    await this.init();
    return clone(this.state.interactions.find((interaction) => interaction.id === id));
  }

  async getInteractionByProviderId(
    serverInstanceId: string,
    providerRequestId: string | number
  ): Promise<AgentRuntimeInteractionRecord | undefined> {
    await this.init();
    return clone(
      this.state.interactions.find(
        (interaction) =>
          interaction.serverInstanceId === serverInstanceId &&
          interaction.providerRequestId === providerRequestId &&
          isActiveInteractionStatus(interaction.status)
      ) ??
        [...this.state.interactions]
          .reverse()
          .find(
            (interaction) =>
              interaction.serverInstanceId === serverInstanceId &&
              interaction.providerRequestId === providerRequestId
          )
    );
  }

  async updateInteraction(
    id: string,
    expectedRevision: number,
    expectedStatus: AgentRuntimeInteractionRecord['status'],
    update: RuntimeInteractionUpdate,
    operationId: string
  ): Promise<AgentRuntimeInteractionRecord> {
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const existing = requireInteraction(draft, id);
      const fingerprint = requestFingerprint({ id, expectedStatus, update });
      if (
        replayedOperation(transaction, {
          owner: existing.owner,
          operationId,
          type: 'INTERACTION_UPDATED',
          requestFingerprint: fingerprint
        })
      ) {
        return existing;
      }
      const index = draft.interactions.findIndex((interaction) => interaction.id === id);
      if (index < 0) throw new Error(`Agent runtime interaction not found: ${id}`);
      if (existing.recordRevision !== expectedRevision) {
        throw new Error('Agent runtime interaction changed before the requested update.');
      }
      if (existing.status !== expectedStatus) {
        throw new Error(
          `Agent runtime interaction is ${existing.status}; expected ${expectedStatus}.`
        );
      }
      const status = update.status ?? existing.status;
      validateInteractionTransition(existing.status, status);
      const run = requireOwnedRun(
        draft,
        existing.owner,
        existing.runId,
        existing.sessionId
      );
      assertOptionalProtocolReference(
        draft,
        update.responseRawMessage,
        run,
        'interaction response',
        existing.serverInstanceId
      );
      const stored: AgentRuntimeInteractionRecord = {
        ...existing,
        ...clone(update),
        status,
        clientOperationId: operationId,
        requestFingerprint: fingerprint,
        recordRevision: existing.recordRevision + 1
      };
      draft.interactions[index] = stored;
      appendEvent(draft, this.createId, this.now(), {
        type: 'INTERACTION_UPDATED',
        owner: stored.owner,
        sessionId: stored.sessionId,
        runId: stored.runId,
        operationId,
        payload: {
          recordId: stored.id,
          fromStatus: existing.status,
          status: stored.status,
          requestFingerprint: fingerprint
        }
      });
      return stored;
    });
  }

  async listInteractionsByOwner(
    owner: AgentOwnerScope
  ): Promise<AgentRuntimeInteractionRecord[]> {
    await this.init();
    const ownerKey = agentOwnerScopeKey(owner);
    return clone(
      this.state.interactions.filter(
        (interaction) => agentOwnerScopeKey(interaction.owner) === ownerKey
      )
    );
  }

  async recordPlanRevision(
    input: CreateRuntimePlanRevisionInput
  ): Promise<AgentRuntimePlanRevisionRecord> {
    return this.mutate((draft) => {
      const run = requireOwnedRun(draft, input.owner, input.runId, input.sessionId);
      const fingerprint = requestFingerprint(input);
      const replay = replayImmutableRecord(
        draft.planRevisions,
        input.owner,
        input.clientOperationId,
        fingerprint,
        'plan revision'
      );
      if (replay) return replay;
      assertProtocolReference(draft, input.rawMessage, run, undefined, 'plan revision');
      const stored: AgentRuntimePlanRevisionRecord = {
        ...clone(input),
        id: this.createId(),
        revision:
          draft.planRevisions.filter((record) => record.runId === input.runId).length + 1,
        requestFingerprint: fingerprint,
        recordRevision: 1,
        observedAt: this.now()
      };
      requireSafeId(stored.id, 'plan revision id');
      draft.planRevisions.push(stored);
      appendTypedRecordEvent(draft, this.createId, stored, 'PLAN_RECORDED');
      return stored;
    });
  }

  async recordUsageSnapshot(
    input: CreateRuntimeUsageSnapshotInput
  ): Promise<AgentRuntimeUsageSnapshotRecord> {
    return this.mutate((draft) => {
      const session = requireOwnedSession(draft, input.owner, input.sessionId);
      const run = input.runId
        ? requireOwnedRun(draft, input.owner, input.runId, input.sessionId)
        : undefined;
      const fingerprint = requestFingerprint(input);
      const replay = replayImmutableRecord(
        draft.usageSnapshots,
        input.owner,
        input.clientOperationId,
        fingerprint,
        'usage snapshot'
      );
      if (replay) return replay;
      assertProtocolReference(draft, input.rawMessage, run, undefined, 'usage snapshot', session);
      const stored = immutableObservation(
        input,
        this.createId(),
        fingerprint,
        this.now()
      ) as AgentRuntimeUsageSnapshotRecord;
      draft.usageSnapshots.push(stored);
      appendTypedRecordEvent(draft, this.createId, stored, 'USAGE_RECORDED');
      return stored;
    });
  }

  async recordSettingsObservation(
    input: CreateRuntimeSettingsObservationInput
  ): Promise<AgentRuntimeSettingsObservationRecord> {
    return this.mutate((draft) => {
      const session = requireOwnedSession(draft, input.owner, input.sessionId);
      const run = input.runId
        ? requireOwnedRun(draft, input.owner, input.runId, input.sessionId)
        : undefined;
      const normalized = {
        ...input,
        settings: { ...input.settings, runtimeId: session.runtimeId }
      };
      const fingerprint = requestFingerprint(normalized);
      const replay = replayImmutableRecord(
        draft.settingsObservations,
        input.owner,
        input.clientOperationId,
        fingerprint,
        'settings observation'
      );
      if (replay) return replay;
      assertOptionalProtocolReference(
        draft,
        input.rawMessage,
        run,
        'settings observation',
        undefined,
        session
      );
      const stored = immutableObservation(
        normalized,
        this.createId(),
        fingerprint,
        this.now()
      ) as AgentRuntimeSettingsObservationRecord;
      draft.settingsObservations.push(stored);
      appendTypedRecordEvent(draft, this.createId, stored, 'SETTINGS_RECORDED');
      return stored;
    });
  }

  async recordSubagentObservation(
    input: CreateRuntimeSubagentObservationInput
  ): Promise<AgentRuntimeSubagentObservationRecord> {
    return this.mutate((draft) => {
      const session = requireOwnedSession(draft, input.owner, input.sessionId);
      const parent = requireOwnedSession(draft, input.owner, input.parentSessionId);
      if (input.parentRunId) {
        requireOwnedRun(draft, input.owner, input.parentRunId, parent.id);
      }
      const fingerprint = requestFingerprint(input);
      const replay = replayImmutableRecord(
        draft.subagentObservations,
        input.owner,
        input.clientOperationId,
        fingerprint,
        'subagent observation'
      );
      if (replay) return replay;
      assertProtocolReference(
        draft,
        input.rawMessage,
        undefined,
        undefined,
        'subagent observation',
        parent
      );
      if (session.runtimeId !== parent.runtimeId) {
        throw new Error('Agent runtime subagent observation crosses runtimes.');
      }
      const stored = immutableObservation(
        input,
        this.createId(),
        fingerprint,
        this.now()
      ) as AgentRuntimeSubagentObservationRecord;
      draft.subagentObservations.push(stored);
      appendTypedRecordEvent(draft, this.createId, stored, 'SUBAGENT_RECORDED');
      return stored;
    });
  }

  taskAgentRuntimeAccess(eventSink?: TaskRuntimeEventSink): TaskAgentRuntimeAccess {
    const store = this;
    return {
      async snapshot() {
        await store.init();
        return projectTaskRuntimeSnapshot(store.state, store.artifactsDir, store.taskProjection(store.state));
      },
      createTaskSession(input) {
        return store.createTaskSession(input);
      },
      createTaskRun(input) {
        return store.createTaskRun(input);
      },
      async getAgentSession(sessionId) {
        const session = await store.getSession(sessionId);
        return session?.owner.kind === 'TASK' ? projectTaskSession(session) : undefined;
      },
      async getAgentSessionByProviderId(runtimeId, providerSessionId) {
        const session = await store.getSessionByProviderId(providerSessionId, runtimeId);
        return session?.owner.kind === 'TASK' ? projectTaskSession(session) : undefined;
      },
      async updateAgentSession(sessionId, update, operationId) {
        const existing = await store.requireTaskSession(sessionId);
        const stored = await store.updateSession(
          sessionId,
          existing.recordRevision,
          runtimeSessionUpdate(update),
          operationId
        );
        return projectTaskSession(stored);
      },
      async updateAgentSessionAccess(sessionId, update, operationId) {
        const existing = await store.requireTaskSession(sessionId);
        const stored = await store.updateSession(
          sessionId,
          existing.recordRevision,
          clone(update),
          operationId
        );
        return projectTaskSession(stored);
      },
      async getRun(runId) {
        const run = await store.getRun(runId);
        return run?.owner.kind === 'TASK'
          ? projectTaskRun(run, store.state)
          : undefined;
      },
      async getRunByProviderTurnId(runtimeId, providerTurnId) {
        const run = await store.getRunByProviderTurnId(providerTurnId, runtimeId);
        return run?.owner.kind === 'TASK'
          ? projectTaskRun(run, store.state)
          : undefined;
      },
      async getActiveRunForSession(sessionId) {
        await store.init();
        const run = [...store.state.runs]
          .reverse()
          .find(
            (candidate) =>
              candidate.owner.kind === 'TASK' &&
              candidate.sessionId === sessionId &&
              (candidate.status === 'QUEUED' || isActiveRuntimeStatus(candidate.status))
          );
        return run?.owner.kind === 'TASK'
          ? projectTaskRun(run, store.state)
          : undefined;
      },
      async getRunsRequiringRecovery(options) {
        const runs = await store.getRunsRequiringRecovery(options);
        return runs
          .reverse()
          .filter((run) => run.owner.kind === 'TASK')
          .map((run) => projectTaskRun(run, store.state));
      },
      async updateRun(runId, update, operationId) {
        const existing = await store.requireTaskRun(runId);
        const stored = await store.updateRun(
          runId,
          existing.recordRevision,
          runtimeRunUpdate(existing, update, store.now()),
          operationId
        );
        return projectTaskRun(stored, store.state);
      },
      async getAgentItemsForRun(runId) {
        const run = await store.requireTaskRun(runId);
        return (await store.listItemsForRun(runId)).map((item) =>
          projectTaskItem(item, run)
        );
      },
      async getAgentItemByProviderId(runId, providerItemId) {
        const run = await store.requireTaskRun(runId);
        const item = await store.getItemByProviderId(runId, providerItemId);
        return item ? projectTaskItem(item, run) : undefined;
      },
      async upsertAgentItem(item, operationId) {
        const run = await store.requireTaskRun(item.runId);
        assertProjectedItemOwnership(item, run);
        const stored = await store.upsertItem({
          ...clone(item),
          owner: clone(run.owner),
          clientOperationId: operationId
        });
        return projectTaskItem(stored, run);
      },
      async getInteractionRequest(id) {
        const interaction = await store.getInteraction(id);
        if (!interaction || interaction.owner.kind !== 'TASK') return undefined;
        return projectTaskInteraction(interaction, store.state);
      },
      async getInteractionRequestByProviderId(serverInstanceId, providerRequestId) {
        const interaction = await store.getInteractionByProviderId(
          serverInstanceId,
          providerRequestId
        );
        if (!interaction || interaction.owner.kind !== 'TASK') return undefined;
        return projectTaskInteraction(interaction, store.state);
      },
      async createInteractionRequest(input, operationId) {
        const run = await store.requireTaskRun(input.runId);
        assertProjectedInteractionOwnership(input, run);
        const apply = () => store.database.write(async () => {
          const stored = await store.createInteraction({
            ...clone(input),
            owner: clone(run.owner),
            clientOperationId: operationId
          });
          // A request the person can answer is the task's own wait, whatever the runtime, so
          // its card and the Inbox show it until the request resolves. One with no answer for
          // the person leaves the task as it was: Codex answers it at once.
          if (stored.status === 'PENDING' && stored.allowedActions.length > 0) {
            const event = interactionRequestedEvent(stored, run);
            const eventOperationId = `interaction-requested:${requestFingerprint({ operationId })}`;
            await store.applyTaskRuntimeEventInternal(event, undefined, eventOperationId);
            await eventSink?.(event, eventOperationId);
          }
          return projectTaskInteraction(stored, store.state);
        });
        return eventSink?.withTaskMutation
          ? eventSink.withTaskMutation(apply)
          : apply();
      },
      async transitionInteractionRequest(
        id,
        expectedStatus,
        update,
        operationId
      ) {
        const existing = await store.getInteraction(id);
        if (!existing || existing.owner.kind !== 'TASK') {
          throw new Error(`Task agent runtime interaction not found: ${id}`);
        }
        const stored = await store.updateInteraction(
          id,
          existing.recordRevision,
          expectedStatus,
          update,
          operationId
        );
        return projectTaskInteraction(stored, store.state);
      },
      async recordAgentPlanRevision(record, operationId) {
        const run = await store.requireTaskRun(record.runId);
        assertProjectedRunObservation(record, run);
        const stored = await store.recordPlanRevision({
          ...clone(record),
          owner: clone(run.owner),
          clientOperationId: operationId
        });
        return projectTaskPlan(stored, run);
      },
      async recordAgentUsageSnapshot(record, operationId) {
        const session = await store.requireTaskSession(record.sessionId);
        assertProjectedSessionObservation(record, session);
        if (record.runId) await store.requireTaskRun(record.runId);
        const stored = await store.recordUsageSnapshot({
          ...clone(record),
          owner: clone(session.owner),
          clientOperationId: operationId
        });
        return projectTaskUsage(stored, session);
      },
      async recordAgentSettingsObservation(record, operationId) {
        const session = await store.requireTaskSession(record.sessionId);
        assertProjectedSessionObservation(record, session);
        if (record.runId) await store.requireTaskRun(record.runId);
        const stored = await store.recordSettingsObservation({
          ...clone(record),
          owner: clone(session.owner),
          clientOperationId: operationId
        });
        return projectTaskSettings(stored, session);
      },
      async recordAgentSubagentObservation(record, operationId) {
        const session = await store.requireTaskSession(record.sessionId);
        assertProjectedSessionObservation(record, session);
        const stored = await store.recordSubagentObservation({
          ...clone(record),
          owner: clone(session.owner),
          clientOperationId: operationId
        });
        return projectTaskSubagent(stored, session);
      },
      observeSubagent(input, operationId) {
        return store.observeTaskSubagent(input, operationId);
      },
      createObservedSubagentRun(input, operationId) {
        return store.createTaskObservedSubagentRun(input, operationId);
      },
      async appendArtifact(artifactId, chunk, operationId) {
        try {
          return await store.appendArtifact(artifactId, chunk, operationId);
        } catch (cause) {
          throw translateArtifactMutationError(cause);
        }
      },
      async writeFinalArtifact(taskId, runId, content, operationId) {
        const run = await store.requireTaskRun(runId);
        if (run.owner.taskId !== taskId) {
          throw new Error('Task final artifact does not match its run owner.');
        }
        try {
          return await store.writeFinalArtifact({
            artifactId: run.finalArtifactId ?? store.createId(),
            owner: run.owner,
            runId,
            clientOperationId: operationId,
            content
          });
        } catch (cause) {
          throw translateArtifactMutationError(cause);
        }
      },
      async applyTaskRuntimeEvent(event, operationId) {
        const apply = () => store.database.write(async () => {
          await store.applyTaskRuntimeEventInternal(event, undefined, operationId);
          await eventSink?.(event, operationId);
        });
        await (eventSink?.withTaskMutation
          ? eventSink.withTaskMutation(apply)
          : apply());
      },
      async applyTaskRuntimeEventIfRunStatus(event, statuses, operationId) {
        const apply = () => store.database.write(async () => {
          const applied = await store.applyTaskRuntimeEventInternal(
            event,
            statuses,
            operationId
          );
          if (applied) {
            await eventSink?.(event, operationId);
          }
          return applied;
        });
        return eventSink?.withTaskMutation
          ? eventSink.withTaskMutation(apply)
          : apply();
      }
    };
  }

  private async requireTaskSession(
    sessionId: string
  ): Promise<AgentRuntimeSessionRecord & { owner: Extract<AgentOwnerScope, { kind: 'TASK' }> }> {
    const session = await this.getSession(sessionId);
    if (!session || session.owner.kind !== 'TASK') {
      throw new Error(`Task agent runtime session not found: ${sessionId}`);
    }
    return session as AgentRuntimeSessionRecord & {
      owner: Extract<AgentOwnerScope, { kind: 'TASK' }>;
    };
  }

  private async requireTaskRun(
    runId: string
  ): Promise<AgentRuntimeRunRecord & { owner: Extract<AgentOwnerScope, { kind: 'TASK' }> }> {
    const run = await this.getRun(runId);
    if (!run || run.owner.kind !== 'TASK') {
      throw new Error(`Task agent runtime run not found: ${runId}`);
    }
    return run as AgentRuntimeRunRecord & {
      owner: Extract<AgentOwnerScope, { kind: 'TASK' }>;
    };
  }

  private async createTaskSession(
    input: CreateTaskRuntimeSessionInput
  ): Promise<AgentSessionRecord> {
    if (
      input.executionContext.primaryCwd !== input.worktreePath ||
      input.executionContext.clientOperationId !== input.operationId
    ) {
      throw new Error('Task session execution context does not match its creation request.');
    }
    const now = this.now();
    const owner = { kind: 'TASK' as const, taskId: input.taskId };
    const requestedSettings = {
      ...clone(input.requestedSettings),
      runtimeId: input.runtimeId
    };
    const model = requestedSettings.model;
    if (!model) throw new Error('Task agent session requires a resolved model.');
    const role = input.role ?? 'PRIMARY';
    const session = await this.createSession({
      id: input.id,
      owner,
      accessEpoch: createAgentSessionAccessEpoch({
        owner,
        sessionId: input.id,
        epoch: 1,
        runtimeId: input.runtimeId,
        model,
        executionContext: input.executionContext,
        createdAt: now
      }),
      executionContext: clone(input.executionContext),
      clientOperationId: input.operationId,
      runtimeId: input.runtimeId,
      role,
      parentSessionId: input.parentSessionId,
      forkedFromSessionId: input.forkedFromSessionId,
      relationshipState:
        role === 'SUBAGENT'
          ? input.parentSessionId
            ? 'RESOLVED'
            : 'UNRESOLVED'
          : input.parentSessionId || input.forkedFromSessionId
            ? 'RESOLVED'
            : 'ROOT',
      status: 'NOT_MATERIALIZED',
      materialized: false,
      requestedSettings,
      taskContext: {
        iterationId: input.iterationId,
        worktreeId: input.worktreeId,
        worktreePath: input.worktreePath
      },
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      ...(input.accountHash ? { accountHash: input.accountHash } : {}),
      ...(input.standingRules ? { standingRules: input.standingRules } : {})
    });
    return projectTaskSession(session);
  }

  private async createTaskRun(input: CreateTaskRuntimeRunInput): Promise<RunRecord> {
    await this.init();
    this.assertManagedFilePublicationAllowed();
    const currentSession = requireSession(this.state, input.sessionId);
    const prepared = await this.publishInitialRunArtifacts({
      run: {
        id: input.id,
        owner: currentSession.owner,
        promptArtifactId: `prompt-${input.id}`,
        outputArtifactId: `output-${input.id}`,
        diagnosticArtifactId: `diagnostic-${input.id}`
      },
      operationId: input.operationId,
      prompt: input.prompt,
      now: this.now()
    });
    let stored: AgentRuntimeRunRecord;
    try {
      stored = await this.mutate((draft) => {
      requireOperationId(input.operationId);
      const session = requireSession(draft, input.sessionId);
      if (
        session.owner.kind !== 'TASK' ||
        session.owner.taskId !== input.taskId ||
        session.taskContext?.iterationId !== input.iterationId ||
        session.taskContext.worktreeId !== input.worktreeId
      ) {
        throw new Error('Task run does not match its canonical session generation.');
      }
      if (input.mode === 'SUBAGENT') {
        throw new Error('Provider-observed subagent runs use their dedicated creation path.');
      }
      const run = insertRuntimeRun(
        draft,
        {
          id: input.id,
          owner: clone(session.owner),
          scope: {
            kind: 'TASK',
            taskId: input.taskId,
            iterationId: input.iterationId,
            worktreeId: input.worktreeId
          },
          sessionId: session.id,
          sessionAccessEpoch: session.accessEpoch.epoch,
          purpose: taskPurposeFromMode(input.mode),
          parentRunId: input.retryOfRunId ?? input.continuedFromRunId,
          taskReviewTarget: input.reviewTarget,
          generationKey: input.generationKey ?? `task-run:${input.id}`,
          clientOperationId: input.operationId,
          requestedSettings: {
            ...(input.requestedSettings ?? session.requestedSettings),
            runtimeId: session.runtimeId
          },
          promptArtifactId: `prompt-${input.id}`,
          outputArtifactId: `output-${input.id}`,
          diagnosticArtifactId: `diagnostic-${input.id}`,
          instructionProfile: input.instructionProfile,
          clientToolGrants: input.clientToolGrants,
          attachmentSelection: input.attachmentSelection,
          ...(input.billing ? { billing: clone(input.billing) } : {}),
          taskDetails: {
            ...(input.chatId ? { chatId: input.chatId } : {}),
            ...(input.changes ? { changes: clone(input.changes) } : {}),
            ...(input.handover ? { handover: clone(input.handover) } : {}),
            retryOfRunId: input.retryOfRunId,
            continuedFromRunId: input.continuedFromRunId,
            beforeGitSnapshotId: input.beforeGitSnapshotId,
            eventCount: 0
          }
        },
        {
          status: 'QUEUED',
          delivery: 'NOT_SENT',
          recoveryState: 'NONE',
          providerObserved: false
        },
        this.now(),
        this.createId
      );
      if (!draft.artifacts.some((artifact) => artifact.runId === run.id)) {
        appendInitialRunArtifacts({
          draft,
          run,
          createId: this.createId,
          artifacts: prepared
        });
      }
      return run;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences(prepared);
      throw error;
    }
    return projectTaskRun(stored, this.state);
  }

  private async observeTaskSubagent(
    input: TaskObserveSubagentInput,
    operationId: string
  ): Promise<{
    session: AgentSessionRecord;
    observation: AgentSubagentObservationRecord;
  }> {
    const result = await this.mutate((draft) => {
      requireOperationId(operationId);
      const parent = requireSession(draft, input.parentSessionId);
      if (parent.owner.kind !== 'TASK') {
        throw new Error('Only a Task session can own a Task subagent observation.');
      }
      if (input.parentRunId) {
        requireOwnedRun(draft, parent.owner, input.parentRunId, parent.id);
      }
      // The spawning run can belong to an earlier App Server generation.
      // New status observations must match its runtime, not that old process.
      assertProtocolReference(
        draft,
        input.rawMessage,
        undefined,
        undefined,
        'subagent observation',
        parent
      );
      const fingerprint = requestFingerprint(input);
      const replay = replayImmutableRecord(
        draft.subagentObservations,
        parent.owner,
        operationId,
        fingerprint,
        'subagent observation'
      );
      if (replay) {
        return {
          session: requireSession(draft, replay.sessionId),
          observation: replay
        };
      }
      const existing = draft.sessions.find(
        (session) =>
          session.runtimeId === parent.runtimeId &&
          session.providerSessionId === input.providerChildSessionId
      );
      if (
        existing &&
        agentOwnerScopeKey(existing.owner) !== agentOwnerScopeKey(parent.owner)
      ) {
        throw new Error(
          'Provider child session is already owned by another Task.'
        );
      }
      const relationshipProblems = [
        existing && existing.role !== 'SUBAGENT'
          ? 'Provider observation cannot change a Task Monki-owned session role.'
          : undefined,
        input.providerChildSessionId === parent.providerSessionId
          ? 'Provider reported a session as its own child.'
          : undefined,
        input.providerParentSessionId &&
        parent.providerSessionId &&
        input.providerParentSessionId !== parent.providerSessionId
          ? `Supplied parent session ${input.providerParentSessionId} does not match local parent ${parent.providerSessionId}.`
          : undefined,
        existing?.parentSessionId && existing.parentSessionId !== parent.id
          ? `Child was already linked to local parent ${existing.parentSessionId}.`
          : undefined,
        existing?.parentRunId &&
        input.parentRunId &&
        existing.parentRunId !== input.parentRunId
          ? `Child was already linked to parent run ${existing.parentRunId}.`
          : undefined
      ].filter((problem): problem is string => Boolean(problem));
      const relationshipState =
        relationshipProblems.length > 0 ? 'CONTRADICTORY' : 'RESOLVED';
      const now = this.now();
      const requestedSettings = {
        ...parent.requestedSettings,
        ...(existing?.requestedSettings ?? {}),
        ...(input.requestedSettings ?? {}),
        runtimeId: parent.runtimeId
      };
      const sessionId = existing?.id ?? this.createId();
      requireSafeId(sessionId, 'session id');
      const executionContext = existing?.executionContext ?? {
        ...clone(parent.executionContext),
        attestation: {
          status: 'INHERITED_UNATTESTED' as const,
          parentSessionId: parent.id,
          reason: 'Provider-observed child session inherited its parent execution boundary.'
        },
        clientOperationId: operationId,
        modelSettings: clone(requestedSettings)
      };
      const accessEpoch = existing?.accessEpoch ??
        createAgentSessionAccessEpoch({
          owner: parent.owner,
          sessionId,
          epoch: 1,
          runtimeId: parent.runtimeId,
          model: requestedSettings.model ?? parent.accessEpoch.model,
          executionContext,
          createdAt: now
        });
      const status =
        input.status === 'RUNNING'
          ? 'ACTIVE'
          : input.status === 'ERRORED'
            ? 'SYSTEM_ERROR'
            : existing?.status ?? 'UNKNOWN';
      const stored: AgentRuntimeSessionRecord = existing && existing.role !== 'SUBAGENT'
        ? existing
        : existing
        ? {
            ...existing,
            providerSessionTreeId:
              input.providerSessionTreeId ?? existing.providerSessionTreeId,
            parentSessionId:
              relationshipState === 'RESOLVED'
                ? existing.parentSessionId ?? parent.id
                : existing.parentSessionId,
            providerParentSessionId:
              input.providerParentSessionId ?? existing.providerParentSessionId,
            providerForkedFromSessionId:
              input.providerForkedFromSessionId ??
              existing.providerForkedFromSessionId,
            parentRunId:
              relationshipState === 'RESOLVED'
                ? existing.parentRunId ?? input.parentRunId
                : existing.parentRunId,
            relationshipState,
            relationshipDetail:
              relationshipProblems.join(' ') || existing.relationshipDetail,
            providerNickname: input.providerNickname ?? existing.providerNickname,
            providerRole: input.providerRole ?? existing.providerRole,
            delegatedPrompt: existing.delegatedPrompt ?? input.delegatedPrompt,
            agentPath: input.agentPath ?? existing.agentPath,
            subagentStatus: input.status ?? existing.subagentStatus,
            status,
            materialized: input.materialized ?? existing.materialized,
            requestedSettings,
            recordRevision: existing.recordRevision + 1,
            updatedAt: now
          }
        : {
            id: sessionId,
            owner: clone(parent.owner),
            accessEpoch,
            executionContext,
            clientOperationId: derivedOperationId(operationId, 'child-session'),
            requestFingerprint: requestFingerprint({
              owner: parent.owner,
              sessionId,
              providerSessionId: input.providerChildSessionId,
              parentSessionId: parent.id
            }),
            runtimeId: parent.runtimeId,
            role: 'SUBAGENT',
            providerSessionId: input.providerChildSessionId,
            providerSessionTreeId: input.providerSessionTreeId,
            parentSessionId:
              relationshipState === 'RESOLVED' ? parent.id : undefined,
            providerParentSessionId: input.providerParentSessionId,
            providerForkedFromSessionId: input.providerForkedFromSessionId,
            parentRunId:
              relationshipState === 'RESOLVED' ? input.parentRunId : undefined,
            relationshipState,
            relationshipDetail: relationshipProblems.join(' ') || undefined,
            providerNickname: input.providerNickname,
            providerRole: input.providerRole,
            delegatedPrompt: input.delegatedPrompt,
            agentPath: input.agentPath,
            subagentStatus: input.status,
            status,
            materialized: input.materialized ?? false,
            requestedSettings,
            recordRevision: 1,
            createdAt: now,
            updatedAt: now,
            taskContext: clone(parent.taskContext),
            // A provider's child runs on its parent's connection and account.
            ...(parent.connectionId ? { connectionId: parent.connectionId } : {}),
            ...(parent.accountHash ? { accountHash: parent.accountHash } : {})
          };
      if (existing) replaceSession(draft, stored);
      else draft.sessions.push(stored);
      const observation: AgentRuntimeSubagentObservationRecord = {
        id: this.createId(),
        owner: clone(parent.owner),
        sessionId: stored.id,
        parentSessionId: parent.id,
        parentRunId: input.parentRunId,
        providerChildSessionId: input.providerChildSessionId,
        providerParentSessionId: input.providerParentSessionId,
        providerForkedFromSessionId: input.providerForkedFromSessionId,
        source: input.source,
        relationshipState,
        status: input.status,
        delegatedPrompt: input.delegatedPrompt,
        requestedSettings: input.requestedSettings,
        providerNickname: input.providerNickname,
        providerRole: input.providerRole,
        agentPath: input.agentPath,
        detail: relationshipProblems.join(' ') || undefined,
        rawMessage: clone(input.rawMessage),
        clientOperationId: operationId,
        requestFingerprint: fingerprint,
        recordRevision: 1,
        observedAt: now
      };
      requireSafeId(observation.id, 'subagent observation id');
      draft.subagentObservations.push(observation);
      appendTypedRecordEvent(
        draft,
        this.createId,
        observation,
        'SUBAGENT_RECORDED'
      );
      return { session: stored, observation };
    });
    return {
      session: projectTaskSession(result.session),
      observation: projectTaskSubagent(result.observation, result.session)
    };
  }

  private async createTaskObservedSubagentRun(
    input: TaskCreateObservedSubagentRunInput,
    operationId: string
  ): Promise<RunRecord> {
    await this.init();
    this.assertManagedFilePublicationAllowed();
    requireOperationId(operationId);
    const currentSession = requireSession(this.state, input.session.id);
    const now = this.now();
    const runId = this.createId();
    requireSafeId(runId, 'run id');
    const promptArtifactId = `prompt-${runId}`;
    const outputArtifactId = `output-${runId}`;
    const diagnosticArtifactId = `diagnostic-${runId}`;
    const prompt =
      input.prompt ?? currentSession.delegatedPrompt ?? 'Provider-observed subagent turn.';
    const prepared = await this.publishInitialRunArtifacts({
      run: {
        id: runId,
        owner: currentSession.owner,
        promptArtifactId,
        outputArtifactId,
        diagnosticArtifactId
      },
      operationId,
      prompt,
      now
    });
    let stored: AgentRuntimeRunRecord;
    try {
      stored = await this.mutate((draft) => {
      requireOperationId(operationId);
      const session = requireSession(draft, input.session.id);
      if (session.owner.kind !== 'TASK' || session.role !== 'SUBAGENT') {
        throw new Error('Only an observed Task subagent session can own this run.');
      }
      assertProjectedSessionIdentity(input.session, session);
      const server = draft.servers.find(
        (candidate) => candidate.id === input.serverInstanceId
      );
      if (!server || server.runtimeId !== session.runtimeId) {
        throw new Error('Observed subagent run server ownership is inconsistent.');
      }
      const existing = draft.runs.find(
        (run) =>
          run.providerTurnId === input.providerTurnId &&
          requireSession(draft, run.sessionId).runtimeId === session.runtimeId
      );
      if (existing) {
        if (existing.sessionId !== session.id) {
          throw new Error('Provider turn is already owned by another session.');
        }
        return existing;
      }
      const run = insertRuntimeRun(
        draft,
        {
          id: runId,
          owner: clone(session.owner),
          scope: {
            kind: 'TASK',
            taskId: session.owner.taskId,
            iterationId: session.taskContext!.iterationId,
            worktreeId: session.taskContext!.worktreeId
          },
          sessionId: session.id,
          sessionAccessEpoch: session.accessEpoch.epoch,
          serverInstanceId: input.serverInstanceId,
          providerTurnId: input.providerTurnId,
          purpose: 'PROVIDER_SUBAGENT',
          parentRunId: input.parentRunId ?? session.parentRunId,
          generationKey: `provider-subagent:${input.providerTurnId}`,
          clientOperationId: operationId,
          requestedSettings: {
            ...(input.requestedSettings ?? session.requestedSettings),
            runtimeId: session.runtimeId
          },
          promptArtifactId,
          outputArtifactId,
          diagnosticArtifactId,
          attachmentSelection: [],
          taskDetails: { eventCount: 0 }
        },
        {
          status: 'RUNNING',
          delivery: 'ACKNOWLEDGED',
          recoveryState: 'NONE',
          startedAt: now,
          providerObserved: true
        },
        now,
        this.createId
      );
      appendInitialRunArtifacts({
        draft,
        run,
        createId: this.createId,
        artifacts: prepared
      });
      return run;
      });
    } catch (error) {
      await this.deletePreparedFilesWithoutReferences(prepared);
      throw error;
    }
    return projectTaskRun(stored, this.state);
  }

  private async applyTaskRuntimeEventInternal(
    event: DomainEvent,
    statuses: readonly RunRecord['status'][] | undefined,
    operationId: string
  ): Promise<boolean> {
    if (!event.runId) return false;
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const eventFingerprint = domainEventFingerprint(event);
      const existing = requireRun(draft, event.runId!);
      if (
        replayedOperation(transaction, {
          owner: existing.owner,
          operationId,
          type: 'RUN_UPDATED',
          runId: existing.id,
          requestFingerprint: eventFingerprint
        })
      ) {
        return true;
      }
      if (existing.owner.kind !== 'TASK' || existing.owner.taskId !== event.taskId) {
        throw new Error('Task runtime event ownership does not match its run.');
      }
      if (
        existing.scope.kind !== 'TASK' ||
        (event.iterationId !== undefined &&
          event.iterationId !== existing.scope.iterationId)
      ) {
        throw new Error('Task runtime event generation does not match its run.');
      }
      const current = projectTaskRun(existing, draft);
      if (statuses && !statuses.includes(current.status)) return false;
      const reduced = reduceRun(current, event);
      if (sameRecord(reduced, current)) {
        persistRuntimeOperationReceipt(transaction, {
          owner: existing.owner,
          operationId,
          type: 'RUN_UPDATED',
          runId: existing.id,
          requestFingerprint: eventFingerprint,
          createdAt: event.receivedAt
        });
        return true;
      }
      const stored = updateRuntimeRunRecord(
        draft,
        transaction,
        existing.id,
        existing.recordRevision,
        runtimeRunUpdate(existing, reduced, event.receivedAt),
        operationId,
        event.receivedAt,
        this.createId,
        eventFingerprint
      );
      const applied = draft.events[draft.events.length - 1];
      if (applied?.runId === stored.id && applied.operationId === operationId) {
        applied.payload.domainEventFingerprint = eventFingerprint;
        applied.payload.domainEventId = event.id;
      }
      return true;
    });
  }

  async enqueueRun(
    runId: string,
    priority: AgentSchedulerPriority,
    operationId: string,
    notBefore?: string
  ): Promise<AgentSchedulerQueueEntry> {
    return this.mutate((draft) =>
      insertQueueEntry(
        draft,
        requireRun(draft, runId),
        priority,
        operationId,
        notBefore,
        this.now(),
        this.createId
      )
    );
  }

  async leaseQueueEntry(
    entryId: string,
    expectedRevision: number,
    operationId: string
  ): Promise<AgentSchedulerQueueEntry> {
    return this.transitionQueueEntry(entryId, expectedRevision, operationId, 'LEASED');
  }

  async releaseQueueEntry(
    entryId: string,
    expectedRevision: number,
    operationId: string
  ): Promise<AgentSchedulerQueueEntry> {
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const existing = requireQueueEntry(draft, entryId);
      const fingerprint = requestFingerprint({ entryId });
      if (
        replayedOperation(transaction, {
          owner: existing.owner,
          operationId,
          type: 'QUEUE_RELEASED',
          queueEntryId: entryId,
          requestFingerprint: fingerprint
        })
      ) {
        return existing;
      }
      const index = draft.queueEntries.findIndex((entry) => entry.id === entryId);
      if (index < 0) throw new Error(`Agent runtime queue entry not found: ${entryId}`);
      if (existing.recordRevision !== expectedRevision) {
        throw new Error('Agent runtime queue entry changed before the requested update.');
      }
      const run = requireRun(draft, existing.runId);
      if (
        existing.status !== 'LEASED' ||
        run.status !== 'QUEUED' ||
        run.delivery !== 'NOT_SENT'
      ) {
        throw new Error('Only a leased, provably unsubmitted run can return to the queue.');
      }
      const stored: AgentSchedulerQueueEntry = {
        ...existing,
        status: 'QUEUED',
        leasedAt: undefined,
        recordRevision: existing.recordRevision + 1
      };
      draft.queueEntries[index] = stored;
      appendEvent(draft, this.createId, this.now(), {
        type: 'QUEUE_RELEASED',
        owner: stored.owner,
        runId: stored.runId,
        sessionId: stored.sessionId,
        queueEntryId: stored.id,
        operationId,
        payload: { requestFingerprint: fingerprint }
      });
      return stored;
    });
  }

  async cancelQueueEntry(
    entryId: string,
    expectedRevision: number,
    reason: string,
    operationId: string
  ): Promise<AgentSchedulerQueueEntry> {
    if (!reason.trim()) throw new Error('Agent runtime queue cancellation requires a reason.');
    return this.transitionQueueEntry(
      entryId,
      expectedRevision,
      operationId,
      'CANCELED',
      reason.trim()
    );
  }

  async settleQueueEntry(
    entryId: string,
    expectedRevision: number,
    operationId: string
  ): Promise<AgentSchedulerQueueEntry> {
    return this.transitionQueueEntry(entryId, expectedRevision, operationId, 'SETTLED');
  }

  async purgeTask(taskId: string): Promise<{
    sessionCount: number;
    runCount: number;
    artifactCount: number;
    queueEntryCount: number;
  }> {
    requireSafeId(taskId, 'task id');
    return this.purgeRuntimeOwner(
      (owner) => owner?.kind === 'TASK' && owner.taskId === taskId,
      'task',
      `task:${taskId}`
    );
  }

  async purgePromptRefinement(requestId: string): Promise<{
    sessionCount: number;
    runCount: number;
    artifactCount: number;
    queueEntryCount: number;
  }> {
    requireSafeId(requestId, 'prompt-refinement request id');
    return this.purgeRuntimeOwner(
      (owner) =>
        owner?.kind === 'PROMPT_REFINEMENT' && owner.requestId === requestId,
      'prompt refinement',
      `prompt-refinement:${requestId}`
    );
  }

  async purgePreviewRecipeGeneration(
    taskId: string,
    generationId: string
  ): Promise<{
    sessionCount: number;
    runCount: number;
    artifactCount: number;
    queueEntryCount: number;
  }> {
    requireSafeId(taskId, 'preview-recipe task id');
    requireSafeId(generationId, 'preview-recipe generation id');
    return this.purgeRuntimeOwner(
      (owner) =>
        owner?.kind === 'PREVIEW_RECIPE_GENERATION' &&
        owner.taskId === taskId &&
        owner.generationId === generationId,
      'preview-recipe generation',
      `preview-recipe-generation:${taskId}:${generationId}`
    );
  }

  /** Removes sessions that nothing goes on from, with their turns. What else their owner has stays. */
  async purgeSessions(ids: ReadonlySet<string>): Promise<void> {
    await this.purge({ chosen: ({ id }) => ids.has(id), owns: () => false }, 'session');
  }

  private purgeRuntimeOwner(owns: (owner: AgentOwnerScope | undefined) => boolean, label: string, receiptOwnerId: string) {
    return this.purge({ chosen: ({ owner }) => owns(owner), owns }, label, receiptOwnerId);
  }

  private async purge(
    { chosen, owns }: { chosen(session: { id: string; owner: AgentOwnerScope }): boolean; owns(owner: AgentOwnerScope | undefined): boolean },
    label: string,
    receiptOwnerId?: string
  ): Promise<{
    sessionCount: number;
    runCount: number;
    artifactCount: number;
    queueEntryCount: number;
  }> {
    const result = await this.mutate((draft, transaction) => {
      const sessions = draft.sessions.filter(chosen);
      const sessionIds = new Set(sessions.map((session) => session.id));
      const runs = draft.runs.filter(
        (run) => owns(run.owner) || sessionIds.has(run.sessionId)
      );
      const runIds = new Set(runs.map((run) => run.id));
      const queueEntries = draft.queueEntries.filter((entry) => runIds.has(entry.runId));
      if (runs.some((run) => !isTerminalRuntimeStatus(run.status))) {
        throw new Error(
          `Agent runtime ${label} cannot be purged while a run still needs settlement.`
        );
      }
      if (
        queueEntries.some(
          (entry) => entry.status !== 'SETTLED' && entry.status !== 'CANCELED'
        )
      ) {
        throw new Error(
          `Agent runtime ${label} cannot be purged while scheduler work is active.`
        );
      }
      const artifacts = draft.artifacts.filter((artifact) => runIds.has(artifact.runId));
      const artifactIds = new Set(artifacts.map((artifact) => artifact.id));
      const queueEntryIds = new Set(queueEntries.map((entry) => entry.id));
      draft.sessions = draft.sessions.filter((session) => !sessionIds.has(session.id));
      draft.runs = draft.runs.filter((run) => !runIds.has(run.id));
      draft.queueEntries = draft.queueEntries.filter(
        (entry) => !queueEntryIds.has(entry.id)
      );
      draft.artifacts = draft.artifacts.filter(
        (artifact) => !artifactIds.has(artifact.id)
      );
      draft.telemetryRecords = draft.telemetryRecords.filter(
        (record) =>
          !owns(record.owner) &&
          !(record.sessionId && sessionIds.has(record.sessionId)) &&
          !(record.runId && runIds.has(record.runId))
      );
      purgeTypedRecords(draft, sessionIds, runIds, owns);
      // The database removes the events of a session, a run or a queue entry with it.
      for (const { id, payload_json } of transaction.all<{ id: string; payload_json: string }>(
        'SELECT id, payload_json FROM runtime_events WHERE run_id IS NULL AND session_id IS NULL AND queue_entry_id IS NULL'
      )) {
        const { owner } = JSON.parse(payload_json) as AgentRuntimeEventRecord;
        if (owner && owns(owner)) transaction.run('DELETE FROM runtime_events WHERE id = ?', [id]);
      }
      if (receiptOwnerId) deleteRuntimeOperationReceipts(transaction, receiptOwnerId);
      return {
        sessionCount: sessions.length,
        runCount: runs.length,
        artifactCount: artifacts.length,
        queueEntryCount: queueEntries.length
      };
    }, true);
    if (!this.database.hasCurrentWriteTransaction()) {
      await this.stateMapper.retryPendingGarbageCollection();
    }
    return result;
  }

  async setShutdownLatched(latched: boolean, operationId: string): Promise<void> {
    if (this.database.hasCurrentWriteTransaction()) {
      return this.setShutdownLatchedInCurrentTransaction(latched, operationId);
    }
    await this.init();
    return this.setShutdownLatchedDirect(latched, operationId);
  }

  private setShutdownLatchedInCurrentTransaction(
    latched: boolean,
    operationId: string
  ): Promise<void> {
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const type = latched ? 'SHUTDOWN_LATCHED' : 'SHUTDOWN_CLEARED';
      const fingerprint = requestFingerprint({ latched });
      if (
        replayedOperation(transaction, {
          owner: undefined,
          operationId,
          type,
          requestFingerprint: fingerprint
        })
      ) {
        return undefined;
      }
      const occurredAt = this.now();
      if (draft.shutdownLatched === latched) {
        persistRuntimeOperationReceipt(transaction, {
          owner: undefined,
          operationId,
          type,
          requestFingerprint: fingerprint,
          createdAt: occurredAt
        });
        return undefined;
      }
      draft.shutdownLatched = latched;
      appendEvent(draft, this.createId, occurredAt, {
        type,
        operationId,
        payload: { requestFingerprint: fingerprint }
      });
      return undefined;
    });
  }

  private async setShutdownLatchedDirect(
    latched: boolean,
    operationId: string
  ): Promise<void> {
    requireOperationId(operationId);
    const type = latched ? 'SHUTDOWN_LATCHED' : 'SHUTDOWN_CLEARED';
    const fingerprint = requestFingerprint({ latched });

    await this.database.write((transaction) => {
      if (
        replayedOperation(transaction, {
          owner: undefined,
          operationId,
          type,
          requestFingerprint: fingerprint
        })
      ) {
        return;
      }

      const state = this.committedState;
      const metadata = transaction.get<RuntimeMetadataRecord>(
        `SELECT record_revision, next_event_ordinal, next_queue_ordinal, shutdown_latched
         FROM store_metadata WHERE domain = 'RUNTIME'`
      );
      if (
        !metadata ||
        Number(metadata.record_revision) !== state.revision ||
        Number(metadata.next_event_ordinal) !== state.nextEventOrdinal ||
        Number(metadata.next_queue_ordinal) !== state.nextQueueOrdinal ||
        (metadata.shutdown_latched === 1 || metadata.shutdown_latched === 1n) !==
          state.shutdownLatched
      ) {
        throw new Error('Runtime persistence metadata does not match its in-memory projection.');
      }

      const occurredAt = this.now();
      requireTimestamp(occurredAt);
      if (state.shutdownLatched === latched) {
        persistRuntimeOperationReceipt(transaction, {
          owner: undefined,
          operationId,
          type,
          requestFingerprint: fingerprint,
          createdAt: occurredAt
        });
        return;
      }

      const event: AgentRuntimeEventRecord = {
        id: this.createId(),
        ordinal: state.nextEventOrdinal,
        type,
        operationId,
        occurredAt,
        payload: { requestFingerprint: fingerprint }
      };
      requireSafeId(event.id, 'runtime event id');
      insertRuntimeEvents(transaction, [event], event.ordinal + 1);
      persistRuntimeOperationReceipts(transaction, [event]);

      const nextRevision = state.revision + 1;
      const nextEventOrdinal = state.nextEventOrdinal + 1;
      const updated = transaction.run(
        `UPDATE store_metadata
         SET record_revision = ?, next_event_ordinal = ?, shutdown_latched = ?, updated_at = ?
         WHERE domain = 'RUNTIME'`,
        [nextRevision, nextEventOrdinal, latched ? 1 : 0, occurredAt]
      );
      if (Number(updated.changes) !== 1) {
        throw new Error('Runtime persistence metadata is missing.');
      }

      transaction.afterCommit(() => {
        state.revision = nextRevision;
        state.nextEventOrdinal = nextEventOrdinal;
        state.shutdownLatched = latched;
      });
    });
  }

  private transitionQueueEntry(
    entryId: string,
    expectedRevision: number,
    operationId: string,
    status: 'LEASED' | 'CANCELED' | 'SETTLED',
    cancelReason?: string
  ): Promise<AgentSchedulerQueueEntry> {
    return this.mutate((draft, transaction) => {
      requireOperationId(operationId);
      const existing = requireQueueEntry(draft, entryId);
      const fingerprint = requestFingerprint({
        entryId,
        status,
        cancelReason: cancelReason ?? null
      });
      const replay = replayedOperation(transaction, {
        owner: existing.owner,
        operationId,
        type:
          status === 'LEASED'
            ? 'QUEUE_LEASED'
            : status === 'CANCELED'
              ? 'QUEUE_CANCELED'
              : 'QUEUE_SETTLED',
        queueEntryId: entryId,
        requestFingerprint: fingerprint
      });
      if (replay) {
        return existing;
      }
      const index = draft.queueEntries.findIndex((entry) => entry.id === entryId);
      if (index < 0) throw new Error(`Agent runtime queue entry not found: ${entryId}`);
      if (existing.recordRevision !== expectedRevision) {
        throw new Error('Agent runtime queue entry changed before the requested update.');
      }
      const allowed =
        status === 'LEASED'
          ? existing.status === 'QUEUED' && !draft.shutdownLatched
          : status === 'CANCELED'
            ? existing.status === 'QUEUED'
            : existing.status === 'LEASED';
      if (!allowed) {
        throw new Error(`Invalid agent runtime queue transition: ${existing.status} -> ${status}`);
      }
      const now = this.now();
      const stored: AgentSchedulerQueueEntry = {
        ...existing,
        status,
        recordRevision: existing.recordRevision + 1,
        ...(status === 'LEASED' ? { leasedAt: now } : { settledAt: now }),
        ...(cancelReason ? { cancelReason } : {})
      };
      draft.queueEntries[index] = stored;
      appendEvent(draft, this.createId, now, {
        type:
          status === 'LEASED'
            ? 'QUEUE_LEASED'
            : status === 'CANCELED'
              ? 'QUEUE_CANCELED'
              : 'QUEUE_SETTLED',
        owner: stored.owner,
        runId: stored.runId,
        sessionId: stored.sessionId,
        queueEntryId: stored.id,
        operationId,
        payload: {
          ...(cancelReason ? { reason: cancelReason } : {}),
          requestFingerprint: fingerprint
        }
      });
      return stored;
    });
  }

  private runtimeIdForRun(run: AgentRuntimeRunRecord): string | undefined {
    return this.state.sessions.find((session) => session.id === run.sessionId)?.runtimeId;
  }

  private async initialize(): Promise<void> {
    await this.managedFiles.init();
    const loaded = await this.stateMapper.load(emptyState);
    validateState(loaded);
    await this.database.read(validateRuntimeOperationReceipts);
    await this.stateMapper.retryPendingGarbageCollection();

    const initial = draftOf(loaded);
    const prunedServerIds = pruneUnreferencedTerminalAgentServers(loaded);
    if (prunedServerIds.length > 0) {
      loaded.revision += 1;
      validateState(loaded);
    }
    await this.stateMapper.persist(runtimeStateChange(initial, loaded), loaded);
    this.state = loaded;
    await cleanupPrunedServerJournals(this.protocolJournal, prunedServerIds);
    await this.protocolJournal.reconcileServers(
      loaded.servers.map((server) => server.id)
    );
  }

  private withProtocolJournal<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closePromise) {
      return Promise.reject(new Error('Agent runtime store is closed.'));
    }
    const initialization = this.ensureInitialized();
    const running = (async () => {
      await initialization;
      return operation();
    })();
    this.trackProtocolOperation(running);
    return running;
  }

  private trackProtocolOperation(operation: Promise<unknown>): void {
    this.activeProtocolOperations.add(operation);
    void operation.then(
      () => this.activeProtocolOperations.delete(operation),
      () => this.activeProtocolOperations.delete(operation)
    );
  }

  private async drainProtocolOperations(): Promise<void> {
    while (this.activeProtocolOperations.size > 0) {
      await Promise.allSettled([...this.activeProtocolOperations]);
    }
  }

  private mutate<T>(
    operation: (
      draft: RuntimeDraft,
      transaction: AppDatabaseTransaction
    ) => T | Promise<T>,
    collectTerminalServers = false
  ): Promise<T> {
    if (this.closePromise) {
      return Promise.reject(new Error('Agent runtime store is closed.'));
    }
    return (async () => {
      await this.ensureInitialized();
      const stored = await this.database.write(async (transaction) => {
        const previous = this.state;
        const draft: RuntimeDraft = { ...draftOf(previous), events: [] };
        const result = await operation(draft, transaction);
        const { events, ...next } = draft;
        const prunedServerIds = collectTerminalServers
          ? pruneUnreferencedTerminalAgentServers(next)
          : [];
        const change = runtimeStateChange(previous, next);
        if (changedNothing(change) && sameMetadata(next, previous)) return clone(result);
        next.revision += 1;
        if (movesReferences(change)) {
          validateState(next);
        } else {
          validateChange(next, change);
          this.taskProjections.set(next, this.taskProjection(previous));
        }
        validateNewEvents(events, previous.nextEventOrdinal, next.nextEventOrdinal);
        await this.stateMapper.persist(change, next, events);
        persistRuntimeOperationReceipts(transaction, events);
        transaction.setLocal(this.transactionStateKey, { state: next });
        transaction.afterCommit(() => {
          this.state = next;
          if (change.runs.removed.length || change.runs.written.some(({ record, before }) => record.status !== before?.status)) {
            for (const listener of this.runStatusListeners) listener(next.runs);
          }
        });
        transaction.afterCommitDeferred(() => {
          const cleanup = cleanupPrunedServerJournals(
            this.protocolJournal,
            prunedServerIds
          );
          this.trackProtocolOperation(cleanup);
          return cleanup;
        });
        return clone(result);
      });
      return stored;
    })();
  }
}

function pruneUnreferencedTerminalAgentServers(
  state: AgentRuntimeStoreState
): string[] {
  const referencedServerIds = collectReferencedAgentServerIds(state);
  const prunedServerIds = state.servers
    .filter(
      (server) =>
        isTerminalAgentServerStatus(server.status) &&
        !referencedServerIds.has(server.id)
    )
    .sort(compareAgentServerDiagnosticsNewestFirst)
    .slice(MAX_UNREFERENCED_TERMINAL_AGENT_SERVERS)
    .map((server) => server.id);
  if (prunedServerIds.length === 0) return [];
  const pruned = new Set(prunedServerIds);
  state.servers = state.servers.filter((server) => !pruned.has(server.id));
  return prunedServerIds;
}

async function cleanupPrunedServerJournals(
  journal: AgentProtocolJournal,
  serverInstanceIds: readonly string[]
): Promise<void> {
  // The record removal is already durable. Startup reconciliation retries any
  // cleanup that fails without risking a dangling durable reference.
  await Promise.allSettled(
    serverInstanceIds.map((serverInstanceId) =>
      journal.removeServer(serverInstanceId)
    )
  );
}

function isTerminalAgentServerStatus(
  status: AgentServerInstance['status']
): boolean {
  return status === 'EXITED' || status === 'FAILED' || status === 'LOST';
}

function collectReferencedAgentServerIds(
  state: AgentRuntimeStoreState
): Set<string> {
  const knownServerIds = new Set(state.servers.map((server) => server.id));
  const referencedServerIds = new Set<string>();
  const visited = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (knownServerIds.has(value)) referencedServerIds.add(value);
      return;
    }
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    for (const item of Object.values(value)) visit(item);
  };

  for (const [collection, value] of Object.entries(state)) {
    if (collection !== 'servers') visit(value);
  }
  for (const server of state.servers) {
    const { id: _selfIdentity, ...serverMetadata } = server;
    visit(serverMetadata);
  }
  return referencedServerIds;
}

function compareAgentServerDiagnosticsNewestFirst(
  left: AgentServerInstance,
  right: AgentServerInstance
): number {
  const timestampDifference =
    agentServerDiagnosticTimestamp(right) - agentServerDiagnosticTimestamp(left);
  return timestampDifference || right.id.localeCompare(left.id);
}

function agentServerDiagnosticTimestamp(server: AgentServerInstance): number {
  for (const value of [
    server.exitedAt,
    server.disconnectedAt,
    server.lastHealthAt,
    server.initializedAt,
    server.startedAt
  ]) {
    if (!value) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return 0;
}

function appendEvent(
  state: RuntimeDraft,
  createId: () => string,
  occurredAt: string,
  event: Omit<AgentRuntimeEventRecord, 'id' | 'ordinal' | 'occurredAt'>
): void {
  state.events.push({
    ...event,
    id: createId(),
    ordinal: state.nextEventOrdinal++,
    occurredAt
  });
}

/**
 * The connection a new session runs on, fixed for its life: the one it names, else its
 * settings', else, for a fork or a child, its parent's, which also gives it its parent's account.
 * None is the runtime's system connection.
 */
function sessionConnection(
  draft: AgentRuntimeStoreState,
  input: CreateRuntimeSessionInput
): Pick<AgentRuntimeSessionRecord, 'connectionId' | 'accountHash'> {
  const stored = (connectionId: string | undefined) =>
    connectionId === undefined || connectionId === systemConnectionId(input.runtimeId) ? undefined : connectionId;
  const named = stored(input.connectionId);
  const settings = stored(input.requestedSettings.connectionId);
  if (input.connectionId !== undefined && input.requestedSettings.connectionId !== undefined && named !== settings) {
    throw new Error('A session\'s connection disagrees with its settings.');
  }
  const parentId = input.parentSessionId ?? input.forkedFromSessionId;
  const parent = parentId ? draft.sessions.find((session) => session.id === parentId) : undefined;
  const fromParent = input.connectionId === undefined && input.requestedSettings.connectionId === undefined && parent?.runtimeId === input.runtimeId;
  const connectionId = fromParent ? parent?.connectionId : named ?? settings;
  const accountHash = input.accountHash ?? (fromParent ? parent?.accountHash : undefined);
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(accountHash ? { accountHash } : {})
  };
}

function insertRuntimeSession(
  draft: RuntimeDraft,
  input: CreateRuntimeSessionInput,
  now: string,
  createId: () => string
): AgentRuntimeSessionRecord {
  requireOperationId(input.clientOperationId);
  assertAgentOwnerScope(input.owner);
  assertAccessEpochMatches({
    epoch: input.accessEpoch,
    owner: input.owner,
    sessionId: input.id
  });
  assertExecutionContextMatchesEpoch(input);
  const fingerprint = requestFingerprint(input);
  const existing = draft.sessions.find(
    (session) =>
      agentOwnerScopeKey(session.owner) === agentOwnerScopeKey(input.owner) &&
      session.clientOperationId === input.clientOperationId
  );
  if (existing) {
    if (existing.requestFingerprint !== fingerprint) {
      throw new Error('Agent runtime session operation conflicts with its durable request.');
    }
    return existing;
  }
  if (draft.sessions.some((session) => session.id === input.id)) {
    throw new Error(`Agent runtime session already exists: ${input.id}`);
  }
  if (draft.sessions.length >= AGENT_RUNTIME_LIMITS.maxSessions) {
    throw new Error('Agent runtime session limit reached.');
  }
  const { connectionId: _named, accountHash: _account, ...rest } = clone(input);
  const session: AgentRuntimeSessionRecord = {
    ...rest,
    ...sessionConnection(draft, input),
    requestFingerprint: fingerprint,
    recordRevision: 1,
    createdAt: now,
    updatedAt: now
  };
  draft.sessions.push(session);
  appendEvent(draft, createId, now, {
    type: 'SESSION_CREATED',
    owner: session.owner,
    sessionId: session.id,
    operationId: session.clientOperationId,
    payload: { accessEpoch: session.accessEpoch.epoch }
  });
  return session;
}

function insertRuntimeRun(
  draft: RuntimeDraft,
  input: CreateRuntimeRunInput,
  initial: Pick<
    AgentRuntimeRunRecord,
    'status' | 'delivery' | 'recoveryState' | 'startedAt'
  > & { providerObserved: boolean },
  now: string,
  createId: () => string
): AgentRuntimeRunRecord {
  requireOperationId(input.clientOperationId);
  if (
    !input.generationKey ||
    Buffer.byteLength(input.generationKey, 'utf8') >
      AGENT_RUNTIME_LIMITS.maxGenerationKeyBytes
  ) {
    throw new Error('Agent runtime generation key is invalid.');
  }
  assertAgentOwnerScope(input.owner);
  assertAgentRunScope(input.scope, input.owner);
  assertAgentRuntimePurposeScope(input.purpose, input.scope);
  const session = requireSession(draft, input.sessionId);
  if (
    agentOwnerScopeKey(session.owner) !== agentOwnerScopeKey(input.owner) ||
    session.accessEpoch.epoch !== input.sessionAccessEpoch
  ) {
    throw new Error('Agent runtime run does not match its session owner/access epoch.');
  }
  const normalizedInput = {
    ...input,
    attachmentSelection: clone(input.attachmentSelection ?? [])
  };
  assertAttachmentSelection(normalizedInput.attachmentSelection);
  const fingerprint = requestFingerprint(normalizedInput);
  const existing = draft.runs.find(
    (run) =>
      agentOwnerScopeKey(run.owner) === agentOwnerScopeKey(input.owner) &&
      run.clientOperationId === input.clientOperationId
  );
  if (existing) {
    if (existing.requestFingerprint !== fingerprint) {
      throw new Error('Agent runtime run operation conflicts with its durable request.');
    }
    return existing;
  }
  if (draft.runs.some((run) => run.id === input.id)) {
    throw new Error(`Agent runtime run already exists: ${input.id}`);
  }
  if (draft.runs.length >= AGENT_RUNTIME_LIMITS.maxRuns) {
    throw new Error('Agent runtime run limit reached.');
  }
  const { providerObserved, ...lifecycle } = initial;
  const run: AgentRuntimeRunRecord = {
    ...clone(normalizedInput),
    ...lifecycle,
    requestFingerprint: fingerprint,
    recordRevision: 1,
    createdAt: now
  };
  draft.runs.push(run);
  appendEvent(draft, createId, now, {
    type: 'RUN_CREATED',
    owner: run.owner,
    runId: run.id,
    sessionId: run.sessionId,
    operationId: run.clientOperationId,
    payload: {
      purpose: run.purpose,
      generationKey: run.generationKey,
      providerObserved
    }
  });
  return run;
}

function insertQueueEntry(
  draft: RuntimeDraft,
  run: AgentRuntimeRunRecord,
  priority: AgentSchedulerPriority,
  operationId: string,
  notBefore: string | undefined,
  now: string,
  createId: () => string
): AgentSchedulerQueueEntry {
  requireOperationId(operationId);
  const fingerprint = requestFingerprint({
    runId: run.id,
    priority,
    notBefore: notBefore ?? null
  });
  const existing = draft.queueEntries.find((entry) => entry.runId === run.id);
  if (existing) {
    if (existing.requestFingerprint !== fingerprint) {
      throw new Error('Agent runtime enqueue operation conflicts with its durable request.');
    }
    return existing;
  }
  if (draft.shutdownLatched) {
    throw new Error('Agent runtime scheduler is shut down.');
  }
  if (draft.queueEntries.length >= AGENT_RUNTIME_LIMITS.maxQueueEntries) {
    throw new Error('Agent runtime queue limit reached.');
  }
  if (run.status !== 'QUEUED' || run.delivery !== 'NOT_SENT') {
    throw new Error('Only an unsubmitted queued run can enter the scheduler.');
  }
  if (notBefore) requireTimestamp(notBefore);
  const entry: AgentSchedulerQueueEntry = {
    id: createId(),
    runId: run.id,
    clientOperationId: operationId,
    requestFingerprint: fingerprint,
    owner: clone(run.owner),
    scope: clone(run.scope),
    sessionId: run.sessionId,
    priority,
    status: 'QUEUED',
    enqueueOrdinal: draft.nextQueueOrdinal++,
    recordRevision: 1,
    enqueuedAt: now,
    ...(notBefore ? { notBefore } : {})
  };
  draft.queueEntries.push(entry);
  appendEvent(draft, createId, now, {
    type: 'QUEUE_ENQUEUED',
    owner: entry.owner,
    runId: run.id,
    sessionId: entry.sessionId,
    queueEntryId: entry.id,
    operationId,
    payload: {
      priority,
      enqueueOrdinal: entry.enqueueOrdinal,
      requestFingerprint: fingerprint
    }
  });
  return entry;
}

type RuntimeRunUpdate = Parameters<AgentRuntimeStore['updateRun']>[2];

function updateRuntimeRunRecord(
  draft: RuntimeDraft,
  transaction: SqlReader,
  runId: string,
  expectedRevision: number,
  update: RuntimeRunUpdate,
  operationId: string,
  occurredAt: string,
  createId: () => string,
  operationFingerprint?: string
): AgentRuntimeRunRecord {
  requireOperationId(operationId);
  const existing = requireRun(draft, runId);
  const fingerprint = operationFingerprint ?? requestFingerprint({ runId, update });
  if (
    replayedOperation(transaction, {
      owner: existing.owner,
      operationId,
      type: 'RUN_UPDATED',
      runId,
      requestFingerprint: fingerprint
    })
  ) {
    return existing;
  }
  if (existing.recordRevision !== expectedRevision) {
    throw new Error('Agent runtime run changed before the requested update.');
  }
  if (
    update.status &&
    update.status !== existing.status &&
    !RUN_STATUS_TRANSITIONS[existing.status].includes(update.status)
  ) {
    throw new Error(
      `Invalid agent runtime run transition: ${existing.status} -> ${update.status}`
    );
  }
  if (
    update.delivery &&
    update.delivery !== existing.delivery &&
    !DELIVERY_TRANSITIONS[existing.delivery].includes(update.delivery)
  ) {
    throw new Error(
      `Invalid agent runtime delivery transition: ${existing.delivery} -> ${update.delivery}`
    );
  }
  if (update.interruptDelivery) {
    if (!existing.interruptDelivery && update.interruptDelivery !== 'SENDING') {
      throw new Error('Agent runtime interrupt delivery must begin with durable send intent.');
    }
    if (
      existing.interruptDelivery &&
      update.interruptDelivery !== existing.interruptDelivery &&
      update.interruptDelivery !== 'TERMINAL' &&
      !DELIVERY_TRANSITIONS[existing.interruptDelivery].includes(
        update.interruptDelivery
      )
    ) {
      throw new Error(
        `Invalid agent runtime interrupt delivery transition: ${existing.interruptDelivery} -> ${update.interruptDelivery}`
      );
    }
  }
  const stored: AgentRuntimeRunRecord = {
    ...existing,
    ...clone(update),
    recordRevision: existing.recordRevision + 1
  };
  replaceRun(draft, stored);
  appendEvent(draft, createId, occurredAt, {
    type: 'RUN_UPDATED',
    owner: stored.owner,
    runId: stored.id,
    sessionId: stored.sessionId,
    operationId,
    payload: {
      fromStatus: existing.status,
      status: stored.status,
      fromDelivery: existing.delivery,
      delivery: stored.delivery,
      requestFingerprint: fingerprint
    }
  });
  return stored;
}

function appendInitialRunArtifacts(input: {
  draft: RuntimeDraft;
  run: AgentRuntimeRunRecord;
  createId: () => string;
  artifacts: readonly AgentRuntimeArtifactRecord[];
}): void {
  if (input.artifacts.length !== 3) {
    throw new Error('Prepared agent runtime work requires three initial artifacts.');
  }
  for (const artifact of input.artifacts) {
    if (
      artifact.runId !== input.run.id ||
      agentOwnerScopeKey(artifact.owner) !== agentOwnerScopeKey(input.run.owner) ||
      !artifactMatchesRunReference(artifact, input.run)
    ) {
      throw new Error('Prepared agent runtime artifact ownership is inconsistent.');
    }
    input.draft.artifacts.push(artifact);
    appendEvent(input.draft, input.createId, artifact.createdAt, {
      type: 'ARTIFACT_CREATED',
      owner: artifact.owner,
      runId: input.run.id,
      artifactId: artifact.id,
      operationId: artifact.clientOperationId,
      payload: {
        kind: artifact.kind,
        contentSha256: artifact.contentSha256,
        byteCount: artifact.byteCount,
        requestFingerprint: artifact.requestFingerprint
      }
    });
  }
}

function initialArtifactEntries(
  run: Pick<
    AgentRuntimeRunRecord,
    'promptArtifactId' | 'outputArtifactId' | 'diagnosticArtifactId'
  >,
  prompt: string
): Array<{ id: string; kind: Exclude<AgentRuntimeArtifactKind, 'FINAL'>; content: string }> {
  return [
    { id: run.promptArtifactId, kind: 'PROMPT', content: prompt },
    { id: run.outputArtifactId, kind: 'OUTPUT', content: '' },
    { id: run.diagnosticArtifactId, kind: 'DIAGNOSTIC', content: '' }
  ];
}

function assertCompleteInitialRunArtifacts(
  artifacts: readonly AgentRuntimeArtifactRecord[],
  run: AgentRuntimeRunRecord,
  prompt: string
): void {
  const expected = [
    { id: run.promptArtifactId, kind: 'PROMPT' as const, content: prompt },
    { id: run.outputArtifactId, kind: 'OUTPUT' as const, content: '' },
    { id: run.diagnosticArtifactId, kind: 'DIAGNOSTIC' as const, content: '' }
  ];
  for (const entry of expected) {
    const artifact = artifacts.find((candidate) => candidate.id === entry.id);
    const encoded = encodeArtifactContent(entry.content);
    if (
      !artifact ||
      artifact.kind !== entry.kind ||
      artifact.contentSha256 !== encoded.sha256 ||
      artifact.byteCount !== encoded.bytes.byteLength
    ) {
      throw new Error('Prepared agent runtime turn conflicts with its durable artifacts.');
    }
  }
}

function emptyState(): AgentRuntimeStoreState {
  return {
    schemaVersion: AGENT_RUNTIME_STORE_SCHEMA_VERSION,
    revision: 0,
    nextEventOrdinal: 1,
    nextQueueOrdinal: 1,
    shutdownLatched: false,
    servers: [],
    sessions: [],
    runs: [],
    queueEntries: [],
    artifacts: [],
    telemetryRecords: [],
    items: [],
    interactions: [],
    planRevisions: [],
    usageSnapshots: [],
    settingsObservations: [],
    subagentObservations: []
  };
}

function isUndeliveredSessionReplacement(
  state: AgentRuntimeStoreState,
  replacement: AgentRuntimeSessionRecord,
  replaced: AgentRuntimeSessionRecord
): boolean {
  if (
    replacement.parentSessionId !== replaced.id ||
    replaced.materialized ||
    replacement.runtimeId !== replaced.runtimeId ||
    agentOwnerScopeKey(replacement.owner) !== agentOwnerScopeKey(replaced.owner)
  ) {
    return false;
  }
  return state.runs.some((run) => {
    const retryOfRunId = run.taskDetails?.retryOfRunId;
    if (run.sessionId !== replacement.id || !retryOfRunId) return false;
    const replacedRun = state.runs.find(
      (candidate) =>
        candidate.id === retryOfRunId && candidate.sessionId === replaced.id
    );
    return (
      replacedRun?.status === 'FAILED' &&
      replacedRun.delivery === 'NOT_DELIVERED' &&
      replacedRun.providerTurnId === undefined
    );
  });
}

function taskSessionCwdMatches(session: AgentRuntimeSessionRecord): boolean {
  const worktreePath = session.taskContext?.worktreePath;
  const { primaryCwd, repositoryAccess } = session.executionContext;
  if (worktreePath === primaryCwd) return true;
  if (!worktreePath || repositoryAccess !== 'READ_ONLY') return false;
  if (readsTaskWorktreeSnapshot(session)) return true;
  const canonicalWorktree = canonicalPath(worktreePath);
  return canonicalWorktree !== undefined && canonicalWorktree === canonicalPath(primaryCwd);
}

/**
 * A side question can read a disposable read-only snapshot of its task worktree instead of the live
 * checkout. Its only read root names that snapshot and the task worktree it copies; provider
 * subagents inherit that context. The comparison is lexical: the snapshot is removed when its
 * thread ends. A snapshot sits at `<snapshot root>/<taskId>/<threadId>` (ReadOnlySnapshotService),
 * so the root must sit in a folder named for the session's task. The snapshot root itself is runtime
 * configuration and the profile can move, so admission checks it (AgentOrchestrator) and loading
 * does not.
 */
function readsTaskWorktreeSnapshot(session: AgentRuntimeSessionRecord): boolean {
  const { owner } = session;
  const roots = session.executionContext.readRoots;
  const snapshot = roots[0] ? path.resolve(roots[0].canonicalPath) : undefined;
  return (
    roots.length === 1 &&
    roots[0]!.kind === 'WORKTREE_SNAPSHOT' &&
    roots[0]!.entityId === session.taskContext?.worktreeId &&
    owner.kind === 'TASK' &&
    snapshot !== undefined &&
    path.basename(path.dirname(snapshot)) === owner.taskId &&
    snapshot === path.resolve(session.executionContext.primaryCwd)
  );
}

const COLLECTION_LABELS = [
  ['servers', 'servers'], ['sessions', 'sessions'], ['runs', 'runs'], ['artifacts', 'artifacts'],
  ['telemetryRecords', 'telemetry records'], ['items', 'items'], ['interactions', 'interactions'],
  ['planRevisions', 'plan revisions'], ['usageSnapshots', 'usage snapshots'],
  ['settingsObservations', 'settings observations'], ['subagentObservations', 'subagent observations'],
  ['queueEntries', 'queue entries']
] as const satisfies ReadonlyArray<readonly [RuntimeCollection, string]>;

function sameMetadata(left: AgentRuntimeStoreState, right: AgentRuntimeStoreState): boolean {
  return (['nextEventOrdinal', 'nextQueueOrdinal', 'shutdownLatched'] as const).every((key) => left[key] === right[key]);
}

function validateMetadata(state: AgentRuntimeStoreState): void {
  if (
    !state ||
    typeof state !== 'object' ||
    state.schemaVersion !== AGENT_RUNTIME_STORE_SCHEMA_VERSION
  ) {
    const version = (state as { schemaVersion?: unknown } | undefined)?.schemaVersion;
    throw new Error(
      Number.isSafeInteger(version) && Number(version) > AGENT_RUNTIME_STORE_SCHEMA_VERSION
        ? `Agent runtime schema ${String(version)} is newer than this app supports. Upgrade Task Monki or restore a compatible backup.`
        : `Unsupported or invalid Agent runtime schema ${String(version)}.`
    );
  }
  if (
    !Number.isSafeInteger(state.revision) ||
    state.revision < 0 ||
    !Number.isSafeInteger(state.nextEventOrdinal) ||
    state.nextEventOrdinal < 1 ||
    !Number.isSafeInteger(state.nextQueueOrdinal) ||
    state.nextQueueOrdinal < 1 ||
    typeof state.shutdownLatched !== 'boolean' ||
    !Array.isArray(state.servers) ||
    !Array.isArray(state.sessions) ||
    !Array.isArray(state.runs) ||
    !Array.isArray(state.queueEntries) ||
    !Array.isArray(state.artifacts) ||
    !Array.isArray(state.telemetryRecords) ||
    !Array.isArray(state.items) ||
    !Array.isArray(state.interactions) ||
    !Array.isArray(state.planRevisions) ||
    !Array.isArray(state.usageSnapshots) ||
    !Array.isArray(state.settingsObservations) ||
    !Array.isArray(state.subagentObservations)
  ) {
    throw new Error('Agent runtime store metadata is invalid.');
  }
  if (
    state.servers.length > AGENT_RUNTIME_LIMITS.maxServerInstances ||
    state.sessions.length > AGENT_RUNTIME_LIMITS.maxSessions ||
    state.runs.length > AGENT_RUNTIME_LIMITS.maxRuns ||
    state.queueEntries.length > AGENT_RUNTIME_LIMITS.maxQueueEntries ||
    state.artifacts.length > AGENT_RUNTIME_LIMITS.maxArtifacts ||
    state.telemetryRecords.length > AGENT_RUNTIME_LIMITS.maxTelemetryRecords ||
    typedRecordCount(state) > AGENT_RUNTIME_LIMITS.maxTypedRecords
  ) {
    throw new Error('Agent runtime store collection exceeds its safety limit.');
  }
}

/** Checks a state as a whole, as at each start: every record, what it refers to, and that no key is there twice. */
function validateState(state: AgentRuntimeStoreState): void {
  validateMetadata(state);
  for (const [key, label] of COLLECTION_LABELS) uniqueIds(state[key], label);
  validateRecords(state, state, {
    sessions: new Map(state.sessions.map((session) => [session.id, session])),
    runs: new Map(state.runs.map((run) => [run.id, run])),
    artifacts: new Map(state.artifacts.map((artifact) => [artifact.id, artifact]))
  });
  validatePlanRevisionOrder(state.planRevisions);
  if (state.nextQueueOrdinal <= state.queueEntries.reduce((highest, entry) => Math.max(highest, entry.enqueueOrdinal), 0)) {
    throw new Error('Agent runtime next queue ordinal is invalid.');
  }
}

/**
 * Checks what a write changed in a state that was valid before it. An unchanged record stays valid as long as all
 * that it refers to is still there and still belongs to the same owner, session and run: a write that takes such a
 * record away or moves it (`movesReferences`) is not for here. The schema refuses a second record with the same key
 * in the same transaction.
 */
function validateChange(state: AgentRuntimeStoreState, change: RuntimeStateChange): void {
  validateMetadata(state);
  for (const [key, label] of COLLECTION_LABELS) {
    for (const { record, before } of change[key].written) {
      if (!record.id || (!before && state[key].some((other) => other !== record && other.id === record.id))) {
        throw new Error(`Agent runtime ${label} contain an invalid or duplicate id.`);
      }
    }
  }
  const written = Object.fromEntries(
    COLLECTION_LABELS.map(([key]) => [key, change[key].written.map(({ record }) => record)])
  ) as unknown as Pick<AgentRuntimeStoreState, RuntimeCollection>;
  validateRecords(state, written, {
    sessions: { get: (id) => state.sessions.find((session) => session.id === id) },
    runs: { get: (id) => state.runs.find((run) => run.id === id) },
    artifacts: { get: (id) => state.artifacts.find((artifact) => artifact.id === id) }
  });
  const planned = new Set(written.planRevisions.map((record) => record.runId));
  if (planned.size) validatePlanRevisionOrder(state.planRevisions.filter((record) => planned.has(record.runId)));
  if (written.queueEntries.some((entry) => entry.enqueueOrdinal >= state.nextQueueOrdinal)) {
    throw new Error('Agent runtime next queue ordinal is invalid.');
  }
}

/** Whether a write takes away or moves what unchanged records refer to, or what their projection takes from it. */
function movesReferences(change: RuntimeStateChange): boolean {
  return (
    COLLECTION_LABELS.some(([key]) => change[key].removed.length > 0) ||
    change.sessions.written.some(({ record, before }) => before &&
      !(sameRecord(before.owner, record.owner) && before.accessEpoch.epoch === record.accessEpoch.epoch && before.runtimeId === record.runtimeId &&
        sameRecord(before.taskContext, record.taskContext))) ||
    change.runs.written.some(({ record, before }) => before &&
      !(sameRecord(before.owner, record.owner) && sameRecord(before.scope, record.scope) && before.sessionId === record.sessionId &&
        before.sessionAccessEpoch === record.sessionAccessEpoch && before.requestedSettings.runtimeId === record.requestedSettings.runtimeId &&
        (['promptArtifactId', 'outputArtifactId', 'diagnosticArtifactId', 'finalArtifactId'] as const)
          .every((key) => before[key] === undefined || before[key] === record[key]))) ||
    change.artifacts.written.some(({ record, before }) => before && before.runId !== record.runId)
  );
}

/** Where a check finds the records that another one refers to. */
interface RuntimeRecordsById {
  sessions: { get(id: string): AgentRuntimeSessionRecord | undefined };
  runs: { get(id: string): AgentRuntimeRunRecord | undefined };
  artifacts: { get(id: string): AgentRuntimeArtifactRecord | undefined };
}

/** Checks each record of `checked`, by itself and with those of `state` that it refers to. */
function validateRecords(
  state: AgentRuntimeStoreState,
  checked: Pick<AgentRuntimeStoreState, RuntimeCollection>,
  { sessions, runs, artifacts }: RuntimeRecordsById
): void {
  for (const server of checked.servers) assertAgentServer(server);
  const sessionOperations = new Set<string>();
  const providerSessionIds = new Set<string>();
  for (const session of checked.sessions) {
    assertAgentOwnerScope(session.owner);
    assertAccessEpochMatches({ epoch: session.accessEpoch, owner: session.owner, sessionId: session.id });
    assertExecutionContextMatchesEpoch(session);
    requireRevision(session.recordRevision);
    requireTimestamp(session.createdAt);
    requireTimestamp(session.updatedAt);
    if (session.lastAttachedAt !== undefined) {
      requireTimestamp(session.lastAttachedAt);
    }
    if (
      !(session.status in SESSION_STATUS_TRANSITIONS) ||
      typeof session.materialized !== 'boolean' ||
      (session.providerSessionId !== undefined && !session.providerSessionId) ||
      (session.providerSessionTreeId !== undefined && !session.providerSessionTreeId) ||
      session.updatedAt < session.createdAt ||
      (session.providerSessionId !== undefined &&
        providerSessionIds.has(
          `${session.runtimeId}:${session.providerSessionId}`
        ))
    ) {
      throw new Error('Agent runtime session lifecycle metadata is invalid.');
    }
    if (session.owner.kind === 'TASK') {
      if (
        !session.taskContext ||
        !session.taskContext.iterationId ||
        !session.taskContext.worktreeId ||
        !path.isAbsolute(session.taskContext.worktreePath) ||
        !taskSessionCwdMatches(session)
      ) {
        throw new Error('Task agent runtime session context is invalid.');
      }
    } else if (session.taskContext !== undefined) {
      throw new Error('Non-Task agent runtime sessions cannot carry Task context.');
    }
    if (session.providerSessionId !== undefined) {
      providerSessionIds.add(
        `${session.runtimeId}:${session.providerSessionId}`
      );
    }
    if (!HASH.test(session.requestFingerprint)) {
      throw new Error('Agent runtime session request fingerprint is invalid.');
    }
    requireOperationId(session.clientOperationId);
    const operationKey = `${agentOwnerScopeKey(session.owner)}:${session.clientOperationId}`;
    if (sessionOperations.has(operationKey)) {
      throw new Error('Agent runtime sessions contain a duplicate operation.');
    }
    sessionOperations.add(operationKey);
  }
  const runOperations = new Set<string>();
  for (const run of checked.runs) {
    assertAgentOwnerScope(run.owner);
    assertAgentRunScope(run.scope, run.owner);
    assertAgentRuntimePurposeScope(run.purpose, run.scope);
    const session = sessions.get(run.sessionId);
    if (
      !session ||
      agentOwnerScopeKey(session.owner) !== agentOwnerScopeKey(run.owner) ||
      session.accessEpoch.epoch !== run.sessionAccessEpoch
    ) {
      throw new Error('Agent runtime run references an invalid session/access epoch.');
    }
    requireRevision(run.recordRevision);
    requireTimestamp(run.createdAt);
    assertRuntimeRunLifecycle(run);
    if (!HASH.test(run.requestFingerprint)) {
      throw new Error('Agent runtime run request fingerprint is invalid.');
    }
    requireOperationId(run.clientOperationId);
    if (
      !run.generationKey ||
      Buffer.byteLength(run.generationKey, 'utf8') >
        AGENT_RUNTIME_LIMITS.maxGenerationKeyBytes
    ) {
      throw new Error('Agent runtime run generation key is invalid.');
    }
    if (Boolean(run.taskReviewTarget) !== (run.purpose === 'TASK_REVIEW')) {
      throw new Error('Agent runtime task review metadata does not match its purpose.');
    }
    if (run.stopRequestedAt !== undefined) requireTimestamp(run.stopRequestedAt);
    if (run.providerTerminalRawMessage) {
      assertProtocolReferenceShape(run.providerTerminalRawMessage);
    }
    assertAttachmentSelection(run.attachmentSelection);
    if (run.attachmentSubmissions) {
      assertAttachmentSubmissions(
        run.attachmentSubmissions,
        run.attachmentSelection,
        run.providerTurnId
      );
    }
    if (
      run.clientToolGrants &&
      (run.clientToolGrants.length > 32 ||
        new Set(run.clientToolGrants).size !== run.clientToolGrants.length ||
        run.clientToolGrants.some(
          (grant) =>
            !grant || Buffer.byteLength(grant, 'utf8') > AGENT_RUNTIME_LIMITS.maxOwnerIdBytes
        ))
    ) {
      throw new Error('Agent runtime client-tool grants are invalid.');
    }
    if (
      Boolean(run.interruptDelivery) !== Boolean(run.stopRequestedAt) ||
      (run.interruptDelivery !== undefined &&
        !(run.interruptDelivery in DELIVERY_TRANSITIONS))
    ) {
      throw new Error('Agent runtime interrupt lifecycle metadata is invalid.');
    }
    const operationKey = `${agentOwnerScopeKey(run.owner)}:${run.clientOperationId}`;
    if (runOperations.has(operationKey)) {
      throw new Error('Agent runtime runs contain a duplicate operation.');
    }
    runOperations.add(operationKey);
  }
  const artifactOperations = new Set<string>();
  for (const artifact of checked.artifacts) {
    assertAgentOwnerScope(artifact.owner);
    const run = runs.get(artifact.runId);
    if (
      !run ||
      agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(artifact.owner) ||
      !artifactMatchesRunReference(artifact, run) ||
      artifact.storageKey !== artifactStorageKey(artifact.id, artifact.recordRevision) ||
      !HASH.test(artifact.contentSha256) ||
      !HASH.test(artifact.requestFingerprint) ||
      !Number.isSafeInteger(artifact.byteCount) ||
      artifact.byteCount < 0 ||
      artifact.byteCount > AGENT_RUNTIME_LIMITS.maxArtifactBytes
    ) {
      throw new Error('Agent runtime artifact does not match its run or content metadata.');
    }
    requireRevision(artifact.recordRevision);
    requireOperationId(artifact.clientOperationId);
    requireTimestamp(artifact.createdAt);
    requireTimestamp(artifact.updatedAt);
    const operationKey = `${agentOwnerScopeKey(artifact.owner)}:${artifact.clientOperationId}`;
    if (artifactOperations.has(operationKey)) {
      throw new Error('Agent runtime artifacts contain a duplicate operation.');
    }
    artifactOperations.add(operationKey);
  }
  const telemetryOperations = new Set<string>();
  for (const record of checked.telemetryRecords) {
    requireSafeId(record.id, 'telemetry id');
    if (!TELEMETRY_KINDS.has(record.kind)) {
      throw new Error('Agent runtime telemetry kind is invalid.');
    }
    if (record.owner) assertAgentOwnerScope(record.owner);
    requireOperationId(record.clientOperationId);
    requireTimestamp(record.observedAt);
    requireTimestamp(record.createdAt);
    if (!HASH.test(record.requestFingerprint)) {
      throw new Error('Agent runtime telemetry request fingerprint is invalid.');
    }
    assertTelemetryPayload(record.payload);
    assertTelemetryReferences(state, record);
    const operationKey = `${record.owner ? agentOwnerScopeKey(record.owner) : 'app'}:${record.clientOperationId}`;
    if (telemetryOperations.has(operationKey)) {
      throw new Error('Agent runtime telemetry contains a duplicate operation.');
    }
    telemetryOperations.add(operationKey);
  }
  validateItems(checked.items, sessions, runs, artifacts);
  validateInteractions(checked.interactions, sessions, runs);
  validatePlanRevisions(checked.planRevisions, sessions, runs);
  validateUsageSnapshots(checked.usageSnapshots, sessions, runs);
  validateSettingsObservations(checked.settingsObservations, sessions, runs);
  validateSubagentObservations(checked.subagentObservations, sessions, runs);
  const queueRuns = new Set<string>();
  const queueOrdinals = new Set<number>();
  for (const entry of checked.queueEntries) {
    const run = runs.get(entry.runId);
    if (
      !run ||
      run.sessionId !== entry.sessionId ||
      agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(entry.owner) ||
      stableStringify(run.scope) !== stableStringify(entry.scope) ||
      queueRuns.has(entry.runId) ||
      queueOrdinals.has(entry.enqueueOrdinal)
    ) {
      throw new Error('Agent runtime queue entry does not match its run.');
    }
    requireOperationId(entry.clientOperationId);
    if (!HASH.test(entry.requestFingerprint)) {
      throw new Error('Agent runtime queue request fingerprint is invalid.');
    }
    queueRuns.add(entry.runId);
    queueOrdinals.add(entry.enqueueOrdinal);
    requireRevision(entry.recordRevision);
    requireTimestamp(entry.enqueuedAt);
  }
}

/** Checks the events that a write appends: they follow the last one without a gap. The log itself is checked at load. */
function validateNewEvents(events: readonly AgentRuntimeEventRecord[], first: number, next: number): void {
  if (events.some((event, index) => event.ordinal !== first + index) || next !== first + events.length) {
    throw new Error('Agent runtime event ordinals are invalid.');
  }
  for (const event of events) {
    requireSafeId(event.id, 'runtime event id');
    requireTimestamp(event.occurredAt);
  }
}

function typedRecordCount(state: AgentRuntimeStoreState): number {
  return (
    state.items.length +
    state.interactions.length +
    state.planRevisions.length +
    state.usageSnapshots.length +
    state.settingsObservations.length +
    state.subagentObservations.length
  );
}

function validateItems(
  records: AgentRuntimeStoreState['items'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs'],
  artifacts: RuntimeRecordsById['artifacts']
): void {
  const providerItems = new Set<string>();
  for (const item of records) {
    const { run } = assertTypedRunRecord(item, sessions, runs, 'item');
    const providerKey = `${item.runId}:${item.providerItemId}`;
    if (
      !item.providerItemId ||
      providerItems.has(providerKey) ||
      !isItemStatus(item.status) ||
      !isItemType(item.type) ||
      item.updatedAt < item.createdAt
    ) {
      throw new Error('Agent runtime item metadata is invalid.');
    }
    providerItems.add(providerKey);
    requireTimestamp(item.createdAt);
    requireTimestamp(item.updatedAt);
    if (item.providerStartedAt) requireTimestamp(item.providerStartedAt);
    if (item.providerCompletedAt) requireTimestamp(item.providerCompletedAt);
    assertTelemetryPayload(item.payload);
    if (item.rawMessage) assertProtocolReferenceShape(item.rawMessage);
    if (item.outputArtifactId) {
      const artifact = artifacts.get(item.outputArtifactId);
      if (!artifact || artifact.runId !== run.id) {
        throw new Error('Agent runtime item output artifact is invalid.');
      }
    }
  }
}

function validateInteractions(
  records: AgentRuntimeStoreState['interactions'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs']
): void {
  const activeProviderIds = new Set<string>();
  for (const interaction of records) {
    assertTypedRunRecord(interaction, sessions, runs, 'interaction');
    if (
      !isInteractionStatus(interaction.status) ||
      !isInteractionType(interaction.type) ||
      !Array.isArray(interaction.allowedActions) ||
      !Array.isArray(interaction.policyWarnings)
    ) {
      throw new Error('Agent runtime interaction metadata is invalid.');
    }
    assertProtocolReferenceShape(interaction.requestRawMessage);
    if (
      interaction.requestRawMessage.serverInstanceId !==
      interaction.serverInstanceId
    ) {
      throw new Error('Agent runtime interaction request evidence is invalid.');
    }
    if (interaction.responseRawMessage) {
      assertProtocolReferenceShape(interaction.responseRawMessage);
      if (
        interaction.responseRawMessage.serverInstanceId !== interaction.serverInstanceId
      ) {
        throw new Error('Agent runtime interaction response evidence is invalid.');
      }
    }
    requireTimestamp(interaction.requestedAt);
    if (interaction.respondedAt) requireTimestamp(interaction.respondedAt);
    if (interaction.resolvedAt) requireTimestamp(interaction.resolvedAt);
    assertTelemetryPayload(interaction.request);
    assertTelemetryPayload(interaction.allowedActions);
    assertTelemetryPayload(interaction.policyWarnings);
    if (interaction.decision !== undefined) assertTelemetryPayload(interaction.decision);
    if (interaction.answeredBy !== undefined && interaction.answeredBy !== 'APP') throw new Error('Agent runtime interaction names an unknown answerer.');
    if (interaction.resolution !== undefined) assertTelemetryPayload(interaction.resolution);
    if (isActiveInteractionStatus(interaction.status)) {
      const key = `${interaction.serverInstanceId}:${String(interaction.providerRequestId)}`;
      if (activeProviderIds.has(key)) {
        throw new Error('Agent runtime interactions contain an active provider-id collision.');
      }
      activeProviderIds.add(key);
    }
  }
}

function validatePlanRevisions(
  records: AgentRuntimeStoreState['planRevisions'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs']
): void {
  for (const record of records) {
    assertTypedRunRecord(record, sessions, runs, 'plan revision');
    requireTimestamp(record.observedAt);
    requireRevision(record.revision);
    assertProtocolReferenceShape(record.rawMessage);
    assertTelemetryPayload(record.steps);
  }
}

function validatePlanRevisionOrder(records: AgentRuntimeStoreState['planRevisions']): void {
  const revisionsByRun = new Map<string, number[]>();
  for (const record of records) {
    const revisions = revisionsByRun.get(record.runId) ?? [];
    revisions.push(record.revision);
    revisionsByRun.set(record.runId, revisions);
  }
  for (const revisions of revisionsByRun.values()) {
    revisions.sort((left, right) => left - right);
    if (revisions.some((revision, index) => revision !== index + 1)) {
      throw new Error('Agent runtime plan revisions are not contiguous.');
    }
  }
}

function validateUsageSnapshots(
  records: AgentRuntimeStoreState['usageSnapshots'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs']
): void {
  for (const record of records) {
    assertTypedOptionalRunRecord(record, sessions, runs, 'usage snapshot');
    requireTimestamp(record.observedAt);
    assertTokenUsage(record.total);
    assertTokenUsage(record.last);
    if (
      record.modelContextWindow !== undefined &&
      (!Number.isSafeInteger(record.modelContextWindow) || record.modelContextWindow < 1)
    ) {
      throw new Error('Agent runtime usage context window is invalid.');
    }
    assertProtocolReferenceShape(record.rawMessage);
  }
}

function validateSettingsObservations(
  records: AgentRuntimeStoreState['settingsObservations'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs']
): void {
  for (const record of records) {
    const session = assertTypedOptionalRunRecord(
      record,
      sessions,
      runs,
      'settings observation'
    );
    requireTimestamp(record.observedAt);
    if (record.settings.runtimeId !== session.runtimeId || !record.source) {
      throw new Error('Agent runtime settings observation is invalid.');
    }
    assertTelemetryPayload(record.settings);
    if (record.rawMessage) assertProtocolReferenceShape(record.rawMessage);
  }
}

function validateSubagentObservations(
  records: AgentRuntimeStoreState['subagentObservations'],
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs']
): void {
  for (const record of records) {
    const child = assertTypedSessionRecord(record, sessions, 'subagent observation');
    const parent = sessions.get(record.parentSessionId);
    if (
      !parent ||
      agentOwnerScopeKey(parent.owner) !== agentOwnerScopeKey(record.owner) ||
      parent.runtimeId !== child.runtimeId ||
      !record.providerChildSessionId ||
      !record.source ||
      !record.relationshipState
    ) {
      throw new Error('Agent runtime subagent observation metadata is invalid.');
    }
    if (record.parentRunId) {
      const run = runs.get(record.parentRunId);
      if (!run || run.sessionId !== parent.id) {
        throw new Error('Agent runtime subagent parent run is invalid.');
      }
    }
    requireTimestamp(record.observedAt);
    assertProtocolReferenceShape(record.rawMessage);
  }
}

function assertTypedRunRecord(
  record: {
    id: string;
    owner: AgentOwnerScope;
    sessionId: string;
    runId: string;
    clientOperationId: string;
    requestFingerprint: string;
    recordRevision: number;
  },
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs'],
  label: string
): { session: AgentRuntimeSessionRecord; run: AgentRuntimeRunRecord } {
  const session = assertTypedSessionRecord(record, sessions, label);
  const run = runs.get(record.runId);
  if (
    !run ||
    run.sessionId !== session.id ||
    agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(record.owner)
  ) {
    throw new Error(`Agent runtime ${label} run ownership is invalid.`);
  }
  return { session, run };
}

function assertTypedOptionalRunRecord(
  record: {
    id: string;
    owner: AgentOwnerScope;
    sessionId: string;
    runId?: string;
    clientOperationId: string;
    requestFingerprint: string;
    recordRevision: number;
  },
  sessions: RuntimeRecordsById['sessions'],
  runs: RuntimeRecordsById['runs'],
  label: string
): AgentRuntimeSessionRecord {
  const session = assertTypedSessionRecord(record, sessions, label);
  if (record.runId) {
    const run = runs.get(record.runId);
    if (!run || run.sessionId !== session.id) {
      throw new Error(`Agent runtime ${label} run ownership is invalid.`);
    }
  }
  return session;
}

function assertTypedSessionRecord(
  record: {
    id: string;
    owner: AgentOwnerScope;
    sessionId: string;
    clientOperationId: string;
    requestFingerprint: string;
    recordRevision: number;
  },
  sessions: RuntimeRecordsById['sessions'],
  label: string
): AgentRuntimeSessionRecord {
  requireSafeId(record.id, `${label} id`);
  assertAgentOwnerScope(record.owner);
  requireOperationId(record.clientOperationId);
  requireRevision(record.recordRevision);
  if (!HASH.test(record.requestFingerprint)) {
    throw new Error(`Agent runtime ${label} request fingerprint is invalid.`);
  }
  const session = sessions.get(record.sessionId);
  if (
    !session ||
    agentOwnerScopeKey(session.owner) !== agentOwnerScopeKey(record.owner)
  ) {
    throw new Error(`Agent runtime ${label} session ownership is invalid.`);
  }
  return session;
}

/**
 * What tasks see of the runtime's records. A record never changes, so each is projected once, and a list with the same
 * records stays the same list: a reader sees by the object whether anything changed for it.
 */
interface TaskRuntimeProjection {
  records: WeakMap<object, object>;
  lists: Map<RuntimeCollection, { source: readonly object[]; list: readonly object[] }>;
}

type TaskOwned<T> = T & { owner: Extract<AgentOwnerScope, { kind: 'TASK' }> };

function projectTaskRuntimeSnapshot(
  state: AgentRuntimeStoreState,
  artifactsDir: string,
  projection: TaskRuntimeProjection
): TaskAgentRuntimeSnapshot {
  const list = <K extends RuntimeCollection, P extends object>(
    key: K, project: (record: AgentRuntimeStoreState[K][number]) => P, newestFirst = false
  ): readonly P[] => {
    const source = state[key];
    const known = projection.lists.get(key);
    if (known?.source === source) return known.list as readonly P[];
    const projected: P[] = [];
    for (const record of source) {
      if ('owner' in record && record.owner?.kind !== 'TASK') continue;
      let value = projection.records.get(record) as P | undefined;
      if (!value) {
        value = project(record);
        // A field that the record does not have is not there, as in every other stored record.
        for (const field in value) if (value[field] === undefined) delete value[field];
        projection.records.set(record, frozen(value));
      }
      projected.push(value);
    }
    if (newestFirst) projected.reverse();
    projection.lists.set(key, { source, list: projected });
    return projected;
  };
  let sessions: Map<string, AgentRuntimeSessionRecord> | undefined;
  let runs: Map<string, AgentRuntimeRunRecord> | undefined;
  const session = (id: string) => requireMappedSession(sessions ??= new Map(state.sessions.map((record) => [record.id, record])), id);
  const run = (id: string) => requireMappedRun(runs ??= new Map(state.runs.map((record) => [record.id, record])), id);
  return {
    runs: list('runs', (record) => projectTaskRun(record, state), true),
    agentServers: list('servers', (record) => record),
    agentSessions: list('sessions', projectTaskSession),
    agentItems: list('items', (record) => projectTaskItem(record, run(record.runId))),
    agentPlanRevisions: list('planRevisions', (record) => projectTaskPlan(record, run(record.runId)), true),
    agentUsageSnapshots: list('usageSnapshots', (record) => projectTaskUsage(record, session(record.sessionId)), true),
    agentSettingsObservations: list('settingsObservations', (record) => projectTaskSettings(record, session(record.sessionId)), true),
    agentSubagentObservations: list('subagentObservations', (record) => projectTaskSubagent(record, session(record.sessionId)), true),
    interactionRequests: list('interactions', (record) => projectTaskInteraction(record, state)),
    artifacts: list('artifacts', (record) => projectTaskArtifact(record as TaskOwned<AgentRuntimeArtifactRecord>, artifactsDir))
  };
}

function projectTaskSession(session: AgentRuntimeSessionRecord): AgentSessionRecord {
  if (session.owner.kind !== 'TASK' || !session.taskContext) {
    throw new Error('Cannot project a non-Task runtime session as a Task session.');
  }
  return {
    id: session.id,
    taskId: session.owner.taskId,
    iterationId: session.taskContext.iterationId,
    worktreeId: session.taskContext.worktreeId,
    runtimeId: session.runtimeId,
    role: session.role,
    providerSessionId: session.providerSessionId,
    providerSessionTreeId: session.providerSessionTreeId,
    parentSessionId: session.parentSessionId,
    forkedFromSessionId: session.forkedFromSessionId,
    providerParentSessionId: session.providerParentSessionId,
    providerForkedFromSessionId: session.providerForkedFromSessionId,
    parentRunId: session.parentRunId,
    relationshipState: session.relationshipState,
    relationshipDetail: session.relationshipDetail,
    providerNickname: session.providerNickname,
    providerRole: session.providerRole,
    delegatedPrompt: session.delegatedPrompt,
    agentPath: session.agentPath,
    subagentStatus: session.subagentStatus,
    worktreePath: session.taskContext.worktreePath,
    status: session.status,
    materialized: session.materialized,
    requestedSettings: session.requestedSettings,
    observedSettings: session.observedSettings,
    ...(session.connectionId ? { connectionId: session.connectionId } : {}),
    ...(session.accountHash ? { accountHash: session.accountHash } : {}),
    ...(session.standingRules ? { standingRules: session.standingRules } : {}),
    ownership: 'TASK_MONKI',
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastAttachedAt: session.lastAttachedAt
  };
}

function projectTaskRun(
  run: AgentRuntimeRunRecord,
  state: AgentRuntimeStoreState
): RunRecord {
  if (run.owner.kind !== 'TASK' || run.scope.kind !== 'TASK') {
    throw new Error('Cannot project a non-Task runtime run as a Task run.');
  }
  const session = requireSession(state, run.sessionId);
  const source = run.providerTerminalSource;
  return {
    id: run.id,
    runtimeId: session.runtimeId,
    taskId: run.owner.taskId,
    iterationId: run.scope.iterationId,
    worktreeId: run.scope.worktreeId,
    sessionId: run.sessionId,
    serverInstanceId: run.serverInstanceId,
    providerTurnId: run.providerTurnId,
    mode: taskModeFromPurpose(run.purpose),
    origin: run.purpose === 'PROVIDER_SUBAGENT' ? 'PROVIDER_SUBAGENT' : 'TASK_MONKI',
    parentRunId: run.parentRunId,
    generationKey: run.generationKey,
    chatId: run.taskDetails?.chatId,
    changes: run.taskDetails?.changes,
    handover: run.taskDetails?.handover,
    retryOfRunId: run.taskDetails?.retryOfRunId,
    continuedFromRunId: run.taskDetails?.continuedFromRunId,
    status: run.status,
    recoveryState: run.recoveryState,
    requestedSettings: run.requestedSettings,
    observedSettings: run.observedSettings,
    promptArtifactId: run.promptArtifactId,
    outputArtifactId: run.outputArtifactId,
    diagnosticArtifactId: run.diagnosticArtifactId,
    beforeGitSnapshotId: run.taskDetails?.beforeGitSnapshotId,
    afterGitSnapshotId: run.taskDetails?.afterGitSnapshotId,
    terminalReason: run.terminalReason,
    providerTerminalSource:
      source === 'TURN_COMPLETED_NOTIFICATION' ||
      source === 'RECOVERY_RESUME_RESPONSE'
        ? source
        : undefined,
    providerTerminalRawMessage: run.providerTerminalRawMessage,
    startedAt: run.startedAt ?? run.createdAt,
    lastEventAt: run.lastEventAt,
    endedAt: run.endedAt,
    finalArtifactId: run.finalArtifactId,
    eventCount: run.taskDetails?.eventCount ?? 0,
    lastEventType: run.taskDetails?.lastEventType,
    finalMessage: run.taskDetails?.finalMessage,
    attachmentSelection: run.attachmentSelection,
    attachmentSubmissions: run.attachmentSubmissions,
    ...(run.billing ? { billing: run.billing } : {})
  };
}

function projectTaskItem(
  record: AgentRuntimeItemRecord,
  run: AgentRuntimeRunRecord
): AgentItemRecord {
  if (run.scope.kind !== 'TASK') throw new Error('Task item has a non-Task run.');
  return {
    id: record.id,
    taskId: run.scope.taskId,
    iterationId: run.scope.iterationId,
    runId: record.runId,
    sessionId: record.sessionId,
    providerItemId: record.providerItemId,
    type: record.type,
    status: record.status,
    payload: record.payload,
    rawMessage: record.rawMessage,
    outputArtifactId: record.outputArtifactId,
    providerStartedAt: record.providerStartedAt,
    providerCompletedAt: record.providerCompletedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

function projectTaskInteraction(
  record: AgentRuntimeInteractionRecord,
  state: AgentRuntimeStoreState
): InteractionRequestRecord {
  const run = requireRun(state, record.runId);
  const session = requireSession(state, record.sessionId);
  if (run.scope.kind !== 'TASK' || record.owner.kind !== 'TASK') {
    throw new Error('Task interaction has a non-Task owner.');
  }
  return {
    id: record.id,
    runtimeId: session.runtimeId,
    serverInstanceId: record.serverInstanceId,
    providerRequestId: record.providerRequestId,
    taskId: record.owner.taskId,
    iterationId: run.scope.iterationId,
    runId: record.runId,
    sessionId: record.sessionId,
    providerTurnId: record.providerTurnId,
    providerItemId: record.providerItemId,
    type: record.type,
    status: record.status,
    request: record.request,
    allowedActions: record.allowedActions,
    policyWarnings: [...record.policyWarnings],
    requestRawMessage: record.requestRawMessage,
    decision: record.decision,
    ...(record.answeredBy ? { answeredBy: record.answeredBy } : {}),
    responseRawMessage: record.responseRawMessage,
    resolution: record.resolution,
    requestedAt: record.requestedAt,
    respondedAt: record.respondedAt,
    resolvedAt: record.resolvedAt
  };
}

function taskObservationIdentity(
  session: AgentRuntimeSessionRecord
): { taskId: string; iterationId: string; runtimeId: string } {
  if (session.owner.kind !== 'TASK' || !session.taskContext) {
    throw new Error('Task observation has a non-Task session.');
  }
  return {
    taskId: session.owner.taskId,
    iterationId: session.taskContext.iterationId,
    runtimeId: session.runtimeId
  };
}

function projectTaskPlan(
  record: AgentRuntimePlanRevisionRecord,
  run: AgentRuntimeRunRecord
): AgentPlanRevisionRecord {
  const session = run.scope.kind === 'TASK'
    ? { taskId: run.scope.taskId, iterationId: run.scope.iterationId }
    : undefined;
  if (!session) throw new Error('Task plan has a non-Task run.');
  const { owner: _owner, clientOperationId: _operation, requestFingerprint: _fingerprint, recordRevision: _recordRevision, ...value } = record;
  return { ...value, ...session, runtimeId: run.requestedSettings.runtimeId! };
}

function projectTaskUsage(
  record: AgentRuntimeUsageSnapshotRecord,
  session: AgentRuntimeSessionRecord
): AgentUsageSnapshotRecord {
  const identity = taskObservationIdentity(session);
  const { owner: _owner, clientOperationId: _operation, requestFingerprint: _fingerprint, recordRevision: _revision, ...value } = record;
  return { ...value, ...identity };
}

function projectTaskSettings(
  record: AgentRuntimeSettingsObservationRecord,
  session: AgentRuntimeSessionRecord
): AgentSettingsObservationRecord {
  const identity = taskObservationIdentity(session);
  const { owner: _owner, clientOperationId: _operation, requestFingerprint: _fingerprint, recordRevision: _revision, ...value } = record;
  return { ...value, ...identity };
}

function projectTaskSubagent(
  record: AgentRuntimeSubagentObservationRecord,
  session: AgentRuntimeSessionRecord
): AgentSubagentObservationRecord {
  const identity = taskObservationIdentity(session);
  const { owner: _owner, clientOperationId: _operation, requestFingerprint: _fingerprint, recordRevision: _revision, ...value } = record;
  return { ...value, ...identity };
}

function projectTaskArtifact(
  artifact: AgentRuntimeArtifactRecord & {
    owner: Extract<AgentOwnerScope, { kind: 'TASK' }>;
  },
  artifactsDir: string
): ArtifactRecord {
  const kind: ArtifactRecord['kind'] =
    artifact.kind === 'PROMPT'
      ? 'agent-prompt'
      : artifact.kind === 'OUTPUT'
        ? 'agent-output'
        : artifact.kind === 'DIAGNOSTIC'
          ? 'agent-diagnostics'
          : 'agent-final';
  return {
    id: artifact.id,
    taskId: artifact.owner.taskId,
    runId: artifact.runId,
    kind,
    path: path.join(artifactsDir, artifact.storageKey),
    byteCount: artifact.byteCount,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt
  };
}

function runtimeSessionUpdate(
  update: Partial<AgentSessionRecord>
): Parameters<AgentRuntimeStore['updateSession']>[2] {
  const result: Record<string, unknown> = {};
  const keys = [
    'providerSessionId', 'providerSessionTreeId', 'parentSessionId',
    'forkedFromSessionId', 'providerParentSessionId',
    'providerForkedFromSessionId', 'parentRunId', 'status', 'materialized',
    'requestedSettings', 'observedSettings', 'relationshipState',
    'relationshipDetail', 'providerNickname', 'providerRole', 'delegatedPrompt',
    'agentPath', 'subagentStatus', 'lastAttachedAt'
  ] as const;
  for (const key of keys) if (key in update) result[key] = clone(update[key]);
  return result as Parameters<AgentRuntimeStore['updateSession']>[2];
}

function runtimeRunUpdate(
  existing: AgentRuntimeRunRecord,
  update: Partial<RunRecord>,
  occurredAt: string
): RuntimeRunUpdate {
  const result: RuntimeRunUpdate = {};
  for (const key of [
    'serverInstanceId', 'providerTurnId', 'status', 'recoveryState',
    'observedSettings', 'terminalReason', 'providerTerminalSource',
    'finalArtifactId', 'lastEventAt', 'endedAt', 'attachmentSubmissions',
    'providerTerminalRawMessage'
  ] as const) {
    if (key in update) (result as Record<string, unknown>)[key] = clone(update[key]);
  }
  const taskDetails = { ...(existing.taskDetails ?? { eventCount: 0 }) };
  let taskDetailsChanged = false;
  for (const [taskKey, runtimeKey] of [
    ['chatId', 'chatId'],
    ['changes', 'changes'],
    ['retryOfRunId', 'retryOfRunId'],
    ['continuedFromRunId', 'continuedFromRunId'],
    ['beforeGitSnapshotId', 'beforeGitSnapshotId'],
    ['afterGitSnapshotId', 'afterGitSnapshotId'],
    ['eventCount', 'eventCount'],
    ['lastEventType', 'lastEventType'],
    ['finalMessage', 'finalMessage']
  ] as const) {
    if (taskKey in update) {
      (taskDetails as Record<string, unknown>)[runtimeKey] = clone(update[taskKey]);
      taskDetailsChanged = true;
    }
  }
  if (taskDetailsChanged) result.taskDetails = taskDetails;
  const status = update.status ?? existing.status;
  const providerTurnId =
    'providerTurnId' in update ? update.providerTurnId : existing.providerTurnId;
  if (status === 'STARTING') {
    result.delivery = 'SENDING';
    result.startedAt = existing.startedAt ?? occurredAt;
  } else if (
    status === 'RUNNING' ||
    status === 'AWAITING_APPROVAL' ||
    status === 'AWAITING_USER_INPUT'
  ) {
    result.delivery = 'ACKNOWLEDGED';
    result.startedAt = existing.startedAt ?? occurredAt;
  } else if (status === 'INTERRUPTING') {
    result.delivery = 'ACKNOWLEDGED';
    result.interruptDelivery = existing.interruptDelivery ?? 'SENDING';
    result.stopRequestedAt = existing.stopRequestedAt ?? occurredAt;
  } else if (status === 'RECOVERY_REQUIRED') {
    if (existing.delivery === 'SENDING') {
      result.delivery = 'AMBIGUOUS';
    } else if (existing.delivery === 'NOT_SENT') {
      result.delivery = 'NOT_DELIVERED';
    } else {
      result.delivery = existing.delivery;
    }
  } else if (isTerminalRuntimeStatus(status)) {
    result.delivery = providerTurnId ||
      existing.delivery === 'ACKNOWLEDGED' || existing.delivery === 'TERMINAL'
      ? 'TERMINAL'
      : 'NOT_DELIVERED';
    // A later update to a settled run, such as its post-run Git snapshot, keeps
    // the recorded completion time; only the transition into terminal sets it.
    result.endedAt = update.endedAt ?? existing.endedAt ?? occurredAt;
    if (existing.interruptDelivery) result.interruptDelivery = 'TERMINAL';
  }
  return result;
}

function taskPurposeFromMode(mode: AgentRunMode): AgentRuntimeRunRecord['purpose'] {
  switch (mode) {
    case 'ANALYSIS': return 'TASK_ANALYSIS';
    case 'IMPLEMENTATION': return 'TASK_IMPLEMENTATION';
    case 'FOLLOW_UP': return 'TASK_FOLLOW_UP';
    case 'REVIEW': return 'TASK_REVIEW';
    case 'SIDE_QUESTION': return 'TASK_SIDE_QUESTION';
    case 'DESIGN': return 'TASK_DESIGN';
    case 'PREVIEW': return 'TASK_PREVIEW';
    case 'BOT': return 'TASK_BOT';
    case 'COMPACTION': return 'TASK_COMPACTION';
    case 'SUBAGENT': return 'PROVIDER_SUBAGENT';
  }
}

function taskModeFromPurpose(
  purpose: AgentRuntimeRunRecord['purpose']
): AgentRunMode {
  switch (purpose) {
    case 'TASK_ANALYSIS': return 'ANALYSIS';
    case 'TASK_IMPLEMENTATION': return 'IMPLEMENTATION';
    case 'TASK_FOLLOW_UP': return 'FOLLOW_UP';
    case 'TASK_REVIEW': return 'REVIEW';
    case 'TASK_SIDE_QUESTION': return 'SIDE_QUESTION';
    case 'TASK_DESIGN': return 'DESIGN';
    case 'TASK_PREVIEW': return 'PREVIEW';
    case 'TASK_BOT': return 'BOT';
    case 'TASK_COMPACTION': return 'COMPACTION';
    case 'PROVIDER_SUBAGENT': return 'SUBAGENT';
    default: throw new Error(`Cannot project ${purpose} as a Task run.`);
  }
}

function requireMappedSession(
  sessions: ReadonlyMap<string, AgentRuntimeSessionRecord>,
  id: string
): AgentRuntimeSessionRecord {
  const session = sessions.get(id);
  if (!session) throw new Error(`Task runtime session projection is missing: ${id}`);
  return session;
}

function requireMappedRun(
  runs: ReadonlyMap<string, AgentRuntimeRunRecord>,
  id: string
): AgentRuntimeRunRecord {
  const run = runs.get(id);
  if (!run) throw new Error(`Task runtime run projection is missing: ${id}`);
  return run;
}

function assertProjectedItemOwnership(
  item: Pick<AgentItemRecord, 'taskId' | 'iterationId' | 'sessionId'>,
  run: AgentRuntimeRunRecord
): void {
  if (
    run.scope.kind !== 'TASK' ||
    item.taskId !== run.scope.taskId ||
    item.iterationId !== run.scope.iterationId ||
    item.sessionId !== run.sessionId
  ) throw new Error('Task item ownership does not match its canonical run.');
}

function assertProjectedInteractionOwnership(
  input: Pick<InteractionRequestRecord, 'taskId' | 'iterationId' | 'sessionId'>,
  run: AgentRuntimeRunRecord
): void {
  assertProjectedItemOwnership(input, run);
}

function assertProjectedSessionObservation(
  record: { taskId: string; iterationId: string; runtimeId: string },
  session: AgentRuntimeSessionRecord
): void {
  const identity = taskObservationIdentity(session);
  if (
    record.taskId !== identity.taskId ||
    record.iterationId !== identity.iterationId ||
    record.runtimeId !== identity.runtimeId
  ) throw new Error('Task observation ownership does not match its canonical session.');
}

function assertProjectedRunObservation(
  record: { taskId: string; iterationId: string; sessionId: string; runtimeId: string },
  run: AgentRuntimeRunRecord
): void {
  if (run.scope.kind !== 'TASK') throw new Error('Task observation run is invalid.');
  if (
    record.taskId !== run.scope.taskId ||
    record.iterationId !== run.scope.iterationId ||
    record.sessionId !== run.sessionId ||
    record.runtimeId !== run.requestedSettings.runtimeId
  ) throw new Error('Task observation ownership does not match its canonical run.');
}

function assertProjectedSessionIdentity(
  projected: AgentSessionRecord,
  session: AgentRuntimeSessionRecord
): void {
  const actual = projectTaskSession(session);
  if (
    projected.id !== actual.id || projected.taskId !== actual.taskId ||
    projected.iterationId !== actual.iterationId ||
    projected.worktreeId !== actual.worktreeId || projected.runtimeId !== actual.runtimeId
  ) throw new Error('Projected Task session identity is inconsistent.');
}

function derivedOperationId(operationId: string, part: string): string {
  return `runtime-${crypto.createHash('sha256').update(`${operationId}:${part}`).digest('hex')}`;
}

function translateArtifactMutationError(cause: unknown): unknown {
  return cause;
}

function isActiveRuntimeStatus(status: AgentRuntimeRunRecord['status']): boolean {
  return [
    'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT',
    'INTERRUPTING'
  ].includes(status);
}

function isActiveInteractionStatus(
  status: AgentRuntimeInteractionRecord['status']
): boolean {
  return status === 'PENDING' || status === 'RESPONDING';
}

function isItemStatus(value: unknown): value is AgentRuntimeItemRecord['status'] {
  return [
    'STARTED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'DECLINED',
    'INTERRUPTED', 'UNKNOWN'
  ].includes(value as AgentRuntimeItemRecord['status']);
}

function isItemType(value: unknown): value is AgentRuntimeItemRecord['type'] {
  return [
    'USER_MESSAGE', 'AGENT_MESSAGE', 'REASONING_SUMMARY', 'PLAN',
    'COMMAND_EXECUTION', 'FILE_CHANGE', 'MCP_TOOL_CALL', 'DYNAMIC_TOOL_CALL',
    'WEB_SEARCH', 'CONTEXT_COMPACTION', 'REVIEW', 'SUBAGENT', 'OTHER'
  ].includes(value as AgentRuntimeItemRecord['type']);
}

function isInteractionStatus(
  value: unknown
): value is AgentRuntimeInteractionRecord['status'] {
  return [
    'PENDING', 'RESPONDING', 'RESOLVED', 'DECLINED', 'CANCELED',
    'ABORTED_SERVER_LOST', 'STALE'
  ].includes(value as AgentRuntimeInteractionRecord['status']);
}

function isInteractionType(
  value: unknown
): value is AgentRuntimeInteractionRecord['type'] {
  return [
    'COMMAND_APPROVAL', 'FILE_CHANGE_APPROVAL', 'PERMISSION_APPROVAL',
    'MCP_ELICITATION', 'USER_INPUT', 'DYNAMIC_TOOL'
  ].includes(value as AgentRuntimeInteractionRecord['type']);
}

/**
 * Whether the person's last answer to this step was no. An agent can report such a step as one that failed,
 * though it never ran.
 */
function wasRefused(state: Pick<AgentRuntimeStoreState, 'interactions'>, item: { runId: string; providerItemId: string }): boolean {
  const answered = state.interactions.filter((interaction) =>
    interaction.runId === item.runId && interaction.providerItemId === item.providerItemId && interaction.decision).at(-1);
  return answered?.decision?.action === 'DECLINE' || answered?.decision?.action === 'DECLINE_FOR_SESSION';
}

function validateItemTransition(
  current: AgentRuntimeItemRecord['status'],
  next: AgentRuntimeItemRecord['status']
): void {
  if (current === next) return;
  const allowed: Record<AgentRuntimeItemRecord['status'], AgentRuntimeItemRecord['status'][]> = {
    STARTED: ['IN_PROGRESS', 'COMPLETED', 'FAILED', 'DECLINED', 'INTERRUPTED', 'UNKNOWN'],
    IN_PROGRESS: ['COMPLETED', 'FAILED', 'DECLINED', 'INTERRUPTED', 'UNKNOWN'],
    COMPLETED: [], FAILED: [], DECLINED: [], INTERRUPTED: [],
    UNKNOWN: ['STARTED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'DECLINED', 'INTERRUPTED']
  };
  if (!allowed[current].includes(next)) {
    throw new Error(`Invalid agent runtime item transition: ${current} -> ${next}`);
  }
}

function validateInteractionTransition(
  current: AgentRuntimeInteractionRecord['status'],
  next: AgentRuntimeInteractionRecord['status']
): void {
  if (current === next) return;
  const allowed: Record<AgentRuntimeInteractionRecord['status'], AgentRuntimeInteractionRecord['status'][]> = {
    PENDING: ['RESPONDING', 'DECLINED', 'CANCELED', 'ABORTED_SERVER_LOST', 'STALE'],
    RESPONDING: ['PENDING', 'RESOLVED', 'DECLINED', 'CANCELED', 'ABORTED_SERVER_LOST', 'STALE'],
    RESOLVED: [], DECLINED: [], CANCELED: [], ABORTED_SERVER_LOST: [], STALE: []
  };
  if (!allowed[current].includes(next)) {
    throw new Error(`Invalid agent runtime interaction transition: ${current} -> ${next}`);
  }
}

function assertProtocolReferenceShape(reference: AgentProtocolMessageReference): void {
  requireSafeId(reference.serverInstanceId, 'protocol server id');
  requireTimestamp(reference.recordedAt);
  if (
    !Number.isSafeInteger(reference.sequence) || reference.sequence < 1 ||
    !Number.isSafeInteger(reference.byteOffset) || reference.byteOffset < 0 ||
    !Number.isSafeInteger(reference.byteLength) || reference.byteLength < 1 ||
    (reference.segment !== undefined &&
      (!Number.isSafeInteger(reference.segment) || reference.segment < 0)) ||
    !['INBOUND', 'OUTBOUND'].includes(reference.direction) ||
    !HASH.test(reference.sha256)
  ) throw new Error('Agent runtime protocol reference is invalid.');
}

function assertProtocolReference(
  state: AgentRuntimeStoreState,
  reference: AgentProtocolMessageReference,
  run: AgentRuntimeRunRecord | undefined,
  expectedServerId: string | undefined,
  label: string,
  session?: AgentRuntimeSessionRecord
): void {
  assertProtocolReferenceShape(reference);
  const server = state.servers.find(
    (candidate) => candidate.id === reference.serverInstanceId
  );
  const ownerSession = session ?? (run ? requireSession(state, run.sessionId) : undefined);
  if (
    !server ||
    (expectedServerId !== undefined && reference.serverInstanceId !== expectedServerId) ||
    (run?.serverInstanceId !== undefined &&
      reference.serverInstanceId !== run.serverInstanceId) ||
    (ownerSession && server.runtimeId !== ownerSession.runtimeId)
  ) throw new Error(`Agent runtime ${label} protocol ownership is invalid.`);
}

function assertOptionalProtocolReference(
  state: AgentRuntimeStoreState,
  reference: AgentProtocolMessageReference | undefined,
  run: AgentRuntimeRunRecord | undefined,
  label: string,
  expectedServerId?: string,
  session?: AgentRuntimeSessionRecord
): void {
  if (reference) {
    assertProtocolReference(state, reference, run, expectedServerId, label, session);
  }
}

function assertTokenUsage(value: import('../../shared/agent').AgentTokenUsageBreakdown): void {
  for (const count of Object.values(value)) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error('Agent runtime token usage is invalid.');
    }
  }
}

function assertAttachmentSelection(
  selection: readonly AgentRuntimeRunRecord['attachmentSelection'][number][]
): void {
  if (
    !Array.isArray(selection) ||
    selection.length > AGENT_RUNTIME_LIMITS.maxManagedAttachments
  ) {
    throw new Error('Agent runtime attachment selection is invalid.');
  }
  const ids = new Set<string>();
  const ordinals = new Set<number>();
  for (const attachment of selection) {
    if (
      !SAFE_ID.test(attachment.attachmentId) ||
      ids.has(attachment.attachmentId) ||
      !Number.isSafeInteger(attachment.ordinal) ||
      attachment.ordinal < 0 ||
      ordinals.has(attachment.ordinal) ||
      !['image', 'text', 'file'].includes(attachment.kind) ||
      !attachment.mediaType ||
      Buffer.byteLength(attachment.mediaType, 'utf8') > 512 ||
      !Number.isSafeInteger(attachment.byteCount) ||
      attachment.byteCount < 0 ||
      !HASH.test(attachment.sha256)
    ) {
      throw new Error('Agent runtime attachment selection is invalid.');
    }
    ids.add(attachment.attachmentId);
    ordinals.add(attachment.ordinal);
  }
}

function assertAttachmentSubmissions(
  submissions: readonly NonNullable<AgentRuntimeRunRecord['attachmentSubmissions']>[number][],
  selection: readonly AgentRuntimeRunRecord['attachmentSelection'][number][],
  providerTurnId: string | undefined
): void {
  if (submissions.length !== selection.length) {
    throw new Error('Agent runtime attachment submission evidence is incomplete.');
  }
  for (const [index, submission] of submissions.entries()) {
    const selected = selection[index];
    requireTimestamp(submission.verifiedAt);
    requireTimestamp(submission.submittedAt);
    if (
      !selected ||
      submission.attachmentId !== selected.attachmentId ||
      submission.ordinal !== selected.ordinal ||
      submission.kind !== selected.kind ||
      submission.mediaType !== selected.mediaType ||
      submission.byteCount !== selected.byteCount ||
      submission.sha256 !== selected.sha256 ||
      !ATTACHMENT_TRANSPORTS.has(submission.transport) ||
      !ATTACHMENT_CORRELATION_KINDS.has(submission.correlation.kind) ||
      !submission.correlation.id ||
      Buffer.byteLength(submission.correlation.id, 'utf8') >
        AGENT_RUNTIME_LIMITS.maxOwnerIdBytes ||
      (submission.correlation.kind === 'provider-turn' &&
        providerTurnId !== undefined &&
        submission.correlation.id !== providerTurnId)
    ) {
      throw new Error('Agent runtime attachment submission evidence is invalid.');
    }
  }
}

function replayImmutableRecord<T extends {
  owner: AgentOwnerScope;
  clientOperationId: string;
  requestFingerprint: string;
}>(
  records: readonly T[],
  owner: AgentOwnerScope,
  operationId: string,
  fingerprint: string,
  label: string
): T | undefined {
  requireOperationId(operationId);
  const record = records.find(
    (candidate) =>
      agentOwnerScopeKey(candidate.owner) === agentOwnerScopeKey(owner) &&
      candidate.clientOperationId === operationId
  );
  if (!record) return undefined;
  if (record.requestFingerprint !== fingerprint) {
    throw new Error(`Agent runtime ${label} operation conflicts with its durable request.`);
  }
  return record;
}

function immutableObservation<T extends object>(
  input: T,
  id: string,
  fingerprint: string,
  observedAt: string
): T & {
  id: string;
  requestFingerprint: string;
  recordRevision: number;
  observedAt: string;
} {
  requireSafeId(id, 'observation id');
  return {
    ...clone(input), id, requestFingerprint: fingerprint, recordRevision: 1, observedAt
  };
}

function appendTypedRecordEvent(
  draft: RuntimeDraft,
  createId: () => string,
  record: {
    id: string; owner: AgentOwnerScope; sessionId: string; runId?: string;
    clientOperationId: string; requestFingerprint: string; observedAt: string;
  },
  type: Extract<AgentRuntimeEventRecord['type'],
    'PLAN_RECORDED' | 'USAGE_RECORDED' | 'SETTINGS_RECORDED' | 'SUBAGENT_RECORDED'>
): void {
  appendEvent(draft, createId, record.observedAt, {
    type, owner: record.owner, sessionId: record.sessionId, runId: record.runId,
    operationId: record.clientOperationId,
    payload: { recordId: record.id, requestFingerprint: record.requestFingerprint }
  });
}

function purgeTypedRecords(
  draft: AgentRuntimeStoreState,
  sessionIds: ReadonlySet<string>,
  runIds: ReadonlySet<string>,
  ownsOwner: (owner: AgentOwnerScope | undefined) => boolean
): void {
  draft.items = draft.items.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) && !runIds.has(record.runId));
  draft.interactions = draft.interactions.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) && !runIds.has(record.runId));
  draft.planRevisions = draft.planRevisions.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) && !runIds.has(record.runId));
  draft.usageSnapshots = draft.usageSnapshots.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) &&
    !(record.runId && runIds.has(record.runId)));
  draft.settingsObservations = draft.settingsObservations.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) &&
    !(record.runId && runIds.has(record.runId)));
  draft.subagentObservations = draft.subagentObservations.filter((record) =>
    !ownsOwner(record.owner) && !sessionIds.has(record.sessionId) &&
    !sessionIds.has(record.parentSessionId) &&
    !(record.parentRunId && runIds.has(record.parentRunId)));
}

function assertAgentServer(server: AgentServerInstance): void {
  requireSafeId(server.id, 'server id');
  requireTimestamp(server.startedAt);
  for (const timestamp of [
    server.initializedAt,
    server.lastHealthAt,
    server.disconnectedAt,
    server.exitedAt
  ]) {
    if (timestamp !== undefined) requireTimestamp(timestamp);
  }
  if (
    !server.runtimeId ||
    !server.runtimeKind ||
    !server.transport ||
    !SERVER_STATUSES.has(server.status) ||
    !server.executable ||
    Buffer.byteLength(server.executable, 'utf8') >
      AGENT_RUNTIME_LIMITS.maxPrimaryCwdBytes ||
    !Array.isArray(server.argv) ||
    server.argv.length > 256 ||
    server.argv.some(
      (argument) =>
        typeof argument !== 'string' ||
        Buffer.byteLength(argument, 'utf8') >
          AGENT_RUNTIME_LIMITS.maxPrimaryCwdBytes
    ) ||
    !path.isAbsolute(server.protocolJournalPath) ||
    path.basename(server.protocolJournalPath) !== `${server.id}.ndjson` ||
    (server.pid !== undefined &&
      (!Number.isSafeInteger(server.pid) || server.pid < 1))
  ) {
    throw new Error('Agent runtime server metadata is invalid.');
  }
  if (server.runtimeResolution) assertTelemetryPayload(server.runtimeResolution);
}

function uniqueIds(records: readonly { id: string }[], label: string): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (!record.id || ids.has(record.id)) {
      throw new Error(`Agent runtime ${label} contain an invalid or duplicate id.`);
    }
    ids.add(record.id);
  }
  return ids;
}

function requireSession(state: AgentRuntimeStoreState, sessionId: string): AgentRuntimeSessionRecord {
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (!session) throw new Error(`Agent runtime session not found: ${sessionId}`);
  return session;
}

function requireOwnedSession(
  state: AgentRuntimeStoreState,
  owner: AgentOwnerScope,
  sessionId: string
): AgentRuntimeSessionRecord {
  const session = requireSession(state, sessionId);
  if (agentOwnerScopeKey(session.owner) !== agentOwnerScopeKey(owner)) {
    throw new Error('Agent runtime record does not match its session owner.');
  }
  return session;
}

function replaceSession(
  state: AgentRuntimeStoreState,
  session: AgentRuntimeSessionRecord
): void {
  const index = state.sessions.findIndex((candidate) => candidate.id === session.id);
  if (index < 0) throw new Error(`Agent runtime session not found: ${session.id}`);
  state.sessions[index] = session;
}

function assertExecutionContextMatchesEpoch(
  session: Pick<
    AgentRuntimeSessionRecord,
    | 'id'
    | 'owner'
    | 'runtimeId'
    | 'requestedSettings'
    | 'executionContext'
    | 'accessEpoch'
    | 'parentSessionId'
  >
): void {
  const inheritedModel =
    session.executionContext.attestation.status === 'INHERITED_UNATTESTED' &&
    session.parentSessionId ===
      session.executionContext.attestation.parentSessionId
      ? session.accessEpoch.model
      : undefined;
  const model = session.requestedSettings.model ?? inheritedModel;
  if (!model) throw new Error('Agent runtime session requires a resolved model.');
  const expected = createAgentSessionAccessEpoch({
    owner: session.owner,
    sessionId: session.id,
    epoch: session.accessEpoch.epoch,
    runtimeId: session.runtimeId,
    model,
    executionContext: session.executionContext,
    createdAt: session.accessEpoch.createdAt
  });
  if (expected.executionProfileHash !== session.accessEpoch.executionProfileHash) {
    throw new Error('Agent runtime execution context does not match its access epoch.');
  }
}

function requireRun(state: AgentRuntimeStoreState, runId: string): AgentRuntimeRunRecord {
  const run = state.runs.find((candidate) => candidate.id === runId);
  if (!run) throw new Error(`Agent runtime run not found: ${runId}`);
  return run;
}

function requireOwnedRun(
  state: AgentRuntimeStoreState,
  owner: AgentOwnerScope,
  runId: string,
  sessionId: string
): AgentRuntimeRunRecord {
  const run = requireRun(state, runId);
  if (
    run.sessionId !== sessionId ||
    agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(owner)
  ) {
    throw new Error('Agent runtime record does not match its run owner.');
  }
  return run;
}

function replaceRun(state: AgentRuntimeStoreState, run: AgentRuntimeRunRecord): void {
  const index = state.runs.findIndex((candidate) => candidate.id === run.id);
  if (index < 0) throw new Error(`Agent runtime run not found: ${run.id}`);
  state.runs[index] = run;
}

function requireItemByProviderId(
  state: AgentRuntimeStoreState,
  runId: string,
  providerItemId: string
): AgentRuntimeItemRecord {
  const item = state.items.find(
    (candidate) =>
      candidate.runId === runId && candidate.providerItemId === providerItemId
  );
  if (!item) throw new Error('Agent runtime item not found.');
  return item;
}

function requireInteraction(
  state: AgentRuntimeStoreState,
  interactionId: string
): AgentRuntimeInteractionRecord {
  const interaction = state.interactions.find(
    (candidate) => candidate.id === interactionId
  );
  if (!interaction) {
    throw new Error(`Agent runtime interaction not found: ${interactionId}`);
  }
  return interaction;
}

function requireArtifact(
  state: AgentRuntimeStoreState,
  artifactId: string
): AgentRuntimeArtifactRecord {
  const artifact = state.artifacts.find((candidate) => candidate.id === artifactId);
  if (!artifact) throw new Error(`Agent runtime artifact not found: ${artifactId}`);
  return artifact;
}

function assertArtifactBelongsToRun(
  artifact: {
    id: string;
    owner: AgentOwnerScope;
    runId: string;
    kind: AgentRuntimeArtifactKind;
  },
  run: AgentRuntimeRunRecord
): void {
  if (
    agentOwnerScopeKey(artifact.owner) !== agentOwnerScopeKey(run.owner) ||
    !artifactMatchesRunReference(artifact, run)
  ) {
    throw new Error('Agent runtime artifact ownership does not match its run reference.');
  }
}

function artifactMatchesRunReference(
  artifact: Pick<AgentRuntimeArtifactRecord, 'id' | 'kind'>,
  run: AgentRuntimeRunRecord
): boolean {
  switch (artifact.kind) {
    case 'PROMPT':
      return run.promptArtifactId === artifact.id;
    case 'OUTPUT':
      return run.outputArtifactId === artifact.id;
    case 'DIAGNOSTIC':
      return run.diagnosticArtifactId === artifact.id;
    case 'FINAL':
      return run.finalArtifactId === artifact.id;
  }
}

function requireQueueEntry(
  state: AgentRuntimeStoreState,
  entryId: string
): AgentSchedulerQueueEntry {
  const entry = state.queueEntries.find((candidate) => candidate.id === entryId);
  if (!entry) throw new Error(`Agent runtime queue entry not found: ${entryId}`);
  return entry;
}

function replayedOperation(
  reader: SqlReader,
  input: {
    owner: AgentOwnerScope | undefined;
    operationId: string;
    type: AgentRuntimeEventRecord['type'];
    requestFingerprint: string;
    sessionId?: string;
    runId?: string;
    queueEntryId?: string;
    artifactId?: string;
  }
): boolean {
  requireOperationId(input.operationId);
  const receipt = reader.get<RuntimeOperationReceiptRow>(
    `SELECT request_fingerprint, result_json, created_at
     FROM operation_receipts
     WHERE domain = ? AND owner_id = ? AND client_operation_id = ?`,
    [
      RUNTIME_RECEIPT_DOMAIN,
      runtimeReceiptOwnerId(input.owner, input.type),
      input.operationId
    ]
  );
  if (!receipt) return false;
  const result = parseRuntimeOperationReceiptResult(receipt.result_json);
  if (
    receipt.request_fingerprint === input.requestFingerprint &&
    result.type === input.type &&
    (input.sessionId === undefined || result.sessionId === input.sessionId) &&
    (input.runId === undefined || result.runId === input.runId) &&
    (input.queueEntryId === undefined || result.queueEntryId === input.queueEntryId) &&
    (input.artifactId === undefined || result.artifactId === input.artifactId)
  ) {
    return true;
  }
  throw new Error('Agent runtime operation conflicts with its durable request.');
}

function persistRuntimeOperationReceipts(
  transaction: AppDatabaseTransaction,
  events: readonly AgentRuntimeEventRecord[]
): void {
  for (const event of events) {
    const requestFingerprint = event.payload.requestFingerprint;
    if (typeof requestFingerprint !== 'string') continue;
    persistRuntimeOperationReceipt(transaction, {
      owner: event.owner,
      operationId: event.operationId,
      type: event.type,
      sessionId: event.sessionId,
      runId: event.runId,
      queueEntryId: event.queueEntryId,
      artifactId: event.artifactId,
      requestFingerprint,
      createdAt: event.occurredAt
    });
  }
}

function persistRuntimeOperationReceipt(
  transaction: AppDatabaseTransaction,
  input: RuntimeOperationReceiptInput
): void {
  if (!HASH.test(input.requestFingerprint)) {
    throw new Error('Agent runtime event request fingerprint is invalid.');
  }
  requireTimestamp(input.createdAt);
  if (replayedOperation(transaction, input)) return;

  const ownerId = runtimeReceiptOwnerId(input.owner, input.type);
  if (isGlobalRuntimeReceiptOwner(ownerId)) {
    pruneGlobalRuntimeOperationReceiptsForInsert(transaction, ownerId);
  }
  const result: RuntimeOperationReceiptResult = {
    type: input.type,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    ...(input.queueEntryId ? { queueEntryId: input.queueEntryId } : {}),
    ...(input.artifactId ? { artifactId: input.artifactId } : {})
  };
  transaction.run(
    `INSERT INTO operation_receipts (
       domain, client_operation_id, owner_id, request_fingerprint, result_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      RUNTIME_RECEIPT_DOMAIN,
      input.operationId,
      ownerId,
      input.requestFingerprint,
      JSON.stringify(result),
      input.createdAt
    ]
  );
}

function pruneGlobalRuntimeOperationReceiptsForInsert(
  transaction: AppDatabaseTransaction,
  ownerId: string
): void {
  const count = Number(
    transaction.get<{ count: number | bigint }>(
      `SELECT count(*) AS count FROM operation_receipts
       WHERE domain = ? AND owner_id = ?`,
      [RUNTIME_RECEIPT_DOMAIN, ownerId]
    )?.count ?? 0
  );
  const removeCount = count - AGENT_RUNTIME_LIMITS.maxGlobalOperationReceipts + 1;
  if (removeCount <= 0) return;
  transaction.run(
    `DELETE FROM operation_receipts
     WHERE domain = ? AND owner_id = ? AND client_operation_id IN (
       SELECT client_operation_id
       FROM operation_receipts
       WHERE domain = ? AND owner_id = ?
       ORDER BY created_at, client_operation_id
       LIMIT ?
     )`,
    [
      RUNTIME_RECEIPT_DOMAIN,
      ownerId,
      RUNTIME_RECEIPT_DOMAIN,
      ownerId,
      removeCount
    ]
  );
}

function deleteRuntimeOperationReceipts(
  transaction: AppDatabaseTransaction,
  ownerId: string
): void {
  transaction.run(
    'DELETE FROM operation_receipts WHERE domain = ? AND owner_id = ?',
    [RUNTIME_RECEIPT_DOMAIN, ownerId]
  );
}

function validateRuntimeOperationReceipts(reader: SqlReader): void {
  const rows = reader.all<RuntimeOperationReceiptRow>(
    `SELECT owner_id, client_operation_id, request_fingerprint, result_json, created_at
     FROM operation_receipts
     WHERE domain = ?`,
    [RUNTIME_RECEIPT_DOMAIN]
  );
  const globalCounts = new Map<string, number>();
  for (const row of rows) {
    if (!row.owner_id || !row.client_operation_id) {
      throw new Error('Agent runtime operation receipt identity is invalid.');
    }
    if (isGlobalRuntimeReceiptOwner(row.owner_id)) {
      globalCounts.set(row.owner_id, (globalCounts.get(row.owner_id) ?? 0) + 1);
    }
    requireOperationId(row.client_operation_id);
    if (!HASH.test(row.request_fingerprint)) {
      throw new Error('Agent runtime operation receipt fingerprint is invalid.');
    }
    requireTimestamp(row.created_at);
    parseRuntimeOperationReceiptResult(row.result_json);
  }
  if (
    [...globalCounts.values()].some(
      (count) => count > AGENT_RUNTIME_LIMITS.maxGlobalOperationReceipts
    )
  ) {
    throw new Error('Agent runtime global operation receipts exceed their safety limit.');
  }
}

function parseRuntimeOperationReceiptResult(
  payload: string
): RuntimeOperationReceiptResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    throw new Error('Agent runtime operation receipt result is invalid.', { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Agent runtime operation receipt result is invalid.');
  }
  const result = parsed as Partial<RuntimeOperationReceiptResult>;
  if (
    !result.type ||
    !RUNTIME_EVENT_TYPES.has(result.type) ||
    [result.sessionId, result.runId, result.queueEntryId, result.artifactId].some(
      (value) => value !== undefined && (typeof value !== 'string' || !value)
    )
  ) {
    throw new Error('Agent runtime operation receipt result is invalid.');
  }
  return result as RuntimeOperationReceiptResult;
}

function runtimeReceiptOwnerId(
  owner: AgentOwnerScope | undefined,
  type: AgentRuntimeEventRecord['type']
): string {
  if (owner) return agentOwnerScopeKey(owner);
  return type === 'TELEMETRY_RECORDED'
    ? GLOBAL_RUNTIME_TELEMETRY_RECEIPT_OWNER
    : GLOBAL_RUNTIME_SHUTDOWN_RECEIPT_OWNER;
}

function isGlobalRuntimeReceiptOwner(ownerId: string): boolean {
  return ownerId === GLOBAL_RUNTIME_SHUTDOWN_RECEIPT_OWNER ||
    ownerId === GLOBAL_RUNTIME_TELEMETRY_RECEIPT_OWNER;
}

function requireRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('Agent runtime record revision is invalid.');
  }
}

function requireOperationId(value: string): void {
  if (!value || Buffer.byteLength(value, 'utf8') > AGENT_RUNTIME_LIMITS.maxClientOperationIdBytes) {
    throw new Error('Agent runtime operation id is invalid.');
  }
}

function requireTimestamp(value: string): void {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new Error('Agent runtime timestamp is invalid.');
  }
}

function assertTelemetryPayload(payload: unknown): void {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(payload);
  } catch {
    throw new Error('Agent runtime telemetry payload must be JSON serializable.');
  }
  if (
    encoded === undefined ||
    Buffer.byteLength(encoded, 'utf8') > AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes
  ) {
    throw new Error('Agent runtime telemetry payload exceeds its safety limit.');
  }
}

function assertTelemetryReferences(
  state: AgentRuntimeStoreState,
  input: Pick<
    AgentRuntimeTelemetryRecord,
    'owner' | 'sessionId' | 'runId' | 'serverInstanceId' | 'providerIdentity'
  >
): void {
  if ((input.sessionId || input.runId) && !input.owner) {
    throw new Error('Scoped agent telemetry requires an owner.');
  }
  if (input.serverInstanceId) requireSafeId(input.serverInstanceId, 'telemetry server id');
  if (
    input.providerIdentity &&
    Buffer.byteLength(input.providerIdentity, 'utf8') > AGENT_RUNTIME_LIMITS.maxOwnerIdBytes
  ) {
    throw new Error('Agent runtime telemetry provider identity is invalid.');
  }
  const ownerKey = input.owner ? agentOwnerScopeKey(input.owner) : undefined;
  if (input.sessionId) {
    const session = state.sessions.find((candidate) => candidate.id === input.sessionId);
    if (!session || agentOwnerScopeKey(session.owner) !== ownerKey) {
      throw new Error('Agent runtime telemetry references an invalid session owner.');
    }
  }
  if (input.runId) {
    const run = state.runs.find((candidate) => candidate.id === input.runId);
    if (!run || agentOwnerScopeKey(run.owner) !== ownerKey) {
      throw new Error('Agent runtime telemetry references an invalid run owner.');
    }
    if (input.sessionId && run.sessionId !== input.sessionId) {
      throw new Error('Agent runtime telemetry run/session references do not match.');
    }
  }
}

function runtimeOwnerColumns(owner: AgentOwnerScope | undefined): RuntimeOwnerRecord {
  if (!owner) {
    return {
      owner_kind: null,
      task_id: null,
      generation_id: null,
      request_id: null
    };
  }
  return {
    owner_kind: owner.kind,
    task_id:
      owner.kind === 'TASK' || owner.kind === 'PREVIEW_RECIPE_GENERATION'
        ? owner.taskId
        : null,
    generation_id:
      owner.kind === 'PREVIEW_RECIPE_GENERATION' ? owner.generationId : null,
    request_id: owner.kind === 'PROMPT_REFINEMENT' ? owner.requestId : null
  };
}

function assertTelemetryReferencesInDatabase(
  transaction: AppDatabaseTransaction,
  input: Pick<
    AgentRuntimeTelemetryRecord,
    'owner' | 'sessionId' | 'runId' | 'serverInstanceId' | 'providerIdentity'
  >,
  owner: RuntimeOwnerRecord
): void {
  if ((input.sessionId || input.runId) && !input.owner) {
    throw new Error('Scoped agent telemetry requires an owner.');
  }
  if (input.serverInstanceId) {
    requireSafeId(input.serverInstanceId, 'telemetry server id');
    if (
      !transaction.get('SELECT 1 AS present FROM runtime_servers WHERE id = ?', [
        input.serverInstanceId
      ])
    ) {
      throw new Error('Agent runtime telemetry references an invalid server.');
    }
  }
  if (
    input.providerIdentity &&
    Buffer.byteLength(input.providerIdentity, 'utf8') > AGENT_RUNTIME_LIMITS.maxOwnerIdBytes
  ) {
    throw new Error('Agent runtime telemetry provider identity is invalid.');
  }
  if (input.sessionId) {
    const session = transaction.get<RuntimeOwnerRecord>(
      `SELECT owner_kind, task_id, generation_id, request_id
       FROM runtime_sessions WHERE id = ?`,
      [input.sessionId]
    );
    if (!session || !sameRuntimeOwnerColumns(session, owner)) {
      throw new Error('Agent runtime telemetry references an invalid session owner.');
    }
  }
  if (input.runId) {
    const run = transaction.get<RuntimeOwnerRecord & { session_id: string }>(
      `SELECT owner_kind, task_id, generation_id, request_id, session_id
       FROM runtime_runs WHERE id = ?`,
      [input.runId]
    );
    if (!run || !sameRuntimeOwnerColumns(run, owner)) {
      throw new Error('Agent runtime telemetry references an invalid run owner.');
    }
    if (input.sessionId && run.session_id !== input.sessionId) {
      throw new Error('Agent runtime telemetry run/session references do not match.');
    }
  }
}

function sameRuntimeOwnerColumns(
  left: RuntimeOwnerRecord,
  right: RuntimeOwnerRecord
): boolean {
  return (
    left.owner_kind === right.owner_kind &&
    left.task_id === right.task_id &&
    left.generation_id === right.generation_id &&
    left.request_id === right.request_id
  );
}

function parseStoredTelemetry(payloadJson: string): AgentRuntimeTelemetryRecord {
  let value: unknown;
  try {
    value = JSON.parse(payloadJson);
  } catch (error) {
    throw new Error('Runtime telemetry contains invalid JSON.', { cause: error });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Runtime telemetry contains an invalid logical record.');
  }
  return value as AgentRuntimeTelemetryRecord;
}

function assertRuntimeRunLifecycle(run: AgentRuntimeRunRecord): void {
  if (!(run.status in RUN_STATUS_TRANSITIONS) || !(run.delivery in DELIVERY_TRANSITIONS)) {
    throw new Error('Agent runtime run status or delivery metadata is invalid.');
  }
  for (const timestamp of [run.startedAt, run.lastEventAt, run.endedAt]) {
    if (timestamp !== undefined) requireTimestamp(timestamp);
  }
  const terminal = isTerminalRuntimeStatus(run.status);
  if (Boolean(run.endedAt) !== terminal) {
    throw new Error('Agent runtime run terminal timestamp does not match its status.');
  }
  if (
    run.status === 'QUEUED' &&
    (run.delivery !== 'NOT_SENT' || run.startedAt !== undefined)
  ) {
    throw new Error('Queued agent runtime work must remain provably unsubmitted.');
  }
  if (run.status === 'STARTING' && run.delivery !== 'SENDING') {
    throw new Error('Starting agent runtime work requires durable send intent.');
  }
  if (
    ['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING'].includes(
      run.status
    ) &&
    run.delivery !== 'ACKNOWLEDGED'
  ) {
    throw new Error('Active agent runtime work requires acknowledged delivery.');
  }
  if (run.status === 'COMPLETED' && run.delivery !== 'TERMINAL') {
    throw new Error('Completed agent runtime work requires terminal provider evidence.');
  }
  if (
    terminal &&
    run.delivery !== 'TERMINAL' &&
    run.delivery !== 'NOT_DELIVERED'
  ) {
    throw new Error('Terminal agent runtime work has unresolved delivery metadata.');
  }
  if (run.delivery === 'NOT_DELIVERED' && run.providerTurnId) {
    throw new Error('A not-delivered agent runtime run cannot have a provider turn id.');
  }
  if (
    run.status === 'RECOVERY_REQUIRED' &&
    (run.recoveryState === 'NONE' ||
      !['AMBIGUOUS', 'NOT_DELIVERED', 'ACKNOWLEDGED', 'TERMINAL'].includes(
        run.delivery
      ))
  ) {
    throw new Error('Recovery-required agent runtime work lacks recovery metadata.');
  }
  if (run.status === 'INTERRUPTING' && !run.stopRequestedAt) {
    throw new Error('Interrupting agent runtime work requires durable stop intent.');
  }
  if (run.repositoryIntegrity) {
    if (
      run.repositoryIntegrity.beforeFingerprint !== undefined &&
      !HASH.test(run.repositoryIntegrity.beforeFingerprint)
    ) {
      throw new Error('Read-only repository evidence requires a valid before fingerprint.');
    }
    if (
      run.repositoryIntegrity.afterFingerprint !== undefined &&
      !HASH.test(run.repositoryIntegrity.afterFingerprint)
    ) {
      throw new Error('Read-only repository evidence requires a valid after fingerprint.');
    }
    if (run.repositoryIntegrity.checkedAt !== undefined) {
      requireTimestamp(run.repositoryIntegrity.checkedAt);
    }
  }
}

function isTerminalRuntimeStatus(status: AgentRuntimeRunRecord['status']): boolean {
  return ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(status);
}

function requestFingerprint(value: unknown): string {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** The task's record of a request its person can answer, which its card and the Inbox read. */
function interactionRequestedEvent(
  interaction: AgentRuntimeInteractionRecord,
  run: AgentRuntimeRunRecord & { owner: Extract<AgentOwnerScope, { kind: 'TASK' }> }
): DomainEvent {
  if (run.scope.kind !== 'TASK') {
    throw new Error('Task interaction has a non-Task run scope.');
  }
  return createDomainEvent({
    type: 'AGENT_INTERACTION_REQUESTED',
    taskId: run.owner.taskId,
    iterationId: run.scope.iterationId,
    runId: run.id,
    worktreeId: run.scope.worktreeId,
    agentSessionId: run.sessionId,
    serverInstanceId: interaction.serverInstanceId,
    interactionRequestId: interaction.id,
    source: 'provider',
    payload: { type: interaction.type, status: 'PENDING' }
  });
}

function domainEventFingerprint(event: DomainEvent): string {
  return requestFingerprint({
    type: event.type,
    taskId: event.taskId,
    iterationId: event.iterationId,
    runId: event.runId,
    agentSessionId: event.agentSessionId,
    serverInstanceId: event.serverInstanceId,
    agentItemId: event.agentItemId,
    interactionRequestId: event.interactionRequestId,
    worktreeId: event.worktreeId,
    previewGenerationId: event.previewGenerationId,
    source: event.source,
    payload: event.payload
  });
}

function requireSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) throw new Error(`Agent runtime ${label} is invalid.`);
}

function artifactStorageKey(artifactId: string, revision: number): string {
  requireSafeId(artifactId, 'artifact id');
  requireRevision(revision);
  return `runtime/artifacts/${artifactId}-r${revision}.txt`;
}

function managedReference(artifact: AgentRuntimeArtifactRecord): ManagedFileReference {
  return {
    storageKey: artifact.storageKey,
    byteCount: artifact.byteCount,
    sha256: artifact.contentSha256
  };
}

function encodeArtifactContent(content: string): { bytes: Buffer; sha256: string } {
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.byteLength > AGENT_RUNTIME_LIMITS.maxArtifactBytes) {
    throw new Error('Agent runtime artifact exceeds its safety limit.');
  }
  return {
    bytes,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort(compareCodeUnits)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
