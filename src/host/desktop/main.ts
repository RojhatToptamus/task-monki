import path from 'node:path';
import { CLAUDE_AGENT_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { resolveClientToolMcpServerPath } from '../../core/agent/clientTools/ClientToolBridge';
import { resolveDesignBrowserRuntimePaths, resolveDesignBrowserSocketRoot } from '../../core/design/AgentBrowserRuntimePath';
import { resolveDesignSkillPackRoot } from '../../core/design/DesignSkillPack';
import { createNodeOpenTargetHost } from '../../core/open/OpenTargetService';
import { resolveOwnedProcessLauncherPath } from '../../core/process/ownedProcess';
import { DatabaseIntegrityError, DatabaseVersionError, SqlitePersistenceError } from '../../core/storage/sqlite/SqliteErrors';
import { StoreOwnedElsewhereError } from '../../core/storage/StoreOwnershipLease';
import { taskWorktreeRoot } from '../../core/worktree/WorktreeService';
import type { ConnectionKeyErrorCode, ConnectionKeyRequest, DesktopHostConfiguration, HostFailureReason, HostToMainMessage, MainToHostMessage, NativeCall } from '../../shared/host/desktopHost';
import { KeychainUnavailableError, type ConnectionKeyAccess } from '../../core/connections/ConnectionService';
import { createHost, type Host, type HostConfig } from '../composeHost';
import { bundledProviderExecutables } from './bundledRuntimes';
import { DesktopGitHostLender, desktopGitHostAccess } from './desktopGitHostLender';
import { configureGitHubApi } from '../../core/github/GitHubApi';
import { configureGitLabApi } from '../../core/gitlab/GitLabApi';
import { serveMessagePort, type HostPort } from '../transports/messagePort';
import { PREVIEW_HOST_MODULE } from '../../core/preview/PreviewHost';

/**
 * This computer's host: Task Monki's core in Electron's utility process, which main starts at
 * launch. Main configures it with its shell port, which is served before the service starts; then
 * each renderer gets a port of its own.
 */
interface ParentPort {
  on(event: 'message', listener: (event: { data: MainToHostMessage; ports: HostPort[] }) => void): void;
  postMessage(message: HostToMainMessage): void;
}

const parentPort = (process as NodeJS.Process & { parentPort: ParentPort }).parentPort;
/** Main's binary runs every owned child as Node. */
const RUN_AS_NODE = { ELECTRON_RUN_AS_NODE: '1' };
const PARENT_WATCH_MS = 1_000;
const EXIT_CODES: Record<HostFailureReason, number> = { PROFILE_LOCKED: 64, PROFILE_OTHER_VERSION: 65, PROFILE_CORRUPT: 66, STARTUP: 67 };

let host: Host | undefined;
let stopping: Promise<void> | undefined;
let nextNativeCall = 0;
const nativeCalls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let nextKeyRequest = 0;
const keyRequests = new Map<number, { resolve(value: { key?: string; lastFour?: string }): void; reject(error: Error): void }>();

/** A connection's key from main's keychain, by a typed message of its own: never a native call. */
function connectionKey(connectionId: string, request: ConnectionKeyRequest): Promise<{ key?: string; lastFour?: string }> {
  const id = ++nextKeyRequest;
  return new Promise((resolve, reject) => {
    keyRequests.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'connection-key', id, connectionId, request });
  });
}

/** Main's refusal in fixed words: main sends only its code, never a key or any part of one. */
function connectionKeyError(code: ConnectionKeyErrorCode): Error {
  if (code === 'KEYCHAIN_UNAVAILABLE') return new KeychainUnavailableError();
  const error = new Error(code === 'NO_KEY' ? 'No key is kept for this connection.' : code === 'INVALID' ? 'That is not a connection\'s key.' : 'The kept key could not be read. Add it again.');
  error.name = 'ConnectionKeyError';
  return error;
}

/** This computer's connections' keys, as the host borrows them from main. */
const CONNECTION_KEYS: ConnectionKeyAccess = {
  read: async (connectionId) => {
    const { key } = await connectionKey(connectionId, 'READ');
    if (!key) throw connectionKeyError('NO_KEY');
    return key;
  },
  lastFour: async (connectionId) => (await connectionKey(connectionId, 'LAST_FOUR')).lastFour,
  delete: async (connectionId) => {
    await connectionKey(connectionId, 'DELETE');
  }
};

let nextLoanRequest = 0;
const loanRequests = new Map<number, (answer: Extract<MainToHostMessage, { type: 'git-host-loan' }>) => void>();

