import { REQUEST_STATUSES, TASK_EVENT_TYPES, type RequestStatus, type TaskEventType } from '../collab/domain';
import type { AgentRuntimeDescriptor } from '../agent';
import { RUN_OUTPUT_EVENT_MAX_BYTES } from '../contracts';
import { GIT_HOST_CONDITIONS, type GitHostCondition } from '../gitHost';
import { type RunnerSealKey } from '../seal';
import type { HostErrorCode } from './errors';
import { COMMAND_RESULT_MAX_BYTES } from './operations/remoteInputs';
import { counter, exactKeys, fail, LINK_LIMITS, oneOf, opaqueId, record, text, timestamp, uuid } from './validation';

/** The lease as the hub holds it: who drives the task now, and its version. */
export interface TaskLease {
  taskId: string;
  leaseVersion: number;
  holderPersonId: string | null;
}

/**
 * The agent's words a turn of a shared task streamed, from a `run.output` event's `MESSAGE` payload:
 * live only, passed on as they come and kept by no one, since the turn's stored item is their record.
 * Other output stays on the runner.
 */
export interface LiveTurnOutput {
  taskId: string;
  runId: string;
  /** The provider item the words belong to, as the run's stored item will name it. */
  itemId: string;
  text: string;
}

/**
 * That a shared task changed, never how: clients read what their rights allow. The runner assigns
 * `sequence` per task, from 1, in the transaction that wrote the record the event describes.
 */
export interface SharedTaskEvent {
  taskId: string;
  sequence: number;
  leaseVersion: number;
  type: TaskEventType;
  iterationId?: string;
  runId?: string;
  worktreeId?: string;
  /** `request.updated` only: which request, and its status now. */
  requestId?: string;
  requestStatus?: RequestStatus;
  /** An event of one person's own side thread: the hub passes it to that person's clients alone. */
  personId?: string;
  at: string;
}

/**
 * An event for one person alone, sent to them through the hub: one of their own connections on the
 * runner changed. An invalidation with the connection's id alone, after which the person's page reads
 * their connections again. The hub passes it to that person while they are a member of the runner's
 * team, whatever they read; it is never kept or replayed.
 */
export interface PersonEvent {
  type: 'connection.updated';
  connectionId: string;
  at: string;
}

/** Whether a runner keeps people's own API keys: only with an agent user, and only with a keystore password. */
export const PERSONAL_KEY_AVAILABILITY = ['AVAILABLE', 'NO_KEY_STORE', 'NO_AGENT_USER'] as const;
export type PersonalKeyAvailability = (typeof PERSONAL_KEY_AVAILABILITY)[number];

/**
 * An agent as its adapter declares it: its runtime, its name, whom it bills, and its ways. A
 * runner's `facts` name those whose connections it keeps, with the ways a person may use there.
 */
export type DeclaredAgent = Pick<AgentRuntimeDescriptor, 'id' | 'displayName' | 'billing' | 'ways'>;

/**
 * What a runner's `facts` say of people's connections there: whether it keeps their keys,
 * and, where it does, the X25519 key a client seals a key to, signed by the runner's host key; and
 * the agents whose connections it keeps, each card's one carrier.
 */
export interface RunnerConnectionFacts {
  personalKeys: PersonalKeyAvailability;
  /**
   * Present exactly where the runner takes people's own accounts (`personalKeys` is not
   * `NO_AGENT_USER`). A key also needs `AVAILABLE`; a plan's pasted code does not.
   */
  sealKey?: RunnerSealKey;
  agents: DeclaredAgent[];
  /**
   * The admin switch "Members may use their own AI accounts": `false` where every person's
   * turn runs on the team's source; absent or `true` where a person's own source comes first.
   */
  membersOwnAccounts?: boolean;
}

/** Whether a runner takes people's own plans and keys, as its facts say. */
export function takesOwnAccounts<T extends Pick<RunnerConnectionFacts, 'personalKeys'>>(facts: T | undefined): facts is T {
  return facts !== undefined && facts.personalKeys !== 'NO_AGENT_USER';
}

/**
 * Why a runner, or the hub for it, did not apply a command. Of a command that expired, the hub says
 * whether it had reached its runner (`UNANSWERED`, which may have been done) or never had (`EXPIRED`).
 */
export type CommandRejection = Extract<HostErrorCode,
  | 'INVALID' | 'NOT_AUTHORIZED' | 'STALE_LEASE' | 'NOT_FOUND' | 'CONFLICT' | 'EXPIRED' | 'UNANSWERED' | 'MODEL_NOT_ALLOWED'
  | 'GIT_HOST_LINK_REQUIRED' | 'GIT_HOST_ACCESS_DENIED' | 'GIT_HOST_UNAVAILABLE' | 'BUSY' | 'LIMIT_REACHED'>;
export const COMMAND_REJECTIONS = [
  'INVALID', 'NOT_AUTHORIZED', 'STALE_LEASE', 'NOT_FOUND', 'CONFLICT', 'EXPIRED', 'UNANSWERED', 'MODEL_NOT_ALLOWED',
  'GIT_HOST_LINK_REQUIRED', 'GIT_HOST_ACCESS_DENIED', 'GIT_HOST_UNAVAILABLE', 'BUSY', 'LIMIT_REACHED'
] as const satisfies readonly CommandRejection[];

