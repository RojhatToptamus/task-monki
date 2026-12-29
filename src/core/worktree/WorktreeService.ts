import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ExistingWorktree,
  Repository,
  Task,
  WorktreeRecord,
  WorktreeStatus
} from '../../shared/contracts';
import {
  canonicalPath as canonicalFilesystemPath,
  enforcePosixMode,
  isOwnedByCurrentUser
} from '../filesystem/secureFilesystem';
import { git, gitSucceeds, inWorktreeLine } from '../git/gitCli';
import { resolveAgentGitMetadata } from '../git/AgentGitMetadata';
import { filesNamed, ignoredFilesNamed } from '../../shared/finishedWork';
import { uncommittedFiles } from '../git/GitSnapshotService';
import { WORKTREE_SETUP_LIMITS } from '../../shared/worktreeSetup';
import { pathWords } from '../../shared/pathWords';
import { flushWorktree, freeBranch, isDamagedWorktree, isWhole, repairWorktree } from './worktreeDamage';
import { taskBranchPrefix } from '../../shared/taskBranch';
import { UserFacingError } from '../../shared/userFacingError';

export interface WorktreeSpec {
  branchName: string;
  worktreePath: string;
  baseRef?: string;
  baseSha: string;
}

export interface ParsedGitWorktree {
  path: string;
  headSha?: string;
  branch?: string;
  bare: boolean;
  detached: boolean;
  locked?: string;
  prunable?: string;
}

/**
 * Where the app keeps its tasks' worktrees: a folder of the person's own that no system cleanup
 * empties, short enough for Windows' path limit. A seeded profile names its own.
 */
export function taskWorktreeRoot(): string {
  return process.env.TASK_MANAGER_WORKTREE_ROOT ?? path.join(os.homedir(), '.task-monki', 'worktrees');
}

const FOLDER_GONE = 'Its folder was moved or deleted.';
const FOLDER_DAMAGED = 'Its folder is there, but Git can no longer read it.';

/** Ignored folders and files that a tool makes again. Anything else that Git ignores can be the person's only copy. */
const MADE_AGAIN = {
  folder: /^(?:node_modules|bower_components|Pods|DerivedData|dist|build|out|target|coverage|\.?venv|__pycache__|[\w.-]+\.egg-info|\.(?:next|nuxt|output|svelte-kit|astro|angular|turbo|parcel-cache|cache|gradle|dart_tool|build|tox|nyc_output|(?:pytest|mypy|ruff)_cache))$/u,
  file: /^(?:\.DS_Store|Thumbs\.db|\.eslintcache|.+\.(?:tsbuildinfo|pyc))$/u
} as const;
/** An ignored file up to this size is compared with the repository's own one, as large as one that a setup copies. */
const COMPARED_BYTES = WORKTREE_SETUP_LIMITS.fileBytes;
/** An ignored folder with more files than this is not looked into. */
const COMPARED_FILES = 50;

/** What a removal leaves alone beside uncommitted changes. */
interface RemovalOptions {
  /** Every file that Git ignores. */
  preserveIgnored?: boolean;
  /** Each file that `create` would not bring back and that a person could miss. */
  restorable?: boolean;
  /** The same, but for these, which the person saw and gives up. */
  givenUp?: readonly string[];
  /** What the person left out of the commits (`GitSnapshotRecord.leftOut`): nothing else tells them of it, so a refusal names it. */
  leftOut?: readonly string[];
}

export class WorktreeService {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  getRootDir(): string {
    return this.rootDir;
  }

  buildSpecFromBase(
    task: Task,
    base: { baseRef?: string; baseSha: string }
  ): WorktreeSpec {
    const branchName = `${taskBranchPrefix(task.id)}${pathWords(task.title) || 'task'}`;
    return {
      branchName,
      worktreePath: path.join(this.rootDir, task.id),
      baseRef: base.baseRef,
      baseSha: base.baseSha
    };
  }

