import { COMPACT_COMMAND, isCompactCommand, type ChatCommand } from '../../../shared/chat';
import type { AgentUsageWindow } from '../../../shared/usageLimits';
import { codexLimitEnd, codexUsageWindows, mergedRateLimits } from './codexUsage';
import type { RateLimitSnapshot } from './protocol/generated/v2/RateLimitSnapshot';
import { CODEX_PROTOCOL_RUNTIME_VERSION } from './protocol/metadata';
import { AGENT_CLOSED_REASON, AGENT_ENDED_REASON, APP_CLOSED_REASON, TURN_LOST_EVENT, withLimitEnd } from '../../../shared/turnFailure';
import { newestTextPayload } from '../storedMessagePayload';
import { agentMessageText } from '../../../shared/liveWords';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentExecutionSettings,
  AgentInteractionRequestPayload,
  AgentInteractionDecision,
  AgentPermissionApprovalRequest,
  AgentItemStatus,
  AgentModel,
  AgentPreflight,
  AgentRuntimeDiagnostic,
  AgentRuntimeCapabilities,
  AgentSessionRecord,
  AgentSessionSnapshot,
  AgentSubagentStatus,
  InteractionRequestRecord,
  RunRecord
} from '../../../shared/contracts';
import type {
  AgentExecutionContext,
  AgentRuntimeRunRecord,
  AgentRuntimeSessionRecord
} from '../../../shared/agentRuntime';
import {
  AGENT_RUNTIME_LIMITS,
  agentOwnerScopeKey
} from '../../../shared/agentRuntime';
import type { AppEventBus } from '../../runner/AppEventBus';
import { createDomainEvent } from '../../storage/domainEvent';
import type { SqliteTaskStore } from '../../storage/SqliteTaskStore';
import { AgentRuntimeDeliveryError } from '../AgentRuntimeAdapter';
import { CodexLiveParts, type CodexLiveText } from './liveParts';
import type {
  AgentConnectionLaunch,
  AgentConnectionResolver,
  AgentConnectionSignIn,
  AgentInteractionResponse,
  AgentRuntimeAdapter,
  AgentRuntimeConnectionSupport,
  AgentReconciliationResult,
  AgentSessionRef,
  AgentTurn,
  CreateAgentSession,
  ForkAgentSession,
  InterruptAgentTurn,
  StartAgentTurn,
  SteerAgentTurn,
  ResolveAgentExecution,
  ResolvedAgentExecution,
  StartAgentRuntimeTurn,
  StartedAgentRuntimeTurn
} from '../AgentRuntimeAdapter';
import {
  AgentRuntimeArtifactMutationAmbiguousError,
  type AgentProviderRuntimeStore,
  type AgentRuntimeStore,
  type TaskAgentRuntimeAccess
} from '../AgentRuntimeStore';
import type {
  AgentRuntimeTurnEvent,
  BuildAgentRuntimeExecutionContextInput
} from '../AgentRuntimeCoordinator';
import {
  assertReadOnlyExecutionContext,
  createAgentSessionAccessEpoch
} from '../AgentRuntimeOwnership';
import { agentServersRequiringLossRecovery } from '../AgentRuntimeRecovery';
import {
  AgentMutationAmbiguousError,
  AgentProviderSessionMissingError
} from '../AgentRuntimeAdapter';
import {
  appendRuntimeDiagnostic,
  createRuntimeReadiness,
  errorDiagnostic,
  warningDiagnostic,
  notDownloadedReadiness,
  tooOldReadiness
} from '../AgentRuntimeReadiness';
import { assertBrowserDevSettingsSafe } from '../BrowserDevAgentBoundary';
import {
  assertAgentTurnAttachmentSelection,
  assertModelSupportsAttachments,
  toAgentTurnAttachments,
  verifyAgentTurnAttachments,
  type AgentTurnAttachment
} from '../AgentAttachmentDelivery';
import { redactExternalPermissionPaths } from '../AgentPermissionRedaction';
import {
  REDACTED_CREDENTIAL,
  credentialPrefixCarryLength,
  redactCredentialText,
  redactCredentialValue
} from '../AgentCredentialRedaction';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from './codexCapabilities';
import {
  assertCodexActivePermissionProfileId,
  assertCodexPermissionProfileEvidence,
  assertCodexReadOnlyScopeEvidence,
  codexPermissionProfileConfig,
  codexPermissionProfileHash,
  codexPermissionProfileId,
  codexReadOnlyScopeProfile,
  codexReadOnlyScopeProfileId,
  codexRuntimeReadRoots,
  type CodexPermissionProfileEvidence
} from './CodexPermissionProfile';
import {
  CodexAppServerSupervisor,
  codexSensitiveEnvironmentValues,
  type CodexAppServerSupervisorOptions
} from './CodexAppServerSupervisor';
import { CodexRuntimeResolutionError } from './CodexRuntimeResolver';
import { CODEX_ENVIRONMENT_POLICY } from './CodexEnvironmentPolicy';
import { execFileOwnedPortable } from '../../process/ownedProcess';
import { sanitizeEnvironment } from '../../process/ProcessSupervisor';
import type { ProgramName } from '../../programs/ProgramDownloads';
import {
  CodexAmbiguousMutationError,
  CodexRpcError,
  type CodexRpcClient
} from './CodexRpcClient';
import type { AgentProtocolMessageReference } from '../../../shared/agent';
import { isImplementationRunMode } from '../../../shared/agent';
import type { UnsupportedCodexServerRequest } from './protocol/CodexProtocolCodec';
import {
  codexExecutionSettings,
  codexToolSettingsOf,
  listDisabledCodexMcpServerThreadConfig,
  normalizeCodexExternalToolSettings,
  type CodexExternalToolSettings
} from './CodexToolConfig';
import { resolveAgentGitMetadata } from '../../git/AgentGitMetadata';
import { agentGitEnvironment } from '../../git/gitHostCredentials';
import type { ServerNotification } from './protocol/generated/ServerNotification';
import type { ItemGuardianApprovalReviewStartedNotification } from './protocol/generated/v2/ItemGuardianApprovalReviewStartedNotification';
import type { ServerRequest } from './protocol/generated/ServerRequest';
import type { Model } from './protocol/generated/v2/Model';
import type { ApprovalsReviewer } from './protocol/generated/v2/ApprovalsReviewer';
import type { CollaborationMode } from './protocol/generated/CollaborationMode';
import type { ThreadItem } from './protocol/generated/v2/ThreadItem';
import type { Thread } from './protocol/generated/v2/Thread';
import type { ThreadListResponse } from './protocol/generated/v2/ThreadListResponse';
import type { ThreadSourceKind } from './protocol/generated/v2/ThreadSourceKind';
import type { ThreadSettings } from './protocol/generated/v2/ThreadSettings';
import type { ThreadStatus } from './protocol/generated/v2/ThreadStatus';
import type { ThreadTokenUsage } from './protocol/generated/v2/ThreadTokenUsage';
import type { Turn } from './protocol/generated/v2/Turn';
import type { TurnPlanStep } from './protocol/generated/v2/TurnPlanStep';
import type { CollabAgentStatus } from './protocol/generated/v2/CollabAgentStatus';
import type { SubAgentActivityKind } from './protocol/generated/v2/SubAgentActivityKind';
import type { TurnStatus } from './protocol/generated/v2/TurnStatus';
import type { TurnStartParams } from './protocol/generated/v2/TurnStartParams';
import type { ThreadStartResponse } from './protocol/generated/v2/ThreadStartResponse';
import type { ThreadResumeResponse } from './protocol/generated/v2/ThreadResumeResponse';
import type { TurnStartResponse } from './protocol/generated/v2/TurnStartResponse';
import type { JsonValue } from './protocol/generated/serde_json/JsonValue';
import type { DynamicToolSpec } from './protocol/generated/v2/DynamicToolSpec';
import type { DynamicToolCallResponse } from './protocol/generated/v2/DynamicToolCallResponse';
import {
  codexTurnConnectionRefusal,
  describeAccount,
  formatFinalArtifact,
  mapCompletedItemStatus,
  mapItemType,
  mapModel,
  mapPlanSteps,
  mapThreadStatus,
  mapTokenUsage,
  mapTurnStatus,
  settingsFromThreadSettings,
  settingsFromThreadResponse,
} from './CodexEventMapper';
import {
  mapCodexInteractionRequest,
  mapCodexInteractionResponse
} from './CodexInteractionMapper';
import {
  buildInteractionPolicy,
  previewInspectionReadPaths,
  interactionTerminalStatus
} from '../AgentInteractionPolicy';
import {
  buildDesignAgentDeveloperInstructions
} from '../../../shared/promptTemplates';
import {
  loadDesignSkillPack,
  type DesignSkillPack
} from '../../design/DesignSkillPack';
import {
  codexExactGrantAttachments,
  prepareCodexAttachmentDelivery
} from './CodexAttachmentDelivery';
import { CodexProtocolSanitizer } from './CodexProtocolSanitizer';
import { OMITTED_CLIENT_TOOL_IMAGE } from '../journal/AgentProtocolRedaction';
import {
  safeClientToolFailure,
  type ClientToolDefinition,
  type ClientToolResult,
  type ClientToolSet
} from '../clientTools/ClientToolContract';
import {
  clientToolSetForMode,
  CHAT_CLIENT_TOOLS,
  DESIGN_CLIENT_TOOLS,
  isClientToolName,
  PREVIEW_CLIENT_TOOLS
} from '../clientTools/ClientToolSets';
import { clientToolActivityLabel } from '../../../shared/clientTools';
import {
  effectiveConnectionId,
  systemConnectionId,
  type OwnInstall
} from '../../../shared/connections';
import { CodexChatNamer } from './CodexChatNamer';
import {
  CodexConnectionSignIn,
  codexConnectionAccount,
  type CodexConnectionAccount
} from './CodexConnectionSignIn';
import { UserFacingError } from '../../../shared/userFacingError';
const ACTIVE_RUN_STATES: RunRecord['status'][] = [
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING',
  'RECOVERY_REQUIRED'
];

/** A turn whose words are shown as they come. One that is being stopped shows no more. */
const LIVE_RUN_STATES: RunRecord['status'][] = ['STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'];

const SUBMITTED_RUN_STATES: RunRecord['status'][] = [
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING'
];

// Codex takes questions for the person only in this mode, whose own text would keep it from working.
const CODEX_WORKING_INSTRUCTIONS =
  'You may work now: this is not a planning-only mode. Use request_user_input only when a choice is really the person\'s, wait for the answer, and go on in the same turn.';
const CODEX_READING_INSTRUCTIONS =
  'You may read files and run commands that only read: this is not a planning-only mode. Answer in this turn. Use request_user_input only when a choice is really the person\'s.';

function isTerminalRunStatus(status: RunRecord['status']): boolean {
  return ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(status);
}

const RUNTIME_CONFIG_PENDING_RESTART_WARNING =
  'Codex executable or tool settings changed and will apply after active runs finish or the app restarts.';
const PREFLIGHT_FRESH_MS = 60_000;
/** Streamed text reaches the page about four times a second; a failed append backs off from a second. */
const STREAM_OUTPUT_FLUSH_MS = 250;
const STREAM_OUTPUT_RETRY_MS = 1_000;
const STREAM_OUTPUT_FLUSH_BYTES = 64 * 1024;
const STREAM_OUTPUT_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const STREAM_OUTPUT_MAX_FAILURES = 2;
/** Runs one app-owned tool for an admitted Codex dynamic tool call. */
export type CodexClientToolHandler = (input: {
  runId: string;
  tool: string;
  arguments: unknown;
}) => Promise<ClientToolResult>;

/** Streamed text of one provider item, by the notification that carried it. */
interface CodexOutputSource {
  method: string;
  itemId?: string;
}

function sameOutputSource(left: CodexOutputSource, right: CodexOutputSource): boolean {
  return left.method === right.method && left.itemId === right.itemId;
}

interface CodexRunOutputBuffer {
  /** The turn its words are shown for as they pass redaction. */
  run: Pick<RunRecord, 'taskId' | 'iterationId' | 'id' | 'worktreeId'>;
  groups: Array<CodexOutputSource & { chunks: string[] }>;
  byteCount: number;
  credentialCarry?: CodexOutputSource & { text: string };
  failureCount: number;
  timer?: NodeJS.Timeout;
  flushing?: Promise<void>;
}

class BrowserDevBoundaryViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserDevBoundaryViolationError';
  }
}

export interface CodexAppServerAdapterOptions
  extends Omit<
    CodexAppServerSupervisorOptions,
    'appVersion' | 'credentialsStore' | 'readApiKey'
  > {
  appVersion?: string;
  restartDelaysMs?: number[];
  interruptRequestTimeoutMs?: number;
  interruptCompletionTimeoutMs?: number;
  enforceBrowserDevBoundary?: boolean;
  designSkillRoot?: string;
  /**
   * Finds a connection's launch by its id. A session or turn on a connection Task Monki
   * signs in runs on that connection's own App Server; without a resolver, only the system
   * connection runs.
   */
  connectionResolver?: AgentConnectionResolver;
  /** Whether the agents of a task's own chat get the tools between chats. */
  chatTools?(): boolean;
}

/** A turn or session names a connection that is not one of Codex's. */
export const CODEX_UNKNOWN_CONNECTION_MESSAGE = 'Codex has no such connection.';
/** A turn names another connection than its session's: that starts a new session. */
export const CODEX_CONNECTION_MISMATCH_MESSAGE =
  "A turn on another connection than its session's starts a new session.";

class CodexUnknownConnectionError extends Error {
  constructor() {
    super(CODEX_UNKNOWN_CONNECTION_MESSAGE);
    this.name = 'CodexUnknownConnectionError';
  }
}

const SANDBOX_BLOCKED = 'SANDBOX_BLOCKED';
const SANDBOX_BLOCKED_WORDS = 'This computer blocks Codex\'s sandbox.';

/** Why Codex's sandbox does not start on this Linux, and the command that allows it on Ubuntu, whose AppArmor asks for a profile. */
async function linuxSandboxDiagnostic(): Promise<AgentRuntimeDiagnostic> {
  const restricted = await fs.readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').catch(() => '');
  return restricted.trim() === '1'
    ? warningDiagnostic(SANDBOX_BLOCKED, 'CONFIGURATION', `${SANDBOX_BLOCKED_WORDS} Run this command to allow it:`,
      'sudo apt install -y bubblewrap apparmor-profiles && sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict')
    : warningDiagnostic(SANDBOX_BLOCKED, 'CONFIGURATION', `${SANDBOX_BLOCKED_WORDS} Install bubblewrap with your package manager.`);
}

/** A connection's lane, as the runtime's own adapter makes it. */
interface CodexConnectionLane {
  parent: CodexAppServerAdapter;
  connection: AgentConnectionLaunch;
}

type CodexTaskDomainStore = Pick<
  SqliteTaskStore,
  | 'getTask'
  | 'getWorktree'
  | 'getRepository'
  | 'prepareRunAttachments'
  | 'getTaskAttachments'
  | 'verifyTaskAttachments'
>;

/** A profile names each file, and Codex passes it to every command: a chat with more of them reads the newest. */
const MAX_GRANTED_FILES = 200;

interface UnmaterializedThreadAttestation {
  providerSessionId: string;
  serverInstanceId: string;
  profileFingerprint: string;
  inboundFailureGeneration: number;
}

interface InboundNotificationRecoveryTarget {
  threadId?: string;
  providerTurnId?: string;
}

type CodexThreadMutationResponse = ThreadStartResponse | ThreadResumeResponse;
type CodexResumedThread = CodexThreadMutationResponse & { taskMonkiProfileOperation: 'RESUME' };

interface CodexThreadTransportInput {
  operation: 'thread/start' | 'thread/resume';
  threadId?: string;
  ephemeral?: boolean;
  cwd: string;
  settings: AgentExecutionSettings;
  approvalPolicy: NonNullable<TurnStartParams['approvalPolicy']>;
  approvalsReviewer: NonNullable<TurnStartParams['approvalsReviewer']>;
  config: { [key: string]: JsonValue };
  /** The rules the thread holds apart from its messages. */
  developerInstructions?: string;
  dynamicTools: readonly DynamicToolSpec[];
  validateResponse?: (response: CodexThreadMutationResponse) => Promise<void> | void;
}

/** Codex begins to shorten a memory within a second of the request. */
const COMPACTION_START_TIMEOUT_MS = 30_000;

interface CodexTurnTransportInput {
  client: CodexRpcClient;
  localRunId: string;
  threadId: string;
  cwd: string;
  settings: AgentExecutionSettings;
  prompt: string;
  localImagePaths: readonly string[];
  approvalPolicy: NonNullable<TurnStartParams['approvalPolicy']>;
  approvalsReviewer: NonNullable<TurnStartParams['approvalsReviewer']>;
  collaborationMode?: CollaborationMode;
}

interface CodexThreadTransportResult {
  client: CodexRpcClient;
  serverInstanceId: string;
  response: CodexThreadMutationResponse;
}

type CodexProviderTurnTarget =
  | {
      kind: 'TASK';
      session: AgentSessionRecord;
      run: RunRecord;
    }
  | {
      kind: 'RUNTIME';
      session: AgentRuntimeSessionRecord;
      run: AgentRuntimeRunRecord;
    };

class CodexProviderMutationDeliveryError extends Error {
  constructor(
    readonly operation: 'thread/start' | 'thread/resume' | 'thread/compact/start' | 'turn/start',
    readonly delivery: 'NOT_DELIVERED' | 'AMBIGUOUS',
    readonly providerCause: unknown
  ) {
    super(errorMessage(providerCause), { cause: providerCause });
    this.name = 'CodexProviderMutationDeliveryError';
  }
}

/**
 * The Codex runtime. One App Server per connection: this adapter serves the system
 * connection, the person's own `CODEX_HOME`, and keeps a lane, an adapter of its own, for each
 * connection Task Monki signs in, which runs in that connection's home. All run the same Codex
 * (`resolveCodexRuntime`). Each lane owns its connection's sessions, runs and App Server instances.
 */
export class CodexAppServerAdapter implements AgentRuntimeAdapter {
  readonly descriptor = CODEX_RUNTIME_DESCRIPTOR;
  private readonly chatTools?: () => boolean;
  readonly executionSettings = codexExecutionSettings;
  readonly connections: AgentRuntimeConnectionSupport = {
    readAccount: (launch) => this.runtimeRoot().readConnectionAccount(launch),
    startSignIn: (launch, method) => this.runtimeRoot().startConnectionSignIn(launch, method),
    listModels: (launch) => this.runtimeRoot().listConnectionModels(launch),
    signOut: (launch) => this.runtimeRoot().signOutConnection(launch),
    stopConnection: (connectionId) => this.runtimeRoot().stopConnection(connectionId),
    ownInstall: () => this.runtimeRoot().readOwnInstall()
  };
  /** The connection this adapter's App Server serves. */
  private readonly connectionId: string;
  /** A lane's connection; absent on the runtime's own adapter, the system connection's. */
  private readonly connectionLaunch?: AgentConnectionLaunch;
  private readonly parentLane?: CodexAppServerAdapter;
  /** The runtime's own adapter's lanes, one per connection it signs in. */
  private readonly connectionLanes = new Map<string, CodexAppServerAdapter>();
  /** The runtime's own folder for read-only turns' HOME (`isolatedHomeDirectory`), until its shutdown. */
  private isolatedHome?: string;
  /** A lane its connection's stop or the runtime's shutdown ended; it starts nothing again. */
  private retired = false;
  private adapterOptions: CodexAppServerAdapterOptions;
  private activeSignIn?: CodexConnectionSignIn;
  private supervisor: CodexAppServerSupervisor;
  private readonly supervisorOptions: CodexAppServerSupervisorOptions;
  private readonly restartDelaysMs: number[];
  private boundClient?: CodexRpcClient;
  private models: AgentModel[] = [];
  private preflightState: AgentPreflight = {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    readiness: createRuntimeReadiness(
      'INITIALIZING',
      'Codex App Server has not been initialized.',
      {
        checks: { initialization: 'NOT_STARTED' }
      }
    ),
    capabilities: codexCapabilities({
      designSkillAccess: {
        available: false,
        detail: 'The app-owned Design skill pack has not been validated yet.'
      },
      designBrowserVerification: {
        available: false,
        detail: 'The Design browser has not been attested yet.'
      }
    }),
  };
  private restartAttempt = 0;
  private restartTimer?: NodeJS.Timeout;
  private inboundQueue: Promise<void> = Promise.resolve();
  private exitedGenerationDrain?: Promise<void>;
  private inboundMaterializationFailureGeneration = 0;
  private activeInboundRecoveryTarget?: InboundNotificationRecoveryTarget;
  private readonly interruptRequestTimeoutMs: number;
  private readonly interruptCompletionTimeoutMs: number;
  private readonly enforceBrowserDevBoundary: boolean;
  private readonly sensitiveValues: string[];
  private externalToolSettings: CodexExternalToolSettings;
  private readonly interruptTimers = new Map<string, NodeJS.Timeout>();
  private readonly streamBuffers = new Map<string, CodexRunOutputBuffer>();
  private readonly runSettlementQueues = new Map<string, Promise<unknown>>();
  private readonly runSettlementContext = new AsyncLocalStorage<string>();
  private readonly runReconciliationBarriers = new Map<string, Promise<void>>();
  private readonly recoveryRunBySession = new Map<string, string>();
  private readonly unmaterializedThreadAttestations = new Map<
    string,
    UnmaterializedThreadAttestation
  >();
  /**
   * Each session's thread and permission profile, and the App Server instance the thread is
   * loaded on once Task Monki attached it there. A follow-up on that instance with the same
   * profile sends `turn/start` alone: `thread/resume` on a live thread is never needed.
   */
  private readonly activePermissionProfiles = new Map<
    string,
    { providerSessionId: string; profileId: string; loadedOn?: string }
  >();
  private initialized = false;
  private shuttingDown = false;
  private runtimeConfigRestartPending = false;
  private securityBoundaryViolation?: string;
  /** On the runtime's own adapter: Codex's sandbox started on this Linux once. */
  private sandboxStarted = false;
  private inboundMaterializationRecoveryFailure?: string;
  private outputPersistenceFence?: Promise<void>;
  private readonly providerRuntime: AgentProviderRuntimeStore;
  private readonly designSkillRoot?: string;
  private designSkillPack?: DesignSkillPack;
  private designSkillFailure?: string;
  private designSkillLoadAttempted = false;
  private readonly runtimeTurnListeners = new Set<(event: AgentRuntimeTurnEvent) => void>();
  /**
   * Short-lived correlation for provider notifications that can arrive before
   * the durable acknowledgement write. The canonical runtime store replaces
   * these entries as soon as the caller persists the provider identities.
   */
  private readonly pendingRunByProviderTurn = new Map<string, string>();
  /** Who waits for the turn in which Codex shortens a thread's memory, by the thread. */
  private readonly compactions = new Map<string, { began(providerTurnId: string): void; lost(error: Error): void }>();
  /** What each connection's account has used of its limits, at the root for all its lanes. */
  private readonly usage = new Map<string, readonly AgentUsageWindow[]>();
  private rateLimits?: RateLimitSnapshot;
  /** The App Server that was asked for the limits. */
  private rateLimitsReadBy?: CodexRpcClient;
  private readonly pendingRunByProviderThread = new Map<string, string>();
  private readonly protocolSanitizer = new CodexProtocolSanitizer();
  private clientToolHandler?: CodexClientToolHandler;
  private readonly activeClientToolCalls = new Map<string, string>();

  /** What the bound connection's items say before they are complete. */
  private liveParts?: CodexLiveParts;
  private readonly chatNamer = new CodexChatNamer();

  constructor(
    private readonly taskStore: CodexTaskDomainStore,
    private readonly taskRuntime: TaskAgentRuntimeAccess,
    private readonly runtimeStore: AgentRuntimeStore,
    private readonly appEvents: AppEventBus,
    options: CodexAppServerAdapterOptions,
    lane?: CodexConnectionLane
  ) {
    this.chatTools = options.chatTools;
    const {
      restartDelaysMs,
      interruptRequestTimeoutMs,
      interruptCompletionTimeoutMs,
      enforceBrowserDevBoundary,
      designSkillRoot,
      appVersion,
      connectionResolver: _connectionResolver,
      ...supervisorOptions
    } = options;
    this.adapterOptions = { ...options };
    this.connectionLaunch = lane?.connection;
    this.parentLane = lane?.parent;
    this.connectionId = lane?.connection.connectionId ?? systemConnectionId(CODEX_RUNTIME_DESCRIPTOR.id);
    this.restartDelaysMs = restartDelaysMs ?? [500, 1_000, 2_000];
    this.interruptRequestTimeoutMs = interruptRequestTimeoutMs ?? 5_000;
    this.interruptCompletionTimeoutMs = interruptCompletionTimeoutMs ?? 15_000;
    this.enforceBrowserDevBoundary = enforceBrowserDevBoundary === true;
    this.providerRuntime = runtimeStore;
    this.designSkillRoot = designSkillRoot;
    const connection = lane?.connection;
    // A connection's Codex runs in its own home and reads none of the person's ~/.codex.
    const environment = connection?.home
      ? { ...(options.environment ?? process.env), CODEX_HOME: connection.home }
      : options.environment;
    this.sensitiveValues = codexSensitiveEnvironmentValues(environment ?? process.env);
    this.externalToolSettings = normalizeCodexExternalToolSettings(options.toolSettings);
    const readKey = connection?.kind === 'openai-key' ? connection.readKey : undefined;
    this.supervisorOptions = {
      ...supervisorOptions,
      ...(environment ? { environment } : {}),
      appVersion: appVersion ?? '0.1.0',
      ...(connection
        ? {
            credentialsStore:
              connection.kind === 'openai-key' ? 'ephemeral' as const : 'file' as const,
            ...(readKey
              ? {
                  readApiKey: async () => {
                    const key = await readKey();
                    this.rememberSecret(key);
                    return key;
                  }
                }
              : {})
          }
        : {})
    };
    this.supervisor = this.createSupervisor();
  }

  /** A new lane serves on the runtime's records, Design skills, tools and turn events; it starts nothing. */
  private adoptLane(lane: CodexAppServerAdapter): void {
    // The runtime initialized and recovered its records; a lane serves its connection.
    lane.initialized = true;
    lane.designSkillPack = this.designSkillPack;
    lane.designSkillFailure = this.designSkillFailure;
    lane.designSkillLoadAttempted = true;
    if (this.clientToolHandler) lane.setClientToolHandler(this.clientToolHandler);
    lane.onRuntimeTurnEvent((event) => this.emitRuntimeTurnEvent(event));
  }

  /** The runtime's own adapter, which keeps every connection's lane. */
  private runtimeRoot(): CodexAppServerAdapter {
    return this.parentLane ?? this;
  }

  /**
   * The empty HOME a read-only turn's commands get: a folder the runtime made for itself with
   * `mkdtemp`, its own and 0700, removed at its shutdown: never a fixed path in a shared `/tmp`,
   * which another user could make first and fill.
   */
  private isolatedHomeDirectory(): string {
    const root = this.runtimeRoot();
    root.isolatedHome ??= mkdtempSync(path.join(os.tmpdir(), 'task-monki-isolated-home-'));
    return root.isolatedHome;
  }

  /** A secret read at run time, such as a connection's key, which no record may hold. */
  private rememberSecret(value: string): void {
    if (!value || this.sensitiveValues.includes(value)) return;
    this.sensitiveValues.push(value);
    this.sensitiveValues.sort((left, right) => right.length - left.length);
  }

  /**
   * The connection a stored session runs on: its record's, else the one its settings
   * name, else its parent's for a session Codex spawned; else the system connection. Undefined
   * for a session that is not stored.
   */
  private async sessionConnectionId(sessionId: string): Promise<string | undefined> {
    let id: string | undefined = sessionId;
    for (let depth = 0; id !== undefined && depth < 16; depth += 1) {
      const record: AgentRuntimeSessionRecord | undefined = await this.runtimeStore.getSession(id);
      if (!record) {
        if (depth === 0) return undefined;
        break;
      }
      const named = record.connectionId ?? record.requestedSettings?.connectionId;
      if (named !== undefined) return effectiveConnectionId(this.descriptor.id, named);
      id = record.parentSessionId;
    }
    return systemConnectionId(this.descriptor.id);
  }

  /**
   * What serves a stored session: its connection's lane. A turn that names another connection than
   * its session's is refused, as that starts a new session.
   */
  private async laneForSession(
    sessionId: string,
    settings?: AgentExecutionSettings
  ): Promise<CodexAppServerAdapter> {
    const connectionId = await this.sessionConnectionId(sessionId);
    if (connectionId === undefined) return this;
    if (
      settings?.connectionId !== undefined &&
      effectiveConnectionId(this.descriptor.id, settings.connectionId) !== connectionId
    ) {
      throw new Error(CODEX_CONNECTION_MISMATCH_MESSAGE);
    }
    return this.laneForConnectionId(connectionId);
  }

  /** Whether this adapter owns a stored session's records: its connection's. */
  private async ownsSession(sessionId: string): Promise<boolean> {
    const connectionId = await this.sessionConnectionId(sessionId);
    return connectionId === undefined ? this.parentLane === undefined : connectionId === this.connectionId;
  }

  /** What serves a connection, found through the composition's resolver (`laneForLaunch`). */
  private async laneForConnectionId(connectionId: string): Promise<CodexAppServerAdapter> {
    if (connectionId === systemConnectionId(this.descriptor.id)) this.assertOffered('system');
    if (connectionId === this.connectionId) return this;
    const root = this.runtimeRoot();
    if (root !== this) return root.laneForConnectionId(connectionId);
    const existing = this.connectionLanes.get(connectionId);
    if (existing) return existing;
    const launch = await this.adapterOptions.connectionResolver?.(connectionId);
    if (!launch || launch.connectionId !== connectionId) {
      throw new CodexUnknownConnectionError();
    }
    return this.laneForLaunch(launch);
  }

  /**
   * What serves a connection Task Monki signs in, made on first use. Making it starts nothing: its
   * App Server starts on demand, or for recovery.
   */
  private async laneForLaunch(launch: AgentConnectionLaunch): Promise<CodexAppServerAdapter> {
    const root = this.runtimeRoot();
    if (root !== this) return root.laneForLaunch(launch);
    this.assertOffered(launch.kind);
    if (launch.kind === 'system' || launch.connectionId === this.connectionId) return this;
    if (!launch.home) {
      // Codex keeps a connection's threads in its home, a key connection's too.
      throw new Error('A Codex connection needs a home of its own.');
    }
    await this.prepareDesignSkillPack();
    if (this.shuttingDown) {
      throw new Error('Codex is shutting down.');
    }
    const existing = this.connectionLanes.get(launch.connectionId);
    if (existing) return existing;
    const lane = new CodexAppServerAdapter(
      this.taskStore,
      this.taskRuntime,
      this.runtimeStore,
      this.appEvents,
      {
        ...this.adapterOptions,
        executable: this.supervisorOptions.executable,
        toolSettings: this.externalToolSettings
      },
      { connection: { ...launch }, parent: this }
    );
    this.adoptLane(lane);
    this.connectionLanes.set(launch.connectionId, lane);
    return lane;
  }

  /** Refuses a connection of a kind that Codex does not declare among its ways, the own login too. */
  private assertOffered(kind: AgentConnectionLaunch['kind']): void {
    if (!this.descriptor.ways.some((way) => way.kind === kind)) throw new CodexUnknownConnectionError();
  }

  /** A session's settings as its lane runs them: naming its connection where it has one. */
  private withLaneConnection(settings: AgentExecutionSettings): AgentExecutionSettings {
    return this.connectionId !== systemConnectionId(this.descriptor.id) && settings.connectionId === undefined
      ? { ...settings, connectionId: this.connectionId }
      : settings;
  }

  private createSupervisor(): CodexAppServerSupervisor {
    const supervisor = new CodexAppServerSupervisor(this.providerRuntime, {
      ...this.supervisorOptions,
      toolSettings: this.supervisorOptions.toolSettings
        ? { ...this.supervisorOptions.toolSettings }
        : undefined
    });
    supervisor.events.on('exit', (server, unexpected, processTreeExited) => {
      if (unexpected) {
        // Stdout messages are parsed before the child close event, but their
        // durable materialization is intentionally serialized through
        // `inboundQueue`. Put runtime-loss handling on the same queue so a
        // just-received approval cannot be persisted as PENDING after the
        // server-loss sweep has already completed.
        this.enqueueInbound(async () => {
          try {
            await this.handleCanonicalServerLoss(server.id, {
              reason: server.exitReason,
              confirmedStopped: processTreeExited
            });
          } finally {
            this.scheduleRestart();
          }
        });
        // The RPC drain ends when these listeners accept a message. Preserve
        // this generation's adapter tail so replacement binding cannot make
        // an already-journaled callback look stale before it materializes.
        const drain = this.inboundQueue;
        this.exitedGenerationDrain = drain;
        void drain.then(
          () => {
            if (this.exitedGenerationDrain === drain) {
              this.exitedGenerationDrain = undefined;
            }
          },
          () => undefined
        );
      }
    });
    return supervisor;
  }

