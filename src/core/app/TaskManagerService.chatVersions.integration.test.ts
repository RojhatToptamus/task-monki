import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import type { CreateAgentSession, ForkAgentSession } from '../agent/AgentRuntimeAdapter';
import type { ChatLinks } from '../chat/ChatLinks';
import { git } from '../git/gitCli';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

const TIMEOUT = 25_000;

async function scenario() {
  const s = await scenarios.create({ name: 'chat-versions' });
  /** A task whose chat has one finished turn that wrote `text` into `file`. */
  const worked = async (prompt: string, file: string, text: string) => {
    const task = await s.createTask({ prompt });
    const run = await sendTurn(s.service, { taskId: task.id });
    const worktree = (await s.store.getCurrentWorktree(task.id))!;
    const write = (name: string, words: string) => fs.writeFile(path.join(worktree.worktreePath, name), words);
    const read = (name: string) => fs.readFile(path.join(worktree.worktreePath, name), 'utf8').catch(() => undefined);
    const turn = async (words: string, change?: [string, string]) => {
      const next = await sendTurn(s.service, { taskId: task.id, text: words });
      if (change) await write(...change);
      await s.completeRun(next.id);
      await s.waitForSnapshot((state) => Boolean(state.runs.find((candidate) => candidate.id === next.id)?.afterGitSnapshotId));
      return (await s.store.getRun(next.id))!;
    };
    await write(file, text);
    await s.completeRun(run.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId));
    return { task, run: (await s.store.getRun(run.id))!, worktree, write, read, turn, detail: () => s.store.getTaskDetail(task.id) };
  };
  const links = () => (s.service as unknown as { chatLinks: ChatLinks }).chatLinks;
  const tool = async (runId: string, name: string, input: unknown) =>
    (await links().handlers().find((handler) => handler.definition.name === name)!.call({ runId, callId: randomUUID(), arguments: input })).text;
  /** An agent that copies its own sessions, as some do. */
  const copies = () => {
    const forkSession = vi.fn((input: ForkAgentSession) => s.agent.createSession(input as unknown as CreateAgentSession));
    Object.assign(s.agent, { forkSession });
    return forkSession;
  };
  return { ...s, worked, links, tool, copies };
}
type Worked = Awaited<ReturnType<Awaited<ReturnType<typeof scenario>>['worked']>>;
/** The words that stand in the chat, in the order they were written. */
const standing = async (chat: Worked) => (await chat.detail()).chatMessages.filter((message) => !message.setAside).sort((left, right) => left.order - right.order).map((message) => message.text);

