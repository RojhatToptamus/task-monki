import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { createScriptedAgentRuntimeFixture, TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';
import { TaskManagerService } from './TaskManagerService';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());
const TIMEOUT = 30_000;

/** A repository whose folder has an ignored `.env` and a tracked `apps/web`, with its saved setup. */
async function repository(files: string[], command: string, loginPath?: () => Promise<string>) {
  const s = await scenarios.create({ name: 'worktree-setup', ...(loginPath ? { loginPath } : {}) });
  await s.commitFile('.gitignore', '.env*\nprivate/\n');
  await s.commitFile('apps/web/index.ts', 'export {};\n');
  const own = async (name: string, text: string, mode = 0o600) => {
    await fs.mkdir(path.dirname(path.join(s.repositoryPath, name)), { recursive: true });
    await fs.writeFile(path.join(s.repositoryPath, name), text, { mode });
  };
  await own('.env', 'KEY=mine\n');
  await own('apps/web/.env.local', 'WEB=mine\n');
  const save = (next: { files: string[]; command: string }) => s.service.saveWorktreeSetup({ repositoryId: s.repositoryId, ...next });
  await save({ files, command });
  const task = await s.createTask({ title: 'Round the total', prompt: 'Round it once.' });
  const worktree = async () => (await s.store.getCurrentWorktree(task.id))!;
  const send = async (text = 'Go on.') => {
    const { id } = await s.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text });
    return { id, settled: () => settledMessage(s.service, task.id, id) };
  };
  const until = async (done: () => Promise<unknown>) => { while (!await done().catch(() => false)) await new Promise((resolve) => { setTimeout(resolve, 20); }); };
  return { ...s, task, own, save, worktree, send, until };
}

