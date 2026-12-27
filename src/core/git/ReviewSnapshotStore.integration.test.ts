import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from './gitCli';
import { ReviewSnapshotStore } from './ReviewSnapshotStore';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-review-snapshots-'));
  roots.push(root);
  const repo = path.join(root, 'repo');
  await fs.mkdir(repo);
  await git(repo, ['init', '--quiet', '--initial-branch=main']);
  await git(repo, ['config', 'user.email', 'test@example.com']);
  await git(repo, ['config', 'user.name', 'Test']);
  await fs.writeFile(path.join(repo, '.gitignore'), 'build/\n');
  await fs.writeFile(path.join(repo, 'app.js'), 'export const a = 1;\nexport const b = 2;\n');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '--quiet', '-m', 'base']);
  return { repo, store: new ReviewSnapshotStore(path.join(root, 'profile', 'review-snapshots')) };
}

const write = (repo: string, file: string, text: string) => fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true })
  .then(() => fs.writeFile(path.join(repo, file), text));

describe('ReviewSnapshotStore', () => {
  it('keeps the exact code a review read and shows only what changed since, without touching the repository', async () => {
    const { repo, store } = await repository();
    await write(repo, 'app.js', 'export const a = 10;\nexport const b = 2;\n');
    await write(repo, 'staged.js', 'staged\n');
    await git(repo, ['add', 'staged.js']);
    await write(repo, 'notes.md', 'untracked\n');
    await write(repo, 'build/out.js', 'ignored\n');
    const statusBefore = await git(repo, ['status', '--porcelain=v1']);
    const objectsBefore = await git(repo, ['count-objects', '-v']);

    const tree = await store.capture(repo);
    await store.pin(repo, 'task-1', 'review-1', tree);

    // The repository is as it was: no refs, objects, or index changes of the store's.
    expect(await git(repo, ['status', '--porcelain=v1'])).toBe(statusBefore);
    expect(await git(repo, ['count-objects', '-v'])).toBe(objectsBefore);
    expect(await git(repo, ['for-each-ref', 'refs/tasks/'])).toBe('');

    // Nothing changed since the review yet.
    expect(await store.changesSince(repo, 'task-1', 'review-1', tree)).toEqual({ status: 'READY', reviewRunId: 'review-1', tree, diff: '' });

    await write(repo, 'app.js', 'export const a = 10;\nexport const b = 20;\n');
    await write(repo, 'notes.md', 'untracked, edited\n');
    await write(repo, 'added.js', 'new since the review\n');
    await write(repo, 'build/out.js', 'ignored, edited\n');
    const changes = await store.changesSince(repo, 'task-1', 'review-1', tree);
    expect(changes.status).toBe('READY');
    const diff = changes.status === 'READY' ? changes.diff : '';
    expect(diff).toContain('-export const b = 2;\n+export const b = 20;');
    // The edit the review already read is not shown again.
    expect(diff).not.toContain('+export const a = 10;');
    expect(diff).toContain('+untracked, edited');
    expect(diff).toContain('diff --git a/added.js b/added.js');
    expect(diff).not.toContain('build/out.js');
    expect(diff).not.toContain('staged.js');
  });

  it('sees an edit of the same length made as soon as Git wrote its index', async () => {
    const { repo, store } = await repository();
    // Git compares the times of a file by the second. These are set, so that the test does not race with them.
    await git(repo, ['config', 'core.trustctime', 'false']);
    const second = new Date('2026-01-01T10:00:00Z');
    const file = path.join(repo, 'app.js');
    await fs.utimes(file, second, second);
    await git(repo, ['add', 'app.js']);
    await fs.utimes(path.join(repo, '.git', 'index'), second, second);
    const before = await store.capture(repo);
    await write(repo, 'app.js', 'export const a = 1;\nexport const b = 3;\n');
    await fs.utimes(file, second, second);
    expect(await store.filesBetween(repo, before, await store.capture(repo))).toMatchObject([{ path: 'app.js', additions: 1, deletions: 1 }]);
  });

  it('runs no repository hook, even one the checkout itself carries, while capturing', async () => {
    const { repo, store } = await repository();
    const marker = path.join(path.dirname(repo), 'hook-ran');
    await git(repo, ['config', 'core.hooksPath', '.githooks']);
    await write(repo, '.githooks/post-index-change', `#!/bin/sh\necho ran >> '${marker}'\n`);
    await fs.chmod(path.join(repo, '.githooks', 'post-index-change'), 0o755);
    await write(repo, 'app.js', 'changed\n');
    const tree = await store.capture(repo);
    await store.pin(repo, 'task-1', 'review-1', tree);
    await write(repo, 'app.js', 'changed again\n');
    expect((await store.changesSince(repo, 'task-1', 'review-1', tree)).status).toBe('READY');
    await expect(fs.access(marker)).rejects.toThrow();
    // Control: an ordinary index write in the checkout runs it.
    await git(repo, ['add', 'app.js']);
    await expect(fs.access(marker)).resolves.toBeUndefined();
  });

  it('indexes the change a review read from its base, renames and deletions included, and reads it back as one diff', async () => {
    const { repo, store } = await repository();
    await write(repo, 'src/old-name.ts', 'one\ntwo\nthree\nfour\nfive\nsix\n');
    await write(repo, 'src/gone.ts', 'gone 1\ngone 2\n');
    await git(repo, ['add', '.']);
    await git(repo, ['commit', '--quiet', '-m', 'more']);
    const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await git(repo, ['mv', 'src/old-name.ts', 'src/new-name.ts']);
    await write(repo, 'src/new-name.ts', 'one\ntwo\nthree\nfour\nFIVE\nsix\n');
    await git(repo, ['rm', '--quiet', 'src/gone.ts']);
    await write(repo, 'app.js', 'export const a = 10;\nexport const b = 2;\n');
    await write(repo, 'notes.md', 'untracked\n');
    const tree = await store.capture(repo);
    await store.pin(repo, 'task-1', 'review-1', tree);

    const index = await store.changeIndex(repo, base, tree);
    if (index.status !== 'READY') throw new Error(`Expected the change index, got ${index.reason}.`);
    expect(index.files.map(({ hunks, ...file }) => ({
      ...file,
      head: hunks.map((hunk) => [hunk.newStart, hunk.newCount]),
      base: hunks.map((hunk) => [hunk.oldStart, hunk.oldCount])
    })).sort((left, right) => left.path.localeCompare(right.path))).toEqual([
      { path: 'app.js', status: 'modified', additions: 1, deletions: 1, head: [[1, 2]], base: [[1, 2]] },
      { path: 'notes.md', status: 'added', additions: 1, deletions: 0, head: [[1, 1]], base: [[0, 0]] },
      { path: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 2, head: [[0, 0]], base: [[1, 2]] },
      { path: 'src/new-name.ts', status: 'renamed', oldPath: 'src/old-name.ts', additions: 1, deletions: 1, head: [[2, 5]], base: [[2, 5]] }
    ]);
    // The prompt's form: a deleted file's hunks at the base, a renamed one's source.
    expect(index.text.split('\n').sort()).toEqual([
      'app.js modified +1 -1 head 1-2',
      'notes.md new +1 -0 head 1',
      'src/gone.ts deleted +0 -2 base 1-2',
      'src/new-name.ts renamed from src/old-name.ts +1 -1 head 2-6'
    ]);

    // The Guide reads the same change, whatever the worktree holds since.
    await write(repo, 'app.js', 'edited after the review\n');
    const reviewed = await store.reviewedDiff(repo, 'task-1', 'review-1', base, tree);
    expect(reviewed).toMatchObject({ status: 'READY', reviewRunId: 'review-1', tree });
    const diff = reviewed.status === 'READY' ? reviewed.diff : '';
    expect(diff).toContain('rename from src/old-name.ts');
    expect(diff).toContain('+export const a = 10;');
    expect(diff).not.toContain('edited after the review');
    expect(await store.reviewedDiff(repo, 'task-1', 'review-2', base)).toEqual({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' });
  });

  it('never shows another tree as a review\'s, and lets a deleted task\'s reviews go', async () => {
    const { repo, store } = await repository();
    const tree = await store.capture(repo);
    await store.pin(repo, 'task-1', 'review-1', tree);

    expect(await store.changesSince(repo, 'task-1', 'review-2')).toEqual({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' });
    expect(await store.changesSince(repo, 'task-1', 'review-1', '0'.repeat(40))).toEqual({ status: 'UNAVAILABLE', reason: 'UNREADABLE' });

    await store.removeTask(repo, 'task-1');
    expect(await store.changesSince(repo, 'task-1', 'review-1')).toEqual({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' });
  });

  it('counts what changed between the files before and after a turn, and shows it as one diff', async () => {
    const { repo, store } = await repository();
    await write(repo, 'src/old name.ts', 'one\ntwo\nthree\nfour\nfive\nsix\n');
    await write(repo, 'gone.ts', 'gone 1\ngone 2\n');
    await fs.writeFile(path.join(repo, 'logo.png'), Buffer.from([0, 1, 2]));
    const before = await store.capture(repo);
    expect(await store.filesBetween(repo, before, before)).toEqual([]);
    await fs.rename(path.join(repo, 'src/old name.ts'), path.join(repo, 'src/new name.ts'));
    await write(repo, 'src/new name.ts', 'one\ntwo\nthree\nfour\nFIVE\nsix\nseven\n');
    await fs.rm(path.join(repo, 'gone.ts'));
    await fs.writeFile(path.join(repo, 'logo.png'), Buffer.from([0, 3, 4]));
    await write(repo, 'line\nbreak.md', 'new\n');
    await write(repo, 'build/out.js', 'ignored\n');
    const after = await store.capture(repo);

    const files = await store.filesBetween(repo, before, after);
    expect([...files].sort((left, right) => left.path.localeCompare(right.path))).toEqual([
      { path: 'gone.ts', additions: 0, deletions: 2 },
      { path: 'line\nbreak.md', additions: 1, deletions: 0 },
      { path: 'logo.png', additions: 0, deletions: 0 },
      { path: 'src/new name.ts', previousPath: 'src/old name.ts', additions: 2, deletions: 1 }
    ]);
    const diff = await store.diffBetween(repo, before, after);
    expect(diff).toContain('-five\n+FIVE');
    expect(diff).toContain('rename from src/old name.ts');
    expect(diff).not.toContain('build/out.js');
    // The files come from stored records: nothing else than a tree reaches Git's command line.
    await expect(store.filesBetween(repo, '--output=x', after)).rejects.toThrow('unreadable');
  });

  it('puts the files of a turn back as they were before it, and leaves every other file and the index alone', async () => {
    const { repo, store } = await repository();
    await write(repo, 'kept.md', 'the person\'s own edit\n');
    const before = await store.capture(repo);
    await write(repo, 'app.js', 'rewritten by the turn\n');
    await write(repo, 'src/added.ts', 'added by the turn\n');
    await fs.rm(path.join(repo, '.gitignore'));
    const after = await store.capture(repo);
    // What came after the turn stays, though it was not there before it.
    await write(repo, 'kept.md', 'edited again after the turn\n');
    await write(repo, 'later.md', 'written after the turn\n');
    await git(repo, ['add', 'later.md']);
    const staged = await git(repo, ['diff', '--cached', '--name-status']);

    await store.restore(repo, after, before);

    const read = (file: string) => fs.readFile(path.join(repo, file), 'utf8');
    expect(await read('app.js')).toBe('export const a = 1;\nexport const b = 2;\n');
    expect(await read('.gitignore')).toBe('build/\n');
    await expect(fs.access(path.join(repo, 'src/added.ts'))).rejects.toThrow();
    expect(await read('kept.md')).toBe('edited again after the turn\n');
    expect(await read('later.md')).toBe('written after the turn\n');
    expect(await git(repo, ['diff', '--cached', '--name-status'])).toBe(staged);
  });

  it('leaves alone what no version holds, on the way back and on the way forward again', async () => {
    const { repo, store } = await repository();
    const read = (file: string) => fs.readFile(path.join(repo, file), 'utf8');
    await write(repo, '.env', 'KEY=first\n');
    await write(repo, 'cache', 'a file that later is a folder\n');
    await write(repo, 'src/list.ts', 'one\n');
    const before = await store.capture(repo);
    // A turn hides both from Git, and the person goes on with their own.
    await write(repo, '.gitignore', 'build/\n.env\ncache/\n');
    await fs.rm(path.join(repo, 'cache'));
    await write(repo, 'cache/deep/result.bin', 'an hour of work\n');
    await write(repo, 'src/list.ts', 'two\n');
    await write(repo, '.env', 'KEY=mine\n');
    const after = await store.capture(repo);

    const plan = await store.restorePlan(repo, after, before);
    expect({ written: plan.written.sort(), removed: plan.removed, kept: plan.kept.sort() }).toEqual({ written: ['.gitignore', 'src/list.ts'], removed: [], kept: ['.env', 'cache'] });
    await store.restore(repo, after, before);
    expect([await read('.env'), await read('cache/deep/result.bin'), await read('src/list.ts')]).toEqual(['KEY=mine\n', 'an hour of work\n', 'one\n']);

    // Now Git sees both. The version to return to ignored them, so it does not say that they were not there.
    const back = await store.capture(repo);
    expect((await store.restorePlan(repo, back, after)).kept.sort()).toEqual(['.env', 'cache/deep/result.bin']);
    await store.restore(repo, back, after);
    expect([await read('.env'), await read('cache/deep/result.bin'), await read('src/list.ts')]).toEqual(['KEY=mine\n', 'an hour of work\n', 'two\n']);
  });

  it('puts a file in the place of a folder, and a name back in its letters, where only files that leave stood there', async () => {
    const { repo, store } = await repository();
    await write(repo, 'notes', 'one file\n');
    await write(repo, 'Readme.md', 'read me\n');
    const before = await store.capture(repo);
    await fs.rm(path.join(repo, 'notes'));
    await write(repo, 'notes/a.md', 'split\n');
    await fs.rename(path.join(repo, 'Readme.md'), path.join(repo, 'README.md'));
    const after = await store.capture(repo);
    await store.restore(repo, after, before);
    expect(await fs.readFile(path.join(repo, 'notes'), 'utf8')).toBe('one file\n');
    expect((await fs.readdir(repo)).filter((name) => /readme/iu.test(name))).toEqual(['Readme.md']);
  });

  it('names the files that two states of the same base change against each other, and changes neither', async () => {
    const { repo, store } = await repository();
    await write(repo, 'notes.md', 'one\ntwo\nthree\n');
    await git(repo, ['add', '.']);
    await git(repo, ['commit', '--quiet', '-m', 'notes']);
    const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await write(repo, 'app.js', 'left\n');
    await write(repo, 'notes.md', 'ONE\ntwo\nthree\n');
    const left = await store.capture(repo);
    await write(repo, 'app.js', 'right\n');
    await write(repo, 'notes.md', 'one\ntwo\nTHREE\n');
    await write(repo, 'only-right.md', 'new\n');
    const right = await store.capture(repo);
    const status = await git(repo, ['status', '--porcelain=v1']);
    const objects = await git(repo, ['count-objects', '-v']);

    // Other lines of one file, and a file of one side alone, join by themselves.
    expect(await store.conflictsBetween(repo, base, left, right)).toEqual(['app.js']);
    expect(await store.conflictsBetween(repo, base, left, left)).toEqual([]);
    expect(await git(repo, ['status', '--porcelain=v1'])).toBe(status);
    expect(await git(repo, ['count-objects', '-v'])).toBe(objects);
    expect((await git(repo, ['rev-parse', 'HEAD'])).trim()).toBe(base);
  });

  it('keeps the files of a turn through a cleanup of the store, until its task is deleted', async () => {
    const { repo, store } = await repository();
    await write(repo, 'turn.md', 'before\n');
    const before = await store.capture(repo);
    await store.pinTurn(repo, 'task-1', 'run-1', 'before', before);
    await write(repo, 'turn.md', 'after\n');
    const after = await store.capture(repo);
    await store.pinTurn(repo, 'task-1', 'run-1', 'after', after);
    // Another task's end prunes what nothing holds.
    await store.removeTask(repo, 'task-2');
    expect(await store.filesBetween(repo, before, after)).toEqual([{ path: 'turn.md', additions: 1, deletions: 1 }]);
    await store.removeTask(repo, 'task-1');
    await expect(store.filesBetween(repo, before, after)).rejects.toThrow();
  });
});
