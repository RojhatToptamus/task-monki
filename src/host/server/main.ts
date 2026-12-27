import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileOwnedPortable } from '../../core/process/ownedProcess';
import { HOST_EXIT_CODES, HOST_STOP_BUDGET_MS } from '../../shared/host/desktopHost';
import { createHost, hostFailureReason, profileService, type Host } from '../composeHost';
import { nodeHostExecutables } from '../nodeExecutables';
import { createDoor } from './door';
import { hostSocketPath } from './line';
import { logToFile } from './logFile';

/**
 * The host of a person's own server: `main.js <data folder>`, which the relay starts apart from its
 * connection. It holds the folder's profile until it is stopped or the machine is.
 */
const SHELL_TIME_MS = 10_000;
const PATH_MARK = '@@path@@';

const appRoot = path.resolve(__dirname, '../../..');
const dataRoot = process.argv[2]!;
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
    service: async ({ persistence }) => {
      // Only who holds the profile asks the shell, and before anything looks for a program.
      process.env.PATH = await loginShellPath();
      return profileService({ persistence, app, node: process.execPath, agentCwd: os.homedir() });
    }
  });
  door = createDoor({ version, host: opened, stop: () => void stop() });
  // The profile is this process's, so a socket that is there belongs to a host that is gone.
  const socketPath = hostSocketPath(dataRoot);
  fs.rmSync(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => door!.once('error', reject).listen(socketPath, resolve));
  await opened.init();
}

/** The PATH that the person's programs have in a terminal; this process's own where their shell does not say it. */
async function loginShellPath(): Promise<string> {
  const own = process.env.PATH ?? '';
  const { shell } = os.userInfo();
  if (!shell) return own;
  const say = `'${process.execPath}' -e 'console.log("${PATH_MARK}" + process.env.PATH + "${PATH_MARK}")'`;
  try {
    const { stdout } = await execFileOwnedPortable(shell, ['-ilc', say], { timeout: SHELL_TIME_MS });
    // A shell's own files can print anything around it.
    return stdout.split(PATH_MARK)[1] || own;
  } catch (error) {
    console.error('The login shell did not say where programs are.', error);
    return own;
  }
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
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
start().catch(async (error: unknown) => {
  // A stop ends a start early, and exits by itself.
  if (stopping) return;
  console.error('Task Monki\'s engine could not start.', error);
  await host?.shutdown().catch(() => undefined);
  process.exit(HOST_EXIT_CODES[hostFailureReason(error)]);
});
