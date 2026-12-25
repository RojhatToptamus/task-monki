import { HostError } from '../../shared/host/errors';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { readTaskUserContext } from '../prompt/TaskUserContext';
import type {
  AgentExecutionSettings,
  AgentInstructionProfile,
  AgentRuntimeCatalog,
  AgentRuntimeId,
  AgentRuntimeState,
  AgentReviewTarget,
  AgentRunMode,
  AgentSessionRecord,
  DomainEvent,
  InteractionRequestRecord,
  RespondToInteractionRequest,
  ReviewWalkthroughState,
  RunRecord,
  Task,
  TaskIteration,
  WorktreeRecord
} from '../../shared/contracts';
import { reviewGateStatusFromResult } from '../../shared/contracts';
import type {
  AgentAttachmentSelection,
  TaskAttachmentRecord
} from '../../shared/attachments';
import type { AgentExecutionContext } from '../../shared/agentRuntime';
import type { AppEventBus } from '../runner/AppEventBus';
import { createDomainEvent } from '../storage/domainEvent';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import {
  buildAgentReviewPrompt,
  type PreviousReviewContext
} from '../../shared/promptTemplates';
import {
  AgentMutationAmbiguousError,
  AgentProviderSessionMissingError,
  AgentRuntimeDeliveryError,
  type AgentRuntimeAdapter
} from './AgentRuntimeAdapter';
import { redactCredentialText } from './AgentCredentialRedaction';
import { AgentRuntimeRegistry } from './AgentRuntimeRegistry';
import {
  createRuntimeReadiness,
  errorDiagnostic
} from './AgentRuntimeReadiness';
import { AgentInteractionService } from './AgentInteractionService';
import {
  assertAgentTurnAttachmentSelection,
  toAgentAttachmentSelection,
  toAgentAttachmentSelectionFromRecords,
  toAgentTurnAttachments,
  type AgentTurnAttachment
} from './AgentAttachmentDelivery';
import {
  assertBrowserDevRuntimeIsolation,
  assertBrowserDevSettingsSafe,
  BROWSER_DEV_BOUNDARY_MESSAGE,
  BROWSER_DEV_PREVIEW_AGENT_MESSAGE,
  browserDevCapabilities,
  browserDevSettingsViolations
} from './BrowserDevAgentBoundary';
import { agentServersOwnedByPreviousApplication } from './AgentRuntimeRecovery';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import type {
  AgentRuntimeStore,
  TaskAgentRuntimeAccess
} from './AgentRuntimeStore';
import type {
  AgentRuntimeCoordinator,
  AgentRuntimeTurnEvent,
  BuildAgentRuntimeExecutionContextInput,
  PrepareAgentRuntimeTurnInput,
  PreparedAgentRuntimeTurn
} from './AgentRuntimeCoordinator';
import {
  assertReadOnlyExecutionContext,
  createAgentSessionAccessEpoch
} from './AgentRuntimeOwnership';
import { inspectGitWorkingTreeFingerprint } from '../git/GitSnapshotService';
import { parseAgentReviewOutput, type AgentReviewOutput } from '../review/AgentReviewContract';
import { clientToolSetForMode } from './clientTools/ClientToolSets';
import { connectionRefusalMarker, connectionRefusalOf, ConnectionRefusedError, type AgentConnectionRefusalReason } from './AgentConnectionRefusal';
import { storedConnectionId, systemConnectionId, type ConnectionBilling } from '../../shared/connections';

/** Agent turns a host runs at once, across its tasks. One that waits for the person does not count (`holdsTurn`). */
export const MAX_CONCURRENT_TURNS = 6;
/** The single item that carries a side question's answer. */
const SIDE_ANSWER_ITEM_ID = 'task-monki:side-answer';
const SIDE_ANSWER_FLUSH_MS = 300;
// Keeps the item inside the runtime store's telemetry payload limit; the final
// artifact keeps the complete answer.
const SIDE_ANSWER_ITEM_MAX_CHARS = 60_000;
const SIDE_ANSWER_ITEM_MAX_BYTES = 200 * 1024;
const ACTIVE_RUN_STATUSES: RunRecord['status'][] = [
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING'
];
const RECOVERABLE_RUN_STATUSES: RunRecord['status'][] = [
  ...ACTIVE_RUN_STATUSES,
  'RECOVERY_REQUIRED'
];

function isTerminalRuntimeRun(
  status: import('../../shared/agent').AgentRunStatus
): boolean {
  return ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(status);
}

function isReadOnlyRuntimePurpose(
  purpose: import('../../shared/agentRuntime').AgentRuntimePurpose
): boolean {
  return (
    isTaskReadOnlyTurnPurpose(purpose) ||
    purpose === 'TASK_PREVIEW' ||
    purpose === 'PROMPT_REFINEMENT' ||
    purpose === 'PREVIEW_RECIPE_GENERATION' ||
    purpose.startsWith('DISCOURSE_')
  );
}

/**
 * Turns no task or conversation holds, which no screen offers to recover: a prompt refinement and a
 * Preview recipe generation. Nothing waits for one an earlier process left unfinished.
 */
function isTransientRuntimeOwner(owner: import('../../shared/agentRuntime').AgentOwnerScope): boolean {
  return owner.kind === 'PROMPT_REFINEMENT' || owner.kind === 'PREVIEW_RECIPE_GENERATION';
}

/**
 * Turns that end with the process that ran them, whatever their provider says after a restart: the
 * transient ones, and a conversation's agent turn, which is read-only, so nothing of the repository
 * depends on its outcome. Its lease would otherwise hold the Discourse scheduler shut until someone
 * settled a turn that no provider process can still run.
 */
function endsWithItsProcess(owner: import('../../shared/agentRuntime').AgentOwnerScope): boolean {
  return isTransientRuntimeOwner(owner) || owner.kind === 'DISCOURSE';
}

/**
 * Whether a run's provider process has ended: the server it ran on is recorded as ended. A run on
 * no recorded server never reached a provider.
 */
function serverEnded(server: { status: string } | undefined): boolean {
  return !server || ['EXITED', 'FAILED', 'LOST'].includes(server.status);
}

/** Why startup ended a transient turn an earlier process left unfinished. */
export const ABANDONED_TRANSIENT_TURN_REASON = 'Task Monki closed before the agent finished.';

/** A review and a question in Ask share the Task read-only turn projection on the shared runtime-turn lane. */
function isTaskReadOnlyTurnPurpose(
  purpose: import('../../shared/agentRuntime').AgentRuntimePurpose
): boolean {
  return (
    purpose === 'TASK_REVIEW' ||
    purpose === 'TASK_SIDE_QUESTION'
  );
}

/**
 * The latest outcome the Task store recorded for each run, from the events the
 * shared read-only lane publishes: a terminal event, or AGENT_RUNTIME_LOST when the
 * run requires recovery. A later loss reopens a terminal run for a new outcome.
 */
function recordedTaskRunOutcomes(
  events: readonly DomainEvent[]
): Map<string, 'TERMINAL' | 'RECOVERY_REQUIRED'> {
  const outcomes = new Map<string, 'TERMINAL' | 'RECOVERY_REQUIRED'>();
  for (const event of events) {
    if (!event.runId) continue;
    if (
      event.type === 'AGENT_RUN_COMPLETED' ||
      event.type === 'AGENT_RUN_FAILED' ||
      event.type === 'AGENT_RUN_INTERRUPTED'
    ) {
      outcomes.set(event.runId, 'TERMINAL');
    } else if (event.type === 'AGENT_RUNTIME_LOST') {
      outcomes.set(event.runId, 'RECOVERY_REQUIRED');
    }
  }
  return outcomes;
}

/** Read roots whose working tree a read-only turn must leave unchanged. */
function repositoryReadRoots(
  context: import('../../shared/agentRuntime').AgentExecutionContext
): import('../../shared/agentRuntime').AgentAttestedReadRoot[] {
  return context.readRoots.filter((root) =>
    root.kind === 'WORKTREE' || root.kind === 'WORKTREE_SNAPSHOT' || root.kind === 'REPOSITORY');
}

