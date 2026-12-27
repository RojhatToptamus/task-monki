import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sendTurn } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

/** A task in Review whose agent changed `README.md`, wrote `parser.ts`, and left `.env` and a tool's folder behind. */
async function worked() {
  const s = await scenarios.create({ name: 'commit' });
  const task = await s.createTask({ title: 'Add a parser' });
  const run = await sendTurn(s.service, { taskId: task.id });
  const folder = (await s.store.getCurrentWorktree(task.id))!.worktreePath;
  const put = async (name: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), text);
  };
  await put('README.md', 'changed\n');
  await put('parser.ts', 'export const parse = 1;\n');
  await put('.env', 'SECRET=1\n');
  await put('__pycache__/a.pyc', 'x\n');
  await s.completeRun(run.id, 'I added the parser.');
  await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
  const read = async () => (await s.service.readPendingCommit({ taskId: task.id }))!;
  const commit = async (leaveOut: string[], message = 'Add a parser') => s.service.createDeliveryCommit({ taskId: task.id, commit: { seen: (await read()).seen, message, leaveOut } });
  const held = async () => (await git(folder, ['show', '--name-only', '--format=', 'HEAD'])).split('\n').filter(Boolean).sort();
  const review = async () => (await s.store.getTaskDetail(task.id)).task.projection.agentReview;
  return { ...s, task, folder, put, read, commit, held, review };
}

const TIMEOUT = 40_000;

