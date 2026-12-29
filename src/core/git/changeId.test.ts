import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { changeId } from './changeId';
import { git } from './gitCli';

const LINES = 'abcdefghijklmnopqrst'.split('');

describe('changeId', () => {
  let folder: string;
  const write = (file: string, content: string | Buffer) => fs.writeFile(path.join(folder, file), content);
  const commit = async () => {
    await git(folder, ['add', '-A']);
    await git(folder, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Change']);
    return (await git(folder, ['rev-parse', 'HEAD'])).trim();
  };
  const idOf = async (base = 'main', tree = 'HEAD') => changeId({
    cwd: folder, scratch: folder, base: (await git(folder, ['merge-base', base, tree])).trim(), tree: (await git(folder, ['rev-parse', `${tree}^{tree}`])).trim()
  });
  /** The id after one more edit of the task, which goes again. */
  const after = async (base: string, edit: () => Promise<unknown>) => {
    await edit();
    await git(folder, ['add', '-A']);
    const id = await changeId({ cwd: folder, scratch: folder, base, tree: (await git(folder, ['write-tree'])).trim() });
    await git(folder, ['reset', '-q', '--hard']);
    return id;
  };

  beforeEach(async () => {
    folder = await testDirectory('task-monki-change-id-');
    await git(folder, ['init', '-q', '-b', 'main']);
    await write('text.txt', LINES.join('\n'));
    await write('run.sh', 'true\n');
    await write('picture.bin', Buffer.from([0, 1, 2]));
    await write('latin.txt', Buffer.from('caf\xe9\n', 'latin1'));
    await commit();
    await git(folder, ['checkout', '-qb', 'task']);
    await write('text.txt', LINES.join('\n').replace('r', 'R'));
    await commit();
  });

  it('stays the same when only the base moved, and nothing collided', async () => {
    const id = await idOf();
    expect(id).toMatch(/^[0-9a-f]{40}$/u);
    await git(folder, ['checkout', '-q', 'main']);
    await write('text.txt', LINES.join('\n').replace('a', 'A'));
    await write('other.txt', 'New on main.\n');
    await commit();
    await git(folder, ['checkout', '-q', 'task']);
    const treeBefore = (await git(folder, ['rev-parse', 'HEAD^{tree}'])).trim();
    await git(folder, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'merge', '-q', '--no-edit', 'main']);
    expect((await git(folder, ['rev-parse', 'HEAD^{tree}'])).trim()).not.toBe(treeBefore);
    expect(await idOf()).toBe(id);
  });

  it('is another one after each edit: a space, a mode, a binary file, a byte that is no text, a new empty file, a name', async () => {
    const edits: Array<() => Promise<unknown>> = [
      async () => undefined,
      () => write('text.txt', `${LINES.join('\n').replace('r', 'R')} `),
      () => fs.chmod(path.join(folder, 'run.sh'), 0o755),
      () => write('picture.bin', Buffer.from([0, 1, 3])),
      () => write('picture.bin', Buffer.from([0, 1, 4])),
      () => write('latin.txt', Buffer.from('caf\xe8\n', 'latin1')),
      () => write('latin.txt', Buffer.from('caf\xe7\n', 'latin1')),
      () => write('empty.txt', ''),
      () => fs.rename(path.join(folder, 'run.sh'), path.join(folder, 'start.sh'))
    ];
    // Windows keeps no mode of a file.
    const kept = process.platform === 'win32' ? edits.filter((_edit, index) => index !== 2) : edits;
    const base = (await git(folder, ['rev-parse', 'main'])).trim();
    const ids: unknown[] = [];
    for (const edit of kept) ids.push(await after(base, edit));
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(kept.length);
  });

  it('is nothing without a change, and leaves no file behind', async () => {
    expect(await idOf('HEAD')).toBeUndefined();
    expect((await fs.readdir(folder)).filter((name) => name.startsWith('patch-'))).toEqual([]);
  });
});
