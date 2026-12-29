import fs from 'node:fs/promises';
import path from 'node:path';
import { deterministicAcpProfile, deterministicAcpSource } from '../dev/deterministicAcpRuntime';
import { BOT_CLIENT_TOOLS } from '../core/agent/clientTools/ClientToolSets';
import { ClientToolBridge } from '../core/agent/clientTools/ClientToolBridge';
import { TaskManagerService } from '../core/app/TaskManagerService';
import type { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { AppEventBus } from '../core/runner/AppEventBus';
import type { DesktopGitHostMain } from '../host/desktop/desktopGitHostLender';
import { desktopAccess } from './desktopGitHub';
import { deterministicAcpRuntimes, type deterministicAcpEnvironment } from './deterministicAcpHost';
import { openTestPersistence, taskManagerPersistenceOptions } from './persistenceFixture';

type TaskManagerServiceOptions = ConstructorParameters<typeof TaskManagerService>[3];

export const SECOND_AGENT = { ...deterministicAcpProfile('').descriptor, id: 'second-acp', displayName: 'Second test runtime' };

/**
 * `agents`: more of them, under the ids of agents that a bot can name. They take words into a turn that runs.
 * `reviewers`: those of them that have a reviewer of their own.
 */
export interface BotHostOptions {
  gitHosts?: DesktopGitHostMain;
  agents?: readonly string[];
  reviewers?: readonly string[];
  keepAwake?: (on: boolean) => void;
  more?(persistence: ApplicationPersistence): Partial<TaskManagerServiceOptions>;
}

/** A real host with the bots started, and two agents for them that run no model. */
export async function openBotHost(environment: Awaited<ReturnType<typeof deterministicAcpEnvironment>>, { gitHosts, agents = [], reviewers = [], keepAwake, more = () => ({}) }: BotHostOptions = {}) {
  if (reviewers.length) await fs.writeFile(environment.providerScriptPath, deterministicAcpSource(environment.root, path.join(environment.root, 'runtime', 'provider.log'), { reviews: true }), { mode: 0o600 });
  const persistence = await openTestPersistence(path.join(environment.root, 'profile'));
  await persistence.settings.update({ defaultRuntimeId: 'deterministic-acp' });
  const events = new AppEventBus();
  const executables = taskManagerPersistenceOptions(persistence);
  const bridge = new ClientToolBridge({
    executablePath: executables.clientToolMcpExecutablePath, serverPath: executables.clientToolMcpServerPath, scratchRoot: path.join(environment.root, 'tool-grants'),
    handlers: BOT_CLIENT_TOOLS.definitions.map((definition) => ({ definition, call: (input) => service.bots!.callTool(definition.name, input) })), runtimeStore: persistence.agentRuntime
  });
  const service: TaskManagerService = new TaskManagerService(persistence.tasks, environment.repository, events, {
    ...executables, ...(gitHosts ? { gitHostAccess: desktopAccess(gitHosts, () => service) } : {}), ...(keepAwake ? { keepAwake } : {}),
    worktreeRoot: path.join(environment.root, 'worktrees'), noProjectRoot: path.join(environment.root, 'no-project'), bots: persistence,
    agentRuntimeAdapters: [
      ...await deterministicAcpRuntimes(environment, { persistence, events }, {}, bridge),
      ...await deterministicAcpRuntimes(environment, { persistence, events }, { descriptor: SECOND_AGENT }, bridge),
      ...(await Promise.all(agents.map((id) => deterministicAcpRuntimes(environment, { persistence, events }, {
        descriptor: { ...SECOND_AGENT, id, displayName: id }, confirmsSteering: true, ...(reviewers.includes(id) ? { askingModeId: 'default', reviewingModeId: 'auto' } : {})
      }, bridge)))).flat()
    ],
    ...more(persistence)
  });
  let closed: Promise<void> | undefined;
  const close = () => closed ??= service.bots!.stop().then(() => service.shutdown()).then(() => bridge.shutdown()).then(() => persistence.close());
  await service.init();
  await service.bots!.start();
  return { service, persistence, events, close };
}
