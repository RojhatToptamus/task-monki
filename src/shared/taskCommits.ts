/**
 * A task's commits, read one at a time in the Review tab: the branch's own
 * history (its first parents) from the base a capture compares against to the
 * head it captured, oldest first.
 */
export interface TaskCommit {
  sha: string;
  /** The message's first line. */
  subject: string;
  /** The rest of the message, bounded; absent when there is none. */
  body?: string;
  author: string;
  /** ISO 8601. */
  authoredAt: string;
}

export interface ReadTaskCommitsRequest {
  taskId: string;
  /** The capture whose commits are read, from its base to its head. */
  gitSnapshotId: string;
}

export type TaskCommitsResult =
  /** The latest commits, oldest first; `total` counts them all, those past the limit included. */
  | { status: 'READY'; commits: TaskCommit[]; total: number }
  /** The capture has no base or head, or its worktree is gone. */
  | { status: 'UNAVAILABLE' };

export interface ReadTaskCommitDiffRequest extends ReadTaskCommitsRequest {
  /** One of the capture's listed commits. */
  sha: string;
}

export type TaskCommitDiffResult =
  /** The commit's change against its first parent. */
  | { status: 'READY'; sha: string; diff: string }
  | { status: 'UNAVAILABLE'; reason: 'TOO_LARGE' | 'UNREADABLE' };

/** Who Task Monki commits as where it delivers with no one at it: a runner's bot. */
export interface GitIdentity {
  name: string;
  email: string;
}

/** One of the task branch's own commits whose author is not the identity Task Monki commits as. */
export interface UnexpectedCommitAuthor {
  sha: string;
  subject: string;
  author: string;
  email: string;
}

/**
 * The task branch's own commits that Task Monki's identity did not author, such as an agent's
 * commit under its own Git configuration: shown where a delivery is decided and recorded with it,
 * never rewritten. At most a few are listed, each field bounded; `total` counts them all.
 * `partial`: the branch has more commits than were read, so `total` is a floor. `unreadable`:
 * the commits could not be read, and none are listed.
 */
export interface DeliveryAuthorship {
  identity: GitIdentity;
  commits: UnexpectedCommitAuthor[];
  total: number;
  partial?: true;
  unreadable?: true;
}
