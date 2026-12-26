import path from 'node:path';
import { TaskManagerService } from '../core/app/TaskManagerService';
import { configureAgentGitHostFolder } from '../core/git/gitHostCredentials';
import { configureOwnedProcessLauncher } from '../core/process/ownedProcess';
import { AppEventBus } from '../core/runner/AppEventBus';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { HostDispatcher, type GitHostAccess } from './dispatcher';

export type ServiceOptions = NonNullable<ConstructorParameters<typeof TaskManagerService>[3]>;

/** What composeHost gives every service itself: the stores of its persistence and its executables. */
type ComposedOptions = 'appSettingsStore' | 'agentRuntimeStore' | 'taskRuntimeAccess' | 'previewHost'
  | 'clientToolMcpExecutablePath' | 'clientToolMcpServerPath' | 'connectionStore';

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
      ...(gitHostAccess ? { gitHostAccess } : {})
    });
    built = service;
    const dispatcher = new HostDispatcher(service, gitHostAccess);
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
        dispatcher.ready();
      },
      shutdown: () => (shutdown ??= closeHost(dispatcher, service, persistence))
    };
  } catch (error) {
    await persistence.close().catch(() => undefined);
    throw error;
  }
}

async function closeHost(dispatcher: HostDispatcher, service: TaskManagerService, persistence: ApplicationPersistence): Promise<void> {
  const errors: unknown[] = [];
  await dispatcher.stop().catch((error: unknown) => errors.push(error));
  await service.shutdown().catch((error: unknown) => errors.push(error));
  await persistence.close().catch((error: unknown) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}
