/** Stable identifier for an agent runtime integration, not a model vendor. */
export type AgentRuntimeId = string;

/** Stable identifier reported by the upstream model provider. */
export type AgentModelProviderId = string;

export const CODEX_RUNTIME_ID = 'codex' as const;

export type CapabilityMaturity =
  | 'stable'
  | 'experimental'
  | 'inferred'
  | 'unsupported';

export interface AgentCapability {
  maturity: CapabilityMaturity;
  detail?: string;
}

export interface AgentModelCatalogCapability extends AgentCapability {
  /** Catalog activation is allowed only in direct response to a user selection. */
  activation?: 'EXPLICIT';
}

export interface AgentExecutionPolicyPreset {
  /** Runtime-owned stable ID; it is not assumed to exist on another runtime. */
  id: string;
  /** One of the same few names for every agent, so a person reads one language (DESIGN.md §10). */
  label: string;
  /** What it means for this agent, in one line. */
  description: string;
  /** Task Monki uses it itself, for a Design. A person is not offered it. */
  offered?: false;
  /** Not every model of the agent takes it. `AgentModel.unavailablePresetIds` names it where one does not. */
  someModels?: true;
  sandbox: NonNullable<AgentExecutionSettings['sandbox']>;
  approvalPolicy: string;
  approvalsReviewer: AgentApprovalsReviewer;
  /** Provider-native policy for repository mutation. This is not an OS sandbox claim. */
  repositoryMutation: 'DENY' | 'ASK' | 'ALLOW';
  networkAccess: 'DISABLED' | 'OPTIONAL' | 'REQUIRED';
}

export interface AgentExecutionPolicyCapability {
  defaultPresetId: string;
  presets: AgentExecutionPolicyPreset[];
  detail: string;
}

export interface AgentRuntimeCapabilities {
  runtimeId: AgentRuntimeId;
  /** Truthful Task Monki execution presets supplied by this runtime adapter. */
  executionPolicy: AgentExecutionPolicyCapability;
  /** Shared provider-neutral read-only turns used by refinement, review, and side questions. */
  readOnlyTurns: AgentCapability;
  modelCatalog: AgentModelCatalogCapability;
  activeTurnSteering: AgentCapability;
  turnInterruption: AgentCapability;
  attachmentDelivery: AgentCapability;
  /** Current Task Monki product and security capabilities that do not fit the common fields. */
  extensions: Record<string, AgentCapability>;
}

export type AgentRuntimeLifecycleScope = 'APPLICATION' | 'SESSION';
export type AgentRuntimeStartupPolicy = 'EAGER' | 'ON_DEMAND';

/**
 * One way a person connects an agent: a plan they sign in to, an API key, or their own login
 * on this computer, whose stored kind is `system`.
 */
export interface AgentWay {
  /** The stored kind: `chatgpt-plan`, `openai-key`, `system`. */
  kind: string;
  way: 'PLAN' | 'KEY' | 'OWN_LOGIN';
  /** A plan's sign-ins: the browser, and a device code where the runtime offers one. */
  signIn?: Array<'BROWSER' | 'DEVICE_CODE'>;
  /** A way a person may use on a runner: a key they keep there, or a plan they sign in there. */
  runner?: true;
}

/** An option an agent takes, applied on change. A switch is `on` or `off`. */
export interface AgentOption {
  id: string;
  label: string;
  description?: string;
  type: 'switch' | 'choice';
  choices?: Array<{ value: string; label: string }>;
  default: string;
  /** Whether it may differ from its default under the browser development boundary. */
  browserDev: boolean;
}

/** Each agent's name. A page without a list of the agents, such as a task on a runner, reads it here too. */
export const AGENT_NAMES = {
  codex: 'Codex', 'claude-agent-acp': 'Claude', opencode: 'OpenCode', 'grok-acp': 'Grok', 'antigravity-acp': 'Antigravity'
} as const;

/** The agents that Task Monki runs. */
export type AgentId = keyof typeof AGENT_NAMES;

export function isAgentId(id: AgentRuntimeId | undefined): id is AgentId {
  return id !== undefined && Object.hasOwn(AGENT_NAMES, id);
}

export interface AgentRuntimeDescriptor {
  id: AgentRuntimeId;
  /** The agent's name, the only one a person reads: "Codex", "Claude". */
  displayName: string;
  kind: AgentRuntimeKind;
  transport: AgentTransport;
  lifecycleScope: AgentRuntimeLifecycleScope;
  /** EAGER runtimes are prepared at app startup; ON_DEMAND runtimes only perform passive discovery until selected or recovered. */
  startupPolicy?: AgentRuntimeStartupPolicy;
  /** Who bills its plan and its keys, named in billing lines alone: "OpenAI", its plan "ChatGPT". */
  billing?: { provider: string; plan?: string };
  /** Its ways of connecting, in the card's order. */
  ways: AgentWay[];
  options?: AgentOption[];
}

