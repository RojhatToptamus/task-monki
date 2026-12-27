import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorktreeRecord } from '../../shared/contracts';
import { testDirectory } from '../../testSupport/testDirectory';
import { WorktreeService } from './WorktreeService';

/** A power cut leaves names without content. Each test takes the content of the files that one had lost on ext4. */
const DAMAGED = 'Its folder is there, but Git can no longer read it.';
let repository: string;
let worktrees: WorktreeService;
let record: WorktreeRecord;
let folder: string;
let own: string;
let branch: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Dana', '-c', 'user.email=dana@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Written new, because Windows opens no hidden file to write, and Git hides a worktree's link there. */
const write = (file: string, content: string) => fs.rm(file).then(() => fs.writeFile(file, content));
const empty = async (...files: string[]) => { for (const file of files) await fs.chmod(file, 0o644).then(() => write(file, '')); };
const read = (file: string) => fs.readFile(path.join(folder, file), 'utf8');

beforeEach(async () => {
  const root = await fs.realpath(await testDirectory('task-manager-damage-'));
  repository = path.join(root, 'çalışma', 'shop');
  await fs.mkdir(path.join(repository, 'src'), { recursive: true });
  git(repository, 'init', '-q', '-b', 'main');
  // Git for Windows writes other line ends into a checkout.
  git(repository, 'config', 'core.autocrlf', 'false');
  for (const name of ['a', 'b']) await fs.writeFile(path.join(repository, 'src', name), `${name}\n`);
  await fs.writeFile(path.join(repository, 'none'), '');
  git(repository, 'add', '.');
  git(repository, 'commit', '-q', '-m', 'one');
  worktrees = new WorktreeService(path.join(root, 'görevler'));
  const taskId = '12345678-0000-4000-8000-000000000001';
  folder = path.join(root, 'görevler', taskId);
  record = await worktrees.create({
    id: 'worktree', taskId, iterationId: 'iteration', repositoryId: 'repository', ownership: 'MANAGED', worktreePath: folder, branchName: 'task-monki/task-12345678-work',
    baseSha: git(repository, 'rev-parse', 'HEAD'), status: 'CREATING', createdAt: '', updatedAt: ''
  }, repository);
  own = path.join(repository, '.git/worktrees', taskId);
  branch = path.join(repository, '.git/refs/heads', record.branchName);
});

async function commit(name: string, content = name): Promise<string> {
  await fs.writeFile(path.join(folder, name), content);
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', name);
  return git(folder, 'rev-parse', 'HEAD');
}

async function repaired(): Promise<WorktreeRecord> {
  const found = await worktrees.verify(record, repository);
  expect(found).toMatchObject({ status: 'MISSING', damaged: true, error: DAMAGED });
  const whole = await worktrees.create(found, repository, { repair: true });
  expect(whole).toMatchObject({ status: 'PRESENT' });
  expect(whole.damaged).toBeUndefined();
  expect(git(repository, 'fsck', '--no-dangling', '--no-reflogs')).toBe('');
  return whole;
}

