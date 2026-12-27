import { command, object, query } from './spec';
import type { RemoteBranchUpdateInput, RemoteCreatePullRequestInput, RemoteDiscussionInput, RemoteMergeInput, RemoteReplyInput, TaskInput } from './remoteInputs';
import { pullRequestUpdateResult, replyResult, rerunResult } from './remoteInputs';
import type { CreateDeliveryCommitRequest, CreatePullRequestRequest, GitSnapshotRecord, PullRequestDescription, PullRequestSnapshotRecord, ReadPendingCommitRequest, ReadPullRequestDescriptionRequest, RefreshEvidenceRequest, RefreshGitHubRequest } from '../../contracts';
import type { PendingCommit } from '../../pendingCommit';
import type {
  MarkPullRequestReadyRequest,
  MergePullRequestRequest,
  MergePullRequestUpdateRequest,
  PullRequestCheckLog,
  PullRequestMergeOptions,
  PullRequestUpdate,
  ReadPullRequestCheckLogsRequest,
  ReadPullRequestMergeOptionsRequest,
  ReplyToPullRequestRequest,
  ReplyToPullRequestResult,
  RerunPullRequestChecksRequest,
  RerunPullRequestChecksResult,
  ResolvePullRequestDiscussionRequest
} from '../../pullRequestActions';

/**
 * Evidence, commits, the pull request and its checks. Through a hub each is its driver's and live:
 * it acts on the worktree and the pull request as they are now. A step that reaches GitHub
 * takes the hub's access for that step alone where the runner takes its access from the hub.
 * Observing the checkout again is This computer's: only an external checkout's page asks for it.
 */
export const DELIVERY_OPERATIONS = {
  refreshEvidence: command<RefreshEvidenceRequest, GitSnapshotRecord>({ parse: object('the request') }),
  /** What a commit would hold now. A runner commits without showing it: no hub relays it. */
  readPendingCommit: command<ReadPendingCommitRequest, PendingCommit | null>({ parse: object('the request') }),
  createDeliveryCommit: command<CreateDeliveryCommitRequest, GitSnapshotRecord, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** What the creation dialog begins with. A runner writes its own, with who stands behind it. */
  readPullRequestDescription: query<ReadPullRequestDescriptionRequest, PullRequestDescription>({ parse: object('the request') }),
  /** Through a hub, as the driver on GitHub, with who requested and authorized it from the hub's word. */
  createPullRequest: command<CreatePullRequestRequest, PullRequestSnapshotRecord, RemoteCreatePullRequestInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub, with the hub's read-only GitHub access where the runner takes its access from it. */
  refreshGitHub: command<RefreshGitHubRequest, PullRequestSnapshotRecord | undefined, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  markPullRequestReady: command<MarkPullRequestReadyRequest, PullRequestSnapshotRecord, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** A driver's read: only the merge dialog asks, and each read takes GitHub access from the hub. */
  readPullRequestMergeOptions: query<ReadPullRequestMergeOptionsRequest, PullRequestMergeOptions, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** Merges the head the driver saw, and only that head. */
  mergePullRequest: command<MergePullRequestRequest, PullRequestSnapshotRecord, RemoteMergeInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  replyToPullRequest: command<ReplyToPullRequestRequest, ReplyToPullRequestResult, RemoteReplyInput, ReplyToPullRequestResult>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: replyResult }
  }),
  resolvePullRequestDiscussion: command<ResolvePullRequestDiscussionRequest, void, RemoteDiscussionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  rerunPullRequestChecks: command<RerunPullRequestChecksRequest, RerunPullRequestChecksResult, TaskInput, RerunPullRequestChecksResult>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: rerunResult }
  }),
  mergePullRequestUpdate: command<MergePullRequestUpdateRequest, PullRequestUpdate, RemoteBranchUpdateInput, PullRequestUpdate>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: pullRequestUpdateResult }
  }),
  /** A driver's read: Fix checks reads the logs for the agent, and each read takes GitHub access from the hub. */
  readPullRequestCheckLogs: query<ReadPullRequestCheckLogsRequest, PullRequestCheckLog[], TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
} as const;
