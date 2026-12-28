import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SendChatMessageRequest } from '../../shared/chat';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { createScriptedAgentRuntimeFixture, TaskMonkiScenarioRegistry, type TaskMonkiScenario } from '../../testSupport/taskMonkiScenario';
import { AgentProviderSessionMissingError } from '../agent/AgentRuntimeAdapter';
import { TaskManagerService } from './TaskManagerService';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

const TIMEOUT = 25_000;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function running(prompt = 'Add a parser.') {
  const s = await scenarios.create({ name: 'chat-recovery' });
  const task = await s.createTask({ prompt });
  const run = await sendTurn(s.service, { taskId: task.id });
  const detail = () => s.store.getTaskDetail(task.id);
  return {
    ...s, task, run, detail,
    files: (...names: string[]) => draftOf(s.service, names),
    send: (text: string, rest: Partial<SendChatMessageRequest> = {}) => s.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text, ...rest }),
    settled: (id: string) => settledMessage(s.service, task.id, id),
    /** The words and the files' names of each turn that reached the agent. */
    turns: () => s.agent.startedTurns.map((turn) => [turn.prompt, ...(turn.attachments ?? []).map((file) => file.displayName)])
  };
}

/** Files that wait in a composer: each holds its own name, an image holds one pixel. */
async function draftOf(service: TaskMonkiScenario['service'], names: string[]): Promise<string> {
  const bytes = (name: string) => Uint8Array.from(name.endsWith('.png') ? Buffer.from(PNG, 'base64') : Buffer.from(`${name}\n`)).buffer;
  return (await service.stageTaskAttachmentBatch({
    attachments: names.map((displayName) => ({ clientToken: randomUUID(), displayName, bytes: bytes(displayName) }))
  })).id;
}

/** The app opened again on the same profile. */
async function restarted(s: Pick<TaskMonkiScenario, 'service' | 'persistence' | 'repositoryPath' | 'worktreeRoot'>) {
  await s.service.shutdown();
  await s.persistence.close();
  const persistence = await openTestPersistence(s.persistence.paths.profileRoot);
  const runtime = createScriptedAgentRuntimeFixture(persistence);
  const service = new TaskManagerService(persistence.tasks, s.repositoryPath, undefined, { ...runtime.serviceOptions, worktreeRoot: s.worktreeRoot });
  await service.init();
  return { service, agent: runtime.adapter, close: async () => { await service.shutdown(); await persistence.close(); } };
}

