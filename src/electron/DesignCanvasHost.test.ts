import { describe, expect, it, vi } from 'vitest';
import { designCanvasRevision } from '../shared/design';
import type { DesignCanvasRouteIdentity } from '../shared/designCanvas';
import {
  DesignCanvasHost,
  normalizeDesignCanvasBounds,
  type DesignCanvasBounds,
  type DesignCanvasHeldRoute,
  type DesignCanvasHostEvent,
  type DesignCanvasRuntime,
  type DesignCanvasShowInput
} from './DesignCanvasHost';

describe('DesignCanvasHost', () => {
  it('reloads the requested preview after an initial page load fails', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    const createView = fixture.runtime.createView;
    vi.spyOn(fixture.runtime, 'createView').mockImplementationOnce((options) => {
      const view = createView(options);
      vi.spyOn(view.webContents, 'loadURL').mockRejectedValueOnce(new Error('connection lost'));
      return view;
    });

    await expect(showFirst(fixture)).rejects.toThrow('connection lost');
    expect(fixture.views[0].webContents.closed).toBe(true);

    await fixture.host.refresh({ designId: 'design-1', generationId: 'generation-1', requestId: 2 });

    expect(fixture.views).toHaveLength(2);
    expect(fixture.views[1].webContents.loaded).toEqual([route('generation-1').url]);
    expect(fixture.window.added.at(-1)).toBe(fixture.views[1]);
  });

  it('reports reload failure and permits the same preview to recover on retry', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    vi.spyOn(fixture.views[0].webContents, 'loadURL')
      .mockRejectedValueOnce(new Error('connection lost'));

    await expect(fixture.host.refresh({
      designId: 'design-1', generationId: 'generation-1', requestId: 2
    })).rejects.toThrow('connection lost');
    expect(fixture.events).toContainEqual(expect.objectContaining({
      type: 'load-failed', generationId: 'generation-1'
    }));

    await fixture.host.refresh({ designId: 'design-1', generationId: 'generation-1', requestId: 3 });

    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-1').url]);
    expect(fixture.views.at(-1)?.visible).toBe(true);
  });

  it('goes out of sight under the page and back with its page alive, and gives the picture that stands in its place', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const view = fixture.views[0];
    expect(await fixture.host.picture('design-1')).toBe(`data:image/jpeg;base64,${Buffer.from('picture').toString('base64')}`);
    fixture.host.cover({ designId: 'design-1', covered: true });
    expect([view.visible, view.webContents.closed]).toEqual([false, false]);
    // The page may place it anew while it is covered: it stays out of sight.
    await showFirst(fixture, 2);
    expect(view.visible).toBe(false);
    fixture.host.cover({ designId: 'design-1', covered: false });
    expect([view.visible, view.webContents.loaded.length]).toEqual([true, 1]);
    // A page that is loaded again covers nothing.
    fixture.host.cover({ designId: 'design-1', covered: true });
    fixture.window.listeners.get('did-start-navigation')!();
    await showFirst(fixture, 3);
    expect(fixture.views.at(-1)!.visible).toBe(true);
  });

  it('does not reload a retiring view while a new revision loads', async () => {
    const held = holdRevision(identity('generation-1', true).revision);
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const retiring = fixture.views[0];
    const reloading = fixture.host.show(
      showRequest({ requestId: 2, target: identity('generation-1', true) })
    );
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));

    await expect(fixture.host.refresh({
      designId: 'design-1', generationId: 'generation-1', requestId: 3
    })).rejects.toThrow('still loading');
    expect(retiring.webContents.loaded).toEqual([route('generation-1').url]);

    held.release();
    await reloading;
    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-1', true).url]);
    expect(fixture.views.at(-1)?.visible).toBe(true);
  });

  it('hides the canvas while its host restarts, asks the new host nothing until it is ready, then shows it afresh', async () => {
    const leases: string[] = [];
    let answered = 0;
    const published = identity('generation-1', true);
    const held = holdRevision(published.revision, async (input) => {
      answered += 1;
      const lease = `lease-${answered}`;
      return { ...resolvedRoute(input), networkLease: { proxyUrl: 'http://127.0.0.1:9', close: async () => { leases.push(lease); } } };
    });
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    // The host's route moved to the published revision; the host stops while the canvas reloads it.
    const reloading = fixture.host.show(showRequest({ requestId: 2, target: published }))
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));

    fixture.host.hostStopped();
    expect(fixture.views.every((view) => view.webContents.closed)).toBe(true);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame')).toBe(false);
    // While the next host starts, the page's requests wait: nothing is resolved before recovery.
    await fixture.host.show(showRequest({
      requestId: 3, target: published, bounds: { x: 0, y: 0, width: 120, height: 100 }
    }));
    await fixture.host.refresh({ designId: 'design-1', generationId: 'generation-1', requestId: 4 });
    // The stopped host's answer comes late: the reload it belonged to installs nothing.
    held.release();
    expect(await reloading).toBeInstanceOf(Error);
    expect(fixture.routeRequests).toHaveLength(2);
    expect(fixture.views).toHaveLength(1);

    const releasedBeforeRestart = [...leases];
    await fixture.host.hostStarted();
    expect(fixture.routeRequests).toHaveLength(3);
    // The stopped host's lease is not released again; the dead reload no longer holds the canvas.
    expect(leases).toEqual(releasedBeforeRestart);
    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-1', true).url]);
    expect(fixture.views.at(-1)?.visible).toBe(true);
    expect(fixture.views.at(-1)?.bounds?.width).toBe(240);
  });

  it('installs nothing from a reload whose host stopped while it waited, and releases its lease', async () => {
    const closed: string[] = [];
    const fixture = createFixture({}, async (input) => ({
      ...resolvedRoute(input),
      networkLease: { proxyUrl: 'http://127.0.0.1:9', close: async () => { closed.push(input.generationId); } }
    }));
    fixture.host.attachWindow(fixture.window);
    let proxied!: () => void;
    vi.spyOn(fixture.session, 'setProxy').mockImplementationOnce(() => new Promise<void>((resolve) => { proxied = resolve; }));
    const showing = showFirst(fixture).catch((error: unknown) => error);
    await vi.waitFor(() => expect(proxied).toBeTypeOf('function'));

    fixture.host.hostStopped();
    proxied();
    expect(await showing).toBeInstanceOf(Error);
    expect(fixture.views).toEqual([]);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame')).toBe(false);
    expect(closed).toEqual(['generation-1']);
  });

  it('loads only a resolved route in a hardened in-memory view', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);

    await fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 10, y: 20, width: 200, height: 100 }
    }));

    expect(fixture.partitions).toHaveLength(1);
    expect(fixture.partitions[0]).not.toContain('persist:');
    expect(fixture.viewOptions[0]).toEqual({
      session: fixture.session,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      webviewTag: false,
      devTools: false
    });
    expect(fixture.views[0].webContents.loaded).toEqual([route('generation-1').url]);
    expect(fixture.views[0].bounds).toEqual({ x: 20, y: 40, width: 400, height: 200 });
    expect(fixture.window.added).toEqual([fixture.views[0]]);

    expect(fixture.session.request('https://example.com/app.js', 'script', 1)).toBe(false);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', 1)).toBe(true);
    expect(fixture.session.request('ws://app.design-1.preview.localhost:4000/socket', 'webSocket', 1)).toBe(true);
    expect(fixture.session.request('file:///tmp/private', 'script', 1)).toBe(false);
    expect(fixture.session.request('data:text/plain,ok', 'script', fixture.views[0].webContents.id)).toBe(true);
    expect(fixture.session.request('data:text/plain,no', 'mainFrame', fixture.views[0].webContents.id)).toBe(false);
    expect(fixture.session.checkPermission?.()).toBe(false);
    expect(fixture.session.devicePermission?.()).toBe(false);
    const permission = vi.fn();
    fixture.session.requestPermission?.({}, 'camera', permission);
    expect(permission).toHaveBeenCalledWith(false);
    const downloadEvent = { preventDefault: vi.fn() };
    fixture.session.download?.(downloadEvent);
    expect(downloadEvent.preventDefault).toHaveBeenCalledOnce();
  });

  it('opens the selected application path through its generation lease and clears every declared origin on replacement', async () => {
    const api = 'http://api.design-1.preview.localhost:4000';
    const close = vi.fn(async () => undefined);
    const held = holdRevision(identity('generation-2').revision, async (input) => ({ ...resolvedRoute(input),
      url: `${resolvedRoute(input).origin}/products?view=grid`,
      allowedOrigins: [resolvedRoute(input).origin, api],
      networkLease: { proxyUrl: 'http://127.0.0.1:45000', close }
    }));
    const fixture = createFixture({}, held.resolve);
    const proxy = vi.spyOn(fixture.session, 'setProxy');
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    expect(fixture.views[0].webContents.loaded).toEqual([`${route('generation-1').origin}/products?view=grid`]);
    expect(proxy).toHaveBeenCalledWith(expect.objectContaining({ proxyRules: 'http://127.0.0.1:45000' }));
    expect(fixture.session.request(`${api}/products`, 'xhr', 1)).toBe(true);
    expect(fixture.session.request(api.replace('http:', 'ws:') + '/events', 'webSocket', 1)).toBe(true);
    expect(fixture.session.request('http://other.localhost:4000/products', 'xhr', 1)).toBe(false);

    const replacing = fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2') }));
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));
    expect(close).toHaveBeenCalledOnce();
    expect(fixture.session.clearedStorage.map((entry) => entry.origin)).toEqual([route('generation-1').origin, api]);
    expect(fixture.session.request(`${api}/products`, 'xhr', 1)).toBe(false);

    held.release();
    await replacing;
    expect(fixture.views).toHaveLength(2);
    expect(fixture.views[1].webContents.loaded).toEqual([`${route('generation-2').origin}/products?view=grid`]);
  });

  it('denies the old route, waits for its workers and does not load a replacement the page no longer shows', async () => {
    const fixture = createFixture({ workerStopTimeoutMs: 1_000, workerPollIntervalMs: 1 });
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const oldView = fixture.views[0];
    fixture.session.workers = { 1: { scope: `${route('generation-1').origin}/worker/` } };
    let workersStopped!: () => void;
    vi.spyOn(fixture.runtime, 'wait').mockImplementationOnce(() => new Promise<void>((resolve) => {
      workersStopped = () => { fixture.session.workers = {}; resolve(); };
    }));

    const replacing = fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2') }));
    await vi.waitFor(() => expect(workersStopped).toBeTypeOf('function'));

    expect(oldView.webContents.closed).toBe(true);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', oldView.webContents.id)).toBe(false);
    expect(fixture.session.closedConnections).toBe(2);
    expect(fixture.session.clearedStorage).toEqual([
      {
        origin: route('generation-1').origin,
        storages: [
          'cookies',
          'filesystem',
          'indexdb',
          'localstorage',
          'serviceworkers',
          'cachestorage'
        ]
      }
    ]);
    expect(fixture.session.cacheClears).toBe(1);
    // The replacement is not asked of the host while the old route's workers run.
    expect(fixture.routeRequests).toHaveLength(1);

    fixture.host.hide({ designId: 'design-1', requestId: 3 });
    workersStopped();
    await replacing;
    expect(fixture.views).toHaveLength(1);
    expect(fixture.routeRequests).toHaveLength(1);
    expect(fixture.session.request(route('generation-2').url, 'mainFrame', oldView.webContents.id)).toBe(false);
  });

  it('does not create a first canvas for a Design the page moved away from while it loaded', async () => {
    const closed: string[] = [];
    const held = holdRevision(identity('generation-1').revision, leased(closed));
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    const first = showFirst(fixture);
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(1));

    const second = designTwo();
    await fixture.host.show(showRequest({ designId: 'design-2', target: second, requestId: 1 }));
    held.release();
    await first;

    // Only the selected Design has a view: none was made in the background Design's partition.
    expect(fixture.viewOptions.every((options) => options.session !== fixture.session)).toBe(true);
    expect(fixture.views.map((view) => view.webContents.loaded)).toEqual([[resolvedRoute(second).url]]);
    expect(fixture.window.added).toEqual([fixture.views[0]]);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', 1)).toBe(false);
    expect(closed).toEqual([identity('generation-1').revision]);
  });

  it('attaches a first canvas when its bounds arrive while it loads', async () => {
    const held = holdRevision(identity('generation-1').revision);
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    const first = fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 0, y: 0, width: 50, height: 50 }
    }));
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(1));

    await fixture.host.show(showRequest({
      requestId: 2, bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));
    expect(fixture.views).toHaveLength(0);
    held.release();
    await first;

    expect(fixture.views[0].webContents.loaded).toEqual([route('generation-1').url]);
    expect(fixture.views[0].bounds).toEqual({ x: 20, y: 40, width: 200, height: 160 });
    expect(fixture.window.added).toEqual([fixture.views[0]]);
  });

  it('stays denied when service-worker cleanup cannot finish', async () => {
    const fixture = createFixture({ workerStopTimeoutMs: 2, workerPollIntervalMs: 1 });
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    fixture.session.workers = {
      1: { scope: `${route('generation-1').origin}/worker/` }
    };

    await expect(
      fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2') }))
    ).rejects.toThrow('service-worker cleanup timed out');
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', 1)).toBe(false);
    expect(fixture.views[0].webContents.closed).toBe(true);
    expect(fixture.events).toContainEqual(
      expect.objectContaining({
        type: 'load-failed',
        generationId: 'generation-2'
      })
    );
    // Nothing of the new revision is resolved or loaded while the old route's workers run.
    expect(fixture.routeRequests).toHaveLength(1);
    expect(fixture.views).toHaveLength(1);

    fixture.session.workers = {};
    await fixture.host.show(showRequest({ requestId: 3, target: identity('generation-2') }));
    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-2').url]);
  });

  it('applies the latest renderer bounds after a reload', async () => {
    const held = holdRevision(identity('generation-2').revision);
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const reloading = fixture.host.show(showRequest({
      requestId: 2, target: identity('generation-2'), bounds: { x: 5, y: 10, width: 80, height: 60 }
    }));
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));

    await fixture.host.show(showRequest({
      requestId: 3, target: identity('generation-2'), bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));

    expect(fixture.views).toHaveLength(1);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', 1)).toBe(false);
    held.release();
    await reloading;
    expect(fixture.views).toHaveLength(2);
    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-2').url]);
    expect(fixture.views.at(-1)?.bounds).toEqual({ x: 20, y: 40, width: 200, height: 160 });
    expect(fixture.window.added.at(-1)).toBe(fixture.views.at(-1));
  });

  it('reloads afresh when the same generation and route move from the candidate to the published revision', async () => {
    const candidate = 'http://candidate-design.localhost:4000';
    const ready = 'http://ready-design.localhost:4000';
    const fixture = createFixture({}, async (input) => {
      const origin = input.revision === designCanvasRevision('generation-2', true) ? ready : candidate;
      return { ...resolvedRoute(input), url: `${origin}/`, origin };
    });
    fixture.host.attachWindow(fixture.window);
    await fixture.host.show(showRequest({ requestId: 1, target: identity('generation-2') }));
    const candidateView = fixture.views[0];
    expect(candidateView.webContents.loaded).toEqual([`${candidate}/`]);
    candidateView.webContents.openWindow?.({ url: 'https://old.example.com/docs' });
    candidateView.webContents.openWindow?.({ url: 'https://example.com/docs' });
    const [older, latest] = fixture.events.flatMap((event) =>
      event.type === 'external-link-requested' ? [event.pendingId] : []
    );

    await fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2', true) }));

    expect(candidateView.webContents.closed).toBe(true);
    expect(fixture.window.removed).toContain(candidateView);
    expect(fixture.session.clearedStorage).toContainEqual(
      expect.objectContaining({ origin: candidate })
    );
    expect(fixture.routeRequests.at(-1)).toEqual(identity('generation-2', true));
    expect(fixture.views).toHaveLength(2);
    expect(fixture.views[1].webContents.loaded).toEqual([`${ready}/`]);
    expect(fixture.views[1].visible).toBe(true);
    expect(fixture.session.request(`${candidate}/app.js`, 'script', fixture.views[1].webContents.id)).toBe(false);
    expect(fixture.session.request(`${ready}/app.js`, 'script', fixture.views[1].webContents.id)).toBe(true);
    // Only the newest link the Design asked to open survives the reload.
    await expect(fixture.host.approveExternal({ designId: 'design-1', pendingId: older })).resolves.toBe(false);
    await expect(fixture.host.approveExternal({ designId: 'design-1', pendingId: latest })).resolves.toBe(true);
    expect(fixture.externalUrls).toEqual(['https://example.com/docs']);
  });

  it('loads only the newest revision the page asks for while a reload waits, releasing the superseded lease', async () => {
    const closed: string[] = [];
    const held = holdRevision(identity('generation-2').revision, leased(closed));
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const reloading = fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2') }));
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));

    await fixture.host.show(showRequest({
      requestId: 3, target: identity('generation-2', true), bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));
    held.release();
    await reloading;

    expect(fixture.views.map((view) => view.webContents.loaded)).toEqual([
      [route('generation-1').url],
      [route('generation-2', true).url]
    ]);
    expect(closed).toContain(identity('generation-2').revision);
    expect(fixture.routeRequests.map((request) => request.revision)).toEqual([
      identity('generation-1').revision,
      identity('generation-2').revision,
      identity('generation-2', true).revision
    ]);
    expect(fixture.views[1].visible).toBe(true);
    expect(fixture.views[1].bounds).toEqual({ x: 20, y: 40, width: 200, height: 160 });
  });

  it('does not attach a queued canvas after a newer renderer hide request', async () => {
    const closed: string[] = [];
    const held = holdRevision(identity('generation-2').revision, leased(closed));
    const fixture = createFixture({}, held.resolve);
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const reloading = fixture.host.show(showRequest({ requestId: 2, target: identity('generation-2') }));
    await vi.waitFor(() => expect(fixture.routeRequests).toHaveLength(2));

    await fixture.host.show(showRequest({
      requestId: 3, target: identity('generation-2'), bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));
    fixture.host.hide({ designId: 'design-1', requestId: 4 });
    held.release();
    await reloading;

    expect(fixture.views).toHaveLength(1);
    expect(fixture.views[0].webContents.closed).toBe(true);
    expect(fixture.session.request(route('generation-2').url, 'mainFrame', 1)).toBe(false);
    expect(fixture.window.added).toHaveLength(1);
    expect(closed).toContain(identity('generation-2').revision);
  });

  // The canvas takes no address but a loopback one from this computer's host.
  it.each<[string, (input: DesignCanvasRouteIdentity) => DesignCanvasHeldRoute]>([
    ['another machine over https', (input) => ({ ...resolvedRoute(input), url: 'https://preview.example.com/', origin: 'https://preview.example.com' })],
    ['another machine over http', (input) => ({ ...resolvedRoute(input), url: 'http://preview.example.com/', origin: 'http://preview.example.com' })],
    ['loopback over https', (input) => ({ ...resolvedRoute(input), url: 'https://app.preview.localhost/', origin: 'https://app.preview.localhost' })],
    ['credentials', (input) => ({ ...resolvedRoute(input), url: 'http://person:secret@127.0.0.1:4000/', origin: 'http://127.0.0.1:4000' })]
  ])('refuses a route on %s and releases its lease', async (_case, answer) => {
    const close = vi.fn(async () => undefined);
    const fixture = createFixture({}, async (input) => ({ ...answer(input), networkLease: { proxyUrl: 'http://127.0.0.1:9', close } }));
    fixture.host.attachWindow(fixture.window);

    await expect(fixture.host.show(showRequest({ requestId: 1 }))).rejects.toThrow('unsafe');

    expect(fixture.views).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('destroys and denies the previous Design when another Design is shown', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const firstView = fixture.views[0];
    const second = designTwo();

    await fixture.host.show(showRequest({
      designId: 'design-2', target: second, requestId: 2,
      bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));

    expect(firstView.webContents.closed).toBe(true);
    expect(firstView.visible).toBe(false);
    expect(fixture.window.removed).toContain(firstView);
    expect(fixture.sessions[0].request(route('generation-1').url, 'mainFrame', firstView.webContents.id)).toBe(false);
    expect(fixture.views[1].webContents.loaded).toEqual([resolvedRoute(second).url]);
    expect(fixture.views[1].visible).toBe(true);
    expect(fixture.sessions[1].request(resolvedRoute(second).url, 'mainFrame', fixture.views[1].webContents.id)).toBe(true);
  });

  it('keeps the newest bounds when renderer show requests overlap activation', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);

    const firstShow = fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 5, y: 10, width: 80, height: 60 }
    }));
    await fixture.host.show(showRequest({
      requestId: 2, bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));
    await firstShow;

    expect(fixture.views).toHaveLength(1);
    expect(fixture.views[0].bounds).toEqual({ x: 20, y: 40, width: 200, height: 160 });
    expect(fixture.window.added).toEqual([fixture.views[0]]);
  });

  it('keeps new renderer bounds when a reset reuses the request sequence', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);

    const oldRendererShow = fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 5, y: 10, width: 80, height: 60 }
    }));
    fixture.window.listeners.get('did-start-navigation')?.();
    await fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 10, y: 20, width: 100, height: 80 }
    }));
    await oldRendererShow;

    expect(fixture.views).toHaveLength(1);
    expect(fixture.views[0].bounds).toEqual({ x: 20, y: 40, width: 200, height: 160 });
    expect(fixture.window.added).toEqual([fixture.views[0]]);
  });

  it('denies navigation and opens an approved HTTPS destination by pending ID', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const contents = fixture.views[0].webContents;

    const navigation = {
      preventDefault: vi.fn(),
      url: 'file:///tmp/private',
      isMainFrame: true
    };
    contents.navigate?.(navigation);
    expect(navigation.preventDefault).toHaveBeenCalledOnce();

    expect(contents.openWindow?.({ url: 'https://old.example.com/docs' })).toEqual({ action: 'deny' });
    const firstRequest = fixture.events.find((event) => event.type === 'external-link-requested');
    expect(contents.openWindow?.({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    const requested = fixture.events.at(-1);
    expect(requested).toMatchObject({ destinationHost: 'example.com' });
    if (
      !firstRequest || firstRequest.type !== 'external-link-requested' ||
      !requested || requested.type !== 'external-link-requested'
    ) {
      throw new Error('missing event');
    }
    fixture.host.hide({ designId: 'design-1', requestId: 2 });
    expect(contents.closed).toBe(true);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', contents.id)).toBe(false);
    await expect(
      fixture.host.approveExternal({ designId: 'design-1', pendingId: firstRequest.pendingId })
    ).resolves.toBe(false);
    await expect(
      fixture.host.approveExternal({ designId: 'design-1', pendingId: requested.pendingId })
    ).resolves.toBe(true);
    expect(fixture.externalUrls).toEqual(['https://example.com/docs']);
  });

  it('uses the current Electron frame-navigation event and hides an exited generation', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const view = fixture.views[0];
    const navigation = {
      preventDefault: vi.fn(),
      url: 'https://example.com/from-frame',
      isMainFrame: true
    };

    expect(() => view.webContents.frameNavigate?.(navigation)).not.toThrow();
    expect(navigation.preventDefault).toHaveBeenCalledOnce();
    expect(fixture.events).toContainEqual(
      expect.objectContaining({
        type: 'external-link-requested',
        destinationHost: 'example.com'
      })
    );

    fixture.host.handleGenerationUnavailable('generation-1');
    expect(view.visible).toBe(false);
    expect(view.webContents.closed).toBe(true);
    expect(
      fixture.session.request(route('generation-1').url, 'mainFrame', view.webContents.id)
    ).toBe(false);
  });

  it('destroys and denies a view with invalid bounds', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const view = fixture.views[0];

    await fixture.host.show(showRequest({
      requestId: 2, bounds: { x: Number.NaN, y: 0, width: 10, height: 10 }
    }));
    expect(view.visible).toBe(false);
    expect(view.webContents.closed).toBe(true);
    expect(fixture.session.request(route('generation-1').url, 'mainFrame', view.webContents.id)).toBe(false);
    await fixture.host.show(showRequest({
      requestId: 1, bounds: { x: 0, y: 0, width: 50, height: 50 }
    }));
    expect(view.visible).toBe(false);

    fixture.window.close();
    expect(view.webContents.closed).toBe(true);
  });

  it('accepts a fresh request sequence after a window is reopened', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await fixture.host.show(showRequest({ requestId: 20 }));
    fixture.window.close();

    const reopened = new FakeWindow();
    fixture.host.attachWindow(reopened);
    await fixture.host.show(showRequest({ requestId: 0 }));

    expect(fixture.views.at(-1)?.webContents.loaded).toEqual([route('generation-1').url]);
    expect(reopened.added).toEqual([fixture.views.at(-1)]);
  });

  it('detaches after Electron destroys the window', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    const view = fixture.views[0];

    fixture.window.destroyed = true;
    fixture.window.throwOnDestroyedWebContentsAccess = true;

    await expect(fixture.host.detachWindow()).resolves.toBeUndefined();
    expect(view.webContents.closed).toBe(true);
    expect(fixture.session.closedConnections).toBeGreaterThan(0);
  });

  it('releases a deleted Design session after secure cleanup', async () => {
    const fixture = createFixture();
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);

    await fixture.host.close('design-1');

    expect(fixture.views[0].webContents.closed).toBe(true);
    expect(fixture.session.beforeRequest).toBeUndefined();
    expect(fixture.session.checkPermission).toBeUndefined();
    expect(fixture.session.requestPermission).toBeUndefined();
    expect(fixture.session.devicePermission).toBeUndefined();
    expect(fixture.session.download).toBeUndefined();
    expect(
      (fixture.host as unknown as { sessions: Map<string, unknown> }).sessions.size
    ).toBe(0);
  });

  it('keeps a failed session cleanup denied and retryable', async () => {
    const fixture = createFixture({
      workerStopTimeoutMs: 2,
      workerPollIntervalMs: 1
    });
    fixture.host.attachWindow(fixture.window);
    await showFirst(fixture);
    fixture.session.workers = {
      1: { scope: `${route('generation-1').origin}/worker/` }
    };

    await expect(fixture.host.close('design-1')).rejects.toThrow(
      'service-worker cleanup timed out'
    );
    expect(fixture.session.beforeRequest).toBeDefined();
    expect(
      fixture.session.request(route('generation-1').url, 'mainFrame', 1)
    ).toBe(false);
    expect(
      (fixture.host as unknown as { sessions: Map<string, unknown> }).sessions.size
    ).toBe(1);

    fixture.session.workers = {};
    await fixture.host.close('design-1');
    expect(
      (fixture.host as unknown as { sessions: Map<string, unknown> }).sessions.size
    ).toBe(0);
  });
});

