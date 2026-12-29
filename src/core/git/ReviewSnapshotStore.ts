import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ReviewChangesResult } from '../../shared/contracts';
import type { RevertHunk } from '../../shared/revert';
import { UserFacingError } from '../../shared/userFacingError';
import { changeIndexText, parseReviewedDiff, type ReviewedDiffFile } from '../review/ReviewedDiff';
import { changeId } from './changeId';
import { GIT_HOOKS_OFF_ENV, git, gitResult, isGitObjectId, type GitExecutionOptions } from './gitCli';
import { mapConcurrent, planUntrackedFiles } from './ReadOnlySnapshotService';
import { boundedTreeDiff } from './treeDiff';

const GIT_TIMEOUT_MS = 120_000;

type UnavailableReason = Extract<ReviewChangesResult, { status: 'UNAVAILABLE' }>['reason'];

/** The change a review read, file by file, and as its prompt lists it. */
export type ReviewChangeIndex =
  | { status: 'READY'; files: ReviewedDiffFile[]; text: string }
  | { status: 'UNAVAILABLE'; reason: Exclude<UnavailableReason, 'NOT_RECORDED'> };

export interface CaptureOptions {
  /** These paths are in it as the last commit holds them. */
  leaveOut?: readonly string[];
  /** Every new file, however large, as a commit takes them. */
  whole?: boolean;
}

interface SnapshotRepository {
  /** The private bare repository that holds this source repository's review trees. */
  dir: string;
  /** Git environment that writes new objects to the store and reads the source repository's own. */
  env: NodeJS.ProcessEnv;
}

/**
 * The code each review read, kept exactly. When a review starts, the worktree's
 * content (committed, staged and unstaged edits, and untracked files Git does
 * not ignore, within the snapshot size limits) is written as a Git tree into a
 * private bare repository under the profile, one per source repository, and
 * pinned by a ref named for the task and the review. The store borrows the
 * source repository's objects read-only, so only new file contents are stored,
 * and nothing is ever written to the user's repository. The change a review read
 * is then an exact diff from its base to that tree, and "what changed since a
 * review" one from that tree to the worktree as it is now.
 */