describe('Going back in a chat', () => {
  it('starts again from an old message with the files of that time, and returns to the newer version with nothing lost', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    const second = await chat.turn('Write two.', ['a.txt', 'two\n']);
    await chat.turn('Write three.', ['b.txt', 'three\n']);
    // The person's own change after the last turn is named as theirs.
    await chat.write('c.txt', 'mine\n');
    const old = (await chat.detail()).chatMessages.find((message) => message.runId === second.id)!;
    const preview = await s.service.previewGoingBack({ taskId: chat.task.id, messageId: old.id });
    expect(preview.messages).toBe(2);
    expect(preview.files).toEqual(expect.arrayContaining([
      { path: 'a.txt', own: false }, { path: 'b.txt', own: false }, { path: 'c.txt', own: true }
    ]));

    const id = randomUUID();
    await s.service.goBackInChat({ taskId: chat.task.id, messageId: old.id, id, text: 'Write zwei.', restoreFiles: true });
    const sent = await settledMessage(s.service, chat.task.id, id);
    expect(await chat.read('a.txt')).toBe('one\n');
    expect(await chat.read('b.txt')).toBeUndefined();
    const turn = (await s.store.getRun(sent.runId!))!;
    expect(turn.sessionId).not.toBe(second.sessionId);
    // The agent goes on from the first turn alone: what came after it is not in its story.
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt).toContain('Write one.');
    expect(prompt).not.toContain('Write three.');
    await s.completeRun(turn.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === turn.id)?.afterGitSnapshotId));

    const version = (await chat.detail()).chats.find((item) => item.id === chat.task.id)!.versions![0]!;
    await s.service.returnToChatVersion({ taskId: chat.task.id, version: version.id });
    expect([await chat.read('a.txt'), await chat.read('b.txt'), await chat.read('c.txt')]).toEqual(['two\n', 'three\n', 'mine\n']);
    const detail = await chat.detail();
    expect(detail.chatMessages.filter((message) => !message.setAside).map((message) => message.text)).toEqual(['Write one.', 'Write two.', 'Write three.']);
    expect(detail.task.currentAgentSessionId).toBe(second.sessionId);
    const next = await chat.turn('Write four.');
    expect(next.sessionId).toBe(second.sessionId);
  }, TIMEOUT);

  it('says which files stay before the person chooses, because no version holds them', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    await chat.write('.env', 'KEY=first\n');
    const second = await chat.turn('Hide the keys.', ['.gitignore', '.env\n']);
    await chat.write('.env', 'KEY=mine\n');
    const old = (await chat.detail()).chatMessages.find((message) => message.runId === second.id)!;
    const { files } = await s.service.previewGoingBack({ taskId: chat.task.id, messageId: old.id });
    expect(files).toEqual(expect.arrayContaining([{ path: '.gitignore', own: false }, { path: '.env', own: false, kept: true }]));
    const id = randomUUID();
    await s.service.goBackInChat({ taskId: chat.task.id, messageId: old.id, id, text: 'Keep the keys.', restoreFiles: true });
    await settledMessage(s.service, chat.task.id, id);
    expect([await chat.read('.env'), await chat.read('.gitignore')]).toEqual(['KEY=mine\n', undefined]);
  }, TIMEOUT);

  it('sends new files with the changed words', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    const old = (await chat.detail()).chatMessages[0]!;
    const draft = await s.service.stageTaskAttachmentBatch({ attachments: [{ clientToken: randomUUID(), displayName: 'rules.txt', bytes: new TextEncoder().encode('Per line.\n').buffer }] });
    const id = randomUUID();
    await s.service.goBackInChat({ taskId: chat.task.id, messageId: old.id, id, text: 'Write eins.', attachmentDraftId: draft.id });
    await settledMessage(s.service, chat.task.id, id);
    expect(s.agent.startedTurns.at(-1)!.attachments?.map((file) => file.displayName)).toEqual(['rules.txt']);
  }, TIMEOUT);

  it('branches from an answer into a task with its own branch and the files of that turn', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    await chat.turn('Write two.', ['a.txt', 'two\n']);
    const branch = await s.service.branchChat({ taskId: chat.task.id, runId: chat.run.id });
    const worktree = (await s.store.getCurrentWorktree(branch.taskId))!;
    expect(worktree.branchName).not.toBe(chat.worktree.branchName);
    expect(await fs.readFile(path.join(worktree.worktreePath, 'a.txt'), 'utf8')).toBe('one\n');
    await sendTurn(s.service, { taskId: branch.taskId, text: 'Write another two.' });
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt.startsWith('Write another two.')).toBe(true);
    expect(prompt).toContain('Write one.');
    expect(prompt).not.toContain('Write two.');
    expect(await chat.read('a.txt')).toBe('two\n');
  }, TIMEOUT);

  it('begins a branch again at the answer it came from, and goes on alone where that chat is gone', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    const [first, second] = [await s.service.branchChat({ taskId: chat.task.id, runId: chat.run.id }), await s.service.branchChat({ taskId: chat.task.id, runId: chat.run.id })];
    const run = await sendTurn(s.service, { taskId: first.taskId, text: 'Write another two.' });
    await s.completeRun(run.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId));
    const opened = (await s.store.getTaskDetail(first.taskId)).chatMessages[0]!;
    const id = randomUUID();
    await s.service.goBackInChat({ taskId: first.taskId, messageId: opened.id, id, text: 'Write a third.', restoreFiles: false });
    await settledMessage(s.service, first.taskId, id);
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt).toContain('Write one.');
    expect(prompt).not.toContain('Write another two.');

    await s.service.deleteTask({ taskId: chat.task.id, removeWorktree: false });
    const alone = await sendTurn(s.service, { taskId: second.taskId, text: 'Go on.' });
    expect(alone.status).not.toBe('FAILED');
    expect(s.agent.startedTurns.at(-1)!.prompt).toContain('which is gone with its words');
  }, TIMEOUT);

  it('ends the copied memory with the last turn that the agent had, not with a start that failed', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    vi.spyOn(s.agent, 'startTurn').mockRejectedValueOnce(new Error('It broke.'));
    const failed = await s.service.sendChatMessage({ taskId: chat.task.id, id: randomUUID(), text: 'Write two.' });
    expect((await settledMessage(s.service, chat.task.id, failed.id)).state).toBe('NOT_SENT');
    await s.service.resendChatMessage({ taskId: chat.task.id, id: failed.id });
    const sent = await settledMessage(s.service, chat.task.id, failed.id);
    expect(sent.state).toBe('READ');
    await s.completeRun(sent.runId!);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((candidate) => candidate.id === sent.runId)?.afterGitSnapshotId));
    const forkSession = s.copies();
    const id = randomUUID();
    await s.service.goBackInChat({ taskId: chat.task.id, messageId: failed.id, id, text: 'Write zwei.', restoreFiles: false });
    await settledMessage(s.service, chat.task.id, id);
    expect(forkSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ throughProviderTurnId: chat.run.providerTurnId }));
  }, TIMEOUT);

  it('follows the turns, whichever message was written first', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    const running = await sendTurn(s.service, { taskId: chat.task.id, text: 'Write two.' });
    const later = await s.service.sendChatMessage({ taskId: chat.task.id, id: randomUUID(), text: 'Then lint.', delivery: 'AFTER_TURN' });
    await s.service.stopChat({ taskId: chat.task.id });
    await s.waitForSnapshot((state) => state.runs.find((run) => run.id === running.id)!.status === 'INTERRUPTED');
    const instead = await chat.turn('Write three.');
    await s.service.resumeChat({ taskId: chat.task.id });
    await s.completeRun((await settledMessage(s.service, chat.task.id, later.id)).runId!);
    const messageOf = async (runId: string) => (await chat.detail()).chatMessages.find((message) => message.runId === runId)!;
    // "Then lint." was written before "Write three." and ran after it, so it goes with it.
    const from = await messageOf(instead.id);
    expect((await s.service.previewGoingBack({ taskId: chat.task.id, messageId: from.id })).messages).toBe(2);
    const id = randomUUID();
    await s.service.goBackInChat({ taskId: chat.task.id, messageId: from.id, id, text: 'Write drei.', restoreFiles: false });
    await settledMessage(s.service, chat.task.id, id);
    expect(await standing(chat)).toEqual(['Write one.', 'Write two.', 'Write drei.']);
  }, TIMEOUT);

  it('brings an older version back as it stood, with what was held in it, whatever was left since', async () => {
    const s = await scenario();
    const chat = await s.worked('One.', 'a.txt', 'one\n');
    const two = await chat.turn('Two.');
    await chat.turn('Three.');
    const four = await chat.turn('Four.');
    const waiting = await s.service.sendChatMessage({ taskId: chat.task.id, id: randomUUID(), text: 'Five.' });
    await settledMessage(s.service, chat.task.id, waiting.id);
    const held = await s.service.sendChatMessage({ taskId: chat.task.id, id: randomUUID(), text: 'Six.', delivery: 'AFTER_TURN' });
    await s.service.stopChat({ taskId: chat.task.id });
    const back = async (runId: string, text: string) => {
      const message = (await chat.detail()).chatMessages.find((item) => item.runId === runId && !item.joined)!;
      const id = randomUUID();
      await s.service.goBackInChat({ taskId: chat.task.id, messageId: message.id, id, text, restoreFiles: false });
      const sent = await settledMessage(s.service, chat.task.id, id);
      await s.completeRun(sent.runId!);
      await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === sent.runId)?.afterGitSnapshotId));
    };
    await back(four.id, 'Vier.');
    await back(two.id, 'Zwei.');
    expect(await standing(chat)).toEqual(['One.', 'Zwei.']);
    const [first] = (await chat.detail()).chats.find((item) => item.id === chat.task.id)!.versions!;
    await s.service.returnToChatVersion({ taskId: chat.task.id, version: first!.id });
    expect(await standing(chat)).toEqual(['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.']);
    // It waits for Resume as it did, also when another chat makes this one look again.
    await s.service.updateAppSettings({ concurrentAgents: 5 });
    const detail = await chat.detail();
    expect(detail.chatMessages.find((message) => message.id === held.id)).toMatchObject({ state: 'WAITING', held: true });
    expect(detail.chats.find((item) => item.id === chat.task.id)!.pause).toMatchObject({ cause: 'STOPPED' });
  }, TIMEOUT);
});