  /**
   * `env` applies to the checkout itself. A pull request's code is untrusted,
   * so its checkout runs with the repository's hooks turned off. `repair`: a folder that is there and
   * lost what makes it a worktree is made whole, on the newest commit that can be read.
   */
  async create(
    record: WorktreeRecord,
    repositoryPath: string,
    options: { env?: NodeJS.ProcessEnv; repair?: boolean } = {}
  ): Promise<WorktreeRecord> {
    requireFullObjectId(record.baseSha, 'recorded base');
    if (record.headSha) requireFullObjectId(record.headSha, 'last verified head');
    this.assertManaged(record);
    await this.ensureOwnedRoot();
    await this.assertOwnedRecordPath(record);
    const expectedHeadSha = record.headSha ?? record.baseSha;

    if (await pathExists(record.worktreePath)) {
      const found = await this.verify(record, repositoryPath);
      if (!found.damaged || !options.repair) return requireExpectedHead(found, expectedHeadSha);
      if ((await listGitWorktrees(repositoryPath)).some((item) => item.branch === record.branchName && !samePath(item.path, record.worktreePath))) {
        throw new UserFacingError('The task’s branch is checked out in another folder. Switch that folder to another branch, then try again.');
      }
      await inWorktreeLine(repositoryPath, () => repairWorktree(record, repositoryPath, options.env));
      await flushWorktree(record, repositoryPath);
      const repaired = await this.verify(record, repositoryPath);
      return requireExpectedHead(repaired, repaired.headSha ?? expectedHeadSha);
    }

    if (
      expectedHeadSha !== record.baseSha &&
      !(await gitSucceeds(repositoryPath, [
        'merge-base',
        '--is-ancestor',
        record.baseSha,
        expectedHeadSha
      ]))
    ) {
      throw new UserFacingError(
        'The task’s last commit is gone from the repository, so its worktree cannot be restored.'
      );
    }

    if (options.repair) await freeBranch(record.branchName, repositoryPath);
    const branchSha = await resolveLocalBranch(
      repositoryPath,
      `refs/heads/${record.branchName}`
    );

    if (branchSha) {
      if (branchSha !== expectedHeadSha) {
        throw new UserFacingError(
          'The task’s branch moved outside Task Monki. Move it back to its last commit in Git, then try again.'
        );
      }
      const registered = await listGitWorktrees(repositoryPath);
      const expectedPath = await canonicalPath(record.worktreePath);
      const paths = await Promise.all(registered.map(async item => ({ item, path: await canonicalPath(item.path) })));
      const missing = paths.find(item => samePath(item.path, expectedPath))?.item;
      if (missing && (missing.locked || !missing.prunable || missing.bare || missing.detached ||
          missing.branch !== record.branchName || missing.headSha !== expectedHeadSha)) {
        throw new UserFacingError('Git has the worktree locked, or it changed outside Task Monki. Check it in Git, then try again.');
      }
      if (missing && registered.some(item => item !== missing && item.branch === record.branchName)) {
        throw new UserFacingError('The task’s branch is checked out in another folder. Switch that folder to another branch, then try again.');
      }
      // Git retains registration after a temporary checkout disappears. Force only
      // that absent, unlocked registration; never prune other worktrees.
      await git(repositoryPath, ['worktree', 'add', ...(missing ? ['--force'] : []), record.worktreePath, record.branchName], { timeout: 60_000, env: options.env });
    } else {
      await git(repositoryPath, ['worktree', 'add', '-b', record.branchName, record.worktreePath, expectedHeadSha], { timeout: 60_000, env: options.env });
    }

    await enforcePosixMode(record.worktreePath, 0o700);
    // Nobody works in it before it is on the disk: after a power cut its files would be there, and empty.
    await flushWorktree(record, repositoryPath);
    return requireExpectedHead(
      await this.verify(record, repositoryPath),
      expectedHeadSha
    );
  }

