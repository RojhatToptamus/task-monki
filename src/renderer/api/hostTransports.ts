import type { AppUpdateEvent } from '../../shared/contracts';
import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import type { GitHostCondition } from '../../shared/gitHost';
import { decodeBinary, encodeBinary } from '../../shared/host/codec';
import type { HostStatus } from '../../shared/host/desktopHost';
import type { HostErrorShape } from '../../shared/host/errors';
import { HOST_OPERATIONS, type OperationName } from '../../shared/host/operations';
import type { FromHostFrame } from '../../shared/host/frames';
import { IPC_HOST_PORT_CHANNEL } from '../../shared/ipcChannels';

/** How the renderer reaches a host: one call by operation name, and the host's events. */
export interface HostTransport {
  /** `signal`: the client gave the call up, where a transport can end it. */
  call(op: string, input?: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
  onEvent(listener: (event: AppUpdateEvent) => void): () => void;
}

/**
 * A call the host did not answer with a value. `status` is the HTTP status where the transport is
 * HTTP; on the desktop a service's own error keeps only its message (no status means a creation
 * may be retried unchanged).
 */
export class HostRequestError extends Error {
  /**
   * `op`: the operation a runner did not apply (no `status`: the runner's outcome, not the hub's
   * refusal), for the page to say why in that operation's words; `condition`: the Git host
   * condition its GitHub step failed with, which says why instead; `detail`: the words behind
   * `message` (`HostErrorShape`).
   */
  constructor(
    message: string, readonly code: HostErrorShape['code'] | string, readonly retryable = false, readonly status?: number, readonly op?: string,
    readonly condition?: GitHostCondition, readonly detail?: string
  ) {
    super(message);
    this.name = 'HostRequestError';
  }
}

/** The words behind a failure's message, for Details. */
export function errorDetail(caught: unknown): string | undefined {
  const failure = caught instanceof Error && caught.cause instanceof HostRequestError ? caught.cause : caught;
  return failure instanceof HostRequestError ? failure.detail : undefined;
}

const HOST_RECONNECTED_SOURCE = 'host-reconnected';

/** A read of everything again: after a host restart, nothing the page holds is current. */
export const RECONNECTED: AppUpdateEvent = {
  type: 'projection.updated',
  scope: { kind: 'APP' },
  payload: { source: HOST_RECONNECTED_SOURCE },
  at: new Date(0).toISOString()
};

/** The call found no host to answer it, or one on its way down: the engine's own screen says why, so nothing else does. */
export function isHostOffline(error: unknown): boolean {
  return error instanceof HostRequestError && (error.code === 'HOST_OFFLINE' || error.code === 'HOST_STOPPING');
}

/** A step met a server's broken connection: it says itself whether it was sent, and the page can stand as it was. */
export function isConnectionLost(error: unknown): boolean {
  return error instanceof HostRequestError && error.code === 'CONNECTION_LOST';
}

/**
 * The page reads again: a host started after one stopped, or after calls failed, or a hub's
 * connection came back; or one task, whose events a hub could not relay (`readTaskAgain`).
 */
export function isHostReconnected(event: AppUpdateEvent): boolean {
  return (event.payload as { source?: unknown } | null)?.source === HOST_RECONNECTED_SOURCE;
}

/** A read of one task again: the hub could not relay what changed (`resync`, a lease that moved). */
export function readTaskAgain(taskId: string): AppUpdateEvent {
  return { ...RECONNECTED, scope: { kind: 'TASK', taskId }, at: new Date().toISOString() };
}

/** So long a page stands still when a server's connection breaks. A step in that time waits, and is sent once on the next one. */
const BREAK_MS = 2_000;
/** So long a change of the computer waits for steps that have no answer yet. */
const SETTLE_MS = 3_000;

/**
 * This computer's host over a MessagePort: main hands a port to the trusted page once the host is
 * ready, and a new one after it restarts. The page asks for one port at a time, by number, and
 * takes only the port it asked for while the host it asked is still the current one. Calls wait
 * for a port; a call the host never answered, because it stopped, fails with `HOST_OFFLINE` and
 * is not sent again.
 */
export function createMessagePortHostTransport(desktop: TaskMonkiDesktopBridge, win: Window = window): HostTransport & {
  status(): HostStatus;
  onStatus(listener: (status: HostStatus) => void): () => void;
  /** Once each step on its way has its answer, or after a moment: a line that closes first would cut it. */
  settled(): Promise<void>;
} {
  let status: HostStatus = { state: 'starting' };
  /** What the page sees of it: a short break of a server's connection stays out of it. */
  let shown: HostStatus = status;
  let hold: ReturnType<typeof setTimeout> | undefined;
  // Each push is newer than any answer to a connect asked before it.
  let statusVersion = 0;
  let port: MessagePort | undefined;
  /** Its host is a server's: frames travel as lines of JSON. */
  let lines = false;
  // The request whose port is on its way, if any; a status push ends it.
  let asked: number | undefined;
  let nextRequest = 0;
  let welcomed = false;
  // A call failed for want of a host: the next welcome reads everything again.
  let missed = false;
  let nextId = 0;
  const pending = new Map<number, { op: string; resolve(value: unknown): void; reject(error: Error): void }>();
  const waiting: Array<{ op: string; send(port: MessagePort): void; fail(error: Error): void }> = [];
  const listeners = new Set<(event: AppUpdateEvent) => void>();
  const statusListeners = new Set<(status: HostStatus) => void>();

  const offline = (message: string) => {
    missed = true;
    return new HostRequestError(message, 'HOST_OFFLINE', true);
  };
  /** A lost read comes again by itself. A step does not, so it says what became of it. */
  const lost = (op: string, server: string, sent: boolean) => {
    const error = offline(`The connection to ${server} broke.`);
    return HOST_OPERATIONS[op as OperationName]?.kind !== 'command' ? error : new HostRequestError(sent
      ? `The connection to ${server} broke before it answered. Check whether it went through.`
      : `There is no connection to ${server}. Nothing was sent.`, 'CONNECTION_LOST', true);
  };
  // Without a connection nothing is on its way.
  const onItsWay = () => [...pending.values(), ...(shown.state === 'ready' ? waiting : [])].some(({ op }) => HOST_OPERATIONS[op as OperationName]?.kind === 'command');
  const drop = (server: string | undefined) => {
    port?.close();
    port = undefined;
    for (const waiter of pending.values()) waiter.reject(server ? lost(waiter.op, server, true) : offline('Task Monki stopped on this computer before it answered.'));
    pending.clear();
  };
  const show = () => {
    clearTimeout(hold);
    hold = undefined;
    shown = status;
    for (const listener of statusListeners) listener(shown);
  };
  const setStatus = (next: HostStatus) => {
    statusVersion += 1;
    status = next;
    const server = next.state === 'ready' ? undefined : 'server' in next ? next.server : undefined;
    if (server && next.state === 'restarting' && shown.state === 'ready') {
      hold ??= setTimeout(() => {
        for (const waiter of waiting.splice(0)) waiter.fail(lost(waiter.op, server, false));
        show();
      }, BREAK_MS);
    } else show();
    if (next.state === 'ready') {
      connect();
      return;
    }
    // A port still on its way belongs to a host that is no longer current.
    asked = undefined;
    drop(server);
    if (next.state === 'stopped') {
      for (const waiter of waiting.splice(0)) waiter.fail(next.reason === 'SERVER' ? lost(waiter.op, next.server, false) : offline(next.message));
    }
  };
  const attach = (next: MessagePort) => {
    port = next;
    next.onmessage = (event: MessageEvent<FromHostFrame | string>) => {
      // A server's host answers in lines, which main passes on unread.
      const frame = typeof event.data === 'string' ? decodeBinary(JSON.parse(event.data)) as FromHostFrame : event.data;
      if (frame.t === 'result') {
        const waiter = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.ok) waiter?.resolve(frame.value);
        else waiter?.reject(new HostRequestError(frame.error.message, frame.error.code, frame.error.retryable, undefined, undefined, undefined, frame.error.detail));
      } else if (frame.t === 'event') {
        for (const listener of listeners) listener(frame.event);
      } else if (frame.t === 'welcome') {
        // The first port starts the page; a later one follows a restart or failed calls.
        if (welcomed || missed) for (const listener of listeners) listener(RECONNECTED);
        welcomed = true;
        missed = false;
      }
    };
    for (const waiter of waiting.splice(0)) waiter.send(next);
  };
  const connect = () => {
    if (asked !== undefined || port) return;
    const request = ++nextRequest;
    asked = request;
    const version = statusVersion;
    void desktop.connectHost(request).then(
      (current) => {
        // A status pushed since this was asked is newer than this answer.
        const latest = version === statusVersion;
        if (current.state === 'ready') {
          // Its port is on its way, unless a push since has ended the request.
          if (latest && status.state !== 'ready') setStatus(current);
          return;
        }
        // Main posts a port only with a ready answer: none is coming for this request.
        if (asked === request) asked = undefined;
        if (latest) {
          // The first answer also names the server.
          if (current.state !== status.state || 'server' in current) setStatus(current);
        } else if (status.state === 'ready') {
          connect();
        }
      },
      () => {
        if (asked === request) asked = undefined;
      }
    );
  };
  // Only this window posts the port, after main posted it to the trusted frame.
  win.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { type?: unknown; request?: unknown; lines?: unknown } | null;
    if (event.source !== win || data?.type !== IPC_HOST_PORT_CHANNEL || event.ports.length !== 1) return;
    const next = event.ports[0]!;
    if (data.request !== asked || port) {
      next.close();
      return;
    }
    asked = undefined;
    lines = data.lines === true;
    attach(next);
  });
  desktop.onHostStatus(setStatus);
  connect();

  return {
    call(op, input) {
      return new Promise((resolve, reject) => {
        const send = (target: MessagePort) => {
          const id = ++nextId;
          pending.set(id, { op, resolve, reject });
          const call = { t: 'call', id, op, input };
          target.postMessage(lines ? JSON.stringify(encodeBinary(call)) : call);
        };
        if (port) send(port);
        else if (status.state === 'stopped') reject(status.reason === 'SERVER' ? lost(op, status.server, false) : offline(status.message));
        else {
          waiting.push({ op, send, fail: reject });
          connect();
        }
      });
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status: () => shown,
    async settled() {
      for (const deadline = Date.now() + SETTLE_MS; onItsWay() && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20));
    },
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    }
  };
}

