import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTaskActivityLedger } from '../../renderer/model/taskActivity';
import { sendTurn } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

/** A task whose agent wrote `parser.ts`, committed as a delivery commits it. */
async function worked() {
  const s = await scenarios.create({ name: 'remove-worktree' });
  await s.commitFile('.gitignore', '.env*\nnode_modules/\ndata/\n*.log\n');
  const task = await s.createTask({ title: 'Add a parser' });
  const run = await sendTurn(s.service, { taskId: task.id });
  const folder = (await s.store.getCurrentWorktree(task.id))!.worktreePath;
  await fs.writeFile(path.join(folder, 'parser.ts'), 'export const parse = 1;\n');
  await s.completeRun(run.id, 'I added the parser.');
  await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
  const commit = async () => (await s.service.createDeliveryCommit({ taskId: task.id })).headSha;
  const put = async (name: string, text = 'mine\n') => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), text);
  };
  const exists = () => fs.stat(folder).then(() => true, () => false);
  const remove = () => s.service.removeWorktree({ taskId: task.id });
  const detail = () => s.store.getTaskDetail(task.id);
  return { ...s, task, folder, commit, put, exists, remove, detail };
}

const TIMEOUT = 30_000;

describe('Removing a finished task\'s worktree', () => {
  it('takes only the folder, and Restore brings it back at its last commit', async () => {
    const s = await worked();
    const head = await s.commit();
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    const before = await s.detail();
    // What a tool makes again does not hold it.
    await s.put('node_modules/left-pad/index.js');

    expect(await s.remove()).toMatchObject({ status: 'MISSING', headSha: head });
    expect(await s.exists()).toBe(false);
    const after = await s.detail();
    expect(after.task.workflowPhase).toBe('ARCHIVED');
    expect(after.runs.map((run) => run.id)).toEqual(before.runs.map((run) => run.id));
    expect(after.chatMessages).toEqual(before.chatMessages);
    const branch = after.worktrees[0]!.branchName;
    expect((await git(s.repositoryPath, ['rev-parse', `refs/heads/${branch}`])).trim()).toBe(head);
    // Its commits are still read, from the repository itself.
    const captured = after.gitSnapshots.find((snapshot) => snapshot.headSha === head)!;
    expect(await s.service.listTaskCommits({ taskId: s.task.id, gitSnapshotId: captured.id })).toMatchObject({ status: 'READY', total: 1 });

    expect(await s.service.prepareWorktree({ taskId: s.task.id, intent: 'RECOVER' })).toMatchObject({ outcome: 'PREPARED', worktree: { status: 'PRESENT', headSha: head } });
    expect(await fs.readFile(path.join(s.folder, 'parser.ts'), 'utf8')).toBe('export const parse = 1;\n');
    // The history says once that the person removed it, then that it is back.
    const history = buildTaskActivityLedger({ provider: 'GITHUB', task: (await s.detail()).task, events: (await s.detail()).events });
    expect(history.map((entry) => entry.title).filter((title) => title.startsWith('Worktree'))).toEqual(['Worktree ready', 'Worktree removed', 'Worktree ready']);
  }, TIMEOUT);

  it('works again with the next message, in the same place', async () => {
    const s = await worked();
    await s.commit();
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    await s.remove();
    const next = await sendTurn(s.service, { taskId: s.task.id, text: 'Now the tests.' });
    expect(await fs.readFile(path.join(s.folder, 'parser.ts'), 'utf8')).toBe('export const parse = 1;\n');
    await s.put('parser.test.ts');
    await s.completeRun(next.id, 'I added the tests.');
    await s.waitForSnapshot((state) => state.runs.find((run) => run.id === next.id)?.changes?.files === 1);
    expect((await s.detail()).worktrees[0]).toMatchObject({ status: 'PRESENT' });
  }, TIMEOUT);

  it('says what is in the way and keeps it, until nothing a person could miss is left', async () => {
    const s = await worked();
    await expect(s.remove()).rejects.toThrow('Only the worktree of a finished task can be removed.');
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    await expect(s.remove()).rejects.toThrow('The worktree has uncommitted changes. Commit or discard them first.');
    await s.service.reopenTask({ taskId: s.task.id });
    await s.commit();
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    await s.put('notes.txt');
    await expect(s.remove()).rejects.toThrow('uncommitted changes');
    await fs.rm(path.join(s.folder, 'notes.txt'));
    await s.put('.env');
    await expect(s.remove()).rejects.toThrow('The worktree still has .env, which Git ignores. Move or delete it first.');
    for (const name of ['.env.local', 'data/people.csv', 'run.log']) await s.put(name);
    await expect(s.remove()).rejects.toThrow('The worktree still has .env, .env.local, data/ and 1 more, which Git ignores. Move or delete them first.');
    expect(await fs.readFile(path.join(s.folder, '.env'), 'utf8')).toBe('mine\n');
    expect((await s.detail()).worktrees[0]!.status).toBe('PRESENT');

    for (const name of ['.env.local', 'data', 'run.log']) await fs.rm(path.join(s.folder, name), { recursive: true });
    // The repository's own folder has the same file.
    await fs.writeFile(path.join(s.repositoryPath, '.env'), 'mine\n');
    expect(await s.remove()).toMatchObject({ status: 'MISSING' });
    expect(await s.exists()).toBe(false);
  }, TIMEOUT);

  it('leaves a worktree alone that could not be restored', async () => {
    const s = await worked();
    await s.commit();
    await s.service.transitionTask({ taskId: s.task.id, toPhase: 'ARCHIVED' });
    await git(s.folder, ['checkout', '-q', '-b', 'elsewhere']);
    await expect(s.remove()).rejects.toThrow('The worktree is on another branch.');
    expect(await s.exists()).toBe(true);
  }, TIMEOUT);
});
