import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectGitDiffEvidence } from '../../shared/diffEvidence';
import { sendTurn } from '../../testSupport/chatTurn';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

/** Names that a person can give a file and that Git writes in quotes, takes for an option or reads as a pattern. */
const NAMES = ['a b.txt', '-dash.txt', 'ü ğ İı.txt', 'şu klasör/not defteri.txt', '-rf/x.txt', 'u\u0308 apart.txt', ' starts.txt',
  // Windows takes none of these.
  ...(process.platform === 'win32' ? [] : ['ends ', 'it\'s "quoted".txt', 'back\\slash.txt', ':(top)magic.txt', '*.txt', '[ab].txt', 'tab\there.txt', 'new\nline.txt', '"', '\\303\\274.txt'])];
const plain = (name: string) => name.normalize('NFC');
const sorted = (names: Iterable<string>) => [...names].map(plain).sort();

async function worked() {
  const s = await scenarios.create({ name: 'file-names' });
  // Half of them were there before the task.
  const put = async (folder: string, name: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), text);
  };
  const before = NAMES.filter((_name, index) => index % 2);
  for (const name of before) await put(s.repositoryPath, name, 'one\ntwo\n');
  await git(s.repositoryPath, ['add', '--all']);
  await git(s.repositoryPath, ['commit', '-m', 'Names']);
  const task = await s.createTask({ title: 'Odd "names" ü' });
  const run = await sendTurn(s.service, { taskId: task.id });
  const folder = (await s.store.getCurrentWorktree(task.id))!.worktreePath;
  for (const name of NAMES) await put(folder, name, 'one\nTWO\n');
  await s.completeRun(run.id, 'Done.');
  await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
  const read = async () => (await s.service.readPendingCommit({ taskId: task.id }))!;
  const shown = async () => {
    const snapshot = await s.service.refreshEvidence({ taskId: task.id });
    return { snapshot, files: inspectGitDiffEvidence(await s.service.readArtifact({ artifactId: snapshot.diffArtifactId! })).files };
  };
  return { ...s, task, folder, before, read, shown };
}

describe('Files with unusual names', () => {
  it('are committed, left out, shown and reverted as what they are', async () => {
    const s = await worked();
    const pending = await s.read();
    expect(sorted(pending.files.map((file) => file.path))).toEqual(sorted(NAMES));
    const out = pending.files.filter((_file, index) => index % 3 === 0).map((file) => file.path);
    const snapshot = await s.service.createDeliveryCommit({ taskId: s.task.id, commit: { seen: pending.seen, message: 'Names', leaveOut: out } });
    expect(sorted((await git(s.folder, ['show', '--name-only', '--format=', '-z', 'HEAD'])).split('\0').filter(Boolean))).toEqual(sorted(NAMES.filter((name) => !out.map(plain).includes(plain(name)))));
    expect(snapshot).toMatchObject({ status: 'COMMITTED_UNPUSHED', stagedCount: 0, unstagedCount: 0, untrackedCount: 0, workingDiffFileCount: 0 });
    expect(sorted(snapshot.leftOut!)).toEqual(sorted(out));

    // The page knows each of them in the diff.
    const { snapshot: now, files } = await s.shown();
    expect(sorted(files.map((file) => file.path))).toEqual(sorted(NAMES));
    expect(files.filter((file) => now.leftOut!.includes(file.path))).toHaveLength(out.length);

    // Reverting one takes the file that is meant, and no other that a pattern would find.
    const reverted = NAMES.filter((name) => /[*"[]|^-dash|ğ/u.test(name));
    for (const name of reverted) {
      const { snapshot: at, files: there } = await s.shown();
      await s.service.revertChange({ taskId: s.task.id, comparison: { kind: 'all' }, gitSnapshotId: at.id, path: there.find((file) => plain(file.path) === plain(name))!.path });
    }
    for (const name of NAMES) {
      const text = await fs.readFile(path.join(s.folder, name), 'utf8').catch(() => undefined);
      expect([name, text]).toEqual([name, !reverted.includes(name) ? 'one\nTWO\n' : s.before.includes(name) ? 'one\ntwo\n' : undefined]);
    }
  }, 60_000);
});
