/** What the Diff compares while a person reverts a change. */
export type RevertComparison =
  /** Everything, from the task's base. */
  | { kind: 'all' }
  /** What is not committed, from the last commit. */
  | { kind: 'uncommitted' }
  /** What changed since a review, from the code that it read. */
  | { kind: 'since-review'; reviewRunId: string };

/** Puts one file, or one change in it, back to what the shown comparison starts from. */
export interface RevertChangeRequest {
  taskId: string;
  /** The capture that the person saw. */
  gitSnapshotId: string;
  comparison: RevertComparison;
  path: string;
  /** Where the file was before, if it was renamed. */
  previousPath?: string;
  /** One change of the file by its ranges, and not the whole file. `uncommitted`: it is compared with the last commit, whatever the comparison. */
  change?: RevertHunk & { uncommitted?: boolean };
}

/** Which lines of the file before stand in the place of which lines now, as a hunk's header says them. */
export interface RevertHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/** `id`: undoes it, as long as nothing else was reverted in the task and its files stay as they are. */
export interface RevertedChange {
  id: string;
}

export interface UndoRevertRequest {
  taskId: string;
  id: string;
}