  private async handleCanonicalServerLoss(
    serverInstanceId: string,
    options: {
      reason?: string;
      restarting?: boolean;
      confirmedStopped?: boolean;
    } = {}
  ): Promise<void> {
    const reason =
      options.reason ??
      'Codex App Server exited before the runtime turn reached a terminal state.';
    const snapshot = await this.runtimeStore.snapshot();
    const affected = snapshot.runs.filter(
      (run) =>
        isSharedReadOnlyRuntimePurpose(run.purpose) &&
        run.serverInstanceId === serverInstanceId &&
        !['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(run.status) &&
        !(
          run.status === 'RECOVERY_REQUIRED' &&
          run.providerTerminalSource === 'PROVIDER_PROCESS_LOSS' &&
          !(
            options.confirmedStopped === true &&
            run.providerTurnId &&
            isDisposableCodexPurpose(run.purpose)
          )
        )
    );
    for (const run of affected) {
      const observedAt = new Date().toISOString();
      if (
        options.confirmedStopped === true &&
        run.providerTurnId &&
        (run.status === 'INTERRUPTING' || isDisposableCodexPurpose(run.purpose))
      ) {
        const forcedFailure = isReadOnlyViolationSource(
          run.providerTerminalSource
        );
        const terminal = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: forcedFailure ? 'FAILED' : 'INTERRUPTED',
            delivery: 'TERMINAL',
            ...(run.interruptDelivery
              ? { interruptDelivery: 'TERMINAL' as const }
              : {}),
            recoveryState: 'NONE',
            ...(run.status !== 'INTERRUPTING'
              ? {
                  terminalReason:
                    `${reason} The temporary response was lost and was not retried.`
                }
              : {}),
            providerTerminalSource: run.status === 'INTERRUPTING'
              ? confirmedStopSource(run.providerTerminalSource)
              : 'CONFIRMED_STOP_AFTER_DISPOSABLE_RUNTIME_LOSS',
            lastEventAt: observedAt,
            endedAt: observedAt
          },
          `codex-runtime-confirmed-stop:${serverInstanceId}:${run.id}`
        );
        const session = await this.runtimeStore.getSession(run.sessionId);
        if (session && session.status !== 'NOT_LOADED') {
          await this.runtimeStore.updateSession(
            session.id,
            session.recordRevision,
            { status: 'NOT_LOADED', materialized: true, lastAttachedAt: observedAt },
            `codex-runtime-confirmed-stop-session:${run.id}`
          );
        }
        this.emitRuntimeTurnEvent({
          type: 'TERMINAL',
          runId: terminal.id,
          providerTurnId: run.providerTurnId,
          status: forcedFailure ? 'failed' : 'interrupted',
          ...(forcedFailure && terminal.terminalReason
            ? { error: terminal.terminalReason }
            : {}),
          completedAt: observedAt
        });
        continue;
      }
      const updated = await this.runtimeStore.updateRun(
        run.id,
        run.recordRevision,
        {
          status: 'RECOVERY_REQUIRED',
          delivery: run.delivery === 'NOT_SENT' ? 'NOT_DELIVERED' : 'AMBIGUOUS',
          recoveryState: 'REQUIRES_USER_ACTION',
          terminalReason: reason,
          providerTerminalSource: 'PROVIDER_PROCESS_LOSS',
          lastEventAt: observedAt
        },
        `codex-runtime-runtime-loss:${serverInstanceId}:${run.id}`
      );
      this.emitRuntimeTurnEvent({
        type: 'RECOVERY_REQUIRED',
        runId: updated.id,
        ...(updated.providerTurnId ? { providerTurnId: updated.providerTurnId } : {}),
        reason,
        observedAt
      });
    }
    await this.handleTaskRuntimeLoss(serverInstanceId, options);
    this.pendingRunByProviderTurn.clear();
    this.pendingRunByProviderThread.clear();
    for (const { lost } of this.compactions.values()) lost(new CodexAmbiguousMutationError('thread/compact/start', reason));
  }

  get currentRuntimeExecutable(): string | undefined {
    return this.supervisor.currentServer?.executable;
  }

  setClientToolHandler(handler: CodexClientToolHandler): void {
    this.clientToolHandler = handler;
    this.preflightState = {
      ...this.preflightState,
      capabilities: this.runtimeCapabilities()
    };
    for (const lane of this.connectionLanes.values()) lane.setClientToolHandler(handler);
  }

  async initialize(): Promise<void> {
    // A lane serves its connection on demand; the runtime's own adapter recovers its records.
    if (this.parentLane) return;
    if (this.initialized) {
      if (this.shuttingDown) {
        throw new Error(
          'Codex App Server cannot restart because its previous shutdown was not confirmed.'
        );
      }
      return;
    }
    this.shuttingDown = false;
    await this.prepareDesignSkillPack();
    this.initialized = true;
    await this.recoverPersistedRuntimeLosses();
    // Every connection with unfinished runs is recovered on its own App Server, whatever its
    // sign-in state, before the system connection's Codex, which may not be found.
    await this.reconcileConnectionLanes(true);
    await this.ensureClient();
    await this.refreshPreflight();
    await this.reconcileRuns(true);
  }

  async preflight(): Promise<AgentPreflight> {
    if (this.securityBoundaryViolation || this.inboundMaterializationRecoveryFailure) {
      return structuredClone(this.preflightState);
    }
    try {
      await this.ensureClient();
      // The catalog asks at every change of any agent: the account and the models are read once a minute.
      const fresh = this.preflightState.readiness.canStart && this.models.length > 0 && Date.now() - this.preflightReadAt < PREFLIGHT_FRESH_MS;
      if (!fresh) await this.refreshPreflight();
    } catch (error) {
      this.preflightState = {
        runtime: CODEX_RUNTIME_DESCRIPTOR,
        readiness: this.missesDownload(error) ? notDownloadedReadiness(this.descriptor, error.foundVersion) : codexFailureReadiness(error),
        capabilities: this.runtimeCapabilities(),
      };
    }
    return structuredClone(this.preflightState);
  }

  /** Whether no Codex runs only because it is not downloaded. */
  private missesDownload(error: unknown): error is CodexRuntimeResolutionError {
    const { downloadedExecutable } = this.supervisorOptions;
    return downloadedExecutable !== undefined && !downloadedExecutable() && error instanceof CodexRuntimeResolutionError && error.replaceable;
  }

  capabilities(): Promise<AgentRuntimeCapabilities> {
    return Promise.resolve(this.runtimeCapabilities());
  }

  async listModels(): Promise<AgentModel[]> {
    await this.ensureClient();
    if (this.models.length === 0) {
      await this.refreshModels();
    }
    return structuredClone(this.models);
  }

  async buildExecutionContext(
    input: BuildAgentRuntimeExecutionContextInput
  ): Promise<AgentExecutionContext> {
    const lane = await this.laneForConnectionId(
      effectiveConnectionId(this.descriptor.id, input.modelSettings.connectionId)
    );
    if (lane !== this) return lane.buildExecutionContext(input);
    const primaryCwd = path.resolve(input.primaryCwd);
    await this.ensureClient();
    const attachments = await verifyAgentTurnAttachments(input.attachments ?? []);
    const grantAttachments = codexExactGrantAttachments({
      sandbox: 'restricted',
      attachments
    });
    const readRoots = input.readRoots.map((root) => ({
      ...root,
      canonicalPath: path.resolve(root.canonicalPath)
    }));
    const profile = await codexReadOnlyScopeProfile({
      sessionId: input.sessionId,
      scope: {
        primaryCwd,
        readOnlyRoots: readRoots.map((root) => root.canonicalPath)
      },
      attachmentPaths: grantAttachments.map((attachment) => attachment.path),
      gitMetadataRoots: await this.readOnlyGitMetadataRoots(readRoots),
      runtimeReadRoots: await this.runtimeReadRoots(),
      reasoningEffort: input.modelSettings.reasoningEffort
    });
    const context: AgentExecutionContext = {
      attestation: { status: 'ATTESTED' },
      primaryCwd,
      repositoryAccess: 'READ_ONLY',
      readRoots,
      managedAttachments: managedAttachmentAccess(grantAttachments),
      permissionProfileHash: profile.scopeHash,
      modelSettings: {
        ...input.modelSettings,
        runtimeId: this.descriptor.id,
        sandbox: 'READ_ONLY',
        networkAccess: false,
        approvalPolicy: 'NEVER',
        approvalsReviewer: 'user'
      },
      externalTools: {
        network: false,
        webSearch: 'disabled',
        mcpServers: false,
        apps: false,
        dynamicTools: false
      },
      clientOperationId: input.clientOperationId
    };
    assertReadOnlyExecutionContext(context);
    return context;
  }

  /**
   * The common Git directories that the task checkout roots of a read-only turn need. Each
   * is resolved from the worktree's registered repository and verified against Git's
   * worktree list, as for task sessions, so a rewritten `.git` pointer cannot widen access.
   * A snapshot root is a registered worktree of the same repository. The execution context
   * and the turn compute this alike, so their permission hashes match.
   */
  private async readOnlyGitMetadataRoots(
    readRoots: readonly AgentExecutionContext['readRoots'][number][]
  ): Promise<string[]> {
    const roots: string[] = [];
    for (const root of readRoots) {
      if ((root.kind !== 'WORKTREE' && root.kind !== 'WORKTREE_SNAPSHOT') || !root.entityId) continue;
      const worktree = await this.taskStore.getWorktree(root.entityId);
      const repository = worktree ? await this.taskStore.getRepository(worktree.repositoryId) : undefined;
      if (!repository || repository.status !== 'AVAILABLE') {
        throw new Error(
          'Cannot resolve trusted Git metadata for the read-only turn: the task repository is unavailable.'
        );
      }
      const metadata = await resolveAgentGitMetadata({
        repositoryPath: repository.path,
        worktreePath: root.canonicalPath
      });
      roots.push(metadata.gitCommonDir);
    }
    return roots;
  }

  onRuntimeTurnEvent(listener: (event: AgentRuntimeTurnEvent) => void): () => void {
    this.runtimeTurnListeners.add(listener);
    return () => this.runtimeTurnListeners.delete(listener);
  }

  /**
   * The App Server thread mutation is the same protocol operation for every
   * Task Monki workflow. Workflow policy supplies the concrete permission
   * profile and validates the returned evidence, but transport delivery has
   * one ambiguity rule: a response or an uncertain transport failure is never
   * safe to submit again automatically.
   */
  private async openCodexThread(
    input: CodexThreadTransportInput
  ): Promise<CodexThreadTransportResult> {
    const client = await this.ensureClient();
    const server = this.supervisor.currentServer;
    if (!server || client.serverInstanceId !== server.id) {
      throw new CodexProviderMutationDeliveryError(
        input.operation,
        'NOT_DELIVERED',
        new Error('Codex App Server changed before the thread mutation could start.')
      );
    }
    let acknowledged = false;
    try {
      const common = {
        model: input.settings.model ?? null,
        modelProvider: input.settings.modelProvider ?? null,
        serviceTier: input.settings.serviceTier ?? null,
        cwd: input.cwd,
        approvalPolicy: input.approvalPolicy,
        approvalsReviewer: input.approvalsReviewer,
        config: codexThreadConfig(input.config),
        ...(input.developerInstructions ? { developerInstructions: input.developerInstructions } : {})
      };
      const response: CodexThreadMutationResponse = input.operation === 'thread/resume'
        ? await client.requestMutation(
            'thread/resume',
            withDynamicTools(
              {
                threadId: requireProviderThreadId(input.threadId),
                ...common
              },
              input.dynamicTools
            )
          )
        : await client.requestMutation(
            'thread/start',
            withDynamicTools(
              {
                ...common,
                ephemeral: input.ephemeral ?? false
              },
              input.dynamicTools
            )
          );
      acknowledged = true;
      if (
        this.boundClient !== client ||
        this.supervisor.currentServer?.id !== server.id
      ) {
        throw new Error(
          'Codex App Server changed after it acknowledged the thread mutation.'
        );
      }
      await input.validateResponse?.(response);
      if (input.ephemeral && response.thread.ephemeral !== true) {
        throw new Error('Codex did not confirm an ephemeral thread. No prompt was sent.');
      }
      return { client, serverInstanceId: server.id, response };
    } catch (error) {
      if (error instanceof CodexProviderMutationDeliveryError) throw error;
      throw new CodexProviderMutationDeliveryError(
        input.operation,
        acknowledged || error instanceof CodexAmbiguousMutationError
          ? 'AMBIGUOUS'
          : 'NOT_DELIVERED',
        error
      );
    }
  }

  private assertTurnClient(client: CodexRpcClient, operation: 'turn/start' | 'thread/compact/start'): void {
    const server = this.supervisor.currentServer;
    if (server && this.boundClient === client && client.serverInstanceId === server.id) return;
    throw new CodexProviderMutationDeliveryError(operation, 'NOT_DELIVERED', new Error('Codex App Server changed before the turn could start.'));
  }

  /**
   * Has Codex shorten a thread's memory, and answers the turn in which it does. The request itself names none: the
   * thread's next `turn/started` is it, since a chat has one turn at a time.
   */
  private async startCodexCompaction(input: Pick<CodexTurnTransportInput, 'client' | 'localRunId' | 'threadId'>): Promise<string> {
    const operation = 'thread/compact/start';
    this.assertTurnClient(input.client, operation);
    this.pendingRunByProviderThread.set(input.threadId, input.localRunId);
    let timer: NodeJS.Timeout | undefined;
    const began = new Promise<string>((resolve, reject) => {
      this.compactions.set(input.threadId, { began: resolve, lost: reject });
      timer = setTimeout(() => reject(new CodexAmbiguousMutationError(operation, 'Codex did not say that it began to shorten its memory.')),
        this.supervisorOptions.requestTimeoutMs ?? COMPACTION_START_TIMEOUT_MS);
    });
    // Its request can fail first.
    began.catch(() => undefined);
    try {
      await input.client.requestMutation(operation, { threadId: input.threadId });
      return await began;
    } catch (error) {
      const delivery = error instanceof CodexAmbiguousMutationError ? 'AMBIGUOUS' : 'NOT_DELIVERED';
      if (delivery === 'NOT_DELIVERED') this.clearPendingRunForThread(input.threadId, input.localRunId);
      throw new CodexProviderMutationDeliveryError(operation, delivery, error);
    } finally {
      clearTimeout(timer);
      this.compactions.delete(input.threadId);
    }
  }

  /** Submit one Codex turn and establish the common pre-ack correlation. */
  private async startCodexProviderTurn(
    input: CodexTurnTransportInput
  ): Promise<TurnStartResponse> {
    if (input.settings.sandbox !== 'DANGER_FULL_ACCESS') await this.assertSandboxStarts();
    this.assertTurnClient(input.client, 'turn/start');
    this.pendingRunByProviderThread.set(input.threadId, input.localRunId);
    try {
      const params: TurnStartParams & { collaborationMode?: CollaborationMode } = {
        threadId: input.threadId,
        clientUserMessageId: input.localRunId,
        input: [
          { type: 'text', text: input.prompt, text_elements: [] },
          ...input.localImagePaths.map((imagePath) => ({
            type: 'localImage' as const,
            path: imagePath
          }))
        ],
        cwd: input.cwd,
        approvalPolicy: input.approvalPolicy,
        approvalsReviewer: input.approvalsReviewer,
        model: input.settings.model ?? null,
        serviceTier: input.settings.serviceTier ?? null,
        effort: input.settings.reasoningEffort ?? null,
        summary: 'auto',
        personality: null,
        outputSchema: null,
        ...(input.collaborationMode
          ? { collaborationMode: input.collaborationMode }
          : {})
      };
      const response = await input.client.requestMutation('turn/start', params);
      this.pendingRunByProviderTurn.set(response.turn.id, input.localRunId);
      return response;
    } catch (error) {
      const delivery = error instanceof CodexAmbiguousMutationError
        ? 'AMBIGUOUS'
        : 'NOT_DELIVERED';
      if (delivery === 'NOT_DELIVERED') {
        this.clearPendingRunForThread(input.threadId, input.localRunId);
      }
      throw new CodexProviderMutationDeliveryError(
        'turn/start',
        delivery,
        error
      );
    }
  }

  /**
   * On Linux, Codex's sandbox needs what some systems refuse until the person allows it. It is
   * tried before the first turn that needs it, and again until it starts; no such turn starts
   * without it, and the agent's row says how to allow it.
   */
  private async assertSandboxStarts(): Promise<void> {
    const root = this.runtimeRoot();
    if (process.platform !== 'linux' || root.sandboxStarted) return;
    const { executable } = this.supervisor.currentServer!;
    const failure = await execFileOwnedPortable(executable, ['sandbox', '--', '/bin/true'], {
      cwd: this.supervisorOptions.cwd,
      env: sanitizeEnvironment(this.supervisorOptions.environment ?? process.env, CODEX_ENVIRONMENT_POLICY.allowedKeys),
      timeout: 10_000
    }).then(() => undefined, (error: unknown) => error);
    root.sandboxStarted = !failure;
    const diagnostics = root.preflightState.readiness.diagnostics.filter((diagnostic) => diagnostic.code !== SANDBOX_BLOCKED);
    root.preflightState = {
      ...root.preflightState,
      readiness: {
        ...root.preflightState.readiness,
        diagnostics: failure ? [...diagnostics, await linuxSandboxDiagnostic()] : diagnostics
      }
    };
    root.emitProviderUpdate();
    if (failure) throw new CodexProviderMutationDeliveryError('turn/start', 'NOT_DELIVERED', new UserFacingError(`${SANDBOX_BLOCKED_WORDS} Settings › Agents says how to allow it.`));
  }

  async startRuntimeTurn(input: StartAgentRuntimeTurn): Promise<StartedAgentRuntimeTurn> {
    const lane = await this.laneForSession(input.session.id);
    if (lane !== this) return lane.startRuntimeTurn(input);
    assertReadOnlyExecutionContext(input.executionContext);
    if (
      !isSharedReadOnlyRuntimePurpose(input.run.purpose) ||
      agentOwnerScopeKey(input.run.owner) !== agentOwnerScopeKey(input.session.owner) ||
      input.run.sessionId !== input.session.id ||
      input.session.runtimeId !== this.descriptor.id
    ) {
      throw new Error('Codex runtime turns require one attested read-only owner/session.');
    }
    const { attachmentDelivery, profile } = await (async () => {
      try {
        assertAgentTurnAttachmentSelection(
          input.run.attachmentSelection,
          input.attachments
        );
        const attachmentDelivery = prepareCodexAttachmentDelivery({
          prompt: input.prompt,
          sandbox: 'restricted',
          attachments: await verifyAgentTurnAttachments(input.attachments)
        });
        const profile = await codexReadOnlyScopeProfile({
          sessionId: input.session.id,
          scope: {
            primaryCwd: input.executionContext.primaryCwd,
            readOnlyRoots: input.executionContext.readRoots.map(
              (root) => root.canonicalPath
            )
          },
          attachmentPaths: attachmentDelivery.exactGrantPaths,
          gitMetadataRoots: await this.readOnlyGitMetadataRoots(input.executionContext.readRoots),
          runtimeReadRoots: await this.runtimeReadRoots(),
          reasoningEffort: input.executionContext.modelSettings.reasoningEffort
        });
        if (profile.scopeHash !== input.executionContext.permissionProfileHash) {
          throw new Error(
            'Codex permission profile does not match the attested execution context.'
          );
        }
        assertManagedAttachmentAccess(
          input.executionContext.managedAttachments,
          codexExactGrantAttachments({
            sandbox: 'restricted',
            attachments: input.attachments
          })
        );
        return { attachmentDelivery, profile };
      } catch (error) {
        throw runtimeDeliveryError(error);
      }
    })();
    const settings = input.executionContext.modelSettings;
    const readOnlyMcpConfig = await this.readOnlyMcpConfig(
      input.executionContext.primaryCwd
    );
    let opened: CodexThreadTransportResult;
    try {
      opened = await this.openCodexThread({
        operation: input.session.providerSessionId ? 'thread/resume' : 'thread/start',
        threadId: input.session.providerSessionId,
        ephemeral: isDisposableCodexPurpose(input.run.purpose),
        cwd: input.executionContext.primaryCwd,
        settings,
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        config: {
          ...profile.config,
          ...readOnlyMcpConfig,
          // Git inside the sandbox must not read the person's global configuration.
          ...codexGitSubprocessConfig({ worktreePath: input.executionContext.primaryCwd, isolatedHome: this.isolatedHomeDirectory() })
        },
        dynamicTools: [],
        validateResponse: (response) => {
          assertCodexReadOnlyModel(settings, settingsFromThreadResponse(response));
          assertCodexReadOnlyScopeEvidence({
            profileId: profile.profileId,
            primaryCwd: input.executionContext.primaryCwd,
            response: response as CodexPermissionProfileEvidence
          });
        }
      });
    } catch (error) {
      throw runtimeDeliveryError(error);
    }
    const { client, serverInstanceId } = opened;
    const threadId = opened.response.thread.id;
    const threadSessionId = opened.response.thread.sessionId;
    const durableSession = await this.runtimeStore.getSession(input.session.id);
    if (!durableSession) {
      throw new AgentRuntimeDeliveryError(
        'AMBIGUOUS',
        `Agent runtime session disappeared after Codex created thread ${threadId}.`
      );
    }
    if (durableSession.providerSessionId && durableSession.providerSessionId !== threadId) {
      throw new Error('Codex returned a different thread for the agent runtime session.');
    }
    if (
      durableSession.providerSessionId !== threadId ||
      durableSession.providerSessionTreeId !== threadSessionId ||
      !durableSession.materialized
    ) {
      await this.runtimeStore.updateSession(
        durableSession.id,
        durableSession.recordRevision,
        {
          providerSessionId: threadId,
          ...(threadSessionId ? { providerSessionTreeId: threadSessionId } : {}),
          status: 'IDLE',
          materialized: true,
          lastAttachedAt: new Date().toISOString()
        },
        `codex-runtime-thread:${input.run.id}`
      );
    }
    try {
      const response = await this.startCodexProviderTurn({
        client,
        localRunId: input.run.id,
        threadId,
        cwd: input.executionContext.primaryCwd,
        settings,
        prompt: attachmentDelivery.prompt,
        localImagePaths: attachmentDelivery.localImagePaths,
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      });
      // A protocol violation can arrive in the same stdout batch as
      // turn/start's response. Materialize it before the shared orchestrator
      // persists its acknowledgement so the stop cannot be overwritten as
      // RUNNING.
      await this.drainInbound();
      let latest = await this.runtimeStore.getRun(input.run.id);
      if (
        latest?.providerTurnId &&
        isReadOnlyViolationSource(latest.providerTerminalSource) &&
        latest.status === 'INTERRUPTING'
      ) {
        // Codex accepted the interruption. As after acknowledgement, its
        // terminal notification or the interrupt deadline settles the run;
        // stopping App Server first would end every turn it serves.
        await this.waitForRuntimeInterruptDeadline(latest.id, latest.providerTurnId);
        latest = await this.runtimeStore.getRun(input.run.id);
      }
      if (
        latest &&
        isReadOnlyViolationSource(latest.providerTerminalSource) &&
        latest.status === 'INTERRUPTING'
      ) {
        let terminationFailure: unknown;
        try {
          await this.supervisor.terminateUnresponsive(
            latest.terminalReason ??
              'Codex violated the requested read-only turn before its acknowledgement was persisted.'
          );
        } catch (error) {
          terminationFailure = error;
        }
        await this.drainInbound();
        await this.settleRuntimeInterruptDeadline(
          latest.id,
          latest.providerTurnId ?? response.turn.id,
          terminationFailure
        );
      }
      const settled = await this.runtimeStore.getRun(input.run.id);
      if (
        settled &&
        isReadOnlyViolationTerminalSource(settled.providerTerminalSource)
      ) {
        throw new AgentRuntimeDeliveryError(
          'AMBIGUOUS',
          settled.terminalReason ??
            'Codex violated the requested read-only turn.'
        );
      }
      return {
        serverInstanceId,
        providerSessionId: threadId,
        ...(threadSessionId ? { providerSessionTreeId: threadSessionId } : {}),
        providerTurnId: response.turn.id,
        ...(attachmentDelivery.submissions.length > 0
          ? {
              attachmentSubmissions: attachmentDelivery.submissions.map(
                (submission) => ({
                  ...submission,
                  correlation: {
                    kind: 'provider-turn' as const,
                    id: response.turn.id
                  },
                  submittedAt: new Date().toISOString()
                })
              )
            }
          : {}),
        startedAt: response.turn.startedAt
          ? new Date(response.turn.startedAt * 1_000).toISOString()
          : new Date().toISOString()
      };
    } catch (error) {
      throw runtimeDeliveryError(error);
    }
  }

  async interruptRuntimeTurn(input: {
    session: AgentRuntimeSessionRecord;
    run: AgentRuntimeRunRecord;
  }): Promise<void> {
    const lane = await this.laneForSession(input.session.id);
    if (lane !== this) return lane.interruptRuntimeTurn(input);
    if (
      !isSharedReadOnlyRuntimePurpose(input.run.purpose) ||
      agentOwnerScopeKey(input.run.owner) !== agentOwnerScopeKey(input.session.owner) ||
      input.run.sessionId !== input.session.id ||
      !input.session.providerSessionId ||
      !input.run.providerTurnId
    ) {
      throw new AgentRuntimeDeliveryError(
        'NOT_DELIVERED',
        'A runtime interrupt requires one materialized read-only session and turn.'
      );
    }
    const client = await this.ensureClient();
    try {
      await client.requestMutation(
        'turn/interrupt',
        {
          threadId: input.session.providerSessionId,
          turnId: input.run.providerTurnId
        },
        this.interruptRequestTimeoutMs
      );
      this.armRuntimeInterruptDeadline(
        input.run.id,
        input.run.providerTurnId
      );
    } catch (error) {
      if (error instanceof CodexAmbiguousMutationError) {
        throw new AgentRuntimeDeliveryError('AMBIGUOUS', error.message, { cause: error });
      }
      throw new AgentRuntimeDeliveryError(
        'NOT_DELIVERED',
        error instanceof Error ? error.message : String(error),
        { cause: error }
      );
    }
  }

  async resolveExecution(input: ResolveAgentExecution): Promise<ResolvedAgentExecution> {
    const lane = await this.laneForConnectionId(
      effectiveConnectionId(this.descriptor.id, input.settings.connectionId)
    );
    if (lane !== this) return lane.resolveExecution(input);
    const requestedModel = input.settings.model;
    const explicitModel = Boolean(requestedModel && requestedModel !== 'default');
    let models = await this.listModels();
    let model = explicitModel
      ? models.find((candidate) => candidate.id === requestedModel) ??
        models.find((candidate) => candidate.model === requestedModel)
      : models.find((candidate) => candidate.isDefault);
    if (explicitModel && !model) {
      await this.refreshModels();
      models = structuredClone(this.models);
      model =
        models.find((candidate) => candidate.id === requestedModel) ??
        models.find((candidate) => candidate.model === requestedModel);
    }
    if (!model) {
      throw new Error(
        explicitModel
          ? `Codex did not report requested model ${requestedModel}.`
          : 'Codex did not report a default model.'
      );
    }
    // `model/list` does not report the provider dimension. Preserve an
    // explicit provider, otherwise let App Server use its configured provider.
    const modelProvider = input.settings.modelProvider;
    const resolvedModel = modelProvider
      ? {
          ...model,
          id: `${this.descriptor.id}:${modelProvider}/${model.model}`,
          modelProvider
        }
      : model;
    assertModelSupportsAttachments(model, input.attachments);
    const effort = input.settings.reasoningEffort ?? model.defaultReasoningEffort;
    if (effort && !model.supportedReasoningEfforts.includes(effort)) {
      throw new Error(`Reasoning effort ${effort} is not supported by ${model.displayName}.`);
    }
    const settings: AgentExecutionSettings = {
      ...input.settings,
      runtimeId: this.descriptor.id,
      model: model.model,
      modelProvider,
      reasoningEffort: effort,
      serviceTier: input.settings.serviceTier ?? model.defaultServiceTier
    };
    return { settings, model: resolvedModel };
  }

  async createSession(input: CreateAgentSession): Promise<AgentSessionRecord> {
    const lane = await this.laneForSession(input.localSessionId, input.settings);
    if (lane !== this) return lane.createSession(input);
    input = { ...input, settings: this.withLaneConnection(input.settings) };
    const session = await this.requireSession(input.localSessionId);
    const readable = await this.readableFiles(session, input.attachments ?? []);
    if (session.providerSessionId) {
      if (
        !session.materialized ||
        this.unmaterializedThreadAttestations.has(session.id)
      ) {
        return (
          await this.prepareUnmaterializedThreadForTurn(
            session,
            input.settings,
            readable
          )
        ).session;
      }
      return this.attachSession({
        localSessionId: session.id,
        providerSessionId: session.providerSessionId
      });
    }

    return this.startUnmaterializedProviderThread(
      session,
      input.settings,
      readable
    );
  }

  private async startUnmaterializedProviderThread(
    session: AgentSessionRecord,
    settings: AgentExecutionSettings,
    attachments: readonly AgentTurnAttachment[]
  ): Promise<AgentSessionRecord> {
    await this.ensureClient();
    const grantAttachments = codexExactGrantAttachments({
      sandbox: codexAttachmentSandbox(settings),
      attachments
    });
    const config = await this.permissionProfileConfigForSession(
      session,
      settings,
      grantAttachments.map((attachment) => attachment.path)
    );
    const expectedProfileId = permissionProfileIdFromConfig(config);
    const dynamicTools = await this.dynamicToolsForSession(session);
    const inboundFailureGeneration =
      this.inboundMaterializationFailureGeneration;
    let opened: CodexThreadTransportResult;
    try {
      opened = await this.openCodexThread({
        operation: 'thread/start',
        cwd: session.worktreePath,
        settings,
        approvalPolicy: toApprovalPolicy(settings),
        approvalsReviewer: toApprovalsReviewer(settings),
        config,
        developerInstructions: session.standingRules,
        dynamicTools,
        validateResponse: (response) =>
          this.assertProviderPermissionProfileOrFence({
            sessionId: session.id,
            settings,
            worktreePath: session.worktreePath,
            expectedProfileId,
            operation: 'thread/start',
            providerReference: response.thread.id,
            response
          })
      });
    } catch (error) {
      throw taskMutationError(error);
    }
    const response = opened.response;
    this.activePermissionProfiles.set(session.id, {
      providerSessionId: response.thread.id,
      profileId: expectedProfileId,
      loadedOn: opened.serverInstanceId
    });
    const observedSettings = await this.prepareObservedSettings(
      settingsFromThreadResponse(response),
      'Created session observed settings'
    );

    try {
      await this.persistAttachmentAccessContext(
        session.id,
        settings,
        config,
        grantAttachments
      );
      const stored = await this.persistAgentSession(session.id, {
        providerSessionId: response.thread.id,
        providerSessionTreeId: response.thread.sessionId,
        status: mapThreadStatus(response.thread.status),
        materialized: false,
        requestedSettings: settings,
        observedSettings,
        lastAttachedAt: new Date().toISOString()
      });
      await this.recordSettingsObservation(
        stored,
        'THREAD_START_RESPONSE',
        observedSettings
      );
      this.unmaterializedThreadAttestations.set(session.id, {
        providerSessionId: response.thread.id,
        serverInstanceId: opened.serverInstanceId,
        profileFingerprint: threadStartProfileFingerprint(settings, config),
        inboundFailureGeneration
      });
      return stored;
    } catch {
      throw postAcknowledgementPersistenceError('thread/start', response.thread.id);
    }
  }

  async attachSession(ref: AgentSessionRef): Promise<AgentSessionRecord> {
    const lane = await this.laneForSession(ref.localSessionId);
    if (lane !== this) return lane.attachSession(ref);
    const session = await this.requireSession(ref.localSessionId);
    const providerSessionId = ref.providerSessionId ?? session.providerSessionId;
    if (!providerSessionId) {
      throw new Error(`Agent session ${session.id} has not been materialized.`);
    }
    if (
      !session.materialized ||
      this.unmaterializedThreadAttestations.has(session.id)
    ) {
      throw new Error(
        `Agent session ${session.id} has no resumable rollout until its first turn is durably acknowledged.`
      );
    }

    const attachments = await this.attachmentsForStoredAccess(session.id, session.taskId);
    const response = await this.resumeSessionWithProfile(
      session,
      providerSessionId,
      session.requestedSettings,
      attachments
    );
    const observedSettings = await this.prepareObservedSettings(
      settingsFromThreadResponse(response),
      'Resumed session observed settings'
    );

    const stored = await this.persistAgentSession(session.id, {
      providerSessionId: response.thread.id,
      providerSessionTreeId: response.thread.sessionId,
      status: mapThreadStatus(response.thread.status),
      materialized: true,
      observedSettings,
      lastAttachedAt: new Date().toISOString()
    });
    this.unmaterializedThreadAttestations.delete(session.id);
    await this.recordSettingsObservation(
      stored,
      'THREAD_RESUME_RESPONSE',
      observedSettings
    );
    return stored;
  }

  async readSession(ref: AgentSessionRef): Promise<AgentSessionSnapshot> {
    const lane = await this.laneForSession(ref.localSessionId);
    if (lane !== this) return lane.readSession(ref);
    const session = await this.requireSession(ref.localSessionId);
    const providerSessionId = ref.providerSessionId ?? session.providerSessionId;
    const snapshot = await this.taskRuntime.snapshot();
    const runs = snapshot.runs
      .filter((run) => run.sessionId === session.id)
      .map((run) => ({
        id: run.id,
        providerTurnId: run.providerTurnId,
        status: run.status
      }));
    if (
      !providerSessionId ||
      !session.materialized ||
      this.unmaterializedThreadAttestations.has(session.id)
    ) {
      return { session, runs };
    }
    const client = await this.ensureClient();
    const response = await client.request('thread/read', {
      threadId: providerSessionId,
      includeTurns: true
    });
    // `materialized` is also the durable no-resend fence for a possibly
    // submitted first turn. A temporarily empty provider read must never
    // downgrade that local safety fact.
    const materialized = session.materialized || response.thread.turns.length > 0;
    const stored = await this.persistAgentSession(session.id, {
      status: mapThreadStatus(response.thread.status),
      materialized
    });
    if (materialized) {
      this.unmaterializedThreadAttestations.delete(session.id);
    }
    return {
      session: stored,
      runs
    };
  }

  private async readOnlyMcpConfig(
    cwd: string
  ): Promise<Record<string, JsonValue>> {
    const executable = this.supervisor.currentServer?.executable;
    if (!executable) {
      throw runtimeDeliveryError(
        new Error('Codex MCP configuration could not be inspected for this read-only turn.')
      );
    }
    try {
      return await listDisabledCodexMcpServerThreadConfig(
        executable,
        cwd,
        this.supervisorOptions.environment
      );
    } catch {
      throw runtimeDeliveryError(
        new Error('Codex MCP configuration could not be inspected for this read-only turn.')
      );
    }
  }

  async startTurn(input: StartAgentTurn): Promise<AgentTurn> {
    const lane = await this.laneForSession(input.session.localSessionId, input.settings);
    if (lane !== this) return lane.startTurn(input);
    const attachments = input.attachments ?? [];
    let session = await this.requireSession(input.session.localSessionId);
    const settings = this.withLaneConnection(input.settings ?? session.requestedSettings);
    if (attachments.length > 0 || input.mode === 'DESIGN') {
      // A connection's lane reads its catalog on its first turn, which may follow a restart.
      if (this.models.length === 0) await this.refreshModels();
      const selectedModel =
        this.models.find((candidate) => candidate.model === settings.model) ??
        this.models.find((candidate) => candidate.id === settings.model) ??
        this.models.find((candidate) => candidate.isDefault);
      if (!selectedModel) {
        throw new Error('Codex did not report an available model for this turn.');
      }
      if (
        input.mode === 'DESIGN' &&
        !selectedModel.inputModalities.some(
          (modality) => modality.toLowerCase() === 'image'
        )
      ) {
        throw new Error(
          'Design browser verification requires a Codex model with image input support.'
        );
      }
      if (attachments.length > 0) {
        assertModelSupportsAttachments(selectedModel, attachments);
      }
    }
    const run = await this.taskRuntime.getRun(input.localRunId);
    if (!run) {
      throw new Error(`Cannot submit missing Codex run ${input.localRunId}.`);
    }
    assertAgentTurnAttachmentSelection(run.attachmentSelection, attachments);
    const verifiedAttachments = await verifyAgentTurnAttachments(attachments);
    if (!session.providerSessionId) {
      session = await this.createSession({
        runtimeId: this.descriptor.id,
        localSessionId: session.id,
        taskId: session.taskId,
        iterationId: session.iterationId,
        worktreeId: session.worktreeId,
        worktreePath: session.worktreePath,
        settings,
        attachments: verifiedAttachments
      });
    }

    const attachmentDelivery = prepareCodexAttachmentDelivery({
      prompt: input.prompt,
      sandbox: codexAttachmentSandbox(settings),
      attachments: verifiedAttachments
    });
    const readable = await this.readableFiles(session, verifiedAttachments);
    const requiresFirstTurnFence = !session.materialized;
    let client: CodexRpcClient;
    let serverInstanceId: string;
    let providerThreadId: string;
    let firstTurnProfileFingerprint: string | undefined;
    let firstTurnInboundFailureGeneration: number | undefined;
    if (session.materialized) {
      client = await this.ensureClient();
      const server = this.supervisor.currentServer;
      const loadedThreadId = session.providerSessionId;
      if (!server || client.serverInstanceId !== server.id || !loadedThreadId) {
        throw new Error('Codex App Server is not ready to resume a turn.');
      }
      // A follow-up never resumes a thread this App Server has loaded.
      const profileResponse = await this.resumeSessionWithProfile(
        session,
        loadedThreadId,
        settings,
        readable,
        { whenNotLoaded: true }
      );
      if (this.boundClient !== client || this.supervisor.currentServer?.id !== server.id) {
        throw new Error(
          'Codex App Server changed after attesting the resumed thread; retry the turn on the current server.'
        );
      }
      if (profileResponse) {
        const observedSettings = await this.prepareObservedSettings(
          settingsFromThreadResponse(profileResponse),
          'Turn permission profile observed settings'
        );
        session = await this.persistAgentSession(session.id, {
          providerSessionId: profileResponse.thread.id,
          providerSessionTreeId: profileResponse.thread.sessionId,
          requestedSettings: settings,
          observedSettings,
          lastAttachedAt: new Date().toISOString()
        });
        await this.recordSettingsObservation(
          session,
          'THREAD_RESUME_RESPONSE',
          observedSettings,
          input.localRunId
        );
      }
      providerThreadId = profileResponse?.thread.id ?? loadedThreadId;
      serverInstanceId = server.id;
    } else {
      const prepared = await this.prepareUnmaterializedThreadForTurn(
        session,
        settings,
        readable
      );
      session = prepared.session;
      client = prepared.client;
      serverInstanceId = prepared.serverInstanceId;
      providerThreadId = prepared.providerSessionId;
      firstTurnProfileFingerprint = prepared.profileFingerprint;
      firstTurnInboundFailureGeneration = prepared.inboundFailureGeneration;
    }
    await this.persistRun(input.localRunId, {
      serverInstanceId,
      status: 'STARTING',
      lastEventAt: new Date().toISOString()
    });
    if (requiresFirstTurnFence) {
      // Persist the no-resend fence before provider input. If Task Monki loses
      // the `turn/start` acknowledgement, this session must resume/reconcile
      // the possible rollout; it must never be mistaken for a replaceable
      // empty thread after restart or explicit recovery resolution.
      session = await this.persistAgentSession(session.id, { materialized: true });

      // Store writes above yield to already parsed App Server notifications.
      // Drain them before the mutation boundary, then synchronously prove that
      // the empty thread is still owned by the same live process and carries
      // the exact permission profile that was attested at thread/start.
      await this.drainInbound();
      const currentAttestation = this.unmaterializedThreadAttestations.get(
        session.id
      );
      const boundaryFailure = this.securityBoundaryViolation
        ? this.securityBoundaryViolation
        : this.boundClient !== client ||
            this.supervisor.currentServer?.id !== serverInstanceId ||
            currentAttestation?.providerSessionId !== providerThreadId ||
            currentAttestation?.serverInstanceId !== serverInstanceId ||
            currentAttestation?.profileFingerprint !== firstTurnProfileFingerprint ||
            currentAttestation?.inboundFailureGeneration !==
              firstTurnInboundFailureGeneration ||
            this.inboundMaterializationFailureGeneration !==
              firstTurnInboundFailureGeneration
          ? 'Codex App Server or its permission attestation changed before the first turn was submitted.'
          : undefined;
      if (boundaryFailure) {
        const restored = await this.restoreEmptyThreadAfterFirstTurnDidNotStart({
          localRunId: input.localRunId,
          localSessionId: session.id,
          providerSessionId: providerThreadId,
          expectedInboundFailureGeneration: firstTurnInboundFailureGeneration
        });
        if (!restored) {
          this.unmaterializedThreadAttestations.delete(session.id);
          throw new AgentMutationAmbiguousError(
            'turn/start',
            `${boundaryFailure} Task Monki could not prove that the provider has no turn evidence, so the no-resend fence remains in place.`
          );
        }
        this.unmaterializedThreadAttestations.delete(session.id);
        throw new Error(boundaryFailure);
      }
    }
    if (!requiresFirstTurnFence && isCompactCommand(input.prompt)) {
      const providerTurnId = await this.startCodexCompaction({ client, localRunId: input.localRunId, threadId: providerThreadId })
        .catch((error: unknown) => { throw taskMutationError(error); });
      // Its start is recorded by then, and its end can be.
      await this.persistAgentSession(session.id, { requestedSettings: settings, lastAttachedAt: new Date().toISOString() });
      return { localRunId: input.localRunId, providerTurnId };
    }
    let response: TurnStartResponse;
    try {
      const collaboration = await this.codexCollaborationModeForSession(session, input, settings);
      response = await this.startCodexProviderTurn({
        client,
        localRunId: input.localRunId,
        threadId: providerThreadId,
        cwd: session.worktreePath,
        settings,
        prompt: attachmentDelivery.prompt,
        localImagePaths: attachmentDelivery.localImagePaths,
        approvalPolicy: toApprovalPolicy(settings),
        approvalsReviewer: toApprovalsReviewer(settings),
        ...(collaboration
          ? { collaborationMode: collaboration.collaborationMode }
          : {})
      });
    } catch (error) {
      const providerCause = providerMutationCause(error);
      const mapped = taskMutationError(error);
      if (requiresFirstTurnFence && providerCause instanceof CodexRpcError) {
        const restored = await this.restoreEmptyThreadAfterFirstTurnDidNotStart({
          localRunId: input.localRunId,
          localSessionId: session.id,
          providerSessionId: providerThreadId,
          expectedInboundFailureGeneration: firstTurnInboundFailureGeneration
        });
        if (!restored) {
          this.unmaterializedThreadAttestations.delete(session.id);
          throw new AgentMutationAmbiguousError(
            'turn/start',
            `Codex returned a definitive turn/start error, but Task Monki observed or could not exclude provider turn evidence. The no-resend fence remains in place. Provider error: ${mapped.message}`
          );
        }
        if (mapped instanceof AgentProviderSessionMissingError) {
          this.unmaterializedThreadAttestations.delete(session.id);
        }
      } else if (requiresFirstTurnFence) {
        // A timeout, transport loss, or other non-response cannot prove that
        // the provider rejected the prompt. Retain the durable materialized
        // fence and stop treating the thread as a reusable empty allocation.
        this.unmaterializedThreadAttestations.delete(session.id);
      }
      throw mapped;
    }

    try {
      await this.persistRun(input.localRunId, {
        providerTurnId: response.turn.id,
        serverInstanceId,
        status: 'RUNNING',
        ...(attachmentDelivery.submissions.length > 0
          ? {
              attachmentSubmissions: attachmentDelivery.submissions.map(
                (submission) => ({
                  ...submission,
                  correlation: {
                    kind: 'provider-turn' as const,
                    id: response.turn.id
                  },
                  submittedAt: new Date().toISOString()
                })
              )
            }
          : {}),
        lastEventAt: new Date().toISOString()
      });
      await this.persistAgentSession(session.id, {
        status: 'ACTIVE',
        materialized: true,
        requestedSettings: settings,
        lastAttachedAt: new Date().toISOString()
      });
      this.pendingRunByProviderTurn.delete(response.turn.id);
      this.clearPendingRunForThread(providerThreadId, input.localRunId);
      this.unmaterializedThreadAttestations.delete(session.id);
    } catch (persistenceError) {
      const fenceReason =
        `Codex acknowledged turn/start (${response.turn.id}), but Task Monki could not persist the acknowledgement.`;
      // Preserve the provider correlation independently of richer run state
      // such as attachment submission evidence. This best-effort write lets a
      // replacement App Server reconcile the acknowledged turn without ever
      // resending its prompt.
      await this.persistRun(input.localRunId, {
          providerTurnId: response.turn.id,
          serverInstanceId,
          lastEventAt: new Date().toISOString()
        })
        .catch(() => undefined);
      try {
        await this.supervisor.terminateUnresponsive(fenceReason);
        await this.drainInbound();
        this.unmaterializedThreadAttestations.delete(session.id);
      } catch (terminationError) {
        const persistenceDetail =
          persistenceError instanceof Error
            ? persistenceError.message
            : String(persistenceError);
        const terminationDetail =
          terminationError instanceof Error
            ? terminationError.message
            : String(terminationError);
        throw new AgentMutationAmbiguousError(
          'turn/start',
          `${fenceReason} The App Server lifecycle is fenced because process termination could not be confirmed (${terminationDetail}). Persistence failure: ${persistenceDetail}`
        );
      }
      throw postAcknowledgementPersistenceError('turn/start', response.turn.id);
    }
    return { localRunId: input.localRunId, providerTurnId: response.turn.id };
  }

  async steerTurn(input: SteerAgentTurn): Promise<void> {
    const lane = await this.laneForSession(input.session.localSessionId);
    if (lane !== this) return lane.steerTurn(input);
    const session = await this.requireSession(input.session.localSessionId);
    if (!session.providerSessionId) {
      throw new Error('Cannot steer a session without a provider thread id.');
    }
    const client = await this.ensureClient();
    try {
      const response = await client.requestMutation('turn/steer', {
        threadId: session.providerSessionId,
        clientUserMessageId: input.clientMessageId,
        input: [{ type: 'text', text: input.prompt, text_elements: [] }],
        expectedTurnId: input.providerTurnId
      });
      if (response.turnId !== input.providerTurnId) {
        throw new Error(
          `Codex accepted steering for unexpected turn ${response.turnId}.`
        );
      }
    } catch (error) {
      throw mapMutationError('turn/steer', error);
    }
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, input.providerTurnId);
    if (run) {
      await this.recordRunActivity(run, 'turn/steered', {
        clientMessageId: input.clientMessageId
      });
    }
  }

  async interruptTurn(input: InterruptAgentTurn): Promise<void> {
    const lane = await this.laneForSession(input.session.localSessionId);
    if (lane !== this) return lane.interruptTurn(input);
    const session = await this.requireSession(input.session.localSessionId);
    if (!session.providerSessionId) {
      throw new Error('Cannot interrupt a session without a provider thread id.');
    }
    const providerSessionId = session.providerSessionId;
    const client = await this.ensureClient();
    const interrupt = async (providerTurnId: string): Promise<void> => {
      await client.requestMutation(
        'turn/interrupt',
        {
          threadId: providerSessionId,
          turnId: providerTurnId
        },
        this.interruptRequestTimeoutMs
      );
    };
    try {
      await interrupt(input.providerTurnId);
    } catch (error) {
      const mapped = mapMutationError('turn/interrupt', error);
      if (mapped instanceof AgentMutationAmbiguousError) {
        await this.recordInterruptAmbiguity(input.providerTurnId, mapped.message);
        this.armInterruptDeadline(input.providerTurnId);
        return;
      }
      const activeTurnId = activeTurnIdFromInterruptMismatch(mapped);
      if (activeTurnId && activeTurnId !== input.providerTurnId) {
        const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, input.providerTurnId);
        const activeTurnOwner = await this.taskRuntime.getRunByProviderTurnId(
          this.descriptor.id,
          activeTurnId
        );
        if (
          run?.sessionId === session.id &&
          ACTIVE_RUN_STATES.includes(run.status) &&
          (!activeTurnOwner || activeTurnOwner.id === run.id)
        ) {
          const updatedRun = await this.persistRun(run.id, {
            providerTurnId: activeTurnId,
            lastEventAt: new Date().toISOString()
          });
          await this.recordRunActivity(updatedRun, 'turn/interrupt/retargeted', {
            previousProviderTurnId: input.providerTurnId,
            providerTurnId: activeTurnId
          });
          try {
            await interrupt(activeTurnId);
          } catch (retryError) {
            const retryMapped = mapMutationError('turn/interrupt', retryError);
            if (retryMapped instanceof AgentMutationAmbiguousError) {
              await this.recordInterruptAmbiguity(activeTurnId, retryMapped.message);
              this.armInterruptDeadline(activeTurnId);
              return;
            }
            await this.recordInterruptRefusal(activeTurnId, retryMapped);
            return;
          }
          this.armInterruptDeadline(activeTurnId);
          return;
        }
      }
      await this.recordInterruptRefusal(input.providerTurnId, mapped);
      return;
    }
    this.armInterruptDeadline(input.providerTurnId);
  }

  /**
   * A stop Codex refused. The run already shows Stopping (CANCEL_REQUESTED), and the person asked
   * for it to end, so the same deadline as an unconfirmed stop ends it: Codex is stopped if the
   * turn has not ended by then. Without it the run would stay Stopping with no end.
   */
  private async recordInterruptRefusal(providerTurnId: string, refusal: Error): Promise<void> {
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, providerTurnId);
    if (run && ACTIVE_RUN_STATES.includes(run.status)) {
      await this.recordRunActivity(run, 'turn/interrupt/refused', { providerTurnId, reason: refusal.message });
    }
    this.armInterruptDeadline(providerTurnId);
  }

  async forkSession(input: ForkAgentSession): Promise<AgentSessionRecord> {
    // A fork is made by its source's App Server, so it runs on its source's connection.
    const lane = await this.laneForSession(input.sourceSession.localSessionId, input.settings);
    if (lane !== this) return lane.forkSession(input);
    input = { ...input, settings: this.withLaneConnection(input.settings) };
    const source = await this.requireSession(input.sourceSession.localSessionId);
    const target = await this.requireSession(input.localSessionId);
    const client = await this.ensureClient();
    const attachments = input.attachments ?? [];
    const verifiedAttachments = await verifyAgentTurnAttachments(attachments);
    const grantAttachments = codexExactGrantAttachments({
      sandbox: codexAttachmentSandbox(input.settings),
      attachments: await this.readableFiles(target, verifiedAttachments)
    });
    const providerSessionId =
      input.sourceSession.providerSessionId ?? source.providerSessionId;
    if (!providerSessionId) {
      throw new Error('Cannot fork a session without a provider thread id.');
    }
    const config = await this.permissionProfileConfigForSession(
      target,
      input.settings,
      grantAttachments.map((attachment) => attachment.path)
    );
    const expectedProfileId = permissionProfileIdFromConfig(config);
    const dynamicTools = await this.dynamicToolsForSession(target);
    let response;
    try {
      response = await client.requestMutation('thread/fork', withDynamicTools({
        threadId: providerSessionId,
        model: input.settings.model ?? null,
        modelProvider: input.settings.modelProvider ?? null,
        serviceTier: input.settings.serviceTier ?? null,
        cwd: target.worktreePath,
        approvalPolicy: toApprovalPolicy(input.settings),
        approvalsReviewer: toApprovalsReviewer(input.settings),
        config: codexThreadConfig(config),
        ...(target.standingRules ? { developerInstructions: target.standingRules } : {}),
        ...(input.throughProviderTurnId ? { lastTurnId: input.throughProviderTurnId } : {}),
        excludeTurns: true,
        ephemeral: false
      }, dynamicTools));
    } catch (error) {
      throw mapMutationError('thread/fork', error);
    }
    await this.assertProviderPermissionProfileOrFence({
      sessionId: target.id,
      settings: input.settings,
      worktreePath: target.worktreePath,
      expectedProfileId,
      operation: 'thread/fork',
      providerReference: response.thread.id,
      response
    });
    // The source goes on where the fork is a copy; its own thread stays loaded.
    if (!input.copy && response.thread.id !== providerSessionId) {
      await client
        .requestMutation(
          'thread/unsubscribe',
          { threadId: providerSessionId },
          2_000
        )
        .catch(() => undefined);
      const sourceProfile = this.activePermissionProfiles.get(source.id);
      if (sourceProfile) this.activePermissionProfiles.set(source.id, { ...sourceProfile, loadedOn: undefined });
    }
    this.activePermissionProfiles.set(target.id, {
      providerSessionId: response.thread.id,
      profileId: expectedProfileId,
      loadedOn: client.serverInstanceId
    });
    const observedSettings = await this.prepareObservedSettings(
      settingsFromThreadResponse(response),
      'Forked session observed settings'
    );
    try {
      await this.persistAttachmentAccessContext(
        target.id,
        input.settings,
        config,
        grantAttachments
      );
      const stored = await this.persistAgentSession(target.id, {
        providerSessionId: response.thread.id,
        providerSessionTreeId: response.thread.sessionId,
        status: mapThreadStatus(response.thread.status),
        materialized: true,
        requestedSettings: input.settings,
        observedSettings,
        lastAttachedAt: new Date().toISOString()
      });
      await this.recordSettingsObservation(
        stored,
        'THREAD_FORK_RESPONSE',
        observedSettings
      );
      return stored;
    } catch {
      throw postAcknowledgementPersistenceError('thread/fork', response.thread.id);
    }
  }

  async releaseSession(ref: AgentSessionRef): Promise<void> {
    const lane = await this.laneForSession(ref.localSessionId);
    if (lane !== this) return lane.releaseSession(ref);
    await this.drainInbound();
    const runtimeSession = await this.runtimeStore.getSession(ref.localSessionId);
    if (
      runtimeSession &&
      (await this.isSharedReadOnlyRuntimeSession(runtimeSession))
    ) {
      if (
        ref.providerSessionId &&
        runtimeSession.providerSessionId &&
        ref.providerSessionId !== runtimeSession.providerSessionId
      ) {
        throw new Error('Codex session release does not match the stored provider thread.');
      }
      const unresolvedRun = (
        await this.runtimeStore.getRunsRequiringRecovery({
          owner: runtimeSession.owner,
          includeQueued: true
        })
      ).find((run) => run.sessionId === runtimeSession.id);
      if (unresolvedRun) {
        throw new Error(
          `Cannot release Codex session ${runtimeSession.id} while run ${unresolvedRun.id} is ${unresolvedRun.status}.`
        );
      }
      const providerSessionId =
        ref.providerSessionId ?? runtimeSession.providerSessionId;
      const client = this.supervisor.currentClient;
      if (providerSessionId && client) {
        await client.requestMutation('thread/unsubscribe', {
          threadId: providerSessionId
        });
      }
      if (providerSessionId && runtimeSession.status !== 'NOT_LOADED') {
        await this.runtimeStore.updateSession(
          runtimeSession.id,
          runtimeSession.recordRevision,
          { status: 'NOT_LOADED' },
          `codex-runtime-release:${runtimeSession.id}`
        );
      }
      this.activePermissionProfiles.delete(runtimeSession.id);
      this.recoveryRunBySession.delete(runtimeSession.id);
      this.unmaterializedThreadAttestations.delete(runtimeSession.id);
      return;
    }
    const session = await this.requireSession(ref.localSessionId);
    if (
      ref.providerSessionId &&
      session.providerSessionId &&
      ref.providerSessionId !== session.providerSessionId
    ) {
      throw new Error('Codex session release does not match the stored provider thread.');
    }
    const activeRun = (await this.taskRuntime.snapshot()).runs.find(
      (run) =>
        run.sessionId === session.id &&
        ACTIVE_RUN_STATES.includes(run.status)
    );
    if (activeRun) {
      throw new Error(
        `Cannot release Codex session ${session.id} while run ${activeRun.id} is ${activeRun.status}.`
      );
    }
    const providerSessionId = ref.providerSessionId ?? session.providerSessionId;
    const client = this.supervisor.currentClient;
    if (providerSessionId && client) {
      await client.requestMutation('thread/unsubscribe', {
        threadId: providerSessionId
      });
    }
    if (providerSessionId) {
      await this.persistAgentSession(session.id, { status: 'NOT_LOADED' });
    }
    this.activePermissionProfiles.delete(session.id);
    this.recoveryRunBySession.delete(session.id);
    this.unmaterializedThreadAttestations.delete(session.id);
  }

  async releaseTask(taskId: string): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    const sessions = snapshot.agentSessions.filter(
      (session) => session.runtimeId === this.descriptor.id && session.taskId === taskId
    );
    for (const session of sessions) {
      try {
        await this.releaseSession({
          localSessionId: session.id,
          providerSessionId: session.providerSessionId
        });
      } catch (error) {
        // A connection that no longer exists has no process holding its sessions.
        if (!(error instanceof CodexUnknownConnectionError)) throw error;
      }
    }
  }

  async deleteDesignTaskThreads(taskId: string): Promise<void> {
    const root = this.runtimeRoot();
    if (root !== this) return root.deleteDesignTaskThreads(taskId);
    const snapshot = await this.taskRuntime.snapshot();
    const task = await this.taskStore.getTask(taskId);
    if (task?.kind !== 'DESIGN') {
      throw new Error('Design not found for Codex thread cleanup.');
    }
    const sessions = snapshot.agentSessions.filter(
      (session) => session.runtimeId === this.descriptor.id && session.taskId === taskId
    );
    if (
      snapshot.runs.some(
        (run) => run.taskId === taskId && ACTIVE_RUN_STATES.includes(run.status)
      )
    ) {
      throw new Error('Stop the active Design Run before deleting its Codex threads.');
    }
    // Each connection's threads live in its own home, and its own App Server deletes them.
    const byConnection = new Map<string, AgentSessionRecord[]>();
    for (const session of sessions) {
      const connectionId = (await this.sessionConnectionId(session.id)) ?? this.connectionId;
      byConnection.set(connectionId, [...(byConnection.get(connectionId) ?? []), session]);
    }
    for (const [connectionId, laneSessions] of byConnection) {
      let lane: CodexAppServerAdapter;
      try {
        lane = await this.laneForConnectionId(connectionId);
      } catch (error) {
        // A forgotten connection's home, and its threads, are gone.
        if (error instanceof CodexUnknownConnectionError) continue;
        throw error;
      }
      await lane.deleteDesignThreads(laneSessions);
    }
  }

  /** Deletes one connection's Design threads of a task, children first. */
  private async deleteDesignThreads(sessions: readonly AgentSessionRecord[]): Promise<void> {
    const treeIds = new Set(
      sessions.flatMap((session) =>
        session.providerSessionTreeId ? [session.providerSessionTreeId] : []
      )
    );
    const explicitIds = new Set(
      sessions.flatMap((session) =>
        session.providerSessionId ? [session.providerSessionId] : []
      )
    );
    if (treeIds.size === 0 && explicitIds.size === 0) {
      for (const session of sessions) {
        await this.releaseSession({
          localSessionId: session.id,
          providerSessionId: session.providerSessionId
        });
      }
      return;
    }
    const ownedWorktreePaths = new Set(
      await Promise.all(sessions.map((session) => canonicalPath(session.worktreePath)))
    );
    const client = await this.ensureClient();
    const listOwned = async (): Promise<Thread[]> => {
      const all = await listAllCodexThreads(client);
      const selected = all.filter(
        (thread) => treeIds.has(thread.sessionId) || explicitIds.has(thread.id)
      );
      const canonicalThreadPaths = new Map(
        await Promise.all(
          selected.map(async (thread) => [thread.id, await canonicalPath(thread.cwd)] as const)
        )
      );
      for (const treeId of treeIds) {
        const tree = selected.filter((thread) => thread.sessionId === treeId);
        if (
          tree.length > 0 &&
          !tree.some(
            (thread) =>
              explicitIds.has(thread.id) &&
              ownedWorktreePaths.has(canonicalThreadPaths.get(thread.id)!)
          )
        ) {
          throw new Error('Codex thread tree does not match the Design worktree.');
        }
      }
      if (
        selected.some(
          (thread) =>
            !treeIds.has(thread.sessionId) &&
            !ownedWorktreePaths.has(canonicalThreadPaths.get(thread.id)!)
        )
      ) {
        throw new Error('Codex thread does not match the Design worktree.');
      }
      return selected;
    };
    let owned = await listOwned();
    const byId = new Map(owned.map((thread) => [thread.id, thread]));
    owned = owned.sort(
      (left, right) => threadDepth(right, byId) - threadDepth(left, byId)
    );
    for (const thread of owned) {
      try {
        await client.requestMutation('thread/delete', { threadId: thread.id });
      } catch (error) {
        const remaining = await listOwned();
        if (remaining.some((candidate) => candidate.id === thread.id)) throw error;
      }
    }
    for (const session of sessions) {
      this.activePermissionProfiles.delete(session.id);
      this.recoveryRunBySession.delete(session.id);
      this.unmaterializedThreadAttestations.delete(session.id);
    }
  }

  deleteTaskProviderHistory(taskId: string): Promise<void> {
    return this.deleteDesignTaskThreads(taskId);
  }

  async respondToInteraction(input: AgentInteractionResponse): Promise<void> {
    const lane = await this.laneForSession(input.interaction.sessionId);
    if (lane !== this) return lane.respondToInteraction(input);
    const { interaction, decision } = input;
    const client = this.supervisor.currentClient;
    const server = this.supervisor.currentServer;
    if (
      !client ||
      !server ||
      server.id !== interaction.serverInstanceId ||
      client.serverInstanceId !== interaction.serverInstanceId
    ) {
      throw new Error('The interaction belongs to a prior Codex App Server instance.');
    }
    if (interaction.status !== 'RESPONDING') {
      throw new Error(
        `Interaction request ${interaction.id} is ${interaction.status}; expected RESPONDING.`
      );
    }

    try {
      await client.respond(
        interaction.providerRequestId,
        mapCodexInteractionResponse(decision),
        async (reference) => {
          await this.persistInteractionTransition(
            interaction.id,
            'RESPONDING',
            {
              status: 'RESPONDING',
              responseRawMessage: reference
            }
          );
        }
      );
    } catch (error) {
      throw mapMutationError('server-request/response', error);
    }
  }

  async reconcile(): Promise<AgentReconciliationResult> {
    if (this.parentLane) return this.reconcileRuns(false);
    const lanes = await this.reconcileConnectionLanes(false);
    const own = await this.reconcileRuns(false);
    return {
      reconciledSessionIds: [...lanes.reconciledSessionIds, ...own.reconciledSessionIds],
      recoveryRequiredSessionIds: [
        ...lanes.recoveryRequiredSessionIds,
        ...own.recoveryRequiredSessionIds
      ]
    };
  }

  /**
   * Recovers the unfinished runs of each connection Task Monki signs in on that connection's
   * own App Server, whatever its sign-in state: Codex reads a thread back without an
   * account. A connection whose Codex cannot start, or that no longer exists, keeps its runs
   * for the next recovery.
   */
  private async reconcileConnectionLanes(
    includePersistedQueuedRuns: boolean
  ): Promise<AgentReconciliationResult> {
    const result: AgentReconciliationResult = {
      reconciledSessionIds: [],
      recoveryRequiredSessionIds: []
    };
    const runs = await this.taskRuntime.getRunsRequiringRecovery({
      includeQueued: includePersistedQueuedRuns,
      runtimeId: this.descriptor.id
    });
    // Each connection that holds an unfinished run.
    const connectionIds = new Set<string>();
    for (const run of runs) {
      const connectionId = await this.sessionConnectionId(run.sessionId);
      if (connectionId !== undefined && connectionId !== this.connectionId) connectionIds.add(connectionId);
    }
    for (const connectionId of connectionIds) {
      try {
        const lane = await this.laneForConnectionId(connectionId);
        const recovered = await lane.reconcileRuns(includePersistedQueuedRuns);
        result.reconciledSessionIds.push(...recovered.reconciledSessionIds);
        result.recoveryRequiredSessionIds.push(...recovered.recoveryRequiredSessionIds);
      } catch (error) {
        // One warning says it, however many connections or attempts failed.
        if (
          !this.preflightState.readiness.diagnostics.some(
            (diagnostic) => diagnostic.code === 'CONNECTION_RECOVERY_FAILED'
          )
        ) {
          this.preflightState = appendRuntimeDiagnostic(
            this.preflightState,
            warningDiagnostic(
              'CONNECTION_RECOVERY_FAILED',
              'HEALTH',
              'A connection\'s Codex runs could not be recovered yet.',
              errorMessage(error)
            )
          );
        }
      }
    }
    return result;
  }

  private async adoptRecoveredProviderTurn(
    session: AgentSessionRecord,
    runId: string,
    providerTurnId: string,
    serverInstanceId: string
  ): Promise<RunRecord | undefined> {
    const claimed = await this.ensureRunForSession(session, providerTurnId);
    if (!claimed || claimed.id !== runId) {
      return undefined;
    }
    if (claimed.status !== 'RECOVERY_REQUIRED') {
      return claimed.status === 'RUNNING' ? claimed : undefined;
    }
    const recovered = await this.persistRun(claimed.id, {
      status: 'RUNNING',
      recoveryState: 'RECOVERED',
      serverInstanceId,
      lastEventAt: new Date().toISOString()
    });
    await this.recordReconciliation(
      claimed,
      'RUNNING',
      'RECOVERED',
      false
    );
    return (await this.taskRuntime.getRun(recovered.id)) ?? recovered;
  }

  private async reconcileRuns(
    includePersistedQueuedRuns: boolean,
    targetRunIds?: ReadonlySet<string>
  ): Promise<AgentReconciliationResult> {
    const runs: RunRecord[] = [];
    for (const run of await this.taskRuntime.getRunsRequiringRecovery({
      includeQueued: includePersistedQueuedRuns,
      runtimeId: this.descriptor.id
    })) {
      // Each connection's runs are recovered on its own App Server.
      if ((!targetRunIds || targetRunIds.has(run.id)) && (await this.ownsSession(run.sessionId))) {
        runs.push(run);
      }
    }
    const reconciledSessionIds = new Set<string>();
    const recoveryRequiredSessionIds = new Set<string>();
    if (runs.length === 0) {
      return { reconciledSessionIds: [], recoveryRequiredSessionIds: [] };
    }

    const client = await this.ensureClient();
    for (const run of runs) {
      const session = await this.taskRuntime.getAgentSession(run.sessionId);
      if (!session?.providerSessionId) {
        await this.recordReconciliation(run, 'LOST', 'UNRECOVERABLE', true);
        recoveryRequiredSessionIds.add(run.sessionId);
        continue;
      }
      if (!run.providerTurnId) {
        await this.recordReconciliation(
          run,
          'RECOVERY_REQUIRED',
          'REQUIRES_USER_ACTION',
          false
        );
        recoveryRequiredSessionIds.add(run.sessionId);
        continue;
      }

      const finishReconciliation = this.beginRunReconciliation(run.id);
      this.recoveryRunBySession.set(session.id, run.id);
      try {
        const attachments = toAgentTurnAttachments(
          await this.taskStore.prepareRunAttachments(run.id, run.taskId)
        );
        assertAgentTurnAttachmentSelection(run.attachmentSelection, attachments);
        const response = await this.resumeSessionWithProfile(
          session,
          session.providerSessionId,
          session.requestedSettings,
          await this.attachmentsForStoredAccess(session.id, session.taskId),
          { allowProfileFork: false }
        );
        const observedSettings = await this.prepareObservedSettings(
          settingsFromThreadResponse(response),
          'Recovery resume observed settings'
        );
        await this.persistAgentSession(session.id, {
          status: mapThreadStatus(response.thread.status),
          materialized: true,
          observedSettings,
          lastAttachedAt: new Date().toISOString()
        });
        await this.recordSettingsObservation(
          session,
          'RECOVERY_RESUME_RESPONSE',
          observedSettings,
          run.id
        );
        const activeProviderTurns = response.thread.turns.filter(
          (turn) => mapTurnStatus(turn.status) === 'RUNNING'
        );
        if (activeProviderTurns.length === 1) {
          const recovered = await this.adoptRecoveredProviderTurn(
            session,
            run.id,
            activeProviderTurns[0]!.id,
            client.serverInstanceId
          );
          if (recovered) {
            reconciledSessionIds.add(run.sessionId);
          } else {
            recoveryRequiredSessionIds.add(run.sessionId);
          }
          continue;
        }
        if (activeProviderTurns.length > 1) {
          await this.recordReconciliation(
            run,
            'RECOVERY_REQUIRED',
            'REQUIRES_USER_ACTION',
            false
          );
          recoveryRequiredSessionIds.add(run.sessionId);
          continue;
        }

        const providerTurn = response.thread.turns.find(
          (turn) => turn.id === run.providerTurnId
        );
        if (!providerTurn) {
          await this.recordReconciliation(
            run,
            'RECOVERY_REQUIRED',
            'REQUIRES_USER_ACTION',
            false
          );
          recoveryRequiredSessionIds.add(run.sessionId);
          continue;
        }
        const status = mapTurnStatus(providerTurn.status);
        let reconciledRun: RunRecord | undefined;
        if (status === 'RUNNING') {
          reconciledRun = await this.adoptRecoveredProviderTurn(
            session,
            run.id,
            providerTurn.id,
            client.serverInstanceId
          );
        } else {
          reconciledRun = await this.finalizeRecoveredTurn(run, providerTurn);
        }
        if (
          reconciledRun &&
          (reconciledRun.status === 'RUNNING' ||
            isTerminalRunStatus(reconciledRun.status))
        ) {
          reconciledSessionIds.add(run.sessionId);
        } else {
          recoveryRequiredSessionIds.add(run.sessionId);
        }
      } catch (error) {
        if (error instanceof BrowserDevBoundaryViolationError || this.securityBoundaryViolation) {
          throw error;
        }
        await this.recordReconciliation(
          run,
          'RECOVERY_REQUIRED',
          'REQUIRES_USER_ACTION',
          false
        );
        recoveryRequiredSessionIds.add(run.sessionId);
      } finally {
        if (this.recoveryRunBySession.get(session.id) === run.id) {
          this.recoveryRunBySession.delete(session.id);
        }
        finishReconciliation();
      }
    }

    // The program that ran these turns is gone, and the new one does not know them.
    if (!targetRunIds) await this.emitTurnsLost(runs.map((run) => run.id));
    return {
      reconciledSessionIds: [...reconciledSessionIds],
      recoveryRequiredSessionIds: [...recoveryRequiredSessionIds]
    };
  }

  private async emitTurnsLost(runIds: readonly string[]): Promise<void> {
    for (const runId of runIds) {
      const run = await this.taskRuntime.getRun(runId);
      if (!run || !['RECOVERY_REQUIRED', 'LOST'].includes(run.status)) continue;
      this.appEvents.emit({
        type: 'run.state.updated',
        taskId: run.taskId, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
        payload: { eventType: TURN_LOST_EVENT },
        at: new Date().toISOString()
      });
    }
  }

  async shutdown(): Promise<void> {
    if (this.parentLane) {
      await this.activeSignIn?.cancel();
      return this.shutdownOwnServer();
    }
    // The runtime's shutdown is every connection's: each lane's App Server stops with it.
    this.shuttingDown = true;
    let laneFailure: unknown;
    try {
      await this.retireConnectionLanes([...this.connectionLanes.keys()]);
    } catch (cause) {
      laneFailure = cause;
    }
    try {
      await this.shutdownOwnServer();
    } catch (cause) {
      if (laneFailure) {
        throw new AggregateError([laneFailure, cause], 'Codex shutdown was incomplete.');
      }
      throw cause;
    }
    if (this.isolatedHome) {
      rmSync(this.isolatedHome, { recursive: true, force: true });
      this.isolatedHome = undefined;
    }
    if (laneFailure) throw laneFailure;
  }

  /**
   * Stops connections' lanes and forgets them, so the next use makes a fresh lane from the
   * connection's current launch. A lane whose stop is not confirmed is kept, its App Server
   * still known as live.
   */
  private async retireConnectionLanes(connectionIds: readonly string[]): Promise<void> {
    const failures: unknown[] = [];
    await Promise.all(
      connectionIds.map(async (connectionId) => {
        const lane = this.connectionLanes.get(connectionId);
        if (!lane) return;
        try {
          await lane.shutdown();
          lane.retired = true;
          if (this.connectionLanes.get(connectionId) === lane) {
            this.connectionLanes.delete(connectionId);
          }
        } catch (cause) {
          failures.push(cause);
        }
      })
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'Codex connections did not all stop.');
    }
  }

  private async shutdownOwnServer(): Promise<void> {
    this.shuttingDown = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    for (const timer of this.interruptTimers.values()) {
      clearTimeout(timer);
    }
    this.interruptTimers.clear();
    this.liveParts?.close();
    for (const buffer of this.streamBuffers.values()) {
      if (buffer.timer) clearTimeout(buffer.timer);
      buffer.timer = undefined;
    }
    this.unmaterializedThreadAttestations.clear();
    const serverInstanceId = this.supervisor.currentServer?.id;
    let shutdownFailure: unknown;
    try {
      await this.supervisor.shutdown();
    } catch (cause) {
      shutdownFailure = cause;
    }
    let settlementFailure: unknown;
    try {
      if (!serverInstanceId) {
        await this.drainInbound();
      } else {
        let ownershipEnded = !shutdownFailure || this.supervisor.currentClient === undefined;
        if (!ownershipEnded) {
          const storedServer = await this.providerRuntime.getAgentServer(serverInstanceId);
          ownershipEnded =
            storedServer !== undefined &&
            ['EXITED', 'FAILED', 'LOST'].includes(storedServer.status);
        }
        if (ownershipEnded) {
          const settlement = this.inboundQueue.then(() =>
            this.handleCanonicalServerLoss(serverInstanceId, {
              reason: 'Codex App Server shut down.',
              restarting: false,
              confirmedStopped: !this.supervisor.processTreeRunning
            })
          );
          this.inboundQueue = settlement.catch((error: unknown) =>
            this.handleInboundMaterializationFailure(error)
          );
          await settlement;
        }
      }
      await this.flushAllBufferedOutput();
    } catch (cause) {
      settlementFailure = cause;
    } finally {
      this.boundClient = undefined;
    }
    if (shutdownFailure && settlementFailure) {
      throw new AggregateError(
        [shutdownFailure, settlementFailure],
        'Codex App Server shutdown and ownership settlement both failed.'
      );
    }
    const confirmedStopped = !this.supervisor.processTreeRunning;
    if (!settlementFailure && confirmedStopped) {
      this.resetAfterConfirmedShutdown();
    }
    if (shutdownFailure) throw shutdownFailure;
    if (settlementFailure) throw settlementFailure;
  }

  private resetAfterConfirmedShutdown(): void {
    this.supervisor = this.createSupervisor();
    this.boundClient = undefined;
    this.models = [];
    this.initialized = false;
    this.shuttingDown = false;
    this.restartAttempt = 0;
    this.exitedGenerationDrain = undefined;
    this.runtimeConfigRestartPending = false;
    if (!this.securityBoundaryViolation && !this.inboundMaterializationRecoveryFailure) {
      this.preflightState = {
        runtime: CODEX_RUNTIME_DESCRIPTOR,
        readiness: createRuntimeReadiness(
          'INITIALIZING',
          'Codex App Server is stopped and ready to initialize.',
          { checks: { initialization: 'NOT_STARTED' } }
        ),
        capabilities: this.runtimeCapabilities(),
      };
    }
  }

  async configureRuntime(input: { executable?: string; options: Readonly<Record<string, string>>; restart: boolean }): Promise<void> {
    const toolSettings = codexToolSettingsOf(input.options);
    if (!this.parentLane) {
      // A path named in Settings › Agents runs for every connection. Lanes made from now
      // on take it; a restart stops the lanes, and each starts again on demand.
      this.adapterOptions = { ...this.adapterOptions, executable: input.executable, toolSettings };
      if (input.restart) {
        await this.retireConnectionLanes([...this.connectionLanes.keys()]);
      } else {
        for (const lane of this.connectionLanes.values()) {
          await lane.configureRuntime(input);
        }
      }
    }
    this.externalToolSettings = toolSettings;
    this.supervisorOptions.executable = input.executable;
    this.supervisorOptions.toolSettings = toolSettings;
    if (!this.initialized) {
      this.supervisor.setExecutable(input.executable);
      this.supervisor.setToolSettings(toolSettings);
      return;
    }
    if (!input.restart) {
      this.runtimeConfigRestartPending = true;
      this.preflightState = appendRuntimeDiagnostic(
        this.preflightState,
        warningDiagnostic(
          'RUNTIME_RESTART_REQUIRED',
          'CONFIGURATION',
          RUNTIME_CONFIG_PENDING_RESTART_WARNING
        )
      );
      this.emitProviderUpdate();
      return;
    }
    await this.restartOnRuntimeConfig();
  }

  /** Restarts the App Server on the executable and tool settings configured last. */
  private async restartOnRuntimeConfig(): Promise<void> {
    await this.shutdown();
    this.runtimeConfigRestartPending = false;
    this.inboundMaterializationRecoveryFailure = undefined;
    this.outputPersistenceFence = undefined;
    this.preflightState = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      readiness: createRuntimeReadiness(
        'INITIALIZING',
        'Codex App Server is restarting with updated settings.',
        {
          checks: {
            discovery: 'FOUND',
            compatibility: 'COMPATIBLE',
            initialization: 'NEGOTIATING'
          }
        }
      ),
      capabilities: this.runtimeCapabilities(),
    };
    this.emitProviderUpdate();
    await this.initialize();
    this.emitProviderUpdate();
  }

  async applyPendingRuntimeConfigIfIdle(): Promise<boolean> {
    const pendingLanes = [...this.connectionLanes.entries()]
      .filter(([, lane]) => lane.runtimeConfigRestartPending)
      .map(([connectionId]) => connectionId);
    if (!this.runtimeConfigRestartPending && pendingLanes.length === 0) {
      return false;
    }
    const snapshot = await this.taskRuntime.snapshot();
    if (
      snapshot.runs.some(
        (run) =>
          run.runtimeId === this.descriptor.id && ACTIVE_RUN_STATES.includes(run.status)
      )
    ) {
      return false;
    }
    if (!this.runtimeConfigRestartPending) {
      await this.retireConnectionLanes(pendingLanes);
      return true;
    }
    await this.retireConnectionLanes([...this.connectionLanes.keys()]);
    await this.restartOnRuntimeConfig();
    return true;
  }

  /**
   * A connection's account as its own App Server reports it. A key connection gives its
   * App Server the key read now, so a replaced key is the one checked.
   */
  private async readConnectionAccount(
    launch: AgentConnectionLaunch
  ): Promise<CodexConnectionAccount> {
    const lane = await this.laneForLaunch(launch);
    await lane.ensureClient();
    await lane.supervisor.loginWithCurrentApiKey();
    const account = await lane.readOwnAccount();
    const keyFailure = lane.supervisor.apiKeyLoginFailure;
    if (!account.signedIn && keyFailure) {
      // A key that could not be given to Codex is the reason, not a missing sign-in.
      throw new Error(keyFailure);
    }
    return account;
  }

  private async readOwnAccount(): Promise<CodexConnectionAccount> {
    const client = await this.ensureClient();
    // A login its App Server refuses to read is no account: Codex runs, and its person signs in to
    // it again, as when signed out. Any other error stays the runtime's.
    const account = await client.request('account/read', { refreshToken: false }).then(
      (response) => response.account,
      (error: unknown) => {
        if (refusesItsLogin(error)) return null;
        throw error;
      }
    );
    return codexConnectionAccount(account);
  }

  /** The download that Codex needs: none where a named path or one on this computer runs, or where a named path does not. */
  async missingPrograms(): Promise<ProgramName[]> {
    const { downloadedExecutable } = this.supervisorOptions;
    if (!downloadedExecutable || downloadedExecutable() || this.supervisor.currentClient) return [];
    return (await this.supervisor.needsDownload()) ? ['codex'] : [];
  }

  /** The person's own Codex, as the system connection's last start found it or refused it. */
  private async readOwnInstall(): Promise<OwnInstall> {
    return this.supervisor.foundRuntime ?? { found: false };
  }

  /** Starts a ChatGPT sign-in on the connection's own App Server, which keeps it in its home. */
  private async startConnectionSignIn(
    launch: AgentConnectionLaunch,
    method: 'BROWSER' | 'DEVICE_CODE'
  ): Promise<AgentConnectionSignIn> {
    if (launch.kind !== 'chatgpt-plan') {
      // A key is added, not signed in; the system connection is the person's own.
      throw new Error('Only a ChatGPT plan connection signs in to Codex.');
    }
    const lane = await this.laneForLaunch(launch);
    const client = await lane.ensureClient();
    // One sign-in at a time per connection: Codex runs one login server.
    await lane.activeSignIn?.cancel();
    const signIn = await CodexConnectionSignIn.start({
      client,
      method,
      readAccount: () => lane.readOwnAccount()
    });
    lane.activeSignIn = signIn;
    void signIn.done.then(() => {
      if (lane.activeSignIn === signIn) lane.activeSignIn = undefined;
    });
    return signIn;
  }

  /** The models a connection runs, read again from its own App Server. */
  private async listConnectionModels(launch: AgentConnectionLaunch): Promise<AgentModel[]> {
    const lane = await this.laneForLaunch(launch);
    await lane.refreshModels();
    return structuredClone(lane.models);
  }

  /** Signs a connection out in Codex: its home keeps its threads, not its sign-in. */
  private async signOutConnection(launch: AgentConnectionLaunch): Promise<void> {
    if (launch.kind === 'system' || launch.connectionId === this.connectionId) {
      throw new Error('Task Monki never signs the system connection out.');
    }
    const lane = await this.laneForLaunch(launch);
    await lane.activeSignIn?.cancel();
    const client = await lane.ensureClient();
    await client.request('account/logout', undefined);
  }

  /**
   * Stops a connection's App Server once its turns stopped, as Disconnect needs. Its
   * sessions stay, to be resumed by a new lane. The system connection's Codex is the runtime's.
   */
  private async stopConnection(connectionId: string): Promise<void> {
    const lane = this.connectionLanes.get(connectionId);
    if (!lane) return;
    const snapshot = await this.taskRuntime.snapshot();
    for (const run of snapshot.runs) {
      if (
        run.runtimeId === this.descriptor.id &&
        SUBMITTED_RUN_STATES.includes(run.status) &&
        (await this.sessionConnectionId(run.sessionId)) === connectionId
      ) {
        throw new Error("Stop this connection's turns before stopping its Codex.");
      }
    }
    await lane.activeSignIn?.cancel();
    await this.retireConnectionLanes([connectionId]);
  }

  getProviderState(): { preflight: AgentPreflight; models: AgentModel[]; refreshedAt: string } {
    return {
      preflight: structuredClone(this.preflightState),
      models: structuredClone(this.models),
      refreshedAt: new Date().toISOString()
    };
  }

  private async prepareObservedSettings(
    observedSettings: AgentExecutionSettings,
    subject: string
  ): Promise<AgentExecutionSettings> {
    if (this.enforceBrowserDevBoundary) {
      try {
        assertBrowserDevSettingsSafe(observedSettings, subject);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.latchSecurityBoundary(reason);
        await this.supervisor.terminateAndFence(reason);
        throw new BrowserDevBoundaryViolationError(reason);
      }
    }
    return this.sanitizeProviderSettings(observedSettings);
  }

  private async assertProviderPermissionProfileOrFence(input: {
    sessionId: string;
    settings: AgentExecutionSettings;
    worktreePath: string;
    expectedProfileId: string;
    operation: string;
    providerReference: string;
    response: unknown;
  }): Promise<void> {
    try {
      assertProviderPermissionProfile(
        input.sessionId,
        input.settings,
        input.worktreePath,
        input.expectedProfileId,
        input.response
      );
    } catch (cause) {
      const reason =
        cause instanceof Error ? cause.message : String(cause);
      const fencedReason =
        `Codex ${input.operation} returned an unattested permission profile: ${reason}`;
      this.latchSecurityBoundary(fencedReason);
      let terminationFailure: unknown;
      try {
        await this.supervisor.terminateAndFence(fencedReason);
      } catch (error) {
        terminationFailure = error;
      }
      const detail = terminationFailure
        ? ` Process termination also failed: ${
            terminationFailure instanceof Error
              ? terminationFailure.message
              : String(terminationFailure)
          }`
        : '';
      throw new AgentMutationAmbiguousError(
        input.operation,
        `Codex acknowledged ${input.operation} (${input.providerReference}), but its permission profile could not be attested. The App Server is fenced and the mutation must not be submitted again automatically.${detail}`
      );
    }
  }

  private async ensureClient(): Promise<CodexRpcClient> {
    if (this.retired) {
      throw new Error('This Codex connection was stopped.');
    }
    await this.drainExitedGeneration();
    if (this.securityBoundaryViolation) {
      throw new Error(this.securityBoundaryViolation);
    }
    if (this.inboundMaterializationRecoveryFailure) {
      throw new Error(this.inboundMaterializationRecoveryFailure);
    }
    const client = await this.supervisor.start();
    // An ensure call may have entered `supervisor.start()` just before the old
    // child closed. Recheck after startup so that call cannot bind the new
    // client ahead of callbacks already accepted from the exited generation.
    await this.drainExitedGeneration();
    if (this.securityBoundaryViolation) {
      throw new Error(this.securityBoundaryViolation);
    }
    if (this.inboundMaterializationRecoveryFailure) {
      throw new Error(this.inboundMaterializationRecoveryFailure);
    }
    if (client !== this.boundClient) {
      this.bindClient(client);
    }
    return client;
  }

  private async drainExitedGeneration(): Promise<void> {
    const drain = this.exitedGenerationDrain;
    if (!drain) return;
    await drain;
    if (this.exitedGenerationDrain && this.exitedGenerationDrain !== drain) {
      await this.drainExitedGeneration();
    }
  }

  private bindClient(client: CodexRpcClient): void {
    if (this.boundClient && this.boundClient !== client) {
      this.unmaterializedThreadAttestations.clear();
    }
    this.boundClient = client;
    this.liveParts?.close();
    const parts = new CodexLiveParts(
      (texts) => this.enqueueInbound(() => this.showLiveParts(client, texts)),
      () => this.sensitiveValues
    );
    this.liveParts = parts;
    client.events.on('part', (part) => parts.add(part));
    client.events.on('notification', (notification, raw) => {
      if (this.chatNamer.takes(notification)) return;
      // Words are shown before the message that ends their item.
      parts.flush();
      if (notification.method === 'item/completed') parts.end(notification.params.turnId, notification.params.item.id);
      else if (notification.method === 'turn/completed') parts.end(notification.params.turn.id);
      const target = inboundNotificationRecoveryTarget(notification);
      this.enqueueInbound(
        () => this.handleNotification(client, notification, raw),
        inboundRecoveryTargetsOverlap(target, this.activeInboundRecoveryTarget)
          ? undefined
          : { client, notification, raw }
      );
    });
    client.events.on('serverRequest', (request, raw) => {
      this.enqueueInbound(async () => {
        try {
          await this.handleServerRequest(client, request, raw);
        } catch (error) {
          // A provider is waiting for this response. A health diagnostic alone
          // leaves it blocked forever when the interaction cannot be stored.
          // A request that was already answered is never answered twice.
          try {
            if (client.awaitsResponse(request.id)) {
              await client.respondError(request.id, {
                code: -32603,
                message: 'Task Monki could not display this request. Explain the failure to the user before asking again.'
              });
            }
          } catch {
            // The connection failed as well; the original failure is reported below.
          } finally {
            await this.handleServerRequestResolved(request.id);
          }
          throw error;
        }
      });
    });
    client.events.on('unsupportedServerRequest', (request, raw) => {
      this.enqueueInbound(() => this.handleUnsupportedServerRequest(client, request, raw));
    });
  }

  /**
   * Shows what a turn writes now, as redacted live telemetry. No part is stored or decides anything: the
   * completed item is the record. A part of a turn that this connection does not run now, or that is
   * being stopped, or of another thread than its turn's, shows nowhere.
   */
  private async showLiveParts(client: CodexRpcClient, texts: readonly CodexLiveText[]): Promise<void> {
    const runs = new Map<string, AgentRuntimeRunRecord | undefined>();
    for (const item of texts) {
      const turn = `${item.threadId}\n${item.turnId}`;
      if (!runs.has(turn)) runs.set(turn, await this.liveTurnRun(client, item));
      const run = runs.get(turn);
      const text = run && item.redaction.add(item.text);
      if (!run || !text) continue;
      if (isSharedReadOnlyRuntimePurpose(run.purpose)) {
        this.emitRuntimeTurnEvent({ type: 'DELTA', runId: run.id, providerTurnId: item.turnId, text, observedAt: new Date().toISOString() });
        continue;
      }
      const taskRun = await this.taskRuntime.getRun(run.id);
      if (!taskRun) continue;
      this.appEvents.liveOutput.add(taskRun, {
        kind: item.kind, itemId: item.itemId, text,
        from: agentMessageText(await this.taskRuntime.getAgentItemByProviderId(run.id, item.itemId)).length
      });
    }
  }

  /**
   * Before a turn ends or its connection is lost: Codex never completes a message it was stopped in, so
   * its stored item gets the words the person read. A completed item that still comes replaces them.
   */
  private async keepUnfinishedWords(runId: string): Promise<void> {
    for (const words of this.appEvents.liveOutput.end(runId)) {
      const item = await this.taskRuntime.getAgentItemByProviderId(runId, words.itemId);
      if (item?.type !== 'AGENT_MESSAGE' || item.status === 'COMPLETED') continue;
      const { taskId, iterationId, sessionId, providerItemId, type, status, rawMessage, providerStartedAt } = item;
      await this.persistAgentItem({
        taskId, iterationId, runId, sessionId, providerItemId, type, status, rawMessage, providerStartedAt,
        payload: newestTextPayload({ ...(item.payload as object | null), text: agentMessageText(item).slice(0, words.from) + words.text })
      });
    }
  }

  private async liveTurnRun(client: CodexRpcClient, { threadId, turnId }: CodexLiveText): Promise<AgentRuntimeRunRecord | undefined> {
    if (this.boundClient !== client) return undefined;
    const run = await this.runtimeStore.getRunByProviderTurnId(turnId, this.descriptor.id);
    if (!run || !LIVE_RUN_STATES.includes(run.status) || run.serverInstanceId !== client.serverInstanceId) return undefined;
    const session = await this.runtimeStore.getSession(run.sessionId);
    return session?.providerSessionId === threadId ? run : undefined;
  }

  /**
   * RPC clients can still have parsed callbacks queued after their process has
   * exited. Once a replacement App Server is bound, traffic from the old
   * client must not be allowed to mutate sessions or runs owned by the new
   * server generation.
   */
  private isCurrentClientEvent(
    client: CodexRpcClient,
    raw: AgentProtocolMessageReference
  ): boolean {
    return (
      this.boundClient === client &&
      raw.serverInstanceId === client.serverInstanceId
    );
  }

  private enqueueInbound(
    operation: () => Promise<void>,
    recovery?: {
      client: CodexRpcClient;
      notification: ServerNotification;
      raw: AgentProtocolMessageReference;
    }
  ): void {
    this.inboundQueue = this.inboundQueue
      .then(operation)
      .catch((error: unknown) => this.handleInboundMaterializationFailure(error, recovery));
  }

  private async handleInboundMaterializationFailure(
    error: unknown,
    recovery?: {
      client: CodexRpcClient;
      notification: ServerNotification;
      raw: AgentProtocolMessageReference;
    }
  ): Promise<void> {
    this.inboundMaterializationFailureGeneration += 1;
    const safeError = redactCredentialText(
      errorMessage(error),
      this.sensitiveValues
    );
    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      warningDiagnostic(
        'EVENT_MATERIALIZATION_FAILED',
        'HEALTH',
        'Codex event materialization failed.',
        safeError
      ),
      this.preflightState.readiness.status === 'READY' ? 'DEGRADED' : undefined
    );
    this.emitProviderUpdate();

    if (!recovery || this.inboundMaterializationRecoveryFailure) {
      return;
    }
    const target = inboundNotificationRecoveryTarget(recovery.notification);
    if (!target) {
      return;
    }

    let activeTarget: InboundNotificationRecoveryTarget | undefined;
    try {
      const run = await this.resolveInboundRecoveryRun(target);
      if (!run) {
        return;
      }
      const session = await this.taskRuntime.getAgentSession(run.sessionId);
      activeTarget = {
        threadId: target.threadId ?? session?.providerSessionId,
        providerTurnId: target.providerTurnId ?? run.providerTurnId
      };
      this.activeInboundRecoveryTarget = activeTarget;
      if (['COMPLETED', 'FAILED', 'INTERRUPTED'].includes(run.status)) {
        // The runtime store updates its in-memory state before the atomic
        // snapshot publish. A reconciliation event republishes an already
        // terminal provider fact if that publish failed.
        await this.recordReconciliation(run, run.status, 'RECOVERED', true);
      } else {
        await this.reconcileRuns(false, new Set([run.id]));
      }
      const reconciled = await this.taskRuntime.getRun(run.id);
      if (reconciled && SUBMITTED_RUN_STATES.includes(reconciled.status)) {
        throw new Error(
          `Codex inbound recovery left run ${run.id} in submitted state ${reconciled.status}.`
        );
      }
    } catch (recoveryError) {
      await this.fenceInboundMaterializationRecoveryFailure(
        error,
        recoveryError,
        recovery.client.serverInstanceId
      );
    } finally {
      if (this.activeInboundRecoveryTarget === activeTarget) {
        this.activeInboundRecoveryTarget = undefined;
      }
    }
  }

  private async resolveInboundRecoveryRun(
    target: InboundNotificationRecoveryTarget
  ): Promise<RunRecord | undefined> {
    let run = target.providerTurnId
      ? await this.taskRuntime.getRunByProviderTurnId(
          this.descriptor.id,
          target.providerTurnId
        )
      : undefined;
    if (!run && target.threadId) {
      const session = await this.taskRuntime.getAgentSessionByProviderId(
        this.descriptor.id,
        target.threadId
      );
      if (!session) {
        return undefined;
      }
      const candidates = (await this.taskRuntime.snapshot()).runs.filter(
        (candidate) =>
          candidate.runtimeId === this.descriptor.id &&
          candidate.sessionId === session.id &&
          ACTIVE_RUN_STATES.includes(candidate.status) &&
          (!target.providerTurnId ||
            !candidate.providerTurnId ||
            candidate.providerTurnId === target.providerTurnId)
      );
      if (candidates.length !== 1) {
        return undefined;
      }
      run = candidates[0];
      if (run && target.providerTurnId && !run.providerTurnId) {
        run = await this.persistRun(run.id, {
          providerTurnId: target.providerTurnId,
          serverInstanceId: this.supervisor.currentServer?.id,
          lastEventAt: new Date().toISOString()
        });
      }
    }
    return run?.runtimeId === this.descriptor.id ? run : undefined;
  }

  private async fenceInboundMaterializationRecoveryFailure(
    materializationError: unknown,
    recoveryError: unknown,
    serverInstanceId: string
  ): Promise<void> {
    const materializationDetail = redactCredentialText(
      errorMessage(materializationError),
      this.sensitiveValues
    );
    const recoveryDetail = redactCredentialText(
      errorMessage(recoveryError),
      this.sensitiveValues
    );
    const reason =
      'Codex inbound event materialization could not be durably reconciled. ' +
      `Materialization failure: ${materializationDetail} Recovery failure: ${recoveryDetail}`;
    this.latchInboundMaterializationRecoveryFailure(reason);

    const fenceFailures: string[] = [];
    try {
      await this.supervisor.terminateAndFence(reason);
    } catch (error) {
      fenceFailures.push(`process fence: ${errorMessage(error)}`);
    }
    try {
      await this.handleCanonicalServerLoss(serverInstanceId, {
        reason: 'Codex App Server was fenced after an inbound event could not be materialized.',
        restarting: false,
        confirmedStopped: !this.supervisor.processTreeRunning
      });
    } catch (error) {
      fenceFailures.push(`runtime-loss persistence: ${errorMessage(error)}`);
    }
    if (fenceFailures.length > 0) {
      this.preflightState = appendRuntimeDiagnostic(
        this.preflightState,
        errorDiagnostic(
          'EVENT_MATERIALIZATION_FENCE_INCOMPLETE',
          'HEALTH',
          'Codex event recovery failed and its runtime fence was incomplete.',
          fenceFailures.join('; ')
        ),
        'FAILED'
      );
      this.emitProviderUpdate();
    }
  }

  private latchInboundMaterializationRecoveryFailure(reason: string): void {
    if (this.inboundMaterializationRecoveryFailure) {
      return;
    }
    this.inboundMaterializationRecoveryFailure = reason;
    this.activeInboundRecoveryTarget = undefined;
    this.unmaterializedThreadAttestations.clear();
    for (const timer of this.interruptTimers.values()) {
      clearTimeout(timer);
    }
    this.interruptTimers.clear();
    this.preflightState = {
      ...this.preflightState,
      readiness: createRuntimeReadiness('FAILED', reason, {
        checks: {
          ...this.preflightState.readiness.checks,
          initialization: 'FAILED'
        },
        diagnostics: [
          ...this.preflightState.readiness.diagnostics,
          errorDiagnostic(
            'EVENT_MATERIALIZATION_RECOVERY_FAILED',
            'HEALTH',
            'Codex event recovery failed; the App Server generation was fenced.',
            reason
          )
        ],
        nextAction: { kind: 'RETRY', label: 'Restart Codex runtime' }
      })
    };
    this.emitProviderUpdate();
  }

  private async drainInbound(): Promise<void> {
    for (;;) {
      const queued = this.inboundQueue;
      await queued;
      if (queued === this.inboundQueue) {
        return;
      }
    }
  }

  private preflightReadAt = 0;

  private async refreshPreflight(publishUpdate = false): Promise<void> {
    this.preflightReadAt = Date.now();
    const client = await this.ensureClient();
    const diagnostics: AgentRuntimeDiagnostic[] = [];
    const accountResponse = await client.request('account/read', { refreshToken: false });
    const accountLabel = describeAccount(accountResponse.account);
    const authenticationRequired =
      accountResponse.requiresOpenaiAuth && !accountResponse.account;
    if (authenticationRequired) {
      diagnostics.push(
        errorDiagnostic(
          'AUTHENTICATION_REQUIRED',
          'AUTHENTICATION',
          'Codex authentication is required.',
          'Run `codex login` and refresh the runtime.'
        )
      );
    }
    let modelError: string | undefined;
    try {
      await this.refreshModels();
      if (this.models.length === 0) {
        throw new Error('Codex did not report any available models.');
      }
    } catch (error) {
      modelError = error instanceof Error ? error.message : String(error);
      diagnostics.push(
        errorDiagnostic(
          'MODEL_CATALOG_FAILED',
          'MODEL_CATALOG',
          'Codex model discovery failed.',
          modelError
        )
      );
    }
    if (this.runtimeConfigRestartPending) {
      diagnostics.push(
        warningDiagnostic(
          'RUNTIME_RESTART_REQUIRED',
          'CONFIGURATION',
          RUNTIME_CONFIG_PENDING_RESTART_WARNING
        )
      );
    }

    const readiness = authenticationRequired
      ? createRuntimeReadiness(
          'AUTHENTICATION_REQUIRED',
          'Sign in to Codex before starting a task.',
          {
            checks: {
              discovery: 'FOUND',
              compatibility: 'COMPATIBLE',
              initialization: 'INITIALIZED',
              authentication: 'REQUIRED',
              modelCatalog: modelError ? 'FAILED' : 'AVAILABLE'
            },
            diagnostics,
            nextAction: {
              kind: 'AUTHENTICATE',
              label: 'Run codex login',
              command: 'codex login'
            }
          }
        )
      : modelError
        ? createRuntimeReadiness('FAILED', 'Codex models could not be loaded.', {
            checks: {
              discovery: 'FOUND',
              compatibility: 'COMPATIBLE',
              initialization: 'INITIALIZED',
              authentication: 'AUTHENTICATED',
              modelCatalog: 'FAILED'
            },
            diagnostics,
            nextAction: { kind: 'RETRY', label: 'Retry model discovery' }
          })
        : createRuntimeReadiness('READY', 'Codex App Server is operational.', {
            checks: {
              discovery: 'FOUND',
              compatibility: 'COMPATIBLE',
              initialization: 'INITIALIZED',
              authentication: accountResponse.account
                ? 'AUTHENTICATED'
                : 'PROVIDER_MANAGED',
              modelCatalog: this.models.length > 0 ? 'AVAILABLE' : 'EMPTY'
            },
            diagnostics
          });

    if (this.securityBoundaryViolation || this.inboundMaterializationRecoveryFailure) {
      return;
    }
    this.preflightState = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      readiness,
      capabilities: this.runtimeCapabilities(),
      runtimeVersion: this.supervisor.currentServer?.runtimeVersion,
      accountLabel
    };
    if (publishUpdate) {
      this.emitProviderUpdate();
    }
  }

  usageWindows(connectionId: string): readonly AgentUsageWindow[] | undefined {
    return this.runtimeRoot().usage.get(connectionId);
  }

  private takeRateLimits(update: RateLimitSnapshot): void {
    this.rateLimits = mergedRateLimits(this.rateLimits, update);
    this.runtimeRoot().usage.set(this.connectionId, codexUsageWindows(this.rateLimits));
  }

  /** Once per App Server and account; from then on each turn brings the news. An account without limits, such as a key's, gives an error. */
  private async readRateLimits(): Promise<void> {
    const client = this.boundClient;
    if (!client) return;
    const limits = await client.request('account/rateLimits/read', { excludeResetCreditDetails: true }).then((response) => response.rateLimits, () => undefined);
    if (limits && this.boundClient === client) this.takeRateLimits(limits);
  }

  async nameChat(input: { connectionId?: string; model?: string; words: string }): Promise<string | undefined> {
    const lane = await this.laneForConnectionId(effectiveConnectionId(this.descriptor.id, input.connectionId));
    if (lane !== this) return lane.nameChat(input);
    // Only the App Server that the chat's turn runs on: a name starts none.
    const client = this.boundClient;
    if (!client || this.supervisor.currentClient !== client) return undefined;
    if (this.models.length === 0) await this.refreshModels();
    const emptyFolder = this.isolatedHomeDirectory();
    const name = await this.chatNamer.name(client, {
      ...input, models: this.models, emptyFolder, withoutMcp: await this.readOnlyMcpConfig(emptyFolder)
    });
    return name && redactCredentialText(name, this.sensitiveValues);
  }

  private async refreshModels(): Promise<void> {
    const client = await this.ensureClient();
    if (this.rateLimitsReadBy !== client) {
      this.rateLimitsReadBy = client;
      void this.readRateLimits();
    }
    const models: Model[] = [];
    let cursor: string | null | undefined;
    do {
      const response = await client.request('model/list', {
        cursor,
        limit: 100,
        includeHidden: true
      });
      models.push(...response.data);
      cursor = response.nextCursor;
    } while (cursor);
    this.models = models.map(mapModel);
  }

  private async handleNotification(
    client: CodexRpcClient,
    notification: ServerNotification,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (
      this.securityBoundaryViolation ||
      this.inboundMaterializationRecoveryFailure ||
      !this.isCurrentClientEvent(client, raw)
    ) {
      return;
    }
    switch (notification.method) {
      case 'thread/started':
        await this.handleThreadStarted(notification.params.thread, raw);
        return;
      case 'turn/started':
        await this.handleTurnStarted(notification.params.threadId, notification.params.turn);
        return;
      case 'turn/completed':
        await this.handleTurnCompleted(
          notification.params.threadId,
          notification.params.turn,
          raw
        );
        return;
      case 'item/started':
        await this.handleItem(
          notification.params.threadId,
          notification.params.turnId,
          notification.params.item,
          'STARTED',
          raw,
          notification.params.startedAtMs
        );
        return;
      case 'item/completed':
        await this.handleItem(
          notification.params.threadId,
          notification.params.turnId,
          notification.params.item,
          mapCompletedItemStatus(notification.params.item),
          raw,
          undefined,
          notification.params.completedAtMs
        );
        return;
      case 'item/reasoning/summaryTextDelta':
      case 'item/plan/delta':
        if (
          await this.emitRuntimeDelta(
            notification.params.turnId,
            notification.params.delta
          )
        ) {
          return;
        }
        await this.appendTurnOutput(
          notification.params.turnId,
          { method: notification.method, itemId: notification.params.itemId },
          notification.params.delta
        );
        return;
      case 'turn/diff/updated':
        await this.appendTurnOutput(
          notification.params.turnId,
          { method: notification.method },
          notification.params.diff
        );
        await this.recordTurnActivity(notification.params.turnId, notification.method, {
          byteCount: Buffer.byteLength(notification.params.diff),
          provenance: raw
        });
        return;
      case 'turn/plan/updated':
        await this.handlePlanRevision(
          notification.params.turnId,
          notification.params.explanation ?? undefined,
          notification.params.plan,
          raw
        );
        return;
      case 'account/rateLimits/updated':
        this.takeRateLimits(notification.params.rateLimits);
        return;
      case 'account/updated':
        // Another account, or none: what was known of the last one is not its.
        this.rateLimits = undefined;
        this.runtimeRoot().usage.delete(this.connectionId);
        void this.readRateLimits();
        return;
      case 'thread/tokenUsage/updated':
        await this.handleUsageUpdate(
          notification.params.threadId,
          notification.params.turnId,
          notification.params.tokenUsage,
          raw
        );
        return;
      case 'thread/settings/updated':
        await this.handleSettingsUpdated(
          notification.params.threadId,
          notification.params.threadSettings,
          raw
        );
        return;
      case 'model/rerouted':
        await this.handleModelReroute(
          notification.params.threadId,
          notification.params.turnId,
          notification.params.fromModel,
          notification.params.toModel,
          notification.params.reason,
          raw
        );
        return;
      case 'item/reasoning/summaryPartAdded':
        await this.recordTurnActivity(
          notification.params.turnId,
          notification.method,
          {
            itemId: notification.params.itemId,
            summaryIndex: notification.params.summaryIndex,
            provenance: raw
          }
        );
        return;
      case 'thread/compacted':
        await this.recordTurnActivity(notification.params.turnId, notification.method, {
          provenance: raw,
          deprecated: true
        });
        return;
      case 'error':
        await this.recordTurnActivity(notification.params.turnId, notification.method, {
          error: notification.params.error,
          willRetry: notification.params.willRetry,
          provenance: raw
        });
        return;
      case 'warning':
        await this.handleThreadWarning(
          notification.params.threadId,
          notification.params.message,
          raw
        );
        return;
      case 'guardianWarning':
        await this.handleThreadWarning(
          notification.params.threadId,
          notification.params.message,
          raw,
          'guardianWarning'
        );
        return;
      // Codex's automatic reviewer decides sandbox exceptions without a person; its
      // decisions are recorded as run activity. The event types leave out the `item/`
      // prefix, which the projection reads as turn progress.
      case 'item/autoApprovalReview/started':
        await this.recordTurnActivity(notification.params.turnId, 'autoApprovalReview/started', {
          ...autoApprovalReviewActivity(notification.params),
          provenance: raw
        });
        return;
      case 'item/autoApprovalReview/completed':
        await this.recordTurnActivity(notification.params.turnId, 'autoApprovalReview/completed', {
          ...autoApprovalReviewActivity(notification.params),
          decisionSource: notification.params.decisionSource,
          completedAtMs: notification.params.completedAtMs,
          provenance: raw
        });
        return;
      case 'thread/status/changed':
        await this.handleThreadStatus(notification.params.threadId, notification.params.status, raw);
        return;
      case 'thread/closed': {
        await this.handleThreadClosed(notification.params.threadId);
        return;
      }
      case 'serverRequest/resolved':
        await this.handleServerRequestResolved(notification.params.requestId);
        return;
      default:
        return;
    }
  }

  private async handleThreadStarted(
    thread: Thread,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const existing = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, thread.id);
    const sourceMetadata = getSubagentThreadMetadata(thread);
    const providerParentSessionId =
      thread.parentThreadId ??
      sourceMetadata.parentThreadId ??
      (sourceMetadata.isSpawnedSubagent ? thread.forkedFromId : null);

    if (providerParentSessionId && (!existing || existing.role === 'SUBAGENT')) {
      const parent = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id,
        providerParentSessionId
      );
      if (parent) {
        const parentRun = await this.taskRuntime.getActiveRunForSession(parent.id);
        const observed = await this.persistObservedSubagent({
          parentSessionId: parent.id,
          parentRunId: parentRun?.id,
          providerChildSessionId: thread.id,
          providerParentSessionId,
          providerForkedFromSessionId: thread.forkedFromId ?? undefined,
          source: thread.parentThreadId
            ? 'THREAD_STARTED_PARENT'
            : thread.forkedFromId
              ? 'THREAD_STARTED_FORK'
              : 'THREAD_STARTED_SOURCE',
          status: mapThreadToSubagentStatus(thread.status),
          providerSessionTreeId: thread.sessionId,
          providerNickname:
            redactOptionalProviderText(
              thread.agentNickname ?? sourceMetadata.nickname ?? undefined,
              this.sensitiveValues
            ),
          providerRole: redactOptionalProviderText(
            thread.agentRole ?? sourceMetadata.role ?? undefined,
            this.sensitiveValues
          ),
          agentPath: redactOptionalProviderText(
            sourceMetadata.agentPath,
            this.sensitiveValues
          ),
          materialized: true,
          rawMessage: raw
        });
        await this.persistAgentSession(observed.session.id, {
          status: mapThreadStatus(thread.status),
          materialized: true,
          lastAttachedAt: new Date().toISOString()
        });
        return;
      }
    }

    if (existing) {
      const unresolved =
        existing.role === 'SUBAGENT' &&
        existing.relationshipState !== 'RESOLVED' &&
        existing.relationshipState !== 'CONTRADICTORY';
      await this.persistAgentSession(existing.id, {
        providerSessionTreeId: thread.sessionId,
        providerParentSessionId:
          thread.parentThreadId ?? sourceMetadata.parentThreadId,
        providerForkedFromSessionId: thread.forkedFromId ?? undefined,
        providerNickname:
          redactOptionalProviderText(
            thread.agentNickname ?? sourceMetadata.nickname ?? undefined,
            this.sensitiveValues
          ),
        providerRole: redactOptionalProviderText(
          thread.agentRole ?? sourceMetadata.role ?? undefined,
          this.sensitiveValues
        ),
        agentPath: redactOptionalProviderText(
          sourceMetadata.agentPath,
          this.sensitiveValues
        ),
        relationshipState: unresolved ? 'UNRESOLVED' : existing.relationshipState,
        relationshipDetail: unresolved
          ? 'The provider identified this as a child thread, but its parent is not known to Task Monki.'
          : existing.relationshipDetail,
        status: mapThreadStatus(thread.status),
        subagentStatus:
          existing.role === 'SUBAGENT'
            ? mapThreadToSubagentStatus(thread.status)
            : existing.subagentStatus,
        // Root `thread/started` can describe the empty thread returned by
        // `thread/start`; only a turn acknowledgement makes it resumable.
        materialized: existing.role === 'SUBAGENT' ? true : existing.materialized,
        lastAttachedAt: new Date().toISOString()
      });
    }
  }

  private async observeItemSubagents(
    session: AgentSessionRecord,
    run: RunRecord,
    item: ThreadItem,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (item.type === 'collabAgentToolCall') {
      const parent =
        (await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, item.senderThreadId)) ??
        (item.senderThreadId === session.providerSessionId ? session : undefined);
      if (!parent) {
        return;
      }
      const requestedSettings = this.sanitizeProviderSettings({
        model: item.model ?? undefined,
        reasoningEffort: item.reasoningEffort ?? undefined
      });
      const observe = async (
        childThreadId: string,
        source: 'COLLAB_RECEIVER' | 'COLLAB_STATE',
        status?: AgentSubagentStatus
      ) => {
        const child = await this.taskRuntime.getAgentSessionByProviderId(
          this.descriptor.id, childThreadId
        );
        // A message receiver can be the root or a sibling. Only spawning
        // establishes parentage; later tool calls retain the known lineage.
        if (child && child.role !== 'SUBAGENT') return;
        const owner = child?.parentSessionId
          ? await this.taskRuntime.getAgentSession(child.parentSessionId)
          : item.tool === 'spawnAgent' ? parent : undefined;
        if (!owner) return;
        await this.persistObservedSubagent({
          parentSessionId: owner.id,
          parentRunId: child?.parentRunId ?? (owner.id === run.sessionId ? run.id : undefined),
          providerChildSessionId: childThreadId,
          providerParentSessionId: owner.providerSessionId,
          source,
          status,
          delegatedPrompt: item.tool === 'spawnAgent' && item.prompt
            ? redactCredentialText(item.prompt, this.sensitiveValues)
            : undefined,
          requestedSettings: item.tool === 'spawnAgent' ? requestedSettings : undefined,
          rawMessage: raw
        });
      };
      for (const childThreadId of new Set(item.receiverThreadIds)) {
        await observe(childThreadId, 'COLLAB_RECEIVER');
      }
      for (const [childThreadId, state] of Object.entries(item.agentsStates)) {
        if (!state) {
          continue;
        }
        await observe(childThreadId, 'COLLAB_STATE', mapCollabAgentStatus(state.status));
      }
      return;
    }
    if (item.type === 'subAgentActivity') {
      await this.persistObservedSubagent({
        parentSessionId: session.id,
        parentRunId: run.id,
        providerChildSessionId: item.agentThreadId,
        providerParentSessionId: session.providerSessionId,
        source: 'SUBAGENT_ACTIVITY',
        status: mapSubagentActivityStatus(item.kind),
        agentPath: item.agentPath
          ? redactCredentialText(item.agentPath, this.sensitiveValues)
          : undefined,
        rawMessage: raw
      });
    }
  }

  private async ensureRunForSession(
    session: AgentSessionRecord,
    providerTurnId: string
  ): Promise<RunRecord | undefined> {
    const existing = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, providerTurnId);
    if (existing) {
      return existing;
    }
    const acknowledgedRunId = this.pendingRunByProviderTurn.get(providerTurnId);
    if (acknowledgedRunId) {
      const acknowledgedRun = await this.taskRuntime.getRun(acknowledgedRunId);
      if (
        acknowledgedRun?.runtimeId === this.descriptor.id &&
        acknowledgedRun.sessionId === session.id &&
        acknowledgedRun.status === 'STARTING'
      ) {
        return acknowledgedRun;
      }
    }
    if (session.role !== 'SUBAGENT') {
      const snapshot = await this.taskRuntime.snapshot();
      const uncorrelated = snapshot.runs.filter(
        (run) =>
          run.sessionId === session.id &&
          run.runtimeId === this.descriptor.id &&
          run.status === 'RECOVERY_REQUIRED' &&
          !run.providerTurnId
      );
      if (uncorrelated.length === 1) {
        return this.persistRun(uncorrelated[0]!.id, {
          providerTurnId,
          serverInstanceId: this.supervisor.currentServer?.id,
          lastEventAt: new Date().toISOString()
        });
      }
    }
    if (session.role !== 'SUBAGENT') {
      return undefined;
    }
    const server = this.supervisor.currentServer;
    if (!server) {
      return undefined;
    }
    return this.persistObservedSubagentRun({
      session,
      providerTurnId,
      serverInstanceId: server.id,
      parentRunId: session.parentRunId,
      prompt: session.delegatedPrompt,
      requestedSettings: session.requestedSettings
    });
  }

  /**
   * Resolve provider identity once from the canonical runtime store. The
   * returned branch contains only the owner-specific projection needed to
   * publish Task domain events or a shared read-only runtime event.
   */
  private async resolveProviderTurnTarget(
    providerTurnId: string,
    providerThreadId?: string
  ): Promise<CodexProviderTurnTarget | undefined> {
    let runtimeRun = providerTurnId
      ? await this.runtimeStore.getRunByProviderTurnId(
          providerTurnId,
          this.descriptor.id
        )
      : undefined;
    if (!runtimeRun && providerTurnId) {
      const pendingRunId = this.pendingRunByProviderTurn.get(providerTurnId);
      if (pendingRunId) runtimeRun = await this.runtimeStore.getRun(pendingRunId);
    }
    if (!runtimeRun && providerThreadId) {
      const pendingRunId = this.pendingRunByProviderThread.get(providerThreadId);
      if (pendingRunId) {
        const pendingRun = await this.runtimeStore.getRun(pendingRunId);
        if (
          pendingRun &&
          (!providerTurnId ||
            !pendingRun.providerTurnId ||
            pendingRun.providerTurnId === providerTurnId)
        ) {
          runtimeRun = pendingRun;
        }
      }
    }

    let runtimeSession = runtimeRun
      ? await this.runtimeStore.getSession(runtimeRun.sessionId)
      : providerThreadId
        ? await this.runtimeStore.getSessionByProviderId(
            providerThreadId,
            this.descriptor.id
          )
        : undefined;
    if (!runtimeSession || runtimeSession.runtimeId !== this.descriptor.id) {
      return undefined;
    }

    if (runtimeRun && isSharedReadOnlyRuntimePurpose(runtimeRun.purpose)) {
      if (
        agentOwnerScopeKey(runtimeRun.owner) !==
        agentOwnerScopeKey(runtimeSession.owner)
      ) {
        return undefined;
      }
      return { kind: 'RUNTIME', session: runtimeSession, run: runtimeRun };
    }

    const taskSession = await this.taskRuntime.getAgentSession(runtimeSession.id);
    if (!taskSession) return undefined;
    let taskRun = runtimeRun
      ? await this.taskRuntime.getRun(runtimeRun.id)
      : undefined;
    if (!taskRun && providerTurnId) {
      taskRun = await this.ensureRunForSession(taskSession, providerTurnId);
    }
    if (!taskRun) return undefined;
    return { kind: 'TASK', session: taskSession, run: taskRun };
  }

  /**
   * A resumed nonterminal turn is owned by the App Server connection that
   * authoritatively reported it. Persist that handoff before accepting new
   * approvals so interaction and protocol references share one server owner.
   */
  private async bindRunToServer(
    run: RunRecord,
    serverInstanceId: string
  ): Promise<RunRecord | undefined> {
    const current = await this.taskRuntime.getRun(run.id);
    if (!current || !ACTIVE_RUN_STATES.includes(current.status)) {
      return undefined;
    }
    if (current.serverInstanceId === serverInstanceId) {
      return current;
    }
    return this.persistRun(current.id, {
      serverInstanceId,
      lastEventAt: new Date().toISOString()
    });
  }

  private beginRunReconciliation(runId: string): () => void {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.runReconciliationBarriers.set(runId, barrier);
    return () => {
      release();
      if (this.runReconciliationBarriers.get(runId) === barrier) {
        this.runReconciliationBarriers.delete(runId);
      }
    };
  }

  private async waitForRunReconciliation(runId: string): Promise<void> {
    await this.runReconciliationBarriers.get(runId);
  }

  /**
   * Provider terminal notifications, local interrupt deadlines, reconciliation,
   * and direct user interrupt responses can arrive on different async paths.
   * One run-local queue owns their final durable status check and publication.
   */
  private serializeRunSettlement<T>(
    runId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    if (this.runSettlementContext.getStore() === runId) {
      return operation();
    }
    const previous = this.runSettlementQueues.get(runId) ?? Promise.resolve();
    const settlement = previous
      .catch(() => undefined)
      .then(() => this.runSettlementContext.run(runId, operation));
    this.runSettlementQueues.set(runId, settlement);
    return settlement.finally(() => {
      if (this.runSettlementQueues.get(runId) === settlement) {
        this.runSettlementQueues.delete(runId);
      }
    });
  }

  private async handleServerRequest(
    client: CodexRpcClient,
    request: ServerRequest,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (
      this.securityBoundaryViolation ||
      this.inboundMaterializationRecoveryFailure ||
      !this.isCurrentClientEvent(client, raw)
    ) {
      return;
    }
    if (await this.handleRuntimeServerRequest(client, request, raw)) return;
    if (await this.handleClientToolRequest(client, request, raw)) return;
    const mapped = mapCodexInteractionRequest(request);
    if (!mapped) {
      await client.respondError(request.id, {
        code: -32601,
        message: `Task Monki does not support server request ${request.method}.`
      });
      return;
    }

    const params = request.params as unknown as {
      threadId?: string;
      turnId?: string | null;
      itemId?: string;
    };
    if (!params.threadId) {
      await client.respondError(request.id, {
        code: -32602,
        message: 'Task Monki could not correlate the request to a thread.'
      });
      return;
    }
    const session = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, params.threadId);
    let run =
      session && params.turnId
        ? await this.ensureRunForSession(session, params.turnId)
        : session
          ? await this.taskRuntime.getActiveRunForSession(session.id)
          : undefined;
    if (run) {
      await this.waitForRunReconciliation(run.id);
    }
    const server = this.supervisor.currentServer;
    if (
      !session ||
      !run ||
      !server ||
      !this.isCurrentClientEvent(client, raw) ||
      !ACTIVE_RUN_STATES.includes(run.status)
    ) {
      await client.respondError(request.id, {
        code: -32602,
        message: 'Task Monki could not correlate the request to an active run.'
      });
      return;
    }
    run = await this.bindRunToServer(run, server.id);
    if (!run) {
      await client.respondError(request.id, {
        code: -32602,
        message: 'Task Monki could not correlate the request to an active run.'
      });
      return;
    }

    const item = params.itemId
      ? await this.taskRuntime.getAgentItemByProviderId(run.id, params.itemId)
      : undefined;
    const mappedRequest =
      mapped.type === 'PERMISSION_APPROVAL'
        ? redactExternalPermissionPaths(
            mapped.request as AgentPermissionApprovalRequest,
            session.worktreePath,
            previewInspectionReadPaths(mapped.request as AgentPermissionApprovalRequest, run)
          )
        : mapped.request;
    const interactionRequest = withProviderItemContext(
      mapped.type,
      this.redactProviderValue(mappedRequest),
      item?.payload
    );
    const policy = buildInteractionPolicy({
      type: mapped.type,
      request: interactionRequest,
      session,
      run,
      providerItemPayload: item?.payload
    });
    const interaction = await this.persistInteraction({
      runtimeId: this.descriptor.id,
      serverInstanceId: server.id,
      providerRequestId: request.id,
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: session.id,
      providerTurnId: params.turnId ?? undefined,
      providerItemId: params.itemId,
      type: mapped.type,
      request: interactionRequest,
      allowedActions: policy.allowedActions,
      policyWarnings: policy.warnings,
      requestRawMessage: raw
    });
    const blocked =
      mapped.type === 'DYNAMIC_TOOL' ||
      (mapped.type === 'USER_INPUT' && policy.allowedActions.length === 0);
    this.emitInteractionUpdate(interaction);
    this.appEvents.emit({
      type: 'run.activity',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { type: mapped.type, status: 'PENDING' },
      at: new Date().toISOString()
    });
    if (blocked) {
      await this.resolveBlockedInteraction(interaction);
    }
  }

  private async handleClientToolRequest(
    client: CodexRpcClient,
    request: ServerRequest,
    raw: AgentProtocolMessageReference
  ): Promise<boolean> {
    if (
      request.method !== 'item/tool/call' ||
      request.params.namespace !== null ||
      !isClientToolName(request.params.tool)
    ) {
      return false;
    }
    const params = request.params;
    const tool = params.tool;
    const session = await this.taskRuntime.getAgentSessionByProviderId(
      this.descriptor.id,
      params.threadId
    );
    const persistedRun = await this.taskRuntime.getRunByProviderTurnId(
      this.descriptor.id,
      params.turnId
    );
    const pendingRunId = this.pendingRunByProviderTurn.get(params.turnId);
    const run = persistedRun ?? (pendingRunId
      ? await this.taskRuntime.getRun(pendingRunId)
      : undefined);
    const acknowledgedStartPending =
      pendingRunId !== undefined && pendingRunId === run?.id;
    const server = this.supervisor.currentServer;
    const set = run ? clientToolSetForMode(run.mode) : undefined;
    if (
      !this.clientToolHandler ||
      !session ||
      !run ||
      !server ||
      !set ||
      !set.tools.includes(tool) ||
      (run.status !== 'RUNNING' &&
        !(acknowledgedStartPending && run.status === 'STARTING')) ||
      run.sessionId !== session.id ||
      run.worktreeId !== session.worktreeId ||
      (!acknowledgedStartPending && run.providerTurnId !== params.turnId) ||
      session.providerSessionId !== params.threadId ||
      session.role !== set.sessionRole ||
      client.serverInstanceId !== server.id ||
      !this.isCurrentClientEvent(client, raw)
    ) {
      await client.respond(request.id, failedClientToolResponse(
        `${tool} is available only in the current active ${set?.label ?? 'Task Monki'} run.`
      ));
      return true;
    }
    const task = await this.taskStore.getTask(run.taskId);
    const worktree = await this.taskStore.getWorktree(run.worktreeId);
    if (
      !task ||
      task.currentWorktreeId !== run.worktreeId ||
      worktree?.taskId !== task.id ||
      // The preview's side chat reads a copy of the worktree that its tools are about.
      (session.role !== 'PREVIEW' && worktree.worktreePath !== session.worktreePath)
    ) {
      await client.respond(request.id, failedClientToolResponse(
        `${tool} does not own this task workspace.`
      ));
      return true;
    }
    const existing = await this.taskRuntime.getAgentItemByProviderId(run.id, params.callId);
    if (
      hasClientToolAdmission(existing?.payload) ||
      (existing && ['COMPLETED', 'FAILED', 'DECLINED', 'INTERRUPTED'].includes(existing.status))
    ) {
      await client.respond(request.id, failedClientToolResponse(
        `This ${tool} call was already admitted. Task Monki will not repeat it.`
      ));
      return true;
    }
    if (this.activeClientToolCalls.has(run.id)) {
      await client.respond(request.id, failedClientToolResponse(
        `Another ${tool} operation is still running for this run.`
      ));
      return true;
    }
    await this.persistAgentItem({
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: session.id,
      providerItemId: params.callId,
      type: 'DYNAMIC_TOOL_CALL',
      status:
        existing?.status === 'IN_PROGRESS' || existing?.status === 'STARTED'
          ? existing.status
          : 'STARTED',
      payload: clientToolItemPayload(params, 'ADMITTED'),
      rawMessage: raw,
      providerStartedAt: existing?.providerStartedAt ?? new Date().toISOString()
    });
    this.activeClientToolCalls.set(run.id, params.callId);
    this.emitRunActivity(run, {
      itemType: 'DYNAMIC_TOOL_CALL',
      status: 'IN_PROGRESS',
      label: activityLabelForClientTool(tool)
    });
    void this.executeClientTool({
      client,
      requestId: request.id,
      raw,
      run,
      session,
      callId: params.callId,
      tool,
      arguments: params.arguments
    });
    return true;
  }

  private async executeClientTool(input: {
    client: CodexRpcClient;
    requestId: ServerRequest['id'];
    raw: AgentProtocolMessageReference;
    run: RunRecord;
    session: AgentSessionRecord;
    callId: string;
    tool: string;
    arguments: unknown;
  }): Promise<void> {
    let response: DynamicToolCallResponse;
    try {
      response = successfulClientToolResponse(
        await this.clientToolHandler!({ runId: input.run.id, tool: input.tool, arguments: input.arguments })
      );
    } catch (error) {
      response = failedClientToolResponse(safeClientToolFailure(error));
    }
    try {
      if (!this.isCurrentClientEvent(input.client, input.raw)) return;
      const responseRaw = await input.client.respond(input.requestId, response);
      await this.persistAgentItem({
        taskId: input.run.taskId,
        iterationId: input.run.iterationId,
        runId: input.run.id,
        sessionId: input.session.id,
        providerItemId: input.callId,
        type: 'DYNAMIC_TOOL_CALL',
        status: response.success ? 'COMPLETED' : 'FAILED',
        payload: clientToolItemPayload(
          { callId: input.callId, namespace: null, tool: input.tool, arguments: input.arguments },
          response.success ? 'COMPLETED' : 'FAILED',
          response
        ),
        rawMessage: responseRaw,
        providerStartedAt: new Date().toISOString(),
        providerCompletedAt: new Date().toISOString()
      });
      this.emitRunActivity(input.run, {
        itemType: 'DYNAMIC_TOOL_CALL',
        status: response.success ? 'COMPLETED' : 'FAILED',
        label: activityLabelForClientTool(input.tool)
      });
    } catch {
      // The admitted provider request remains durable and is never replayed.
    } finally {
      if (this.activeClientToolCalls.get(input.run.id) === input.callId) {
        this.activeClientToolCalls.delete(input.run.id);
      }
    }
  }

  private async handleUnsupportedServerRequest(
    client: CodexRpcClient,
    request: UnsupportedCodexServerRequest,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (
      this.securityBoundaryViolation ||
      this.inboundMaterializationRecoveryFailure ||
      !this.isCurrentClientEvent(client, raw)
    ) {
      return;
    }
    if (await this.handleRuntimeServerRequest(client, request, raw)) return;
    await client.respondError(request.id, {
      code: -32601,
      message: `Task Monki does not support server request ${request.method}.`
    });
  }

  private async handleRuntimeServerRequest(
    client: CodexRpcClient,
    request: Pick<ServerRequest, 'id' | 'method' | 'params'> | UnsupportedCodexServerRequest,
    raw: AgentProtocolMessageReference
  ): Promise<boolean> {
    const params = request.params as { threadId?: unknown; turnId?: unknown };
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
    if (!threadId) return false;
    const session = await this.findRuntimeSessionByProviderId(threadId);
    if (!session) return false;
    const turnId = typeof params.turnId === 'string' ? params.turnId : '';
    const run = await this.findRuntimeRun(turnId, threadId);
    const reason = `Codex requested ${utf8Prefix(
      redactCredentialText(request.method, this.sensitiveValues),
      512
    )} during a read-only turn.`;
    await client.respondError(request.id, {
      code: -32000,
      message: 'Read-only turns cannot request approvals, tools, or user input.'
    });
    if (!run) return true;
    // Diagnostic storage must not prevent the stop path from running.
    await this.appendUnexpectedRuntimeRequestDiagnostic(run, reason, raw).catch(
      () => undefined
    );
    let latest = (await this.runtimeStore.getRun(run.id)) ?? run;
    if (['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(latest.status)) {
      return true;
    }
    if (
      latest.status === 'RECOVERY_REQUIRED' ||
      latest.providerTerminalSource === 'UNEXPECTED_SERVER_REQUEST'
    ) {
      return true;
    }
    if (latest.status === 'INTERRUPTING') {
      await this.runtimeStore.updateRun(
        latest.id,
        latest.recordRevision,
        {
          terminalReason: reason,
          providerTerminalSource: 'UNEXPECTED_SERVER_REQUEST',
          lastEventAt: new Date().toISOString()
        },
        `codex-runtime-request-existing-stop:${run.id}:${raw.serverInstanceId}:${raw.sequence}`
      );
      return true;
    }
    const providerTurnId = latest.providerTurnId ?? turnId;
    if (!providerTurnId) {
      await this.stopAfterReadOnlyRuntimeViolation(
        latest,
        reason,
        'AMBIGUOUS',
        raw,
        'UNEXPECTED_SERVER_REQUEST'
      );
      return true;
    }
    if (latest.providerTurnId && latest.providerTurnId !== providerTurnId) {
      await this.stopAfterReadOnlyRuntimeViolation(
        latest,
        `${reason} The request identified a different provider turn.`,
        'AMBIGUOUS',
        raw,
        'UNEXPECTED_SERVER_REQUEST'
      );
      return true;
    }
    await this.requestReadOnlyRuntimeStop({
      session,
      run: latest,
      providerTurnId,
      reason,
      source: 'UNEXPECTED_SERVER_REQUEST',
      raw
    });
    return true;
  }

  private async requestReadOnlyRuntimeStop(input: {
    session: AgentRuntimeSessionRecord;
    run: AgentRuntimeRunRecord;
    providerTurnId: string;
    reason: string;
    source: string;
    raw: AgentProtocolMessageReference;
  }): Promise<void> {
    const requestedAt = new Date().toISOString();
    const stopping = await this.runtimeStore.updateRun(
      input.run.id,
      input.run.recordRevision,
      {
        providerTurnId: input.providerTurnId,
        serverInstanceId: input.run.serverInstanceId ?? input.raw.serverInstanceId,
        status: 'INTERRUPTING',
        delivery: 'ACKNOWLEDGED',
        interruptDelivery: 'SENDING',
        stopRequestedAt: requestedAt,
        terminalReason: input.reason,
        providerTerminalSource: input.source,
        lastEventAt: requestedAt
      },
      `codex-runtime-stop:${input.source}:${input.run.id}:${input.raw.serverInstanceId}:${input.raw.sequence}`
    );
    try {
      await this.interruptRuntimeTurn({ session: input.session, run: stopping });
      const current = (await this.runtimeStore.getRun(stopping.id)) ?? stopping;
      if (
        current.status === 'INTERRUPTING' &&
        current.interruptDelivery === 'SENDING'
      ) {
        await this.runtimeStore.updateRun(
          current.id,
          current.recordRevision,
          {
            interruptDelivery: 'ACKNOWLEDGED',
            lastEventAt: new Date().toISOString()
          },
          `codex-runtime-stop-ack:${input.source}:${input.run.id}:${input.raw.serverInstanceId}:${input.raw.sequence}`
        );
      }
    } catch (error) {
      await this.stopAfterReadOnlyRuntimeViolation(
        stopping,
        input.reason,
        error instanceof AgentRuntimeDeliveryError ? error.delivery : 'AMBIGUOUS',
        input.raw,
        input.source
      );
    }
  }

  private async stopAfterReadOnlyRuntimeViolation(
    run: AgentRuntimeRunRecord,
    reason: string,
    interruptDelivery: 'ACKNOWLEDGED' | 'NOT_DELIVERED' | 'AMBIGUOUS',
    raw: AgentProtocolMessageReference,
    source: string
  ): Promise<void> {
    try {
      await this.supervisor.terminateUnresponsive(reason);
      const current = (await this.runtimeStore.getRun(run.id)) ?? run;
      if (current.serverInstanceId !== raw.serverInstanceId) {
        await this.markReadOnlyRuntimeViolationRecovery(
          current,
          reason,
          interruptDelivery,
          raw,
          source
        );
        return;
      }
      await this.handleCanonicalServerLoss(raw.serverInstanceId, {
        reason,
        restarting: false,
        confirmedStopped: true
      });
    } catch (terminationError) {
      const current = (await this.runtimeStore.getRun(run.id)) ?? run;
      await this.markReadOnlyRuntimeViolationRecovery(
        current,
        `${reason} Task Monki could not confirm that Codex stopped: ${redactCredentialText(
          errorMessage(terminationError),
          this.sensitiveValues
        )}`,
        interruptDelivery,
        raw,
        source
      );
    }
  }

  private async appendUnexpectedRuntimeRequestDiagnostic(
    run: AgentRuntimeRunRecord,
    reason: string,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const artifact = await this.runtimeStore.getArtifact(run.diagnosticArtifactId);
    if (!artifact || artifact.byteCount >= AGENT_RUNTIME_LIMITS.maxArtifactBytes) return;
    const prefix = artifact.byteCount > 0 ? '\n' : '';
    const text = utf8Prefix(
      `${prefix}${redactCredentialText(reason, this.sensitiveValues)}`,
      AGENT_RUNTIME_LIMITS.maxArtifactBytes - artifact.byteCount
    );
    if (!text) return;
    await this.runtimeStore.appendArtifact(
      artifact.id,
      text,
      `codex-runtime-request-diagnostic:${run.id}:${raw.serverInstanceId}:${raw.sequence}`
    );
  }

  private async markReadOnlyRuntimeViolationRecovery(
    run: AgentRuntimeRunRecord,
    reason: string,
    interruptDelivery: 'ACKNOWLEDGED' | 'NOT_DELIVERED' | 'AMBIGUOUS',
    raw: AgentProtocolMessageReference | undefined,
    source: string
  ): Promise<void> {
    const observedAt = new Date().toISOString();
    const current = (await this.runtimeStore.getRun(run.id)) ?? run;
    if (['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(current.status)) return;
    const updated = await this.runtimeStore.updateRun(
      current.id,
      current.recordRevision,
      {
        status: 'RECOVERY_REQUIRED',
        delivery: current.delivery === 'SENDING' ? 'AMBIGUOUS' : current.delivery,
        ...(current.interruptDelivery ? { interruptDelivery } : {}),
        recoveryState: 'REQUIRES_USER_ACTION',
        terminalReason: reason,
        providerTerminalSource: source,
        lastEventAt: observedAt
      },
      raw
        ? `codex-runtime-request-recovery:${run.id}:${raw.serverInstanceId}:${raw.sequence}`
        : `codex-runtime-request-start-recovery:${run.id}`
    );
    this.emitRuntimeTurnEvent({
      type: 'RECOVERY_REQUIRED',
      runId: updated.id,
      ...(updated.providerTurnId ? { providerTurnId: updated.providerTurnId } : {}),
      reason,
      observedAt
    });
  }

  private async handleServerRequestResolved(
    providerRequestId: string | number
  ): Promise<void> {
    const server = this.supervisor.currentServer;
    if (!server) {
      return;
    }
    const interaction = await this.taskRuntime.getInteractionRequestByProviderId(
      server.id,
      providerRequestId
    );
    if (!interaction || !['PENDING', 'RESPONDING'].includes(interaction.status)) {
      return;
    }
    const status =
      interaction.status === 'PENDING'
        ? 'STALE'
        : interaction.decision
          ? interactionTerminalStatus(interaction.decision)
          : 'STALE';
    const resolved = await this.persistInteractionTransition(
      interaction.id,
      interaction.status,
      {
        status,
        resolvedAt: new Date().toISOString(),
        resolution: {
          method: 'serverRequest/resolved',
          clearedWithoutResponse: interaction.status === 'PENDING'
        }
      }
    );
    this.emitInteractionUpdate(resolved);
    await this.resumeAfterInteractionResolution(resolved);
  }

  private async resumeAfterInteractionResolution(
    interaction: InteractionRequestRecord
  ): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    if (
      snapshot.interactionRequests.some(
        (candidate) =>
          candidate.runId === interaction.runId &&
          candidate.sessionId === interaction.sessionId &&
          candidate.serverInstanceId === interaction.serverInstanceId &&
          (candidate.status === 'PENDING' || candidate.status === 'RESPONDING')
      )
    ) {
      return;
    }
    const session = snapshot.agentSessions.find(
      (candidate) => candidate.id === interaction.sessionId
    );
    if (
      session?.status === 'AWAITING_APPROVAL' ||
      session?.status === 'AWAITING_USER_INPUT'
    ) {
      await this.persistAgentSession(session.id, { status: 'ACTIVE' });
    }
    const run = snapshot.runs.find((candidate) => candidate.id === interaction.runId);
    if (
      run?.status === 'AWAITING_APPROVAL' ||
      run?.status === 'AWAITING_USER_INPUT'
    ) {
      await this.recordRunActivity(run, 'serverRequest/resolved', {
        resumeConfirmed: true
      });
    }
  }

  private async handleTurnStarted(threadId: string, turn: Turn): Promise<void> {
    const target = await this.resolveProviderTurnTarget(turn.id, threadId);
    if (!target) return;
    if (target.kind === 'RUNTIME') {
      await this.handleRuntimeTurnStarted(target, threadId, turn);
      return;
    }
    const session = target.session;
    let run = target.run;
    const acknowledgedTurnId = this.pendingProviderTurnForRun(run.id);
    if (
      !run.providerTurnId &&
      acknowledgedTurnId &&
      acknowledgedTurnId !== turn.id
    ) {
      await this.persistRuntimeEvent(
        createDomainEvent({
          type: 'AGENT_PROTOCOL_INCIDENT',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: {
            parseError: `Ignoring turn/started for ${turn.id}; provider acknowledgement identifies ${acknowledgedTurnId}.`
          }
        })
      );
      return;
    }
    if (!run.providerTurnId) {
      run = await this.persistRun(run.id, {
        providerTurnId: turn.id,
        status: 'RUNNING',
        lastEventAt: new Date().toISOString()
      });
    } else if (run.providerTurnId === turn.id && run.status === 'STARTING') {
      run = await this.persistRun(run.id, {
        status: 'RUNNING',
        lastEventAt: new Date().toISOString()
      });
    } else if (run.providerTurnId !== turn.id) {
      await this.persistRuntimeEvent(
        createDomainEvent({
          type: 'AGENT_PROTOCOL_INCIDENT',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: {
            parseError: `Ignoring turn/started for ${turn.id}; active run already tracks ${run.providerTurnId}.`
          }
        })
      );
      return;
    }
    if (run.status === 'RECOVERY_REQUIRED') {
      const recoveryRun = run;
      const adoptedDuringRecovery =
        this.recoveryRunBySession.get(session.id) === run.id;
      run = await this.persistRun(run.id, {
        status: 'RUNNING',
        recoveryState: adoptedDuringRecovery ? 'RECOVERED' : 'NONE',
        serverInstanceId: this.supervisor.currentServer?.id,
        lastEventAt: new Date().toISOString()
      });
      await this.recordReconciliation(
        recoveryRun,
        'RUNNING',
        adoptedDuringRecovery ? 'RECOVERED' : 'NONE',
        false
      );
      if (adoptedDuringRecovery) {
        this.recoveryRunBySession.delete(session.id);
      }
    }
    await this.persistAgentSession(session.id, {
      status: 'ACTIVE',
      materialized: true,
      subagentStatus: session.role === 'SUBAGENT' ? 'RUNNING' : session.subagentStatus
    });
    this.unmaterializedThreadAttestations.delete(session.id);
    await this.recordRunActivity(run, 'turn/started', { providerTurnId: turn.id });
    this.compactions.get(threadId)?.began(turn.id);
  }

  private pendingProviderTurnForRun(runId: string): string | undefined {
    for (const [providerTurnId, pendingRunId] of this.pendingRunByProviderTurn) {
      if (pendingRunId === runId) return providerTurnId;
    }
    return undefined;
  }

  private async handleTurnCompleted(
    threadId: string,
    turn: Turn,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const target = await this.resolveProviderTurnTarget(turn.id, threadId);
    if (!target) return;
    if (target.kind === 'RUNTIME') {
      await this.handleRuntimeTurnCompleted(target, threadId, turn);
      this.clearInterruptDeadline(turn.id);
      return;
    }
    const session = target.session;
    const recoveryRunId = session
      ? this.recoveryRunBySession.get(session.id)
      : undefined;
    if (recoveryRunId) {
      const recoveryRun = await this.taskRuntime.getRun(recoveryRunId);
      if (
        recoveryRun?.status === 'RECOVERY_REQUIRED' &&
        recoveryRun.providerTurnId === turn.id
      ) {
        return;
      }
    }
    const run = target.run;
    await this.finalizeTurn(
      run,
      turn,
      'TURN_COMPLETED_NOTIFICATION',
      raw
    );
    if (this.recoveryRunBySession.get(session.id) === run.id) {
      this.recoveryRunBySession.delete(session.id);
    }
    await this.persistAgentSession(session.id, {
      status: turn.status === 'failed' ? 'SYSTEM_ERROR' : 'IDLE',
      materialized: true,
      subagentStatus:
        session.role === 'SUBAGENT'
          ? mapSubagentTurnStatus(turn.status)
          : session.subagentStatus
    });
    this.pendingRunByProviderTurn.delete(turn.id);
    this.clearPendingRunForThread(threadId, run.id);
    this.clearInterruptDeadline(turn.id);
  }

  private clearInterruptDeadline(providerTurnId: string): void {
    const interruptTimer = this.interruptTimers.get(providerTurnId);
    if (!interruptTimer) return;
    clearTimeout(interruptTimer);
    this.interruptTimers.delete(providerTurnId);
  }

  private async handleRuntimeTurnStarted(
    target: Extract<CodexProviderTurnTarget, { kind: 'RUNTIME' }>,
    threadId: string,
    turn: Turn
  ): Promise<void> {
    if (isTerminalRunStatus(target.run.status)) return;
    let run = target.run;
    this.pendingRunByProviderTurn.set(turn.id, run.id);
    let session = target.session;
    const startedAt = turn.startedAt
      ? new Date(turn.startedAt * 1_000).toISOString()
      : new Date().toISOString();
    if (session.status !== 'ACTIVE') {
      session = await this.runtimeStore.updateSession(
        session.id,
        session.recordRevision,
        {
          providerSessionId: session.providerSessionId ?? threadId,
          status: 'ACTIVE',
          materialized: true,
          lastAttachedAt: startedAt
        },
        `codex-runtime-started-session:${turn.id}`
      );
    }
    if (run.status === 'STARTING' && run.delivery === 'SENDING') {
      run = await this.runtimeStore.updateRun(
        run.id,
        run.recordRevision,
        {
          providerTurnId: turn.id,
          serverInstanceId: run.serverInstanceId ?? this.supervisor.currentServer?.id,
          status: 'RUNNING',
          delivery: 'ACKNOWLEDGED',
          lastEventAt: startedAt
        },
        `codex-runtime-started-run:${turn.id}`
      );
    } else if (run.providerTurnId && run.providerTurnId !== turn.id) {
      throw new Error(
        `Agent runtime run ${run.id} already tracks provider turn ${run.providerTurnId}.`
      );
    }
    void session;
  }

  private async handleRuntimeItem(
    target: Extract<CodexProviderTurnTarget, { kind: 'RUNTIME' }>,
    turnId: string,
    item: ThreadItem,
    status: AgentItemStatus
  ): Promise<void> {
    const run = target.run;
    if (isTerminalRunStatus(run.status)) return;
    if (item.type === 'agentMessage' && status === 'COMPLETED') {
      const text = redactCredentialText(item.text, this.sensitiveValues);
      const artifact = await this.runtimeStore.getArtifact(run.outputArtifactId);
      if (artifact && artifact.contentSha256 !== hashString(text)) {
        await this.runtimeStore.updateArtifact({
          artifactId: artifact.id,
          expectedRevision: artifact.recordRevision,
          clientOperationId: `codex-runtime-item:${turnId}:${item.id}`,
          content: text
        });
      }
    }
  }

  private async emitRuntimeDelta(turnId: string, text: string): Promise<boolean> {
    const target = await this.resolveProviderTurnTarget(turnId);
    if (!target || target.kind !== 'RUNTIME') return false;
    const run = target.run;
    if (isTerminalRunStatus(run.status)) return true;
    const event: AgentRuntimeTurnEvent = {
      type: 'DELTA',
      runId: run.id,
      providerTurnId: turnId,
      text: redactCredentialText(text, this.sensitiveValues),
      observedAt: new Date().toISOString()
    };
    this.emitRuntimeTurnEvent(event);
    return true;
  }

  private async handleRuntimeTurnCompleted(
    target: Extract<CodexProviderTurnTarget, { kind: 'RUNTIME' }>,
    threadId: string,
    turn: Turn
  ): Promise<void> {
    if (isTerminalRunStatus(target.run.status)) {
      this.pendingRunByProviderTurn.delete(turn.id);
      this.clearPendingRunForThread(threadId, target.run.id);
      return;
    }
    if (turn.status === 'inProgress') return;
    let run = target.run;
    let session = target.session;
    const finalMessage = redactCredentialText(
      [...turn.items]
        .reverse()
        .find(
          (item): item is Extract<ThreadItem, { type: 'agentMessage' }> =>
            item.type === 'agentMessage'
        )?.text ?? '',
      this.sensitiveValues
    );
    if (finalMessage) {
      const artifact = await this.runtimeStore.getArtifact(run.outputArtifactId);
      if (artifact && artifact.contentSha256 !== hashString(finalMessage)) {
        await this.runtimeStore.updateArtifact({
          artifactId: artifact.id,
          expectedRevision: artifact.recordRevision,
          clientOperationId: `codex-runtime-terminal-output:${turn.id}`,
          content: finalMessage
        });
      }
    }
    const completedAt = turn.completedAt
      ? new Date(turn.completedAt * 1_000).toISOString()
      : new Date().toISOString();
    const forcedFailureReason = readOnlyViolationReason(run);
    if (session.status !== 'IDLE' || !session.materialized) {
      session = await this.runtimeStore.updateSession(
        session.id,
        session.recordRevision,
        {
          providerSessionId: session.providerSessionId ?? threadId,
          status:
            forcedFailureReason || turn.status === 'failed'
              ? 'SYSTEM_ERROR'
              : 'IDLE',
          materialized: true,
          lastAttachedAt: completedAt
        },
        `codex-runtime-terminal-session:${turn.id}`
      );
    }
    if (run.delivery === 'SENDING') {
      run = await this.runtimeStore.updateRun(
        run.id,
        run.recordRevision,
        {
          providerTurnId: turn.id,
          serverInstanceId: run.serverInstanceId ?? this.supervisor.currentServer?.id,
          status: 'RUNNING',
          delivery: 'ACKNOWLEDGED',
          lastEventAt: completedAt
        },
        `codex-runtime-terminal-ack:${turn.id}`
      );
    }
    const artifactBody = await this.runtimeStore.readArtifact(run.outputArtifactId);
    const hasOutput = Boolean(finalMessage.trim() || artifactBody.trim());
    const status =
      forcedFailureReason
        ? 'FAILED'
        : turn.status === 'completed' && hasOutput
          ? 'COMPLETED'
          : turn.status === 'interrupted'
            ? 'INTERRUPTED'
            : 'FAILED';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(run.status)) break;
      try {
        run = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            providerTurnId: turn.id,
            status,
            delivery: 'TERMINAL',
            ...(run.interruptDelivery ? { interruptDelivery: 'TERMINAL' as const } : {}),
            recoveryState: 'NONE',
            terminalReason:
              forcedFailureReason ??
              turn.error?.message ??
              (turn.status === 'completed' && !hasOutput
                ? AGENT_ENDED_REASON
                : undefined),
            providerTerminalSource: turnCompletedSource(
              run.providerTerminalSource
            ),
            lastEventAt: completedAt,
            endedAt: completedAt
          },
          `codex-runtime-terminal-run:${turn.id}`
        );
        break;
      } catch (error) {
        const latest = await this.runtimeStore.getRun(run.id);
        if (
          !latest ||
          latest.providerTurnId !== turn.id ||
          latest.recordRevision === run.recordRevision ||
          attempt === 2
        ) {
          throw error;
        }
        run = latest;
      }
    }
    this.emitRuntimeTurnEvent({
      type: 'TERMINAL',
      runId: run.id,
      providerTurnId: turn.id,
      status: forcedFailureReason ? 'failed' : turn.status,
      ...(forcedFailureReason || turn.error?.message
        ? { error: forcedFailureReason ?? turn.error!.message }
        : {}),
      completedAt
    });
    this.pendingRunByProviderTurn.delete(turn.id);
    this.clearPendingRunForThread(threadId, run.id);
    void session;
  }

  private clearPendingRunForThread(threadId: string, runId: string): void {
    if (this.pendingRunByProviderThread.get(threadId) === runId) {
      this.pendingRunByProviderThread.delete(threadId);
    }
  }

  private async findRuntimeRun(
    turnId: string,
    threadId?: string
  ): Promise<AgentRuntimeRunRecord | undefined> {
    const target = await this.resolveProviderTurnTarget(turnId, threadId);
    return target?.kind === 'RUNTIME' ? target.run : undefined;
  }

  private async findRuntimeSessionByProviderId(
    providerSessionId: string
  ): Promise<AgentRuntimeSessionRecord | undefined> {
    const session = await this.runtimeStore.getSessionByProviderId(providerSessionId);
    if (!session) return undefined;
    return (await this.isSharedReadOnlyRuntimeSession(session))
      ? session
      : undefined;
  }

  private async isSharedReadOnlyRuntimeSession(
    session: AgentRuntimeSessionRecord
  ): Promise<boolean> {
    const runs = await this.runtimeStore.listRunsByOwner(session.owner);
    return runs.some(
      (run) =>
        run.sessionId === session.id && isSharedReadOnlyRuntimePurpose(run.purpose)
    );
  }

  private emitRuntimeTurnEvent(event: AgentRuntimeTurnEvent): void {
    for (const listener of this.runtimeTurnListeners) listener(event);
  }

  private async handleItem(
    threadId: string,
    turnId: string,
    item: ThreadItem,
    status: AgentItemStatus,
    raw: AgentProtocolMessageReference,
    startedAtMs?: number,
    completedAtMs?: number
  ): Promise<void> {
    const target = await this.resolveProviderTurnTarget(turnId, threadId);
    if (!target) return;
    if (target.kind === 'RUNTIME') {
      await this.handleRuntimeItem(target, turnId, item, status);
      return;
    }
    const { session } = target;
    let { run } = target;
    if (run.serverInstanceId !== raw.serverInstanceId) {
      // Recovery can resume the provider before its durable run ownership is
      // rebound to the replacement server. Let turn/started drive recovery,
      // but do not attach current-generation item evidence to the prior
      // server occurrence.
      await this.waitForRunReconciliation(run.id);
      const rebound = await this.taskRuntime.getRun(run.id);
      if (!rebound || rebound.serverInstanceId !== raw.serverInstanceId) return;
      run = rebound;
    }
    if (isTerminalRunStatus(run.status)) return;
    const redacted = this.redactProviderValue(item);
    const safeItem = redacted.type === 'agentMessage' ? newestTextPayload(redacted) : redacted;
    await this.persistAgentItem({
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: session.id,
      providerItemId: item.id,
      type: mapItemType(item),
      status,
      payload: safeItem,
      rawMessage: raw,
      providerStartedAt: startedAtMs ? new Date(startedAtMs).toISOString() : undefined,
      providerCompletedAt: completedAtMs
        ? new Date(completedAtMs).toISOString()
        : undefined
    });
    if (status !== 'STARTED') this.appEvents.liveOutput.end(run.id, item.id);
    if (safeItem.type === 'agentMessage' && status === 'COMPLETED') {
      await this.persistRun(run.id, {
        finalMessage: safeItem.text,
        lastEventAt: new Date().toISOString()
      });
    }
    await this.observeItemSubagents(session, run, item, raw);
    // Codex records a message that joined the turn under the id it was sent with: it read it.
    if (item.type === 'userMessage' && item.clientId && item.clientId !== run.id && run.chatId) {
      this.appEvents.emit({
        type: 'chat.message.read', taskId: run.taskId, runId: run.id,
        payload: { chatId: run.chatId, messageId: item.clientId }, at: new Date().toISOString()
      });
    }
    this.appEvents.emit({
      type: 'run.activity',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { itemType: item.type, itemId: item.id, status },
      at: new Date().toISOString()
    });
  }

  private async handleThreadStatus(
    threadId: string,
    status: ThreadStatus,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const runtimeSession = await this.runtimeStore.getSessionByProviderId(
      threadId,
      this.descriptor.id
    );
    if (!runtimeSession) return;
    if (await this.isSharedReadOnlyRuntimeSession(runtimeSession)) {
      const mapped = mapThreadStatus(status);
      if (runtimeSession.status !== mapped) {
        await this.runtimeStore.updateSession(
          runtimeSession.id,
          runtimeSession.recordRevision,
          { status: mapped },
          codexRuntimeOperationId('thread/status', threadId, raw)
        );
      }
      return;
    }
    const session = await this.taskRuntime.getAgentSession(runtimeSession.id);
    if (!session) return;
    if (status.type === 'notLoaded') this.forgetLoadedThread(session.id);
    await this.persistAgentSession(session.id, { status: mapThreadStatus(status) });
    const run = await this.taskRuntime.getActiveRunForSession(session.id);
    if (run && status.type === 'active' && status.activeFlags.length === 0) {
      await this.recordRunActivity(run, 'thread/status/changed', {
        status: status.type,
        activeFlags: status.activeFlags,
        resumeConfirmed: true
      });
    }
  }

  private async handleThreadClosed(threadId: string): Promise<void> {
    const runtimeSession = await this.runtimeStore.getSessionByProviderId(
      threadId,
      this.descriptor.id
    );
    if (!runtimeSession) return;
    if (await this.isSharedReadOnlyRuntimeSession(runtimeSession)) {
      if (runtimeSession.status !== 'NOT_LOADED') {
        await this.runtimeStore.updateSession(
          runtimeSession.id,
          runtimeSession.recordRevision,
          { status: 'NOT_LOADED' },
          `codex-runtime-thread-closed:${threadId}`
        );
      }
      return;
    }
    this.forgetLoadedThread(runtimeSession.id);
    await this.persistAgentSession(runtimeSession.id, { status: 'NOT_LOADED' });
  }

  /** A thread Codex closed or unloaded is resumed before its next turn, whatever its stored status says. */
  private forgetLoadedThread(sessionId: string): void {
    const profile = this.activePermissionProfiles.get(sessionId);
    if (profile?.loadedOn) this.activePermissionProfiles.set(sessionId, { ...profile, loadedOn: undefined });
  }

  private async handlePlanRevision(
    turnId: string,
    explanation: string | undefined,
    plan: TurnPlanStep[],
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, turnId);
    if (!run) {
      return;
    }
    const safePlan = this.redactProviderValue(plan);
    await this.persistPlanRevision({
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      runtimeId: this.descriptor.id,
      explanation: explanation
        ? redactCredentialText(explanation, this.sensitiveValues)
        : undefined,
      steps: mapPlanSteps(safePlan),
      rawMessage: raw
    });
    this.emitRunActivity(run, {
      eventType: 'turn/plan/updated',
      stepCount: safePlan.length
    });
  }

  private async handleUsageUpdate(
    threadId: string,
    turnId: string,
    usage: ThreadTokenUsage,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const session = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, threadId);
    if (!session) {
      return;
    }
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, turnId);
    const stored = await this.persistUsageSnapshot({
      taskId: session.taskId,
      iterationId: session.iterationId,
      sessionId: session.id,
      runId: run?.id,
      runtimeId: session.runtimeId,
      total: mapTokenUsage(usage.total),
      last: mapTokenUsage(usage.last),
      modelContextWindow: usage.modelContextWindow ?? undefined,
      rawMessage: raw
    });
    if (run) {
      this.emitRunActivity(run, {
        eventType: 'thread/tokenUsage/updated',
        totalTokens: stored.total.totalTokens
      });
    }
  }

  private async handleSettingsUpdated(
    threadId: string,
    settings: ThreadSettings,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const observed = settingsFromThreadSettings(settings);
    const runtimeSession = await this.findRuntimeSessionByProviderId(threadId);
    if (runtimeSession) {
      try {
        assertCodexReadOnlyModel(
          runtimeSession.executionContext.modelSettings,
          observed
        );
      } catch (error) {
        await this.failReadOnlyRuntimeTurn(
          runtimeSession,
          error instanceof Error ? error.message : String(error),
          raw,
          'CODEX_MODEL_SELECTION'
        );
        return;
      }
      try {
        assertCodexActivePermissionProfileId(
          codexReadOnlyScopeProfileId(
            runtimeSession.id,
            runtimeSession.executionContext.permissionProfileHash
          ),
          settings.activePermissionProfile
        );
        if (
          path.relative(runtimeSession.executionContext.primaryCwd, settings.cwd) !== '' ||
          observed.sandbox !== 'READ_ONLY' ||
          observed.networkAccess !== false ||
          observed.approvalPolicy?.toLowerCase() !== 'never' ||
          observed.approvalsReviewer !== 'user'
        ) {
          throw new Error('Codex changed the settings for a read-only turn.');
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.latchSecurityBoundary(reason);
        await this.failReadOnlyRuntimeTurn(
          runtimeSession,
          reason,
          raw,
          'CODEX_PERMISSION_PROFILE'
        );
        return;
      }
      await this.runtimeStore.updateSession(
        runtimeSession.id,
        runtimeSession.recordRevision,
        { observedSettings: this.sanitizeProviderSettings(observed) },
        `codex-runtime-settings:${raw.serverInstanceId}:${raw.sequence}`
      );
      return;
    }
    const session = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, threadId);
    if (session) {
      try {
        const activeProfile = this.activePermissionProfiles.get(session.id);
        const expectedProfileId =
          activeProfile?.providerSessionId === threadId
            ? activeProfile.profileId
            : codexPermissionProfileId(
                session.id,
                session.requestedSettings.sandbox
              );
        assertCodexActivePermissionProfileId(
          expectedProfileId,
          settings.activePermissionProfile
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.latchSecurityBoundary(reason);
        await this.supervisor.terminateAndFence(reason);
        await this.persistSettingsObservation(session, observed, raw).catch(
          () => undefined
        );
        await this.terminalizeRunsForSecurityBoundary(
          reason,
          'CODEX_PERMISSION_PROFILE'
        );
        return;
      }
    }
    if (this.enforceBrowserDevBoundary) {
      try {
        assertBrowserDevSettingsSafe(observed, 'Live session observed settings');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // No lookup or durable write may precede this latch. Unknown/stale
        // thread IDs are process-wide failures too because the notification
        // proves this App Server can leave the requested security profile.
        this.latchSecurityBoundary(reason);
        await this.supervisor.terminateAndFence(reason);

        let persistenceError: unknown;
        if (session) {
          try {
            await this.persistSettingsObservation(
              session,
              observed,
              raw
            );
          } catch (caught) {
            persistenceError = caught;
          }
        }
        await this.terminalizeRunsForSecurityBoundary(
          reason,
          'BROWSER_DEV_LIVE_SETTINGS'
        );
        if (persistenceError) throw persistenceError;
        return;
      }
    }
    if (!session) {
      return;
    }
    await this.persistSettingsObservation(session, observed, raw);
  }

  private async persistSettingsObservation(
    session: AgentSessionRecord,
    observed: AgentExecutionSettings,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const safeObserved = this.sanitizeProviderSettings(observed);
    await this.persistAgentSession(session.id, {
      observedSettings: safeObserved
    });
    await this.recordSettingsObservation(
      session,
      'THREAD_SETTINGS_NOTIFICATION',
      safeObserved,
      undefined,
      raw
    );
  }

  private latchSecurityBoundary(reason: string): void {
    if (this.securityBoundaryViolation) return;
    this.securityBoundaryViolation = reason;
    this.preflightState = {
      ...this.preflightState,
      readiness: createRuntimeReadiness('FAILED', reason, {
        checks: {
          ...this.preflightState.readiness.checks,
          initialization: 'FAILED'
        },
        diagnostics: [errorDiagnostic('SECURITY_BOUNDARY_FAILED', 'SECURITY', reason)]
      })
    };
    this.emitProviderUpdate();
  }

  private async terminalizeRunsForSecurityBoundary(
    reason: string,
    boundary: 'BROWSER_DEV_LIVE_SETTINGS' | 'CODEX_PERMISSION_PROFILE'
  ): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    // The fenced App Server is this connection's; another connection's runs are not its.
    const affectedRuns: RunRecord[] = [];
    for (const run of snapshot.runs) {
      if (
        run.runtimeId === this.descriptor.id &&
        ACTIVE_RUN_STATES.includes(run.status) &&
        (await this.ownsSession(run.sessionId))
      ) {
        affectedRuns.push(run);
      }
    }
    for (const run of affectedRuns) {
      await this.serializeRunSettlement(run.id, async () => {
        const current = await this.taskRuntime.getRun(run.id);
        if (!current || !ACTIVE_RUN_STATES.includes(current.status)) return;
        await this.keepUnfinishedWords(current.id);
        await this.flushBufferedOutput(current.id, true);
        const finalArtifact = await this.persistFinalArtifact(
          current.taskId,
          current.id,
          `# Agent turn blocked by provider security boundary\n\n${reason}\n`
        );
        const published = await this.persistEventIfRunStatus(
          createDomainEvent({
            type: 'AGENT_RUN_FAILED',
            taskId: current.taskId,
            iterationId: current.iterationId,
            runId: current.id,
            worktreeId: current.worktreeId,
            agentSessionId: current.sessionId,
            serverInstanceId: current.serverInstanceId,
            source: 'provider',
            payload: {
              error: reason,
              terminalReason: reason,
              finalArtifactId: finalArtifact.id,
              securityBoundary: boundary
            }
          }),
          ACTIVE_RUN_STATES
        );
        if (!published) return;
        await this.persistAgentSession(current.sessionId, { status: 'NOT_LOADED' });
        this.appEvents.emit({
          type: 'run.terminal',
          taskId: current.taskId,
          iterationId: current.iterationId,
          runId: current.id,
          worktreeId: current.worktreeId,
          payload: { status: 'failed', error: reason, finalArtifactId: finalArtifact.id },
          at: new Date().toISOString()
        });
      });
    }
    for (const interaction of snapshot.interactionRequests.filter(
      (request) =>
        affectedRuns.some((run) => run.id === request.runId) &&
        (request.status === 'PENDING' || request.status === 'RESPONDING')
    )) {
      const stale = await this.persistInteractionTransition(
        interaction.id,
        interaction.status,
        {
          status: 'STALE',
          resolution: { reason },
          resolvedAt: new Date().toISOString()
        }
      );
      this.emitInteractionUpdate(stale);
    }
  }

  private async handleThreadWarning(
    threadId: string | null,
    message: string,
    raw: AgentProtocolMessageReference,
    eventType: 'warning' | 'guardianWarning' = 'warning'
  ): Promise<void> {
    if (!threadId) {
      return;
    }
    const session = await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, threadId);
    const run = session
      ? await this.taskRuntime.getActiveRunForSession(session.id)
      : undefined;
    if (run) {
      await this.recordRunActivity(run, eventType, {
        message,
        provenance: raw
      });
    }
  }

  private async handleModelReroute(
    threadId: string,
    turnId: string,
    fromModel: string,
    model: string,
    reason: unknown,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const target = await this.resolveProviderTurnTarget(turnId, threadId);
    if (!target) return;
    if (target.kind === 'RUNTIME') {
      if (target.session.executionContext.modelSettings.model === model) return;
      await this.failReadOnlyRuntimeTurn(
        target.session,
        'Codex changed the selected model for a read-only turn.',
        raw,
        'CODEX_MODEL_SELECTION',
        turnId,
        target.run
      );
      return;
    }
    const run = target.run;
    const observedSettings = this.sanitizeProviderSettings({
      ...run.observedSettings,
      model
    });
    await this.persistRun(run.id, {
      observedSettings,
      lastEventAt: new Date().toISOString()
    });
    const session = await this.requireSession(run.sessionId);
    await this.recordSettingsObservation(
      session,
      'MODEL_REROUTED_NOTIFICATION',
      { model },
      run.id,
      raw,
      redactCredentialText(
        `${fromModel} → ${model}: ${String(reason)}`,
        this.sensitiveValues
      )
    );
    await this.recordRunActivity(run, 'model/rerouted', {
      fromModel,
      model,
      reason: this.redactProviderValue(reason),
      provenance: raw
    });
  }

  private async failReadOnlyRuntimeTurn(
    session: AgentRuntimeSessionRecord,
    reason: string,
    raw: AgentProtocolMessageReference,
    source: 'CODEX_MODEL_SELECTION' | 'CODEX_PERMISSION_PROFILE',
    providerTurnId?: string,
    resolvedRun?: AgentRuntimeRunRecord
  ): Promise<void> {
    const run =
      resolvedRun ??
      (await this.runtimeStore.listRunsByOwner(session.owner)).find(
        (candidate) =>
          candidate.sessionId === session.id &&
          !isTerminalRunStatus(candidate.status)
      );
    if (source === 'CODEX_PERMISSION_PROFILE') {
      await this.supervisor.terminateAndFence(reason);
    }
    if (
      !run ||
      run.sessionId !== session.id ||
      agentOwnerScopeKey(run.owner) !== agentOwnerScopeKey(session.owner) ||
      isTerminalRunStatus(run.status)
    ) {
      return;
    }
    if (source === 'CODEX_MODEL_SELECTION') {
      if (
        run.status === 'RECOVERY_REQUIRED'
      ) {
        return;
      }
      if (run.status === 'INTERRUPTING') {
        let current: AgentRuntimeRunRecord = run;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (
            current.status !== 'INTERRUPTING' ||
            current.providerTerminalSource === source
          ) {
            return;
          }
          try {
            await this.runtimeStore.updateRun(
              current.id,
              current.recordRevision,
              {
                terminalReason: reason,
                providerTerminalSource: source,
                lastEventAt: new Date().toISOString()
              },
              `codex-runtime-existing-stop:${source}:${run.id}:${raw.serverInstanceId}:${raw.sequence}`
            );
            return;
          } catch (error) {
            const latest = await this.runtimeStore.getRun(current.id);
            if (
              !latest ||
              latest.recordRevision === current.recordRevision ||
              attempt === 2
            ) {
              throw error;
            }
            current = latest;
          }
        }
        return;
      }
      const turnId = run.providerTurnId ?? providerTurnId;
      if (turnId) {
        await this.requestReadOnlyRuntimeStop({
          session,
          run,
          providerTurnId: turnId,
          reason,
          source,
          raw
        });
        return;
      }
      await this.stopAfterReadOnlyRuntimeViolation(
        run,
        reason,
        'AMBIGUOUS',
        raw,
        source
      );
      return;
    }
    const completedAt = new Date().toISOString();
    const failed = await this.runtimeStore.updateRun(
      run.id,
      run.recordRevision,
      {
        status: 'FAILED',
        delivery: run.providerTurnId ? 'TERMINAL' : 'AMBIGUOUS',
        recoveryState: run.providerTurnId ? 'NONE' : 'REQUIRES_USER_ACTION',
        terminalReason: reason,
        providerTerminalSource: source,
        lastEventAt: completedAt,
        ...(run.providerTurnId ? { endedAt: completedAt } : {})
      },
      `codex-runtime-boundary:${source}:${raw.serverInstanceId}:${raw.sequence}`
    );
    if (failed.providerTurnId) {
      this.emitRuntimeTurnEvent({
        type: 'TERMINAL',
        runId: failed.id,
        providerTurnId: failed.providerTurnId,
        status: 'failed',
        error: reason,
        completedAt
      });
    }
  }

  private async appendTurnOutput(
    turnId: string,
    source: CodexOutputSource,
    text: string
  ): Promise<void> {
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, turnId);
    if (!run || isTerminalRunStatus(run.status)) {
      return;
    }
    if (!text) return;
    const buffer = this.streamBuffers.get(run.id) ?? {
      run,
      groups: [],
      byteCount: 0,
      failureCount: 0
    };
    this.streamBuffers.set(run.id, buffer);
    this.bufferTurnOutput(buffer, source, text);
    if (buffer.byteCount >= STREAM_OUTPUT_FLUSH_BYTES) {
      await this.flushBufferedOutput(run.id);
    } else {
      this.scheduleBufferedOutputFlush(run.id, buffer);
    }
  }

  private scheduleBufferedOutputFlush(
    runId: string,
    buffer: CodexRunOutputBuffer
  ): void {
    if (buffer.timer || buffer.byteCount === 0 || this.shuttingDown) return;
    const delay = buffer.failureCount
      ? STREAM_OUTPUT_RETRY_MS * 2 ** buffer.failureCount
      : STREAM_OUTPUT_FLUSH_MS;
    const timer = setTimeout(() => {
      if (buffer.timer === timer) buffer.timer = undefined;
      this.enqueueInbound(() => this.flushBufferedOutput(runId));
    }, delay);
    timer.unref();
    buffer.timer = timer;
  }

  private async flushBufferedOutput(
    runId: string,
    releaseCredentialCarry = false
  ): Promise<void> {
    const buffer = this.streamBuffers.get(runId);
    if (!buffer) return;
    if (releaseCredentialCarry) {
      this.redactOutputCredentialCarry(buffer);
    }
    this.appEvents.liveOutput.flush(runId);
    if (buffer.flushing) {
      await buffer.flushing;
      if (
        buffer.byteCount > 0 ||
        (releaseCredentialCarry && buffer.credentialCarry)
      ) {
        await this.flushBufferedOutput(runId, releaseCredentialCarry);
      }
      return;
    }
    const flushing = this.flushBufferedOutputBatch(runId, buffer);
    buffer.flushing = flushing;
    try {
      await flushing;
    } finally {
      if (buffer.flushing === flushing) {
        buffer.flushing = undefined;
      }
    }
  }

  private async flushBufferedOutputBatch(
    runId: string,
    buffer: CodexRunOutputBuffer
  ): Promise<void> {
    if (buffer.timer) clearTimeout(buffer.timer);
    buffer.timer = undefined;
    if (buffer.byteCount === 0) {
      return;
    }
    // Detach before the first await. Provider deltas that arrive while this
    // batch is persisted remain in the live buffer and are flushed next.
    const groups = buffer.groups;
    const byteCount = buffer.byteCount;
    buffer.groups = [];
    buffer.byteCount = 0;
    const run = await this.taskRuntime.getRun(runId);
    if (!run) {
      if (this.streamBuffers.get(runId) === buffer) {
        this.streamBuffers.delete(runId);
      }
      return;
    }
    const safeGroups = groups.map(({ method, chunks }) => ({
      method,
      text: redactCredentialText(chunks.join(''), this.sensitiveValues)
    }));
    const artifactText = safeGroups
      .map(({ method, text }, index) =>
        safeGroups[index - 1]?.method === method
          ? text
          : `\n[${redactCredentialText(method, this.sensitiveValues)}]\n${text}`
      )
      .join('');
    try {
      await this.persistArtifactChunk(run.outputArtifactId, artifactText);
    } catch (error) {
      const nextFailureCount = buffer.failureCount + 1;
      const restoredByteCount = buffer.byteCount + byteCount;
      if (
        error instanceof AgentRuntimeArtifactMutationAmbiguousError ||
        nextFailureCount >= STREAM_OUTPUT_MAX_FAILURES ||
        restoredByteCount > STREAM_OUTPUT_MAX_BUFFER_BYTES
      ) {
        this.discardAllBufferedOutput();
        this.fenceOutputPersistenceFailure(run, error);
        throw error;
      }
      // The detached batch is older than anything appended while persistence
      // was in flight, so restore it at the front without losing either side.
      const newerGroups = buffer.groups;
      const lastOlderGroup = groups.at(-1);
      const firstNewerGroup = newerGroups[0];
      if (lastOlderGroup && firstNewerGroup && sameOutputSource(firstNewerGroup, lastOlderGroup)) {
        lastOlderGroup.chunks.push(...firstNewerGroup.chunks);
        buffer.groups = [...groups, ...newerGroups.slice(1)];
      } else {
        buffer.groups = [...groups, ...newerGroups];
      }
      buffer.byteCount += byteCount;
      buffer.failureCount = nextFailureCount;
      this.streamBuffers.set(runId, buffer);
      this.scheduleBufferedOutputFlush(runId, buffer);
      throw error;
    }
    buffer.failureCount = 0;
    if (buffer.byteCount === 0 && !buffer.credentialCarry) {
      if (this.streamBuffers.get(runId) === buffer) {
        this.streamBuffers.delete(runId);
      }
    } else {
      this.scheduleBufferedOutputFlush(runId, buffer);
    }
  }

  private async flushAllBufferedOutput(): Promise<void> {
    for (const runId of [...this.streamBuffers.keys()]) {
      await this.flushBufferedOutput(runId, true);
    }
  }

  private bufferTurnOutput(
    buffer: CodexRunOutputBuffer,
    source: CodexOutputSource,
    text: string
  ): void {
    if (buffer.credentialCarry && !sameOutputSource(buffer.credentialCarry, source)) {
      this.redactOutputCredentialCarry(buffer);
    }
    const combined = redactCredentialText(`${buffer.credentialCarry?.text ?? ''}${text}`, this.sensitiveValues);
    const carryLength = credentialPrefixCarryLength(
      combined,
      this.sensitiveValues
    );
    const ready = combined.slice(0, combined.length - carryLength);
    if (ready) {
      this.appendBufferedOutputGroup(buffer, source, ready);
    }
    buffer.credentialCarry = carryLength > 0
      ? { ...source, text: combined.slice(-carryLength) }
      : undefined;
  }

  private appendBufferedOutputGroup(
    buffer: CodexRunOutputBuffer,
    source: CodexOutputSource,
    text: string
  ): void {
    if (!text) return;
    // Shown as it passes redaction; the output artifact keeps it in batches.
    this.appEvents.liveOutput.add(buffer.run, {
      kind: 'OTHER', ...(source.itemId ? { itemId: source.itemId } : {}), text
    });
    const previous = buffer.groups.at(-1);
    if (previous && sameOutputSource(previous, source)) previous.chunks.push(text);
    else buffer.groups.push({ method: source.method, itemId: source.itemId, chunks: [text] });
    buffer.byteCount += Buffer.byteLength(text);
  }

  private redactOutputCredentialCarry(buffer: CodexRunOutputBuffer): void {
    if (!buffer.credentialCarry) return;
    this.appendBufferedOutputGroup(
      buffer,
      buffer.credentialCarry,
      REDACTED_CREDENTIAL
    );
    buffer.credentialCarry = undefined;
  }

  private discardAllBufferedOutput(): void {
    for (const buffer of this.streamBuffers.values()) {
      if (buffer.timer) clearTimeout(buffer.timer);
      buffer.timer = undefined;
    }
    this.streamBuffers.clear();
  }

  private fenceOutputPersistenceFailure(
    run: RunRecord,
    error: unknown
  ): void {
    if (!this.outputPersistenceFence) {
      const reason =
        error instanceof AgentRuntimeArtifactMutationAmbiguousError
          ? `Codex output persistence for run ${run.id} became ambiguous and cannot be retried safely.`
          : `Codex output persistence for run ${run.id} failed repeatedly.`;
      const serverInstanceId =
        run.serverInstanceId ?? this.supervisor.currentServer?.id;
      this.outputPersistenceFence = serverInstanceId
        ? this.fenceInboundMaterializationRecoveryFailure(
            error,
            new Error(reason),
            serverInstanceId
          )
        : Promise.resolve(this.latchInboundMaterializationRecoveryFailure(reason));
    }
  }

  private async recordTurnActivity(
    turnId: string,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, turnId);
    if (run && !isTerminalRunStatus(run.status)) {
      await this.recordRunActivity(run, eventType, payload);
    }
  }

  private async recordRunActivity(
    run: RunRecord,
    eventType: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    await this.persistRuntimeEvent(
      createDomainEvent({
        type: 'AGENT_ACTIVITY_RECEIVED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'provider',
        payload: { eventType, ...this.redactProviderValue(payload) }
      })
    );
  }

  private async recordInterruptAmbiguity(
    providerTurnId: string,
    reason: string
  ): Promise<void> {
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, providerTurnId);
    if (!run) {
      return;
    }
    if (
      ['COMPLETED', 'FAILED', 'INTERRUPTED', 'RECOVERY_REQUIRED', 'LOST'].includes(
        run.status
      )
    ) {
      return;
    }
    await this.recordRunActivity(run, 'turn/interrupt/ambiguous', {
      providerTurnId,
      reason
    });
  }

  private async recordLocalInterruption(
    run: RunRecord,
    terminalReason: string
  ): Promise<void> {
    await this.serializeRunSettlement(run.id, async () => {
      await this.recordLocalInterruptionOwned(run, terminalReason);
    });
  }

  private async recordLocalInterruptionOwned(
    run: RunRecord,
    terminalReason: string
  ): Promise<void> {
    const current = (await this.taskRuntime.getRun(run.id)) ?? run;
    if (!ACTIVE_RUN_STATES.includes(current.status)) {
      return;
    }
    await this.keepUnfinishedWords(current.id);
    await this.flushBufferedOutput(current.id, true);
    const finalArtifact = await this.persistFinalArtifact(
      current.taskId,
      current.id,
      `# Agent turn interrupted\n\n${terminalReason}\n`
    );
    const published = await this.persistEventIfRunStatus(
      createDomainEvent({
        type: 'AGENT_RUN_INTERRUPTED',
        taskId: current.taskId,
        iterationId: current.iterationId,
        runId: current.id,
        worktreeId: current.worktreeId,
        agentSessionId: current.sessionId,
        serverInstanceId: current.serverInstanceId,
        source: 'provider',
        payload: {
          terminalStatus: 'interrupted',
          terminalReason,
          finalArtifactId: finalArtifact.id
        }
      }),
      ACTIVE_RUN_STATES
    );
    if (!published) return;
    this.appEvents.emit({
      type: 'run.terminal',
      taskId: current.taskId,
      iterationId: current.iterationId,
      runId: current.id,
      worktreeId: current.worktreeId,
      payload: { status: 'interrupted', finalArtifactId: finalArtifact.id },
      at: new Date().toISOString()
    });
  }

  private async finalizeTurn(
    run: RunRecord,
    turn: Turn,
    source:
      | 'TURN_COMPLETED_NOTIFICATION'
      | 'RECOVERY_RESUME_RESPONSE',
    rawMessage?: AgentProtocolMessageReference
  ): Promise<void> {
    await this.serializeRunSettlement(run.id, async () => {
      await this.finalizeTurnOwned(run, turn, source, rawMessage);
    });
  }

  private async finalizeRecoveredTurn(
    run: RunRecord,
    turn: Turn
  ): Promise<RunRecord | undefined> {
    return this.serializeRunSettlement(run.id, async () => {
      await this.finalizeTurnOwned(run, turn, 'RECOVERY_RESUME_RESPONSE');
      const current = await this.taskRuntime.getRun(run.id);
      const expectedStatus = mapTurnStatus(turn.status);
      if (!current || current.status !== expectedStatus) {
        return current;
      }
      return this.recordReconciliationOwned(
        current,
        expectedStatus,
        'RECOVERED',
        true
      );
    });
  }

  private async finalizeTurnOwned(
    run: RunRecord,
    turn: Turn,
    source:
      | 'TURN_COMPLETED_NOTIFICATION'
      | 'RECOVERY_RESUME_RESPONSE',
    rawMessage?: AgentProtocolMessageReference
  ): Promise<void> {
    const current = await this.taskRuntime.getRun(run.id);
    if (!current || !ACTIVE_RUN_STATES.includes(current.status)) {
      return;
    }
    await this.keepUnfinishedWords(current.id);
    await this.flushBufferedOutput(current.id, true);
    const items = await this.taskRuntime.getAgentItemsForRun(run.id);
    const finalMessage =
      current.finalMessage ??
      [...items]
        .reverse()
        .map((item) => item.payload)
        .find(
          (item): item is Extract<ThreadItem, { type: 'agentMessage' }> =>
            typeof item === 'object' &&
            item !== null &&
            'type' in item &&
            item.type === 'agentMessage'
        )?.text;
    const safeFinalMessage = finalMessage
      ? redactCredentialText(finalMessage, this.sensitiveValues)
      : undefined;
    const safeTurn = this.redactProviderValue(turn);
    const finalArtifact = await this.persistFinalArtifact(
      run.taskId,
      run.id,
      formatFinalArtifact(run, safeTurn, safeFinalMessage)
    );
    await this.persistRun(run.id, {
      providerTerminalSource: source,
      providerTerminalRawMessage: rawMessage
    });
    const type =
      turn.status === 'completed'
        ? 'AGENT_RUN_COMPLETED'
        : turn.status === 'interrupted'
          ? 'AGENT_RUN_INTERRUPTED'
          : 'AGENT_RUN_FAILED';
    // A turn Codex refused for its connection's sign-in or key, after it started.
    const connectionRefusal =
      type === 'AGENT_RUN_FAILED'
        ? codexTurnConnectionRefusal(turn.error, this.connectionLaunch?.kind)
        : undefined;
    const limitEnd = turn.error?.codexErrorInfo === 'usageLimitExceeded' ? codexLimitEnd(codexUsageWindows(this.rateLimits)) : undefined;
    const reason = safeTurn.error?.message && limitEnd ? withLimitEnd(safeTurn.error.message, limitEnd) : safeTurn.error?.message;
    const published = await this.persistEventIfRunStatus(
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
          terminalStatus: safeTurn.status,
          error: reason,
          finalArtifactId: finalArtifact.id,
          terminalReason: reason,
          ...(connectionRefusal ? { connectionRefusal } : {})
        }
      }),
      ACTIVE_RUN_STATES
    );
    if (!published) return;
    this.appEvents.emit({
      type: 'run.terminal',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: {
        status: safeTurn.status,
        finalArtifactId: finalArtifact.id,
        ...(connectionRefusal ? { connectionRefusal } : {})
      },
      at: new Date().toISOString()
    });
  }

  private async handleTaskRuntimeLoss(
    serverInstanceId: string,
    options: {
      reason?: string;
      restarting?: boolean;
      confirmedStopped?: boolean;
    } = {}
  ): Promise<void> {
    const reason = options.reason ?? AGENT_CLOSED_REASON;
    for (const [sessionId, attestation] of this.unmaterializedThreadAttestations) {
      if (attestation.serverInstanceId === serverInstanceId) {
        this.unmaterializedThreadAttestations.delete(sessionId);
      }
    }
    if (options.restarting !== false) {
      this.preflightState = {
        ...this.preflightState,
        readiness: createRuntimeReadiness(
          'INITIALIZING',
          'Codex stopped unexpectedly and is starting again.',
          {
            checks: {
              discovery: 'FOUND',
              compatibility: 'COMPATIBLE',
              initialization: 'NEGOTIATING',
              authentication: this.preflightState.readiness.checks.authentication,
              modelCatalog: this.preflightState.readiness.checks.modelCatalog
            },
            diagnostics: [
              errorDiagnostic(
                'RUNTIME_EXITED',
                'HEALTH',
                'Codex stopped unexpectedly.'
              )
            ]
          }
        )
      };
      this.emitProviderUpdate();
    }
    const snapshot = await this.taskRuntime.snapshot();
    const affected = snapshot.runs.filter(
      (run) =>
        run.serverInstanceId === serverInstanceId && ACTIVE_RUN_STATES.includes(run.status)
    );
    for (const run of affected) {
      await this.keepUnfinishedWords(run.id);
      await this.flushBufferedOutput(run.id, true);
      if (run.status === 'INTERRUPTING' && options.confirmedStopped === true) {
        await this.recordLocalInterruption(
          run,
          options.reason
            ? `${reason} The runtime stopped while processing an interruption.`
            : 'Codex App Server exited while processing an interruption.'
        );
      } else {
        await this.recordRuntimeLoss(run, reason, serverInstanceId);
      }
      await this.persistAgentSession(run.sessionId, { status: 'NOT_LOADED' });
    }
    for (const interaction of snapshot.interactionRequests.filter(
      (request) =>
        request.serverInstanceId === serverInstanceId &&
        ['PENDING', 'RESPONDING'].includes(request.status)
    )) {
      const aborted = await this.persistInteractionTransition(
        interaction.id,
        interaction.status,
        {
          status: 'ABORTED_SERVER_LOST',
          resolution: { reason: 'Codex App Server exited.' },
          resolvedAt: new Date().toISOString()
        }
      );
      this.emitInteractionUpdate(aborted);
    }
  }

  private async recoverPersistedRuntimeLosses(): Promise<void> {
    const snapshot = await this.runtimeStore.snapshot();
    // The runtime's own adapter settles every prior App Server of every connection; a lane's
    // live App Server is not a prior one.
    const live = new Set(
      [...this.connectionLanes.values()].flatMap((lane) => {
        const server = lane.supervisor.currentServer;
        return server && !['EXITED', 'FAILED', 'LOST'].includes(server.status) ? [server.id] : [];
      })
    );
    const orphaned = agentServersRequiringLossRecovery(
      {
        agentServers: snapshot.servers,
        runs: snapshot.runs,
        interactionRequests: snapshot.interactions
      },
      this.descriptor.id
    ).filter((server) => !live.has(server.id));
    for (const server of orphaned) {
      if (!['EXITED', 'FAILED', 'LOST'].includes(server.status)) {
        await this.providerRuntime.updateAgentServer(server.id, {
          status: 'LOST',
          disconnectedAt: new Date().toISOString(),
          exitedAt: new Date().toISOString(),
          exitReason: 'Task Monki restarted without the prior App Server process.'
        });
      }
      await this.handleCanonicalServerLoss(server.id, { reason: APP_CLOSED_REASON });
    }
  }

  private armInterruptDeadline(providerTurnId: string): void {
    const existing = this.interruptTimers.get(providerTurnId);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.interruptTimers.delete(providerTurnId);
      void this.taskRuntime
        .getRunByProviderTurnId(this.descriptor.id, providerTurnId)
        .then(async (run) => {
          if (
            run &&
            ['INTERRUPTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(
              run.status
            )
          ) {
            const reason =
              `Turn ${providerTurnId} did not emit a terminal event after interruption.`;
            let terminationFailure: unknown;
            try {
              await this.supervisor.terminateUnresponsive(reason);
            } catch (error) {
              terminationFailure = error;
            }
            // Process exit enqueues runtime-loss handling synchronously. Queue
            // the deadline settlement behind it so exactly one owner can make
            // the run terminal after re-reading durable state.
            this.enqueueInbound(() =>
              this.settleInterruptDeadline(run.id, reason, terminationFailure)
            );
          }
        })
        .catch((error: unknown) => this.handleInboundMaterializationFailure(error));
    }, this.interruptCompletionTimeoutMs);
    timer.unref();
    this.interruptTimers.set(providerTurnId, timer);
  }

  private armRuntimeInterruptDeadline(
    runId: string,
    providerTurnId: string
  ): void {
    const existing = this.interruptTimers.get(providerTurnId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.interruptTimers.delete(providerTurnId);
      const reason =
        'Codex acknowledged the interruption but did not confirm a terminal turn before the interruption deadline.';
      this.enqueueInbound(async () => {
        const run = await this.runtimeStore.getRun(runId);
        if (
          !run ||
          run.providerTurnId !== providerTurnId ||
          run.status !== 'INTERRUPTING'
        ) {
          return;
        }
        let terminationFailure: unknown;
        try {
          await this.supervisor.terminateUnresponsive(reason);
        } catch (error) {
          terminationFailure = error;
        }
        // Process exit queues canonical server-loss handling immediately.
        // Settle behind it so only confirmed stop can become terminal.
        this.enqueueInbound(() =>
          this.settleRuntimeInterruptDeadline(
            runId,
            providerTurnId,
            terminationFailure
          )
        );
      });
    }, this.interruptCompletionTimeoutMs);
    timer.unref();
    this.interruptTimers.set(providerTurnId, timer);
  }

  /**
   * Returns once the run stops interrupting or no interrupt deadline is armed
   * for its turn. An expired deadline has stopped App Server and settled the
   * run by then.
   */
  private async waitForRuntimeInterruptDeadline(
    runId: string,
    providerTurnId: string
  ): Promise<void> {
    while (this.interruptTimers.has(providerTurnId)) {
      const run = await this.runtimeStore.getRun(runId);
      if (run?.status !== 'INTERRUPTING') return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await this.drainInbound();
  }

  private async settleRuntimeInterruptDeadline(
    runId: string,
    providerTurnId: string,
    terminationFailure?: unknown
  ): Promise<void> {
    const observedAt = new Date().toISOString();
    const deadlineReason =
      'Codex acknowledged the interruption but did not confirm a terminal turn before the interruption deadline.';
    let run = await this.runtimeStore.getRun(runId);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (
        !run ||
        run.providerTurnId !== providerTurnId ||
        run.status !== 'INTERRUPTING'
      ) {
        return;
      }
      try {
        if (terminationFailure === undefined && run.serverInstanceId) {
          await this.handleCanonicalServerLoss(run.serverInstanceId, {
            reason: deadlineReason,
            restarting: false,
            confirmedStopped: true
          });
          return;
        }
        const reason = terminationFailure
          ? `${deadlineReason} Task Monki could not confirm that Codex stopped: ${redactCredentialText(
              errorMessage(terminationFailure),
              this.sensitiveValues
            )}`
          : `${deadlineReason} Task Monki could not identify the owning App Server.`;
        const updated = await this.runtimeStore.updateRun(
          run.id,
          run.recordRevision,
          {
            status: 'RECOVERY_REQUIRED',
            interruptDelivery: 'AMBIGUOUS',
            recoveryState: 'REQUIRES_USER_ACTION',
            terminalReason: reason,
            lastEventAt: observedAt
          },
          `codex-runtime-interrupt-deadline:${run.id}`
        );
        this.emitRuntimeTurnEvent({
          type: 'RECOVERY_REQUIRED',
          runId: updated.id,
          providerTurnId,
          reason,
          observedAt
        });
        return;
      } catch (error) {
        const latest = await this.runtimeStore.getRun(run.id);
        if (
          !latest ||
          latest.providerTurnId !== providerTurnId ||
          latest.recordRevision === run.recordRevision ||
          attempt === 2
        ) {
          throw error;
        }
        run = latest;
      }
    }
  }

  private async settleInterruptDeadline(
    runId: string,
    reason: string,
    terminationFailure: unknown
  ): Promise<void> {
    const run = await this.taskRuntime.getRun(runId);
    if (
      !run ||
      !['INTERRUPTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(
        run.status
      )
    ) {
      return;
    }

    if (terminationFailure === undefined) {
      await this.recordLocalInterruption(run, `${reason} Stopped the local runtime.`);
      return;
    }

    const failureReason =
      `${reason} Local process-tree termination was not fully confirmed: ${redactCredentialText(
        errorMessage(terminationFailure),
        this.sensitiveValues
      )}`;
    if (run.serverInstanceId) {
      await this.handleCanonicalServerLoss(run.serverInstanceId, {
        reason: failureReason,
        restarting: false,
        confirmedStopped: !this.supervisor.processTreeRunning
      });
    } else {
      await this.recordRuntimeLoss(run, failureReason);
      await this.persistAgentSession(run.sessionId, {
        status: 'NOT_LOADED'
      });
    }
    const recoveryRun = await this.taskRuntime.getRun(run.id);
    if (recoveryRun?.status === 'RECOVERY_REQUIRED') {
      await this.recordReconciliation(
        recoveryRun,
        'RECOVERY_REQUIRED',
        'REQUIRES_USER_ACTION',
        false
      );
    }
  }

  private async recordRuntimeLoss(
    run: RunRecord,
    reason: string,
    serverInstanceId = run.serverInstanceId
  ): Promise<void> {
    await this.serializeRunSettlement(run.id, async () => {
      const current = await this.taskRuntime.getRun(run.id);
      if (!current || !ACTIVE_RUN_STATES.includes(current.status)) return;
      await this.persistEventIfRunStatus(
        createDomainEvent({
          type: 'AGENT_RUNTIME_LOST',
          taskId: current.taskId,
          iterationId: current.iterationId,
          runId: current.id,
          worktreeId: current.worktreeId,
          agentSessionId: current.sessionId,
          serverInstanceId,
          source: 'provider',
          payload: { reason }
        }),
        ACTIVE_RUN_STATES
      );
    });
  }

  private scheduleRestart(): void {
    if (
      this.inboundMaterializationRecoveryFailure ||
      this.restartTimer ||
      this.restartAttempt >= this.restartDelaysMs.length
    ) {
      return;
    }
    const delay = this.restartDelaysMs[this.restartAttempt++];
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      void this.ensureClient()
        .then(() => this.refreshPreflight(true))
        .then(() => this.reconcile())
        .then(() => {
          this.restartAttempt = 0;
        })
        .catch(() => this.scheduleRestart());
    }, delay);
    this.restartTimer.unref();
  }

  private async recordReconciliation(
    run: RunRecord,
    status: RunRecord['status'],
    recoveryState: RunRecord['recoveryState'],
    terminal: boolean
  ): Promise<RunRecord | undefined> {
    return this.serializeRunSettlement(run.id, async () => {
      const current = await this.taskRuntime.getRun(run.id);
      if (
        !current ||
        (!ACTIVE_RUN_STATES.includes(current.status) &&
          !(terminal && current.status === status))
      ) {
        return current;
      }
      return this.recordReconciliationOwned(
        current,
        status,
        recoveryState,
        terminal
      );
    });
  }

  private async recordReconciliationOwned(
    run: RunRecord,
    status: RunRecord['status'],
    recoveryState: RunRecord['recoveryState'],
    terminal: boolean
  ): Promise<RunRecord | undefined> {
    await this.persistEventIfRunStatus(
      createDomainEvent({
        type: 'AGENT_RUNTIME_RECONCILED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: this.supervisor.currentServer?.id,
        source: 'provider',
        payload: { status, recoveryState, terminal }
      }),
      [run.status]
    );
    return this.taskRuntime.getRun(run.id);
  }

  private async recordSettingsObservation(
    session: AgentSessionRecord,
    source:
      | 'THREAD_START_RESPONSE'
      | 'THREAD_RESUME_RESPONSE'
      | 'THREAD_FORK_RESPONSE'
      | 'THREAD_SETTINGS_NOTIFICATION'
      | 'MODEL_REROUTED_NOTIFICATION'
      | 'RECOVERY_RESUME_RESPONSE',
    settings: AgentExecutionSettings,
    runId?: string,
    rawMessage?: AgentProtocolMessageReference,
    detail?: string
  ): Promise<void> {
    await this.persistSettingsRecord({
      taskId: session.taskId,
      iterationId: session.iterationId,
      sessionId: session.id,
      runId,
      runtimeId: session.runtimeId,
      source,
      settings: this.sanitizeProviderSettings(settings),
      detail: detail
        ? redactCredentialText(detail, this.sensitiveValues)
        : undefined,
      rawMessage
    });
  }

  private emitRunActivity(run: RunRecord, payload: Record<string, unknown>): void {
    this.appEvents.emit({
      type: 'run.activity',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload,
      at: new Date().toISOString()
    });
  }

  private redactProviderValue<T>(value: T): T {
    return redactCredentialValue(
      this.protocolSanitizer.sanitizeValue(value),
      this.sensitiveValues
    );
  }

  /**
   * Provider-reported settings are later used to route models and enforce
   * permissions. If an actionable value collides with an inherited secret,
   * omitting it is safer than persisting a redaction marker as an identifier.
   */
  private sanitizeProviderSettings(
    settings: AgentExecutionSettings
  ): AgentExecutionSettings {
    const safe = this.redactProviderValue(settings);
    if (safe.runtimeId !== settings.runtimeId) delete safe.runtimeId;
    if (safe.model !== settings.model) delete safe.model;
    if (safe.modelProvider !== settings.modelProvider) delete safe.modelProvider;
    if (safe.reasoningEffort !== settings.reasoningEffort) delete safe.reasoningEffort;
    if (safe.serviceTier !== settings.serviceTier) delete safe.serviceTier;
    if (safe.sandbox !== settings.sandbox) delete safe.sandbox;
    if (safe.approvalPolicy !== settings.approvalPolicy) delete safe.approvalPolicy;
    if (safe.approvalsReviewer !== settings.approvalsReviewer) {
      delete safe.approvalsReviewer;
    }
    if (JSON.stringify(safe.runtimeOptions) !== JSON.stringify(settings.runtimeOptions)) {
      delete safe.runtimeOptions;
    }
    return safe;
  }

  /**
   * `thread/start` allocates an empty thread on the live App Server, but Codex
   * does not write a resumable rollout until the first turn starts. Reuse that
   * empty thread only while its permission profile is attested on the current
   * server generation. After a restart or profile change, the orchestrator
   * must create a replacement local session because provider identity is
   * immutable once it is recorded.
   */
  private async prepareUnmaterializedThreadForTurn(
    inputSession: AgentSessionRecord,
    settings: AgentExecutionSettings,
    attachments: readonly AgentTurnAttachment[]
  ): Promise<{
    session: AgentSessionRecord;
    client: CodexRpcClient;
    serverInstanceId: string;
    providerSessionId: string;
    profileFingerprint: string;
    inboundFailureGeneration: number;
  }> {
    let session = inputSession;
    const grantAttachments = codexExactGrantAttachments({
      sandbox: codexAttachmentSandbox(settings),
      attachments
    });
    const config = await this.permissionProfileConfigForSession(
      session,
      settings,
      grantAttachments.map((attachment) => attachment.path)
    );
    const requiredFingerprint = threadStartProfileFingerprint(settings, config);
    let client = await this.ensureClient();
    let server = this.supervisor.currentServer;
    let attestation = this.unmaterializedThreadAttestations.get(session.id);
    const isCurrentAttestation = () =>
      Boolean(
        server &&
          client.serverInstanceId === server.id &&
          session.providerSessionId &&
          session.observedSettings &&
          attestation?.providerSessionId === session.providerSessionId &&
          attestation.serverInstanceId === server.id &&
          attestation.profileFingerprint === requiredFingerprint
      );

    if (!isCurrentAttestation()) {
      if (session.providerSessionId) {
        throw new AgentProviderSessionMissingError(
          'thread/start',
          'The empty Codex thread belongs to an earlier runtime or permission profile. Start a replacement local session.'
        );
      }
      session = await this.startUnmaterializedProviderThread(
        session,
        settings,
        attachments
      );
      client = await this.ensureClient();
      server = this.supervisor.currentServer;
      attestation = this.unmaterializedThreadAttestations.get(session.id);
    }

    if (
      !server ||
      !session.providerSessionId ||
      !attestation ||
      !isCurrentAttestation()
    ) {
      throw new AgentProviderSessionMissingError(
        'thread/start',
        'Codex empty thread is not attested on the current App Server generation.'
      );
    }
    return {
      session,
      client,
      serverInstanceId: server.id,
      providerSessionId: session.providerSessionId,
      profileFingerprint: requiredFingerprint,
      inboundFailureGeneration: attestation.inboundFailureGeneration
    };
  }

  /**
   * A JSON-RPC error response proves that `turn/start` was rejected, but a
   * provider notification parsed immediately before that response may already
   * carry stronger evidence. Drain those notifications first and only clear
   * the durable no-resend fence when the same local run still has no provider
   * turn correlation and still owns the same provider thread.
   */
  private async restoreEmptyThreadAfterFirstTurnDidNotStart(input: {
    localRunId: string;
    localSessionId: string;
    providerSessionId: string;
    expectedInboundFailureGeneration: number | undefined;
  }): Promise<boolean> {
    let restored = false;
    let failure: unknown;
    // Put the proof on the same queue as provider notifications so a newly
    // parsed turn event cannot race between the evidence check and the durable
    // materialization update.
    this.enqueueInbound(async () => {
      try {
        const [run, session] = await Promise.all([
          this.taskRuntime.getRun(input.localRunId),
          this.taskRuntime.getAgentSession(input.localSessionId)
        ]);
        if (
          !run ||
          run.sessionId !== input.localSessionId ||
          run.providerTurnId ||
          !session?.materialized ||
          session.providerSessionId !== input.providerSessionId ||
          input.expectedInboundFailureGeneration === undefined ||
          this.inboundMaterializationFailureGeneration !==
            input.expectedInboundFailureGeneration
        ) {
          return;
        }
        await this.persistAgentSession(session.id, { materialized: false });
        restored = true;
      } catch (cause) {
        failure = cause;
      }
    });
    await this.inboundQueue;
    if (failure !== undefined) {
      const detail = failure instanceof Error ? failure.message : String(failure);
      throw new AgentMutationAmbiguousError(
        'turn/start',
        `Task Monki could not durably restore the empty Codex thread after the first turn did not start. The no-resend fence remains in place. ${detail}`
      );
    }
    return restored;
  }

  /**
   * Attaches the session's thread with its permission profile. With `whenNotLoaded`, a thread this
   * App Server already loaded with the same profile is left as it is, and the result is undefined.
   */
  private async resumeSessionWithProfile(
    session: AgentSessionRecord,
    providerSessionId: string,
    settings: AgentExecutionSettings,
    attachments: readonly AgentTurnAttachment[],
    options: { whenNotLoaded: true }
  ): Promise<CodexResumedThread | undefined>;
  private async resumeSessionWithProfile(
    session: AgentSessionRecord,
    providerSessionId: string,
    settings: AgentExecutionSettings,
    attachments: readonly AgentTurnAttachment[],
    options?: { allowProfileFork?: boolean }
  ): Promise<CodexResumedThread>;
  private async resumeSessionWithProfile(
    session: AgentSessionRecord,
    providerSessionId: string,
    settings: AgentExecutionSettings,
    attachments: readonly AgentTurnAttachment[],
    options: { allowProfileFork?: boolean; whenNotLoaded?: true } = {}
  ): Promise<CodexResumedThread | undefined> {
    await this.ensureClient();
    const grantAttachments = codexExactGrantAttachments({
      sandbox: codexAttachmentSandbox(settings),
      attachments
    });
    const attachmentPaths = grantAttachments.map((attachment) => attachment.path);
    const config = await this.permissionProfileConfigForSession(
      session,
      settings,
      attachmentPaths
    );
    const expectedProfileId = permissionProfileIdFromConfig(config);
    const activeProfile = this.activePermissionProfiles.get(session.id);
    const currentProfileId =
      activeProfile?.providerSessionId === providerSessionId
        ? activeProfile.profileId
        : undefined;
    const currentNetworkAccess =
      session.observedSettings?.networkAccess ?? session.requestedSettings.networkAccess;
    const task = await this.taskStore.getTask(session.taskId);
    const storedGrantMatches = await this.storedAttachmentAccessMatches(
      session.id,
      grantAttachments
    );
    if (
      options.allowProfileFork === false &&
      settings.sandbox !== 'DANGER_FULL_ACCESS' &&
      !storedGrantMatches
    ) {
      throw new Error(
        'Codex recovery attachment access does not match the stored session grant.'
      );
    }
    const shouldFork =
      options.allowProfileFork !== false &&
      settings.sandbox !== 'DANGER_FULL_ACCESS' &&
      (currentProfileId
        // A loaded Codex thread retains its network scope when resumed with
        // the same profile id, even when that profile's config has changed.
        ? currentProfileId !== expectedProfileId ||
          (currentNetworkAccess === true) !== (settings.networkAccess === true)
        : task?.kind === 'DESIGN' || !storedGrantMatches);
    if (shouldFork) {
      throw new AgentProviderSessionMissingError(
        'thread/fork',
        'The Codex permission scope changed. Start a replacement local session before provider delivery.'
      );
    }
    if (
      options.whenNotLoaded &&
      currentProfileId === expectedProfileId &&
      activeProfile?.loadedOn !== undefined &&
      activeProfile.loadedOn === this.supervisor.currentServer?.id &&
      session.status !== 'NOT_LOADED' &&
      // turn/start carries no model provider: a change of provider rides on a resume.
      (settings.modelProvider ?? null) === (session.requestedSettings.modelProvider ?? null)
    ) {
      return undefined;
    }
    const operation = 'thread/resume';
    const dynamicTools = await this.dynamicToolsForSession(session);
    this.activePermissionProfiles.set(session.id, {
      providerSessionId,
      profileId: expectedProfileId
    });
    let opened: CodexThreadTransportResult;
    try {
      opened = await this.openCodexThread({
        operation,
        threadId: providerSessionId,
        cwd: session.worktreePath,
        settings,
        approvalPolicy: toApprovalPolicy(settings),
        approvalsReviewer: toApprovalsReviewer(settings),
        config,
        developerInstructions: session.standingRules,
        dynamicTools,
        validateResponse: (response) =>
          this.assertProviderPermissionProfileOrFence({
            sessionId: session.id,
            settings,
            worktreePath: session.worktreePath,
            expectedProfileId,
            operation,
            providerReference: response.thread.id,
            response
          })
      });
    } catch (error) {
      throw taskMutationError(error);
    }
    const response = opened.response;
    this.activePermissionProfiles.set(session.id, {
      providerSessionId: response.thread.id,
      profileId: expectedProfileId,
      loadedOn: opened.serverInstanceId
    });
    return {
      ...response,
      taskMonkiProfileOperation: 'RESUME' as const
    };
  }

  private async requireSession(sessionId: string): Promise<AgentSessionRecord> {
    const session = await this.taskRuntime.getAgentSession(sessionId);
    if (!session) {
      throw new Error(`Agent session not found: ${sessionId}`);
    }
    return session;
  }

  private async prepareDesignSkillPack(): Promise<void> {
    if (this.designSkillLoadAttempted) return;
    this.designSkillLoadAttempted = true;
    if (!this.designSkillRoot) {
      this.designSkillFailure = 'The Task Monki host did not configure a Design skill root.';
      return;
    }
    try {
      this.designSkillPack = await loadDesignSkillPack(this.designSkillRoot);
      this.designSkillFailure = undefined;
    } catch (error) {
      this.designSkillPack = undefined;
      this.designSkillFailure = errorMessage(error);
    }
  }

  private runtimeCapabilities(): AgentRuntimeCapabilities {
    return codexCapabilities({
      designSkillAccess: this.designSkillPack
        ? { available: true }
        : {
            available: false,
            detail:
              this.designSkillFailure ??
              'The app-owned Design skill pack has not been validated yet.'
          },
      designBrowserVerification: this.clientToolHandler
        ? { available: true }
        : {
            available: false,
            detail: 'The Design browser has not been attested yet.'
          }
    });
  }

  private requireDesignSkillPack(): DesignSkillPack {
    if (!this.designSkillPack) {
      throw new Error(
        `Task Monki cannot start Design work because its skill pack is unavailable. ${
          this.designSkillFailure ?? 'The skill pack has not been validated.'
        }`
      );
    }
    return this.designSkillPack;
  }

  private async dynamicToolsForSession(
    session: AgentSessionRecord
  ): Promise<DynamicToolSpec[]> {
    const set = await this.clientToolSetForSession(session);
    if (!set) return [];
    if (set.id === 'design') this.requireDesignSkillPack();
    if (!this.clientToolHandler) {
      throw new Error(
        set.id === 'design'
          ? 'Task Monki cannot start Design work because browser verification is unavailable.'
          : `Task Monki cannot start ${set.label} work because its app-owned tools are unavailable.`
      );
    }
    return set.definitions.map(dynamicToolSpec);
  }

  /** Design sessions verify in the browser, Preview sessions read and propose its configuration, and a task's own chat finds the others. */
  private async clientToolSetForSession(session: AgentSessionRecord): Promise<ClientToolSet | undefined> {
    if (session.role === 'PREVIEW') return PREVIEW_CLIENT_TOOLS;
    const task = await this.taskStore.getTask(session.taskId);
    if (session.role !== 'PRIMARY') return undefined;
    if (task?.kind === 'DESIGN') return DESIGN_CLIENT_TOOLS;
    return this.clientToolHandler && this.chatTools?.() ? CHAT_CLIENT_TOOLS : undefined;
  }

  /** The skills Codex finds for the session's folder. A message calls one by its name after a "$". */
  async listCommands(ref: AgentSessionRef): Promise<ChatCommand[]> {
    const lane = await this.laneForSession(ref.localSessionId);
    if (lane !== this) return lane.listCommands(ref);
    const [client, session] = await Promise.all([this.ensureClient(), this.requireSession(ref.localSessionId)]);
    const response = await client.request('skills/list', { cwds: [session.worktreePath] });
    return [{ name: COMPACT_COMMAND }, ...response.data.flatMap((entry) => entry.skills).filter((skill) => skill.enabled).map((skill) => ({
      name: skill.name, description: skill.interface?.shortDescription ?? skill.shortDescription ?? skill.description.slice(0, 300), insert: `$${skill.name} `
    }))];
  }

  /** Ends the App Server of the session's connection, whose turns end with it; the next turn starts it again. */
  async endSessionProcess(ref: AgentSessionRef): Promise<void> {
    const lane = await this.laneForSession(ref.localSessionId);
    if (lane !== this) return lane.endSessionProcess(ref);
    await this.supervisor.terminateUnresponsive('The person ended the agent.');
  }

  private async codexCollaborationModeForSession(
    session: AgentSessionRecord,
    input: Pick<StartAgentTurn, 'mode' | 'instructionProfile'>,
    settings: AgentExecutionSettings
  ): Promise<{ collaborationMode: CollaborationMode } | undefined> {
    if (input.instructionProfile !== 'DESIGN') return codexInteractiveCollaborationMode(input, settings);
    if (input.mode !== 'DESIGN' || (await this.clientToolSetForSession(session))?.id !== 'design') {
      throw new Error('The DESIGN instruction profile is valid only for a primary Design session.');
    }
    return codexInteractiveCollaborationMode(input, settings, buildDesignAgentDeveloperInstructions(this.requireDesignSkillPack().catalog));
  }

  /**
   * The folders a restricted turn's Codex reads to run (`codexRuntimeReadRoots`): the running App
   * Server's own Codex.
   */
  private async runtimeReadRoots(): Promise<string[]> {
    await this.ensureClient();
    const executable = this.supervisor.currentServer?.executable;
    if (!executable) throw runtimeDeliveryError(new Error('Codex did not name the executable it runs for this turn.'));
    return codexRuntimeReadRoots(executable);
  }

  private async permissionProfileConfigForSession(
    session: AgentSessionRecord,
    settings: AgentExecutionSettings,
    attachmentPaths: readonly string[] = []
  ) {
    const task = await this.taskStore.getTask(session.taskId);
    const designPack =
      task?.kind === 'DESIGN' && session.role === 'PRIMARY'
        ? this.requireDesignSkillPack()
        : undefined;
    if (designPack && settings.sandbox === 'DANGER_FULL_ACCESS') {
      throw new Error('Design sessions require a restricted writable worktree.');
    }
    const permissionProfile = codexPermissionProfileConfig({
      sessionId: session.id,
      settings,
      worktreePath: session.worktreePath,
      attachmentPaths
    });
    if (settings.sandbox === 'DANGER_FULL_ACCESS') {
      return { ...permissionProfile, ...codexAgentGitShellConfig() };
    }
    const worktree = await this.taskStore.getWorktree(session.worktreeId);
    // A side chat reads a copy that Task Monki made of the worktree. Git below says whether it is one.
    const readsCopy = session.role === 'SIDE' || session.role === 'PREVIEW';
    if (
      !worktree ||
      worktree.taskId !== session.taskId ||
      worktree.iterationId !== session.iterationId ||
      (!readsCopy && worktree.worktreePath !== session.worktreePath)
    ) {
      throw new Error(
        'Cannot resolve trusted Git metadata for agent session: the session worktree ownership is inconsistent.'
      );
    }
    const repository = await this.taskStore.getRepository(worktree.repositoryId);
    if (!repository || repository.status !== 'AVAILABLE') {
      throw new Error(
        'Cannot resolve trusted Git metadata for agent session: the selected repository is unavailable.'
      );
    }
    const metadata = await resolveAgentGitMetadata({
      repositoryPath: repository.path,
      worktreePath: session.worktreePath
    });
    const config = codexPermissionProfileConfig({
      sessionId: session.id,
      settings,
      worktreePath: session.worktreePath,
      attachmentPaths,
      additionalReadOnlyPaths: [
        metadata.gitCommonDir,
        ...(designPack ? [designPack.rootPath] : []),
        ...(await this.runtimeReadRoots())
      ]
    });
    if (session.role === 'PREVIEW') {
      // Request narrow folder access through the existing native approval flow.
      config.features = {
        ...(config.features as Record<string, JsonValue>),
        request_permissions_tool: true
      };
      // The analysis is read-only, so the person's MCP servers stay off, as in the shared
      // read-only lane. Its own Preview tools are native dynamic tools, not MCP servers.
      await this.ensureClient();
      Object.assign(config, await this.readOnlyMcpConfig(session.worktreePath));
    }
    return {
      ...config,
      ...codexGitSubprocessConfig({
        worktreePath: session.worktreePath,
        ...(session.role === 'REVIEW' ? { isolatedHome: this.isolatedHomeDirectory() } : {})
      })
    };
  }

  private async persistAttachmentAccessContext(
    sessionId: string,
    settings: AgentExecutionSettings,
    config: Record<string, JsonValue>,
    grantAttachments: readonly AgentTurnAttachment[]
  ): Promise<void> {
    const session = await this.runtimeStore.getSession(sessionId);
    if (!session) {
      throw new Error(`Cannot update missing Codex runtime session ${sessionId}.`);
    }
    const executionContext: AgentExecutionContext = {
      ...session.executionContext,
      managedAttachments: managedAttachmentAccess(grantAttachments),
      permissionProfileHash: codexPermissionProfileHash(config),
      modelSettings: { ...settings, runtimeId: this.descriptor.id },
      externalTools: {
        ...session.executionContext.externalTools,
        network: settings.networkAccess === true
      }
    };
    const accessEpoch = createAgentSessionAccessEpoch({
      owner: session.owner,
      sessionId: session.id,
      epoch: session.accessEpoch.epoch,
      runtimeId: session.runtimeId,
      model: settings.model ?? session.accessEpoch.model,
      executionContext,
      createdAt: session.accessEpoch.createdAt
    });
    await this.taskRuntime.updateAgentSessionAccess(
      session.id,
      { executionContext, accessEpoch },
      codexRuntimeOperationId('session/attachment-access', session.id, executionContext)
    );
  }

  /**
   * The files that a session's commands can read, each by itself. A chat keeps those of every message of its task: a
   * turn without files takes none away, and Codex can open one that came before. A Design reads the references that
   * its turn names, and a review what it was given.
   */
  private async readableFiles(session: AgentSessionRecord, given: readonly AgentTurnAttachment[]): Promise<AgentTurnAttachment[]> {
    if (session.role === 'REVIEW' || (await this.taskStore.getTask(session.taskId))?.kind === 'DESIGN') return [...given];
    const own = new Map(given.map((file) => [file.attachmentId, file]));
    const files = await Promise.all((await this.taskStore.getTaskAttachments(session.taskId)).slice(-MAX_GRANTED_FILES).map(async ({ id }) => {
      const file = own.get(id);
      own.delete(id);
      // An earlier file that is damaged is not readable, and stops no turn that does not name it.
      return file ? [file] : toAgentTurnAttachments(await this.taskStore.verifyTaskAttachments(session.taskId, [id]).catch(() => []));
    }));
    return [...files.flat(), ...own.values()];
  }

  private async storedAttachmentAccessMatches(
    sessionId: string,
    grantAttachments: readonly AgentTurnAttachment[]
  ): Promise<boolean> {
    const session = await this.runtimeStore.getSession(sessionId);
    if (!session) return false;
    return sameManagedAttachmentAccess(
      session.executionContext.managedAttachments,
      managedAttachmentAccess(grantAttachments)
    );
  }

  private async attachmentsForStoredAccess(
    sessionId: string,
    taskId: string
  ): Promise<AgentTurnAttachment[]> {
    const runtimeSession = await this.runtimeStore.getSession(sessionId);
    if (!runtimeSession) {
      throw new Error(`Cannot attach missing Codex runtime session ${sessionId}.`);
    }
    const expected = runtimeSession.executionContext.managedAttachments;
    if (expected.length === 0) return [];
    // A record names a part of them where a chat has more files than it holds.
    const readable = await this.readableFiles(await this.requireSession(sessionId), []);
    if (sameManagedAttachmentAccess(expected, managedAttachmentAccess(readable))) return readable;

    const verified = toAgentTurnAttachments(
      await this.taskStore.verifyTaskAttachments(taskId)
    );
    const byId = new Map(verified.map((attachment) => [attachment.attachmentId, attachment]));
    return expected.map((access) => {
      const attachment = byId.get(access.attachmentId);
      if (
        !attachment ||
        attachment.sha256 !== access.contentSha256 ||
        attachment.byteCount !== access.byteCount
      ) {
        throw new Error(
          `Stored Codex attachment access cannot be reconstructed for ${access.attachmentId}.`
        );
      }
      return attachment;
    });
  }

  private emitProviderUpdate(): void {
    // The runtime's state is its own adapter's; a connection's is read through `connections`.
    if (this.parentLane) return;
    this.appEvents.emit({
      type: 'runtime.updated',
      scope: { kind: 'APP' },
      payload: this.getProviderState(),
      at: new Date().toISOString()
    });
  }

  private async resolveBlockedInteraction(
    interaction: InteractionRequestRecord
  ): Promise<void> {
    const decision: AgentInteractionDecision =
      interaction.type === 'DYNAMIC_TOOL'
        ? {
            interactionType: 'DYNAMIC_TOOL',
            action: 'REJECT_UNREGISTERED'
          }
        : {
            interactionType: 'USER_INPUT',
            action: 'ANSWER',
            answers: {}
          };
    const responding = await this.persistInteractionTransition(
      interaction.id,
      'PENDING',
      {
        status: 'RESPONDING',
        decision,
        respondedAt: new Date().toISOString()
      }
    );
    this.emitInteractionUpdate(responding);
    try {
      await this.respondToInteraction({ interaction: responding, decision });
    } catch (error) {
      const latest = await this.taskRuntime.getInteractionRequest(interaction.id);
      if (latest?.status === 'RESPONDING') {
        const stale = await this.persistInteractionTransition(
          latest.id,
          'RESPONDING',
          {
            status: 'STALE',
            resolution: {
              error: error instanceof Error ? error.message : String(error)
            },
            resolvedAt: new Date().toISOString()
          }
        );
        this.emitInteractionUpdate(stale);
        const run = await this.taskRuntime.getRun(interaction.runId);
        if (run) {
          const reason = error instanceof Error ? error.message : String(error);
          await this.persistRuntimeEvent(
            createDomainEvent({
              type: 'AGENT_MUTATION_AMBIGUOUS',
              taskId: run.taskId,
              iterationId: run.iterationId,
              runId: run.id,
              worktreeId: run.worktreeId,
              agentSessionId: run.sessionId,
              serverInstanceId: run.serverInstanceId,
              source: 'provider',
              payload: {
                operation:
                  interaction.type === 'DYNAMIC_TOOL'
                    ? 'dynamic-tool/reject'
                    : 'user-input/empty-response',
                reason,
                automaticResubmission: false
              }
            })
          );
          this.appEvents.emit({
            type: 'run.state.updated',
            taskId: run.taskId,
            iterationId: run.iterationId,
            runId: run.id,
            worktreeId: run.worktreeId,
            payload: {
              eventType: 'mutation/ambiguous',
              operation:
                interaction.type === 'DYNAMIC_TOOL'
                  ? 'dynamic-tool/reject'
                  : 'user-input/empty-response'
            },
            at: new Date().toISOString()
          });
        }
      }
      throw error;
    }
  }

  private async persistAgentSession(
    sessionId: string,
    update: Parameters<TaskAgentRuntimeAccess['updateAgentSession']>[1]
  ) {
    // A session can enter the same state many times. Only retries of this
    // invocation are duplicates; an earlier identical state is a new event.
    const operationId = `codex:session/update:${sessionId}:${randomUUID()}`;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.taskRuntime.updateAgentSession(sessionId, update, operationId);
      } catch (error) {
        if (attempt === 2 || !isRuntimeRevisionConflict(error)) throw error;
      }
    }
  }

  private async persistRun(
    runId: string,
    update: Parameters<TaskAgentRuntimeAccess['updateRun']>[1]
  ) {
    const operationId = codexRuntimeOperationId('run/update', runId, update);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.taskRuntime.updateRun(runId, update, operationId);
      } catch (error) {
        if (attempt === 2 || !isRuntimeRevisionConflict(error)) throw error;
      }
    }
  }

  private persistAgentItem(
    item: Parameters<TaskAgentRuntimeAccess['upsertAgentItem']>[0]
  ) {
    return this.taskRuntime.upsertAgentItem(
      item,
      codexRuntimeOperationId(
        'item/upsert',
        item.runId,
        item.providerItemId,
        item.rawMessage,
        item
      )
    );
  }

  private persistInteraction(
    input: Parameters<TaskAgentRuntimeAccess['createInteractionRequest']>[0]
  ) {
    return this.taskRuntime.createInteractionRequest(
      input,
      codexRuntimeOperationId(
        'interaction/create',
        input.serverInstanceId,
        input.providerRequestId,
        input.requestRawMessage
      )
    );
  }

  private persistInteractionTransition(
    id: string,
    expectedStatus: Parameters<
      TaskAgentRuntimeAccess['transitionInteractionRequest']
    >[1],
    update: Parameters<
      TaskAgentRuntimeAccess['transitionInteractionRequest']
    >[2]
  ) {
    return this.taskRuntime.transitionInteractionRequest(
      id,
      expectedStatus,
      update,
      codexRuntimeOperationId(
        'interaction/transition',
        id,
        expectedStatus,
        update
      )
    );
  }

  private persistPlanRevision(
    record: Parameters<TaskAgentRuntimeAccess['recordAgentPlanRevision']>[0]
  ) {
    return this.taskRuntime.recordAgentPlanRevision(
      record,
      codexRuntimeOperationId('plan/observe', record.runId, record.rawMessage, record)
    );
  }

  private persistUsageSnapshot(
    record: Parameters<TaskAgentRuntimeAccess['recordAgentUsageSnapshot']>[0]
  ) {
    return this.taskRuntime.recordAgentUsageSnapshot(
      record,
      codexRuntimeOperationId('usage/observe', record.runId, record.rawMessage, record)
    );
  }

  private persistSettingsRecord(
    record: Parameters<
      TaskAgentRuntimeAccess['recordAgentSettingsObservation']
    >[0]
  ) {
    return this.taskRuntime.recordAgentSettingsObservation(
      record,
      codexRuntimeOperationId(
        'settings/observe',
        record.sessionId,
        record.runId,
        record.rawMessage,
        record
      )
    );
  }

  private persistObservedSubagent(
    input: Parameters<TaskAgentRuntimeAccess['observeSubagent']>[0]
  ) {
    return this.taskRuntime.observeSubagent(
      input,
      codexRuntimeOperationId(
        'subagent/observe',
        input.parentSessionId,
        input.providerChildSessionId,
        input.rawMessage,
        input
      )
    );
  }

  private persistObservedSubagentRun(
    input: Parameters<TaskAgentRuntimeAccess['createObservedSubagentRun']>[0]
  ) {
    return this.taskRuntime.createObservedSubagentRun(
      input,
      codexRuntimeOperationId(
        'subagent/run-observe',
        input.session.id,
        input.providerTurnId,
        input.serverInstanceId,
        input
      )
    );
  }

  private persistArtifactChunk(artifactId: string, chunk: string) {
    return this.taskRuntime.appendArtifact(
      artifactId,
      chunk,
      codexRuntimeOperationId(
        'artifact/append',
        artifactId,
        randomUUID(),
        createHash('sha256').update(chunk).digest('hex')
      )
    );
  }

  private persistFinalArtifact(taskId: string, runId: string, content: string) {
    return this.taskRuntime.writeFinalArtifact(
      taskId,
      runId,
      content,
      codexRuntimeOperationId(
        'artifact/final',
        taskId,
        runId,
        createHash('sha256').update(content).digest('hex')
      )
    );
  }

  private persistRuntimeEvent(
    event: Parameters<TaskAgentRuntimeAccess['applyTaskRuntimeEvent']>[0]
  ) {
    return this.taskRuntime.applyTaskRuntimeEvent(
      event,
      codexRuntimeOperationId('event/apply', event.id, event.type)
    );
  }

  private persistEventIfRunStatus(
    event: Parameters<TaskAgentRuntimeAccess['applyTaskRuntimeEventIfRunStatus']>[0],
    statuses: Parameters<TaskAgentRuntimeAccess['applyTaskRuntimeEventIfRunStatus']>[1]
  ) {
    return this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
      event,
      statuses,
      codexRuntimeOperationId('event/apply-if-status', event.id, event.type, statuses)
    );
  }

  private emitInteractionUpdate(interaction: InteractionRequestRecord): void {
    this.appEvents.emit({
      type: 'interaction.updated',
      taskId: interaction.taskId,
      iterationId: interaction.iterationId,
      runId: interaction.runId,
      payload: interaction,
      at: new Date().toISOString()
    });
  }
}