/** What the runner did with a command. A retried command id receives the stored outcome. */
export type CommandOutcome =
  | {
      commandId: string;
      taskId: string;
      status: 'APPLIED';
      /** The events the command produced, when it produced any. */
      sequences?: { first: number; last: number };
      /** What the command answers its sender, for an operation whose remote spec has a `result`. */
      result?: unknown;
    }
  | { commandId: string; taskId: string; status: 'REJECTED'; reason: CommandRejection; gitHost?: GitHostRefusalDetail };

/**
 * Why a command's GitHub step failed, as its outcome says: the condition, and the status of
 * the GitHub call that was refused where GitHub refused one. Without `status` it is the hub's own
 * refusal of the grant, which the runner passes back. The runner never decides a condition: it is
 * the hub's, or the adapter's reading of GitHub's answer, and the hub acts on it.
 */
export interface GitHostRefusalDetail {
  condition: GitHostCondition;
  status?: number;
}

export function parseSharedTaskEvent(value: unknown): SharedTaskEvent {
  const event = record(value, 'an event');
  const request = event.type === 'request.updated';
  exactKeys(
    event,
    ['taskId', 'sequence', 'leaseVersion', 'type', 'at', ...(request ? ['requestId', 'requestStatus'] : [])],
    ['iterationId', 'runId', 'worktreeId', 'personId'],
    'an event'
  );
  if (event.personId !== undefined) opaqueId(event, 'personId');
  uuid(event, 'taskId');
  counter(event, 'sequence', 1);
  counter(event, 'leaseVersion', 0);
  oneOf(event.type, TASK_EVENT_TYPES, 'type');
  for (const key of ['iterationId', 'runId', 'worktreeId']) {
    if (event[key] !== undefined) uuid(event, key);
  }
  if (request) {
    uuid(event, 'requestId');
    oneOf(event.requestStatus, REQUEST_STATUSES, 'requestStatus');
  }
  timestamp(event, 'at');
  return event as unknown as SharedTaskEvent;
}

/** Checks an event for one person: of their own connection, its id and time. */
export function parsePersonEvent(value: unknown): PersonEvent {
  const event = record(value, 'a person\'s event');
  oneOf(event.type, ['connection.updated'] as const, 'type');
  exactKeys(event, ['type', 'connectionId', 'at'], [], 'a person\'s event');
  uuid(event, 'connectionId');
  timestamp(event, 'at');
  return event as unknown as PersonEvent;
}

export function parseCommandOutcome(value: unknown): CommandOutcome {
  const outcome = record(value, 'a command outcome');
  if (outcome.status === 'APPLIED') {
    exactKeys(outcome, ['commandId', 'taskId', 'status'], ['sequences', 'result'], 'an applied outcome');
    // Its shape is the operation's to check (`RemoteSpec.result`); here only its size.
    if (outcome.result !== undefined && new TextEncoder().encode(JSON.stringify(outcome.result)).byteLength > COMMAND_RESULT_MAX_BYTES) {
      fail('result is too large');
    }
    if (outcome.sequences !== undefined) {
      const sequences = record(outcome.sequences, 'sequences');
      exactKeys(sequences, ['first', 'last'], [], 'sequences');
      counter(sequences, 'first', 1);
      counter(sequences, 'last', 1);
      if ((sequences.last as number) < (sequences.first as number)) fail('sequences end before they start');
    }
  } else if (outcome.status === 'REJECTED') {
    exactKeys(outcome, ['commandId', 'taskId', 'status', 'reason'], ['gitHost'], 'a rejected outcome');
    oneOf(outcome.reason, COMMAND_REJECTIONS, 'reason');
    if (outcome.gitHost !== undefined) gitHostRefusalDetail(outcome.gitHost);
  } else {
    fail('status must be APPLIED or REJECTED');
  }
  uuid(outcome, 'commandId');
  uuid(outcome, 'taskId');
  return outcome as unknown as CommandOutcome;
}

/** A GitHub step's refusal as an outcome or a read's answer carries it: its condition, and GitHub's status where GitHub refused. */
function gitHostRefusalDetail(value: unknown): void {
  const gitHost = record(value, 'gitHost');
  exactKeys(gitHost, ['condition'], ['status'], 'gitHost');
  oneOf(gitHost.condition, GIT_HOST_CONDITIONS, 'gitHost.condition');
  if (gitHost.status !== undefined && (!Number.isInteger(gitHost.status) || (gitHost.status as number) < 400 || (gitHost.status as number) > 599)) {
    fail('gitHost.status must be an HTTP error status');
  }
}

/** Checks live output's task, run and item, and its words: at most one `run.output` event's. */
export function liveTurnOutput(frame: Record<string, unknown>): void {
  uuid(frame, 'taskId');
  uuid(frame, 'runId');
  text(frame.itemId, 'itemId', LINK_LIMITS.providerItemIdCharacters);
  if (typeof frame.text !== 'string' || !frame.text || new TextEncoder().encode(frame.text).byteLength > RUN_OUTPUT_EVENT_MAX_BYTES) {
    fail('text must be one run.output event\'s words');
  }
}

export function lease(frame: Record<string, unknown>): void {
  uuid(frame, 'taskId');
  counter(frame, 'leaseVersion', 0);
  opaqueId(frame, 'holderPersonId', true);
}