describe('the files of a chat’s messages', () => {
  it('go with the message they were added to, once, and with no other', async () => {
    const s = await running();
    const attachmentDraftId = await s.files('queued.txt');
    const request = { taskId: s.task.id, id: randomUUID(), text: 'Read the file.', delivery: 'AFTER_TURN' as const, attachmentDraftId };
    const queued = await s.service.sendChatMessage(request);
    expect(await s.service.sendChatMessage(request)).toMatchObject({ id: queued.id, attachmentIds: queued.attachmentIds });
    const after = await s.send('And go on.', { delivery: 'AFTER_TURN' });
    expect((await s.store.getRun(s.run.id))?.attachmentSelection).toEqual([]);
    await s.completeRun(s.run.id);
    await s.completeRun((await s.settled(queued.id)).runId!);
    await s.settled(after.id);
    expect(s.turns()).toEqual([['Add a parser.'], ['Read the file.', 'queued.txt'], ['And go on.']]);
  }, TIMEOUT);

  it('leave the disk with the last message that names them, and nothing else does', async () => {
    const s = await running();
    const folder = await s.store.taskFilesFolder(s.task.id);
    const names = async () => {
      const files = (await s.detail()).attachments;
      expect((await fs.readdir(folder).catch(() => [])).map((file) => path.parse(file).name).sort()).toEqual(files.map((file) => file.id).sort());
      return files.map((file) => file.displayName).sort();
    };
    const taken = await s.send('Read both.', { delivery: 'AFTER_TURN', attachmentDraftId: await s.files('kept.txt', 'taken back.txt') });
    const removed = await s.send('And this.', { delivery: 'AFTER_TURN', attachmentDraftId: await s.files('removed.txt') });
    expect(await names()).toEqual(['kept.txt', 'removed.txt', 'taken back.txt']);
    await s.service.editChatMessage({ taskId: s.task.id, id: removed.id });
    await s.service.editChatMessage({ taskId: s.task.id, id: taken.id, text: 'Read it.', attachmentIds: [taken.attachmentIds![0]!] });
    expect(await names()).toEqual(['kept.txt']);

    const chatId = randomUUID();
    const asked = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId, side: 'SIDE', id: randomUUID(), text: 'What is in it?', attachmentDraftId: await s.files('aside.txt') });
    await s.completeRun((await s.settled(asked.id)).runId!);
    expect(await names()).toEqual(['aside.txt', 'kept.txt']);
    const unsent = await s.files('unsent.txt');
    await s.service.updateChat({ taskId: s.task.id, chatId, draft: 'And', draftAttachmentId: unsent });
    await s.service.removeChat({ taskId: s.task.id, chatId });
    expect(await names()).toEqual(['kept.txt']);
    await expect(s.store.listAttachmentDraft(unsent)).rejects.toMatchObject({ code: 'ATTACHMENT_DRAFT_NOT_FOUND' });

    // What the agent got stays, also in an older version of the chat.
    await s.completeRun(s.run.id);
    const read = await s.settled(taken.id);
    await s.completeRun(read.runId!);
    await s.service.goBackInChat({ taskId: s.task.id, messageId: taken.id, id: randomUUID(), text: 'Without a file.' });
    expect(await names()).toEqual(['kept.txt']);
  }, TIMEOUT);

  it('come with a task until its first message has them, which then decides about them', async () => {
    const s = await scenarios.create({ name: 'chat-files-goal' });
    const task = await s.service.createTask({
      title: 'With files', prompt: 'Read them.', repositoryId: s.repositoryId, creationToken: 'chat-recovery-files-0002',
      agentSettings: { model: 'scenario-model', reasoningEffort: 'low' }, attachmentDraftId: await draftOf(s.service, ['goal.txt', 'wrong.txt'])
    });
    const names = async () => (await s.store.getTaskDetail(task.id)).attachments.map((file) => file.displayName);
    await s.service.updateChat({ taskId: task.id, draft: 'Not sent yet' });
    // What another chat's agent writes there is not the person's first message, and leaves them where they are.
    await s.store.updateChat(task.id, task.id, ({ messages }) => {
      const now = new Date().toISOString();
      messages.push({ id: randomUUID(), chatId: task.id, taskId: task.id, order: 1, text: 'By the way.', sender: { chatId: randomUUID(), title: 'Other' }, delivery: 'NEXT_STEP', state: 'NOT_SENT', createdAt: now, updatedAt: now });
    });
    expect(await names()).toEqual(['goal.txt', 'wrong.txt']);
    vi.spyOn(s.agent, 'startTurn').mockRejectedValueOnce(new Error('The agent did not start.'));
    const first = await s.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Read them.' });
    expect(await settledMessage(s.service, task.id, first.id)).toMatchObject({ state: 'NOT_SENT', attachmentIds: task.initialAttachmentIds });
    await s.service.editChatMessage({ taskId: task.id, id: first.id, text: 'Read it.', attachmentIds: [task.initialAttachmentIds![0]!] });
    expect(await names()).toEqual(['goal.txt']);
    expect((await s.store.getTask(task.id))!.initialAttachmentIds).toEqual([task.initialAttachmentIds![0]]);
  }, TIMEOUT);

  it('are refused past the limit before anything is stored, with the task’s own counted in its first message', async () => {
    const s = await scenarios.create({ name: 'chat-files-limit' });
    const task = await s.service.createTask({
      title: 'With a file', prompt: 'Read it.', repositoryId: s.repositoryId, creationToken: 'chat-recovery-files-0001',
      agentSettings: { model: 'scenario-model', reasoningEffort: 'low' }, attachmentDraftId: await draftOf(s.service, ['goal.txt'])
    });
    const ten = await draftOf(s.service, Array.from({ length: 10 }, (_, index) => `context-${index}.txt`));
    await expect(sendTurn(s.service, { taskId: task.id, attachmentDraftId: ten })).rejects.toThrow('A message can carry 10 files');
    expect((await s.store.getTaskDetail(task.id)).chatMessages).toEqual([]);
    expect((await s.store.listAttachmentDraft(ten)).attachments).toHaveLength(10);

    const first = await sendTurn(s.service, { taskId: task.id });
    await s.completeRun(first.id);
    // The agent has it now: the next turn does not carry it again.
    await sendTurn(s.service, { taskId: task.id, text: 'Go on.' });
    expect(s.agent.startedTurns.map((turn) => turn.attachments?.map((file) => file.displayName) ?? [])).toEqual([['goal.txt'], []]);
  }, TIMEOUT);

  it('stay with a message that its model could not take, and go out when it is sent again', async () => {
    const s = await running();
    await s.completeRun(s.run.id);
    const [model] = await s.agent.listModels();
    const models = vi.spyOn(s.agent, 'listModels').mockResolvedValue([{ ...model!, inputModalities: ['text'] }]);
    const sent = await s.send('Match this.', { attachmentDraftId: await s.files('screen.png') });
    const refused = await s.settled(sent.id);
    expect(refused).toMatchObject({ state: 'NOT_SENT', text: 'Match this.', detail: expect.stringContaining('does not accept image attachments') });
    expect(s.turns()).toHaveLength(1);

    models.mockRestore();
    await s.service.resendChatMessage({ taskId: s.task.id, id: sent.id });
    expect(await s.settled(sent.id)).toMatchObject({ state: 'READ', attachmentIds: refused.attachmentIds });
    expect(s.turns().slice(1)).toEqual([['Match this.', 'screen.png']]);
  }, TIMEOUT);
});