describe('A chat without a task', () => {
  it('reads the repository, stays off the list of tasks to import, and becomes a task with its own branch', async () => {
    const s = await scenario();
    const repository = (await s.store.snapshot()).repositories[0]!;
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ repositoryId: repository.id, id, text: 'How does sync work?' });
    expect((await s.service.startTalk({ repositoryId: repository.id, id, text: 'How does sync work?' })).taskId).toBe(taskId);
    const message = await settledMessage(s.service, taskId, id);
    const run = (await s.store.getRun(message.runId!))!;
    expect(run.mode).toBe('ANALYSIS');
    const talk = await s.store.getTaskDetail(taskId);
    expect(talk.task).toMatchObject({ kind: 'TALK', title: 'How does sync work?' });
    expect(talk.agentSessions[0]!.worktreePath).toBe(repository.path);
    await s.completeRun(run.id);
    await s.service.makeTalkTask({ taskId });
    const made = await s.store.getTaskDetail(taskId);
    expect(made.task.kind).toBe('NORMAL');
    const worktree = (await s.store.getCurrentWorktree(taskId))!;
    expect(worktree).toMatchObject({ ownership: 'MANAGED', status: 'PRESENT' });
    const next = await sendTurn(s.service, { taskId, text: 'Do it.' });
    expect(next.worktreeId).toBe(worktree.id);
    expect(s.agent.startedTurns.at(-1)!.prompt).toContain('How does sync work?');
    expect(s.agent.startedTurns.at(-1)!.prompt).toContain('This chat has a task now');
  }, TIMEOUT);

  it('leaves the person\'s own folder as it becomes a task, so its worktree goes with it and the folder stays', async () => {
    const s = await scenario();
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ repositoryId: s.repositoryId, id, text: 'How does sync work?' });
    await s.completeRun((await settledMessage(s.service, taskId, id)).runId!);
    await s.service.makeTalkTask({ taskId });
    const own = await s.store.getCurrentWorktree(taskId);
    const branchName = (await git(s.repositoryPath, ['branch', '--show-current'])).trim();
    const gitCommonDir = path.join(await fs.realpath(s.repositoryPath), '.git');
    // The person's own checkout is nobody's work, so an import of it finds no task.
    expect(await s.store.findTaskForExistingWork({ repositoryId: s.repositoryId, worktreePath: s.repositoryPath, gitCommonDir, branchName })).toBeUndefined();
    expect(await s.service.deleteTask({ taskId, removeWorktree: true })).toEqual({ taskId, removedWorktree: true });
    await expect(fs.access(own!.worktreePath)).rejects.toThrow();
    expect((await fs.stat(s.repositoryPath)).isDirectory()).toBe(true);
  }, TIMEOUT);

  it('names a session as a copy only where its agent made one', async () => {
    const s = await scenario();
    const chat = await s.worked('Write one.', 'a.txt', 'one\n');
    const aside = async () => {
      const id = randomUUID();
      await s.service.sendSideChatMessage({ taskId: chat.task.id, chatId: randomUUID(), side: 'SIDE', id, text: 'What is in it?' });
      const run = (await s.store.getRun((await settledMessage(s.service, chat.task.id, id)).runId!))!;
      const { forkedFromSessionId, relationshipState } = (await chat.detail()).agentSessions.find((session) => session.id === run.sessionId)!;
      const { prompt } = s.agent.startedTurns.at(-1)!;
      await s.completeRun(run.id);
      return { from: forkedFromSessionId, relationshipState, knowsByStory: prompt.includes('Write one.') };
    };
    s.copies().mockRejectedValueOnce(new Error('It cannot copy now.'));
    expect(await aside()).toEqual({ from: undefined, relationshipState: 'ROOT', knowsByStory: true });
    expect(await aside()).toEqual({ from: chat.run.sessionId, relationshipState: 'RESOLVED', knowsByStory: false });
  }, TIMEOUT);

  it('tells an agent that remembers the chat where its new folder is', async () => {
    const s = await scenario();
    s.copies();
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ repositoryId: s.repositoryId, id, text: 'How does sync work?' });
    await s.completeRun((await settledMessage(s.service, taskId, id)).runId!);
    await s.service.makeTalkTask({ taskId });
    await sendTurn(s.service, { taskId, text: 'Do it.' });
    const worktree = (await s.store.getCurrentWorktree(taskId))!;
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt).toContain('This chat has a task now, so you can change files.');
    expect(prompt).toContain(worktree.worktreePath);
    expect(prompt).not.toContain('went back');
  }, TIMEOUT);
});

