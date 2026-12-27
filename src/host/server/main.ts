import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginShellPath } from '../../core/process/loginShellPath';
import { HOST_EXIT_CODES, HOST_STOP_BUDGET_MS } from '../../shared/host/desktopHost';
import { createHost, hostFailureReason, profileService, type Host } from '../composeHost';
import { nodeHostExecutables } from '../nodeExecutables';
import { createDoor } from './door';
import { ServerGitHub } from './gitHubSteps';
import { hostSocketPath } from './line';
import { logToFile } from './logFile';

/**
 * The host of a person's own server: `main.js <data folder>`, which the relay starts apart from its
 * connection. It holds the folder's profile until it is stopped or the machine is.
 */
const FOLDER_LOOK_MS = 5_000;
const appRoot = path.resolve(__dirname, '../../..');
const dataRoot = process.argv[2]!;
const github = new ServerGitHub();
let host: Host | undefined;
let door: ReturnType<typeof createDoor> | undefined;
let stopping = false;

async function start(): Promise<void> {
  const { version } = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version: string };
  const app = { isPackaged: false, resourcesPath: '', appPath: appRoot };
  const opened = host = await createHost({
    profileRoot: dataRoot,
    appVersion: version,
    defaultRepositoryPath: '',
    executables: nodeHostExecutables(appRoot),
    gitHostAccess: (service) => github.access(service),
    service: async ({ persistence }) => {
      // Only who holds the profile asks the shell, and before anything looks for a program.
      process.env.PATH = await loginShellPath((message, error) => console.error(message, error));
      return { ...profileService({ persistence, app, node: process.execPath, agentCwd: os.homedir() }), stepDelivery: github.delivery };
    }
  });
  door = createDoor({ version, host: opened, github, stop: () => void stop() });
  // The profile is this process's, so a socket that is there belongs to a host that is gone.
  const socketPath = hostSocketPath(dataRoot);
  fs.rmSync(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => door!.once('error', reject).listen(socketPath, resolve));
  await opened.init();
}

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), HOST_STOP_BUDGET_MS);
  door?.close();
  await host?.shutdown().catch((error: unknown) => console.error('Task Monki\'s host did not shut down cleanly.', error));
  process.exit(0);
}

logToFile(path.join(dataRoot, 'host.log'));
// A host without its folder serves nobody, and no relay finds it to stop it. macOS does not report every removal, so it looks.
setInterval(() => { if (!fs.existsSync(dataRoot)) void stop(); }, FOLDER_LOOK_MS).unref();
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
start().catch(async (error: unknown) => {
  // A stop ends a start early, and exits by itself.
  if (stopping) return;
  console.error('Task Monki\'s engine could not start.', error);
  await host?.shutdown().catch(() => undefined);
  process.exit(HOST_EXIT_CODES[hostFailureReason(error)]);
});
