import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorktreeRecord } from '../../shared/contracts';
import { UserFacingError } from '../../shared/userFacingError';
import { git, gitSucceeds, UNATTENDED_GIT_ENV } from '../git/gitCli';
import { execFilePortable } from '../process/portableChildProcess';

/*
 * A power cut leaves files that were written in the last seconds with their names and without their
 * content. Git flushes few of its own, so a worktree that was just made can lose its link, its branch, its
 * index and every file of its checkout at once, and a commit its objects. Here is what puts a new worktree on
 * the disk, what tells such a folder from one that is gone, and what makes it whole again.
 *
 * The folder is the agent's to write, so a link or a pipe can stand anywhere in it. Nothing here follows one:
 * only plain files are read, and a file is written new after what stood at its place is gone.
 */

const FLUSHES = 16;
/** Follows no link, and does not wait at a pipe. Windows has neither flag. */
const PLAIN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The files that make a folder a worktree: its link, and what its repository keeps of it. */
interface Places {
  common: string;
  /** The worktree's own folder in the repository. */
  own: string;
  link: string;
  branch: string;
}

/** So long the flush may take beside others that write to the same disk. Past it the work goes on. */
const FLUSH_MS = 10_000;

/** Puts a worktree with its branch and all files of its checkout on the disk. Where that does not go, the worktree is good all the same. */
export async function flushWorktree(record: Pick<WorktreeRecord, 'worktreePath' | 'branchName'>, repositoryPath: string): Promise<void> {
  // Not measured there, and a file that can only be read cannot be flushed.
  if (process.platform === 'win32') return;
  try {
    const { common, own, link, branch } = await places(record, repositoryPath);
    // One call for all of it: file by file, Linux waits for its journal each time.
    if (process.platform === 'linux') return void await execFilePortable('sync', ['-f', record.worktreePath, common], { timeout: FLUSH_MS });
    const checkout = (await git(record.worktreePath, ['ls-files', '-z'])).split('\0').filter(Boolean).map((file) => path.join(record.worktreePath, file));
    const files = [...checkout, link, branch, ...['HEAD', 'commondir', 'gitdir', 'index', 'logs/HEAD'].map((name) => path.join(own, name))];
    const until = Date.now() + FLUSH_MS;
    await Promise.all(Array.from({ length: FLUSHES }, async () => {
      for (let file = files.pop(); file && Date.now() < until; file = files.pop()) {
        const handle = await fs.open(file, PLAIN).catch(() => undefined);
        await handle?.sync().catch(() => undefined);
        await handle?.close();
      }
    }));
  } catch {
    // An old system without `sync -f`, or a folder that went meanwhile.
  }
}

/** Whether a worktree's folder is there, but lost what makes it one. */
export async function isDamagedWorktree(record: WorktreeRecord, repositoryPath: string): Promise<boolean> {
  if (!(await fs.stat(record.worktreePath).catch(() => undefined))?.isDirectory()) return false;
  const { common, own, link, branch } = await places(record, repositoryPath);
  // A repository of its own there is somebody's work, and not this worktree.
  if ((await fs.stat(link).catch(() => undefined))?.isDirectory()) return false;
  const linked = await linkedFolder(link);
  if (linked && !within(common, linked) && await holds(path.join(linked, 'HEAD'))) return false;
  if (!linked || linked !== own || !await isIndex(path.join(own, 'index'))) return true;
  for (const name of ['HEAD', 'commondir', 'gitdir']) if (!await holds(path.join(own, name))) return true;
  return await exists(branch) && !await holds(branch);
}

/**
 * Makes a damaged worktree whole on the newest commit that can still be read, and keeps every file of its
 * folder. What is written new had no content: a branch that Git can still read stays where it is, and of the
 * checkout only files come back that are empty, and with an empty index those that never came. The next writer
 * of the folder is the agent, and it does not run meanwhile.
 */