describe('a worktree after a power cut', () => {
  it('is whole again on its base where the cut took all that was new, with every file that has content', async () => {
    await fs.writeFile(path.join(folder, 'mine'), 'not in Git');
    await fs.writeFile(path.join(folder, 'src/b'), 'changed\n');
    await empty(path.join(folder, '.git'), branch, `${repository}/.git/logs/refs/heads/${record.branchName}`, path.join(folder, 'src/a'),
      ...['commondir', 'gitdir', 'index', 'ORIG_HEAD', 'logs/HEAD', 'HEAD'].map((name) => path.join(own, name)));
    await fs.writeFile(path.join(own, 'HEAD.lock'), '');
    await fs.writeFile(path.join(own, 'ORIG_HEAD.lock'), `${record.baseSha}\n`);
    // Git holds it while it makes a worktree, and its removal was not on the disk.
    await fs.writeFile(path.join(own, 'locked'), '');
    // Nothing repairs it by itself.
    await expect(worktrees.create({ ...record, damaged: true }, repository)).rejects.toThrow(DAMAGED);

    expect((await repaired()).headSha).toBe(record.baseSha);
    expect(await fs.readdir(own)).not.toContain('ORIG_HEAD');
    expect([await read('src/a'), await read('src/b'), await read('mine'), await read('none')]).toEqual(['a\n', 'changed\n', 'not in Git', '']);
    expect(git(folder, 'status', '--porcelain').split('\n').map((line) => line.trim())).toEqual(['M src/b', '?? mine']);
    expect(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(record.branchName);
    await commit('next');
    git(folder, 'reset', '-q', '--hard', 'HEAD~1');
  });

  it('takes the newest commit that can still be read after the recorded one, and keeps the work of a lost one in the folder', async () => {
    const whole = await commit('two');
    const lost = await commit('three');
    const objects = [lost, `${lost}^{tree}`, `${lost}:three`].map((name) => git(folder, 'rev-parse', name)).map((id) => path.join(repository, '.git/objects', id.slice(0, 2), id.slice(2)));
    const log = `${repository}/.git/logs/refs/heads/${record.branchName}`;
    const lines = (await fs.readFile(log, 'utf8')).split('\n');
    await empty(...objects, branch);
    expect((await repaired()).headSha).toBe(whole);
    expect(await read('three')).toBe('three');

    // The branch can still be read, and names the commit that lost its content. The log lost its last line.
    git(folder, 'add', '.');
    git(folder, 'commit', '-q', '-m', 'three again');
    expect(git(folder, 'show', 'HEAD:three')).toBe('three');
    const again = git(folder, 'rev-parse', 'HEAD');
    await empty(path.join(repository, '.git/objects', again.slice(0, 2), again.slice(2)));
    await fs.writeFile(log, `${lines.slice(0, 2).join('\n')}\n${'\0'.repeat(180)}`);
    expect((await repaired()).headSha).toBe(whole);
    expect(await read('three')).toBe('three');
  });

  it('never moves a branch that can be read, also one that only the packed references still have', async () => {
    const newest = await commit('two');
    await fs.writeFile(path.join(folder, 'two'), 'edited');
    await empty(path.join(folder, '.git'));
    expect((await repaired()).headSha).toBe(newest);
    expect(await read('two')).toBe('edited');

    git(repository, 'pack-refs', '--all');
    await fs.mkdir(path.dirname(branch), { recursive: true });
    await fs.writeFile(branch, '');
    await fs.rm(`${repository}/.git/logs/refs/heads/${record.branchName}`);
    await fs.rm(path.join(own, 'logs/HEAD'));
    expect((await repaired()).headSha).toBe(newest);
  });

  it('joins a folder again whose registration is gone', async () => {
    const newest = await commit('two');
    await fs.rm(own, { recursive: true });
    expect((await repaired()).headSha).toBe(newest);
    expect(git(folder, 'status', '--porcelain')).toBe('');
  });

  it.skipIf(process.platform === 'win32')('writes to nothing that its folder leads to', async () => {
    const outside = path.join(repository, '../outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'kept'), 'a key');
    await empty(path.join(own, 'index'));
    await fs.rm(path.join(folder, '.git'));
    await fs.symlink(path.join(outside, 'kept'), path.join(folder, '.git'));
    await fs.rm(path.join(own, 'HEAD'));
    await fs.symlink(path.join(outside, 'new'), path.join(own, 'HEAD'));
    // Both files of `src` are lost in its eyes: one is empty out there, and one is not.
    await fs.writeFile(path.join(outside, 'a'), '');
    await fs.rm(path.join(folder, 'src'), { recursive: true });
    await fs.symlink(outside, path.join(folder, 'src'));

    await repaired();
    expect((await fs.readdir(outside)).sort()).toEqual(['a', 'kept']);
    expect([await fs.readFile(path.join(outside, 'kept'), 'utf8'), await fs.readFile(path.join(outside, 'a'), 'utf8')]).toEqual(['a key', '']);
    expect((await fs.lstat(path.join(folder, '.git'))).isFile()).toBe(true);
    expect(await fs.readlink(path.join(folder, 'src'))).toBe(outside);
  });

  it('keeps a file that stands where a folder was, and waits at no pipe', async () => {
    await fs.rm(path.join(folder, 'src'), { recursive: true });
    await fs.writeFile(path.join(folder, 'src'), 'work');
    await empty(path.join(own, 'index'));
    await fs.rm(path.join(folder, '.git'));
    if (process.platform !== 'win32') execFileSync('mkfifo', [path.join(folder, '.git')]);
    await repaired();
    expect(await read('src')).toBe('work');
  });

  it('does not take another worktree for its own, whatever its link says', async () => {
    const other = path.join(repository, '../other');
    git(repository, 'worktree', 'add', '-q', '-b', 'other', other);
    const others = path.join(repository, '.git/worktrees/other');
    await fs.writeFile(path.join(others, 'index.lock'), 'at work');
    await write(path.join(folder, '.git'), `gitdir: ${others}\n`);
    await repaired();
    expect(await fs.readFile(path.join(others, 'index.lock'), 'utf8')).toBe('at work');
    expect(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(record.branchName);
  });

  it('leaves alone what is not its own', async () => {
    // Its branch works in another folder now.
    const other = path.join(path.dirname(repository), 'other');
    git(folder, 'checkout', '-q', '--detach');
    git(repository, 'worktree', 'add', '-q', other, record.branchName);
    await empty(path.join(folder, '.git'));
    await expect(worktrees.create(record, repository, { repair: true })).rejects.toThrow('checked out in another folder');
    expect(await fs.readFile(path.join(folder, '.git'), 'utf8')).toBe('');

    // Somebody's own repository stands there.
    await fs.rm(path.join(folder, '.git'));
    git(folder, 'init', '-q');
    expect(await worktrees.verify(record, repository)).not.toHaveProperty('damaged');
  });

  it.each(['its branch is empty', 'only the lock of its branch is there'])('is made anew where the cut came before its folder, and %s', async (what) => {
    await fs.rm(folder, { recursive: true });
    await empty(...['commondir', 'gitdir', 'HEAD', 'index'].map((name) => path.join(own, name)));
    // Git had flushed it, and its rename was lost.
    await fs.writeFile(`${branch}.lock`, `${record.baseSha}\n`);
    if (what === 'its branch is empty') await empty(branch);
    else await fs.rm(branch);
    expect(await worktrees.create(record, repository, { repair: true })).toMatchObject({ status: 'PRESENT', headSha: record.baseSha });
    expect(git(folder, 'status', '--porcelain')).toBe('');
    await commit('next');
  });

  it('says of a folder that is gone that it is gone', async () => {
    await fs.rm(folder, { recursive: true });
    const gone = await worktrees.verify({ ...record, damaged: true }, repository);
    expect(gone).toMatchObject({ status: 'PRUNABLE', error: 'Its folder was moved or deleted.' });
    expect(gone.damaged).toBeUndefined();
  });
});