/** Why the executable a person named for an agent does not run: any other is replaced by the download. `versions`: its own, and the oldest that runs. */
export function unsupportedAgentWords(displayName: string, age: 'older' | 'newer', versions: { version?: string | undefined; oldest?: string | undefined } = {}): string {
  if (age === 'older' && versions.version && versions.oldest) {
    return `This ${displayName} is ${versions.version}, and Task Monki needs ${versions.oldest} or newer. Choose another executable in Settings › Agents.`;
  }
  return `This ${displayName} is ${age} than Task Monki supports. Choose another executable in Settings › Agents.`;
}

/** Why the person's own agent does not run, where the download that replaces it is missing. */
export function replacedAgentWords(displayName: string, version: string): string {
  return `Your ${displayName} ${version} does not work with Task Monki.`;
}

/** An agent that this computer still has to download. `ownVersion`: the person's own, which does not run. */
export function notDownloadedAgentWords(displayName: string, ownVersion?: string): string {
  return ownVersion ? `${replacedAgentWords(displayName, ownVersion)} Download ${displayName} in Settings › Agents.` : `${displayName} is not downloaded yet.`;
}

/** An agent's options as stored: each declared option's value, its default where unset. */
export function agentOptionValues(
  descriptor: Pick<AgentRuntimeDescriptor, 'options'>,
  stored: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  return Object.fromEntries((descriptor.options ?? []).map((option) => [option.id, stored?.[option.id] ?? option.default]));
}

export type AgentRunStatus =
  | 'QUEUED'
  | 'STARTING'
  | 'RUNNING'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_USER_INPUT'
  | 'INTERRUPTING'
  | 'COMPLETED'
  | 'FAILED'
  | 'INTERRUPTED'
  | 'RECOVERY_REQUIRED'
  | 'LOST';

export type AgentRunMode =
  | 'ANALYSIS'
  | 'IMPLEMENTATION'
  | 'FOLLOW_UP'
  | 'REVIEW'
  /** A question in a side chat, answered read-only beside the main chat with its memory. */
  | 'SIDE_QUESTION'
  | 'DESIGN'
  | 'PREVIEW'
  /** A turn of a bot: with the app's rules and tools, and nothing else of its agent. */
  | 'BOT'
  | 'COMPACTION'
  | 'SUBAGENT';

/** Stable Task Monki instruction sets that adapters map to a high-priority provider role. */
export type AgentInstructionProfile = 'DESIGN';

/** Modes that run beside the task's work and never bind or advance its workflow. */
export function isDetachedRunMode(mode: AgentRunMode): boolean {
  return mode === 'REVIEW' || mode === 'SIDE_QUESTION' || mode === 'PREVIEW';
}

/** Sessions that may use a runtime other than the task's own, because they never carry its implementation work. */
export function isDetachedSessionRole(role: AgentSessionRole): boolean {
  return role === 'REVIEW' || role === 'PREVIEW' || role === 'SIDE';
}

/** Modes whose successful completion produces implementation work for review. */
export function isImplementationRunMode(mode: AgentRunMode): boolean {
  return mode === 'IMPLEMENTATION' || mode === 'FOLLOW_UP';
}

export type AgentRunOrigin = 'TASK_MONKI' | 'PROVIDER_SUBAGENT';

export type AgentRecoveryState =
  | 'NONE'
  | 'RECONCILING'
  | 'RECOVERED'
  | 'REQUIRES_USER_ACTION'
  | 'UNRECOVERABLE';

/** Durable server evidence vocabulary; registered runtimes are defined independently. */
export type AgentRuntimeKind = 'APP_SERVER' | 'HTTP_AGENT' | 'ACP_AGENT';
export type AgentTransport = 'STDIO' | 'HTTP_SSE';
export type AgentServerStatus =
  | 'STARTING'
  | 'READY'
  | 'RUNNING'
  | 'DEGRADED'
  | 'STOPPING'
  | 'EXITED'
  | 'FAILED'
  | 'LOST';

/** SIDE is one read-only side question on the task's runtime; it never carries the task's work. */
export type AgentSessionRole = 'PRIMARY' | 'ALTERNATIVE' | 'REVIEW' | 'PREVIEW' | 'SIDE' | 'SUBAGENT';
export type AgentSessionRelationshipState =
  | 'ROOT'
  | 'RESOLVED'
  | 'UNRESOLVED'
  | 'CONTRADICTORY';