export async function repairWorktree(record: WorktreeRecord, repositoryPath: string, env?: NodeJS.ProcessEnv): Promise<void> {
  const { common, own, link } = await places(record, repositoryPath);
  // Git takes an empty object for one that it has, and would build the next commit on it.
  await removeEmptyObjects(common);
  const commit = await newestCommit(record, repositoryPath, common, own);
  await fs.mkdir(own, { recursive: true });
  await freeBranch(record.branchName, repositoryPath);
  for (const name of await fs.readdir(own)) {
    // Git reads its note of an earlier commit as a reference, and an empty one as a broken one.
    if (name.endsWith('.lock') || (name === 'ORIG_HEAD' && !await holds(path.join(own, name)))) await fs.rm(path.join(own, name));
  }
  const now = await branchCommit(repositoryPath, record.branchName);
  const stands = now && await isWhole(repositoryPath, now, record.baseSha);
  if (!stands || (now !== commit && await isAncestor(repositoryPath, now, commit))) {
    await git(repositoryPath, ['update-ref', `refs/heads/${record.branchName}`, commit]);
  }

  // As `gitrepository-layout` describes them. `git worktree repair` needs one side whole.
  if (await linkedFolder(link) !== own) await replace(link, `gitdir: ${forGit(own)}\n`);
  for (const [name, content] of [['gitdir', forGit(link)], ['commondir', '../..'], ['HEAD', `ref: refs/heads/${record.branchName}`]] as const) {
    if (!await holds(path.join(own, name))) await replace(path.join(own, name), `${content}\n`);
  }
  const index = path.join(own, 'index');
  const lostIndex = !await isIndex(index) || !await gitSucceeds(record.worktreePath, ['ls-files']);
  // Git locks a worktree while it makes it. Without an index that never ended, so nobody else locked it.
  if (lostIndex) await fs.rm(path.join(own, 'locked'), { force: true });
  // An index that names a lost object keeps Git from writing it again: the file looks unchanged to it.
  if (lostIndex || (await indexed(record.worktreePath)).some(({ size }) => size === undefined)) {
    await fs.rm(index, { force: true });
    await git(record.worktreePath, ['read-tree', 'HEAD'], { env: UNATTENDED_GIT_ENV });
  }
  const lost = await lostFiles(record.worktreePath, lostIndex);
  if (lost.length) await git(record.worktreePath, ['checkout-index', '--force', '-z', '--stdin'], { timeout: 60_000, stdin: lost.map((file) => `${file}\0`).join(''), env: env ?? UNATTENDED_GIT_ENV });
}

/**
 * Git refuses every step on a branch whose file a cut left empty, also the one that would write it, and on one
 * whose lock it left. The lock is the task's own, and nobody works where its folder is gone or damaged.
 */
export async function freeBranch(branchName: string, repositoryPath: string): Promise<void> {
  const branch = path.join(await commonFolder(repositoryPath), 'refs/heads', branchName);
  await fs.rm(`${branch}.lock`, { force: true });
  if (await exists(branch) && !await holds(branch)) await fs.rm(branch);
}

/**
 * The commit that the worktree was on, as far as it can still be proven: its branch's; else the newest whole one
 * that the log of the branch, or of the worktree, names after the recorded one; else the recorded one.
 */
async function newestCommit(record: WorktreeRecord, repositoryPath: string, common: string, own: string): Promise<string> {
  const whole = (commit: string) => isWhole(repositoryPath, commit, record.baseSha);
  const now = await branchCommit(repositoryPath, record.branchName);
  if (now && await whole(now)) return now;
  const recorded = record.headSha && await whole(record.headSha) ? record.headSha : record.baseSha;
  if (!await whole(recorded)) throw new UserFacingError('The task’s last commit is gone from the repository, so its worktree cannot be restored.');
  const ofBranch = await loggedCommits(path.join(common, 'logs/refs/heads', record.branchName));
  const after = ofBranch.lastIndexOf(recorded) + 1;
  for (const commit of ofBranch.slice(after).reverse()) {
    // A log that does not know the recorded commit can be older than the record.
    if (await whole(commit) && (after > 0 || await isAncestor(repositoryPath, recorded, commit))) return commit;
  }
  // The worktree's own log also names other branches that it was on.
  for (const commit of (await loggedCommits(path.join(own, 'logs/HEAD'))).reverse()) {
    if (await whole(commit) && await isAncestor(repositoryPath, recorded, commit)) return commit;
  }
  return recorded;
}

