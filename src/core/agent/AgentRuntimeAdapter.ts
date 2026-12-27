import type { ChatCommand } from '../../shared/chat';
import type {
  AgentModel,
  AgentPreflight,
  AgentRuntimeCapabilities,
  AgentRuntimeDescriptor,
  AgentRuntimeId,
  AgentSessionControlSet,
  AgentSessionControlValue,
  AgentJsonValue,
  AgentRunMode,
  AgentSessionRecord,
  AgentSessionSnapshot,
  AgentExecutionSettings,
  AgentInteractionDecision,
  AgentInstructionProfile,
  InteractionRequestRecord
} from '../../shared/agent';
import type { AgentUsageWindow } from '../../shared/usageLimits';
import type { AgentTurnAttachment } from './AgentAttachmentDelivery';
import type { ProgramName } from '../programs/ProgramDownloads';
import type { ConnectionAccount, ConnectionErrorCode, ConnectionKind, ConnectionSignInStep, OwnInstall } from '../../shared/connections';
import type {
  AgentAttachmentSelection,
  AttachmentSubmissionRecord
} from '../../shared/attachments';
import type {
  AgentExecutionContext,
  AgentRuntimeRunRecord,
  AgentRuntimeSessionRecord
} from '../../shared/agentRuntime';
import type {
  AgentRuntimeTurnEvent,
  BuildAgentRuntimeExecutionContextInput
} from './AgentRuntimeCoordinator';

export interface CreateAgentSession {
  runtimeId: AgentRuntimeId;
  localSessionId: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  worktreePath: string;
  mode?: AgentRunMode;
  instructionProfile?: AgentInstructionProfile;
  settings: AgentExecutionSettings;
  /**
   * Storage-verified task attachments used to qualify the initial session.
   * Each adapter owns any session-scoped access and turn transport.
   */
  attachments?: AgentTurnAttachment[];
}

export interface AgentSessionRef {
  localSessionId: string;
  providerSessionId?: string;
}

export interface StartAgentTurn {
  localRunId: string;
  session: AgentSessionRef;
  mode: AgentRunMode;
  prompt: string;
  instructionProfile?: AgentInstructionProfile;
  attachments?: AgentTurnAttachment[];
  settings?: AgentExecutionSettings;
}

export interface AgentTurn {
  localRunId: string;
  providerTurnId?: string;
}

/** A message for the next step of a running turn. */
export interface SteerAgentTurn {
  session: AgentSessionRef;
  providerTurnId: string;
  prompt: string;
  clientMessageId: string;
}

export interface InterruptAgentTurn {
  session: AgentSessionRef;
  providerTurnId: string;
}

export interface ForkAgentSession {
  sourceSession: AgentSessionRef;
  localSessionId: string;
  /** The source goes on beside its copy, as a side chat's main chat does. */
  copy?: boolean;
  /** The memory ends with this finished turn of the source; absent, with its last one. */
  throughProviderTurnId?: string;
  settings: AgentExecutionSettings;
  attachments?: AgentTurnAttachment[];
}

export interface AgentInteractionResponse {
  interaction: InteractionRequestRecord;
  decision: AgentInteractionDecision;
}

export interface AgentReconciliationResult {
  reconciledSessionIds: string[];
  recoveryRequiredSessionIds: string[];
}

export interface ResolveAgentExecution {
  settings: AgentExecutionSettings;
  attachments: readonly Pick<
    AgentAttachmentSelection,
    'kind' | 'mediaType' | 'byteCount' | 'sha256'
  >[];
}

export interface ResolvedAgentExecution {
  settings: AgentExecutionSettings;
  model: AgentModel;
}

export class AgentMutationAmbiguousError extends Error {
  constructor(
    readonly operation: string,
    message: string
  ) {
    super(message);
    this.name = 'AgentMutationAmbiguousError';
  }
}

export class AgentProviderSessionMissingError extends Error {
  constructor(
    readonly operation: string,
    message: string
  ) {
    super(message);
    this.name = 'AgentProviderSessionMissingError';
  }
}

