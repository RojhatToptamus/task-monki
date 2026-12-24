import type { AttachmentContent, StageTaskAttachmentBatchRequest } from '../../shared/attachments';
import type { AppUpdateEvent, RunOutputPayload } from '../../shared/contracts';
import type { ConnectionUpdatedPayload } from '../../shared/connections';
import {
  COMMAND_REJECTIONS, isDiscoursePersonEvent, type CommandOutcome, type CommandRejection, type ConnectionPersonEvent, type DiscoursePersonEvent, type PersonEvent
} from '../../shared/host/hubLink';
import {
  HOST_OPERATIONS,
  hostCallAccess,
  isHostCall,
  isLiveCommand,
  isRemoteOperation,
  OPERATION_NAMES,
  scopeOfInput,
  taskIdOf,
  SHELL_OPERATIONS,
  type OperationSpec,
  type RemoteInputOf,
  type RemoteOperationName,
  type RemoteResultOf
} from '../../shared/host/operations';
import { sha256Hex } from '../../shared/host/callParts';
import { attachmentPage, type RemoteAttachmentBatchInput } from '../../shared/host/operations/remoteInputs';
import { canonicalJson } from '../../shared/host/validation';
import { serves, type CallOptions, type ClientOperations, type HostClient, type HostFacts, type NativeActions } from './hostClient';
import { HostRequestError, readTaskAgain, RECONNECTED } from './hostTransports';
import type { HubClient, HubEvents, HubSignal, KeptCommand } from './hubClient';

/**
 * A runner's operations as the page sends them through its hub, each with its remote input,
 * resolved once the runner applied it or the hub keeps it for the runner, with what the command
 * answers its sender. `commandId`: the person's own id for what they send, such as a composer
 * message's, which a resend keeps; without one, a call sent again soon after no answer reuses its
 * command id.
 */
export type RemoteCommands = { [K in RemoteOperationName]: (input: RemoteInputOf<K>, as?: RemoteCallOptions) => Promise<RemoteResultOf<K>> };

/** A call's own command id, and the bytes an operation that carries them takes beside its input. */
export interface RemoteCallOptions extends CallOptions {
  commandId?: string;
  bytes?: Uint8Array;
}

/** How long an unanswered call, sent again unchanged, is the same command; later it is a new one. */
const RESEND_WINDOW_MS = 2 * 60_000;

const RUNNER_WENT_AWAY = 'The runner went away before it said whether this was done. Refresh to see once it is back.';

/** What became of the commands this client sends a runner, for the page that shows what waits. */
export type HubCommandEvent =
  /** A command went out for the task: what failed before it is not the news now. */
  | { kind: 'sent'; taskId: string; op: RemoteOperationName }
  /** The hub keeps it for the offline runner; its outcome comes later. */
  | { kind: 'held'; command: KeptCommand }
  /** One answered after its call: kept, or not answered in time. */
  | { kind: 'outcome'; outcome: CommandOutcome };

/** A runner reached through its hub: the same reads as This computer's, and its commands. */
export interface HubHostClient extends HostClient {
  readonly remote: RemoteCommands;
  onCommand(listener: (event: HubCommandEvent) => void): () => void;
  /**
   * Follows commands the hub keeps for the person that this client did not send, as a page loaded
   * again reads them (`kept`): their outcome comes as this client's own do.
   */
  follow(commands: readonly KeptCommand[]): void;
}

/** One runner's link through the hub, shared by its clients while the hub session lasts. */
export interface HubHostLink {
  /** The runner's client with the facts the hub's directory holds now. */
  client(facts: HostFacts): HubHostClient;
  dispose(): void;
}

/**
 * A call that got no answer: the hub could not be reached, or the runner did not answer in time.
 * It may have reached the runner; sent again under its command id, it is the same command.
 */
export function unanswered(caught: unknown): boolean {
  return caught instanceof HostRequestError && (caught.status === 0 || caught.code === 'TIMEOUT');
}

/**
 * A runner's operations through the hub: `POST /v1/hosts/:hostId/ops/:op`, and its
 * events from the hub session's socket. A command goes under a command id that stays the same
 * while the same call is unanswered, so sending it again after a lost answer or a timeout is the
 * same command, which the runner applies once; once answered, the next is a new one. A command the
 * hub keeps for an offline runner, or one the runner did not answer in time, is followed to its
 * outcome over the socket, and asked for again after a reconnect, when its outcome may have gone
 * to a connection that was lost. A live command the hub holds fails its call as unanswered.
 */