  async verify({ damaged: _before, ...record }: WorktreeRecord, repositoryPath: string): Promise<WorktreeRecord> {
    if (record.ownership === 'EXTERNAL') {
      const now = new Date().toISOString();
      try {
        const observed = await inspectExistingWorktree(
          repositoryPath,
          record.worktreePath,
          record.branchName
        );
        return {
          ...record,
          headSha: observed.headSha,
          status: 'PRESENT',
          error: undefined,
          updatedAt: now,
          lastVerifiedAt: now
        };
      } catch (error) {
        return {
          ...record,
          status: (await pathExists(record.worktreePath)) ? 'ERROR' : 'MISSING',
          error: error instanceof UserFacingError ? error.message : `Git could not read this checkout: ${error instanceof Error ? error.message : String(error)}`,
          updatedAt: now,
          lastVerifiedAt: now
        };
      }
    }
    this.assertManaged(record);
    await this.ensureOwnedRoot();
    await this.assertOwnedRecordPath(record);
    requireFullObjectId(record.baseSha, 'recorded base');
    const parsed = await listGitWorktrees(repositoryPath);
    const expectedPath = await canonicalPath(record.worktreePath);
    const resolved = await Promise.all(
      parsed.map(async (candidate) => ({
        candidate,
        canonical: await canonicalPath(candidate.path)
      }))
    );
    const match = resolved.find((candidate) => candidate.canonical === expectedPath)?.candidate;
    const now = new Date().toISOString();
    const damaged: WorktreeRecord = { ...record, status: 'MISSING', damaged: true, error: FOLDER_DAMAGED, updatedAt: now, lastVerifiedAt: now };
    if (await isDamagedWorktree(record, repositoryPath)) return damaged;
    if (!match) {
      return {
        ...record,
        status: 'MISSING',
        // One that was missing already keeps its reason.
        error: record.status === 'MISSING' && record.error ? record.error : FOLDER_GONE,
        updatedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString()
      };
    }

    if (match.bare || match.detached || match.branch !== record.branchName) {
      return worktreeVerificationError(
        record,
        'The worktree is on another branch. Check out the task’s branch again.'
      );
    }
    if (!match.headSha) {
      return worktreeVerificationError(
        record,
        'Git found no commit in the worktree.'
      );
    }
    const descendsFromBase = await gitSucceeds(repositoryPath, [
      'merge-base',
      '--is-ancestor',
      record.baseSha,
      match.headSha
    ]);
    if (!descendsFromBase) {
      // A commit that lost its content says the same to Git as one that is not there.
      if (!match.prunable && !await isWhole(repositoryPath, match.headSha, match.headSha)) return damaged;
      return worktreeVerificationError(
        record,
        'The task’s branch no longer contains the commit it started from.'
      );
    }

    return {
      ...record,
      status: statusForParsedWorktree(match),
      // Missing checkout metadata cannot change the commit approved for recovery.
      headSha: match.prunable ? record.headSha : match.headSha,
      error: match.prunable ? FOLDER_GONE : undefined,
      updatedAt: new Date().toISOString(),
      lastVerifiedAt: new Date().toISOString()
    };
  }