describe('Preparing a new worktree', () => {
  it('copies the files with their mode and runs the command once, before the first turn, and never offers what is not ignored', async () => {
    const s = await repository(['.env', 'apps/web/.env.local'], 'cat .env >> .env.made && echo done');
    await s.own('notes.txt', 'mine\n');
    expect(await s.service.listSetupFiles(s.repositoryId)).toEqual(['.env', 'apps/web/.env.local']);
    const run = await sendTurn(s.service, { taskId: s.task.id });
    const { worktreePath, setup } = await s.worktree();
    expect(setup).toMatchObject({ status: 'SUCCEEDED', exitCode: 0, log: 'done' });
    expect(await fs.readFile(path.join(worktreePath, 'apps/web/.env.local'), 'utf8')).toBe('WEB=mine\n');
    if (process.platform !== 'win32') expect((await fs.stat(path.join(worktreePath, '.env'))).mode & 0o777).toBe(0o600);
    expect((await git(worktreePath, ['status', '--porcelain'])).trim()).toBe('');
    await s.completeRun(run.id);
    await sendTurn(s.service, { taskId: s.task.id, text: 'Now the tests.' });
    expect(await fs.readFile(path.join(worktreePath, '.env.made'), 'utf8')).toBe('KEY=mine\n');
    const { events } = await s.store.getTaskDetail(s.task.id);
    expect(events.filter(({ type }) => type.startsWith('WORKTREE_SETUP')).map(({ type }) => type)).toEqual(['WORKTREE_SETUP_STARTED', 'WORKTREE_SETUP_ENDED']);
  }, TIMEOUT);

  it('writes over nothing and leaves the worktree by no link, and says which file stopped it', async () => {
    const s = await repository(['apps/web/.env.local'], '');
    const outside = path.join(s.rootDir, 'outside');
    await fs.mkdir(outside);
    const base = (await git(s.repositoryPath, ['branch', '--show-current'])).trim();
    /** A branch on which something else stands there, and what the first message says. */
    const refused = async (name: string, change: (folder: string) => Promise<unknown>) => {
      const folder = path.join(s.rootDir, name);
      await git(s.repositoryPath, ['worktree', 'add', '-q', '-b', name, folder, base]);
      await change(folder);
      await git(folder, ['add', '-A', '-f']);
      await git(folder, ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qm', name]);
      const task = await s.createTask({ title: name, prompt: 'Go.' });
      const expectedBaseSha = (await git(folder, ['rev-parse', 'HEAD'])).trim();
      await s.service.prepareWorktree({ taskId: task.id, intent: 'CREATE', baseRef: `refs/heads/${name}`, expectedBaseSha });
      await expect(sendTurn(s.service, { taskId: task.id })).rejects.toThrow('apps/web/.env.local');
      return (await s.store.getCurrentWorktree(task.id))!;
    };
    const linked = await refused('linked', async (folder) => {
      await fs.rm(path.join(folder, 'apps/web'), { recursive: true });
      await fs.symlink(outside, path.join(folder, 'apps/web'), 'junction');
    });
    expect(linked.setup).toMatchObject({ status: 'FAILED', reason: 'apps/web/.env.local would land outside the worktree.' });
    expect(await fs.readdir(outside)).toEqual([]);
    const tracked = await refused('tracked', (folder) => fs.writeFile(path.join(folder, 'apps/web/.env.local'), 'theirs\n'));
    expect(tracked.setup?.reason).toBe('Git does not ignore apps/web/.env.local on this branch.');
    expect(await fs.readFile(path.join(tracked.worktreePath, 'apps/web/.env.local'), 'utf8')).toBe('theirs\n');
    const other = await refused('other-rules', (folder) => fs.writeFile(path.join(folder, '.gitignore'), 'private/\n'));
    await expect(fs.stat(path.join(other.worktreePath, 'apps/web/.env.local'))).rejects.toThrow('ENOENT');
    expect(s.agent.startedTurns).toEqual([]);
  }, TIMEOUT);

  it('holds the message after a failure until the person runs it again, as it is saved then, or goes on without', async () => {
    const s = await repository([], 'echo no lockfile; exit 3');
    const first = await s.send('Round it once.');
    expect(await first.settled()).toMatchObject({ state: 'WAITING', held: true });
    expect((await s.worktree()).setup).toMatchObject({ status: 'FAILED', exitCode: 3, log: 'no lockfile' });
    await s.save({ files: [], command: 'exit 4' });
    await s.service.runWorktreeSetup({ taskId: s.task.id, intent: 'RUN' });
    await s.until(async () => (await s.worktree()).setup?.exitCode === 4);
    expect((await first.settled()).held).toBe(true);
    await s.service.runWorktreeSetup({ taskId: s.task.id, intent: 'SKIP' });
    await s.until(async () => (await first.settled()).state === 'READ');
    expect(s.agent.startedTurns.map((turn) => turn.prompt)).toEqual(['Round it once.']);
    await expect(s.service.runWorktreeSetup({ taskId: s.task.id, intent: 'RUN' })).rejects.toThrow('does not wait for you');
  }, TIMEOUT);

  it.skipIf(process.platform === 'win32')('finds the programs of the person\'s terminal, and says where one is not there', async () => {
    const tools = await testDirectory('worktree-setup-tools-');
    await fs.writeFile(path.join(tools, 'my-installer'), '#!/bin/sh\necho installed\n', { mode: 0o755 });
    const loginPath = vi.fn(async () => `${tools}:/usr/bin:/bin`);
    const s = await repository([], 'my-installer', loginPath);
    await sendTurn(s.service, { taskId: s.task.id });
    expect((await s.worktree()).setup).toMatchObject({ status: 'SUCCEEDED', log: 'installed' });
    // The app's own programs keep the PATH that they had.
    expect(process.env.PATH).not.toContain(tools);
    await s.save({ files: [], command: 'no-such-installer' });
    const next = await s.createTask({ title: 'Another', prompt: 'Go.' });
    await expect(sendTurn(s.service, { taskId: next.id })).rejects.toThrow('The command was not found.');
    expect((await s.store.getCurrentWorktree(next.id))!.setup).toMatchObject({ status: 'FAILED', exitCode: 127, reason: 'The command was not found.' });
    expect(loginPath).toHaveBeenCalledOnce();
  }, TIMEOUT);

  it.skipIf(process.platform === 'win32')('ends the command with everything that it started as the person stops it', async () => {
    const s = await repository([], '(sleep 60 & echo $! > .env.child; wait) & wait');
    const first = await s.send();
    const pid = async () => Number(await fs.readFile(path.join((await s.worktree()).worktreePath, '.env.child'), 'utf8'));
    await s.until(async () => await pid() > 0);
    const child = await pid();
    expect(() => process.kill(child, 0)).not.toThrow();
    await s.service.stopChat({ taskId: s.task.id });
    await s.until(async () => (await s.worktree()).setup?.status === 'FAILED');
    expect((await s.worktree()).setup?.reason).toBe('You stopped the setup.');
    expect(await first.settled()).toMatchObject({ state: 'WAITING', held: true });
    expect(() => process.kill(child, 0)).toThrow();
    expect(s.agent.startedTurns).toEqual([]);
  }, TIMEOUT);

  it('starts nothing by itself after the app went in the middle of it, and runs again when asked', async () => {
    const s = await repository(['.env'], 'test -f .env.go || sleep 60');
    const first = await s.send('Round it once.');
    await s.until(async () => (await s.worktree()).setup?.status === 'RUNNING');
    const { id, setup: running } = await s.worktree();
    await s.service.shutdown();
    await s.persistence.close();
    const persistence = await openTestPersistence(s.persistence.paths.profileRoot);
    // The app was killed: nothing could write the end.
    await persistence.tasks.updateWorktreeSetup(id, running);
    const runtime = createScriptedAgentRuntimeFixture(persistence);
    const service = new TaskManagerService(persistence.tasks, s.repositoryPath, undefined, { ...runtime.serviceOptions, worktreeRoot: s.worktreeRoot });
    try {
      await service.init();
      const worktree = (await persistence.tasks.getCurrentWorktree(s.task.id))!;
      expect(worktree.setup).toMatchObject({ status: 'FAILED', reason: 'Task Monki was closed during the setup.' });
      expect((await settledMessage(service, s.task.id, first.id)).held).toBeTruthy();
      expect(runtime.adapter.startedTurns).toEqual([]);
      await fs.writeFile(path.join(worktree.worktreePath, '.env.go'), '');
      await service.runWorktreeSetup({ taskId: s.task.id, intent: 'RUN' });
      await s.until(async () => (await settledMessage(service, s.task.id, first.id)).state === 'READ');
      expect((await persistence.tasks.getCurrentWorktree(s.task.id))!.setup?.status).toBe('SUCCEEDED');
    } finally {
      await service.shutdown();
      await persistence.close();
    }
  }, TIMEOUT);

  it('is no reason to keep the folder of finished work while the copies are as they were', async () => {
    const s = await repository(['.env', 'private/key.pem'], '');
    await s.own('private/key.pem', 'mine\n');
    const run = await sendTurn(s.service, { taskId: s.task.id });
    await s.completeRun(run.id);
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    const { worktreePath } = await s.worktree();
    await fs.writeFile(path.join(worktreePath, 'private/key.pem'), 'changed\n');
    await expect(s.service.removeWorktree({ taskId: s.task.id })).rejects.toThrow('The worktree still has private/, which Git ignores.');
    await fs.writeFile(path.join(worktreePath, 'private/key.pem'), 'mine\n');
    expect(await s.service.removeWorktree({ taskId: s.task.id })).toMatchObject({ status: 'MISSING' });
    // It is prepared again where it comes back.
    await sendTurn(s.service, { taskId: s.task.id, text: 'Now the tests.' });
    expect(await fs.readFile(path.join(worktreePath, 'private/key.pem'), 'utf8')).toBe('mine\n');
  }, TIMEOUT);
});