export function createHubHostLink(input: {
  hub: Pick<HubClient, 'call'>;
  hostId: string;
  native: NativeActions;
  signals(listener: (signal: HubSignal) => void): () => void;
  events(): HubEvents | undefined;
  /** The last event of the task the directory lists, from which its events are followed. */
  sequence(taskId: string): number;
  /** The hub answered 401: the person's session ended there. */
  onUnauthorized(): void;
}): HubHostLink {
  const { hub, hostId } = input;
  // The command id each unanswered call went out under, and when, by operation and input.
  const pending = new Map<string, { commandId: string; at: number }>();
  // Commands whose outcome comes over the socket, by command id.
  const followed = new Map<string, KeptCommand>();
  const eventListeners = new Set<(event: AppUpdateEvent) => void>();
  const commandListeners = new Set<(event: HubCommandEvent) => void>();
  const emit = (event: HubCommandEvent) => {
    for (const listener of commandListeners) listener(event);
  };
  const settle = (outcome: CommandOutcome) => {
    followed.delete(outcome.commandId);
    for (const [key, sent] of pending) if (sent.commandId === outcome.commandId) pending.delete(key);
    emit({ kind: 'outcome', outcome });
  };
  const post = async (op: RemoteOperationName, body: { input: unknown; commandId?: string; bytes?: Uint8Array }, signal?: AbortSignal) => {
    try {
      return await hub.call(hostId, op, body, signal);
    } catch (caught) {
      if (caught instanceof HostRequestError && caught.status === 401) input.onUnauthorized();
      throw caught;
    }
  };
  /** Asks for a followed command's outcome again: the hub answers the same command id with it, or keeps it still. */
  const ask = (command: KeptCommand) => {
    void post(command.op, { input: command.input, commandId: command.id }).then(
      (answer) => {
        if ('outcome' in answer && followed.has(command.id)) settle(answer.outcome);
      },
      (caught: unknown) => {
        // A refusal now is its answer; without one, it is asked again after the next reconnect.
        if (!followed.has(command.id) || unanswered(caught) || !(caught instanceof HostRequestError)) return;
        if ((COMMAND_REJECTIONS as readonly string[]).includes(caught.code)) {
          settle({ commandId: command.id, taskId: command.taskId, status: 'REJECTED', reason: caught.code as CommandRejection });
        }
      }
    );
  };
  const stop = input.signals((signal) => {
    if (signal.kind === 'outcome') {
      // Answered, followed or not: the same call sent again is a new command.
      settle(signal.outcome);
      return;
    }
    if (signal.kind === 'connected') {
      for (const listener of eventListeners) listener(RECONNECTED);
      for (const command of followed.values()) ask(command);
      return;
    }
    if (signal.kind === 'personEvent') {
      // The person's own conversation on this runner moved: its page applies a delta, and reads it again
      // otherwise. One of their own connections there changed: their connections are read again.
      if (signal.hostId !== hostId) return;
      const event = personAppEvent(signal.event);
      for (const listener of eventListeners) listener(event);
      return;
    }
    if (signal.kind === 'liveOutput') {
      // A turn's words as they stream, as This computer's own turns' arrive.
      const { taskId, runId, itemId, text } = signal;
      const payload: RunOutputPayload = { kind: 'MESSAGE', itemId, text };
      const event: AppUpdateEvent = { type: 'run.output', scope: { kind: 'TASK', taskId }, taskId, runId, payload, at: new Date().toISOString() };
      for (const listener of eventListeners) listener(event);
      return;
    }
    if (signal.kind !== 'task') return;
    // A runner's Design changed: its page reads it again, as This computer's own Design's does.
    const event: AppUpdateEvent = signal.eventType
      ? {
        type: signal.eventType as AppUpdateEvent['type'],
        scope: signal.eventType === 'design.updated' ? { kind: 'DESIGN', designId: signal.taskId } : { kind: 'TASK', taskId: signal.taskId },
        taskId: signal.taskId, payload: null, at: new Date().toISOString()
      }
      : readTaskAgain(signal.taskId);
    for (const listener of eventListeners) listener(event);
  });

  const keyOf = (op: RemoteOperationName, value: unknown) => `${op}\n${canonicalJson(value)}`;
  const call = async (op: string, value: unknown, as?: RemoteCallOptions): Promise<unknown> => {
    if (!isRemoteOperation(op) || !serves({ kind: 'runner' }, op)) {
      throw new HostRequestError(`A runner does not serve ${op} through the hub.`, 'NOT_FOUND');
    }
    const spec = HOST_OPERATIONS[op] as unknown as OperationSpec<unknown, unknown, unknown, unknown>;
    // A read, or a call on the runner rather than on a task: answered by its call, never kept or sent again.
    if (spec.kind === 'query' || isHostCall(spec)) {
      // Only a read stops when its caller stops waiting; a command is followed to its outcome.
      const answer = await post(op, { input: value }, spec.kind === 'query' ? as?.signal : undefined);
      const read = 'value' in answer ? answer.value : undefined;
      // What crosses is checked here again, as the hub checked it (a Design's view by its bound); a
      // read that declares no check is the runner's projection, as is a person's own Discourse; a
      // call before any task that declares none answers nothing.
      const result = spec.remote!.result;
      if (!result) return hostCallAccess(spec) === 'create' ? undefined : read;
      try {
        return result(read);
      } catch {
        throw new HostRequestError('The runner answered with what Task Monki does not show.', 'FAILED', false, undefined, op);
      }
    }
    const taskId = taskIdOf(scopeOfInput(value)) ?? '';
    const key = keyOf(op, value);
    const sent = pending.get(key);
    const commandId = as?.commandId
      ?? (sent && (followed.has(sent.commandId) || Date.now() - sent.at < RESEND_WINDOW_MS) ? sent.commandId : crypto.randomUUID());
    pending.set(key, { commandId, at: Date.now() });
    const command: KeptCommand = { id: commandId, taskId, op, input: value };
    emit({ kind: 'sent', taskId, op });
    let answer;
    try {
      answer = await post(op, { input: value, commandId, ...(as?.bytes ? { bytes: as.bytes } : {}) });
    } catch (caught) {
      if (!unanswered(caught)) pending.delete(key);
      // Not answered, it may still be applied: its outcome comes over the socket, or is asked for after a reconnect.
      else followed.set(commandId, command);
      throw caught;
    }
    if ('held' in answer) {
      followed.set(commandId, command);
      emit({ kind: 'held', command });
      // No live command waits for an offline runner: held, it reached one that went away before it
      // answered, so whether it was done is not known yet. Sent again, it is the same command.
      if (isLiveCommand(op, value)) throw new HostRequestError(RUNNER_WENT_AWAY, 'TIMEOUT', true, 202);
      return undefined;
    }
    pending.delete(key);
    followed.delete(commandId);
    if (!('outcome' in answer)) return undefined;
    const { outcome } = answer;
    if (outcome.status === 'REJECTED') {
      throw new HostRequestError('The runner did not apply that.', outcome.reason, false, undefined, op, outcome.gitHost?.condition);
    }
    // What the command answers, checked as the hub kept it; one that answers nothing resolves with nothing.
    const result = spec.remote!.result;
    if (!result) return undefined;
    try {
      return result(outcome.result);
    } catch {
      throw new HostRequestError('The runner applied that, and did not say what it did.', 'FAILED', false, undefined, op);
    }
  };
  const ops = Object.fromEntries(
    OPERATION_NAMES.filter((op) => !Object.hasOwn(SHELL_OPERATIONS, op)).map((op) => [op, (value?: unknown, as?: RemoteCallOptions) => call(op, value, as)])
  ) as unknown as ClientOperations;

  return {
    client: (facts) => ({
      facts,
      ops,
      // The same calls, typed by what a person may send through the hub.
      remote: ops as unknown as RemoteCommands,
      native: input.native,
      previewSecrets: false,
      onEvent(listener) {
        eventListeners.add(listener);
        return () => eventListeners.delete(listener);
      },
      watch(taskId) {
        input.events()?.watch(taskId, input.sequence(taskId));
        return () => input.events()?.unwatch(taskId);
      },
      onCommand(listener) {
        commandListeners.add(listener);
        return () => commandListeners.delete(listener);
      },
      follow(commands) {
        for (const command of commands) {
          if (followed.has(command.id)) continue;
          followed.set(command.id, command);
          // Sent again as it was, it is that command.
          pending.set(keyOf(command.op, command.input), { commandId: command.id, at: Date.now() });
          // Its outcome may have come while no page followed it: asked again, the hub answers it once more.
          ask(command);
        }
      }
    }),
    dispose() {
      stop();
      eventListeners.clear();
      commandListeners.clear();
      followed.clear();
      pending.clear();
    }
  };
}