  async inspectRemoval(record: WorktreeRecord, repositoryPath: string, options: RemovalOptions = {}): Promise<WorktreeRecord> {
    this.assertManaged(record);
    await this.ensureOwnedRoot();
    await this.assertOwnedRecordPath(record);
    repositoryPath = await canonicalPath(repositoryPath);
    const worktreePath = await canonicalPath(record.worktreePath);
    if (repositoryPath === worktreePath) {
      throw new UserFacingError('This is your own copy of the repository, which Task Monki does not delete.');
    }

    const verified = await this.verify(record, repositoryPath);
    if (verified.damaged && options.restorable) throw new UserFacingError(FOLDER_DAMAGED);
    if (verified.status === 'MISSING') {
      return {
        ...verified,
        status: 'REMOVED',
        error: undefined,
        updatedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString()
      };
    }
    if (verified.status === 'LOCKED') {
      throw new UserFacingError('Git has the worktree locked. Unlock it in Git first.');
    }
    if (options.preserveIgnored && verified.status !== 'PRESENT') {
      throw new UserFacingError(verified.error ?? 'The Design worktree ownership could not be verified for removal.');
    }
    if (options.preserveIgnored && (await git(record.worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])).length > 0) {
      throw new UserFacingError('The worktree has files that Git ignores. Move or delete them first.');
    }
    const uncommitted = await uncommittedFiles(record.worktreePath);
    if (uncommitted.length > 0) throw new UserFacingError(uncommittedWords(uncommitted, options.leftOut ?? []));
    if (options.restorable) {
      // `create` brings back exactly what the record names, so nothing else may be lost, and the record has to hold.
      if (verified.status !== 'PRESENT') throw new UserFacingError(verified.error ?? 'Git could not read the worktree.');
      const own = await ownIgnoredFiles(record.worktreePath, repositoryPath);
      if (own.length > 0) {
        throw new UserFacingError(`The worktree still has ${ignoredFilesNamed(own)}. ${moveFirst(own)}`);
      }
    }
    if (options.givenUp) {
      const unseen = (await ownIgnoredFiles(record.worktreePath, repositoryPath)).filter((file) => !options.givenUp!.includes(file));
      if (unseen.length > 0) throw new UserFacingError(`The worktree still has ${ignoredFilesNamed(unseen)}.`);
    }

