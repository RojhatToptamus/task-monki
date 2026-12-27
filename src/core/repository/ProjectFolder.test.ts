import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Repository, Task } from '../../shared/contracts';
import { testDirectory } from '../../testSupport/testDirectory';
import { git } from '../git/gitCli';
import { keepNoProjectFolder, makeProjectFolder, projectPlace } from './ProjectFolder';

const out = async (folder: string, ...argv: string[]) => (await git(folder, argv)).trim();

describe('the folder of a new project', () => {
  it('is a repository with one empty commit, and is taken again after a try that stopped there', async () => {
    const home = await testDirectory('project-folder-');
    const folder = await makeProjectFolder('~/code/tea-timer', undefined, home);
    expect(folder).toBe(path.join(home, 'code', 'tea-timer'));
    expect([await out(folder, 'rev-list', '--count', 'HEAD'), await out(folder, 'ls-tree', 'HEAD'), await out(folder, 'status', '--porcelain')]).toEqual(['1', '', '']);
    const head = await out(folder, 'rev-parse', 'HEAD');
    expect(await makeProjectFolder(folder, undefined, home)).toBe(folder);
    expect(await out(folder, 'rev-parse', 'HEAD')).toBe(head);
    // A try can stop between the folder and its commit too.
    const half = path.join(home, 'half');
    await fs.mkdir(half);
    await git(half, ['init', '--quiet']);
    await makeProjectFolder(half, undefined, home);
    expect(await out(half, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('never takes a folder that holds something, and changes nothing in it', async () => {
    const home = await testDirectory('project-folder-');
    const files = path.join(home, 'notes');
    await fs.mkdir(files);
    await fs.writeFile(path.join(files, 'mine.txt'), 'mine');
    await expect(makeProjectFolder(files, undefined, home)).rejects.toThrow('This folder already exists and has files in it.');
    expect(await fs.readdir(files)).toEqual(['mine.txt']);
    // Work that is only in Git, with nothing checked out.
    const work = await makeProjectFolder('~/work', undefined, home);
    await git(work, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Second']);
    await expect(makeProjectFolder(work, undefined, home)).rejects.toThrow('has files in it');
    await fs.writeFile(path.join(home, 'file'), '');
    await expect(makeProjectFolder('~/file', undefined, home)).rejects.toThrow('A file with this name already exists.');
  });

  it.each(['tea-timer', '', '~/.hidden', '~/-rf', '~/a:b', '~/end. '])('is not made from %j', async (given) => {
    const home = await testDirectory('project-folder-');
    await expect(makeProjectFolder(given, undefined, home)).rejects.toThrow();
    expect(await fs.readdir(home)).toEqual([]);
  });
});

describe('where a new project goes by itself', () => {
  const home = path.resolve('/home/dana');
  const repository = (id: string, folder: string, more: Partial<Repository> = {}) => ({ id, kind: 'FOLDER', path: path.join(home, folder), status: 'AVAILABLE', ...more }) as Repository;
  const task = (repositoryId: string, createdAt: string) => ({ repositoryId, createdAt }) as Task;
  const place = (...parts: string[]) => ['~', ...parts].join(path.sep);

  it('is beside the project that the person worked on last, and never a folder that syncs', () => {
    const shop = repository('shop', 'work/shop');
    const site = repository('site', 'sites/site');
    expect(projectPlace([shop, site], [task('shop', '2'), task('site', '1')], home)).toBe(place('work'));
    expect(projectPlace([shop, site], [], home)).toBe(place('work'));
    expect(projectPlace([repository('a', 'Documents/a')], [], home)).toBe(place('code'));
    expect(projectPlace([repository('a', 'Desktop/deep/a')], [], home)).toBe(place('code'));
    expect(projectPlace([repository('none', 'data/no-project', { noProject: true })], [task('none', '3')], home)).toBe(place('code'));
    expect(projectPlace([], [], home)).toBe(place('code'));
    expect(projectPlace([repository('a', 'a')], [], home)).toBe('~');
  });
});

it('gives chats without a project one folder that is the same whenever it is made', async () => {
  const root = await testDirectory('no-project-');
  const folders = [path.join(root, 'a'), path.join(root, 'b')];
  for (const folder of [...folders, folders[0]!]) await keepNoProjectFolder(folder);
  const heads = await Promise.all(folders.map((folder) => out(folder, 'rev-parse', 'HEAD')));
  expect(heads[0]).toBe(heads[1]);
  expect(await fs.readdir(folders[0]!)).toEqual(['.git']);
});
