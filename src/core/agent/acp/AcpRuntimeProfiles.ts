import { BOT_EXTENSION, PREVIEW_AGENT_EXTENSION } from '../../../shared/agentExecutionSupport';
import type { ConnectionKind } from '../../../shared/connections';
import { claudeAccountOfStatus, grokAccountOfModels, type AcpConnectionAccount } from './AcpConnectionAccounts';
import {
  AGENT_NAMES,
  type AgentId,
  type AgentCapability,
  type AgentModel,
  type AgentRuntimeCapabilities,
  type AgentRuntimeDescriptor,
  type AgentRuntimeId
} from '../../../shared/agent';
import type { AcpToolCallUpdate } from './AcpProtocol';
import { claudeKeepsUnchanged, claudeReadingOptions, type ClaudeReadingSession } from './ClaudeReadingReach';
import {
  OPENCODE_ASKING_MODE,
  OPENCODE_BOT_MODE,
  OPENCODE_ENVIRONMENT,
  OPENCODE_READING_ENVIRONMENT,
  OPENCODE_PREVIEW_MODE,
  OPENCODE_READ_ONLY_MODE
} from './AcpOpenCodeLaunch';
import {
  AWS_ENVIRONMENT_KEYS,
  AWS_SENSITIVE_ENVIRONMENT_KEYS,
  GOOGLE_ENVIRONMENT_KEYS,
  GOOGLE_SENSITIVE_ENVIRONMENT_KEYS,
  NETWORK_ENVIRONMENT_KEYS,
  NETWORK_SENSITIVE_ENVIRONMENT_KEYS,
  USER_CONFIG_ENVIRONMENT_KEYS,
  type ProviderEnvironmentPolicy
} from '../ProviderEnvironmentPolicy';

import type { ProgramName } from '../../programs/ProgramDownloads';

export interface AcpRuntimeProfile {
  descriptor: AgentRuntimeDescriptor;
  /** Debug-only executable override owned by this provider profile. */
  executableEnvironmentKey: string;
  executableCandidates: readonly string[];
  argv: readonly string[];
  versionArgv: readonly string[];
  /** The executable among the downloads, whose version is the oldest that runs: nothing keeps an older one working. */
  program?: ProgramName;
  /** What each of its processes gets beside the host's environment. */
  environment?: Readonly<Record<string, string>>;
  /**
   * Non-mutating proof that this executable exposes the profile's exact ACP
   * launch entrypoint. A successful version command establishes only that an
   * executable can run; it does not establish provider identity or ACP support.
   */
  launchContractProbe: {
    argv: readonly string[];
    description: string;
    requiredOutput: readonly {
      pattern: RegExp;
      description: string;
    }[];
  };
  /**
   * The provider of all its models. Absent where the agent serves many providers' models: each value of its
   * model selector then names the provider first, as in `anthropic/claude-sonnet-5-5`.
   */
  defaultModelProvider?: string;
  defaultModel: string;
  /** Versioned, exact environment contract inherited by this provider child. */
  environmentPolicy: ProviderEnvironmentPolicy;
  /**
   * The session mode in which the agent asks before it acts, for an agent that starts a session in
   * another one. Every turn runs in it unless its settings or the person chose a mode: Task Monki's
   * access policy decides each answer, so it needs each question.
   */
  askingModeId?: string;
  /**
   * The session mode in which a second model of the agent judges each action, offered as **Approve for me**. What
   * it does not decide, the agent still asks the person. A model or an account can lack it.
   */
  reviewingModeId?: string;
  /** Access policies Task Monki can enforce for this provider's ACP requests. */
  approvalPolicies?: readonly AcpApprovalPolicy[];
  /**
   * Exact provider policy used for shared read-only turns. Most profiles use a
   * native session mode. A qualified provider can instead require a separate,
   * process-scoped sandbox.
   */
  readOnlyTurnPolicy?:
    | {
        kind: 'SESSION_MODE';
        modeId: string;
        /** The mode of the Preview conversation, whose person can answer, where that is another one. */
        previewModeId?: string;
        /** The mode alone is not enough: what only reads runs in a process of its own, with this set in it. */
        ownProcess?: { environment: Readonly<Record<string, string>> };
        /** What such a session takes besides, in its `_meta.claudeCode.options`: it loads no settings of the repository, and reads nothing outside its folder. */
        claudeCodeOptions?(session: ClaudeReadingSession): Promise<Readonly<Record<string, unknown>>>;
        policyId: string;
        detail: string;
      }
    | {
        kind: 'DEDICATED_PROCESS';
        policyId: string;
        detail: string;
        platform: NodeJS.Platform;
        launchArgv: readonly string[];
        startupFailurePattern: RegExp;
      };
  /**
   * How a session speaks for a bot: with the app's rules and tools, and nothing else of the agent. It runs where a
   * session runs that only reads. Absent, the agent speaks for none.
   */
  botSession?: {
    /** The session mode of its turns. */
    modeId: string;
    /** How the rules take the place of the agent's own, in the session's `_meta`. Absent, they stand before the first words. */
    rulesMeta?(rules: string): Record<string, unknown>;
    /** What such a session takes besides, in its `_meta.claudeCode.options`. */
    claudeCodeOptions?: Readonly<Record<string, unknown>>;
    /** A real turn showed that it holds. Until then the agent is not offered. */
    proven: boolean;
  };
  /** The provider may offer an exact option whose remembered scope it owns. */
  allowRememberedPermissions?: true;
  /** Image formats Task Monki can send when the ACP agent advertises image input. */
  imageMediaTypes?: readonly [string, ...string[]];
  /** The qualified Design path needs ACP additional-directories access to the app-owned skill root. */
  designSkillAdditionalDirectoryRequired?: true;
  /**
   * How a session takes its standing rules once, in its `_meta`. Absent, they stand before the words
   * of its first message, in a block of their own.
   */
  standingRulesMeta?(rules: string): Record<string, unknown>;
  /** `_session/steering` is answered only for a message that the agent then reads in the same turn. */
  confirmsSteering?: true;
  /** `session/fork` copies a session into another folder, and its source goes on. */
  copiesSessions?: true;
  /** What each of its sessions takes in its `_meta.claudeCode.options`. */
  claudeCodeOptions?: Readonly<Record<string, unknown>>;
  /** What keeps the folders with the person's files unchanged, in the same place. An additional folder is one that Claude may also write in. */
  claudeCodeGiven?(folders: readonly string[]): Readonly<Record<string, unknown>>;
  /** `session/cancel` also ends a turn that the agent started by itself, after the last prompt ended. */
  cancelEndsOwnTurn?: true;
  /** For tasks alone: neither Design nor the Preview agent runs on it. */
  tasksOnly?: true;
  /** Whether a call with input is `tool` of the MCP server `server`, by the exact names that this agent gives such a call. */
  namesClientTool?(call: Pick<AcpToolCallUpdate, 'title' | 'kind' | 'rawInput' | '_meta'>, server: string, tool: string): boolean;
  /** Whether a call is the agent shortening its memory of the session, which ACP v1 has no update for. */
  shortensMemory?(call: Pick<AcpToolCallUpdate, '_meta'>): boolean;
  /** The model that a pool of its `quota/status` counts alone, by a word of its name; none where it counts all. */
  quotaModel?(pool: { poolId: string; label: string }): string | undefined;
  /** The process of a command that a finished call left running in the background, whose end no message says; none for any other call. */
  backgroundCommand?(call: { rawOutput?: unknown }): { pid: number } | undefined;
  /** A prompt that starts with one of its slash commands ends its turn before the command's work: each is sent as plain words. */
  slashCommandsOutliveTurn?: true;
  /** For an agent with its own login alone: its command that ends with 0 where the person is signed in, and the one that signs in. */
  ownLogin?: { statusArgv: readonly string[]; signInArgv: readonly string[] };
  /**
   * How the connections its descriptor declares besides its own login run, each in a
   * process of its own. `environmentPolicy`: what of the host's environment reaches such a
   * process; `launch`: the provider's contract that sets the rest per way (its folder, its key)
   * and says how a plan signs in and how its account is read.
   */
  connections?: {
    environmentPolicy: ProviderEnvironmentPolicy;
    launch: AcpConnectionLaunchContract;
  };
}