    return verified;
  }

  /** What `givenUp` has to name before the worktree goes. */
  async ignoredFiles(record: WorktreeRecord, repositoryPath: string): Promise<string[]> {
    if (record.ownership !== 'MANAGED' || (await this.verify(record, repositoryPath)).status !== 'PRESENT') return [];
    return ownIgnoredFiles(record.worktreePath, await canonicalPath(repositoryPath));
  }

  async remove(record: WorktreeRecord, repositoryPath: string, options: RemovalOptions = {}): Promise<WorktreeRecord> {
    const verified = await this.inspectRemoval(record, repositoryPath, options);
    if (verified.status === 'REMOVED') return verified;
    await git(repositoryPath, ['worktree', 'remove', record.worktreePath], 60_000);
    return {
      ...verified,
      status: 'REMOVED',
      error: undefined,
      updatedAt: new Date().toISOString(),
      lastVerifiedAt: new Date().toISOString()
    };
  }

  /**
   * Removes the folder of finished work and nothing else. Its record is then that of a missing worktree, whose branch
   * and commit `create` restores it from.
   */
  async free(record: WorktreeRecord, repositoryPath: string, options: Pick<RemovalOptions, 'leftOut'> = {}): Promise<WorktreeRecord> {
    const removed = await this.remove(record, repositoryPath, { ...options, restorable: true });
    return { ...removed, status: 'MISSING', error: 'You removed its folder.' };
  }

  /**
   * Removes a worktree and its task branch while the branch still points at the recorded base, so
   * the task can be prepared again from another one. A branch that moved refuses it before anything
   * goes, and `remove` refuses files that no commit has.
   */
  async removeUntouched(record: WorktreeRecord, repositoryPath: string, options: Pick<RemovalOptions, 'leftOut'> = {}): Promise<WorktreeRecord> {
    this.assertManaged(record);
    if (!record.branchName.startsWith(taskBranchPrefix(record.taskId))) {
      throw new Error('The task branch does not match its task.');
    }
    const ref = `refs/heads/${record.branchName}`;
    const tip = await resolveLocalBranch(repositoryPath, ref);
    if (tip && tip !== record.baseSha) throw new UserFacingError('The task already has commits. Create a new task to start from another branch.');
    const removed = await this.remove(record, repositoryPath, { ...options, restorable: true });
    // Deleted only at the base read, so a commit made meanwhile keeps it.
    if (tip) await git(repositoryPath, ['update-ref', '-d', ref, record.baseSha]);
    return removed;
  }

  /**
   * Explicit deletion path for a marker-validated managed Design repository.
   * Unlike normal task removal, this path may remove dirty generated bytes.
   */
  async removeOwnedManaged(
    record: WorktreeRecord,
    repository: Pick<Repository, 'kind' | 'path'>
  ): Promise<WorktreeRecord> {
    this.assertManaged(record);
    if (repository.kind !== 'DESIGN_MANAGED') {
      throw new Error('Forced worktree removal is limited to managed Design repositories.');
    }
    await this.ensureOwnedRoot();
    await this.assertOwnedRecordPath(record);
    if (!samePath(record.worktreePath, path.join(this.rootDir, record.taskId))) {
      throw new Error('Managed Design worktree path does not match its task.');
    }
    const repositoryPath = await canonicalPath(repository.path);
    const worktreePath = await canonicalPath(record.worktreePath);
    if (samePath(repositoryPath, worktreePath)) {
      throw new UserFacingError('This is your own copy of the repository, which Task Monki does not delete.');
    }
    const verified = await this.verify(record, repositoryPath);
    if (verified.status === 'MISSING') {
      if (await pathExists(record.worktreePath)) {
        throw new Error('Unregistered content remains at the managed worktree path.');
      }
      const removed = {
        ...verified,
        status: 'REMOVED',
        error: undefined,
        updatedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString()
      } as WorktreeRecord;
      await this.removeOwnedManagedBranch(removed, repositoryPath);
      return removed;
    }
    await git(
      repositoryPath,
      ['worktree', 'remove', '--force', record.worktreePath],
      60_000
    );
    if (await pathExists(record.worktreePath)) {
      throw new Error('Git did not remove the managed Design worktree.');
    }
    const removed = {
      ...verified,
      status: 'REMOVED',
      error: undefined,
      updatedAt: new Date().toISOString(),
      lastVerifiedAt: new Date().toISOString()
    } as WorktreeRecord;
    await this.removeOwnedManagedBranch(removed, repositoryPath);
    return removed;
  }

  private async removeOwnedManagedBranch(
    record: WorktreeRecord,
    repositoryPath: string
  ): Promise<void> {
    if (!record.branchName.startsWith(taskBranchPrefix(record.taskId))) {
      throw new Error('Managed Design branch does not match its task owner.');
    }
    await git(repositoryPath, [
      'check-ref-format',
      `refs/heads/${record.branchName}`
    ]);
    const exists = await gitSucceeds(repositoryPath, [
      'show-ref',
      '--verify',
      '--quiet',
      `refs/heads/${record.branchName}`
    ]);
    if (!exists) return;
    await git(repositoryPath, ['branch', '-D', '--', record.branchName]);
  }

  private assertManaged(record: WorktreeRecord): void {
    if (record.ownership !== 'MANAGED') {
      throw new Error('Task Monki cannot create or remove an external checkout.');
    }
  }

  private async ensureOwnedRoot(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.rootDir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedByCurrentUser(stat)) {
      throw new Error('Task Monki worktree root failed its ownership check.');
    }
    await enforcePosixMode(this.rootDir, 0o700);
  }

  private async assertOwnedRecordPath(record: WorktreeRecord): Promise<void> {
    if (
      !record.taskId ||
      path.basename(record.taskId) !== record.taskId ||
      record.taskId === '.' ||
      record.taskId === '..' ||
      !samePath(path.dirname(path.resolve(record.worktreePath)), this.rootDir)
    ) {
      throw new Error('Task worktree path escaped its configured root.');
    }
    const stat = await fs.lstat(record.worktreePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (
      stat &&
      (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedByCurrentUser(stat))
    ) {
      throw new Error('Task worktree path failed its ownership check.');
    }
  }
}

