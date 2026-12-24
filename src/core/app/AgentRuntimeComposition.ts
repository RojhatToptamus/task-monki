import type { AppEventBus } from '../runner/AppEventBus';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import type { AgentConnectionResolver, AgentRuntimeAdapter } from '../agent/AgentRuntimeAdapter';
import type {
  AgentRuntimeStore,
  TaskAgentRuntimeAccess
} from '../agent/AgentRuntimeStore';
import { AcpRuntimeAdapter } from '../agent/acp/AcpRuntimeAdapter';
import { ACP_RUNTIME_PROFILES } from '../agent/acp/AcpRuntimeProfiles';
import { CodexAppServerAdapter, type CodexAppServerAdapterOptions } from '../agent/codex/CodexAppServerAdapter';
import { OpenCodeAdapter } from '../agent/opencode/OpenCodeAdapter';
import { TASK_MONKI_CODEX_BIN_ENV } from '../agent/codex/CodexRuntimeResolver';
import type { ClientToolBridge } from '../agent/clientTools/ClientToolBridge';

export interface BuiltInAgentRuntimeOptions {
  cwd: string;
  codexExecutable?: string;
  openCodeExecutable?: string;
  acpExecutablePaths?: Partial<Record<string, string>>;
  browserDevBoundary: boolean;
  designSkillRoot?: string;
  clientToolBridge: ClientToolBridge;
  /**
   * Finds a connection's launch for a runtime's processes: one process per connection, its
   * home or key from the host's connections.
   */
  connectionResolver?: (runtimeId: string) => AgentConnectionResolver;
  /** The runtimes the app ships, each runtime family's choice after a named path and its variable. */
  bundledRuntimes?: BundledAgentRuntimes;
  /**
   * Folders of Task Monki's own install: its `node_modules` and its packaged resources. The
   * system connection's discovery skips any Codex inside them, so it never takes the app's own
   * Codex for the person's.
   */
  ownInstallRoots?: readonly string[];
}

/**
 * What the app ships of each provider runtime: Codex's executable, and each ACP runtime's
 * loader and adapter entry by its runtime id, which run on `node`, the app's own Electron as Node.
 */
export interface BundledAgentRuntimes {
  codex?: string;
  acp?: Readonly<Record<string, { loader: string; adapterEntry: string; node: string }>>;
}

export function createBuiltInAgentRuntimes(
  store: SqliteTaskStore,
  taskRuntime: TaskAgentRuntimeAccess,
  runtimeStore: AgentRuntimeStore,
  events: AppEventBus,
  options: BuiltInAgentRuntimeOptions
): AgentRuntimeAdapter[] {
  const codex = new CodexAppServerAdapter(store, taskRuntime, runtimeStore, events, codexAdapterOptions(options));
  const openCode = new OpenCodeAdapter(taskRuntime, runtimeStore, events, {
    cwd: options.cwd,
    executable: options.openCodeExecutable ?? process.env.TASK_MONKI_OPENCODE_BIN,
    designSkillRoot: options.designSkillRoot,
    clientToolBridge: options.clientToolBridge
  });
  const acp = ACP_RUNTIME_PROFILES.map((profile) => {
    // A runtime that declares plans or keys runs their connections; one the app ships runs bundled.
    const connects = profile.descriptor.ways.some((way) => way.way !== 'OWN_LOGIN');
    const bundled = options.bundledRuntimes?.acp?.[profile.descriptor.id];
    const connections = {
      ...(connects && options.connectionResolver ? { connectionResolver: options.connectionResolver(profile.descriptor.id) } : {}),
      ...(bundled ? { bundled: { ...bundled } } : {})
    };
    return new AcpRuntimeAdapter(taskRuntime, runtimeStore, events, profile, {
      cwd: options.cwd,
      executable:
        options.acpExecutablePaths?.[profile.descriptor.id] ??
        process.env[profile.executableEnvironmentKey],
      designSkillRoot: options.designSkillRoot,
      clientToolBridge: options.clientToolBridge,
      ...connections
    });
  });
  return [codex, openCode, ...acp];
}

/** The Codex adapter's options: its connections, its bundled Codex and the app's own install. */
export function codexAdapterOptions(options: BuiltInAgentRuntimeOptions): CodexAppServerAdapterOptions {
  return {
    cwd: options.cwd,
    executable: options.codexExecutable,
    failClosedMcpDiscovery: options.browserDevBoundary,
    enforceBrowserDevBoundary: options.browserDevBoundary,
    designSkillRoot: options.designSkillRoot,
    ...(options.connectionResolver ? { connectionResolver: options.connectionResolver('codex') } : {}),
    ...(options.bundledRuntimes?.codex ? { bundledExecutable: options.bundledRuntimes.codex } : {}),
    ...(options.ownInstallRoots?.length ? { ownInstallRoots: [...options.ownInstallRoots] } : {})
  };
}

export function findCodexRuntimeAdapter(
  adapters: readonly AgentRuntimeAdapter[]
): CodexAppServerAdapter | undefined {
  return adapters.find(
    (adapter): adapter is CodexAppServerAdapter =>
      adapter instanceof CodexAppServerAdapter
  );
}

/** Each runtime's executable named at startup, which wins over the one named in settings. */
export function builtInRuntimeExecutableOverrides(
  codexPath?: string,
  openCodePath?: string,
  acpExecutablePaths?: Partial<Record<string, string>>
): Readonly<Record<string, string | undefined>> {
  return {
    codex: codexPath ?? process.env[TASK_MONKI_CODEX_BIN_ENV],
    opencode: openCodePath ?? process.env.TASK_MONKI_OPENCODE_BIN,
    ...Object.fromEntries(
      ACP_RUNTIME_PROFILES.map((profile) => [
        profile.descriptor.id,
        acpExecutablePaths?.[profile.descriptor.id] ??
          process.env[profile.executableEnvironmentKey]
      ])
    )
  };
}
