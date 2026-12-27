import type { AgentRuntimeState, AppUpdateEvent, TaskDetailSnapshot, WorkflowPhase } from './contracts';
import type { DeliveryRequesters } from './deliveryAttribution';
import type { DeliveryAuthorship } from './taskCommits';

/** Where a page of task detail sits in the whole task, and what it left out. */
export interface TaskDetailPaging {
  /** Runs in the whole task, and how many this page holds. */
  totalRuns: number;
  includedRuns: number;
  /** Pass as `beforeRunId` for the previous page; null when the page reaches the first run. */
  olderBeforeRunId: string | null;
  /** Agent items of the oldest included run left out to stay under the size budget. */
  omittedAgentItems: number;
  /** Task-level events left out. */
  omittedTaskEvents: number;
  bytes: number;
}

/** A bounded window of a task's detail: whole runs with what was recorded for them. */
export interface TaskDetailPage {
  kind: 'FULL';
  detail: TaskDetailSnapshot;
  paging: TaskDetailPaging;
  /** The person's own host's, on the latest page: what its running turns wrote so far that no item stores yet, as `run.output` events. */
  liveOutput?: AppUpdateEvent[];
  /**
   * A runner's, for the driver, on the latest page while the task can still take one, before a
   * session of its own work: the runtimes it may run on, the default first. Their models are the reader's sources'
   * catalogs. A client sends a chosen one's id as `choice.runtimeId` where it is not the task's own.
   */
  agents?: AgentRuntimeState[];
  /**
   * A runner's: its Git identity and the task branch's commits not by it, on the latest page,
   * shown where the delivery is decided. Absent where the host commits as no identity of its own.
   */
  authorship?: DeliveryAuthorship;
  /** A runner's, for the driver only: who asked for the work the delivery holds. */
  requesters?: DeliveryRequesters;
  /**
   * A runner's, on the latest page: whether the reader shares their conversation on the task, their
   * own setting, as their drafts are theirs.
   */
  sharing?: boolean;
  /** A runner's: the page's turns the reader reads as one row each, another person's unshared ones. */
  summaryRunIds?: string[];
}

/**
 * What a teammate without repository read sees of a task: nothing derived from the agent. The hub
 * adds the driver and the host's state, which it holds itself.
 */
export interface SafeTaskView {
  kind: 'SAFE';
  taskId: string;
  title: string;
  workflowPhase: WorkflowPhase;
}

/** A task as `getTaskDetail` answers it: a page of its detail, or, through a hub without repository read, the safe view. */
export type TaskDetailRead = TaskDetailPage | SafeTaskView;
