import type { GitSnapshotRecord, RunRecord } from '../../shared/contracts';
import { sameFiles } from '../../shared/gitContent';
import type { DiffFile } from './diffEvidence';
import { pluralize } from './formatting';

export interface CompletedChangeFile {
  path: string;
  additions: number;
  deletions: number;
  status: DiffFile['status'];
}

export interface CompletedChangeSummary {
  fileCount: number;
  title: string;
  additions: number;
  deletions: number;
  previewFiles: CompletedChangeFile[];
  hiddenFiles: CompletedChangeFile[];
  hiddenFileCount: number;
}

const DEFAULT_PREVIEW_LIMIT = 3;

export function buildCompletedChangeSummary(
  files: DiffFile[],
  previewLimit = DEFAULT_PREVIEW_LIMIT
): CompletedChangeSummary | undefined {
  if (files.length === 0) {
    return undefined;
  }

  const additions = files.reduce((total, file) => total + file.additions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);
  const safePreviewLimit = Math.max(0, previewLimit);
  const mappedFiles = files.map((file) => ({
    path: file.path,
    additions: file.additions,
    deletions: file.deletions,
    status: file.status
  }));
  const previewFiles = mappedFiles.slice(0, safePreviewLimit);
  const hiddenFiles = mappedFiles.slice(safePreviewLimit);

  return {
    fileCount: files.length,
    title: `${pluralize(files.length, 'file')} changed`,
    additions,
    deletions,
    previewFiles,
    hiddenFiles,
    hiddenFileCount: hiddenFiles.length
  };
}

/** Whether the worktree holds other files now than when `captured` was read. */
export function filesChangedSince(
  captured: GitSnapshotRecord,
  gitSnapshots: GitSnapshotRecord[]
): boolean {
  const now = gitSnapshots
    .filter((snapshot) => snapshot.taskId === captured.taskId && snapshot.iterationId === captured.iterationId &&
      snapshot.worktreeId === captured.worktreeId && snapshot.capturedAt > captured.capturedAt)
    .reduce<GitSnapshotRecord | undefined>((latest, snapshot) => (!latest || snapshot.capturedAt > latest.capturedAt ? snapshot : latest), undefined);
  return Boolean(now && !sameFiles(captured, now));
}

export function selectCompletedRunChangeSnapshot(
  run: RunRecord | undefined,
  gitSnapshots: GitSnapshotRecord[]
): GitSnapshotRecord | undefined {
  if (!run || run.status !== 'COMPLETED' || !run.afterGitSnapshotId) {
    return undefined;
  }
  return gitSnapshots.find(
    (snapshot) =>
      snapshot.id === run.afterGitSnapshotId &&
      snapshot.taskId === run.taskId &&
      snapshot.iterationId === run.iterationId &&
      snapshot.worktreeId === run.worktreeId
  );
}

/**
 * A run that left the files as it found them. What its captured diff lists
 * against the base was there before it, such as an opened pull request's own changes.
 */
export function runChangedNothing(run: RunRecord | undefined, gitSnapshots: readonly GitSnapshotRecord[]): boolean {
  if (!run?.beforeGitSnapshotId || !run.afterGitSnapshotId) return false;
  const before = gitSnapshots.find((snapshot) => snapshot.id === run.beforeGitSnapshotId);
  const after = gitSnapshots.find((snapshot) => snapshot.id === run.afterGitSnapshotId);
  return Boolean(before && after && sameFiles(before, after));
}
