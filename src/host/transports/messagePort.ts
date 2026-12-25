import { projectAppUpdateEventForClient } from '../events';
import type { AppEventBus } from '../../core/runner/AppEventBus';
import type { AppUpdateEvent } from '../../shared/contracts';
import { hostErrorShape, UNWRITTEN_ERROR_MESSAGE } from '../../shared/host/errors';
import type { FromHostFrame, HostCallFrame } from '../../shared/host/frames';
import type { HostDispatcher } from '../dispatcher';
import type { HostSessionKind } from '../policy';

/** The parts of Electron's `MessagePortMain` a session uses; the host never imports Electron. */
export interface HostPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}

/** Main's canvas follows these: a preview generation going away, and a deleted Design. */
const SHELL_EVENTS = new Set<AppUpdateEvent['type']>(['preview.updated', 'task.deleted']);

/**
 * Serves one session on one port: its calls run concurrently, each answered once; its events follow
 * the host's bus, a renderer's projected for clients, main's only those its canvas follows. Closing
 * the port ends the session.
 */
export function serveMessagePort(
  port: HostPort,
  host: { dispatcher: HostDispatcher; events: AppEventBus },
  kind: HostSessionKind
): void {
  let open = true;
  const send = (frame: FromHostFrame) => {
    if (open) port.postMessage(frame);
  };
  const unsubscribe = host.events.on((event) => {
    if (kind === 'renderer') send({ t: 'event', event: projectAppUpdateEventForClient(event) });
    else if (SHELL_EVENTS.has(event.type)) send({ t: 'event', event });
  });
  const close = () => {
    if (!open) return;
    open = false;
    unsubscribe();
    port.close();
  };
  port.on('message', ({ data }) => {
    if (!isCall(data)) return;
    void host.dispatcher.call(data.op, data.input, kind).then(
      (value) => send({ t: 'result', id: data.id, ok: true, value }),
      (error: unknown) => {
        const shape = hostErrorShape(error);
        // The page names only its step; where the error came from is for the log.
        if (shape.message === UNWRITTEN_ERROR_MESSAGE) console.error(`${data.op} failed.`, error);
        send({ t: 'result', id: data.id, ok: false, error: shape });
      }
    );
  });
  port.on('close', close);
  port.start();
  send({ t: 'welcome' });
}

function isCall(value: unknown): value is HostCallFrame {
  if (!value || typeof value !== 'object') return false;
  const frame = value as Partial<HostCallFrame>;
  return frame.t === 'call' && Number.isSafeInteger(frame.id) && typeof frame.op === 'string';
}
