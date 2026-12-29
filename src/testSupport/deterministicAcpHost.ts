import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AcpRuntimeAdapter } from '../core/agent/acp/AcpRuntimeAdapter';
import type { AcpRuntimeProfile } from '../core/agent/acp/AcpRuntimeProfiles';
import type { ClientToolBridge } from '../core/agent/clientTools/ClientToolBridge';
import type { AppEventBus } from '../core/runner/AppEventBus';
import type { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { deterministicAcpProfile, deterministicAcpSource } from '../dev/deterministicAcpRuntime';
import { testDirectory } from './testDirectory';

const execFileAsync = promisify(execFile);

/** A test's own folder with a Git repository of one commit, and the deterministic ACP agent's program beside it. */
export interface DeterministicAcpEnvironment {
  root: string;
  repository: string;
  providerScriptPath: string;
}

export async function deterministicAcpEnvironment(): Promise<DeterministicAcpEnvironment> {
  const root = await fs.realpath(await testDirectory('task-monki-acp-host-'));
  const repository = path.join(root, 'repository');
  const runtimeRoot = path.join(root, 'runtime');
  await Promise.all([fs.mkdir(repository), fs.mkdir(path.join(runtimeRoot, 'home'), { recursive: true })]);
  const providerScriptPath = path.join(runtimeRoot, 'deterministic-acp.cjs');
  await fs.writeFile(providerScriptPath, deterministicAcpSource(root, path.join(runtimeRoot, 'provider.log')), { mode: 0o600 });
  await fs.writeFile(path.join(repository, 'README.md'), '# Repository\n');
  await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: repository });
  // Its own person, because a computer can have none.
  await execFileAsync('git', ['config', 'user.name', 'Local test'], { cwd: repository });
  await execFileAsync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repository });
  await execFileAsync('git', ['add', '.'], { cwd: repository });
  await execFileAsync('git', ['commit', '-m', 'Initial commit'], { cwd: repository });
  return { root, repository, providerScriptPath };
}

/** The deterministic ACP runtime, a real provider process that runs no model, as a service's only and default runtime. */
export async function deterministicAcpRuntimes(
  environment: DeterministicAcpEnvironment,
  context: { persistence: Pick<ApplicationPersistence, 'tasks' | 'settings' | 'taskRuntime' | 'agentRuntime'>; events: AppEventBus },
  /** What a test's agent does otherwise, as a product's profile says it. */
  profile: Partial<AcpRuntimeProfile> = {},
  /** Carries the app's tools to its sessions, which a bot's need. */
  clientToolBridge?: ClientToolBridge
): Promise<AcpRuntimeAdapter[]> {
  const { persistence, events } = context;
  const temporaryDir = path.join(environment.root, 'runtime', 'tmp');
  await fs.mkdir(temporaryDir, { recursive: true });
  await persistence.settings.update({
    defaultRuntimeId: 'deterministic-acp',
    defaultModel: 'deterministic',
    defaultModelProvider: 'task-monki-test'
  });
  return [new AcpRuntimeAdapter(
    persistence.taskRuntime,
    persistence.agentRuntime,
    events,
    { ...deterministicAcpProfile(environment.providerScriptPath), ...profile },
    {
      cwd: environment.root,
      environment: {
        PATH: process.env.PATH,
        HOME: path.join(environment.root, 'runtime', 'home'),
        USER: 'task-monki-test',
        LOGNAME: 'task-monki-test',
        TMPDIR: temporaryDir,
        TMP: temporaryDir,
        TEMP: temporaryDir
      },
      taskFilesFolder: (taskId) => persistence.tasks.taskFilesFolder(taskId),
      attachmentName: (id) => persistence.tasks.attachmentName(id),
      ...(clientToolBridge ? { clientToolBridge } : {}),
      requestTimeoutMs: 5_000,
      interruptCompletionTimeoutMs: 5_000,
      runtimeResolver: async () => ({
        executable: process.execPath,
        version: process.version,
        diagnostics: {
          selectedExecutable: process.execPath,
          selectedSource: 'deterministic test agent',
          selectedVersion: process.version,
          selectedLaunchArgv: [environment.providerScriptPath],
          requiredCapabilities: ['ACP protocolVersion=1'],
          probes: []
        }
      })
    }
  )];
}