const FALLBACK_UPDATE_POLL_INTERVAL_MS = 2_000;

/** The development host over HTTP: `POST <base>/ops/:op` and its event stream. */
export function createHttpHostTransport(baseUrl: string): HostTransport & { chooseRepositoryFolder(): Promise<string | undefined> } {
  let eventSource: EventSource | undefined;
  let fallbackPollTimer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<(event: AppUpdateEvent) => void>();
  const emit = (event: AppUpdateEvent) => {
    for (const listener of listeners) listener(event);
  };
  const ensureFallbackPolling = () => {
    fallbackPollTimer ??= setInterval(() => emit({ ...RECONNECTED, payload: { source: 'fallback-poll' }, at: new Date().toISOString() }), FALLBACK_UPDATE_POLL_INTERVAL_MS);
  };
  const stopFallbackPolling = () => {
    if (fallbackPollTimer) clearInterval(fallbackPollTimer);
    fallbackPollTimer = undefined;
  };
  const ensureEventSource = () => {
    if (eventSource) return;
    if (typeof EventSource === 'undefined') {
      ensureFallbackPolling();
      return;
    }
    eventSource = new EventSource(`${baseUrl}/events`);
    eventSource.addEventListener('update', (message) => emit(JSON.parse((message as MessageEvent).data) as AppUpdateEvent));
    eventSource.addEventListener('open', stopFallbackPolling);
    eventSource.addEventListener('error', ensureFallbackPolling);
  };
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    let parsed: { value?: unknown; error?: { code?: string; message?: string; retryable?: boolean } } | undefined;
    try {
      parsed = (await response.json()) as typeof parsed;
    } catch {
      throw new HostRequestError(response.ok ? 'The answer could not be read.' : `HTTP ${response.status}`, 'FAILED', false, response.status);
    }
    if (!response.ok) {
      throw new HostRequestError(parsed?.error?.message ?? `HTTP ${response.status}`, parsed?.error?.code ?? 'FAILED', parsed?.error?.retryable ?? false, response.status);
    }
    return decodeBinary(parsed?.value);
  };
  return {
    call: (op, input) => post(`/ops/${op}`, input === undefined ? {} : { input: encodeBinary(input) }),
    onEvent(listener) {
      listeners.add(listener);
      ensureEventSource();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          eventSource?.close();
          eventSource = undefined;
          stopFallbackPolling();
        }
      };
    },
    chooseRepositoryFolder: async () => ((await post('/native/chooseRepositoryFolder', {})) as string | null) ?? undefined
  };
}
