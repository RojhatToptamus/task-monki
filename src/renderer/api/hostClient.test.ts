import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { TaskMonkiDesktopBridge } from '../../shared/desktopBridge';
import type { HostStatus } from '../../shared/host/desktopHost';
import type { FromHostFrame, HostCallFrame } from '../../shared/host/frames';
import { IPC_HOST_PORT_CHANNEL } from '../../shared/ipcChannels';
import { creationRequiresUnchangedRetry } from '../model/taskAttachmentComposer';
import { createHttpHostTransport, createMessagePortHostTransport, HostRequestError, isHostReconnected } from './hostTransports';
import { createHostClient } from './hostClient';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Array<(message: Event) => void>>();
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (message: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, message: Event) {
    for (const listener of this.listeners.get(type) ?? []) listener(message);
  }
}

const noNative = { chooseRepositoryFolder: async () => undefined, readClipboardImage: async () => undefined };

describe('the development host over HTTP', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeEventSource.instances = [];
  });

  it('polls for updates when EventSource is unavailable, and stops when no one listens', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', undefined);
    const host = createHostClient(createHttpHostTransport('/api'), noNative, { previewSecrets: false });
    const events: AppUpdateEvent[] = [];
    const unsubscribe = host.onEvent((event) => events.push(event));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual([expect.objectContaining({ type: 'projection.updated', scope: { kind: 'APP' } })]);
    unsubscribe();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toHaveLength(1);
  });

  it('delivers server-sent events, polls during an outage, and returns to the stream', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const host = createHostClient(createHttpHostTransport('/api'), noNative, { previewSecrets: false });
    const events: AppUpdateEvent[] = [];
    const unsubscribe = host.onEvent((event) => events.push(event));
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/events');

    source.emit('error', new Event('error'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual([expect.objectContaining({ type: 'projection.updated' })]);
    source.emit('open', new Event('open'));
    await vi.advanceTimersByTimeAsync(2_000);
    const update: AppUpdateEvent = { type: 'run.terminal', scope: { kind: 'TASK', taskId: 'task-1' }, payload: null, at: '2026-07-26T00:00:00.000Z' };
    source.emit('update', { data: JSON.stringify(update) } as MessageEvent);
    expect(events).toEqual([expect.objectContaining({ type: 'projection.updated' }), update]);

    unsubscribe();
    expect(source.closed).toBe(true);
  });

  it('calls each method at /api/ops/<name> with {input}, carrying bytes as {$bytes} and keeping null', async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(String(init.body)) });
      const value = url.endsWith('/readTaskAttachment') ? { bytes: { $bytes: 'aGk=' } } : url.endsWith('/getAttachmentDraft') ? null : undefined;
      return new Response(JSON.stringify(value === undefined ? {} : { value }), { status: 200 });
    }));
    const host = createHostClient(createHttpHostTransport('/api'), noNative, { previewSecrets: false });

    await host.ops.stageTaskAttachmentBatch({ attachments: [{ clientToken: 'client-token-0001', displayName: 'a.txt', bytes: new Uint8Array([104, 105]).buffer }] });
    const read = await host.ops.readTaskAttachment({ draftId: 'draft-1', attachmentId: 'a-1' });
    expect(await host.ops.getAttachmentDraft('draft-1')).toBeNull();
    expect(await host.ops.deleteBoard('board-1')).toBeUndefined();
    await host.ops.getBoardSnapshot();

    expect(requests.map((request) => request.url)).toEqual([
      '/api/ops/stageTaskAttachmentBatch', '/api/ops/readTaskAttachment', '/api/ops/getAttachmentDraft', '/api/ops/deleteBoard', '/api/ops/getBoardSnapshot'
    ]);
    expect(requests[0]!.body).toEqual({ input: { attachments: [{ clientToken: 'client-token-0001', displayName: 'a.txt', bytes: { $bytes: 'aGk=' } }] } });
    expect(requests[3]!.body).toEqual({ input: 'board-1' });
    expect(requests[4]!.body).toEqual({});
    expect(Buffer.from(read.bytes).toString()).toBe('hi');
  });

  it('keeps an error\'s status, code and retryability, so a creation is not retried unchanged after a 4xx', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'TASK_TITLE_REQUIRED', message: 'Name the task.', retryable: false } }), { status: 400 })));
    const host = createHostClient(createHttpHostTransport('/api'), noNative, { previewSecrets: false });
    const error = await host.ops.createTask({ title: '', prompt: 'p', repositoryId: 'r' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostRequestError);
    expect(error).toMatchObject({ message: 'Name the task.', code: 'TASK_TITLE_REQUIRED', status: 400, retryable: false });
    expect(creationRequiresUnchangedRetry(error)).toBe(false);
  });
});