describe('Chats of one repository', () => {
  it('says which branches collide, on both chats, and takes the notice away when they do not', async () => {
    const s = await scenario();
    // The check goes on after its turn is recorded, for as long as Git takes: its own end says when to look.
    const links = s.links();
    const check = links.checkConflicts.bind(links);
    const over: Array<() => void> = [];
    links.checkConflicts = async (taskId) => {
      await check(taskId);
      over.shift()?.();
    };
    const checked = () => new Promise<void>((resolve) => { over.push(resolve); });
    const checks = [checked(), checked(), checked()];
    const left = await s.worked('Left.', 'shared.txt', 'left\n');
    await checks[0];
    const right = await s.worked('Right.', 'shared.txt', 'right\n');
    await checks[1];
    const conflicts = async (chat: typeof left) => (await chat.detail()).chats.find((item) => item.id === chat.task.id)?.conflicts;
    expect(await conflicts(right)).toEqual([{ chatId: left.task.id, title: left.task.title, files: ['shared.txt'] }]);
    expect(await conflicts(left)).toEqual([{ chatId: right.task.id, title: right.task.title, files: ['shared.txt'] }]);
    await right.turn('Use the same word.', ['shared.txt', 'left\n']);
    await checks[2];
    expect(await conflicts(left)).toBeUndefined();
  }, TIMEOUT);

  it('lets an agent write to another chat only after the person’s yes, and answer it once', async () => {
    const s = await scenario();
    const dark = await s.worked('Dark mode.', 'dark.txt', 'dark\n');
    const login = await s.worked('Login.', 'login.txt', 'login\n');
    const run = await sendTurn(s.service, { taskId: dark.task.id, text: 'Go on.' });
    expect(await s.tool(run.id, 'list_chats', {})).toContain(login.task.id);
    const read = await s.tool(run.id, 'read_chat', { chat: login.task.id });
    expect(read).toContain('Login.');
    expect(read).toMatch(/Agent, Codex \([^)]+\), \d{4}/u);
    expect(await s.tool(run.id, 'write_to_chat', { chat: login.task.id, message: 'Rename the token.' })).toContain('decides');
    const waiting = (await login.detail()).chatMessages.find((message) => message.sender)!;
    expect(waiting).toMatchObject({ state: 'WAITING', needsYes: true, sender: { chatId: dark.task.id } });
    await s.service.allowChatMessage({ taskId: login.task.id, id: waiting.id });
    const delivered = await settledMessage(s.service, login.task.id, waiting.id);
    const prompt = s.agent.startedTurns.at(-1)!.prompt;
    expect(prompt.startsWith('Rename the token.')).toBe(true);
    expect(prompt).toContain('wrote this, not the person');
    expect(await s.tool(delivered.runId!, 'reply_to_chat', { message: 'Done.' })).toContain('Sent');
    await expect(s.tool(delivered.runId!, 'reply_to_chat', { message: 'Again.' })).rejects.toThrow('already');
    expect((await dark.detail()).chatMessages.find((message) => message.replyTo === waiting.id)).toMatchObject({ text: 'Done.', state: 'WAITING' });
  }, TIMEOUT);

  it('asks a copy of another chat, which answers in words and is told of no tool that it lacks', async () => {
    const s = await scenario();
    const dark = await s.worked('Dark mode.', 'dark.txt', 'dark\n');
    const login = await s.worked('Login.', 'login.txt', 'login\n');
    const run = await sendTurn(s.service, { taskId: dark.task.id, text: 'Go on.' });
    const answer = s.tool(run.id, 'ask_chat', { chat: login.task.id, question: 'Which token do you use?' });
    const asked = async () => (await login.detail()).runs.find((candidate) => candidate.mode === 'SIDE_QUESTION' && candidate.status === 'RUNNING');
    await expect.poll(asked, { timeout: 10_000 }).toBeDefined();
    const { prompt } = s.agent.startedTurns.at(-1)!;
    expect(prompt.startsWith('Which token do you use?')).toBe(true);
    expect(prompt).toContain('wrote this, not the person');
    expect(prompt).not.toContain('reply_to_chat');
    await s.completeRun((await asked())!.id);
    expect(await answer).toContain(`A copy of "${login.task.title}" answers:`);
  }, TIMEOUT);

  it('goes to a chat that the person named without another question, and stops the agents after six exchanges', async () => {
    const s = await scenario();
    const dark = await s.worked('Dark mode.', 'dark.txt', 'dark\n');
    const login = await s.worked('Login.', 'login.txt', 'login\n');
    const run = await sendTurn(s.service, { taskId: dark.task.id, text: 'Tell login.', references: [{ kind: 'CHAT', chatId: login.task.id, title: 'Login' }] });
    for (let count = 0; count < 6; count += 1) {
      expect(await s.tool(run.id, 'write_to_chat', { chat: login.task.id, message: `Message ${count}.` })).toContain('Sent');
    }
    expect(await s.tool(run.id, 'write_to_chat', { chat: login.task.id, message: 'One more.' })).toContain('decides');
    await expect(s.tool(run.id, 'ask_chat', { chat: login.task.id, question: 'Why?' })).rejects.toThrow('enough');
  }, TIMEOUT);

  it('lists every chat with its state and finds one by its words', async () => {
    const s = await scenario();
    const dark = await s.worked('Dark mode with a cookie.', 'dark.txt', 'dark\n');
    const login = await s.worked('Login.', 'login.txt', 'login\n');
    const run = await sendTurn(s.service, { taskId: login.task.id, text: 'Go on.' });
    const all = await s.service.listChats({});
    expect(all.map((entry) => [entry.taskId, entry.state])).toEqual([[login.task.id, 'WORKING'], [dark.task.id, 'QUIET']]);
    expect((await s.service.listChats({ query: 'cookie' })).map((entry) => [entry.taskId, entry.match])).toEqual([[dark.task.id, { in: 'WORDS', text: 'Dark mode with a cookie.' }]]);
    const { branchName } = (await s.service.getTaskDetail(dark.task.id)).worktrees[0]!;
    expect((await s.service.listChats({ query: branchName })).map((entry) => entry.match)).toEqual([{ in: 'BRANCH', text: branchName }]);
    await s.completeRun(run.id);
  }, TIMEOUT);

  it('keeps the order of pinned chats, and a chat\'s place through the archive', async () => {
    const s = await scenario();
    const ids: string[] = [];
    for (const name of ['one', 'two', 'three']) ids.push((await s.worked(name, `${name}.txt`, `${name}\n`)).task.id);
    const [one, two, three] = ids as [string, string, string];
    const pinned = async () => (await s.service.listChats({})).filter((entry) => entry.pinned).sort((left, right) => left.pinned! - right.pinned!).map((entry) => entry.taskId);
    await s.service.arrangeChats({ taskIds: [one, two], pinned: true });
    await s.service.arrangeChats({ taskIds: [three], pinned: true, before: two });
    expect(await pinned()).toEqual([one, three, two]);
    await s.service.transitionTask({ taskId: three, toPhase: 'ARCHIVED' });
    expect((await s.service.listChats({})).find((entry) => entry.taskId === three)?.archived).toBe(true);
    await s.service.reopenTask({ taskId: three });
    await s.service.arrangeChats({ taskIds: [one], pinned: false });
    expect(await pinned()).toEqual([three, two]);
  }, TIMEOUT);

  it('marks a chat that the person read as unread again', async () => {
    const s = await scenario();
    const { task } = await s.worked('Dark mode.', 'dark.txt', 'dark\n');
    const unread = async () => (await s.service.listChats({}))[0]!.unread;
    await s.service.updateChat({ taskId: task.id, read: true });
    expect(await unread()).toBe(false);
    await s.service.updateChat({ taskId: task.id, read: false });
    expect(await unread()).toBe(true);
  }, TIMEOUT);
});