/** What keeps a registered checkout from being used, in the words of what the person can do about it. */
export function worktreeProblem(entry: ParsedGitWorktree): Pick<ExistingWorktree, 'problem' | 'unavailableReason'> | undefined {
  // A lock keeps Git from saying that the folder is gone, and nothing else can be done before it is off.
  if (entry.locked) return { problem: 'LOCKED', unavailableReason: 'Git has this checkout locked. Unlock it with “git worktree unlock”.' };
  if (entry.prunable) return { problem: 'MISSING', unavailableReason: 'The folder of this checkout is gone. Put it back, or run “git worktree prune”.' };
  if (entry.bare || entry.detached || !entry.branch) return { problem: 'NO_BRANCH', unavailableReason: 'This checkout is on no branch. Switch it to one first.' };
  return undefined;
}

export async function inspectExistingWorktree(
  repositoryPath: string,
  worktreePath: string,
  expectedBranch?: string
): Promise<{ worktreePath: string; branchName: string; headSha: string; gitCommonDir: string }> {
  const metadata = await resolveAgentGitMetadata({ repositoryPath, worktreePath });
  const registered = await listGitWorktrees(metadata.repositoryRoot);
  const match = registered.find((entry) => samePath(entry.path, metadata.worktreeRoot));
  if (!match?.branch) {
    throw new UserFacingError('Select a registered checkout on a named branch.');
  }
  const problem = worktreeProblem(match);
  if (problem) throw new UserFacingError(problem.unavailableReason!);
  const branchName = (await git(metadata.worktreeRoot, ['branch', '--show-current'])).trim();
  if (!branchName || branchName !== match.branch || (expectedBranch && branchName !== expectedBranch)) {
    throw new UserFacingError(`The checkout must remain on branch ${expectedBranch ?? match.branch}.`);
  }
  const headSha = (await git(metadata.worktreeRoot, [
    'rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'
  ])).trim();
  if (headSha !== match.headSha) {
    throw new UserFacingError('The checkout changed meanwhile. Try again.');
  }
  return { worktreePath: metadata.worktreeRoot, branchName, headSha, gitCommonDir: metadata.gitCommonDir };
}

export async function listGitWorktrees(repositoryPath: string): Promise<ParsedGitWorktree[]> {
  const output = await git(repositoryPath, ['worktree', 'list', '--porcelain', '-z']);
  return parseGitWorktreeList(output);
}