export type AgentSubagentStatus =
  | 'PENDING_INIT'
  | 'RUNNING'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'ERRORED'
  | 'SHUTDOWN'
  | 'NOT_FOUND'
  | 'UNKNOWN';
export type AgentSubagentObservationSource =
  | 'THREAD_STARTED_PARENT'
  | 'THREAD_STARTED_FORK'
  | 'THREAD_STARTED_SOURCE'
  | 'COLLAB_RECEIVER'
  | 'COLLAB_STATE'
  | 'SUBAGENT_ACTIVITY';
export type AgentSessionStatus =
  | 'NOT_MATERIALIZED'
  | 'NOT_LOADED'
  | 'IDLE'
  | 'ACTIVE'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_USER_INPUT'
  | 'SYSTEM_ERROR'
  | 'ARCHIVED'
  | 'DELETED'
  | 'UNKNOWN';

export type AgentApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent';

export interface AgentExecutionSettings {
  runtimeId?: AgentRuntimeId;
  model?: string;
  modelProvider?: AgentModelProviderId;
  reasoningEffort?: string;
  serviceTier?: string;
  sandbox?: 'READ_ONLY' | 'WORKSPACE_WRITE' | 'DANGER_FULL_ACCESS';
  networkAccess?: boolean;
  approvalPolicy?: string;
  approvalsReviewer?: AgentApprovalsReviewer;
  /** Runtime-owned settings keyed by runtime ID; other adapters must ignore them. */
  runtimeOptions?: Record<AgentRuntimeId, AgentJsonValue>;
  /**
   * The connection a turn runs on; absent, its runtime's system connection. A turn whose
   * connection differs from its session's starts a new session.
   */
  connectionId?: string;
}

export const DEFAULT_AGENT_APPROVALS_REVIEWER: AgentApprovalsReviewer = 'user';

export function normalizeAgentApprovalsReviewer(
  value: unknown
): AgentApprovalsReviewer {
  return value === 'auto_review' || value === 'guardian_subagent'
    ? value
    : DEFAULT_AGENT_APPROVALS_REVIEWER;
}

export interface ExternalExecutablePathSettings {
  gitExecutablePath: string | null;
}

export type TaskManagerThemePreference = 'light' | 'dark' | 'device';

export const TASK_MANAGER_THEME_PRESETS = [
  'graphite',
  'umber',
  'nocturne',
  'blueprint'
] as const;

export type TaskManagerThemePreset = (typeof TASK_MANAGER_THEME_PRESETS)[number];

export function isTaskManagerThemePreset(value: unknown): value is TaskManagerThemePreset {
  return TASK_MANAGER_THEME_PRESETS.includes(value as TaskManagerThemePreset);
}

/** A stored choice of theme: one that the app no longer has gives the default, so it never costs the person the rest. */
export function storedThemePreset(value: unknown): unknown {
  return typeof value === 'string' && !isTaskManagerThemePreset(value) ? DEFAULT_TASK_MANAGER_APP_SETTINGS.themePreset : value;
}

export const TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION = 1 as const;

/** The most agents a person may let work at once. */
export const MAX_CONCURRENT_AGENTS = 20;

export interface TaskManagerAppSettings {
  schemaVersion: typeof TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION;
  theme: TaskManagerThemePreference;
  themePreset: TaskManagerThemePreset;
  autoInstallUpdatesOnQuit: boolean;
  firstLaunchSetupCompleted: boolean;
  disabledRuntimeIds: AgentRuntimeId[];
  defaultRuntimeId: AgentRuntimeId;
  agentProfiles: import('./agentProfiles').CustomAgentProfile[];
  defaultModel?: string;
  defaultModelProvider?: AgentModelProviderId;
  defaultReasoningEffort?: string;
  promptRefinementModel?: string;
  promptRefinementRuntimeId?: AgentRuntimeId;
  promptRefinementModelProvider?: AgentModelProviderId;
  previewRecipeGenerationModel?: string;
  previewRecipeGenerationRuntimeId?: AgentRuntimeId;
  previewRecipeGenerationModelProvider?: AgentModelProviderId;
  reviewModel?: string;
  reviewRuntimeId?: AgentRuntimeId;
  reviewModelProvider?: AgentModelProviderId;
  reviewReasoningEffort?: string;
  /** Agents that work at once on this computer, 1 to 20. One that waits for the person takes no place. */
  concurrentAgents: number;
  /** Whether agents may find, read and ask other chats of their repository. */
  agentsUseChats: boolean;
  /** Whether the computer tells the person when a chat out of sight needs them, failed or finished. */
  chatNotifications: boolean;
  /** Whether this computer stays awake while an agent works. Unset is yes. */
  keepAwake?: boolean;
  /** The side chats' default model and effort; unset follows the main chat. */
  externalExecutables: ExternalExecutablePathSettings;
  /** Each agent's named executable; null where none is named. */
  runtimeExecutablePaths: Record<AgentRuntimeId, string | null>;
  /** Each agent's declared options as set; a runtime with no adapter here is kept and not read. */
  runtimeOptions: Record<AgentRuntimeId, Record<string, string>>;
  /** Who Task Monki's commits name where the person's Git names no one. */
  commitIdentity?: import('./taskCommits').GitIdentity;
  /** UI preference only; repository records remain authoritative in the task store. */
  selectedRepositoryId: string | null;
}

