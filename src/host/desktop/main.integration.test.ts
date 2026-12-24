import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host, type HostConfig } from '../composeHost';
import { nodeHostExecutables } from '../nodeExecutables';
import { codexAdapterOptions } from '../../core/app/AgentRuntimeComposition';
import { AppEventBus } from '../../core/runner/AppEventBus';
import type { DesktopHostConfiguration } from '../../shared/host/desktopHost';
import { desktopHostConfig, hostFailureReason } from './main';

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
        previewRoot: path.join(root, 'preview'),
        discourseWorkspaceRoot: path.join(root, 'discourse')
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
});

describe('the desktop host\'s own install', () => {
  it('names the app\'s node_modules and packaged resources, so Codex discovery never takes the app\'s own Codex', async () => {
    const configuration: DesktopHostConfiguration = {
      userDataDir: '/profile', appVersion: 'test', isPackaged: true,
      appPath: '/Applications/Task Monki.app/Contents/Resources/app.asar',
      resourcesPath: '/Applications/Task Monki.app/Contents/Resources',
      mainExecutable: '/Applications/Task Monki.app/Contents/MacOS/Task Monki',
      defaultRepositoryPath: '', providerRuntimeCwd: '/profile/provider-runtime', designCanvas: false,
      gitHostApiUrls: { GITHUB: 'https://api.github.com', GITLAB: 'https://gitlab.com/api/v4' }
    };
    const persistence = { paths: { connectionsRoot: '/profile/connections' } } as unknown as Parameters<HostConfig['service']>[0]['persistence'];
    const options = await desktopHostConfig(configuration).service({ persistence, events: new AppEventBus() });
    expect(options.ownInstallRoots).toEqual([
      '/Applications/Task Monki.app/Contents/Resources/app.asar/node_modules',
      '/Applications/Task Monki.app/Contents/Resources/app.asar.unpacked/node_modules',
      '/Applications/Task Monki.app/Contents/Resources'
    ]);
    expect(options.connections?.root).toBe('/profile/connections');
    // The composition hands them to Codex, whose resolver skips any Codex inside them.
    const development = await desktopHostConfig({ ...configuration, isPackaged: false, appPath: '/src/task-monki' })
      .service({ persistence, events: new AppEventBus() });
    expect(development.ownInstallRoots).toEqual(['/src/task-monki/node_modules']);
    expect(codexAdapterOptions({
      cwd: '/tmp', browserDevBoundary: false,
      clientToolBridge: {} as never, ownInstallRoots: development.ownInstallRoots!
    }).ownInstallRoots).toEqual(['/src/task-monki/node_modules']);
  });
});