/** This computer's Git host links, which main holds: a loan for one operation, by a typed message of its own. */
const GIT_HOST_LENDER = new DesktopGitHostLender({
  lend: (request) => new Promise((resolve) => {
    const id = ++nextLoanRequest;
    loanRequests.set(id, ({ type: _type, id: _id, ...answer }) => resolve(answer));
    parentPort.postMessage({ type: 'git-host-lend', id, ...request });
  }),
  refused: (provider) => parentPort.postMessage({ type: 'git-host-refused', provider })
});

/** What only main can do: the operating system's shell. */
function native<T = void>(call: NativeCall): Promise<T> {
  const id = ++nextNativeCall;
  return new Promise<T>((resolve, reject) => {
    nativeCalls.set(id, { resolve: resolve as (value: unknown) => void, reject });
    parentPort.postMessage({ type: 'native-call', id, ...call });
  });
}

/** This computer's host as the desktop composes it, from what main configures. */
export function desktopHostConfig(configuration: DesktopHostConfiguration): HostConfig {
  const app = { isPackaged: configuration.isPackaged, resourcesPath: configuration.resourcesPath, appPath: configuration.appPath };
  const executable = configuration.mainExecutable;
  const { userDataDir } = configuration;
  configureGitHubApi(configuration.gitHostApiUrls.GITHUB);
  configureGitLabApi(configuration.gitHostApiUrls.GITLAB);
  return {
    profileRoot: userDataDir,
    appVersion: configuration.appVersion,
    defaultRepositoryPath: configuration.defaultRepositoryPath,
    gitHostAccess: (service) => desktopGitHostAccess(service, GIT_HOST_LENDER),
    executables: {
      launcher: { executable, module: resolveOwnedProcessLauncherPath(app), environment: RUN_AS_NODE },
      previewHost: {
        executable,
        module: PREVIEW_HOST_MODULE,
        supervisor: path.join(path.dirname(require.resolve('previewhost')), 'supervisor.js').replace(/\.asar([/\\])/u, '.asar.unpacked$1'),
        env: RUN_AS_NODE
      },
      clientToolMcp: { executable, server: resolveClientToolMcpServerPath(app) }
    },
    service: ({ persistence }) => {
      const openTarget = createNodeOpenTargetHost();
      const browser = configuration.designCanvas ? resolveDesignBrowserRuntimePaths(app) : undefined;
      // The runtimes the app ships: `claude-agent-acp` runs on main's own binary as Node.
      const bundled = bundledProviderExecutables({
        ...(configuration.isPackaged ? { resourcesPath: configuration.resourcesPath } : {}),
        appRoot: configuration.appPath
      });
      return {
        worktreeRoot: taskWorktreeRoot(),
        agentCwd: configuration.providerRuntimeCwd,
        // This computer's connections: their homes outside the profile's backups, keys in main.
        connections: {
          root: persistence.paths.connectionsRoot,
          keys: CONNECTION_KEYS,
          openSignInPage: (url: string) => native({ method: 'openExternal', args: [url] })
        },
        bundledRuntimes: {
          ...(bundled.codex ? { codex: bundled.codex } : {}),
          ...(bundled.claudeAgentAcp ? { acp: { [CLAUDE_AGENT_ACP_PROFILE.descriptor.id]: { ...bundled.claudeAgentAcp, node: executable } } } : {})
        },
        log: (message) => console.error(message),
        ownInstallRoots: desktopOwnInstallRoots(configuration),
        ...(configuration.agentsDisabledReason
          ? { agentProviderStartupDisabledReason: configuration.agentsDisabledReason, allowAgentNetworkAccess: false }
          : {}),
        openTargetHost: {
          ...openTarget,
          openDefault: (filePath: string) => native({ method: 'openPath', args: [filePath] }),
          reveal: (filePath: string) => native({ method: 'revealPath', args: [filePath] })
        },
        previewEnabled: true,
        previewRoot: path.join(userDataDir, 'preview-runtime'),
        previewOpenHost: { openExternal: (url: string) => native({ method: 'openExternal', args: [url] }) },
        designSkillRoot: resolveDesignSkillPackRoot(app),
        discourseWorkspaceRoot: path.join(userDataDir, 'discourse-workspaces'),
        reviewSnapshotRoot: path.join(userDataDir, 'review-snapshots'),
        clientToolCredentialRoot: path.join(userDataDir, 'client-tool-credentials'),
        ...(browser
          ? {
              designRepositoryRoot: persistence.paths.designRepositoryRoot,
              designWorktreeRoot: persistence.paths.designWorktreeRoot,
              designDraftStore: persistence.designDrafts,
              designBrowserExecutablePath: browser.executablePath,
              designBrowserChromeExecutablePath: browser.browserExecutablePath,
              designBrowserScratchRoot: path.join(userDataDir, 'design-browser-runtime'),
              designBrowserSocketRoot: resolveDesignBrowserSocketRoot(userDataDir),
              designBrowserRequireCodeSignature: configuration.isPackaged
            }
          : {})
      };
    }
  };
}

