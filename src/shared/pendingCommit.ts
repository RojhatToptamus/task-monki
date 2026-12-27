/** One file that a commit would hold. */
export interface PendingCommitFile {
  path: string;
  /** Where it was before it moved. */
  previousPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** The new folder that holds it, `__pycache__/`. */
  folder?: string;
  additions: number;
  deletions: number;
  /** The person left it out before, so it stays out until they put it back in. */
  leftOut?: true;
}

/** What a commit of the task's folder would hold now, for the person to see before it is made. */
export interface PendingCommit {
  /** Names exactly these files as they are: the commit that carries it holds what they were, or is refused. */
  seen: string;
  message: string;
  files: PendingCommitFile[];
  /** A current review read exactly these files without those left out before, so it counts for a commit of the same. */
  reviewed: boolean;
}

/** What the person decided on what they saw. */
export interface CommitChoice {
  seen: string;
  message: string;
  /** Paths that stay in the folder as they are. */
  leaveOut: string[];
}

export const COMMIT_MESSAGE_MAX_LENGTH = 10_000;

/** Whether the person has something to decide before the folder is committed. */
export function asksForCommit(pending: Pick<PendingCommit, 'files'> | null | undefined): pending is PendingCommit {
  return Boolean(pending?.files.some((file) => !file.leftOut));
}