describe('normalizeDesignCanvasBounds', () => {
  it('scales, rounds, and clamps renderer CSS bounds', () => {
    expect(
      normalizeDesignCanvasBounds(
        { x: -4.4, y: 2.2, width: 100.3, height: 40.2 },
        1.5,
        { width: 120, height: 80 }
      )
    ).toEqual({ x: 0, y: 3, width: 120, height: 61 });
    expect(
      normalizeDesignCanvasBounds(
        { x: 500, y: 500, width: 20, height: 20 },
        1,
        { width: 100, height: 100 }
      )
    ).toBeUndefined();
  });
});

type RouteAnswer = (input: DesignCanvasRouteIdentity) => Promise<DesignCanvasHeldRoute>;

/** The canvas revision of a generation: its candidate, or the same generation once published. */
function identity(generationId: string, published = false): DesignCanvasRouteIdentity {
  return {
    taskId: 'design-1',
    generationId,
    routeId: 'app',
    revision: designCanvasRevision(generationId, published)
  };
}

function designTwo(): DesignCanvasRouteIdentity {
  return {
    taskId: 'design-2',
    generationId: 'generation-2',
    routeId: 'app',
    revision: designCanvasRevision('generation-2', false)
  };
}

function route(generationId: string, published = false): DesignCanvasHeldRoute {
  return resolvedRoute(identity(generationId, published));
}