export class ReviewSnapshotStore {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly root: string) {}

  /** Writes the worktree's current content as a tree in the store, unpinned; returns its id. */
  async capture(worktreePath: string, options: CaptureOptions = {}): Promise<string> {
    const store = await this.storeFor(worktreePath);
    return this.serialize(store.dir, () => this.writeTree(worktreePath, store, options));
  }

  /** Keeps a captured tree as the code a review read. */
  async pin(worktreePath: string, taskId: string, reviewRunId: string, tree: string): Promise<void> {
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, () => git(store.dir, ['update-ref', reviewRef(taskId, reviewRunId), tree], GIT_TIMEOUT_MS));
  }

  /** Lets go of the code kept for a review that never started; its tree goes with the store's next prune. */
  async unpin(worktreePath: string, taskId: string, reviewRunId: string): Promise<void> {
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, () => git(store.dir, ['update-ref', '-d', reviewRef(taskId, reviewRunId)], GIT_TIMEOUT_MS));
  }

  /**
   * The changes from the code a review read to the worktree as it is now. A
   * recorded tree that differs from `expectedTree` is never shown as the review's.
   */
  async changesSince(worktreePath: string, taskId: string, reviewRunId: string, expectedTree?: string, leaveOut?: readonly string[]): Promise<ReviewChangesResult> {
    const store = await this.storeFor(worktreePath);
    return this.serialize(store.dir, async () => {
      const recorded = await this.recordedTree(store, taskId, reviewRunId, expectedTree);
      if (typeof recorded !== 'string') return recorded;
      let current: string;
      try {
        current = await this.writeTree(worktreePath, store, { ...(leaveOut ? { leaveOut } : {}) });
      } catch {
        return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
      }
      const diff = await boundedTreeDiff(worktreePath, recorded, current, store.env);
      return typeof diff === 'string'
        ? { status: 'READY', reviewRunId, tree: recorded, diff }
        : { status: 'UNAVAILABLE', reason: diff.reason };
    });
  }

  /**
   * The change a review read, as one diff from the base it compared against to
   * the tree it read. A recorded tree that differs from `expectedTree` is never
   * shown as the review's.
   */
  async reviewedDiff(worktreePath: string, taskId: string, reviewRunId: string, baseSha: string, expectedTree?: string): Promise<ReviewChangesResult> {
    // Reads pinned objects only, so it waits on no capture.
    const store = await this.storeFor(worktreePath);
    const recorded = await this.recordedTree(store, taskId, reviewRunId, expectedTree);
    if (typeof recorded !== 'string') return recorded;
    const diff = await boundedTreeDiff(worktreePath, baseSha, recorded, store.env);
    return typeof diff === 'string'
      ? { status: 'READY', reviewRunId, tree: recorded, diff }
      : { status: 'UNAVAILABLE', reason: diff.reason };
  }

  /**
   * The change from `baseSha` to a captured tree, file by file with its hunks,
   * and as the review prompt lists it. Bounded like the diff it reads; it reads
   * kept objects only, so it waits on no capture.
   */
  async changeIndex(worktreePath: string, baseSha: string, tree: string): Promise<ReviewChangeIndex> {
    try {
      const store = await this.storeFor(worktreePath);
      const diff = await boundedTreeDiff(worktreePath, baseSha, tree, store.env);
      if (typeof diff !== 'string') return { status: 'UNAVAILABLE', reason: diff.reason };
      const files = parseReviewedDiff(diff);
      return { status: 'READY', files, text: changeIndexText(files) };
    } catch {
      return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    }
  }

  /** The id of the change from a base to a captured tree (`changeId`). */
  async changeId(worktreePath: string, base: string, tree: string): Promise<string | undefined> {
    const store = await this.storeFor(worktreePath);
    return changeId({ cwd: worktreePath, base, tree, scratch: store.dir, env: store.env });
  }

  /** Keeps a captured tree as the files before or after a turn. */
  async pinTurn(worktreePath: string, taskId: string, runId: string, side: 'before' | 'after', tree: string): Promise<void> {
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, () => git(store.dir, ['update-ref', `refs/tasks/${taskId}/turns/${runId}/${side}`, tree], GIT_TIMEOUT_MS));
  }

  /** What changed between two kept trees: each file with its lines, renames as one file. */
  async filesBetween(worktreePath: string, from: string, to: string): Promise<TreeFileChange[]> {
    if (from === to) return [];
    requireObjectIds(from, to);
    const store = await this.storeFor(worktreePath);
    const fields = (await git(worktreePath, ['diff-tree', '-r', '-M', '--numstat', '-z', '--no-ext-diff', from, to],
      { timeout: GIT_TIMEOUT_MS, env: store.env })).split('\0');
    const changes: TreeFileChange[] = [];
    for (let index = 0; index < fields.length; index += 1) {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(fields[index]!);
      if (!match) continue;
      const renamed = match[3] === '';
      changes.push({
        path: renamed ? fields[index + 2]! : match[3]!,
        ...(renamed ? { previousPath: fields[index + 1]! } : {}),
        additions: match[1] === '-' ? 0 : Number(match[1]),
        deletions: match[2] === '-' ? 0 : Number(match[2])
      });
      if (renamed) index += 2;
    }
    return changes;
  }

  /** Each path whose content differs between two kept trees, with its content in the second one, or none where it is gone. */
  async contentsBetween(worktreePath: string, from: string, to: string): Promise<Map<string, string | undefined>> {
    requireObjectIds(from, to);
    if (from === to) return new Map();
    const store = await this.storeFor(worktreePath);
    return rawContents(await git(worktreePath, ['diff-tree', '-r', '--raw', '--no-abbrev', '--no-renames', '-z', from, to], { timeout: GIT_TIMEOUT_MS, env: store.env }));
  }

  /** One diff between two kept trees, bounded. */
  async diffBetween(worktreePath: string, from: string, to: string): Promise<string | { reason: 'TOO_LARGE' | 'UNREADABLE' }> {
    const store = await this.storeFor(worktreePath);
    return boundedTreeDiff(worktreePath, from, to, store.env);
  }

  /**
   * What it takes to put the files of `to` in the place of those of `from`, which is the worktree as it is now.
   * `kept`: files that stay as they are. A tree leaves out what Git ignores and what is above the size limit, so
   * - where `to` has a file, something can stand on disk that `from` does not hold: no version could bring it back;
   * - where `from` has a file that `to` ignores, `to` does not say that it was not there.
   */
  async restorePlan(worktreePath: string, from: string, to: string): Promise<RestorePlan> {
    if (from === to) return { written: [], removed: [], kept: [] };
    requireObjectIds(from, to);
    const store = await this.storeFor(worktreePath);
    const fields = (await git(worktreePath, ['diff-tree', '-r', '--no-renames', '--name-status', '-z', from, to], { timeout: GIT_TIMEOUT_MS, env: store.env })).split('\0');
    const root = (await git(worktreePath, ['rev-parse', '--show-toplevel'])).trim();
    const plan: RestorePlan = { written: [], removed: [], kept: [] };
    const added: string[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) (fields[at] === 'D' ? plan.removed : fields[at] === 'A' ? added : plan.written).push(fields[at + 1]!);
    const ignored = await this.ignoredIn(root, store, to, plan.removed);
    plan.kept = plan.removed.filter((file) => ignored.has(file));
    plan.removed = plan.removed.filter((file) => !ignored.has(file));
    const leaves = await leavingFiles(root, plan.removed);
    const free = await mapConcurrent(added, (file) => isFree(root, file, leaves));
    added.forEach((file, index) => (free[index] ? plan.written : plan.kept).push(file));
    return plan;
  }

  /** Puts the files of a kept tree back into the worktree, only those that differ from `from`, by `restorePlan`. */
  async restore(worktreePath: string, from: string, to: string): Promise<void> {
    if (from === to) return;
    requireObjectIds(from, to);
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, async () => {
      const index = path.join(store.dir, `index-${randomUUID()}`);
      const env = { ...store.env, GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV };
      try {
        const { written, removed } = await this.restorePlan(worktreePath, from, to);
        await git(worktreePath, ['read-tree', to], { timeout: GIT_TIMEOUT_MS, env });
        const root = (await git(worktreePath, ['rev-parse', '--show-toplevel'])).trim();
        for (const file of removed) await fs.rm(path.join(root, file), { force: true });
        if (written.length) {
          await git(root, ['checkout-index', '--force', '-z', '--stdin'], { timeout: GIT_TIMEOUT_MS, env, stdin: written.join('\0') });
        }
      } finally {
        await fs.rm(index, { force: true });
      }
    });
  }

  /**
   * The tree that `now` becomes when a file is again as in `from`, or, with `hunk`, when it has the old lines of that change
   * in the place of its new ones. The caller made sure that the change was read between exactly these two.
   */
  async treeWithout(worktreePath: string, now: string, from: string, file: { path: string; previousPath?: string }, hunk?: RevertHunk): Promise<string> {
    const store = await this.storeFor(worktreePath);
    const paths = [file.path, ...(file.previousPath ? [file.previousPath] : [])];
    const [before, present] = await Promise.all([this.entriesOf(store, from, paths), this.entriesOf(store, now, paths)]);
    if ([...before.values(), ...present.values()].some(({ type }) => type !== 'blob')) throw new UserFacingError('Only a file can be reverted here.');
    if (!hunk) return this.treeWith(store, now, paths.map((path) => ({ path, entry: before.get(path) })));
    const old = before.get(file.previousPath ?? file.path);
    const current = present.get(file.path);
    if (!old || !current) throw new UserFacingError('This change is the whole file. Revert the file.');
    const [was, is] = [await this.linesOf(store, old.sha), await this.linesOf(store, current.sha)];
    const sha = (await git(store.dir, ['hash-object', '-w', '--stdin'], { timeout: GIT_TIMEOUT_MS, stdin: Buffer.from(withoutHunk(was, is, hunk).join(''), 'latin1') })).trim();
    return this.treeWith(store, now, [{ path: file.path, entry: { ...current, sha } }]);
  }

  /** `now` with `paths` as they are in `from`. */
  async treeWithPaths(worktreePath: string, now: string, from: string, paths: readonly string[]): Promise<string> {
    const store = await this.storeFor(worktreePath);
    const entries = await this.entriesOf(store, from, paths);
    return this.treeWith(store, now, paths.map((path) => ({ path, entry: entries.get(path) })));
  }

  /** Whether each path is the same file, or none, in both trees. */
  async samePaths(worktreePath: string, left: string, right: string, paths: readonly string[]): Promise<boolean> {
    if (left === right) return true;
    const store = await this.storeFor(worktreePath);
    const [one, other] = await Promise.all([this.entriesOf(store, left, paths), this.entriesOf(store, right, paths)]);
    return paths.every((path) => one.get(path)?.sha === other.get(path)?.sha && one.get(path)?.mode === other.get(path)?.mode);
  }

  /** Whether a capture leaves out one of these, such as a very large new file. */
  async omits(worktreePath: string, paths: readonly string[]): Promise<boolean> {
    return (await planUntrackedFiles(worktreePath)).omitted.some(({ path }) => paths.includes(path));
  }

  /** Keeps the files before and after a revert, in the place of the last time. */
  async pinReverted(worktreePath: string, taskId: string, before: string, after: string): Promise<void> {
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, async () => {
      for (const [side, tree] of [['before', before], ['after', after]] as const) {
        await git(store.dir, ['update-ref', `refs/tasks/${taskId}/reverted/${side}`, tree], GIT_TIMEOUT_MS);
      }
    });
  }

  private async entriesOf(store: SnapshotRepository, tree: string, paths: readonly string[]): Promise<ReadonlyMap<string, TreeEntry>> {
    requireObjectIds(tree);
    const fields = (await git(store.dir, ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', ...paths], GIT_TIMEOUT_MS)).split('\0');
    return new Map(fields.flatMap((field): Array<[string, TreeEntry]> => {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/u.exec(field);
      return match ? [[match[4]!, { mode: match[1]!, type: match[2]!, sha: match[3]! }]] : [];
    }));
  }

  /** A file's lines with their ends. Each byte is one character, so a file in any encoding goes through as it is. */
  private async linesOf(store: SnapshotRepository, sha: string): Promise<string[]> {
    // Git's answer is read as text, so Git writes the bytes into a file of the store.
    const file = path.join(store.dir, (await git(store.dir, ['unpack-file', sha], GIT_TIMEOUT_MS)).trim());
    try {
      return (await fs.readFile(file, 'latin1')).split(/(?<=\n)/u).filter(Boolean);
    } finally {
      await fs.rm(file, { force: true });
    }
  }

  private async treeWith(store: SnapshotRepository, tree: string, changes: ReadonlyArray<{ path: string; entry: TreeEntry | undefined }>): Promise<string> {
    const index = path.join(store.dir, `index-${randomUUID()}`);
    const options = { timeout: GIT_TIMEOUT_MS, env: { GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV } };
    try {
      await git(store.dir, ['read-tree', tree], options);
      // What goes away goes first, so a file can take the place of a folder that it was moved into.
      const lines = [...changes].sort((left, right) => Number(Boolean(left.entry)) - Number(Boolean(right.entry)))
        .map(({ path: file, entry }) => (entry ? `${entry.mode} ${entry.sha}\t${file}` : `0 ${'0'.repeat(tree.length)}\t${file}`));
      await git(store.dir, ['update-index', '-z', '--index-info'], { ...options, stdin: `${lines.join('\0')}\0` });
      return (await git(store.dir, ['write-tree'], options)).trim();
    } finally {
      await fs.rm(index, { force: true });
    }
  }

  /** Files that cannot be joined by themselves when two states of a repository, both from `base`, come together. */
  async conflictsBetween(worktreePath: string, base: string, left: string, right: string): Promise<string[]> {
    requireObjectIds(base, left, right);
    const store = await this.storeFor(worktreePath);
    const env = {
      ...store.env, ...GIT_HOOKS_OFF_ENV,
      GIT_AUTHOR_NAME: 'Task Monki', GIT_AUTHOR_EMAIL: 'none@localhost', GIT_COMMITTER_NAME: 'Task Monki', GIT_COMMITTER_EMAIL: 'none@localhost'
    };
    const commit = async (tree: string) =>
      (await git(worktreePath, ['commit-tree', '-p', base, '-m', 'state', tree], { timeout: GIT_TIMEOUT_MS, env })).trim();
    try {
      await git(worktreePath, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', await commit(left), await commit(right)],
        { timeout: GIT_TIMEOUT_MS, env });
      return [];
    } catch (error) {
      // Git ends with 1 where files conflict, and names them after the tree.
      const failed = error as { code?: unknown; stdout?: unknown };
      if (failed.code !== 1 || typeof failed.stdout !== 'string') throw error;
      return [...new Set(failed.stdout.split('\0').slice(1).filter(Boolean))];
    }
  }

  /** Lets go of every review tree of a task; the trees themselves go with the store's next prune. */
  async removeTask(worktreePath: string, taskId: string): Promise<void> {
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, async () => {
      const refs = (await git(store.dir, ['for-each-ref', '--format=%(refname)', `refs/tasks/${taskId}/`], GIT_TIMEOUT_MS))
        .split('\n').filter(Boolean);
      if (refs.length) await git(store.dir, ['update-ref', '--stdin'], { timeout: GIT_TIMEOUT_MS, stdin: refs.map((ref) => `delete ${ref}\n`).join('') });
      await git(store.dir, ['prune', '--expire=now'], GIT_TIMEOUT_MS).catch(() => undefined);
    });
  }

  private async storeFor(worktreePath: string): Promise<SnapshotRepository> {
    const commonDir = path.resolve(worktreePath, (await git(worktreePath, ['rev-parse', '--git-common-dir'])).trim());
    const objects = path.join(await fs.realpath(commonDir), 'objects');
    const dir = path.join(this.root, `${createHash('sha256').update(objects).digest('hex').slice(0, 24)}.git`);
    if (!(await exists(path.join(dir, 'HEAD')))) {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await git(this.root, ['init', '--bare', '--quiet', dir], GIT_TIMEOUT_MS);
      await git(dir, ['config', 'gc.auto', '0'], GIT_TIMEOUT_MS);
    }
    // Reads through to the source repository's objects; rewritten in case the repository moved.
    await fs.writeFile(path.join(dir, 'objects', 'info', 'alternates'), `${objects}\n`);
    return { dir, env: { GIT_OBJECT_DIRECTORY: path.join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects } };
  }

  /** The tree pinned for a review, unless it is missing or is not `expectedTree`. */
  private async recordedTree(
    store: SnapshotRepository,
    taskId: string,
    reviewRunId: string,
    expectedTree: string | undefined
  ): Promise<string | Extract<ReviewChangesResult, { status: 'UNAVAILABLE' }>> {
    const recorded = await gitResult(store.dir, ['rev-parse', '--verify', '--quiet', `${reviewRef(taskId, reviewRunId)}^{tree}`], GIT_TIMEOUT_MS)
      .then((result) => result.stdout.trim(), () => '');
    if (!recorded) return { status: 'UNAVAILABLE', reason: 'NOT_RECORDED' };
    if (expectedTree && recorded !== expectedTree) return { status: 'UNAVAILABLE', reason: 'UNREADABLE' };
    return recorded;
  }

  /** The worktree's content as a tree, staged in a private copy of its index so the worktree is untouched. */
  private async writeTree(worktreePath: string, store: SnapshotRepository, { leaveOut = [], whole = false }: CaptureOptions = {}): Promise<string> {
    const index = path.join(store.dir, `index-${randomUUID()}`);
    // A private index is no one's change, so no hook runs for it: hooks can live in the
    // worktree itself (a relative `core.hooksPath`), and there they may be a pull request's.
    const env = { ...store.env, GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV };
    try {
      // The worktree's own index carries the staged changes and the stat cache, so only edited files are hashed.
      const ownIndex = path.resolve(worktreePath, (await git(worktreePath, ['rev-parse', '--git-path', 'index'])).trim());
      const written = await fs.stat(ownIndex).catch(() => undefined);
      if (written) {
        await fs.copyFile(ownIndex, index);
        // Git looks into a file of the same length only where it changed no earlier than the index was written.
        await fs.utimes(index, written.atime, written.mtime);
      }
      else await git(worktreePath, ['read-tree', 'HEAD'], { timeout: GIT_TIMEOUT_MS, env });
      await git(worktreePath, ['add', whole ? '--all' : '--update', '--', '.'], { timeout: GIT_TIMEOUT_MS, env });
      const untracked = whole ? [] : (await planUntrackedFiles(worktreePath)).files.map((file) => file.relative);
      if (untracked.length) {
        await git(worktreePath, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { timeout: GIT_TIMEOUT_MS, env, stdin: untracked.join('\0') });
      }
      if (leaveOut.length) await unstage(worktreePath, leaveOut, { timeout: GIT_TIMEOUT_MS, env });
      return (await git(worktreePath, ['write-tree'], { timeout: GIT_TIMEOUT_MS, env })).trim();
    } finally {
      await fs.rm(index, { force: true });
      await fs.rm(`${index}.lock`, { force: true });
    }
  }

  /** Those of `files` that the ignore rules of a tree leave out of it. */
  private async ignoredIn(root: string, store: SnapshotRepository, tree: string, files: readonly string[]): Promise<ReadonlySet<string>> {
    if (!files.length) return new Set();
    const names = (await git(root, ['ls-tree', '-r', '--name-only', '-z', tree], { timeout: GIT_TIMEOUT_MS, env: store.env })).split('\0');
    const rules = names.filter((name) => name === '.gitignore' || name.endsWith('/.gitignore'));
    if (!rules.length) return new Set();
    // The rules of that time alone, in a folder of their own: those on disk are the ones of now.
    const folder = path.join(store.dir, `rules-${randomUUID()}`);
    const index = `${folder}.index`;
    const env = { ...store.env, GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV };
    try {
      await fs.mkdir(folder);
      await git(root, ['read-tree', tree], { timeout: GIT_TIMEOUT_MS, env });
      await git(root, ['checkout-index', `--prefix=${folder}/`, '-z', '--stdin'], { timeout: GIT_TIMEOUT_MS, env, stdin: rules.join('\0') });
      const output = await git(folder, ['check-ignore', '--no-index', '-z', '--stdin'], {
        timeout: GIT_TIMEOUT_MS, env: { ...env, GIT_DIR: store.dir, GIT_WORK_TREE: folder }, stdin: files.join('\0')
      }).catch((error: { code?: unknown }) => {
        // Git ends with 1 where it ignores none of them.
        if (error.code === 1) return '';
        throw error;
      });
      return new Set(output.split('\0').filter(Boolean));
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
      await fs.rm(index, { force: true });
    }
  }

  private serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.queues.set(key, next.catch(() => undefined));
    return next;
  }
}

