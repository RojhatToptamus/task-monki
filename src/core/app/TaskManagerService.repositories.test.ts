import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { openScriptedTaskManagerPersistence } from '../../testSupport/taskMonkiScenario';
import { TaskManagerService } from './TaskManagerService';

const exec = promisify(execFile);

describe('TaskManagerService repository lifecycle', () => {
  it('disconnects without deleting task, worktree, or repository evidence', async () => {
    const harness = await createHarness('disconnect');
    const repository = await harness.service.addRepository(harness.repositoryPath);
    const task = await harness.service.createTask({
      title: 'Preserve repository work',
      prompt: 'Create an isolated worktree.',
      repositoryId: repository.id
    });
    const worktree = await prepareTestWorktree(harness.service, task.id);

    await expect(harness.service.getRepositoryImpact(repository.id)).resolves.toMatchObject({
      taskCount: 1,
      activeRunCount: 0
    });
    await expect(
      harness.service.disconnectRepository({ repositoryId: repository.id, confirmed: false })
    ).rejects.toThrow('explicit confirmation');

    const disconnected = await harness.service.disconnectRepository({
      repositoryId: repository.id,
      confirmed: true
    });
    const snapshot = await harness.store.snapshot();
    expect(disconnected.status).toBe('DISCONNECTED');
    expect(snapshot.tasks.find((candidate) => candidate.id === task.id)?.repositoryId).toBe(
      repository.id
    );
    expect(snapshot.worktrees.find((candidate) => candidate.id === worktree.id)).toBeDefined();
    await expect(fs.access(worktree.worktreePath)).resolves.toBeUndefined();
  }, 20_000);

  it('marks a moved checkout missing and reconnects the same ID at its new path', async () => {
    const harness = await createHarness('reconnect');
    const repository = await harness.service.addRepository(harness.repositoryPath);
    const task = await harness.service.createTask({
      title: 'Follow moved checkout',
      prompt: 'Keep repository identity stable.',
      repositoryId: repository.id
    });
    const movedPath = path.join(harness.rootDir, 'repository-moved');
    await fs.rename(harness.repositoryPath, movedPath);

    const missing = await harness.service.refreshRepository(repository.id);
    expect(missing.status).toBe('MISSING');
    const reconnected = await harness.service.reconnectRepository({
      repositoryId: repository.id,
      path: movedPath
    });
    expect(reconnected).toMatchObject({
      id: repository.id,
      path: await fs.realpath(movedPath),
      status: 'AVAILABLE'
    });
    expect((await harness.store.getTask(task.id))?.repositoryId).toBe(repository.id);

    const worktree = await prepareTestWorktree(harness.service, task.id);
    expect(worktree.repositoryId).toBe(repository.id);
    expect(worktree.status).toBe('PRESENT');
  }, 20_000);

  it('takes a folder by its path from the home, as a person types it for a server', async () => {
    const harness = await createHarness('home');
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, harness.rootDir);
    onTestFinished(() => void vi.unstubAllEnvs());
    const repository = await harness.service.addRepository(`~/${path.basename(harness.repositoryPath)}`);
    expect(repository.path).toBe(await fs.realpath(harness.repositoryPath));
  }, 20_000);

  it('adds any Git folder, a checkout of a GitHub repository included, and refuses one that is no repository', async () => {
    const harness = await createHarness('any-folder');
    const folder = await checkout(harness.rootDir, 'widgets', 'https://github.com/acme/widgets.git');
    await expect(harness.service.addRepository(folder)).resolves.toMatchObject({ kind: 'FOLDER', name: 'widgets', status: 'AVAILABLE' });
    await expect(harness.service.addRepository(harness.rootDir)).rejects.toThrow();
  });

  it('blocks disconnect while a repository task has an active run', async () => {
    const harness = await createHarness('active-run');
    const repository = await harness.service.addRepository(harness.repositoryPath);
    const task = await harness.service.createTask({
      title: 'Active repository run',
      prompt: 'Do not disconnect this repository yet.',
      repositoryId: repository.id
    });
    const { iteration, worktree } = await harness.store.createIterationAndWorktree({
      task,
      branchName: 'codex/active-repository-run',
      worktreePath: path.join(harness.rootDir, 'pending-worktree'),
      baseSha: 'base'
    });
    const session = await harness.scriptedRuntime.createSession({
      task,
      iteration,
      worktree,
      runtimeId: 'codex'
    });
    await harness.scriptedRuntime.createRun({
      task,
      session,
      mode: 'IMPLEMENTATION',
      prompt: task.prompt
    });

    const impact = await harness.service.getRepositoryImpact(repository.id);
    expect(impact.activeRunCount).toBe(1);
    expect(impact.blockingReason).toContain('An agent is working');
    await expect(
      harness.service.disconnectRepository({ repositoryId: repository.id, confirmed: true })
    ).rejects.toThrow('An agent is working');
    expect((await harness.store.getRepository(repository.id))?.status).toBe('AVAILABLE');
  });
});

async function createHarness(name: string) {
  const rootDir = await testDirectory(`task-monki-repository-${name}-`);
  const repositoryPath = path.join(rootDir, 'repository');
  await fs.mkdir(repositoryPath);
  await git(repositoryPath, ['init']);
  await git(repositoryPath, ['config', 'user.email', 'task-monki@example.invalid']);
  await git(repositoryPath, ['config', 'user.name', 'Task Monki']);
  await fs.writeFile(path.join(repositoryPath, 'README.md'), '# Repository\n');
  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'Initial commit']);
  const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(rootDir, 'store'));
  const service = new TaskManagerService(store, repositoryPath, undefined, { ...testServiceExecutables(),
    ...scriptedRuntime.serviceOptions,
    worktreeRoot: path.join(rootDir, 'worktrees'),
    codexPath: 'codex-not-used'
  });
  return { rootDir, repositoryPath, store, scriptedRuntime, service };
}

/** A checkout with one commit whose origin is `origin`. */
async function checkout(rootDir: string, name: string, origin: string): Promise<string> {
  const folder = path.join(rootDir, name);
  await fs.mkdir(folder);
  await git(folder, ['init', '-q']);
  await git(folder, ['-c', 'user.email=task-monki@example.invalid', '-c', 'user.name=Task Monki', 'commit', '-q', '--allow-empty', '-m', 'Initial commit']);
  await git(folder, ['remote', 'add', 'origin', origin]);
  return folder;
}

async function git(cwd: string, argv: string[]): Promise<void> {
  await exec('git', argv, { cwd });
}