function inboundNotificationRecoveryTarget(
  notification: ServerNotification
): InboundNotificationRecoveryTarget | undefined {
  const params = notification.params as unknown as {
    threadId?: unknown;
    turnId?: unknown;
    thread?: { id?: unknown };
    turn?: { id?: unknown };
  };
  const threadId =
    typeof params.threadId === 'string'
      ? params.threadId
      : typeof params.thread?.id === 'string'
        ? params.thread.id
        : undefined;
  const providerTurnId =
    typeof params.turnId === 'string'
      ? params.turnId
      : typeof params.turn?.id === 'string'
        ? params.turn.id
        : undefined;
  return threadId || providerTurnId ? { threadId, providerTurnId } : undefined;
}

function inboundRecoveryTargetsOverlap(
  candidate: InboundNotificationRecoveryTarget | undefined,
  active: InboundNotificationRecoveryTarget | undefined
): boolean {
  if (!candidate || !active) {
    return false;
  }
  return Boolean(
    (candidate.providerTurnId &&
      active.providerTurnId &&
      candidate.providerTurnId === active.providerTurnId) ||
      (candidate.threadId && active.threadId && candidate.threadId === active.threadId)
  );
}

const AUTO_REVIEW_TEXT_LIMIT = 2_000;

/**
 * The evidence of one automatic approval review: what was asked, the decision, the risk the
 * reviewer assigned, and its rationale. Text is bounded; the activity is redacted on record.
 */