/** This computer's route for a revision; each revision has its own address to tell loads apart. */
function resolvedRoute(input: DesignCanvasRouteIdentity): DesignCanvasHeldRoute {
  const origin = `http://${input.routeId}.${input.taskId}.preview.localhost:4000`;
  return {
    taskId: input.taskId,
    generationId: input.generationId,
    routeId: input.routeId,
    revision: input.revision,
    url: `${origin}/?revision=${input.revision}`,
    origin
  };
}

function leased(closed: string[]): RouteAnswer {
  return async (input) => ({
    ...resolvedRoute(input),
    networkLease: { proxyUrl: 'http://127.0.0.1:9', close: async () => { closed.push(input.revision); } }
  });
}

/** A host whose answer for one revision waits until the test releases it, as a slow host's would. */
function holdRevision(revision: string, answer: RouteAnswer = async (input) => resolvedRoute(input)) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const resolve: RouteAnswer = async (input) => {
    if (input.revision === revision) await released;
    return answer(input);
  };
  return { resolve, release: () => release() };
}

function showRequest(input: {
  requestId: number;
  target?: DesignCanvasRouteIdentity;
  bounds?: DesignCanvasBounds;
  designId?: string;
}): DesignCanvasShowInput {
  return {
    designId: input.designId ?? 'design-1',
    ...(input.target ?? identity('generation-1')),
    requestId: input.requestId,
    bounds: input.bounds ?? { x: 0, y: 0, width: 100, height: 100 }
  };
}

