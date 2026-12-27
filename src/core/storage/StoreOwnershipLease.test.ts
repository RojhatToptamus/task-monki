import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { readProcessStart } from '../process/processStart';
import { acquireStoreOwnershipLease, StoreOwnedElsewhereError } from './StoreOwnershipLease';

const system = vi.hoisted(() => ({ silent: false }));
vi.mock('../process/processStart', async (load) => {
  const actual = await load<typeof import('../process/processStart')>();
  return { readProcessStart: async (pid: number) => (system.silent ? undefined : actual.readProcessStart(pid)) };
});

const processes: ChildProcess[] = [];
afterEach(async () => {
  system.silent = false;
  await Promise.all(processes.splice(0).map(end));
});

/** Windows does not say when a process started, so the number alone decides there. */
const itKnowsStarts = it.skipIf(process.platform === 'win32');

/** A process of its own that takes the lease of the folder each line names, and gives it back on an empty line. */
const STARTER = `
import { acquireStoreOwnershipLease, releaseStoreOwnershipLease } from ${JSON.stringify(path.resolve('src/core/storage/StoreOwnershipLease.ts'))};
import path from 'node:path';
import readline from 'node:readline';
let held;
console.log('READY');
for await (const directory of readline.createInterface({ input: process.stdin })) {
  if (!directory) {
    if (held) await releaseStoreOwnershipLease(...held);
    held = undefined;
    console.log('RELEASED');
    continue;
  }
  const leasePath = path.join(directory, 'store.lock');
  try {
    held = [directory, leasePath, await acquireStoreOwnershipLease(directory, leasePath)];
    console.log('OWNER');
  } catch (error) {
    console.log(error.name === 'StoreOwnedElsewhereError' ? 'REFUSED' : 'FAILED ' + error);
  }
}`;

describe('the lease of a store', () => {
  itKnowsStarts('is taken when another program has the number of an owner that is gone', async () => {
    const directory = await testDirectory('task-monki-lease-reused-');
    const owner = await starter();
    expect(await owner.take(directory)).toBe('OWNER');
    await end(owner.child);
    const lease = await readLease(directory);

    await writeLease(directory, { ...lease, pid: await otherProcess(lease.started) });

    expect(await take(directory)).toBe('OWNER');
  });

  itKnowsStarts('is taken after a restart of the machine, whose first processes get the same numbers', async () => {
    const directory = await testDirectory('task-monki-lease-restart-');
    const now = (await readProcessStart(process.pid))!;
    // Linux counts a start from the machine's own, so only the machine's start differs there.
    const before = process.platform === 'linux' ? now.replace(/^\S+/u, randomUUID()) : 'Thu Jan  1 00:00:00 1970';
    await writeLease(directory, { ...lease(process.pid), started: before });

    expect(await take(directory)).toBe('OWNER');
  });

  it.skipIf(process.platform === 'win32')('stays with an owner that is paused', async () => {
    const directory = await testDirectory('task-monki-lease-paused-');
    const owner = await starter();
    await owner.take(directory);
    owner.child.kill('SIGSTOP');

    expect(await take(directory)).toBe('REFUSED');
  });

  it('stays with an owner in another language and time zone', async () => {
    const directory = await testDirectory('task-monki-lease-language-');
    const owner = await starter({ LC_ALL: 'tr_TR.UTF-8', TZ: 'Asia/Tokyo' });
    await owner.take(directory);

    expect(await take(directory)).toBe('REFUSED');
  });

  it('goes to exactly one of several starters that find a dead one, also without its owner\'s own file', async () => {
    const starters = await Promise.all([starter(), starter(), starter(), starter()]);
    const gone = await endedProcess();
    for (const ownFile of [true, true, false, false, false]) {
      const directory = await testDirectory('task-monki-lease-race-');
      const dead = await writeLease(directory, lease(gone));
      if (!ownFile) await fs.rm(path.join(directory, `store.lock.${dead.token}.owner`));

      const answers = await Promise.all(starters.map((each) => each.take(directory)));

      expect(answers.sort()).toEqual(['OWNER', 'REFUSED', 'REFUSED', 'REFUSED']);
      await Promise.all(starters.map((each) => each.release()));
      expect(await fs.readdir(directory)).toEqual([]);
    }
  });

  it('is taken without its dead owner\'s own file, which a copy or a cleaning tool can lose', async () => {
    const directory = await testDirectory('task-monki-lease-alone-');
    const { token } = await writeLease(directory, lease(await endedProcess()));
    await fs.rm(path.join(directory, `store.lock.${token}.owner`));

    expect(await take(directory)).toBe('OWNER');
  });

  it('is cleared by the next starter when others ended while they cleared it', async () => {
    const directory = await testDirectory('task-monki-lease-half-cleared-');
    const gone = await endedProcess();
    let { token } = await writeLease(directory, lease(gone));
    // One ended with the claim, and so did the one that followed it.
    for (const claimant of [lease(gone), lease(gone)]) {
      await fs.writeFile(path.join(directory, `store.lock.${token}.claim`), JSON.stringify(claimant), { mode: 0o600 });
      ({ token } = claimant);
    }

    expect(await take(directory)).toBe('OWNER');
    // The lease and its owner's file: nothing of the others stays.
    expect(await fs.readdir(directory)).toHaveLength(2);
  });

  it('is left to a living starter that clears it', async () => {
    const directory = await testDirectory('task-monki-lease-claimed-');
    const { token } = await writeLease(directory, lease(await endedProcess()));
    await fs.writeFile(path.join(directory, `store.lock.${token}.claim`), JSON.stringify(lease(process.pid)), { mode: 0o600 });

    expect(await take(directory)).toBe('REFUSED');
  });

  it('is judged by its number alone where a start is not known', async () => {
    const directory = await testDirectory('task-monki-lease-number-');
    const live = await otherProcess();
    // As 0.7.0 wrote it.
    await writeLease(directory, lease(live));
    expect(await take(directory)).toBe('REFUSED');

    await writeLease(directory, { ...lease(live), started: 'another start' });
    system.silent = true;
    expect(await take(directory)).toBe('REFUSED');

    await writeLease(directory, lease(await endedProcess()));
    expect(await take(directory)).toBe('OWNER');
  });

  it('is never taken when it cannot be read', async () => {
    for (const content of ['', '{', '{}', JSON.stringify({ ...lease(await endedProcess()), started: 7 })]) {
      const directory = await testDirectory('task-monki-lease-broken-');
      const leasePath = path.join(directory, 'store.lock');
      await fs.writeFile(leasePath, content, { mode: 0o600 });

      await expect(acquireStoreOwnershipLease(directory, leasePath)).rejects.toThrow('integrity check');
      expect(await fs.readFile(leasePath, 'utf8')).toBe(content);
    }
  });

  it('is taken beside the empty file of a starter that lost power', async () => {
    const directory = await testDirectory('task-monki-lease-leftover-');
    await fs.writeFile(path.join(directory, `store.lock.${randomUUID()}.owner`), '', { mode: 0o600 });

    expect(await take(directory)).toBe('OWNER');
  });
});

