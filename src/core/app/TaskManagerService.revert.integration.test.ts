import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../git/gitCli';
import { inspectGitDiffEvidence, parseHunkHeader } from '../../shared/diffEvidence';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(async () => { await scenarios.dispose(); });

const LINES = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
const text = (lines: readonly string[], end = '\n') => lines.map((line) => `${line}${end}`).join('');
/** The file with lines 3 and 25 changed: two changes, too far from each other to be one. */
const twice = LINES.map((line, index) => (index === 2 || index === 24 ? `${line} changed` : line));

/** A task whose worktree starts from these files. */
async function scenario() {
  const s = await scenarios.create({ name: 'task-monki-revert' });
  const files = { 'kept.txt': text(LINES), 'dos.txt': text(LINES, '\r\n'), 'gone.txt': 'it was here\n', 'old name.txt': text(LINES) };
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(s.repositoryPath, name), content);
  await git(s.repositoryPath, ['add', '.']);
  await git(s.repositoryPath, ['commit', '-m', 'Files']);
  const task = await s.createTask({ title: 'Revert', prompt: 'Change the files.' });
  const { worktreePath } = await prepareTestWorktree(s.service, task.id);
  const at = (name: string) => path.join(worktreePath, name);
  const seen = async () => (await s.service.refreshEvidence({ taskId: task.id })).id;
  const status = async () => (await git(worktreePath, ['status', '--porcelain', '--untracked-files=all'])).trim();
  const shown = async (gitSnapshotId: string) => {
    const snapshot = (await s.store.getGitSnapshot(task.id, gitSnapshotId))!;
    return inspectGitDiffEvidence(await s.service.readArtifact({ artifactId: snapshot.diffArtifactId! })).files;
  };
  /** The ranges of a file's changes, as the page reads them. */
  const changes = async (gitSnapshotId: string, name: string) => (await shown(gitSnapshotId)).find((file) => file.path === name)!.blocks.at(-1)!.lines
    .flatMap((line) => (line.kind === 'hunk' ? [parseHunkHeader(line.content)!] : [])).map(({ oldStart, oldCount, newStart, newCount }) => ({ oldStart, oldCount, newStart, newCount }));
  const all = { taskId: task.id, comparison: { kind: 'all' as const } };
  return { s, task, worktreePath, at, seen, status, shown, changes, all, read: (name: string) => fs.readFile(at(name), 'utf8') };
}