/**
 * Whether a role's work can run on its agent: a role whose agent is off holds its work with
 * "{agent} is off", and nothing falls back to another agent. The one selector: the core holds the
 * work with it, and Settings › Models and New task say it.
 */
export function roleReadiness(
  settings: Pick<TaskManagerAppSettings, 'disabledRuntimeIds'>,
  agent: Pick<AgentRuntimeDescriptor, 'id' | 'displayName'>
): { ready: true } | { ready: false; reason: string } {
  return settings.disabledRuntimeIds.includes(agent.id) ? { ready: false, reason: `${agent.displayName} is off` } : { ready: true };
}

export const DEFAULT_EXTERNAL_EXECUTABLE_PATH_SETTINGS: ExternalExecutablePathSettings = {
  gitExecutablePath: null
};

export const DEFAULT_TASK_MANAGER_APP_SETTINGS: TaskManagerAppSettings = {
  schemaVersion: TASK_MANAGER_APP_SETTINGS_SCHEMA_VERSION,
  theme: 'dark',
  themePreset: 'graphite',
  autoInstallUpdatesOnQuit: true,
  concurrentAgents: 6,
  agentsUseChats: true,
  chatNotifications: true,
  firstLaunchSetupCompleted: false,
  disabledRuntimeIds: [],
  agentProfiles: [],
  defaultRuntimeId: CODEX_RUNTIME_ID,
  externalExecutables: DEFAULT_EXTERNAL_EXECUTABLE_PATH_SETTINGS,
  runtimeExecutablePaths: {},
  runtimeOptions: {},
  selectedRepositoryId: null
};

export type AgentObservationSource =
  | 'TASK_MONKI_RESOLUTION'
  | 'THREAD_START_RESPONSE'
  | 'THREAD_RESUME_RESPONSE'
  | 'THREAD_FORK_RESPONSE'
  | 'THREAD_SETTINGS_NOTIFICATION'
  | 'MODEL_REROUTED_NOTIFICATION'
  | 'RECOVERY_RESUME_RESPONSE';

export interface AgentSettingsObservationRecord {
  id: string;
  taskId: string;
  iterationId: string;
  sessionId: string;
  runId?: string;
  runtimeId: AgentRuntimeId;
  source: AgentObservationSource;
  settings: AgentExecutionSettings;
  detail?: string;
  rawMessage?: AgentProtocolMessageReference;
  observedAt: string;
}

export interface AgentPlanStep {
  step: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
}

export interface AgentPlanRevisionRecord {
  id: string;
  taskId: string;
  iterationId: string;
  runId: string;
  sessionId: string;
  runtimeId: AgentRuntimeId;
  revision: number;
  explanation?: string;
  steps: AgentPlanStep[];
  rawMessage: AgentProtocolMessageReference;
  observedAt: string;
}

export interface AgentTokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface AgentUsageSnapshotRecord {
  id: string;
  taskId: string;
  iterationId: string;
  sessionId: string;
  runId?: string;
  runtimeId: AgentRuntimeId;
  total: AgentTokenUsageBreakdown;
  last: AgentTokenUsageBreakdown;
  modelContextWindow?: number;
  rawMessage: AgentProtocolMessageReference;
  observedAt: string;
}

export type AgentReviewTarget =
  | { type: 'UNCOMMITTED_CHANGES' }
  | { type: 'BASE_BRANCH'; branch: string }
  | { type: 'COMMIT'; sha: string; title?: string }
  | { type: 'CUSTOM'; instructions: string };

export type AgentJsonValue =
  | null
  | boolean
  | number
  | string
  | AgentJsonValue[]
  | { [key: string]: AgentJsonValue };

