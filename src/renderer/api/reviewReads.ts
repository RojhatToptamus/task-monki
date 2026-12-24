import {
  WORKTREE_FILES_AT_ONCE,
  type ReadArtifactRequest,
  type ReadReviewChangesRequest,
  type ReadTaskCommitDiffRequest,
  type ReadTaskCommitsRequest,
  type ReadWorktreeFileRequest,
  type ReviewChangesResult,
  type TaskCommitDiffResult,
  type TaskCommitsResult,
  type WorktreeFileRead
} from '../../shared/contracts';
import { HUB_FILES_AT_ONCE } from '../../shared/host/clientLink';
import type { HostClient } from './hostClient';
import { HostRequestError } from './hostTransports';

/**
 * Where the task page reads its diffs and its agent review: its host, This computer or a runner
 * through the hub, which serves the same reads.
 */
export interface ReviewData {
  /** Names the task: a runner reads only a record of the task it names. */
  readArtifact(input: ReadArtifactRequest & { taskId: string }): Promise<string>;
  readReviewChanges(input: ReadReviewChangesRequest): Promise<ReviewChangesResult>;
  readReviewedDiff(input: ReadReviewChangesRequest): Promise<ReviewChangesResult>;
  listTaskCommits(input: ReadTaskCommitsRequest): Promise<TaskCommitsResult>;
  readTaskCommitDiff(input: ReadTaskCommitDiffRequest): Promise<TaskCommitDiffResult>;
  readWorktreeFile(input: ReadWorktreeFileRequest): Promise<WorktreeFileRead>;
  /**
   * How many of a review's checkout files it reads at once: through a hub, below the calls the hub
   * lets one person have under way; on This computer, a batch at a time, so the host checks
   * them against Git's ignore rules together.
   */
  readonly filesAtOnce: number;
}

/**
 * A task's diffs and review on its host: its records, a review's own output, the code a
 * review read and what changed since, its commits, and its checkout's lines between hunks.
 */
export function hostReviewReads(host: Pick<HostClient, 'ops' | 'facts'>): ReviewData {
  const { ops } = host;
  return {
    readArtifact: async (input) => {
      try {
        return await ops.readArtifact(input);
      } catch (caught) {
        // Through a hub a record is read within a page's budget.
        if (caught instanceof HostRequestError && caught.code === 'TOO_LARGE') throw new Error('This is too large to show here.');
        throw caught;
      }
    },
    readReviewChanges: (input) => ops.readReviewChanges(input),
    readReviewedDiff: (input) => ops.readReviewedDiff(input),
    listTaskCommits: (input) => ops.listTaskCommits(input),
    readTaskCommitDiff: (input) => ops.readTaskCommitDiff(input),
    readWorktreeFile: (input) => ops.readWorktreeFile(input),
    filesAtOnce: host.facts.kind === 'runner' ? HUB_FILES_AT_ONCE : WORKTREE_FILES_AT_ONCE
  };
}
