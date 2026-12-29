import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sendTurn, settledMessage } from '../../testSupport/chatTurn';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import type { ChatLinks } from '../chat/ChatLinks';
import { git } from '../git/gitCli';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

const TIMEOUT = 25_000;

async function scenario() {
  const s = await scenarios.create({ name: 'projects' });
  /** A chat without a project, whose first turn is over. */
  const idea = async (text: string) => {
    const id = randomUUID();
    const { taskId } = await s.service.startTalk({ id, text });
    const run = (await s.store.getRun((await settledMessage(s.service, taskId, id)).runId!))!;
    return { taskId, run, detail: () => s.store.getTaskDetail(taskId) };
  };
  return { ...s, idea, profileRoot: path.join(s.rootDir, 'profile'), beside: (name: string) => path.join(path.dirname(s.repositoryPath), name) };
}

describe('A chat without a project', () => {
  it('reads an empty folder of the app, which no list shows and no task can use', async () => {
    const s = await scenario();
    const before = (await s.service.getBoardSnapshot()).repositories.length;
    const first = await s.idea('A timer for tea?');
    const second = await s.idea('A finder for old subscriptions?');
    const [{ repository, agentSessions }, other] = [await first.detail(), await second.detail()];
    expect(repository).toMatchObject({ name: 'No project', noProject: true });
    expect(other.repository!.id).toBe(repository!.id);
    expect(agentSessions[0]!.worktreePath).toBe(repository!.path);
    expect(await fs.readdir(repository!.path)).toEqual(['.git']);
    expect((await s.service.getBoardSnapshot()).repositories).toHaveLength(before);
    expect((await s.service.listChats({})).filter((chat) => chat.noProject)).toHaveLength(2);
    await expect(s.service.createTask({ title: 'Build it', prompt: 'Build it', repositoryId: repository!.id })).rejects.toThrow();

    // Two ideas have nothing in common: neither agent is told of the other's, or can read it.
    expect(s.agent.startedTurns.at(-1)!.prompt).not.toContain('list_chats');
    const tool = (name: string, input: unknown) => (s.service as unknown as { chatLinks: ChatLinks }).chatLinks.handlers()
      .find((handler) => handler.definition.name === name)!.call({ runId: second.run.id, callId: randomUUID(), arguments: input });
    expect((await tool('list_chats', {})).text).not.toContain(first.taskId);
    await expect(tool('read_chat', { chat: first.taskId })).rejects.toThrow('No other chat');
  }, TIMEOUT);

  it('goes on after its folder was deleted', async () => {
    const s = await scenario();
    const { taskId, run, detail } = await s.idea('A timer for tea?');
    await s.completeRun(run.id);
    const { path: folder } = (await detail()).repository!;
    await fs.rm(folder, { recursive: true });
    const next = await sendTurn(s.service, { taskId, text: 'And for eggs?' });
    expect(next.status).toBe('RUNNING');
    expect(await fs.readdir(folder)).toEqual(['.git']);
  }, TIMEOUT);

  it('becomes the first task of a new project and goes on there with its story', async () => {
    const s = await scenario();
    const { taskId, run, detail } = await s.idea('A timer for tea?');
    await s.completeRun(run.id);
    await expect(s.service.makeTalkTask({ taskId })).rejects.toThrow('This chat needs a project first.');
    expect((await detail()).task.kind).toBe('TALK');

    // A folder with files stops it before anything changed, and the same chat goes with another name.
    const taken = s.beside('taken');
    await fs.mkdir(taken);
    await fs.writeFile(path.join(taken, 'mine.txt'), 'mine');
    await expect(s.service.createProject({ path: taken, taskId })).rejects.toThrow('has files in it');
    expect((await detail()).task.kind).toBe('TALK');

    const folder = s.beside('tea-timer');
    const project = await s.service.createProject({ path: folder, taskId });
    const made = await detail();
    expect(made.task).toMatchObject({ kind: 'NORMAL', repositoryId: project.id });
    expect(made.repository).toMatchObject({ name: 'tea-timer', path: await fs.realpath(folder) });
    expect((await s.service.getBoardSnapshot()).repositories.map((repository) => repository.name)).toContain('tea-timer');
    const next = await sendTurn(s.service, { taskId, text: 'Build it.' });
    const worktree = (await s.store.getCurrentWorktree(taskId))!;
    expect(worktree).toMatchObject({ ownership: 'MANAGED', status: 'PRESENT', repositoryId: project.id });
    expect(next.worktreeId).toBe(worktree.id);
    expect((await git(folder, ['worktree', 'list'])).split('\n').filter(Boolean)).toHaveLength(2);
    expect(s.agent.startedTurns.at(-1)!.prompt).toContain('A timer for tea?');
    await s.completeRun(next.id);

    // The records still fit together for the next start of the app.
    await s.service.shutdown();
    await s.persistence.close();
    const later = await openTestPersistence(s.profileRoot);
    expect((await later.tasks.getTaskDetail(taskId)).repository!.id).toBe(project.id);
    await later.close();
  }, TIMEOUT);

  it('takes up a project that was made before the chat could go there', async () => {
    const s = await scenario();
    const { taskId, run, detail } = await s.idea('A timer for tea?');
    await s.completeRun(run.id);
    const folder = s.beside('tea-timer');
    const project = await s.service.createProject({ path: folder });
    expect((await s.service.createProject({ path: folder, taskId })).id).toBe(project.id);
    expect((await detail()).task.repositoryId).toBe(project.id);
  }, TIMEOUT);
});