async function showFirst(fixture: ReturnType<typeof createFixture>, requestId = 1): Promise<void> {
  await fixture.host.show(showRequest({ requestId }));
}

function createFixture(
  timing: { workerStopTimeoutMs?: number; workerPollIntervalMs?: number } = {},
  resolveRoute: RouteAnswer = async (input) => resolvedRoute(input)
) {
  const partitions: string[] = [];
  const viewOptions: Array<Record<string, unknown>> = [];
  const views: FakeView[] = [];
  const events: DesignCanvasHostEvent[] = [];
  const externalUrls: string[] = [];
  const routeRequests: DesignCanvasRouteIdentity[] = [];
  const session = new FakeSession();
  const sessions = [session];
  const window = new FakeWindow();
  let now = 1_000;
  const runtime: DesignCanvasRuntime = {
    sessionForPartition(partition) {
      partitions.push(partition);
      if (partitions.length === 1) return session as never;
      const next = new FakeSession();
      sessions.push(next);
      return next as never;
    },
    createView(options) {
      viewOptions.push(options.webPreferences as unknown as Record<string, unknown>);
      const view = new FakeView(views.length + 1);
      views.push(view);
      return view as never;
    },
    async openExternal(url) { externalUrls.push(url); },
    async wait(milliseconds) { now += milliseconds; },
    now() { return now; }
  };
  const host = new DesignCanvasHost({
    runtime,
    resolveRoute: (input) => {
      routeRequests.push(input);
      return resolveRoute(input);
    },
    emit(event) { events.push(event); },
    ...timing
  });
  return {
    host, runtime, session, sessions, window, partitions, viewOptions, views, events, externalUrls, routeRequests
  };
}

