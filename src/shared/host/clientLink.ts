import { lease, liveTurnOutput, parseCommandOutcome, parsePersonEvent, parseSharedTaskEvent, type CommandOutcome, type LiveTurnOutput, type PersonEvent, type SharedTaskEvent, type TaskLease } from './hubLink';
import { exactKeys, fail, oneOf, opaqueId, record, uuid } from './validation';

/** Calls to runners one person may have under way at the hub at once, unless it is configured otherwise; more are refused as busy. */
export const CALLS_PER_PERSON = 8;
/**
 * The checkout files Review reads at once through a hub: half of what one person may have under way,
 * so their other calls go on. A runner reads as many at once, so their ignore checks share Git.
 */
export const HUB_FILES_AT_ONCE = CALLS_PER_PERSON / 2;

/** Why the hub declined a watch or a take of the wheel. */
export const WATCH_REFUSALS = ['NOT_FOUND', 'NOT_AUTHORIZED', 'CONFLICT', 'INVALID'] as const;
export type WatchRefusal = (typeof WATCH_REFUSALS)[number];

export type HubToClientFrame =
  | { type: 'event'; event: SharedTaskEvent }
  /** What a turn of a watched task says as it streams, to whom its words go: never kept, so after a reconnect nothing comes again. */
  | ({ type: 'liveOutput' } & LiveTurnOutput)
  /** A command the person sent, answered: by its runner, or by the hub for it (expired, refused at delivery). */
  | { type: 'outcome'; outcome: CommandOutcome }
  | ({ type: 'lease'; requestId?: string } & TaskLease)
  /** Events were missed or could not be relayed: read the task again. */
  | { type: 'resync'; taskId: string }
  /** The task directory changed (a task, its phase or driver, or a runner's state): read it again. */
  | { type: 'directory' }
  /** A request on this task was written, decided or moved on: read the task's requests again. */
  | { type: 'requests'; taskId: string }
  /** The person's own saved views or appearance changed, on any client of theirs: read them again. */
  | { type: 'preferences' }
  /**
   * An event of the person's own Discourse on the runner `hostId`, sent to them alone as it
   * comes: never kept, so after a reconnect the page reads the conversation again.
   */
  | { type: 'personEvent'; hostId: string; event: PersonEvent }
  | { type: 'refused'; requestId: string; reason: WatchRefusal };

export function parseHubToClientFrame(value: unknown): HubToClientFrame {
  const frame = record(value, 'a hub frame');
  switch (frame.type) {
    case 'event':
      exactKeys(frame, ['type', 'event'], [], 'event');
      parseSharedTaskEvent(frame.event);
      break;
    case 'liveOutput':
      exactKeys(frame, ['type', 'taskId', 'runId', 'itemId', 'text'], [], 'liveOutput');
      liveTurnOutput(frame);
      break;
    case 'outcome':
      exactKeys(frame, ['type', 'outcome'], [], 'outcome');
      parseCommandOutcome(frame.outcome);
      break;
    case 'lease':
      exactKeys(frame, ['type', 'taskId', 'leaseVersion', 'holderPersonId'], ['requestId'], 'lease');
      if (frame.requestId !== undefined) uuid(frame, 'requestId');
      lease(frame);
      break;
    case 'resync':
    case 'requests':
      exactKeys(frame, ['type', 'taskId'], [], frame.type);
      uuid(frame, 'taskId');
      break;
    case 'directory':
    case 'preferences':
      exactKeys(frame, ['type'], [], frame.type);
      break;
    case 'personEvent':
      exactKeys(frame, ['type', 'hostId', 'event'], [], 'personEvent');
      opaqueId(frame, 'hostId');
      parsePersonEvent(frame.event);
      break;
    case 'refused':
      exactKeys(frame, ['type', 'requestId', 'reason'], [], 'refused');
      uuid(frame, 'requestId');
      oneOf(frame.reason, WATCH_REFUSALS, 'reason');
      break;
    default:
      fail('type is not a hub frame');
  }
  return frame as unknown as HubToClientFrame;
}

/**
 * A call through the hub: `POST /v1/hosts/:hostId/ops/:op` with this body. `commandId`: a command's,
 * stable across retries. `bytes`: what an operation that carries bytes takes beside its input, posted
 * after the envelope (`encodeCallBody`); never part of the input.
 */
export interface HubCallBody {
  input: unknown;
  commandId?: string;
  bytes?: Uint8Array;
}

/**
 * What the hub answers a call (200, or 202 for `held`): a read's value, a command's outcome, or a
 * command it keeps for its runner, whose outcome comes over the socket. A refusal is an error
 * status with `{ error: HostErrorShape }`.
 */
export type HubCallAnswer = { value: unknown } | { outcome: CommandOutcome } | { held: string };