/** An event for the person alone on a runner, as the page hears This computer's: of their Discourse, or of their connections. */
export function personAppEvent(event: PersonEvent): AppUpdateEvent {
  return isDiscoursePersonEvent(event) ? discourseEvent(event) : connectionEvent(event);
}

/**
 * That one of the person's own connections on a runner changed, as This computer's
 * `ConnectionService` says it of its own: an invalidation under the app's scope, after which the page
 * reads the person's connections on that runner again. It names the connection and nothing else.
 */
export function connectionEvent(event: ConnectionPersonEvent): AppUpdateEvent {
  return {
    type: 'connection.updated',
    scope: { kind: 'APP' },
    taskId: 'connections',
    payload: { connectionId: event.connectionId } satisfies ConnectionUpdatedPayload,
    at: event.at
  };
}

/**
 * An event of the person's own conversation on a runner, as the page hears This computer's:
 * `discourse.*` under `discourse:<conversation>`, a delta with what it streams, every other event an
 * invalidation that has the page read the conversation again.
 */
export function discourseEvent(event: DiscoursePersonEvent): AppUpdateEvent {
  return {
    type: event.type,
    scope: { kind: 'DISCOURSE', conversationId: event.conversationId, ...(event.type === 'discourse.delta' ? { jobId: event.payload.jobId } : {}) },
    taskId: `discourse:${event.conversationId}`,
    payload: event.type === 'discourse.delta' ? event.payload : null,
    at: event.at
  };
}

