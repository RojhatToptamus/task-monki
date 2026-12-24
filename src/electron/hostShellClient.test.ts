import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { HostCallFrame } from '../shared/host/frames';
import { HostShellClient, type ShellPort } from './hostShellClient';

/** Main's end of its shell port, with the host's answers scripted. */
class FakePort extends EventEmitter implements ShellPort {
  readonly calls: HostCallFrame[] = [];
  constructor(private readonly answer: (call: HostCallFrame) => unknown) {
    super();
  }
  postMessage(message: unknown): void {
    const call = message as HostCallFrame;
    this.calls.push(call);
    queueMicrotask(() => this.emit('message', { data: { t: 'result', id: call.id, ok: true, value: this.answer(call) } }));
  }
  start(): void {}
}

describe('HostShellClient', () => {
  it('resolves a canvas route through the host and releases its network lease there by id', async () => {
    const client = new HostShellClient();
    const port = new FakePort((call) => call.op === 'resolveDesignCanvasRoute'
      ? { taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published', url: 'http://127.0.0.1:1/', origin: 'http://127.0.0.1:1', networkLease: { proxyUrl: 'http://127.0.0.1:2', leaseId: 'canvas-7' } }
      : undefined);
    client.attach(port);
    const route = await client.canvasRoute({ taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published' });
    expect(route.networkLease?.proxyUrl).toBe('http://127.0.0.1:2');
    await route.networkLease!.close();
    expect(port.calls.map((call) => [call.op, call.input])).toEqual([
      ['resolveDesignCanvasRoute', { taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published' }],
      ['releaseDesignCanvasRoute', 'canvas-7']
    ]);
  });

  it('never releases a stopped host\'s lease on the host that replaced it, whose ids start again', async () => {
    const client = new HostShellClient();
    const route = { taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published', url: 'http://127.0.0.1:1/', origin: 'http://127.0.0.1:1', networkLease: { proxyUrl: 'http://127.0.0.1:2', leaseId: 'canvas-1' } };
    const first = new FakePort(() => route);
    client.attach(first);
    const held = await client.canvasRoute({ taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published' });

    const next = new FakePort(() => route);
    client.attach(next);
    const current = await client.canvasRoute({ taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published' });
    await held.networkLease!.close();
    expect(next.calls.map((call) => call.op)).toEqual(['resolveDesignCanvasRoute']);
    await current.networkLease!.close();
    expect(next.calls.map((call) => [call.op, call.input])).toEqual([
      ['resolveDesignCanvasRoute', { taskId: 't', generationId: 'g', routeId: 'r', revision: 'g:published' }],
      ['releaseDesignCanvasRoute', 'canvas-1']
    ]);
  });

  it('fails calls the old host never answered when its port closes or a new host attaches', async () => {
    const client = new HostShellClient();
    const silent = new FakePort(() => undefined);
    silent.postMessage = (message) => void silent.calls.push(message as HostCallFrame);
    client.attach(silent);
    const lost = client.call('getAppSettings');
    silent.emit('close');
    await expect(lost).rejects.toMatchObject({ code: 'HOST_OFFLINE' });
    await expect(client.call('getAppSettings')).rejects.toMatchObject({ code: 'HOST_OFFLINE' });

    const next = new FakePort(() => ({ theme: 'device' }));
    client.attach(next);
    await expect(client.call('getAppSettings')).resolves.toEqual({ theme: 'device' });
  });
});