export function parseGitWorktreeList(output: string): ParsedGitWorktree[] {
  const records: ParsedGitWorktree[] = [];
  let current: ParsedGitWorktree | undefined;

  for (const field of output.split('\0')) {
    if (!field) {
      if (current) {
        records.push(current);
        current = undefined;
      }
      continue;
    }

    const [key, ...rest] = field.split(' ');
    const value = rest.join(' ');

    if (key === 'worktree') {
      if (current) {
        records.push(current);
      }
      current = {
        path: value,
        bare: false,
        detached: false
      };
      continue;
    }

    if (!current) {
      continue;
    }

    if (key === 'HEAD') {
      current.headSha = value;
    } else if (key === 'branch') {
      current.branch = value.replace(/^refs\/heads\//, '');
    } else if (key === 'bare') {
      current.bare = true;
    } else if (key === 'detached') {
      current.detached = true;
    } else if (key === 'locked') {
      current.locked = value || 'locked';
    } else if (key === 'prunable') {
      current.prunable = value || 'prunable';
    }
  }

  if (current) {
    records.push(current);
  }

  return records;
}

function statusForParsedWorktree(parsed: ParsedGitWorktree): WorktreeStatus {
  if (parsed.locked) {
    return 'LOCKED';
  }
  if (parsed.prunable) {
    return 'PRUNABLE';
  }
  return 'PRESENT';
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** What Git ignores in a folder and no tool makes again, by entry with its files. A folder with too many of them has none here. */
export async function ignoredFiles(folder: string): Promise<Array<{ entry: string; files?: string[] }>> {
  const list = async (...more: string[]) => (await git(folder, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', ...more])).split('\0').filter(Boolean);
  const own = (await list('--directory', '--no-empty-directory')).filter((entry) => !(entry.endsWith('/') ? MADE_AGAIN.folder : MADE_AGAIN.file).test(path.posix.basename(entry)));
  return Promise.all(own.map(async (entry) => {
    const files = entry.endsWith('/') ? await list('--', `:(literal)${entry}`).catch(() => undefined) : [entry];
    return !files || files.length > COMPARED_FILES ? { entry } : { entry, files };
  }));
}

/** Files that Git ignores and that a person could miss: no tool makes them again, and the repository's own folder has no same one. */
async function ownIgnoredFiles(worktreePath: string, repositoryPath: string): Promise<string[]> {
  const own = await Promise.all((await ignoredFiles(worktreePath)).map(async ({ entry, files }) => {
    const same = files && (await Promise.all(files.map((file) => sameFile(path.join(worktreePath, file), path.join(repositoryPath, file))))).every(Boolean);
    return same ? undefined : entry;
  }));
  return own.filter((entry) => entry !== undefined);
}

export async function sameFile(left: string, right: string): Promise<boolean> {
  try {
    const [one, other] = await Promise.all([fs.lstat(left), fs.lstat(right)]);
    if (!one.isFile() || !other.isFile() || one.size !== other.size || one.size > COMPARED_BYTES) return false;
    const [ours, theirs] = await Promise.all([fs.readFile(left), fs.readFile(right)]);
    return ours.equals(theirs);
  } catch {
    return false;
  }
}

/** Why uncommitted files hold a removal. Only those that no page shows are named. */
function uncommittedWords(files: readonly { path: string; tracked: boolean }[], leftOut: readonly string[]): string {
  const names = files.map((file) => file.path);
  if (!names.every((name) => leftOut.includes(name))) return 'The worktree has uncommitted changes. Commit or discard them first.';
  return files.some((file) => file.tracked)
    ? `The worktree still has changes in ${filesNamed(names)}, which you left out of the commits. Commit or discard them first.`
    : `The worktree still has ${filesNamed(names)}, which you left out of the commits. ${moveFirst(names)}`;
}

function moveFirst(files: readonly string[]): string {
  return `Move or delete ${files.length === 1 ? 'it' : 'them'} first.`;
}

async function canonicalPath(filePath: string): Promise<string> {
  return canonicalFilesystemPath(filePath) ?? path.resolve(filePath);
}

function requireFullObjectId(value: string, label: string): void {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) {
    throw new Error(`The ${label} is not an exact Git object ID. Recovery requires review.`);
  }
}

async function resolveLocalBranch(
  repositoryPath: string,
  refName: string
): Promise<string | undefined> {
  try {
    const sha = (
      await git(repositoryPath, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${refName}^{commit}`
      ])
    ).trim();
    requireFullObjectId(sha, 'task branch commit');
    return sha;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) {
      return undefined;
    }
    throw error;
  }
}

function requireExpectedHead(record: WorktreeRecord, expectedHeadSha: string): WorktreeRecord {
  if (record.status !== 'PRESENT') {
    throw new UserFacingError(record.error ?? 'The worktree could not be read.');
  }
  if (record.headSha !== expectedHeadSha) {
    throw new UserFacingError(
      'The branch moved while the worktree was made. Try again.'
    );
  }
  return record;
}

function worktreeVerificationError(
  record: WorktreeRecord,
  error: string
): WorktreeRecord {
  const now = new Date().toISOString();
  return {
    ...record,
    status: 'ERROR',
    error,
    updatedAt: now,
    lastVerifiedAt: now
  };
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}
