import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FolderPlan, LeftOutWhy, SetUpGitRequest } from '../../shared/folderPlan';
import type { GitIdentity } from '../../shared/taskCommits';
import { UserFacingError } from '../../shared/userFacingError';
import { git, gitSucceeds, GIT_HOOKS_OFF_ENV } from '../git/gitCli';
import { holdsSecret, looksSecret, MADE_AGAIN, secretName } from './folderSecrets';
import { expanded, firstCommit, firstRepository } from './ProjectFolder';

/** Larger files are no source, and a Git host refuses them. */
const MOST_BYTES = 50 * 1024 * 1024;
/** In a larger text only a real secret is looked for, not what seems to be one. */
const MOST_OF_DOUBT = 2 * 1024 * 1024;
const LIST_MS = 60_000;
const ADD_MS = 300_000;
const READ_AT_ONCE = 8;
/** So often files that change while they are read are read again. */
const TRIES = 3;

/** What of a folder goes into its first commit, and what never does. Nothing in the folder changes. */
export async function planFolder(given: string, home = os.homedir()): Promise<FolderPlan> {
  const { folder, kind } = await kindOf(given, home);
  if (kind === 'REPOSITORY') return { kind, folder, files: 0, top: [], leftOut: [], doubtful: [] };
  const { goes, leftOut, doubtful } = await sorted(folder, kind);
  return { kind, folder, files: goes.length, top: atTop(goes), leftOut, doubtful };
}

/**
 * Gives a folder its repository and its first commit. What stays out is written into its `.gitignore`. Everything is looked at
 * again now, because files can change after the person saw the plan, and once more as it stands in the index: only what was
 * read there is committed. If a step fails, the folder is as it was.
 */
export async function setUpGit({ path: given, leaveOut, putIn }: SetUpGitRequest, kept: GitIdentity | undefined, home = os.homedir()): Promise<string> {
  const { folder, kind } = await kindOf(given, home);
  if (kind === 'REPOSITORY') return folder;
  const ignore = path.join(folder, '.gitignore');
  const before = await ownFile(ignore);
  const env = { ...GIT_HOOKS_OFF_ENV };
  const index = kind === 'NO_COMMIT' ? path.resolve(folder, (await git(folder, ['rev-parse', '--git-path', 'index'])).trim()) : undefined;
  const staged = index && await fs.readFile(index).catch(() => undefined);
  try {
    if (kind === 'NO_GIT') await firstRepository(folder);
    for (let tries = 0; ; tries += 1) {
      const { goes, leftOut, doubtful } = await sorted(folder, kind);
      const known = new Set(goes.map((file) => file.split('/')[0]!));
      const taken = new Set(leaveOut.filter((name) => known.has(name)));
      const wanted = new Set(putIn);
      const out = [...leftOut.map((entry) => entry.path), ...doubtful.filter((file) => !wanted.has(file)), ...[...taken].map((name) => (goes.some((file) => file.startsWith(`${name}/`)) ? `${name}/` : name))];
      const rules = withLines(before, [...new Set(out.map(ignoreLine))]);
      if (rules) await fs.writeFile(ignore, rules);
      const files = [...goes.filter((file) => file !== '.gitignore' && !taken.has(file.split('/')[0]!)), ...doubtful.filter((file) => wanted.has(file)), ...(rules ? ['.gitignore'] : [])];
      await git(folder, ['read-tree', '--empty'], { env });
      if (files.length) await git(folder, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, stdin: files.join('\0'), timeout: ADD_MS });
      // What is in the index now was read before it came there. It is read again, and has to be the same still.
      const bad = (await read(folder, files)).filter(({ file, found }) => found !== undefined && !(found === 'DOUBTFUL' && wanted.has(file)));
      const changed = await git(folder, ['diff', '--name-only', '--no-ext-diff', '-z'], { env, timeout: LIST_MS });
      if (!bad.length && !changed) break;
      if (tries + 1 >= TRIES) throw new UserFacingError('Files in the folder change all the time. Close what writes there, then try again.');
    }
    await firstCommit(folder, kept, env);
    return folder;
  } catch (error) {
    if (kind === 'NO_GIT') await fs.rm(path.join(folder, '.git'), { recursive: true, force: true });
    else if (index) await (staged ? fs.writeFile(index, staged) : fs.rm(index, { force: true }));
    await (before === undefined ? fs.rm(ignore, { force: true }) : fs.writeFile(ignore, before));
    throw error;
  }
}

