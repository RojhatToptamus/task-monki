import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexPermissionProfileConfig, codexRuntimeReadRoots } from '../../core/agent/codex/CodexPermissionProfile';
import { AppEventBus } from '../../core/runner/AppEventBus';
import { testDirectory } from '../../testSupport/testDirectory';
import { createDoor, type DoorOptions } from './door';
import { ServerGitHub } from './gitHubSteps';
import { hostSocketPath } from './line';

/**
 * Whether an agent that Codex confines can reach the host's socket, and so give itself full access.
 * Run it with each new Codex: `TASK_MONKI_REAL_CODEX=<program> npx vitest run src/host/server/door.real.test.ts`.
 * It needs no account, and Linux, where this host runs.
 */
const codex = process.env.TASK_MONKI_REAL_CODEX;

describe.skipIf(!codex || process.platform !== 'linux')('the host\'s socket and the sandbox of the real Codex', () => {
  it.each([false, true])('cannot be opened with the profile of a task, network access: %s', async (networkAccess) => {
    const root = await fs.realpath(await testDirectory('tm-real-'));
    const [data, worktree, home] = ['data', 'worktree', 'codex'].map((name) => path.join(root, name)) as [string, string, string];
    for (const folder of [data, worktree, home]) await fs.mkdir(folder, { mode: 0o700 });
    const door = createDoor({ version: '0.8.0', github: new ServerGitHub(), host: { events: new AppEventBus() } as unknown as DoorOptions['host'], stop: () => undefined });
    const socketPath = hostSocketPath(data);
    await once(door.listen(socketPath), 'listening');
    try {
      const executable = await fs.realpath(codex!);
      const config = codexPermissionProfileConfig({
        sessionId: 'door', worktreePath: worktree,
        settings: { sandbox: 'WORKSPACE_WRITE', networkAccess } as Parameters<typeof codexPermissionProfileConfig>[0]['settings'],
        additionalReadOnlyPaths: [...codexRuntimeReadRoots(executable), ...codexRuntimeReadRoots(await fs.realpath(process.execPath))]
      });
      await fs.writeFile(path.join(home, 'config.toml'), Object.entries(config).map(([key, value]) => `${key} = ${toml(value)}\n`).join(''));
      // It answers in the worktree, where it may write: without network access its output can be closed too.
      const answer = path.join(worktree, 'answer');
      const probe = [process.execPath, '-e', `
        const say = (answer) => { require('node:fs').writeFileSync(${JSON.stringify(answer)}, answer); process.exit(0); };
        process.on('uncaughtException', (error) => say(error.code));
        require('node:net').connect(${JSON.stringify(socketPath)}, () => say('OPEN'));`];
      execFileSync(probe[0]!, probe.slice(1));
      expect(await fs.readFile(answer, 'utf8')).toBe('OPEN');
      await fs.rm(answer);

      const { stderr } = spawnSync(executable, ['sandbox', '--', ...probe], { cwd: worktree, env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
      expect(await fs.readFile(answer, 'utf8').catch(() => stderr)).toMatch(/^E(?:PERM|ACCES|NOENT)$/u);
    } finally {
      door.close();
    }
  });
});

function toml(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  return `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(', ')} }`;
}