export interface AgentRuntimeProbeDiagnostic {
  executable: string;
  source: string;
  explicit: boolean;
  compatible: boolean;
  version?: string;
  launchArgv?: string[];
  launchForm?: string;
  missingCapabilities?: string[];
  detail: string;
}

export interface AgentRuntimeResolutionDiagnostics {
  selectedExecutable: string;
  selectedSource: string;
  selectedVersion?: string;
  selectedLaunchArgv?: string[];
  requiredCapabilities: string[];
  probes: AgentRuntimeProbeDiagnostic[];
}

export interface AgentServerInstance {
  id: string;
  runtimeId: AgentRuntimeId;
  runtimeKind: AgentRuntimeKind;
  transport: AgentTransport;
  status: AgentServerStatus;
  executable: string;
  argv: string[];
  pid?: number;
  runtimeVersion?: string;
  schemaVersion?: string;
  schemaHash?: string;
  runtimeResolution?: AgentRuntimeResolutionDiagnostics;
  protocolJournalPath: string;
  startedAt: string;
  initializedAt?: string;
  lastHealthAt?: string;
  disconnectedAt?: string;
  exitedAt?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  exitReason?: string;
}

export interface AgentSessionRecord {
  id: string;
  taskId: string;
  iterationId: string;
  worktreeId: string;
  runtimeId: AgentRuntimeId;
  role: AgentSessionRole;
  providerSessionId?: string;
  providerSessionTreeId?: string;
  parentSessionId?: string;
  forkedFromSessionId?: string;
  providerParentSessionId?: string;
  providerForkedFromSessionId?: string;
  parentRunId?: string;
  relationshipState: AgentSessionRelationshipState;
  relationshipDetail?: string;
  providerNickname?: string;
  providerRole?: string;
  delegatedPrompt?: string;
  agentPath?: string;
  subagentStatus?: AgentSubagentStatus;
  worktreePath: string;
  status: AgentSessionStatus;
  materialized: boolean;
  requestedSettings: AgentExecutionSettings;
  observedSettings?: AgentExecutionSettings;
  /** The connection the session runs on; absent, its runtime's system connection. */
  connectionId?: string;
  /** The account it started with, opaque. */
  accountHash?: string;
  /** The rules it started with, which its agent holds apart from the messages. */
  standingRules?: string;
  ownership: 'TASK_MONKI';
  createdAt: string;
  updatedAt: string;
  lastAttachedAt?: string;
}

export interface AgentSubagentObservationRecord {
  id: string;
  runtimeId: AgentRuntimeId;
  taskId: string;
  iterationId: string;
  sessionId: string;
  parentSessionId: string;
  parentRunId?: string;
  providerChildSessionId: string;
  providerParentSessionId?: string;
  providerForkedFromSessionId?: string;
  source: AgentSubagentObservationSource;
  relationshipState: AgentSessionRelationshipState;
  status?: AgentSubagentStatus;
  delegatedPrompt?: string;
  requestedSettings?: AgentExecutionSettings;
  providerNickname?: string;
  providerRole?: string;
  agentPath?: string;
  detail?: string;
  rawMessage: AgentProtocolMessageReference;
  observedAt: string;
}

export type AgentItemStatus =
  | 'STARTED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'FAILED'
  | 'DECLINED'
  | 'INTERRUPTED'
  | 'UNKNOWN';

export type AgentItemType =
  | 'USER_MESSAGE'
  | 'AGENT_MESSAGE'
  | 'REASONING_SUMMARY'
  | 'PLAN'
  | 'COMMAND_EXECUTION'
  | 'FILE_CHANGE'
  | 'MCP_TOOL_CALL'
  | 'DYNAMIC_TOOL_CALL'
  | 'WEB_SEARCH'
  | 'CONTEXT_COMPACTION'
  | 'REVIEW'
  | 'SUBAGENT'
  | 'OTHER';

export interface AgentProtocolMessageReference {
  serverInstanceId: string;
  /** Omitted for the unnumbered segment-zero `<server>.ndjson` file. */
  segment?: number;
  sequence: number;
  direction: 'INBOUND' | 'OUTBOUND';
  recordedAt: string;
  byteOffset: number;
  byteLength: number;
  sha256: string;
}

/** Set on the payload of a command that still ran when its turn ended. */
export const LEFT_RUNNING = 'leftRunning';

