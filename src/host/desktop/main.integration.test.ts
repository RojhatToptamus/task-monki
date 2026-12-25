import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host, type HostConfig } from '../composeHost';
import { nodeHostExecutables } from '../nodeExecutables';
import { hostFailureReason, openHost } from './main';

const roots: string[] = [];
const hosts: Host[] = [];

afterEach(async () => {
  await Promise.allSettled(hosts.splice(0).map((host) => host.shutdown()));
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function profile(): Promise<{ root: string; config: HostConfig; database: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-host-failure-'));
  roots.push(root);
  const profileRoot = path.join(root, 'profile');
  return {
    root,
    database: path.join(profileRoot, 'storage', 'task-monki.sqlite3'),
    config: {
      profileRoot,
      appVersion: 'host-failure-test',
      defaultRepositoryPath: root,
      executables: nodeHostExecutables(process.cwd()),
      service: () => ({
        worktreeRoot: path.join(root, 'worktrees'),
        agentCwd: root,
        agentProviderStartupDisabledReason: 'The host failure test runs no provider.',
        allowAgentNetworkAccess: false,
        previewRoot: path.join(root, 'preview')
      })
    }
  };
}

async function refusal(config: HostConfig): Promise<unknown> {
  return createHost(config).then(
    (host) => {
      hosts.push(host);
      throw new Error('The host opened a profile it should have refused.');
    },
    (error: unknown) => error
  );
}

describe('a desktop host that cannot open its profile', () => {
  // Main never restarts these, and the window names the reason: a wrong class would
  // tell the person their profile is corrupt when another Task Monki holds it.
  it('names a profile held by a live process, one newer than the app, and one that is not a database', async () => {
    const held = await profile();
    const owner = await createHost(held.config);
    hosts.push(owner);
    expect(hostFailureReason(await refusal(held.config))).toBe('PROFILE_LOCKED');

    const newer = await profile();
    await (await createHost(newer.config)).shutdown();
    const database = new DatabaseSync(newer.database);
    database.exec('PRAGMA user_version = 100000');
    database.close();
    expect(hostFailureReason(await refusal(newer.config))).toBe('PROFILE_OTHER_VERSION');

    const corrupt = await profile();
    await (await createHost(corrupt.config)).shutdown();
    await fs.writeFile(corrupt.database, Buffer.alloc(8_192, 0x5a));
    expect(hostFailureReason(await refusal(corrupt.config))).toBe('PROFILE_CORRUPT');

    expect(hostFailureReason(new Error('The design skill root is missing.'))).toBe('STARTUP');
  }, 60_000);

  it('leaves the data of an older version alone until the person starts fresh, and then keeps it whole beside the new one', async () => {
    const older = await profile();
    await (await createHost(older.config)).shutdown();
    const database = new DatabaseSync(older.database);
    database.exec('PRAGMA user_version = 1');
    database.close();
    const saved = await fs.readFile(older.database);
    expect(hostFailureReason(await openHost(older.config).catch((error: unknown) => error))).toBe('PROFILE_OLDER_VERSION');
    expect((await fs.readFile(older.database)).equals(saved)).toBe(true);

    hosts.push(await openHost(older.config, true));
    const kept = (await fs.readdir(older.config.profileRoot)).filter((name) => name.startsWith('storage.older-'));
    expect(kept).toHaveLength(1);
    expect((await fs.readFile(path.join(older.config.profileRoot, kept[0]!, 'task-monki.sqlite3'))).equals(saved)).toBe(true);
  }, 60_000);
});