describe('the host client', () => {
  it('takes the native actions from the machine and only the host\'s events', async () => {
    const hostListeners = new Set<(event: AppUpdateEvent) => void>();
    const host = createHostClient(
      { call: vi.fn(), onEvent: (listener) => (hostListeners.add(listener), () => hostListeners.delete(listener)) },
      { chooseRepositoryFolder: async () => '/chosen', readClipboardImage: async () => undefined },
      { previewSecrets: false }
    );
    expect(await host.native.chooseRepositoryFolder()).toBe('/chosen');
    const seen: string[] = [];
    const stop = host.onEvent((event) => seen.push(event.type));
    for (const listener of hostListeners) listener({ type: 'task.updated', scope: { kind: 'APP' }, payload: null, at: '' });
    expect(seen).toEqual(['task.updated']);
    stop();
    expect(hostListeners.size).toBe(0);
  });
});

describe('This computer\'s host over a port', () => {
  it('holds calls until the host is ready and its port arrives, then answers them', async () => {
    const desktop = fakeDesktop();
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    const answered = transport.call('getAppSettings');
    desktop.setStatus({ state: 'ready' });
    const host = await desktop.port(0);
    host.answer((call) => ({ t: 'result', id: call.id, ok: true, value: { op: call.op } }));
    await expect(answered).resolves.toEqual({ op: 'getAppSettings' });
  });

  it('asks once when the host is already ready, though the answer comes before the port', async () => {
    const desktop = fakeDesktop({ state: 'ready' });
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    const answered = transport.call('getBoardSnapshot');
    const host = await desktop.port(0);
    host.answer((call) => ({ t: 'result', id: call.id, ok: true, value: call.op }));
    await expect(answered).resolves.toBe('getBoardSnapshot');
    expect(desktop.requests).toHaveLength(1);
  });

  it('fails a call the host never answered with HOST_OFFLINE and never sends it again; a new port refreshes the page', async () => {
    const desktop = fakeDesktop();
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    desktop.setStatus({ state: 'ready' });
    const first = await desktop.port(0);
    const events: AppUpdateEvent[] = [];
    transport.onEvent((event) => events.push(event));
    first.send({ t: 'welcome' });
    const lost = transport.call('startRun', { taskId: 'task-1' });
    await first.received(1);

    desktop.setStatus({ state: 'restarting', details: '' });
    await expect(lost).rejects.toMatchObject({ code: 'HOST_OFFLINE' });
    desktop.setStatus({ state: 'ready' });
    const second = await desktop.port(1);
    second.send({ t: 'welcome' });
    await vi.waitFor(() => expect(events.filter(isHostReconnected)).toHaveLength(1));
    expect(second.calls).toEqual([]);
  });

  describe('of a server, whose connection breaks', () => {
    const BROKEN = { state: 'restarting' as const, server: 'my-server', details: '' };
    async function connected() {
      const desktop = fakeDesktop();
      const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
      desktop.setStatus({ state: 'ready' });
      const first = await desktop.port(0);
      first.send({ t: 'welcome' });
      const shown: string[] = [];
      transport.onStatus((status) => shown.push(status.state));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => void vi.useRealTimers());
      return { desktop, transport, first, shown };
    }

    it('lets the page stand through a short break, and sends a step of that time once', async () => {
      const { desktop, transport, shown } = await connected();
      desktop.setStatus(BROKEN);
      const step = transport.call('renameTask', { taskId: 'task-1', title: 'New' });
      await vi.advanceTimersByTimeAsync(1_900);
      expect(transport.status()).toEqual({ state: 'ready' });
      vi.useRealTimers();
      desktop.setStatus({ state: 'ready' });
      const second = await desktop.port(1);
      second.answer((call) => ({ t: 'result', id: call.id, ok: true, value: call.op }));
      await expect(step).resolves.toBe('renameTask');
      expect(second.calls).toHaveLength(1);
      expect(shown).not.toContain('restarting');
    });

    it('shows a longer one, and says of each step whether it was sent', async () => {
      const { desktop, transport, first, shown } = await connected();
      const sent = transport.call('renameTask', { taskId: 'task-1', title: 'New' });
      const read = transport.call('getBoardSnapshot');
      await first.received(2);
      desktop.setStatus(BROKEN);
      // What the page reads comes again with the next connection, so nobody is told.
      expect(await Promise.allSettled([sent, read])).toMatchObject([
        { reason: { code: 'CONNECTION_LOST', message: 'The connection to my-server broke before it answered. Check whether it went through.' } },
        { reason: { code: 'HOST_OFFLINE' } }
      ]);
      const unsent = expect(transport.call('renameTask', { taskId: 'task-1', title: 'New' })).rejects
        .toMatchObject({ code: 'CONNECTION_LOST', message: 'There is no connection to my-server. Nothing was sent.' });
      await vi.advanceTimersByTimeAsync(2_000);
      await unsent;
      expect(shown).toEqual(['restarting']);
      vi.useRealTimers();
      desktop.setStatus({ state: 'ready' });
      const second = await desktop.port(1);
      second.send({ t: 'welcome' });
      expect(second.calls).toEqual([]);
    });
  });

  it('waits for the answer of a step before the page goes, and not for one that never comes', async () => {
    const desktop = fakeDesktop({ state: 'ready' });
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    const host = await desktop.port(0);
    await transport.settled();
    void transport.call('getBoardSnapshot');
    const sent = transport.call('renameTask', { taskId: 'task-1', title: 'New' });
    await host.received(2);
    const order: string[] = [];
    void sent.then(() => order.push('answered'));
    const settled = transport.settled().then(() => order.push('settled'));
    host.send({ t: 'result', id: host.calls.find(({ op }) => op === 'renameTask')!.id, ok: true, value: undefined });
    await settled;
    expect(order).toEqual(['answered', 'settled']);

    void transport.call('renameTask', { taskId: 'task-1', title: 'Lost' });
    const before = Date.now();
    await transport.settled();
    expect(Date.now() - before).toBeLessThan(5_000);
  }, 10_000);

  it('refuses a port a stopped host left on its way, and asks the next host for its own', async () => {
    const desktop = fakeDesktop({ state: 'ready' });
    desktop.holdPorts();
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    await vi.waitFor(() => expect(desktop.requests).toHaveLength(1));
    desktop.setStatus({ state: 'restarting', details: '' });
    const stale = await desktop.releasePort();
    const answered = transport.call('getAppSettings');
    desktop.setStatus({ state: 'ready' });
    const current = await desktop.releasePort();
    current.answer((call) => ({ t: 'result', id: call.id, ok: true, value: 'from the new host' }));
    await expect(answered).resolves.toBe('from the new host');
    expect(stale.calls).toEqual([]);
  });

  it('reads everything again when a host starts after a launch that failed', async () => {
    const desktop = fakeDesktop();
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    const events: AppUpdateEvent[] = [];
    transport.onEvent((event) => events.push(event));
    const initialLoad = transport.call('getAppSettings');
    desktop.setStatus({ state: 'stopped', reason: 'PROFILE_LOCKED', message: 'Another Task Monki uses this profile.', details: '' });
    await expect(initialLoad).rejects.toMatchObject({ code: 'HOST_OFFLINE' });

    desktop.setStatus({ state: 'starting' });
    desktop.setStatus({ state: 'ready' });
    (await desktop.port(0)).send({ t: 'welcome' });
    await vi.waitFor(() => expect(events.filter(isHostReconnected)).toHaveLength(1));
  });

  it('takes a port only from the window itself, and refuses calls once the engine has stopped', async () => {
    const desktop = fakeDesktop();
    desktop.holdPorts();
    const transport = createMessagePortHostTransport(desktop.bridge, desktop.window);
    desktop.setStatus({ state: 'ready' });
    await vi.waitFor(() => expect(desktop.requests).toHaveLength(2));
    const forged = desktop.post(desktop.requests.at(-1)!, {});
    const pending = transport.call('getBoardSnapshot');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(forged.calls).toEqual([]);

    desktop.setStatus({ state: 'stopped', reason: 'PROFILE_LOCKED', message: 'Another Task Monki uses this profile.', details: '' });
    await expect(pending).rejects.toMatchObject({ code: 'HOST_OFFLINE', message: 'Another Task Monki uses this profile.' });
    await expect(transport.call('getBoardSnapshot')).rejects.toMatchObject({ code: 'HOST_OFFLINE' });
  });
});

