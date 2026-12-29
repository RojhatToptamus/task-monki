import path from 'node:path';
import type { AppEventBus } from '../runner/AppEventBus';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';
import type { AgentConnectionResolver, AgentRuntimeAdapter } from '../agent/AgentRuntimeAdapter';
import type {
  AgentRuntimeStore,
  TaskAgentRuntimeAccess
} from '../agent/AgentRuntimeStore';
import { AcpRuntimeAdapter } from '../agent/acp/AcpRuntimeAdapter';
import type { BundledAcpRuntime } from '../agent/acp/AcpConnectionLaunch';
import { ACP_RUNTIME_PROFILES, CLAUDE_AGENT_ACP_PROFILE } from '../agent/acp/AcpRuntimeProfiles';
import type { ProgramDownloads } from '../programs/ProgramDownloads';
import { CodexAppServerAdapter, type CodexAppServerAdapterOptions } from '../agent/codex/CodexAppServerAdapter';
import { TASK_MONKI_CODEX_BIN_ENV } from '../agent/codex/CodexRuntimeResolver';
import type { ClientToolBridge } from '../agent/clientTools/ClientToolBridge';

export interface BuiltInAgentRuntimeOptions {
  cwd: string;
  codexExecutable?: string;
  acpExecutablePaths?: Partial<Record<string, string>>;
  browserDevBoundary: boolean;
  designSkillRoot?: string;
  clientToolBridge: ClientToolBridge;
  /** Whether the agents of a task's own chat get the tools between chats. */
  chatTools?(): boolean;
  /** Where an agent has a home for the bots, without anything of the person. */
  botHomes?: string;
  /**
   * Finds a connection's launch for a runtime's processes: one process per connection, its
   * home or key from the host's connections.
   */
  connectionResolver?: (runtimeId: string) => AgentConnectionResolver;
  /** The agents' programs that the app downloads. */
  downloads?: Pick<ProgramDownloads, 'entry'>;
  /** The Claude adapter that ships with the app. */
  claudeAdapter?: BundledClaudeAdapter;
}

/** The Claude adapter that ships with the app: its loader and its entry, which run on `node`, the app's own Electron as Node. */
export type BundledClaudeAdapter = Pick<BundledAcpRuntime, 'node' | 'loader' | 'adapterEntry'>;

export function createBuiltInAgentRuntimes(
  store: SqliteTaskStore,
  taskRuntime: TaskAgentRuntimeAccess,
  runtimeStore: AgentRuntimeStore,
  events: AppEventBus,
  options: BuiltInAgentRuntimeOptions
): AgentRuntimeAdapter[] {
  const { claudeAdapter, downloads } = options;
  const codex = new CodexAppServerAdapter(store, taskRuntime, runtimeStore, events, codexAdapterOptions(options));
  const acp = ACP_RUNTIME_PROFILES.map((profile) => {
    // A runtime that declares plans or keys runs their connections; Claude's adapter ships with the app.
    const connects = profile.descriptor.ways.some((way) => way.way !== 'OWN_LOGIN');
    const { program } = profile;
    const connections = {
      ...(connects && options.connectionResolver ? { connectionResolver: options.connectionResolver(profile.descriptor.id) } : {}),
      ...(profile === CLAUDE_AGENT_ACP_PROFILE && claudeAdapter && downloads
        ? { bundled: { ...claudeAdapter, sdk: () => downloads.entry('claude-agent-sdk'), claudeCode: () => downloads.entry('claude-code') } }
        : {}),
      ...(program && downloads ? { downloadedExecutable: () => downloads.entry(program) } : {})
    };
    return new AcpRuntimeAdapter(taskRuntime, runtimeStore, events, profile, {
      cwd: options.cwd,
      executable:
        options.acpExecutablePaths?.[profile.descriptor.id] ??
        process.env[profile.executableEnvironmentKey],
      designSkillRoot: options.designSkillRoot,
      clientToolBridge: options.clientToolBridge,
      ...(options.chatTools ? { chatTools: options.chatTools } : {}),
      taskFilesFolder: (taskId) => store.taskFilesFolder(taskId),
      attachmentName: (id) => store.attachmentName(id),
      ...connections
    });
  });
  return [codex, ...acp];
}

/** The Codex adapter's options: its connections and the downloaded Codex. */
export function codexAdapterOptions(options: BuiltInAgentRuntimeOptions): CodexAppServerAdapterOptions {
  const { downloads } = options;
  return {
    cwd: options.cwd,
    executable: options.codexExecutable,
    failClosedMcpDiscovery: options.browserDevBoundary,
    enforceBrowserDevBoundary: options.browserDevBoundary,
    designSkillRoot: options.designSkillRoot,
    ...(options.chatTools ? { chatTools: options.chatTools } : {}),
    ...(options.botHomes ? { botHomes: path.join(options.botHomes, 'codex') } : {}),
    ...(options.connectionResolver ? { connectionResolver: options.connectionResolver('codex') } : {}),
    ...(downloads ? { downloadedExecutable: () => downloads.entry('codex') } : {})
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
  acpExecutablePaths?: Partial<Record<string, string>>
): Readonly<Record<string, string | undefined>> {
  return {
    codex: codexPath ?? process.env[TASK_MONKI_CODEX_BIN_ENV],
    ...Object.fromEntries(
      ACP_RUNTIME_PROFILES.map((profile) => [
        profile.descriptor.id,
        acpExecutablePaths?.[profile.descriptor.id] ??
          process.env[profile.executableEnvironmentKey]
      ])
    )
  };
}
