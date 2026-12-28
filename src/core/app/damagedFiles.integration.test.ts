import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { settledMessage, sendTurn } from '../../testSupport/chatTurn';
import { deterministicAcpEnvironment, deterministicAcpRuntimes, type DeterministicAcpEnvironment } from '../../testSupport/deterministicAcpHost';
import { openTestPersistence, taskManagerPersistenceOptions } from '../../testSupport/persistenceFixture';
import { AppEventBus } from '../runner/AppEventBus';
import { TaskManagerService } from './TaskManagerService';

const TIMEOUT = 60_000;
const SETTINGS = { runtimeId: 'deterministic-acp', model: 'deterministic', approvalPolicy: 'on-request', sandbox: 'DANGER_FULL_ACCESS' as const, networkAccess: true };

async function openHost(environment: DeterministicAcpEnvironment) {
  const persistence = await openTestPersistence(path.join(environment.root, 'profile'));
  const events = new AppEventBus();
  const service = new TaskManagerService(persistence.tasks, environment.repository, events, {
    ...taskManagerPersistenceOptions(persistence),
    worktreeRoot: path.join(environment.root, 'worktrees'),
    agentRuntimeAdapters: await deterministicAcpRuntimes(environment, { persistence, events }),
    codexPath: path.join(environment.root, 'codex-not-available')
  });
  await service.init();
  return { service, close: async () => { await service.shutdown(); await persistence.close(); } };
}

const files = async (folder: string): Promise<string[]> => (await fs.readdir(folder, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));

/** What can happen to a file beside the database: a clean-up tool, a copy that lost rights, a bad disk, a link in its place. */
const WAYS: Array<[string, (file: string) => Promise<void>, 'MISSING' | 'DAMAGED' | undefined]> = [
  ['is gone', (file) => fs.rm(file), 'MISSING'],
  ['has one byte more', async (file) => { await fs.chmod(file, 0o600); await fs.appendFile(file, 'x'); await fs.chmod(file, 0o400); }, 'DAMAGED'],
  ['has other rights', (file) => fs.chmod(file, 0o644), undefined],
  ['is a link', async (file) => { const copy = `${file}-moved`; await fs.rename(file, copy); await fs.symlink(copy, file); }, 'DAMAGED']
];

describe('a file beside the database', () => {
  it.skipIf(process.platform === 'win32').each(WAYS)('that %s keeps nobody from the rest of their work', async (_way, damage, fault) => {
    const environment = await deterministicAcpEnvironment();
    let host = await openHost(environment);
    const repositoryId = (await host.service.addRepository(environment.repository)).id;
    const task = await host.service.createTask({ title: 'With a file', prompt: 'Talk.', repositoryId, runtimeId: 'deterministic-acp', agentSettings: SETTINGS });
    const other = await host.service.createTask({ title: 'Another one', prompt: 'Talk.', repositoryId });
    const draft = await host.service.stageTaskAttachmentBatch({ attachments: [{ clientToken: randomUUID(), displayName: 'notes.txt', bytes: Uint8Array.from(Buffer.from('The word is pelican.')).buffer }] });
    const run = await sendTurn(host.service, { taskId: task.id, text: '[agent-test:complete] Write it down.', attachmentDraftId: draft.id });
    await settledRun(host.service, task.id, run.id);
    await host.close();

    const storage = path.join(environment.root, 'profile', 'storage', 'files');
    const damaged = await files(storage);
    // The file of the message, the logs of its turn and the diffs and answers beside them.
    expect(damaged.some((file) => file.includes('attachments'))).toBe(true);
    expect(damaged.some((file) => file.includes(`${path.sep}runtime${path.sep}`))).toBe(true);
    expect(damaged.some((file) => file.includes(path.join('task', 'artifacts')))).toBe(true);
    for (const file of damaged) await damage(file);
    await fs.writeFile(path.join(storage, 'task', 'attachments', 'tasks', task.id, '.DS_Store'), 'Finder');

    host = await openHost(environment);
    expect((await host.service.getBoardSnapshot()).tasks.map((item) => item.id).sort()).toEqual([task.id, other.id].sort());
    const detail = await host.service.getTaskDetail(task.id);
    expect(detail.chatMessages.map((message) => message.text)).toEqual(['[agent-test:complete] Write it down.']);
    expect(detail.runs.find((item) => item.id === run.id)?.finalMessage).toBeTruthy();
    expect(detail.attachments.map((file) => file.fault)).toEqual([fault]);
    const [file] = detail.attachments;
    if (fault) await expect(host.service.readTaskAttachment({ attachmentId: file!.id })).rejects.toThrow(`notes.txt ${fault === 'MISSING' ? 'is missing' : 'was changed'}`);
    else expect(Buffer.from((await host.service.readTaskAttachment({ attachmentId: file!.id })).bytes).toString()).toBe('The word is pelican.');

    // The chat goes on. A message that would carry the file itself is not sent, and says why.
    const next = await sendTurn(host.service, { taskId: task.id, text: '[agent-test:answer] And now?' });
    await settledRun(host.service, task.id, next.id);
    const again = await host.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: '[agent-test:answer] Read it.', attachmentIds: [file!.id] });
    const sent = await settledMessage(host.service, task.id, again.id);
    if (fault) expect(sent).toMatchObject({ state: 'NOT_SENT', detail: expect.stringContaining('notes.txt') });
    else await settledRun(host.service, task.id, sent.runId!);

    // It leads its whole life: a branch of its answer, a side chat, the archive, and its deletion.
    await host.service.branchChat({ taskId: task.id, runId: next.id });
    const side = await host.service.sendSideChatMessage({ taskId: task.id, chatId: randomUUID(), side: 'SIDE', id: randomUUID(), text: '[agent-test:answer] Why?' });
    expect((await settledMessage(host.service, task.id, side.id)).state).toBe('READ');
    await settledRun(host.service, task.id, (await settledMessage(host.service, task.id, side.id)).runId!);
    await host.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });
    await host.service.reopenTask({ taskId: task.id });
    await host.service.deleteTask({ taskId: task.id });
    expect((await host.service.getBoardSnapshot()).tasks.some((item) => item.id === task.id)).toBe(false);
    await host.close();
  }, TIMEOUT);
});

async function settledRun(service: TaskManagerService, taskId: string, runId: string): Promise<void> {
  await expect.poll(async () => (await service.getTaskDetail(taskId)).runs.find((run) => run.id === runId)?.status, { timeout: 30_000, interval: 25 }).toBe('COMPLETED');
}