function autoApprovalReviewActivity(
  params: ItemGuardianApprovalReviewStartedNotification
): Record<string, unknown> {
  const bounded = (value: string | null | undefined) =>
    value == null ? undefined : value.length > AUTO_REVIEW_TEXT_LIMIT ? `${value.slice(0, AUTO_REVIEW_TEXT_LIMIT)}…` : value;
  const action = params.action;
  const actionSummary: Record<string, unknown> = { type: action.type };
  switch (action.type) {
    case 'command':
      Object.assign(actionSummary, { command: bounded(action.command), cwd: action.cwd });
      break;
    case 'execve':
      Object.assign(actionSummary, { program: action.program, command: bounded(action.argv.join(' ')), cwd: action.cwd });
      break;
    case 'applyPatch':
      Object.assign(actionSummary, { cwd: action.cwd, fileCount: action.files.length, files: action.files.slice(0, 20) });
      break;
    case 'networkAccess':
      Object.assign(actionSummary, { host: action.host, port: action.port, protocol: action.protocol });
      break;
    case 'mcpToolCall':
      Object.assign(actionSummary, { server: action.server, toolName: action.toolName });
      break;
    case 'requestPermissions':
      Object.assign(actionSummary, { reason: bounded(action.reason) });
      break;
  }
  return {
    reviewId: params.reviewId,
    targetItemId: params.targetItemId ?? undefined,
    status: params.review.status,
    riskLevel: params.review.riskLevel ?? undefined,
    // Codex's `userAuthorization`; a key naming authorization would be redacted as a credential.
    userApprovalLevel: params.review.userAuthorization ?? undefined,
    rationale: bounded(params.review.rationale),
    action: actionSummary,
    startedAtMs: params.startedAtMs
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codexRuntimeOperationId(action: string, ...identity: unknown[]): string {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(identity))
    .digest('hex');
  return `codex:${action}:${fingerprint}`;
}

function activityLabelForClientTool(tool: string): string {
  return clientToolActivityLabel(tool) ?? 'Using a Task Monki tool';
}

function dynamicToolSpec(definition: ClientToolDefinition): DynamicToolSpec {
  return {
    type: 'function',
    ...definition,
    inputSchema: definition.inputSchema as JsonValue
  };
}

function withDynamicTools<T extends object>(
  params: T,
  dynamicTools: readonly DynamicToolSpec[]
): T & { dynamicTools: DynamicToolSpec[] } {
  return { ...params, dynamicTools: [...dynamicTools] };
}

function successfulClientToolResponse(
  result: ClientToolResult
): DynamicToolCallResponse {
  return {
    success: true,
    contentItems: [
      { type: 'inputText', text: result.text },
      ...(result.image
        ? [
            {
              type: 'inputImage' as const,
              imageUrl: `data:${result.image.mimeType};base64,${result.image.bytes.toString('base64')}`
            }
          ]
        : [])
    ]
  };
}

function failedClientToolResponse(message: string): DynamicToolCallResponse {
  return {
    success: false,
    contentItems: [{ type: 'inputText', text: message.slice(0, 1_000) }]
  };
}

function clientToolItemPayload(
  params: {
    callId: string;
    namespace: string | null;
    tool: string;
    arguments: unknown;
  },
  admission: 'ADMITTED' | 'COMPLETED' | 'FAILED',
  response?: DynamicToolCallResponse
): Record<string, unknown> {
  return {
    type: 'dynamicToolCall',
    id: params.callId,
    namespace: params.namespace,
    tool: params.tool,
    arguments: params.arguments,
    status:
      admission === 'ADMITTED'
        ? 'inProgress'
        : admission === 'COMPLETED'
          ? 'completed'
          : 'failed',
    contentItems: response?.contentItems.map((item) =>
      item.type === 'inputImage'
        ? { type: 'inputImage', imageUrl: OMITTED_CLIENT_TOOL_IMAGE }
        : item
    ) ?? null,
    success: response?.success ?? null,
    taskMonkiClientToolAdmission: admission
  };
}

function hasClientToolAdmission(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return ['ADMITTED', 'COMPLETED', 'FAILED'].includes(String(record.taskMonkiClientToolAdmission));
}

function redactOptionalProviderText(
  value: string | null | undefined,
  sensitiveValues: readonly string[]
): string | undefined {
  return value ? redactCredentialText(value, sensitiveValues) : undefined;
}

function codexInteractiveCollaborationMode(
  input: Pick<StartAgentTurn, 'mode' | 'instructionProfile'>,
  settings: AgentExecutionSettings,
  profileInstructions?: string
): { collaborationMode: CollaborationMode } | undefined {
  if (input.mode === 'DESIGN' && !profileInstructions) throw new Error('Codex Design runs require the DESIGN instruction profile.');
  const developerInstructions = profileInstructions ??
    (isImplementationRunMode(input.mode) ? CODEX_WORKING_INSTRUCTIONS
      : input.mode === 'SIDE_QUESTION' || input.mode === 'PREVIEW' || input.mode === 'ANALYSIS' ? CODEX_READING_INSTRUCTIONS
        : undefined);
  if (!developerInstructions) return undefined;
  const model = settings.model?.trim();
  if (!model) {
    throw new Error('Codex interactive work requires a resolved model.');
  }
  return {
    collaborationMode: {
      mode: 'plan',
      settings: {
        model,
        reasoning_effort: settings.reasoningEffort ?? null,
        developer_instructions: `${developerInstructions}\nFor clarification, use the synchronous request_user_input tool. Do not use request_user_input_async or send_message_to_user_async; Task Monki answers the native server request and then resumes this turn.`
      }
    }
  };
}

function toApprovalPolicy(
  settings: AgentExecutionSettings
): 'on-request' | 'never' {
  return settings.approvalPolicy === 'never' ? 'never' : 'on-request';
}

function toApprovalsReviewer(settings: AgentExecutionSettings): ApprovalsReviewer {
  return settings.approvalsReviewer === 'auto_review' ||
    settings.approvalsReviewer === 'guardian_subagent'
    ? settings.approvalsReviewer
    : 'user';
}

function isSharedReadOnlyRuntimePurpose(
  purpose: AgentRuntimeRunRecord['purpose']
): boolean {
  return (
    purpose === 'TASK_REVIEW' ||
    purpose === 'PROMPT_REFINEMENT' ||
    purpose === 'PREVIEW_RECIPE_GENERATION'
  );
}

function isReadOnlyViolationSource(source: string | undefined): boolean {
  return (
    source === 'UNEXPECTED_SERVER_REQUEST' ||
    source === 'CODEX_MODEL_SELECTION'
  );
}

function isReadOnlyViolationTerminalSource(
  source: string | undefined
): boolean {
  return (
    isReadOnlyViolationSource(source) ||
    source === 'CONFIRMED_STOP_AFTER_UNEXPECTED_SERVER_REQUEST' ||
    source === 'CONFIRMED_STOP_AFTER_MODEL_SELECTION_CHANGE' ||
    source === 'TURN_COMPLETED_NOTIFICATION_AFTER_UNEXPECTED_SERVER_REQUEST' ||
    source === 'TURN_COMPLETED_NOTIFICATION_AFTER_MODEL_SELECTION_CHANGE'
  );
}

function readOnlyViolationReason(
  run: AgentRuntimeRunRecord
): string | undefined {
  if (run.providerTerminalSource === 'UNEXPECTED_SERVER_REQUEST') {
    return (
      run.terminalReason ??
      'Codex requested an unsupported action during the read-only turn.'
    );
  }
  if (run.providerTerminalSource === 'CODEX_MODEL_SELECTION') {
    return (
      run.terminalReason ??
      'Codex changed the selected model for a read-only turn.'
    );
  }
  return undefined;
}

function confirmedStopSource(source: string | undefined): string {
  if (source === 'UNEXPECTED_SERVER_REQUEST') {
    return 'CONFIRMED_STOP_AFTER_UNEXPECTED_SERVER_REQUEST';
  }
  if (source === 'CODEX_MODEL_SELECTION') {
    return 'CONFIRMED_STOP_AFTER_MODEL_SELECTION_CHANGE';
  }
  return 'CONFIRMED_STOP_AFTER_RUNTIME_INTERRUPT';
}

function turnCompletedSource(source: string | undefined): string {
  if (source === 'UNEXPECTED_SERVER_REQUEST') {
    return 'TURN_COMPLETED_NOTIFICATION_AFTER_UNEXPECTED_SERVER_REQUEST';
  }
  if (source === 'CODEX_MODEL_SELECTION') {
    return 'TURN_COMPLETED_NOTIFICATION_AFTER_MODEL_SELECTION_CHANGE';
  }
  return 'TURN_COMPLETED_NOTIFICATION';
}

function assertCodexReadOnlyModel(
  expected: AgentExecutionSettings,
  observed: AgentExecutionSettings
): void {
  if (expected.model && observed.model !== expected.model) {
    throw new Error('Codex changed the selected model for a read-only turn.');
  }
  if (
    expected.modelProvider &&
    observed.modelProvider !== expected.modelProvider
  ) {
    throw new Error('Codex changed the selected model provider for a read-only turn.');
  }
}

function codexAttachmentSandbox(
  settings: AgentExecutionSettings
): 'restricted' | 'danger-full-access' {
  return settings.sandbox === 'DANGER_FULL_ACCESS'
    ? 'danger-full-access'
    : 'restricted';
}

function managedAttachmentAccess(
  attachments: readonly AgentTurnAttachment[]
): AgentExecutionContext['managedAttachments'] {
  // The newest, as far as a record holds them.
  return attachments
    .slice(-AGENT_RUNTIME_LIMITS.maxManagedAttachments)
    .map((attachment) => ({
      attachmentId: attachment.attachmentId,
      contentSha256: attachment.sha256,
      byteCount: attachment.byteCount
    }))
    .sort((left, right) => left.attachmentId.localeCompare(right.attachmentId));
}

function sameManagedAttachmentAccess(
  left: readonly AgentExecutionContext['managedAttachments'][number][],
  right: readonly AgentExecutionContext['managedAttachments'][number][]
): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort((a, b) =>
    a.attachmentId.localeCompare(b.attachmentId)
  );
  const sortedRight = [...right].sort((a, b) =>
    a.attachmentId.localeCompare(b.attachmentId)
  );
  return sortedLeft.every((attachment, index) => {
    const candidate = sortedRight[index];
    return (
      candidate?.attachmentId === attachment.attachmentId &&
      candidate.contentSha256 === attachment.contentSha256 &&
      candidate.byteCount === attachment.byteCount
    );
  });
}

