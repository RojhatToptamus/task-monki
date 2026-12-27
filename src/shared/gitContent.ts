import type { GitSnapshotRecord } from './contracts';

type Files = Pick<GitSnapshotRecord, 'treeSha' | 'wholeTreeSha' | 'leftOut' | 'headSha' | 'dirtyFingerprint'>;

/**
 * Whether two readings of a worktree found the same files. A commit changes how Git holds them, not
 * the files, so their content decides; only where it was not read do the commit and the uncommitted state.
 * What both leave out of the commits is not looked at. Where one leaves out other files than the other, all are.
 */
export function sameFiles(left: Files, right: Files): boolean {
  const [one, other] = sameLeftOut(left, right) ? [left.treeSha, right.treeSha] : [wholeTree(left), wholeTree(right)];
  if (one && other) return one === other;
  return left.headSha === right.headSha && left.dirtyFingerprint === right.dirtyFingerprint;
}

function sameLeftOut({ leftOut: left = [] }: Files, { leftOut: right = [] }: Files): boolean {
  return left.length === right.length && left.every((path) => right.includes(path));
}

const wholeTree = (files: Files) => (files.leftOut?.length ? files.wholeTreeSha : files.treeSha);