/**
 * A provider's connection launch, declared by its profile: the launch reads it and
 * assumes no provider. A plan's process gets its folder; a key's gets its folder and its key.
 */
export interface AcpConnectionLaunchContract {
  /**
   * The variables that name the connection's own folder, where the CLI keeps its sign-in, sessions
   * and settings, and finds no configuration of the person's own.
   */
  folderVariables: readonly [string, ...string[]];
  /** The variable a key connection's key enters its process by, read again for every launch. */
  keyVariable: string;
  /** What a key connection's process gets beside its key. */
  keyEnvironment?: Readonly<Record<string, string>>;
  /** How a plan signs in. */
  planSignIn: AcpPlanSignIn;
  /**
   * The CLI's commands, each run with the connection's launch: its arguments after the runtime's
   * launch prefix (a bundled loader and entry), in place of the profile's ACP arguments.
   */
  commands: {
    /** Reads the account; `account` reads its output. */
    account: readonly string[];
    /** Signs a plan out of its folder. */
    signOut: readonly string[];
  };
  /**
   * The account `commands.account` printed, and whether its process had the key variable set (the
   * person's own login may run on a key in their environment); undefined for output not the CLI's.
   */
  account(output: { stdout: string; keyed: boolean }, kind: ConnectionKind): AcpConnectionAccount | undefined;
  /**
   * How an added key is checked: by the account command (`ACCOUNT_COMMAND`), or by its provider's
   * model list (`modelList`, `GET` with the key as `Authorization: Bearer`), where a 401 or 403
   * refuses it and any other failure leaves its first turn to prove it.
   */
  keyCheck: 'ACCOUNT_COMMAND' | { modelList: string };
  /**
   * Claude Code's own contract beside the shared one: its session pins in the settings tiers a
   * repository cannot reach, which hold its endpoint and blank the credentials it must not take. The
   * Claude profile's alone. Nothing else needs blanking: the environment policy is an allowlist.
   */
  claudeCode?: true;
}

/**
 * How a plan signs in, run with the connection's launch over plain pipes: `ACP_TERMINAL_AUTH`, the
 * CLI arguments the agent names for `methodId` in its `initialize` answer's terminal sign-in, taken
 * only as Claude Code's `--cli auth login` with flags (`claudeSubscriptionSignInArgs`); or
 * `BROWSER_COMMAND`, the CLI's own sign-in command, which prints an address and exits 0 once the
 * person signed in there. `environment` keeps it from opening the address too.
 */
export type AcpPlanSignIn =
  | { kind: 'ACP_TERMINAL_AUTH'; methodId: string }
  | { kind: 'BROWSER_COMMAND'; argv: readonly string[]; environment: Readonly<Record<string, string>> };

