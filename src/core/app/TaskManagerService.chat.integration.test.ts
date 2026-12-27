import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AskSubject } from '../../shared/chat';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import type { AgentOrchestrator } from '../agent/AgentOrchestrator';
import { AgentMutationAmbiguousError } from '../agent/AgentRuntimeAdapter';
import { ANTIGRAVITY_ACP_PROFILE } from '../agent/acp/AcpRuntimeProfiles';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

async function started(prompt = 'Add a parser.') {
  const s = await scenarios.create({ name: 'chat' });
  const task = await s.createTask({ prompt });
  const run = await sendTurn(s.service, { taskId: task.id });
  const detail = () => s.store.getTaskDetail(task.id);
  const send = (text: string, rest = {}) => s.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text, ...rest });
  const worktree = (await s.store.getCurrentWorktree(task.id))!;
  const change = (name: string, text: string) => fs.writeFile(path.join(worktree.worktreePath, name), text);
  const message = async (id: string) => (await detail()).chatMessages.find((item) => item.id === id)!;
  return { ...s, task, run, detail, send, worktree, change, message };
}

const TIMEOUT = 25_000;

describe('A task’s chat', () => {
  it('makes the worktree at the first message, gives the rules once, and sends each message as it was written', async () => {
    const s = await started();
    expect(s.worktree.status).toBe('PRESENT');
    expect(s.agent.startedTurns[0]!.prompt).toBe('Add a parser.');
    const session = (await s.detail()).agentSessions[0]!;
    expect(session.standingRules).toContain(s.worktree.worktreePath);
    expect(session.standingRules).toContain('Do not commit');
    await s.completeRun(s.run.id);
    const next = await sendTurn(s.service, { taskId: s.task.id, text: '/compact keep the API' });
    expect(s.agent.startedTurns[1]!.prompt).toBe('/compact keep the API');
    expect(next).toMatchObject({ mode: 'FOLLOW_UP', sessionId: s.run.sessionId, chatId: s.task.id, continuedFromRunId: s.run.id });
  }, TIMEOUT);

  it('offers to shorten the memory between turns, and does it once, however often it is asked meanwhile', async () => {
    const s = await started();
    Object.assign(s.agent, { listCommands: async () => [{ name: 'compact', description: 'Free up context by summarizing the conversation so far' }] });
    const offered = async () => (await s.service.listChatCommands({ taskId: s.task.id })).find((command) => command.name === 'compact');
    // The first turn still works.
    expect(await offered()).toBeUndefined();
    await s.completeRun(s.run.id);
    expect(await offered()).toEqual({ name: 'compact', description: 'Shorten its memory' });

    // Two presses at once, and one more while it runs.
    const [first, second] = await Promise.all([s.send('/compact'), s.send('/compact')]);
    expect(second.id).toBe(first.id);
    const { runId } = await settledMessage(s.service, s.task.id, first.id);
    expect((await s.send('/compact')).id).toBe(first.id);
    expect(await offered()).toBeUndefined();
    await s.completeRun(runId!);
    expect((await s.detail()).chatMessages.filter((message) => message.text === '/compact')).toHaveLength(1);
    expect(s.agent.startedTurns.map((turn) => turn.prompt)).toEqual(['Add a parser.', '/compact']);

    // Later it can be shortened again.
    const later = await s.send('/compact');
    expect(later.id).not.toBe(first.id);
  }, TIMEOUT);

  it('counts what each turn changed, and moves the task only when files change', async () => {
    const s = await started();
    await s.change('parser.ts', 'one\ntwo\n');
    await s.completeRun(s.run.id);
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
    expect((await s.detail()).runs[0]!.changes).toMatchObject({ files: 1, additions: 2, deletions: 0 });

    // A question about the work is answered without moving it.
    const question = await sendTurn(s.service, { taskId: s.task.id, text: 'Why two lines?' });
    expect((await s.detail()).task.workflowPhase).toBe('REVIEW');
    await s.completeRun(question.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === question.id)?.afterGitSnapshotId));
    expect((await s.detail()).task.workflowPhase).toBe('REVIEW');
    expect((await s.detail()).runs.find((run) => run.id === question.id)!.changes).toMatchObject({ files: 0 });

    const edit = await sendTurn(s.service, { taskId: s.task.id, text: 'Rename it.' });
    await s.change('parser.ts', 'one\nthree\n');
    s.events.emit({ type: 'run.activity', taskId: s.task.id, runId: edit.id, payload: {}, at: new Date().toISOString() });
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'IN_PROGRESS');
    expect((await s.detail()).runs.find((run) => run.id === edit.id)!.changes).toMatchObject({ files: 1, additions: 1, deletions: 1 });
    await s.completeRun(edit.id);
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
  }, TIMEOUT);

  it('is no error when a turn changes nothing, and goes on with what waits', async () => {
    const s = await started('What does this repository do?');
    const waiting = await s.send('And who wrote it?', { delivery: 'AFTER_TURN' });
    expect((await s.message(waiting.id)).state).toBe('WAITING');
    await s.completeRun(s.run.id);
    const second = await settledMessage(s.service, s.task.id, waiting.id);
    expect(second.state).toBe('READ');
    expect((await s.detail()).task).toMatchObject({ workflowPhase: 'IN_PROGRESS' });
  }, TIMEOUT);

  it('gives a message to the running turn, and starts the next turn with one that came too late', async () => {
    const s = await started();
    const joined = await s.send('Keep the old name.');
    await s.waitForSnapshot((state) => state.chatMessages.some((item) => item.id === joined.id && item.state === 'HANDED_OVER'));
    expect(s.agent.steeredTurns).toEqual([expect.objectContaining({ prompt: 'Keep the old name.', clientMessageId: joined.id })]);
    vi.spyOn(s.agent, 'steerTurn').mockRejectedValue(new Error('The turn has ended.'));
    const late = await s.send('And test it.');
    await s.completeRun(s.run.id);
    expect(await settledMessage(s.service, s.task.id, late.id)).toMatchObject({ state: 'READ' });
    expect((await s.message(joined.id)).state).toBe('READ');
    expect(s.agent.startedTurns.at(-1)!.prompt).toBe('And test it.');
  }, TIMEOUT);

  it('calls a joined message read as soon as its agent names it, while the turn goes on', async () => {
    const s = await started();
    const joined = await s.send('Keep the old name.');
    await s.waitForSnapshot((state) => state.chatMessages.some((item) => item.id === joined.id && item.state === 'HANDED_OVER'));
    s.events.emit({
      type: 'chat.message.read', taskId: s.task.id, runId: s.run.id, payload: { chatId: s.task.id, messageId: joined.id }, at: new Date().toISOString()
    });
    await s.waitForSnapshot((state) => state.chatMessages.some((item) => item.id === joined.id && item.state === 'READ'));
    expect((await s.detail()).runs[0]!.status).toBe('RUNNING');
  }, TIMEOUT);

  it('does not know a message whose answer was lost, and sends it again only when the person asks', async () => {
    const s = await started();
    vi.spyOn(s.agent, 'steerTurn').mockRejectedValue(new AgentMutationAmbiguousError('turn/steer', 'Connection lost after send'));
    const unsure = await s.send('Change direction.');
    await s.waitForSnapshot((state) => state.chatMessages.some((item) => item.id === unsure.id && item.state === 'HANDED_OVER'));
    await s.service.stopChat({ taskId: s.task.id });
    expect((await settledMessage(s.service, s.task.id, unsure.id)).state).toBe('NOT_KNOWN');
    await s.service.resendChatMessage({ taskId: s.task.id, id: unsure.id });
    expect((await settledMessage(s.service, s.task.id, unsure.id)).state).toBe('READ');
  }, TIMEOUT);

  it('holds what waits on Stop, keeps new words in front, and sends the rest with one Resume', async () => {
    const s = await started();
    const first = await s.send('First.', { delivery: 'AFTER_TURN' });
    const second = await s.send('Second.', { delivery: 'AFTER_TURN' });
    await s.service.stopChat({ taskId: s.task.id });
    await s.waitForSnapshot((state) => state.runs[0]!.status === 'INTERRUPTED');
    expect((await s.detail()).chats[0]!.pause).toMatchObject({ cause: 'STOPPED' });
    const correction = await sendTurn(s.service, { taskId: s.task.id, text: 'Not like this.' });
    expect((await s.message(first.id)).held).toBe(true);
    await s.completeRun(correction.id);
    await s.service.resumeChat({ taskId: s.task.id });
    const run = (await settledMessage(s.service, s.task.id, first.id)).runId!;
    await s.completeRun(run);
    expect((await settledMessage(s.service, s.task.id, second.id)).state).toBe('READ');
  }, TIMEOUT);

  it('keeps the words of a refused start, and sends them once the cause is gone', async () => {
    const s = await started();
    await s.completeRun(s.run.id);
    s.agent.refuseNextTurn = 'SIGN_IN';
    const refused = await s.send('Go on.');
    const held = await settledMessage(s.service, s.task.id, refused.id);
    expect(held).toMatchObject({ text: 'Go on.', state: 'WAITING', held: true });
    expect((await s.detail()).chats[0]!.pause).toMatchObject({ cause: 'SIGNED_OUT' });
  }, TIMEOUT);

  it('does once what is asked twice after a lost answer: a change, a new try and a way back', async () => {
    const s = await started();
    const waiting = await s.send('Then lint.', { delivery: 'AFTER_TURN' });
    const change = { taskId: s.task.id, id: waiting.id, text: 'Then lint and build.', expected: 'Then lint.' };
    await s.service.editChatMessage(change);
    await s.service.editChatMessage(change);
    await s.service.resendChatMessage({ taskId: s.task.id, id: waiting.id });
    expect((await s.detail()).chatMessages.map((message) => [message.text, message.state])).toEqual([['Add a parser.', 'READ'], ['Then lint and build.', 'WAITING']]);
    await s.service.editChatMessage({ taskId: s.task.id, id: waiting.id });
    await s.completeRun(s.run.id);
    const [first] = (await s.detail()).chatMessages;
    const back = { taskId: s.task.id, messageId: first!.id, id: randomUUID(), text: 'Add a scanner.', restoreFiles: false };
    await s.service.goBackInChat(back);
    await s.service.goBackInChat(back);
    const { chats, chatMessages } = await s.detail();
    expect(chatMessages.filter((message) => !message.setAside).map((message) => message.text)).toEqual(['Add a scanner.']);
    expect(chats[0]!.versions).toHaveLength(1);
  }, TIMEOUT);

  it('goes on in a new session with the chat’s story when its agent lost it or the person clears it', async () => {
    const s = await started();
    await s.completeRun(s.run.id, 'I added the parser.');
    await s.service.updateChat({ taskId: s.task.id, fresh: true });
    const cleared = await sendTurn(s.service, { taskId: s.task.id, text: 'Now the tests.' });
    expect(cleared.sessionId).not.toBe(s.run.sessionId);
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt.startsWith('Now the tests.')).toBe(true);
    expect(prompt).toContain('The person cleared this chat');
    expect(prompt).not.toContain('I added the parser.');
    expect((await s.detail()).chats[0]!.fresh).toBeUndefined();
  }, TIMEOUT);

  it('starts agents up to the limit, counts none that waits for the person, and starts the next by itself', async () => {
    const s = await scenarios.create({ name: 'limit' });
    await s.service.updateAppSettings({ concurrentAgents: 1 });
    const [one, two] = [await s.createTask({ prompt: 'One.' }), await s.createTask({ prompt: 'Two.' })];
    const first = await sendTurn(s.service, { taskId: one.id });
    const waiting = await s.service.sendChatMessage({ taskId: two.id, id: randomUUID(), text: 'Two.' });
    await vi.waitFor(async () => expect(await s.service.readChatWaits({ taskId: two.id })).toEqual({ [waiting.id]: { kind: 'CAPACITY', working: 1 } }));
    await s.completeRun(first.id);
    expect((await settledMessage(s.service, two.id, waiting.id)).state).toBe('READ');
    // The person does not have to wait for a place: the third works beside the limit, and only this once.
    const three = await s.createTask({ prompt: 'Three.' });
    const now = await s.service.sendChatMessage({ taskId: three.id, id: randomUUID(), text: 'Three.' });
    await vi.waitFor(async () => expect(await s.service.readChatWaits({ taskId: three.id })).toEqual({ [now.id]: { kind: 'CAPACITY', working: 1 } }));
    await s.service.startChatNow({ taskId: three.id });
    const started = await settledMessage(s.service, three.id, now.id);
    expect(started.state).toBe('READ');
    await s.completeRun(started.runId!);
    const next = await s.service.sendChatMessage({ taskId: three.id, id: randomUUID(), text: 'And more.' });
    await vi.waitFor(async () => expect(await s.service.readChatWaits({ taskId: three.id })).toEqual({ [next.id]: { kind: 'CAPACITY', working: 1 } }));
  }, TIMEOUT);

  it('leaves an archived task closed when a place gets free', async () => {
    const s = await scenarios.create({ name: 'archived' });
    await s.service.updateAppSettings({ concurrentAgents: 1 });
    const [one, two] = [await s.createTask({ prompt: 'One.' }), await s.createTask({ prompt: 'Two.' })];
    const first = await sendTurn(s.service, { taskId: one.id });
    const waiting = await s.service.sendChatMessage({ taskId: two.id, id: randomUUID(), text: 'Two.' });
    await vi.waitFor(async () => expect(await s.service.readChatWaits({ taskId: two.id })).toEqual({ [waiting.id]: { kind: 'CAPACITY', working: 1 } }));
    await s.service.transitionTask({ taskId: two.id, toPhase: 'ARCHIVED' });
    await s.completeRun(first.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === first.id)?.afterGitSnapshotId));
    const detail = await s.store.getTaskDetail(two.id);
    expect(detail.task.workflowPhase).toBe('ARCHIVED');
    expect(detail.chatMessages[0]).toMatchObject({ state: 'WAITING', held: true });
  }, TIMEOUT);

  it('starts what waits as soon as the person allows more agents at once', async () => {
    const s = await scenarios.create({ name: 'more' });
    await s.service.updateAppSettings({ concurrentAgents: 1 });
    const [one, two] = [await s.createTask({ prompt: 'One.' }), await s.createTask({ prompt: 'Two.' })];
    await sendTurn(s.service, { taskId: one.id });
    const waiting = await s.service.sendChatMessage({ taskId: two.id, id: randomUUID(), text: 'Two.' });
    await vi.waitFor(async () => expect(await s.service.readChatWaits({ taskId: two.id })).toEqual({ [waiting.id]: { kind: 'CAPACITY', working: 1 } }));
    await s.service.updateAppSettings({ concurrentAgents: 2 });
    expect((await settledMessage(s.service, two.id, waiting.id)).state).toBe('READ');
  }, TIMEOUT);

  it('gives words to the running turn only while the person keeps its agent, model, effort and access', async () => {
    const s = await started();
    const choose = async (change: object) => {
      const { chats, runs } = await s.detail();
      const run = runs.find((item) => item.id === s.run.id)!;
      await s.service.updateChat({ taskId: s.task.id, settings: { ...run.requestedSettings, ...chats[0]!.settings, ...change } });
    };
    await choose({ reasoningEffort: 'high' });
    const later = await s.send('With more thought.');
    expect(await s.service.readChatWaits({ taskId: s.task.id })).toEqual({ [later.id]: { kind: 'AFTER_TURN' } });
    expect(s.agent.steeredTurns).toHaveLength(0);
    await s.completeRun(s.run.id);
    const opened = await settledMessage(s.service, s.task.id, later.id);
    const run = (await s.detail()).runs.find((item) => item.id === opened.runId)!;
    expect(run.requestedSettings.reasoningEffort).toBe('high');
    // The turn has the choice now, so the next words join it.
    await s.send('And this.');
    await vi.waitFor(() => expect(s.agent.steeredTurns).toHaveLength(1));
  }, TIMEOUT);
});