async function kindOf(given: string, home: string): Promise<Pick<FolderPlan, 'folder' | 'kind'>> {
  const folder = await fs.realpath(expanded(given.trim(), home)).catch(() => { throw new UserFacingError('There is no folder at this path.'); });
  if (!(await fs.stat(folder)).isDirectory()) throw new UserFacingError('There is no folder at this path.');
  const top = await git(folder, ['rev-parse', '--show-toplevel']).then((out) => out.trim(), () => undefined);
  if (top !== undefined) return { folder, kind: await gitSucceeds(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']) ? 'REPOSITORY' : 'NO_COMMIT' };
  // One that is there and cannot be read is no folder without Git: a new one would lie over it.
  if (await fs.lstat(path.join(folder, '.git')).then(() => true, () => false)) {
    throw new UserFacingError('Git could not read this folder as a repository.', { detail: await git(folder, ['status']).then(() => '', (error: unknown) => (error instanceof Error ? error.message : String(error))) });
  }
  const own = await fs.realpath(home).catch(() => home);
  if (folder === path.parse(folder).root || own === folder || own.startsWith(folder + path.sep)) throw new UserFacingError('Choose the folder of one project, not the one that holds everything.');
  return { folder, kind: 'NO_GIT' };
}

interface Sorted { goes: string[]; leftOut: FolderPlan['leftOut']; doubtful: string[] }

/** The files that Git would take, each of them read. */
async function sorted(folder: string, kind: 'NO_GIT' | 'NO_COMMIT'): Promise<Sorted> {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-folder-'));
  try {
    // A repository beside the folder lists its files by all ignore rules, and leaves nothing in it.
    if (kind === 'NO_GIT') await git(scratch, ['init', '--quiet', '--bare', scratch]);
    const list = async (...args: string[]) => (await git(folder, [...(kind === 'NO_GIT' ? [`--git-dir=${scratch}`, `--work-tree=${folder}`] : []), 'ls-files', '-z', ...args], {
      // Of a repository without a commit its index counts for nothing: what stands there is read like all else.
      timeout: LIST_MS, env: { GIT_INDEX_FILE: path.join(scratch, 'no-index') }
    })).split('\0').filter(Boolean);
    const again = MADE_AGAIN.map((name) => `--exclude=${name}`);
    const [files, made] = await Promise.all([
      list('--others', '--exclude-standard', ...again),
      list('--others', '--ignored', '--directory', ...again)
    ]);
    const isMade = (file: string) => file.split('/').some((part) => MADE_AGAIN.some((name) => name === part));
    // A folder that holds nothing else is named too, and other files can come there.
    const leftOut: FolderPlan['leftOut'] = made.filter((entry) => isMade(path.posix.basename(entry))).map((entry) => ({ path: entry, why: 'MADE_AGAIN' }));
    const toRead: string[] = [];
    for (const file of files) {
      if (isMade(file)) continue;
      // Git names a folder that is a repository of its own as one thing.
      if (file.endsWith('/')) leftOut.push({ path: file, why: 'REPOSITORY' });
      else if (secretName(file)) leftOut.push({ path: file, why: 'SECRET' });
      else toRead.push(file);
    }
    const [goes, doubtful]: [string[], string[]] = [[], []];
    for (const { file, found } of await read(folder, toRead)) {
      if (found === undefined) goes.push(file);
      else if (found === 'DOUBTFUL') doubtful.push(file);
      else if (found !== 'GONE') leftOut.push({ path: file, why: found });
    }
    return { goes, leftOut: shortened(leftOut), doubtful };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/** What stands in each file. One that cannot be read is no file that anybody knows to be harmless, so nothing goes on. */
async function read(folder: string, files: readonly string[]): Promise<Array<{ file: string; found?: LeftOutWhy | 'DOUBTFUL' | 'GONE' }>> {
  const results = new Array<{ file: string; found?: LeftOutWhy | 'DOUBTFUL' | 'GONE' }>(files.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, files.length) }, async () => {
    while (next < files.length) {
      const index = next++;
      const file = files[index]!;
      const found = await whatIsIn(path.join(folder, file)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return 'GONE' as const;
        throw new UserFacingError(`${file} could not be read, so nobody knows what is in it.`, { detail: error.message });
      });
      results[index] = { file, ...(found ? { found } : {}) };
    }
  }));
  return results;
}