export interface AgentItemRecord {
  id: string;
  taskId: string;
  iterationId: string;
  runId: string;
  sessionId: string;
  providerItemId: string;
  type: AgentItemType;
  status: AgentItemStatus;
  payload: unknown;
  rawMessage?: AgentProtocolMessageReference;
  outputArtifactId?: string;
  providerStartedAt?: string;
  providerCompletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type InteractionRequestType =
  | 'COMMAND_APPROVAL'
  | 'FILE_CHANGE_APPROVAL'
  | 'PERMISSION_APPROVAL'
  | 'MCP_ELICITATION'
  | 'USER_INPUT'
  | 'DYNAMIC_TOOL';

export type InteractionRequestStatus =
  | 'PENDING'
  | 'RESPONDING'
  | 'RESOLVED'
  | 'DECLINED'
  | 'CANCELED'
  | 'ABORTED_SERVER_LOST'
  | 'STALE';

export type AgentInteractionAction =
  | 'ACCEPT'
  | 'ACCEPT_FOR_SESSION'
  | 'ACCEPT_EXEC_POLICY_AMENDMENT'
  | 'APPLY_NETWORK_POLICY_AMENDMENT'
  | 'GRANT_TURN'
  | 'GRANT_SESSION'
  | 'ANSWER'
  | 'DECLINE'
  | 'DECLINE_FOR_SESSION'
  | 'CANCEL';

export type AgentProviderPermissionAction = Extract<
  AgentInteractionAction,
  'ACCEPT' | 'DECLINE'
>;

export function isAgentProviderPermissionAction(
  action: AgentInteractionAction
): action is AgentProviderPermissionAction {
  return (
    action === 'ACCEPT' ||
    action === 'DECLINE'
  );
}

export interface AgentNetworkApprovalContext {
  host?: string;
  protocol?: string;
}

export interface AgentNetworkPolicyAmendment {
  host: string;
  action: 'allow' | 'deny';
}

/** Stands in what the app keeps of an agent where a secret stood. */
export const REDACTED_CREDENTIAL = '[REDACTED]';

export interface AgentCommandApprovalRequest {
  startedAtMs: number;
  approvalId?: string;
  reason?: string;
  command?: string;
  cwd?: string;
  paths?: string[];
  commandActions?: AgentJsonValue[];
  networkApprovalContext?: AgentNetworkApprovalContext;
  proposedExecPolicyAmendment?: string[];
  proposedNetworkPolicyAmendments?: AgentNetworkPolicyAmendment[];
  /** Exact provider choice identity plus Task Monki's normalized local action. */
  providerOptions?: Array<{
    id: string;
    label: string;
    action: AgentProviderPermissionAction;
    /** The provider, not Task Monki, owns the remembered choice and its lifetime. */
    providerRemembersChoice: boolean;
  }>;
}

export interface AgentFileChangeApprovalRequest {
  startedAtMs: number;
  reason?: string;
  grantRoot?: string;
  changes?: Array<{
    path: string;
    kind: string;
    diff: string;
  }>;
}

export interface AgentFileSystemPermissionEntry {
  path: AgentJsonValue;
  access: 'read' | 'write' | 'deny';
}

export interface AgentFileSystemPermissions {
  read?: string[];
  write?: string[];
  globScanMaxDepth?: number;
  entries?: AgentFileSystemPermissionEntry[];
}

export interface AgentPermissionProfile {
  network?: { enabled?: boolean };
  fileSystem?: AgentFileSystemPermissions;
}

export interface AgentPermissionApprovalRequest {
  startedAtMs: number;
  environmentId?: string;
  cwd: string;
  reason?: string;
  permissions: AgentPermissionProfile;
}

export type AgentMcpElicitationRequest =
  | {
      mode: 'form';
      serverName: string;
      message: string;
      metadata?: AgentJsonValue;
      requestedSchema: { [key: string]: AgentJsonValue };
    }
  | {
      mode: 'url';
      serverName: string;
      message: string;
      metadata?: AgentJsonValue;
      url: string;
      elicitationId: string;
    };

export interface AgentUserInputOption {
  label: string;
  description: string;
}

export interface AgentUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  allowsMultiple?: boolean;
  options?: AgentUserInputOption[];
}

export interface AgentUserInputRequest {
  questions: AgentUserInputQuestion[];
  autoResolutionMs?: number;
}

export interface AgentDynamicToolRequest {
  callId: string;
  namespace?: string;
  tool: string;
  arguments: AgentJsonValue;
}

export type AgentInteractionRequestPayload =
  | AgentCommandApprovalRequest
  | AgentFileChangeApprovalRequest
  | AgentPermissionApprovalRequest
  | AgentMcpElicitationRequest
  | AgentUserInputRequest
  | AgentDynamicToolRequest;

