import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ensurePrivateDirectory } from '../../core/filesystem/secureFilesystem';
import { hostFailureOf, type HostFailureReason } from '../../shared/host/desktopHost';
import { isOlder } from '../../shared/version';
import { hostSocketPath, readLine } from './line';

/**
 * What `ssh` runs on a person's own server: `relay.js <data folder> [version | work | stop]`. It
 * says one line, `@@task-monki ` and JSON, which stands on a line of its own whatever the login shell
 * printed before. Without a question it starts the host where none runs, and then carries bytes.
 */
const START_TIME_MS = 120_000;
const LOOK_AGAIN_MS = 100;
/** How long the system may take to say how it treats a login's programs. */
const SYSTEM_TIME_MS = 5_000;
/** Another process holds the profile: it answers soon, or is about to end. */
const START_AGAIN_MS = 2_000;
/** What a program that would not start says last. */
const LAST_WORDS = 2 * 1024;

/** `DAMAGED`: the host's program ended by itself with no reason of its own, as where files of it are gone or empty. */
type Failure = HostFailureReason | 'OTHER_VERSION' | 'NO_ANSWER' | 'ENDS_AT_LOGOUT' | 'DAMAGED';
interface Answer { version?: string }

const dataRoot = path.resolve(process.argv[2]!);
const question = process.argv[3];
const deadline = Date.now() + START_TIME_MS;

async function main(): Promise<void> {
  await ensurePrivateDirectory(dataRoot);
  const socketPath = hostSocketPath(dataRoot);
  if (question) {
    const asked = await ask(socketPath, question);
    await say(asked?.answer ?? { running: false });
    // A host that stops closes the connection as it ends.
    if (asked && !asked.socket.closed) await new Promise((resolve) => asked.socket.resume().once('close', resolve));
    return;
  }
  const { version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')) as { version: string };
  const { socket, answer } = await reachHost(socketPath, version);
  if (answer.version !== version) return fail('OTHER_VERSION', answer);
  await say(answer);
  void removeOlderPrograms(version).catch(() => undefined);
  // Either side's end is the end of this connection, and only of this one.
  const end = () => process.exit(0);
  socket.on('close', end);
  process.stdin.on('end', end);
  process.stdout.on('error', end);
  process.stdin.pipe(socket).pipe(process.stdout);
}

/** This version's host answered, so nothing needs the older ones beside its folder. What a lost connection leaves goes with the next. */
async function removeOlderPrograms(version: string): Promise<void> {
  const program = path.resolve(__dirname, '../../../..');
  // Not where the app did not install it, as in a checkout.
  if (path.basename(program) !== version) return;
  const programs = path.dirname(program);
  for (const name of await fs.promises.readdir(programs)) {
    if (/^\d+\.\d+\.\d+/u.test(name) && isOlder(name, version)) await fs.promises.rm(path.join(programs, name), { recursive: true, force: true });
  }
}

/** Connects to the host, starting one where none runs. Of two that start, the one without the profile ends, and its relay goes on here. */
async function reachHost(socketPath: string, version: string): Promise<{ socket: net.Socket; answer: Answer }> {
  let started: ChildProcess | undefined;
  let startAt = 0;
  for (;;) {
    const reached = await ask(socketPath, `connect ${version}`);
    if (reached) return reached;
    if (started && (started.exitCode !== null || started.signalCode)) {
      const reason = hostFailureOf(started.exitCode) ?? (started.signalCode ? 'STARTUP' : 'DAMAGED');
      if (reason === 'DAMAGED') return fail(reason, { message: fs.readFileSync(path.join(dataRoot, 'host.log'), 'utf8').slice(-LAST_WORDS) });
      if (reason !== 'PROFILE_LOCKED') return fail(reason);
      started = undefined;
      startAt = Date.now() + START_AGAIN_MS;
    }
    if (Date.now() > deadline) return fail(started ? 'NO_ANSWER' : 'PROFILE_LOCKED');
    if (!started && Date.now() >= startAt) started = startHost(await outsideLogin());
    await sleep(LOOK_AGAIN_MS);
  }
}

/** Undefined where no host answers. */
async function ask(socketPath: string, line: string): Promise<{ socket: net.Socket; answer: Answer } | undefined> {
  const socket = net.connect(socketPath).on('error', () => undefined);
  socket.write(`${line}\n`);
  const answer = await readLine(socket, Math.max(0, deadline - Date.now()));
  return answer === undefined ? undefined : { socket, answer: JSON.parse(answer) as Answer };
}

/**
 * What stands before the host's command. A system can end all programs of a login with it, whatever session
 * they are in. The host then needs a place outside the login, which only lasts for an account that may linger.
 */
async function outsideLogin(): Promise<string[]> {
  const says = (program: string, ...args: string[]) => promisify(execFile)(program, args, { timeout: SYSTEM_TIME_MS }).then(({ stdout }) => stdout.trim(), () => '');
  // Root's programs are left alone by default.
  const account = process.getuid?.();
  if (!account || await says('busctl', 'get-property', 'org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager', 'KillUserProcesses') !== 'b true') return [];
  if (await says('loginctl', 'show-user', String(account), '--property=Linger') !== 'Linger=yes') return fail('ENDS_AT_LOGOUT');
  return ['systemd-run', '--user', '--scope', '--quiet'];
}

/** The host belongs to no connection: a session of its own, and a file in place of this one's output. */
function startHost(before: string[]): ChildProcess {
  const log = fs.openSync(path.join(dataRoot, 'host.log'), 'a', 0o600);
  const [program, ...args] = [...before, process.execPath, path.join(__dirname, 'main.js'), dataRoot];
  const child = spawn(program!, args, { detached: true, cwd: os.homedir(), stdio: ['ignore', log, log] });
  fs.closeSync(log);
  child.unref();
  return child;
}

function say(answer: object): Promise<void> {
  return new Promise((resolve) => process.stdout.write(`\n@@task-monki ${JSON.stringify(answer)}\n`, () => resolve()));
}

async function fail(failed: Failure, more: object = {}): Promise<never> {
  await say({ failed, ...more });
  process.exit(1);
}

main().then(() => { if (question) process.exit(0); }, async (error: unknown) => {
  await say({ failed: 'STARTUP', message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
