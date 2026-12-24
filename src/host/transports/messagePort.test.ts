import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { TaskManagerService } from '../../core/app/TaskManagerService';
import { AppEventBus } from '../../core/runner/AppEventBus';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { FromHostFrame } from '../../shared/host/frames';
import { HostDispatcher } from '../dispatcher';
import { serveMessagePort, type HostPort } from './messagePort';

/** The host's end of a port: what it posts, and a client's frames sent to it. */
class FakePort extends EventEmitter implements HostPort {
  readonly posted: FromHostFrame[] = [];
  closed = false;
  postMessage(message: unknown): void {
    this.posted.push(message as FromHostFrame);
  }
  start(): void {}
  close(): void {
    this.closed = true;
  }
  send(data: unknown): void {
    this.emit('message', { data });
  }
  results() {
    return this.posted.filter((frame) => frame.t === 'result');
  }
}

function serve(service: Record<string, unknown>, kind: 'shell' | 'renderer' = 'renderer') {
  const events = new AppEventBus();
  const dispatcher = new HostDispatcher(service as unknown as TaskManagerService);
  dispatcher.ready();
  const port = new FakePort();
  const session = serveMessagePort(port, { dispatcher, events }, kind);
  return { port, events, session };
}

const at = '2026-10-30T00:00:00.000Z';

describe('a host session on a MessagePort', () => {
  it('welcomes the client, answers calls concurrently, and keeps a service error\'s message', async () => {
    let releaseSlow!: () => void;
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const { port } = serve({
      getBoardSnapshot: async () => {
        await slow;
        return { slow: true };
      },
      getAppSettings: async () => ({ theme: 'device' }),
      startRun: async () => {
        throw new Error('The task is archived.');
      }
    });
    expect(port.posted[0]).toEqual({ t: 'welcome' });
    port.send({ t: 'call', id: 1, op: 'getBoardSnapshot' });
    port.send({ t: 'call', id: 2, op: 'getAppSettings' });
    port.send({ t: 'call', id: 3, op: 'startRun', input: { taskId: 'task-1' } });
    port.send({ t: 'nonsense' });
    await vi.waitFor(() => expect(port.results()).toHaveLength(2));
    expect(port.results()).toEqual([
      { t: 'result', id: 2, ok: true, value: { theme: 'device' } },
      { t: 'result', id: 3, ok: false, error: { code: 'FAILED', message: 'The task is archived.', retryable: false } }
    ]);
    releaseSlow();
    await vi.waitFor(() => expect(port.results()).toHaveLength(3));
    expect(port.results()[2]).toEqual({ t: 'result', id: 1, ok: true, value: { slow: true } });
  });

  it('passes binary values as they are', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const { port } = serve({ readTaskAttachment: async () => ({ bytes }) });
    port.send({ t: 'call', id: 1, op: 'readTaskAttachment', input: { attachmentId: 'a' } });
    await vi.waitFor(() => expect(port.results()).toHaveLength(1));
    expect((port.results()[0] as { value: { bytes: ArrayBuffer } }).value.bytes).toBe(bytes);
  });

  it('gives a renderer projected events, and main only those its canvas follows, raw', () => {
    const output: AppUpdateEvent = { type: 'run.output', scope: { kind: 'TASK', taskId: 't' }, taskId: 't', payload: { text: 'secret output' }, at };
    const preview: AppUpdateEvent = { type: 'preview.updated', scope: { kind: 'TASK', taskId: 't' }, taskId: 't', previewGenerationId: 'g', payload: { state: 'STOPPED' }, at };
    const delta: AppUpdateEvent = { type: 'discourse.delta', scope: { kind: 'DISCOURSE', conversationId: 'c', jobId: 'j' }, taskId: 'discourse:c', payload: { text: 'bounded delta' }, at };

    const renderer = serve({});
    for (const event of [output, preview, delta]) renderer.events.emit(event);
    const rendered = renderer.port.posted.filter((frame) => frame.t === 'event').map((frame) => (frame as { event: AppUpdateEvent }).event);
    expect(rendered.map((event) => [event.type, event.payload])).toEqual([['run.output', null], ['preview.updated', null], ['discourse.delta', { text: 'bounded delta' }]]);

    const shell = serve({}, 'shell');
    for (const event of [output, preview, delta]) shell.events.emit(event);
    expect(shell.port.posted.filter((frame) => frame.t === 'event')).toEqual([{ t: 'event', event: preview }]);
  });

  it('ends the session when its port closes: no more events, and the port is released', () => {
    const { port, events } = serve({});
    port.emit('close');
    events.emit({ type: 'task.updated', scope: { kind: 'TASK', taskId: 't' }, taskId: 't', payload: null, at });
    expect(port.posted.filter((frame) => frame.t === 'event')).toEqual([]);
    expect(port.closed).toBe(true);
  });

  it('refuses a renderer main\'s shell operations, without reaching the service', async () => {
    const resolveDesignCanvasRoute = vi.fn();
    const { port } = serve({ resolveDesignCanvasRoute });
    port.send({ t: 'call', id: 1, op: 'resolveDesignCanvasRoute', input: { taskId: 't', generationId: 'g', routeId: 'r' } });
    await vi.waitFor(() => expect(port.results()).toHaveLength(1));
    expect(port.results()[0]).toMatchObject({ ok: false, error: { code: 'NOT_AUTHORIZED' } });
    expect(resolveDesignCanvasRoute).not.toHaveBeenCalled();
  });
});
