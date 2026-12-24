import { PREVIEW_AGENT_EXTENSION } from '../../../shared/agentExecutionSupport';
import type { ConnectionKind } from '../../../shared/connections';
import { claudeAccountOfStatus, grokAccountOfModels, type AcpConnectionAccount } from './AcpConnectionAccounts';
import type {
  AgentDesignCapability,
  AgentModel,
  AgentRuntimeCapabilities,
  AgentRuntimeDescriptor,
  AgentRuntimeId
} from '../../../shared/agent';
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

export interface AcpRuntimeProfile {
  descriptor: AgentRuntimeDescriptor;
  /** Debug-only executable override owned by this provider profile. */
  executableEnvironmentKey: string;
  executableCandidates: readonly string[];
  argv: readonly string[];
  versionArgv: readonly string[];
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
  defaultModelProvider: string;
  defaultModel: string;
  /** Versioned, exact environment contract inherited by this provider child. */
  environmentPolicy: ProviderEnvironmentPolicy;
  /**
   * Optional provider-owned model contract layered on top of stable ACP v1.
   * This is deliberately profile-gated because the stable v1.19 schema does
   * not define a session `models` field or `session/set_model`.
   */
  sessionModelExtension?: AcpSessionModelExtensionContract;
  /**
   * Stable ACP exposes model choices only after session creation. Profiles
   * with no pre-session catalog can discover those choices through one
   * temporary session that is closed before the catalog is published.
   */
  discoverModelsFromSession?: true;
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
  /** The provider may offer an exact option whose remembered scope it owns. */
  allowRememberedPermissions?: true;
  /** Image formats Task Monki can send when the ACP agent advertises image input. */
  imageMediaTypes?: readonly [string, ...string[]];
  /** Provider-local transport evidence for an ACP agent with a proven false image flag. */
  imageInputCompatibility?: AcpImageInputCompatibility;
  /** Optional Design-only default owned by this provider profile. */
  designDefaultReasoningEffort?: string;
  /** The qualified Design path needs ACP additional-directories access to the app-owned skill root. */
  designSkillAdditionalDirectoryRequired?: true;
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
 * `DEVICE_CODE_COMMAND`, the CLI's own sign-in command, which prints an address and a code to enter
 * there and exits 0 once signed in.
 */
export type AcpPlanSignIn =
  | { kind: 'ACP_TERMINAL_AUTH'; methodId: string }
  | { kind: 'DEVICE_CODE_COMMAND'; argv: readonly string[] };

export interface AcpImageInputCompatibility {
  /** Formats proven to work through this provider despite its false capability flag. */
  mediaTypes: readonly [string, ...string[]];
}

export interface AcpImageInputSupport {
  advertised?: boolean;
  enabled: boolean;
  mediaTypes?: readonly [string, ...string[]];
  compatibility?: AcpImageInputCompatibility;
  capabilityDrift: boolean;
  unavailableReason?: string;
}

export type AcpApprovalPolicy = 'on-request' | 'auto-accept-edits' | 'never';

export interface AcpSessionModelExtensionContract {
  contractId: string;
  /** Provider-owned catalog advertised during ACP initialize, before a session exists. */
  initializeResponseMetaField?: 'modelState';
  setupResponseField: 'models';
  setModelMethod: 'session/set_model';
  /** Provider metadata field accepted by session/set_model for exact effort selection. */
  setModelReasoningEffortMetaField?: 'reasoningEffort';
  modelUpdateNotification: '_x.ai/models/update';
}

/**
 * Captured Grok Build ACP vendor contract. Its wire shape is versioned here so
 * a future incompatible provider change requires an explicit adapter update.
 */
export const GROK_SESSION_MODEL_EXTENSION = {
  contractId: 'grok-build-acp/session-models@v1',
  initializeResponseMetaField: 'modelState',
  setupResponseField: 'models',
  setModelMethod: 'session/set_model',
  setModelReasoningEffortMetaField: 'reasoningEffort',
  modelUpdateNotification: '_x.ai/models/update'
} as const satisfies AcpSessionModelExtensionContract;

const OWN_LOGIN_ONLY: AgentRuntimeDescriptor['ways'] = [{ kind: 'system', way: 'OWN_LOGIN' }];

const descriptor = (
  id: AgentRuntimeId,
  displayName: string,
  declared: Pick<AgentRuntimeDescriptor, 'billing' | 'ways'> = { ways: OWN_LOGIN_ONLY }
): AgentRuntimeDescriptor => ({
  id,
  displayName,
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
 * signs in by device code (`grok login --device-auth`); `grok models` names the account on its
 * first line. A key's check is xAI's model list.
 */
export const GROK_CONNECTION_LAUNCH: AcpConnectionLaunchContract = {
  folderVariables: ['GROK_HOME', 'HOME'],
  keyVariable: 'XAI_API_KEY',
  planSignIn: { kind: 'DEVICE_CODE_COMMAND', argv: ['--no-auto-update', 'login', '--device-auth'] },
  commands: { account: ['--no-auto-update', 'models'], signOut: ['--no-auto-update', 'logout'] },
  account: grokAccountOfModels,
  keyCheck: { modelList: 'https://api.x.ai/v1/models' }
};

export const GROK_ACP_PROFILE: AcpRuntimeProfile = {
  descriptor: descriptor('grok-acp', 'Grok', {
    billing: { provider: 'xAI', plan: 'SuperGrok' },
    ways: [
      { kind: 'grok-plan', way: 'PLAN', signIn: ['DEVICE_CODE'] },
      { kind: 'xai-key', way: 'KEY' },
      { kind: 'system', way: 'OWN_LOGIN' }
    ]
  }),
  executableEnvironmentKey: 'TASK_MONKI_GROK_ACP_BIN',
  executableCandidates: ['grok'],
  argv: ['--no-auto-update', '--permission-mode', 'default', 'agent', 'stdio'],
  versionArgv: ['--version'],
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
  imageInputCompatibility: {
    mediaTypes: ['image/png', 'image/jpeg']
  },
  designDefaultReasoningEffort: 'low',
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
  sessionModelExtension: GROK_SESSION_MODEL_EXTENSION,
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
 * the agent's commands, hooks and MCP servers run without it (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`,
 * Claude Code 2.1.328). A plan signs in by the terminal sign-in `claude-agent-acp` names; its CLI
 * runs through the agent's `--cli`.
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

export const CLAUDE_AGENT_ACP_PROFILE: AcpRuntimeProfile = {
  descriptor: descriptor('claude-agent-acp', 'Claude', {
    billing: { provider: 'Anthropic', plan: 'Claude' },
    ways: [
      { kind: 'claude-plan', way: 'PLAN', signIn: ['BROWSER'] },
      { kind: 'anthropic-key', way: 'KEY' },
      { kind: 'system', way: 'OWN_LOGIN' }
    ]
  }),
  executableEnvironmentKey: 'TASK_MONKI_CLAUDE_AGENT_ACP_BIN',
  executableCandidates: ['claude-agent-acp'],
  argv: [],
  versionArgv: ['--version'],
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
  defaultModelProvider: 'anthropic',
  defaultModel: 'default',
  approvalPolicies: ['on-request', 'never'],
  readOnlyTurnPolicy: {
    kind: 'SESSION_MODE',
    modeId: 'plan',
    policyId: 'claude-agent-acp/plan-preview-generation@v1',
    detail:
      'Claude Agent ACP plan mode limits normal edits. Task Monki also tells the agent not to modify files, denies reported permission requests, and compares repository state after the turn.'
  },
  imageMediaTypes: ACP_IMAGE_MEDIA_TYPES,
  discoverModelsFromSession: true,
  designSkillAdditionalDirectoryRequired: true,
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

export const ACP_RUNTIME_PROFILES = [
  GROK_ACP_PROFILE,
  CLAUDE_AGENT_ACP_PROFILE
] as const;

export function acpCapabilities(
  profile: AcpRuntimeProfile,
  negotiated?: {
    prompt?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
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
          label: 'Ask for approval',
          detail:
            'Task Monki asks before provider-reported operations. The ACP agent process is not sandboxed, so unreported activity cannot be confined.',
          sandbox: 'DANGER_FULL_ACCESS' as const,
          approvalPolicy,
          approvalsReviewer: 'user' as const,
          repositoryMutation: 'ASK' as const,
          networkAccess: 'REQUIRED' as const
        };
      case 'auto-accept-edits':
        return {
          id: 'auto-accept-edits',
          label: 'Auto-accept edits',
          detail:
            'Verified file changes inside the task worktree are accepted once. Commands and other provider-reported operations still require approval; the provider process is not sandboxed.',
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
          detail:
            'Exact one-time provider permission requests are accepted automatically. Remembered choices always require explicit confirmation. The ACP agent process has unconfined filesystem and network access.',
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
  const executionPresets = [
    ...normalExecutionPresets,
    ...(readOnlyPolicy?.kind === 'SESSION_MODE'
      ? [
          {
            id: 'native-read-only',
            label: 'Read-only',
            detail: `${readOnlyPolicy.detail} The provider process still has normal user permissions and is not operating-system sandboxed.`,
            sandbox: 'DANGER_FULL_ACCESS' as const,
            approvalPolicy: 'NEVER',
            approvalsReviewer: 'user' as const,
            repositoryMutation: 'DENY' as const,
            networkAccess: 'REQUIRED' as const
          }
        ]
      : [])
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
      ...(profile.discoverModelsFromSession
        ? { activation: 'EXPLICIT' as const }
        : {}),
      detail: profile.sessionModelExtension
        ? `${profile.descriptor.displayName} session models use the explicit ${profile.sessionModelExtension.contractId} provider extension; stable ACP model-category config selectors remain a separate path.`
        : profile.discoverModelsFromSession
          ? 'Models are loaded on demand from the stable ACP model selector in a temporary provider session. The session is closed before the catalog is published.'
          : 'ACP has no global model-list method; model-category config selectors are preserved after session setup.'
    },
    activeTurnSteering: {
      maturity: 'unsupported',
      detail: 'ACP stable v1 cannot inject another prompt into an active prompt turn.'
    },
    turnInterruption: { maturity: 'stable', detail: 'session/cancel is a stable ACP notification.' },
    attachmentDelivery: acpAttachmentCapability(profile, negotiated?.prompt),
    extensions: {
      'task-monki.design-instructions': {
        maturity: 'unsupported',
        detail: 'ACP currently receives Design guidance only as user prompt text.'
      },
      'task-monki.design-skill-access': {
        maturity: 'unsupported',
        detail: 'ACP cannot attest a restricted app-owned read root for Design skills.'
      },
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

function acpAttachmentCapability(
  profile: AcpRuntimeProfile,
  prompt: { image?: boolean; embeddedContext?: boolean } | undefined
): AgentRuntimeCapabilities['attachmentDelivery'] {
  if (prompt && prompt.embeddedContext !== true) {
    return {
      maturity: 'unsupported',
      detail: `${profile.descriptor.displayName} did not negotiate ACP embedded context for text attachments.`
    };
  }
  return {
    maturity: prompt ? 'stable' : 'inferred',
    detail: 'Verified text files use native ACP embedded resources after capability negotiation.'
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
  const compatibility = input.profile.imageInputCompatibility;
  const capabilityDrift = Boolean(compatibility && advertised === false);
  if (advertised === true && input.profile.imageMediaTypes) {
    return {
      advertised,
      enabled: true,
      mediaTypes: input.profile.imageMediaTypes,
      capabilityDrift: false
    };
  }
  if (capabilityDrift && compatibility) {
    return {
      advertised,
      enabled: true,
      mediaTypes: compatibility.mediaTypes,
      compatibility,
      capabilityDrift: true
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
    compatibility,
    capabilityDrift: false,
    unavailableReason
  };
}

export function acpDesignSupport(input: {
  profile: AcpRuntimeProfile;
  promptCapabilities?: { image?: boolean };
  runtimeVersion?: string;
  modelId: string;
}): AgentDesignCapability {
  const imageSupport = acpImageInputSupport(input);
  return imageSupport.enabled
    ? {
        maturity: 'stable',
        detail: `${input.profile.descriptor.displayName} and this model support the native image input required by Design Mode.`,
        ...(input.profile.designDefaultReasoningEffort
          ? { defaultReasoningEffort: input.profile.designDefaultReasoningEffort }
          : {})
      }
    : {
        maturity: 'unsupported',
        detail: imageSupport.unavailableReason ??
          `${input.profile.descriptor.displayName} does not support the image input required by Design Mode.`
      };
}

export function defaultAcpModel(
  profile: AcpRuntimeProfile,
  inputModalities: string[] = ['text']
): AgentModel {
  return {
    id: `${profile.descriptor.id}:${profile.defaultModelProvider}/${profile.defaultModel}`,
    runtimeId: profile.descriptor.id,
    modelProvider: profile.defaultModelProvider,
    model: profile.defaultModel,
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