export class AgentRuntimeDeliveryError extends Error {
  constructor(
    readonly delivery: 'NOT_DELIVERED' | 'AMBIGUOUS',
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'AgentRuntimeDeliveryError';
  }
}

export interface StartAgentRuntimeTurn {
  session: AgentRuntimeSessionRecord;
  run: AgentRuntimeRunRecord;
  executionContext: AgentExecutionContext;
  prompt: string;
  attachments: readonly AgentTurnAttachment[];
}

export interface StartedAgentRuntimeTurn {
  serverInstanceId: string;
  providerSessionId: string;
  providerSessionTreeId?: string;
  providerTurnId: string;
  startedAt: string;
  attachmentSubmissions?: AttachmentSubmissionRecord[];
}

/**
 * What an adapter needs to run one connection's provider process, from the core's connection
 * service. One process per connection: its home has one refresher.
 */
export interface AgentConnectionLaunch {
  connectionId: string;
  kind: ConnectionKind;
  /** The connection's own home (`CODEX_HOME` or `CLAUDE_CONFIG_DIR`); absent for a system connection. */
  home?: string;
  /** A key connection's key, read from main's keychain for each launch and never stored. */
  readKey?: () => Promise<string>;
}

/** Finds a connection's launch by its id; undefined for one that does not exist or is not this runtime's. */
export type AgentConnectionResolver = (connectionId: string) => Promise<AgentConnectionLaunch | undefined>;

/** How a sign-in ended, as the runtime reports it. */
export type AgentConnectionSignInResult =
  | { ok: true; account?: ConnectionAccount; accountHash?: string }
  | { ok: false; code: ConnectionErrorCode; detail?: string };

/** One sign-in in progress: its steps, a pasted code where it takes one, and its end. */
export interface AgentConnectionSignIn {
  readonly id: string;
  onStep(listener: (step: ConnectionSignInStep) => void): () => void;
  /** Writes a pasted code to the sign-in, for a runtime that asks for one. */
  submitCode?(code: string): Promise<void>;
  /** Ends the sign-in and its process. */
  cancel(): Promise<void>;
  readonly done: Promise<AgentConnectionSignInResult>;
}

/** A runtime's sign-in, account reading and sign-out for its connections. */
export interface AgentRuntimeConnectionSupport {
  /** The connection's account as the runtime reports it now; `signedIn` false when it has none. */
  readAccount(launch: AgentConnectionLaunch): Promise<{ signedIn: boolean; account?: ConnectionAccount; accountHash?: string }>;
  /** Starts a plan sign-in. `DEVICE_CODE` where the runtime offers one. */
  startSignIn(launch: AgentConnectionLaunch, method: 'BROWSER' | 'DEVICE_CODE'): Promise<AgentConnectionSignIn>;
  /**
   * The models this connection can run, from its own process. Model ids stay
   * `<runtimeId>:<model>`; the registry names each by its connection too.
   */
  listModels(launch: AgentConnectionLaunch): Promise<AgentModel[]>;
  /** Signs the connection out in its runtime. Never called for a system connection. */
  signOut(launch: AgentConnectionLaunch): Promise<void>;
  /**
   * The person's own install that the system connection on This computer runs: whether its
   * last start found it, and the version it runs or refused. Its connection's state says the rest.
   */
  ownInstall(): Promise<OwnInstall>;
  /** Stops the connection's provider processes, as Disconnect needs once its turns stopped. */
  stopConnection(connectionId: string): Promise<void>;
  /**
   * The connection's launch changed, as a replaced key does: its processes restart with it, each
   * once its turns end, and no new turn runs on the old one meanwhile. Absent where a runtime reads
   * the key again by itself.
   */
  refreshConnection?(connectionId: string): Promise<void>;
}

