import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

// The packaged app starts This computer's host in its utility process, from app.asar, with a fresh
// profile, answers through main's own client, and quits leaving no process behind.
if (process.platform !== 'darwin') throw new Error('This packaged verifier currently requires macOS.');
const app = path.resolve('release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Task Monki.app');
const executable = path.join(app, 'Contents/MacOS/Task Monki');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task monki packaged host '));
const profile = path.join(root, 'profile');
const home = path.join(root, 'home');
await fs.mkdir(home);

try {
  // Without a profile of its own, the switch is refused: the packaged binary never opens the installed
  // app's, which an empty --user-data-dir= would leave as Electron's default.
  for (const args of [['--task-monki-verify-host'], ['--user-data-dir=', '--task-monki-verify-host']]) {
    const refused = await run(args);
    if (refused.code === 0) throw new Error(`--task-monki-verify-host ran with ${args.join(' ')}.`);
  }

  const result = await run([`--user-data-dir=${profile}`, '--task-monki-verify-host']);
  if (result.code !== 0) throw new Error(`The host verification exited with ${result.code}:\n${result.stderr.slice(-4_000)}`);
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('{"settings":'));
  if (!line) throw new Error(`The host printed no settings:\n${result.stdout.slice(-2_000)}\n${result.stderr.slice(-2_000)}`);
  const { settings } = JSON.parse(line);
  if (typeof settings?.autoInstallUpdatesOnQuit !== 'boolean') throw new Error('The host\'s settings lack autoInstallUpdatesOnQuit.');

  // With its profile newer than the app, the host stops and is never restarted; the app still quits.
  const database = new DatabaseSync(path.join(profile, 'storage', 'task-monki.sqlite3'));
  database.exec('PRAGMA user_version = 100000');
  database.close();
  const stopped = await run([`--user-data-dir=${profile}`], {
    until: (stderr) => stderr.includes('Task Monki\'s engine could not start.'),
    then: (child) => setTimeout(() => child.kill('SIGTERM'), 2_000),
    exitWithinMs: 15_000
  });
  if (stopped.code !== 0) throw new Error(`Quitting with the host stopped exited with ${stopped.code}:\n${stopped.stderr.slice(-4_000)}`);

  await delay(1_000);
  const leftovers = execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((entry) => entry.includes(profile) || entry.includes(root));
  if (leftovers.length > 0) throw new Error(`Processes outlived the app:\n${leftovers.join('\n')}`);
  process.stdout.write(`${JSON.stringify({ status: 'passed', checks: ['refused without --user-data-dir or with an empty one', 'host started from app.asar', 'settings through main\'s client', 'clean exit', 'quits with the host stopped', 'nothing left running'] })}\n`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

/** Runs the app to its exit; with `until`, acts once its output says so, then expects it to exit in time. */
function run(args, step) {
  return new Promise((resolve, reject) => {
    // A scratch HOME has no login keychain: the mock one keeps macOS from asking for one.
    const child = spawn(executable, ['--use-mock-keychain', ...args], { env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR ?? '/tmp' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timer;
    const expire = (ms, what) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`The app did not exit ${what}:\n${stderr.slice(-4_000)}`));
      }, ms);
    };
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (step && step.until(stderr)) {
        const { then, exitWithinMs } = step;
        step = undefined;
        then(child);
        expire(exitWithinMs, `within ${exitWithinMs} ms of being asked to quit`);
      }
    });
    expire(120_000, 'within two minutes');
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