function assertManagedAttachmentAccess(
  actual: readonly AgentExecutionContext['managedAttachments'][number][],
  attachments: readonly AgentTurnAttachment[]
): void {
  if (!sameManagedAttachmentAccess(actual, managedAttachmentAccess(attachments))) {
    throw new Error(
      'Codex managed attachment access does not match the attested execution context.'
    );
  }
}

function mapMutationError(operation: string, error: unknown): Error {
  if (error instanceof CodexAmbiguousMutationError) {
    return new AgentMutationAmbiguousError(error.method || operation, error.message);
  }
  const mapped = error instanceof Error ? error : new Error(String(error));
  if (
    /\bthread not found:/i.test(mapped.message) ||
    /\bno rollout found for thread id\b/i.test(mapped.message)
  ) {
    return new AgentProviderSessionMissingError(operation, mapped.message);
  }
  return mapped;
}

function providerMutationCause(error: unknown): unknown {
  return error instanceof CodexProviderMutationDeliveryError
    ? error.providerCause
    : error;
}

function taskMutationError(error: unknown): Error {
  if (!(error instanceof CodexProviderMutationDeliveryError)) {
    return error instanceof Error ? error : new Error(String(error));
  }
  if (error.delivery === 'AMBIGUOUS') {
    return error.providerCause instanceof AgentMutationAmbiguousError
      ? error.providerCause
      : new AgentMutationAmbiguousError(error.operation, error.message);
  }
  return mapMutationError(error.operation, error.providerCause);
}