export interface AgentRuntimeAdapter {
  /** What the runtime still has to download before anything runs on it; none where it has all, or where the person named an executable. */
  missingPrograms?(): Promise<readonly ProgramName[]>;
  /** Sign-in and account reading for this runtime's connections; absent where it has none. */
  readonly connections?: AgentRuntimeConnectionSupport;
  readonly descriptor: AgentRuntimeDescriptor;
  initialize(): Promise<void>;
  preflight(): Promise<AgentPreflight>;
  capabilities(): Promise<AgentRuntimeCapabilities>;
  listModels(): Promise<AgentModel[]>;
  /** Refresh a provider-owned model catalog after an explicit user request. */
  discoverModels?(): Promise<void>;
  readNativeState?(): Promise<AgentJsonValue | undefined>;
  listSessionControls?(): Promise<AgentSessionControlSet[]>;
  applySessionControl?(input: {
    localSessionId: string;
    controlId: string;
    value: AgentSessionControlValue;
    revision: string;
  }): Promise<{ native: AgentJsonValue; controls: AgentSessionControlSet }>;
  /**
   * Its named executable and its declared options' values. A runtime at work applies
   * them once its turns end where `restart` is false.
   */
  configureRuntime?(input: {
    executable?: string;
    options: Readonly<Record<string, string>>;
    restart: boolean;
  }): Promise<void>;
  /** A Design's execution settings under its declared options' values. */
  executionSettings?(options: Readonly<Record<string, string>>, settings: AgentExecutionSettings): AgentExecutionSettings;
  resolveExecution(input: ResolveAgentExecution): Promise<ResolvedAgentExecution>;
  /** Owner-neutral lifecycle used by workflows with an attested execution context. */
  buildExecutionContext?(
    input: BuildAgentRuntimeExecutionContextInput
  ): Promise<AgentExecutionContext>;
  startRuntimeTurn?(
    input: StartAgentRuntimeTurn
  ): Promise<StartedAgentRuntimeTurn>;
  interruptRuntimeTurn?(input: {
    session: AgentRuntimeSessionRecord;
    run: AgentRuntimeRunRecord;
  }): Promise<void>;
  onRuntimeTurnEvent?(
    listener: (event: AgentRuntimeTurnEvent) => void
  ): () => void;
  createSession(input: CreateAgentSession): Promise<AgentSessionRecord>;
  attachSession(ref: AgentSessionRef): Promise<AgentSessionRecord>;
  /**
   * Starts the session's provider process and loads the session ahead of a person's next turn,
   * only where a process slot is free: it stops no other process. Whether it ran.
   */
  warmSession?(localSessionId: string): Promise<boolean>;
  /** Release runtime resources without deleting the provider-owned conversation. */
  releaseSession?(ref: AgentSessionRef): Promise<void>;
  readSession(ref: AgentSessionRef): Promise<AgentSessionSnapshot>;
  startTurn(input: StartAgentTurn): Promise<AgentTurn>;
  steerTurn?(input: SteerAgentTurn): Promise<void>;
  interruptTurn?(input: InterruptAgentTurn): Promise<void>;
  /**
   * Ends the program that serves the session, where its agent does not answer a stop. The turns
   * it ran end as stopped; the next turn starts it again.
   */
  endSessionProcess?(ref: AgentSessionRef): Promise<void>;
  /** How much of its limits a connection's account has used, as its agent said last. It asks nothing and starts nothing. */
  usageWindows?(connectionId: string): readonly AgentUsageWindow[] | undefined;
  /**
   * A name for a chat from its first words, for an agent that sends none by itself (`chat.named`). It asks a small
   * model beside the chat, without tools or files, on the program that runs already, and answers nothing where it cannot.
   */
  nameChat?(input: { connectionId?: string; model?: string; words: string }): Promise<string | undefined>;
  /** The commands and skills a person can start a message with, as far as the agent named them. */
  listCommands?(ref: AgentSessionRef): Promise<ChatCommand[]>;
  /** Begins `localSessionId` with the memory `sourceSession` has now, in the folder and with the rules its own record names. */
  forkSession?(input: ForkAgentSession): Promise<AgentSessionRecord>;
  respondToInteraction(input: AgentInteractionResponse): Promise<void>;
  /** Release runtime-owned processes/streams for a task after Task Monki proves no work is active. */
  releaseTask?(taskId: string): Promise<void>;
  /** Permanently delete provider history owned by a task when the protocol supports it. */
  deleteTaskProviderHistory?(taskId: string): Promise<void>;
  reconcile(): Promise<AgentReconciliationResult>;
  shutdown(): Promise<void>;
}