async function whatIsIn(file: string): Promise<LeftOutWhy | 'DOUBTFUL' | undefined> {
  const stat = await fs.lstat(file);
  // Of a link Git keeps only where it leads.
  if (stat.isSymbolicLink()) return undefined;
  if (stat.size > MOST_BYTES) return 'LARGE';
  const bytes = await fs.readFile(file);
  const isText = !bytes.includes(0);
  // Letters of two bytes each have a zero between them.
  const text = isText ? bytes.toString('latin1') : bytes.toString('latin1').replaceAll('\0', '');
  if (holdsSecret(text)) return 'SECRET';
  return isText && bytes.length <= MOST_OF_DOUBT && looksSecret(text) ? 'DOUBTFUL' : undefined;
}

function atTop(files: readonly string[]): FolderPlan['top'] {
  const top = new Map<string, { name: string; folder?: true; files: number }>();
  for (const file of files) {
    const [name, ...inside] = file.split('/') as [string, ...string[]];
    const entry = top.get(name) ?? { name, ...(inside.length ? { folder: true as const } : {}), files: 0 };
    entry.files += 1;
    top.set(name, entry);
  }
  return [...top.values()].sort((left, right) => Number(right.folder ?? false) - Number(left.folder ?? false) || left.name.localeCompare(right.name));
}

/** A folder whose name is a secret's stands for all that is in it. */
function shortened(leftOut: FolderPlan['leftOut']): FolderPlan['leftOut'] {
  const seen = new Set<string>();
  return leftOut.map(({ path: entry, why }) => {
    const parts = entry.split('/');
    const at = why === 'SECRET' ? parts.slice(0, -1).findIndex((part) => secretName(part)) : -1;
    return { path: at < 0 ? entry : `${parts.slice(0, at + 1).join('/')}/`, why };
  }).filter(({ path: entry }) => !seen.has(entry) && Boolean(seen.add(entry))).sort((left, right) => left.path.localeCompare(right.path));
}

/** Exactly this path, and at any depth what everybody leaves out by its name. */
function ignoreLine(entry: string): string {
  const name = entry.replace(/\/$/u, '').split('/').at(-1)!;
  if (MADE_AGAIN.some((made) => made === name)) return entry.endsWith('/') ? `${name}/` : name;
  const secret = secretName(name);
  // The rule of a name that is written in other letters would not fit it on every system.
  if (secret && new RegExp(`^${secret.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'u').test(name)) return secret;
  return `/${entry.replace(/[\\*?[\]]/gu, '\\$&').replace(/ $/u, '\\ ')}`;
}

function withLines(before: string | undefined, lines: readonly string[]): string {
  const known = new Set((before ?? '').split(/\r?\n/u).map((line) => line.trim()));
  const added = lines.filter((line) => !known.has(line));
  if (!added.length) return before ?? '';
  return `${before ? `${before.replace(/\n*$/u, '')}\n\n` : ''}${added.join('\n')}\n`;
}

/** The words of a file in the folder, or nothing where it is not there. A link would lead the writing somewhere else. */
async function ownFile(file: string): Promise<string | undefined> {
  const stat = await fs.lstat(file).catch(() => undefined);
  if (!stat) return undefined;
  if (!stat.isFile()) throw new UserFacingError('The .gitignore of this folder is a link. Make it a file, then try again.');
  return fs.readFile(file, 'utf8');
}
