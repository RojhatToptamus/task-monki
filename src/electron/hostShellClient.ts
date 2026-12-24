import type { AppUpdateEvent } from '../shared/contracts';
import type { DesignCanvasResolvedRoute, DesignCanvasRouteIdentity } from '../shared/designCanvas';
import type { HostErrorShape } from '../shared/host/errors';
import type { FromHostFrame } from '../shared/host/frames';
import type { DesignCanvasHeldRoute } from './DesignCanvasHost';

/** The parts of Electron's `MessagePortMain` the client uses. */
export interface ShellPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
}

export class HostCallError extends Error {
  constructor(readonly code: HostErrorShape['code'], message: string) {
    super(message);
    this.name = 'HostCallError';
  }
}

/**
 * Electron main's own client of This computer's host: the only `shell` session. Main resolves and
 * releases Design canvas routes through it, reads the update preference at quit, and follows the
 * events its canvas reacts to. Each host start brings a new port; calls on the old one fail.
 */
export class HostShellClient {
  private port: ShellPort | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly listeners = new Set<(event: AppUpdateEvent) => void>();

  attach(port: ShellPort): void {
    this.fail('Task Monki\'s engine restarted.');
    this.port = port;
    port.on('message', ({ data }) => {
      if (this.port !== port) return;
      const frame = data as FromHostFrame;
      if (frame.t === 'result') {
        const waiter = this.pending.get(frame.id);
        this.pending.delete(frame.id);
        if (frame.ok) waiter?.resolve(frame.value);
        else waiter?.reject(new HostCallError(frame.error.code, frame.error.message));
      } else if (frame.t === 'event') {
        for (const listener of this.listeners) listener(frame.event);
      }
    });
    port.on('close', () => {
      if (this.port !== port) return;
      this.port = undefined;
      this.fail('Task Monki stopped on this computer.');
    });
    port.start();
  }

  call<T>(op: string, input?: unknown): Promise<T> {
    const port = this.port;
    if (!port) return Promise.reject(new HostCallError('HOST_OFFLINE', 'Task Monki\'s engine is not running.'));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      port.postMessage({ t: 'call', id, op, input });
    });
  }

  /**
   * A canvas route from the host; closing its network lease releases it there, by id. A lease
   * belongs to the host that issued it: once that host has stopped, its lease went with it, and
   * the id is never sent to the next one.
   */
  async canvasRoute(identity: DesignCanvasRouteIdentity): Promise<DesignCanvasHeldRoute> {
    const issuer = this.port;
    const route = await this.call<DesignCanvasResolvedRoute>('resolveDesignCanvasRoute', identity);
    const { networkLease, ...rest } = route;
    if (!networkLease) return rest;
    const close = async () => {
      if (this.port === issuer) await this.call('releaseDesignCanvasRoute', networkLease.leaseId);
    };
    return { ...rest, networkLease: { proxyUrl: networkLease.proxyUrl, close } };
  }

  onEvent(listener: (event: AppUpdateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private fail(message: string): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiting) waiter.reject(new HostCallError('HOST_OFFLINE', message));
  }
}