class FakeSession {
  beforeRequest?: (
    details: { url: string; resourceType?: string; webContentsId?: number },
    callback: (result: { cancel: boolean }) => void
  ) => void;
  checkPermission?: () => boolean;
  requestPermission?: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void;
  devicePermission?: () => boolean;
  download?: (event: { preventDefault(): void }) => void;
  closedConnections = 0;
  clearedStorage: Array<{ origin: string; storages: string[] }> = [];
  cacheClears = 0;
  workers: Record<number, { scope?: string; scriptURL?: string }> = {};
  webRequest = {
    onBeforeRequest: (
      _filter: { urls: string[] },
      listener: FakeSession['beforeRequest'] | null
    ) => { this.beforeRequest = listener ?? undefined; }
  };
  serviceWorkers = { getAllRunning: () => this.workers };
  setPermissionCheckHandler(handler: (() => boolean) | null) {
    this.checkPermission = handler ?? undefined;
  }
  setPermissionRequestHandler(handler: FakeSession['requestPermission'] | null) {
    this.requestPermission = handler ?? undefined;
  }
  setDevicePermissionHandler(handler: (() => boolean) | null) {
    this.devicePermission = handler ?? undefined;
  }
  on(_event: 'will-download', listener: FakeSession['download']) { this.download = listener; }
  off(_event: 'will-download', listener: FakeSession['download']) {
    if (this.download === listener) this.download = undefined;
  }
  async setProxy(_config: { proxyRules: string; proxyBypassRules: string }) {}
  async closeAllConnections() { this.closedConnections += 1; }
  async clearStorageData(options: { origin: string; storages: string[] }) {
    this.clearedStorage.push(options);
  }
  async clearCache() { this.cacheClears += 1; }
  request(url: string, resourceType: string, webContentsId?: number): boolean {
    let allowed = false;
    this.beforeRequest?.({ url, resourceType, webContentsId }, (result) => {
      allowed = !result.cancel;
    });
    return allowed;
  }
}