describe('A side chat', () => {
  it('answers from a copy of the files while the main agent works, again and again in one session', async () => {
    const s = await started();
    await s.change('parser.ts', 'half done\n');
    const chatId = randomUUID();
    const ask = async (text: string) => {
      const sent = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId, side: 'SIDE', id: randomUUID(), text });
      return settledMessage(s.service, s.task.id, sent.id);
    };
    const first = await ask('Why a parser?');
    expect(first.detail).toBeUndefined();
    const run = (await s.detail()).runs.find((item) => item.id === first.runId)!;
    expect(run).toMatchObject({ mode: 'SIDE_QUESTION', chatId, requestedSettings: { sandbox: 'READ_ONLY', approvalPolicy: 'never' } });
    const session = (await s.detail()).agentSessions.find((item) => item.id === run.sessionId)!;
    expect(session.worktreePath).not.toBe(s.worktree.worktreePath);
    expect(await fs.readFile(path.join(session.worktreePath, 'parser.ts'), 'utf8')).toBe('half done\n');
    expect(s.agent.startedTurns.at(-1)!.prompt).toContain('Add a parser.');
    await s.completeRun(run.id, 'Because of the format.');
    const second = await ask('And why now?');
    expect((await s.detail()).runs.find((item) => item.id === second.runId)!.sessionId).toBe(run.sessionId);
    expect(s.agent.startedTurns.at(-1)!.prompt).toBe('And why now?');
    // A second side chat has files of its own, and the first keeps those it reads.
    const other = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId: randomUUID(), side: 'SIDE', id: randomUUID(), text: 'Which file?' });
    const beside = await settledMessage(s.service, s.task.id, other.id);
    expect(beside.state).toBe('READ');
    const folders = (await s.detail()).agentSessions.filter((item) => item.role === 'SIDE').map((item) => item.worktreePath);
    expect(new Set(folders).size).toBe(2);
    for (const folder of folders) expect(await fs.readFile(path.join(folder, 'parser.ts'), 'utf8')).toBe('half done\n');
    await s.completeRun(beside.runId!);
    // The main chat never stopped, and its task did not move.
    expect((await s.detail()).runs.find((item) => item.id === s.run.id)!.status).toBe('RUNNING');
    expect((await s.detail()).task.currentRunId).toBe(s.run.id);
    await s.completeRun(second.runId!, 'Because you asked.');
    await s.service.removeChat({ taskId: s.task.id, chatId });
    expect((await s.detail()).chats.map((chat) => chat.id)).toEqual([s.task.id, beside.chatId]);
    await expect(fs.access(session.worktreePath)).rejects.toThrow();
  }, TIMEOUT);

  it('is answered by the default agent where the task\'s own agent only works on tasks', async () => {
    const s = await scenarios.create({ name: 'tasks-only', tasksOnlyAgent: true });
    const task = await s.createTask({ agentSettings: { runtimeId: ANTIGRAVITY_ACP_PROFILE.descriptor.id, model: 'scenario-model' } });
    expect(task.runtimeId).toBe(ANTIGRAVITY_ACP_PROFILE.descriptor.id);
    const chatId = randomUUID();
    const ask = async (text: string) => {
      const sent = await s.service.sendSideChatMessage({ taskId: task.id, chatId, side: 'SIDE', id: randomUUID(), text });
      const read = await settledMessage(s.service, task.id, sent.id);
      expect(read.state).toBe('READ');
      return (await s.store.getTaskDetail(task.id)).runs.find((run) => run.id === read.runId)!;
    };
    const first = await ask('What is here?');
    expect(first).toMatchObject({ mode: 'SIDE_QUESTION', runtimeId: 'codex' });
    await s.completeRun(first.id, 'A parser.');
    // The next question stays with the agent that answered, in its session.
    expect(await ask('And where?')).toMatchObject({ runtimeId: 'codex', sessionId: first.sessionId });
    // The task keeps its own agent.
    expect((await s.store.getTaskDetail(task.id)).task.runtimeId).toBe(ANTIGRAVITY_ACP_PROFILE.descriptor.id);
  }, TIMEOUT);

  it('gets what the question is about beside the words, or says that it is gone', async () => {
    const s = await started();
    await s.change('parser.ts', 'export const parse = 1;\n');
    await s.service.refreshEvidence({ taskId: s.task.id });
    const ask = async (text: string, subject: AskSubject) => {
      const sent = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId: randomUUID(), side: 'SIDE', id: randomUUID(), text, subject });
      return settledMessage(s.service, s.task.id, sent.id);
    };
    expect(await ask('Why this file?', { kind: 'FILE', path: 'parser.ts' })).toMatchObject({ state: 'READ', subject: { kind: 'FILE', path: 'parser.ts' } });
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt.startsWith('Why this file?\n\n[From Task Monki: the person asks about something in the app.')).toBe(true);
    expect(prompt).toContain('+export const parse = 1;');
    expect(await ask('And this thread?', { kind: 'THREAD', discussionId: 'gone' }))
      .toMatchObject({ state: 'NOT_SENT', detail: 'This discussion is no longer part of the pull request.' });
    await expect(ask('Which lines?', { kind: 'LINES', path: 'parser.ts', side: 'NEW', line: 3, endLine: 2 })).rejects.toThrow('Ask about a valid');
  }, TIMEOUT);

  it('reads only a copy that Task Monki made, which goes with its task', async () => {
    const s = await started();
    const sent = await s.service.sendSideChatMessage({ taskId: s.task.id, chatId: randomUUID(), side: 'SIDE', id: randomUUID(), text: 'Why?' });
    const run = (await s.store.getRun((await settledMessage(s.service, s.task.id, sent.id)).runId!))!;
    const copy = (await s.taskRuntime.getAgentSession(run.sessionId))!.worktreePath;

    // A folder laid out like a copy, outside the profile's own.
    const foreign = path.join(s.rootDir, 'elsewhere', s.task.id, randomUUID());
    await fs.mkdir(foreign, { recursive: true });
    const { agents } = s.service as unknown as { agents: AgentOrchestrator };
    await expect(agents.startTurn({
      task: s.task, iteration: (await s.store.getCurrentIteration(s.task.id))!, worktree: s.worktree, role: 'SIDE', mode: 'SIDE_QUESTION',
      createSessionId: randomUUID(), settings: s.task.agentSettings, prompt: 'What is here?', copyPath: foreign
    })).rejects.toThrow('only a Task Monki copy');

    await s.completeRun(run.id);
    await s.completeRun(s.run.id);
    await s.waitForSnapshot((state) => state.runs.every((item) => item.status === 'COMPLETED'));
    await fs.access(copy);
    await s.service.deleteTask({ taskId: s.task.id });
    await expect(fs.access(copy)).rejects.toThrow();
    expect((await fs.stat(s.worktree.worktreePath)).isDirectory()).toBe(true);
  }, TIMEOUT);
});
