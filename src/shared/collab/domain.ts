import type { AppUpdateEvent, WorkflowPhase } from '../contracts';

/**
 * What a shared task is, as the hub and its clients name it: phases, request states, a model
 * choice, what the directory shows. The hub link's frames carry these (`src/shared/host/hubLink.ts`).
 */
export const WORKFLOW_PHASES = [
  'BACKLOG', 'READY', 'IN_PROGRESS', 'REVIEW', 'IN_REVIEW', 'DONE', 'BLOCKED', 'CANCELED', 'ARCHIVED'
] as const satisfies readonly WorkflowPhase[];

/** Task updates relayed to remote clients. Other application events stay on the host. */
export const SHARED_TASK_EVENT_TYPES = [
  'task.updated',
  'task.deleted',
  'run.started',
  'run.output',
  'run.activity',
  'run.state.updated',
  'run.diagnostic',
  'run.terminal',
  'interaction.updated',
  'worktree.updated',
  'git.updated',
  'github.updated',
  'finding.updated',
  'preview.updated',
  'preview.log.updated',
  'preview.recipe-generation.updated',
  /** A runner's Design changed: its page reads it again. */
  'design.updated'
] as const satisfies readonly AppUpdateEvent['type'][];

/** Events only a shared task raises: a request's status moved on the host. */
export const TASK_EVENT_TYPES = [...SHARED_TASK_EVENT_TYPES, 'request.updated'] as const;

export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

/**
 * How the driver passes a request to the agent: into the next turn after the running one,
 * into the running turn, or as a new turn when none is running.
 */
export const REQUEST_MODES = ['QUEUE', 'STEER', 'CONTINUE'] as const;

export type RequestMode = (typeof REQUEST_MODES)[number];

/**
 * A request's status once the driver accepted it, which the host owns: waiting in the queue,
 * with the agent, ready to check after the turn that carried it completed, not finished when
 * that turn ended otherwise, failed to reach the agent, or the author's verdict. OPEN: the
 * message made from it was withdrawn before it reached the agent, so the host lets it go and it
 * waits for the driver's decision again.
 */
export const REQUEST_STATUSES = ['OPEN', 'QUEUED', 'SENT', 'READY_TO_CHECK', 'NOT_FINISHED', 'FAILED', 'CONFIRMED', 'STILL_WRONG'] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_VERDICTS = ['CONFIRMED', 'STILL_WRONG'] as const;

export type RequestVerdict = (typeof REQUEST_VERDICTS)[number];

/** The phases a driver moves a shared task to, as the desktop does: to review, done, or the archive. */
export const TASK_TRANSITION_PHASES = ['REVIEW', 'DONE', 'ARCHIVED'] as const;

export type TaskTransitionPhase = (typeof TASK_TRANSITION_PHASES)[number];

/**
 * What a shared task's preview is doing, as the hub's directory shows it: none can start here
 * (no worktree, or no preview.yaml in it), none runs, one is starting, one serves, or the last
 * one ended before it served.
 */
export const TASK_PREVIEW_STATES = ['UNAVAILABLE', 'STOPPED', 'STARTING', 'SERVING', 'FAILED'] as const;
export type TaskPreviewState = (typeof TASK_PREVIEW_STATES)[number];

/**
 * Who approves each run of a task's preview on a host: nobody, since no preview starts
 * there through the hub; the host's operator, in advance, for every run a driver starts; or
 * the task's driver, run by run, as This computer's owner does.
 */
export const PREVIEW_APPROVALS = ['NONE', 'OPERATOR', 'DRIVER'] as const;
export type PreviewApproval = (typeof PREVIEW_APPROVALS)[number];

/**
 * What a shared task waits on, as its state word for the whole team: the agent asks the
 * driver to approve something, or for an answer.
 */
/** What a shared task is: a task, or a Design, which a runner shares as a task of its own kind. */
export const TASK_KINDS = ['TASK', 'DESIGN'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_ATTENTION = ['NEEDS_APPROVAL', 'NEEDS_INPUT'] as const;
export type TaskAttention = (typeof TASK_ATTENTION)[number];

/**
 * The model and reasoning effort the driver chose for a task's first turn, as the desktop's picker
 * sets them: the model as the runtime's catalog names it, and an effort it offers. The runner takes
 * only a choice its operator allows; later turns keep the first turn's.
 *
 * `runtimeId`: the runtime the model is of, where it is not the task's; absent, the task's
 * own, which before its first turn is the runner's task runtime. Another runtime runs only on the
 * driver's own connected source of it, and the task takes it with that first turn and keeps it.
 */
export interface TaskModelChoice {
  model: string;
  reasoningEffort?: string;
  runtimeId?: string;
}