/**
 * An attachment batch as a runner's call takes it: each file declared by its size and
 * SHA-256 in the input, and its bytes after the call, in order.
 */
export async function attachmentBatchCall(taskId: string, request: StageTaskAttachmentBatchRequest): Promise<{ input: RemoteAttachmentBatchInput; bytes: Uint8Array }> {
  const files = request.attachments.map((file) => new Uint8Array(file.bytes));
  const digests = await Promise.all(files.map(sha256Hex));
  const bytes = new Uint8Array(files.reduce((sum, file) => sum + file.byteLength, 0));
  files.reduce((offset, file) => {
    bytes.set(file, offset);
    return offset + file.byteLength;
  }, 0);
  return {
    input: {
      taskId,
      attachments: request.attachments.map((file, index) => ({
        clientToken: file.clientToken, displayName: file.displayName, ...(file.declaredMediaType ? { declaredMediaType: file.declaredMediaType } : {}),
        byteCount: files[index]!.byteLength, sha256: digests[index]!
      }))
    },
    bytes
  };
}

/** A file read from a runner a page at a time, put together as the page reads one from This computer. */
export async function readRemoteAttachment(
  read: (input: { taskId: string; attachmentId: string; draftId?: string; offset: number }) => Promise<unknown>,
  file: { taskId: string; attachmentId: string; draftId?: string }
): Promise<AttachmentContent> {
  const parts: Uint8Array[] = [];
  let received = 0;
  let first: { byteCount: number; sha256: string } | undefined;
  for (;;) {
    const page = attachmentPage(await read({ ...file, offset: received }));
    first ??= page;
    if (page.attachmentId !== file.attachmentId || page.offset !== received || page.byteCount !== first.byteCount || page.sha256 !== first.sha256) {
      throw new HostRequestError('The runner sent another part of the file.', 'FAILED');
    }
    const bytes = Uint8Array.from(atob(page.data), (character) => character.charCodeAt(0));
    if (received + bytes.byteLength > page.byteCount || (bytes.byteLength === 0 && received < page.byteCount)) {
      throw new HostRequestError('The runner sent more of the file than it holds.', 'FAILED');
    }
    parts.push(bytes);
    received += bytes.byteLength;
    if (received === page.byteCount) {
      const whole = new Uint8Array(received);
      parts.reduce((offset, part) => {
        whole.set(part, offset);
        return offset + part.byteLength;
      }, 0);
      // The runner reads each page alone: the file is checked whole here.
      if (await sha256Hex(whole) !== page.sha256) throw new HostRequestError('The file the runner sent does not match its digest.', 'FAILED');
      return { attachmentId: page.attachmentId, displayName: page.displayName, kind: page.kind, mediaType: page.mediaType, byteCount: received, bytes: whole.buffer };
    }
  }
}
