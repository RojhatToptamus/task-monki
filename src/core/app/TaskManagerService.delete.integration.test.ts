import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import {
  openScriptedTaskManagerPersistence,
  type TaskMonkiScenario,
  TaskMonkiScenarioRegistry
} from '../../testSupport/taskMonkiScenario';
import type { Task } from '../../shared/contracts';
import { TaskManagerService } from './TaskManagerService';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import { sendTurn } from '../../testSupport/chatTurn';

const exec = promisify(execFile);
const scenarios = new TaskMonkiScenarioRegistry();
const createTaskMonkiScenario = scenarios.create.bind(scenarios);

afterEach(async () => {
  await scenarios.dispose();
});

describe('TaskManagerService task deletion', () => {
  it('releases a deleted task draft only after its last owner is gone', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-delete-attachment-draft' });
    const first = await scenario.createTask();
    const second = await scenario.createTask();
    const draft = await scenario.service.stageTaskAttachmentBatch({ attachments: [{
      clientToken: randomUUID(), displayName: 'draft.txt', bytes: new TextEncoder().encode('Retained draft bytes').buffer
    }] });
    for (const task of [first, second]) {
      await scenario.service.updateChat({ taskId: task.id, draftAttachmentId: draft.id });
    }
    await scenario.service.deleteTask({ taskId: first.id });
    expect((await scenario.store.listAttachmentDraft(draft.id)).attachments).toHaveLength(1);
    await scenario.persistence.database.write((transaction) => transaction.run(`
      CREATE TRIGGER reject_draft_deletion BEFORE DELETE ON attachment_drafts
      BEGIN SELECT RAISE(ABORT, 'Draft deletion failed'); END
    `));
    await expect(scenario.service.deleteTask({ taskId: second.id })).rejects.toThrow('Draft deletion failed');
    expect(await scenario.store.getTask(second.id)).toBeDefined();
    expect(await scenario.persistence.database.read((reader) => reader.get('SELECT id FROM tasks WHERE id = ?', [second.id]))).toBeDefined();
    expect((await scenario.store.listAttachmentDraft(draft.id)).attachments).toHaveLength(1);
    await scenario.persistence.database.write((transaction) => transaction.run('DROP TRIGGER reject_draft_deletion'));
    vi.spyOn(scenario.persistence.managedFiles, 'deleteAfterReferenceCommit').mockRejectedValueOnce(new Error('File is busy'));
    await scenario.service.deleteTask({ taskId: second.id });
    await expect(scenario.store.listAttachmentDraft(draft.id)).rejects.toMatchObject({ code: 'ATTACHMENT_DRAFT_NOT_FOUND' });
  });

  it('starts no agent for a message sent while its task is being deleted', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-manager-delete-start-race'
    });
    const task = await scenario.createTask({
      title: 'Delete versus start',
      prompt: 'Reach no agent.'
    });
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    // The task's agent is let go within the deletion, before its records go.
    const releaseTask = vi.fn(() => deleteGate);
    Object.assign(scenario.agent, { releaseTask });

    const deletion = scenario.service.deleteTask({ taskId: task.id });
    await vi.waitFor(() => expect(releaseTask).toHaveBeenCalled());
    const turn = expect(sendTurn(scenario.service, { taskId: task.id })).rejects.toThrow();
    await vi.waitFor(async () => expect(await scenario.store.listChatMessages(task.id)).toHaveLength(1));
    releaseDelete();

    await expect(deletion).resolves.toEqual({
      taskId: task.id,
      removedWorktree: false
    });
    await turn;
    expect(scenario.agent.startedTurns).toHaveLength(0);
    expect((await scenario.store.snapshot()).chatMessages).toEqual([]);
    expect(await scenario.store.getTask(task.id)).toBeUndefined();
  });

  it('keeps storage open until task deletion finishes', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-manager-delete-shutdown-race'
    });
    const task = await scenario.createTask({
      title: 'Delete during shutdown',
      prompt: 'Keep the deletion transaction intact.'
    });
    const originalDelete = scenario.store.deleteTask.bind(scenario.store);
    let markDeleteEntered!: () => void;
    const deleteEntered = new Promise<void>((resolve) => {
      markDeleteEntered = resolve;
    });
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    vi.spyOn(scenario.store, 'deleteTask').mockImplementation(async (taskId) => {
      markDeleteEntered();
      await deleteGate;
      return originalDelete(taskId);
    });
    const closeStore = vi.spyOn(scenario.store, 'close');

    const deletion = scenario.service.deleteTask({ taskId: task.id });
    await deleteEntered;
    const shutdown = scenario.service.shutdown();
    await Promise.resolve();
    expect(closeStore).not.toHaveBeenCalled();

    releaseDelete();
    await expect(deletion).resolves.toEqual({
      taskId: task.id,
      removedWorktree: false
    });
    await expect(shutdown).resolves.toBeUndefined();
    expect(closeStore).toHaveBeenCalledOnce();
  });

  it('keeps canonical runtime records when domain deletion does not commit', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-manager-delete-domain-failure'
    });
    const task = await scenario.createTask({
      title: 'Failed domain deletion',
      prompt: 'Keep the provider history until the Task is gone.'
    });
    const session = await createDeletionSession(
      scenario,
      task,
      'delete-domain-failure-session'
    );
    vi.spyOn(scenario.store, 'deleteTask').mockRejectedValueOnce(
      new Error('domain write failed')
    );

    await expect(scenario.service.deleteTask({ taskId: task.id })).rejects.toThrow(
      'domain write failed'
    );
    await expect(scenario.store.getTask(task.id)).resolves.toBeDefined();
    expect((await scenario.runtimeStore.snapshot()).sessions).toContainEqual(
      expect.objectContaining({ id: session.id })
    );
  });

  it('blocks deletion while an agent run is active', async () => {
    const dir = await testDirectory('task-manager-delete-active-');
    const { store, ...scriptedRuntime } =
      await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      codexPath: 'codex-not-used',
      ...scriptedRuntime.serviceOptions
    });

    const task = await store.createTask({
      title: 'Active delete guard',
      prompt: 'Keep the run alive.',
      repositoryId: (await addTestRepository(store, dir)).id
    });
    const { iteration, worktree } = await store.createIterationAndWorktree({
      task,
      branchName: 'codex/delete-active',
      worktreePath: path.join(dir, 'worktree'),
      baseSha: 'base'
    });
    const session = await scriptedRuntime.createSession({
      task,
      iteration,
      worktree,
      runtimeId: 'codex'
    });
    await scriptedRuntime.createRun({
      task,
      session,
      mode: 'IMPLEMENTATION',
      prompt: task.prompt
    });

    await expect(service.deleteTask({ taskId: task.id })).rejects.toThrow(
      'The agent is working'
    );
    expect(await store.getTask(task.id)).toBeDefined();
  });

  it('blocks local worktree removal when the worktree is dirty', async () => {
    const dir = await testDirectory('task-manager-delete-dirty-');
    const repositoryPath = path.join(dir, 'repo');
    const worktreeRoot = path.join(dir, 'worktrees');
    await fs.mkdir(repositoryPath, { recursive: true });
    await initRepository(repositoryPath);

    const { store, ...scriptedRuntime } =
      await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, repositoryPath, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      worktreeRoot
    });
    const repository = await service.addRepository(repositoryPath);
    const task = await service.createTask({
      title: 'Dirty delete guard',
      prompt: 'Create a dirty worktree.',
      repositoryId: repository.id
    });
    const worktree = await prepareTestWorktree(service, task.id);
    await fs.writeFile(path.join(worktree.worktreePath, 'dirty.txt'), 'dirty\n');

    await expect(
      service.deleteTask({ taskId: task.id, removeWorktree: true })
    ).rejects.toThrow('uncommitted changes');
    expect(await store.getTask(task.id)).toBeDefined();
    await expect(fs.access(worktree.worktreePath)).resolves.toBeUndefined();
  });

  it('removes a clean task worktree when explicitly requested', async () => {
    const dir = await testDirectory('task-manager-delete-clean-');
    const repositoryPath = path.join(dir, 'repo');
    const worktreeRoot = path.join(dir, 'worktrees');
    await fs.mkdir(repositoryPath, { recursive: true });
    await initRepository(repositoryPath);

    const { store, ...scriptedRuntime } =
      await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, repositoryPath, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      worktreeRoot
    });
    const repository = await service.addRepository(repositoryPath);
    const task = await service.createTask({
      title: 'Clean delete removal',
      prompt: 'Remove the clean worktree.',
      repositoryId: repository.id
    });
    const worktree = await prepareTestWorktree(service, task.id);

    // A file that Git ignores is in no commit, so it goes only once the person saw its name.
    await fs.writeFile(path.join(repositoryPath, '.git', 'info', 'exclude'), '.env*\nnode_modules/\n');
    await fs.writeFile(path.join(worktree.worktreePath, '.env'), 'SECRET=1\n');
    await fs.mkdir(path.join(worktree.worktreePath, 'node_modules'));
    await fs.writeFile(path.join(worktree.worktreePath, 'node_modules', 'a.js'), '1\n');
    const ignoredFiles = await service.readIgnoredFiles({ taskId: task.id });
    expect(ignoredFiles).toEqual(['.env']);
    await fs.writeFile(path.join(worktree.worktreePath, '.env.local'), 'SECRET=2\n');
    await expect(service.deleteTask({ taskId: task.id, removeWorktree: true, ignoredFiles })).rejects.toThrow('The worktree still has .env.local, which Git ignores.');
    expect(await store.getTask(task.id)).toBeDefined();
    await expect(fs.access(path.join(worktree.worktreePath, '.env'))).resolves.toBeUndefined();

    const result = await service.deleteTask({ taskId: task.id, removeWorktree: true, ignoredFiles: await service.readIgnoredFiles({ taskId: task.id }) });

    expect(result).toEqual({ taskId: task.id, removedWorktree: true });
    await expect(store.getTask(task.id)).resolves.toBeUndefined();
    await expect(fs.access(worktree.worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(repositoryPath, 'README.md'))).resolves.toBeUndefined();
  });
});

