import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Repository, Task } from '../../shared/contracts';
import { HostError } from '../../shared/host/errors';
import type { GitIdentity } from '../../shared/taskCommits';
import { UserFacingError } from '../../shared/userFacingError';
import { commitIdentityEnvironment } from '../git/commitIdentity';
import { git, NO_GIT_SETTINGS_ENV } from '../git/gitCli';

const APP_IDENTITY = {
  GIT_AUTHOR_NAME: 'Task Monki', GIT_AUTHOR_EMAIL: 'task-monki@localhost', GIT_COMMITTER_NAME: 'Task Monki', GIT_COMMITTER_EMAIL: 'task-monki@localhost'
};
/** Folders that can sync to a cloud, or that the system guards: a project goes there only by the person's word. */
const NOT_BY_ITSELF = ['Documents', 'Desktop', 'Library'];
/** What no system takes in a name, and what would make the name a path or an option. */
const NOT_IN_A_NAME = /^[-.]|[/\\:*?"<>|\u0000-\u001f]|[. ]$/u;

/** Where a new project goes by itself: beside the one that the person worked on last, else `~/code`. */
export function projectPlace(repositories: readonly Repository[], tasks: readonly Task[], home = os.homedir()): string {
  const folders = new Map(repositories.filter((repository) => repository.kind === 'FOLDER' && !repository.noProject && repository.status === 'AVAILABLE').map((repository) => [repository.id, repository.path]));
  const last = [...tasks].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).find((task) => folders.has(task.repositoryId));
  const used = last ? folders.get(last.repositoryId) : [...folders.values()][0];
  const parent = used && path.dirname(used);
  const guarded = parent && NOT_BY_ITSELF.some((name) => within(path.join(home, name), parent));
  return shortened(parent && !guarded ? parent : path.join(home, 'code'), home);
}

/**
 * Makes the folder of a new project: a Git repository with one empty commit, as the person's Git makes it. A folder
 * that an earlier try left so far is taken as it is; one that holds anything else is refused.
 */
export async function makeProjectFolder(given: string, kept: GitIdentity | undefined, home = os.homedir()): Promise<string> {
  const folder = expanded(given.trim(), home);
  if (!path.isAbsolute(folder) || folder === path.parse(folder).root) throw new UserFacingError('Choose where the folder goes.');
  if (NOT_IN_A_NAME.test(path.basename(folder)) || path.basename(folder).length > 100) throw new UserFacingError('A folder cannot have this name.');
  const held = await fs.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw new UserFacingError(error.code === 'ENOTDIR' ? 'A file with this name already exists.' : 'The folder could not be read.', { detail: error.message });
  });
  const started = held?.includes('.git') && !held.some((name) => name !== '.git' && name !== '.DS_Store');
  if (held?.length && !(started && await holdsNoWork(folder))) throw new UserFacingError('This folder already exists and has files in it.');
  try {
    await fs.mkdir(folder, { recursive: true });
  } catch (error) {
    throw new UserFacingError('The folder could not be made there.', { detail: error instanceof Error ? error.message : String(error) });
  }
  if (!started) await firstRepository(folder);
  if (!await hasCommit(folder)) await firstCommit(folder, kept);
  return folder;
}

/** An empty repository in a folder, on the branch that the person's Git begins with. */
export async function firstRepository(folder: string): Promise<void> {
  const branch = (await git(folder, ['config', '--get', 'init.defaultBranch']).catch(() => '')).trim() || 'main';
  await git(folder, ['init', '--quiet', '--initial-branch', branch]);
}

/** The first commit, with what stands in the index. Nobody is asked for a name here: the person's first own commit asks. */
export async function firstCommit(folder: string, kept: GitIdentity | undefined, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const identity = await commitIdentityEnvironment(folder, kept).catch((error: unknown) => {
    if (error instanceof HostError && error.code === 'COMMIT_IDENTITY_REQUIRED') return APP_IDENTITY;
    throw error;
  });
  await git(folder, ['commit', '--quiet', '--allow-empty', '--no-verify', '--no-gpg-sign', '-m', 'Initial commit'], { env: { ...env, ...identity }, timeout: 300_000 });
}

/** The one empty folder that every chat without a project reads: always the same commit, and made again where it is gone. */
export async function keepNoProjectFolder(folder: string): Promise<void> {
  const own = { env: {
    ...APP_IDENTITY, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    ...NO_GIT_SETTINGS_ENV
  } };
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  if (!(await fs.readdir(folder)).includes('.git')) await git(folder, ['init', '--quiet', '--initial-branch', 'main'], own);
  if (!await hasCommit(folder)) await git(folder, ['commit', '--quiet', '--allow-empty', '-m', 'No project'], own);
}

/** A repository with no commit, or with one that holds no file. */
async function holdsNoWork(folder: string): Promise<boolean> {
  if (!await hasCommit(folder)) return true;
  const [count, tree] = await Promise.all([git(folder, ['rev-list', '--count', '--all']), git(folder, ['ls-tree', 'HEAD'])]);
  return count.trim() === '1' && !tree.trim();
}

function hasCommit(folder: string): Promise<boolean> {
  return git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => true, () => false);
}

function within(folder: string, candidate: string): boolean {
  const relative = path.relative(folder, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function shortened(folder: string, home: string): string {
  if (!within(home, folder)) return folder;
  return folder === home ? '~' : `~${path.sep}${path.relative(home, folder)}`;
}

export function expanded(folder: string, home: string): string {
  return /^~(?:[/\\]|$)/u.test(folder) ? path.join(home, folder.slice(2)) : folder;
}