describe('a start that fails', () => {
  it('keeps the words, holds what waits behind them, and sends each once when the person says so', async () => {
    const s = await running();
    await s.completeRun(s.run.id);
    let fail!: (error: Error) => void;
    vi.spyOn(s.agent, 'resolveExecution').mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = await s.send('Round the total.');
    const second = await s.send('Then round the tax.', { delivery: 'AFTER_TURN' });
    // The turn starts after the last one's Git evidence, which takes about a second on a busy machine.
    await vi.waitFor(() => expect(fail).toBeDefined(), { timeout: 15_000 });
    fail(new Error('The model list cannot be read now.'));
    expect(await s.settled(first.id)).toMatchObject({ state: 'NOT_SENT', detail: 'The model list cannot be read now.' });
    expect(await s.settled(second.id)).toMatchObject({ state: 'WAITING', held: true });
    expect((await s.detail()).chats[0]!.pause).toMatchObject({ cause: 'FAILED', detail: 'The model list cannot be read now.' });
    expect(s.turns()).toHaveLength(1);

    await s.service.resendChatMessage({ taskId: s.task.id, id: first.id });
    const again = await s.settled(first.id);
    expect(again.state).toBe('READ');
    await s.completeRun(again.runId!);
    await s.service.resumeChat({ taskId: s.task.id });
    expect((await s.settled(second.id)).state).toBe('READ');
    expect(s.turns()).toEqual([['Add a parser.'], ['Round the total.'], ['Then round the tax.']]);
  }, TIMEOUT);

  it('never sends words again by itself that the agent may have, and goes on once the person ended that turn', async () => {
    const s = await running();
    await s.completeRun(s.run.id);
    s.agent.ambiguousStart = true;
    const unsure = await s.send('Continue with exactly this.');
    expect((await s.settled(unsure.id)).state).toBe('NOT_KNOWN');
    const waiting = await s.send('And this.');
    s.agent.ambiguousStart = false;
    expect(await s.service.sendChatMessage({ taskId: s.task.id, id: unsure.id, text: unsure.text })).toMatchObject({ state: 'NOT_KNOWN' });
    expect((await s.detail()).chatMessages.find((message) => message.id === waiting.id)?.state).toBe('WAITING');
    expect(s.turns()).toHaveLength(2);

    await s.service.stopChat({ taskId: s.task.id });
    await s.service.resumeChat({ taskId: s.task.id });
    expect((await s.settled(waiting.id)).state).toBe('READ');
    expect(s.turns().at(-1)).toEqual(['And this.']);
    expect((await s.detail()).chatMessages.find((message) => message.id === unsure.id)?.state).toBe('NOT_KNOWN');
  }, TIMEOUT);
});

