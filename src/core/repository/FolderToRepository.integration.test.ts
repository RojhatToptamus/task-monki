import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { git } from '../git/gitCli';
import { planFolder, setUpGit } from './FolderToRepository';

const out = async (folder: string, ...argv: string[]) => (await git(folder, argv)).trim();
/** All that a first commit holds: the names of its files, and every word of every object in the repository. */
const committed = async (folder: string) => (await out(folder, 'ls-tree', '-r', '--name-only', 'HEAD')).split('\n').filter(Boolean);
const everything = async (folder: string) => {
  const objects = (await out(folder, 'rev-list', '--objects', '--all')).split('\n').map((line) => line.split(' ')[0]!);
  return (await Promise.all(objects.map((object) => out(folder, 'cat-file', '-p', object)))).join('\n');
};

// Made up here, so that no scan of this repository finds them.
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const KEY = `-----BEGIN ${'OPENSSH'} PRIVATE KEY-----\n${'b3BlbnNz'.repeat(12)}\n-----END ${'OPENSSH'} PRIVATE KEY-----\n`;

async function project(files: Record<string, string | Buffer>): Promise<{ home: string; folder: string }> {
  const home = await fs.realpath(await testDirectory('folder-to-repository-'));
  const folder = path.join(home, 'code', 'shop');
  for (const [name, words] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), words);
  }
  return { home, folder };
}