class FakeWebContents {
  readonly loaded: string[] = [];
  readonly handlers = new Map<string, (event: FakeNavigationEvent) => void>();
  openWindow?: (details: { url: string }) => { action: 'deny' };
  closed = false;
  constructor(readonly id: number) {}
  isDestroyed() { return this.closed; }
  close() { this.closed = true; }
  async loadURL(url: string) { this.loaded.push(url); }
  reload() { this.loaded.push(this.loaded.at(-1) ?? ''); }
  getURL() { return this.loaded.at(-1) ?? ''; }
  async capturePage() { return { isEmpty: () => !this.loaded.length, toJPEG: () => Buffer.from('picture') }; }
  setWindowOpenHandler(handler: FakeWebContents['openWindow']) { this.openWindow = handler; }
  on(event: string, listener: (event: FakeNavigationEvent) => void) {
    this.handlers.set(event, listener);
  }
  navigate(event: FakeNavigationEvent) {
    this.handlers.get('will-navigate')?.(event);
  }
  frameNavigate(event: FakeNavigationEvent) {
    this.handlers.get('will-frame-navigate')?.(event);
  }
}

interface FakeNavigationEvent {
  preventDefault(): void;
  url: string;
  isMainFrame: boolean;
}

class FakeView {
  readonly webContents: FakeWebContents;
  bounds?: { x: number; y: number; width: number; height: number };
  visible = false;
  constructor(id: number) { this.webContents = new FakeWebContents(id); }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) { this.bounds = bounds; }
  setVisible(visible: boolean) { this.visible = visible; }
}

class FakeWindow {
  readonly added: FakeView[] = [];
  readonly removed: FakeView[] = [];
  readonly listeners = new Map<string, () => void>();
  destroyed = false;
  throwOnDestroyedWebContentsAccess = false;
  contentView = {
    addChildView: (view: FakeView) => { this.added.push(view); },
    removeChildView: (view: FakeView) => { this.removed.push(view); }
  };
  private readonly contents = {
    getZoomFactor: () => 2,
    on: (event: string, listener: () => void) => { this.listeners.set(event, listener); },
    off: (event: string, listener: () => void) => {
      if (this.listeners.get(event) === listener) this.listeners.delete(event);
    }
  };
  get webContents() {
    if (this.destroyed && this.throwOnDestroyedWebContentsAccess) {
      throw new Error('Object has been destroyed');
    }
    return this.contents;
  }
  isDestroyed() { return this.destroyed; }
  getContentBounds() { return { width: 500, height: 400 }; }
  on(event: string, listener: () => void) { this.listeners.set(event, listener); }
  off(event: string, listener: () => void) {
    if (this.listeners.get(event) === listener) this.listeners.delete(event);
  }
  close() {
    this.destroyed = true;
    this.listeners.get('closed')?.();
  }
}