async function inspectReadOnlyRepositoryState(
  context: import('../../shared/agentRuntime').AgentExecutionContext
): Promise<string | undefined> {
  const roots = repositoryReadRoots(context)
    .map((root) => root.canonicalPath)
    .sort();
  if (roots.length === 0) return undefined;
  const fingerprints = await Promise.all(
    roots.map(async (root) => ({
      root,
      fingerprint: await inspectGitWorkingTreeFingerprint(root)
    }))
  );
  const hash = createHash('sha256');
  for (const entry of fingerprints) {
    hash.update(entry.root);
    hash.update('\0');
    hash.update(entry.fingerprint);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function verifyRuntimeTurnAttachments(
  selection: readonly AgentAttachmentSelection[],
  attachments: readonly AgentTurnAttachment[]
): AgentTurnAttachment[] {
  assertAgentTurnAttachmentSelection(selection, attachments);
  return [...attachments];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clientToolGrantsForMode(mode: AgentRunMode): string[] | undefined {
  const set = clientToolSetForMode(mode);
  return set ? [...set.tools] : undefined;
}

function taskExecutionContext(input: {
  sessionId: string;
  operationId: string;
  worktree: WorktreeRecord;
  settings: AgentExecutionSettings;
  allowDynamicTools: boolean;
  readOnly?: boolean;
}): AgentExecutionContext {
  const managedAttachments: AgentExecutionContext['managedAttachments'] = [];
  const permissionProfileHash = createHash('sha256')
    .update(
      JSON.stringify({
        sessionId: input.sessionId,
        runtimeId: input.settings.runtimeId,
        primaryCwd: input.worktree.worktreePath,
        settings: input.settings,
        managedAttachments,
        allowDynamicTools: input.allowDynamicTools
      })
    )
    .digest('hex');
  return {
    attestation: { status: 'ATTESTED' },
    primaryCwd: input.worktree.worktreePath,
    repositoryAccess: input.readOnly ? 'READ_ONLY' : 'WRITE',
    readRoots: [
      {
        canonicalPath: input.worktree.worktreePath,
        kind: 'WORKTREE',
        entityId: input.worktree.id
      }
    ],
    managedAttachments,
    permissionProfileHash,
    modelSettings: { ...input.settings },
    externalTools: {
      network: input.settings.networkAccess === true,
      webSearch: 'disabled',
      mcpServers: false,
      apps: false,
      dynamicTools: input.allowDynamicTools
    },
    clientOperationId: input.operationId
  };
}

/** The host runs as many turns as it takes (`MAX_CONCURRENT_TURNS`); another waits for one to end. */
export class TurnCapacityError extends Error {
  override readonly name = 'TurnCapacityError';
}

/** The statuses that wait for the person's answer. */
const AWAITING_PERSON_STATUSES: readonly RunRecord['status'][] = ['AWAITING_APPROVAL', 'AWAITING_USER_INPUT'];

/**
 * Whether a run in `status` holds one of the host's turns (`MAX_CONCURRENT_TURNS`): one waiting for
 * the person or for recovery holds none. Only a start is refused: a turn goes on when it is
 * answered, whatever else runs by then, so for a while more turns than that can work.
 */
export function holdsTurn(status: RunRecord['status']): boolean {
  return ACTIVE_RUN_STATUSES.includes(status) && !AWAITING_PERSON_STATUSES.includes(status);
}

export interface StartOrchestratedTurn {
  runId?: string;
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
  mode: AgentRunMode;
  prompt: string;
  instructionProfile?: AgentInstructionProfile;
  settings: AgentExecutionSettings;
  /** PRIMARY carries the task's work on the task runtime; PREVIEW is a detached conversation on the chosen runtime and model. */
  role?: 'PRIMARY' | 'PREVIEW';
  generationKey?: string;
  beforeGitSnapshotId?: string;
  /** An existing session to continue. A PREVIEW turn names its session: this one or `createSessionId`. */
  sessionId?: string;
  /** The id of the session this turn creates, so the caller's receipts can name it before the provider confirms it. */
  createSessionId?: string;
  retryOfRunId?: string;
  continuedFromRunId?: string;
  /** The turn starts a new provider session though the task has one open, whose connection or account it leaves. The old session stays. */
  freshSession?: boolean;
}

/**
 * Which connection a turn runs on, as the host's connections admit it: a missing, expired or
 * refused connection refuses the turn in fixed words, and nothing falls back to another.
 */
export interface TurnConnectionGate {
  /**
   * The connection a turn runs on, as a session stores it (none for the person's own login): the
   * one it names, `system:<runtime>` being the own login, else its provider's active source.
   */
  resolveConnectionId?(runtimeId: string, named: string | undefined): Promise<string | undefined>;
  /**
   * `release` ends the admission once the turn's run is recorded, or the turn did not start: a
   * Disconnect waits for it, so it stops every turn on its connection.
   */
  admitTurn(input: { runtimeId: string; connectionId?: string; taskId?: string }): Promise<{
    connectionId?: string;
    accountHash?: string;
    billing: ConnectionBilling;
    release?(): void;
  }>;
  /** Whether a turn on `connectionId` leaves its session's connection or account. */
  movesSession(session: { runtimeId: string; connectionId?: string; accountHash?: string }, connectionId: string | undefined): Promise<boolean>;
  /** A provider refused the turn for its connection; the connection's new state and the turn's words. */
  turnRefused(input: { runtimeId: string; connectionId?: string; reason: AgentConnectionRefusalReason; taskId?: string }): Promise<ConnectionRefusedError>;
}

/** Every turn runs on its runtime's system connection where a host keeps no connections. */
const SYSTEM_CONNECTIONS: TurnConnectionGate = {
  admitTurn: async ({ runtimeId, connectionId }) => {
    if (connectionId && connectionId !== systemConnectionId(runtimeId)) {
      throw new ConnectionRefusedError('Connect an AI account to start.', connectionId);
    }
    return { billing: { connectionId: systemConnectionId(runtimeId), kind: 'system' }, release: () => undefined };
  },
  movesSession: async (session, connectionId) => (session.connectionId ?? undefined) !== (connectionId ?? undefined),
  turnRefused: async ({ runtimeId, connectionId }) =>
    new ConnectionRefusedError('Sign in again, then retry.', connectionId ?? systemConnectionId(runtimeId))
};

/** A turn's settings naming its connection as a session stores it: none for the system connection. */
function withConnection(settings: AgentExecutionSettings, connectionId: string | undefined): AgentExecutionSettings {
  const { connectionId: _named, ...rest } = settings;
  return connectionId ? { ...rest, connectionId } : rest;
}

function assertSessionPostcondition(
  actual: AgentSessionRecord,
  expected: AgentSessionRecord,
  subject: string
): void {
  if (
    actual.id !== expected.id ||
    actual.taskId !== expected.taskId ||
    actual.iterationId !== expected.iterationId ||
    actual.worktreeId !== expected.worktreeId ||
    actual.worktreePath !== expected.worktreePath ||
    actual.runtimeId !== expected.runtimeId ||
    actual.role !== expected.role
  ) {
    throw new Error(
      `${subject} returned by the runtime does not match its Task Monki ownership record.`
    );
  }
  if (!actual.providerSessionId) {
    throw new Error(`${subject} did not return a provider session id.`);
  }
}

export interface StartOrchestratedReview {
  /** Reserved by a caller that keeps the reviewed code under the run before it starts. */
  runId?: string;
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
  sourceRun?: RunRecord;
  target: AgentReviewTarget;
  settings: AgentExecutionSettings;
  generationKey?: string;
  beforeGitSnapshotId?: string;
  /** The earlier review's findings and decisions, so the new review does not re-raise settled ones without reason. */
  previousReview?: PreviousReviewContext;
  /**
   * The code the review reads, kept under `runId`: its tree, recorded with the
   * run's start, and the change it holds, listed in the prompt for the walkthrough.
   */
  reviewedCode?: { tree: string; changeIndex?: string };
}

export interface StartOrchestratedSideQuestion {
  /** Reserved by the caller's message receipt before admission, with the fresh session it creates. */
  runId: string;
  sessionId: string;
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
  /** The task's runtime, model and settings; the turn runs read-only with approval policy never. */
  settings: AgentExecutionSettings;
  prompt: string;
  /** A read-only snapshot of the worktree to read instead of the live checkout. */
  snapshotPath?: string;
}

export class AgentOrchestrator implements AgentRuntimeCoordinator {
  private startQueue: Promise<void> = Promise.resolve();
  private persistedServerOwnershipReconciled = false;
  private readonly interactions: AgentInteractionService;
  private readonly runtimes: AgentRuntimeRegistry;
  private readonly taskRuntime: TaskAgentRuntimeAccess;
  private readonly runtimeTurnListeners = new Set<
    (event: AgentRuntimeTurnEvent) => void
  >();
  private readonly disposeRuntimeTurnListeners: Array<() => void> = [];
  /** Turns a provider refused for their connection after they started, while their refusal is recorded. */
  private readonly refusingRuns = new Set<string>();
  private refusalWork: Promise<void> = Promise.resolve();
  private runtimeTurnEventQueue: Promise<void> = Promise.resolve();
  /** Side questions this process started and has not settled; only their answers stream into items. */
  private readonly sideAnswerRuns = new Set<string>();
  /** Why a read-only turn under way was stopped, when its stop said (`interruptRun`); gone once it ends. */
  private readonly readOnlyStopReasons = new Map<string, string>();
  private readonly sideAnswerStreams = new Map<
    string,
    { text: string; flushedText: string; timer?: NodeJS.Timeout }
  >();

  constructor(
    private readonly store: SqliteTaskStore,
    private readonly runtimeStore: AgentRuntimeStore,
    private readonly events: AppEventBus,
    runtimes: AgentRuntimeRegistry | AgentRuntimeAdapter,
    private readonly options: {
      allowNetworkAccess?: boolean;
      providerStartupDisabledReason?: string;
      allowCandidateDesignModels?: boolean;
      /** Whether a path is one of this profile's read-only snapshots; side questions read only those. */
      ownsReadOnlySnapshot?: (candidate: string) => boolean;
      /**
       * Checks the walkthrough a completed review wrote against the code it read
       * and the findings it wrote with it, and keeps what holds, idempotently by
       * run; resolves to what the review gate records with the outcome.
       */
      reviewWalkthrough?: (run: RunRecord, review: AgentReviewOutput) => Promise<ReviewWalkthroughState>;
      /** Which connection each turn runs on; absent, every turn runs on its system connection. */
      connections?: TurnConnectionGate;
    } = {}
  ) {
    this.runtimes =
      runtimes instanceof AgentRuntimeRegistry
        ? runtimes
        : new AgentRuntimeRegistry([runtimes], runtimes.descriptor.id);
    this.taskRuntime = runtimeStore.taskAgentRuntimeAccess(
      store.createAgentRuntimeEventSink()
    );
    this.interactions = new AgentInteractionService(this.taskRuntime, events, (runtimeId) =>
      this.runtimes.require(runtimeId)
    );
    for (const adapter of this.runtimes.list()) {
      if (!adapter.onRuntimeTurnEvent) continue;
      this.disposeRuntimeTurnListeners.push(
        adapter.onRuntimeTurnEvent((event) => {
          this.enqueueRuntimeTurnEvent(event);
        })
      );
    }
    // A task turn its provider refused for its connection after it started says so on its end.
    this.disposeRuntimeTurnListeners.push(events.on((event) => {
      const reason = event.type === 'run.terminal' && event.runId ? connectionRefusalMarker(event.payload) : undefined;
      if (!reason || !event.runId) return;
      const runId = event.runId;
      this.refusalWork = this.refusalWork
        .then(() => this.endRefusedTurn(runId, reason))
        .then(() => undefined, () => undefined);
    }));
  }

  /**
   * Records a refusal that came after the turn started, as a start-time one is: the
   * connection turns `expired`, or `error` for a refused key, the task's queue is held, and the
   * failed run ends in the connection's fixed words, its provider's own kept in its event. Nothing
   * is retried on another connection. Undefined when the run is not a failed one, or is being recorded.
   */
  private async endRefusedTurn(runId: string, reason: AgentConnectionRefusalReason): Promise<string | undefined> {
    if (this.refusingRuns.has(runId)) return undefined;
    this.refusingRuns.add(runId);
    try {
      const run = await this.runtimeStore.getRun(runId);
      if (!run || run.status !== 'FAILED') return undefined;
      const session = await this.runtimeStore.getSession(run.sessionId);
      if (!session) return undefined;
      const refused = await this.connections.turnRefused({
        runtimeId: session.runtimeId,
        ...(session.connectionId ? { connectionId: session.connectionId } : {}),
        reason,
        ...(run.owner.kind === 'TASK' ? { taskId: run.owner.taskId } : {})
      });
      const latest = await this.runtimeStore.getRun(runId);
      if (latest?.status === 'FAILED' && latest.terminalReason !== refused.message) {
        await this.runtimeStore.updateRun(latest.id, latest.recordRevision, { terminalReason: refused.message }, `connection-refused:${latest.id}`)
          .catch(() => undefined);
        if (latest.owner.kind === 'TASK') {
          this.events.emit({ type: 'run.state.updated', taskId: latest.owner.taskId, runId: latest.id, payload: { status: latest.status }, at: new Date().toISOString() });
        }
      }
      return refused.message;
    } finally {
      this.refusingRuns.delete(runId);
    }
  }

  private get connections(): TurnConnectionGate {
    return this.options.connections ?? SYSTEM_CONNECTIONS;
  }

  /** A turn's connection, resolved once: the one it names, else its provider's active source. */
  private async resolveConnection(runtimeId: string, named: string | undefined): Promise<string | undefined> {
    const gate = this.connections;
    return gate.resolveConnectionId ? gate.resolveConnectionId(runtimeId, named) : storedConnectionId(runtimeId, named);
  }

  connectionMovesSession(session: { runtimeId: string; connectionId?: string; accountHash?: string }, connectionId: string | undefined): Promise<boolean> {
    return this.connections.movesSession(session, connectionId);
  }

  hasRuntime(runtimeId: string): boolean {
    if (!this.runtimes.has(runtimeId)) return false;
    const adapter = this.runtimes.require(runtimeId);
    return Boolean(
      adapter.buildExecutionContext &&
      adapter.startRuntimeTurn &&
      adapter.onRuntimeTurnEvent
    );
  }

  buildExecutionContext(
    runtimeId: string,
    input: BuildAgentRuntimeExecutionContextInput
  ) {
    const adapter = this.runtimes.require(runtimeId);
    if (!adapter.buildExecutionContext) {
      throw new Error(
        `${adapter.descriptor.displayName} is not configured for this workflow.`
      );
    }
    return adapter.buildExecutionContext(input);
  }

  /**
   * The execution context every read-only lane (agent review and Ask) runs in: the task checkout, or a
   * read-only snapshot of it, as the only read root. Runtimes receive the checkout with its parent folders
   * resolved; the session's Task context keeps the worktree path the task records, which the store requires.
   */
  private async buildReadOnlyCheckoutContext(
    runtimeId: string,
    input: Omit<BuildAgentRuntimeExecutionContextInput, 'primaryCwd' | 'readRoots'> & {
      checkout: { path: string; kind: 'WORKTREE' | 'WORKTREE_SNAPSHOT'; worktreeId: string };
    }
  ) {
    const { checkout, ...context } = input;
    const checkoutPath = await canonicalCheckoutPath(checkout.path);
    return this.buildExecutionContext(runtimeId, {
      ...context,
      primaryCwd: checkoutPath,
      readRoots: [{ canonicalPath: checkoutPath, kind: checkout.kind, entityId: checkout.worktreeId }]
    });
  }

  async prepareTurn(input: PrepareAgentRuntimeTurnInput): Promise<PreparedAgentRuntimeTurn> {
    if (!this.hasRuntime(input.runtimeId)) {
      throw new Error(`Runtime ${input.runtimeId} is not configured for this workflow.`);
    }
    if (input.executionContext.modelSettings.runtimeId !== input.runtimeId) {
      throw new Error('Runtime turn settings do not match the selected runtime.');
    }
    // The turn runs on the connection its settings name, as its caller chose it.
    const named = input.executionContext.modelSettings.connectionId;
    const admitted = await this.connections.admitTurn({
      runtimeId: input.runtimeId,
      ...(named ? { connectionId: named } : {}),
      ...(input.owner.kind === 'TASK' ? { taskId: input.owner.taskId } : {})
    });
    try {
      if ((admitted.connectionId ?? undefined) !== (named ?? undefined)) {
        throw new Error('A turn names its connection as its session stores it.');
      }
      return await this.prepareAdmittedTurn(input, admitted);
    } finally {
      // Recorded, or refused: a Disconnect now finds the run, or nothing.
      admitted.release?.();
    }
  }

  private async prepareAdmittedTurn(
    input: PrepareAgentRuntimeTurnInput,
    admitted: Awaited<ReturnType<TurnConnectionGate['admitTurn']>>
  ): Promise<PreparedAgentRuntimeTurn> {
    const promptArtifactId = `prompt-${input.runId}`;
    const outputArtifactId = `output-${input.runId}`;
    const diagnosticArtifactId = `diagnostic-${input.runId}`;
    const existingSession = await this.runtimeStore.getSession(input.sessionId);
    const accessEpoch = createAgentSessionAccessEpoch({
      owner: input.owner,
      sessionId: input.sessionId,
      epoch: existingSession?.accessEpoch.epoch ?? 1,
      runtimeId: input.runtimeId,
      model: input.model,
      executionContext: input.executionContext,
      createdAt: input.createdAt
    });
    if (existingSession &&
      accessEpoch.executionProfileHash !== existingSession.accessEpoch.executionProfileHash) {
      throw new Error('A continued turn must keep its session owner, settings, and access boundary.');
    }
    if (existingSession && (existingSession.connectionId ?? undefined) !== (admitted.connectionId ?? undefined)) {
      throw new Error('A session keeps its connection to its end.');
    }
    return this.runtimeStore.prepareRuntimeTurn({
      session: existingSession && input.owner.kind === 'DISCOURSE' ? {
        id: existingSession.id,
        expectedRevision: existingSession.recordRevision
      } : {
        id: input.sessionId,
        owner: input.owner,
        accessEpoch,
        executionContext: input.executionContext,
        clientOperationId: `${input.clientOperationId}:session`,
        runtimeId: input.runtimeId,
        role: input.role ?? 'PRIMARY',
        ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        ...(input.forkedFromSessionId
          ? { forkedFromSessionId: input.forkedFromSessionId }
          : {}),
        relationshipState: 'ROOT',
        status: 'NOT_MATERIALIZED',
        materialized: false,
        requestedSettings: input.executionContext.modelSettings,
        ...(input.taskContext ? { taskContext: input.taskContext } : {}),
        ...(admitted.connectionId ? { connectionId: admitted.connectionId } : {}),
        ...(admitted.accountHash ? { accountHash: admitted.accountHash } : {})
      },
      run: {
        id: input.runId,
        owner: input.owner,
        scope: input.scope,
        sessionId: input.sessionId,
        sessionAccessEpoch: accessEpoch.epoch,
        purpose: input.purpose,
        generationKey: input.generationKey,
        clientOperationId: `${input.clientOperationId}:run`,
        requestedSettings: input.executionContext.modelSettings,
        promptArtifactId,
        outputArtifactId,
        diagnosticArtifactId,
        attachmentSelection: [...(input.attachmentSelection ?? [])],
        billing: admitted.billing,
        ...(input.taskDetails ? { taskDetails: input.taskDetails } : {}),
        ...(input.taskReviewTarget
          ? { taskReviewTarget: input.taskReviewTarget }
          : {})
      },
      prompt: input.prompt,
      priority: input.priority,
      queueOperationId: `${input.clientOperationId}:enqueue`,
      notBefore: input.notBefore
    });
  }

  async startPreparedTurn(
    queueEntryId: string,
    clientOperationId: string,
    attachments: readonly AgentTurnAttachment[] = []
  ) {
    const snapshot = await this.runtimeStore.snapshot();
    const entry = snapshot.queueEntries.find(
      (candidate) => candidate.id === queueEntryId
    );
    if (!entry || entry.status !== 'LEASED') {
      throw new Error('Only a leased runtime turn can start.');
    }
    let run = snapshot.runs.find((candidate) => candidate.id === entry.runId);
    if (!run) throw new Error(`Agent runtime run not found: ${entry.runId}`);
    let session = snapshot.sessions.find(
      (candidate) => candidate.id === run!.sessionId
    );
    if (!session) throw new Error(`Agent runtime session not found: ${run.sessionId}`);
    if (run.status !== 'QUEUED' || run.delivery !== 'NOT_SENT') {
      if (
        run.status === 'RUNNING' ||
        run.status === 'RECOVERY_REQUIRED' ||
        isTerminalRuntimeRun(run.status)
      ) {
        return run;
      }
      throw new Error(`Runtime turn cannot start from ${run.status}/${run.delivery}.`);
    }
    const adapter = this.runtimes.require(session.runtimeId);
    if (!adapter.startRuntimeTurn) {
      throw new Error(
        `${adapter.descriptor.displayName} is not configured for this workflow.`
      );
    }
    const prompt = await this.runtimeStore.readArtifact(run.promptArtifactId);
    const verifiedAttachments = verifyRuntimeTurnAttachments(
      run.attachmentSelection,
      attachments
    );
    if (isReadOnlyRuntimePurpose(run.purpose)) {
      assertReadOnlyExecutionContext(session.executionContext);
      try {
        const beforeFingerprint = await inspectReadOnlyRepositoryState(
          session.executionContext
        );
        run = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            repositoryIntegrity: {
              ...(beforeFingerprint ? { beforeFingerprint } : {}),
              status: 'PENDING'
            }
          },
          `${clientOperationId}:repository-before`
        );
      } catch (error) {
        const endedAt = new Date().toISOString();
        const detail = `Task Monki could not inspect the repository before the read-only turn: ${errorMessage(error)}`;
        run = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: 'FAILED',
            delivery: 'NOT_DELIVERED',
            recoveryState: 'NONE',
            repositoryIntegrity: {
              status: 'UNVERIFIABLE',
              checkedAt: endedAt,
              detail
            },
            terminalReason: detail,
            providerTerminalSource: 'REPOSITORY_INTEGRITY',
            lastEventAt: endedAt,
            endedAt
          },
          `${clientOperationId}:repository-before-failed`
        );
        await this.settleRuntimeQueueEntry(entry.id, `${clientOperationId}:settle-before-failed`);
        throw new Error(detail, { cause: error });
      }
    }
    const startedAt = new Date().toISOString();
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'STARTING',
        delivery: 'SENDING',
        startedAt,
        lastEventAt: startedAt
      },
      `${clientOperationId}:runtime-starting`
    );
    try {
      const started = await adapter.startRuntimeTurn({
        session,
        run,
        executionContext: session.executionContext,
        prompt,
        attachments: verifiedAttachments
      });
      const latest = (await this.runtimeStore.getRun(run.id)) ?? run;
      if (
        latest.status === 'RUNNING' &&
        latest.delivery === 'ACKNOWLEDGED'
      ) {
        return latest;
      }
      if (isTerminalRuntimeRun(latest.status)) return latest;
      session = (await this.runtimeStore.getSession(session.id)) ?? session;
      if (
        session.providerSessionId &&
        session.providerSessionId !== started.providerSessionId
      ) {
        throw new Error('Provider acknowledgement changed the session identity.');
      }
      session = await this.runtimeStore.updateSession(
        session.id,
        session.recordRevision,
        {
          providerSessionId: started.providerSessionId,
          providerSessionTreeId: started.providerSessionTreeId,
          status: 'ACTIVE',
          materialized: true,
          lastAttachedAt: started.startedAt
        },
        `${clientOperationId}:session-acknowledged`
      );
      run = await this.runtimeStore.updateRun(
        latest.id,
        latest.recordRevision,
        {
          serverInstanceId: started.serverInstanceId,
          providerTurnId: started.providerTurnId,
          status: 'RUNNING',
          delivery: 'ACKNOWLEDGED',
          ...(started.attachmentSubmissions
            ? { attachmentSubmissions: started.attachmentSubmissions }
            : {}),
          lastEventAt: started.startedAt
        },
        `${clientOperationId}:runtime-acknowledged`
      );
      void session;
      return run;
    } catch (cause) {
      const latest = (await this.runtimeStore.getRun(run.id)) ?? run;
      if (
        latest.status === 'RUNNING' ||
        isTerminalRuntimeRun(latest.status) ||
        latest.status === 'RECOVERY_REQUIRED'
      ) {
        return latest;
      }
      // A provider that refused the connection took no turn: it ends in the connection's words.
      const refusal = connectionRefusalOf(cause);
      const error: unknown = refusal
        ? await this.connections.turnRefused({
            runtimeId: session.runtimeId,
            ...(session.connectionId ? { connectionId: session.connectionId } : {}),
            reason: refusal,
            ...(run.owner.kind === 'TASK' ? { taskId: run.owner.taskId } : {})
          })
        : cause;
      const delivery =
        refusal
          ? 'NOT_DELIVERED'
          : error instanceof AgentRuntimeDeliveryError
          ? error.delivery
          : 'AMBIGUOUS';
      const terminal = delivery === 'NOT_DELIVERED';
      const observedAt = new Date().toISOString();
      run = await this.runtimeStore.updateRun(
        latest.id,
        latest.recordRevision,
        {
          status: terminal ? 'FAILED' : 'RECOVERY_REQUIRED',
          delivery,
          recoveryState: terminal ? 'NONE' : 'REQUIRES_USER_ACTION',
          terminalReason: error instanceof Error ? error.message : String(error),
          lastEventAt: observedAt,
          ...(terminal ? { endedAt: observedAt } : {})
        },
        `${clientOperationId}:runtime-start-failed`
      );
      if (terminal) {
        const currentEntry = (await this.runtimeStore.snapshot()).queueEntries.find(
          (candidate) => candidate.id === entry.id
        );
        if (currentEntry?.status === 'LEASED') {
          await this.runtimeStore.settleQueueEntry(
            currentEntry.id,
            currentEntry.recordRevision,
            `${clientOperationId}:settle-not-delivered`
          );
        }
        if (isReadOnlyRuntimePurpose(run.purpose)) {
          await this.verifyReadOnlyRuntimeBoundary({
            type: 'TERMINAL',
            runId: run.id,
            providerTurnId: run.providerTurnId ?? run.id,
            status: 'failed',
            error: run.terminalReason,
            completedAt: run.endedAt ?? observedAt
          });
        }
      }
      throw error;
    }
  }

  async startPreparedTurnNow(
    queueEntryId: string,
    clientOperationId: string,
    attachments: readonly AgentTurnAttachment[] = []
  ) {
    const entry = (await this.runtimeStore.snapshot()).queueEntries.find(
      (candidate) => candidate.id === queueEntryId
    );
    if (!entry) throw new Error(`Agent runtime queue entry not found: ${queueEntryId}`);
    if (entry.status === 'QUEUED') {
      await this.runtimeStore.leaseQueueEntry(
        entry.id,
        entry.recordRevision,
        `${clientOperationId}:lease`
      );
    } else if (entry.status !== 'LEASED') {
      const run = await this.runtimeStore.getRun(entry.runId);
      if (run && isTerminalRuntimeRun(run.status)) return run;
      throw new Error(`Runtime turn cannot start from queue state ${entry.status}.`);
    }
    return this.startPreparedTurn(queueEntryId, clientOperationId, attachments);
  }

  async cancelQueuedTurn(
    runId: string,
    reason: string,
    clientOperationId: string
  ) {
    let run = await this.runtimeStore.getRun(runId);
    if (!run) throw new Error(`Agent runtime run not found: ${runId}`);
    if (isTerminalRuntimeRun(run.status)) return run;
    if (run.status !== 'QUEUED' || run.delivery !== 'NOT_SENT') {
      throw new Error('Only a provably unsubmitted runtime turn can be canceled.');
    }
    const endedAt = new Date().toISOString();
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'INTERRUPTED',
        delivery: 'NOT_DELIVERED',
        recoveryState: 'NONE',
        ...(isReadOnlyRuntimePurpose(run.purpose)
          ? {
              repositoryIntegrity: {
                status: 'UNCHANGED' as const,
                checkedAt: endedAt
              }
            }
          : {}),
        terminalReason: reason,
        lastEventAt: endedAt,
        endedAt
      },
      `${clientOperationId}:runtime-canceled`
    );
    const entry = (await this.runtimeStore.snapshot()).queueEntries.find(
      (candidate) => candidate.runId === run!.id
    );
    if (entry?.status === 'QUEUED') {
      await this.runtimeStore.cancelQueueEntry(
        entry.id,
        entry.recordRevision,
        reason,
        `${clientOperationId}:queue-canceled`
      );
    } else if (entry?.status === 'LEASED') {
      await this.runtimeStore.settleQueueEntry(
        entry.id,
        entry.recordRevision,
        `${clientOperationId}:queue-settled`
      );
    }
    return run;
  }

  async interruptTurn(
    runId: string,
    reason: string,
    clientOperationId: string
  ) {
    let run = await this.runtimeStore.getRun(runId);
    if (!run) throw new Error(`Agent runtime run not found: ${runId}`);
    if (isTerminalRuntimeRun(run.status)) return run;
    if (run.status === 'QUEUED' && run.delivery === 'NOT_SENT') {
      return this.cancelQueuedTurn(run.id, reason, clientOperationId);
    }
    const session = await this.runtimeStore.getSession(run.sessionId);
    if (!session) throw new Error(`Agent runtime session not found: ${run.sessionId}`);
    if (run.status === 'RECOVERY_REQUIRED') {
      // A conversation's turn whose provider process ended cannot still run: the stop ends it.
      if (run.owner.kind === 'DISCOURSE' && serverEnded(run.serverInstanceId
        ? (await this.taskRuntime.snapshot()).agentServers.find((candidate) => candidate.id === run!.serverInstanceId)
        : undefined)) {
        const endedAt = new Date().toISOString();
        const ended = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: 'INTERRUPTED',
            ...(run.delivery === 'NOT_DELIVERED' || run.delivery === 'NOT_SENT' ? { delivery: 'NOT_DELIVERED' as const } : { delivery: 'TERMINAL' as const }),
            ...(run.interruptDelivery ? { interruptDelivery: 'TERMINAL' as const } : {}),
            recoveryState: 'NONE',
            terminalReason: reason,
            lastEventAt: endedAt,
            endedAt
          },
          `${clientOperationId}:runtime-ended-with-process`
        );
        await this.settleRuntimeQueueEntryForRun(ended.id, `${clientOperationId}:queue-ended-with-process`);
        return ended;
      }
      if (
        run.interruptDelivery === 'AMBIGUOUS' ||
        run.interruptDelivery === 'SENDING'
      ) {
        return run;
      }
      if (['NOT_SENT', 'NOT_DELIVERED'].includes(run.delivery)) {
        const endedAt = new Date().toISOString();
        return this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: 'INTERRUPTED',
            delivery: 'NOT_DELIVERED',
            recoveryState: 'NONE',
            terminalReason: reason,
            lastEventAt: endedAt,
            endedAt
          },
          `${clientOperationId}:runtime-terminal`
        );
      }
      if (run.delivery === 'ACKNOWLEDGED' && run.providerTurnId) {
        run = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: 'RUNNING',
            interruptDelivery: undefined,
            stopRequestedAt: undefined,
            recoveryState: 'NONE',
            lastEventAt: new Date().toISOString()
          },
          `${clientOperationId}:runtime-active`
        );
      }
    }
    if (
      !run.providerTurnId ||
      !['RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)
    ) {
      throw new Error('Runtime interruption requires an acknowledged active turn.');
    }
    const adapter = this.runtimes.require(session.runtimeId);
    if (!adapter.interruptRuntimeTurn) {
      throw new Error(
        `${adapter.descriptor.displayName} cannot interrupt this workflow.`
      );
    }
    const requestedAt = new Date().toISOString();
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'INTERRUPTING',
        interruptDelivery: 'SENDING',
        stopRequestedAt: requestedAt,
        terminalReason: reason,
        lastEventAt: requestedAt
      },
      `${clientOperationId}:runtime-stop-intent`
    );
    try {
      await adapter.interruptRuntimeTurn({ session, run });
      let latest = (await this.runtimeStore.getRun(run.id)) ?? run;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (
          isTerminalRuntimeRun(latest.status) ||
          latest.status === 'RECOVERY_REQUIRED' ||
          latest.status !== 'INTERRUPTING' ||
          latest.interruptDelivery !== 'SENDING'
        ) {
          return latest;
        }
        try {
          return await this.runtimeStore.updateRun(
            latest.id,
            latest.recordRevision,
            {
              interruptDelivery: 'ACKNOWLEDGED',
              lastEventAt: new Date().toISOString()
            },
            `${clientOperationId}:runtime-stop-ack`
          );
        } catch (error) {
          const current = await this.runtimeStore.getRun(latest.id);
          if (
            !current ||
            current.recordRevision === latest.recordRevision ||
            attempt === 2
          ) {
            throw error;
          }
          latest = current;
        }
      }
      return latest;
    } catch (error) {
      const latest = (await this.runtimeStore.getRun(run.id)) ?? run;
      if (
        isTerminalRuntimeRun(latest.status) ||
        latest.status === 'RECOVERY_REQUIRED'
      ) {
        return latest;
      }
      const interruptDelivery =
        error instanceof AgentRuntimeDeliveryError
          ? error.delivery
          : 'AMBIGUOUS';
      const terminalReason = error instanceof Error ? error.message : String(error);
      if (interruptDelivery === 'AMBIGUOUS') {
        return this.runtimeStore.updateRun(
          latest.id,
          latest.recordRevision,
          {
            status: 'INTERRUPTING',
            interruptDelivery,
            recoveryState: 'NONE',
            terminalReason,
            lastEventAt: new Date().toISOString()
          },
          `${clientOperationId}:runtime-stop-ambiguous`
        );
      }
      return this.runtimeStore.updateRun(
        latest.id,
        latest.recordRevision,
        {
          status: 'RECOVERY_REQUIRED',
          interruptDelivery,
          recoveryState: 'REQUIRES_USER_ACTION',
          terminalReason,
          lastEventAt: new Date().toISOString()
        },
        `${clientOperationId}:runtime-stop-recovery`
      );
    }
  }

  subscribe(listener: (event: AgentRuntimeTurnEvent) => void): () => void {
    this.runtimeTurnListeners.add(listener);
    return () => this.runtimeTurnListeners.delete(listener);
  }

  async releaseRuntimeSession(sessionId: string): Promise<void> {
    await this.runtimeTurnEventQueue;
    await this.releaseRuntimeSessionNow(sessionId);
  }

  async finishRuntimeTurn(runId: string): Promise<void> {
    await this.runtimeTurnEventQueue;
    const run = await this.runtimeStore.getRun(runId);
    if (!run || !isTerminalRuntimeRun(run.status)) return;
    await this.settleRuntimeQueueEntryForRun(
      run.id,
      `runtime-finish-settle:${run.id}`
    );
    // A late terminal notification must not unload a session now owned by
    // its next queued or running turn.
    if (await this.runtimeStore.getActiveRunForSession(run.sessionId)) return;
    const released = await this.releaseTerminalRuntimeSession(run);
    if (released && run.owner.kind === 'PROMPT_REFINEMENT') {
      await this.runtimeStore
        .purgePromptRefinement(run.owner.requestId)
        .catch((error) =>
          this.appendRuntimeDiagnostic(
            run,
            `Task Monki could not clean up prompt-refinement records: ${errorMessage(error)}`
          )
        );
    }
    if (released && run.owner.kind === 'PREVIEW_RECIPE_GENERATION') {
      await this.runtimeStore
        .purgePreviewRecipeGeneration(run.owner.taskId, run.owner.generationId)
        .catch((error) =>
          this.appendRuntimeDiagnostic(
            run,
            `Task Monki could not clean up Preview recipe generation records: ${errorMessage(error)}`
          )
        );
    }
  }

  private async releaseRuntimeSessionNow(sessionId: string): Promise<void> {
    const session = await this.runtimeStore.getSession(sessionId);
    if (!session) return;
    const activeRun = await this.runtimeStore.getActiveRunForSession(session.id);
    if (activeRun) {
      throw new Error(
        `Cannot release runtime session ${session.id} while run ${activeRun.id} is ${activeRun.status}.`
      );
    }
    const adapter = this.runtimes.require(session.runtimeId);
    await adapter.releaseSession?.({
      localSessionId: session.id,
      providerSessionId: session.providerSessionId
    });
  }

  private async releaseTerminalRuntimeSession(
    run: import('../../shared/agentRuntime').AgentRuntimeRunRecord
  ): Promise<boolean> {
    try {
      await this.releaseRuntimeSessionNow(run.sessionId);
      return true;
    } catch (error) {
      const reason = `Task Monki could not release the provider session: ${errorMessage(error)}`;
      await this.appendRuntimeDiagnostic(run, reason).catch(() => undefined);
      const session = await this.runtimeStore.getSession(run.sessionId).catch(() => undefined);
      if (session && session.status !== 'SYSTEM_ERROR') {
        await this.runtimeStore
          .updateSession(
            session.id,
            session.recordRevision,
            { status: 'SYSTEM_ERROR' },
            `runtime-release-failed:${run.id}`
          )
          .catch(() => undefined);
      }
      return false;
    }
  }

  async waitForRuntimeTurn(
    runId: string,
    timeoutMs: number
  ): Promise<{
    run: import('../../shared/agentRuntime').AgentRuntimeRunRecord;
    output: string;
  }> {
    const readTerminal = async () => {
      const run = await this.runtimeStore.getRun(runId);
      if (!run) return undefined;
      if (run.status === 'RECOVERY_REQUIRED') {
        throw new Error(
          run.terminalReason ?? 'The connection to the agent was lost.'
        );
      }
      if (!isTerminalRuntimeRun(run.status)) return undefined;
      if (isReadOnlyRuntimePurpose(run.purpose)) {
        const integrity = run.repositoryIntegrity;
        if (!integrity || integrity.status === 'PENDING') return undefined;
        if (integrity.status !== 'UNCHANGED' && run.status !== 'FAILED') {
          return undefined;
        }
      }
      return {
        run,
        output: await this.runtimeStore.readArtifact(run.outputArtifactId)
      };
    };
    const existing = await readTerminal();
    if (existing) return existing;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (operation: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        operation();
      };
      const unsubscribe = this.subscribe((event) => {
        if (event.runId !== runId) return;
        if (event.type === 'RECOVERY_REQUIRED') {
          finish(() => reject(new Error(event.reason)));
          return;
        }
        if (event.type !== 'TERMINAL') return;
        void readTerminal().then(
          (result) => {
            if (!result) {
              finish(() =>
                reject(new Error('The agent finished, but its result could not be read.'))
              );
              return;
            }
            finish(() => resolve(result));
          },
          (error) => finish(() => reject(error))
        );
      });
      const timer = setTimeout(() => {
        finish(() => reject(new Error('The agent took too long and was stopped.')));
      }, timeoutMs);
      timer.unref();
      // A provider can settle between the first read and listener registration.
      // Re-read after subscribing so a fast terminal event cannot be missed.
      void readTerminal().then(
        (result) => {
          if (result) finish(() => resolve(result));
        },
        (error) => finish(() => reject(error))
      );
    });
  }

  private enqueueRuntimeTurnEvent(event: AgentRuntimeTurnEvent): void {
    const operation = this.runtimeTurnEventQueue.then(() =>
      this.processRuntimeTurnEvent(event)
    );
    this.runtimeTurnEventQueue = operation
      .catch((error) => this.recoverRuntimeTurnEventProcessing(event, error))
      .catch(() => undefined);
  }

  private async processRuntimeTurnEvent(event: AgentRuntimeTurnEvent): Promise<void> {
    let verifiedEvent =
      event.type === 'TERMINAL' || event.type === 'RECOVERY_REQUIRED'
        ? await this.verifyReadOnlyRuntimeBoundary(event)
        : event;
    // A review, Ask, refinement, Preview or Discourse turn its provider refused for its connection
    // ends in the connection's words, which every workflow then records.
    if (verifiedEvent.type === 'TERMINAL' && verifiedEvent.status === 'failed' && verifiedEvent.connectionRefusal) {
      const words = await this.endRefusedTurn(verifiedEvent.runId, verifiedEvent.connectionRefusal).catch(() => undefined);
      if (words) verifiedEvent = { ...verifiedEvent, error: words };
    }
    await this.projectTaskReadOnlyRuntimeEvent(verifiedEvent);
    for (const listener of this.runtimeTurnListeners) {
      try {
        listener(verifiedEvent);
      } catch (error) {
        const run = await this.runtimeStore.getRun(verifiedEvent.runId);
        if (run) {
          await this.appendRuntimeDiagnostic(
            run,
            `A runtime event listener failed: ${errorMessage(error)}`
          ).catch(() => undefined);
        }
      }
    }
  }

  private async recoverRuntimeTurnEventProcessing(
    event: AgentRuntimeTurnEvent,
    error: unknown
  ): Promise<void> {
    const reason = `Task Monki could not finish runtime event processing: ${errorMessage(error)}`;
    let run = await this.runtimeStore.getRun(event.runId).catch(() => undefined);
    if (run) {
      await this.appendRuntimeDiagnostic(run, reason).catch(() => undefined);
      if (run.status !== 'RECOVERY_REQUIRED') {
        const update = {
          status: 'RECOVERY_REQUIRED' as const,
          recoveryState: 'RECONCILING' as const,
          terminalReason: reason,
          lastEventAt: new Date().toISOString(),
          ...(isTerminalRuntimeRun(run.status) ? { endedAt: undefined } : {})
        };
        run = await this.runtimeStore
          .updateRun(
            run.id,
            run.recordRevision,
            update,
            `runtime-event-recovery:${run.id}:${event.type}`
          )
          .catch(() => run);
      }
    }
    const recoveryEvent: AgentRuntimeTurnEvent = {
      type: 'RECOVERY_REQUIRED',
      runId: event.runId,
      ...(run?.providerTurnId ? { providerTurnId: run.providerTurnId } : {}),
      reason,
      observedAt: new Date().toISOString()
    };
    await this.projectTaskReadOnlyRuntimeEvent(recoveryEvent).catch(() => undefined);
    for (const listener of this.runtimeTurnListeners) {
      try {
        listener(recoveryEvent);
      } catch {
        // One consumer must not prevent other workflows from seeing recovery.
      }
    }
  }

  private async verifyReadOnlyRuntimeBoundary(
    event:
      | Extract<AgentRuntimeTurnEvent, { type: 'TERMINAL' }>
      | Extract<AgentRuntimeTurnEvent, { type: 'RECOVERY_REQUIRED' }>
  ): Promise<AgentRuntimeTurnEvent> {
    let run = await this.runtimeStore.getRun(event.runId);
    if (!run || !isReadOnlyRuntimePurpose(run.purpose)) return event;
    if (run.repositoryIntegrity?.status === 'UNCHANGED') return event;
    if (
      run.repositoryIntegrity &&
      run.repositoryIntegrity.status !== 'PENDING'
    ) {
      return {
        type: 'TERMINAL',
        runId: event.runId,
        providerTurnId: run.providerTurnId ?? event.providerTurnId ?? run.id,
        status: 'failed',
        error:
          run.repositoryIntegrity.detail ??
          'Task Monki could not check that the agent only read files.',
        completedAt:
          event.type === 'TERMINAL' ? event.completedAt : event.observedAt
      };
    }
    const session = await this.runtimeStore.getSession(run.sessionId);
    if (!session) return event;
    const repositoryRoots = repositoryReadRoots(session.executionContext);
    const boundaryAt =
      event.type === 'TERMINAL' ? event.completedAt : event.observedAt;
    if (repositoryRoots.length === 0) {
      await this.runtimeStore.updateRun(
        run.id,
        run.recordRevision,
        {
          repositoryIntegrity: {
            status: 'UNCHANGED',
            checkedAt: boundaryAt
          }
        },
        `repository-integrity:${run.id}:${boundaryAt}`
      );
      return event;
    }

    let afterFingerprint: string | undefined;
    let failure: string | undefined;
    let status: NonNullable<
      import('../../shared/agentRuntime').AgentRuntimeRunRecord['repositoryIntegrity']
    >['status'];
    try {
      afterFingerprint = await inspectReadOnlyRepositoryState(
        session.executionContext
      );
      if (!run.repositoryIntegrity?.beforeFingerprint || !afterFingerprint) {
        status = 'UNVERIFIABLE';
        failure =
          'Task Monki could not check that the agent only read files.';
      } else if (
        run.repositoryIntegrity.beforeFingerprint !== afterFingerprint
      ) {
        status = 'CHANGED';
        failure =
          'Files changed while the agent was only allowed to read. The changes were left in place.';
      } else {
        status = 'UNCHANGED';
      }
    } catch (error) {
      status = 'UNVERIFIABLE';
      failure = `Task Monki could not inspect the repository after the read-only turn: ${errorMessage(error)}`;
    }

    const integrity = {
      ...(run.repositoryIntegrity?.beforeFingerprint
        ? { beforeFingerprint: run.repositoryIntegrity.beforeFingerprint }
        : {}),
      ...(afterFingerprint ? { afterFingerprint } : {}),
      status,
      checkedAt: new Date().toISOString(),
      ...(failure ? { detail: failure } : {})
    };
    run = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      { repositoryIntegrity: integrity },
      `repository-integrity:${run.id}:${boundaryAt}`
    );
    if (!failure) return event;

    await this.appendRuntimeDiagnostic(run, failure);
    await this.failRuntimeRunAfterIntegrityViolation(run, failure, boundaryAt);
    return {
      type: 'TERMINAL',
      runId: event.runId,
      providerTurnId: run.providerTurnId ?? event.providerTurnId ?? run.id,
      status: 'failed',
      error: failure,
      completedAt:
        event.type === 'TERMINAL' ? event.completedAt : event.observedAt
    };
  }

  private async projectTaskReadOnlyRuntimeEvent(
    event: AgentRuntimeTurnEvent
  ): Promise<void> {
    if (event.type === 'DELTA') {
      await this.bufferSideAnswer(event);
      return;
    }
    const runtimeRun = await this.runtimeStore.getRun(event.runId);
    if (
      !runtimeRun ||
      runtimeRun.owner.kind !== 'TASK' ||
      !isTaskReadOnlyTurnPurpose(runtimeRun.purpose)
    ) {
      return;
    }
    const side = runtimeRun.purpose === 'TASK_SIDE_QUESTION';
    const run = await this.taskRuntime.getRun(runtimeRun.id);
    if (!run) return;
    const streamedAnswer = side ? this.takeSideAnswerStream(run.id) : '';
    if (event.type === 'RECOVERY_REQUIRED') {
      // The run is lost; a later terminal event settles the answer from its output artifact.
      if (side) this.sideAnswerRuns.delete(run.id);
      if (streamedAnswer.trim()) {
        await this.upsertSideAnswerItem(run, streamedAnswer, 'IN_PROGRESS');
      }
      await this.taskRuntime.applyTaskRuntimeEvent(
        createDomainEvent({
          type: 'AGENT_RUNTIME_LOST',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: { reason: event.reason }
        }),
        `shared-review-recovery:${run.id}:${event.observedAt}`
      );
      this.events.emit({
        type: 'run.state.updated',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: { eventType: 'runtime/recovery-required' },
        at: event.observedAt
      });
      return;
    }

    const output = await this.runtimeStore.readArtifact(runtimeRun.outputArtifactId);
    if (side) {
      this.sideAnswerRuns.delete(run.id);
      await this.settleSideAnswer(run, output, event.status, streamedAnswer);
    }
    // A turn stopped for a reason of its own ends saying it, not the provider's word for a stop.
    const stopReason = this.readOnlyStopReasons.get(run.id);
    this.readOnlyStopReasons.delete(run.id);
    const reason = event.status === 'interrupted' && stopReason ? stopReason : event.error;
    const finalArtifact = await this.taskRuntime.writeFinalArtifact(
      run.taskId,
      run.id,
      output.trim() ||
        reason ||
        (side ? 'The agent returned no answer.' : 'The review returned no final response.'),
      `shared-review-final:${run.id}`
    );
    await this.taskRuntime.applyTaskRuntimeEvent(
      createDomainEvent({
        type: 'ARTIFACT_CREATED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'storage',
        payload: {
          artifactId: finalArtifact.id,
          kind: 'agent-final'
        }
      }),
      `shared-review-final-link:${run.id}`
    );
    const type =
      event.status === 'completed'
        ? 'AGENT_RUN_COMPLETED'
        : event.status === 'interrupted'
          ? 'AGENT_RUN_INTERRUPTED'
          : 'AGENT_RUN_FAILED';
    let outcome: Record<string, unknown>;
    if (side) {
      outcome = { mode: 'SIDE_QUESTION' };
    } else {
      const review = event.status === 'completed' ? parseAgentReviewOutput(output) : undefined;
      // The walkthrough is checked and kept before the outcome is recorded, so both land together.
      const walkthrough = review && this.options.reviewWalkthrough
        ? await this.options.reviewWalkthrough(run, review)
        : undefined;
      outcome = {
        agentReviewStatus: reviewGateStatusFromResult(review?.result),
        agentReviewResult: review?.result,
        ...(walkthrough ? { agentReviewWalkthrough: walkthrough } : {})
      };
    }
    await this.taskRuntime.applyTaskRuntimeEvent(
      createDomainEvent({
        type,
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'provider',
        payload: {
          terminalStatus: event.status,
          error: reason,
          terminalReason: reason,
          finalArtifactId: finalArtifact.id,
          ...outcome
        },
        occurredAt: event.completedAt
      }),
      `shared-review-terminal:${run.id}:${event.completedAt}`
    );
    await this.settleRuntimeQueueEntryForRun(
      run.id,
      `shared-review-settle:${run.id}`
    );
    await this.releaseTerminalRuntimeSession(runtimeRun);
    this.events.emit({
      type: 'run.terminal',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { status: event.status, finalArtifactId: finalArtifact.id },
      at: event.completedAt
    });
  }

  /**
   * The shared read-only lane streams text, not provider items. A side question's
   * answer is projected as one AGENT_MESSAGE item, updated at most every
   * SIDE_ANSWER_FLUSH_MS while it streams and settled with the run.
   */
  private async bufferSideAnswer(
    event: Extract<AgentRuntimeTurnEvent, { type: 'DELTA' }>
  ): Promise<void> {
    // Other read-only workflows stream through their own listeners; skip them without a lookup.
    if (!this.sideAnswerRuns.has(event.runId)) return;
    let stream = this.sideAnswerStreams.get(event.runId);
    if (!stream) {
      stream = { text: '', flushedText: '' };
      this.sideAnswerStreams.set(event.runId, stream);
    }
    if (stream.text.length < SIDE_ANSWER_ITEM_MAX_CHARS) {
      stream.text = `${stream.text}${event.text}`.slice(0, SIDE_ANSWER_ITEM_MAX_CHARS);
    }
    if (stream.timer) return;
    const runId = event.runId;
    stream.timer = setTimeout(() => {
      const current = this.sideAnswerStreams.get(runId);
      if (current) current.timer = undefined;
      // Flushes stay ordered with the run's other runtime events.
      const flush = this.runtimeTurnEventQueue.then(() => this.flushSideAnswer(runId));
      this.runtimeTurnEventQueue = flush.catch(() => undefined);
    }, SIDE_ANSWER_FLUSH_MS);
    stream.timer.unref?.();
  }

  private async flushSideAnswer(runId: string): Promise<void> {
    const stream = this.sideAnswerStreams.get(runId);
    if (!stream || !stream.text.trim() || stream.text === stream.flushedText) return;
    const run = await this.taskRuntime.getRun(runId);
    if (!run || isTerminalRuntimeRun(run.status)) return;
    await this.upsertSideAnswerItem(run, stream.text, 'IN_PROGRESS');
    stream.flushedText = stream.text;
  }

  /** Ends the answer's stream and returns everything it received. */
  private takeSideAnswerStream(runId: string): string {
    const stream = this.sideAnswerStreams.get(runId);
    if (!stream) return '';
    if (stream.timer) clearTimeout(stream.timer);
    this.sideAnswerStreams.delete(runId);
    return stream.text;
  }

  /** Settles the answer item with the run: its final text, or what streamed before it ended. */
  private async settleSideAnswer(
    run: RunRecord,
    output: string,
    status: Extract<AgentRuntimeTurnEvent, { type: 'TERMINAL' }>['status'],
    streamedText: string
  ): Promise<void> {
    const items = await this.taskRuntime.getAgentItemsForRun(run.id);
    const recorded = items.find((item) => item.providerItemId === SIDE_ANSWER_ITEM_ID);
    // A replayed terminal event finds the answer it already settled.
    if (recorded && recorded.status !== 'IN_PROGRESS') return;
    const recordedText = (recorded?.payload as { text?: unknown } | undefined)?.text;
    const text = output.trim() || streamedText.trim() ||
      (typeof recordedText === 'string' ? recordedText.trim() : '');
    if (!text) return;
    await this.upsertSideAnswerItem(
      run,
      text,
      status === 'completed' ? 'COMPLETED' : status === 'interrupted' ? 'INTERRUPTED' : 'FAILED'
    );
  }

  private async upsertSideAnswerItem(
    run: RunRecord,
    value: string,
    status: 'IN_PROGRESS' | 'COMPLETED' | 'INTERRUPTED' | 'FAILED'
  ): Promise<void> {
    let text = value.length > SIDE_ANSWER_ITEM_MAX_CHARS
      ? `${value.slice(0, SIDE_ANSWER_ITEM_MAX_CHARS - 1)}…`
      : value;
    while (Buffer.byteLength(JSON.stringify(text), 'utf8') > SIDE_ANSWER_ITEM_MAX_BYTES) {
      text = `${text.slice(0, Math.floor(text.length * 0.8))}…`;
    }
    const at = new Date().toISOString();
    await this.taskRuntime.upsertAgentItem(
      {
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        sessionId: run.sessionId,
        providerItemId: SIDE_ANSWER_ITEM_ID,
        type: 'AGENT_MESSAGE',
        status,
        payload: { text },
        ...(status === 'IN_PROGRESS' ? {} : { providerCompletedAt: at })
      },
      `side-answer:${run.id}:${status}:${createHash('sha256').update(text).digest('hex')}`
    );
    this.events.emit({
      type: 'run.activity',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { itemType: 'agentMessage', itemId: SIDE_ANSWER_ITEM_ID, status },
      at
    });
  }

  private async appendRuntimeDiagnostic(
    run: import('../../shared/agentRuntime').AgentRuntimeRunRecord,
    message: string
  ): Promise<void> {
    const artifact = await this.runtimeStore.getArtifact(run.diagnosticArtifactId);
    if (!artifact) return;
    const current = await this.runtimeStore.readArtifact(artifact.id);
    await this.runtimeStore.updateArtifact({
      artifactId: artifact.id,
      expectedRevision: artifact.recordRevision,
      clientOperationId: `repository-integrity-diagnostic:${run.id}`,
      content: `${current}${current ? '\n' : ''}${message}`
    });
  }

  private async failRuntimeRunAfterIntegrityViolation(
    run: import('../../shared/agentRuntime').AgentRuntimeRunRecord,
    reason: string,
    completedAt: string
  ): Promise<void> {
    let current = (await this.runtimeStore.getRun(run.id)) ?? run;
    if (current.status === 'FAILED') {
      await this.runtimeStore.updateRun(
        current.id,
        current.recordRevision,
        {
          terminalReason: reason,
          providerTerminalSource: 'REPOSITORY_INTEGRITY'
        },
        `repository-integrity-failed:${run.id}`
      );
      return;
    }
    if (isTerminalRuntimeRun(current.status)) {
      current = await this.runtimeStore.updateRun(
        current.id,
        current.recordRevision,
        {
          status: 'RECOVERY_REQUIRED',
          recoveryState: 'REQUIRES_USER_ACTION',
          terminalReason: reason,
          providerTerminalSource: 'REPOSITORY_INTEGRITY',
          endedAt: undefined
        },
        `repository-integrity-reopen:${run.id}`
      );
    }
    await this.runtimeStore.updateRun(
      current.id,
      current.recordRevision,
      {
        status: 'FAILED',
        delivery: current.providerTurnId ? 'TERMINAL' : 'NOT_DELIVERED',
        recoveryState: 'NONE',
        terminalReason: reason,
        providerTerminalSource: 'REPOSITORY_INTEGRITY',
        lastEventAt: completedAt,
        endedAt: completedAt
      },
      `repository-integrity-terminal:${run.id}`
    );
  }

  private async settleRuntimeQueueEntry(
    queueEntryId: string,
    operationId: string
  ): Promise<void> {
    const entry = (await this.runtimeStore.snapshot()).queueEntries.find(
      (candidate) => candidate.id === queueEntryId
    );
    if (entry?.status === 'LEASED') {
      await this.runtimeStore.settleQueueEntry(
        entry.id,
        entry.recordRevision,
        operationId
      );
    }
  }

  private async settleRuntimeQueueEntryForRun(
    runId: string,
    operationId: string
  ): Promise<void> {
    const entry = (await this.runtimeStore.snapshot()).queueEntries.find(
      (candidate) => candidate.runId === runId
    );
    if (entry?.status === 'LEASED') {
      await this.runtimeStore.settleQueueEntry(
        entry.id,
        entry.recordRevision,
        operationId
      );
    }
  }

  async initialize(
    requiredRuntimeIds: readonly string[] = [this.runtimes.defaultRuntimeId],
    disabledRuntimeIds: ReadonlySet<AgentRuntimeId> = new Set()
  ): Promise<void> {
    if (this.options.providerStartupDisabledReason) {
      await this.store.reconcileRunAttachments();
      return;
    }
    // Captured before this process starts any provider: what is unfinished now, an earlier one left.
    const firstStart = !this.persistedServerOwnershipReconciled;
    await this.reconcilePersistedServerOwnership();
    const persisted = await this.runtimeStore.snapshot();
    const abandonedTransientRunIds = firstStart
      ? persisted.runs.filter((run) => endsWithItsProcess(run.owner) && !isTerminalRuntimeRun(run.status)).map((run) => run.id)
      : [];
    const runtimeIdBySessionId = new Map(
      persisted.sessions.map((session) => [session.id, session.runtimeId])
    );
    const recoveryRuntimeIds = new Set(
      persisted.runs
        .filter((run) => RECOVERABLE_RUN_STATUSES.includes(run.status))
        .flatMap((run) => {
          const runtimeId = runtimeIdBySessionId.get(run.sessionId);
          return runtimeId ? [runtimeId] : [];
        })
    );
    let runtimeIdsToInitialize = this.runtimes
      .list()
      .filter(
        (adapter) =>
          !disabledRuntimeIds.has(adapter.descriptor.id) &&
          (adapter.descriptor.startupPolicy !== 'ON_DEMAND' ||
            requiredRuntimeIds.includes(adapter.descriptor.id) ||
            recoveryRuntimeIds.has(adapter.descriptor.id))
      )
      .map((adapter) => adapter.descriptor.id);
    let browserUnsafeRuntimeIds = new Set<string>();
    if (this.options.allowNetworkAccess === false) {
      const classification = await this.classifyBrowserRuntimeIsolation();
      runtimeIdsToInitialize = runtimeIdsToInitialize.filter((runtimeId) =>
        classification.safeRuntimeIds.includes(runtimeId)
      );
      browserUnsafeRuntimeIds = classification.unsafeRuntimeIds;
      for (const runtimeId of requiredRuntimeIds) {
        if (browserUnsafeRuntimeIds.has(runtimeId)) {
          const adapter = this.runtimes.require(runtimeId);
          assertBrowserDevRuntimeIsolation(
            adapter.descriptor,
            await adapter.capabilities()
          );
        }
      }
      await this.terminalizeUnsafePersistedRuns(browserUnsafeRuntimeIds);
    }
    await this.store.reconcileRunAttachments();
    const initializationFailures = await this.runtimes.initialize(
      runtimeIdsToInitialize
    );
    await this.runtimeTurnEventQueue;
    await this.stopAbandonedPreviewRecipeGenerations();
    await this.runtimeTurnEventQueue;
    await this.endAbandonedTransientTurns(abandonedTransientRunIds);
    await this.reconcileSettledReadOnlyTurns();
    if (this.options.allowNetworkAccess === false) {
      const requiredFailure = initializationFailures.find((failure) =>
        requiredRuntimeIds.includes(failure.runtimeId)
      );
      if (requiredFailure) {
        await this.runtimes.shutdownAll().catch(() => undefined);
        throw requiredFailure.error;
      }
      try {
        await Promise.all(
          requiredRuntimeIds.map(async (runtimeId) => {
            const adapter = this.runtimes.require(runtimeId);
            assertBrowserDevRuntimeIsolation(
              adapter.descriptor,
              await adapter.capabilities()
            );
          })
        );
      } catch (error) {
        await this.runtimes.shutdownAll().catch(() => undefined);
        throw error;
      }
    }
    if (this.options.allowNetworkAccess === false) {
      const terminalizedAfterProviderInitialization =
        await this.terminalizeUnsafePersistedRuns();
      if (terminalizedAfterProviderInitialization > 0) {
        await this.runtimes.shutdownAll().catch(() => undefined);
        throw new Error(
          `${BROWSER_DEV_BOUNDARY_MESSAGE} Runtime recovery reported unsafe observed settings, so agent runtimes were stopped before the development API credential was published.`
        );
      }
    }
  }

  private async reconcilePersistedServerOwnership(): Promise<void> {
    if (this.persistedServerOwnershipReconciled) return;
    const snapshot = await this.taskRuntime.snapshot();
    const lostAt = new Date().toISOString();
    for (const server of agentServersOwnedByPreviousApplication(snapshot)) {
      await this.runtimeStore.updateAgentServer(server.id, {
        status: 'LOST',
        disconnectedAt: lostAt,
        exitedAt: lostAt,
        exitReason: 'Task Monki closed while the agent worked.'
      });
    }
    this.persistedServerOwnershipReconciled = true;
  }

  private async reconcileSettledReadOnlyTurns(): Promise<void> {
    const snapshot = await this.runtimeStore.snapshot();
    const taskSnapshot = await this.store.snapshot();
    const publishedTaskRuntimeOperations = new Set(
      taskSnapshot.events
        .map((event) => {
          const operationId = (event.payload as { runtimeOperationId?: unknown })
            .runtimeOperationId;
          return typeof operationId === 'string' ? operationId : undefined;
        })
        .filter((operationId): operationId is string => operationId !== undefined)
    );
    const recordedOutcomes = recordedTaskRunOutcomes(taskSnapshot.events);
    for (const run of snapshot.runs) {
      const terminal = isTerminalRuntimeRun(run.status);
      const observedAt = run.endedAt ?? run.lastEventAt ?? run.createdAt;
      const taskProjectionOperationId = terminal
        ? `shared-review-terminal:${run.id}:${observedAt}`
        : `shared-review-recovery:${run.id}:${observedAt}`;
      // The outcome is identified by its run: another writer (a start failure, the
      // browser-development boundary) may have recorded it under a different
      // operation or completion time than this record now carries.
      const taskOutcomeRecorded =
        run.owner.kind === 'TASK' &&
        isTaskReadOnlyTurnPurpose(run.purpose) &&
        (recordedOutcomes.get(run.id) === (terminal ? 'TERMINAL' : 'RECOVERY_REQUIRED') ||
          publishedTaskRuntimeOperations.has(taskProjectionOperationId));
      const taskProjectionNeedsReconciliation =
        run.owner.kind === 'TASK' &&
        isTaskReadOnlyTurnPurpose(run.purpose) &&
        !taskOutcomeRecorded;
      const transientTurnNeedsCleanup =
        terminal &&
        (run.owner.kind === 'PROMPT_REFINEMENT' ||
          run.owner.kind === 'PREVIEW_RECIPE_GENERATION');
      const queueEntry = snapshot.queueEntries.find(
        (candidate) => candidate.runId === run.id
      );
      const terminalQueueNeedsSettlement = terminal && queueEntry?.status === 'LEASED';
      if (
        !isReadOnlyRuntimePurpose(run.purpose) ||
        ![
          'COMPLETED',
          'FAILED',
          'INTERRUPTED',
          'LOST',
          'RECOVERY_REQUIRED'
        ].includes(run.status) ||
        !(
          run.repositoryIntegrity?.status === 'PENDING' ||
          taskProjectionNeedsReconciliation ||
          transientTurnNeedsCleanup ||
          terminalQueueNeedsSettlement
        )
      ) {
        continue;
      }
      const event: AgentRuntimeTurnEvent = isTerminalRuntimeRun(run.status)
        ? {
            type: 'TERMINAL',
            runId: run.id,
            providerTurnId: run.providerTurnId ?? run.id,
            status:
              run.status === 'COMPLETED'
                ? 'completed'
                : run.status === 'INTERRUPTED'
                  ? 'interrupted'
                  : 'failed',
            ...(run.terminalReason ? { error: run.terminalReason } : {}),
            completedAt: observedAt
          }
        : {
            type: 'RECOVERY_REQUIRED',
            runId: run.id,
            ...(run.providerTurnId ? { providerTurnId: run.providerTurnId } : {}),
            reason:
              run.terminalReason ??
              'The provider turn requires recovery before Task Monki can trust its result.',
            observedAt
          };
      const needsEventProcessing =
        run.repositoryIntegrity?.status === 'PENDING' ||
        taskProjectionNeedsReconciliation;
      if (needsEventProcessing) {
        if (taskOutcomeRecorded) {
          // Only the runtime record is unsettled; projecting again would append a
          // second outcome and capture post-run evidence for it again.
          await this.verifyReadOnlyRuntimeBoundary(event);
        } else if (!run.providerTurnId && event.type === 'TERMINAL') {
          const verified = await this.verifyReadOnlyRuntimeBoundary(event);
          await this.projectTaskReadOnlyRuntimeEvent(verified);
        } else {
          await this.processRuntimeTurnEvent(event);
        }
      }
      if (event.type === 'TERMINAL') {
        if (
          run.owner.kind === 'PROMPT_REFINEMENT' ||
          run.owner.kind === 'PREVIEW_RECIPE_GENERATION'
        ) {
          await this.finishRuntimeTurn(run.id);
        } else if (run.owner.kind === 'TASK' && isTaskReadOnlyTurnPurpose(run.purpose)) {
          // The projection settles and releases the turn it projects; a turn whose
          // outcome was already recorded is settled and released here instead.
          if (
            !taskProjectionNeedsReconciliation &&
            (needsEventProcessing || terminalQueueNeedsSettlement)
          ) {
            await this.finishRuntimeTurn(run.id);
          }
        } else {
          await this.settleRuntimeQueueEntryForRun(
            run.id,
            `startup-read-only-settle:${run.id}`
          );
        }
      }
    }
  }

  /**
   * Ends the turns that end with their process (`endsWithItsProcess`) an earlier process left needing
   * recovery, so their queue entries settle and the scheduler, which stays shut while any entry is leased,
   * opens (DiscourseRuntimeHost). No screen offers the action such a turn waits for, so one left alone would
   * hold every later Ask, refinement and conversation turn off across every restart.
   *
   * Only a run that was unfinished before this process started any provider, and that is
   * `RECOVERY_REQUIRED` once the runtimes reconciled what they own, is ended: its runtime declared
   * its outcome unknowable, and its provider process cannot still run. Every provider is an owned
   * child of its host, which the owner process ends with the host, and the server it ran on was the
   * earlier process's, recorded lost above. A run whose server runs now, or which a runtime still
   * holds in another state (one this process tried to stop and could not confirm), is left. Each is
   * recorded lost with a fixed reason; `reconcileSettledReadOnlyTurns` then settles its entry and
   * purges it as a finished one.
   */
  private async endAbandonedTransientTurns(runIds: readonly string[]): Promise<void> {
    for (const runId of runIds) {
      const run = await this.runtimeStore.getRun(runId);
      if (run?.status !== 'RECOVERY_REQUIRED') continue;
      const server = run.serverInstanceId
        ? (await this.taskRuntime.snapshot()).agentServers.find((candidate) => candidate.id === run.serverInstanceId)
        : undefined;
      if (!serverEnded(server)) continue;
      const endedAt = new Date().toISOString();
      await this.runtimeStore.updateRun(
        run.id,
        run.recordRevision,
        {
          status: 'LOST',
          // Whatever the provider took ended with its process.
          ...(run.delivery === 'NOT_DELIVERED' ? {} : { delivery: 'TERMINAL' as const }),
          recoveryState: 'NONE',
          terminalReason: ABANDONED_TRANSIENT_TURN_REASON,
          lastEventAt: endedAt,
          endedAt
        },
        `startup-transient-ended:${run.id}`
      );
    }
  }

  private async stopAbandonedPreviewRecipeGenerations(): Promise<void> {
    const snapshot = await this.runtimeStore.snapshot();
    const abandoned = snapshot.runs.filter(
      (run) =>
        run.owner.kind === 'PREVIEW_RECIPE_GENERATION' &&
        !isTerminalRuntimeRun(run.status)
    );
    await Promise.allSettled(
      abandoned.map(async (run) => {
        try {
          const stopped = await this.interruptTurn(
            run.id,
            'Task Monki restarted before Preview recipe generation finished.',
            `startup-preview-recipe-stop:${run.id}`
          );
          if (isTerminalRuntimeRun(stopped.status)) {
            await this.finishRuntimeTurn(stopped.id);
            return;
          }
          if (
            stopped.status === 'RECOVERY_REQUIRED' ||
            (stopped.status === 'INTERRUPTING' &&
              stopped.interruptDelivery === 'AMBIGUOUS')
          ) {
            return;
          }
          const terminal = await this.waitForRuntimeTurn(run.id, 15_000);
          if (isTerminalRuntimeRun(terminal.run.status)) {
            await this.finishRuntimeTurn(run.id);
          }
        } catch (error) {
          const current = await this.runtimeStore.getRun(run.id).catch(() => undefined);
          if (current) {
            await this.appendRuntimeDiagnostic(
              current,
              `Task Monki could not stop abandoned Preview recipe generation: ${errorMessage(error)}`
            ).catch(() => undefined);
          }
        }
      })
    );
  }

  async getRuntimeCatalog(
    disabledRuntimeIds: ReadonlySet<AgentRuntimeId> = new Set()
  ): Promise<AgentRuntimeCatalog> {
    const catalog = await this.readRuntimeCatalog(disabledRuntimeIds);
    if (this.options.allowNetworkAccess !== false) return catalog;
    // Task creation applies the same browser-safe default (TaskManagerService).
    return {
      ...catalog,
      runtimes: catalog.runtimes.map((runtime) => ({
        ...runtime,
        preflight: {
          ...runtime.preflight,
          capabilities: browserDevCapabilities(runtime.preflight.capabilities)
        }
      }))
    };
  }

  private async readRuntimeCatalog(
    disabledRuntimeIds: ReadonlySet<AgentRuntimeId>
  ): Promise<AgentRuntimeCatalog> {
    if (this.options.providerStartupDisabledReason) {
      const refreshedAt = new Date().toISOString();
      const runtimes = await Promise.all(
        this.runtimes.list().map(async (adapter) => ({
          preflight: {
            runtime: adapter.descriptor,
            readiness: createRuntimeReadiness(
              'DISABLED',
              this.options.providerStartupDisabledReason!,
              {
                diagnostics: [
                  errorDiagnostic(
                    'RUNTIME_DISABLED',
                    'SECURITY',
                    this.options.providerStartupDisabledReason!
                  )
                ]
              }
            ),
            capabilities: await adapter.capabilities(),
          },
          models: [],
          refreshedAt
        }))
      );
      return {
        runtimes,
        models: [],
        defaultRuntimeId: this.runtimes.defaultRuntimeId,
        refreshedAt
      };
    }
    if (this.options.allowNetworkAccess !== false) {
      return this.runtimes.getCatalog({ disabledRuntimeIds });
    }
    const { unsafeRuntimeIds } = await this.classifyBrowserRuntimeIsolation();
    return this.runtimes.getCatalog({
      disabledRuntimeIds,
      excludedRuntimeIds: unsafeRuntimeIds,
      exclusionReason:
        'This runtime is unavailable in browser development because it does not attest the required process, filesystem, and network isolation.'
    });
  }

  async discoverAgentRuntimeModels(
    runtimeId: AgentRuntimeId,
    disabledRuntimeIds: ReadonlySet<AgentRuntimeId> = new Set()
  ): Promise<AgentRuntimeState> {
    this.assertProviderStartupAvailable();
    if (this.options.allowNetworkAccess !== false) {
      return this.runtimes.discoverAgentRuntimeModels(runtimeId, {
        disabledRuntimeIds
      });
    }
    const { unsafeRuntimeIds } = await this.classifyBrowserRuntimeIsolation();
    return this.runtimes.discoverAgentRuntimeModels(runtimeId, {
      disabledRuntimeIds,
      excludedRuntimeIds: unsafeRuntimeIds,
      exclusionReason:
        'This runtime is unavailable in browser development because it does not attest the required process, filesystem, and network isolation.'
    });
  }

  async releaseTask(taskId: string): Promise<void> {
    const results = await Promise.allSettled(
      this.runtimes.list().map((adapter) => adapter.releaseTask?.(taskId))
    );
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        'One or more agent runtimes could not release the task.'
      );
    }
  }

  async deleteTaskProviderHistory(task: Task): Promise<void> {
    const adapter = this.runtimes.require(task.runtimeId);
    if (adapter.deleteTaskProviderHistory) {
      await adapter.deleteTaskProviderHistory(task.id);
      return;
    }
    await adapter.releaseTask?.(task.id);
  }

  startTurn(input: StartOrchestratedTurn): Promise<RunRecord> {
    const operation = this.startQueue.then(() => this.startTurnSerially(input));
    this.startQueue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  private async startTurnSerially(input: StartOrchestratedTurn): Promise<RunRecord> {
    const admissions: Array<() => void> = [];
    try {
      return await this.startAdmittedTurn(input, admissions);
    } finally {
      for (const release of admissions) release();
    }
  }

  private async startAdmittedTurn(input: StartOrchestratedTurn, admissions: Array<() => void>): Promise<RunRecord> {
    this.assertProviderStartupAvailable();
    const taskAttachments = await this.store.getTurnAttachments({
      taskId: input.task.id,
      mode: input.mode,
      generationKey: input.generationKey,
      runId: input.runId
    });
    const taskRuntimeSnapshot = await this.taskRuntime.snapshot();
    const role = input.role ?? 'PRIMARY';
    const byAge = (left: AgentSessionRecord, right: AgentSessionRecord) =>
      left.createdAt.localeCompare(right.createdAt) || left.updatedAt.localeCompare(right.updatedAt);
    const ownSessions = taskRuntimeSnapshot.agentSessions.filter(
      (candidate) =>
        candidate.taskId === input.task.id &&
        candidate.iterationId === input.iteration.id &&
        candidate.worktreeId === input.worktree.id &&
        candidate.role === role
    );
    let session: AgentSessionRecord | undefined;
    if (input.freshSession) {
      if (role !== 'PRIMARY') throw new Error('Only the task\'s own conversation starts a session on another connection.');
    } else if (input.sessionId) {
      session = await this.requireSession(input.sessionId);
    } else if (role === 'PREVIEW') {
      // The Preview coordinator keys conversations by runtime and model and names the session.
      if (!input.createSessionId) throw new Error('A Preview turn must name its session.');
    } else if (input.task.currentAgentSessionId) {
      session = ownSessions.find((candidate) => candidate.id === input.task.currentAgentSessionId);
      if (!session) {
        throw new Error('Task current agent session ownership is inconsistent.');
      }
    } else {
      session = ownSessions.sort(byAge).at(-1);
    }
    if (session && (session.taskId !== input.task.id || session.iterationId !== input.iteration.id ||
        session.worktreeId !== input.worktree.id || session.role !== role ||
        (role === 'PRIMARY' && session.runtimeId !== input.task.runtimeId))) {
      throw new Error('Selected agent session does not belong to this task iteration.');
    }
    if (session && session.worktreePath !== input.worktree.worktreePath) {
      if (input.worktree.ownership !== 'EXTERNAL') throw new Error('Selected session checkout does not match this task.');
      // A reconnect changes future execution, never a historical session's cwd: the next turn starts a session.
      session = undefined;
    }
    const runtimeId =
      session?.runtimeId ??
      (role === 'PREVIEW' ? (input.settings.runtimeId ?? input.task.runtimeId) : input.task.runtimeId);
    if (input.settings.runtimeId && input.settings.runtimeId !== runtimeId) {
      throw new Error(
        `Task runtime ${runtimeId} cannot start work through ${input.settings.runtimeId}.`
      );
    }
    if (role === 'PRIMARY' && input.task.runtimeId !== runtimeId) {
      throw new Error('Selected agent session runtime does not match its task.');
    }
    const adapter = this.runtimes.require(runtimeId);
    // The turn's connection: admitted before anything starts, and a session's own to its end.
    const resolved = await this.resolveConnection(runtimeId, input.settings.connectionId);
    const admitted = await this.connections.admitTurn({
      runtimeId,
      ...(resolved ? { connectionId: resolved } : {}),
      taskId: input.task.id
    });
    admissions.push(() => admitted.release?.());
    const settings = withConnection(await this.validateSettings(
      adapter,
      withConnection({ ...input.settings, runtimeId }, admitted.connectionId),
      taskAttachments,
      input.mode
    ), admitted.connectionId);
    // A turn on another connection or account than its session's starts a new session, as a handoff does.
    const connectionMoved = Boolean(session && await this.connections.movesSession(session, admitted.connectionId));
    if (connectionMoved) session = undefined;
    await this.assertCapacity();

    if (!session) {
      const sessionId = input.createSessionId ?? randomUUID();
      // A session at a reconnected worktree or on another connection is another request than the iteration's first.
      const operationId = `task-session:${input.task.id}:${input.iteration.id}:${runtimeId}${input.worktree.ownership === 'EXTERNAL' || role === 'PREVIEW' || input.freshSession || connectionMoved ? `:${sessionId}` : ''}`;
      session = await this.taskRuntime.createTaskSession({
        id: sessionId,
        taskId: input.task.id,
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id,
        worktreePath: input.worktree.worktreePath,
        runtimeId,
        role,
        requestedSettings: settings,
        executionContext: taskExecutionContext({
          sessionId,
          operationId,
          worktree: input.worktree,
          settings,
          allowDynamicTools: clientToolSetForMode(input.mode) !== undefined,
          readOnly: input.mode === 'PREVIEW'
        }),
        operationId,
        ...(admitted.connectionId ? { connectionId: admitted.connectionId } : {}),
        ...(admitted.accountHash ? { accountHash: admitted.accountHash } : {})
      });
      await this.store.recordAgentSessionCreated(session);
    }
    if (
      session.taskId !== input.task.id ||
      session.iterationId !== input.iteration.id ||
      session.worktreeId !== input.worktree.id
    ) {
      throw new Error('Selected agent session does not belong to this task iteration.');
    }
    await this.assertBrowserDevSessionHistory(session, 'Selected session');
    await this.assertNoPendingInteractions(session.id);

    const activeSessionRun = await this.taskRuntime.getActiveRunForSession(session.id);
    if (activeSessionRun) {
      throw new Error(
        `Agent session ${session.id} already has active run ${activeSessionRun.id}.`
      );
    }
    const unresolvedRecoveryRun = (await this.taskRuntime.snapshot()).runs.find(
      (run) => run.sessionId === session!.id && run.status === 'RECOVERY_REQUIRED'
    );
    if (
      unresolvedRecoveryRun &&
      input.continuedFromRunId !== unresolvedRecoveryRun.id
    ) {
      throw new Error(
        `Agent session ${session.id} has unresolved recovery run ${unresolvedRecoveryRun.id}; close it or explicitly continue from it before another provider mutation.`
      );
    }

    if (session.runtimeId !== runtimeId) {
      throw new Error('Selected agent session runtime changed unexpectedly.');
    }
    const runId = input.runId ?? randomUUID();
    const run = await this.taskRuntime.createTaskRun({
      id: runId,
      taskId: input.task.id,
      iterationId: input.iteration.id,
      worktreeId: input.worktree.id,
      sessionId: session.id,
      mode: input.mode,
      prompt: input.prompt,
      generationKey: input.generationKey,
      requestedSettings: settings,
      beforeGitSnapshotId: input.beforeGitSnapshotId,
      retryOfRunId: input.retryOfRunId,
      continuedFromRunId: input.continuedFromRunId,
      instructionProfile: input.instructionProfile,
      clientToolGrants: clientToolGrantsForMode(input.mode),
      attachmentSelection: toAgentAttachmentSelectionFromRecords(taskAttachments),
      billing: admitted.billing,
      operationId: `task-run:${runId}`
    });
    // Recorded: a Disconnect now finds the run and stops it as Stop does.
    admitted.release?.();
    await this.store.recordAgentRunStarted(run);

    let attachments: AgentTurnAttachment[] = [];
    try {
      attachments = toAgentTurnAttachments(
        await this.store.prepareRunAttachments(run.id, input.task.id)
      );
      if (!session.providerSessionId) {
        const localSession = session;
        session = await adapter.createSession({
          runtimeId,
          localSessionId: session.id,
          taskId: input.task.id,
          iterationId: input.iteration.id,
          worktreeId: input.worktree.id,
          worktreePath: input.worktree.worktreePath,
          mode: input.mode,
          instructionProfile: input.instructionProfile,
          settings,
          attachments
        });
        assertSessionPostcondition(session, localSession, 'Created session');
        await this.assertBrowserDevSessionHistory(session, 'Created session');
      }
      const submitted = await this.startProviderTurn(
        adapter,
        run,
        session,
        input,
        settings,
        attachments
      );
      if (!submitted) {
        return (await this.taskRuntime.getRun(run.id)) ?? run;
      }
      return (await this.taskRuntime.getRun(run.id)) ?? run;
    } catch (error) {
      if (error instanceof AgentProviderSessionMissingError) {
        return this.replaceUndeliveredTaskTurn({
          adapter,
          sourceSession: session,
          sourceRun: run,
          input,
          settings,
          attachmentRecords: taskAttachments,
          attachments,
          error,
          billing: admitted.billing
        });
      }
      // A provider that refused the connection: the connection says so, and the turn ends in its words.
      const refusal = connectionRefusalOf(error);
      const failure = refusal
        ? await this.connections.turnRefused({ runtimeId, ...(admitted.connectionId ? { connectionId: admitted.connectionId } : {}), reason: refusal, taskId: input.task.id })
        : error;
      await this.recordStartFailure(run, failure);
      throw failure;
    }
  }

  startReview(input: StartOrchestratedReview): Promise<RunRecord> {
    const operation = this.startQueue.then(() => this.startReviewSerially(input));
    this.startQueue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  private async startReviewSerially(
    input: StartOrchestratedReview
  ): Promise<RunRecord> {
    this.assertProviderStartupAvailable();
    const sourceSession = input.sourceRun ? await this.requireSession(input.sourceRun.sessionId) : undefined;
    if (input.sourceRun && input.sourceRun.runtimeId !== sourceSession?.runtimeId) {
      throw new Error('Review source runtime ownership is inconsistent.');
    }
    const reviewRuntimeId = input.settings.runtimeId ?? sourceSession?.runtimeId ?? input.task.runtimeId;
    const adapter = this.runtimes.require(reviewRuntimeId);
    const reviewConnectionId = await this.resolveConnection(reviewRuntimeId, input.settings.connectionId);
    const reviewSupport = projectAgentExecutionSupport(
      await adapter.capabilities(),
      'REVIEW'
    );
    if (!reviewSupport.supported) throw new Error(reviewSupport.reason);
    const selectedIds = input.sourceRun?.attachmentSelection.map((file) => file.attachmentId) ?? input.task.initialAttachmentIds;
    if (!selectedIds) throw new Error('Review attachment selection is missing.');
    const taskAttachments = (await this.store.getTaskAttachments(input.task.id)).filter((file) => selectedIds.includes(file.id));
    const settings = withConnection(await this.validateSettings(
      adapter,
      withConnection({ ...input.settings, runtimeId: reviewRuntimeId }, reviewConnectionId),
      taskAttachments
    ), reviewConnectionId);
    await this.assertCapacity();
    const preflightAttachments = toAgentTurnAttachments(
      await this.store.verifyTaskAttachments(input.task.id, selectedIds)
    );
    const reviewSessionId = randomUUID();
    const reviewSessionOperationId =
      `review-session:${input.task.id}:${reviewSessionId}`;
    const prompt = buildAgentReviewPrompt({
      userContext: await readTaskUserContext(this.store, input.task.id),
      task: input.task,
      worktree: input.worktree,
      target: input.target,
      previousReview: input.previousReview,
      changeIndex: input.reviewedCode?.changeIndex
    });
    const executionContext = await this.buildReadOnlyCheckoutContext(reviewRuntimeId, {
      sessionId: reviewSessionId,
      checkout: { path: input.worktree.worktreePath, kind: 'WORKTREE', worktreeId: input.worktree.id },
      modelSettings: settings,
      clientOperationId: reviewSessionOperationId,
      attachments: preflightAttachments
    });
    const runId = input.runId ?? randomUUID();
    const prepared = await this.prepareTurn({
      sessionId: reviewSessionId,
      runId,
      owner: { kind: 'TASK', taskId: input.task.id },
      scope: {
        kind: 'TASK',
        taskId: input.task.id,
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id
      },
      runtimeId: reviewRuntimeId,
      model: settings.model ?? reviewRuntimeId,
      purpose: 'TASK_REVIEW',
      generationKey: input.generationKey ?? input.beforeGitSnapshotId ?? runId,
      executionContext,
      prompt,
      priority: 'TASK_FOREGROUND',
      clientOperationId: `review-run:${input.task.id}:${runId}`,
      createdAt: new Date().toISOString(),
      role: 'REVIEW',
      parentSessionId: sourceSession?.id,
      taskContext: {
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id,
        worktreePath: input.worktree.worktreePath
      },
      taskDetails: {
        continuedFromRunId: input.sourceRun?.id,
        beforeGitSnapshotId: input.beforeGitSnapshotId,
        eventCount: 0
      },
      taskReviewTarget: input.target,
      attachmentSelection: toAgentAttachmentSelection(preflightAttachments)
    });
    const reviewedTree = input.reviewedCode?.tree;
    return this.startPreparedTaskReadOnlyTurn(prepared, {
      startOperationId: `review-start:${prepared.run.id}`,
      unconfirmedReason: 'It is not clear whether the review started. Run it again.',
      // Recorded before the provider is asked, so even a review that ends at once finds the code it read.
      ...(reviewedTree
        ? {
            recordStart: (run: RunRecord) => this.store.appendEvent(
              createDomainEvent({
                type: 'REVIEW_SNAPSHOT_RECORDED',
                taskId: run.taskId,
                iterationId: run.iterationId,
                runId: run.id,
                worktreeId: run.worktreeId,
                source: 'git',
                payload: { reviewRunId: run.id, tree: reviewedTree }
              })
            )
          }
        : {}),
      attachments: async () => toAgentTurnAttachments(
        await this.store.prepareRunAttachments(prepared.run.id, input.task.id)
      )
    });
  }

  /**
   * Starts one side question on the shared read-only lane: a fresh SIDE session on the
   * task's own runtime and model, reading either the live worktree or a read-only
   * snapshot of it, so the repository comparison applies to the checkout it reads.
   */
  startSideQuestion(input: StartOrchestratedSideQuestion): Promise<RunRecord> {
    const operation = this.startQueue.then(() => this.startSideQuestionSerially(input));
    this.startQueue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  private async startSideQuestionSerially(
    input: StartOrchestratedSideQuestion
  ): Promise<RunRecord> {
    this.assertProviderStartupAvailable();
    if (input.task.kind !== 'NORMAL' || input.worktree.taskId !== input.task.id) {
      throw new Error('A side question requires its task worktree.');
    }
    if (input.snapshotPath !== undefined && !this.options.ownsReadOnlySnapshot?.(input.snapshotPath)) {
      throw new Error('A side question can read only a Task Monki read-only snapshot of its worktree.');
    }
    // The question runs on the runtime its request names, the task's by default.
    const runtimeId = input.settings.runtimeId ?? input.task.runtimeId;
    const adapter = this.runtimes.require(runtimeId);
    const support = projectAgentExecutionSupport(await adapter.capabilities(), 'SIDE_QUESTION');
    if (!support.supported) throw new Error(support.reason);
    const connectionId = await this.resolveConnection(runtimeId, input.settings.connectionId);
    const settings = withConnection(
      await this.validateSettings(adapter, withConnection({ ...input.settings, runtimeId }, connectionId)),
      connectionId
    );
    await this.assertCapacity();
    const sessionId = input.sessionId;
    if (await this.runtimeStore.getSession(sessionId)) {
      throw new Error('Each side question needs a new session.');
    }
    const executionContext = await this.buildReadOnlyCheckoutContext(runtimeId, {
      sessionId,
      checkout: input.snapshotPath
        ? { path: input.snapshotPath, kind: 'WORKTREE_SNAPSHOT', worktreeId: input.worktree.id }
        : { path: input.worktree.worktreePath, kind: 'WORKTREE', worktreeId: input.worktree.id },
      modelSettings: settings,
      clientOperationId: `side-question-session:${input.task.id}:${sessionId}`,
      attachments: []
    });
    const prepared = await this.prepareTurn({
      sessionId,
      runId: input.runId,
      owner: { kind: 'TASK', taskId: input.task.id },
      scope: {
        kind: 'TASK',
        taskId: input.task.id,
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id
      },
      runtimeId,
      model: settings.model ?? runtimeId,
      purpose: 'TASK_SIDE_QUESTION',
      generationKey: input.runId,
      executionContext,
      prompt: input.prompt,
      priority: 'TASK_FOREGROUND',
      clientOperationId: `side-question-run:${input.task.id}:${input.runId}`,
      createdAt: new Date().toISOString(),
      role: 'SIDE',
      taskContext: {
        iterationId: input.iteration.id,
        worktreeId: input.worktree.id,
        worktreePath: input.worktree.worktreePath
      },
      taskDetails: { eventCount: 0 },
      attachmentSelection: []
    });
    this.sideAnswerRuns.add(prepared.run.id);
    try {
      return await this.startPreparedTaskReadOnlyTurn(prepared, {
        startOperationId: `side-question-start:${prepared.run.id}`,
        unconfirmedReason: 'It is not clear whether the question was sent. Ask again.',
        attachments: async () => []
      });
    } catch (error) {
      this.sideAnswerRuns.delete(prepared.run.id);
      this.takeSideAnswerStream(prepared.run.id);
      throw error;
    }
  }

  /** Publishes a prepared read-only Task turn to its Task owner, then delivers it. */
  private async startPreparedTaskReadOnlyTurn(
    prepared: PreparedAgentRuntimeTurn,
    options: {
      startOperationId: string;
      unconfirmedReason: string;
      /** Task facts recorded with the run's start, before the provider is asked. */
      recordStart?: (run: RunRecord) => Promise<void>;
      attachments: () => Promise<AgentTurnAttachment[]>;
    }
  ): Promise<RunRecord> {
    const session = await this.taskRuntime.getAgentSession(prepared.session.id);
    const run = await this.taskRuntime.getRun(prepared.run.id);
    if (!session || !run) {
      throw new Error('The prepared read-only turn did not project into its Task owner.');
    }
    await this.store.recordAgentSessionCreated(session);
    await this.store.recordAgentRunStarted(run);
    try {
      // Inside the start, so a fact that cannot be recorded fails the start like its attachments.
      await options.recordStart?.(run);
      await this.startPreparedTurnNow(
        prepared.queueEntry.id,
        options.startOperationId,
        await options.attachments()
      );
      return (await this.taskRuntime.getRun(prepared.run.id)) ?? run;
    } catch (error) {
      await this.runtimeTurnEventQueue;
      const canonical = await this.runtimeStore.getRun(prepared.run.id);
      if (canonical?.status === 'RECOVERY_REQUIRED') {
        await this.processRuntimeTurnEvent({
          type: 'RECOVERY_REQUIRED',
          runId: canonical.id,
          ...(canonical.providerTurnId
            ? { providerTurnId: canonical.providerTurnId }
            : {}),
          reason: canonical.terminalReason ?? options.unconfirmedReason,
          observedAt: canonical.lastEventAt ?? new Date().toISOString()
        });
        throw error;
      }
      const projected = (await this.taskRuntime.getRun(prepared.run.id)) ?? run;
      await this.recordStartFailure(projected, error);
      if (canonical && isTerminalRuntimeRun(canonical.status)) {
        await this.finishRuntimeTurn(canonical.id);
      }
      throw error;
    }
  }

  async steerRun(runId: string, instruction: string, clientMessageId: string = randomUUID()): Promise<void> {
    this.assertProviderStartupAvailable();
    const prompt = instruction.trim();
    if (!prompt) {
      throw new Error('An instruction is required.');
    }
    const run = await this.taskRuntime.getRun(runId);
    if (!run?.providerTurnId || run.status !== 'RUNNING') {
      throw new Error('Only the current running turn can accept an instruction.');
    }
    const session = await this.requireSession(run.sessionId);
    this.assertRunRuntimeOwnership(run, session);
    const adapter = this.runtimes.require(session.runtimeId);
    const capabilities = await adapter.capabilities();
    if (this.options.allowNetworkAccess === false) {
      assertBrowserDevRuntimeIsolation(adapter.descriptor, capabilities);
    }
    const steeringSupport = projectAgentExecutionSupport(
      capabilities,
      'ACTIVE_TURN_STEERING'
    );
    if (!session.providerSessionId || !steeringSupport.supported || !adapter.steerTurn) {
      throw new Error(
        steeringSupport.supported
          ? 'This agent takes no messages while it works. Queue the message instead.'
          : steeringSupport.reason
      );
    }
    try {
      await adapter.steerTurn({
        session: {
          localSessionId: session.id,
          providerSessionId: session.providerSessionId
        },
        providerTurnId: run.providerTurnId,
        prompt,
        clientMessageId
      });
    } catch (error) {
      if (error instanceof AgentMutationAmbiguousError) {
        await this.recordAmbiguousMutation(run, error);
      }
      throw error;
    }
  }

  /**
   * The session's provider process up and the session loaded, ahead of a person's next turn:
   * only where its runtime warms sessions and has a process slot free. Whether it ran.
   */
  async warmSession(runtimeId: string, sessionId: string): Promise<boolean> {
    const adapter = this.runtimes.require(runtimeId);
    return adapter.warmSession ? adapter.warmSession(sessionId) : false;
  }

  /**
   * `reason`: why a read-only turn is stopped, which its record then says once it ends, in place
   * of the provider's word for a stop.
   */
  async interruptRun(runId: string, reason?: string): Promise<void> {
    this.assertProviderStartupAvailable();
    let run = await this.taskRuntime.getRun(runId);
    if (!run) {
      return;
    }
    const canonical = await this.runtimeStore.getRun(run.id);
    if (canonical && isTaskReadOnlyTurnPurpose(canonical.purpose)) {
      if (reason && !isTerminalRuntimeRun(canonical.status)) this.readOnlyStopReasons.set(run.id, reason);
      const interrupted = await this.interruptTurn(
        run.id,
        reason ?? (canonical.purpose === 'TASK_SIDE_QUESTION' ? 'The question was stopped.' : 'The review was canceled.'),
        `cancel-shared-review:${run.id}`
      );
      if (interrupted.status === 'RECOVERY_REQUIRED') {
        // Provider adapters publish recovery only after their process boundary
        // is settled. Do not synthesize that event from a failed interrupt:
        // the provider may still be able to change the repository.
        await this.runtimeTurnEventQueue;
        return;
      }
      if (isTerminalRuntimeRun(interrupted.status)) {
        await this.runtimeTurnEventQueue;
        const latest = (await this.runtimeStore.getRun(interrupted.id)) ?? interrupted;
        const projected = await this.store.getRun(run.id);
        if (
          latest.repositoryIntegrity?.status === 'PENDING' ||
          (projected && !isTerminalRuntimeRun(projected.status))
        ) {
          await this.processRuntimeTurnEvent({
            type: 'TERMINAL',
            runId: latest.id,
            providerTurnId: latest.providerTurnId ?? latest.id,
            status:
              latest.status === 'COMPLETED'
                ? 'completed'
                : latest.status === 'INTERRUPTED'
                  ? 'interrupted'
                  : 'failed',
            ...(latest.terminalReason
              ? { error: latest.terminalReason }
              : {}),
            completedAt: latest.endedAt ?? new Date().toISOString()
          });
        }
      }
      return;
    }
    if (isTerminalRuntimeRun(run.status)) return;
    if (run.status === 'RECOVERY_REQUIRED') {
      await this.resolveRecoveryRun(
        run,
        'You ended this run.'
      );
      return;
    }
    if (run.status === 'QUEUED') {
      const canonical = await this.runtimeStore.getRun(run.id);
      if (
        canonical?.owner.kind === 'TASK' &&
        canonical.status === 'QUEUED' &&
        canonical.delivery === 'NOT_SENT'
      ) {
        const terminalReason = 'Canceled before the agent started.';
        const interrupted = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
          createDomainEvent({
            type: 'AGENT_RUN_INTERRUPTED',
            taskId: run.taskId,
            iterationId: run.iterationId,
            runId: run.id,
            worktreeId: run.worktreeId,
            agentSessionId: run.sessionId,
            source: 'ui',
            payload: { terminalReason }
          }),
          ['QUEUED'],
          `cancel-unsent:${run.id}`
        );
        if (interrupted) {
          this.events.emit({
            type: 'run.terminal',
            taskId: run.taskId,
            iterationId: run.iterationId,
            runId: run.id,
            worktreeId: run.worktreeId,
            payload: { status: 'interrupted', terminalReason },
            at: new Date().toISOString()
          });
          return;
        }
      }
      run = (await this.taskRuntime.getRun(run.id)) ?? run;
      if (isTerminalRuntimeRun(run.status)) return;
    }
    if (canonical?.delivery === 'SENDING' || !run.providerTurnId) {
      throw new HostError(
        'BUSY',
        'The agent is still starting. Stop it again in a moment.',
        true
      );
    }
    const session = await this.taskRuntime.getAgentSession(run.sessionId);
    if (!session) {
      throw new Error(`Agent session not found: ${run.sessionId}`);
    }
    this.assertRunRuntimeOwnership(run, session);
    const adapter = this.runtimes.require(session.runtimeId);
    const capabilities = await adapter.capabilities();
    if (this.options.allowNetworkAccess === false) {
      assertBrowserDevRuntimeIsolation(adapter.descriptor, capabilities);
    }
    if (
      !session.providerSessionId ||
      capabilities.turnInterruption.maturity === 'unsupported' ||
      !adapter.interruptTurn
    ) {
      throw new Error('This agent cannot be stopped now.');
    }
    // A turn that ended while this Stop was on its way needs no stop and no error: the person wanted
    // it to end, and it did. A run that changed otherwise, as to recovery, is stopped as it now is.
    const stopping = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
      createDomainEvent({
        type: 'CANCEL_REQUESTED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'ui',
        payload: {}
      }),
      ACTIVE_RUN_STATUSES,
      `cancel-requested:${run.id}`
    );
    if (!stopping) {
      const latest = await this.taskRuntime.getRun(run.id);
      return latest && !isTerminalRuntimeRun(latest.status) ? this.interruptRun(runId, reason) : undefined;
    }
    try {
      await adapter.interruptTurn({
        session: {
          localSessionId: session.id,
          providerSessionId: session.providerSessionId
        },
        providerTurnId: run.providerTurnId
      });
    } catch (error) {
      if (error instanceof AgentMutationAmbiguousError) {
        await this.recordAmbiguousMutation(run, error);
        throw error;
      }
      const latest = await this.taskRuntime.getRun(run.id);
      if (latest && isTerminalRuntimeRun(latest.status)) return;
      throw error;
    }
  }

  async respondToInteraction(
    input: RespondToInteractionRequest
  ): Promise<InteractionRequestRecord> {
    this.assertProviderStartupAvailable();
    if (this.options.allowNetworkAccess === false) {
      const interaction = await this.taskRuntime.getInteractionRequest(input.interactionRequestId);
      if (interaction?.taskId === input.taskId && interaction.runId === input.runId) {
        const adapter = this.runtimes.require(interaction.runtimeId);
        assertBrowserDevRuntimeIsolation(
          adapter.descriptor,
          await adapter.capabilities()
        );
      }
      if (
        interaction?.taskId === input.taskId &&
        interaction.runId === input.runId &&
        interaction.type !== 'USER_INPUT' &&
        input.decision.action !== 'DECLINE' &&
        input.decision.action !== 'DECLINE_FOR_SESSION' &&
        input.decision.action !== 'CANCEL'
      ) {
        throw new Error(
          `${BROWSER_DEV_BOUNDARY_MESSAGE} Unexpected provider approval requests can only be declined or canceled.`
        );
      }
    }
    return this.interactions.respond(input);
  }

  async resolveRecoveryRunForReplacement(runId: string): Promise<void> {
    this.assertProviderStartupAvailable();
    const run = await this.taskRuntime.getRun(runId);
    if (!run || run.status !== 'RECOVERY_REQUIRED') return;
    await this.resolveRecoveryRun(
      run,
      'You continued without this run.'
    );
  }

  async shutdown(): Promise<void> {
    for (const dispose of this.disposeRuntimeTurnListeners.splice(0)) dispose();
    await this.refusalWork;
    this.runtimeTurnListeners.clear();
    this.sideAnswerRuns.clear();
    this.readOnlyStopReasons.clear();
    for (const runId of [...this.sideAnswerStreams.keys()]) this.takeSideAnswerStream(runId);
    await this.runtimeTurnEventQueue;
    await this.runtimes.shutdownAll();
  }

  /** Proposal acceptance uses the same observed repository boundary as other analysis turns. */
  async assertPreviewRepositoryUnchanged(runId: string): Promise<void> {
    const run = await this.runtimeStore.getRun(runId);
    if (!run || run.purpose !== 'TASK_PREVIEW') throw new Error('The Preview analysis run is unavailable.');
    const session = await this.runtimeStore.getSession(run.sessionId);
    const before = run.repositoryIntegrity?.beforeFingerprint;
    if (!session || !before) throw new Error('The files could not be checked. Ask the agent again.');
    if (await inspectReadOnlyRepositoryState(session.executionContext) !== before) {
      throw new Error('Files changed while the Preview agent worked. Look at the changes, then ask again.');
    }
  }

  /**
   * Ordinary task adapters publish terminal events; verify Preview before its queue advances.
   * Returns why the worktree is not verified unchanged, after failing the run, or nothing when
   * it is unchanged.
   */
  async verifyPreviewRepositoryBoundary(runId: string): Promise<string | undefined> {
    const run = await this.runtimeStore.getRun(runId);
    if (!run || run.purpose !== 'TASK_PREVIEW' || !isTerminalRuntimeRun(run.status)) return undefined;
    const completedAt = run.endedAt ?? run.lastEventAt ?? run.createdAt;
    await this.verifyReadOnlyRuntimeBoundary({
      type: 'TERMINAL', runId, providerTurnId: run.providerTurnId ?? run.id,
      status: run.status === 'COMPLETED' ? 'completed' : run.status === 'INTERRUPTED' ? 'interrupted' : 'failed',
      completedAt
    });
    const verified = await this.runtimeStore.getRun(runId);
    if (!verified || verified.repositoryIntegrity?.status === 'UNCHANGED') return undefined;
    const reason = verified.repositoryIntegrity?.detail ??
      'Task Monki could not check that the agent only read files.';
    // An earlier check can have recorded the violation without failing the run.
    if (verified.status !== 'FAILED') await this.failRuntimeRunAfterIntegrityViolation(verified, reason, completedAt);
    return reason;
  }

  private async startProviderTurn(
    adapter: AgentRuntimeAdapter,
    run: RunRecord,
    session: AgentSessionRecord,
    input: StartOrchestratedTurn,
    settings: AgentExecutionSettings,
    attachments: AgentTurnAttachment[]
  ): Promise<boolean> {
    assertAgentTurnAttachmentSelection(run.attachmentSelection, attachments);
    if (!(await this.claimTaskTurnSubmission(run.id))) return false;
    if (input.mode === 'PREVIEW') {
      const runtimeSession = (await this.runtimeStore.getSession(session.id))!;
      const beforeFingerprint = await inspectReadOnlyRepositoryState(runtimeSession.executionContext);
      if (!beforeFingerprint) throw new Error('The Preview analysis has no verifiable repository.');
      // A resumed provider session can record activity for this run while the repository is
      // inspected; the baseline is independent of that, so it is written to the latest revision.
      for (let attempt = 1; ; attempt++) {
        const runtimeRun = (await this.runtimeStore.getRun(run.id))!;
        try {
          await this.runtimeStore.updateRun(run.id, runtimeRun.recordRevision, {
            repositoryIntegrity: { status: 'PENDING', beforeFingerprint }
          }, `preview-repository-before:${run.id}`);
          break;
        } catch (error) {
          const latest = await this.runtimeStore.getRun(run.id);
          if (attempt >= 3 || !latest || latest.recordRevision === runtimeRun.recordRevision) throw error;
        }
      }
    }
    await adapter.startTurn({
      localRunId: run.id,
      session: {
        localSessionId: session.id,
        providerSessionId: session.providerSessionId
      },
      mode: input.mode,
      prompt: input.prompt,
      instructionProfile: input.instructionProfile,
      attachments,
      settings
    });
    return true;
  }

  private async claimTaskTurnSubmission(runId: string): Promise<boolean> {
    const current = await this.runtimeStore.getRun(runId);
    if (!current || current.owner.kind !== 'TASK') {
      throw new Error(`Task agent runtime run not found: ${runId}`);
    }
    if (isTerminalRuntimeRun(current.status)) return false;
    if (current.status !== 'QUEUED' || current.delivery !== 'NOT_SENT') {
      throw new Error(
        `Task turn cannot begin provider submission from ${current.status}/${current.delivery}.`
      );
    }
    const startedAt = new Date().toISOString();
    try {
      await this.runtimeStore.updateRun(
        current.id,
        current.recordRevision,
        {
          status: 'STARTING',
          delivery: 'SENDING',
          startedAt,
          lastEventAt: startedAt
        },
        `task-turn-send-intent:${current.id}`
      );
      return true;
    } catch (error) {
      const latest = await this.runtimeStore.getRun(current.id);
      if (latest && isTerminalRuntimeRun(latest.status)) return false;
      throw error;
    }
  }

  private async replaceUndeliveredTaskTurn(input: {
    adapter: AgentRuntimeAdapter;
    sourceSession: AgentSessionRecord;
    sourceRun: RunRecord;
    input: StartOrchestratedTurn;
    settings: AgentExecutionSettings;
    attachmentRecords: readonly TaskAttachmentRecord[];
    attachments: AgentTurnAttachment[];
    error: AgentProviderSessionMissingError;
    billing: ConnectionBilling;
  }): Promise<RunRecord> {
    const current = (await this.taskRuntime.getRun(input.sourceRun.id)) ?? input.sourceRun;
    if (
      current.providerTurnId ||
      current.status === 'RECOVERY_REQUIRED' ||
      !ACTIVE_RUN_STATUSES.includes(current.status)
    ) {
      throw input.error;
    }
    await this.taskRuntime.updateRun(
      current.id,
      {
        status: 'FAILED',
        terminalReason: `${input.adapter.descriptor.displayName} could not continue the earlier conversation, so a new one started.`
      },
      `missing-provider-session-run:${current.id}`
    );

    const replacementSessionId = randomUUID();
    const replacementSessionOperation =
      `replacement-session:${input.sourceSession.id}:${current.id}`;
    let replacementSession = await this.taskRuntime.createTaskSession({
      id: replacementSessionId,
      taskId: input.input.task.id,
      iterationId: input.input.iteration.id,
      worktreeId: input.input.worktree.id,
      worktreePath: input.input.worktree.worktreePath,
      runtimeId: input.sourceSession.runtimeId,
      role: input.sourceSession.role,
      requestedSettings: input.settings,
      parentSessionId: input.sourceSession.id,
      forkedFromSessionId:
        input.error.operation === 'thread/fork' && input.adapter.forkSession
          ? input.sourceSession.id
          : undefined,
      executionContext: taskExecutionContext({
        sessionId: replacementSessionId,
        operationId: replacementSessionOperation,
        worktree: input.input.worktree,
        settings: input.settings,
        allowDynamicTools: clientToolSetForMode(input.input.mode) !== undefined,
        readOnly: input.input.mode === 'PREVIEW'
      }),
      operationId: replacementSessionOperation,
      // The replacement keeps its session's connection and account.
      ...(input.sourceSession.connectionId ? { connectionId: input.sourceSession.connectionId } : {}),
      ...(input.sourceSession.accountHash ? { accountHash: input.sourceSession.accountHash } : {})
    });
    await this.store.recordAgentSessionCreated(replacementSession);

    const replacementRun = await this.taskRuntime.createTaskRun({
      id: randomUUID(),
      taskId: input.input.task.id,
      iterationId: input.input.iteration.id,
      worktreeId: input.input.worktree.id,
      sessionId: replacementSession.id,
      mode: input.input.mode,
      prompt: input.input.prompt,
      generationKey: input.input.generationKey,
      requestedSettings: input.settings,
      beforeGitSnapshotId: input.input.beforeGitSnapshotId,
      retryOfRunId: current.id,
      continuedFromRunId: input.input.continuedFromRunId,
      instructionProfile: input.input.instructionProfile,
      clientToolGrants: clientToolGrantsForMode(input.input.mode),
      attachmentSelection: toAgentAttachmentSelectionFromRecords(
        input.attachmentRecords
      ),
      billing: input.billing,
      operationId: `replacement-run:${current.id}`
    });
    await this.store.recordAgentRunStarted(replacementRun);

    try {
      const replacementAttachments = toAgentTurnAttachments(
        await this.store.prepareRunAttachments(
          replacementRun.id,
          input.input.task.id
        )
      );
      if (
        input.error.operation === 'thread/fork' &&
        input.adapter.forkSession &&
        input.sourceSession.providerSessionId
      ) {
        try {
          replacementSession = await input.adapter.forkSession({
            sourceSession: {
              localSessionId: input.sourceSession.id,
              providerSessionId: input.sourceSession.providerSessionId
            },
            localSessionId: replacementSession.id,
            settings: input.settings,
            attachments: replacementAttachments
          });
        } catch (forkError) {
          if (!(forkError instanceof AgentProviderSessionMissingError)) throw forkError;
          replacementSession = await input.adapter.createSession({
            runtimeId: replacementSession.runtimeId,
            localSessionId: replacementSession.id,
            taskId: replacementSession.taskId,
            iterationId: replacementSession.iterationId,
            worktreeId: replacementSession.worktreeId,
            worktreePath: replacementSession.worktreePath,
            mode: input.input.mode,
            instructionProfile: input.input.instructionProfile,
            settings: input.settings,
            attachments: replacementAttachments
          });
        }
      } else {
        replacementSession = await input.adapter.createSession({
          runtimeId: replacementSession.runtimeId,
          localSessionId: replacementSession.id,
          taskId: replacementSession.taskId,
          iterationId: replacementSession.iterationId,
          worktreeId: replacementSession.worktreeId,
          worktreePath: replacementSession.worktreePath,
          mode: input.input.mode,
          instructionProfile: input.input.instructionProfile,
          settings: input.settings,
          attachments: replacementAttachments
        });
      }
      await this.taskRuntime.updateAgentSession(
        replacementSession.id,
        {
          relationshipDetail: `${input.adapter.descriptor.displayName} replaced session ${input.sourceSession.id} after ${input.error.operation} proved that the old provider session could not be used.`
        },
        `replacement-session-detail:${replacementSession.id}`
      );
      assertSessionPostcondition(
        replacementSession,
        await this.requireSession(replacementSession.id),
        'Replacement session'
      );
      await this.assertBrowserDevSessionHistory(
        replacementSession,
        'Replacement session'
      );
      await this.startProviderTurn(
        input.adapter,
        replacementRun,
        replacementSession,
        input.input,
        input.settings,
        replacementAttachments
      );
      return (await this.taskRuntime.getRun(replacementRun.id)) ?? replacementRun;
    } catch (replacementError) {
      await this.recordStartFailure(replacementRun, replacementError);
      throw replacementError;
    }
  }

  private async validateSettings(
    adapter: AgentRuntimeAdapter,
    settings: AgentExecutionSettings,
    attachments: readonly Pick<
      AgentAttachmentSelection,
      'kind' | 'mediaType' | 'byteCount' | 'sha256'
    >[] = [],
    mode?: AgentRunMode
  ): Promise<AgentExecutionSettings> {
    if (this.options.allowNetworkAccess === false) {
      const capabilities = await adapter.capabilities();
      assertBrowserDevRuntimeIsolation(adapter.descriptor, capabilities);
      // Names the reason instead of the approval policy the person cannot change.
      if (mode === 'PREVIEW') throw new Error(BROWSER_DEV_PREVIEW_AGENT_MESSAGE);
    }
    const resolved = await adapter.resolveExecution({ settings, attachments });
    const resolvedSettings = resolved.settings;
    if (resolvedSettings.runtimeId !== adapter.descriptor.id) {
      throw new Error(
        `Runtime ${adapter.descriptor.id} returned execution settings for ${String(resolvedSettings.runtimeId)}.`
      );
    }
    if (this.options.allowNetworkAccess === false) {
      this.assertBrowserDevSettings(resolvedSettings, 'Requested run');
    }
    if (mode === 'DESIGN') {
      const support = projectAgentExecutionSupport(
        await adapter.capabilities(),
        'DESIGN',
        {
          model: resolved.model,
          allowCandidateDesignModel: this.options.allowCandidateDesignModels
        }
      );
      if (!support.supported) throw new Error(support.reason);
    }
    return resolvedSettings;
  }

  /**
   * Browser development publishes a loopback credential after service
   * initialization. Persisted turns must therefore be made terminal before
   * the provider starts or resumes any thread; checking only newly submitted
   * turns leaves a cold-start recovery bypass.
   */
  private async terminalizeUnsafePersistedRuns(
    unsafeRuntimeIds: ReadonlySet<string> = new Set()
  ): Promise<number> {
    const snapshot = await this.taskRuntime.snapshot();
    let terminalized = 0;
    const sessions = new Map(snapshot.agentSessions.map((session) => [session.id, session]));
    const latestSettingsObservations = new Map<
      string,
      (typeof snapshot.agentSettingsObservations)[number]
    >();
    for (const observation of snapshot.agentSettingsObservations) {
      const current = latestSettingsObservations.get(observation.sessionId);
      if (
        !current ||
        observation.observedAt > current.observedAt
      ) {
        latestSettingsObservations.set(observation.sessionId, observation);
      }
    }
    for (const run of snapshot.runs.filter((candidate) =>
      RECOVERABLE_RUN_STATUSES.includes(candidate.status)
    )) {
      const runViolations = browserDevSettingsViolations(run.requestedSettings).map(
        (violation) => `run ${violation}`
      );
      if (run.observedSettings) {
        runViolations.push(
          ...browserDevSettingsViolations(run.observedSettings).map(
            (violation) => `run observed settings ${violation}`
          )
        );
      }
      if (
        snapshot.interactionRequests.some(
          (interaction) =>
            interaction.runId === run.id &&
            interaction.type !== 'USER_INPUT' &&
            (interaction.status === 'PENDING' || interaction.status === 'RESPONDING')
        )
      ) {
        runViolations.push('run has a persisted provider approval request');
      }
      const session = sessions.get(run.sessionId);
      const sessionViolations = session
        ? [
            ...browserDevSettingsViolations(session.requestedSettings).map(
              (violation) => `session ${violation}`
            ),
            ...(session.observedSettings
              ? browserDevSettingsViolations(session.observedSettings).map(
                  (violation) => `session observed settings ${violation}`
                )
              : [])
          ]
        : [];
      const latestObservation = latestSettingsObservations.get(run.sessionId);
      const observationViolations = latestObservation
        ? browserDevSettingsViolations(latestObservation.settings).map(
            (violation) => `latest settings observation ${violation}`
          )
        : [];
      const violations = [
        ...new Set([
          ...(unsafeRuntimeIds.has(run.runtimeId)
            ? [`runtime ${run.runtimeId} does not attest the browser development isolation boundary`]
            : []),
          ...runViolations,
          ...sessionViolations,
          ...observationViolations
        ])
      ];
      if (violations.length === 0) continue;

      const reason = `${BROWSER_DEV_BOUNDARY_MESSAGE} The persisted run was not resumed because of: ${violations.join(', ')}.`;
      const finalArtifact = await this.taskRuntime.writeFinalArtifact(
        run.taskId,
        run.id,
        `# Agent turn blocked at startup\n\n${reason}\n`,
        `browser-boundary-final:${run.id}`
      );
      await this.taskRuntime.applyTaskRuntimeEvent(
        createDomainEvent({
          type: 'AGENT_RUN_FAILED',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'process',
          payload: {
            error: reason,
            terminalReason: reason,
            finalArtifactId: finalArtifact.id,
            securityBoundary: 'BROWSER_DEV'
          }
        }),
        `browser-boundary-failed:${run.id}`
      );
      for (const interaction of snapshot.interactionRequests.filter(
        (candidate) =>
          candidate.runId === run.id &&
          (candidate.status === 'PENDING' || candidate.status === 'RESPONDING')
      )) {
        await this.taskRuntime.transitionInteractionRequest(interaction.id, interaction.status, {
          status: 'STALE',
          resolution: { reason },
          resolvedAt: new Date().toISOString()
        }, `browser-boundary-interaction:${interaction.id}`);
      }
      if (session) {
        await this.taskRuntime.updateAgentSession(
          session.id,
          { status: 'NOT_LOADED' },
          `browser-boundary-session:${session.id}`
        );
      }
      this.events.emit({
        type: 'run.terminal',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: { status: 'failed', error: reason, finalArtifactId: finalArtifact.id },
        at: new Date().toISOString()
      });
      terminalized += 1;
    }
    return terminalized;
  }

  private async classifyBrowserRuntimeIsolation(): Promise<{
    safeRuntimeIds: string[];
    unsafeRuntimeIds: Set<string>;
  }> {
    const safeRuntimeIds: string[] = [];
    const unsafeRuntimeIds = new Set<string>();
    await Promise.all(
      this.runtimes.list().map(async (adapter) => {
        try {
          assertBrowserDevRuntimeIsolation(
            adapter.descriptor,
            await adapter.capabilities()
          );
          safeRuntimeIds.push(adapter.descriptor.id);
        } catch {
          unsafeRuntimeIds.add(adapter.descriptor.id);
        }
      })
    );
    return { safeRuntimeIds, unsafeRuntimeIds };
  }

  private assertBrowserDevSettings(
    settings: AgentExecutionSettings,
    subject: string
  ): void {
    if (this.options.allowNetworkAccess !== false) return;
    assertBrowserDevSettingsSafe(settings, subject);
  }

  private assertProviderStartupAvailable(): void {
    if (this.options.providerStartupDisabledReason) {
      throw new Error(this.options.providerStartupDisabledReason);
    }
  }

  private async assertBrowserDevSessionHistory(
    session: AgentSessionRecord,
    subject: string
  ): Promise<void> {
    if (this.options.allowNetworkAccess !== false) return;
    this.assertBrowserDevSettings(session.requestedSettings, subject);
    if (session.observedSettings) {
      this.assertBrowserDevSettings(session.observedSettings, `${subject} observed settings`);
    }
    const snapshot = await this.taskRuntime.snapshot();
    const latestObservation = snapshot.agentSettingsObservations.find(
      (observation) => observation.sessionId === session.id
    );
    if (latestObservation) {
      this.assertBrowserDevSettings(
        latestObservation.settings,
        `${subject} latest settings observation`
      );
    }
  }

  private async assertCapacity(): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    const activeRunCount = snapshot.runs.filter((run) => holdsTurn(run.status)).length;
    if (activeRunCount >= MAX_CONCURRENT_TURNS) {
      throw new TurnCapacityError(
        `${activeRunCount} agents already work. Wait for one to finish.`
      );
    }
  }

  private async assertNoPendingInteractions(sessionId: string): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    const pending = snapshot.interactionRequests.find(
      (interaction) =>
        interaction.sessionId === sessionId &&
        ['PENDING', 'RESPONDING'].includes(interaction.status)
    );
    if (pending) {
      throw new Error(
        `Resolve the pending ${pending.type.toLowerCase().replaceAll('_', ' ')} before starting another turn.`
      );
    }
  }

  private async requireSession(sessionId: string) {
    const session = await this.taskRuntime.getAgentSession(sessionId);
    if (!session) {
      throw new Error(`Agent session not found: ${sessionId}`);
    }
    return session;
  }

  private assertRunRuntimeOwnership(
    run: RunRecord,
    session: AgentSessionRecord
  ): void {
    if (run.sessionId !== session.id || run.runtimeId !== session.runtimeId) {
      throw new Error('Agent run runtime ownership is inconsistent.');
    }
  }

  private async recordStartFailure(run: RunRecord, error: unknown): Promise<void> {
    if (error instanceof AgentMutationAmbiguousError) {
      await this.recordAmbiguousMutation(run, error);
      return;
    }
    const current = await this.taskRuntime.getRun(run.id);
    if (
      !current ||
      (!ACTIVE_RUN_STATUSES.includes(current.status) &&
        !(current.status === 'FAILED' && !current.finalArtifactId))
    ) {
      return;
    }
    // The run's reason, its event and its final artifact hold one text, without a credential a
    // launch error can quote.
    const message = redactCredentialText(error instanceof Error ? error.message : String(error));
    const failureEvent = createDomainEvent({
      type: 'AGENT_RUN_FAILED',
      taskId: current.taskId,
      iterationId: current.iterationId,
      runId: current.id,
      worktreeId: current.worktreeId,
      agentSessionId: current.sessionId,
      source: 'provider',
      payload: { error: message }
    });
    const recorded = ACTIVE_RUN_STATUSES.includes(current.status)
      ? await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
          failureEvent,
          ACTIVE_RUN_STATUSES,
          `start-failed:${current.id}`
        )
      : await this.taskRuntime
          .applyTaskRuntimeEvent(failureEvent, `start-failed:${current.id}`)
          .then(() => true);
    if (!recorded) return;
    let finalArtifactId: string | undefined;
    try {
      const finalArtifact = await this.taskRuntime.writeFinalArtifact(
        current.taskId,
        current.id,
        `# Agent turn failed to start\n\n${message}\n`,
        `start-failed-final:${current.id}`
      );
      finalArtifactId = finalArtifact.id;
      await this.taskRuntime.applyTaskRuntimeEvent(
        createDomainEvent({
          type: 'ARTIFACT_CREATED',
          taskId: current.taskId,
          iterationId: current.iterationId,
          runId: current.id,
          worktreeId: current.worktreeId,
          agentSessionId: current.sessionId,
          source: 'storage',
          payload: {
            artifactId: finalArtifact.id,
            kind: 'agent-final'
          }
        }),
        `start-failed-artifact-link:${current.id}`
      );
    } catch (artifactError) {
      const artifactMessage =
        artifactError instanceof Error ? artifactError.message : String(artifactError);
      await this.taskRuntime
        .appendArtifact(
          current.diagnosticArtifactId,
          `\n[task-monki/start-failure-artifact]\n${artifactMessage}\n`,
          `start-failed-diagnostic:${current.id}`
        )
        .catch(() => undefined);
    }
    this.events.emit({
      type: 'run.terminal',
      taskId: current.taskId,
      iterationId: current.iterationId,
      runId: current.id,
      worktreeId: current.worktreeId,
      payload: {
        status: 'failed',
        error: message,
        ...(finalArtifactId ? { finalArtifactId } : {})
      },
      at: new Date().toISOString()
    });
  }

  private async resolveRecoveryRun(run: RunRecord, terminalReason: string): Promise<void> {
    const finalArtifact = await this.taskRuntime.writeFinalArtifact(
      run.taskId,
      run.id,
      `# Recovery run closed\n\n${terminalReason}\n`,
      `recovery-closed-final:${run.id}`
    );
    await this.taskRuntime.applyTaskRuntimeEvent(
      createDomainEvent({
        type: 'AGENT_RUN_INTERRUPTED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'ui',
        payload: { terminalReason, finalArtifactId: finalArtifact.id }
      }),
      `recovery-closed:${run.id}`
    );
    this.events.emit({
      type: 'run.terminal',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { status: 'interrupted', terminalReason },
      at: new Date().toISOString()
    });
  }

  private async recordAmbiguousMutation(
    run: RunRecord,
    error: AgentMutationAmbiguousError
  ): Promise<void> {
    const current = (await this.taskRuntime.getRun(run.id)) ?? run;
    const recorded = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
      createDomainEvent({
        type: 'AGENT_MUTATION_AMBIGUOUS',
        taskId: current.taskId,
        iterationId: current.iterationId,
        runId: current.id,
        worktreeId: current.worktreeId,
        agentSessionId: current.sessionId,
        serverInstanceId: current.serverInstanceId,
        source: 'provider',
        payload: {
          operation: error.operation,
          reason: error.message,
          automaticResubmission: false
        }
      }),
      ACTIVE_RUN_STATUSES,
      `mutation-ambiguous:${current.id}:${error.operation}`
    );
    if (!recorded) return;
    this.events.emit({
      type: 'run.state.updated',
      taskId: current.taskId,
      iterationId: current.iterationId,
      runId: current.id,
      worktreeId: current.worktreeId,
      payload: {
        eventType: 'mutation/ambiguous',
        operation: error.operation
      },
      at: new Date().toISOString()
    });
  }
}

/**
 * A checkout path with its parent folders resolved. Worktrees can sit under a symlinked
 * folder (on macOS the temporary folder /var links to /private/var) and runtimes accept
 * only canonical directories. The checkout folder itself is kept as named, so a checkout
 * that is itself a symlink still reaches the runtime's own canonical-directory check.
 */
async function canonicalCheckoutPath(checkout: string): Promise<string> {
  const resolved = path.resolve(checkout);
  const missing = () => new Error(`The task checkout is missing: ${resolved}`);
  const parent = await realpath(path.dirname(resolved)).catch(() => {
    throw missing();
  });
  const canonical = path.join(parent, path.basename(resolved));
  if (!(await lstat(canonical).catch(() => undefined))) throw missing();
  return canonical;
}