function lease(pid: number): { token: string; pid: number; acquiredAt: string; started?: string } {
  return { token: randomUUID(), pid, acquiredAt: new Date(0).toISOString() };
}

async function readLease(directory: string): Promise<ReturnType<typeof lease>> {
  return JSON.parse(await fs.readFile(path.join(directory, 'store.lock'), 'utf8'));
}

/** The lease as its owner leaves it: its own file, linked as the lease. */
async function writeLease(directory: string, content: ReturnType<typeof lease>): Promise<ReturnType<typeof lease>> {
  for (const name of await fs.readdir(directory)) await fs.rm(path.join(directory, name));
  const ownerPath = path.join(directory, `store.lock.${content.token}.owner`);
  await fs.writeFile(ownerPath, JSON.stringify(content), { mode: 0o600 });
  await fs.link(ownerPath, path.join(directory, 'store.lock'));
  return content;
}

async function take(directory: string): Promise<'OWNER' | 'REFUSED'> {
  try {
    await acquireStoreOwnershipLease(directory, path.join(directory, 'store.lock'));
    return 'OWNER';
  } catch (error) {
    if (error instanceof StoreOwnedElsewhereError) return 'REFUSED';
    throw error;
  }
}

async function starter(env: NodeJS.ProcessEnv = {}) {
  const script = path.join(await testDirectory('task-monki-lease-starter-'), 'starter.mjs');
  await fs.writeFile(script, STARTER);
  const child = spawn(process.execPath, [path.resolve('node_modules/vite-node/dist/cli.mjs'), '--script', script], {
    stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env }
  });
  processes.push(child);
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const answer = async () => (await lines.next()).value;
  const ask = (line: string) => {
    child.stdin.write(`${line}\n`);
    return answer();
  };
  expect(await answer()).toBe('READY');
  return { child, take: ask, release: () => ask('') };
}

/** A running process that did not start at `notAt`: macOS tells a start by its second. */
async function otherProcess(notAt?: string): Promise<number> {
  for (;;) {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'inherit'] });
    processes.push(child);
    await once(child, 'spawn');
    if (!notAt || (await readProcessStart(child.pid!)) !== notAt) return child.pid!;
    await end(child);
  }
}

async function endedProcess(): Promise<number> {
  const pid = await otherProcess();
  await end(processes.at(-1)!);
  return pid;
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  child.kill('SIGKILL');
  await ended;
}