interface TreeEntry { mode: string; type: string; sha: string }

/** The lines of a file now, with the old lines of one change in the place of its new ones. A range without lines stands after its line. */
function withoutHunk(was: readonly string[], is: readonly string[], { oldStart, oldCount, newStart, newCount }: RevertHunk): string[] {
  if (![oldStart, oldCount, newStart, newCount].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error('A change needs its lines.');
  const from = newCount ? newStart - 1 : newStart;
  const oldFrom = oldCount ? oldStart - 1 : oldStart;
  if (from < 0 || oldFrom < 0 || from + newCount > is.length || oldFrom + oldCount > was.length) throw new Error('The lines of the change are not in the file.');
  return [...is.slice(0, from), ...was.slice(oldFrom, oldFrom + oldCount), ...is.slice(from + newCount)];
}

export interface RestorePlan { written: string[]; removed: string[]; kept: string[] }

/** The files that go before others are written: by path, and by what they are on a disk that takes `a` and `A` for one name. */
interface LeavingFiles { paths: ReadonlySet<string>; ids: ReadonlySet<string> }

const lstat = (file: string) => fs.lstat(file).catch(() => undefined);
const diskId = ({ dev, ino }: { dev: number; ino: number }) => `${dev}:${ino}`;

async function leavingFiles(root: string, removed: readonly string[]): Promise<LeavingFiles> {
  const found = await mapConcurrent(removed, (file) => lstat(path.join(root, file)));
  return { paths: new Set(removed), ids: new Set(found.flatMap((stat) => (stat ? [diskId(stat)] : []))) };
}

/** Whether a file can be written without taking the place of something that no version holds. */
async function isFree(root: string, file: string, leaves: LeavingFiles): Promise<boolean> {
  const parts = file.split('/');
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const relative = parts.slice(0, depth).join('/');
    const stat = await lstat(path.join(root, relative));
    if (!stat) return true;
    if (!stat.isDirectory()) return leaves.ids.has(diskId(stat));
    if (depth === parts.length) return isEmptied(root, relative, leaves);
  }
  return true;
}