export type AgentCommandApprovalDecision =
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'ACCEPT';
      providerOptionId?: string;
    }
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'ACCEPT_FOR_SESSION';
    }
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'ACCEPT_EXEC_POLICY_AMENDMENT';
      amendment: string[];
    }
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'APPLY_NETWORK_POLICY_AMENDMENT';
      amendment: AgentNetworkPolicyAmendment;
    }
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'DECLINE';
      providerOptionId?: string;
    }
  | {
      interactionType: 'COMMAND_APPROVAL';
      action: 'DECLINE_FOR_SESSION';
    }
  | { interactionType: 'COMMAND_APPROVAL'; action: 'CANCEL' };

export type AgentFileChangeApprovalDecision =
  | { interactionType: 'FILE_CHANGE_APPROVAL'; action: 'ACCEPT' }
  | { interactionType: 'FILE_CHANGE_APPROVAL'; action: 'ACCEPT_FOR_SESSION' }
  | { interactionType: 'FILE_CHANGE_APPROVAL'; action: 'DECLINE' }
  | { interactionType: 'FILE_CHANGE_APPROVAL'; action: 'CANCEL' };

export type AgentPermissionApprovalDecision =
  | {
      interactionType: 'PERMISSION_APPROVAL';
      action: 'GRANT_TURN' | 'GRANT_SESSION';
      permissions: AgentPermissionProfile;
    }
  | { interactionType: 'PERMISSION_APPROVAL'; action: 'DECLINE' };

export type AgentMcpElicitationDecision =
  | {
      interactionType: 'MCP_ELICITATION';
      action: 'ACCEPT';
      content: AgentJsonValue;
    }
  | { interactionType: 'MCP_ELICITATION'; action: 'DECLINE' | 'CANCEL' };

export type AgentUserInputDecision = {
  interactionType: 'USER_INPUT';
  action: 'ANSWER';
  answers: Record<string, string[]>;
};

export type AgentDynamicToolDecision = {
  interactionType: 'DYNAMIC_TOOL';
  action: 'REJECT_UNREGISTERED';
};

export type AgentInteractionDecision =
  | AgentCommandApprovalDecision
  | AgentFileChangeApprovalDecision
  | AgentPermissionApprovalDecision
  | AgentMcpElicitationDecision
  | AgentUserInputDecision
  | AgentDynamicToolDecision;

export interface InteractionRequestRecord {
  id: string;
  runtimeId: AgentRuntimeId;
  serverInstanceId: string;
  providerRequestId: string | number;
  taskId: string;
  iterationId: string;
  runId: string;
  sessionId: string;
  providerTurnId?: string;
  providerItemId?: string;
  type: InteractionRequestType;
  status: InteractionRequestStatus;
  request: AgentInteractionRequestPayload;
  allowedActions: AgentInteractionAction[];
  policyWarnings: string[];
  requestRawMessage: AgentProtocolMessageReference;
  decision?: AgentInteractionDecision;
  /** The app decided it, by a right that the person gave a bot. Absent: the person did. */
  answeredBy?: 'APP';
  responseRawMessage?: AgentProtocolMessageReference;
  resolution?: unknown;
  requestedAt: string;
  respondedAt?: string;
  resolvedAt?: string;
}

export interface AgentModel {
  /** Runtime-owned stable identity used by settings and selectors. */
  id: string;
  runtimeId: AgentRuntimeId;
  /** Upstream provider identity, when the runtime's catalog reports it. */
  modelProvider?: AgentModelProviderId;
  model: string;
  displayName: string;
  description?: string;
  hidden: boolean;
  supportedReasoningEfforts: string[];
  defaultReasoningEffort?: string;
  serviceTiers: string[];
  defaultServiceTier?: string;
  inputModalities: string[];
  /** Input/output context capacity, only when explicitly reported by the runtime catalog. */
  contextWindowTokens?: number;
  /** The access presets of its agent, by their ids, that this model does not offer. None are known where it is absent. */
  unavailablePresetIds?: string[];
  /** Provider-owned model support for the full Design workflow. */
  designSupport?: AgentCapability;
  isDefault: boolean;
  /** Lossless runtime-native model metadata that does not fit common selectors. */
  native?: AgentJsonValue;
}

export type AgentRuntimeReadinessStatus =
  | 'NOT_INSTALLED'
  | 'INCOMPATIBLE'
  | 'AUTHENTICATION_REQUIRED'
  | 'ACCOUNT_UNSUPPORTED'
  | 'DISCOVERED'
  | 'INITIALIZING'
  | 'READY'
  | 'DEGRADED'
  | 'FAILED'
  | 'UNSUPPORTED_SECURITY_POLICY'
  | 'DISABLED';

export type AgentRuntimeDiagnosticSeverity = 'INFO' | 'WARNING' | 'ERROR';