describe('a session that is gone', () => {
  it('is replaced by one that gets the rules and what was said: the words, a joined message and the person’s answers, and nothing that waits', async () => {
    const s = await running('Build a staff inventory page.');
    const joined = await s.send('Use French labels.');
    await vi.waitFor(() => expect(s.agent.steeredTurns).toHaveLength(1));
    const server = await s.runtimeStore.createAgentServer({ runtimeId: s.run.runtimeId, runtimeKind: 'APP_SERVER', transport: 'STDIO', executable: 'scenario', argv: [] });
    await s.transitionRun(s.run.id, { status: 'RUNNING', serverInstanceId: server.id });
    const question = await s.taskRuntime.createInteractionRequest({
      runtimeId: s.run.runtimeId, serverInstanceId: server.id, providerRequestId: 1,
      taskId: s.task.id, iterationId: s.run.iterationId, runId: s.run.id, sessionId: s.run.sessionId,
      type: 'USER_INPUT', request: { questions: [{ id: 'stock', header: 'Stock', question: 'Which stock should be shown?', isOther: true, isSecret: false }] },
      allowedActions: ['ANSWER'], policyWarnings: [], requestRawMessage: await s.runtimeStore.appendProtocolMessage(server.id, 'INBOUND', '{"id":1}')
    }, 'stock-question');
    await s.taskRuntime.transitionInteractionRequest(question.id, 'PENDING', {
      status: 'STALE', respondedAt: new Date().toISOString(),
      decision: { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { stock: ['Only the Vienna warehouse.'] } }
    }, 'stock-answer');
    await s.transitionRun(s.run.id, { status: 'RUNNING' });
    await s.editWorktree(s.task.id);
    await s.completeRun(s.run.id, 'The page shows the stock.');
    expect((await s.settled(joined.id)).state).toBe('READ');

    vi.spyOn(s.agent, 'startTurn').mockRejectedValueOnce(new AgentProviderSessionMissingError('turn/start', 'No such session.'));
    const next = await s.send('Now add a filter.');
    const unsent = await s.send('UNSENT: a storefront.', { delivery: 'AFTER_TURN' });
    const read = await s.settled(next.id);
    const run = (await s.store.getRun(read.runId!))!;
    expect(run.sessionId).not.toBe(s.run.sessionId);
    expect(run.handover).toMatchObject({ messages: 3, messagesTotal: 3, answers: 1, answersTotal: 1 });
    const { standingRules } = (await s.taskRuntime.getAgentSession(run.sessionId))!;
    expect(standingRules).toBe((await s.taskRuntime.getAgentSession(s.run.sessionId))!.standingRules);
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt.startsWith('Now add a filter.\n\n[From Task Monki: ')).toBe(true);
    for (const said of ['Build a staff inventory page.', 'Use French labels.', 'Answer: Only the Vienna warehouse.', 'The page shows the stock.', 'Now add a filter.']) {
      expect(prompt.split(said), said).toHaveLength(2);
    }
    expect(prompt).not.toContain('UNSENT');

    // A reviewer is in no chat, and gets what the person said about the task.
    await s.service.editChatMessage({ taskId: s.task.id, id: unsent.id });
    await s.completeRun(run.id);
    const review = await s.service.startReview({ taskId: s.task.id, runId: run.id });
    const reviewPrompt = await s.runtimeStore.readArtifact(review.promptArtifactId);
    for (const said of ['Use French labels.', 'Only the Vienna warehouse.', 'Now add a filter.']) expect(reviewPrompt).toContain(said);
    expect(reviewPrompt).not.toContain('UNSENT');
  }, TIMEOUT);
});

describe('a chat after the app was closed', () => {
  it('starts nothing by itself, keeps every word and file, and does not claim that a joined message was read', async () => {
    const s = await running();
    const joined = await s.send('Keep the old name.');
    await vi.waitFor(() => expect(s.agent.steeredTurns).toHaveLength(1));
    const waiting = await s.send('Read the file.', { delivery: 'AFTER_TURN', attachmentDraftId: await s.files('queued.txt') });
    const draftAttachmentId = await s.files('draft.txt');
    await s.service.updateChat({ taskId: s.task.id, draft: 'An unfinished thought.', draftAttachmentId });

    const app = await restarted(s);
    try {
      const detail = await app.service.getTaskDetail(s.task.id);
      const [chat] = detail.chats;
      expect(chat).toMatchObject({ draft: 'An unfinished thought.', draftAttachmentId, pause: { cause: 'APP_CLOSED' } });
      expect(detail.chatDrafts[s.task.id]?.attachments.map((file) => file.displayName)).toEqual(['draft.txt']);
      const message = (id: string) => detail.chatMessages.find((item) => item.id === id);
      expect(message(joined.id)).toMatchObject({ state: 'NOT_KNOWN', text: 'Keep the old name.' });
      expect(message(waiting.id)).toMatchObject({ state: 'WAITING', held: true, attachmentIds: waiting.attachmentIds });
      expect(app.agent.startedTurns).toEqual([]);

      await app.service.editChatMessage({ taskId: s.task.id, id: waiting.id, text: 'Read the kept file.', expected: 'Read the file.' });
      await app.service.stopChat({ taskId: s.task.id });
      await app.service.resumeChat({ taskId: s.task.id });
      expect((await settledMessage(app.service, s.task.id, waiting.id)).state).toBe('READ');
      expect(app.agent.startedTurns).toHaveLength(1);
      expect(app.agent.startedTurns[0]!.prompt).toContain('Read the kept file.');
      const [file] = app.agent.startedTurns[0]!.attachments!;
      expect(file!.displayName).toBe('queued.txt');
      expect(await fs.readFile(file!.path, 'utf8')).toBe('queued.txt\n');
    } finally {
      await app.close();
    }
  }, TIMEOUT);
});