/** Whether nothing but files that leave stands in a folder. Git would replace the whole folder with the file. */
async function isEmptied(root: string, folder: string, leaves: LeavingFiles): Promise<boolean> {
  for (const entry of await fs.readdir(path.join(root, folder), { withFileTypes: true })) {
    const relative = `${folder}/${entry.name}`;
    if (entry.isDirectory() ? !await isEmptied(root, relative, leaves) : !leaves.paths.has(relative)) return false;
  }
  return true;
}

/** Puts these paths of the index back to the last commit, whatever stands in the folder. */
export async function unstage(worktreePath: string, paths: readonly string[], options: GitExecutionOptions): Promise<void> {
  await git(worktreePath, ['reset', '-q', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...options, stdin: paths.join('\0'), env: { ...options.env, GIT_LITERAL_PATHSPECS: '1' } });
}

/** Git's raw diff by path: the mode and the object of each file after it. */
export function rawContents(raw: string): Map<string, string | undefined> {
  const fields = raw.split('\0');
  const contents = new Map<string, string | undefined>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, mode, , object] = fields[index]!.replace(/^:/u, '').split(' ');
    contents.set(fields[index + 1]!, fields[index]!.endsWith(' D') ? undefined : `${mode} ${object}`);
  }
  return contents;
}

/** One changed file between two trees. */
export interface TreeFileChange {
  path: string;
  previousPath?: string;
  additions: number;
  deletions: number;
}

function requireObjectIds(...ids: string[]): void {
  // Git reads an option anywhere among the revisions, so only object ids reach it.
  if (!ids.every(isGitObjectId)) throw new Error('A snapshot of the files is unreadable.');
}

function reviewRef(taskId: string, reviewRunId: string): string {
  return `refs/tasks/${taskId}/reviews/${reviewRunId}`;
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}
