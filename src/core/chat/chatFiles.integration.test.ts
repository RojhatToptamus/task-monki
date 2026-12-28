import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionSettings, RunRecord } from '../../shared/contracts';
import { deterministicAcpProfile, deterministicAcpSource } from '../../dev/deterministicAcpRuntime';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { deterministicAcpEnvironment, deterministicAcpRuntimes } from '../../testSupport/deterministicAcpHost';
import { openTestPersistence, taskManagerPersistenceOptions } from '../../testSupport/persistenceFixture';
import { TaskManagerService } from '../app/TaskManagerService';
import { AppEventBus } from '../runner/AppEventBus';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const TIMEOUT = 90_000;
const SETTINGS: AgentExecutionSettings = {
  runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test',
  sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user'
};
const SECOND = { ...deterministicAcpProfile('').descriptor, id: 'second-acp', displayName: 'Second test runtime' };
const OTHER = { ...SETTINGS, runtimeId: SECOND.id };
/** More than a story holds, so the words that came with the first file are not in it. */
const LONG = 'All of this was said later. '.repeat(320);

interface LogEntry { event: string; method?: string; folders?: string[]; blocks?: string[] }

/** The app in a folder with letters of another language, with two agents that run no model. */
async function chats({ folders, copiesSessions }: { folders?: true; copiesSessions?: true }) {
  const environment = await deterministicAcpEnvironment();
  const logPath = path.join(environment.root, 'runtime', 'provider.log');
  const profileRoot = path.join(environment.root, 'çalışma ığ', 'profile');
  await fs.writeFile(environment.providerScriptPath, deterministicAcpSource(environment.root, logPath, { reviews: true, ...(folders ? { folders } : {}) }), { mode: 0o600 });
  const open = async () => {
    const persistence = await openTestPersistence(profileRoot);
    const events = new AppEventBus();
    const service = new TaskManagerService(persistence.tasks, environment.repository, events, {
      ...taskManagerPersistenceOptions(persistence),
      worktreeRoot: path.join(environment.root, 'worktrees'),
      agentRuntimeAdapters: [
        ...await deterministicAcpRuntimes(environment, { persistence, events }, copiesSessions ? { copiesSessions } : {}),
        ...await deterministicAcpRuntimes(environment, { persistence, events }, { descriptor: SECOND })
      ],
      codexPath: path.join(environment.root, 'codex-not-available')
    });
    let closed: Promise<void> | undefined;
    const close = () => closed ??= service.shutdown().then(() => persistence.close());
    cleanups.push(close);
    await service.init();
    return { service, close };
  };
  let host = await open();
  const repositoryId = (await host.service.addRepository(environment.repository)).id;
  const log = async () => (await fs.readFile(logPath, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
  const ended = (taskId: string, runId: string) => vi.waitFor(async () => {
    const run = (await host.service.getTaskDetail(taskId)).runs.find((item) => item.id === runId)!;
    expect(run.status).toBe('COMPLETED');
    return run;
  }, { timeout: 30_000, interval: 25 });
  const folderOf = (taskId: string) => path.join(profileRoot, 'storage', 'files', 'task', 'attachments', 'tasks', taskId);
  return {
    get service() { return host.service; },
    environment, repositoryId, ended, folderOf, log,
    /** A file that waits in a composer. It holds its own name. */
    draft: async (displayName: string) => (await host.service.stageTaskAttachmentBatch({
      attachments: [{ clientToken: randomUUID(), displayName, bytes: Uint8Array.from(Buffer.from(displayName)).buffer }]
    })).id,
    say: async (taskId: string, text: string, rest: Partial<Parameters<typeof sendTurn>[1]> = {}): Promise<RunRecord> =>
      ended(taskId, (await sendTurn(host.service, { taskId, text: `[agent-test:answer] ${text}`, ...rest })).id),
    ask: async (taskId: string, chatId: string, text: string, rest: { settings?: AgentExecutionSettings; attachmentDraftId?: string } = {}) => {
      const sent = await host.service.sendSideChatMessage({ taskId, chatId, side: 'SIDE', id: randomUUID(), text: `[agent-test:answer] ${text}`, ...rest });
      const message = await settledMessage(host.service, taskId, sent.id);
      expect(message.detail).toBeUndefined();
      return ended(taskId, message.runId!);
    },
    restart: async ({ sessionsGone = false } = {}) => {
      await host.close();
      if (sessionsGone) await fs.rm(path.join(environment.root, 'runtime', 'home', 'deterministic-acp-sessions'), { recursive: true });
      host = await open();
    },
    /** The files that the last turn's words name, as the agent of `taskId` opens them: each by its path in that task's folder. */
    opened: async (taskId: string): Promise<string[]> => {
      const entries = await log();
      const words = entries.filter((entry) => entry.event === 'turn').at(-1)!.blocks!.join('\n');
      const session = entries.filter((entry) => entry.event === 'received' && /^session\/(?:new|fork|resume|load)$/u.test(entry.method ?? '')).at(-1)!;
      expect(session.folders).toEqual(folders ? [folderOf(taskId)] : undefined);
      const paths = [...words.matchAll(/^"[^"\n]*": (\/.*|[A-Z]:\\.*)$/gmu)].map((match) => match[1]!);
      return Promise.all(paths.map(async (file) => {
        expect(path.relative(folderOf(taskId), file).startsWith('..')).toBe(false);
        return fs.readFile(file, 'utf8');
      }));
    }
  };
}

const FIRST = 'ölçüm ığ.txt';
const LATER = 'later.md';
const ASIDE = 'aside.txt';

describe.each([
  ['an agent that takes folders beside its own', { folders: true, copiesSessions: true }],
  ['an agent that asks before it reads a file elsewhere', {}]
] as const)('the files of a long chat, with %s', (_agent, kind) => {
  it('are named with a path that opens after every change of the chat', async () => {
    const s = await chats(kind);
    const task = await s.service.createTask({ title: 'A long chat', prompt: 'Talk.', repositoryId: s.repositoryId, runtimeId: 'deterministic-acp', agentSettings: SETTINGS });
    // This one changes a file too, so there is something to review later.
    const first = await s.ended(task.id, (await sendTurn(s.service, { taskId: task.id, text: '[agent-test:complete] Keep this.', attachmentDraftId: await s.draft(FIRST) })).id);
    expect(await s.opened(task.id)).toEqual([FIRST]);
    for (let index = 0; index < 5; index += 1) await s.say(task.id, `${index}: ${LONG}`);
    expect(await s.opened(task.id)).toEqual([]);
    // A new file is no reason for a new session.
    expect((await s.say(task.id, 'And this.', { attachmentDraftId: await s.draft(LATER) })).sessionId).toBe(first.sessionId);
    expect(await s.opened(task.id)).toEqual([LATER]);

    const taken = await s.say(task.id, 'Another agent goes on.', { settings: OTHER });
    expect(taken.handover!.messages).toBeLessThan(taken.handover!.messagesTotal);
    expect(await s.opened(task.id)).toEqual([FIRST, LATER]);
    await s.restart({ sessionsGone: true });
    expect((await s.say(task.id, 'The agent lost its memory.')).handover).toBeDefined();
    expect(await s.opened(task.id)).toEqual([FIRST, LATER]);
    await s.service.updateChat({ taskId: task.id, fresh: true });
    await s.say(task.id, 'From the start.');
    expect(await s.opened(task.id)).toEqual([FIRST, LATER]);

    // A side chat has the main chat's files and its own. The main chat has none of a side chat's.
    const side = randomUUID();
    await s.ask(task.id, side, 'Beside it.', { settings: SETTINGS, attachmentDraftId: await s.draft(ASIDE) });
    expect((await s.opened(task.id)).sort()).toEqual([ASIDE, FIRST, LATER].sort());
    await s.service.updateChat({ taskId: task.id, chatId: side, fresh: true });
    await s.ask(task.id, side, 'Beside it, from the start.');
    expect(await s.opened(task.id)).toEqual([FIRST, LATER, ASIDE]);
    await s.say(task.id, 'Back to the first agent.', { settings: SETTINGS });
    expect(await s.opened(task.id)).toEqual([FIRST, LATER]);

    await s.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' });
    const review = await s.service.startReview({ taskId: task.id });
    await s.ended(task.id, review.id);
    expect(await s.opened(task.id)).toEqual([FIRST, LATER]);

    // A branch has only what was said until its answer, as files of its own that stay when the first chat goes.
    const branch = await s.service.branchChat({ taskId: task.id, runId: first.id });
    await s.say(branch.taskId, 'In the branch.');
    expect(await s.opened(branch.taskId)).toEqual([FIRST]);
    await s.service.deleteTask({ taskId: task.id, removeWorktree: false });
    await expect(fs.access(s.folderOf(task.id))).rejects.toThrow('ENOENT');
    await s.restart({ sessionsGone: true });
    await s.say(branch.taskId, 'The branch lost its memory too.');
    expect(await s.opened(branch.taskId)).toEqual([FIRST]);
  }, TIMEOUT);

  it('stay where a chat becomes a task, and where the chat that a branch came from is gone before its first word', async () => {
    const s = await chats(kind);
    const talk = await s.service.startTalk({ id: randomUUID(), repositoryId: s.repositoryId, text: '[agent-test:answer] Look at this.', settings: SETTINGS, attachmentDraftId: await s.draft(FIRST) });
    await vi.waitFor(async () => expect((await s.service.getTaskDetail(talk.taskId)).runs[0]?.status).toBe('COMPLETED'), { timeout: 30_000, interval: 25 });
    expect(await s.opened(talk.taskId)).toEqual([FIRST]);
    await s.service.makeTalkTask({ taskId: talk.taskId });
    const worked = await s.say(talk.taskId, 'Now do it.', { settings: SETTINGS });
    const named = await s.opened(talk.taskId);
    // A copied memory holds the path, which stays the same.
    expect(named).toEqual('copiesSessions' in kind ? [] : [FIRST]);

    const branch = await s.service.branchChat({ taskId: talk.taskId, runId: worked.id });
    await s.service.deleteTask({ taskId: talk.taskId, removeWorktree: true });
    await s.say(branch.taskId, 'The other chat is gone.');
    expect(await s.opened(branch.taskId)).toEqual([FIRST]);
  }, TIMEOUT);
});