function runtimeDeliveryError(error: unknown): AgentRuntimeDeliveryError {
  if (error instanceof CodexProviderMutationDeliveryError) {
    return new AgentRuntimeDeliveryError(error.delivery, error.message, {
      cause: error.providerCause
    });
  }
  if (error instanceof CodexAmbiguousMutationError) {
    return new AgentRuntimeDeliveryError('AMBIGUOUS', error.message, {
      cause: error
    });
  }
  return new AgentRuntimeDeliveryError(
    'NOT_DELIVERED',
    error instanceof Error ? error.message : String(error),
    { cause: error }
  );
}

function requireProviderThreadId(threadId: string | undefined): string {
  if (!threadId) {
    throw new Error('Codex thread/resume requires a provider thread id.');
  }
  return threadId;
}

function postAcknowledgementPersistenceError(
  operation: string,
  providerReference: string
): AgentMutationAmbiguousError {
  return new AgentMutationAmbiguousError(
    operation,
    `Codex acknowledged ${operation} (${providerReference}), but Task Monki could not persist the acknowledgement. The provider mutation requires recovery and must not be resubmitted automatically.`
  );
}

function assertProviderPermissionProfile(
  sessionId: string,
  settings: AgentExecutionSettings,
  worktreePath: string,
  expectedProfileId: string,
  response: unknown
): void {
  const evidence = response as CodexPermissionProfileEvidence;
  assertCodexPermissionProfileEvidence({
    sessionId,
    sandbox: settings.sandbox,
    worktreePath,
    expectedProfileId,
    response: evidence
  });
  if (settings.sandbox !== 'DANGER_FULL_ACCESS') {
    const sandbox = evidence.sandbox;
    if (
      !sandbox || typeof sandbox !== 'object' || !('networkAccess' in sandbox) ||
      sandbox.networkAccess !== (settings.networkAccess === true)
    ) {
      throw new Error('Codex did not attest the requested command network access.');
    }
  }
}

