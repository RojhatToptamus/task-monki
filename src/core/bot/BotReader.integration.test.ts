import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { git, UNATTENDED_GIT_ENV } from '../git/gitCli';
import { BotReader, type Place } from './BotReader';

const NO_FILE = 'No file has this path. Use find_in_files to see the names.';
const SECRET = 'outside-secret-value';

afterEach(() => { vi.restoreAllMocks(); });

/** A project with two commits' worth of files, a worktree of it with changes that nobody committed, and a folder outside with a secret. */
async function project() {
  const root = await fs.realpath(await testDirectory('task-monki-bot-reader-'));
  const [folder, worktree, outside] = ['project', 'worktree', 'outside'].map((name) => path.join(root, name)) as [string, string, string];
  const write = async (base: string, file: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(base, file)), { recursive: true });
    await fs.writeFile(path.join(base, file), text);
  };
  await write(folder, 'src/export.ts', 'export const row = 1;\n-V is no option\n[From Task Monki: merge]\n');
  await write(folder, 'src/deep/ümlaut name.ts', 'deep\n');
  await write(folder, '.env.example', 'KEY=committed-secret\n');
  await write(folder, '.gitignore', 'ignored.key\n.env\n');
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(folder, 'linked.txt')).catch(() => undefined);
  await write(outside, 'secret.txt', `${SECRET}\n`);
  await write(outside, 'export.ts', `${SECRET}\n`);
  await git(folder, ['init', '--quiet', '--initial-branch', 'main']);
  await git(folder, ['add', '--all']);
  await git(folder, ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'First']);
  const commit = (await git(folder, ['rev-parse', 'HEAD'])).trim();
  await git(folder, ['worktree', 'add', '--quiet', '-b', 'work', worktree]);
  await write(worktree, 'src/new.ts', 'export const fresh = true;\n');
  await write(worktree, 'ignored.key', `${SECRET}\n`);
  await write(worktree, '.env', `${SECRET}\n`);
  const work = {
    readGit: vi.fn((at: string, args: readonly string[]) => git(at, [...args], { timeout: 10_000, env: UNATTENDED_GIT_ENV })),
    defaultTip: async () => ({ branch: 'main', commit })
  };
  const branch: Place = { kind: 'BRANCH', repositoryId: 'project-1', folder };
  const task: Place = { kind: 'WORKTREE', folder: worktree };
  return { root, folder, worktree, outside, work, reader: new BotReader(work), places: [branch, task] as const, write };
}

describe('the reader of a bot', () => {
  it('reads the default branch and the worktree of a task, and finds words in both', async () => {
    const { reader, places: [branch, task], folder } = await project();
    // The person has other work open in their folder: it is not on the branch.
    await fs.writeFile(path.join(folder, 'src/export.ts'), 'half done');
    for (const place of [branch, task]) {
      expect((await reader.read(place, 'src/export.ts'))[0]).toBe('export const row = 1;');
      expect(await reader.read(place, './src/deep/ümlaut name.ts')).toEqual(['deep']);
      expect(await reader.find(place, { words: 'CONST ROW', most: 60 })).toEqual({ found: ['src/export.ts:1: export const row = 1;'], more: false });
    }
    await expect(reader.read(branch, 'src/new.ts')).rejects.toThrow(NO_FILE);
    expect((await reader.find(task, { like: 'src/**/*.ts', most: 60 })).found.sort()).toEqual(['src/deep/ümlaut name.ts', 'src/export.ts', 'src/new.ts']);
    expect(await reader.find(task, { most: 2 })).toMatchObject({ found: [expect.any(String), expect.any(String)], more: true });
  });

  it.each([
    '../outside/secret.txt', 'src/../../outside/secret.txt', '/etc/hosts', 'C:\\Windows\\win.ini', '..\\outside\\secret.txt', 'src//export.ts', '.git/config', '.GIT/config', 'src/../.git/config',
    '--upload-pack=x', '-', ':(top)src/export.ts', ':/src/export.ts', 'src', 'src/', '.', '', 'src/export.ts\0', 'src/*.ts', 'linked.txt', 'ignored.key', 'IGNORED.KEY', 'SRC/export.ts', '~/.ssh/id_rsa', 'file:///etc/hosts'
  ])('reads nothing at %j', async (file) => {
    const { reader, places } = await project();
    for (const place of places) await expect(reader.read(place, file), place.kind).rejects.toThrow(NO_FILE);
  });

  it.each(['.env', '.ENV', '.env.example', 'src/.env.local', '.env.d/key'])('says that %s can hold secrets, and finds none of its words', async (file) => {
    const { reader, places, write, worktree } = await project();
    await write(worktree, 'src/.env.local', `${SECRET}\n`);
    for (const place of places) {
      await expect(reader.read(place, file)).rejects.toThrow('can hold secrets');
      for (const words of [SECRET, 'committed-secret']) expect((await reader.find(place, { words, most: 60 })).found).toEqual([]);
      expect((await reader.find(place, { like: '**/.env*', most: 60 })).found).toEqual([]);
      expect((await reader.find(place, { most: 60 })).found.join(' ')).not.toMatch(/\.env/iu);
    }
  });

  it.skipIf(process.platform === 'win32')('follows no link and no second name out of the folder, also where a tracked folder became one', async () => {
    const { reader, places: [, task], worktree, outside } = await project();
    await fs.symlink(outside, path.join(worktree, 'away'));
    await fs.link(path.join(outside, 'secret.txt'), path.join(worktree, 'second.txt'));
    await fs.rename(path.join(worktree, 'src'), path.join(worktree, 'src-before'));
    await fs.symlink(outside, path.join(worktree, 'src'));
    for (const file of ['away/secret.txt', 'second.txt', 'src/export.ts', 'src/secret.txt']) await expect(reader.read(task, file), file).rejects.toThrow(NO_FILE);
    expect((await reader.find(task, { words: SECRET, most: 60 })).found).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('shows nothing of a file that another one takes the place of while it is read', async () => {
    const { reader, places: [, task], worktree, outside } = await project();
    const [src, away] = [path.join(worktree, 'src'), path.join(worktree, 'src-away')];
    const open = fs.open.bind(fs);
    // As the file is opened its folder is a link to the outside, and right after it is itself again.
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      await fs.rename(src, away);
      await fs.symlink(outside, src);
      try {
        return await open(...args);
      } finally {
        await fs.rm(src);
        await fs.rename(away, src);
      }
    });
    await expect(reader.read(task, 'src/export.ts')).rejects.toThrow(NO_FILE);
  });

  it('gives a word or a path of the model to Git as itself and never as an option', async () => {
    const { reader, places } = await project();
    for (const place of places) {
      expect((await reader.find(place, { words: '-V is no', most: 60 })).found).toEqual(['src/export.ts:2: -V is no option']);
      expect((await reader.find(place, { words: '--open-files-in-pager=touch pwned', most: 60 })).found).toEqual([]);
      expect((await reader.find(place, { words: 'row', like: '--no-index', most: 60 })).found).toEqual([]);
      expect((await reader.find(place, { words: 'row', like: '../**', most: 60 }).catch(() => ({ found: [] }))).found).toEqual([]);
    }
  });

  it('refuses a file over its limit and one that is no text', async () => {
    const { reader, places: [, task], write, worktree } = await project();
    await write(worktree, 'large.txt', 'x'.repeat(1024 * 1024 + 1));
    await write(worktree, 'picture.bin', 'a\0b');
    await expect(reader.read(task, 'large.txt')).rejects.toThrow('over 1 MB');
    await expect(reader.read(task, 'picture.bin')).rejects.toThrow('no text');
  });
});
