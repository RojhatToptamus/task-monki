import type {
  AgentSettingsObservationRecord,
  AgentSubagentObservationRecord,
  AgentUsageSnapshotRecord,
  BranchPublicationRecord,
  CiRollupRecord,
  DomainEvent,
  GitHubRepositoryRecord,
  GitSnapshotRecord,
  MergeSnapshotRecord,
  PullRequestSnapshotRecord,
  ReviewRollupRecord,
  RunRecord,
  Task,
  TaskDetailSnapshot,
  WorktreeRecord
} from '../../shared/contracts';
import type { TaskAttachmentRecord } from '../../shared/attachments';
import { leavablePullRequestHeads } from '../../shared/remoteWork';
import { partitionAgentRecords, type AgentConversationOwner, type AgentConversationRecords } from './agentRecords';
import { checksMayNotHaveStarted } from './prStatus';
import {
  selectActiveRun,
  selectCurrentWorktree,
  selectLatestBranchPublication,
  selectLatestDeliveryCheck,
  selectLatestCiRollup,
  selectLatestGitSnapshot,
  selectLatestMergeSnapshot,
  selectLatestPullRequest,
  selectLatestReviewRollup,
  selectTaskEvents,
  selectTaskRuns
} from './selectors';

/**
 * What a task's page reads from the task's detail, whichever location delivers it: this
 * Mac's store, or a runner's pages through the hub, which carry the same snapshot. The task's
 * own conversation, apart from the Preview and Ask conversations; its current run, checkout and
 * Git and pull request evidence, each the latest recorded.
 */
interface TaskDetailRecords {
  task: Task;
  /** The task's, the Preview agent's and Ask's runs and records, each apart. */
  conversations: Record<AgentConversationOwner, AgentConversationRecords>;
  /** The task's own runs, newest first, and the one its page follows. */
  runs: RunRecord[];
  run?: RunRecord;
  events: DomainEvent[];
  usage: AgentUsageSnapshotRecord[];
  settings: AgentSettingsObservationRecord[];
  subagents: AgentSubagentObservationRecord[];
  attachments: TaskAttachmentRecord[];
  gitSnapshots: GitSnapshotRecord[];
  worktree?: WorktreeRecord;
  gitSnapshot?: GitSnapshotRecord;
  /** The last check of where the task's branch goes and whether Task Monki pushes it there. */
  deliveryCheck?: GitHubRepositoryRecord;
  branchPublication?: BranchPublicationRecord;
  pullRequest?: PullRequestSnapshotRecord;
  /** Every head observed for the task's pull request, so Sync knows when the branch has no commits of its own. */
  pullRequestHeads: string[];
  ciRollup?: CiRollupRecord;
  /** The head reports no checks yet, though earlier heads had them: they may not have started. */
  checksMayNotHaveStarted: boolean;
  reviewRollup?: ReviewRollupRecord;
  mergeSnapshot?: MergeSnapshotRecord;
}

export function taskDetailRecords(detail: TaskDetailSnapshot): TaskDetailRecords {
  const { task } = detail;
  const conversations = partitionAgentRecords({
    runs: selectTaskRuns(detail, task.id),
    items: detail.agentItems,
    chats: detail.chats,
    messages: detail.chatMessages,
    interactions: detail.interactionRequests,
    sessions: detail.agentSessions,
    plans: detail.agentPlanRevisions
  });
  const pullRequest = selectLatestPullRequest(detail, task);
  return {
    task,
    conversations,
    runs: conversations.task.runs,
    run: selectActiveRun(task, conversations.task.runs),
    events: selectTaskEvents(detail, task.id),
    usage: detail.agentUsageSnapshots,
    settings: detail.agentSettingsObservations,
    subagents: detail.agentSubagentObservations,
    attachments: [...detail.attachments].sort((left, right) => left.ordinal - right.ordinal),
    gitSnapshots: detail.gitSnapshots,
    worktree: selectCurrentWorktree(detail, task),
    gitSnapshot: selectLatestGitSnapshot(detail, task),
    deliveryCheck: selectLatestDeliveryCheck(detail, task),
    branchPublication: selectLatestBranchPublication(detail, task),
    pullRequest,
    pullRequestHeads: leavablePullRequestHeads(task.remoteSource?.pullRequest?.headSha, detail.pullRequests, detail.branchPublications),
    ciRollup: selectLatestCiRollup(detail, task),
    checksMayNotHaveStarted: checksMayNotHaveStarted(pullRequest, detail.ciRollups),
    reviewRollup: selectLatestReviewRollup(detail, task),
    mergeSnapshot: selectLatestMergeSnapshot(detail, task)
  };
}