function permissionProfileIdFromConfig(config: Record<string, JsonValue>): string {
  const profileId = config.default_permissions;
  if (typeof profileId !== 'string' || profileId.length === 0) {
    throw new Error('Codex permission config does not select a permission profile.');
  }
  return profileId;
}

function activeTurnIdFromInterruptMismatch(error: Error): string | undefined {
  const match = error.message.match(
    /expected active turn id\s+\S+\s+but found\s+([A-Za-z0-9_-]+)/i
  );
  return match?.[1];
}

function threadStartProfileFingerprint(
  settings: AgentExecutionSettings,
  config: Record<string, unknown>
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        model: settings.model ?? null,
        modelProvider: settings.modelProvider ?? null,
        serviceTier: settings.serviceTier ?? null,
        approvalPolicy: toApprovalPolicy(settings),
        approvalsReviewer: toApprovalsReviewer(settings),
        config
      })
    )
    .digest('hex');
}

function withProviderItemContext(
  type: InteractionRequestRecord['type'],
  request: AgentInteractionRequestPayload,
  itemPayload: unknown
): AgentInteractionRequestPayload {
  if (
    type !== 'FILE_CHANGE_APPROVAL' ||
    typeof itemPayload !== 'object' ||
    itemPayload === null ||
    !('changes' in itemPayload) ||
    !Array.isArray(itemPayload.changes)
  ) {
    return request;
  }
  return {
    ...request,
    changes: itemPayload.changes
      .filter(
        (change): change is { path: string; kind: string; diff: string } =>
          typeof change === 'object' &&
          change !== null &&
          'path' in change &&
          typeof change.path === 'string' &&
          'kind' in change &&
          typeof change.kind === 'string' &&
          'diff' in change &&
          typeof change.diff === 'string'
      )
      .map((change) => ({ ...change }))
  };
}

