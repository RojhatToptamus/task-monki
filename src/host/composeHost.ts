import path from 'node:path';
import { TaskManagerService } from '../core/app/TaskManagerService';
import { resolveClaudeAgentAcpLoaderPath, resolveClaudeAgentAcpPath } from '../core/agent/acp/AcpConnectionLaunch';
import { resolveDesignSkillPackRoot } from '../core/design/DesignSkillPack';
import { configureAgentGitHostFolder } from '../core/git/gitHostCredentials';
import { configureOwnedProcessLauncher } from '../core/process/ownedProcess';
import { AppEventBus } from '../core/runner/AppEventBus';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { DatabaseIntegrityError, DatabaseNoRoomError, DatabaseVersionError, SqlitePersistenceError } from '../core/storage/sqlite/SqliteErrors';
import { StoreOwnedElsewhereError } from '../core/storage/StoreOwnershipLease';
import { taskWorktreeRoot } from '../core/worktree/WorktreeService';
import type { HostFailureReason } from '../shared/host/desktopHost';
import { HostDispatcher, type GitHostAccess } from './dispatcher';

export type ServiceOptions = NonNullable<ConstructorParameters<typeof TaskManagerService>[3]>;

/** What composeHost gives every service itself: the stores of its persistence and its executables. */
type ComposedOptions = 'appSettingsStore' | 'agentRuntimeStore' | 'taskRuntimeAccess' | 'previewHost'
  | 'clientToolMcpExecutablePath' | 'clientToolMcpServerPath' | 'connectionStore' | 'bots' | 'botHomes';

export interface HostServiceContext {
  persistence: ApplicationPersistence;
  events: AppEventBus;
}

export interface HostConfig {
  profileRoot: string;
  appVersion: string;
  /** A new task's repository by default. */
  defaultRepositoryPath: string;
  /**
   * The programs every owned child runs through, never this process's own binary: in Electron's
   * utility process that is the helper, which main's own binary replaces.
   */
  executables: {
    launcher: { executable: string; module: string; environment?: Record<string, string> };
    previewHost: ServiceOptions['previewHost'];
    clientToolMcp: { executable: string; server: string };
  };
  /** How this host's calls borrow Git host access. The development host lends none. */
  gitHostAccess?(service: Pick<TaskManagerService, 'gitHostTarget'>): GitHostAccess;
  /** The person's bots live here. A host on a server keeps their tables and has none. */
  bots?: true;
  /** The rest of this host's service: roots, Design, agents, delivery. It may use the store and the event bus. */
  service(context: HostServiceContext): Promise<Omit<ServiceOptions, ComposedOptions>> | Omit<ServiceOptions, ComposedOptions>;
}

/** One host: the profile, the service and the dispatcher that serves it. */
export interface Host {
  readonly service: TaskManagerService;
  readonly persistence: ApplicationPersistence;
  readonly events: AppEventBus;
  readonly dispatcher: HostDispatcher;
  /**
   * Starts the service, and resolves once it recovered and every call is admitted. `opened` is
   * called before that, once the stores are open and the dispatcher answers what reads only them.
   */
  init(opened?: () => void): Promise<void>;
  /** Refuses new calls, stops the service, then closes the profile, in that order. */
  shutdown(): Promise<void>;
}

/**
 * Opens the profile and builds the service and its dispatcher, without starting the service: a
 * caller connects its clients before `init`, which opens the dispatcher to them.
 */