type FakeHostEnd = ReturnType<typeof hostEnd>;

/** The host's end of a port the page was given: the calls it got, and frames sent back. */
function hostEnd(channel: MessageChannel) {
  const calls: HostCallFrame[] = [];
  let answer: ((call: HostCallFrame) => FromHostFrame) | undefined;
  channel.port2.onmessage = (event) => {
    calls.push(event.data as HostCallFrame);
    if (answer) channel.port2.postMessage(answer(event.data as HostCallFrame));
  };
  return {
    calls,
    answer(next: (call: HostCallFrame) => FromHostFrame) {
      answer = next;
      for (const call of calls) channel.port2.postMessage(next(call));
    },
    send: (frame: FromHostFrame) => channel.port2.postMessage(frame),
    received: (count: number) => vi.waitFor(() => expect(calls).toHaveLength(count))
  };
}

/**
 * The desktop's bridge and window as main and the preload leave them: status pushes, and for a
 * ready answer to `connectHost`, a port posted to the window with its request number, after the
 * answer. Held ports wait until released, as one on its way while the host stops.
 */
function fakeDesktop(initial: HostStatus = { state: 'starting' }) {
  let status = initial;
  const statusListeners = new Set<(status: HostStatus) => void>();
  const messageListeners: Array<(event: MessageEvent) => void> = [];
  const win = { addEventListener: (_type: string, listener: (event: MessageEvent) => void) => messageListeners.push(listener) } as unknown as Window;
  const requests: number[] = [];
  const posted: FakeHostEnd[] = [];
  const held: number[] = [];
  let holding = false;
  const post = (request: number, source: unknown = win) => {
    const channel = new MessageChannel();
    const end = hostEnd(channel);
    for (const listener of messageListeners) {
      listener({ source, data: { type: IPC_HOST_PORT_CHANNEL, request }, ports: [channel.port1] } as unknown as MessageEvent);
    }
    return end;
  };
  const bridge = {
    connectHost: async (request: number) => {
      requests.push(request);
      if (status.state === 'ready') {
        if (holding) held.push(request);
        else setTimeout(() => posted.push(post(request)), 0);
      }
      return status;
    },
    onHostStatus: (listener: (next: HostStatus) => void) => (statusListeners.add(listener), () => statusListeners.delete(listener)),
    servers: { names: [], add: async () => undefined, show: async () => undefined, forget: async () => undefined, delete: async () => undefined, withGitHub: async () => [], disallowGitHub: async () => undefined },
    restartHost: async () => undefined,
    revealData: async () => undefined,
    native: noNative
  } satisfies TaskMonkiDesktopBridge;
  return {
    bridge,
    window: win,
    requests,
    post,
    setStatus(next: HostStatus) {
      status = next;
      for (const listener of statusListeners) listener(next);
    },
    /** The `index`th port main posted, once it has. */
    async port(index: number): Promise<FakeHostEnd> {
      await vi.waitFor(() => expect(posted.length).toBeGreaterThan(index));
      return posted[index]!;
    },
    holdPorts() {
      holding = true;
    },
    async releasePort(): Promise<FakeHostEnd> {
      await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
      return post(held.shift()!);
    }
  };
}