/** The files of the index, each with the size of its object; without one where that is lost. */
async function indexed(folder: string): Promise<Array<{ file: string; size?: number }>> {
  // `<mode> <object> <stage>TAB<path>`. A submodule's commit is not in this repository.
  const entries = (await git(folder, ['ls-files', '--stage', '-z'])).split('\0').flatMap((entry) => {
    const [, mode, object, file] = /^(\d+) (\S+) \d\t([\s\S]+)$/u.exec(entry) ?? [];
    return object && file && mode !== '160000' ? [{ object, file }] : [];
  });
  const sizes = (await git(folder, ['cat-file', '--batch-check=%(objectsize)'], { stdin: entries.map(({ object }) => `${object}\n`).join('') })).split('\n');
  return entries.map(({ file }, at) => ({ file, ...(sizes[at]!.endsWith('missing') ? {} : { size: Number(sizes[at]) }) }));
}

/**
 * Files that are empty in the folder and not in the index, and with `missing` also those that are not there.
 * None whose folder is a link or a file by now: Git would put a folder in its place.
 */
async function lostFiles(folder: string, missing: boolean): Promise<string[]> {
  const free = new Map<string, Promise<boolean>>([['.', Promise.resolve(true)]]);
  const isFree = (inside: string): Promise<boolean> => {
    const known = free.get(inside) ?? isFree(path.posix.dirname(inside)).then(async (outer) => {
      const found = outer && await fs.lstat(path.join(folder, inside)).catch(() => undefined);
      return found ? found.isDirectory() : outer;
    });
    free.set(inside, known);
    return known;
  };
  const lost = await Promise.all((await indexed(folder)).map(async ({ file, size }) => {
    if (!await isFree(path.posix.dirname(file))) return [];
    const found = await fs.lstat(path.join(folder, file)).catch(() => undefined);
    return (found ? found.isFile() && found.size === 0 && size : missing) ? [file] : [];
  }));
  return lost.flat();
}

/** Whether a commit with all that it added since the base can be read. `git cat-file -e` also finds an empty object. */
export async function isWhole(repositoryPath: string, commit: string, baseSha: string): Promise<boolean> {
  try {
    if (!await isAncestor(repositoryPath, baseSha, commit)) return false;
    const objects = (await git(repositoryPath, ['rev-list', '--objects', commit, '--not', baseSha])).split('\n').map((line) => line.split(' ')[0]!).filter(Boolean);
    const found = await git(repositoryPath, ['cat-file', '--batch-check'], { stdin: [commit, ...objects].map((object) => `${object}\n`).join('') });
    return !/ missing$/mu.test(found);
  } catch {
    return false;
  }
}

function isAncestor(repositoryPath: string, ancestor: string, commit: string): Promise<boolean> {
  return gitSucceeds(repositoryPath, ['merge-base', '--is-ancestor', ancestor, commit]);
}