describe('a turn that was recorded and never began when the app went', () => {
  it('is over at the next start, and its message goes out once when the person says so', async () => {
    const s = await scenarios.create({ name: 'chat-never-began' });
    const task = await s.createTask({ prompt: 'Add a parser.' });
    let go = () => undefined as void;
    vi.spyOn(s.agent, 'createSession').mockImplementation(async () => { await new Promise<void>((resolve) => { go = resolve; }); throw new Error('The app went.'); });
    const sent = await s.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Add a parser.' });
    await vi.waitFor(async () => expect((await s.store.getTaskDetail(task.id)).runs).toMatchObject([{ status: 'QUEUED' }]), 10_000);

    // What the disk had at this moment, and nothing that the running app does on its way out.
    const profile = `${s.persistence.paths.profileRoot}-after`;
    await fs.cp(s.persistence.paths.profileRoot, profile, { recursive: true, filter: (file) => !file.includes('owner.lock') });
    go();
    await s.service.shutdown();
    await s.persistence.close();
    const app = await restarted({ ...s, service: { shutdown: async () => undefined } as TaskMonkiScenario['service'], persistence: { close: async () => undefined, paths: { ...s.persistence.paths, profileRoot: profile } } as TaskMonkiScenario['persistence'] });
    try {
      const detail = await app.service.getTaskDetail(task.id);
      expect(detail.runs).toMatchObject([{ status: 'FAILED', terminalReason: 'Task Monki closed during this turn.' }]);
      expect(detail.chats[0]!.pause).toMatchObject({ cause: 'APP_CLOSED' });
      expect(detail.chatMessages).toMatchObject([{ id: sent.id, state: 'WAITING', held: true }]);
      expect(app.agent.startedTurns).toEqual([]);

      // At once, while Git still looks at the folder of the turn that is over.
      await app.service.resumeChat({ taskId: task.id });
      expect((await settledMessage(app.service, task.id, sent.id)).state).toBe('READ');
      expect(app.agent.startedTurns.map((turn) => turn.prompt.split('Add a parser.').length - 1)).toEqual([1]);
    } finally {
      await app.close();
    }
  }, TIMEOUT);
});

describe('the agent warmed ahead of a message', () => {
  // The person's next message pays no cold start, and no session loads twice in one process.
  it('is warmed only while no turn runs, and a message sent meanwhile starts after it', async () => {
    const s = await running();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const warmSession = vi.fn(async () => { await held; return true; });
    Object.assign(s.agent, { warmSession });
    await s.service.warmTask({ taskId: s.task.id });
    expect(warmSession).not.toHaveBeenCalled();

    await s.completeRun(s.run.id);
    await s.waitForSnapshot((state) => Boolean(state.runs[0]?.afterGitSnapshotId));
    const warming = s.service.warmTask({ taskId: s.task.id });
    await vi.waitFor(() => expect(warmSession).toHaveBeenCalledWith(s.run.sessionId));
    const sent = await s.send('Round the total.');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(s.turns()).toHaveLength(1);
    release();
    await warming;
    const run = (await s.store.getRun((await s.settled(sent.id)).runId!))!;
    expect(run.sessionId).toBe(s.run.sessionId);
    expect(warmSession).toHaveBeenCalledTimes(1);
  }, TIMEOUT);
});

it('takes an archived task back to where it was with the next message', async () => {
  const s = await running();
  await s.editWorktree(s.task.id);
  await s.completeRun(s.run.id);
  await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
  await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
  await sendTurn(s.service, { taskId: s.task.id, text: 'Why this file?' });
  expect((await s.detail()).task.workflowPhase).toBe('REVIEW');
  expect(s.turns().at(-1)).toEqual(['Why this file?']);
}, TIMEOUT);