describe('reverting what the agent changed', () => {
  it('removes a new file, brings back a removed one and gets a renamed one right, and undoes the last step', async () => {
    const { s, all, at, seen, status, read, task } = await scenario();
    await fs.mkdir(at('src'));
    await fs.writeFile(at('src/new.ts'), 'export {};\n');
    await fs.rm(at('gone.txt'));
    await fs.rename(at('old name.txt'), at('new [name].txt'));
    await fs.appendFile(at('new [name].txt'), 'and more\n');
    // Staged as an agent leaves it, so nothing of it may stay behind in the index.
    await git(at('.'), ['add', '--all']);

    await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'src/new.ts' });
    await expect(read('src/new.ts')).rejects.toThrow('ENOENT');
    await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'gone.txt' });
    expect(await read('gone.txt')).toBe('it was here\n');
    const renamed = await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'new [name].txt', previousPath: 'old name.txt' });
    expect(await read('old name.txt')).toBe(text(LINES));
    expect(await status()).toBe('');

    await s.service.undoRevert({ taskId: task.id, id: renamed.id });
    expect(await read('new [name].txt')).toBe(`${text(LINES)}and more\n`);
    await expect(read('old name.txt')).rejects.toThrow('ENOENT');
    // One step back, once.
    await expect(s.service.undoRevert({ taskId: task.id, id: renamed.id })).rejects.toThrow('This cannot be undone any more.');
  }, 40_000);

  it('reverts one change and leaves the other, byte for byte', async () => {
    const { s, all, at, seen, changes } = await scenario();
    await fs.writeFile(at('kept.txt'), text(twice));
    await fs.writeFile(at('dos.txt'), text([...twice, 'added at the end'], '\r\n').replace(/\r\n$/u, ''));
    const id = await seen();
    const [first] = await changes(id, 'kept.txt');
    await s.service.revertChange({ ...all, gitSnapshotId: id, path: 'kept.txt', change: first! });
    expect(await fs.readFile(at('kept.txt'), 'utf8')).toBe(text(LINES.map((line, index) => (index === 24 ? `${line} changed` : line))));
    // Line ends and a missing last one are the file's own.
    const again = await seen();
    await s.service.revertChange({ ...all, gitSnapshotId: again, path: 'dos.txt', change: (await changes(again, 'dos.txt')).at(-1)! });
    expect(await fs.readFile(at('dos.txt'), 'utf8')).toBe(text(LINES.map((line, index) => (index === 2 ? `${line} changed` : line)), '\r\n'));
  }, 40_000);

  it('compares with the last commit where only what is not committed shows', async () => {
    const { s, all, at, seen, read, worktreePath } = await scenario();
    await fs.writeFile(at('kept.txt'), 'committed\n');
    await git(worktreePath, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-am', 'Agent']);
    await fs.writeFile(at('kept.txt'), 'not committed\n');
    await s.service.revertChange({ ...all, comparison: { kind: 'uncommitted' }, gitSnapshotId: await seen(), path: 'kept.txt' });
    expect(await read('kept.txt')).toBe('committed\n');
    await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'kept.txt' });
    expect(await read('kept.txt')).toBe(text(LINES));
  }, 40_000);

  it('touches nothing that the person did not see, and nothing while an agent works', async () => {
    const { s, all, at, seen, read, task } = await scenario();
    await fs.writeFile(at('kept.txt'), 'seen\n');
    const id = await seen();
    // Another file that changed since is no reason to refuse.
    await fs.writeFile(at('beside.txt'), 'mine\n');
    await fs.writeFile(at('kept.txt'), 'edited since\n');
    await expect(s.service.revertChange({ ...all, gitSnapshotId: id, path: 'kept.txt' })).rejects.toThrow('kept.txt changed since you saw it. Look at it again.');
    expect(await read('kept.txt')).toBe('edited since\n');
    const reverted = await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'kept.txt' });
    expect(await read('beside.txt')).toBe('mine\n');
    await fs.writeFile(at('kept.txt'), 'written after\n');
    await expect(s.service.undoRevert({ taskId: task.id, id: reverted.id })).rejects.toThrow('kept.txt changed since. It stays as it is.');
    expect(await read('kept.txt')).toBe('written after\n');

    const run = await sendTurn(s.service, { taskId: task.id });
    await expect(s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'kept.txt' })).rejects.toThrow('Stop or let the active agent run finish');
    await s.completeRun(run.id, 'Done.');
  }, 40_000);

  it('judges a file that the person left out of the commits by what the diff showed, and it stays left out', async () => {
    const { s, all, at, seen, read, changes, task, worktreePath } = await scenario();
    await fs.writeFile(at('kept.txt'), text(twice));
    await fs.writeFile(at('notes.txt'), 'mine\n');
    await fs.writeFile(at('dos.txt'), 'committed\n');
    const pending = (await s.service.readPendingCommit({ taskId: task.id }))!;
    await s.service.createDeliveryCommit({ taskId: task.id, commit: { seen: pending.seen, message: 'Work', leaveOut: ['kept.txt', 'notes.txt'] } });
    const leftOut = async (id: string) => [...(await s.store.getGitSnapshot(task.id, id))!.leftOut ?? []].sort();
    const id = await seen();
    expect(await leftOut(id)).toEqual(['kept.txt', 'notes.txt']);

    // It changed since, which the snapshot's own state does not say.
    await fs.appendFile(at('kept.txt'), 'edited since\n');
    await expect(s.service.revertChange({ ...all, gitSnapshotId: id, path: 'kept.txt' })).rejects.toThrow('kept.txt changed since you saw it. Look at it again.');
    expect(await read('kept.txt')).toBe(`${text(twice)}edited since\n`);

    // Read again, as the page does it, one change goes and the others stay.
    const again = (await s.store.getLatestGitSnapshot(task.id))!.id;
    const [first] = await changes(again, 'kept.txt');
    await s.service.revertChange({ ...all, gitSnapshotId: again, path: 'kept.txt', change: { ...first!, uncommitted: true } });
    expect(await read('kept.txt')).toBe(`${text(LINES.map((line, index) => (index === 24 ? `${line} changed` : line)))}edited since\n`);
    expect(await leftOut(await seen())).toEqual(['kept.txt', 'notes.txt']);

    const removed = await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'notes.txt' });
    await expect(read('notes.txt')).rejects.toThrow('ENOENT');
    await s.service.undoRevert({ taskId: task.id, id: removed.id });
    expect(await read('notes.txt')).toBe('mine\n');
    expect(await leftOut(await seen())).toEqual(['kept.txt', 'notes.txt']);
    expect((await git(worktreePath, ['log', '-1', '--format=%s', '--name-only'])).trim()).toBe('Work\n\ndos.txt');
  }, 40_000);

  it('never says that it worked where nothing was written', async () => {
    const { s, all, at, seen, read } = await scenario();
    await fs.writeFile(at('video.bin'), Buffer.alloc(5 * 1024 * 1024 + 1, 7));
    await expect(s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'video.bin' })).rejects.toThrow('video.bin is too large to undo this. Delete it in its folder.');
    expect((await fs.stat(at('video.bin'))).size).toBe(5 * 1024 * 1024 + 1);
    await expect(s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'kept.txt' })).rejects.toThrow('kept.txt is as it was already.');
    expect(await read('kept.txt')).toBe(text(LINES));
  }, 40_000);

  it('makes the review of the code before it out of date, and goes back to the reviewed code where that is compared', async () => {
    const { s, all, at, seen, read, task } = await scenario();
    const run = await sendTurn(s.service, { taskId: task.id });
    await fs.writeFile(at('kept.txt'), 'reviewed\n');
    await fs.writeFile(at('extra.txt'), 'reviewed too\n');
    await s.completeRun(run.id, 'Done.');
    s.agent.nextRuntimeTurnResult = { output: 'Review.\n```json\n' + JSON.stringify({ schemaVersion: 'agent-review/v1', verdict: 'PASSED', summary: 'Fine.', findings: [] }) + '\n```' };
    const review = await s.service.startReview({ taskId: task.id, runId: run.id });
    const gate = async () => (await s.store.getTask(task.id))!.projection.agentReview;
    await s.waitForSnapshot((state) => state.tasks[0]?.projection.agentReview?.status === 'PASSED' && Boolean(state.runs.find(({ id }) => id === review.id)?.afterGitSnapshotId));
    await s.service.revertChange({ ...all, gitSnapshotId: await seen(), path: 'extra.txt' });
    expect((await gate())?.status).toBe('STALE');
    await fs.writeFile(at('kept.txt'), 'changed after the review\n');
    await s.service.revertChange({ ...all, comparison: { kind: 'since-review', reviewRunId: review.id }, gitSnapshotId: await seen(), path: 'kept.txt' });
    expect(await read('kept.txt')).toBe('reviewed\n');
  }, 40_000);

  it('leaves somebody else\'s checkout alone', async () => {
    const { s } = await scenario();
    await fs.writeFile(path.join(s.repositoryPath, 'kept.txt'), 'theirs\n');
    const task = await s.service.importTask({
      title: 'Theirs', prompt: '', repositoryId: s.repositoryId, worktreePath: s.repositoryPath, branchName: (await git(s.repositoryPath, ['branch', '--show-current'])).trim(),
      baseRef: 'HEAD', agentSettings: { model: 'scenario-model', reasoningEffort: 'low' }
    });
    const { id } = await s.service.refreshEvidence({ taskId: task.id });
    await expect(s.service.revertChange({ taskId: task.id, comparison: { kind: 'all' }, gitSnapshotId: id, path: 'kept.txt' })).rejects.toThrow('This checkout is yours.');
    expect(await fs.readFile(path.join(s.repositoryPath, 'kept.txt'), 'utf8')).toBe('theirs\n');
  }, 40_000);
});