async function branchCommit(repositoryPath: string, branchName: string): Promise<string | undefined> {
  return (await git(repositoryPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}`]).catch(() => '')).trim() || undefined;
}

/** The commits that a log names, oldest first. A cut leaves zeros in place of its last lines. */
async function loggedCommits(log: string): Promise<string[]> {
  const lines = (await read(log)).split('\n');
  return lines.flatMap((line) => /^(?:[0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) /u.exec(line)?.[1] ?? []).filter((commit) => !/^0+$/u.test(commit));
}

async function removeEmptyObjects(common: string): Promise<void> {
  const root = path.join(common, 'objects');
  for (const folder of await fs.readdir(root, { withFileTypes: true })) {
    if (!folder.isDirectory() || !/^[0-9a-f]{2}$/u.test(folder.name)) continue;
    for (const name of await fs.readdir(path.join(root, folder.name))) {
      const object = path.join(root, folder.name, name);
      const found = await fs.lstat(object);
      if (found.isFile() && found.size === 0) await fs.rm(object, { force: true });
    }
  }
}

async function places({ worktreePath, branchName }: Pick<WorktreeRecord, 'worktreePath' | 'branchName'>, repositoryPath: string): Promise<Places> {
  const common = await commonFolder(repositoryPath);
  const link = path.join(await fs.realpath(worktreePath), '.git');
  const root = path.join(common, 'worktrees');
  const linked = await linkedFolder(link);
  // The link can name another worktree's folder. That one says whose it is.
  const known = linked && path.dirname(linked) === root && await isFolderOf(linked, link, true) ? linked : await folderNaming(root, link);
  return { common, link, own: known ?? await freeFolder(root, path.basename(worktreePath)), branch: path.join(common, 'refs/heads', branchName) };
}

async function commonFolder(repositoryPath: string): Promise<string> {
  return fs.realpath(path.resolve(repositoryPath, (await git(repositoryPath, ['rev-parse', '--git-common-dir'])).trim()));
}

/** The repository's folder of the worktree whose link is at `link`, where it still names it. */
async function folderNaming(root: string, link: string): Promise<string | undefined> {
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    const folder = path.join(root, entry.name);
    if (entry.isDirectory() && await isFolderOf(folder, link)) return folder;
  }
  return undefined;
}

/** Whether a worktree's folder in the repository names the worktree at `link`; `lost` where it names none any more. */
async function isFolderOf(own: string, link: string, lost = false): Promise<boolean> {
  const named = (await read(path.join(own, 'gitdir'))).trim();
  if (!named) return lost;
  const folder = path.dirname(path.resolve(own, named));
  return path.join(await fs.realpath(folder).catch(() => folder), '.git') === link;
}

/** Git names it as the worktree's folder, with a number where that name is another one's. */
async function freeFolder(root: string, name: string): Promise<string> {
  for (let number = 0; ; number += 1) {
    const folder = path.join(root, number ? `${name}${number}` : name);
    const found = await fs.lstat(folder).catch(() => undefined);
    if (!found || (found.isDirectory() && !await holds(path.join(folder, 'gitdir')))) return folder;
  }
}

/** Where a worktree's link leads. */
async function linkedFolder(link: string): Promise<string | undefined> {
  const named = /^gitdir: (.+)$/mu.exec(await read(link))?.[1]?.trim();
  if (!named) return undefined;
  const folder = path.resolve(path.dirname(link), named);
  return fs.realpath(folder).catch(() => folder);
}

/** Whether a file begins as Git's index does. A large one is not read for it. */
async function isIndex(file: string): Promise<boolean> {
  const handle = await fs.open(file, PLAIN).catch(() => undefined);
  const start = await handle?.read(Buffer.alloc(4), 0, 4, 0).finally(() => handle.close());
  return start?.buffer.toString('latin1') === 'DIRC';
}

async function holds(file: string): Promise<boolean> {
  return Boolean((await read(file)).trim());
}

/** What a plain file holds without the zeros that a cut can leave; nothing where there is none. */
async function read(file: string): Promise<string> {
  const handle = await fs.open(file, PLAIN).catch(() => undefined);
  try {
    return handle && (await handle.stat()).isFile() ? (await handle.readFile('utf8')).replaceAll('\0', '') : '';
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

/** Writes a file at a place of its own, whatever stood there. */
async function replace(file: string, content: string): Promise<void> {
  await fs.rm(file, { force: true });
  await fs.writeFile(file, content, { flag: 'wx' });
}

function exists(file: string): Promise<boolean> {
  return fs.lstat(file).then(() => true, () => false);
}

function within(folder: string, candidate: string): boolean {
  return !path.relative(folder, candidate).startsWith('..');
}

/** Git writes its paths with `/` on every system. */
function forGit(file: string): string {
  return file.replaceAll(path.sep, '/');
}
