import { newestTextPayload } from '../storedMessagePayload';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentCommandApprovalDecision,
  AgentExecutionSettings,
  AgentItemRecord,
  AgentJsonValue,
  AgentModel,
  AgentPermissionApprovalDecision,
  AgentPermissionApprovalRequest,
  AgentPreflight,
  AgentProtocolMessageReference,
  AgentRuntimeDiagnostic,
  AgentRuntimeCapabilities,
  AgentSessionControl,
  AgentSessionControlSet,
  AgentSessionControlValue,
  AgentSessionRecord,
  AgentSessionSnapshot,
  InteractionRequestRecord,
  RunRecord
} from '../../../shared/contracts';
import {
  AGENT_RUNTIME_LIMITS,
  type AgentExecutionContext,
  type AgentRuntimeRunRecord,
  type AgentRuntimeSessionRecord
} from '../../../shared/agentRuntime';
import type { AppEventBus } from '../../runner/AppEventBus';
import { createDomainEvent } from '../../storage/domainEvent';
import type {
  AgentRuntimeStore,
  TaskAgentRuntimeAccess
} from '../AgentRuntimeStore';
import { AgentRuntimeArtifactMutationAmbiguousError } from '../AgentRuntimeStore';
import {
  AgentMutationAmbiguousError,
  AgentProviderSessionMissingError,
  AgentRuntimeDeliveryError,
  type AgentConnectionLaunch,
  type AgentConnectionResolver,
  type AgentConnectionSignIn,
  type AgentConnectionSignInResult,
  type AgentInteractionResponse,
  type AgentRuntimeConnectionSupport,
  type AgentReconciliationResult,
  type AgentRuntimeAdapter,
  type AgentSessionRef,
  type AgentTurn,
  type CreateAgentSession,
  type ForkAgentSession,
  type InterruptAgentTurn,
  type SteerAgentTurn,
  type ResolveAgentExecution,
  type ResolvedAgentExecution,
  type StartAgentRuntimeTurn,
  type StartedAgentRuntimeTurn,
  type StartAgentTurn
} from '../AgentRuntimeAdapter';
import type {
  AgentRuntimeTurnEvent,
  BuildAgentRuntimeExecutionContextInput
} from '../AgentRuntimeCoordinator';
import {
  REDACTED_CREDENTIAL,
  redactCredentialText,
  redactCredentialValue
} from '../AgentCredentialRedaction';
import { sensitiveEnvironmentValues } from '../ProviderEnvironmentPolicy';
import {
  appendRuntimeDiagnostic,
  createRuntimeReadiness,
  errorDiagnostic,
  infoDiagnostic,
  warningDiagnostic,
  notDownloadedReadiness,
  tooOldReadiness
} from '../AgentRuntimeReadiness';
import { agentServersRequiringLossRecovery } from '../AgentRuntimeRecovery';
import { splitUtf8Text } from '../runOutput';
import { TurnCapacityError } from '../AgentOrchestrator';
import {
  MANAGED_ATTACHMENT_PATH,
  type AttachmentName,
  assertAgentTurnAttachmentSelection,
  completeAttachmentSubmissions,
  type AgentTurnAttachment
} from '../AgentAttachmentDelivery';
import {
  buildInteractionPolicy,
  interactionTerminalStatus
} from '../AgentInteractionPolicy';
import {
  flattenSelectOptions,
  mergeAcpToolCallUpdate,
  ACP_CLIENT_CAPABILITIES,
  parseConfigOptions,
  parseFormElicitationRequest,
  parseNewSessionResponse,
  parsePermissionRequest,
  parsePromptResponse,
  parseSessionNotification,
  parseSessionSetupResponse,
  type AcpInitializeResponse,
  type AcpJsonRpcRequest,
  type AcpPermissionOption,
  type AcpSessionConfigOption,
  type AcpSessionUpdate,
  type AcpStdioMcpServer,
  type AcpToolCallUpdate
} from './AcpProtocol';
import {
  mapAcpElicitationResponse,
  mapAcpFormElicitation
} from './AcpElicitation';
import {
  AcpAmbiguousMutationError,
  AcpRpcError,
  type AcpRpcClient,
  type AcpRpcResult
} from './AcpRpcClient';
import { AgentConnectionRefusedError, type AgentConnectionRefusalReason } from '../AgentConnectionRefusal';
import {
  acpPermissionKindForAgentAction,
  acpConnectionRefusal,
  acpSessionIsGone,
  acpThoughtLevelSelector,
  mapAcpPlanEntries,
  mapAcpStopReason,
  mapAcpToolKind,
  mapAcpToolStatus,
  observedSettingsFromAcpState,
  permissionOutcomeForDecision,
  requestedNativeConfigValues,
  textFromAcpContent
} from './AcpEventMapper';
import {
  assertAcpAttachmentsSupported,
  prepareAcpAttachmentDelivery,
  sanitizeAcpAttachmentContent,
  type PreparedAcpAttachmentDelivery
} from './AcpAttachmentDelivery';
import type { AcpNativeSessionState } from './AcpNativeSession';
import { acpFailureWords, acpUsageWindows } from './AcpQuota';
import type { AgentUsageWindow } from '../../../shared/usageLimits';
import { AgentNotDownloadedError, AgentTooOldError, compareAgentVersions } from '../agentVersion';
import type { ProgramName } from '../../programs/ProgramDownloads';
import { ConnectionProcesses, MAX_CONNECTION_PROCESSES, type ConnectionProcessLane } from '../connectionProcesses';
import {
  ACP_REVIEWED_PRESET_ID,
  acpCapabilities,
  acpDesignSupport,
  acpImageInputSupport,
  acpModelIdentity,
  acpModelInputModalities,
  acpModelValue,
  defaultAcpModel,
  readsInOwnProcess,
  unloadedInstructionsNote,
  type AcpConnectionLaunchContract,
  type AcpRuntimeProfile
} from './AcpRuntimeProfiles';
import { UserFacingError } from '../../../shared/userFacingError';
import {
  AcpRuntimeResolutionError,
  OWN_ACP_SOURCE,
  ownAcpVersion,
  resolveAcpRuntime,
  type ResolveAcpRuntimeOptions,
  type ResolvedAcpRuntime
} from './AcpRuntimeResolver';
import {
  AcpProtocolUnsupportedError,
  AcpStdioSupervisor,
  acpLaunchEnvironment,
  type AcpLaunchPreparation,
  type RunningAcpAgent
} from './AcpStdioSupervisor';
import {
  acpConnectionLaunch,
  checkKeyByModelList,
  connectionWayOf,
  claudeConnectionSessionMeta,
  findPersonalClaudeCode,
  OLDEST_CLAUDE_CODE_VERSION,
  profileArgvOfLaunch,
  resolveBundledAcpRuntime,
  type BundledAcpRuntime
} from './AcpConnectionLaunch';
import {
  TerminalSignIn,
  claudeSubscriptionSignInArgs,
  readAcpAuthMethods,
  runConnectionCommand,
  spawnTerminalSignIn,
  type AcpCommandLaunch
} from './AcpTerminalSignIn';
import { effectiveConnectionId, systemConnectionId, type ConnectionKind, type OwnInstall } from '../../../shared/connections';
import { SIGN_IN_TIMEOUT_MS } from '../../connections/connectionStateMachine';
import type { AcpConnectionAccount } from './AcpConnectionAccounts';
import {
  acpReadPermissionOutcome,
  materializeAcpPermission,
  materializeAcpReadPermission,
  pathsFromToolCall,
  selectAutomaticAcpPermissionOption
} from './AcpPermissionPolicy';
import {
  buildDesignAgentDeveloperInstructions
} from '../../../shared/promptTemplates';
import {
  loadDesignSkillPack,
  type DesignSkillPack
} from '../../design/DesignSkillPack';
import type {
  ClientToolBridge,
  ClientToolMcpLaunch
} from '../clientTools/ClientToolBridge';
import type { ClientToolSet } from '../clientTools/ClientToolContract';
import { clientToolSetForMode, DESIGN_CLIENT_TOOLS } from '../clientTools/ClientToolSets';
import { LEFT_RUNNING, type AgentRunMode } from '../../../shared/agent';
import type { ChatCommand } from '../../../shared/chat';
import { AGENT_CLOSED_REASON, AGENT_ENDED_REASON, APP_CLOSED_REASON, blockedReason, TURN_LOST_EVENT } from '../../../shared/turnFailure';
import { INSPECT_DESIGN_TOOL_NAME } from '../../design/DesignClientToolContract';
import {
  acpInitializeNativeView,
  normalizeAcpOperationalSession,
  redactAcpNativeValue,
  sanitizeAcpNativeSession
} from './AcpNativeRedaction';
import { joinClaudeCodeOptions } from './ClaudeReadingReach';

/** A provider initialized ACP but violated the negotiated session contract. */
export class AcpSessionContractError extends Error {
  constructor(
    readonly operation: string,
    message: string
  ) {
    super(message);
    this.name = 'AcpSessionContractError';
  }
}

const PROMPT_OWNED_RUN_STATUSES: RunRecord['status'][] = [
  'QUEUED',
  'STARTING',
  'RUNNING',
  'AWAITING_APPROVAL',
  'AWAITING_USER_INPUT',
  'INTERRUPTING'
];
const ACTIVE_RUN_STATUSES: RunRecord['status'][] = [
  ...PROMPT_OWNED_RUN_STATUSES,
  'RECOVERY_REQUIRED'
];
const INTERRUPT_COMPLETION_TIMEOUT_MS = 15_000;
/** The models wait for this read, so it may take no longer than a person looks at a menu that loads. */
const QUOTA_READ_TIMEOUT_MS = 3_000;
/** Streamed text reaches the page about four times a second; a failed append waits longer. */
const STREAM_OUTPUT_FLUSH_INTERVAL_MS = 250;
const STREAM_OUTPUT_RETRY_INTERVAL_MS = 1_000;
const STREAM_OUTPUT_FLUSH_BYTES = 64 * 1024;
const STREAM_TEXT_SEGMENT_BYTES = 8 * 1024;
const MAX_BUFFERED_OUTPUT_GROUPS = 256;
const MAX_BUFFERED_STREAM_PARTS_PER_RUN = 8;
const MAX_BUFFERED_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_OUTPUT_APPEND_ATTEMPTS = 3;
const MAX_STREAM_CREDENTIAL_CARRY_BYTES = 64 * 1024;
const MAX_STARTUP_EVENTS = 256;
const MAX_STARTUP_EVENT_BYTES = 4 * 1024 * 1024;
/** An agent that adds a model to its list with every answer ends here. */
const MAX_PROBED_MODELS = 2_000;
const JSON_RPC_INVALID_PARAMS = -32602;

/** A model one temporary session offered, with the effort selector it showed for that model. */
interface AcpDiscoveredModel {
  value: string;
  name: string;
  configOptions?: AcpSessionConfigOption[];
  /** Whether the agent's reviewing mode works with it, where the profile has one. */
  reviews?: boolean;
}

interface BufferedAcpTextSegment {
  text: string;
  byteCount: number;
}

interface BufferedAcpContentPart {
  messageId: string;
  updateType: string;
  itemType: AgentItemRecord['type'];
  chunks: BufferedAcpTextSegment[];
  byteCount: number;
  raw: AgentProtocolMessageReference;
  eventCount: number;
  /** When its first and its last words arrived: it is stored later, often with its turn's end, and stands where it was said. */
  startedAt: string;
  endedAt: string;
}

interface BufferedAcpOutput {
  source: string;
  /** The content part (`BufferedAcpContentPart.messageId`) the text belongs to. */
  messageId: string;
  chunks: BufferedAcpTextSegment[];
  byteCount: number;
}

interface AcpRunStreamBuffer {
  runId: string;
  sessionId: string;
  parts: Map<string, BufferedAcpContentPart>;
  partBytes: number;
  output: BufferedAcpOutput[];
  outputBytes: number;
  credentialCarries: Map<string, BufferedAcpCredentialCarry>;
  credentialCarryBytes: number;
  outputAppendFailures: number;
  persistenceRecoveryStarted: boolean;
  timer?: NodeJS.Timeout;
}

interface AcpRuntimeOutputBuffer {
  chunks: string[];
  byteCount: number;
  firstSequence: number;
  lastSequence: number;
  serverInstanceId: string;
  credentialCarry: string;
  /** The message its last text belongs to. */
  messageId?: string;
  truncated: boolean;
  timer?: NodeJS.Timeout;
}

interface BufferedAcpCredentialCarry {
  text: string;
  messageId: string;
  updateType: string;
  itemType: AgentItemRecord['type'];
  raw: AgentProtocolMessageReference;
}

interface AppliedAcpSessionSettings {
  state: AcpNativeSessionState;
  /**
   * The final provider response that acknowledged a requested configuration
   * mutation. This remains evidence for a Task Monki resolution; ACP does not
   * define that response as an authoritative settings observation.
   */
  finalMutationResponse?: AgentProtocolMessageReference;
}

interface ActiveAcpRuntimeTarget {
  session: AgentRuntimeSessionRecord;
  run: AgentRuntimeRunRecord;
}

type BufferedAcpStartupEvent =
  | {
      kind: 'notification';
      method: string;
      params: unknown;
      raw: AgentProtocolMessageReference;
    }
  | {
      kind: 'request';
      request: AcpJsonRpcRequest;
      raw: AgentProtocolMessageReference;
    };

interface BufferedAcpStartupDispatch {
  client: AcpRpcClient;
  generation: number;
  events: BufferedAcpStartupEvent[];
  byteCount: number;
  overflow?: Error;
}

export interface AcpRuntimeAdapterOptions
  extends Omit<ResolveAcpRuntimeOptions, 'cwd'> {
  cwd: string;
  appVersion?: string;
  requestTimeoutMs?: number;
  interruptCompletionTimeoutMs?: number;
  /** How long a write of a turn's output that failed waits for its next try; one second by default. */
  outputRetryMs?: number;
  runtimeResolver?: (
    profile: AcpRuntimeProfile,
    options: ResolveAcpRuntimeOptions
  ) => Promise<ResolvedAcpRuntime>;
  designSkillRoot?: string;
  /** Whether the agents of a task's own chat get the tools between chats. */
  chatTools?(): boolean;
  clientToolBridge?: Pick<
    ClientToolBridge,
    'createSessionGrant' | 'activateGrant' | 'revokeGrant' | 'releaseSessionGrant'
  >;
  /**
   * Internal: a lane for a provider's process-scoped read-only policy, or one connection's lane.
   */
  runtimeLane?: 'DEFAULT' | 'READ_ONLY' | 'CONNECTION';
  /**
   * Finds a connection's launch. A session on a connection other than the runtime's
   * system connection runs in a process of that connection's own; without a resolver it cannot
   * start, and nothing falls back to the system connection.
   */
  connectionResolver?: AgentConnectionResolver;
  /**
   * The adapter shipped with the app: run where no executable is named, in place of
   * discovery on PATH.
   */
  bundled?: BundledAcpRuntime;
  /** The one folder with the files that the person gave to a task. Its sessions may read it, and change nothing in it. */
  taskFilesFolder?(taskId: string): Promise<string>;
  /** The person's name for an attached file, which stands in every record in place of its path. */
  attachmentName?: AttachmentName;
  /** Internal: the connection a connection lane's processes run on. */
  connectionId?: string;
  /** How long a connection's sign-in waits for the person; ten minutes by default. */
  signInTimeoutMs?: number;
}

/** A runtime turn's end, with the connection refusal Claude gave it, if any. */
type AcpRuntimeTerminalEvent = Extract<AgentRuntimeTurnEvent, { type: 'TERMINAL' }> & {
  connectionRefusal?: AgentConnectionRefusalReason;
};

/** The connections a runtime remembers by session; each session keeps one to its end. */
const MAX_REMEMBERED_SESSION_CONNECTIONS = 4096;
/** What a Claude sign-in runs as its browser, so it opens none itself: main opens the address it prints. */
const NO_BROWSER_OPENER = '/usr/bin/true';

interface AcpClientToolGrant {
  grantId: string;
  providerGeneration: string;
  worktreeId: string;
  toolSet: ClientToolSet['id'];
  launch: ClientToolMcpLaunch;
}

/** A session that registers Task Monki's MCP server for one tool set. */
interface AcpClientToolContext {
  localSessionId: string;
  worktreeId: string;
  toolSet: ClientToolSet;
}

/** One connection's lane of an ACP runtime, as its pool keeps it. */
interface AcpConnectionLane extends ConnectionProcessLane {
  adapter: AcpRuntimeAdapter;
}

/**
 * First-class ACP runtime. Each instance owns one concrete provider profile;
 * no operation can fall through to another profile or model provider.
 */
export class AcpRuntimeAdapter implements AgentRuntimeAdapter {
  readonly descriptor;
  /** Sign-in, accounts and models of this runtime's connections, where it runs any. */
  readonly connections?: AgentRuntimeConnectionSupport;

  private supervisor?: AcpStdioSupervisor;
  private resolvedRuntime?: ResolvedAcpRuntime;
  private resolutionPromise?: Promise<ResolvedAcpRuntime>;
  private boundClient?: AcpRpcClient;
  private clientGeneration = 0;
  private boundClientGeneration = 0;
  private startupDispatch?: BufferedAcpStartupDispatch;
  private initializeResponse?: AcpInitializeResponse;
  /** What each connection's account has used of its limits, at the root for all its lanes. */
  private readonly usage = new Map<string, readonly AgentUsageWindow[]>();
  /** `effortsProbed`: each model's efforts were read in the discovery session, so a missing one is known. */
  private sessionModelCatalog?: { models: AcpDiscoveredModel[]; currentValue: string; effortsProbed?: true };
  private sessionModelDiscovery?: Promise<void>;
  private initialized = false;
  /** Initialization under way. No process starts before it ends: its recovery takes any it finds recorded for an earlier run's. */
  private initializing?: Promise<void>;
  /** The runtime's own adapter: settles once the last start of a process, in any of its lanes, came to its end. */
  private lastStart: Promise<void> = Promise.resolve();
  /** This lane's start while it waits for its turn or runs. */
  private nextStart?: { supervisor: AcpStdioSupervisor; running: Promise<RunningAcpAgent> };
  private nativeSessions = new Map<string, AcpNativeSessionState>();
  private models: AgentModel[];
  private preflightState: AgentPreflight;
  private inboundQueue: Promise<void> = Promise.resolve();
  private interruptTimers = new Map<string, NodeJS.Timeout>();
  private activePromptRunIds = new Set<string>();
  private provisionalProviderSessionIds = new Map<string, string>();
  private replayingProviderSessionIds = new Set<string>();
  private streamBuffers = new Map<string, AcpRunStreamBuffer>();
  /** Each running prompt's last tool call: text without a message id starts a new message after it. */
  private readonly lastToolCalls = new Map<string, string>();
  private runtimeOutputBuffers = new Map<string, AcpRuntimeOutputBuffer>();
  private activeRuntimePromptRunIds = new Set<string>();
  private readonly runtimeTurnListeners = new Set<
    (event: AgentRuntimeTurnEvent) => void
  >();
  private readonly interruptCompletionTimeoutMs: number;
  private configuredExecutable?: string;
  /** The person's own program that did not keep to the protocol as it started, until the runtime starts anew. */
  private refusedExecutable?: string;
  private runtimeReconfigurationPending = false;
  private runtimeResetTimer?: NodeJS.Timeout;
  /** Its processes are being ended by the app, which cuts the turns that still run. */
  private shuttingDown = false;
  private runtimeQuarantinePromise?: Promise<void>;
  private clientReplacementFence?: {
    serverInstanceId: string;
    tail: Promise<void>;
  };
  private runtimeSafetyFence?: Error;
  /** What this lane's output must never show: the host's credentials, and its connection's key. */
  private sensitiveValues: readonly string[];
  private readonly hostSensitiveValues: readonly string[];
  /** The kind of this lane's connection, known once its process was prepared. */
  private connectionKind?: ConnectionKind;
  /** Each connection's models, from its own process's last discovery. */
  private readonly connectionModels = new Map<string, AgentModel[]>();
  /** The version of the person's own Claude Code as last read, by its file and that file's time. */
  private ownClaudeCodeVersion?: { key: string; version?: string };
  /** The connection of each session asked about: fixed for a session's life. */
  private readonly sessionConnections = new Map<string, string | undefined>();
  private designSkillPack?: DesignSkillPack;
  private designSkillFailure?: string;
  private designSkillLoadAttempted = false;
  private readonly designToolGrants = new Map<string, AcpClientToolGrant>();
  private readonly readOnlyLane?: AcpRuntimeAdapter;
  private commands: ChatCommand[] = [];
  /** The adapter that runs this lane: the runtime's own for its read-only lane and its connection lanes. */
  private parentLane?: AcpRuntimeAdapter;
  /**
   * The lanes of the connections Task Monki signs in, each with its own process. The runtime's own
   * adapter keeps them; its own process is the system connection's.
   */
  private readonly connectionProcesses?: ConnectionProcesses<AcpConnectionLane>;
  /** When this lane's provider last sent anything: how long its process has been idle. */
  private providerActivityAt = Date.now();

  constructor(
    private readonly taskRuntime: TaskAgentRuntimeAccess,
    private readonly providerRuntime: AgentRuntimeStore,
    private readonly appEvents: AppEventBus,
    readonly profile: AcpRuntimeProfile,
    private readonly options: AcpRuntimeAdapterOptions
  ) {
    this.descriptor = profile.descriptor;
    this.hostSensitiveValues = sensitiveEnvironmentValues(
      profile.environmentPolicy,
      options.environment ?? process.env
    );
    this.sensitiveValues = this.hostSensitiveValues;
    this.interruptCompletionTimeoutMs =
      options.interruptCompletionTimeoutMs ?? INTERRUPT_COMPLETION_TIMEOUT_MS;
    this.configuredExecutable = normalizeExecutableOverride(options.executable);
    this.models = [defaultAcpModel(profile)];
    this.preflightState = {
      runtime: profile.descriptor,
      readiness: createRuntimeReadiness(
        'INITIALIZING',
        `${profile.descriptor.displayName} has not been initialized.`,
        { checks: { initialization: 'NOT_STARTED' } }
      ),
      capabilities: acpCapabilities(profile, { platform: process.platform }),
    };
    if (
      (options.runtimeLane ?? 'DEFAULT') !== 'READ_ONLY' &&
      readsInOwnProcess(profile)
    ) {
      this.readOnlyLane = new AcpRuntimeAdapter(
        taskRuntime,
        providerRuntime,
        appEvents,
        profile,
        {
          ...options,
          runtimeLane: 'READ_ONLY',
          designSkillRoot: undefined,
          // A process sandbox that denies every tool has no place for Task Monki's.
          ...(profile.readOnlyTurnPolicy?.kind === 'DEDICATED_PROCESS' ? { clientToolBridge: undefined } : {})
        }
      );
      this.readOnlyLane.parentLane = this;
      this.readOnlyLane.onRuntimeTurnEvent((event) => this.emitRuntimeTurnEvent(event));
    }
    if ((options.runtimeLane ?? 'DEFAULT') === 'DEFAULT' && (profile.connections || profile.ownLogin)) {
      this.connections = this.createConnectionSupport();
    }
    if ((options.runtimeLane ?? 'DEFAULT') === 'DEFAULT') {
      this.connectionProcesses = new ConnectionProcesses<AcpConnectionLane>({
        create: (connectionId) => this.createConnectionLane(connectionId),
        capacityError: () => new TurnCapacityError(
          `${profile.descriptor.displayName} runs at most ${MAX_CONNECTION_PROCESSES} connections' processes at once here, and each is at work. Try again when one of their turns ends.`
        ),
        reportStopFailure: (_connectionId, cause) => this.noteConnectionProcessStopFailure(cause)
      });
    }
  }

  /** The runtime's own adapter, which every lane of it reports to. */
  private runtimeRoot(): AcpRuntimeAdapter {
    let adapter: AcpRuntimeAdapter = this;
    while (adapter.parentLane) adapter = adapter.parentLane;
    return adapter;
  }

  /**
   * One connection's lane: the runtime's options, a process on the connection, and the runtime's
   * resolved executable, Design skills and turn events.
   */
  private createConnectionLane(connectionId: string): AcpConnectionLane {
    const adapter = new AcpRuntimeAdapter(
      this.taskRuntime,
      this.providerRuntime,
      this.appEvents,
      this.profile,
      {
        ...this.options,
        runtimeLane: 'CONNECTION',
        connectionId,
        executable: this.configuredExecutable,
        runtimeResolver: () => this.ensureResolvedRuntime()
      }
    );
    adapter.parentLane = this;
    // The runtime initialized and recovered its records; a lane only serves its connection.
    adapter.initialized = true;
    adapter.designSkillPack = this.designSkillPack;
    adapter.designSkillFailure = this.designSkillFailure;
    adapter.designSkillLoadAttempted = this.designSkillLoadAttempted;
    adapter.onRuntimeTurnEvent((event) => this.emitRuntimeTurnEvent(event));
    return {
      adapter,
      hasProcess: () => adapter.hasLiveProcess(),
      lastActivityAt: () => Math.max(
        adapter.providerActivityAt,
        adapter.readOnlyLane?.providerActivityAt ?? 0
      ),
      stopIdleProcess: () => adapter.stopIdleConnectionProcess(),
      isDisposable: () => adapter.isDisposableLane(),
      shutdown: () => adapter.shutdown()
    };
  }

  /**
   * The connection whose lane serves a session: its own, where that is not the runtime's system
   * connection. None where the runtime's own process serves it, or where this adapter keeps no lanes.
   */
  private laneFor(connectionId: string | undefined): string | undefined {
    if (!this.connectionProcesses) return undefined;
    return effectiveConnectionId(this.descriptor.id, connectionId) === systemConnectionId(this.descriptor.id)
      ? undefined
      : connectionId;
  }

  /**
   * The lane of a session by its local id, as `laneFor`. With turn `settings`, a turn on another
   * connection than its session's is refused: it starts a new session.
   */
  private async sessionLane(
    localSessionId: string,
    settings?: AgentExecutionSettings
  ): Promise<string | undefined> {
    if (!this.connectionProcesses) return undefined;
    const session = await this.providerRuntime.getSession(localSessionId);
    if (!session) return undefined;
    this.rememberSessionConnection(session.id, session.connectionId);
    this.assertTurnConnection(session, settings);
    return this.laneFor(session.connectionId);
  }

  private assertTurnConnection(
    session: Pick<AgentRuntimeSessionRecord, 'id' | 'connectionId'>,
    settings: AgentExecutionSettings | undefined
  ): void {
    // A turn that names no connection runs on its session's.
    if (settings?.connectionId === undefined) return;
    if (
      effectiveConnectionId(this.descriptor.id, settings.connectionId) !==
      effectiveConnectionId(this.descriptor.id, session.connectionId)
    ) {
      throw new Error(
        `A turn on another connection cannot continue session ${session.id}; it starts a new session.`
      );
    }
  }

  private rememberSessionConnection(sessionId: string, connectionId: string | undefined): void {
    if (this.sessionConnections.size >= MAX_REMEMBERED_SESSION_CONNECTIONS) this.sessionConnections.clear();
    this.sessionConnections.set(sessionId, connectionId);
  }

  /** A session's connection, read once from its record: it never changes. */
  private async sessionConnection(sessionId: string): Promise<string | undefined> {
    if (this.sessionConnections.has(sessionId)) return this.sessionConnections.get(sessionId);
    const session = await this.providerRuntime.getSession(sessionId);
    this.rememberSessionConnection(sessionId, session?.connectionId);
    return session?.connectionId;
  }

  /**
   * Runs `operation` on the connection's lane, when there is one to run it: a call that `starts` a
   * process makes the lane. Undefined when this adapter serves it itself.
   */
  private serveConnection<T>(
    connectionId: string | undefined,
    starts: boolean,
    operation: (lane: AcpRuntimeAdapter) => Promise<T>
  ): Promise<T> | undefined {
    if (connectionId === undefined || !this.connectionProcesses) return undefined;
    return this.connectionProcesses.serve(connectionId, starts, (lane) => operation(lane.adapter));
  }

  /**
   * Whether this lane owns records of a session on `connectionId`: a connection's lane its own
   * sessions'; the runtime's own adapter, and its read-only lane, every other session whose lane is
   * not kept now.
   */
  private ownsConnection(connectionId: string | undefined): boolean {
    const root = this.runtimeRoot();
    const lane = root.laneFor(connectionId);
    const own = this.options.connectionId;
    if (own !== undefined) return lane === own;
    return lane === undefined || !root.connectionProcesses?.has(lane);
  }

  /** `ownsConnection` for a session by its id, reading its connection only where a lane may own it. */
  private async ownsSessionLane(sessionId: string): Promise<boolean> {
    const root = this.runtimeRoot();
    if (this.options.connectionId === undefined && !root.connectionProcesses?.size) return true;
    return this.ownsConnection(await root.sessionConnection(sessionId));
  }

  /** Whether this process serves a chat's session: one that only reads runs in the read-only process, where the agent has one. */
  private ownsTaskSession(session: Pick<AgentSessionRecord, 'requestedSettings'> | undefined): boolean {
    const readOnly = session !== undefined && readsInOwnProcess(this.profile) && isAcpReadOnlySettings(session.requestedSettings);
    return readOnly === (this.options.runtimeLane === 'READ_ONLY');
  }

  /** The read-only process of a chat that only reads, where this adapter does not serve it itself. */
  private async readingLane(localSessionId: string, settings?: AgentExecutionSettings): Promise<AcpRuntimeAdapter | undefined> {
    if (!this.readOnlyLane) return undefined;
    const session = await this.taskRuntime.getAgentSession(localSessionId);
    const requestedSettings = settings ?? session?.requestedSettings;
    return session && requestedSettings && !this.ownsTaskSession({ requestedSettings }) ? this.readOnlyLane : undefined;
  }

  private ownsSharedRuntimeSessions(): boolean {
    return (
      this.options.runtimeLane === 'READ_ONLY' ||
      !readsInOwnProcess(this.profile)
    );
  }

  async initialize(): Promise<void> {
    if (this.runtimeSafetyFence) throw this.runtimeSafetyFence;
    if (this.initialized) {
      if (this.supervisor?.safetyFenceReason) {
        throw (
          new Error(
            `ACP runtime cannot restart because its previous shutdown was not confirmed: ${this.supervisor.safetyFenceReason}`
          )
        );
      }
      return this.initializing;
    }
    this.shuttingDown = false;
    this.initialized = true;
    this.initializing = this.initializeRuntime().finally(() => { this.initializing = undefined; });
    return this.initializing;
  }

  private async initializeRuntime(): Promise<void> {
    try {
      await this.prepareDesignSkillPack();
      await this.recoverPersistedRuntimeLosses();
      await this.readOnlyLane?.recoverPersistedRuntimeLosses();
      // Cold recovery is passive: advance persisted ambiguous runs to a
      // user-actionable reconciliation state without launching an ACP child,
      // attaching a session, or replaying a prompt. This must not depend on
      // the configured executable still being installed.
      await this.reconcile();
      const runtime = await this.ensureResolvedRuntime();
      this.setDiscoveryPreflight(runtime);
    } catch (cause) {
      this.initialized = false;
      throw cause;
    }
  }

  async preflight(): Promise<AgentPreflight> {
    try {
      const runtime = await this.ensureResolvedRuntime();
      await this.systemLaunchPreparation();
      if (
        !this.supervisor?.currentClient &&
        ![
          'FAILED',
          'INCOMPATIBLE',
          'AUTHENTICATION_REQUIRED',
          'ACCOUNT_UNSUPPORTED'
        ].includes(this.preflightState.readiness.status)
      ) {
        this.setDiscoveryPreflight(runtime);
      }
    } catch (cause) {
      if (cause instanceof AgentTooOldError) {
        // Not kept: an update ends it.
        return structuredClone({ ...this.preflightState, runtimeVersion: cause.foundVersion, oldestRuntimeVersion: cause.oldest, readiness: tooOldReadiness(this.descriptor, { version: cause.foundVersion, oldest: cause.oldest }) });
      }
      this.preflightState = {
        runtime: this.descriptor,
        readiness: acpFailureReadiness(this.profile, cause, this.sensitiveValues),
        capabilities: this.currentCapabilities(),
      };
    }
    return structuredClone(this.preflightState);
  }

  capabilities(): Promise<AgentRuntimeCapabilities> {
    return Promise.resolve(this.currentCapabilities());
  }

  async listModels(): Promise<AgentModel[]> {
    if (!this.initialized) await this.initialize();
    await this.ensureResolvedRuntime();
    this.refreshModels();
    return structuredClone(this.models);
  }

  async buildExecutionContext(
    input: BuildAgentRuntimeExecutionContextInput
  ): Promise<AgentExecutionContext> {
    const policy = requireAcpReadOnlyTurnPolicy(this.profile);
    const primaryCwd = path.resolve(input.primaryCwd);
    const readRoots = input.readRoots
      .map((root) => ({ ...root, canonicalPath: path.resolve(root.canonicalPath) }))
      .sort((left, right) => left.canonicalPath.localeCompare(right.canonicalPath));
    await assertDedicatedReadOnlyRoots(this.profile, [
      primaryCwd,
      ...readRoots.map((root) => root.canonicalPath)
    ]);
    const modelSettings = acpReadOnlyExecutionSettings(
      this.profile,
      input.modelSettings
    );
    assertAcpExecutionPolicy(this.profile, modelSettings);
    return {
      attestation: { status: 'ATTESTED' },
      primaryCwd,
      repositoryAccess: 'READ_ONLY',
      readRoots,
      managedAttachments: [],
      permissionProfileHash: acpReadOnlyProfileHash({
        runtimeId: this.descriptor.id,
        sessionId: input.sessionId,
        policyId: policy.policyId,
        primaryCwd,
        readRoots,
        modelSettings
      }),
      modelSettings,
      externalTools: {
        // The ACP process needs provider network access. No web, MCP, app, or
        // client tool is exposed by Task Monki for this turn.
        network: true,
        webSearch: 'disabled',
        mcpServers: false,
        apps: false,
        dynamicTools: false
      },
      clientOperationId: input.clientOperationId
    };
  }

  onRuntimeTurnEvent(listener: (event: AgentRuntimeTurnEvent) => void): () => void {
    this.runtimeTurnListeners.add(listener);
    return () => this.runtimeTurnListeners.delete(listener);
  }

  async discoverModels(): Promise<void> {
    if (this.sessionModelCatalog) return;
    if (!this.sessionModelDiscovery) {
      this.sessionModelDiscovery = this.discoverSessionModels().finally(() => {
        this.sessionModelDiscovery = undefined;
      });
    }
    await this.sessionModelDiscovery;
  }

  /**
   * Each model's efforts in a temporary session: the model selected in turn, and the efforts its
   * `thought_level` selector then offers, without a provider's own "default" sentinel. An agent can change its
   * list meanwhile, as OpenCode does once it has read its own again: the list in its last answer counts.
   */
  private async probeSessionModelEfforts(
    client: AcpRpcClient,
    state: AcpNativeSessionState,
    selectorId: string
  ): Promise<AcpDiscoveredModel[]> {
    let configOptions = state.configOptions;
    const listed = () => modelChoices(configOptions.find((option) => option.id === selectorId));
    // Each model's effort selector, or none where the agent no longer takes the model.
    const probed = new Map<string, AcpSessionConfigOption[] | undefined>();
    const { reviewingModeId } = this.profile;
    const reviews = new Map<string, boolean>();
    while (probed.size < MAX_PROBED_MODELS) {
      const model = listed().find(({ value }) => !probed.has(value));
      if (!model) break;
      if (configOptions.find((option) => option.id === selectorId)?.currentValue !== model.value) {
        try {
          const response = await this.requestBoundedMutation<unknown>(
            client,
            'session/set_config_option',
            { sessionId: state.sessionId, configId: selectorId, value: model.value },
            `The outcome of selecting ${model.value} in a temporary session could not be confirmed.`
          );
          configOptions = acknowledgedConfigOptions(response.result, selectorId, model.value);
        } catch (cause) {
          if (!(cause instanceof AcpRpcError) || cause.code !== JSON_RPC_INVALID_PARAMS) throw cause;
          probed.set(model.value, undefined);
          continue;
        }
      }
      if (reviewingModeId !== undefined) {
        const chosen = await this.chooseMode(client, state.sessionId, configOptions, reviewingModeId);
        configOptions = chosen.configOptions;
        reviews.set(model.value, chosen.modeId === reviewingModeId);
      }
      const thoughtLevel = reasoningSelector(configOptions);
      probed.set(model.value, thoughtLevel
        ? [{ ...thoughtLevel, options: flattenSelectOptions(thoughtLevel).filter((choice) => choice.value !== 'default') }]
        : []);
    }
    return listed().flatMap((model) => {
      const options = probed.get(model.value);
      return options ? [{ ...model, configOptions: options, ...(reviews.has(model.value) ? { reviews: reviews.get(model.value)! } : {}) }] : [];
    });
  }

  /**
   * Sets a session's mode by its mode option and says which mode it is in then. An agent can take another one than the
   * asked one: Claude accepts edits by itself where the model has no `auto`. Its answer names the mode that counts.
   */
  private async chooseMode(
    client: AcpRpcClient,
    sessionId: string,
    configOptions: AcpSessionConfigOption[],
    modeId: string
  ): Promise<{ configOptions: AcpSessionConfigOption[]; modeId?: string; raw?: AgentProtocolMessageReference }> {
    const option = configOptions.find((candidate) => candidate.type === 'select' && candidate.category === 'mode');
    const current = option?.type === 'select' ? option.currentValue : undefined;
    if (option?.type !== 'select' || current === modeId || !selectHasValue(option, modeId)) return { configOptions, ...(current === undefined ? {} : { modeId: current }) };
    try {
      const response = await this.requestBoundedMutation<unknown>(
        client,
        'session/set_config_option',
        { sessionId, configId: option.id, value: modeId },
        `The requested mode ${modeId} may have been applied.`
      );
      const next = parseConfigOptions(requireRecord(response.result, 'ACP config response').configOptions);
      const chosen = next?.find((candidate) => candidate.id === option.id)?.currentValue;
      if (!next || typeof chosen !== 'string') throw new Error('ACP config response did not name the resulting mode.');
      return { configOptions: next, modeId: chosen, raw: response.raw };
    } catch (cause) {
      // The agent refused, as Claude Code does where an organization turned the mode off: the session is as it was.
      if (cause instanceof AcpRpcError) return { configOptions, ...(current === undefined ? {} : { modeId: current }) };
      throw cause;
    }
  }

  usageWindows(connectionId: string): readonly AgentUsageWindow[] | undefined {
    return this.runtimeRoot().usage.get(connectionId);
  }

  private takeQuota(value: unknown): void {
    this.runtimeRoot().usage.set(this.options.connectionId ?? systemConnectionId(this.descriptor.id), acpUsageWindows(value, this.profile));
  }

  /** The agent reads its quota through a session, so it is asked while one is open. Without an answer nothing is known. */
  private async readQuota(client: AcpRpcClient): Promise<void> {
    if (!isRecord(this.initializeResponse?.agentCapabilities.quota)) return;
    await client.request('quota/status', {}, { timeoutMs: QUOTA_READ_TIMEOUT_MS }).then(({ result }) => this.takeQuota(result), () => undefined);
  }

  private async discoverSessionModels(): Promise<void> {
    if (!this.initialized) await this.initialize();
    const client = await this.ensureClient();
    const generation = this.boundClientGeneration;
    if (!this.initializeResponse?.agentCapabilities.sessionCapabilities?.close) {
      throw new Error(
        `${this.descriptor.displayName} cannot discover session models because it did not advertise session/close.`
      );
    }
    const created = await this.createNativeSession(this.options.cwd);
    const providerSessionId = created.state.sessionId;
    try {
      const modelOptions = created.state.configOptions.filter(
        (
          option
        ): option is Extract<AcpSessionConfigOption, { type: 'select' }> =>
          option.type === 'select' && option.category === 'model'
      );
      if (modelOptions.length !== 1) {
        throw new Error(
          `${this.descriptor.displayName} session did not expose one ACP model selector.`
        );
      }
      const selector = modelOptions[0]!;
      const models = modelChoices(selector);
      if (
        models.length === 0 ||
        !models.some((model) => model.value === selector.currentValue)
      ) {
        throw new Error(
          `${this.descriptor.displayName} returned an invalid ACP session model catalog.`
        );
      }
      // A session that offers an effort selector offers each model's own (Claude's differ by
      // model), so each is read here with its model selected: the picker offers it, and a turn
      // naming an effort its model lacks is refused before it changes anything in a session.
      // An agent with many providers' models shows the selector only for a model that has efforts.
      const effortsProbed = this.profile.defaultModelProvider === undefined ||
        reasoningSelector(created.state.configOptions) !== undefined;
      const catalogModels = effortsProbed
        ? await this.probeSessionModelEfforts(client, created.state, selector.id)
        : models;
      if (catalogModels.length === 0) {
        throw new Error(`${this.descriptor.displayName} took none of the models that it listed.`);
      }
      if (containsSensitiveProviderValue(catalogModels.map(({ value, name }) => ({ value, name })), this.sensitiveValues)) {
        this.noteSensitiveIdentifierOmission();
        throw new Error(
          `${this.descriptor.displayName} model catalog contained a value matching a runtime credential.`
        );
      }
      await this.readQuota(client);
      await this.requestBoundedMutation(
        client,
        'session/close',
        { sessionId: providerSessionId },
        `The outcome of closing temporary provider session ${providerSessionId} could not be confirmed.`
      );
      if (
        this.boundClient !== client ||
        this.boundClientGeneration !== generation
      ) {
        throw new Error(
          `${this.descriptor.displayName} model discovery completed for a superseded ACP process.`
        );
      }
      this.sessionModelCatalog = { models: catalogModels, currentValue: selector.currentValue, ...(effortsProbed ? { effortsProbed } : {}) };
      this.refreshModels();
      this.setConnectedPreflight();
      this.emitRuntimeUpdate();
    } catch (cause) {
      if (this.nativeSessions.has(providerSessionId)) {
        await this.quarantineRuntimeAfterAmbiguousMutation(
          'session/close',
          `Temporary provider session ${providerSessionId} could not be closed after model discovery.`
        );
      }
      this.setModelDiscoveryFailure(cause);
      throw cause;
    } finally {
      this.nativeSessions.delete(providerSessionId);
    }
  }

  private setModelDiscoveryFailure(cause: unknown): void {
    this.invalidateDiscoveredModelCatalogs();
    const classified = acpSessionFailureReadiness(
      this.profile,
      cause,
      this.preflightState.readiness.checks,
      true,
      this.sensitiveValues
    );
    const authenticationFailure =
      classified.status === 'AUTHENTICATION_REQUIRED' ||
      classified.status === 'ACCOUNT_UNSUPPORTED';
    const detail = this.redactProviderText(errorMessage(cause));
    this.preflightState = {
      ...this.preflightState,
      readiness: authenticationFailure
        ? classified
        : createRuntimeReadiness(
            'FAILED',
            `${this.descriptor.displayName} model discovery failed.`,
            {
              checks: {
                ...this.preflightState.readiness.checks,
                discovery: 'FOUND',
                compatibility: 'COMPATIBLE',
                initialization: 'INITIALIZED',
                modelCatalog: 'FAILED'
              },
              diagnostics: [
                ...acpRuntimeDiagnostics(
                  Boolean(this.initializeResponse?.authMethods.length)
                ),
                errorDiagnostic('MODEL_CATALOG_FAILED', 'MODEL_CATALOG', detail)
              ],
              nextAction: { kind: 'RETRY', label: 'Retry model discovery' }
            }
          ),
      capabilities: this.currentCapabilities()
    };
    this.emitRuntimeUpdate();
  }

  private setConnectedPreflight(): void {
    const initialize = this.initializeResponse;
    if (!initialize) {
      throw new Error(`${this.descriptor.displayName} lost its ACP initialize state.`);
    }
    const authenticationAdvertised = initialize.authMethods.length > 0;
    this.preflightState = {
      runtime: this.descriptor,
      readiness: createRuntimeReadiness(
        'DISCOVERED',
        'ACP v1 is connected. The first provider session will verify account and model access.',
        {
          summary: 'Connected; session pending',
          checks: {
            discovery: 'FOUND',
            compatibility: 'COMPATIBLE',
            initialization: 'INITIALIZED',
            authentication: authenticationAdvertised ? 'PROVIDER_MANAGED' : 'UNKNOWN',
            modelCatalog: this.sessionModelCatalog ? 'AVAILABLE' : 'UNKNOWN'
          },
          diagnostics: acpRuntimeDiagnostics(authenticationAdvertised)
            .concat(this.imageInputDiagnostics())
        }
      ),
      capabilities: this.currentCapabilities(),
      runtimeVersion:
        this.supervisor?.currentServer?.runtimeVersion ?? this.resolvedRuntime?.version,
      accountLabel:
        this.redactProviderText(initialize.agentInfo?.title ?? initialize.agentInfo?.name ?? '') ||
        undefined
    };
  }

  private imageInputDiagnostics(): AgentRuntimeDiagnostic[] {
    const initialize = this.initializeResponse;
    if (!initialize || this.models.length === 0) return [];
    const promptCapabilities = initialize.agentCapabilities.promptCapabilities;
    const runtimeVersion = this.resolvedRuntime?.version;
    const decisions = this.models.map((model) => ({
      model,
      support: acpImageInputSupport({
        profile: this.profile,
        promptCapabilities,
        runtimeVersion,
        modelId: model.model
      })
    }));
    const unavailable = decisions.filter(({ support }) => !support.enabled);
    const diagnostics: AgentRuntimeDiagnostic[] = [];
    if (unavailable.length > 0) {
      const reasons = unavailable
        .slice(0, 3)
        .map(({ support }) => support.unavailableReason)
        .filter((reason): reason is string => Boolean(reason));
      diagnostics.push(
        infoDiagnostic(
          'ACP_IMAGE_INPUT_UNQUALIFIED',
          'MODEL_CATALOG',
          `${unavailable.length} current ${this.descriptor.displayName} model${unavailable.length === 1 ? ' does' : 's do'} not support image input.`,
          `${reasons.join(' ')}${unavailable.length > reasons.length ? ` ${unavailable.length - reasons.length} more current models remain disabled.` : ''}`
        )
      );
    }
    return diagnostics;
  }

  async readNativeState(): Promise<import('../../../shared/agent').AgentJsonValue> {
    const liveSessions = [
      ...this.nativeSessions.values(),
      // Each connection lane's sessions.
      ...(this.connectionProcesses?.list() ?? []).flatMap((lane) => [...lane.adapter.nativeSessions.values()])
    ].flatMap((state) => {
      if (!isSafeProviderIdentifier(state.sessionId, this.sensitiveValues)) {
        this.noteSensitiveIdentifierOmission();
        return [];
      }
      if (hasUnsafeAcpActionableIdentifier(state, this.sensitiveValues)) {
        this.noteSensitiveIdentifierOmission();
      }
      return [sanitizeAcpNativeSession(state, this.sensitiveValues)];
    });
    return this.redactProviderValue(redactAcpNativeValue({
      protocol: { wireVersion: 1, schemaArtifactVersion: '1.19.0' },
      initialize: acpInitializeNativeView(this.initializeResponse, this.sensitiveValues),
      clientCapabilities: ACP_CLIENT_CAPABILITIES,
      sessions: liveSessions
    }));
  }

  async listSessionControls(): Promise<AgentSessionControlSet[]> {
    const connectionLanes = await Promise.all(
      (this.connectionProcesses?.list() ?? []).map((lane) => lane.adapter.listSessionControls())
    );
    const snapshot = await this.taskRuntime.snapshot();
    const own = snapshot.agentSessions
      .filter(
        (session) =>
          session.runtimeId === this.descriptor.id &&
          session.providerSessionId &&
          this.nativeSessions.has(session.providerSessionId)
      )
      .flatMap((session) => {
        const state = this.nativeSessions.get(session.providerSessionId!);
        if (!state) return [];
        const controls = acpSessionControlSet(
          session.id,
          state,
          this.sensitiveValues
        );
        if (!controls) {
          this.noteSensitiveIdentifierOmission();
          return [];
        }
        if (hasUnsafeAcpActionableIdentifier(state, this.sensitiveValues)) {
          this.noteSensitiveIdentifierOmission();
        }
        return [controls];
      });
    return [...own, ...connectionLanes.flat()];
  }

  async applySessionControl(input: {
    localSessionId: string;
    controlId: string;
    value: AgentSessionControlValue;
    revision: string;
  }): Promise<{
    native: import('../../../shared/agent').AgentJsonValue;
    controls: AgentSessionControlSet;
  }> {
    const served = this.serveConnection(
      await this.sessionLane(input.localSessionId),
      false,
      (lane) => lane.applySessionControl(input)
    );
    if (served) return served;
    const session = await this.requireSession(input.localSessionId);
    this.assertSessionOwnership(session);
    if (!session.providerSessionId) {
      throw new Error(`Agent session ${session.id} has no provider session ID.`);
    }
    const state = this.nativeSessions.get(session.providerSessionId);
    if (!state) {
      throw new Error(`ACP session ${session.providerSessionId} is not loaded.`);
    }
    const currentControls = acpSessionControlSet(
      session.id,
      state,
      this.sensitiveValues
    );
    if (!currentControls) {
      this.noteSensitiveIdentifierOmission();
      throw new Error('Provider session controls contain a sensitive operational identifier.');
    }
    if (input.revision !== currentControls.revision) {
      throw new Error(
        'Provider session controls changed before this update. Refresh and choose again.'
      );
    }
    const control = currentControls.controls.find(
      (candidate) => candidate.id === input.controlId
    );
    if (!control || !control.mutable) {
      throw new Error(`Provider session control ${input.controlId} is unavailable.`);
    }
    if (control.kind === 'BOOLEAN' && typeof input.value !== 'boolean') {
      throw new Error(`Provider session control ${input.controlId} requires a boolean value.`);
    }
    if (
      control.kind === 'SELECT' &&
      (typeof input.value !== 'string' ||
        !control.choices.some((choice) => choice.value === input.value))
    ) {
      throw new Error(`Provider session control ${input.controlId} received an invalid choice.`);
    }

    let native: import('../../../shared/agent').AgentJsonValue;
    if (input.controlId === 'mode') {
      native = await this.applyNativeSessionMode(session.id, input.value as string);
    } else if (input.controlId.startsWith('config:')) {
      ({ native } = await this.applyNativeSessionConfigOption(
        session.id,
        input.controlId.slice('config:'.length),
        input.value
      ));
    } else {
      throw new Error(`Unknown provider session control ${input.controlId}.`);
    }
    const updated = this.nativeSessions.get(session.providerSessionId);
    if (!updated) throw new Error(`ACP session ${session.providerSessionId} was unloaded.`);
    const updatedControls = acpSessionControlSet(
      session.id,
      updated,
      this.sensitiveValues
    );
    if (!updatedControls) {
      this.noteSensitiveIdentifierOmission();
      throw new Error('Updated provider controls contain a sensitive operational identifier.');
    }
    return {
      native: this.redactProviderValue(native),
      controls: updatedControls
    };
  }

  async configureRuntime(input: { executable?: string; options?: Readonly<Record<string, string>>; restart: boolean }): Promise<void> {
    if (this.readOnlyLane) {
      await this.readOnlyLane.configureRuntime(input);
    }
    await this.waitForRuntimeQuarantine();
    const executable = normalizeExecutableOverride(input.executable);
    const changed = executable !== this.configuredExecutable;
    this.configuredExecutable = executable;
    if (!changed && !input.restart) return;

    if (await this.hasUnsafeRuntimeWork()) {
      this.runtimeReconfigurationPending = true;
      this.preflightState = appendRuntimeDiagnostic(
        this.preflightState,
        warningDiagnostic(
          'RUNTIME_RESTART_REQUIRED',
          'CONFIGURATION',
          'The ACP executable change is saved and will be applied after the current provider turn reaches a definitive terminal state.'
        )
      );
      this.emitRuntimeUpdate();
      return;
    }
    await this.resetRuntimeForConfiguration();
    // Each connection's lane resolves the executable through this one, now reset.
    for (const lane of this.connectionProcesses?.list() ?? []) await lane.adapter.configureRuntime(input);
  }

  async resolveExecution(input: ResolveAgentExecution): Promise<ResolvedAgentExecution> {
    // The first use of an agent settles what an earlier start of the app left behind. Every turn passes here before it is
    // recorded and before a process runs, which would both count as left behind too.
    const root = this.runtimeRoot();
    await (root.initialized ? root.initializing : root.initialize());
    if (this.readOnlyLane && isAcpReadOnlySettings(input.settings)) {
      return this.readOnlyLane.resolveExecution(input);
    }
    const requestedSettings = normalizeAcpReadOnlyExecutionSettings(
      this.profile,
      input.settings
    );
    assertAcpExecutionPolicy(this.profile, requestedSettings);
    if (
      (requestedSettings.model &&
        !isSafeProviderIdentifier(requestedSettings.model, this.sensitiveValues)) ||
      (requestedSettings.modelProvider &&
        !isSafeProviderIdentifier(requestedSettings.modelProvider, this.sensitiveValues)) ||
      (requestedSettings.reasoningEffort &&
        !isSafeProviderIdentifier(requestedSettings.reasoningEffort, this.sensitiveValues))
    ) {
      throw new Error(
        'ACP rejected a model selection whose operational identifier matches a runtime credential.'
      );
    }
    await this.ensureResolvedRuntime();
    if (input.attachments.length > 0) await this.ensureClient();
    const requestedModel = requestedSettings.model;
    // The agent's own default names no provider, whichever serves it.
    const requestedProvider = requestedModel === this.profile.defaultModel && this.profile.defaultModelProvider === undefined
      ? undefined
      : requestedSettings.modelProvider;
    const authoritativeCatalog = this.sessionModelCatalog
      ? 'its ACP session model catalog'
      : undefined;
    const authoritativeModels = authoritativeCatalog
      ? this.models
      : undefined;
    const providerModels =
      authoritativeModels && requestedProvider
        ? authoritativeModels.filter(
            (candidate) => candidate.modelProvider === requestedProvider
          )
        : authoritativeModels ?? this.models;
    if (
      authoritativeCatalog &&
      requestedProvider &&
      providerModels.length === 0
    ) {
      throw new Error(
        `${this.descriptor.displayName} did not advertise model provider ${requestedProvider} in ${authoritativeCatalog}.`
      );
    }
    if (
      authoritativeCatalog &&
      requestedModel &&
      requestedModel !== 'default' &&
      !providerModels.some(
        (candidate) =>
          candidate.id === requestedModel || candidate.model === requestedModel
      )
    ) {
      throw new Error(
        `${this.descriptor.displayName} did not advertise model ${requestedModel} in ${authoritativeCatalog}.`
      );
    }
    let model =
      providerModels.find((candidate) => candidate.id === requestedModel) ??
      providerModels.find((candidate) => candidate.model === requestedModel) ??
      providerModels.find((candidate) => candidate.isDefault) ??
      providerModels[0];
    if (!model) throw new Error(`${this.descriptor.displayName} has no selectable model.`);
    if (
      requestedModel &&
      requestedModel !== model.id &&
      requestedModel !== model.model &&
      requestedModel !== 'default'
    ) {
      // ACP exposes model catalogs only after session setup. Preserve explicit
      // native values instead of rejecting a valid provider-specific choice.
      model = {
        ...model,
        ...acpModelIdentity(this.profile, acpModelValue(this.profile, { model: requestedModel, modelProvider: requestedProvider })),
        displayName: requestedModel,
        inputModalities: this.modelInputModalities(requestedModel),
        designSupport: acpDesignSupport({
          profile: this.profile,
          promptCapabilities:
            this.initializeResponse?.agentCapabilities.promptCapabilities,
          runtimeVersion: this.resolvedRuntime?.version,
          modelId: requestedModel
        }),
        isDefault: false,
        native: { source: 'explicit-runtime-setting' }
      };
    }
    assertAcpAttachmentsSupported({
      profile: this.profile,
      initialize: this.initializeResponse,
      runtimeVersion: this.resolvedRuntime?.version,
      model,
      attachments: input.attachments
    });
    const reasoningEffort = requestedSettings.reasoningEffort;
    if (
      reasoningEffort &&
      (this.sessionModelCatalog?.effortsProbed ||
        model.supportedReasoningEfforts.length > 0) &&
      !model.supportedReasoningEfforts.includes(reasoningEffort)
    ) {
      throw new Error(
        `${this.descriptor.displayName} model ${model.model} does not advertise reasoning effort ${reasoningEffort}.`
      );
    }
    const settings = normalizeAcpReadOnlyExecutionSettings(this.profile, {
      ...requestedSettings,
      runtimeId: this.descriptor.id,
      model: model.model,
      modelProvider: authoritativeCatalog ? model.modelProvider : requestedProvider ?? model.modelProvider,
      reasoningEffort
    });
    return { settings, model };
  }

  private async prepareAttachmentDelivery(input: {
    settings: AgentExecutionSettings;
    prompt: string;
    attachments: readonly AgentTurnAttachment[];
    picturesOnly?: boolean;
  }): Promise<PreparedAcpAttachmentDelivery> {
    const resolved = await this.resolveExecution({
      settings: input.settings,
      attachments: input.attachments
    });
    return prepareAcpAttachmentDelivery({
      profile: this.profile,
      initialize: this.initializeResponse,
      runtimeVersion: this.resolvedRuntime?.version,
      model: resolved.model,
      prompt: input.prompt,
      attachments: input.attachments,
      ...(input.picturesOnly ? { picturesOnly: true } : {})
    });
  }

  async createSession(input: CreateAgentSession): Promise<AgentSessionRecord> {
    const served = this.serveConnection(
      await this.sessionLane(input.localSessionId, input.settings),
      true,
      (lane) => lane.createSession(input)
    );
    if (served) return served;
    const reading = await this.readingLane(input.localSessionId, input.settings);
    if (reading) return reading.createSession(input);
    await this.waitForRuntimeQuarantine();
    const local = await this.requireSession(input.localSessionId);
    this.assertSessionOwnership(local);
    assertAcpTaskExecutionPolicy(this.profile, input.settings, this.options.runtimeLane);
    const provisionalProviderSessionId = this.provisionalProviderSessionIds.get(local.id);
    if (provisionalProviderSessionId) {
      const client = await this.ensureClient();
      let provisional = this.nativeSessions.get(provisionalProviderSessionId);
      if (!provisional) {
        await this.attachSession({
          localSessionId: local.id,
          providerSessionId: provisionalProviderSessionId
        });
        provisional = this.nativeSessions.get(provisionalProviderSessionId);
      }
      if (!provisional) {
        throw new AgentProviderSessionMissingError(
          'session/new',
          `ACP created session ${provisionalProviderSessionId}, but its native state could not be recovered.`
        );
      }
      return this.completeCreatedSession(local, provisional, input.settings, client);
    }
    if (local.providerSessionId) {
      return this.attachSession({
        localSessionId: local.id,
        providerSessionId: local.providerSessionId
      });
    }

    const created = await this.createNativeSession(
      input.worktreePath,
      this.designSessionContextForCreate(input, local),
      input.settings,
      local.standingRules,
      undefined,
      await this.taskFilesFolder(local)
    );
    return this.completeCreatedSession(
      local,
      created.state,
      input.settings,
      created.client,
      created.raw
    );
  }

  /**
   * The session's `_meta`: what its connection pins where a repository cannot override it, what its agent's sessions
   * all take, what keeps a session that only reads to its folder, and its standing rules.
   */
  private async sessionMeta(cwd: string, given: readonly string[], toolSet?: ClientToolSet, standingRules?: string, settings?: AgentExecutionSettings): Promise<{ _meta: Record<string, unknown> } | Record<string, never>> {
    const pinned = this.connectionSessionMeta();
    if (toolSet?.id === 'bot') {
      const { claudeCodeOptions, rulesMeta } = this.requireBotSession();
      const options = joinClaudeCodeOptions((pinned?.claudeCode as { options?: Record<string, unknown> } | undefined)?.options, this.profile.claudeCodeOptions, claudeCodeOptions);
      return { _meta: { ...pinned, claudeCode: { options }, ...(standingRules ? rulesMeta?.(standingRules) : {}) } };
    }
    const policy = settings && isAcpReadOnlySettings(settings) ? this.profile.readOnlyTurnPolicy : undefined;
    const reading = policy?.kind === 'SESSION_MODE' ? await policy.claudeCodeOptions?.({
      cwd, given, ...(toolSet ? { toolServer: toolSet.mcpServerName } : {}), environment: this.options.environment ?? process.env
    }) : undefined;
    const options = joinClaudeCodeOptions((pinned?.claudeCode as { options?: Record<string, unknown> } | undefined)?.options, this.profile.claudeCodeOptions, this.profile.claudeCodeGiven?.(given), reading);
    const meta = {
      ...pinned, ...(Object.keys(options).length ? { claudeCode: { options } } : {}),
      ...(standingRules ? this.profile.standingRulesMeta?.(standingRules) : {})
    };
    return Object.keys(meta).length ? { _meta: meta } : {};
  }

  private requireBotSession(): NonNullable<AcpRuntimeProfile['botSession']> {
    if (!this.profile.botSession) throw new Error(`${this.descriptor.displayName} cannot speak for a bot.`);
    return this.profile.botSession;
  }

  /** Whether the session was opened with the tools of a bot, which each of its turns needs. */
  private speaksForBot(sessionId: string): boolean {
    return this.designToolGrants.get(sessionId)?.toolSet === 'bot';
  }

  /** What a session of a task can read outside its folder: the files that the person gave to the task, also later ones. */
  private async taskFilesFolder(session: Pick<AgentSessionRecord, 'taskId'>): Promise<string[]> {
    const folder = await this.options.taskFilesFolder?.(session.taskId);
    return folder ? [folder] : [];
  }

  private connectionSessionMeta(): Record<string, unknown> | undefined {
    if (this.options.connectionId === undefined || !this.profile.connections?.launch.claudeCode) return undefined;
    if (!this.connectionKind) {
      throw new Error(`${this.descriptor.displayName} has not prepared this connection's process.`);
    }
    return claudeConnectionSessionMeta(this.connectionKind);
  }

  /**
   * What each launch of this lane's process takes: a connection's folder and key, read
   * again for every start, with its contract; and, on the bundled adapter, the Claude Code it runs.
   */
  private async prepareLaunch(): Promise<AcpLaunchPreparation> {
    const prepared = await this.prepareConnectionLaunch();
    const policy = this.options.runtimeLane === 'READ_ONLY' ? this.profile.readOnlyTurnPolicy : undefined;
    if (policy?.kind !== 'SESSION_MODE' || !policy.ownProcess) return prepared;
    return { ...prepared, launchEnvironment: { ...prepared.launchEnvironment, ...policy.ownProcess.environment } };
  }

  private async prepareConnectionLaunch(): Promise<AcpLaunchPreparation> {
    const connectionId = this.options.connectionId;
    if (connectionId === undefined) return this.systemLaunchPreparation();
    const launch = await this.resolveConnectionLaunch(connectionId);
    const prepared = await acpConnectionLaunch(this.profile, launch);
    this.connectionKind = prepared.kind;
    this.sensitiveValues = [...this.hostSensitiveValues, ...(prepared.sensitiveValues ?? [])];
    return this.withClaudeCode(prepared);
  }

  private systemLaunchPreparation(): Promise<AcpLaunchPreparation> {
    return this.withClaudeCode({});
  }

  /** The bundled adapter runs the Claude Code that `CLAUDE_CODE_EXECUTABLE` names; one named in its place finds its own. */
  private async withClaudeCode<T extends AcpLaunchPreparation>(preparation: T): Promise<T> {
    if (!(await this.ensureResolvedRuntime()).bundled) return preparation;
    const executable = (await this.newEnoughClaudeCode()) ?? this.options.bundled?.claudeCode();
    if (!executable) throw new AgentNotDownloadedError(this.descriptor);
    return { ...preparation, launchEnvironment: { ...preparation.launchEnvironment, CLAUDE_CODE_EXECUTABLE: executable } };
  }

  private async newEnoughClaudeCode(): Promise<string | undefined> {
    const own = await this.ownClaudeCode();
    return own?.version && compareAgentVersions(own.version, OLDEST_CLAUDE_CODE_VERSION) >= 0 ? own.executable : undefined;
  }

  /** The bundled adapter's Agent SDK, and Claude Code where the person has none that is new enough; another profile's program where none runs. */
  async missingPrograms(): Promise<ProgramName[]> {
    const { bundled } = this.options;
    if (this.configuredExecutable) return [];
    if (!bundled) {
      const missing = await this.ensureResolvedRuntime().then(() => false, (cause: unknown) => cause instanceof AgentNotDownloadedError);
      return missing && this.profile.program ? [this.profile.program] : [];
    }
    return [
      ...(bundled.sdk() ? [] : ['claude-agent-sdk' as const]),
      ...(bundled.claudeCode() || (await this.newEnoughClaudeCode()) ? [] : ['claude-code' as const])
    ];
  }

  private async resolveConnectionLaunch(connectionId: string): Promise<AgentConnectionLaunch> {
    const resolver = this.options.connectionResolver;
    const launch = resolver ? await resolver(connectionId) : undefined;
    if (!launch || launch.connectionId !== connectionId) {
      throw new Error(`${this.descriptor.displayName} has no connection ${connectionId} here.`);
    }
    return launch;
  }

  private async createNativeSession(
    cwd: string,
    design?: AcpClientToolContext,
    settings?: AgentExecutionSettings,
    standingRules?: string,
    /** The provider's session whose whole memory the new one starts with. */
    copyOf?: string,
    given: readonly string[] = []
  ): Promise<{
    client: AcpRpcClient;
    state: AcpNativeSessionState;
    raw: AgentProtocolMessageReference;
  }> {
    const method = copyOf ? 'session/fork' : 'session/new';
    const client = await this.ensureClient();
    const meta = await this.sessionMeta(cwd, given, design?.toolSet, standingRules, settings);
    const additionalDirectories = this.additionalDirectories(design, given);
    const mcpServers = design
      ? [await this.prepareDesignMcpServer(design)]
      : [];
    let response: AcpRpcResult<unknown>;
    try {
      response = await this.requestBoundedMutation(
        client,
        method,
        {
          ...(copyOf ? { sessionId: copyOf } : {}),
          cwd,
          mcpServers,
          ...(additionalDirectories.length ? { additionalDirectories } : {}),
          ...meta
        },
        'The provider may have created a session, but its identity was not confirmed.'
      );
    } catch (cause) {
      if (design) await this.releaseDesignToolGrantSafely(design.localSessionId);
      const error = mapMutationError(method, cause);
      this.setSessionFailurePreflight(error);
      throw this.sessionFailure(error);
    }
    let state: AcpNativeSessionState;
    try {
      const setup = parseNewSessionResponse(response.result);
      state = normalizeAcpOperationalSession({
        sessionId: setup.sessionId,
        modes: setup.modes ?? null,
        configOptions: setup.configOptions ?? []
      });
    } catch (cause) {
      const error = new AcpSessionContractError(
        method,
        `${this.descriptor.displayName} returned an invalid ACP ${method} response: ${errorMessage(cause)}`
      );
      await this.quarantineRuntimeAfterAmbiguousMutation(
        method,
        'The provider created an unreadable session, so this ACP process is incompatible and cannot be reused.'
      );
      this.setSessionFailurePreflight(error);
      throw error;
    }
    if (!isSafeProviderIdentifier(state.sessionId, this.sensitiveValues)) {
      const error = new AcpSessionContractError(
        method,
        'The ACP agent returned a session identifier matching a runtime credential.'
      );
      await this.quarantineRuntimeAfterAmbiguousMutation(
        method,
        'The provider created a session whose identifier cannot be persisted safely.'
      );
      this.setSessionFailurePreflight(error);
      throw error;
    }
    this.nativeSessions.set(state.sessionId, state);
    return { client, state, raw: response.raw };
  }

  private async completeCreatedSession(
    local: AgentSessionRecord,
    initialState: AcpNativeSessionState,
    settings: AgentExecutionSettings,
    client: AcpRpcClient,
    raw?: AgentProtocolMessageReference
  ): Promise<AgentSessionRecord> {
    let state = initialState;
    this.provisionalProviderSessionIds.set(local.id, state.sessionId);
    const initialObservedSettings = this.projectObservedSettings(state, settings);
    let initialStored: AgentSessionRecord;
    try {
      // Persist provider ownership before issuing follow-up configuration
      // mutations. A failed mode/model update can then resume this exact
      // session instead of creating an orphan or duplicating it on retry.
      initialStored = await this.taskRuntime.updateAgentSession(local.id, {
        providerSessionId: state.sessionId,
        status: 'NOT_LOADED',
        requestedSettings: settings,
        observedSettings: initialObservedSettings,
        lastAttachedAt: new Date().toISOString()
      }, acpRuntimeOperationId('session/create-ownership', local.id, state.sessionId));
    } catch (cause) {
      const ambiguity = new AgentMutationAmbiguousError(
        'session/new',
        `ACP created session ${state.sessionId}, but Task Monki could not persist its ownership: ${errorMessage(cause)}`
      );
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/new',
        `Provider session ${state.sessionId} was created, but its ownership was not durably recorded.`
      );
      throw ambiguity;
    }
    if (raw) {
      try {
        await this.recordSettingsObservation(
          initialStored,
          'THREAD_START_RESPONSE',
          initialObservedSettings,
          raw,
          'ACP session/new reported the provider-selected state before Task Monki applied requested session configuration.'
        );
      } catch (cause) {
        await this.quarantineRuntimeAfterAmbiguousMutation(
          'session/new',
          `Provider session ${state.sessionId} was created, but its initial observed state was not durably recorded.`
        );
        throw new AgentMutationAmbiguousError(
          'session/new',
          `ACP created session ${state.sessionId}, but Task Monki could not persist its initial observed state: ${errorMessage(cause)}`
        );
      }
    }
    this.emitRuntimeUpdate();
    const applied = await this.applyRequestedNativeSettings(client, state, this.sessionNativeSettings(local, settings));
    state = applied.state;
    const observedSettings = this.projectObservedSettings(state, settings);
    let stored: AgentSessionRecord;
    try {
      stored = await this.taskRuntime.updateAgentSession(local.id, {
        status: 'IDLE',
        requestedSettings: settings,
        observedSettings,
        lastAttachedAt: new Date().toISOString()
      }, acpRuntimeOperationId('session/create-configured', local.id, state.sessionId, observedSettings));
      await this.recordSettingsObservation(
        stored,
        'TASK_MONKI_RESOLUTION',
        observedSettings,
        applied.finalMutationResponse,
        applied.finalMutationResponse
          ? 'Task Monki projected the requested ACP settings after the provider acknowledged the final session configuration mutation. The cited response is mutation evidence, not a provider settings observation.'
          : 'Task Monki resolved the requested ACP settings after session setup without a provider settings response.'
      );
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/configure',
        `Provider session ${state.sessionId} was configured, but its observed state was not durably recorded.`
      );
      throw new AgentMutationAmbiguousError(
        'session/configure',
        `ACP configured session ${state.sessionId}, but Task Monki could not persist its observed state: ${errorMessage(cause)}`
      );
    }
    this.provisionalProviderSessionIds.delete(local.id);
    this.refreshModels();
    this.setOperationalPreflight(state);
    this.emitRuntimeUpdate();
    return stored;
  }

  async warmSession(localSessionId: string): Promise<boolean> {
    const connectionId = await this.sessionLane(localSessionId);
    if (connectionId !== undefined && this.connectionProcesses) {
      return this.connectionProcesses.warm(connectionId, async (lane) => { await lane.adapter.warmOwnSession(localSessionId); });
    }
    await this.warmOwnSession(localSessionId);
    return true;
  }

  /** Its process up, and the session loaded in it where the provider has one for it yet. */
  private async warmOwnSession(localSessionId: string): Promise<void> {
    const reading = await this.readingLane(localSessionId);
    if (reading) return reading.warmOwnSession(localSessionId);
    await this.waitForRuntimeQuarantine();
    const session = await this.requireSession(localSessionId);
    this.assertSessionOwnership(session);
    if (session.providerSessionId && !this.nativeSessions.has(session.providerSessionId)) {
      await this.attachSession({ localSessionId: session.id, providerSessionId: session.providerSessionId });
    } else {
      await this.ensureClient();
    }
  }

  async attachSession(ref: AgentSessionRef): Promise<AgentSessionRecord> {
    const served = this.serveConnection(
      await this.sessionLane(ref.localSessionId),
      true,
      (lane) => lane.attachSession(ref)
    );
    if (served) return served;
    const reading = await this.readingLane(ref.localSessionId);
    if (reading) return reading.attachSession(ref);
    await this.waitForRuntimeQuarantine();
    const session = await this.requireSession(ref.localSessionId);
    this.assertSessionOwnership(session);
    const providerSessionId = ref.providerSessionId ?? session.providerSessionId;
    if (!providerSessionId) {
      throw new AgentProviderSessionMissingError(
        'session/attach',
        `ACP session ${session.id} has no provider session ID.`
      );
    }
    if (!isSafeProviderIdentifier(providerSessionId, this.sensitiveValues)) {
      this.noteSensitiveIdentifierOmission();
      throw new Error(
        'The persisted ACP session identifier matches a runtime credential and cannot be attached safely.'
      );
    }
    const existing = this.nativeSessions.get(providerSessionId);
    if (existing) {
      const stored = await this.taskRuntime.updateAgentSession(session.id, {
        providerSessionId,
        status: 'IDLE',
        observedSettings: this.projectObservedSettings(
          existing,
          session.requestedSettings
        ),
        lastAttachedAt: new Date().toISOString()
      }, acpRuntimeOperationId('session/attach-loaded', session.id, providerSessionId));
      this.provisionalProviderSessionIds.delete(session.id);
      this.setOperationalPreflight(existing);
      this.emitRuntimeUpdate();
      return stored;
    }

    const loaded = await this.loadNativeSession(
      providerSessionId,
      session.worktreePath,
      await this.designSessionContextForAttach(session),
      session.requestedSettings,
      session.standingRules,
      await this.taskFilesFolder(session)
    );
    const { state, response } = loaded;
    const observedSettings = this.projectObservedSettings(
      state,
      session.requestedSettings
    );
    const stored = await this.taskRuntime.updateAgentSession(session.id, {
      providerSessionId,
      status: 'IDLE',
      materialized: true,
      observedSettings,
      lastAttachedAt: new Date().toISOString()
    }, acpProtocolOperationId('session/attach', response.raw, session.id, providerSessionId));
    this.provisionalProviderSessionIds.delete(session.id);
    await this.recordSettingsObservation(
      stored,
      'THREAD_RESUME_RESPONSE',
      observedSettings,
      response.raw
    );
    this.setOperationalPreflight(state);
    this.emitRuntimeUpdate();
    return stored;
  }

  private async loadNativeSession(
    providerSessionId: string,
    cwd: string,
    design?: AcpClientToolContext,
    settings?: AgentExecutionSettings,
    standingRules?: string,
    given: readonly string[] = []
  ): Promise<{
    client: AcpRpcClient;
    state: AcpNativeSessionState;
    method: 'session/resume' | 'session/load';
    response: AcpRpcResult<unknown>;
  }> {
    const client = await this.ensureClient();
    const capabilities = this.initializeResponse?.agentCapabilities;
    const method = capabilities?.sessionCapabilities?.resume
      ? 'session/resume'
      : capabilities?.loadSession
        ? 'session/load'
        : undefined;
    if (!method) {
      throw new AgentProviderSessionMissingError(
        'session/attach',
        `${this.descriptor.displayName} advertised neither ACP session/resume nor session/load.`
      );
    }
    const meta = await this.sessionMeta(cwd, given, design?.toolSet, standingRules, settings);
    const additionalDirectories = this.additionalDirectories(design, given);
    const mcpServers = design
      ? [await this.prepareDesignMcpServer(design)]
      : [];
    let response: AcpRpcResult<unknown>;
    if (method === 'session/load') this.replayingProviderSessionIds.add(providerSessionId);
    try {
      response = await this.requestBoundedMutation(
        client,
        method,
        {
          sessionId: providerSessionId,
          cwd,
          mcpServers,
          ...(additionalDirectories.length ? { additionalDirectories } : {}),
          ...meta
        },
        `The outcome of loading provider session ${providerSessionId} could not be confirmed.`
      );
    } catch (cause) {
      if (design) await this.releaseDesignToolGrantSafely(design.localSessionId);
      if (acpSessionIsGone(cause)) throw new AgentProviderSessionMissingError(method, `${this.descriptor.displayName} no longer has this session.`);
      const error = mapMutationError(method, cause);
      this.setSessionFailurePreflight(error);
      throw this.sessionFailure(error);
    } finally {
      // session/load streams historical session/update records before its
      // response. Drain already-enqueued updates while the replay guard is set
      // so history cannot be mistaken for output from a live run.
      await this.inboundQueue;
      this.replayingProviderSessionIds.delete(providerSessionId);
    }
    let state: AcpNativeSessionState;
    try {
      const setup = parseSessionSetupResponse(response.result);
      state = normalizeAcpOperationalSession({
        sessionId: providerSessionId,
        modes: setup.modes ?? null,
        configOptions: setup.configOptions ?? []
      });
    } catch (cause) {
      const error = new AcpSessionContractError(
        method,
        `${this.descriptor.displayName} returned an invalid ACP ${method} response: ${errorMessage(cause)}`
      );
      await this.quarantineRuntimeAfterAmbiguousMutation(
        method,
        `Provider session ${providerSessionId} could not be authoritatively loaded from the response.`
      );
      this.setSessionFailurePreflight(error);
      throw error;
    }
    this.nativeSessions.set(providerSessionId, state);
    return { client, state, method, response };
  }

  async releaseSession(ref: AgentSessionRef): Promise<void> {
    const served = this.serveConnection(
      await this.sessionLane(ref.localSessionId),
      false,
      (lane) => lane.releaseSession(ref)
    );
    if (served) return served;
    const reading = await this.readingLane(ref.localSessionId);
    if (reading) return reading.releaseSession(ref);
    const runtimeSession = await this.providerRuntime.getSession(ref.localSessionId);
    if (runtimeSession && isAcpReadOnlyRuntimeSession(runtimeSession, this.profile)) {
      if (this.readOnlyLane) {
        await this.readOnlyLane.releaseSession(ref);
        return;
      }
      await this.waitForRuntimeQuarantine();
      await this.inboundQueue;
      await this.releaseRuntimeSession(runtimeSession, ref.providerSessionId);
      return;
    }
    await this.waitForRuntimeQuarantine();
    // A terminal run projection can become visible before its serialized
    // inbound handler finishes the corresponding session update. Drain that
    // queue so release state cannot be overwritten by a late terminal write.
    await this.inboundQueue;
    const session = await this.requireSession(ref.localSessionId);
    this.assertSessionOwnership(session);
    const snapshot = await this.taskRuntime.snapshot();
    const activeRun = snapshot.runs.find(
      (run) => run.sessionId === session.id && ACTIVE_RUN_STATUSES.includes(run.status)
    );
    if (activeRun) {
      throw new Error(
        `Cannot release ACP session ${session.id} while run ${activeRun.id} is ${activeRun.status}.`
      );
    }
    const pendingInteraction = snapshot.interactionRequests.find(
      (interaction) =>
        interaction.sessionId === session.id &&
        ['PENDING', 'RESPONDING'].includes(interaction.status)
    );
    if (pendingInteraction) {
      throw new Error(
        `Cannot release ACP session ${session.id} while interaction ${pendingInteraction.id} is ${pendingInteraction.status}.`
      );
    }

    const providerSessionId =
      ref.providerSessionId ??
      session.providerSessionId ??
      this.provisionalProviderSessionIds.get(session.id);
    await this.releaseDesignToolGrantSafely(session.id);
    const heldHere = this.holdsSession(session.id, providerSessionId);
    const client = this.supervisor?.currentClient;
    const supportsClose = Boolean(
      this.initializeResponse?.agentCapabilities.sessionCapabilities?.close
    );
    if (
      providerSessionId &&
      client &&
      supportsClose &&
      this.nativeSessions.has(providerSessionId)
    ) {
      await this.requestBoundedMutation(
        client,
        'session/close',
        { sessionId: providerSessionId },
        `The outcome of closing provider session ${providerSessionId} could not be confirmed.`
      );
    }
    if (providerSessionId) {
      this.nativeSessions.delete(providerSessionId);
      this.replayingProviderSessionIds.delete(providerSessionId);
    }
    for (const [localSessionId, provisionalProviderSessionId] of
      this.provisionalProviderSessionIds) {
      if (
        localSessionId === session.id ||
        provisionalProviderSessionId === providerSessionId
      ) {
        this.provisionalProviderSessionIds.delete(localSessionId);
      }
    }
    await this.taskRuntime.updateAgentSession(
      session.id,
      { status: 'NOT_LOADED' },
      acpRuntimeOperationId(
        'session/release',
        session.id,
        providerSessionId,
        session.updatedAt,
        this.supervisor?.currentServer?.id
      )
    );
    this.refreshModels();
    this.emitRuntimeUpdate();
    if (heldHere) await this.stopUnusedRuntimeProcess();
  }

  private async releaseRuntimeSession(
    initialSession: AgentRuntimeSessionRecord,
    requestedProviderSessionId?: string
  ): Promise<void> {
    const activeRun = await this.providerRuntime.getActiveRunForSession(initialSession.id);
    if (activeRun) {
      throw new Error(
        `Cannot release ACP runtime session ${initialSession.id} while run ${activeRun.id} is ${activeRun.status}.`
      );
    }
    const providerSessionId =
      requestedProviderSessionId ?? initialSession.providerSessionId;
    const heldHere = this.holdsSession(initialSession.id, providerSessionId);
    const client = this.supervisor?.currentClient;
    const supportsClose = Boolean(
      this.initializeResponse?.agentCapabilities.sessionCapabilities?.close
    );
    if (
      providerSessionId &&
      client &&
      supportsClose &&
      this.nativeSessions.has(providerSessionId)
    ) {
      try {
        await this.requestBoundedMutation(
          client,
          'session/close',
          { sessionId: providerSessionId },
          `The outcome of closing provider session ${providerSessionId} could not be confirmed.`
        );
      } catch (cause) {
        throw runtimeDeliveryErrorForAcp('session/close', cause);
      }
    }
    if (providerSessionId) {
      this.nativeSessions.delete(providerSessionId);
      this.replayingProviderSessionIds.delete(providerSessionId);
    }
    const session =
      (await this.providerRuntime.getSession(initialSession.id)) ?? initialSession;
    await this.updateRuntimeSession(
      session.id,
      {
        status: 'NOT_LOADED'
      },
      acpRuntimeOperationId(
        'runtime/session-release',
        session.id,
        providerSessionId,
        session.recordRevision
      )
    );
    this.refreshModels();
    this.emitRuntimeUpdate();
    if (heldHere) await this.stopUnusedRuntimeProcess();
  }

  /**
   * Whether this process holds the session, loaded or being created: only then does releasing it
   * leave the process unused. A session of a lane that is gone (its launch failed, or its idle
   * process stopped) falls to the runtime's own adapter, whose process never held it.
   */
  private holdsSession(localSessionId: string, providerSessionId: string | undefined): boolean {
    return (providerSessionId !== undefined && this.nativeSessions.has(providerSessionId)) ||
      this.provisionalProviderSessionIds.has(localSessionId);
  }

  async releaseTask(taskId: string): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    const sessions = snapshot.agentSessions.filter(
      (session) => session.runtimeId === this.descriptor.id && session.taskId === taskId
    );
    for (const session of sessions) {
      await this.releaseSession({
        localSessionId: session.id,
        providerSessionId: session.providerSessionId
      });
    }
  }

  async readSession(ref: AgentSessionRef): Promise<AgentSessionSnapshot> {
    const session = await this.requireSession(ref.localSessionId);
    this.assertSessionOwnership(session);
    const snapshot = await this.taskRuntime.snapshot();
    return {
      session,
      runs: snapshot.runs
        .filter((run) => run.sessionId === session.id)
        .map((run) => ({ id: run.id, providerTurnId: run.providerTurnId, status: run.status }))
    };
  }

  async startRuntimeTurn(
    input: StartAgentRuntimeTurn
  ): Promise<StartedAgentRuntimeTurn> {
    this.assertTurnConnection(input.session, input.executionContext.modelSettings);
    const served = this.serveConnection(this.laneFor(input.session.connectionId), true, (lane) => lane.startRuntimeTurn(input));
    if (served) return served;
    if (this.readOnlyLane) return this.readOnlyLane.startRuntimeTurn(input);
    await this.waitForRuntimeQuarantine();
    const policy = requireAcpReadOnlyTurnPolicy(this.profile);
    if (
      input.run.sessionId !== input.session.id ||
      input.session.runtimeId !== this.descriptor.id ||
      !isAcpReadOnlyRuntimeSession(input.session, this.profile) ||
      input.executionContext.attestation.status !== 'ATTESTED' ||
      input.executionContext.repositoryAccess !== 'READ_ONLY' ||
      input.executionContext.managedAttachments.length > 0 ||
      !input.executionContext.externalTools.network ||
      input.executionContext.externalTools.webSearch !== 'disabled' ||
      input.executionContext.externalTools.mcpServers ||
      input.executionContext.externalTools.apps ||
      input.executionContext.externalTools.dynamicTools
    ) {
      throw new Error('ACP runtime turn ownership does not match its durable session.');
    }
    const expectedSettings = acpReadOnlyExecutionSettings(
      this.profile,
      input.executionContext.modelSettings
    );
    const expectedHash = acpReadOnlyProfileHash({
      runtimeId: this.descriptor.id,
      sessionId: input.session.id,
      policyId: policy.policyId,
      primaryCwd: input.executionContext.primaryCwd,
      readRoots: input.executionContext.readRoots,
      modelSettings: expectedSettings
    });
    if (expectedHash !== input.executionContext.permissionProfileHash) {
      throw new Error('ACP read-only policy does not match the attested execution context.');
    }
    let attachmentDelivery: PreparedAcpAttachmentDelivery;
    try {
      assertAgentTurnAttachmentSelection(
        input.run.attachmentSelection,
        input.attachments
      );
      attachmentDelivery = await this.prepareAttachmentDelivery({
        settings: expectedSettings,
        prompt: input.prompt,
        attachments: input.attachments
      });
    } catch (cause) {
      throw runtimeDeliveryErrorForAcp('ACP attachment preparation', cause);
    }
    let materialized: Awaited<ReturnType<AcpRuntimeAdapter['materializeRuntimeSession']>>;
    try {
      materialized = await this.materializeRuntimeSession(
        input.session,
        expectedSettings,
        input.run.id,
        input.executionContext.readRoots.flatMap((root) => root.kind === 'GIVEN_FILES' ? [root.canonicalPath] : [])
      );
    } catch (cause) {
      // No prompt was sent: a provider that refused the session, or a process that never started,
      // runs no turn. Only a request it may have taken without answering stays ambiguous.
      throw cause instanceof AgentRuntimeDeliveryError ? cause : runtimeDeliveryErrorForAcp('ACP session setup', cause);
    }
    const server = this.supervisor?.currentServer;
    if (!server || materialized.client.serverInstanceId !== server.id) {
      throw new AgentRuntimeDeliveryError(
        'NOT_DELIVERED',
        'The ACP process changed before the read-only prompt could start.'
      );
    }

    this.activePromptRunIds.add(input.run.id);
    this.activeRuntimePromptRunIds.add(input.run.id);
    let started: ReturnType<AcpRpcClient['startMutation']> extends Promise<infer Value>
      ? Value
      : never;
    try {
      started = await materialized.client.startMutation<unknown>(
        'session/prompt',
        {
          sessionId: materialized.state.sessionId,
          prompt: [...(input.session.providerSessionId ? [] : this.readingNote(expectedSettings)).map(wordsForTheAgent), ...attachmentDelivery.prompt]
        },
        { timeoutMs: null }
      );
    } catch (cause) {
      this.activePromptRunIds.delete(input.run.id);
      this.activeRuntimePromptRunIds.delete(input.run.id);
      throw runtimeDeliveryErrorForAcp('session/prompt', cause);
    }
    void started.response.catch(() => undefined);
    const providerTurnId = `${server.id}:${String(started.requestId)}`;
    const startedAt = new Date().toISOString();
    const attachmentSubmissions = completeAttachmentSubmissions(
      attachmentDelivery.submissionCandidates,
      { kind: 'client-request', id: String(started.requestId) },
      startedAt
    );
    try {
      const currentSession =
        (await this.providerRuntime.getSession(input.session.id)) ?? materialized.session;
      await this.providerRuntime.updateSession(
        currentSession.id,
        currentSession.recordRevision,
        {
          providerSessionId: materialized.state.sessionId,
          status: 'ACTIVE',
          materialized: true,
          requestedSettings: expectedSettings,
          observedSettings: this.projectObservedSettings(
            materialized.state,
            expectedSettings
          ),
          lastAttachedAt: startedAt
        },
        `acp-runtime-session-active:${input.run.id}`
      );
      const currentRun = (await this.providerRuntime.getRun(input.run.id)) ?? input.run;
      await this.providerRuntime.updateRun(
        currentRun.id,
        currentRun.recordRevision,
        {
          serverInstanceId: server.id,
          providerTurnId,
          status: 'RUNNING',
          delivery: 'ACKNOWLEDGED',
          ...(attachmentSubmissions.length > 0 ? { attachmentSubmissions } : {}),
          lastEventAt: startedAt
        },
        `acp-runtime-turn-acknowledged:${input.run.id}`
      );
      await this.supervisor?.markRunning();
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/prompt',
        `ACP accepted read-only prompt ${providerTurnId}, but Task Monki could not persist its ownership.`
      );
      throw new AgentRuntimeDeliveryError(
        'AMBIGUOUS',
        `ACP accepted prompt ${providerTurnId}, but Task Monki could not persist its acknowledgement: ${errorMessage(cause)}`,
        { cause }
      );
    }
    void started.response.then(
      (response) =>
        this.enqueueInbound(() => this.finalizeRuntimePrompt(input.run.id, response)),
      (error) =>
        this.enqueueInbound(() => this.failRuntimePrompt(input.run.id, error))
    );
    return {
      serverInstanceId: server.id,
      providerSessionId: materialized.state.sessionId,
      providerTurnId,
      ...(attachmentSubmissions.length > 0 ? { attachmentSubmissions } : {}),
      startedAt
    };
  }

  async interruptRuntimeTurn(input: {
    session: AgentRuntimeSessionRecord;
    run: AgentRuntimeRunRecord;
  }): Promise<void> {
    const served = this.serveConnection(
      this.laneFor(input.session.connectionId),
      false,
      (lane) => lane.interruptRuntimeTurn(input)
    );
    if (served) return served;
    if (this.readOnlyLane) return this.readOnlyLane.interruptRuntimeTurn(input);
    if (
      input.run.sessionId !== input.session.id ||
      !input.session.providerSessionId ||
      !input.run.providerTurnId ||
      !this.activeRuntimePromptRunIds.has(input.run.id)
    ) {
      throw new AgentRuntimeDeliveryError(
        'NOT_DELIVERED',
        'ACP interruption requires the current acknowledged read-only turn.'
      );
    }
    const client = this.supervisor?.currentClient;
    const server = this.supervisor?.currentServer;
    if (!client || !server || server.id !== input.run.serverInstanceId) {
      throw new AgentRuntimeDeliveryError(
        'AMBIGUOUS',
        'The ACP process that owns this turn is no longer available.'
      );
    }
    try {
      await client.notify('session/cancel', {
        sessionId: input.session.providerSessionId
      });
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/cancel',
        `Cancellation delivery could not be confirmed for read-only run ${input.run.id}.`
      );
      throw new AgentRuntimeDeliveryError(
        'AMBIGUOUS',
        `ACP cancellation delivery is ambiguous: ${errorMessage(cause)}`,
        { cause }
      );
    }
    this.armRuntimeInterruptDeadline(input.run.id, input.run.providerTurnId);
  }

  private async materializeRuntimeSession(
    initialSession: AgentRuntimeSessionRecord,
    settings: AgentExecutionSettings,
    runId: string,
    given: readonly string[]
  ): Promise<{
    client: AcpRpcClient;
    session: AgentRuntimeSessionRecord;
    state: AcpNativeSessionState;
  }> {
    let session =
      (await this.providerRuntime.getSession(initialSession.id)) ?? initialSession;
    let client: AcpRpcClient;
    let state: AcpNativeSessionState;
    let providerCreated = false;
    if (session.providerSessionId && this.nativeSessions.has(session.providerSessionId)) {
      client = await this.ensureClient();
      state = this.nativeSessions.get(session.providerSessionId)!;
    } else if (session.providerSessionId && this.canLoadNativeSession()) {
      const loaded = await this.loadNativeSession(
        session.providerSessionId,
        session.executionContext.primaryCwd,
        undefined,
        settings,
        undefined,
        given
      );
      client = loaded.client;
      state = loaded.state;
    } else if (session.providerSessionId) {
      throw new AgentRuntimeDeliveryError(
        'NOT_DELIVERED',
        'The provider cannot resume this session. Start a new conversation to continue.'
      );
    } else {
      const created = await this.createNativeSession(
        session.executionContext.primaryCwd,
        undefined,
        settings,
        undefined,
        undefined,
        given
      );
      client = created.client;
      state = created.state;
      providerCreated = true;
    }
    try {
      if (
        session.providerSessionId !== state.sessionId ||
        session.status === 'NOT_MATERIALIZED'
      ) {
        session = await this.providerRuntime.updateSession(
          session.id,
          session.recordRevision,
          {
            providerSessionId: state.sessionId,
            status: 'NOT_LOADED',
            materialized: false,
            requestedSettings: settings,
            observedSettings: this.projectObservedSettings(state, settings),
            lastAttachedAt: new Date().toISOString()
          },
          `acp-runtime-session-ownership:${session.id}:${state.sessionId}`
        );
      }
    } catch (cause) {
      if (providerCreated) {
        await this.quarantineRuntimeAfterAmbiguousMutation(
          'session/new',
          `Provider session ${state.sessionId} was created, but its owner was not persisted.`
        );
      }
      throw new AgentRuntimeDeliveryError(
        providerCreated ? 'AMBIGUOUS' : 'NOT_DELIVERED',
        `Task Monki could not persist ACP session ownership: ${errorMessage(cause)}`,
        { cause }
      );
    }

    const applied = await this.applyRequestedNativeSettings(client, state, settings);
    state = applied.state;
    const policy = requireAcpReadOnlyTurnPolicy(this.profile);
    if (
      policy.kind === 'SESSION_MODE' &&
      state.modes?.currentModeId !== policy.modeId
    ) {
      throw new Error(
        `${this.descriptor.displayName} did not apply its required ${policy.modeId} read-only mode.`
      );
    }
    session =
      (await this.providerRuntime.getSession(session.id)) ?? session;
    session = await this.providerRuntime.updateSession(
      session.id,
      session.recordRevision,
      {
        providerSessionId: state.sessionId,
        status: 'IDLE',
        materialized: true,
        requestedSettings: settings,
        observedSettings: this.projectObservedSettings(state, settings),
        lastAttachedAt: new Date().toISOString()
      },
      `acp-runtime-session-read-only:${runId}:${policy.policyId}`
    );
    this.setOperationalPreflight(state);
    this.emitRuntimeUpdate();
    return { client, session, state };
  }

  private canLoadNativeSession(): boolean {
    const capabilities = this.initializeResponse?.agentCapabilities;
    return Boolean(capabilities?.sessionCapabilities?.resume || capabilities?.loadSession);
  }

  async startTurn(input: StartAgentTurn): Promise<AgentTurn> {
    const served = this.serveConnection(await this.sessionLane(input.session.localSessionId, input.settings), true, (lane) => lane.startTurn(input));
    if (served) return served;
    const reading = await this.readingLane(input.session.localSessionId, input.settings);
    if (reading) return reading.startTurn(input);
    await this.waitForRuntimeQuarantine();
    let session = await this.requireSession(input.session.localSessionId);
    this.assertSessionOwnership(session);
    const run = await this.taskRuntime.getRun(input.localRunId);
    if (!run || run.sessionId !== session.id) {
      throw new Error('ACP turn does not belong to the selected session.');
    }
    const attachments = input.attachments ?? [];
    assertAgentTurnAttachmentSelection(run.attachmentSelection, attachments);
    const settings = withChosenMode(this.descriptor.id, input.settings ?? session.requestedSettings, session.requestedSettings);
    assertAcpTaskExecutionPolicy(this.profile, settings, this.options.runtimeLane);
    if (isAcpReadOnlySettings(settings)) await assertDedicatedReadOnlyRoots(this.profile, [session.worktreePath]);
    const toolSet = this.toolSetFor(input.mode);
    const profileInstructions = this.profileInstructions(input);
    const ofBot = toolSet?.id === 'bot';
    const before = await this.isFirstTurn(session.id, input.localRunId) ? [
      ...(!(ofBot ? this.requireBotSession().rulesMeta : this.profile.standingRulesMeta) && session.standingRules ? [session.standingRules] : []),
      ...(ofBot ? [] : this.readingNote(settings))
    ] : [];
    const attachmentDelivery = await this.prepareAttachmentDelivery({
      settings,
      prompt: profileInstructions
        ? `${profileInstructions}\n\nTask Monki Design request:\n${input.prompt}`
        : input.prompt,
      attachments,
      picturesOnly: ofBot
    });
    if (!session.providerSessionId) {
      session = await this.createSession({
        runtimeId: this.descriptor.id,
        localSessionId: session.id,
        taskId: session.taskId,
        iterationId: session.iterationId,
        worktreeId: session.worktreeId,
        worktreePath: session.worktreePath,
        mode: input.mode,
        instructionProfile: input.instructionProfile,
        settings
      });
    } else if (!this.nativeSessions.has(session.providerSessionId)) {
      // Provider session IDs survive process restarts, but the new ACP process
      // must explicitly resume/load the conversation before receiving a turn.
      session = await this.attachSession({
        localSessionId: session.id,
        providerSessionId: session.providerSessionId
      });
    }
    if (!session.providerSessionId) throw new Error('ACP session setup did not return an ID.');
    const competing = await this.taskRuntime.getActiveRunForSession(session.id);
    if (competing && competing.id !== input.localRunId && ACTIVE_RUN_STATUSES.includes(competing.status)) {
      throw new Error(`ACP session ${session.id} already has active run ${competing.id}.`);
    }

    let client = await this.ensureClient();
    // A quarantine can begin after the initial native-session check but before
    // the client is acquired. Never submit a prompt on a relaunched process
    // until that process has authoritatively resumed or loaded the session.
    if (!this.nativeSessions.has(session.providerSessionId)) {
      session = await this.attachSession({
        localSessionId: session.id,
        providerSessionId: session.providerSessionId
      });
      client = await this.ensureClient();
    }
    const providerSessionId = session.providerSessionId;
    if (!providerSessionId) throw new Error('ACP session setup did not return an ID.');
    if (toolSet) {
      const server = this.supervisor?.currentServer;
      const grant = this.designToolGrants.get(session.id);
      if (!server) throw new Error('ACP runtime is not ready.');
      if (!grant || grant.providerGeneration !== server.id || grant.toolSet !== toolSet.id) {
        const loaded = await this.loadNativeSession(
          providerSessionId,
          session.worktreePath,
          { localSessionId: session.id, worktreeId: session.worktreeId, toolSet },
          session.requestedSettings,
          session.standingRules,
          await this.taskFilesFolder(session)
        );
        client = loaded.client;
      }
    }
    const nativeState = this.nativeSessions.get(providerSessionId);
    if (!nativeState) {
      throw new Error(`ACP session ${session.providerSessionId} is not loaded.`);
    }
    const applied = await this.applyRequestedNativeSettings(client, nativeState, this.sessionNativeSettings(session, settings));
    const observedSettings = this.projectObservedSettings(applied.state, settings);
    try {
      session = await this.taskRuntime.updateAgentSession(session.id, {
        requestedSettings: settings,
        observedSettings,
        lastAttachedAt: new Date().toISOString()
      }, acpRuntimeOperationId(
        'session/turn-settings',
        input.localRunId,
        session.id,
        nativeState.sessionId,
        observedSettings
      ));
      await this.recordSettingsObservation(
        session,
        'TASK_MONKI_RESOLUTION',
        observedSettings,
        applied.finalMutationResponse,
        'Task Monki re-applied and durably recorded explicit ACP session settings immediately before prompt submission.'
      );
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/configure',
        `Provider session ${nativeState.sessionId} was configured for a turn, but its resulting state was not durably recorded.`
      );
      throw new AgentMutationAmbiguousError(
        'session/configure',
        `ACP configured session ${nativeState.sessionId} for a turn, but Task Monki could not persist the resulting state: ${errorMessage(cause)}`
      );
    }
    const server = this.supervisor?.currentServer;
    if (!server) throw new Error('ACP runtime is not ready.');
    await this.taskRuntime.updateRun(input.localRunId, {
      serverInstanceId: server.id,
      status: 'STARTING',
      lastEventAt: new Date().toISOString()
    }, acpRuntimeOperationId('turn/send-intent', input.localRunId, server.id));
    await this.activateDesignToolGrant(run, server.id);

    let started;
    this.activePromptRunIds.add(input.localRunId);
    try {
      started = await client.startMutation<unknown>('session/prompt', {
        sessionId: session.providerSessionId,
        prompt: [...before.map(wordsForTheAgent), ...attachmentDelivery.prompt]
      }, { timeoutMs: null });
    } catch (cause) {
      this.activePromptRunIds.delete(input.localRunId);
      await this.revokeDesignToolGrantSafely({ ...run, serverInstanceId: server.id });
      throw mapMutationError('session/prompt', cause);
    }
    // The agent may reject immediately while durable run acknowledgement is
    // still being written. Attach a rejection observer now; the authoritative
    // terminal handler is registered below after persistence succeeds.
    void started.response.catch(() => undefined);
    const providerTurnId = `${server.id}:${String(started.requestId)}`;
    const submittedAt = new Date().toISOString();
    const attachmentSubmissions = completeAttachmentSubmissions(
      attachmentDelivery.submissionCandidates,
      { kind: 'client-request', id: String(started.requestId) },
      submittedAt
    );
    try {
      await this.taskRuntime.updateRun(input.localRunId, {
        providerTurnId,
        serverInstanceId: server.id,
        status: 'RUNNING',
        ...(attachmentSubmissions.length > 0 ? { attachmentSubmissions } : {}),
        lastEventAt: submittedAt
      }, acpRuntimeOperationId('turn/acknowledged', input.localRunId, providerTurnId, server.id));
      await this.taskRuntime.updateAgentSession(session.id, {
        status: 'ACTIVE',
        materialized: true,
        requestedSettings: settings,
        lastAttachedAt: submittedAt
      }, acpRuntimeOperationId('session/turn-active', session.id, providerTurnId, server.id));
      await this.supervisor?.markRunning();
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/prompt',
        `Task Monki could not persist acknowledgement for prompt ${providerTurnId}.`
      );
      throw new AgentMutationAmbiguousError(
        'session/prompt',
        `ACP accepted prompt request ${providerTurnId}, but Task Monki could not persist the acknowledgement: ${errorMessage(cause)}`
      );
    }

    void started.response.then(
      (response) =>
        this.enqueueInbound(() =>
          this.finalizePrompt({ ...run, serverInstanceId: server.id }, response)
        ),
      (error) =>
        this.enqueueInbound(() =>
          this.handlePromptFailure(
            { ...run, serverInstanceId: server.id },
            error
          )
        )
    );
    return { localRunId: input.localRunId, providerTurnId };
  }

  /** The commands and skills the agent named last, in whichever of its sessions. */
  async listCommands(ref: AgentSessionRef): Promise<ChatCommand[]> {
    const served = this.serveConnection(await this.sessionLane(ref.localSessionId), false, (lane) => lane.listCommands(ref));
    if (served) return served;
    return this.commands;
  }

  private readingNote(settings: AgentExecutionSettings): string[] {
    const note = isAcpReadOnlySettings(settings) ? unloadedInstructionsNote(this.profile) : undefined;
    return note ? [note] : [];
  }

  private async isFirstTurn(sessionId: string, runId: string): Promise<boolean> {
    return !(await this.taskRuntime.snapshot()).runs.some((run) => run.sessionId === sessionId && run.id !== runId && run.providerTurnId);
  }

  /** Gives the running turn a message for its next step. The agent says that it took it, and ends the turn only after it answered it. */
  async steerTurn(input: SteerAgentTurn): Promise<void> {
    const served = this.serveConnection(await this.sessionLane(input.session.localSessionId), false, (lane) => lane.steerTurn(input));
    if (served) return served;
    const reading = await this.readingLane(input.session.localSessionId);
    if (reading) return reading.steerTurn(input);
    const session = await this.requireSession(input.session.localSessionId);
    const run = await this.taskRuntime.getActiveRunForSession(session.id);
    const client = this.supervisor?.currentClient;
    if (!client || !session.providerSessionId || !run || run.providerTurnId !== input.providerTurnId || !this.activePromptRunIds.has(run.id)) {
      throw new Error('The agent does not work on this turn any more.');
    }
    let response: AcpRpcResult<unknown>;
    try {
      response = await client.requestMutation('_session/steering', {
        sessionId: session.providerSessionId,
        prompt: [{ type: 'text', text: input.prompt }],
        _meta: { steering: { idleBehavior: 'promptRequired' } }
      });
    } catch (cause) {
      throw mapMutationError('_session/steering', cause);
    }
    const outcome = isRecord(response.result) ? response.result.outcome : undefined;
    if (outcome !== 'injected') throw new Error('The agent finished before it could take the message.');
    await this.recordRunActivity(run, 'session/steered', response.raw);
  }

  /** Starts a session with the whole memory of another one, which goes on as before. */
  async forkSession(input: ForkAgentSession): Promise<AgentSessionRecord> {
    const served = this.serveConnection(await this.sessionLane(input.sourceSession.localSessionId, input.settings), true, (lane) => lane.forkSession(input));
    if (served) return served;
    const reading = await this.readingLane(input.localSessionId, input.settings);
    if (reading) return reading.forkSession(input);
    await this.waitForRuntimeQuarantine();
    const [source, target] = await Promise.all([this.requireSession(input.sourceSession.localSessionId), this.requireSession(input.localSessionId)]);
    this.assertSessionOwnership(source);
    this.assertSessionOwnership(target);
    assertAcpTaskExecutionPolicy(this.profile, input.settings, this.options.runtimeLane);
    await this.ensureClient();
    if (!this.profile.copiesSessions || !this.initializeResponse?.agentCapabilities.sessionCapabilities?.fork || !source.providerSessionId) {
      throw new Error(`${this.descriptor.displayName} cannot copy a session.`);
    }
    // ACP copies a session to its end alone, so nothing may stand behind the turn the copy ends with.
    const runs = (await this.taskRuntime.snapshot()).runs.filter((run) => run.sessionId === source.id && run.mode !== 'SUBAGENT' && run.providerTurnId);
    const last = runs.reduce<RunRecord | undefined>((latest, run) => (!latest || run.startedAt > latest.startedAt ? run : latest), undefined);
    if (!last || ACTIVE_RUN_STATUSES.includes(last.status) || (input.throughProviderTurnId && last.providerTurnId !== input.throughProviderTurnId)) {
      throw new Error(`${this.descriptor.displayName} can copy a session only as it is after its last turn.`);
    }
    const created = await this.createNativeSession(target.worktreePath, undefined, input.settings, target.standingRules, source.providerSessionId, await this.taskFilesFolder(target));
    return this.completeCreatedSession(target, created.state, input.settings, created.client, created.raw);
  }

  /** Ends the program of the session, whose turns end with it. The next turn starts it again. */
  async endSessionProcess(ref: AgentSessionRef): Promise<void> {
    const served = this.serveConnection(await this.sessionLane(ref.localSessionId), false, (lane) => lane.endSessionProcess(ref));
    if (served) return served;
    const reading = await this.readingLane(ref.localSessionId);
    if (reading) return reading.endSessionProcess(ref);
    await this.quarantineRuntimeGeneration('The person ended the agent.', true);
  }

  async interruptTurn(input: InterruptAgentTurn): Promise<void> {
    const served = this.serveConnection(
      await this.sessionLane(input.session.localSessionId),
      false,
      (lane) => lane.interruptTurn(input)
    );
    if (served) return served;
    const reading = await this.readingLane(input.session.localSessionId);
    if (reading) return reading.interruptTurn(input);
    const session = await this.requireSession(input.session.localSessionId);
    this.assertSessionOwnership(session);
    if (!session.providerSessionId) throw new Error('ACP session is not materialized.');
    const run = await this.taskRuntime.getRunByProviderTurnId(this.descriptor.id, input.providerTurnId);
    if (!run || run.sessionId !== session.id) {
      throw new Error('ACP turn does not belong to the selected session.');
    }
    await this.revokeDesignToolGrantSafely(run);
    const client = this.supervisor?.currentClient;
    const server = this.supervisor?.currentServer;
    if (!client || !server || server.id !== run.serverInstanceId) {
      this.activePromptRunIds.delete(run.id);
      await this.taskRuntime.updateAgentSession(
        run.sessionId,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId('session/interrupt-runtime-missing', run.sessionId, run.id)
      );
      throw new AgentMutationAmbiguousError(
        'session/cancel',
        'The ACP process that owns this turn is no longer available; cancellation delivery cannot be confirmed.'
      );
    }
    if (run.status !== 'INTERRUPTING') {
      await this.taskRuntime.updateRun(run.id, {
        status: 'INTERRUPTING',
        lastEventAt: new Date().toISOString()
      }, acpRuntimeOperationId('turn/interrupt-intent', run.id, input.providerTurnId));
    }
    try {
      await client.notify('session/cancel', { sessionId: session.providerSessionId });
      await this.cancelPendingInteractions(run, client);
    } catch (cause) {
      await this.staleRunInteractions(
        run,
        `ACP cancellation is ambiguous: ${errorMessage(cause)}`
      ).catch(() => undefined);
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/cancel',
        `Cancellation delivery could not be confirmed for run ${run.id}.`
      );
      throw new AgentMutationAmbiguousError(
        'session/cancel',
        `ACP cancellation delivery is ambiguous: ${errorMessage(cause)}`
      );
    }
    this.armInterruptDeadline(run.id);
  }

  async respondToInteraction(input: AgentInteractionResponse): Promise<void> {
    const served = this.serveConnection(
      await this.sessionLane(input.interaction.sessionId),
      false,
      (lane) => lane.respondToInteraction(input)
    );
    if (served) return served;
    const reading = await this.readingLane(input.interaction.sessionId);
    if (reading) return reading.respondToInteraction(input);
    await this.enqueueInbound(() => this.respondToInteractionInOrder(input));
  }

  private async respondToInteractionInOrder(
    input: AgentInteractionResponse
  ): Promise<void> {
    const interaction = input.interaction;
    if (interaction.status !== 'RESPONDING') {
      throw new Error(`ACP interaction ${interaction.id} must be RESPONDING.`);
    }
    const client = this.supervisor?.currentClient;
    const server = this.supervisor?.currentServer;
    if (!client || !server || server.id !== interaction.serverInstanceId) {
      throw new Error('ACP interaction belongs to a prior runtime process.');
    }
    const method = isAcpPermissionInteraction(interaction)
      ? 'session/request_permission'
      : 'elicitation/create';
    const result = interaction.type === 'COMMAND_APPROVAL'
      ? {
          outcome: permissionOutcomeForDecision(
            providerOptions(interaction),
            input.decision as AgentCommandApprovalDecision
          )
        }
      : interaction.type === 'PERMISSION_APPROVAL'
        ? {
            outcome: acpReadPermissionOutcome(
              await this.journaledPermissionOptions(interaction),
              interaction.request as AgentPermissionApprovalRequest,
              input.decision as AgentPermissionApprovalDecision
            )
          }
        : mapAcpElicitationResponse(
            interaction.type,
            interaction.request,
            input.decision
          );
    let responseEvidencePersisted = false;
    let responseRaw: AgentProtocolMessageReference;
    try {
      responseRaw = await client.respond(
        interaction.providerRequestId,
        result,
        async (raw) => {
          await this.taskRuntime.transitionInteractionRequest(interaction.id, 'RESPONDING', {
            status: 'RESPONDING',
            responseRawMessage: raw
          }, acpProtocolOperationId('interaction/response-sent', raw, interaction.id));
          responseEvidencePersisted = true;
        }
      );
    } catch (cause) {
      if (responseEvidencePersisted) {
        await this.quarantineRuntimeAfterAmbiguousMutation(
          method,
          `Interaction response delivery could not be confirmed for interaction ${interaction.id}.`
        );
        throw new AgentMutationAmbiguousError(
          method,
          `ACP interaction response delivery is ambiguous after durable submission: ${errorMessage(cause)}`
        );
      }
      throw cause;
    }
    let resolved: InteractionRequestRecord;
    try {
      resolved = await this.taskRuntime.transitionInteractionRequest(
        interaction.id,
        'RESPONDING',
        {
          status: interactionTerminalStatus(input.decision),
          responseRawMessage: responseRaw,
          resolution: result,
          resolvedAt: new Date().toISOString()
        },
        acpProtocolOperationId('interaction/response-acknowledged', responseRaw, interaction.id)
      );
    } catch (cause) {
      // The provider has consumed the response. Fence its generation before
      // any recovery I/O can yield, so a concurrent terminal response cannot
      // make this locally ambiguous mutation appear successful.
      this.invalidateBoundClient(client);
      const reason =
        `The provider accepted interaction ${interaction.id}, but local completion persistence failed.`;
      const ambiguity = new AgentMutationAmbiguousError(
        method,
        `ACP interaction response was delivered, but local completion persistence failed: ${errorMessage(cause)}`
      );
      const recoveryFailures: unknown[] = [];
      const run = await this.taskRuntime.getRun(interaction.runId).catch((failure) => {
        recoveryFailures.push(failure);
        return undefined;
      });
      if (run) {
        await this.staleRunInteractions(run, reason).catch((failure) => {
          recoveryFailures.push(failure);
        });
      }
      await this.quarantineRuntimeAfterAmbiguousMutation(
        method,
        reason,
        false
      ).catch((failure) => {
        recoveryFailures.push(failure);
      });
      if (recoveryFailures.length > 0) {
        throw new AggregateError(
          [ambiguity, ...recoveryFailures],
          'ACP interaction response was ambiguous and safe recovery was incomplete.'
        );
      }
      throw ambiguity;
    }
    this.emitInteractionUpdate(resolved);
    await this.resumeAfterInteractionResolution(resolved, responseRaw);
  }

  private async resumeAfterInteractionResolution(
    interaction: InteractionRequestRecord,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    if (
      snapshot.interactionRequests.some(
        (candidate) =>
          candidate.runId === interaction.runId &&
          candidate.sessionId === interaction.sessionId &&
          candidate.serverInstanceId === interaction.serverInstanceId &&
          ['PENDING', 'RESPONDING'].includes(candidate.status)
      )
    ) {
      return;
    }
    const run = snapshot.runs.find((candidate) => candidate.id === interaction.runId);
    if (
      run?.status === 'AWAITING_APPROVAL' ||
      run?.status === 'AWAITING_USER_INPUT'
    ) {
      await this.taskRuntime.applyTaskRuntimeEvent(
        createDomainEvent({
          type: 'AGENT_INTERACTION_RESOLVED',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          interactionRequestId: interaction.id,
          source: 'provider',
          payload: {
            type: interaction.type,
            status: interaction.status,
            resumeConfirmed: true
          }
        }),
        acpProtocolOperationId('event/interaction-resolved', raw, run.id, interaction.id)
      );
    }
    const session = snapshot.agentSessions.find(
      (candidate) => candidate.id === interaction.sessionId
    );
    if (
      session?.status === 'AWAITING_APPROVAL' ||
      session?.status === 'AWAITING_USER_INPUT'
    ) {
      await this.taskRuntime.updateAgentSession(
        session.id,
        { status: 'ACTIVE' },
        acpProtocolOperationId('session/interaction-resolved', raw, session.id, interaction.id)
      );
    }
  }

  async reconcile(): Promise<AgentReconciliationResult> {
    const results = [await this.reconcileOwnProcesses()];
    // Each connection's lane reconciles its own records.
    for (const lane of this.connectionProcesses?.list() ?? []) {
      results.push(await lane.adapter.reconcileOwnProcesses());
    }
    return mergeReconciliations(results);
  }

  /** This lane's records and its read-only lane's: what a quarantine of its process reconciles. */
  private async reconcileOwnProcesses(): Promise<AgentReconciliationResult> {
    const results = [await this.reconcileCurrentLane()];
    if (this.readOnlyLane) results.push(await this.readOnlyLane.reconcileCurrentLane());
    return mergeReconciliations(results);
  }

  private async reconcileCurrentLane(): Promise<AgentReconciliationResult> {
    const recoveryRequiredSessionIds = new Set<string>();
    const reconciledSessionIds = new Set<string>();
    const runtimeRuns = this.ownsSharedRuntimeSessions()
      ? await this.providerRuntime.getRunsRequiringRecovery({
          runtimeId: this.descriptor.id
        })
      : [];
    const runtimeSessionIds = new Set<string>();
    for (let run of runtimeRuns) {
      const session = await this.providerRuntime.getSession(run.sessionId);
      if (!session || !isAcpReadOnlyRuntimeSession(session, this.profile)) continue;
      if (!this.ownsConnection(session.connectionId)) continue;
      runtimeSessionIds.add(session.id);
      if (
        run.status === 'RECOVERY_REQUIRED' &&
        run.recoveryState === 'REQUIRES_USER_ACTION'
      ) {
        recoveryRequiredSessionIds.add(run.sessionId);
        continue;
      }
      if (
        run.serverInstanceId === this.supervisor?.currentServer?.id &&
        this.activeRuntimePromptRunIds.has(run.id)
      ) {
        reconciledSessionIds.add(run.sessionId);
        continue;
      }
      const reason =
        'ACP has no prompt-status read method. Task Monki will not replay an ambiguous read-only prompt.';
      run = await this.updateRuntimeRun(
        run.id,
        {
          status: 'RECOVERY_REQUIRED',
          delivery: run.delivery === 'SENDING' ? 'AMBIGUOUS' : run.delivery,
          recoveryState: 'REQUIRES_USER_ACTION',
          terminalReason: reason,
          lastEventAt: new Date().toISOString()
        },
        acpRuntimeOperationId(
          'runtime/reconciled',
          run.id,
          run.status,
          run.serverInstanceId
        )
      );
      const currentSession = await this.providerRuntime.getSession(run.sessionId);
      if (currentSession && currentSession.status !== 'NOT_LOADED') {
        await this.updateRuntimeSession(
          currentSession.id,
          { status: 'NOT_LOADED' },
          acpRuntimeOperationId('runtime/session-reconciled', currentSession.id, run.id)
        );
      }
      recoveryRequiredSessionIds.add(run.sessionId);
      this.emitRuntimeTurnEvent({
        type: 'RECOVERY_REQUIRED',
        runId: run.id,
        providerTurnId: run.providerTurnId,
        reason,
        observedAt: new Date().toISOString()
      });
    }

    const runs = await this.taskRuntime.getRunsRequiringRecovery({ runtimeId: this.descriptor.id });
    for (const run of runs) {
      if (runtimeSessionIds.has(run.sessionId)) continue;
      if (!this.ownsTaskSession(await this.taskRuntime.getAgentSession(run.sessionId))) continue;
      const runSession = await this.providerRuntime.getSession(run.sessionId);
      if (!this.ownsConnection(runSession?.connectionId)) continue;
      if (
        run.status === 'RECOVERY_REQUIRED' &&
        run.recoveryState === 'REQUIRES_USER_ACTION'
      ) {
        recoveryRequiredSessionIds.add(run.sessionId);
        if (run.serverInstanceId !== this.supervisor?.currentServer?.id) this.emitTurnLost(run);
        continue;
      }
      if (
        run.serverInstanceId === this.supervisor?.currentServer?.id &&
        this.activePromptRunIds.has(run.id)
      ) {
        reconciledSessionIds.add(run.sessionId);
        continue;
      }
      const published = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
        createDomainEvent({
          type: 'AGENT_RUNTIME_RECONCILED',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: {
            status: 'RECOVERY_REQUIRED',
            recoveryState: 'REQUIRES_USER_ACTION',
            terminal: false,
            reason: 'ACP has no prompt-status read method. Task Monki will not replay an ambiguous prompt.'
          }
        }),
        [run.status],
        acpRuntimeOperationId('event/reconciled', run.id, run.status, run.serverInstanceId)
      );
      if (!published) continue;
      recoveryRequiredSessionIds.add(run.sessionId);
      this.appEvents.emit({
        type: 'run.state.updated',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: {
          eventType: 'runtime/recovery-required',
          reason: 'ACP cannot read authoritative prompt status; automatic replay is disabled.'
        },
        at: new Date().toISOString()
      });
      if (run.serverInstanceId !== this.supervisor?.currentServer?.id) this.emitTurnLost(run);
    }
    return {
      reconciledSessionIds: [...reconciledSessionIds],
      recoveryRequiredSessionIds: [...recoveryRequiredSessionIds]
    };
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const failures: unknown[] = [];
    const laneFailures: unknown[] = [];
    if (this.readOnlyLane) {
      try {
        await this.readOnlyLane.shutdown();
      } catch (cause) {
        laneFailures.push(cause);
      }
    }
    // Each connection's processes, which keep a lane that would not stop.
    if (this.connectionProcesses) laneFailures.push(...(await this.connectionProcesses.shutdown()));
    let resetSafe = true;
    const quarantine = this.runtimeQuarantinePromise;
    if (quarantine) {
      try {
        await quarantine;
      } catch (cause) {
        failures.push(cause);
        resetSafe = false;
      }
    }
    for (const timer of this.interruptTimers.values()) clearTimeout(timer);
    this.interruptTimers.clear();
    if (this.runtimeResetTimer) clearTimeout(this.runtimeResetTimer);
    this.runtimeResetTimer = undefined;
    // The provider process may outlive an unconfirmed shutdown. Remove every
    // generation-bound bridge credential before waiting on that shutdown.
    try {
      await this.releaseAllDesignToolGrants();
    } catch (cause) {
      failures.push(cause);
      resetSafe = false;
    }
    // Stop the producer first, then drain every line and terminal rejection it
    // emitted. This prevents shutdown from racing a final stream chunk.
    try {
      await this.supervisor?.shutdown();
    } catch (cause) {
      failures.push(cause);
      resetSafe = false;
    }
    try {
      await this.inboundQueue;
    } catch (cause) {
      failures.push(cause);
      resetSafe = false;
    }
    try {
      await this.releaseAllDesignToolGrants();
    } catch (cause) {
      failures.push(cause);
      resetSafe = false;
    }
    try {
      await this.flushAllContent(true);
    } catch (cause) {
      failures.push(cause);
      resetSafe = false;
    }
    for (const runId of [...this.runtimeOutputBuffers.keys()]) {
      try {
        await this.flushRuntimeOutput(runId, true);
      } catch (cause) {
        failures.push(cause);
        resetSafe = false;
      }
    }
    if (resetSafe && !this.supervisor?.safetyFenceReason) {
      this.resetAfterConfirmedShutdown();
    }
    if (failures.length > 0) {
      if (this.initialized) {
        this.latchRuntimeSafetyFence(
          `ACP runtime shutdown was incomplete: ${failures.map(errorMessage).join('; ')}`
        );
      }
    }
    const allFailures = [...failures, ...laneFailures];
    if (allFailures.length > 0) {
      throw new AggregateError(allFailures, 'ACP runtime shutdown was incomplete.');
    }
  }

  private resetAfterConfirmedShutdown(): void {
    this.supervisor = undefined;
    this.invalidateBoundClient();
    this.initializeResponse = undefined;
    this.nativeSessions.clear();
    this.provisionalProviderSessionIds.clear();
    this.replayingProviderSessionIds.clear();
    this.activeRuntimePromptRunIds.clear();
    for (const runId of [...this.runtimeOutputBuffers.keys()]) {
      this.discardRuntimeOutputBuffer(runId);
    }
    this.initialized = false;
    this.runtimeReconfigurationPending = false;
    this.refreshModels();
    if (!this.runtimeSafetyFence) {
      if (this.resolvedRuntime) {
        this.setDiscoveryPreflight(this.resolvedRuntime);
      } else {
        this.preflightState = {
          runtime: this.descriptor,
          readiness: createRuntimeReadiness(
            'INITIALIZING',
            `${this.descriptor.displayName} is stopped and ready for discovery.`,
            { checks: { initialization: 'NOT_STARTED' } }
          ),
          capabilities: this.currentCapabilities(),
        };
      }
    }
  }

  private async applyNativeSessionConfigOption(
    localSessionId: string,
    configId: string,
    value: string | boolean
  ): Promise<{ native: AgentJsonValue; raw: AgentProtocolMessageReference }> {
    await this.waitForRuntimeQuarantine();
    let session = await this.requireSession(localSessionId);
    this.assertSessionOwnership(session);
    if (!session.providerSessionId) throw new Error('ACP session is not materialized.');
    const client = await this.ensureClient();
    session = await this.requireSession(localSessionId);
    const current = session.providerSessionId
      ? this.nativeSessions.get(session.providerSessionId)
      : undefined;
    if (!current) throw new Error('ACP session native configuration is not loaded.');
    const advertised = current.configOptions.find((option) => option.id === configId);
    if (!advertised) {
      throw new Error(`ACP session did not advertise config option ${configId}.`);
    }
    if ((advertised.type === 'boolean') !== (typeof value === 'boolean')) {
      throw new Error(`ACP config option ${configId} received the wrong value type.`);
    }
    if (advertised.type === 'select' && !selectHasValue(advertised, String(value))) {
      throw new Error(`ACP config option ${configId} does not offer value ${String(value)}.`);
    }
    const response = await this.requestBoundedMutation<unknown>(
      client,
      'session/set_config_option',
      {
        sessionId: session.providerSessionId,
        configId,
        ...(typeof value === 'boolean' ? { type: 'boolean', value } : { value })
      },
      `The outcome of changing config option ${configId} could not be confirmed.`
    );
    let configOptions: AcpNativeSessionState['configOptions'];
    try {
      configOptions = acknowledgedConfigOptions(response.result, configId, value);
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/set_config_option',
        `The provider replied after changing ${configId}, but its resulting state was invalid.`
      );
      throw new AgentMutationAmbiguousError(
        'session/set_config_option',
        `ACP may have applied config option ${configId}, but its resulting state could not be read: ${errorMessage(cause)}`
      );
    }
    const state = { ...current, configOptions };
    await this.persistNativeState(
      session,
      state,
      response.raw,
      'session/set_config_option',
      `ACP applied config option ${configId}`
    );
    return {
      native: redactAcpNativeValue(sanitizeAcpNativeSession(state, this.sensitiveValues)),
      raw: response.raw
    };
  }

  private async applyNativeSessionMode(
    localSessionId: string,
    modeId: string
  ): Promise<import('../../../shared/agent').AgentJsonValue> {
    await this.waitForRuntimeQuarantine();
    let session = await this.requireSession(localSessionId);
    this.assertSessionOwnership(session);
    if (!session.providerSessionId) throw new Error('ACP session is not materialized.');
    const client = await this.ensureClient();
    session = await this.requireSession(localSessionId);
    const current = session.providerSessionId
      ? this.nativeSessions.get(session.providerSessionId)
      : undefined;
    if (!current?.modes?.availableModes.some((mode) => mode.id === modeId)) {
      throw new Error(`ACP session did not advertise mode ${modeId}.`);
    }
    if (current.modeOptionId !== undefined) {
      const { native, raw } = await this.applyNativeSessionConfigOption(session.id, current.modeOptionId, modeId);
      await this.keepChosenMode(session, modeId, raw);
      return native;
    }
    const response = await this.requestBoundedMutation<unknown>(
      client,
      'session/set_mode',
      {
        sessionId: session.providerSessionId,
        modeId
      },
      `The outcome of changing the session mode to ${modeId} could not be confirmed.`
    );
    const state = {
      ...current,
      modes: { ...current.modes, currentModeId: modeId }
    };
    await this.persistNativeState(
      session,
      state,
      response.raw,
      'session/set_mode',
      `ACP applied mode ${modeId}`
    );
    await this.keepChosenMode(session, modeId, response.raw);
    return redactAcpNativeValue(
      sanitizeAcpNativeSession(state, this.sensitiveValues)
    );
  }

  /** The person's own choice, which the session's next turns keep. */
  private async keepChosenMode(session: AgentSessionRecord, modeId: string, raw: AgentProtocolMessageReference): Promise<void> {
    await this.taskRuntime.updateAgentSession(session.id, {
      requestedSettings: withModeId(this.descriptor.id, session.requestedSettings, modeId)
    }, acpRuntimeOperationId('session/mode-chosen', session.id, raw.serverInstanceId, raw.sequence));
  }

  private async waitForRuntimeQuarantine(): Promise<void> {
    if (this.runtimeSafetyFence) throw this.runtimeSafetyFence;
    const pending = this.runtimeQuarantinePromise;
    if (pending) await pending;
    if (this.runtimeSafetyFence) throw this.runtimeSafetyFence;
    const supervisorFence = this.supervisor?.safetyFenceReason;
    if (supervisorFence) {
      throw this.latchRuntimeSafetyFence(supervisorFence);
    }
  }

  /**
   * Bounded ACP mutations can time out only after their request was durably
   * submitted. If that happens, the application-scoped process is no longer a
   * trustworthy source of session state and must be fenced before reuse.
   */
  private async requestBoundedMutation<T>(
    client: AcpRpcClient,
    operation: string,
    params: unknown,
    ambiguityDetail: string
  ): Promise<AcpRpcResult<T>> {
    try {
      return await client.requestMutation<T>(operation, params);
    } catch (cause) {
      const error = mapMutationError(operation, cause);
      if (error instanceof AgentMutationAmbiguousError) {
        await this.quarantineRuntimeAfterAmbiguousMutation(operation, ambiguityDetail);
      }
      throw error;
    }
  }

  private async ensureClient(): Promise<AcpRpcClient> {
    await this.runtimeRoot().initializing;
    await this.waitForRuntimeQuarantine();
    if (!this.supervisor) {
      const runtime = await this.ensureResolvedRuntime();
      const processPolicy = this.options.runtimeLane === 'READ_ONLY' &&
        this.profile.readOnlyTurnPolicy?.kind === 'DEDICATED_PROCESS'
        ? this.profile.readOnlyTurnPolicy
        : undefined;
      const supervisor = new AcpStdioSupervisor(this.providerRuntime, {
        profile: this.profile,
        runtime,
        cwd: this.options.cwd,
        environment: this.options.environment,
        appVersion: this.options.appVersion,
        requestTimeoutMs: this.options.requestTimeoutMs,
        attachmentName: this.options.attachmentName,
        launchArgv: processPolicy?.launchArgv,
        startupFailurePattern: processPolicy?.startupFailurePattern,
        prepareLaunch: () => this.prepareLaunch(),
        beforeClientReplacementStart: (priorServerInstanceId) =>
          this.waitForClientReplacementFence(priorServerInstanceId)
      });
      this.supervisor = supervisor;
      supervisor.events.on('client', (client) => {
        this.bindClient(client, true);
      });
      supervisor.events.on('exit', (server, unexpected) => {
        if (supervisor.safetyFenceReason) {
          this.latchRuntimeSafetyFence(supervisor.safetyFenceReason);
        }
        if (unexpected && !this.runtimeQuarantinePromise) {
          this.enqueueInbound(() => this.handleRuntimeLoss(server.id));
          // RPC close has drained parsing and journaling, but accepted adapter
          // callbacks can still be materializing. Capture this exact tail before
          // a replacement is allowed to become authoritative.
          const fence = { serverInstanceId: server.id, tail: this.inboundQueue };
          this.clientReplacementFence = fence;
          const clearFence = () => {
            if (this.clientReplacementFence === fence) {
              this.clientReplacementFence = undefined;
            }
          };
          void fence.tail.then(clearFence, clearFence);
        }
      });
      supervisor.events.on('protocolError', (error) => {
        this.preflightState = appendRuntimeDiagnostic(
          this.preflightState,
          errorDiagnostic('ACP_PROTOCOL_FAILURE', 'COMPATIBILITY', `The connection to ${this.descriptor.displayName} broke: ${this.redactProviderText(error.message)}`)
        );
        this.emitRuntimeUpdate();
      });
    }
    let running: Awaited<ReturnType<AcpStdioSupervisor['start']>>;
    const supervisor = this.supervisor;
    // An agent too old starts nothing and leaves no failure behind: an update ends it.
    if (!supervisor.currentClient && this.options.connectionId === undefined) await this.systemLaunchPreparation();
    try {
      running = await this.startInTurn(supervisor);
    } catch (cause) {
      if (cause instanceof Error && cause.cause instanceof AcpProtocolUnsupportedError && !supervisor.safetyFenceReason && this.replaceOwnExecutable()) {
        this.supervisor = undefined;
        return this.ensureClient();
      }
      this.recordInitializationFailure(cause, supervisor);
      throw cause;
    }
    try {
      this.initializeResponse = running.initialize;
      this.bindClient(running.client);
    } catch (cause) {
      this.invalidateBoundClient(running.client);
      this.initializeResponse = undefined;
      let failure: unknown = cause;
      try {
        await supervisor.shutdown();
      } catch (cleanupCause) {
        failure = new AggregateError(
          [cause, cleanupCause],
          'ACP initialization event dispatch failed and process cleanup was incomplete.'
        );
      }
      if (this.supervisor === supervisor && !supervisor.safetyFenceReason) {
        this.supervisor = undefined;
      }
      this.recordInitializationFailure(failure, supervisor);
      throw failure;
    }
    this.refreshModels();
    this.setConnectedPreflight();
    await this.inboundQueue;
    return running.client;
  }

  /**
   * Starts a lane's process once the last start of the runtime's lanes answered, failed or was stopped. Processes of
   * one agent can share a home, and one that sets it up at its first start can fail beside another that does the same.
   * A lane waits for the other's start alone, never for its work.
   */
  private startInTurn(supervisor: AcpStdioSupervisor): Promise<RunningAcpAgent> {
    if (supervisor.started) return Promise.resolve(supervisor.started);
    if (this.nextStart?.supervisor === supervisor) return this.nextStart.running;
    const runtime = this.runtimeRoot();
    const running = runtime.lastStart.then(() => supervisor.start());
    const next = { supervisor, running };
    this.nextStart = next;
    runtime.lastStart = running.then(() => undefined, () => undefined).then(() => {
      if (this.nextStart === next) this.nextStart = undefined;
    });
    return running;
  }

  /** Whether the download runs from now on in place of the person's own program, which speaks another protocol than Task Monki. */
  private replaceOwnExecutable(): boolean {
    const runtime = this.resolvedRuntime;
    if (!runtime || !this.options.downloadedExecutable || runtime.diagnostics.selectedSource !== OWN_ACP_SOURCE) return false;
    // A lane runs what the runtime found.
    for (const adapter of new Set([this, this.runtimeRoot()])) {
      adapter.refusedExecutable = runtime.executable;
      adapter.resolvedRuntime = undefined;
    }
    return true;
  }

  private recordInitializationFailure(
    cause: unknown,
    supervisor: AcpStdioSupervisor
  ): void {
    this.invalidateBoundClient(supervisor.currentClient);
    if (supervisor.safetyFenceReason) {
      this.latchRuntimeSafetyFence(supervisor.safetyFenceReason);
    }
    const detail = this.redactProviderText(
      supervisor.currentServer?.exitReason ?? errorMessage(cause)
    );
    const incompatible = /protocol negotiation selected|protocol violation/iu.test(detail);
    this.preflightState = {
      ...this.preflightState,
      readiness: createRuntimeReadiness(
        incompatible ? 'INCOMPATIBLE' : 'FAILED',
        detail,
        {
          checks: {
            discovery: 'FOUND',
            compatibility: incompatible ? 'INCOMPATIBLE' : 'UNKNOWN',
            initialization: 'FAILED'
          },
          diagnostics: [
            errorDiagnostic(
              'ACP_INITIALIZATION_FAILED',
              'INITIALIZATION',
              detail
            )
          ],
          nextAction: incompatible
            ? { kind: 'CONFIGURE', label: 'Choose a compatible executable' }
            : { kind: 'RETRY', label: 'Retry runtime initialization' }
        }
      )
    };
    this.emitRuntimeUpdate();
  }

  private ensureResolvedRuntime(): Promise<ResolvedAcpRuntime> {
    if (this.resolvedRuntime) return Promise.resolve(this.resolvedRuntime);
    if (!this.resolutionPromise) {
      const bundled = this.options.bundled;
      // A named executable first, else the runtime shipped with the app, never one found
      // on PATH.
      const resolver = this.options.runtimeResolver ??
        (!this.configuredExecutable && bundled
          ? (profile: AcpRuntimeProfile) => resolveBundledAcpRuntime(profile, bundled)
          : resolveAcpRuntime);
      this.resolutionPromise = resolver(this.profile, {
        executable: this.configuredExecutable,
        environment: this.options.environment,
        cwd: this.options.cwd,
        ...(this.options.downloadedExecutable ? { downloadedExecutable: this.options.downloadedExecutable } : {}),
        ...(this.refusedExecutable ? { refusedExecutable: this.refusedExecutable } : {})
      })
        .then((runtime) => {
          if (
            this.options.runtimeLane === 'READ_ONLY' &&
            this.profile.readOnlyTurnPolicy?.kind === 'DEDICATED_PROCESS' &&
            process.platform !== this.profile.readOnlyTurnPolicy.platform
          ) {
            throw new Error(
              `${this.descriptor.displayName} read-only work requires its native read-only launch contract on ${this.profile.readOnlyTurnPolicy.platform}. Found ${process.platform}.`
            );
          }
          this.resolvedRuntime = runtime;
          return runtime;
        })
        .finally(() => {
          this.resolutionPromise = undefined;
        });
    }
    return this.resolutionPromise;
  }

  private async hasUnsafeRuntimeWork(): Promise<boolean> {
    if (this.activePromptRunIds.size > 0) return true;
    const server = this.supervisor?.currentServer;
    if (!server || !this.supervisor?.currentClient) return false;
    const snapshot = await this.taskRuntime.snapshot();
    return snapshot.runs.some(
      (run) =>
        run.runtimeId === this.descriptor.id &&
        run.serverInstanceId === server.id &&
        ACTIVE_RUN_STATUSES.includes(run.status)
    );
  }

  private async resetRuntimeForConfiguration(): Promise<void> {
    if (this.runtimeResetTimer) {
      clearTimeout(this.runtimeResetTimer);
      this.runtimeResetTimer = undefined;
    }
    const pendingResolution = this.resolutionPromise;
    if (pendingResolution) await pendingResolution.catch(() => undefined);
    // Revoke app-owned tools before waiting for process shutdown. If the ACP
    // child cannot be stopped, its MCP child must still lose bridge access.
    this.invalidateBoundClient();
    await this.releaseAllDesignToolGrants().catch((cause) =>
      this.noteDesignToolCleanupFailure(cause)
    );
    await this.supervisor?.shutdown();
    await this.inboundQueue;
    await this.flushAllContent(true);
    this.supervisor = undefined;
    this.initializeResponse = undefined;
    this.resolvedRuntime = undefined;
    this.refusedExecutable = undefined;
    this.resolutionPromise = undefined;
    this.nativeSessions.clear();
    this.refreshModels();
    this.initialized = false;
    this.runtimeReconfigurationPending = false;
    this.preflightState = {
      runtime: this.descriptor,
      readiness: createRuntimeReadiness(
        'INITIALIZING',
        `${this.descriptor.displayName} executable discovery must be refreshed.`,
        {
          checks: { initialization: 'NOT_STARTED' },
          nextAction: { kind: 'RETRY', label: 'Refresh runtime' }
        }
      ),
      capabilities: this.currentCapabilities(),
    };
    this.emitRuntimeUpdate();
  }

  private async stopUnusedRuntimeProcess(): Promise<void> {
    if (
      this.activePromptRunIds.size > 0 ||
      this.nativeSessions.size > 0 ||
      this.provisionalProviderSessionIds.size > 0 ||
      !this.supervisor
    ) {
      return;
    }
    await this.supervisor.shutdown();
    await this.inboundQueue;
    await this.flushAllContent(true);
    this.supervisor = undefined;
    this.invalidateBoundClient();
    this.initializeResponse = undefined;
    this.refreshModels();
    if (this.resolvedRuntime) this.setDiscoveryPreflight(this.resolvedRuntime);
    this.emitRuntimeUpdate();
  }

  /** Whether a provider process of this lane, or of its read-only lane, runs or is starting. */
  private hasLiveProcess(): boolean {
    return Boolean(this.supervisor?.running || this.readOnlyLane?.supervisor?.running);
  }

  /**
   * Stops a connection lane's processes when nothing of theirs is under way: no prompt, no session
   * being made, no turn or request on them. Their sessions stay the provider's, recorded
   * unloaded, and the next turn loads them through the attach path. False when something is.
   */
  private async stopIdleConnectionProcess(): Promise<boolean> {
    const lanes = this.readOnlyLane ? [this, this.readOnlyLane] : [this];
    for (const lane of lanes) {
      await lane.waitForRuntimeQuarantine();
      await lane.inboundQueue;
      if (
        lane.activePromptRunIds.size > 0 ||
        lane.activeRuntimePromptRunIds.size > 0 ||
        lane.provisionalProviderSessionIds.size > 0 ||
        lane.runtimeQuarantinePromise ||
        (await lane.hasUnsafeRuntimeWork())
      ) {
        return false;
      }
    }
    for (const lane of lanes) await lane.stopIdleProcess();
    return true;
  }

  private async stopIdleProcess(): Promise<void> {
    const supervisor = this.supervisor;
    if (!supervisor) return;
    const serverId = supervisor.currentServer?.id;
    const loaded = new Set(this.nativeSessions.keys());
    // Revoke app-owned tools before waiting for the process, as a configuration restart does.
    this.invalidateBoundClient();
    await this.releaseAllDesignToolGrants().catch((cause) =>
      this.noteDesignToolCleanupFailure(cause)
    );
    await supervisor.shutdown();
    await this.inboundQueue;
    await this.flushAllContent(true);
    this.supervisor = undefined;
    this.initializeResponse = undefined;
    this.nativeSessions.clear();
    this.replayingProviderSessionIds.clear();
    this.refreshModels();
    // Recorded as the runtime-loss sweep records them, so none reads as attached.
    for (const session of (await this.providerRuntime.snapshot()).sessions.filter(
      (candidate) =>
        candidate.runtimeId === this.descriptor.id &&
        candidate.status !== 'NOT_LOADED' &&
        candidate.providerSessionId !== undefined &&
        loaded.has(candidate.providerSessionId)
    )) {
      if (isAcpReadOnlyRuntimeSession(session, this.profile)) {
        await this.updateRuntimeSession(
          session.id,
          { status: 'NOT_LOADED' },
          acpRuntimeOperationId('runtime/session-process-stopped', session.id, serverId)
        );
      } else {
        await this.taskRuntime.updateAgentSession(
          session.id,
          { status: 'NOT_LOADED' },
          acpRuntimeOperationId('session/process-stopped', session.id, serverId)
        );
      }
    }
    this.emitRuntimeUpdate();
  }

  /** Whether a connection's lane holds nothing to keep: no process or fence, nothing loaded, under way or buffered. */
  private isDisposableLane(): boolean {
    return (this.readOnlyLane ? [this, this.readOnlyLane] : [this]).every((lane) =>
      !lane.supervisor?.running &&
      !lane.supervisor?.safetyFenceReason &&
      !lane.runtimeSafetyFence &&
      !lane.runtimeQuarantinePromise &&
      !lane.clientReplacementFence &&
      !lane.runtimeResetTimer &&
      lane.nativeSessions.size === 0 &&
      lane.provisionalProviderSessionIds.size === 0 &&
      lane.activePromptRunIds.size === 0 &&
      lane.activeRuntimePromptRunIds.size === 0 &&
      lane.streamBuffers.size === 0 &&
      lane.runtimeOutputBuffers.size === 0 &&
      lane.interruptTimers.size === 0 &&
      lane.designToolGrants.size === 0
    );
  }

  /** A connection's lane whose process would not stop stays fenced until Task Monki restarts; its runtime says so. */
  private noteConnectionProcessStopFailure(cause: unknown): void {
    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      errorDiagnostic(
        'CONNECTION_PROCESS_STOP_FAILED',
        'HEALTH',
        'A connection\'s ACP process could not be stopped. Agent work on that connection waits until Task Monki restarts.',
        this.redactProviderText(errorMessage(cause))
      )
    );
    this.emitRuntimeUpdate();
  }

  private schedulePendingRuntimeReset(): void {
    if (
      !this.runtimeReconfigurationPending ||
      this.activePromptRunIds.size > 0 ||
      this.runtimeResetTimer
    ) {
      return;
    }
    this.runtimeResetTimer = setTimeout(() => {
      this.runtimeResetTimer = undefined;
      void this.configureRuntime({
        executable: this.configuredExecutable,
        restart: true
      }).catch((cause) => {
        this.preflightState = {
          ...this.preflightState,
          readiness: createRuntimeReadiness(
            'FAILED',
            'The saved ACP executable configuration could not be applied.',
            {
              checks: {
                ...this.preflightState.readiness.checks,
                initialization: 'FAILED'
              },
              diagnostics: [
                ...this.preflightState.readiness.diagnostics,
                errorDiagnostic(
                  'RUNTIME_RECONFIGURATION_FAILED',
                  'CONFIGURATION',
                  errorMessage(cause)
                )
              ],
              nextAction: { kind: 'CONFIGURE', label: 'Review executable path' }
            }
          )
        };
        this.emitRuntimeUpdate();
      });
    }, 0);
    this.runtimeResetTimer.unref();
  }

  private setDiscoveryPreflight(runtime: ResolvedAcpRuntime): void {
    this.preflightState = {
      runtime: this.descriptor,
      readiness: createRuntimeReadiness(
        'DISCOVERED',
        'The executable and ACP launch command were found. Live protocol, account, and model access are checked when the first session starts.',
        {
          checks: {
            discovery: 'FOUND',
            compatibility: 'UNKNOWN',
            initialization: 'NOT_STARTED',
            authentication: 'UNKNOWN',
            modelCatalog:
              this.sessionModelCatalog
                ? 'AVAILABLE'
                : 'UNKNOWN'
          },
          diagnostics: [
            infoDiagnostic(
              'ACP_LAUNCH_CONTRACT_FOUND',
              'DISCOVERY',
              'The provider-specific ACP launch contract was found.'
            ),
            ...acpRuntimeDiagnostics(false)
          ]
        }
      ),
      capabilities: this.currentCapabilities(),
      runtimeVersion: runtime.version,
    };
  }

  private setOperationalPreflight(state: AcpNativeSessionState): void {
    this.refreshModels();
    const hasNativeModels = state.configOptions.some(
      (option) => option.type === 'select' && option.category === 'model'
    );
    this.preflightState = {
      runtime: this.descriptor,
      readiness: createRuntimeReadiness(
        'READY',
        `${this.descriptor.displayName} created or resumed a provider session successfully.`,
        {
          checks: {
            discovery: 'FOUND',
            compatibility: 'COMPATIBLE',
            initialization: 'INITIALIZED',
            authentication: 'PROVIDER_MANAGED',
            modelCatalog: hasNativeModels ? 'AVAILABLE' : 'EMPTY'
          },
          diagnostics: acpRuntimeDiagnostics(
            Boolean(this.initializeResponse?.authMethods.length)
          ).concat(this.imageInputDiagnostics())
        }
      ),
      capabilities: this.currentCapabilities(),
      runtimeVersion:
        this.supervisor?.currentServer?.runtimeVersion ?? this.resolvedRuntime?.version,
      accountLabel:
        this.redactProviderText(
          this.initializeResponse?.agentInfo?.title ??
            this.initializeResponse?.agentInfo?.name ??
            ''
        ) || undefined
    };
  }

  private setSessionFailurePreflight(cause: unknown): void {
    const readiness = acpSessionFailureReadiness(
      this.profile,
      cause,
      this.preflightState.readiness.checks,
      Boolean(this.supervisor?.currentClient),
      this.sensitiveValues
    );
    if (
      readiness.status === 'AUTHENTICATION_REQUIRED' ||
      readiness.status === 'ACCOUNT_UNSUPPORTED'
    ) {
      this.invalidateDiscoveredModelCatalogs();
    }
    this.preflightState = {
      ...this.preflightState,
      readiness
    };
    this.emitRuntimeUpdate();
  }

  private bindClient(client: AcpRpcClient, deferUntilInitialized = false): void {
    if (this.boundClient === client) {
      if (!deferUntilInitialized) this.activateStartupDispatch(client);
      return;
    }
    this.invalidateDiscoveredModelCatalogs();
    this.boundClient = client;
    const generation = ++this.clientGeneration;
    this.boundClientGeneration = generation;
    this.startupDispatch = deferUntilInitialized
      ? { client, generation, events: [], byteCount: 0 }
      : undefined;
    client.events.on('notification', (method, params, raw) => {
      this.dispatchClientEvent(client, generation, {
        kind: 'notification',
        method,
        params,
        raw
      });
    });
    client.events.on('request', (request, raw) => {
      this.dispatchClientEvent(client, generation, { kind: 'request', request, raw });
    });
  }

  private async waitForClientReplacementFence(
    priorServerInstanceId: string
  ): Promise<void> {
    const fence = this.clientReplacementFence;
    if (fence?.serverInstanceId === priorServerInstanceId) await fence.tail;
  }

  private dispatchClientEvent(
    client: AcpRpcClient,
    generation: number,
    event: BufferedAcpStartupEvent
  ): void {
    const startup = this.startupDispatch;
    if (startup?.client === client && startup.generation === generation) {
      // The journal reference describes the redacted durable record. Startup
      // retains the decoded provider payload, which can be materially larger
      // when credential fields were redacted before journaling.
      const nextBytes = startup.byteCount + Buffer.byteLength(
        JSON.stringify(event),
        'utf8'
      );
      if (
        startup.events.length >= MAX_STARTUP_EVENTS ||
        nextBytes > MAX_STARTUP_EVENT_BYTES
      ) {
        if (!startup.overflow) {
          startup.overflow = new Error(
            'ACP exceeded the bounded event buffer while initialization was completing.'
          );
          client.close(startup.overflow.message);
        }
        return;
      }
      startup.events.push(event);
      startup.byteCount = nextBytes;
      return;
    }
    this.enqueueDispatchedClientEvent(client, generation, event);
  }

  private activateStartupDispatch(client: AcpRpcClient): void {
    const startup = this.startupDispatch;
    if (!startup || startup.client !== client) return;
    this.startupDispatch = undefined;
    if (startup.overflow) throw startup.overflow;
    for (const event of startup.events) {
      this.enqueueDispatchedClientEvent(client, startup.generation, event);
    }
  }

  private enqueueDispatchedClientEvent(
    client: AcpRpcClient,
    generation: number,
    event: BufferedAcpStartupEvent
  ): void {
    this.enqueueInbound(() =>
      event.kind === 'notification'
        ? this.handleNotification(
            client,
            generation,
            event.method,
            event.params,
            event.raw
          )
        : this.handleServerRequest(client, generation, event.request, event.raw)
    );
  }

  /**
   * The run a provider's permission or elicitation request may act for. Once a Stop is sent the run
   * grants nothing more: ACP's cancel says to answer such a request `cancelled`, and an automatic
   * approval would let an agent edit files while it is stopping.
   */
  private runThatMayAsk(activeRun: RunRecord | undefined): RunRecord | undefined {
    return activeRun && activeRun.status !== 'INTERRUPTING' && this.activePromptRunIds.has(activeRun.id)
      ? activeRun
      : undefined;
  }

  /**
   * ACP callbacks can remain queued after their stdio process has exited. A
   * generation token makes every queued callback fail closed once quarantine
   * invalidates that client, even if a replacement process is already bound.
   */
  private isCurrentClientEvent(
    client: AcpRpcClient,
    generation: number,
    raw: AgentProtocolMessageReference
  ): boolean {
    return (
      this.boundClient === client &&
      this.boundClientGeneration === generation &&
      raw.serverInstanceId === client.serverInstanceId
    );
  }

  private invalidateBoundClient(client?: AcpRpcClient): void {
    if (client && this.boundClient !== client) return;
    this.boundClient = undefined;
    this.boundClientGeneration = ++this.clientGeneration;
    this.startupDispatch = undefined;
    this.invalidateDiscoveredModelCatalogs();
  }

  private invalidateDiscoveredModelCatalogs(): void {
    if (!this.sessionModelCatalog) return;
    this.sessionModelCatalog = undefined;
    this.refreshModels();
  }

  private notAskingWords(): string {
    return `${this.descriptor.displayName} could not be set to ask before it acts, so this turn did not start.`;
  }

  /** A session's settings as its agent takes them: the Preview conversation in its own mode, where the agent has one. */
  private sessionNativeSettings(session: Pick<AgentSessionRecord, 'id' | 'role'>, settings: AgentExecutionSettings): AgentExecutionSettings {
    const policy = this.profile.readOnlyTurnPolicy;
    if (this.speaksForBot(session.id)) return withModeId(this.descriptor.id, settings, this.requireBotSession().modeId);
    return session.role === 'PREVIEW' && policy?.kind === 'SESSION_MODE' && policy.previewModeId !== undefined &&
      modeIdOf(this.descriptor.id, settings) === policy.modeId
      ? withModeId(this.descriptor.id, settings, policy.previewModeId)
      : settings;
  }

  private async applyRequestedNativeSettings(
    client: AcpRpcClient,
    initial: AcpNativeSessionState,
    settings: AgentExecutionSettings
  ): Promise<AppliedAcpSessionSettings> {
    let state = initial;
    let finalMutationResponse: AgentProtocolMessageReference | undefined;
    const native = settings.runtimeOptions?.[this.descriptor.id];
    const nativeRecord = isRecord(native) ? native : {};
    const values = requestedNativeConfigValues(this.descriptor.id, settings);
    const modelOption = state.configOptions.find(
      (option) => option.type === 'select' && option.category === 'model'
    );
    const namedMode = typeof nativeRecord.modeId === 'string' ? nativeRecord.modeId : undefined;
    const reviewingMode = namedMode === undefined && settings.approvalsReviewer === 'auto_review' ? this.profile.reviewingModeId : undefined;
    const otherModel = Boolean(settings.model) && settings.model !== 'default' && modelOption?.currentValue !== acpModelValue(this.profile, { ...settings, model: settings.model! });
    // The model decides whether the reviewing mode exists, so a session asks until its model is set.
    const requestedMode = namedMode ??
      (reviewingMode !== undefined && state.modes?.currentModeId === reviewingMode && !otherModel ? reviewingMode : this.profile.askingModeId);
    const asking = requestedMode !== undefined && requestedMode === this.profile.askingModeId;
    let requestedConfigReasoningEffort: string | undefined;
    if (
      requestedMode &&
      !state.modes?.availableModes.some((mode) => mode.id === requestedMode)
    ) {
      throw new Error(asking ? this.notAskingWords() : `ACP session did not advertise requested mode ${requestedMode}.`);
    }
    if (settings.model && settings.model !== 'default') {
      if (!modelOption) {
        throw new Error(
          `${this.descriptor.displayName} did not expose an ACP model configuration selector.`
        );
      }
      values[modelOption.id] = acpModelValue(this.profile, { ...settings, model: settings.model });
    }
    if (settings.reasoningEffort) {
      requestedConfigReasoningEffort = settings.reasoningEffort;
      for (const option of state.configOptions) {
        if (option.category === 'thought_level') delete values[option.id];
      }
    }
    const pendingModelConfigValue = modelOption
      ? values[modelOption.id]
      : undefined;
    const modelMayReplaceConfigOptions =
      modelOption !== undefined &&
      typeof pendingModelConfigValue === 'string' &&
      pendingModelConfigValue !== modelOption.currentValue;
    if (requestedConfigReasoningEffort && !modelMayReplaceConfigOptions) {
      const thoughtLevel = acpThoughtLevelSelector(state);
      if (!thoughtLevel) {
        throw new Error(
          `${this.descriptor.displayName} did not advertise an ACP thought_level session configuration selector for reasoning effort ${requestedConfigReasoningEffort}.`
        );
      }
      values[thoughtLevel.id] = requestedConfigReasoningEffort;
      requestedConfigReasoningEffort = undefined;
    }

    try {
      const applyConfigValue = async (
        configId: string,
        value: string | boolean
      ): Promise<void> => {
        const option = validateAcpConfigValue(state, configId, value);
        if (option.currentValue === value) return;
        let response: AcpRpcResult<unknown>;
        try {
          response = await this.requestBoundedMutation<unknown>(
            client,
            'session/set_config_option',
            {
              sessionId: state.sessionId,
              configId,
              ...(typeof value === 'boolean' ? { type: 'boolean', value } : { value })
            },
            `The requested config option ${configId} may have been applied during session setup.`
          );
        } catch (cause) {
          throw mapMutationError('session/set_config_option', cause);
        }
        finalMutationResponse = response.raw;
        try {
          state = normalizeAcpOperationalSession({
            ...state,
            configOptions: acknowledgedConfigOptions(response.result, configId, value)
          });
          this.nativeSessions.set(state.sessionId, state);
        } catch (cause) {
          await this.quarantineRuntimeAfterAmbiguousMutation(
            'session/set_config_option',
            `The provider replied after changing ${configId}, but its resulting state was invalid.`
          );
          throw new AgentMutationAmbiguousError(
            'session/set_config_option',
            `ACP may have applied config option ${configId}, but its resulting state could not be read: ${errorMessage(cause)}`
          );
        }
      };

      if (requestedMode) {
        const modes = state.modes;
        if (!modes) {
          throw new Error(`ACP session did not advertise requested mode ${requestedMode}.`);
        }
        if (state.modeOptionId !== undefined) {
          await applyConfigValue(state.modeOptionId, requestedMode);
        } else if (modes.currentModeId !== requestedMode) {
          try {
            const response = await this.requestBoundedMutation(
              client,
              'session/set_mode',
              { sessionId: state.sessionId, modeId: requestedMode },
              `The requested mode ${requestedMode} may have been applied during session setup.`
            );
            // An agent that ends up in another mode says so in an update before its answer.
            await this.inboundQueue;
            const reported = this.nativeSessions.get(state.sessionId)?.modes?.currentModeId;
            if (reported !== undefined && reported !== requestedMode && reported !== modes.currentModeId) {
              throw new Error(asking ? this.notAskingWords() : `ACP session is in mode ${reported}, not in the requested ${requestedMode}.`);
            }
            finalMutationResponse = response.raw;
          } catch (cause) {
            throw mapMutationError('session/set_mode', cause);
          }
        }
        state = normalizeAcpOperationalSession({ ...state, modes: { ...modes, currentModeId: requestedMode } });
      }

      const changedBeforeModel = finalMutationResponse !== undefined;
      const previousModelValue = modelOption?.currentValue;
      let switchedTo: string | boolean | undefined;
      if (
        modelOption &&
        Object.prototype.hasOwnProperty.call(values, modelOption.id)
      ) {
        if (values[modelOption.id] !== previousModelValue) switchedTo = values[modelOption.id];
        await applyConfigValue(modelOption.id, values[modelOption.id]!);
        delete values[modelOption.id];
      }
      if (requestedConfigReasoningEffort) {
        const thoughtLevel = acpThoughtLevelSelector(state);
        if (
          switchedTo !== undefined && !changedBeforeModel && modelOption && typeof previousModelValue === 'string' &&
          (!thoughtLevel || !selectHasValue(thoughtLevel, requestedConfigReasoningEffort))
        ) {
          // The model this turn switched to has no such effort. The model goes back, so the
          // session is as it was: this turn alone is refused, and the shared process and other
          // tasks' turns go on.
          await applyConfigValue(modelOption.id, previousModelValue);
          finalMutationResponse = undefined;
          throw new Error(
            `${this.descriptor.displayName} model ${String(switchedTo)} does not offer reasoning effort ${requestedConfigReasoningEffort}.`
          );
        }
        if (!thoughtLevel) {
          throw new Error(
            `${this.descriptor.displayName} did not advertise an ACP thought_level session configuration selector for reasoning effort ${requestedConfigReasoningEffort}.`
          );
        }
        const requestedConfigValue = values[thoughtLevel.id];
        if (
          requestedConfigValue !== undefined &&
          requestedConfigValue !== requestedConfigReasoningEffort
        ) {
          throw new Error(
            `ACP config option ${thoughtLevel.id} conflicts with requested reasoning effort ${requestedConfigReasoningEffort}.`
          );
        }
        values[thoughtLevel.id] = requestedConfigReasoningEffort;
      }
      for (const [configId, value] of Object.entries(values)) {
        await applyConfigValue(configId, value);
      }
      if (reviewingMode !== undefined && state.modes?.currentModeId !== reviewingMode) {
        let chosen = await this.chooseMode(client, state.sessionId, state.configOptions, reviewingMode);
        const offered = chosen.modeId === reviewingMode;
        finalMutationResponse = chosen.raw ?? finalMutationResponse;
        // Another mode than the asked one could allow more than the person chose.
        if (!offered && this.profile.askingModeId !== undefined) {
          chosen = await this.chooseMode(client, state.sessionId, chosen.configOptions, this.profile.askingModeId);
          if (chosen.modeId !== this.profile.askingModeId) throw new Error(this.notAskingWords());
        }
        state = normalizeAcpOperationalSession({
          ...state, configOptions: chosen.configOptions, ...(state.modes && chosen.modeId ? { modes: { ...state.modes, currentModeId: chosen.modeId } } : {})
        });
        this.nativeSessions.set(state.sessionId, state);
        if (!offered) {
          finalMutationResponse = undefined;
          const model = this.models.find((candidate) => candidate.model === settings.model)?.displayName ?? this.descriptor.displayName;
          throw new UserFacingError(`${model} does not offer Approve for me, so this turn did not start.`);
        }
      }
      state = normalizeAcpOperationalSession(state);
      this.nativeSessions.set(state.sessionId, state);
      return { state, finalMutationResponse };
    } catch (cause) {
      if (finalMutationResponse && !(cause instanceof AgentMutationAmbiguousError)) {
        await this.quarantineRuntimeAfterAmbiguousMutation(
          'session/configure',
          `ACP acknowledged part of the requested session configuration before a later setting failed.`
        );
        throw new AgentMutationAmbiguousError(
          'session/configure',
          `ACP partially applied requested session settings that Task Monki could not durably record: ${errorMessage(cause)}`
        );
      }
      throw cause;
    }
  }

  private async handleNotification(
    client: AcpRpcClient,
    generation: number,
    method: string,
    params: unknown,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    if (method !== 'session/update') {
      if (method === 'quota/status_update') this.takeQuota(params);
      await this.recordExtensionTelemetry(method, params, raw);
      return;
    }
    let notification;
    try {
      notification = parseSessionNotification(params);
    } catch (cause) {
      await this.recordProtocolIncident(errorMessage(cause), raw);
      return;
    }
    const runtimeTarget = await this.findActiveRuntimeTarget(notification.sessionId);
    if (runtimeTarget && this.isCurrentClientEvent(client, generation, raw)) {
      await this.handleRuntimeNotification(runtimeTarget, notification.update, raw);
      return;
    }
    if (await this.isKnownRuntimeSession(notification.sessionId)) {
      // Generic runtime sessions are fenced by their active-run set. Ignore
      // replayed or late updates instead of allowing them into the Task path.
      return;
    }
    const session = await this.taskRuntime.getAgentSessionByProviderId(
      this.descriptor.id,
      notification.sessionId
    );
    if (!session || !this.ownsTaskSession(session) || !this.isCurrentClientEvent(client, generation, raw)) return;
    // A lane's provider speaks for its own sessions alone: its connection's.
    if (!(await this.ownsSessionLane(session.id))) return;
    const activeRun = this.replayingProviderSessionIds.has(notification.sessionId)
      ? undefined
      : await this.taskRuntime.getActiveRunForSession(session.id);
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    // ACP session updates do not carry a prompt ID. Once a prompt mutation is
    // ambiguous, later traffic cannot safely be attributed to that recovered
    // run and must not move it forward.
    const run = activeRun && this.activePromptRunIds.has(activeRun.id)
      ? activeRun
      : undefined;
    const update = notification.update;
    if (update.sessionUpdate === 'tool_call' && !activeRun && this.profile.cancelEndsOwnTurn && !this.replayingProviderSessionIds.has(notification.sessionId)) {
      // Nobody asked for this turn, and the task says that it is finished: it ends before it changes anything.
      await client.notify('session/cancel', { sessionId: notification.sessionId }).catch(() => undefined);
      return;
    }
    const streamedContent = [
      'agent_message_chunk',
      'agent_thought_chunk',
      'user_message_chunk'
    ].includes(update.sessionUpdate);
    if (run && !streamedContent) {
      await this.recordRunActivity(run, update.sessionUpdate, raw);
      await this.taskRuntime.updateRun(
        run.id,
        { lastEventAt: new Date().toISOString() },
        acpProtocolOperationId('run/activity', raw, run.id, update.sessionUpdate)
      );
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
      case 'user_message_chunk':
        if (run) await this.handleContentChunk(run, update, raw);
        break;
      case 'tool_call':
        if (run && typeof update.toolCallId === 'string') this.noteToolCall(run.id, update.toolCallId);
        if (run) await this.handleToolUpdate(run, update as unknown as AcpToolCallUpdate, raw);
        break;
      case 'tool_call_update':
        if (run) await this.handleToolUpdate(run, update as unknown as AcpToolCallUpdate, raw);
        break;
      case 'plan':
        if (run) await this.handlePlan(run, update, raw);
        break;
      case 'usage_update':
        await this.handleUsage(session, run, update, raw);
        break;
      case 'available_commands_update':
        this.commands = commandsOf(update.availableCommands);
        break;
      case 'session_info_update':
        if (typeof update.title === 'string' && update.title.trim()) {
          this.appEvents.emit({
            type: 'chat.named', taskId: session.taskId,
            payload: { sessionId: session.id, name: this.redactProviderText(update.title) }, at: new Date().toISOString()
          });
        }
        break;
      case 'config_option_update':
        await this.handleConfigUpdate(session, update, raw);
        await this.holdReadOnlyMode(session, run, raw);
        break;
      case 'current_mode_update':
        await this.handleModeUpdate(session, update, raw);
        await this.holdReadOnlyMode(session, run, raw);
        break;
      default:
        // The raw, including _meta and future extension fields, is already in
        // the journal and referenced by the activity record above.
        break;
    }
  }

  private async handleServerRequest(
    client: AcpRpcClient,
    generation: number,
    request: AcpJsonRpcRequest,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    if (request.method === 'elicitation/create') {
      await this.handleElicitationRequest(client, generation, request, raw);
      return;
    }
    if (request.method !== 'session/request_permission') {
      await this.recordExtensionTelemetry(request.method, request.params, raw);
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respondError(
        request.id,
        -32601,
        `Task Monki does not implement ACP client method ${request.method}. Its filesystem and terminal capabilities are false.`
      );
      return;
    }
    let permission;
    try {
      permission = parsePermissionRequest(request.params);
    } catch (cause) {
      await this.recordProtocolIncident(errorMessage(cause), raw);
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respondError(request.id, -32602, errorMessage(cause));
      return;
    }
    const runtimeTarget = await this.findActiveRuntimeTarget(permission.sessionId);
    if (runtimeTarget && this.isCurrentClientEvent(client, generation, raw)) {
      await this.denyRuntimePermission({
        client,
        generation,
        request,
        raw,
        run: runtimeTarget.run,
        options: permission.options
      });
      return;
    }
    if (await this.isKnownRuntimeSession(permission.sessionId)) {
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respond(request.id, { outcome: { outcome: 'cancelled' } });
      return;
    }
    const session = await this.taskRuntime.getAgentSessionByProviderId(
      this.descriptor.id,
      permission.sessionId
    );
    const activeRun = session ? await this.taskRuntime.getActiveRunForSession(session.id) : undefined;
    const run = this.runThatMayAsk(activeRun);
    const server = this.supervisor?.currentServer;
    if (
      !this.isCurrentClientEvent(client, generation, raw) ||
      !session ||
      !run ||
      !server ||
      server.id !== raw.serverInstanceId
    ) {
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respond(request.id, { outcome: { outcome: 'cancelled' } });
      return;
    }
    if (request.id === null) {
      await this.recordProtocolIncident('ACP permission request used a null JSON-RPC id.', raw);
      await client.respond(request.id, { outcome: { outcome: 'cancelled' } });
      return;
    }
    if (
      [
        typeof request.id === 'string' ? request.id : undefined,
        permission.toolCall.toolCallId,
        ...permission.options.map((option) => option.optionId)
      ].some(
        (value) =>
          typeof value === 'string' &&
          !isSafeProviderIdentifier(value, this.sensitiveValues)
      )
    ) {
      this.noteSensitiveIdentifierOmission();
      await this.recordProtocolIncident(
        'ACP permission request contained an identifier matching a runtime credential and was cancelled.',
        raw
      );
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respond(request.id, { outcome: { outcome: 'cancelled' } });
      return;
    }
    const providerItem = await this.taskRuntime.getAgentItemByProviderId(
      run.id,
      permission.toolCall.toolCallId
    );
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    const correlatedToolCall = providerItem
      ? mergeAcpToolCallUpdate(providerItem.payload, {
          toolCallId: permission.toolCall.toolCallId
        })
      : undefined;
    const toolCall = mergeAcpToolCallUpdate(providerItem?.payload, permission.toolCall);
    const tool = correlatedToolCall
      ? this.activeClientTool(run, correlatedToolCall, server.id)
      : undefined;
    const trusted = tool ? `Task Monki tool ${tool}` : await this.readsGivenFile(run, toolCall.kind, permission.toolCall) ? 'a file of the task' : undefined;
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    const readAccess = trusted
      ? undefined
      : materializeAcpReadPermission({ toolCall, options: permission.options, session, run });
    const materialized = materializeAcpPermission({
      toolCall,
      options: permission.options,
      session,
      run,
      ...(trusted ? { trusted } : {}),
      allowRemembered: !trusted && this.profile.allowRememberedPermissions === true
    });
    if (!this.isCurrentClientEvent(client, generation, raw)) return;
    const automaticOption = readAccess
      ? undefined
      : selectAutomaticAcpPermissionOption({
          approvalPolicy: run.requestedSettings.approvalPolicy,
          toolCall,
          options: permission.options,
          materialized
        });
    if (!automaticOption && !readAccess && run.mode !== 'PREVIEW' && isAcpReadOnlySettings(session.requestedSettings)) {
      const refusal = permission.options.find((option) => option.kind === 'reject_once');
      await client.respond(request.id, { outcome: refusal ? { outcome: 'selected', optionId: refusal.optionId } : { outcome: 'cancelled' } });
      return;
    }
    if (automaticOption) {
      await this.respondToAutomaticPermission({
        client,
        generation,
        request,
        raw,
        option: automaticOption
      });
      return;
    }
    let interaction: InteractionRequestRecord;
    try {
      interaction = await this.taskRuntime.createInteractionRequest({
        runtimeId: this.descriptor.id,
        serverInstanceId: server.id,
        providerRequestId: request.id,
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        sessionId: session.id,
        providerTurnId: run.providerTurnId,
        providerItemId: toolCall.toolCallId,
        ...(readAccess
          ? {
              type: 'PERMISSION_APPROVAL' as const,
              request: this.redactProviderValue(sanitizeAcpAttachmentContent(readAccess.request, this.options.attachmentName)),
              allowedActions: readAccess.allowedActions,
              policyWarnings: readAccess.warnings
            }
          : {
              type: 'COMMAND_APPROVAL' as const,
              request: this.redactProviderValue(sanitizeAcpAttachmentContent(materialized.request, this.options.attachmentName)),
              allowedActions: materialized.allowedActions,
              policyWarnings: materialized.warnings
            }),
        requestRawMessage: raw
      }, acpProtocolOperationId('interaction/create', raw, run.id, request.id));
    } catch (cause) {
      await this.recoverInteractionMaterializationFailure({
        client,
        generation,
        request,
        raw,
        run,
        session,
        cause,
        method: 'session/request_permission',
        label: 'permission request',
        cancelResult: { outcome: { outcome: 'cancelled' } }
      });
      return;
    }
    this.emitInteractionUpdate(interaction);
  }

  private async handleElicitationRequest(
    client: AcpRpcClient,
    generation: number,
    request: AcpJsonRpcRequest,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    let elicitation;
    try {
      elicitation = parseFormElicitationRequest(request.params);
    } catch (cause) {
      await this.recordProtocolIncident(errorMessage(cause), raw);
      if (!this.isCurrentClientEvent(client, generation, raw)) return;
      await client.respondError(request.id, -32602, errorMessage(cause));
      return;
    }

    const runtimeTarget = await this.findActiveRuntimeTarget(elicitation.sessionId);
    if (
      runtimeTarget ||
      (await this.isKnownRuntimeSession(elicitation.sessionId))
    ) {
      if (this.isCurrentClientEvent(client, generation, raw)) {
        await client.respond(request.id, { action: 'cancel' });
      }
      return;
    }

    const session = await this.taskRuntime.getAgentSessionByProviderId(
      this.descriptor.id,
      elicitation.sessionId
    );
    const activeRun = session
      ? await this.taskRuntime.getActiveRunForSession(session.id)
      : undefined;
    const run = this.runThatMayAsk(activeRun);
    const server = this.supervisor?.currentServer;
    if (
      !this.isCurrentClientEvent(client, generation, raw) ||
      !session ||
      !run ||
      !server ||
      server.id !== raw.serverInstanceId
    ) {
      if (this.isCurrentClientEvent(client, generation, raw)) {
        await client.respond(request.id, { action: 'cancel' });
      }
      return;
    }
    if (
      request.id === null ||
      [
        typeof request.id === 'string' ? request.id : undefined,
        elicitation.toolCallId
      ].some(
        (value) =>
          typeof value === 'string' &&
          !isSafeProviderIdentifier(value, this.sensitiveValues)
      )
    ) {
      await this.recordProtocolIncident(
        'ACP elicitation contained an invalid or sensitive identifier and was cancelled.',
        raw
      );
      if (this.isCurrentClientEvent(client, generation, raw)) {
        await client.respond(request.id, { action: 'cancel' });
      }
      return;
    }

    const mapped = mapAcpFormElicitation(elicitation, this.descriptor.displayName);
    const policy = buildInteractionPolicy({
      type: mapped.type,
      request: mapped.request,
      session,
      run
    });
    let interaction: InteractionRequestRecord;
    try {
      interaction = await this.taskRuntime.createInteractionRequest({
        runtimeId: this.descriptor.id,
        serverInstanceId: server.id,
        providerRequestId: request.id,
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        sessionId: session.id,
        providerTurnId: run.providerTurnId,
        ...(elicitation.toolCallId ? { providerItemId: elicitation.toolCallId } : {}),
        type: mapped.type,
        request: this.redactProviderValue(mapped.request),
        allowedActions: policy.allowedActions,
        policyWarnings: policy.warnings,
        requestRawMessage: raw
      }, acpProtocolOperationId('interaction/create', raw, run.id, request.id));
    } catch (cause) {
      await this.recoverInteractionMaterializationFailure({
        client,
        generation,
        request,
        raw,
        run,
        session,
        cause,
        method: 'elicitation/create',
        label: 'elicitation',
        cancelResult: { action: 'cancel' }
      });
      return;
    }
    this.emitInteractionUpdate(interaction);
  }

  private async findActiveRuntimeTarget(
    providerSessionId: string
  ): Promise<ActiveAcpRuntimeTarget | undefined> {
    if (this.replayingProviderSessionIds.has(providerSessionId)) return undefined;
    const session = await this.providerRuntime.getSessionByProviderId(
      providerSessionId,
      this.descriptor.id
    );
    if (!session || !isAcpReadOnlyRuntimeSession(session, this.profile)) {
      return undefined;
    }
    const run = await this.providerRuntime.getActiveRunForSession(session.id);
    if (!run || !this.activeRuntimePromptRunIds.has(run.id)) return undefined;
    const server = this.supervisor?.currentServer;
    if (
      !server ||
      (run.serverInstanceId !== undefined && run.serverInstanceId !== server.id)
    ) {
      return undefined;
    }
    return { session, run };
  }

  private async isKnownRuntimeSession(providerSessionId: string): Promise<boolean> {
    const session = await this.providerRuntime.getSessionByProviderId(
      providerSessionId,
      this.descriptor.id
    );
    return Boolean(
      session && isAcpReadOnlyRuntimeSession(session, this.profile)
    );
  }

  private async handleRuntimeNotification(
    target: ActiveAcpRuntimeTarget,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!this.activeRuntimePromptRunIds.has(target.run.id)) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = textFromAcpContent(update.content);
        if (text !== undefined) {
          await this.bufferRuntimeOutput(target.run, text, raw, this.messageIdOf(target.run.id, update));
        }
        return;
      }
      case 'tool_call':
        if (typeof update.toolCallId === 'string') this.noteToolCall(target.run.id, update.toolCallId);
        return;
      case 'current_mode_update':
      case 'config_option_update': {
        const providerSessionId = target.session.providerSessionId;
        const current = providerSessionId
          ? this.nativeSessions.get(providerSessionId)
          : undefined;
        const currentModeId = update.sessionUpdate === 'config_option_update'
          ? modeOfConfigUpdate(current, update.configOptions)
          : update.currentModeId;
        if (typeof currentModeId !== 'string') return;
        if (current?.modes) {
          this.nativeSessions.set(current.sessionId, {
            ...current,
            modes: { ...current.modes, currentModeId }
          });
        }
        const policy = requireAcpReadOnlyTurnPolicy(this.profile);
        if (policy.kind !== 'SESSION_MODE') return;
        if (currentModeId === policy.modeId) return;
        const reason =
          `${this.descriptor.displayName} left required read-only mode ${policy.modeId} during the turn. ` +
          'Task Monki stopped the provider process and will not continue this turn.';
        await this.appendRuntimeDiagnostic(target.run, reason, raw.sequence);
        await this.quarantineRuntimeGeneration(reason, false);
        return;
      }
      default:
        // The bounded protocol journal remains the evidence for usage, plans,
        // read tools, and provider extensions. Shared read-only workflows need
        // only normalized text and terminal state in the common store.
        return;
    }
  }

  private async denyRuntimePermission(input: {
    client: AcpRpcClient;
    generation: number;
    request: AcpJsonRpcRequest;
    raw: AgentProtocolMessageReference;
    run: AgentRuntimeRunRecord;
    options: readonly AcpPermissionOption[];
  }): Promise<void> {
    if (!this.isCurrentClientEvent(input.client, input.generation, input.raw)) return;
    const safeRejectOptions = input.options.filter(
      (option) =>
        option.kind === 'reject_once' &&
        isSafeProviderIdentifier(option.optionId, this.sensitiveValues)
    );
    const reject = safeRejectOptions.length === 1 ? safeRejectOptions[0] : undefined;
    let journaled = false;
    let responseRaw: AgentProtocolMessageReference;
    try {
      responseRaw = await input.client.respond(
        input.request.id,
        reject
          ? {
              outcome: {
                outcome: 'selected',
                optionId: reject.optionId
              }
            }
          : { outcome: { outcome: 'cancelled' } },
        async () => {
          journaled = true;
        }
      );
    } catch (cause) {
      const reason =
        'Task Monki denied an ACP permission request during a read-only turn, ' +
        `but response delivery is ambiguous${journaled ? ' after journaling' : ''}: ${this.redactProviderText(errorMessage(cause))}`;
      await this.markRuntimeRecoveryRequired(input.run.id, reason);
      await this.quarantineRuntimeGeneration(reason, false);
      return;
    }
    const reason = reject
      ? 'Task Monki denied an ACP permission request with the provider\'s one-time rejection option.'
      : 'Task Monki denied an ACP permission request by cancelling it because no unique safe one-time rejection option was available.';
    await this.appendRuntimeDiagnostic(input.run, reason, input.raw.sequence);
    await this.providerRuntime.recordTelemetry({
      id: acpProtocolOperationId(
        'runtime/permission-denied',
        input.raw,
        input.run.id,
        responseRaw.sequence
      ),
      kind: 'PROTOCOL_REFERENCE',
      owner: input.run.owner,
      sessionId: input.run.sessionId,
      runId: input.run.id,
      serverInstanceId: input.raw.serverInstanceId,
      clientOperationId: acpProtocolOperationId(
        'runtime/permission-denied-telemetry',
        input.raw,
        input.run.id
      ),
      payload: {
        denied: true,
        outcome: reject ? 'reject_once' : 'cancelled',
        requestRaw: input.raw,
        responseRaw
      },
      observedAt: new Date().toISOString()
    });
  }

  private async bufferRuntimeOutput(
    run: AgentRuntimeRunRecord,
    providerText: string,
    raw: AgentProtocolMessageReference,
    messageId: string
  ): Promise<void> {
    let buffer = this.runtimeOutputBuffers.get(run.id);
    if (!buffer) {
      const artifact = await this.providerRuntime.getArtifact(run.outputArtifactId);
      buffer = {
        chunks: [],
        byteCount: 0,
        firstSequence: raw.sequence,
        lastSequence: raw.sequence,
        serverInstanceId: raw.serverInstanceId,
        credentialCarry: '',
        truncated: Boolean(
          artifact && artifact.byteCount >= AGENT_RUNTIME_LIMITS.maxArtifactBytes
        )
      };
      this.runtimeOutputBuffers.set(run.id, buffer);
    }
    if (buffer.serverInstanceId !== raw.serverInstanceId || buffer.truncated) return;
    // One text holds the whole turn: a blank line parts its messages.
    const parted = buffer.messageId !== undefined && buffer.messageId !== messageId ? `\n\n${providerText}` : providerText;
    buffer.messageId = messageId;
    const redacted = redactAcpStreamChunk(
      buffer.credentialCarry,
      parted,
      this.sensitiveValues
    );
    buffer.credentialCarry = redacted.carry;
    buffer.lastSequence = raw.sequence;
    if (redacted.text) {
      const artifact = await this.providerRuntime.getArtifact(run.outputArtifactId);
      const persistedBytes = artifact?.byteCount ?? 0;
      const available = Math.max(
        0,
        AGENT_RUNTIME_LIMITS.maxArtifactBytes - persistedBytes - buffer.byteCount
      );
      const accepted = utf8Prefix(redacted.text, available);
      if (accepted) {
        buffer.chunks.push(accepted);
        buffer.byteCount += Buffer.byteLength(accepted, 'utf8');
      }
      if (accepted !== redacted.text) {
        buffer.truncated = true;
        buffer.credentialCarry = '';
        await this.appendRuntimeDiagnostic(
          run,
          `ACP output exceeded the ${AGENT_RUNTIME_LIMITS.maxArtifactBytes}-byte runtime artifact limit and was truncated.`,
          raw.sequence
        );
      }
    }
    if (buffer.byteCount >= STREAM_OUTPUT_FLUSH_BYTES) {
      await this.flushRuntimeOutput(run.id, false);
    } else {
      this.scheduleRuntimeOutputFlush(run.id, buffer);
    }
  }

  private scheduleRuntimeOutputFlush(
    runId: string,
    buffer: AcpRuntimeOutputBuffer
  ): void {
    if (buffer.timer || buffer.byteCount === 0) return;
    const timer = setTimeout(() => {
      if (buffer.timer === timer) buffer.timer = undefined;
      this.enqueueInbound(() => this.flushRuntimeOutput(runId, false));
    }, STREAM_OUTPUT_FLUSH_INTERVAL_MS);
    timer.unref();
    buffer.timer = timer;
  }

  private async flushRuntimeOutput(runId: string, terminal: boolean): Promise<void> {
    const buffer = this.runtimeOutputBuffers.get(runId);
    if (!buffer) return;
    if (buffer.timer) clearTimeout(buffer.timer);
    buffer.timer = undefined;
    if (terminal && buffer.credentialCarry) {
      const run = await this.providerRuntime.getRun(runId);
      if (run) {
        const artifact = await this.providerRuntime.getArtifact(run.outputArtifactId);
        const available = Math.max(
          0,
          AGENT_RUNTIME_LIMITS.maxArtifactBytes -
            (artifact?.byteCount ?? 0) -
            buffer.byteCount
        );
        const marker = utf8Prefix(REDACTED_CREDENTIAL, available);
        if (marker) {
          buffer.chunks.push(marker);
          buffer.byteCount += Buffer.byteLength(marker, 'utf8');
        }
      }
      buffer.credentialCarry = '';
    }
    const text = buffer.chunks.join('');
    if (!text) {
      if (terminal || buffer.truncated) this.discardRuntimeOutputBuffer(runId);
      return;
    }
    const run = await this.providerRuntime.getRun(runId);
    if (!run || !this.activeRuntimePromptRunIds.has(runId)) {
      this.discardRuntimeOutputBuffer(runId);
      return;
    }
    if (!run.providerTurnId && !terminal) {
      this.scheduleRuntimeOutputFlush(runId, buffer);
      return;
    }
    try {
      await this.providerRuntime.appendArtifact(
        run.outputArtifactId,
        text,
        acpRuntimeOperationId(
          'runtime/output',
          run.id,
          buffer.serverInstanceId,
          buffer.firstSequence,
          buffer.lastSequence,
          text
        )
      );
    } catch (cause) {
      const reason =
        cause instanceof AgentRuntimeArtifactMutationAmbiguousError
          ? 'Task Monki cannot prove whether ACP output was persisted. It will not append the same bytes again.'
          : `Task Monki could not persist ACP output: ${this.redactProviderText(errorMessage(cause))}`;
      this.discardRuntimeOutputBuffer(runId);
      await this.markRuntimeRecoveryRequired(run.id, reason);
      await this.quarantineRuntimeGeneration(reason, false);
      return;
    }
    buffer.chunks = [];
    buffer.byteCount = 0;
    buffer.firstSequence = buffer.lastSequence + 1;
    await this.updateRuntimeRun(
      run.id,
      { lastEventAt: new Date().toISOString() },
      acpRuntimeOperationId(
        'runtime/output-observed',
        run.id,
        buffer.serverInstanceId,
        buffer.lastSequence
      )
    );
    for (const segment of splitUtf8Text(text, STREAM_TEXT_SEGMENT_BYTES)) {
      this.emitRuntimeTurnEvent({
        type: 'DELTA',
        runId: run.id,
        providerTurnId: run.providerTurnId!,
        text: segment,
        observedAt: new Date().toISOString()
      });
    }
    if (terminal || buffer.truncated) this.discardRuntimeOutputBuffer(runId);
  }

  private discardRuntimeOutputBuffer(runId: string): void {
    const buffer = this.runtimeOutputBuffers.get(runId);
    if (buffer?.timer) clearTimeout(buffer.timer);
    this.runtimeOutputBuffers.delete(runId);
  }

  private async appendRuntimeDiagnostic(
    run: AgentRuntimeRunRecord,
    diagnostic: string,
    sequence: number | string
  ): Promise<void> {
    const artifact = await this.providerRuntime.getArtifact(run.diagnosticArtifactId);
    if (!artifact || artifact.byteCount >= AGENT_RUNTIME_LIMITS.maxArtifactBytes) return;
    const prefix = artifact.byteCount > 0 ? '\n' : '';
    const text = utf8Prefix(
      `${prefix}${this.redactProviderText(diagnostic)}`,
      AGENT_RUNTIME_LIMITS.maxArtifactBytes - artifact.byteCount
    );
    if (!text) return;
    await this.providerRuntime.appendArtifact(
      artifact.id,
      text,
      acpRuntimeOperationId('runtime/diagnostic', run.id, sequence, text)
    );
  }

  private async finalizeRuntimePrompt(
    runId: string,
    response: AcpRpcResult<unknown>
  ): Promise<void> {
    if (!this.activeRuntimePromptRunIds.has(runId)) return;
    let prompt: ReturnType<typeof parsePromptResponse>;
    try {
      prompt = parsePromptResponse(response.result);
    } catch (cause) {
      await this.flushRuntimeOutput(runId, true);
      await this.settleRuntimeRun(
        runId,
        'failed',
        `ACP prompt response violated the negotiated schema: ${this.redactProviderText(errorMessage(cause))}`,
        response.raw
      );
      return;
    }
    await this.flushRuntimeOutput(runId, true);
    const run = await this.providerRuntime.getRun(runId);
    if (!run || !this.activeRuntimePromptRunIds.has(runId)) return;
    const output = await this.providerRuntime.readArtifact(run.outputArtifactId);
    const mapped =
      run.status === 'INTERRUPTING'
        ? 'interrupted'
        : mapAcpStopReason(prompt.stopReason);
    const noOutput = mapped === 'completed' && output.trim().length === 0;
    const status = noOutput ? 'failed' : mapped;
    const error = noOutput
      ? AGENT_ENDED_REASON
      : mapped === 'failed'
        ? `ACP ended the read-only turn with ${prompt.stopReason}.`
        : undefined;
    await this.settleRuntimeRun(runId, status, error, response.raw);
  }

  private async failRuntimePrompt(runId: string, cause: unknown): Promise<void> {
    if (!this.activeRuntimePromptRunIds.has(runId)) return;
    if (cause instanceof AcpAmbiguousMutationError) {
      await this.markRuntimeRecoveryRequired(
        runId,
        `ACP read-only prompt outcome is ambiguous and will not be replayed: ${this.redactProviderText(cause.message)}`
      );
      return;
    }
    await this.flushRuntimeOutput(runId, true);
    await this.settleRuntimeRun(
      runId,
      'failed',
      acpFailureWords(cause, this.redactProviderText(errorMessage(cause)), (text) => this.redactProviderText(text)),
      undefined,
      this.connectionRefusal(cause)
    );
  }

  private async settleRuntimeRun(
    runId: string,
    status: 'completed' | 'interrupted' | 'failed',
    error?: string,
    raw?: AgentProtocolMessageReference,
    connectionRefusal?: AgentConnectionRefusalReason
  ): Promise<void> {
    let run = await this.providerRuntime.getRun(runId);
    if (!run || isTerminalRuntimeStatus(run.status)) {
      this.clearRuntimeTurnState(runId, run?.providerTurnId);
      return;
    }
    const completedAt = new Date().toISOString();
    const terminalStatus =
      status === 'completed'
        ? 'COMPLETED'
        : status === 'interrupted'
          ? 'INTERRUPTED'
          : 'FAILED';
    run = await this.updateRuntimeRun(
      run.id,
      {
        status: terminalStatus,
        delivery: 'TERMINAL',
        ...(run.interruptDelivery ? { interruptDelivery: 'TERMINAL' as const } : {}),
        recoveryState: 'NONE',
        terminalReason: error,
        providerTerminalSource: 'ACP_PROMPT_RESPONSE',
        ...(raw ? { providerTerminalRawMessage: raw } : {}),
        lastEventAt: completedAt,
        endedAt: completedAt
      },
      acpRuntimeOperationId(
        'runtime/terminal',
        run.id,
        run.providerTurnId,
        terminalStatus,
        raw?.sequence
      )
    );
    const session = await this.providerRuntime.getSession(run.sessionId);
    if (session) {
      await this.updateRuntimeSession(
        session.id,
        {
          status: status === 'failed' ? 'SYSTEM_ERROR' : 'IDLE',
          materialized: true,
          lastAttachedAt: completedAt
        },
        acpRuntimeOperationId('runtime/session-terminal', session.id, run.id)
      );
    }
    const providerTurnId = run.providerTurnId;
    this.clearRuntimeTurnState(run.id, providerTurnId);
    if (providerTurnId) {
      // `connectionRefusal` rides the TERMINAL event as the core reads it.
      const terminal: AcpRuntimeTerminalEvent = {
        type: 'TERMINAL',
        runId: run.id,
        providerTurnId,
        status,
        ...(error ? { error: this.redactProviderText(error) } : {}),
        ...(connectionRefusal ? { connectionRefusal } : {}),
        completedAt
      };
      this.emitRuntimeTurnEvent(terminal);
    }
    this.schedulePendingRuntimeReset();
  }

  private async markRuntimeRecoveryRequired(
    runId: string,
    reason: string,
    emitEvent = true
  ): Promise<void> {
    const run = await this.providerRuntime.getRun(runId);
    if (!run || isTerminalRuntimeStatus(run.status) || run.status === 'RECOVERY_REQUIRED') {
      return;
    }
    const observedAt = new Date().toISOString();
    const updated = await this.updateRuntimeRun(
      run.id,
      {
        status: 'RECOVERY_REQUIRED',
        delivery: run.delivery === 'SENDING' ? 'AMBIGUOUS' : run.delivery,
        ...(run.status === 'INTERRUPTING'
          ? { interruptDelivery: 'AMBIGUOUS' as const }
          : {}),
        recoveryState: 'REQUIRES_USER_ACTION',
        terminalReason: this.redactProviderText(reason),
        lastEventAt: observedAt
      },
      acpRuntimeOperationId('runtime/recovery-required', run.id, reason)
    );
    const session = await this.providerRuntime.getSession(updated.sessionId);
    if (session && session.status !== 'NOT_LOADED') {
      await this.updateRuntimeSession(
        session.id,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId('runtime/session-recovery', session.id, updated.id)
      );
    }
    const providerTurnId = updated.providerTurnId;
    this.clearRuntimeTurnState(updated.id, providerTurnId);
    if (emitEvent) {
      this.emitRuntimeTurnEvent({
        type: 'RECOVERY_REQUIRED',
        runId: updated.id,
        providerTurnId,
        reason: this.redactProviderText(reason),
        observedAt
      });
    }
  }

  private clearRuntimeTurnState(runId: string, providerTurnId?: string): void {
    this.activeRuntimePromptRunIds.delete(runId);
    this.activePromptRunIds.delete(runId);
    this.discardRuntimeOutputBuffer(runId);
    this.clearInterruptDeadline(runId);
    if (providerTurnId) this.clearInterruptDeadline(providerTurnId);
  }

  private async updateRuntimeSession(
    sessionId: string,
    update: Parameters<AgentRuntimeStore['updateSession']>[2],
    operationId: string
  ): Promise<AgentRuntimeSessionRecord> {
    let session = await this.providerRuntime.getSession(sessionId);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (!session) throw new Error(`Agent runtime session not found: ${sessionId}`);
      try {
        return await this.providerRuntime.updateSession(
          session.id,
          session.recordRevision,
          update,
          `${operationId}:${attempt}`
        );
      } catch (cause) {
        const latest = await this.providerRuntime.getSession(sessionId);
        if (!latest || latest.recordRevision === session.recordRevision || attempt === 3) {
          throw cause;
        }
        session = latest;
      }
    }
    throw new Error(`Agent runtime session update failed: ${sessionId}`);
  }

  private async updateRuntimeRun(
    runId: string,
    update: Parameters<AgentRuntimeStore['updateRun']>[2],
    operationId: string
  ): Promise<AgentRuntimeRunRecord> {
    let run = await this.providerRuntime.getRun(runId);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (!run) throw new Error(`Agent runtime run not found: ${runId}`);
      try {
        return await this.providerRuntime.updateRun(
          run.id,
          run.recordRevision,
          update,
          `${operationId}:${attempt}`
        );
      } catch (cause) {
        const latest = await this.providerRuntime.getRun(runId);
        if (!latest || latest.recordRevision === run.recordRevision || attempt === 3) {
          throw cause;
        }
        run = latest;
      }
    }
    throw new Error(`Agent runtime run update failed: ${runId}`);
  }

  private armRuntimeInterruptDeadline(
    runId: string,
    providerTurnId: string
  ): void {
    this.clearInterruptDeadline(runId);
    const timer = setTimeout(() => {
      this.interruptTimers.delete(runId);
      this.enqueueInbound(async () => {
        const run = await this.providerRuntime.getRun(runId);
        if (
          !run ||
          run.providerTurnId !== providerTurnId ||
          run.status !== 'INTERRUPTING'
        ) {
          return;
        }
        const reason =
          'ACP acknowledged cancellation but did not confirm a terminal read-only turn before the deadline.';
        try {
          await this.quarantineRuntimeGeneration(reason, false);
        } catch (cause) {
          await this.markRuntimeRecoveryRequired(
            run.id,
            `${reason} Task Monki could not confirm that the ACP process stopped: ${errorMessage(cause)}`,
            false
          );
          return;
        }
        await this.markRuntimeRecoveryRequired(run.id, reason);
      });
    }, this.interruptCompletionTimeoutMs);
    timer.unref();
    this.interruptTimers.set(runId, timer);
  }

  private emitRuntimeTurnEvent(event: AgentRuntimeTurnEvent): void {
    for (const listener of this.runtimeTurnListeners) listener(event);
  }

  private async respondToAutomaticPermission(input: {
    client: AcpRpcClient;
    generation: number;
    request: AcpJsonRpcRequest;
    raw: AgentProtocolMessageReference;
    option: AcpPermissionOption;
  }): Promise<void> {
    if (!this.isCurrentClientEvent(input.client, input.generation, input.raw)) return;
    let journaled = false;
    try {
      await input.client.respond(
        input.request.id,
        {
          outcome: {
            outcome: 'selected',
            optionId: input.option.optionId
          }
        },
        async () => {
          journaled = true;
        }
      );
    } catch (cause) {
      const detail = journaled
        ? 'The exact automatic permission response was journaled, but delivery could not be confirmed.'
        : 'The exact automatic permission response could not be journaled and delivered.';
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/request_permission',
        detail,
        false
      );
      throw new AgentMutationAmbiguousError(
        'session/request_permission',
        `${detail} ${errorMessage(cause)}`
      );
    }
  }

  private async handleContentChunk(
    run: RunRecord,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const providerText = textFromAcpContent(update.content);
    if (providerText === undefined) return;
    const providerMessageId = this.messageIdOf(run.id, update);
    // ACP providers can reuse one messageId while moving output from a thought
    // stream to the final assistant stream. The semantic channel is therefore
    // part of Task Monki's durable item identity.
    const messageId = `${update.sessionUpdate}:${providerMessageId}`;
    const type =
      update.sessionUpdate === 'agent_message_chunk'
        ? 'AGENT_MESSAGE'
        : update.sessionUpdate === 'agent_thought_chunk'
          ? 'REASONING_SUMMARY'
          : 'USER_MESSAGE';
    let buffer = this.getOrCreateStreamBuffer(run);
    let priorCarry = buffer.credentialCarries.get(update.sessionUpdate);
    if (priorCarry && priorCarry.messageId !== messageId) {
      await this.materializeCredentialCarry(run, update.sessionUpdate, priorCarry);
      buffer = this.getOrCreateStreamBuffer(run);
      priorCarry = undefined;
    }
    const redacted = redactAcpStreamChunk(
      priorCarry?.text ?? '',
      providerText,
      this.sensitiveValues
    );
    await this.updateCredentialCarry(buffer, run, update.sessionUpdate, {
      text: redacted.carry,
      messageId,
      updateType: update.sessionUpdate,
      itemType: type,
      raw
    });
    await this.bufferRedactedContent(
      run,
      messageId,
      update.sessionUpdate,
      type,
      raw,
      redacted.text,
      true
    );
    buffer = this.getOrCreateStreamBuffer(run);

    if (
      buffer.outputBytes >= STREAM_OUTPUT_FLUSH_BYTES ||
      buffer.output.length >= MAX_BUFFERED_OUTPUT_GROUPS
    ) {
      await this.flushBufferedStreamOutput(run.id);
    } else {
      this.scheduleBufferedStreamOutputFlush(buffer);
    }
  }

  private async flushRunContent(runId: string, terminal: boolean): Promise<void> {
    if (terminal) await this.flushCredentialCarries(runId);
    this.appEvents.liveOutput.flush(runId);
    await this.flushBufferedStreamOutput(runId);
    await this.materializeBufferedContentParts(runId, undefined, terminal);
    if (!terminal) return;
    for (const item of await this.taskRuntime.getAgentItemsForRun(runId)) {
      if (
        item.status === 'IN_PROGRESS' &&
        ['AGENT_MESSAGE', 'REASONING_SUMMARY', 'USER_MESSAGE'].includes(item.type)
      ) {
        await this.taskRuntime.upsertAgentItem(
          // Stored before the end, its words ended no later than that.
          { ...item, status: 'COMPLETED', providerCompletedAt: item.updatedAt },
          acpRuntimeOperationId('item/terminal', runId, item.id, terminal)
        );
      }
    }
    this.appEvents.liveOutput.end(runId);
  }

  private async flushAllContent(terminal: boolean): Promise<void> {
    const runIds = [...this.streamBuffers.keys()];
    for (const runId of runIds) await this.flushRunContent(runId, terminal);
  }

  private getOrCreateStreamBuffer(run: RunRecord): AcpRunStreamBuffer {
    const existing = this.streamBuffers.get(run.id);
    if (existing) return existing;
    const buffer: AcpRunStreamBuffer = {
      runId: run.id,
      sessionId: run.sessionId,
      parts: new Map(),
      partBytes: 0,
      output: [],
      outputBytes: 0,
      credentialCarries: new Map(),
      credentialCarryBytes: 0,
      outputAppendFailures: 0,
      persistenceRecoveryStarted: false
    };
    this.streamBuffers.set(run.id, buffer);
    return buffer;
  }

  private async updateCredentialCarry(
    buffer: AcpRunStreamBuffer,
    run: RunRecord,
    source: string,
    next: BufferedAcpCredentialCarry
  ): Promise<void> {
    const previousBytes = Buffer.byteLength(
      buffer.credentialCarries.get(source)?.text ?? '',
      'utf8'
    );
    const nextBytes = Buffer.byteLength(next.text, 'utf8');
    if (nextBytes > previousBytes) {
      await this.ensureStreamCapacity(nextBytes - previousBytes, run, run.id, next.messageId);
    }
    buffer = this.getOrCreateStreamBuffer(run);
    if (next.text) buffer.credentialCarries.set(source, next);
    else buffer.credentialCarries.delete(source);
    buffer.credentialCarryBytes = [...buffer.credentialCarries.values()].reduce(
      (total, carry) => total + Buffer.byteLength(carry.text, 'utf8'),
      0
    );
  }

  private async bufferRedactedContent(
    run: RunRecord,
    messageId: string,
    updateType: string,
    itemType: AgentItemRecord['type'],
    raw: AgentProtocolMessageReference,
    text: string,
    countEvent: boolean
  ): Promise<void> {
    const segments = text ? splitUtf8Text(text, STREAM_TEXT_SEGMENT_BYTES) : [''];
    let eventCounted = false;
    for (const segment of segments) {
      const byteCount = Buffer.byteLength(segment, 'utf8');
      const outputCopies = updateType === 'user_message_chunk' ? 1 : 2;
      await this.ensureStreamCapacity(
        byteCount * outputCopies,
        run,
        run.id,
        messageId
      );
      let buffer = this.getOrCreateStreamBuffer(run);
      let part = buffer.parts.get(messageId);
      if (!part && buffer.parts.size >= MAX_BUFFERED_STREAM_PARTS_PER_RUN) {
        const oldestPartId = buffer.parts.keys().next().value as string | undefined;
        if (oldestPartId) {
          await this.materializeBufferedContentParts(run.id, [oldestPartId], false);
          buffer = this.getOrCreateStreamBuffer(run);
        }
      }
      part = buffer.parts.get(messageId);
      const now = new Date().toISOString();
      if (!part) {
        part = {
          messageId,
          updateType,
          itemType,
          chunks: [],
          byteCount: 0,
          raw,
          eventCount: 0,
          startedAt: now,
          endedAt: now
        };
        buffer.parts.set(messageId, part);
      }
      if (countEvent && !eventCounted) {
        part.eventCount += 1;
        eventCounted = true;
      }
      part.raw = raw;
      part.endedAt = now;
      appendBufferedText(part.chunks, segment, byteCount);
      part.byteCount += byteCount;
      buffer.partBytes += byteCount;

      if (updateType !== 'user_message_chunk' && byteCount > 0) {
        // Shown as it passes redaction; the output artifact keeps it in batches.
        this.appEvents.liveOutput.add(run, { kind: updateType === 'agent_message_chunk' ? 'MESSAGE' : 'OTHER', itemId: messageId, text: segment, begunAt: part.startedAt });
        const previousOutput = buffer.output.at(-1);
        if (previousOutput?.messageId === messageId) {
          appendBufferedText(previousOutput.chunks, segment, byteCount);
          previousOutput.byteCount += byteCount;
        } else {
          buffer.output.push({
            source: updateType,
            messageId,
            chunks: [{ text: segment, byteCount }],
            byteCount
          });
        }
        buffer.outputBytes += byteCount;
      }
    }
  }

  private async flushCredentialCarries(runId: string): Promise<void> {
    const buffer = this.streamBuffers.get(runId);
    if (!buffer || buffer.credentialCarries.size === 0) return;
    const run = await this.taskRuntime.getRun(runId);
    if (!run) {
      this.discardStreamBuffer(runId);
      return;
    }
    // A trailing exact-secret prefix can never be proven safe without another
    // provider chunk. Terminal, loss, and shutdown therefore materialize only
    // a marker and discard the raw suffix.
    for (const [source, carry] of [...buffer.credentialCarries.entries()]) {
      await this.materializeCredentialCarry(run, source, carry);
    }
  }

  private async materializeCredentialCarry(
    run: RunRecord,
    source: string,
    carry: BufferedAcpCredentialCarry
  ): Promise<void> {
    await this.updateCredentialCarry(
      this.getOrCreateStreamBuffer(run),
      run,
      source,
      { ...carry, text: '' }
    );
    await this.bufferRedactedContent(
      run,
      carry.messageId,
      carry.updateType,
      carry.itemType,
      carry.raw,
      REDACTED_CREDENTIAL,
      false
    );
  }

  private retainedStreamBytes(): number {
    let total = 0;
    for (const buffer of this.streamBuffers.values()) {
      total += buffer.partBytes + buffer.outputBytes + buffer.credentialCarryBytes;
    }
    return total;
  }

  private async recoverStreamOutputPersistenceFailure(
    buffer: AcpRunStreamBuffer,
    run: RunRecord,
    cause: unknown
  ): Promise<void> {
    if (buffer.persistenceRecoveryStarted) return;
    buffer.persistenceRecoveryStarted = true;
    const ambiguity = cause instanceof AgentRuntimeArtifactMutationAmbiguousError;
    const reason = this.redactProviderText(
      ambiguity
        ? `Task Monki cannot prove the ACP output artifact after an ambiguous append for run ${run.id}. The same bytes will not be retried.`
        : buffer.outputAppendFailures > 0
          ? `Task Monki could not persist ACP output for run ${run.id} after ${buffer.outputAppendFailures} artifact append attempts: ${errorMessage(cause)}`
          : `Task Monki could not persist buffered ACP output for run ${run.id}: ${errorMessage(cause)}`
    );
    // Discard before quarantine yields so no timer, late callback, or runtime
    // loss flush can retry the same bytes or retain unbounded provider output.
    this.discardStreamBuffer(run.id);
    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      errorDiagnostic(
        'ACP_OUTPUT_PERSISTENCE_FAILED',
        'HEALTH',
        'ACP output could not be persisted safely.',
        reason
      ),
      'DEGRADED'
    );
    this.emitRuntimeUpdate();
    await this.quarantineRuntimeGeneration(reason, false);
  }

  private scheduleBufferedStreamOutputFlush(buffer: AcpRunStreamBuffer): void {
    if (buffer.timer || buffer.outputBytes === 0 || buffer.persistenceRecoveryStarted) return;
    const timer = setTimeout(() => {
      if (buffer.timer === timer) buffer.timer = undefined;
      this.enqueueInbound(() => this.flushBufferedStreamOutput(buffer.runId));
    }, buffer.outputAppendFailures ? this.options.outputRetryMs ?? STREAM_OUTPUT_RETRY_INTERVAL_MS : STREAM_OUTPUT_FLUSH_INTERVAL_MS);
    timer.unref();
    buffer.timer = timer;
  }

  private async flushBufferedStreamOutput(runId: string): Promise<void> {
    const buffer = this.streamBuffers.get(runId);
    if (!buffer) return;
    if (buffer.persistenceRecoveryStarted) {
      throw new Error(`ACP output persistence recovery is already active for run ${runId}.`);
    }
    if (buffer.timer) clearTimeout(buffer.timer);
    buffer.timer = undefined;
    if (buffer.outputBytes === 0) return;
    const run = await this.taskRuntime.getRun(runId);
    if (!run) {
      this.discardStreamBuffer(runId);
      return;
    }
    const output = buffer.output;
    const artifactText = output
      .map((entry, index) =>
        entry.source === 'agent_thought_chunk' && output[index - 1]?.source !== entry.source
          ? `\n[thought]\n${bufferedText(entry.chunks)}`
          : bufferedText(entry.chunks)
      )
      .join('');
    try {
      if (artifactText) {
        await this.taskRuntime.appendArtifact(
          run.outputArtifactId,
          artifactText,
          acpRuntimeOperationId('artifact/output', run.id, artifactText)
        );
      }
    } catch (cause) {
      buffer.outputAppendFailures += 1;
      if (
        cause instanceof AgentRuntimeArtifactMutationAmbiguousError ||
        buffer.outputAppendFailures >= MAX_STREAM_OUTPUT_APPEND_ATTEMPTS
      ) {
        await this.recoverStreamOutputPersistenceFailure(buffer, run, cause);
      } else {
        this.scheduleBufferedStreamOutputFlush(buffer);
      }
      throw cause;
    }
    buffer.output = [];
    buffer.outputBytes = 0;
    buffer.outputAppendFailures = 0;
    if (buffer.parts.size === 0 && buffer.credentialCarries.size === 0) {
      this.discardStreamBuffer(runId);
    }
  }

  private async materializeBufferedContentParts(
    runId: string,
    partIds?: readonly string[],
    terminal = false
  ): Promise<void> {
    const buffer = this.streamBuffers.get(runId);
    if (!buffer) return;
    const run = await this.taskRuntime.getRun(runId);
    if (!run) {
      this.discardStreamBuffer(runId);
      return;
    }
    const selectedIds = partIds ?? [...buffer.parts.keys()];
    for (const partId of selectedIds) {
      const part = buffer.parts.get(partId);
      if (!part) continue;
      const existing = await this.taskRuntime.getAgentItemByProviderId(run.id, part.messageId);
      const combined = `${itemText(existing)}${bufferedText(part.chunks)}`;
      await this.taskRuntime.upsertAgentItem({
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        sessionId: buffer.sessionId,
        providerItemId: part.messageId,
        type: part.itemType,
        status: terminal ? 'COMPLETED' : 'IN_PROGRESS',
        payload: newestTextPayload({ type: part.updateType, text: combined }),
        rawMessage: part.raw,
        providerStartedAt: existing?.providerStartedAt ?? part.startedAt,
        ...(terminal ? { providerCompletedAt: part.endedAt } : {})
      }, acpProtocolOperationId('item/stream-flush', part.raw, run.id, part.messageId));
      await this.recordRunActivity(run, part.updateType, part.raw, {
        providerItemId: part.messageId,
        coalescedEvents: part.eventCount
      });
      buffer.parts.delete(partId);
      buffer.partBytes = Math.max(0, buffer.partBytes - part.byteCount);
    }
    if (
      buffer.parts.size === 0 &&
      buffer.outputBytes === 0 &&
      buffer.credentialCarries.size === 0
    ) {
      this.discardStreamBuffer(runId);
    }
  }

  private async ensureStreamCapacity(
    requiredBytes: number,
    run: RunRecord,
    currentRunId: string,
    currentPartId: string
  ): Promise<void> {
    if (requiredBytes > MAX_BUFFERED_STREAM_BYTES) {
      throw new Error('ACP stream segment exceeds the retained-output limit.');
    }
    while (this.retainedStreamBytes() + requiredBytes > MAX_BUFFERED_STREAM_BYTES) {
      const output = [...this.streamBuffers.values()].find(
        (candidate) => candidate.outputBytes > 0 && !candidate.persistenceRecoveryStarted
      );
      if (output) {
        try {
          await this.flushBufferedStreamOutput(output.runId);
        } catch (cause) {
          const current = this.streamBuffers.get(output.runId);
          const outputRun = await this.taskRuntime.getRun(output.runId);
          if (current && outputRun) {
            await this.recoverStreamOutputPersistenceFailure(current, outputRun, cause);
          }
          throw cause;
        }
        continue;
      }
      const candidates = [...this.streamBuffers.values()].flatMap((buffer) =>
        [...buffer.parts.keys()].map((partId) => ({ runId: buffer.runId, partId }))
      );
      const oldest =
        candidates.find(
          (candidate) =>
            candidate.runId !== currentRunId || candidate.partId !== currentPartId
        ) ?? candidates[0];
      if (!oldest) break;
      try {
        await this.materializeBufferedContentParts(oldest.runId, [oldest.partId], false);
      } catch (cause) {
        const current = this.streamBuffers.get(oldest.runId);
        const bufferedRun = await this.taskRuntime.getRun(oldest.runId);
        if (current && bufferedRun) {
          await this.recoverStreamOutputPersistenceFailure(current, bufferedRun, cause);
        }
        throw cause;
      }
    }
    if (this.retainedStreamBytes() + requiredBytes > MAX_BUFFERED_STREAM_BYTES) {
      const buffer = this.streamBuffers.get(currentRunId);
      if (buffer) {
        await this.recoverStreamOutputPersistenceFailure(
          buffer,
          run,
          new Error('ACP could not free enough bounded stream capacity.')
        );
      }
      throw new Error('ACP could not retain provider output within its hard memory limit.');
    }
  }

  private discardStreamBuffer(runId: string): void {
    const buffer = this.streamBuffers.get(runId);
    if (!buffer) return;
    if (buffer.timer) clearTimeout(buffer.timer);
    this.streamBuffers.delete(runId);
  }

  private noteToolCall(runId: string, toolCallId: string): void {
    for (const other of this.lastToolCalls.keys()) {
      if (!this.activePromptRunIds.has(other) && !this.activeRuntimePromptRunIds.has(other)) this.lastToolCalls.delete(other);
    }
    this.lastToolCalls.set(runId, toolCallId);
  }

  /** The message a chunk belongs to: the one it names, else the text since the last tool call. */
  private messageIdOf(runId: string, update: AcpSessionUpdate): string {
    return typeof update.messageId === 'string'
      ? update.messageId
      : [runId, update.sessionUpdate, this.lastToolCalls.get(runId)].filter(Boolean).join(':');
  }

  private async handleToolUpdate(
    run: RunRecord,
    update: AcpToolCallUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (typeof update.toolCallId !== 'string') return;
    const existing = await this.taskRuntime.getAgentItemByProviderId(run.id, update.toolCallId);
    const toolCall = mergeAcpToolCallUpdate(existing?.payload, update);
    await this.taskRuntime.upsertAgentItem({
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      providerItemId: update.toolCallId,
      type: this.taskMonkiClientToolName(run, toolCall)
        ? 'MCP_TOOL_CALL'
        : this.profile.shortensMemory?.(toolCall) ? 'CONTEXT_COMPACTION' : mapAcpToolKind(toolCall.kind),
      status: mapAcpToolStatus(toolCall.status),
      payload: this.boundedItemPayload(
        this.redactProviderValue(sanitizeAcpAttachmentContent(toolCall, this.options.attachmentName))
      ),
      rawMessage: raw
    }, acpProtocolOperationId('item/tool-call', raw, run.id, update.toolCallId));
  }

  /** Marks the commands that a turn leaves running as it ends. One that ended before that is none, though no message said so. */
  private async markCommandsLeftRunning(run: RunRecord, items: readonly AgentItemRecord[]): Promise<void> {
    const { backgroundCommand } = this.profile;
    if (!backgroundCommand) return;
    for (const item of items) {
      if (!isRecord(item.payload)) continue;
      const command = backgroundCommand(item.payload);
      if (!command || !processRuns(command.pid)) continue;
      await this.taskRuntime.upsertAgentItem({
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        sessionId: run.sessionId,
        providerItemId: item.providerItemId,
        type: item.type,
        status: item.status,
        payload: { ...item.payload, [LEFT_RUNNING]: true } as AgentJsonValue
      }, acpRuntimeOperationId('item/left-running', run.id, item.providerItemId));
    }
  }

  private async handlePlan(
    run: RunRecord,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    await this.taskRuntime.recordAgentPlanRevision({
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      runtimeId: this.descriptor.id,
      steps: this.redactProviderValue(mapAcpPlanEntries(update.entries)),
      rawMessage: raw
    }, acpProtocolOperationId('plan/revision', raw, run.id));
  }

  private async handleUsage(
    session: AgentSessionRecord,
    run: RunRecord | undefined,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!Number.isSafeInteger(update.used) || !Number.isSafeInteger(update.size)) return;
    const used = update.used as number;
    await this.taskRuntime.recordAgentUsageSnapshot({
      taskId: session.taskId,
      iterationId: session.iterationId,
      sessionId: session.id,
      runId: run?.id,
      runtimeId: this.descriptor.id,
      total: emptyUsage(used),
      last: emptyUsage(0),
      modelContextWindow: update.size as number,
      rawMessage: raw
    }, acpProtocolOperationId('usage/context', raw, session.id, run?.id));
  }

  private async handleConfigUpdate(
    session: AgentSessionRecord,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!session.providerSessionId) return;
    let configOptions: AcpSessionConfigOption[];
    try {
      const parsed = parseConfigOptions(update.configOptions);
      if (!parsed) {
        throw new Error('ACP config update did not include configOptions.');
      }
      configOptions = parsed;
    } catch (cause) {
      await this.recordProtocolIncident(errorMessage(cause), raw);
      return;
    }
    const current = this.nativeSessions.get(session.providerSessionId) ?? {
      sessionId: session.providerSessionId,
      modes: null,
      configOptions: []
    };
    const state = {
      ...current,
      configOptions
    };
    await this.persistNativeState(
      session,
      state,
      raw,
      'session/update',
      'ACP reported a native session setting change',
      false
    );
  }

  private async handleModeUpdate(
    session: AgentSessionRecord,
    update: AcpSessionUpdate,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    if (!session.providerSessionId || typeof update.currentModeId !== 'string') return;
    const current = this.nativeSessions.get(session.providerSessionId);
    if (!current?.modes) return;
    await this.persistNativeState(
      session,
      { ...current, modes: { ...current.modes, currentModeId: update.currentModeId } },
      raw,
      'session/update',
      'ACP reported a native session setting change',
      false
    );
  }

  /** The mode in which every turn of a session runs that only reads, where its agent has a mode for it. */
  private requiredReadOnlyMode(session: Pick<AgentSessionRecord, 'id' | 'role' | 'requestedSettings'>): string | undefined {
    const policy = this.profile.readOnlyTurnPolicy;
    if (this.speaksForBot(session.id)) return this.requireBotSession().modeId;
    if (policy?.kind !== 'SESSION_MODE' || !isAcpReadOnlySettings(session.requestedSettings)) return undefined;
    return session.role === 'PREVIEW' ? policy.previewModeId ?? policy.modeId : policy.modeId;
  }

  /**
   * An agent that leaves its read-only mode could change files, and in a chat without a task they are the person's
   * own. Its turn ends there with its program, as a review's does.
   */
  private async holdReadOnlyMode(session: AgentSessionRecord, run: RunRecord | undefined, raw: AgentProtocolMessageReference): Promise<void> {
    const required = this.requiredReadOnlyMode(session);
    const current = session.providerSessionId ? this.nativeSessions.get(session.providerSessionId)?.modes?.currentModeId : undefined;
    if (!run || required === undefined || current === undefined || current === required) return;
    const terminalReason = `${this.descriptor.displayName} left its read-only mode, so Task Monki ended the turn.`;
    this.activePromptRunIds.delete(run.id);
    const ended = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
      createDomainEvent({
        type: 'AGENT_RUN_FAILED',
        taskId: run.taskId, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
        agentSessionId: run.sessionId, serverInstanceId: run.serverInstanceId, source: 'provider', payload: { terminalReason }
      }),
      ACTIVE_RUN_STATUSES,
      acpProtocolOperationId('run/left-read-only-mode', raw, run.id)
    );
    await this.quarantineRuntimeGeneration(terminalReason, false);
    if (!ended) return;
    this.appEvents.emit({
      type: 'run.terminal', taskId: run.taskId, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
      payload: { status: 'failed' }, at: new Date().toISOString()
    });
  }

  private async persistNativeState(
    session: AgentSessionRecord,
    state: AcpNativeSessionState,
    raw: AgentProtocolMessageReference,
    operation = 'session/update',
    appliedState = 'ACP reported a native session setting change',
    drainInboundBeforeReplacement = true
  ): Promise<void> {
    state = normalizeAcpOperationalSession(state);
    this.nativeSessions.set(state.sessionId, state);
    const observedSettings = this.projectObservedSettings(
      state,
      session.requestedSettings
    );
    try {
      await this.taskRuntime.updateAgentSession(
        session.id,
        { observedSettings },
        acpProtocolOperationId('session/settings-notification', raw, session.id)
      );
      await this.recordSettingsObservation(
        session,
        'THREAD_SETTINGS_NOTIFICATION',
        observedSettings,
        raw
      );
    } catch (cause) {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        operation,
        `${appliedState}, but Task Monki could not durably record the observed state.`,
        drainInboundBeforeReplacement
      );
      throw new AgentMutationAmbiguousError(
        operation,
        `${appliedState}, but Task Monki could not persist the observed state: ${errorMessage(cause)}`
      );
    }
    this.emitRuntimeUpdate();
  }

  private async finalizePrompt(
    deliveredRun: RunRecord,
    response: AcpRpcResult<unknown>
  ): Promise<void> {
    const runId = deliveredRun.id;
    // Runtime loss and interrupt timeout remove a run from this set before
    // marking it ambiguous. A late response must not reverse recovery.
    if (!this.activePromptRunIds.delete(runId)) return;
    await this.revokeDesignToolGrantSafely(deliveredRun);
    const run = await this.taskRuntime.getRun(runId);
    if (!run || !PROMPT_OWNED_RUN_STATUSES.includes(run.status)) return;

    let prompt: ReturnType<typeof parsePromptResponse>;
    try {
      prompt = parsePromptResponse(response.result);
    } catch (cause) {
      const detail = `ACP prompt response violated the negotiated schema: ${errorMessage(cause)}`;
      let finalArtifactId: string | undefined;
      try {
        await this.taskRuntime.applyTaskRuntimeEvent(
          createDomainEvent({
            type: 'AGENT_PROTOCOL_INCIDENT',
            taskId: run.taskId,
            iterationId: run.iterationId,
            runId: run.id,
            worktreeId: run.worktreeId,
            agentSessionId: run.sessionId,
            serverInstanceId: response.raw.serverInstanceId,
            source: 'provider',
            payload: { detail, rawMessage: response.raw }
          }),
          acpProtocolOperationId('event/protocol-incident', response.raw, run.id, detail)
        );
        finalArtifactId = await this.persistPromptFailure(
          run,
          new Error(detail),
          response.raw
        );
      } catch (persistenceCause) {
        await this.recoverDefinitivePromptFinalization(
          run,
          response.raw,
          persistenceCause
        );
        return;
      }
      if (finalArtifactId) {
        this.appEvents.emit({
          type: 'run.terminal',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          payload: { status: 'failed', finalArtifactId },
          at: new Date().toISOString()
        });
        this.schedulePendingRuntimeReset();
      }
      return;
    }

    let terminal: 'completed' | 'failed' | 'interrupted';
    let finalArtifactId: string;
    try {
      await this.flushRunContent(run.id, true);
      const items = [...await this.taskRuntime.getAgentItemsForRun(run.id)].sort(
        (left, right) => left.createdAt.localeCompare(right.createdAt)
      );
      await this.markCommandsLeftRunning(run, items);
      const messages = items
        .filter((item) => item.type === 'AGENT_MESSAGE')
        .map(itemText)
        .filter((text) => text.trim());
      // Each provider message is its own item, so the turn's final message is its last one with
      // text, as the other runtimes record it; the earlier ones stay in the transcript. A
      // profile's failure text is matched against everything the turn said.
      const finalMessage = messages.at(-1) ?? '';
      const failureDiagnostic = acpStopFailureDiagnostic(prompt.stopReason);
      const finalArtifactContent = formatFinalArtifact(
        this.profile.descriptor.displayName,
        prompt.stopReason,
        finalMessage,
        failureDiagnostic
      );
      const finalArtifact = await this.taskRuntime.writeFinalArtifact(
        run.taskId,
        run.id,
        finalArtifactContent,
        acpRuntimeOperationId('artifact/final', run.id, prompt.stopReason, finalArtifactContent)
      );
      // An agent whose request was refused can cancel its own turn. Nobody stopped it: what it said is its answer.
      const endedItself = prompt.stopReason === 'cancelled' && run.status !== 'INTERRUPTING';
      const cutOff = endedItself && this.shuttingDown;
      terminal = failureDiagnostic || cutOff ? 'failed' : endedItself && finalMessage ? 'completed' : mapAcpStopReason(prompt.stopReason);
      const type =
        terminal === 'completed'
          ? 'AGENT_RUN_COMPLETED'
          : terminal === 'interrupted'
            ? 'AGENT_RUN_INTERRUPTED'
            : 'AGENT_RUN_FAILED';
      await this.taskRuntime.updateRun(run.id, {
        finalMessage: finalMessage || undefined,
        providerTerminalRawMessage: response.raw
      }, acpProtocolOperationId('run/terminal-details', response.raw, run.id));
      const terminalPublished = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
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
            terminalStatus: terminal,
            terminalReason: cutOff ? APP_CLOSED_REASON : endedItself && !finalMessage ? AGENT_ENDED_REASON : prompt.stopReason,
            ...(failureDiagnostic ? { error: failureDiagnostic } : {}),
            finalArtifactId: finalArtifact.id,
            agentReviewStatus: 'NOT_RUN'
          }
        }),
        PROMPT_OWNED_RUN_STATUSES,
        acpProtocolOperationId('event/run-terminal', response.raw, run.id, terminal, finalArtifact.id)
      );
      if (!terminalPublished) {
        throw new Error(
          `ACP run ${run.id} no longer owned its prompt when terminal persistence completed.`
        );
      }
      await this.taskRuntime.updateAgentSession(
        run.sessionId,
        { status: 'IDLE' },
        acpProtocolOperationId('session/turn-finished', response.raw, run.sessionId, run.id)
      );
      this.clearInterruptDeadline(run.id);
      finalArtifactId = finalArtifact.id;
    } catch (cause) {
      await this.recoverDefinitivePromptFinalization(run, response.raw, cause);
      return;
    }
    this.appEvents.emit({
      type: 'run.terminal',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { status: terminal, finalArtifactId },
      at: new Date().toISOString()
    });
    this.schedulePendingRuntimeReset();
  }

  private async handlePromptFailure(
    deliveredRun: RunRecord,
    cause: unknown,
    providerTerminalRawMessage?: AgentProtocolMessageReference
  ): Promise<void> {
    const runId = deliveredRun.id;
    if (!this.activePromptRunIds.delete(runId)) return;
    this.clearInterruptDeadline(runId);
    await this.revokeDesignToolGrantSafely(deliveredRun);
    const run = await this.taskRuntime.getRun(runId);
    if (!run || !PROMPT_OWNED_RUN_STATUSES.includes(run.status)) return;
    const connectionRefusal = this.connectionRefusal(cause);
    let finalArtifactId: string | undefined;
    try {
      finalArtifactId = await this.persistPromptFailure(
        run,
        cause,
        providerTerminalRawMessage,
        connectionRefusal
      );
    } catch (persistenceCause) {
      await this.recoverDefinitivePromptFinalization(
        run,
        providerTerminalRawMessage,
        persistenceCause
      );
      return;
    }
    if (finalArtifactId) {
      this.appEvents.emit({
        type: 'run.terminal',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: { status: 'failed', finalArtifactId, ...(connectionRefusal ? { connectionRefusal } : {}) },
        at: new Date().toISOString()
      });
      this.schedulePendingRuntimeReset();
    }
  }

  private async persistPromptFailure(
    run: RunRecord,
    cause: unknown,
    providerTerminalRawMessage?: AgentProtocolMessageReference,
    connectionRefusal?: AgentConnectionRefusalReason
  ): Promise<string | undefined> {
    const failureMessage = acpFailureWords(cause, this.redactProviderText(errorMessage(cause)), (text) => this.redactProviderText(text));
    await this.flushRunContent(run.id, true);
    await this.staleRunInteractions(run, failureMessage);
    if (cause instanceof AcpAmbiguousMutationError) {
      const recoveryPublished = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
        createDomainEvent({
          type: 'AGENT_MUTATION_AMBIGUOUS',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId: run.serverInstanceId,
          source: 'provider',
          payload: { operation: cause.method, reason: failureMessage }
        }),
        PROMPT_OWNED_RUN_STATUSES,
        acpRuntimeOperationId('event/prompt-ambiguous', run.id, cause.method, failureMessage)
      );
      if (!recoveryPublished) {
        throw new Error(
          `ACP run ${run.id} no longer owned its prompt when ambiguity persistence completed.`
        );
      }
      await this.taskRuntime.updateAgentSession(
        run.sessionId,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId('session/prompt-ambiguous', run.sessionId, run.id, failureMessage)
      );
      this.appEvents.emit({
        type: 'run.state.updated',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        payload: {
          eventType: 'session/prompt/ambiguous',
          reason: failureMessage,
          automaticReplay: false
        },
        at: new Date().toISOString()
      });
      return undefined;
    }
    const finalArtifactContent = `# ${this.profile.descriptor.displayName} turn failed\n\n${failureMessage}\n`;
    const finalArtifact = await this.taskRuntime.writeFinalArtifact(
      run.taskId,
      run.id,
      finalArtifactContent,
      acpRuntimeOperationId('artifact/failure', run.id, finalArtifactContent)
    );
    if (providerTerminalRawMessage) {
      await this.taskRuntime.updateRun(
        run.id,
        { providerTerminalRawMessage },
        acpProtocolOperationId('run/failure-details', providerTerminalRawMessage, run.id)
      );
    }
    const terminalPublished = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
      createDomainEvent({
        type: 'AGENT_RUN_FAILED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'provider',
        payload: {
          terminalStatus: 'failed',
          error: failureMessage,
          finalArtifactId: finalArtifact.id,
          ...(connectionRefusal ? { connectionRefusal } : {})
        }
      }),
      PROMPT_OWNED_RUN_STATUSES,
      acpRuntimeOperationId('event/run-failed', run.id, failureMessage, finalArtifact.id)
    );
    if (!terminalPublished) {
      throw new Error(
        `ACP run ${run.id} no longer owned its prompt when failure persistence completed.`
      );
    }
    await this.taskRuntime.updateAgentSession(
      run.sessionId,
      { status: 'SYSTEM_ERROR' },
      acpRuntimeOperationId('session/run-failed', run.sessionId, run.id, failureMessage)
    );
    return finalArtifact.id;
  }

  /**
   * A provider interaction is already blocking its prompt when it
   * reaches this boundary. If Task Monki cannot durably expose the request and
   * its awaiting state together, cancel it when the same client generation is
   * still writable, publish no-replay recovery, and fence the application-
   * scoped process. The provider must never remain blocked behind an action the
   * user cannot see.
   */
  private async recoverInteractionMaterializationFailure(input: {
    client: AcpRpcClient;
    generation: number;
    request: AcpJsonRpcRequest;
    raw: AgentProtocolMessageReference;
    run: RunRecord;
    session: AgentSessionRecord;
    cause: unknown;
    method: 'session/request_permission' | 'elicitation/create';
    label: 'permission request' | 'elicitation';
    cancelResult: unknown;
  }): Promise<void> {
    const { client, generation, request, raw, run, session, cause } = input;
    this.activePromptRunIds.delete(run.id);
    this.clearInterruptDeadline(run.id);

    let cancellationRawMessage: AgentProtocolMessageReference | undefined;
    let cancellationFailure: unknown;
    if (this.isCurrentClientEvent(client, generation, raw)) {
      try {
        cancellationRawMessage = await client.respond(request.id, input.cancelResult);
      } catch (responseCause) {
        cancellationFailure = responseCause;
      }
    } else {
      cancellationFailure = new Error(
        `The ${input.label} belongs to a client generation that is no longer current.`
      );
    }

    const materializationError = this.redactProviderText(errorMessage(cause));
    const reason =
      `ACP ${input.label} could not be materialized durably: ${materializationError}. ` +
      'Task Monki will not approve or replay the blocked prompt.';
    let recoveryPublicationFailure: unknown;
    try {
      await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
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
            operation: `${input.method}/materialize`,
            reason,
            automaticResubmission: false,
            requestRawMessage: raw,
            ...(cancellationRawMessage ? { cancellationRawMessage } : {})
          }
        }),
        PROMPT_OWNED_RUN_STATUSES,
        acpProtocolOperationId('event/interaction-materialization-failed', raw, run.id, reason)
      );
    } catch (recoveryCause) {
      recoveryPublicationFailure = recoveryCause;
    }

    let sessionPublicationFailure: unknown;
    try {
      await this.taskRuntime.updateAgentSession(
        session.id,
        { status: 'NOT_LOADED' },
        acpProtocolOperationId('session/interaction-materialization-failed', raw, session.id, run.id)
      );
    } catch (sessionCause) {
      sessionPublicationFailure = sessionCause;
    }

    let interactionPublicationFailure: unknown;
    try {
      await this.staleRunInteractions(run, reason);
    } catch (interactionCause) {
      interactionPublicationFailure = interactionCause;
    }

    let quarantineFailure: unknown;
    try {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        `${input.method} materialization`,
        `${reason} Cancellation delivery was ${
          cancellationRawMessage ? 'submitted' : 'not confirmed'
        }.`,
        false
      );
    } catch (quarantineCause) {
      quarantineFailure = quarantineCause;
    }

    const [currentRun, currentSession, snapshot] = await Promise.all([
      this.taskRuntime.getRun(run.id).catch(() => undefined),
      this.taskRuntime.getAgentSession(session.id).catch(() => undefined),
      this.taskRuntime.snapshot().catch(() => undefined)
    ]);
    const runIsSafe = Boolean(
      currentRun &&
        (currentRun.status === 'RECOVERY_REQUIRED' ||
          ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(currentRun.status))
    );
    const sessionIsSafe = currentSession?.status === 'NOT_LOADED';
    const interactionIsSafe =
      snapshot?.interactionRequests.some(
        (interaction) =>
          interaction.runId === run.id &&
          ['PENDING', 'RESPONDING'].includes(interaction.status)
      ) !== true;
    const processIsFenced =
      this.boundClient !== client ||
      Boolean(this.runtimeQuarantinePromise) ||
      Boolean(this.runtimeSafetyFence);

    if (
      !runIsSafe ||
      !sessionIsSafe ||
      !interactionIsSafe ||
      !processIsFenced ||
      quarantineFailure
    ) {
      const failure = new AggregateError(
        [
          cause,
          cancellationFailure,
          recoveryPublicationFailure,
          sessionPublicationFailure,
          interactionPublicationFailure,
          quarantineFailure
        ].filter((value) => value !== undefined),
        'ACP interaction materialization failed and safe recovery ownership could not be established.'
      );
      throw this.latchRuntimeSafetyFence(failure);
    }

    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      warningDiagnostic(
        'INTERACTION_MATERIALIZATION_FAILED',
        'HEALTH',
        `ACP ${input.label} could not be exposed safely.`,
        `${reason} Cancellation delivery was ${
          cancellationRawMessage ? 'submitted before quarantine' : 'not confirmed before quarantine'
        }.`
      )
    );
    this.emitRuntimeUpdate();
    this.appEvents.emit({
      type: 'run.state.updated',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: {
        eventType: `${input.method}/materialization-recovery`,
        recoveryState: currentRun?.recoveryState,
        cancellationSubmitted: Boolean(cancellationRawMessage),
        automaticReplay: false
      },
      at: new Date().toISOString()
    });
  }

  /**
   * A prompt response is a one-shot ACP message. Once this adapter claims it,
   * process restart cannot replay the response and prompt retry could duplicate
   * provider work. If local finalization then fails, preserve any terminal run
   * already projected; otherwise publish recovery-required, unload the session,
   * and quarantine the application-scoped process before it can be reused.
   */
  private async recoverDefinitivePromptFinalization(
    run: RunRecord,
    raw: AgentProtocolMessageReference | undefined,
    cause: unknown
  ): Promise<void> {
    this.clearInterruptDeadline(run.id);
    const reason = this.redactProviderText(
      `ACP received a definitive prompt response, but Task Monki could not persist its terminal state: ${errorMessage(cause)}`
    );
    let recoveryPublicationFailure: unknown;
    try {
      const current = await this.taskRuntime.getRun(run.id);
      if (current) {
        await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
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
              operation: 'session/prompt/finalize',
              reason,
              automaticResubmission: false,
              rawMessage: raw
            }
          }),
          PROMPT_OWNED_RUN_STATUSES,
          raw
            ? acpProtocolOperationId('event/prompt-finalization-failed', raw, current.id, reason)
            : acpRuntimeOperationId('event/prompt-finalization-failed', current.id, reason)
        );
      }
      await this.taskRuntime.updateAgentSession(
        run.sessionId,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId('session/prompt-finalization-failed', run.sessionId, run.id, reason)
      );
    } catch (recoveryCause) {
      recoveryPublicationFailure = recoveryCause;
    }

    let quarantineFailure: unknown;
    try {
      await this.quarantineRuntimeAfterAmbiguousMutation(
        'session/prompt finalization',
        `${reason} The consumed response will not be replayed.`,
        false
      );
    } catch (quarantineCause) {
      quarantineFailure = quarantineCause;
    }

    const [currentRun, currentSession] = await Promise.all([
      this.taskRuntime.getRun(run.id).catch(() => undefined),
      this.taskRuntime.getAgentSession(run.sessionId).catch(() => undefined)
    ]);
    const runIsSafe = Boolean(
      currentRun &&
        (currentRun.status === 'RECOVERY_REQUIRED' ||
          ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(currentRun.status))
    );
    const sessionIsSafe = Boolean(currentSession && currentSession.status !== 'ACTIVE');
    if (!runIsSafe || !sessionIsSafe || quarantineFailure) {
      throw new AggregateError(
        [cause, recoveryPublicationFailure, quarantineFailure].filter(
          (failure) => failure !== undefined
        ),
        'ACP prompt terminal persistence failed and recovery ownership could not be established.'
      );
    }

    this.appEvents.emit({
      type: 'run.state.updated',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: {
        eventType: 'session/prompt/finalization-recovery',
        recoveryState: currentRun?.recoveryState,
        automaticReplay: false
      },
      at: new Date().toISOString()
    });
  }

  private async staleRunInteractions(run: RunRecord, reason: string): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    for (const interaction of snapshot.interactionRequests.filter(
      (candidate) =>
        candidate.runId === run.id && ['PENDING', 'RESPONDING'].includes(candidate.status)
    )) {
      const stale = await this.taskRuntime.transitionInteractionRequest(
        interaction.id,
        interaction.status,
        {
          status: 'STALE',
          resolution: { reason },
          resolvedAt: new Date().toISOString()
        },
        acpRuntimeOperationId('interaction/stale', interaction.id, interaction.status, reason)
      );
      this.emitInteractionUpdate(stale);
    }
  }

  /**
   * ACP session updates do not carry a prompt ID. Once delivery or
   * cancellation becomes ambiguous, keeping the application-scoped process
   * alive could attribute late output from the old prompt to a replacement
   * run. Stop and forget the whole process before any session can be reused.
   */
  private async quarantineRuntimeAfterAmbiguousMutation(
    operation: string,
    detail: string,
    drainInboundBeforeReplacement = true
  ): Promise<void> {
    await this.quarantineRuntimeGeneration(
      `Task Monki quarantined the ACP process after ambiguous ${operation}. ${detail}`,
      drainInboundBeforeReplacement
    );
  }

  private async quarantineRuntimeGeneration(
    reason: string,
    drainInboundBeforeReplacement: boolean
  ): Promise<void> {
    if (this.runtimeSafetyFence) throw this.runtimeSafetyFence;
    if (this.runtimeQuarantinePromise) {
      // An inbound callback can discover the same ambiguity while a foreground
      // quarantine is draining this queue. Waiting from that callback would
      // make the quarantine wait on itself.
      if (drainInboundBeforeReplacement) await this.runtimeQuarantinePromise;
      return;
    }
    const quarantine = this.quarantineRuntime(
      reason,
      drainInboundBeforeReplacement
    );
    this.runtimeQuarantinePromise = quarantine;
    try {
      await quarantine;
    } catch (cause) {
      throw this.latchRuntimeSafetyFence(
        `ACP process quarantine failed and the runtime cannot be reused safely: ${errorMessage(cause)}`
      );
    } finally {
      if (this.runtimeQuarantinePromise === quarantine) {
        this.runtimeQuarantinePromise = undefined;
      }
    }
  }

  private async quarantineRuntime(
    reason: string,
    drainInboundBeforeReplacement: boolean
  ): Promise<void> {
    const supervisor = this.supervisor;
    const server = supervisor?.currentServer;
    if (!supervisor || !server) return;
    const client = this.boundClient;
    const inboundAtFence = this.inboundQueue;

    // Invalidate synchronously, before process shutdown yields. Every already
    // queued or subsequently delivered callback from this client is now a
    // no-op, even if a replacement process is later bound.
    this.invalidateBoundClient(client);
    // The provider process may outlive an unconfirmed shutdown. Remove its
    // generation-bound bridge credentials before waiting on that shutdown.
    await this.releaseDesignToolGrantsForGeneration(server.id).catch((cause) =>
      this.noteDesignToolCleanupFailure(cause)
    );
    let shutdownFailure: unknown;
    try {
      await supervisor.shutdown();
    } catch (cause) {
      shutdownFailure = cause;
    }
    const safetyFenceReason = supervisor.safetyFenceReason;
    if (shutdownFailure || safetyFenceReason || supervisor.currentClient) {
      const failureDetail = shutdownFailure
        ? errorMessage(shutdownFailure)
        : safetyFenceReason ?? 'The ACP client remained connected after quarantine.';
      this.preflightState = appendRuntimeDiagnostic(
        this.preflightState,
        errorDiagnostic(
          'RUNTIME_QUARANTINE_INCOMPLETE',
          'SECURITY',
          'ACP process quarantine reported an incomplete shutdown.',
          failureDetail
        ),
        'FAILED'
      );
      this.emitRuntimeUpdate();
      throw new Error(`ACP process quarantine failed: ${failureDetail}`, {
        cause: shutdownFailure
      });
    }
    // Foreground mutations can safely wait for all work that was queued at the
    // fence. An inbound callback cannot await its own queue tail; in that case
    // generation invalidation provides the same logical drain and the callback
    // must unwind before later queued work can execute.
    if (drainInboundBeforeReplacement) await inboundAtFence;
    await this.handleRuntimeLoss(server.id, reason);
    await this.reconcileOwnProcesses();
    if (this.supervisor === supervisor) this.supervisor = undefined;
  }

  private latchRuntimeSafetyFence(reason: unknown): Error {
    if (!this.runtimeSafetyFence) {
      this.runtimeSafetyFence = new Error(
        `ACP runtime is safety-fenced until Task Monki restarts. ${this.redactProviderText(
          errorMessage(reason)
        )}`
      );
    }
    return this.runtimeSafetyFence;
  }

  private async handleRuntimeLoss(
    serverInstanceId: string,
    reason = AGENT_CLOSED_REASON
  ): Promise<void> {
    reason = this.redactProviderText(reason);
    await this.releaseDesignToolGrantsForGeneration(serverInstanceId).catch((cause: unknown) => this.noteDesignToolCleanupFailure(cause));
    const loadedProviderSessionIds = new Set(this.nativeSessions.keys());
    const provisionalLocalSessionIds = new Set(this.provisionalProviderSessionIds.keys());
    const runtimeSnapshot = await this.providerRuntime.snapshot();
    const runtimeSessions = this.ownsSharedRuntimeSessions()
      ? runtimeSnapshot.sessions.filter(
      (session) =>
        session.runtimeId === this.descriptor.id &&
        isAcpReadOnlyRuntimeSession(session, this.profile) &&
        this.ownsConnection(session.connectionId)
      )
      : [];
    const runtimeSessionIds = new Set(runtimeSessions.map((session) => session.id));
    const runtimeRuns = runtimeSnapshot.runs.filter(
      (run) =>
        runtimeSessionIds.has(run.sessionId) &&
        run.serverInstanceId === serverInstanceId &&
        ACTIVE_RUN_STATUSES.includes(run.status)
    );
    for (const run of runtimeRuns) {
      try {
        await this.flushRuntimeOutput(run.id, true);
      } catch {
        // Recovery below remains authoritative if buffered output cannot be
        // persisted during process loss.
      }
      await this.markRuntimeRecoveryRequired(
        run.id,
        `${reason} Prompt outcome is ambiguous and will not be replayed.`
      );
    }
    this.preflightState = {
      ...this.preflightState,
      readiness: createRuntimeReadiness(
        'DEGRADED',
        `${reason} Existing turns require recovery; a new session can relaunch the runtime.`,
        {
          checks: {
            ...this.preflightState.readiness.checks,
            initialization: 'FAILED'
          },
          diagnostics: [
            ...this.preflightState.readiness.diagnostics,
            errorDiagnostic(
              'RUNTIME_EXITED',
              'HEALTH',
              reason
            )
          ],
          nextAction: { kind: 'RETRY', label: 'Start a new provider session' }
        }
      )
    };
    this.nativeSessions.clear();
    this.activePromptRunIds.clear();
    this.activeRuntimePromptRunIds.clear();
    this.initializeResponse = undefined;
    this.invalidateBoundClient();
    const snapshot = await this.taskRuntime.snapshot();
    const sessionConnections = new Map(
      runtimeSnapshot.sessions.map((session) => [session.id, session.connectionId])
    );
    const ownSessions = new Set(snapshot.agentSessions.filter((session) => this.ownsTaskSession(session)).map((session) => session.id));
    const affectedRuns = snapshot.runs.filter(
      (candidate) =>
        candidate.runtimeId === this.descriptor.id &&
        !runtimeSessionIds.has(candidate.sessionId) &&
        candidate.serverInstanceId === serverInstanceId &&
        ACTIVE_RUN_STATUSES.includes(candidate.status) &&
        ownSessions.has(candidate.sessionId) &&
        this.ownsConnection(sessionConnections.get(candidate.sessionId))
    );
    // A turn whose delivery was in doubt when its process was stopped is lost with it.
    const doubtfulRuns = snapshot.runs.filter((candidate) =>
      candidate.runtimeId === this.descriptor.id && candidate.status === 'RECOVERY_REQUIRED' &&
      candidate.serverInstanceId === serverInstanceId && !runtimeSessionIds.has(candidate.sessionId) &&
      ownSessions.has(candidate.sessionId) && this.ownsConnection(sessionConnections.get(candidate.sessionId)));
    for (const run of doubtfulRuns) this.emitTurnLost(run, reason);
    const unloadedTaskSessionIds = new Set<string>();
    for (const run of affectedRuns) {
      await this.flushRunContent(run.id, true);
      const lossPublished = await this.taskRuntime.applyTaskRuntimeEventIfRunStatus(
        createDomainEvent({
          type: 'AGENT_RUNTIME_LOST',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          agentSessionId: run.sessionId,
          serverInstanceId,
          source: 'provider',
          payload: { reason }
        }),
        [run.status],
        acpRuntimeOperationId('event/runtime-lost', run.id, serverInstanceId, run.status, reason)
      );
      if (!lossPublished) continue;
      await this.taskRuntime.updateAgentSession(
        run.sessionId,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId('session/runtime-lost', run.sessionId, serverInstanceId, run.id)
      );
      unloadedTaskSessionIds.add(run.sessionId);
      this.emitTurnLost(run, reason);
    }
    // Every native session in an application-scoped ACP process becomes
    // unloaded when that process is fenced, including idle sessions without an
    // active run. Persist that boundary so UI and restart recovery cannot
    // mistake an old provider session for a currently attached one.
    for (const session of snapshot.agentSessions.filter(
      (candidate) =>
        ownSessions.has(candidate.id) &&
        candidate.runtimeId === this.descriptor.id &&
        !runtimeSessionIds.has(candidate.id) &&
        !unloadedTaskSessionIds.has(candidate.id) &&
        (provisionalLocalSessionIds.has(candidate.id) ||
          (candidate.providerSessionId !== undefined &&
            loadedProviderSessionIds.has(candidate.providerSessionId)))
    )) {
      if (session.status !== 'NOT_LOADED') {
        await this.taskRuntime.updateAgentSession(
          session.id,
          { status: 'NOT_LOADED' },
          acpRuntimeOperationId('session/runtime-lost-idle', session.id, serverInstanceId)
        );
      }
    }
    for (const runtimeSession of runtimeSessions) {
      const current = await this.providerRuntime.getSession(runtimeSession.id);
      if (!current || current.status === 'NOT_LOADED') continue;
      await this.updateRuntimeSession(
        current.id,
        { status: 'NOT_LOADED' },
        acpRuntimeOperationId(
          'runtime/session-lost-idle',
          current.id,
          serverInstanceId
        )
      );
    }
    for (const interaction of snapshot.interactionRequests.filter(
      (candidate) =>
        ownSessions.has(candidate.sessionId) &&
        candidate.serverInstanceId === serverInstanceId &&
        ['PENDING', 'RESPONDING'].includes(candidate.status)
    )) {
      const latest = await this.taskRuntime.getInteractionRequest(interaction.id);
      if (!latest || !['PENDING', 'RESPONDING'].includes(latest.status)) continue;
      try {
        const aborted = await this.taskRuntime.transitionInteractionRequest(
          latest.id,
          latest.status,
          {
            status: 'ABORTED_SERVER_LOST',
            resolution: { reason },
            resolvedAt: new Date().toISOString()
          },
          acpRuntimeOperationId('interaction/runtime-lost', latest.id, latest.status, serverInstanceId, reason)
        );
        this.emitInteractionUpdate(aborted);
      } catch (cause) {
        // A terminal prompt handler can resolve or stale the interaction while
        // process-loss reconciliation is running. That terminal state wins;
        // only propagate a failure if the interaction is still unresolved.
        const raced = await this.taskRuntime.getInteractionRequest(interaction.id);
        if (raced && ['PENDING', 'RESPONDING'].includes(raced.status)) throw cause;
      }
    }
    this.emitRuntimeUpdate();
    this.schedulePendingRuntimeReset();
  }

  /** Nothing will find this turn again: its process ended, and a prompt is never sent twice. */
  private emitTurnLost(run: RunRecord, reason?: string): void {
    this.appEvents.emit({
      type: 'run.state.updated',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      // Its own events keep the technical words.
      payload: { eventType: TURN_LOST_EVENT, ...(reason ? { reason: reason === APP_CLOSED_REASON ? reason : AGENT_CLOSED_REASON } : {}) },
      at: new Date().toISOString()
    });
  }

  private async recoverPersistedRuntimeLosses(): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    // A connection lane's process that runs now is not lost.
    const running = new Set(
      (this.runtimeRoot().connectionProcesses?.list() ?? [])
        .flatMap((lane) => [lane.adapter, ...(lane.adapter.readOnlyLane ? [lane.adapter.readOnlyLane] : [])])
        .flatMap((lane) => lane.supervisor?.running && lane.supervisor.currentServer ? [lane.supervisor.currentServer.id] : [])
    );
    for (const server of agentServersRequiringLossRecovery(
      snapshot,
      this.descriptor.id
    ).filter((candidate) => this.ownsServerArgv(candidate.argv) && !running.has(candidate.id))) {
      if (!['EXITED', 'FAILED', 'LOST'].includes(server.status)) {
        await this.providerRuntime.updateAgentServer(server.id, {
          status: 'LOST',
          disconnectedAt: new Date().toISOString(),
          exitedAt: new Date().toISOString(),
          exitReason: 'Task Monki restarted without the prior ACP process.'
        });
      }
      await this.handleRuntimeLoss(server.id, APP_CLOSED_REASON);
    }
  }

  private ownsServerArgv(argv: readonly string[]): boolean {
    const expected = this.options.runtimeLane === 'READ_ONLY'
      ? this.profile.readOnlyTurnPolicy?.kind === 'DEDICATED_PROCESS'
        ? this.profile.readOnlyTurnPolicy.launchArgv
        : this.profile.argv
      : this.profile.argv;
    // A bundled runtime's records name its loader and entry first.
    return JSON.stringify(profileArgvOfLaunch(argv)) === JSON.stringify(expected);
  }

  private async cancelPendingInteractions(run: RunRecord, client: AcpRpcClient): Promise<void> {
    const snapshot = await this.taskRuntime.snapshot();
    for (const interaction of snapshot.interactionRequests.filter(
      (candidate) => candidate.runId === run.id && candidate.status === 'PENDING'
    )) {
      const responding = await this.taskRuntime.transitionInteractionRequest(
        interaction.id,
        'PENDING',
        {
          status: 'RESPONDING',
          respondedAt: new Date().toISOString()
        },
        acpRuntimeOperationId('interaction/cancel-intent', interaction.id, interaction.requestedAt)
      );
      const raw = await client.respond(
        responding.providerRequestId,
        isAcpPermissionInteraction(responding)
          ? { outcome: { outcome: 'cancelled' } }
          : { action: 'cancel' },
        async (reference) => {
          await this.taskRuntime.transitionInteractionRequest(responding.id, 'RESPONDING', {
            status: 'RESPONDING',
            responseRawMessage: reference
          }, acpProtocolOperationId('interaction/cancel-sent', reference, responding.id));
        }
      );
      const canceled = await this.taskRuntime.transitionInteractionRequest(
        responding.id,
        'RESPONDING',
        {
          status: 'CANCELED',
          responseRawMessage: raw,
          resolution: isAcpPermissionInteraction(responding)
            ? { outcome: 'cancelled' }
            : { action: 'cancel' },
          resolvedAt: new Date().toISOString()
        },
        acpProtocolOperationId('interaction/cancel-acknowledged', raw, responding.id)
      );
      this.emitInteractionUpdate(canceled);
    }
  }

  private armInterruptDeadline(runId: string): void {
    this.clearInterruptDeadline(runId);
    const timer = setTimeout(() => {
      this.interruptTimers.delete(runId);
      this.enqueueInbound(async () => {
        const run = await this.taskRuntime.getRun(runId);
        if (!run || run.status !== 'INTERRUPTING') return;
        await this.taskRuntime.applyTaskRuntimeEvent(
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
              operation: 'session/cancel',
              reason: 'ACP agent did not return a cancelled prompt response before the deadline.'
            }
          }),
          acpRuntimeOperationId('event/interrupt-timeout', run.id, run.serverInstanceId)
        );
        await this.quarantineRuntimeAfterAmbiguousMutation(
          'session/cancel',
          `The provider did not confirm cancellation for run ${run.id} before the deadline.`,
          false
        );
        this.appEvents.emit({
          type: 'run.state.updated',
          taskId: run.taskId,
          iterationId: run.iterationId,
          runId: run.id,
          worktreeId: run.worktreeId,
          payload: {
            eventType: 'session/cancel/ambiguous',
            recoveryState: 'RECOVERY_REQUIRED'
          },
          at: new Date().toISOString()
        });
      });
    }, this.interruptCompletionTimeoutMs);
    timer.unref();
    this.interruptTimers.set(runId, timer);
  }

  private clearInterruptDeadline(runId: string): void {
    const timer = this.interruptTimers.get(runId);
    if (timer) clearTimeout(timer);
    this.interruptTimers.delete(runId);
  }

  private async recordSettingsObservation(
    session: AgentSessionRecord,
    source:
      | 'TASK_MONKI_RESOLUTION'
      | 'THREAD_START_RESPONSE'
      | 'THREAD_RESUME_RESPONSE'
      | 'THREAD_SETTINGS_NOTIFICATION',
    settings: AgentExecutionSettings,
    rawMessage?: AgentProtocolMessageReference,
    detail?: string
  ): Promise<void> {
    await this.taskRuntime.recordAgentSettingsObservation({
      taskId: session.taskId,
      iterationId: session.iterationId,
      sessionId: session.id,
      runtimeId: this.descriptor.id,
      source,
      settings,
      detail,
      rawMessage
    }, rawMessage
      ? acpProtocolOperationId('settings/observed', rawMessage, session.id, source)
      : acpRuntimeOperationId('settings/observed', session.id, source, settings, detail));
  }

  private async recordRunActivity(
    run: RunRecord,
    eventType: string,
    raw: AgentProtocolMessageReference,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    const payload = this.redactProviderValue({ eventType, ...details, rawMessage: raw });
    await this.taskRuntime.applyTaskRuntimeEvent(
      createDomainEvent({
        type: 'AGENT_ACTIVITY_RECEIVED',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: run.serverInstanceId,
        source: 'provider',
        payload
      }),
      acpProtocolOperationId('event/activity', raw, run.id, eventType, details)
    );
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

  private async recordExtensionTelemetry(
    method: string,
    params: unknown,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    const providerSessionId =
      isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined;
    const session = providerSessionId
      ? await this.taskRuntime.getAgentSessionByProviderId(this.descriptor.id, providerSessionId)
      : undefined;
    const run = session ? await this.taskRuntime.getActiveRunForSession(session.id) : undefined;
    if (run && this.activePromptRunIds.has(run.id)) {
      await this.recordRunActivity(run, `extension:${method}`, raw);
    }
  }

  private async recordProtocolIncident(
    detail: string,
    raw: AgentProtocolMessageReference
  ): Promise<void> {
    detail = this.redactProviderText(detail);
    const readingRunId = this.activeRuntimePromptRunIds.values().next().value;
    if (this.options.runtimeLane === 'READ_ONLY' && typeof readingRunId === 'string') {
      const run = await this.providerRuntime.getRun(readingRunId);
      if (run) await this.appendRuntimeDiagnostic(run, detail, raw.sequence);
      return;
    }
    const runs = await this.taskRuntime.getRunsRequiringRecovery({ runtimeId: this.descriptor.id });
    // An incident is the turn's of the process that sent it, never another process's.
    const run = runs.find((candidate) => candidate.serverInstanceId === raw.serverInstanceId);
    if (!run) return;
    await this.taskRuntime.applyTaskRuntimeEvent(
      createDomainEvent({
        type: 'AGENT_PROTOCOL_INCIDENT',
        taskId: run.taskId,
        iterationId: run.iterationId,
        runId: run.id,
        worktreeId: run.worktreeId,
        agentSessionId: run.sessionId,
        serverInstanceId: raw.serverInstanceId,
        source: 'provider',
        payload: { detail, rawMessage: raw }
      }),
      acpProtocolOperationId('event/protocol-incident', raw, run.id, detail)
    );
    this.appEvents.emit({
      type: 'run.diagnostic',
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      worktreeId: run.worktreeId,
      payload: { detail, rawMessage: raw },
      at: new Date().toISOString()
    });
  }

  private currentCapabilities(): AgentRuntimeCapabilities {
    const negotiated = this.initializeResponse
      ? {
          prompt: this.initializeResponse.agentCapabilities.promptCapabilities,
          steering: isRecord(this.initializeResponse._meta?.steering) && this.initializeResponse._meta.steering.supported === true,
          runtimeVersion: this.resolvedRuntime?.version,
          platform: process.platform
        }
      : this.resolvedRuntime
        ? { runtimeVersion: this.resolvedRuntime.version, platform: process.platform }
        : { platform: process.platform };
    const capabilities = acpCapabilities(this.profile, negotiated);
    const designSkillAccessFailure = this.designSkillAccessFailure();
    return {
      ...capabilities,
      extensions: {
        ...capabilities.extensions,
        'task-monki.design-instructions': this.designSkillPack
          ? {
              maturity: 'stable' as const,
              detail: 'Maps the shared Design instruction profile to a bounded app-prepended ACP prompt block.'
            }
          : {
              maturity: 'unsupported' as const,
              detail:
                this.designSkillFailure ??
                'The app-owned Design skill pack has not been validated yet.'
            },
        'task-monki.design-skill-access': !designSkillAccessFailure
          ? {
              maturity: 'stable' as const,
              detail:
                'The validated app-owned skill catalog gives exact skill files to the Design agent. ACP additional directories are used only when negotiated.'
            }
          : {
              maturity: 'unsupported' as const,
              detail: designSkillAccessFailure
            },
        'task-monki.design-browser-verification': this.options.clientToolBridge
          ? {
              maturity: 'stable' as const,
              detail: 'A generation-bound packaged inspect_design MCP bridge is configured.'
            }
          : {
              maturity: 'unsupported' as const,
              detail: 'The packaged inspect_design MCP bridge has not been configured yet.'
            },
        'task-monki.browser-dev-isolation': {
          maturity: 'unsupported',
          detail: 'ACP negotiation does not attest OS process, filesystem, and network isolation.'
        }
      }
    };
  }

  private async prepareDesignSkillPack(): Promise<void> {
    if (this.designSkillLoadAttempted) return;
    this.designSkillLoadAttempted = true;
    if (!this.options.designSkillRoot) {
      this.designSkillFailure = 'The Task Monki host did not configure a Design skill root.';
      return;
    }
    try {
      this.designSkillPack = await loadDesignSkillPack(this.options.designSkillRoot);
      this.designSkillFailure = undefined;
    } catch (cause) {
      this.designSkillPack = undefined;
      this.designSkillFailure = errorMessage(cause);
    }
  }

  /** The folders beside its own that a session opens with, where its agent announces ACP's field for them. Another agent asks for each file, and `readsGivenFile` answers. */
  private additionalDirectories(design: AcpClientToolContext | undefined, given: readonly string[]): string[] {
    const takes = Boolean(this.initializeResponse?.agentCapabilities.sessionCapabilities?.additionalDirectories);
    return [...(this.designAdditionalDirectories(design) ?? []), ...(takes ? given : [])];
  }

  private designAdditionalDirectories(
    design: AcpClientToolContext | undefined
  ): string[] | undefined {
    if (design?.toolSet.id !== 'design') return undefined;
    const advertised = Boolean(
      this.initializeResponse?.agentCapabilities.sessionCapabilities
        ?.additionalDirectories
    );
    if (!advertised) {
      if (this.profile.designSkillAdditionalDirectoryRequired) {
        throw new Error(
          `${this.descriptor.displayName} did not advertise the additional-directories capability required by its qualified Design skill path.`
        );
      }
      return undefined;
    }
    return [this.requireDesignSkillPack().rootPath];
  }

  private designSkillAccessFailure(): string | undefined {
    if (!this.designSkillPack) {
      return (
        this.designSkillFailure ??
        'The app-owned Design skill pack has not been validated yet.'
      );
    }
    if (
      this.profile.designSkillAdditionalDirectoryRequired &&
      this.initializeResponse &&
      !this.initializeResponse.agentCapabilities.sessionCapabilities
        ?.additionalDirectories
    ) {
      return `${this.descriptor.displayName} did not advertise the additional-directories capability required by its qualified Design skill path.`;
    }
    return undefined;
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

  private designSessionContextForCreate(
    input: Pick<CreateAgentSession, 'mode' | 'instructionProfile'>,
    session: AgentSessionRecord
  ): AcpClientToolContext | undefined {
    const toolSet = input.mode ? this.toolSetFor(input.mode) : undefined;
    return toolSet ? { localSessionId: session.id, worktreeId: session.worktreeId, toolSet } : undefined;
  }

  private async designSessionContextForAttach(
    session: AgentSessionRecord
  ): Promise<AcpClientToolContext | undefined> {
    const run = await this.taskRuntime.getActiveRunForSession(session.id);
    const toolSet = run ? this.toolSetFor(run.mode) : undefined;
    if (!toolSet) return undefined;
    return { localSessionId: session.id, worktreeId: session.worktreeId, toolSet };
  }

  private async prepareDesignMcpServer(
    context: AcpClientToolContext
  ): Promise<AcpStdioMcpServer> {
    const bridge = this.options.clientToolBridge;
    if (!bridge) {
      throw new Error(`The packaged ${context.toolSet.label} tool MCP bridge is unavailable.`);
    }
    const providerGeneration = this.supervisor?.currentServer?.id;
    if (!providerGeneration) throw new Error('ACP runtime is not ready.');
    let grant = this.designToolGrants.get(context.localSessionId);
    if (
      grant &&
      (grant.providerGeneration !== providerGeneration ||
        grant.worktreeId !== context.worktreeId ||
        grant.toolSet !== context.toolSet.id)
    ) {
      await bridge.releaseSessionGrant(grant.grantId);
      this.designToolGrants.delete(context.localSessionId);
      grant = undefined;
    }
    if (!grant) {
      const created = await bridge.createSessionGrant({
        runtimeId: this.descriptor.id,
        sessionId: context.localSessionId,
        worktreeId: context.worktreeId,
        providerGeneration,
        toolSet: context.toolSet.id
      });
      grant = {
        grantId: created.id,
        providerGeneration,
        worktreeId: context.worktreeId,
        toolSet: context.toolSet.id,
        launch: created.launch
      };
      this.designToolGrants.set(context.localSessionId, grant);
    }
    return {
      name: context.toolSet.mcpServerName,
      command: grant.launch.executablePath,
      args: [...grant.launch.argv],
      env: Object.entries(grant.launch.environment)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) => ({ name, value }))
    };
  }

  private async activateDesignToolGrant(
    run: RunRecord,
    providerGeneration: string
  ): Promise<void> {
    const toolSet = this.toolSetFor(run.mode);
    if (!toolSet) return;
    const bridge = this.options.clientToolBridge;
    const grant = this.designToolGrants.get(run.sessionId);
    if (!bridge || !grant || grant.providerGeneration !== providerGeneration || grant.toolSet !== toolSet.id) {
      throw new Error(
        `The ${toolSet.label} tool MCP grant does not belong to the active ACP generation.`
      );
    }
    await bridge.activateGrant({
      grantId: grant.grantId,
      authority: {
        runtimeId: this.descriptor.id,
        sessionId: run.sessionId,
        runId: run.id,
        worktreeId: run.worktreeId,
        providerGeneration
      }
    });
  }

  /**
   * A read approval keeps the shared permission shape, so its exact provider
   * choices are read back from the journaled request it answers.
   */
  private async journaledPermissionOptions(
    interaction: InteractionRequestRecord
  ): Promise<AcpPermissionOption[]> {
    const { raw } = await this.providerRuntime.readProtocolMessage(interaction.requestRawMessage);
    const message: unknown = JSON.parse(raw);
    if (
      !isRecord(message) ||
      message.method !== 'session/request_permission' ||
      message.id !== interaction.providerRequestId
    ) {
      throw new Error('The journaled ACP permission request does not match this interaction.');
    }
    return parsePermissionRequest(message.params).options;
  }

  /** The app-owned tool this call names, when the run may call it in the current generation. */
  private activeClientTool(
    run: RunRecord,
    toolCall: AcpToolCallUpdate,
    providerGeneration: string
  ): string | undefined {
    const grant = this.designToolGrants.get(run.sessionId);
    return run.serverInstanceId === providerGeneration && grant?.providerGeneration === providerGeneration
      ? this.taskMonkiClientToolName(run, toolCall)
      : undefined;
  }

  /** Whether a call reads or searches in the folder with the files that the person gave to this task, and nowhere else. */
  private async readsGivenFile(run: RunRecord, kind: AcpToolCallUpdate['kind'], toolCall: AcpToolCallUpdate): Promise<boolean> {
    const asked = kind === 'read' || kind === 'search' ? pathsFromToolCall(toolCall) : [];
    if (!asked.some((candidate) => MANAGED_ATTACHMENT_PATH.test(`${candidate}${path.sep}`))) return false;
    const [folder] = await this.taskFilesFolder(run);
    return folder !== undefined && asked.every((candidate) => {
      const inside = path.relative(folder, path.resolve(candidate));
      return !path.isAbsolute(inside) && inside.split(path.sep)[0] !== '..';
    });
  }

  private taskMonkiClientToolName(run: RunRecord, toolCall: Pick<AcpToolCallUpdate, 'title' | 'kind' | 'rawInput' | '_meta'>): string | undefined {
    const toolSet = clientToolSetForMode(run.mode);
    return toolSet ? taskMonkiClientToolName(this.profile, toolCall, toolSet) : undefined;
  }

  private async revokeDesignToolGrant(run: RunRecord): Promise<void> {
    if (!clientToolSetForMode(run.mode)) return;
    const grant = this.designToolGrants.get(run.sessionId);
    if (
      !grant ||
      !run.serverInstanceId ||
      grant.providerGeneration !== run.serverInstanceId
    ) {
      return;
    }
    await this.options.clientToolBridge?.revokeGrant(grant.grantId);
  }

  private async revokeDesignToolGrantSafely(run: RunRecord): Promise<void> {
    try {
      await this.revokeDesignToolGrant(run);
    } catch (cause) {
      this.noteDesignToolCleanupFailure(cause);
    }
  }

  private async releaseDesignToolGrant(
    localSessionId: string,
    providerGeneration?: string
  ): Promise<void> {
    const grant = this.designToolGrants.get(localSessionId);
    if (!grant || (providerGeneration && grant.providerGeneration !== providerGeneration)) return;
    await this.options.clientToolBridge?.releaseSessionGrant(grant.grantId);
    this.designToolGrants.delete(localSessionId);
  }

  private async releaseDesignToolGrantSafely(localSessionId: string): Promise<void> {
    try {
      await this.releaseDesignToolGrant(localSessionId);
    } catch (cause) {
      this.noteDesignToolCleanupFailure(cause);
    }
  }

  private noteDesignToolCleanupFailure(cause: unknown): void {
    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      warningDiagnostic(
        'DESIGN_TOOL_CREDENTIAL_CLEANUP_FAILED',
        'HEALTH',
        'The Design tool credential was revoked, but its temporary file could not be removed.',
        this.redactProviderText(errorMessage(cause))
      ),
      this.preflightState.readiness.status === 'READY' ? 'DEGRADED' : undefined
    );
    this.emitRuntimeUpdate();
  }

  private async releaseDesignToolGrantsForGeneration(
    providerGeneration: string
  ): Promise<void> {
    await Promise.all(
      [...this.designToolGrants.entries()]
        .filter(([, grant]) => grant.providerGeneration === providerGeneration)
        .map(([sessionId]) =>
          this.releaseDesignToolGrant(sessionId, providerGeneration)
        )
    );
  }

  private async releaseAllDesignToolGrants(): Promise<void> {
    await Promise.all(
      [...this.designToolGrants.keys()].map((sessionId) =>
        this.releaseDesignToolGrant(sessionId)
      )
    );
  }

  /** The app's tools of a turn in this mode. Those between chats are the person's to turn off, and a read-only process has none. */
  private toolSetFor(mode: AgentRunMode): ClientToolSet | undefined {
    const set = clientToolSetForMode(mode);
    return set?.id === 'chats' && !(this.options.clientToolBridge && this.options.chatTools?.()) ? undefined : set;
  }

  /** The Design agent's instructions, which each of its turns carries. */
  private profileInstructions(
    input: Pick<StartAgentTurn, 'mode' | 'instructionProfile'>
  ): string | undefined {
    if ((input.mode === 'DESIGN') !== (input.instructionProfile === 'DESIGN')) {
      throw new Error('The DESIGN instruction profile is valid only for a Design turn.');
    }
    if (input.mode !== 'DESIGN') return undefined;
    if (!this.designSkillPack) {
      throw new Error(
        `Task Monki cannot start Design work because its skill pack is unavailable. ${
          this.designSkillFailure ?? 'The skill pack has not been validated.'
        }`
      );
    }
    return buildDesignAgentDeveloperInstructions(this.designSkillPack.catalog);
  }

  private refreshModels(): void {
    if (this.sessionModelCatalog) {
      const { models, currentValue } = this.sessionModelCatalog;
      // The profile's default where the agent lists it, else the model its new session runs on.
      const defaultModel = models.some((model) => model.value === this.profile.defaultModel) ? this.profile.defaultModel : currentValue;
      this.models = models.map((model) => {
        const reasoning = reasoningSelector(
          model.configOptions ?? []
        );
        const supportedReasoningEfforts = reasoning
          ? flattenSelectOptions(reasoning).map((choice) => choice.value)
          : [];
        const defaultReasoningEffort =
          reasoning && supportedReasoningEfforts.includes(reasoning.currentValue)
            ? reasoning.currentValue
            : undefined;
        return {
          ...acpModelIdentity(this.profile, model.value),
          runtimeId: this.descriptor.id,
          displayName: this.redactProviderText(model.name),
          hidden: false,
          supportedReasoningEfforts,
          defaultReasoningEffort,
          serviceTiers: [],
          inputModalities: this.modelInputModalities(model.value),
          designSupport: acpDesignSupport({
            profile: this.profile,
            promptCapabilities:
              this.initializeResponse?.agentCapabilities.promptCapabilities,
            runtimeVersion: this.resolvedRuntime?.version,
            modelId: model.value
          }),
          isDefault: model.value === defaultModel,
          ...(model.reviews === false ? { unavailablePresetIds: [ACP_REVIEWED_PRESET_ID] } : {}),
          native: {
            source: 'provider-session-model-catalog',
            ...(reasoning ? { reasoningConfigId: reasoning.id } : {})
          }
        };
      });
      return;
    }
    this.models = [
      {
        ...defaultAcpModel(
          this.profile,
          this.modelInputModalities(this.profile.defaultModel)
        ),
        designSupport: acpDesignSupport({
          profile: this.profile,
          promptCapabilities:
            this.initializeResponse?.agentCapabilities.promptCapabilities,
          runtimeVersion: this.resolvedRuntime?.version,
          modelId: this.profile.defaultModel
        })
      }
    ];
  }

  private modelInputModalities(modelId: string): string[] {
    return acpModelInputModalities({
      profile: this.profile,
      promptCapabilities:
        this.initializeResponse?.agentCapabilities.promptCapabilities,
      runtimeVersion: this.resolvedRuntime?.version,
      modelId
    });
  }

  private async requireSession(sessionId: string): Promise<AgentSessionRecord> {
    const session = await this.taskRuntime.getAgentSession(sessionId);
    if (!session) throw new Error(`Agent session not found: ${sessionId}`);
    return session;
  }

  private createConnectionSupport(): AgentRuntimeConnectionSupport {
    return {
      readAccount: (launch) => this.readConnectionAccount(launch),
      startSignIn: (launch, method) => this.startConnectionSignIn(launch, method),
      listModels: (launch) => this.listConnectionModels(launch),
      signOut: (launch) => this.signOutConnection(launch),
      stopConnection: (connectionId) => this.stopConnection(connectionId),
      refreshConnection: (connectionId) => this.refreshConnection(connectionId),
      ownInstall: () => this.readOwnInstall()
    };
  }

  /**
   * The person's own install, which their own login runs on: for Claude, their own Claude Code
   * where it is found, since the adapter is bundled; for another agent, the CLI its runtime resolves.
   */
  private async readOwnInstall(): Promise<OwnInstall> {
    if (!this.profile.connections?.launch.claudeCode) {
      try {
        const runtime = await this.ensureResolvedRuntime();
        const version = ownAcpVersion(runtime.diagnostics.probes);
        const { ownLogin } = this.profile;
        return {
          ...(version ? { found: true, version } : { found: false }),
          ...(ownLogin ? { signInCommand: terminalCommand(runtime.executable, ownLogin.signInArgv) } : {})
        };
      } catch (cause) {
        if (cause instanceof AgentTooOldError) return { found: true, version: cause.foundVersion, oldest: cause.oldest };
        // A named one that is there and does not run is found.
        if (this.configuredExecutable && cause instanceof AcpRuntimeResolutionError && cause.code === 'ACP_RUNTIME_INCOMPATIBLE') return { found: true };
        const version = cause instanceof AgentNotDownloadedError ? cause.ownVersion : undefined;
        return version ? { found: true, version } : { found: false };
      }
    }
    const own = await this.ownClaudeCode();
    return own ? { found: true, ...(own.version ? { version: own.version } : {}) } : { found: false };
  }

  /** The person's own Claude Code and its version (`--version`), read again once its file changes. */
  private async ownClaudeCode(): Promise<{ executable: string; version?: string } | undefined> {
    const executable = await findPersonalClaudeCode(this.options.environment ?? process.env);
    if (!executable) return undefined;
    const file = await fs.realpath(executable).catch(() => executable);
    const key = `${file} ${(await fs.stat(file).catch(() => undefined))?.mtimeMs}`;
    if (this.ownClaudeCodeVersion?.key !== key) {
      const output = await runConnectionCommand({
        executable,
        argv: [],
        env: acpLaunchEnvironment({ environment: this.options.environment ?? process.env, policy: this.profile.environmentPolicy }),
        cwd: this.options.cwd,
        sensitiveValues: this.hostSensitiveValues
      }, ['--version']).catch(() => undefined);
      const version = /^\s*(\d+\.\d+\.\d+[-+.0-9A-Za-z]*)/u.exec(output?.stdout ?? '')?.[1];
      this.ownClaudeCodeVersion = { key, ...(version ? { version } : {}) };
    }
    const { version } = this.ownClaudeCodeVersion;
    return { executable, ...(version ? { version } : {}) };
  }

  /**
   * A connection's launch changed, as a replaced key does: each of its processes restarts,
   * reading it again, now if idle, else once its turns end. Until then a new turn on the old
   * process is refused, so the next turn runs on the new key.
   */
  private async refreshConnection(connectionId: string): Promise<void> {
    this.connectionModels.delete(connectionId);
    await this.connectionProcesses?.retire(connectionId, () => new TurnCapacityError(
      `${this.descriptor.displayName} restarts this connection's process with its new key or sign-in once its turns end. Try again then.`
    ));
  }

  /**
   * A connection's command: the runtime's own launch, a bundled loader and entry where it
   * is bundled, with the connection's environment, as its process would get it.
   */
  private async connectionCommand(
    launch: AgentConnectionLaunch
  ): Promise<AcpCommandLaunch & { kind: ConnectionKind }> {
    const runtime = await this.ensureResolvedRuntime();
    const prepared = await this.withClaudeCode(await acpConnectionLaunch(this.profile, launch));
    return {
      kind: prepared.kind,
      executable: runtime.executable,
      argv: [...(runtime.launchPrefixArgv ?? [])],
      env: acpLaunchEnvironment({
        environment: this.options.environment ?? process.env,
        policy: prepared.environmentPolicy ?? this.profile.environmentPolicy,
        runtime,
        preparation: prepared
      }),
      cwd: this.options.cwd,
      sensitiveValues: [...this.hostSensitiveValues, ...(prepared.sensitiveValues ?? [])]
    };
  }

  /** The connection's account as its CLI reports it (the contract's account command). */
  private async readConnectionAccount(launch: AgentConnectionLaunch): Promise<AcpConnectionAccount> {
    const { ownLogin } = this.profile;
    if (ownLogin) {
      const signedIn = (await runConnectionCommand(await this.systemCommand(), ownLogin.statusArgv)).exitCode === 0;
      if (signedIn) await this.leaveSignedOutProcess();
      return { signedIn };
    }
    const contract = this.connectionContract();
    // The system connection is read as it runs: the person's own environment and folder.
    const command = launch.kind === 'system' ? await this.systemCommand() : await this.connectionCommand(launch);
    if (this.wayOf(launch.kind) === 'KEY' && contract.keyCheck !== 'ACCOUNT_COMMAND') {
      // A key its provider cannot check before a turn is connected once its key reads; its first turn proves it.
      return { signedIn: (await checkKeyByModelList(contract.keyCheck.modelList, command.env[contract.keyVariable] ?? '')) !== 'REFUSED' };
    }
    const output = await runConnectionCommand(command, contract.commands.account);
    const read = contract.account({ stdout: output.stdout, keyed: Boolean(command.env[contract.keyVariable]) }, launch.kind);
    if (!read) throw new Error(`${this.descriptor.displayName} did not report its account.`);
    if (read.signedIn && launch.kind === 'system') await this.leaveSignedOutProcess();
    return read;
  }

  /** The person signed in after their own login was refused: its process, started signed out, starts again. */
  private async leaveSignedOutProcess(): Promise<void> {
    if (this.preflightState.readiness.status !== 'AUTHENTICATION_REQUIRED' || (await this.hasUnsafeRuntimeWork())) return;
    await this.resetRuntimeForConfiguration();
    this.setDiscoveryPreflight(await this.ensureResolvedRuntime());
  }

  /** The profile's connection contract, which a runtime with connection support has. */
  private connectionContract(): AcpConnectionLaunchContract {
    const contract = this.profile.connections?.launch;
    if (!contract) throw new Error(`${this.descriptor.displayName} runs no connections but its own login.`);
    return contract;
  }

  private connectionRefusal(cause: unknown): AgentConnectionRefusalReason | undefined {
    return acpConnectionRefusal(cause, this.wayOf(this.connectionKind) === 'KEY');
  }

  /** What a session that did not open is thrown as: its connection's refusal where it is one, else its error. */
  private sessionFailure(error: Error): Error {
    const refusal = this.connectionRefusal(error);
    return refusal ? new AgentConnectionRefusedError(refusal) : error;
  }

  /**
   * The system connection's command: the runtime's launch with the person's own
   * environment under the profile's contract, their own Claude folder, and on the bundled adapter
   * the Claude Code it runs.
   */
  private async systemCommand(): Promise<AcpCommandLaunch> {
    const runtime = await this.ensureResolvedRuntime();
    const preparation = await this.systemLaunchPreparation();
    return {
      executable: runtime.executable,
      argv: [...(runtime.launchPrefixArgv ?? [])],
      env: acpLaunchEnvironment({
        environment: this.options.environment ?? process.env,
        policy: this.profile.environmentPolicy,
        runtime,
        preparation
      }),
      cwd: this.options.cwd,
      sensitiveValues: [...this.hostSensitiveValues]
    };
  }

  /**
   * A plan's sign-in, as the profile's contract says, run through Task Monki's own launch over
   * plain pipes with the connection's environment. `ACP_TERMINAL_AUTH`: the connection's agent,
   * asked with `terminal-auth`, names its sign-in (Claude).
   * `BROWSER_COMMAND`: the CLI's own sign-in command (Grok). Neither has a device code.
   */
  private async startConnectionSignIn(
    launch: AgentConnectionLaunch,
    method: 'BROWSER' | 'DEVICE_CODE'
  ): Promise<AgentConnectionSignIn> {
    if (this.wayOf(launch.kind) !== 'PLAN') throw new Error(`Only a ${this.descriptor.displayName} plan connection signs in.`);
    if (method !== 'BROWSER') throw new Error(`${this.descriptor.displayName} has no device code sign-in.`);
    const signIn = this.connectionContract().planSignIn;
    const command = await this.connectionCommand(launch);
    const cliArgs = signIn.kind === 'BROWSER_COMMAND'
      ? [...signIn.argv]
      : claudeSubscriptionSignInArgs(await readAcpAuthMethods(command, this.profile.argv), signIn.methodId);
    if (!cliArgs) throw new Error(`${this.descriptor.displayName} did not offer its plan sign-in.`);
    this.connectionModels.delete(launch.connectionId);
    const child = spawnTerminalSignIn(
      {
        ...command,
        // The CLI opens no browser itself: main opens the address it prints.
        env: {
          ...command.env,
          ...(process.platform === 'win32' ? {} : { BROWSER: NO_BROWSER_OPENER }),
          ...(signIn.kind === 'BROWSER_COMMAND' ? signIn.environment : {})
        }
      },
      cliArgs
    );
    const signedIn = async (): Promise<AgentConnectionSignInResult> => {
      this.connectionModels.delete(launch.connectionId);
      const read = await this.readConnectionAccount(launch);
      return read.signedIn
        ? { ok: true, ...(read.account ? { account: read.account } : {}), ...(read.accountHash ? { accountHash: read.accountHash } : {}) }
        : { ok: false, code: 'SIGN_IN_FAILED', detail: `${this.descriptor.displayName} finished, but reports no plan sign-in.` };
    };
    return new TerminalSignIn(child, signedIn, {
      name: this.descriptor.displayName,
      method: signIn.kind === 'BROWSER_COMMAND' ? 'BROWSER' : 'PASTE_CODE',
      // The connection service ends a sign-in at its method's time; this one ends no sooner.
      timeoutMs: this.options.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS[method]
    });
  }

  /** Signs a plan out in its own folder; for Claude on macOS that removes its Keychain item too. A key has nothing to sign out. */
  private async signOutConnection(launch: AgentConnectionLaunch): Promise<void> {
    this.connectionModels.delete(launch.connectionId);
    if (this.wayOf(launch.kind) !== 'PLAN') return;
    const command = await this.connectionCommand(launch);
    const { exitCode } = await runConnectionCommand(command, this.connectionContract().commands.signOut);
    if (exitCode !== 0) throw new Error(`${this.descriptor.displayName} could not sign this connection out.`);
  }

  private wayOf(kind: ConnectionKind | undefined): 'PLAN' | 'KEY' | 'OWN_LOGIN' | undefined {
    return connectionWayOf(this.profile, kind);
  }

  /**
   * A connection's models, from its own process: kept from its last discovery, which a
   * first ask starts its process for.
   */
  private async listConnectionModels(launch: AgentConnectionLaunch): Promise<AgentModel[]> {
    const cached = this.connectionModels.get(launch.connectionId);
    if (cached) return structuredClone(cached);
    const served = this.serveConnection(this.laneFor(launch.connectionId), true, async (lane) => {
      await lane.discoverModels();
      return lane.listModels();
    });
    if (!served) throw new Error(`${this.descriptor.displayName} cannot list a system connection's models this way.`);
    const models = await served;
    this.connectionModels.set(launch.connectionId, models);
    return structuredClone(models);
  }

  /** Stops every process of a connection, as Disconnect needs once its turns stopped. */
  private async stopConnection(connectionId: string): Promise<void> {
    this.connectionModels.delete(connectionId);
    if (this.connectionProcesses && !(await this.connectionProcesses.stop(connectionId).catch(() => false))) {
      throw new Error(
        `${this.descriptor.displayName} is still at work on this connection (a turn, a question, or a request waiting for its answer).`
      );
    }
  }

  private assertSessionOwnership(session: AgentSessionRecord): void {
    if (session.runtimeId !== this.descriptor.id) {
      throw new Error(
        `Session ${session.id} belongs to ${session.runtimeId}, not ${this.descriptor.id}.`
      );
    }
  }

  private enqueueInbound(operation: () => Promise<void>): Promise<void> {
    this.providerActivityAt = Date.now();
    const result = this.inboundQueue.then(operation, operation);
    this.inboundQueue = result.catch((cause) => {
      this.preflightState = appendRuntimeDiagnostic(
        this.preflightState,
        warningDiagnostic(
          'EVENT_MATERIALIZATION_FAILED',
          'HEALTH',
          'ACP event materialization failed.',
          this.redactProviderText(errorMessage(cause))
        ),
        this.preflightState.readiness.status === 'READY' ? 'DEGRADED' : undefined
      );
      this.emitRuntimeUpdate();
    });
    return result;
  }

  private emitRuntimeUpdate(): void {
    // What a connection's lane changes, its runtime shows.
    if (this.options.runtimeLane === 'CONNECTION' && this.parentLane) {
      this.runtimeRoot().emitRuntimeUpdate();
      return;
    }
    const nativeSessions = [...this.nativeSessions.values()].flatMap((state) => {
      if (!isSafeProviderIdentifier(state.sessionId, this.sensitiveValues)) {
        this.noteSensitiveIdentifierOmission();
        return [];
      }
      if (hasUnsafeAcpActionableIdentifier(state, this.sensitiveValues)) {
        this.noteSensitiveIdentifierOmission();
      }
      return [sanitizeAcpNativeSession(state, this.sensitiveValues)];
    });
    const payload = this.redactProviderValue({
      preflight: this.preflightState,
      models: this.models,
      nativeSessions
    });
    this.appEvents.emit({
      type: 'runtime.updated',
      scope: { kind: 'APP' },
      payload,
      at: new Date().toISOString()
    });
  }

  private emitInteractionUpdate(interaction: InteractionRequestRecord): void {
    this.appEvents.emit({
      type: 'interaction.updated',
      taskId: interaction.taskId,
      iterationId: interaction.iterationId,
      runId: interaction.runId,
      payload: this.redactProviderValue(interaction),
      at: new Date().toISOString()
    });
  }

  private redactProviderText(value: string): string {
    return redactCredentialText(value, this.sensitiveValues);
  }

  private redactProviderValue<T>(value: T): T {
    return redactCredentialValue(value, this.sensitiveValues);
  }

  private boundedItemPayload(value: unknown): AgentJsonValue {
    const encoded = JSON.stringify(value);
    if (
      encoded !== undefined &&
      Buffer.byteLength(encoded, 'utf8') <= AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes
    ) {
      return value as AgentJsonValue;
    }
    const type = isRecord(value) && typeof value.type === 'string'
      ? this.redactProviderText(value.type)
      : undefined;
    return {
      ...(type ? { type } : {}),
      truncated: true,
      byteLength: encoded === undefined ? 0 : Buffer.byteLength(encoded, 'utf8')
    };
  }

  private projectObservedSettings(
    state: AcpNativeSessionState,
    requested: AgentExecutionSettings
  ): AgentExecutionSettings {
    const observed = observedSettingsFromAcpState(this.profile, state, requested);
    if (!hasUnsafeAcpActionableIdentifier(state, this.sensitiveValues)) {
      return this.redactProviderValue(observed);
    }
    this.noteSensitiveIdentifierOmission();
    const runtimeOptions = { ...observed.runtimeOptions };
    delete runtimeOptions[this.descriptor.id];
    return {
      ...observed,
      model:
        observed.model && isSafeProviderIdentifier(observed.model, this.sensitiveValues)
          ? observed.model
          : undefined,
      runtimeOptions: Object.keys(runtimeOptions).length > 0 ? runtimeOptions : undefined
    };
  }

  private noteSensitiveIdentifierOmission(): void {
    if (
      this.preflightState.readiness.diagnostics.some(
        (diagnostic) => diagnostic.code === 'SENSITIVE_PROVIDER_IDENTIFIER_OMITTED'
      )
    ) return;
    this.preflightState = appendRuntimeDiagnostic(
      this.preflightState,
      warningDiagnostic(
        'SENSITIVE_PROVIDER_IDENTIFIER_OMITTED',
        'SECURITY',
        'The ACP agent returned an operational identifier matching a runtime credential, so the affected native view or control was omitted.',
        'Exact identifiers remain internal for protocol ownership and are never replaced with redacted placeholders in actionable views.'
      )
    );
  }
}

/** The Task Monki tool that an ACP tool call names, if any: an exact match on the set's server and a tool it defines. */
function taskMonkiClientToolName(
  profile: AcpRuntimeProfile,
  toolCall: Pick<AcpToolCallUpdate, 'title' | 'kind' | 'rawInput' | '_meta'>,
  toolSet: ClientToolSet
): string | undefined {
  return isRecord(toolCall.rawInput)
    ? toolSet.tools.find((tool) => profile.namesClientTool?.(toolCall, toolSet.mcpServerName, tool))
    : undefined;
}

export function isTaskMonkiInspectDesignToolCall(
  profile: AcpRuntimeProfile,
  toolCall: Pick<AcpToolCallUpdate, 'title' | 'kind' | 'rawInput' | '_meta'>
): boolean {
  return taskMonkiClientToolName(profile, toolCall, DESIGN_CLIENT_TOOLS) === INSPECT_DESIGN_TOOL_NAME;
}

function acpRuntimeDiagnostics(authenticationAdvertised: boolean): AgentRuntimeDiagnostic[] {
  return [
    infoDiagnostic(
      'ACP_CLIENT_TOOLS_DISABLED',
      'SECURITY',
      'Task Monki exposes no filesystem or terminal client tools to the ACP agent.',
      'Agent-native tools remain inside the provider process.'
    ),
    warningDiagnostic(
      'PROVIDER_PROCESS_NOT_SANDBOXED',
      'SECURITY',
      'The ACP process has no Task Monki-attested workspace or network sandbox.',
      'Access modes govern Task Monki responses to reported requests; they do not confine unreported provider activity.'
    ),
    ...(authenticationAdvertised
      ? [
          infoDiagnostic(
            'PROVIDER_AUTHENTICATION_MANAGED',
            'AUTHENTICATION',
            'Authentication remains owned by the provider runtime.'
          )
        ]
      : [])
  ];
}

function acpFailureReadiness(
  profile: AcpRuntimeProfile,
  cause: unknown,
  sensitiveValues: readonly string[] = []
) {
  if (cause instanceof AgentNotDownloadedError) return notDownloadedReadiness(profile.descriptor, cause.ownVersion);
  const message = redactCredentialText(errorMessage(cause), sensitiveValues);
  if (cause instanceof AcpRuntimeResolutionError) {
    const found = cause.code === 'ACP_RUNTIME_INCOMPATIBLE';
    return createRuntimeReadiness(
      found ? 'INCOMPATIBLE' : 'NOT_INSTALLED',
      found
        ? `${profile.descriptor.displayName} was found, but its ACP launch contract is incompatible.`
        : `${profile.descriptor.displayName} was not found.`,
      {
        checks: {
          discovery: found ? 'FOUND' : 'NOT_FOUND',
          compatibility: found ? 'INCOMPATIBLE' : 'UNKNOWN',
          initialization: 'NOT_STARTED'
        },
        diagnostics: [
          errorDiagnostic(
            cause.code,
            found ? 'COMPATIBILITY' : 'DISCOVERY',
            message
          ),
          ...cause.diagnostics.probes.map((probe) =>
            errorDiagnostic(
              'ACP_RUNTIME_PROBE_REJECTED',
              'COMPATIBILITY',
              `${probe.executable}: ${probe.detail}`
            )
          )
        ],
        nextAction: {
          kind: found ? 'CONFIGURE' : 'INSTALL',
          label: found ? 'Choose the correct executable' : `Install ${profile.descriptor.displayName}`
        }
      }
    );
  }
  return createRuntimeReadiness('FAILED', message, {
    checks: { initialization: 'FAILED' },
    diagnostics: [
      errorDiagnostic('ACP_RUNTIME_INITIALIZATION_FAILED', 'INITIALIZATION', message)
    ],
    nextAction: { kind: 'RETRY', label: 'Retry runtime discovery' }
  });
}

export function acpSessionFailureReadiness(
  profile: AcpRuntimeProfile,
  cause: unknown,
  checks: AgentPreflight['readiness']['checks'],
  runtimeConnected = true,
  sensitiveValues: readonly string[] = []
) {
  const message = redactCredentialText(errorMessage(cause), sensitiveValues);
  if (cause instanceof AcpSessionContractError) {
    return createRuntimeReadiness(
      'INCOMPATIBLE',
      `${profile.descriptor.displayName} initialized, but its session response is incompatible with the negotiated ACP contract.`,
      {
        checks: {
          ...checks,
          discovery: 'FOUND',
          compatibility: 'INCOMPATIBLE',
          initialization: runtimeConnected ? 'INITIALIZED' : 'FAILED',
          authentication: 'UNKNOWN',
          modelCatalog: 'FAILED'
        },
        diagnostics: [
          ...acpRuntimeDiagnostics(true),
          errorDiagnostic(
            'ACP_SESSION_CONTRACT_INCOMPATIBLE',
            'COMPATIBILITY',
            message
          )
        ],
        nextAction: {
          kind: 'CONFIGURE',
          label: 'Update or choose a compatible runtime'
        }
      }
    );
  }
  if (cause instanceof AgentMutationAmbiguousError) {
    return createRuntimeReadiness(
      'DEGRADED',
      `${profile.descriptor.displayName} returned an ambiguous session mutation. The old process was quarantined; a new session can relaunch it safely.`,
      {
        checks: {
          ...checks,
          discovery: 'FOUND',
          compatibility: 'COMPATIBLE',
          initialization: runtimeConnected ? 'INITIALIZED' : 'FAILED',
          authentication: checks.authentication,
          modelCatalog: 'UNKNOWN'
        },
        diagnostics: [
          ...acpRuntimeDiagnostics(true),
          warningDiagnostic(
            'ACP_SESSION_MUTATION_AMBIGUOUS',
            'HEALTH',
            message,
            'Automatic mutation replay is disabled.'
          )
        ],
        nextAction: { kind: 'RETRY', label: 'Start a new provider session' }
      }
    );
  }
  const authenticationRequired =
    /(?:authentication|authenticate|unauthorized|sign[ -]?in|log[ -]?in|credential|api key)/iu.test(
      message
    );
  const status = authenticationRequired
      ? 'AUTHENTICATION_REQUIRED'
      : 'FAILED';
  const detail = authenticationRequired
      ? `Authenticate ${profile.descriptor.displayName} before starting a task.`
      : `${profile.descriptor.displayName} could not create a provider session.`;
  return createRuntimeReadiness(status, detail, {
    checks: {
      ...checks,
      compatibility: 'COMPATIBLE',
      initialization: runtimeConnected ? 'INITIALIZED' : 'FAILED',
      authentication: authenticationRequired
          ? 'REQUIRED'
          : 'UNKNOWN',
      modelCatalog: authenticationRequired ? 'UNKNOWN' : 'FAILED'
    },
    diagnostics: [
      ...acpRuntimeDiagnostics(true),
      errorDiagnostic(
        authenticationRequired
            ? 'PROVIDER_AUTHENTICATION_REQUIRED'
            : 'PROVIDER_SESSION_CREATION_FAILED',
        authenticationRequired
          ? 'AUTHENTICATION'
          : 'INITIALIZATION',
        message
      )
    ],
    nextAction: {
      kind: authenticationRequired ? 'AUTHENTICATE' : 'RETRY',
      label: authenticationRequired
          ? `Sign in to ${profile.descriptor.displayName}`
          : 'Retry provider session'
    }
  });
}

/**
 * ACP does not itself provide an execution sandbox. Restricted Task Monki
 * policies fail closed unless an exact profile owns a qualified native mode or
 * a separate process-scoped sandbox.
 */
export function assertAcpExecutionPolicy(
  profile: AcpRuntimeProfile,
  settings: AgentExecutionSettings
): void {
  if (settings.runtimeId && settings.runtimeId !== profile.descriptor.id) {
    throw new Error(
      `${profile.descriptor.displayName} cannot execute settings owned by runtime ${settings.runtimeId}.`
    );
  }
  if (
    settings.modelProvider &&
    profile.defaultModelProvider !== undefined &&
    settings.modelProvider !== profile.defaultModelProvider
  ) {
    throw new Error(
      `${profile.descriptor.displayName} models are owned by provider ${profile.defaultModelProvider}, not ${settings.modelProvider}.`
    );
  }
  const readOnlyPolicy = settings.approvalPolicy === 'NEVER'
    ? requireAcpReadOnlyTurnPolicy(profile)
    : undefined;
  const expectedSandbox = readOnlyPolicy?.kind === 'DEDICATED_PROCESS'
    ? 'READ_ONLY'
    : 'DANGER_FULL_ACCESS';
  if (settings.sandbox !== expectedSandbox) {
    throw new Error(
      `${profile.descriptor.displayName} cannot enforce Task Monki's ${settings.sandbox ?? 'restricted'} filesystem sandbox over ACP. Its process runs with provider-native filesystem permissions.`
    );
  }
  if (settings.networkAccess !== true) {
    throw new Error(
      `${profile.descriptor.displayName} cannot attest network-disabled execution over ACP. Enable network access only if you accept provider-native network permissions.`
    );
  }
  const approvalPolicy = settings.approvalPolicy ?? 'on-request';
  const supportedApprovalPolicies = profile.approvalPolicies ?? ['on-request'];
  if (
    approvalPolicy !== 'NEVER' &&
    !supportedApprovalPolicies.some((candidate) => candidate === approvalPolicy)
  ) {
    throw new Error(
      `${profile.descriptor.displayName} does not support ACP approval policy ${approvalPolicy}.`
    );
  }
  if (approvalPolicy === 'NEVER') {
    const policy = readOnlyPolicy!;
    const native = settings.runtimeOptions?.[profile.descriptor.id];
    const valid = isRecord(native) && (
      policy.kind === 'SESSION_MODE'
        ? native.modeId === policy.modeId
        : native.processPolicyId === policy.policyId
    );
    if (!valid) {
      throw new Error(
        policy.kind === 'SESSION_MODE'
          ? `${profile.descriptor.displayName} read-only execution requires native mode ${policy.modeId}.`
          : `${profile.descriptor.displayName} read-only execution requires process policy ${policy.policyId}.`
      );
    }
  }
  const reviewed = settings.approvalsReviewer === 'auto_review' && profile.reviewingModeId !== undefined && approvalPolicy === 'on-request';
  if (settings.approvalsReviewer !== 'user' && !reviewed) {
    throw new Error(
      `${profile.descriptor.displayName} ACP approvals currently require the user reviewer.`
    );
  }
  const nativeOptions = settings.runtimeOptions?.[profile.descriptor.id];
  if (
    nativeOptions !== undefined &&
    JSON.stringify(redactAcpNativeValue(nativeOptions)) !== JSON.stringify(nativeOptions)
  ) {
    throw new Error(
      `${profile.descriptor.displayName} runtime options cannot contain credentials or opaque _meta. Authenticate through the provider CLI instead.`
    );
  }
}

function assertAcpTaskExecutionPolicy(
  profile: AcpRuntimeProfile,
  settings: AgentExecutionSettings,
  lane: AcpRuntimeAdapterOptions['runtimeLane']
): void {
  if (readsInOwnProcess(profile) && isAcpReadOnlySettings(settings) !== (lane === 'READ_ONLY')) {
    throw new Error(`${profile.descriptor.displayName} runs what only reads in a process of its own.`);
  }
  assertAcpExecutionPolicy(profile, settings);
}

export function requireAcpReadOnlyTurnPolicy(
  profile: AcpRuntimeProfile
): NonNullable<AcpRuntimeProfile['readOnlyTurnPolicy']> {
  if (!profile.readOnlyTurnPolicy) {
    throw new Error(
      `${profile.descriptor.displayName} has no read-only execution policy.`
    );
  }
  return profile.readOnlyTurnPolicy;
}

function modeIdOf(runtimeId: string, settings: AgentExecutionSettings): string | undefined {
  const native = settings.runtimeOptions?.[runtimeId];
  return isRecord(native) && typeof native.modeId === 'string' ? native.modeId : undefined;
}

function withModeId(runtimeId: string, settings: AgentExecutionSettings, modeId: string): AgentExecutionSettings {
  const native = settings.runtimeOptions?.[runtimeId];
  return { ...settings, runtimeOptions: { ...settings.runtimeOptions, [runtimeId]: { ...(isRecord(native) ? native : {}), modeId } } };
}

/** A turn's settings with the mode its session was put in by the person, where the turn names none. */
function withChosenMode(runtimeId: string, settings: AgentExecutionSettings, session: AgentExecutionSettings): AgentExecutionSettings {
  const chosen = modeIdOf(runtimeId, session);
  return chosen === undefined || modeIdOf(runtimeId, settings) !== undefined ? settings : withModeId(runtimeId, settings, chosen);
}

export function normalizeAcpReadOnlyExecutionSettings(
  profile: AcpRuntimeProfile,
  settings: AgentExecutionSettings
): AgentExecutionSettings {
  return settings.approvalPolicy === 'NEVER' || settings.sandbox === 'READ_ONLY'
    ? acpReadOnlyExecutionSettings(profile, settings)
    : settings;
}

function wordsForTheAgent(text: string) {
  return { type: 'text' as const, text, annotations: { audience: ['assistant' as const] } };
}

function isAcpReadOnlySettings(settings: AgentExecutionSettings): boolean {
  return settings.approvalPolicy === 'NEVER' || settings.sandbox === 'READ_ONLY';
}

async function assertDedicatedReadOnlyRoots(
  profile: AcpRuntimeProfile,
  roots: readonly string[]
): Promise<void> {
  if (profile.readOnlyTurnPolicy?.kind !== 'DEDICATED_PROCESS') return;
  const writableRoots = [
    '/tmp',
    '/private/tmp',
    '/var/tmp',
    '/private/var/tmp',
    '/var/folders',
    '/private/var/folders',
    os.tmpdir(),
    path.join(os.homedir(), '.grok')
  ].map((value) => path.resolve(value));
  const realWritableRoots = await Promise.all(writableRoots.map(resolveExistingPath));
  const protectedRoots = [...roots];
  for (const root of roots) {
    protectedRoots.push(...await gitControlPaths(root));
  }
  for (const root of new Set(protectedRoots)) {
    const lexicalRoot = path.resolve(root);
    const realRoot = await resolveExistingPath(root);
    if (
      writableRoots.some(
        (candidate) =>
          pathContains(candidate, lexicalRoot) || pathContains(lexicalRoot, candidate)
      ) ||
      realWritableRoots.some(
        (candidate) =>
          pathContains(candidate, realRoot) || pathContains(realRoot, candidate)
      )
    ) {
      throw new Error(
        `${profile.descriptor.displayName} could change files in ${root} while it only reads, because its native sandbox permits writes there. Choose another agent.`
      );
    }
  }
}

async function gitControlPaths(root: string): Promise<string[]> {
  const dotGit = path.join(root, '.git');
  let stat;
  try {
    stat = await fs.stat(dotGit);
  } catch (cause) {
    if (isMissingFile(cause)) return [];
    throw cause;
  }
  let gitDir: string;
  if (stat.isDirectory()) {
    gitDir = dotGit;
  } else if (stat.isFile()) {
    const content = await fs.readFile(dotGit, 'utf8');
    const match = /^gitdir:\s*(.+?)\s*$/iu.exec(content);
    if (!match?.[1]) return [];
    gitDir = path.resolve(root, match[1]);
  } else {
    return [];
  }
  const result = [gitDir];
  try {
    const commonDir = (await fs.readFile(path.join(gitDir, 'commondir'), 'utf8')).trim();
    if (commonDir) result.push(path.resolve(gitDir, commonDir));
  } catch (cause) {
    if (!isMissingFile(cause)) throw cause;
  }
  return result;
}

function isMissingFile(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause.code === 'ENOENT' || cause.code === 'ENOTDIR')
  );
}

async function resolveExistingPath(value: string): Promise<string> {
  const resolved = path.resolve(value);
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

function pathContains(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function acpReadOnlyExecutionSettings(
  profile: AcpRuntimeProfile,
  settings: AgentExecutionSettings
): AgentExecutionSettings {
  const policy = requireAcpReadOnlyTurnPolicy(profile);
  const native = settings.runtimeOptions?.[profile.descriptor.id];
  const nativeRecord = isRecord(native) ? { ...native } : {};
  delete nativeRecord.modeId;
  delete nativeRecord.processPolicyId;
  return {
    ...settings,
    runtimeId: profile.descriptor.id,
    sandbox: policy.kind === 'DEDICATED_PROCESS' ? 'READ_ONLY' : 'DANGER_FULL_ACCESS',
    networkAccess: true,
    approvalPolicy: 'NEVER',
    approvalsReviewer: 'user',
    runtimeOptions: {
      ...settings.runtimeOptions,
      [profile.descriptor.id]: {
        ...nativeRecord,
        ...(policy.kind === 'SESSION_MODE'
          ? { modeId: policy.modeId }
          : { processPolicyId: policy.policyId })
      }
    }
  };
}

function acpReadOnlyProfileHash(input: {
  runtimeId: string;
  sessionId: string;
  policyId: string;
  primaryCwd: string;
  readRoots: readonly { canonicalPath: string; kind: string; entityId?: string }[];
  modelSettings: AgentExecutionSettings;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        formatVersion: 1,
        runtimeId: input.runtimeId,
        sessionId: input.sessionId,
        policyId: input.policyId,
        primaryCwd: path.resolve(input.primaryCwd),
        readRoots: input.readRoots
          .map((root) => ({ ...root, canonicalPath: path.resolve(root.canonicalPath) }))
          .sort((left, right) => left.canonicalPath.localeCompare(right.canonicalPath)),
        modelSettings: input.modelSettings,
        clientTools: []
      })
    )
    .digest('hex');
}

function runtimeDeliveryErrorForAcp(
  operation: string,
  cause: unknown
): AgentRuntimeDeliveryError {
  const delivery =
    cause instanceof AcpAmbiguousMutationError ||
    cause instanceof AgentMutationAmbiguousError
      ? 'AMBIGUOUS'
      : 'NOT_DELIVERED';
  return new AgentRuntimeDeliveryError(
    delivery,
    `${operation} failed: ${errorMessage(cause)}`,
    { cause }
  );
}

/** Command approvals and Preview read approvals both answer `session/request_permission`. */
function isAcpPermissionInteraction(interaction: Pick<InteractionRequestRecord, 'type'>): boolean {
  return interaction.type === 'COMMAND_APPROVAL' || interaction.type === 'PERMISSION_APPROVAL';
}

function providerOptions(interaction: InteractionRequestRecord): AcpPermissionOption[] {
  if (!('providerOptions' in interaction.request) || !interaction.request.providerOptions) {
    throw new Error('ACP permission options are missing from the durable interaction.');
  }
  return interaction.request.providerOptions.map((option) => {
    return {
      optionId: option.id,
      name: option.label,
      kind: acpPermissionKindForAgentAction(
        option.action,
        option.providerRemembersChoice
      )
    };
  });
}

/** The mode an update of the config options names, where the session's modes are one of them. */
function modeOfConfigUpdate(state: AcpNativeSessionState | undefined, configOptions: unknown): string | undefined {
  if (state?.modeOptionId === undefined || !Array.isArray(configOptions)) return undefined;
  const option: unknown = configOptions.find((candidate: unknown) => isRecord(candidate) && candidate.id === state.modeOptionId);
  return isRecord(option) && typeof option.currentValue === 'string' ? option.currentValue : undefined;
}

function selectHasValue(
  option: Extract<AcpSessionConfigOption, { type: 'select' }>,
  value: string
): boolean {
  return option.options.some((candidate) =>
    'options' in candidate
      ? candidate.options.some((nested) => nested.value === value)
      : candidate.value === value
  );
}

function validateAcpConfigValue(
  state: AcpNativeSessionState,
  configId: string,
  value: string | boolean
): AcpSessionConfigOption {
  const option = state.configOptions.find((candidate) => candidate.id === configId);
  if (!option) throw new Error(`ACP session did not advertise config option ${configId}.`);
  if ((option.type === 'boolean') !== (typeof value === 'boolean')) {
    throw new Error(`ACP config option ${configId} received the wrong value type.`);
  }
  if (option.type === 'select' && !selectHasValue(option, String(value))) {
    throw new Error(`ACP config option ${configId} does not offer value ${String(value)}.`);
  }
  return option;
}

/** The models that the agent's model selector offers. */
function modelChoices(option: AcpSessionConfigOption | undefined): Array<{ value: string; name: string }> {
  return option?.type === 'select' ? flattenSelectOptions(option).map(({ value, name }) => ({ value, name })) : [];
}

function reasoningSelector(
  configOptions: readonly AcpSessionConfigOption[]
): Extract<AcpSessionConfigOption, { type: 'select' }> | undefined {
  const selectors = configOptions.filter(
    (
      option
    ): option is Extract<AcpSessionConfigOption, { type: 'select' }> =>
      option.type === 'select' && option.category === 'thought_level'
  );
  return selectors.length === 1 ? selectors[0] : undefined;
}

function acknowledgedConfigOptions(
  result: unknown,
  configId: string,
  requestedValue: string | boolean
): AcpSessionConfigOption[] {
  const record = requireRecord(result, 'ACP config response');
  const configOptions = parseConfigOptions(record.configOptions);
  if (!configOptions) {
    throw new Error('ACP config response did not acknowledge the resulting configOptions.');
  }
  const acknowledged = configOptions.filter((option) => option.id === configId);
  if (
    acknowledged.length !== 1 ||
    acknowledged[0]?.currentValue !== requestedValue
  ) {
    throw new Error(
      `ACP config response did not acknowledge ${configId}=${String(requestedValue)}.`
    );
  }
  return configOptions;
}

function itemText(item: AgentItemRecord | undefined): string {
  return isRecord(item?.payload) && typeof item.payload.text === 'string' ? item.payload.text : '';
}

function redactAcpStreamChunk(
  carry: string,
  text: string,
  sensitiveValues: readonly string[]
): { text: string; carry: string } {
  const combined = carry + text;
  if (!combined) return { text: '', carry: '' };
  const sensitive = [...new Set(sensitiveValues)].filter(Boolean);
  if (
    sensitive.some(
      (value) => Buffer.byteLength(value, 'utf8') > MAX_STREAM_CREDENTIAL_CARRY_BYTES
    )
  ) {
    // Retaining enough prefix state for an unusually large inherited secret
    // would violate the adapter's memory bound. Mask this free-form stream
    // instead of weakening exact-secret protection.
    return { text: REDACTED_CREDENTIAL, carry: '' };
  }

  const redacted = redactCredentialText(combined, sensitive);
  let carryLength = 0;
  for (const secret of sensitive) {
    carryLength = Math.max(carryLength, longestSecretPrefixSuffix(redacted, secret));
  }
  const nextCarry = carryLength === 0 ? '' : redacted.slice(-carryLength);
  const safe = carryLength === 0 ? redacted : redacted.slice(0, -carryLength);
  return {
    text: safe,
    carry: nextCarry
  };
}

/** Longest proper prefix of `secret` that is also a suffix of `value`. */
function longestSecretPrefixSuffix(value: string, secret: string): number {
  if (secret.length <= 1 || value.length === 0) return 0;
  const prefix = new Array<number>(secret.length).fill(0);
  for (let index = 1, matched = 0; index < secret.length; index += 1) {
    while (matched > 0 && secret[index] !== secret[matched]) matched = prefix[matched - 1]!;
    if (secret[index] === secret[matched]) matched += 1;
    prefix[index] = matched;
  }
  const suffix = value.slice(-(secret.length - 1));
  let matched = 0;
  for (let index = 0; index < suffix.length; index += 1) {
    const character = suffix[index]!;
    while (matched > 0 && character !== secret[matched]) matched = prefix[matched - 1]!;
    if (character === secret[matched]) matched += 1;
    if (matched === secret.length) matched = prefix[matched - 1]!;
  }
  return Math.min(matched, secret.length - 1);
}

function utf8Prefix(value: string, maxBytes: number): string {
  if (maxBytes <= 0 || !value) return '';
  return splitUtf8Text(value, maxBytes)[0] ?? '';
}

function appendBufferedText(
  segments: BufferedAcpTextSegment[],
  text: string,
  byteCount: number
): void {
  if (byteCount === 0) return;
  const previous = segments.at(-1);
  if (previous && previous.byteCount + byteCount <= STREAM_TEXT_SEGMENT_BYTES) {
    previous.text += text;
    previous.byteCount += byteCount;
    return;
  }
  segments.push({ text, byteCount });
}

function bufferedText(segments: readonly BufferedAcpTextSegment[]): string {
  return segments.map((segment) => segment.text).join('');
}

function emptyUsage(totalTokens: number) {
  return {
    totalTokens,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0
  };
}

function formatFinalArtifact(
  runtimeName: string,
  stopReason: string,
  finalMessage: string,
  failureDiagnostic?: string
): string {
  return [
    `# ${runtimeName} turn`,
    '',
    `ACP stop reason: ${stopReason}`,
    '',
    ...(failureDiagnostic ? [`Failure: ${failureDiagnostic}`, ''] : []),
    finalMessage || '_The agent returned no final text message._',
    ''
  ].join('\n');
}

function acpStopFailureDiagnostic(stopReason: string): string | undefined {
  switch (stopReason) {
    case 'refusal':
      return blockedReason();
    case 'max_tokens':
      return 'The ACP agent reached its token limit before completing the turn.';
    case 'max_turn_requests':
      return 'The ACP agent reached its turn-request limit before completing the turn.';
    default:
      return undefined;
  }
}

function acpSessionControlSet(
  localSessionId: string,
  state: AcpNativeSessionState,
  sensitiveValues: readonly string[] = []
): AgentSessionControlSet | undefined {
  if (!isSafeProviderIdentifier(state.sessionId, sensitiveValues)) return undefined;
  const controls: AgentSessionControl[] = [];
  if (
    state.modes?.currentModeId &&
    isSafeProviderIdentifier(state.modes.currentModeId, sensitiveValues) &&
    state.modes.availableModes.some(
      (mode) =>
        mode.id === state.modes?.currentModeId &&
        isSafeProviderIdentifier(mode.id, sensitiveValues)
    )
  ) {
    controls.push({
      id: 'mode',
      label: 'Mode',
      group: 'Mode',
      kind: 'SELECT',
      value: state.modes.currentModeId,
      choices: state.modes.availableModes.flatMap((mode) =>
        isSafeProviderIdentifier(mode.id, sensitiveValues)
          ? [{
              value: mode.id,
              label: redactCredentialText(mode.name, sensitiveValues),
              description: mode.description
                ? redactCredentialText(mode.description, sensitiveValues)
                : undefined
            }]
          : []
      ),
      mutable: true
    });
  }
  for (const option of state.configOptions) {
    if (
      option.category === 'mode' && controls.some((control) => control.id === 'mode')
    ) continue;
    if (!isSafeProviderIdentifier(option.id, sensitiveValues)) continue;
    const base = {
      id: `config:${option.id}`,
      label: redactCredentialText(option.name, sensitiveValues),
      description: option.description
        ? redactCredentialText(option.description, sensitiveValues)
        : undefined,
      group: option.category
        ? redactCredentialText(option.category, sensitiveValues)
        : 'Configuration',
      mutable: true
    } as const;
    if (option.type === 'boolean') {
      controls.push({ ...base, kind: 'BOOLEAN', value: option.currentValue });
      continue;
    }
    const choices = flattenSelectOptions(option).flatMap((choice) => {
      if (!isSafeProviderIdentifier(choice.value, sensitiveValues)) return [];
      return [{
        value: choice.value,
        label: redactCredentialText(choice.name, sensitiveValues),
        description: choice.description
          ? redactCredentialText(choice.description, sensitiveValues)
          : undefined
      }];
    });
    if (choices.some((choice) => choice.value === option.currentValue)) {
      controls.push({
        ...base,
        kind: 'SELECT',
        value: option.currentValue,
        choices
      });
    }
  }
  const safeControls = structuredClone(controls);
  return {
    localSessionId,
    providerSessionId: state.sessionId,
    revision: createHash('sha256')
      .update(JSON.stringify({ providerSessionId: state.sessionId, controls: safeControls }))
      .digest('hex'),
    controls: safeControls
  };
}

function isSafeProviderIdentifier(
  value: string,
  sensitiveValues: readonly string[]
): boolean {
  return redactCredentialText(value, sensitiveValues) === value;
}

function hasUnsafeAcpActionableIdentifier(
  state: AcpNativeSessionState,
  sensitiveValues: readonly string[]
): boolean {
  return [
    state.sessionId,
    state.modes?.currentModeId,
    ...(state.modes?.availableModes.map((mode) => mode.id) ?? []),
    ...state.configOptions.flatMap((option) => [
      option.id,
      ...(option.type === 'select'
        ? flattenSelectOptions(option).map((choice) => choice.value)
        : [])
    ])
  ].some(
    (value) =>
      typeof value === 'string' &&
      !isSafeProviderIdentifier(value, sensitiveValues)
  );
}

function containsSensitiveProviderValue(
  value: unknown,
  sensitiveValues: readonly string[]
): boolean {
  if (typeof value === 'string') {
    return redactCredentialText(value, sensitiveValues) !== value;
  }
  if (Array.isArray(value)) {
    return value.some((entry) => containsSensitiveProviderValue(entry, sensitiveValues));
  }
  if (!isRecord(value)) return false;
  return Object.values(value).some((entry) =>
    containsSensitiveProviderValue(entry, sensitiveValues)
  );
}

/** A command as a person runs it in a terminal: a program on their PATH by its name, any other by its place. */
function terminalCommand(executable: string, argv: readonly string[]): string {
  const program = !path.isAbsolute(executable) ? executable
    // Windows' terminal opens PowerShell, which runs a quoted path only after `&`.
    : process.platform === 'win32' ? `& '${executable.replaceAll("'", "''")}'` : `'${executable.replaceAll("'", `'\\''`)}'`;
  return [program, ...argv].join(' ');
}

function mapMutationError(operation: string, cause: unknown): Error {
  return cause instanceof AcpAmbiguousMutationError
    ? new AgentMutationAmbiguousError(operation, cause.message)
    : cause instanceof Error
      ? cause
      : new Error(String(cause));
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object.`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const COMMAND_LIMIT = 500;

function commandsOf(value: unknown): ChatCommand[] {
  return (Array.isArray(value) ? value : []).filter(isRecord).slice(0, COMMAND_LIMIT).flatMap((command) => (
    typeof command.name === 'string' && command.name.length <= 200
      ? [{ name: command.name, ...(typeof command.description === 'string' ? { description: command.description.slice(0, 300) } : {}) }]
      : []
  ));
}

function isTerminalRuntimeStatus(status: AgentRuntimeRunRecord['status']): boolean {
  return ['COMPLETED', 'FAILED', 'INTERRUPTED', 'LOST'].includes(status);
}

function isAcpReadOnlyRuntimeSession(
  session: AgentRuntimeSessionRecord,
  profile: AcpRuntimeProfile
): boolean {
  const policy = profile.readOnlyTurnPolicy;
  // Every chat of a task uses ordinary task turns with their requests and tools, though it may only read.
  const isChat = session.owner.kind === 'TASK' && ['PRIMARY', 'SIDE', 'PREVIEW'].includes(session.role);
  if (!policy || session.runtimeId !== profile.descriptor.id || isChat) return false;
  const native = session.executionContext.modelSettings.runtimeOptions?.[
    profile.descriptor.id
  ];
  return (
    session.executionContext.repositoryAccess === 'READ_ONLY' &&
    session.executionContext.modelSettings.approvalPolicy === 'NEVER' &&
    isRecord(native) &&
    (policy.kind === 'SESSION_MODE'
      ? native.modeId === policy.modeId
      : native.processPolicyId === policy.policyId)
  );
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function mergeReconciliations(
  results: readonly AgentReconciliationResult[]
): AgentReconciliationResult {
  return {
    reconciledSessionIds: [
      ...new Set(results.flatMap((result) => result.reconciledSessionIds))
    ],
    recoveryRequiredSessionIds: [
      ...new Set(results.flatMap((result) => result.recoveryRequiredSessionIds))
    ]
  };
}

function acpRuntimeOperationId(action: string, ...identity: unknown[]): string {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(identity))
    .digest('hex');
  return `acp:${action}:${fingerprint}`;
}

function acpProtocolOperationId(
  action: string,
  raw: AgentProtocolMessageReference,
  ...identity: unknown[]
): string {
  return acpRuntimeOperationId(
    action,
    raw.serverInstanceId,
    raw.segment ?? 0,
    raw.sequence,
    raw.sha256,
    ...identity
  );
}

function normalizeExecutableOverride(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (value.includes('\0')) throw new Error('ACP executable path contains a NUL byte.');
  return value;
}

/** Whether the process lives. Signal 0 only asks. */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return isRecord(cause) && cause.code === 'EPERM';
  }
}
