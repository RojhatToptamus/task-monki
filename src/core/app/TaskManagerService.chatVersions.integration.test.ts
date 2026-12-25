import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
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
    (await links().handlers().find((handler) => handler.definition.name === name)!.call({ runId, arguments: input })).text;
  return { ...s, worked, links, tool };
}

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

  it('branches where the task has no description of its own', async () => {
    const s = await scenario();
    const checkout = path.join(s.rootDir, 'external');
    await git(s.repositoryPath, ['worktree', 'add', '-b', 'feature', checkout]);
    const task = await s.service.importTask({
      title: 'Existing feature', prompt: '', repositoryId: s.repositoryId, worktreePath: checkout, branchName: 'feature',
      baseRef: (await git(s.repositoryPath, ['rev-list', '--max-parents=0', 'HEAD'])).trim(), agentSettings: { model: 'scenario-model' }
    });
    const run = await sendTurn(s.service, { taskId: task.id, text: 'Say what is here.' });
    await s.completeRun(run.id);
    await s.waitForSnapshot((state) => Boolean(state.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId));
    const branch = await s.service.branchChat({ taskId: task.id, runId: run.id });
    expect(await s.store.getTask(branch.taskId)).toMatchObject({ kind: 'NORMAL', prompt: 'Existing feature' });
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
  }, TIMEOUT);
});

describe('Chats of one repository', () => {
  it('says which branches collide, on both chats, and takes the notice away when they do not', async () => {
    const s = await scenario();
    const left = await s.worked('Left.', 'shared.txt', 'left\n');
    const right = await s.worked('Right.', 'shared.txt', 'right\n');
    const conflicts = async (chat: typeof left) => (await chat.detail()).chats.find((item) => item.id === chat.task.id)?.conflicts;
    await expect.poll(() => conflicts(right)).toEqual([{ chatId: left.task.id, title: left.task.title, files: ['shared.txt'] }]);
    await expect.poll(() => conflicts(left)).toEqual([{ chatId: right.task.id, title: right.task.title, files: ['shared.txt'] }]);
    await right.turn('Use the same word.', ['shared.txt', 'left\n']);
    await expect.poll(() => conflicts(left)).toBeUndefined();
  }, TIMEOUT);

  it('lets an agent write to another chat only after the person’s yes, and answer it once', async () => {
    const s = await scenario();
    const dark = await s.worked('Dark mode.', 'dark.txt', 'dark\n');
    const login = await s.worked('Login.', 'login.txt', 'login\n');
    const run = await sendTurn(s.service, { taskId: dark.task.id, text: 'Go on.' });
    expect(await s.tool(run.id, 'list_chats', {})).toContain(login.task.id);
    expect(await s.tool(run.id, 'read_chat', { chat: login.task.id })).toContain('Login.');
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
    expect((await s.service.listChats({ query: 'cookie' })).map((entry) => entry.taskId)).toEqual([dark.task.id]);
    await s.completeRun(run.id);
  }, TIMEOUT);
});
