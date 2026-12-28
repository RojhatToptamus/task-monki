import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChatMessage } from '../shared/chat';
import { TaskManagerService } from '../core/app/TaskManagerService';
import { git } from '../core/git/gitCli';
import { ApplicationPersistence } from '../core/storage/sqlite/ApplicationPersistence';
import { WorktreeService, listGitWorktrees } from '../core/worktree/WorktreeService';
import { createScriptedAgentRuntimeFixture } from './taskMonkiScenario';

const [mode, root] = process.argv.slice(2);
if (!mode || !root) {
  throw new Error('Task Manager restart fixture requires a mode and root.');
}

const repositoryPath = path.join(root, 'repository');
const profileRoot = path.join(root, 'profile');
const worktreeRoot = path.join(root, 'worktrees');

if (mode === 'prepare') {
  await fs.mkdir(repositoryPath, { recursive: true });
  await git(repositoryPath, ['init']);
  await git(repositoryPath, ['config', 'user.email', 'restart@example.invalid']);
  await git(repositoryPath, ['config', 'user.name', 'Restart Fixture']);
  await fs.writeFile(path.join(repositoryPath, 'README.md'), '# Restart fixture\n');
  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'Initial fixture commit']);

  const persistence = await ApplicationPersistence.open({
    profileRoot,
    appVersion: 'restart-fixture-1.0.0'
  });
  const store = persistence.tasks;
  const scriptedRuntime = createScriptedAgentRuntimeFixture(persistence);
  const service = new TaskManagerService(store, repositoryPath, undefined, {
    ...scriptedRuntime.serviceOptions,
    worktreeRoot
  });
  await service.init();
  const repository = await service.addRepository(repositoryPath);
  const task = await service.createTask({
    title: 'Restart fixture task',
    prompt: 'Recover interrupted work.',
    repositoryId: repository.id
  });
  const baseSha = (await git(repositoryPath, ['rev-parse', 'HEAD'])).trim();
  const records = await store.createIterationAndWorktree({
    task,
    branchName: 'task-monki/process-restart',
    worktreePath: path.join(worktreeRoot, task.id),
    baseRef: 'main',
    baseSha
  });
  const actual = await new WorktreeService(worktreeRoot).create(
    records.worktree,
    repositoryPath
  );
  await fs.writeFile(path.join(actual.worktreePath, 'crash.txt'), 'persisted by Git\n');
  await git(actual.worktreePath, ['add', 'crash.txt']);
  await git(actual.worktreePath, ['commit', '-m', 'Commit before abrupt exit']);
  const headSha = (await git(actual.worktreePath, ['rev-parse', 'HEAD'])).trim();
  process.stdout.write(
    `${JSON.stringify({
      ready: true,
      taskId: task.id,
      worktreeId: records.worktree.id,
      headSha
    })}\n`
  );
  setInterval(() => undefined, 30_000);
} else if (mode === 'remove-file') {
  // A message is removed, its write commits, and the process ends before the file leaves the disk.
  await fs.mkdir(repositoryPath, { recursive: true });
  await git(repositoryPath, ['init']);
  await git(repositoryPath, ['-c', 'user.name=Restart Fixture', '-c', 'user.email=restart@example.invalid', 'commit', '--allow-empty', '-m', 'Initial fixture commit']);
  const persistence = await ApplicationPersistence.open({ profileRoot, appVersion: 'restart-fixture-1.0.0' });
  const service = new TaskManagerService(persistence.tasks, repositoryPath, undefined, { ...createScriptedAgentRuntimeFixture(persistence).serviceOptions, worktreeRoot });
  await service.init();
  const repository = await service.addRepository(repositoryPath);
  const { id } = await service.createTask({ title: 'Files', prompt: 'Read them.', repositoryId: repository.id });
  const draft = async (name: string) => (await service.stageTaskAttachmentBatch({
    attachments: [{ clientToken: randomUUID(), displayName: name, bytes: Uint8Array.from(Buffer.from(name)).buffer }]
  })).id;
  const now = new Date().toISOString();
  const carries = async (name: string, rest: Partial<ChatMessage>) => persistence.tasks.updateChat(id, id, ({ messages, addedIds }) => {
    messages.push({ id: randomUUID(), chatId: id, taskId: id, order: messages.length + 1, text: name, delivery: 'AFTER_TURN', state: 'WAITING', held: true, attachmentIds: addedIds, createdAt: now, updatedAt: now, ...rest });
    return addedIds[0]!;
  }, { attachmentDraftId: await draft(name) });
  await carries('waiting.txt', {});
  await carries('not-sent.txt', { state: 'NOT_SENT', held: undefined });
  const removed = await carries('removed.txt', {});
  const unsent = await draft('draft.txt');
  await persistence.tasks.updateChat(id, id, ({ chat }) => { chat.draftAttachmentId = unsent; });
  fs.unlink = (file) => {
    if (!String(file).includes(removed)) throw new Error(`Nothing else may be removed: ${String(file)}`);
    process.stdout.write(`${JSON.stringify({ taskId: id, file })}\n`);
    return new Promise(() => undefined);
  };
  setInterval(() => undefined, 30_000);
  await persistence.tasks.updateChat(id, id, ({ messages }) => { messages.splice(messages.findIndex((message) => message.text === 'removed.txt'), 1); });
} else if (mode === 'recover') {
  const persistence = await ApplicationPersistence.open({
    profileRoot,
    appVersion: 'restart-fixture-1.0.0'
  });
  const store = persistence.tasks;
  const scriptedRuntime = createScriptedAgentRuntimeFixture(persistence);
  const service = new TaskManagerService(store, repositoryPath, undefined, {
    ...scriptedRuntime.serviceOptions,
    worktreeRoot
  });
  await service.init();
  const snapshot = await store.snapshot();
  const task = snapshot.tasks[0];
  const worktree = snapshot.worktrees.find(
    (candidate) => candidate.id === task?.currentWorktreeId
  );
  const gitSnapshot = snapshot.gitSnapshots
    .filter((candidate) => candidate.taskId === task?.id)
    .sort((left, right) => right.capturedAt.localeCompare(left.capturedAt))[0];
  const registered = await listGitWorktrees(repositoryPath);
  process.stdout.write(
    `${JSON.stringify({
      taskId: task?.id,
      worktreeId: worktree?.id,
      worktreeStatus: worktree?.status,
      headSha: gitSnapshot?.headSha,
      registeredPaths: registered.map((candidate) => candidate.path)
    })}\n`
  );
  await service.shutdown();
  await persistence.close();
} else {
  throw new Error(`Unknown restart fixture mode: ${mode}`);
}
