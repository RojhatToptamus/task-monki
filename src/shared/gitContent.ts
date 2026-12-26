import type { GitSnapshotRecord } from './contracts';

type Files = Pick<GitSnapshotRecord, 'treeSha' | 'headSha' | 'dirtyFingerprint'>;

/**
 * Whether two readings of a worktree found the same files. A commit changes how Git holds them, not
 * the files, so their content decides; only where it was not read do the commit and the uncommitted state.
 */
export function sameFiles(left: Files, right: Files): boolean {
  if (left.treeSha && right.treeSha) return left.treeSha === right.treeSha;
  return left.headSha === right.headSha && left.dirtyFingerprint === right.dirtyFingerprint;
}
