import { execFile } from 'node:child_process';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { openScriptedTaskManagerPersistence } from '../../testSupport/taskMonkiScenario';
import { TaskManagerService } from './TaskManagerService';
import { startedTurn } from '../../testSupport/startedTurn';

const exec = promisify(execFile);

describe('TaskManagerService fork alternatives', () => {
  it('creates a linked task with an isolated worktree and starts a fresh implementation run', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-manager-fork-alt-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const repositoryPath = path.join(dir, 'repo');
    const worktreeRoot = path.join(dir, 'worktrees');
    await fs.mkdir(repositoryPath, { recursive: true });
    const baseSha = await initRepository(repositoryPath);

    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const agent = scriptedRuntime.adapter;
    const service = new TaskManagerService(store, repositoryPath, undefined, { ...testServiceExecutables(),
      worktreeRoot,
      ...scriptedRuntime.serviceOptions
    });
    onTestFinished(() => service.shutdown());
    const repository = await service.addRepository(repositoryPath);

    const sourceTask = await store.createTask({
      title: 'Build filter',
      prompt: 'Add a better filter.',
      repositoryId: repository.id
    });
    const { iteration, worktree } = await store.createIterationAndWorktree({
      task: sourceTask,
      branchName: 'codex/source-filter',
      worktreePath: path.join(worktreeRoot, 'source'),
      baseSha
    });
    const sourceSession = await scriptedRuntime.createSession({
      task: sourceTask,
      iteration,
      worktree,
      runtimeId: 'codex'
    });
    const sourceRun = await scriptedRuntime.createRun({
      task: sourceTask,
      session: sourceSession,
      mode: 'IMPLEMENTATION',
      prompt: sourceTask.prompt
    });
    await scriptedRuntime.transitionRun(
      sourceRun.id,
      { status: 'COMPLETED', endedAt: new Date().toISOString() },
      `fork-source-completed:${sourceRun.id}`
    );

    const forkedRun = await startedTurn(service, service.retryRun({
      taskId: sourceTask.id,
      runId: sourceRun.id,
      strategy: 'FORK',
      instruction: 'Try a smaller state-machine approach.'
    }));
    const snapshot = await store.snapshot();
    const refreshedSource = snapshot.tasks.find((task) => task.id === sourceTask.id);
    const alternativeTask = snapshot.tasks.find((task) => task.id === forkedRun.taskId);
    const alternativeWorktree = snapshot.worktrees.find(
      (candidate) => candidate.id === alternativeTask?.currentWorktreeId
    );

    expect(forkedRun.taskId).not.toBe(sourceTask.id);
    expect(forkedRun.mode).toBe('IMPLEMENTATION');
    expect(forkedRun.sessionId).not.toBe(sourceRun.sessionId);
    expect(refreshedSource?.forkedAlternativeTaskIds).toContain(forkedRun.taskId);
    expect(alternativeTask?.title).toBe('Alternative #1: Build filter');
    expect(alternativeTask?.forkedFromTaskId).toBe(sourceTask.id);
    expect(alternativeTask?.forkedFromRunId).toBe(sourceRun.id);
    expect(alternativeWorktree?.status).toBe('PRESENT');
    expect(alternativeWorktree?.baseSha).toBe(baseSha);
    expect(alternativeWorktree?.worktreePath).not.toBe(worktree.worktreePath);
    expect(alternativeWorktree?.branchName).toContain(`task-${forkedRun.taskId.slice(0, 8)}`);
    expect(agent.startedTurns).toHaveLength(1);
    expect(agent.startedTurns[0]?.session.providerSessionId).toBeTruthy();

    const prompt = await service.readArtifact({ artifactId: forkedRun.promptArtifactId });
    expect(prompt).toContain('Alternative attempt for this Task Monki goal');
    expect(prompt.match(/Task Monki progress contract/g)).toHaveLength(1);
    expect(prompt.endsWith('Alternative direction:\nTry a smaller state-machine approach.')).toBe(
      true
    );

    const secondForkedRun = await startedTurn(service, service.retryRun({
      taskId: sourceTask.id,
      runId: sourceRun.id,
      strategy: 'FORK',
      instruction: 'Try a data-first approach.'
    }));
    const secondSnapshot = await store.snapshot();
    const sourceAfterSecondFork = secondSnapshot.tasks.find((task) => task.id === sourceTask.id);
    const secondAlternativeTask = secondSnapshot.tasks.find(
      (task) => task.id === secondForkedRun.taskId
    );

    expect(sourceAfterSecondFork?.forkedAlternativeTaskIds).toHaveLength(2);
    expect(secondAlternativeTask?.title).toBe('Alternative #2: Build filter');
  }, 20_000);

  it('leaves failed fork setup visible as a blocked alternative task', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'task-manager-fork-fail-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const repositoryPath = path.join(dir, 'repo');
    const worktreeRoot = path.join(dir, 'worktrees-file');
    await fs.mkdir(repositoryPath, { recursive: true });
    await fs.writeFile(worktreeRoot, 'not a directory');
    const baseSha = await initRepository(repositoryPath);

    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, repositoryPath, undefined, { ...testServiceExecutables(),
      worktreeRoot,
      ...scriptedRuntime.serviceOptions
    });
    onTestFinished(() => service.shutdown());
    const repository = await service.addRepository(repositoryPath);

    const sourceTask = await store.createTask({
      title: 'Build filter',
      prompt: 'Add a better filter.',
      repositoryId: repository.id
    });
    const { iteration, worktree } = await store.createIterationAndWorktree({
      task: sourceTask,
      branchName: 'codex/source-filter',
      worktreePath: path.join(dir, 'source'),
      baseSha
    });
    const sourceSession = await scriptedRuntime.createSession({
      task: sourceTask,
      iteration,
      worktree,
      runtimeId: 'codex'
    });
    const sourceRun = await scriptedRuntime.createRun({
      task: sourceTask,
      session: sourceSession,
      mode: 'IMPLEMENTATION',
      prompt: sourceTask.prompt
    });
    await scriptedRuntime.transitionRun(
      sourceRun.id,
      { status: 'COMPLETED', endedAt: new Date().toISOString() },
      `fork-source-completed:${sourceRun.id}`
    );

    await expect(
      startedTurn(service, service.retryRun({
        taskId: sourceTask.id,
        runId: sourceRun.id,
        strategy: 'FORK',
        instruction: 'Try another approach.'
      }))
    ).rejects.toThrow();

    const snapshot = await store.snapshot();
    const refreshedSource = snapshot.tasks.find((task) => task.id === sourceTask.id);
    const alternativeTask = snapshot.tasks.find(
      (task) => task.forkedFromTaskId === sourceTask.id
    );
    const alternativeWorktree = snapshot.worktrees.find(
      (candidate) => candidate.id === alternativeTask?.currentWorktreeId
    );

    expect(alternativeTask).toBeDefined();
    expect(refreshedSource?.forkedAlternativeTaskIds).toContain(alternativeTask?.id);
    expect(alternativeTask?.title).toBe('Alternative #1: Build filter');
    expect(alternativeTask?.workflowPhase).toBe('BLOCKED');
    expect(alternativeWorktree?.status).toBe('ERROR');
  });
});

async function initRepository(repositoryPath: string): Promise<string> {
  await exec('git', ['init'], { cwd: repositoryPath });
  await fs.writeFile(path.join(repositoryPath, 'README.md'), 'base\n');
  await exec('git', ['add', 'README.md'], { cwd: repositoryPath });
  await exec(
    'git',
    [
      '-c',
      'user.name=Task Monki',
      '-c',
      'user.email=task-monki@example.invalid',
      'commit',
      '-m',
      'base'
    ],
    { cwd: repositoryPath }
  );
  const { stdout } = await exec('git', ['rev-parse', 'HEAD'], { cwd: repositoryPath });
  return stdout.trim();
}
