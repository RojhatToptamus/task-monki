import fs from 'node:fs/promises';
import path from 'node:path';
import type { ConnectionKind } from '../../../shared/connections';
import type { AgentConnectionLaunch } from '../AgentRuntimeAdapter';
import programs from '../../programs/programs.json';
import type { AcpRuntimeProfile } from './AcpRuntimeProfiles';
import { AgentNotDownloadedError } from '../agentVersion';
import type { ResolvedAcpRuntime } from './AcpRuntimeResolver';
import type { AcpLaunchPreparation } from './AcpStdioSupervisor';

/**
 * The loader the app's own binary runs as Node to start a bundled `claude-agent-acp`: it
 * removes `ELECTRON_RUN_AS_NODE` and its own path from the process before it loads the adapter.
 */
export const CLAUDE_AGENT_ACP_LOADER_NAME = 'claude-agent-acp-loader.mjs';

/** Where the loader is: beside the app's other launcher scripts when packaged, in `src` from a checkout. */
export function resolveClaudeAgentAcpLoaderPath(input: {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
}): string {
  return input.isPackaged
    ? path.join(input.resourcesPath, CLAUDE_AGENT_ACP_LOADER_NAME)
    : path.join(input.appPath, 'src/core/agent/acp', CLAUDE_AGENT_ACP_LOADER_NAME);
}

/** The bundled adapter's file name, as `scripts/build-claude-adapter.mjs` writes it. */
export const CLAUDE_AGENT_ACP_NAME = 'claude-agent-acp.mjs';

/** Where the bundled adapter is: beside its loader when packaged, in the build's output from a checkout. */
export function resolveClaudeAgentAcpPath(input: { isPackaged: boolean; resourcesPath: string; appPath: string }): string {
  return input.isPackaged
    ? path.join(input.resourcesPath, CLAUDE_AGENT_ACP_NAME)
    : path.join(input.appPath, 'dist-electron', CLAUDE_AGENT_ACP_NAME);
}

/**
 * The adapter that ships with the app, in one file: the app's binary, run as Node, the loader and
 * the adapter's entry. The Agent SDK it loads and Claude Code are downloads: each is undefined until
 * Task Monki has it.
 */
export interface BundledAcpRuntime {
  node: string;
  loader: string;
  adapterEntry: string;
  sdk(): string | undefined;
  claudeCode(): string | undefined;
}

/**
 * The bundled adapter as a resolved launch. It ships with the app and its SDK was checked as it was
 * downloaded, so it is not probed. Probing it would run Claude Code for its help text at every first use.
 */
export async function resolveBundledAcpRuntime(
  profile: AcpRuntimeProfile,
  bundled: BundledAcpRuntime
): Promise<ResolvedAcpRuntime> {
  const sdk = bundled.sdk();
  if (!sdk) throw new AgentNotDownloadedError(profile.descriptor);
  const launchPrefixArgv = [bundled.loader, bundled.adapterEntry, sdk];
  const detail = `Bundled with Task Monki; runs on the app's own binary as Node through ${CLAUDE_AGENT_ACP_LOADER_NAME}. ACP wire compatibility will be negotiated during initialize.`;
  return {
    executable: bundled.node,
    bundled: true,
    launchPrefixArgv,
    launchEnvironment: { ...profile.environment, ELECTRON_RUN_AS_NODE: '1' },
    diagnostics: {
      selectedExecutable: bundled.node,
      selectedSource: 'bundled',
      selectedLaunchArgv: [...launchPrefixArgv, ...profile.argv],
      requiredCapabilities: ['ACP protocolVersion=1', 'session/new', 'session/prompt', 'session/cancel', 'session/update'],
      probes: [{
        executable: bundled.node,
        source: 'bundled',
        explicit: false,
        compatible: true,
        launchArgv: [...launchPrefixArgv, ...profile.argv],
        launchForm: [bundled.node, ...launchPrefixArgv, ...profile.argv].join(' '),
        detail
      }]
    }
  };
}

/** Server records name the loader, the entry and the SDK before the profile's arguments; this drops them. */
export function profileArgvOfLaunch(argv: readonly string[]): readonly string[] {
  return path.basename(argv[0] ?? '') === CLAUDE_AGENT_ACP_LOADER_NAME ? argv.slice(3) : argv;
}

/**
 * The oldest Claude Code of the person's own that runs: the newest one in its maker's `stable`
 * channel, which an install that updates itself reaches whichever channel it follows.
 */
export const OLDEST_CLAUDE_CODE_VERSION = programs['claude-code'].oldest;

/**
 * The person's own Claude Code, which the bundled adapter runs where it is new enough: the
 * first `claude` on the host's PATH that is an executable file. It is found, never run, here.
 * On Windows its installer puts `claude.exe` there and npm puts `claude.cmd`, which the adapter
 * resolves to the package's own `claude.exe`.
 */
export async function findPersonalClaudeCode(environment: NodeJS.ProcessEnv): Promise<string | undefined> {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const directories = (environment.PATH ?? '').split(path.delimiter).filter((directory) => path.isAbsolute(directory));
  for (const candidate of directories.flatMap((directory) => names.map((name) => path.join(directory, name)))) {
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not there, or not executable: the next one.
    }
  }
  return undefined;
}