export interface AcpImageInputSupport {
  advertised?: boolean;
  enabled: boolean;
  mediaTypes?: readonly [string, ...string[]];
  unavailableReason?: string;
}

export type AcpApprovalPolicy = 'on-request' | 'auto-accept-edits' | 'never';

/** The preset of a profile's `reviewingModeId`. */
export const ACP_REVIEWED_PRESET_ID = 'approve-for-me';

const OWN_LOGIN_ONLY: AgentRuntimeDescriptor['ways'] = [{ kind: 'system', way: 'OWN_LOGIN' }];

const descriptor = (
  id: AgentId,
  declared: Pick<AgentRuntimeDescriptor, 'billing' | 'ways' | 'options'> = { ways: OWN_LOGIN_ONLY }
): AgentRuntimeDescriptor => ({
  id,
  displayName: AGENT_NAMES[id],
  kind: 'ACP_AGENT',
  transport: 'STDIO',
  lifecycleScope: 'APPLICATION',
  startupPolicy: 'ON_DEMAND',
  ...declared
});

const ACP_IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp'
] as const;

/**
 * Provider profiles are intentionally explicit. ACP standardizes transport and
 * session control; it does not erase each agent's own authentication, model
 * catalog, configuration selectors, or extensions.
 */
/**
 * Grok Build's connection launch: its own folder as `GROK_HOME`, where it keeps its sign-in
 * (`auth.json`, never the Keychain), settings and sessions, and as `HOME`, since Grok Build reads
 * the MCP servers of the person's other tools from `HOME`, which may carry their tokens. A plan
 * signs in in the browser (`grok login`); `grok models` names the account on its
 * first line. A key's check is xAI's model list.
 */
export const GROK_CONNECTION_LAUNCH: AcpConnectionLaunchContract = {
  folderVariables: ['GROK_HOME', 'HOME'],
  keyVariable: 'XAI_API_KEY',
  planSignIn: { kind: 'BROWSER_COMMAND', argv: ['--no-auto-update', 'login'], environment: { NO_OPEN_BROWSER: '1' } },
  commands: { account: ['--no-auto-update', 'models'], signOut: ['--no-auto-update', 'logout'] },
  account: grokAccountOfModels,
  keyCheck: { modelList: 'https://api.x.ai/v1/models' }
};

export const GROK_ACP_PROFILE: AcpRuntimeProfile = {
  namesClientTool: ({ title, rawInput }, server, tool) => {
    const input = rawInput as { tool_name?: unknown; tool_input?: unknown };
    return title?.trim() === `${server}__${tool}` && input.tool_name === `${server}__${tool}` && typeof input.tool_input === 'object' && input.tool_input !== null;
  },
  descriptor: descriptor('grok-acp', {
    billing: { provider: 'xAI', plan: 'SuperGrok' },
    ways: [
      { kind: 'grok-plan', way: 'PLAN', signIn: ['BROWSER'] },
      { kind: 'xai-key', way: 'KEY' },
      { kind: 'system', way: 'OWN_LOGIN' }
    ]
  }),
  executableEnvironmentKey: 'TASK_MONKI_GROK_ACP_BIN',
  standingRulesMeta: (rules) => ({ rules }),
  executableCandidates: ['grok'],
  argv: ['--no-auto-update', '--permission-mode', 'default', 'agent', 'stdio'],
  versionArgv: ['--version'],
  program: 'grok',
  launchContractProbe: {
    argv: [
      '--no-auto-update',
      '--permission-mode',
      'default',
      'agent',
      'stdio',
      '--help'
    ],
    description: 'Grok Build ACP stdio launch contract',
    requiredOutput: [
      {
        pattern: /\bUsage:\s+grok\s+agent\s+stdio\b/iu,
        description: 'the grok agent stdio command'
      },
      {
        pattern: /\bRun the agent over stdio\b/iu,
        description: 'the stdio agent identity'
      }
    ]
  },
  defaultModelProvider: 'xai',
  defaultModel: 'grok-build',
  // The CLI's process-scoped default mode reports native permission requests.
  // Task Monki decides only how to answer those exact requests; Grok still owns
  // its documented global allow/deny rules and the unconfined agent process.
  approvalPolicies: ['on-request', 'auto-accept-edits', 'never'],
  readOnlyTurnPolicy: {
    kind: 'DEDICATED_PROCESS',
    policyId: 'grok-build/read-only-process@v1',
    detail:
      'A separate Grok Build process uses its read-only sandbox, denies direct edit, write, and MCP tools, and denies Task Monki permission requests.',
    platform: 'darwin',
    launchArgv: [
      '--no-auto-update',
      '--sandbox',
      'read-only',
      '--permission-mode',
      'dontAsk',
      '--deny',
      'Edit(*)',
      '--deny',
      'Write(*)',
      '--deny',
      'MCPTool(*)',
      '--no-subagents',
      '--disable-web-search',
      'agent',
      '--no-leader',
      'stdio'
    ],
    startupFailurePattern:
      /sandbox could not be applied|could not apply the ['"]read-only['"] sandbox profile|refusing to start without sandbox enforcement/iu
  },
  allowRememberedPermissions: true,
  imageMediaTypes: ACP_IMAGE_MEDIA_TYPES,
  environmentPolicy: {
    contractId: 'task-monki/grok-acp-environment@v1',
    allowedKeys: [
      'XAI_API_KEY',
      'GROK_API_KEY',
      'XAI_BASE_URL',
      ...USER_CONFIG_ENVIRONMENT_KEYS,
      ...NETWORK_ENVIRONMENT_KEYS
    ],
    sensitiveKeys: [
      'XAI_API_KEY',
      'GROK_API_KEY',
      ...NETWORK_SENSITIVE_ENVIRONMENT_KEYS
    ]
  },
  // A Grok plan or xAI key connection's process takes no xAI key, endpoint or Grok setting of the host's.
  connections: {
    launch: GROK_CONNECTION_LAUNCH,
    environmentPolicy: {
      contractId: 'task-monki/grok-acp-connection-environment@v1',
      allowedKeys: [...NETWORK_ENVIRONMENT_KEYS],
      sensitiveKeys: [...NETWORK_SENSITIVE_ENVIRONMENT_KEYS]
    }
  }
};

/**
 * Claude Code's connection launch (contract `task-monki/claude-agent-acp-environment@v3`): its
 * own folder as `CLAUDE_CONFIG_DIR` with `HOME` left as the host's, so macOS keeps a plan's sign-in
 * in the Keychain under that folder; for a key, exactly that key with the subprocess scrub on, so
 * the agent's commands, hooks and MCP servers run without it (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`).
 * On Linux that scrub also makes `package.json` and lock files read-only for the agent's commands
 * (seen on 2.1.355), so no key is offered there.
 * A plan signs in by the terminal sign-in `claude-agent-acp` names; its CLI runs through the agent's `--cli`.
 */
export const CLAUDE_CODE_CONNECTION_LAUNCH: AcpConnectionLaunchContract = {
  folderVariables: ['CLAUDE_CONFIG_DIR'],
  keyVariable: 'ANTHROPIC_API_KEY',
  keyEnvironment: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' },
  planSignIn: { kind: 'ACP_TERMINAL_AUTH', methodId: 'claude-ai-login' },
  commands: {
    account: ['--cli', 'auth', 'status', '--json'],
    signOut: ['--cli', 'auth', 'logout']
  },
  account: claudeAccountOfStatus,
  keyCheck: 'ACCOUNT_COMMAND',
  claudeCode: true
};

/**
 * What Claude Code starts in the background outlives the turn: it ends the turn, and when the work is done it
 * starts a turn of its own, which could change files while the task says that it is finished. So its tools start
 * nothing there. A server still runs beside the work, started by the shell itself (`&`).
 */
const CLAUDE_CODE_FOREGROUND_ENVIRONMENT = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_DISABLE_CRON: '1',
  // Ten minutes by default, after which a command would now be stopped and not go on in the background.
  BASH_MAX_TIMEOUT_MS: String(60 * 60_000)
} as const;
/** The tools that the switches above leave: each returns at once and starts a turn later. */
const CLAUDE_CODE_BACKGROUND_TOOLS = ['Monitor', 'ScheduleWakeup', 'Workflow'] as const;