async function createDeletionSession(
  scenario: TaskMonkiScenario,
  task: Task,
  sessionId: string
) {
  const { iteration, worktree } = await scenario.store.createIterationAndWorktree({
    task,
    branchName: `codex/${sessionId}`,
    worktreePath: path.join(scenario.rootDir, `${sessionId}-worktree`),
    baseSha: 'base'
  });
  const settings = { runtimeId: 'codex', model: 'scenario-model' };
  const session = await scenario.runtimeStore
    .taskAgentRuntimeAccess()
    .createTaskSession({
      id: sessionId,
      taskId: task.id,
      iterationId: iteration.id,
      worktreeId: worktree.id,
      worktreePath: worktree.worktreePath,
      runtimeId: 'codex',
      requestedSettings: settings,
      executionContext: {
        attestation: { status: 'ATTESTED' },
        repositoryAccess: 'WRITE',
        primaryCwd: worktree.worktreePath,
        readRoots: [
          {
            canonicalPath: worktree.worktreePath,
            kind: 'WORKTREE',
            entityId: worktree.id
          }
        ],
        managedAttachments: [],
        permissionProfileHash: 'a'.repeat(64),
        modelSettings: settings,
        externalTools: {
          network: false,
          webSearch: 'disabled',
          mcpServers: false,
          apps: false,
          dynamicTools: false
        },
        clientOperationId: sessionId
      },
      operationId: sessionId
    });
  await scenario.store.recordAgentSessionCreated(session);
  return session;
}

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