describe('a folder that is not in Git', () => {
  it('commits no secret, wherever it stands and however it is written', async () => {
    const secrets: Record<string, string | Buffer> = {
      '.env': 'A=1', '.env.production': 'A=1', 'apps/web/.ENV.local': 'A=1', 'deploy/server.pem': 'x', 'id_ed25519': 'x', '.aws/credentials': 'x', '.npmrc': 'x', 'infra/prod.tfstate': 'x',
      'src/release.ts': `const token = '${TOKEN}';`, 'notes/host key.txt': KEY, 'export.csv': Buffer.from(`id;${TOKEN}`, 'utf16le'), 'src/client.ts': `connect('https://shop:kX9!vQ27pL@db.shop.dev')`,
      'config.yml': 'api_key: 9f8c2ad14be7430d91aa'
    };
    const { home, folder } = await project({ ...secrets, 'src/app.ts': 'export const total = 1;\n', 'README.md': '# Shop\n', 'src/auth.ts': 'const password = form.password;\nconst token: string = process.env.TOKEN;\n', 'compose.yml': 'url: postgres://postgres:postgres@db/shop' });
    await fs.symlink('.env', path.join(folder, 'current-settings'));

    const plan = await planFolder(folder, home);
    expect(plan.kind).toBe('NO_GIT');
    expect(plan.doubtful.sort()).toEqual(['config.yml', 'src/client.ts']);
    // Asking changes nothing.
    await expect(fs.lstat(path.join(folder, '.git'))).rejects.toThrow();
    await expect(fs.lstat(path.join(folder, '.gitignore'))).rejects.toThrow();

    await setUpGit({ path: folder, leaveOut: [], putIn: [] }, undefined, home);
    expect(await committed(folder)).toEqual(['.gitignore', 'README.md', 'compose.yml', 'current-settings', 'src/app.ts', 'src/auth.ts']);
    const words = await everything(folder);
    for (const secret of [TOKEN, 'BEGIN', 'kX9!vQ27pL', '9f8c2ad14be7430d91aa']) expect(words).not.toContain(secret);
    // They are left out from now on too, and nothing is left over.
    expect(await out(folder, 'status', '--porcelain')).toBe('');
    for (const name of Object.keys(secrets)) expect(await fs.readFile(path.join(folder, name))).toEqual(Buffer.from(secrets[name]!));
  });

  it('reads the files again before it commits: a secret that came after the plan stays out', async () => {
    const { home, folder } = await project({ 'src/app.ts': 'export const total = 1;\n' });
    expect((await planFolder(folder, home)).files).toBe(1);
    await fs.writeFile(path.join(folder, 'src/app.ts'), `const token = '${TOKEN}';`);
    await fs.writeFile(path.join(folder, '.env'), 'A=1');
    await setUpGit({ path: folder, leaveOut: [], putIn: ['.env', 'src/app.ts'] }, undefined, home);
    // Only what seems to be a secret can be put in by the person, and never a real one.
    expect(await committed(folder)).toEqual(['.gitignore']);
  });

  it('leaves out what is made again, what is too large and another repository', async () => {
    const { home, folder } = await project({
      '.gitignore': 'dist/', 'dist/app.js': 'x', 'node_modules/left-pad/index.js': 'x', 'web/node_modules/a/index.js': 'x', 'vendor/tool/a.ts': 'x', 'src/app.ts': 'x', 'film.mov': 'x'
    });
    // Its length counts, so nothing has to be written.
    await fs.truncate(path.join(folder, 'film.mov'), 51 * 1024 * 1024);
    await git(path.join(folder, 'vendor/tool'), ['init', '--quiet']);
    const plan = await planFolder(folder, home);
    expect(plan.leftOut).toEqual([
      { path: 'film.mov', why: 'LARGE' }, { path: 'node_modules/', why: 'MADE_AGAIN' }, { path: 'vendor/tool/', why: 'REPOSITORY' }, { path: 'web/node_modules/', why: 'MADE_AGAIN' }
    ]);
    expect(plan.top).toEqual([{ name: 'src', folder: true, files: 1 }, { name: '.gitignore', files: 1 }]);
  });

  it('leaves out what the person takes out, by its exact name, and keeps their own rules', async () => {
    const { home, folder } = await project({ '.gitignore': '# mine\ndist/', 'dist/app.js': 'x', 'node_modules/a/index.js': 'x', 'drafts/a.md': 'x', 'src/app.ts': 'x', 'odd [1]*.md': 'x', 'odd 1.md': 'x' });
    await setUpGit({ path: folder, leaveOut: ['drafts', 'odd [1]*.md'], putIn: [] }, undefined, home);
    expect(await committed(folder)).toEqual(['.gitignore', 'odd 1.md', 'src/app.ts']);
    expect(await out(folder, 'status', '--porcelain')).toBe('');
    expect((await fs.readFile(path.join(folder, '.gitignore'), 'utf8')).startsWith('# mine\ndist/\n\n')).toBe(true);
  });

  it('is as it was where the commit does not come', async () => {
    const { home, folder } = await project({ 'src/app.ts': 'x', '.env': 'A=1' });
    await fs.symlink(path.join(home, 'elsewhere'), path.join(folder, '.gitignore'));
    await expect(setUpGit({ path: folder, leaveOut: [], putIn: [] }, undefined, home)).rejects.toThrow('is a link');
    await expect(fs.lstat(path.join(folder, '.git'))).rejects.toThrow();
    await fs.rm(path.join(folder, '.gitignore'));
    await fs.chmod(path.join(folder, 'src/app.ts'), 0);
    if (process.getuid?.() !== 0 && process.platform !== 'win32') {
      await expect(setUpGit({ path: folder, leaveOut: [], putIn: [] }, undefined, home)).rejects.toThrow('nobody knows what is in it');
      expect((await fs.readdir(folder)).sort()).toEqual(['.env', 'src']);
    }
  });

  it('is never the one that holds everything', async () => {
    const { home } = await project({ 'a.txt': 'x' });
    for (const folder of [home, path.dirname(home), path.parse(home).root]) await expect(planFolder(folder, home)).rejects.toThrow('Choose the folder of one project');
  });
});

describe('a repository without a commit', () => {
  it('commits no secret that somebody staged, and one with a commit is left alone', async () => {
    const { home, folder } = await project({ '.env': 'A=1', 'src/app.ts': 'x' });
    await git(folder, ['init', '--quiet']);
    await git(folder, ['add', '--force', '.']);
    expect(await planFolder(folder, home)).toMatchObject({ kind: 'NO_COMMIT', files: 1, leftOut: [{ path: '.env', why: 'SECRET' }] });
    await setUpGit({ path: folder, leaveOut: [], putIn: [] }, undefined, home);
    expect(await committed(folder)).toEqual(['.gitignore', 'src/app.ts']);
    const head = await out(folder, 'rev-parse', 'HEAD');
    expect(await planFolder(folder, home)).toMatchObject({ kind: 'REPOSITORY', files: 0 });
    await setUpGit({ path: folder, leaveOut: [], putIn: [] }, undefined, home);
    expect(await out(folder, 'rev-parse', 'HEAD')).toBe(head);
  });
});