export const CLAUDE_AGENT_ACP_PROFILE: AcpRuntimeProfile = {
  namesClientTool: ({ title, _meta }, server, tool) =>
    [`mcp__${server}__${tool}`, `${server}: ${tool}`].includes(title?.trim() ?? '') &&
    (_meta?.claudeCode as { toolName?: unknown } | undefined)?.toolName === `mcp__${server}__${tool}`,
  shortensMemory: ({ _meta }) => (_meta?.claudeCode as { toolName?: unknown } | undefined)?.toolName === 'compact',
  // "Opus weekly": a week's limit of one model, beside the plan's own.
  quotaModel: ({ poolId, label }) => (poolId.startsWith('seven_day_') ? label.replace(/ weekly$/u, '') : undefined),
  descriptor: descriptor('claude-agent-acp', {
    billing: { provider: 'Anthropic', plan: 'Claude' },
    ways: [
      { kind: 'claude-plan', way: 'PLAN', signIn: ['BROWSER'] },
      ...(process.platform === 'linux' ? [] : [{ kind: 'anthropic-key', way: 'KEY' as const }]),
      { kind: 'system', way: 'OWN_LOGIN' }
    ]
  }),
  executableEnvironmentKey: 'TASK_MONKI_CLAUDE_AGENT_ACP_BIN',
  executableCandidates: ['claude-agent-acp'],
  argv: [],
  versionArgv: ['--version'],
  environment: CLAUDE_CODE_FOREGROUND_ENVIRONMENT,
  claudeCodeOptions: { disallowedTools: CLAUDE_CODE_BACKGROUND_TOOLS },
  claudeCodeGiven: claudeKeepsUnchanged,
  cancelEndsOwnTurn: true,
  launchContractProbe: {
    // The bridge has no standalone help mode. Its bridge-specific --cli
    // delegation is the only non-mutating identity probe available before the
    // real ACP process negotiates initialize.
    argv: ['--cli', '--help'],
    description: 'Claude Agent ACP bridge delegation contract',
    requiredOutput: [
      {
        pattern: /\bUsage:\s+claude\b/iu,
        description: 'the bundled Claude CLI delegation entrypoint'
      }
    ]
  },
  // Without a `defaultMode` of the person's own, a new session starts in `auto`, where Claude decides.
  askingModeId: 'default',
  reviewingModeId: 'auto',
  defaultModelProvider: 'anthropic',
  defaultModel: 'default',
  approvalPolicies: ['on-request', 'never'],
  readOnlyTurnPolicy: {
    kind: 'SESSION_MODE',
    modeId: 'plan',
    claudeCodeOptions: (session) => claudeReadingOptions(session),
    policyId: 'claude-agent-acp/plan-preview-generation@v3',
    detail:
      'Claude Agent ACP plan mode limits normal edits. Claude Code\'s own block and sandbox keep the session to its folder, its Git data and the files the person attached. The session loads nothing of the repository\'s own Claude settings, so no hook and no MCP server of it runs. Task Monki also tells the agent not to modify files, denies reported permission requests, and compares repository state after the turn.'
  },
  botSession: {
    // Without it Claude Code tells the model of its `auto` mode.
    modeId: 'default',
    // As a string they replace Claude Code's own.
    rulesMeta: (rules) => ({ systemPrompt: rules }),
    claudeCodeOptions: {
      tools: [], settingSources: [], strictMcpConfig: true, skills: [], settings: { autoMemoryEnabled: false },
      env: { CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1', CLAUDE_CODE_DISABLE_CURRENT_DATE: '1', ENABLE_TOOL_SEARCH: 'false' },
      title: 'Task Monki'
    },
    proven: true
  },
  imageMediaTypes: ACP_IMAGE_MEDIA_TYPES,
  designSkillAdditionalDirectoryRequired: true,
  standingRulesMeta: (rules) => ({ systemPrompt: { append: rules } }),
  confirmsSteering: true,
  copiesSessions: true,
  // A Claude plan or Anthropic key connection's process takes none of the host's credentials,
  // provider switches, endpoints or model variables: Task Monki sets its folder and its key
  // (`acpConnectionLaunch`). The system connection keeps the allowlist below.
  connections: {
    launch: CLAUDE_CODE_CONNECTION_LAUNCH,
    environmentPolicy: {
      contractId: 'task-monki/claude-agent-acp-environment@v3',
      allowedKeys: [
        ...USER_CONFIG_ENVIRONMENT_KEYS,
        ...NETWORK_ENVIRONMENT_KEYS
      ],
      sensitiveKeys: [...NETWORK_SENSITIVE_ENVIRONMENT_KEYS]
    }
  },
  environmentPolicy: {
    contractId: 'task-monki/claude-agent-acp-environment@v3',
    allowedKeys: [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_CUSTOM_HEADERS',
      'ANTHROPIC_BEDROCK_BASE_URL',
      'ANTHROPIC_VERTEX_BASE_URL',
      'ANTHROPIC_VERTEX_PROJECT_ID',
      'ANTHROPIC_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CONFIG_DIR',
      'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_SKIP_VERTEX_AUTH',
      'CLOUD_ML_REGION',
      'DISABLE_PROMPT_CACHING',
      ...AWS_ENVIRONMENT_KEYS,
      ...GOOGLE_ENVIRONMENT_KEYS,
      ...USER_CONFIG_ENVIRONMENT_KEYS,
      ...NETWORK_ENVIRONMENT_KEYS
    ],
    sensitiveKeys: [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_CUSTOM_HEADERS',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CONFIG_DIR',
      ...AWS_SENSITIVE_ENVIRONMENT_KEYS,
      ...GOOGLE_SENSITIVE_ENVIRONMENT_KEYS,
      ...NETWORK_SENSITIVE_ENVIRONMENT_KEYS
    ]
  }
};

/**
 * Google Antigravity, by the ACP server of its CLI and the login that the person made in `agy`: Task
 * Monki starts no sign-in and reads no token. Its settings can turn every question off
 * (`toolPermission`, allow rules), and no ACP mode turns them on again. A settings folder of
 * its own holds none of them, so `agy` asks; the login and the conversations stay the person's. The
 * person's deny rules are not read there either, so it has no mode that answers for the person.
 */
export const ANTIGRAVITY_ACP_PROFILE: AcpRuntimeProfile = {
  descriptor: descriptor('antigravity-acp'),
  executableEnvironmentKey: 'TASK_MONKI_ANTIGRAVITY_BIN',
  executableCandidates: ['agy'],
  argv: ['acp', '--cli_dir_name', 'task-monki'],
  versionArgv: ['--version'],
  program: 'antigravity',
  // Nothing that Task Monki starts replaces the program under it.
  environment: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
  launchContractProbe: {
    argv: ['acp', '--help'],
    description: 'Antigravity ACP launch contract',
    requiredOutput: [
      { pattern: /\bStart the Agent Client Protocol \(ACP\) stdio server\b/iu, description: 'the agy acp command' },
      { pattern: /--cli_dir_name\b/u, description: 'a settings folder of its own' }
    ]
  },
  // It starts in the person's `agentMode`, else in `auto` where their account has it.
  askingModeId: 'default',
  defaultModelProvider: 'google',
  defaultModel: 'default',
  approvalPolicies: ['on-request'],
  imageMediaTypes: ACP_IMAGE_MEDIA_TYPES,
  tasksOnly: true,
  ownLogin: { statusArgv: ['login', '--status'], signInArgv: ['login'] },
  environmentPolicy: {
    contractId: 'task-monki/antigravity-acp-environment@v1',
    allowedKeys: [...USER_CONFIG_ENVIRONMENT_KEYS, ...NETWORK_ENVIRONMENT_KEYS],
    sensitiveKeys: [...NETWORK_SENSITIVE_ENVIRONMENT_KEYS]
  }
};

/**
 * OpenCode by the ACP server of its CLI, on the providers that the person set up in it and the models that it
 * includes. OpenCode asks for nothing by itself, so each process gets Task Monki's rules (`OPENCODE_ENVIRONMENT`),
 * which its agents' own rules follow.
 */
export const OPENCODE_ACP_PROFILE: AcpRuntimeProfile = {
  // It titles a command by its text and an edit by its path, so the title alone proves nothing.
  namesClientTool: ({ title, kind }, server, tool) => kind === 'other' && title?.trim() === `${server}_${tool}`,
  descriptor: descriptor('opencode', { ways: OWN_LOGIN_ONLY }),
  executableEnvironmentKey: 'TASK_MONKI_OPENCODE_BIN',
  executableCandidates: ['opencode'],
  argv: ['acp'],
  versionArgv: ['--version'],
  program: 'opencode',
  environment: OPENCODE_ENVIRONMENT,
  launchContractProbe: {
    argv: ['acp', '--help'],
    description: 'OpenCode ACP launch contract',
    requiredOutput: [
      { pattern: /\bopencode acp\b/iu, description: 'the opencode acp command' },
      { pattern: /\bAgent Client Protocol\b/iu, description: 'the ACP server' }
    ]
  },
  askingModeId: OPENCODE_ASKING_MODE,
  defaultModel: 'default',
  approvalPolicies: ['on-request', 'never'],
  readOnlyTurnPolicy: {
    kind: 'SESSION_MODE',
    modeId: OPENCODE_READ_ONLY_MODE,
    previewModeId: OPENCODE_PREVIEW_MODE,
    ownProcess: { environment: OPENCODE_READING_ENVIRONMENT },
    policyId: 'opencode/read-only-agent@v3',
    detail:
      'OpenCode denies every tool but reads in the worktree to the agent that read-only turns run in. Their process loads nothing of the repository\'s own OpenCode configuration, so no plugin of it runs. Task Monki also compares repository state after the turn.'
  },
  botSession: { modeId: OPENCODE_BOT_MODE, proven: false },
  // Its "Always allow" is not offered (`allowRememberedPermissions`): OpenCode saves it for the whole project,
  // where the person's own OpenCode follows it too.
  imageMediaTypes: ACP_IMAGE_MEDIA_TYPES,
  slashCommandsOutliveTurn: true,
  backgroundCommand: ({ rawOutput }) => {
    const { status, pid } = (rawOutput as { metadata?: { status?: unknown; pid?: unknown } } | undefined)?.metadata ?? {};
    return status === 'running' && Number.isSafeInteger(pid) && (pid as number) > 1 ? { pid: pid as number } : undefined;
  },
  environmentPolicy: {
    contractId: 'task-monki/opencode-environment@v2',
    // Not `OPENCODE_CONFIG_CONTENT`, which Task Monki sets.
    allowedKeys: [
      'OPENCODE_DB',
      'OPENCODE_CONFIG',
      'OPENCODE_CONFIG_DIR',
      'OPENAI_API_KEY',
      'OPENAI_BASE_URL',
      'OPENAI_ORG_ID',
      'OPENAI_PROJECT_ID',
      'AZURE_OPENAI_API_KEY',
      'AZURE_OPENAI_ENDPOINT',
      'AZURE_OPENAI_API_VERSION',
      'AZURE_OPENAI_DEPLOYMENT',
      'AZURE_CLIENT_ID',
      'AZURE_CLIENT_SECRET',
      'AZURE_TENANT_ID',
      'AZURE_FEDERATED_TOKEN_FILE',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_CUSTOM_HEADERS',
      'ANTHROPIC_BEDROCK_BASE_URL',
      'ANTHROPIC_VERTEX_BASE_URL',
      'ANTHROPIC_VERTEX_PROJECT_ID',
      'ANTHROPIC_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_SKIP_VERTEX_AUTH',
      'CLOUD_ML_REGION',
      'DISABLE_PROMPT_CACHING',
      'XAI_API_KEY',
      'GROK_API_KEY',
      'XAI_BASE_URL',
      ...AWS_ENVIRONMENT_KEYS,
      ...GOOGLE_ENVIRONMENT_KEYS,
      ...USER_CONFIG_ENVIRONMENT_KEYS,
      ...NETWORK_ENVIRONMENT_KEYS
    ],
    sensitiveKeys: [
      'OPENCODE_CONFIG',
      'OPENCODE_CONFIG_DIR',
      'OPENAI_API_KEY',
      'AZURE_OPENAI_API_KEY',
      'AZURE_CLIENT_ID',
      'AZURE_CLIENT_SECRET',
      'AZURE_TENANT_ID',
      'AZURE_FEDERATED_TOKEN_FILE',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_CUSTOM_HEADERS',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'XAI_API_KEY',
      'GROK_API_KEY',
      ...AWS_SENSITIVE_ENVIRONMENT_KEYS,
      ...GOOGLE_SENSITIVE_ENVIRONMENT_KEYS,
      ...NETWORK_SENSITIVE_ENVIRONMENT_KEYS
    ]
  }
};

export const ACP_RUNTIME_PROFILES = [
  OPENCODE_ACP_PROFILE,
  GROK_ACP_PROFILE,
  ANTIGRAVITY_ACP_PROFILE,
  CLAUDE_AGENT_ACP_PROFILE
] as const;

const TASKS_ONLY = 'This agent only works on tasks.';

/** Whether the agent runs what only reads in a process of its own, beside the one for work on tasks. */
export function readsInOwnProcess({ readOnlyTurnPolicy: policy }: Pick<AcpRuntimeProfile, 'readOnlyTurnPolicy'>): boolean {
  return policy?.kind === 'DEDICATED_PROCESS' || policy?.ownProcess !== undefined;
}

/**
 * What a session that only reads is told before its first words, where it loads nothing of the repository's agent
 * configuration: the same switch leaves out the project's instructions, which are only text and which it still needs.
 */
export function unloadedInstructionsNote({ readOnlyTurnPolicy: policy }: Pick<AcpRuntimeProfile, 'readOnlyTurnPolicy'>): string | undefined {
  if (policy?.kind !== 'SESSION_MODE' || !(policy.ownProcess || policy.claudeCodeOptions)) return undefined;
  return 'This session did not load the repository\'s own instructions for agents. If AGENTS.md or CLAUDE.md is in the top folder of the repository, read it before you answer, and follow it. Do not mention this note.';
}

export function acpCapabilities(
  profile: AcpRuntimeProfile,
  negotiated?: {
    prompt?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    /** Announced as `_meta.steering.supported`. */
    steering?: boolean;
    runtimeVersion?: string;
    platform?: NodeJS.Platform;
  }
): AgentRuntimeCapabilities {
  const approvalPolicies = profile.approvalPolicies ?? ['on-request'];
  const normalExecutionPresets = approvalPolicies.map((approvalPolicy) => {
    switch (approvalPolicy) {
      case 'on-request':
        return {
          id: 'ask-for-approval',
          label: 'Ask me',
          description: 'Asks before most edits and commands.',
          sandbox: 'DANGER_FULL_ACCESS' as const,
          approvalPolicy,
          approvalsReviewer: 'user' as const,
          repositoryMutation: 'ASK' as const,
          networkAccess: 'REQUIRED' as const
        };
      case 'auto-accept-edits':
        return {
          id: 'auto-accept-edits',
          label: 'Approve for me',
          description: 'Edits in its folder pass. Asks for the rest.',
          sandbox: 'DANGER_FULL_ACCESS' as const,
          approvalPolicy,
          approvalsReviewer: 'user' as const,
          repositoryMutation: 'ALLOW' as const,
          networkAccess: 'REQUIRED' as const
        };
      case 'never':
        return {
          id: 'full-access',
          label: 'Full access',
          description: 'Never asks. Reaches all files and the internet.',
          sandbox: 'DANGER_FULL_ACCESS' as const,
          approvalPolicy,
          approvalsReviewer: 'user' as const,
          repositoryMutation: 'ALLOW' as const,
          networkAccess: 'REQUIRED' as const
        };
    }
  });
  const configuredReadOnlyPolicy = profile.readOnlyTurnPolicy;
  const dedicatedProcessQualified =
    configuredReadOnlyPolicy?.kind !== 'DEDICATED_PROCESS' ||
    negotiated?.platform === configuredReadOnlyPolicy.platform;
  const readOnlyPolicy = dedicatedProcessQualified
    ? configuredReadOnlyPolicy
    : undefined;
  const reviewed = profile.reviewingModeId === undefined ? [] : [{
    id: ACP_REVIEWED_PRESET_ID,
    label: 'Approve for me',
    description: 'A second model checks what it does.',
    someModels: true as const,
    sandbox: 'DANGER_FULL_ACCESS' as const,
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review' as const,
    repositoryMutation: 'ALLOW' as const,
    networkAccess: 'REQUIRED' as const
  }];
  // From the least that it may do to the most.
  const executionPresets = [
    ...(readOnlyPolicy?.kind === 'SESSION_MODE'
      ? [
          {
            id: 'native-read-only',
            label: 'Read only',
            description: 'Reads and answers. Changes no files.',
            sandbox: 'DANGER_FULL_ACCESS' as const,
            approvalPolicy: 'NEVER',
            approvalsReviewer: 'user' as const,
            repositoryMutation: 'DENY' as const,
            networkAccess: 'REQUIRED' as const
          }
        ]
      : []),
    ...normalExecutionPresets.filter((preset) => preset.approvalPolicy !== 'never'),
    ...reviewed,
    ...normalExecutionPresets.filter((preset) => preset.approvalPolicy === 'never')
  ];
  const readOnlyCapability = readOnlyPolicy
    ? {
        maturity: 'stable' as const,
        detail: readOnlyPolicy.detail
      }
    : {
        maturity: 'unsupported' as const,
        detail:
          configuredReadOnlyPolicy?.kind === 'DEDICATED_PROCESS'
            ? `${profile.descriptor.displayName} read-only work requires its native read-only launch contract on ${configuredReadOnlyPolicy.platform}. Found ${negotiated?.platform ?? 'an unknown platform'}.`
            : `${profile.descriptor.displayName} has no read-only execution policy.`
      };
  return {
    runtimeId: profile.descriptor.id,
    executionPolicy: {
      defaultPresetId: normalExecutionPresets[0]!.id,
      presets: executionPresets,
      detail:
        readOnlyPolicy?.kind === 'DEDICATED_PROCESS'
          ? 'Normal ACP access modes govern Task Monki responses to reported permission requests. Read-only work uses a separate provider process with its qualified native process sandbox.'
          : 'Access modes govern Task Monki responses to reported ACP permission requests. ACP does not provide an enforceable process sandbox.'
    },
    readOnlyTurns: readOnlyCapability,
    modelCatalog: {
      maturity: 'inferred',
      activation: 'EXPLICIT',
      detail: 'Models are loaded on demand from the stable ACP model selector in a temporary provider session. The session is closed before the catalog is published.'
    },
    // OpenCode also offers `_session/steering`. It can answer "injected" for a message that the agent then
    // does not read (https://github.com/anomalyco/opencode/issues/69527), so only a profile that confirms it counts.
    activeTurnSteering: profile.confirmsSteering && negotiated?.steering !== false
      ? { maturity: negotiated?.steering ? 'stable' : 'inferred', detail: 'The agent takes a message at the next step of its turn, and ends the turn only after it answered it.' }
      : { maturity: 'unsupported', detail: `${profile.descriptor.displayName} does not confirm that it reads a message during a turn.` },
    turnInterruption: { maturity: 'stable', detail: 'session/cancel is a stable ACP notification.' },
    attachmentDelivery: { maturity: 'stable', detail: 'Every file goes by its path, and a picture also as a picture.' },
    extensions: {
      'task-monki.design-instructions': {
        maturity: 'unsupported',
        detail: 'ACP currently receives Design guidance only as user prompt text.'
      },
      'task-monki.design-skill-access': {
        maturity: 'unsupported',
        detail: 'ACP cannot attest a restricted app-owned read root for Design skills.'
      },
      ...(profile.botSession ? { [BOT_EXTENSION]: { maturity: profile.botSession.proven ? 'stable' as const : 'experimental' as const, detail: `${profile.descriptor.displayName} has not shown yet that it can speak for a bot.` } } : {}),
      ...(profile.tasksOnly
        ? { [PREVIEW_AGENT_EXTENSION]: { maturity: 'unsupported' as const, detail: TASKS_ONLY } }
        : {}),
      // Read-only work in a separate process cannot carry the task session's Task Monki tools.
      ...(configuredReadOnlyPolicy?.kind === 'DEDICATED_PROCESS'
        ? {
            [PREVIEW_AGENT_EXTENSION]: {
              maturity: 'unsupported' as const,
              detail: `${profile.descriptor.displayName} runs read-only work in a separate process that denies Task Monki tools, so it cannot hold the Preview conversation.`
            }
          }
        : {})
    }
  };
}

export function acpModelInputModalities(input: {
  profile: AcpRuntimeProfile;
  promptCapabilities?: { image?: boolean; audio?: boolean };
  runtimeVersion?: string;
  modelId: string;
}): string[] {
  const imageSupport = acpImageInputSupport(input);
  return [
    'text',
    ...(imageSupport.enabled ? ['image'] : []),
    ...(input.promptCapabilities?.audio ? ['audio'] : [])
  ];
}

export function acpImageInputSupport(input: {
  profile: AcpRuntimeProfile;
  promptCapabilities?: { image?: boolean };
  runtimeVersion?: string;
  modelId: string;
}): AcpImageInputSupport {
  const advertised = input.promptCapabilities?.image;
  if (advertised === true && input.profile.imageMediaTypes) {
    return {
      advertised,
      enabled: true,
      mediaTypes: input.profile.imageMediaTypes
    };
  }
  const runtime = input.runtimeVersion ?? 'an unknown runtime version';
  const unavailableReason = advertised === false
    ? `${input.profile.descriptor.displayName} did not advertise ACP image input for ${input.modelId} on ${runtime}.`
    : advertised === true
      ? `${input.profile.descriptor.displayName} advertises ACP image input, but Task Monki has no native image transport for this profile.`
      : `${input.profile.descriptor.displayName} did not report whether ACP image input is supported for ${input.modelId} on ${runtime}.`;
  return {
    advertised,
    enabled: false,
    unavailableReason
  };
}

export function acpDesignSupport(input: {
  profile: AcpRuntimeProfile;
  promptCapabilities?: { image?: boolean };
  runtimeVersion?: string;
  modelId: string;
}): AgentCapability {
  if (input.profile.tasksOnly) {
    return { maturity: 'unsupported', detail: TASKS_ONLY };
  }
  const imageSupport = acpImageInputSupport(input);
  return imageSupport.enabled
    ? {
        maturity: 'stable',
        detail: `${input.profile.descriptor.displayName} and this model support the native image input required by Design Mode.`
      }
    : {
        maturity: 'unsupported',
        detail: imageSupport.unavailableReason ??
          `${input.profile.descriptor.displayName} does not support the image input required by Design Mode.`
      };
}

/**
 * A value of the agent's model selector as Task Monki keeps it: the provider and the model apart. One model
 * that two providers serve is two models.
 */
export function acpModelIdentity(profile: AcpRuntimeProfile, value: string): Pick<AgentModel, 'id' | 'model' | 'modelProvider'> {
  const separator = value.indexOf('/');
  const provider = profile.defaultModelProvider ?? (separator > 0 ? value.slice(0, separator) : undefined);
  const model = profile.defaultModelProvider === undefined && separator > 0 ? value.slice(separator + 1) : value;
  return {
    id: `${profile.descriptor.id}:${provider === undefined ? '' : `${provider}/`}${model}`,
    model,
    ...(provider === undefined ? {} : { modelProvider: provider })
  };
}

/** The value of the agent's model selector that a turn's settings name. */
export function acpModelValue(profile: AcpRuntimeProfile, settings: { model: string; modelProvider?: string }): string {
  return profile.defaultModelProvider === undefined && settings.modelProvider !== undefined
    ? `${settings.modelProvider}/${settings.model}`
    : settings.model;
}

export function defaultAcpModel(
  profile: AcpRuntimeProfile,
  inputModalities: string[] = ['text']
): AgentModel {
  return {
    ...acpModelIdentity(profile, profile.defaultModel),
    runtimeId: profile.descriptor.id,
    displayName: `${profile.descriptor.displayName} default`,
    description:
      'The agent selects its configured default model. Native choices appear after session setup.',
    hidden: false,
    supportedReasoningEfforts: [],
    serviceTiers: [],
    inputModalities,
    isDefault: true,
    native: { source: 'profile-default' }
  };
}