describe('A commit that the person sees first', () => {
  it('shows every file with what is new, and holds exactly what was shown under the person\'s words', async () => {
    const s = await worked();
    const pending = await s.read();
    expect(pending.message).toBe('Add a parser');
    expect(pending.files.map(({ path: file, status }) => [file, status])).toEqual([
      ['.env', 'added'], ['README.md', 'modified'], ['__pycache__/a.pyc', 'added'], ['parser.ts', 'added']
    ]);
    const snapshot = await s.commit([], '# Parse\n\nIt reads one line.');
    expect(snapshot).toMatchObject({ status: 'COMMITTED_UNPUSHED', untrackedCount: 0 });
    expect(snapshot.leftOut).toBeUndefined();
    expect((await git(s.folder, ['log', '-1', '--format=%B'])).trim()).toBe('# Parse\n\nIt reads one line.');
    expect(await s.held()).toEqual(['.env', 'README.md', '__pycache__/a.pyc', 'parser.ts']);
    expect(await s.service.readPendingCommit({ taskId: s.task.id })).toBeNull();
  }, TIMEOUT);

  it('refuses what changed since the person looked, and commits nothing of it', async () => {
    const s = await worked();
    const { seen } = await s.read();
    const head = await git(s.folder, ['rev-parse', 'HEAD']);
    await s.put('parser.ts', 'export const parse = 2;\n');
    await expect(s.service.createDeliveryCommit({ taskId: s.task.id, commit: { seen, message: 'Add a parser', leaveOut: [] } })).rejects.toThrow('The files changed. Look at them again.');
    // A push that follows a decision takes nothing along that the person did not see.
    await expect(s.service.createPullRequest({ taskId: s.task.id, title: 'x', committed: true })).rejects.toThrow();
    expect(await git(s.folder, ['rev-parse', 'HEAD'])).toBe(head);
  }, TIMEOUT);

  it('takes a new file that is larger than a review reads', async () => {
    const s = await worked();
    await s.put('film.bin', 'x'.repeat(6 * 1024 * 1024));
    await s.commit(['.env']);
    expect(await s.held()).toContain('film.bin');
  }, TIMEOUT);

  it('keeps out what was left out, staged or changed since, until the person puts it back in', async () => {
    const s = await worked();
    await git(s.folder, ['add', '.env', 'README.md']);
    const snapshot = await s.commit(['.env', '__pycache__/a.pyc', 'README.md']);
    expect(await s.held()).toEqual(['parser.ts']);
    expect(await fs.readFile(path.join(s.folder, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(await fs.readFile(path.join(s.folder, 'README.md'), 'utf8')).toBe('changed\n');
    expect(snapshot).toMatchObject({ status: 'COMMITTED_UNPUSHED', stagedCount: 0, unstagedCount: 0, untrackedCount: 0 });
    expect([...snapshot.leftOut!].sort()).toEqual(['.env', 'README.md', '__pycache__/a.pyc']);

    // It changes, goes away and comes back: nothing asks about it, and a commit nobody looked at leaves it out too.
    await s.put('README.md', 'changed again\n');
    await fs.rm(path.join(s.folder, '.env'));
    await s.service.refreshEvidence({ taskId: s.task.id });
    await s.put('.env', 'SECRET=2\n');
    expect(await s.service.refreshEvidence({ taskId: s.task.id })).toMatchObject({ status: 'COMMITTED_UNPUSHED', unstagedCount: 0, untrackedCount: 0, workingDiffFileCount: 0 });
    expect((await s.read()).files.every((file) => file.leftOut)).toBe(true);
    await s.put('tokens.ts', 'export {};\n');
    await s.service.createDeliveryCommit({ taskId: s.task.id });
    expect(await s.held()).toEqual(['tokens.ts']);

    // Back in and committed, it is a file like the others.
    expect((await s.commit(['__pycache__/a.pyc', '.env'])).leftOut).not.toContain('README.md');
    expect(await s.held()).toEqual(['README.md']);
    await s.put('README.md', 'a third time\n');
    expect(await s.service.refreshEvidence({ taskId: s.task.id })).toMatchObject({ status: 'DIRTY', unstagedCount: 1 });
  }, TIMEOUT);

  it('is not held back by a file that moves on while the person leaves it out', async () => {
    const s = await worked();
    await s.put('server.log', 'one\n');
    const { seen } = await s.read();
    await s.put('server.log', 'one\ntwo\n');
    await s.service.createDeliveryCommit({ taskId: s.task.id, commit: { seen, message: 'Add a parser', leaveOut: ['server.log', '.env', '__pycache__/a.pyc'] } });
    expect(await s.held()).toEqual(['README.md', 'parser.ts']);
  }, TIMEOUT);

  it('leaves everything out without a commit, and lets the work go on', async () => {
    const s = await worked();
    await s.commit(['.env', '__pycache__/a.pyc']);
    // The secret is nowhere in the repository, not even as a loose object, while what was committed is.
    const stored = async (text: string) => git(s.repositoryPath, ['cat-file', '-e', (await git(s.folder, ['hash-object', '--stdin'], { stdin: text })).trim()]).then(() => true, () => false);
    expect(await stored('SECRET=1\n')).toBe(false);
    expect(await stored('changed\n')).toBe(true);
    await s.put('scratch.txt', 'mine\n');
    const head = await git(s.folder, ['rev-parse', 'HEAD']);
    expect(await s.commit(['.env', '__pycache__/a.pyc', 'scratch.txt'])).toMatchObject({ status: 'COMMITTED_UNPUSHED' });
    expect(await git(s.folder, ['rev-parse', 'HEAD'])).toBe(head);
  }, TIMEOUT);

  it('counts a review only for a commit of what it read, and lets the next one leave out what the commits leave out', async () => {
    const s = await worked();
    const reviewed = async () => {
      s.agent.nextRuntimeTurnResult = { output: `Review.\n\`\`\`json\n${JSON.stringify({ schemaVersion: 'agent-review/v1', verdict: 'PASSED', summary: 'Fine.', findings: [] })}\n\`\`\`` };
      await s.service.startReview({ taskId: s.task.id });
      await s.waitForSnapshot((state) => state.tasks[0]!.projection.agentReview?.status === 'PASSED' && Boolean(state.tasks[0]!.projection.agentReview.reviewedTreeSha));
    };
    await reviewed();
    expect((await s.read()).reviewed).toBe(true);
    await s.commit(['.env', '__pycache__/a.pyc']);
    expect((await s.review())?.status).toBe('STALE');

    await reviewed();
    await s.put('.env', 'SECRET=2\n');
    await s.service.refreshEvidence({ taskId: s.task.id });
    expect((await s.review())?.status).toBe('PASSED');
    await s.put('parser.ts', 'export const parse = 2;\n');
    await s.service.refreshEvidence({ taskId: s.task.id });
    expect((await s.review())?.status).toBe('STALE');
    await reviewed();
    await s.commit(['.env', '__pycache__/a.pyc']);
    expect(await s.held()).toEqual(['parser.ts']);
    expect((await s.review())?.status).toBe('PASSED');
  }, TIMEOUT);

  it('names what was left out where it holds the removal of the folder, as nothing else shows it', async () => {
    const s = await worked();
    await s.commit(['.env', '__pycache__/a.pyc']);
    const remove = () => s.service.deleteTask({ taskId: s.task.id, removeWorktree: true });
    await expect(remove()).rejects.toThrow('The worktree still has .env and __pycache__/a.pyc, which you left out of the commits. Move or delete them first.');
    await fs.rm(path.join(s.folder, '__pycache__'), { recursive: true });
    await expect(remove()).rejects.toThrow('The worktree still has .env, which you left out of the commits. Move or delete it first.');
    // What is not committed besides stands on the page, and is the first thing to do.
    await s.put('README.md', 'changed again\n');
    await expect(remove()).rejects.toThrow('The worktree has uncommitted changes. Commit or discard them first.');
    // A file that Git holds is not deleted to get rid of its change.
    await fs.rm(path.join(s.folder, '.env'));
    await s.commit(['README.md']);
    await expect(remove()).rejects.toThrow('The worktree still has changes in README.md, which you left out of the commits. Commit or discard them first.');
  }, TIMEOUT);

  it('leaves out both ends of a file that moved', async () => {
    const s = await worked();
    await git(s.folder, ['checkout', '--', 'README.md']);
    await fs.rename(path.join(s.folder, 'README.md'), path.join(s.folder, 'GUIDE.md'));
    expect((await s.read()).files.find((file) => file.path === 'GUIDE.md')).toMatchObject({ status: 'renamed', previousPath: 'README.md' });
    const snapshot = await s.commit(['GUIDE.md', '.env', '__pycache__/a.pyc']);
    expect(await s.held()).toEqual(['parser.ts']);
    expect(snapshot.status).toBe('COMMITTED_UNPUSHED');
    expect(await git(s.folder, ['status', '--porcelain'])).toContain(' D README.md');
  }, TIMEOUT);
});