export type AgentRuntimeDiagnosticStage =
  | 'DISCOVERY'
  | 'COMPATIBILITY'
  | 'INITIALIZATION'
  | 'AUTHENTICATION'
  | 'MODEL_CATALOG'
  | 'HEALTH'
  | 'CONFIGURATION'
  | 'SECURITY';

export interface AgentRuntimeDiagnostic {
  /** Stable machine-readable reason; renderer code must not parse `message`. */
  code: string;
  severity: AgentRuntimeDiagnosticSeverity;
  stage: AgentRuntimeDiagnosticStage;
  message: string;
  detail?: string;
}

export interface AgentRuntimeReadinessChecks {
  discovery: 'UNKNOWN' | 'NOT_FOUND' | 'FOUND';
  compatibility: 'UNKNOWN' | 'COMPATIBLE' | 'INCOMPATIBLE';
  initialization: 'NOT_STARTED' | 'NEGOTIATING' | 'INITIALIZED' | 'FAILED';
  authentication:
    | 'UNKNOWN'
    | 'PROVIDER_MANAGED'
    | 'AUTHENTICATED'
    | 'REQUIRED'
    | 'FAILED'
    | 'UNSUPPORTED_ACCOUNT';
  modelCatalog: 'UNKNOWN' | 'AVAILABLE' | 'EMPTY' | 'FAILED';
}

export interface AgentRuntimeNextAction {
  kind: 'INSTALL' | 'DOWNLOAD' | 'AUTHENTICATE' | 'CONFIGURE' | 'RETRY' | 'VIEW_DETAILS';
  label: string;
  /** Informational command only. Task Monki never executes it implicitly. */
  command?: string;
}

type StartableAgentRuntimeStatus = 'DISCOVERED' | 'READY' | 'DEGRADED';
type BlockedAgentRuntimeStatus = Exclude<
  AgentRuntimeReadinessStatus,
  StartableAgentRuntimeStatus
>;

export type AgentRuntimeReadiness =
  | {
      status: StartableAgentRuntimeStatus;
      canStart: true;
      summary: string;
      detail: string;
      checks: AgentRuntimeReadinessChecks;
      diagnostics: AgentRuntimeDiagnostic[];
      nextAction?: AgentRuntimeNextAction;
    }
  | {
      status: BlockedAgentRuntimeStatus;
      canStart: false;
      summary: string;
      detail: string;
      checks: AgentRuntimeReadinessChecks;
      diagnostics: AgentRuntimeDiagnostic[];
      nextAction?: AgentRuntimeNextAction;
    };

export interface AgentPreflight {
  runtime: AgentRuntimeDescriptor;
  readiness: AgentRuntimeReadiness;
  capabilities: AgentRuntimeCapabilities;
  runtimeVersion?: string;
  /** The oldest version that runs, where the one found is older. */
  oldestRuntimeVersion?: string;
  accountLabel?: string;
}

export type AgentSessionControlValue = string | boolean;

export interface AgentSessionControlChoice {
  value: string;
  label: string;
  description?: string;
}

export type AgentSessionControl =
  | {
      id: string;
      label: string;
      description?: string;
      group?: string;
      kind: 'BOOLEAN';
      value: boolean;
      mutable: boolean;
    }
  | {
      id: string;
      label: string;
      description?: string;
      group?: string;
      kind: 'SELECT';
      value: string;
      choices: AgentSessionControlChoice[];
      mutable: boolean;
    };

/** Provider-owned controls projected into safe boolean/select UI primitives. */
export interface AgentSessionControlSet {
  localSessionId: string;
  providerSessionId?: string;
  /** Optimistic concurrency token for the exact control catalog and values. */
  revision: string;
  controls: AgentSessionControl[];
}

export interface AgentRuntimeState {
  preflight: AgentPreflight;
  models: AgentModel[];
  /**
   * Under the browser development boundary: why each option whose `browserDev` is false keeps its
   * default there.
   */
  optionsHeld?: string;
  /** Runtime-native catalog/configuration view, redacted as required by its adapter. */
  native?: AgentJsonValue;
  /** Typed actionable controls; the renderer never interprets opaque native metadata. */
  sessionControls?: AgentSessionControlSet[];
  refreshedAt: string;
}

export interface AgentRuntimeCatalog {
  runtimes: AgentRuntimeState[];
  models: AgentModel[];
  defaultRuntimeId: AgentRuntimeId;
  refreshedAt: string;
}

export interface AgentSessionSnapshot {
  session: AgentSessionRecord;
  runs: Array<{
    id: string;
    providerTurnId?: string;
    status: AgentRunStatus;
  }>;
}
