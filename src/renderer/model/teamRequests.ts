import type { RequestStatus } from '../../shared/collab/domain';
import { isImplementationRunMode, type TaskDetailSnapshot } from '../../shared/contracts';
import { isActiveRunStatus } from './agentSession';
import { pluralize } from './formatting';
import { implementationRetryCause } from './nextAction';
import { sendModes } from './postRunActions';
import { isClosedPhase } from './taskPhase';
import type { Tone } from './viewTypes';

/** Where a request stands: waiting at the hub, declined, on its way, or as the runner reports it. */
export type TeamRequestStatus = 'OPEN' | 'DECLINED' | 'ACCEPTING' | RequestStatus;

/** The parts of a request, as the hub shows it to this person, that decide its word and actions. */
export interface TeamRequestSource {
  status: TeamRequestStatus;
  /** Whether this person wrote it. */
  mine: boolean;
  authorRemoved: boolean;
  /** Whether its author's verdict is on its way. */
  judged: boolean;
}

const STATUS_WORDS: Record<TeamRequestStatus, string> = {
  OPEN: 'Waiting',
  DECLINED: 'Declined',
  ACCEPTING: 'Sending',
  QUEUED: 'Queued',
  SENT: 'Sent',
  READY_TO_CHECK: 'Ready to check',
  NOT_FINISHED: 'Not finished',
  FAILED: 'Not delivered',
  CONFIRMED: 'Confirmed',
  STILL_WRONG: 'Still wrong'
};

/**
 * A request's state as one word, in the tone of who owes the next step: the driver owes a
 * decision on a waiting request, the author a check on a ready one (DESIGN.md 6.6).
 */
export function requestStatus(request: Pick<TeamRequestSource, 'status' | 'mine'>, driving: boolean): { label: string; tone: Tone } {
  const label = STATUS_WORDS[request.status];
  switch (request.status) {
    case 'OPEN':
      return { label, tone: driving ? 'action' : 'neutral' };
    case 'ACCEPTING':
    case 'SENT':
      return { label, tone: 'info' };
    case 'READY_TO_CHECK':
      return { label, tone: request.mine ? 'action' : 'neutral' };
    case 'NOT_FINISHED':
    case 'FAILED':
      return { label, tone: 'error' };
    case 'CONFIRMED':
      return { label, tone: 'success' };
    default:
      return { label, tone: 'neutral' };
  }
}

/**
 * What this person may do with a request now: the driver decides on a waiting one whose
 * author is still in the team; the author judges theirs once the turn that carried it ended.
 */
export function requestAction(request: TeamRequestSource, driving: boolean): 'decide' | 'judge' | undefined {
  if (driving && request.status === 'OPEN' && !request.authorRemoved) return 'decide';
  if (request.mine && !request.judged && (request.status === 'READY_TO_CHECK' || request.status === 'NOT_FINISHED')) return 'judge';
  return undefined;
}

export type RequestDelivery =
  | { mode: 'QUEUE' | 'CONTINUE'; runId: string; label: string }
  | { reason: string };

/**
 * How a request the driver passes on reaches the agent: queued behind the active turn, or
 * as the next turn once it ended (continuing unfinished work, or following up). The same
 * rule as the task page's composer; adding to an active turn is left to the task page, which
 * knows whether the agent takes it.
 */
export function requestDelivery(detail: Pick<TaskDetailSnapshot, 'task' | 'runs'>): RequestDelivery {
  // A task whose work is over takes no message: the desktop asks to reopen it first.
  if (isClosedPhase(detail.task.workflowPhase)) return { reason: `The task is ${detail.task.workflowPhase.toLowerCase()}` };
  const turns = detail.runs.filter((run) => isImplementationRunMode(run.mode));
  const latest = [...turns].sort((left, right) => (left.startedAt ?? '￿').localeCompare(right.startedAt ?? '￿')).at(-1);
  const run = turns.find((candidate) => candidate.id === detail.task.currentRunId) ?? latest;
  if (!run) return { reason: 'The agent has not started' };
  const reviewActive = detail.runs.some((candidate) => candidate.mode === 'REVIEW' && isActiveRunStatus(candidate.status));
  const mode = sendModes({ run, reviewActive, retryCause: implementationRetryCause(detail.task, run), steeringSupported: false })
    .find((candidate): candidate is 'QUEUE' | 'CONTINUE' => candidate === 'QUEUE' || candidate === 'CONTINUE');
  if (mode === 'QUEUE') return { mode, runId: run.id, label: 'Queue for agent' };
  if (mode === 'CONTINUE') return { mode, runId: run.id, label: 'Send to agent' };
  return { reason: reviewActive ? 'Wait for the review to finish' : 'The agent cannot take a message now' };
}

/** What waits on a person in a task: requests waiting for them as driver, and their own to check. */
export interface RequestsWaiting {
  waiting: number;
  toCheck: number;
}

/**
 * The step this person owes in a task, as a state word: a check before a decision. Waiting
 * requests are counted, as the card, the Inbox and the Now panel's title say them alike.
 */
export function teamRequestNote(requests: RequestsWaiting): { label: string; tone: Tone } | undefined {
  if (requests.toCheck > 0) return { label: 'Ready to check', tone: 'action' };
  if (requests.waiting > 0) return { label: `${pluralize(requests.waiting, 'request')} waiting`, tone: 'action' };
  return undefined;
}

/** What waits on this person among the requests they read: decisions as the driver, checks as an author. */
export function requestsOwed(list: { requests: readonly TeamRequestSource[]; driving: boolean }): RequestsWaiting {
  const actions = list.requests.map((request) => requestAction(request, list.driving));
  return { waiting: actions.filter((action) => action === 'decide').length, toCheck: actions.filter((action) => action === 'judge').length };
}

/**
 * Whether a request the driver passed on is still on its way to the agent: the hub is sending it,
 * or the runner took it and the message it made is not on this page's record yet. How the next one
 * reaches the agent turns on that turn, so it waits until then.
 */
export function requestOnItsWay(
  requests: readonly (Pick<TeamRequestSource, 'status'> & { id: string })[],
  instructions: readonly { requestId?: string }[]
): boolean {
  const recorded = new Set(instructions.flatMap((instruction) => (instruction.requestId ? [instruction.requestId] : [])));
  return requests.some((request) => request.status === 'ACCEPTING'
    || ((request.status === 'QUEUED' || request.status === 'SENT') && !recorded.has(request.id)));
}

/**
 * The request the Now panel holds for this person, as their word says it: their own to check
 * first, then the oldest waiting on their decision, the one the driver passes on next.
 */
export function requestToTake<R extends TeamRequestSource & { createdAt: number }>(
  list: { requests: readonly R[]; driving: boolean }
): { request: R; action: 'decide' | 'judge' } | undefined {
  const oldest = [...list.requests].sort((left, right) => left.createdAt - right.createdAt);
  for (const action of ['judge', 'decide'] as const) {
    const request = oldest.find((candidate) => requestAction(candidate, list.driving) === action);
    if (request) return { request, action };
  }
  return undefined;
}

/**
 * A task's state for this person, on the team list and the task's head alike: the step they
 * owe outranks the phase (DESIGN.md 6.6).
 */
export function teamTaskStatus(phase: { label: string; tone: Tone }, requests: RequestsWaiting): { label: string; tone: Tone } {
  return teamRequestNote(requests) ?? phase;
}