function getSubagentThreadMetadata(thread: Thread): {
  isSpawnedSubagent: boolean;
  parentThreadId?: string;
  nickname?: string;
  role?: string;
  agentPath?: string;
} {
  const source = thread.source;
  if (
    typeof source !== 'object' ||
    source === null ||
    !('subAgent' in source)
  ) {
    return { isSpawnedSubagent: false };
  }
  const subagent = source.subAgent;
  if (
    typeof subagent !== 'object' ||
    subagent === null ||
    !('thread_spawn' in subagent)
  ) {
    return { isSpawnedSubagent: false };
  }
  const spawn = subagent.thread_spawn;
  return {
    isSpawnedSubagent: true,
    parentThreadId: spawn.parent_thread_id,
    nickname: spawn.agent_nickname ?? undefined,
    role: spawn.agent_role ?? undefined,
    agentPath:
      typeof spawn.agent_path === 'string' ? spawn.agent_path : undefined
  };
}

function mapCollabAgentStatus(status: CollabAgentStatus): AgentSubagentStatus {
  switch (status) {
    case 'pendingInit':
      return 'PENDING_INIT';
    case 'running':
      return 'RUNNING';
    case 'interrupted':
      return 'INTERRUPTED';
    case 'completed':
      return 'COMPLETED';
    case 'errored':
      return 'ERRORED';
    case 'shutdown':
      return 'SHUTDOWN';
    case 'notFound':
      return 'NOT_FOUND';
  }
}

function mapSubagentActivityStatus(
  kind: SubAgentActivityKind
): AgentSubagentStatus {
  switch (kind) {
    case 'started':
    case 'interacted':
      return 'RUNNING';
    case 'interrupted':
      return 'INTERRUPTED';
    case 'completed':
      return 'COMPLETED';
  }
}

function mapSubagentTurnStatus(status: TurnStatus): AgentSubagentStatus {
  switch (status) {
    case 'inProgress':
      return 'RUNNING';
    case 'completed':
      return 'COMPLETED';
    case 'interrupted':
      return 'INTERRUPTED';
    case 'failed':
      return 'ERRORED';
  }
}

function mapThreadToSubagentStatus(
  status: ThreadStatus
): AgentSubagentStatus | undefined {
  switch (status.type) {
    case 'active':
      return 'RUNNING';
    case 'systemError':
      return 'ERRORED';
    case 'idle':
    case 'notLoaded':
      return undefined;
  }
}

const ALL_CODEX_THREAD_SOURCES: readonly ThreadSourceKind[] = [
  'cli',
  'vscode',
  'exec',
  'appServer',
  'subAgent',
  'subAgentReview',
  'subAgentCompact',
  'subAgentThreadSpawn',
  'subAgentOther',
  'unknown'
];

async function listAllCodexThreads(client: CodexRpcClient): Promise<Thread[]> {
  const threads = [
    ...(await listCodexThreads(client, false)),
    ...(await listCodexThreads(client, true))
  ];
  return [...new Map(threads.map((thread) => [thread.id, thread])).values()];
}

async function listCodexThreads(
  client: CodexRpcClient,
  archived: boolean
): Promise<Thread[]> {
  const threads: Thread[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const response: ThreadListResponse = await client.request('thread/list', {
      cursor,
      limit: 100,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      sourceKinds: [...ALL_CODEX_THREAD_SOURCES],
      archived,
      useStateDbOnly: false
    });
    threads.push(...response.data);
    if (!response.nextCursor) break;
    if (seenCursors.has(response.nextCursor)) {
      throw new Error('Codex thread pagination repeated a cursor.');
    }
    seenCursors.add(response.nextCursor);
    cursor = response.nextCursor;
    if (page === 99) {
      throw new Error('Codex thread cleanup exceeded its safe page limit.');
    }
  }
  return threads;
}

function threadDepth(thread: Thread, threads: ReadonlyMap<string, Thread>): number {
  let depth = 0;
  let parentId = thread.forkedFromId ?? thread.parentThreadId;
  const visited = new Set([thread.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    depth += 1;
    const parent = threads.get(parentId);
    parentId = parent?.forkedFromId ?? parent?.parentThreadId ?? null;
  }
  return depth;
}

async function canonicalPath(input: string): Promise<string> {
  return fs.realpath(input).catch(() => path.resolve(input));
}

function hashString(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function utf8Prefix(value: string, maxBytes: number): string {
  if (!value || maxBytes <= 0) return '';
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.byteLength <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

function isRuntimeRevisionConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^Agent runtime (?:run|session) changed before the requested update\.$/.test(error.message)
  );
}

/**
 * A thread's config with what every thread Task Monki starts, resumes or forks turns off. Task Monki answers native server
 * requests; asynchronous message questions have no request ID to acknowledge. Goals are off: with an
 * active goal, Codex's goal extension starts a turn of its own on an idle thread and steers a queued
 * `turn/start` into it. Off, no goal a thread holds starts a turn. Both join the config's own
 * `features`: Codex applies a config's keys in no fixed order, so `features` beside a `features.goals`
 * can turn goals on again.
 */
function codexThreadConfig(config: Record<string, JsonValue>): Record<string, JsonValue> {
  return {
    ...config,
    features: { ...(config.features as Record<string, JsonValue> | undefined), send_message_to_user_async: false, goals: false }
  };
}

/**
 * `isolatedHome`: an empty HOME for a read-only turn's commands. Tools that write under `~` (npm's
 * cache and logs, for one) then write there, never into the checkout the turn must leave unchanged.
 */
function codexGitSubprocessConfig(input: {
  worktreePath: string;
  isolatedHome?: string;
}): Record<string, JsonValue> {
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return {
    // A login shell can reorder PATH and select macOS's /usr/bin/git xcrun
    // shim, which requires a writable cache. Reviews intentionally have none.
    allow_login_shell: false,
    shell_environment_policy: {
      inherit: 'all',
      ignore_default_excludes: false,
      set: {
        ...(input.isolatedHome
          ? {
              HOME: input.isolatedHome,
              XDG_CONFIG_HOME: path.join(input.isolatedHome, '.config')
            }
          : {}),
        GIT_CONFIG_GLOBAL: nullDevice,
        GIT_CONFIG_SYSTEM: nullDevice,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_OPTIONAL_LOCKS: '0',
        ...agentGitEnvironment(undefined, [['core.excludesFile', nullDevice]])
      }
    }
  };
}

/**
 * A Full access turn's shell keeps the person's own policy, with the agent's Git settings set
 * over it one by one. Codex builds the shell's environment from `inherit`,
 * then `exclude`, then `set`, then `include_only`: `set` outlasts an `inherit` or `exclude` of
 * theirs, or `ignore_default_excludes = false`, which drops GIT_CONFIG_KEY_n; but their
 * `include_only` would drop it all, so it is cleared. Their `exclude` still applies.
 */
function codexAgentGitShellConfig(): Record<string, JsonValue> {
  return {
    ...Object.fromEntries(
      Object.entries(agentGitEnvironment(undefined)).map(([name, value]) => [`shell_environment_policy.set.${name}`, value])
    ),
    'shell_environment_policy.include_only': []
  };
}

function isDisposableCodexPurpose(purpose: AgentRuntimeRunRecord['purpose']): boolean {
  return purpose === 'PROMPT_REFINEMENT' || purpose === 'PREVIEW_RECIPE_GENERATION';
}

function codexFailureReadiness(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CodexRuntimeResolutionError) {
    if (error.code === 'RUNTIME_TOO_OLD') return tooOldReadiness(CODEX_RUNTIME_DESCRIPTOR, { version: error.foundVersion, oldest: CODEX_PROTOCOL_RUNTIME_VERSION });
    const found = error.foundVersion !== undefined || error.diagnostics.some((probe) => probe.candidate.explicit && !probe.missing);
    const status = found ? 'INCOMPATIBLE' : 'NOT_INSTALLED';
    return createRuntimeReadiness(
      status,
      found
        ? 'No installed Codex executable exposes the required App Server contract.'
        : 'Codex was not found.',
      {
        checks: {
          discovery: found ? 'FOUND' : 'NOT_FOUND',
          compatibility: found ? 'INCOMPATIBLE' : 'UNKNOWN',
          initialization: 'NOT_STARTED'
        },
        diagnostics: [
          errorDiagnostic(
            found ? 'RUNTIME_INCOMPATIBLE' : 'RUNTIME_NOT_INSTALLED',
            found ? 'COMPATIBILITY' : 'DISCOVERY',
            message
          )
        ],
        nextAction: {
          kind: found ? 'CONFIGURE' : 'INSTALL',
          label: found ? 'Choose a compatible executable' : 'Install Codex'
        }
      }
    );
  }
  return createRuntimeReadiness('FAILED', message, {
    checks: { initialization: 'FAILED' },
    diagnostics: [
      errorDiagnostic('RUNTIME_INITIALIZATION_FAILED', 'INITIALIZATION', message)
    ],
    nextAction: { kind: 'RETRY', label: 'Retry runtime' }
  });
}

/**
 * Codex's answer to an `auth.json` it cannot read, an invalid request about its authentication
 * (0.160.0: "plan type is required for chatgpt authentication").
 */
function refusesItsLogin(error: unknown): boolean {
  return error instanceof CodexRpcError && error.code === -32600 && /authentication/iu.test(error.message);
}
