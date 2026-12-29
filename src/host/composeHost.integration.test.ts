import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentOrchestrator } from '../core/agent/AgentOrchestrator';
import { execFileOwnedPortable } from '../core/process/ownedProcess';
import type { BotPage, BotSummary } from '../shared/bot';
import { olderProfile } from '../testSupport/olderProfile';
import { StoreOwnedElsewhereError } from '../core/storage/StoreOwnershipLease';
import { createHost, type Host, type HostConfig } from './composeHost';
import { nodeHostExecutables } from './nodeExecutables';

const roots: string[] = [];
const hosts: Host[] = [];

afterEach(async () => {
  await Promise.allSettled(hosts.splice(0).map((host) => host.shutdown()));
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tm-compose-host-'));
  roots.push(root);
  return root;
}

function config(root: string, overrides: Partial<HostConfig> = {}): HostConfig {
  return {
    profileRoot: path.join(root, 'profile'),
    appVersion: 'compose-host-test',
    defaultRepositoryPath: root,
    executables: nodeHostExecutables(process.cwd()),
    service: () => ({
      worktreeRoot: path.join(root, 'worktrees'),
      agentCwd: root,
      // No provider starts: this composes the host, it does not run agents.
      agentProviderStartupDisabledReason: 'The compose-host test runs no provider.',
      allowAgentNetworkAccess: false,
      previewRoot: path.join(root, 'preview')
    }),
    ...overrides
  };
}

describe('createHost', () => {
  it('holds the profile in this process, admits no caller until init, and shuts down in order', async () => {
    const root = await scratch();
    const host = await createHost(config(root));
    hosts.push(host);
    // The profile is this process's while the host runs: another opener is refused, naming it.
    const refused = await createHost(config(root)).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StoreOwnedElsewhereError);
    expect((refused as StoreOwnedElsewhereError).ownerPid).toBe(process.pid);

    await expect(host.dispatcher.call('getBoardSnapshot', undefined, 'renderer')).rejects.toMatchObject({ code: 'HOST_STARTING' });
    await expect(host.dispatcher.call('getBoardSnapshot', undefined, 'shell')).rejects.toMatchObject({ code: 'HOST_STARTING' });
    // Not even main's own shell operations while init runs: nothing in recovery calls back into main.
    const initializing = host.init();
    await expect(host.dispatcher.call('releaseDesignCanvasRoute', 'canvas-unknown', 'shell')).rejects.toMatchObject({ code: 'HOST_STARTING' });
    await initializing;
    await expect(host.dispatcher.call('getBoardSnapshot', undefined, 'renderer')).resolves.toMatchObject({ tasks: [] });

    await host.shutdown();
    await expect(host.dispatcher.call('getBoardSnapshot', undefined, 'renderer')).rejects.toMatchObject({ code: 'HOST_STOPPING' });
    // The profile is free again: the next host opens it.
    const next = await createHost(config(root));
    hosts.push(next);
    await next.init();
  }, 60_000);

  it('makes the main bot once, with its chat, and nothing takes that chat away', async () => {
    const root = await scratch();
    const bots = config(root, { bots: true, service: () => ({ ...config(root).service({} as never), noProjectRoot: path.join(root, 'no-project') }) as never });
    const first = await createHost(bots);
    hosts.push(first);
    await first.init();
    const call = (host: Host, op: string, input?: unknown) => host.dispatcher.call(op, input, 'renderer');
    const [bot, ...others] = await call(first, 'listBots') as BotSummary[];
    expect(others).toEqual([]);
    expect(bot).toMatchObject({ name: 'Monki', main: true, character: 'main', state: 'NEW', presence: 'here', unread: false, needs: 0 });
    const page = await call(first, 'getBot', { botId: bot!.id }) as BotPage;
    expect(page.bot).toMatchObject({ always: [], access: 'ASK' });
    const { taskId } = page.bot;
    await expect(call(first, 'getTaskDetail', { taskId })).resolves.toMatchObject({ detail: { task: { kind: 'TALK', botId: bot!.id } } });

    await expect(call(first, 'deleteTask', { taskId })).rejects.toThrow('belongs to a bot');
    await expect(call(first, 'makeTalkTask', { taskId })).rejects.toThrow('its own chat never becomes one');
    await expect(call(first, 'transitionTask', { taskId, toPhase: 'ARCHIVED' })).rejects.toThrow();
    await first.shutdown();

    const again = await createHost(bots);
    hosts.push(again);
    await again.init();
    await expect(call(again, 'listBots')).resolves.toMatchObject([{ id: bot!.id }]);
  }, 60_000);

  it('opens the data of 0.8.0 with everything in it, and the bot beside it', async () => {
    const root = await scratch();
    await olderProfile(path.join(root, 'profile'));
    const host = await createHost(config(root, { bots: true, service: () => ({ ...config(root).service({} as never), noProjectRoot: path.join(root, 'no-project') }) as never }));
    hosts.push(host);
    await host.init();
    const { tasks } = await host.dispatcher.call('getBoardSnapshot', undefined, 'renderer') as { tasks: Array<{ title: string }> };
    expect(tasks).toHaveLength(4);
    await expect(host.dispatcher.call('listChats', {}, 'renderer')).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ title: 'A question' })]));
    await expect(host.dispatcher.call('listDesigns', {}, 'renderer')).resolves.toMatchObject([{ title: 'A calm dashboard' }]);
    await expect(host.dispatcher.call('listBots', undefined, 'renderer')).resolves.toMatchObject([{ name: 'Monki', state: 'NEW' }]);
  }, 60_000);

  it('answers what the stores hold while an agent\'s program still starts, and holds a step until it has', async () => {
    const root = await scratch();
    const host = await createHost(config(root));
    hosts.push(host);
    let started!: () => void;
    const agents = vi.spyOn(AgentOrchestrator.prototype, 'initialize').mockReturnValue(new Promise((resolve) => { started = resolve; }));
    try {
      const again = vi.fn();
      host.events.on((event) => { if (event.type === 'projection.updated') again(); });
      let recovered!: Promise<void>;
      await new Promise<void>((opened) => { recovered = host.init(opened); });
      await vi.waitFor(() => expect(agents).toHaveBeenCalled());
      await expect(host.dispatcher.call('getBoardSnapshot', undefined, 'renderer')).resolves.toMatchObject({ tasks: [] });
      await expect(host.dispatcher.call('getAppSettings', undefined, 'renderer')).resolves.toMatchObject({ firstLaunchSetupCompleted: false });

      const step = host.dispatcher.call('updateAppSettings', { firstLaunchSetupCompleted: true }, 'renderer');
      await expect(host.dispatcher.call('getAppSettings', undefined, 'renderer')).resolves.toMatchObject({ firstLaunchSetupCompleted: false });
      expect(again).not.toHaveBeenCalled();
      started();
      await recovered;
      await expect(step).resolves.toMatchObject({ firstLaunchSetupCompleted: true });
      expect(again).toHaveBeenCalledOnce();
    } finally {
      started();
      agents.mockRestore();
    }
  }, 60_000);

  it('runs every owned child through the launcher executable it is given, never this process\'s own binary', async () => {
    const root = await scratch();
    const marker = path.join(root, 'launched');
    const wrapper = path.join(root, 'main-binary');
    await fs.writeFile(wrapper, `#!/bin/sh\nprintf '%s %s\\n' "$TASK_MONKI_TEST_LAUNCHER_ENV" "$1" >> '${marker}'\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    const executables = nodeHostExecutables(process.cwd());
    const host = await createHost(config(root, {
      executables: { ...executables, launcher: { ...executables.launcher, executable: wrapper, environment: { TASK_MONKI_TEST_LAUNCHER_ENV: 'set' } } }
    }));
    hosts.push(host);

    const { stdout } = await execFileOwnedPortable('/bin/echo', ['owned'], {});
    expect(stdout.trim()).toBe('owned');
    expect((await fs.readFile(marker, 'utf8')).trim()).toBe(`set ${executables.launcher.module}`);
  }, 60_000);
});