/** Claude Code's switches to another provider, each pinned off for a connection's sessions. */
export const CLAUDE_PROVIDER_SWITCHES = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'
] as const;

/** Anthropic's own endpoint, which a connection's sessions are pinned to. */
export const ANTHROPIC_API_ENDPOINT = 'https://api.anthropic.com';

/**
 * Claude Code's subprocess scrub: with it
 * set, the agent's commands, hooks and MCP servers run without `ANTHROPIC_API_KEY` and the
 * CLI's other credentials. A key connection sets it.
 */
const CLAUDE_SUBPROCESS_ENV_SCRUB = 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB';

/** How a profile's connection of `kind` pays: its declared way, if it declares the kind. */
export function connectionWayOf(profile: AcpRuntimeProfile, kind: ConnectionKind | undefined): 'PLAN' | 'KEY' | 'OWN_LOGIN' | undefined {
  return profile.descriptor.ways.find((candidate) => candidate.kind === kind)?.way;
}

/**
 * What a plan or key connection's process is launched with, as its profile's contract says: its own folder by
 * the contract's folder variables, with the contract's own values; for a key, exactly that key, read for this
 * launch, by the contract's key variable. Nothing of the host's credentials, endpoints or provider switches
 * passes (the contract's environment policy). A key connection has a folder too: the CLI keeps its sessions
 * and settings there.
 */
export async function acpConnectionLaunch(
  profile: AcpRuntimeProfile,
  launch: AgentConnectionLaunch
): Promise<AcpLaunchPreparation & { kind: ConnectionKind }> {
  const connections = profile.connections;
  if (!connections) throw new Error(`${profile.descriptor.displayName} runs no connections but its own login.`);
  const kind = launch.kind;
  const way = connectionWayOf(profile, kind);
  if (way !== 'PLAN' && way !== 'KEY') throw new Error(`${profile.descriptor.displayName} cannot run a ${kind} connection.`);
  const home = launch.home;
  if (!home || !path.isAbsolute(home)) {
    throw new Error(`A ${profile.descriptor.displayName} connection needs a folder of its own.`);
  }
  const contract = connections.launch;
  const environment = Object.fromEntries(contract.folderVariables.map((name) => [name, home]));
  if (way === 'PLAN') return { kind, environmentPolicy: connections.environmentPolicy, launchEnvironment: environment };
  if (!launch.readKey) throw new Error(`A ${profile.descriptor.displayName} key connection has no key to read.`);
  const key = await launch.readKey();
  if (typeof key !== 'string' || key.length === 0 || /[\0\r\n]/u.test(key)) {
    // The value itself is never said.
    throw new Error(`The ${profile.descriptor.displayName} key of this connection is not usable.`);
  }
  return {
    kind,
    environmentPolicy: connections.environmentPolicy,
    launchEnvironment: { ...environment, [contract.keyVariable]: key, ...contract.keyEnvironment },
    sensitiveValues: [key]
  };
}

/** How long a key's model-list check waits for its provider. */
const KEY_CHECK_TIMEOUT_MS = 20_000;

/**
 * Checks a key by its provider's model list, as its contract's `keyCheck` names it: `GET`
 * with the key as `Authorization: Bearer`. A 401 or 403 refuses it; a list accepts it; anything
 * else leaves its first turn to prove it. The key is never said.
 */
export async function checkKeyByModelList(url: string, key: string, timeoutMs = KEY_CHECK_TIMEOUT_MS): Promise<'ACCEPTED' | 'REFUSED' | 'UNAVAILABLE'> {
  if (!key) return 'REFUSED';
  try {
    const response = await fetch(url, { headers: { authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return 'REFUSED';
    return response.ok ? 'ACCEPTED' : 'UNAVAILABLE';
  } catch {
    return 'UNAVAILABLE';
  }
}

/**
 * What a Claude plan or key connection's sessions pin where a repository's `.claude/settings.json`
 * cannot override it: Claude Code's flag tier and policy tier, passed in
 * `_meta.claudeCode.options`. The endpoint stays Anthropic's, every other provider stays off, no
 * API key helper runs, the login method is the connection's, and a plan's sessions take no key or
 * token a repository names; a key's keep the subprocess scrub on. The system connection is not
 * pinned: it is the person's own setup.
 */
export function claudeConnectionPinnedSettings(kind: ConnectionKind): Record<string, unknown> {
  return {
    apiKeyHelper: '',
    forceLoginMethod: kind === 'claude-plan' ? 'claudeai' : 'console',
    env: {
      ANTHROPIC_BASE_URL: ANTHROPIC_API_ENDPOINT,
      ...Object.fromEntries(CLAUDE_PROVIDER_SWITCHES.map((name) => [name, '0'])),
      // Claude Code reads each of these by its truth: empty is absent.
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_CUSTOM_HEADERS: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      ...(kind === 'claude-plan' ? { ANTHROPIC_API_KEY: '' } : { [CLAUDE_SUBPROCESS_ENV_SCRUB]: '1' })
    }
  };
}

/** A connection's pins as a session `_meta`, in both tiers a repository cannot reach. */
export function claudeConnectionSessionMeta(kind: ConnectionKind): Record<string, unknown> {
  const settings = claudeConnectionPinnedSettings(kind);
  return { claudeCode: { options: { settings, managedSettings: settings } } };
}