export async function createHost(config: HostConfig): Promise<Host> {
  configureOwnedProcessLauncher({
    launcherPath: config.executables.launcher.module,
    launcherExecutable: config.executables.launcher.executable,
    ...(config.executables.launcher.environment ? { launcherEnvironment: config.executables.launcher.environment } : {})
  });
  const persistence = await ApplicationPersistence.open({
    profileRoot: config.profileRoot,
    appVersion: config.appVersion
  });
  try {
    // gh and glab in every agent's environment read this empty folder, never the person's sign-ins.
    await configureAgentGitHostFolder(path.join(persistence.paths.profileRoot, 'agent-git-host'));
    const events = new AppEventBus();
    // Its calls and its recovery borrow alike; the service it serves is built next.
    let built: TaskManagerService | undefined;
    const gitHostAccess = config.gitHostAccess?.({
      gitHostTarget: (input) => built!.gitHostTarget(input)
    });
    const service = new TaskManagerService(persistence.tasks, config.defaultRepositoryPath, events, {
      ...(await config.service({ persistence, events })),
      appSettingsStore: persistence.settings,
      agentRuntimeStore: persistence.agentRuntime,
      taskRuntimeAccess: persistence.taskRuntime,
      connectionStore: persistence.connections,
      previewHost: config.executables.previewHost,
      clientToolMcpExecutablePath: config.executables.clientToolMcp.executable,
      clientToolMcpServerPath: config.executables.clientToolMcp.server,
      ...(gitHostAccess ? { gitHostAccess } : {}),
      ...(config.bots ? { bots: persistence, botHomes: path.join(persistence.paths.profileRoot, 'bot') } : {})
    });
    built = service;
    const dispatcher = new HostDispatcher(service, gitHostAccess, service.bots?.operations);
    let shutdown: Promise<void> | undefined;
    return {
      service,
      persistence,
      events,
      dispatcher,
      async init(opened) {
        await service.init(() => {
          dispatcher.open();
          opened?.();
        });
        // Where they cannot start, as on a computer without Git, the person's work goes on and the next start tries again.
        await service.bots?.start().catch((error: unknown) => console.error('The bots did not start whole.', error instanceof Error ? error.message : String(error)));
        dispatcher.ready();
      },
      shutdown: () => (shutdown ??= closeHost(dispatcher, service, persistence))
    };
  } catch (error) {
    await persistence.close().catch(() => undefined);
    throw error;
  }
}

/**
 * A person's own service in one profile: what stands beside the database, and the adapter that ships
 * with the app. `node`: the program that runs it as Node.
 */
export function profileService({ persistence, app, node, agentCwd }: {
  persistence: ApplicationPersistence;
  app: { isPackaged: boolean; resourcesPath: string; appPath: string };
  node: string;
  agentCwd: string;
}) {
  const { profileRoot, connectionsRoot } = persistence.paths;
  return {
    worktreeRoot: taskWorktreeRoot(),
    agentCwd,
    connections: { root: connectionsRoot },
    programsRoot: path.join(profileRoot, 'programs'),
    claudeAdapter: { node, loader: resolveClaudeAgentAcpLoaderPath(app), adapterEntry: resolveClaudeAgentAcpPath(app) },
    log: (message: string) => console.error(message),
    previewEnabled: true,
    previewRoot: path.join(profileRoot, 'preview-runtime'),
    designSkillRoot: resolveDesignSkillPackRoot(app),
    reviewSnapshotRoot: path.join(profileRoot, 'review-snapshots'),
    noProjectRoot: path.join(profileRoot, 'no-project'),
    clientToolCredentialRoot: path.join(profileRoot, 'client-tool-credentials')
  } satisfies ReturnType<HostConfig['service']>;
}

/** Why a host could not start, from what its start threw. */
export function hostFailureReason(error: unknown): HostFailureReason {
  if (error instanceof StoreOwnedElsewhereError) return 'PROFILE_LOCKED';
  if (error instanceof DatabaseVersionError) return error.actualVersion < error.supportedVersion ? 'PROFILE_OLDER_VERSION' : 'PROFILE_OTHER_VERSION';
  if (error instanceof DatabaseNoRoomError) return 'PROFILE_NO_ROOM';
  if (error instanceof DatabaseIntegrityError || (error instanceof SqlitePersistenceError && (error.kind === 'CORRUPT' || error.kind === 'NOT_DATABASE'))) {
    return 'PROFILE_CORRUPT';
  }
  return 'STARTUP';
}

async function closeHost(dispatcher: HostDispatcher, service: TaskManagerService, persistence: ApplicationPersistence): Promise<void> {
  const errors: unknown[] = [];
  await dispatcher.stop().catch((error: unknown) => errors.push(error));
  await service.bots?.stop().catch((error: unknown) => errors.push(error));
  await service.shutdown().catch((error: unknown) => errors.push(error));
  await persistence.close().catch((error: unknown) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}
