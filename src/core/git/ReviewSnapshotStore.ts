import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ReviewChangesResult } from '../../shared/contracts';
import { changeIndexText, parseReviewedDiff, type ReviewedDiffFile } from '../review/ReviewedDiff';
import { GIT_HOOKS_OFF_ENV, git, gitResult, isGitObjectId } from './gitCli';
import { planUntrackedFiles } from './ReadOnlySnapshotService';
import { boundedTreeDiff } from './treeDiff';

const GIT_TIMEOUT_MS = 120_000;

type UnavailableReason = Extract<ReviewChangesResult, { status: 'UNAVAILABLE' }>['reason'];

/** The change a review read, file by file, and as its prompt lists it. */
export type ReviewChangeIndex =
  | { status: 'READY'; files: ReviewedDiffFile[]; text: string }
  | { status: 'UNAVAILABLE'; reason: Exclude<UnavailableReason, 'NOT_RECORDED'> };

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
  async capture(worktreePath: string): Promise<string> {
    const store = await this.storeFor(worktreePath);
    return this.serialize(store.dir, () => this.writeTree(worktreePath, store));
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
  async changesSince(worktreePath: string, taskId: string, reviewRunId: string, expectedTree?: string): Promise<ReviewChangesResult> {
    const store = await this.storeFor(worktreePath);
    return this.serialize(store.dir, async () => {
      const recorded = await this.recordedTree(store, taskId, reviewRunId, expectedTree);
      if (typeof recorded !== 'string') return recorded;
      let current: string;
      try {
        current = await this.writeTree(worktreePath, store);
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

  /** One diff between two kept trees, bounded. */
  async diffBetween(worktreePath: string, from: string, to: string): Promise<string | { reason: 'TOO_LARGE' | 'UNREADABLE' }> {
    const store = await this.storeFor(worktreePath);
    return boundedTreeDiff(worktreePath, from, to, store.env);
  }

  /** Puts the files of a kept tree back into the worktree, only those that differ from `from`. */
  async restore(worktreePath: string, from: string, to: string): Promise<void> {
    if (from === to) return;
    requireObjectIds(from, to);
    const store = await this.storeFor(worktreePath);
    await this.serialize(store.dir, async () => {
      const index = path.join(store.dir, `index-${randomUUID()}`);
      const env = { ...store.env, GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV };
      try {
        const fields = (await git(worktreePath, ['diff-tree', '-r', '--no-renames', '--name-status', '-z', from, to], { timeout: GIT_TIMEOUT_MS, env })).split('\0');
        const written: string[] = [];
        const removed: string[] = [];
        for (let at = 0; at + 1 < fields.length; at += 2) (fields[at] === 'D' ? removed : written).push(fields[at + 1]!);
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
  private async writeTree(worktreePath: string, store: SnapshotRepository): Promise<string> {
    const index = path.join(store.dir, `index-${randomUUID()}`);
    // A private index is no one's change, so no hook runs for it: hooks can live in the
    // worktree itself (a relative `core.hooksPath`), and there they may be a pull request's.
    const env = { ...store.env, GIT_INDEX_FILE: index, ...GIT_HOOKS_OFF_ENV };
    try {
      // The worktree's own index carries the staged changes and the stat cache, so only edited files are hashed.
      const ownIndex = path.resolve(worktreePath, (await git(worktreePath, ['rev-parse', '--git-path', 'index'])).trim());
      if (await exists(ownIndex)) await fs.copyFile(ownIndex, index);
      else await git(worktreePath, ['read-tree', 'HEAD'], { timeout: GIT_TIMEOUT_MS, env });
      await git(worktreePath, ['add', '--update', '--', '.'], { timeout: GIT_TIMEOUT_MS, env });
      const untracked = (await planUntrackedFiles(worktreePath)).files.map((file) => file.relative);
      if (untracked.length) {
        await git(worktreePath, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { timeout: GIT_TIMEOUT_MS, env, stdin: untracked.join('\0') });
      }
      return (await git(worktreePath, ['write-tree'], { timeout: GIT_TIMEOUT_MS, env })).trim();
    } finally {
      await fs.rm(index, { force: true });
      await fs.rm(`${index}.lock`, { force: true });
    }
  }

  private serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.queues.set(key, next.catch(() => undefined));
    return next;
  }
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