/**
 * Task Monki's own install: the app's `node_modules`, in development and in the packaged
 * app's root, and the packaged resources, where the bundled runtimes are. The system connection's
 * discovery never takes a Codex found there for the person's own.
 */
export function desktopOwnInstallRoots(configuration: Pick<DesktopHostConfiguration, 'isPackaged' | 'appPath' | 'resourcesPath'>): string[] {
  const appRoot = configuration.appPath.replace(/\.asar$/u, '.asar.unpacked');
  return [
    path.join(configuration.appPath, 'node_modules'),
    ...(appRoot !== configuration.appPath ? [path.join(appRoot, 'node_modules')] : []),
    ...(configuration.isPackaged ? [configuration.resourcesPath] : [])
  ];
}

export function hostFailureReason(error: unknown): HostFailureReason {
  if (error instanceof StoreOwnedElsewhereError) return 'PROFILE_LOCKED';
  if (error instanceof DatabaseVersionError) return 'PROFILE_OTHER_VERSION';
  if (error instanceof DatabaseIntegrityError || (error instanceof SqlitePersistenceError && (error.kind === 'CORRUPT' || error.kind === 'NOT_DATABASE'))) {
    return 'PROFILE_CORRUPT';
  }
  return 'STARTUP';
}

async function start(configuration: DesktopHostConfiguration, shellPort: HostPort): Promise<void> {
  watchParent();
  try {
    host = await createHost(desktopHostConfig(configuration));
    serveMessagePort(shellPort, host, 'shell');
    await host.init();
  } catch (error) {
    await fail(error);
    return;
  }
  parentPort.postMessage({ type: 'ready' });
}

/** Says why, closes what opened, and exits with the reason's code: main never restarts it. */
async function fail(error: unknown): Promise<void> {
  const reason = hostFailureReason(error);
  console.error('Task Monki\'s engine could not start.', error);
  parentPort.postMessage({ type: 'failed', reason, message: error instanceof Error ? error.message : String(error) });
  await host?.shutdown().catch(() => undefined);
  process.exit(EXIT_CODES[reason]);
}

function stop(): Promise<void> {
  stopping ??= (async () => {
    try {
      await host?.shutdown();
    } catch (error) {
      console.error('Task Monki\'s host did not shut down cleanly.', error);
    }
    process.exit(0);
  })();
  return stopping;
}

/** A host never outlives main: if its parent changes, main is gone, and so is the host. */
function watchParent(): void {
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) process.exit(0);
  }, PARENT_WATCH_MS).unref();
}

if (parentPort) {
  parentPort.on('message', ({ data, ports }) => {
    switch (data.type) {
      case 'configure':
        if (ports[0]) void start(data.configuration, ports[0]);
        break;
      case 'connect':
        if (ports[0] && host && !stopping) serveMessagePort(ports[0], host, 'renderer');
        else ports[0]?.close();
        break;
      case 'native-result': {
        const pending = nativeCalls.get(data.id);
        nativeCalls.delete(data.id);
        if (data.ok) pending?.resolve(data.value);
        else pending?.reject(new Error(data.message));
        break;
      }
      case 'connection-key-result': {
        const pending = keyRequests.get(data.id);
        keyRequests.delete(data.id);
        if (data.ok) pending?.resolve({ ...(data.key ? { key: data.key } : {}), ...(data.lastFour ? { lastFour: data.lastFour } : {}) });
        else pending?.reject(connectionKeyError(data.code));
        break;
      }
      case 'git-host-loan': {
        const pending = loanRequests.get(data.id);
        loanRequests.delete(data.id);
        pending?.(data);
        break;
      }
      case 'connection-key-added':
        if (host && !stopping) {
          void host.service.connectionKeyAdded(data.connectionId).catch((error: unknown) => {
            console.error('Task Monki could not check the added key.', error instanceof Error ? error.message : String(error));
          });
        }
        break;
      case 'shutdown':
        void stop();
        break;
    }
  });
}
