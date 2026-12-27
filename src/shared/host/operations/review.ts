import { command, object, query } from './spec';
import type { RemoteCommitDiffInput, RemoteCommitsInput, RemoteFindingInput, RemoteRequestItemInput, RemoteReviewReadInput, TaskInput } from './remoteInputs';
import type { DecideReviewFindingRequest, DecideReviewRequestItemRequest, ReviewFindingDecision, ReviewRequestItemDecision } from '../../agentReviewFindings';
import type { RunRecord, StartReviewRequest } from '../../contracts';
import type { RevertChangeRequest, RevertedChange, UndoRevertRequest } from '../../revert';
import type { ReadTaskCommitDiffRequest, ReadTaskCommitsRequest, TaskCommitDiffResult, TaskCommitsResult } from '../../taskCommits';

/** The agent review and the task's commits. */
export const REVIEW_OPERATIONS = {
  /** Through a hub, read-only on the runner's task runtime and its operator's default model. */
  startReview: command<StartReviewRequest, RunRecord, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  decideReviewFinding: command<DecideReviewFindingRequest, ReviewFindingDecision, RemoteFindingInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  decideReviewRequestItem: command<DecideReviewRequestItemRequest, ReviewRequestItemDecision, RemoteRequestItemInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Puts a file or one change of it back, and undoes that. This computer's alone: it writes into the task's worktree. */
  revertChange: command<RevertChangeRequest, RevertedChange>({ parse: object('the request') }),
  undoRevert: command<UndoRevertRequest, void>({ parse: object('the request') }),
  /** Through a hub within a page's budget; a larger diff reads as too large. */
  readReviewChanges: query<import('../../reviewRounds').ReadReviewChangesRequest, import('../../reviewRounds').ReviewChangesResult, RemoteReviewReadInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  readReviewedDiff: query<import('../../reviewRounds').ReadReviewChangesRequest, import('../../reviewRounds').ReviewChangesResult, RemoteReviewReadInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** Through a hub within a page's budget, as the review reads. */
  listTaskCommits: query<ReadTaskCommitsRequest, TaskCommitsResult, RemoteCommitsInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  readTaskCommitDiff: query<ReadTaskCommitDiffRequest, TaskCommitDiffResult, RemoteCommitDiffInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
} as const;
