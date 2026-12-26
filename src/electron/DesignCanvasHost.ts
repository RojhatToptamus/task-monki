import { createHash, randomUUID } from 'node:crypto';
import type {
  DesignCanvasEvent,
  DesignCanvasResolvedRoute,
  DesignCanvasRouteIdentity
} from '../shared/designCanvas';

/** A route as the canvas holds it: its network lease released with `close` (through the host, by lease id). */
export interface DesignCanvasHeldRoute extends Omit<DesignCanvasResolvedRoute, 'networkLease'> {
  networkLease?: { proxyUrl: string; close(): Promise<void> };
}

export interface DesignCanvasBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesignCanvasShowInput extends DesignCanvasRouteIdentity {
  designId: string;
  requestId: number;
  bounds: DesignCanvasBounds;
}

export interface DesignCanvasExternalApprovalInput {
  designId: string;
  pendingId: string;
}

export type DesignCanvasHostEvent = DesignCanvasEvent;

/** A revision the canvas loads in place of the one it shows. */
interface CanvasReload {
  designId: string;
  candidate: DesignCanvasShowInput;
}

interface CanvasRequestDetails {
  url: string;
  resourceType?: string;
  webContentsId?: number;
}

interface CanvasSession {
  setProxy(config: { proxyRules: string; proxyBypassRules: string }): Promise<void>;
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener:
        | ((
            details: CanvasRequestDetails,
            callback: (result: { cancel: boolean }) => void
          ) => void)
        | null
    ): void;
  };
  setPermissionCheckHandler(handler: (() => boolean) | null): void;
  setPermissionRequestHandler(
    handler:
      | ((
          webContents: unknown,
          permission: string,
          callback: (allowed: boolean) => void
        ) => void)
      | null
  ): void;
  setDevicePermissionHandler(handler: (() => boolean) | null): void;
  on(event: 'will-download', listener: (event: { preventDefault(): void }) => void): void;
  off(event: 'will-download', listener: (event: { preventDefault(): void }) => void): void;
  closeAllConnections(): Promise<void>;
  clearStorageData(options: { origin: string; storages: string[] }): Promise<void>;
  clearCache(): Promise<void>;
  serviceWorkers: {
    getAllRunning(): Record<number, { scope?: string; scriptURL?: string }>;
  };
}

interface CanvasNavigationEvent {
  preventDefault(): void;
  url: string;
  isMainFrame: boolean;
}

interface CanvasWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  close(): void;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  capturePage(): Promise<{ isEmpty(): boolean; toJPEG(quality: number): Buffer }>;
  setWindowOpenHandler(
    handler: (details: { url: string }) => { action: 'deny' }
  ): void;
  on(event: 'will-navigate', listener: (event: CanvasNavigationEvent) => void): void;
  on(
    event: 'will-frame-navigate',
    listener: (event: CanvasNavigationEvent) => void
  ): void;
  on(
    event: 'will-redirect',
    listener: (event: CanvasNavigationEvent) => void
  ): void;
}

interface CanvasView {
  readonly webContents: CanvasWebContents;
  setBounds(bounds: DesignCanvasBounds): void;
  setVisible(visible: boolean): void;
}

interface CanvasWindow {
  isDestroyed(): boolean;
  getContentBounds(): { width: number; height: number };
  contentView: {
    addChildView(view: CanvasView): void;
    removeChildView(view: CanvasView): void;
  };
  webContents: {
    getZoomFactor(): number;
    on(event: 'did-start-navigation' | 'render-process-gone', listener: () => void): void;
    off(event: 'did-start-navigation' | 'render-process-gone', listener: () => void): void;
  };
  on(event: 'closed', listener: () => void): void;
  off(event: 'closed', listener: () => void): void;
}

export interface DesignCanvasRuntime {
  sessionForPartition(partition: string): CanvasSession;
  createView(options: {
    webPreferences: {
      session: CanvasSession;
      nodeIntegration: false;
      nodeIntegrationInSubFrames: false;
      nodeIntegrationInWorker: false;
      contextIsolation: true;
      sandbox: true;
      webSecurity: true;
      allowRunningInsecureContent: false;
      navigateOnDragDrop: false;
      webviewTag: false;
      devTools: false;
    };
  }): CanvasView;
  openExternal(url: string): Promise<void>;
  wait(milliseconds: number): Promise<void>;
  now(): number;
}

export interface DesignCanvasHostOptions {
  runtime: DesignCanvasRuntime;
  /** The route of the revision a Design shows, from this computer's host. */
  resolveRoute(identity: DesignCanvasRouteIdentity): Promise<DesignCanvasHeldRoute>;
  emit(event: DesignCanvasHostEvent): void;
  workerStopTimeoutMs?: number;
  workerPollIntervalMs?: number;
  externalApprovalTimeoutMs?: number;
}

interface PendingExternalLink {
  id: string;
  url: string;
  expiresAt: number;
}

interface DesignCanvasSessionState {
  designId: string;
  session: CanvasSession;
  mode: 'DENY_ALL' | 'ALLOW_ROUTES';
  allowedOrigins: Set<string>;
  view?: CanvasView;
  attached: boolean;
  active?: DesignCanvasHeldRoute;
  lastOrigins?: string[];
  requestId: number;
  rendererEpoch: number;
  reloadToken?: string;
  requestedShow?: DesignCanvasShowInput;
  pendingLinks: Map<string, PendingExternalLink>;
  downloadListener(event: { preventDefault(): void }): void;
  closeWork?: Promise<void>;
}

const STORAGE_TYPES = [
  'cookies',
  'filesystem',
  'indexdb',
  'localstorage',
  'serviceworkers',
  'cachestorage'
];

/** Good enough to stand still behind a menu, and quick to make. */
const PICTURE_QUALITY = 85;

/**
 * The isolated native canvas: one in-memory partition per Design, a plain viewer of the
 * revision its host's route serves. A new revision is loaded afresh (`begin`, then `commit`): the
 * network denied, the view destroyed, the last route's storage cleared and its workers stopped,
 * then the new revision resolved through a lease bound to it and loaded.
 */
export class DesignCanvasHost {
  private readonly sessions = new Map<string, DesignCanvasSessionState>();
  private window?: CanvasWindow;
  private rendererEpoch = 0;
  /** The Designs that something of the page lies over now. */
  private readonly covered = new Set<string>();
  // Routes come from this computer's host; while it is not ready, a show waits for it.
  private hostReady = true;
  private readonly onRendererReset = () => {
    this.rendererEpoch += 1;
    this.covered.clear();
    for (const state of this.sessions.values()) {
      state.rendererEpoch = this.rendererEpoch;
      state.requestId = -1;
      this.deactivateCanvas(state, false);
      void state.session.closeAllConnections();
    }
  };
  private readonly onWindowClosed = () => {
    void this.detachWindow();
  };

  constructor(private readonly options: DesignCanvasHostOptions) {}

  attachWindow(window: CanvasWindow): void {
    if (this.window === window) return;
    void this.detachWindow();
    this.window = window;
    this.rendererEpoch += 1;
    this.covered.clear();
    for (const state of this.sessions.values()) {
      state.rendererEpoch = this.rendererEpoch;
      state.requestId = -1;
    }
    window.webContents.on('did-start-navigation', this.onRendererReset);
    window.webContents.on('render-process-gone', this.onRendererReset);
    window.on('closed', this.onWindowClosed);
  }

  async detachWindow(): Promise<void> {
    const window = this.window;
    this.window = undefined;
    if (window && !window.isDestroyed()) {
      window.webContents.off('did-start-navigation', this.onRendererReset);
      window.webContents.off('render-process-gone', this.onRendererReset);
      window.off('closed', this.onWindowClosed);
    }
    await Promise.all(
      [...this.sessions.values()].map(async (state) => {
        state.reloadToken = undefined;
        this.deactivateCanvas(state, false, window);
        await state.session.closeAllConnections().catch(() => undefined);
      })
    );
  }

  private async begin(input: CanvasReload): Promise<{ commit(): Promise<void> }> {
    validateIdentity(input.candidate);
    const state = this.requireSession(input.designId);
    const token = randomUUID();
    state.reloadToken = token;
    try {
      this.denyNetwork(state);
      this.retainLatestExternalApproval(state);
      await state.session.closeAllConnections();
      this.destroyView(state);
      for (const origin of state.lastOrigins ?? []) await this.clearOrigin(state, origin);
      if (state.reloadToken !== token) {
        throw new Error('Design canvas reload was superseded.');
      }
    } catch (error) {
      if (state.reloadToken === token) {
        state.reloadToken = undefined;
      }
      this.options.emit({
        type: 'load-failed',
        designId: state.designId,
        generationId: input.candidate.generationId,
        reason: boundedError(error)
      });
      throw error;
    }

    const commit = async () => {
      try {
        await this.activateRequestedRoute(state, input.candidate, token);
      } finally {
        if (state.reloadToken === token) {
          state.reloadToken = undefined;
        }
      }
    };
    return { commit };
  }

  async show(input: DesignCanvasShowInput): Promise<void> {
    validateIdentity(input);
    const state = this.requireSession(input.designId);
    if (!this.acceptRequest(state, input.requestId)) return;
    this.deactivateOtherDesigns(input.designId);
    state.requestedShow = input;
    if (state.reloadToken || !this.hostReady) {
      return;
    }
    if (!this.hasActiveView(state, input)) {
      const reload = await this.begin({ designId: input.designId, candidate: input });
      await reload.commit();
      const latest = state.requestedShow;
      if (latest && !this.hasActiveView(state, latest)) {
        await this.show(latest);
      }
      return;
    }
    if (!this.applyBounds(state, input.bounds)) return;
    this.attachView(state);
  }

  hide(input: { designId: string; requestId: number }): void {
    const state = this.sessions.get(input.designId);
    if (!state || !this.acceptRequest(state, input.requestId)) return;
    this.deactivateCanvas(state, true);
    void state.session.closeAllConnections();
  }

  /**
   * What the canvas shows now. The page puts it in the canvas's place before something of its own lies over
   * it, because a native view is always above the page.
   */
  async picture(designId: string): Promise<string | undefined> {
    const view = this.sessions.get(designId)?.view;
    if (!view || view.webContents.isDestroyed()) return undefined;
    const taken = await view.webContents.capturePage();
    return taken.isEmpty() ? undefined : `data:image/jpeg;base64,${taken.toJPEG(PICTURE_QUALITY).toString('base64')}`;
  }

  /** Takes the canvas out of sight, or back into it. Its page goes on, with all that the person did in it. */
  cover({ designId, covered }: { designId: string; covered: boolean }): void {
    if (covered) this.covered.add(designId);
    else this.covered.delete(designId);
    const state = this.sessions.get(designId);
    if (state?.view && state.attached) state.view.setVisible(!covered);
  }

  async refresh(input: {
    designId: string;
    generationId: string;
    requestId: number;
  }): Promise<void> {
    const state = this.sessions.get(input.designId);
    if (
      !state ||
      !this.acceptRequest(state, input.requestId) ||
      state.requestedShow?.generationId !== input.generationId
    ) {
      return;
    }
    if (!this.hostReady) return;
    if (state.reloadToken) {
      throw new Error('The preview is still loading. Try reloading after it finishes.');
    }
    if (!state.view || state.view.webContents.isDestroyed()) {
      await this.show({ ...state.requestedShow, requestId: input.requestId });
      return;
    }
    await this.loadView(state, state.view, state.view.webContents.getURL());
  }

  close(designId: string): Promise<void> {
    const state = this.sessions.get(designId);
    if (!state) return Promise.resolve();
    if (state.closeWork) return state.closeWork;
    const work = (async () => {
      this.deactivateCanvas(state, false);
      await state.session.closeAllConnections();
      for (const origin of state.lastOrigins ?? []) await this.clearOrigin(state, origin);
      state.active = undefined;
      state.reloadToken = undefined;
      state.pendingLinks.clear();
      this.releaseSessionHandlers(state);
      if (this.sessions.get(designId) === state) {
        this.sessions.delete(designId);
      }
    })();
    state.closeWork = work;
    void work.catch(() => {
      if (state.closeWork === work) state.closeWork = undefined;
    });
    return work;
  }

  async approveExternal(input: DesignCanvasExternalApprovalInput): Promise<boolean> {
    const state = this.sessions.get(input.designId);
    const pending = state?.pendingLinks.get(input.pendingId);
    if (!state || !pending) return false;
    state.pendingLinks.delete(input.pendingId);
    if (pending.expiresAt < this.options.runtime.now() || !safeExternalUrl(pending.url)) {
      return false;
    }
    await this.options.runtime.openExternal(pending.url);
    return true;
  }

  handleGenerationUnavailable(generationId: string): void {
    for (const state of this.sessions.values()) {
      if (state.active?.generationId !== generationId) continue;
      this.deactivateCanvas(state, true);
      void state.session.closeAllConnections();
    }
  }

  /**
   * This computer's host stopped: its routes, their network leases and any reload under way went
   * with it. Each canvas hides and its network is denied; what the page asked to show is kept.
   */
  hostStopped(): void {
    this.hostReady = false;
    for (const state of this.sessions.values()) {
      state.reloadToken = undefined;
      state.active = undefined;
      state.mode = 'DENY_ALL';
      state.allowedOrigins.clear();
      this.destroyView(state);
      void state.session.closeAllConnections();
    }
  }

  /** This computer's host is ready again: each canvas the page still asks for is shown from it, afresh. */
  async hostStarted(): Promise<void> {
    this.hostReady = true;
    await Promise.all([...this.sessions.values()].map(async (state) => {
      const requested = state.requestedShow;
      if (!requested || state.reloadToken) return;
      // The latest request the page made for it, as a refresh during the restart may be newer.
      await this.show({ ...requested, requestId: state.requestId }).catch((error: unknown) => {
        this.options.emit({ type: 'load-failed', designId: state.designId, generationId: requested.generationId, reason: boundedError(error) });
      });
    }));
  }

  async shutdown(): Promise<void> {
    await this.detachWindow();
    await Promise.all([...this.sessions.keys()].map((designId) => this.close(designId)));
    this.sessions.clear();
  }

  private requireSession(designId: string): DesignCanvasSessionState {
    const existing = this.sessions.get(designId);
    if (existing?.closeWork) {
      throw new Error('The Design canvas session is closing.');
    }
    if (existing) return existing;
    const session = this.options.runtime.sessionForPartition(partitionFor(designId));
    const downloadListener = (event: { preventDefault(): void }) =>
      event.preventDefault();
    const state: DesignCanvasSessionState = {
      designId,
      session,
      mode: 'DENY_ALL',
      allowedOrigins: new Set(),
      attached: false,
      requestId: -1,
      rendererEpoch: this.rendererEpoch,
      pendingLinks: new Map(),
      downloadListener
    };
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      callback({ cancel: !this.allowRequest(state, details) });
    });
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setDevicePermissionHandler(() => false);
    session.on('will-download', downloadListener);
    this.sessions.set(designId, state);
    return state;
  }

  private releaseSessionHandlers(state: DesignCanvasSessionState): void {
    state.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, null);
    state.session.setPermissionCheckHandler(null);
    state.session.setPermissionRequestHandler(null);
    state.session.setDevicePermissionHandler(null);
    state.session.off('will-download', state.downloadListener);
  }

  private async activateRoute(
    state: DesignCanvasSessionState,
    route: DesignCanvasHeldRoute,
    token: string
  ): Promise<void> {
    validateResolvedRoute(route);
    this.destroyView(state);
    await state.active?.networkLease?.close();
    if (route.networkLease) await state.session.setProxy({ proxyRules: route.networkLease.proxyUrl, proxyBypassRules: '<-loopback>' });
    // A reload superseded while it waited, as when its host stopped, installs nothing.
    this.assertReload(state, token);
    state.allowedOrigins = new Set((route.allowedOrigins ?? [route.origin]).flatMap((origin) => [...routeNetworkOrigins(origin)]));
    state.mode = 'ALLOW_ROUTES';
    state.active = route;
    state.lastOrigins = route.allowedOrigins ?? [route.origin];
    const view = this.options.runtime.createView({
      webPreferences: {
        session: state.session,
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
      }
    });
    state.view = view;
    this.hardenView(state, view);
    await this.loadView(state, view, route.url);
  }

  private async loadView(
    state: DesignCanvasSessionState,
    view: CanvasView,
    url: string
  ): Promise<void> {
    const expectedGeneration = state.active!.generationId;
    await view.webContents.loadURL(url).catch((error: unknown) => {
      if (state.view !== view || state.active?.generationId !== expectedGeneration) {
        return;
      }
      this.denyNetwork(state);
      this.destroyView(state);
      this.options.emit({
        type: 'load-failed',
        designId: state.designId,
        generationId: expectedGeneration,
        reason: boundedError(error)
      });
      throw error;
    });
  }

  private hardenView(state: DesignCanvasSessionState, view: CanvasView): void {
    const handleNavigation = (
      event: CanvasNavigationEvent,
      candidate: string,
      isMainFrame = true
    ) => {
      if (this.isAllowedFrameNavigation(state, view, candidate, isMainFrame)) return;
      event.preventDefault();
      if (isMainFrame) this.createExternalRequest(state, candidate);
    };
    view.webContents.on('will-navigate', (event) =>
      handleNavigation(event, event.url, event.isMainFrame)
    );
    view.webContents.on('will-frame-navigate', (event) =>
      handleNavigation(event, event.url, event.isMainFrame)
    );
    view.webContents.on('will-redirect', (event) =>
      handleNavigation(event, event.url, event.isMainFrame)
    );
    view.webContents.setWindowOpenHandler(({ url }) => {
      this.createExternalRequest(state, url);
      return { action: 'deny' };
    });
  }

  private createExternalRequest(state: DesignCanvasSessionState, candidate: string): void {
    if (!safeExternalUrl(candidate)) return;
    const parsed = new URL(candidate);
    const id = randomUUID();
    state.pendingLinks.set(id, {
      id,
      url: candidate,
      expiresAt:
        this.options.runtime.now() + (this.options.externalApprovalTimeoutMs ?? 60_000)
    });
    this.prunePendingLinks(state);
    this.options.emit({
      type: 'external-link-requested',
      designId: state.designId,
      pendingId: id,
      destinationHost: parsed.host
    });
  }

  private isAllowedFrameNavigation(
    state: DesignCanvasSessionState,
    view: CanvasView,
    candidate: string,
    isMainFrame: boolean
  ): boolean {
    if (!isMainFrame || state.view !== view || state.mode !== 'ALLOW_ROUTES') return false;
    const parsed = parseUrl(candidate);
    return Boolean(parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && state.allowedOrigins.has(parsed.origin));
  }

  private allowRequest(state: DesignCanvasSessionState, details: CanvasRequestDetails): boolean {
    if (state.mode !== 'ALLOW_ROUTES') return false;
    const frameRequest = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    const parsed = parseUrl(details.url);
    if (!parsed) return false;
    if (['http:', 'ws:', 'https:', 'wss:'].includes(parsed.protocol)) {
      return state.allowedOrigins.has(parsed.origin);
    }
    if ((parsed.protocol === 'data:' || parsed.protocol === 'blob:') && !frameRequest) {
      return details.webContentsId === state.view?.webContents.id;
    }
    return false;
  }

  private async clearOrigin(state: DesignCanvasSessionState, origin: string): Promise<void> {
    await state.session.clearStorageData({ origin, storages: STORAGE_TYPES });
    await state.session.clearCache();
    const timeout = this.options.workerStopTimeoutMs ?? 2_000;
    const interval = this.options.workerPollIntervalMs ?? 25;
    const deadline = this.options.runtime.now() + timeout;
    while (runningWorkerForOrigin(state.session, origin)) {
      if (this.options.runtime.now() >= deadline) {
        throw new Error('Design canvas service-worker cleanup timed out.');
      }
      await this.options.runtime.wait(interval);
    }
  }

  private async activateRequestedRoute(
    state: DesignCanvasSessionState,
    identity: DesignCanvasShowInput,
    token: string
  ): Promise<void> {
    this.assertReload(state, token);
    if (!this.requestedShowFor(state, identity)) return;
    const route = await this.options.resolveRoute({
      taskId: identity.taskId, generationId: identity.generationId, routeId: identity.routeId, revision: identity.revision
    });
    if (state.reloadToken !== token || !this.requestedShowFor(state, identity)) {
      await route.networkLease?.close();
      this.assertReload(state, token);
      return;
    }
    try { await this.activateRoute(state, route, token); }
    catch (error) { await route.networkLease?.close(); throw error; }
    this.assertReload(state, token);
    const requested = this.requestedShowFor(state, identity);
    if (!requested || !state.view || state.view.webContents.isDestroyed()) {
      this.denyNetwork(state);
      this.destroyView(state);
      return;
    }
    if (!this.applyBounds(state, requested.bounds)) return;
    this.attachView(state);
  }

  private requestedShowFor(
    state: DesignCanvasSessionState,
    identity: DesignCanvasShowInput
  ): DesignCanvasShowInput | undefined {
    const requested = state.requestedShow;
    return requested &&
      requested.taskId === identity.taskId &&
      requested.generationId === identity.generationId &&
      requested.routeId === identity.routeId &&
      requested.revision === identity.revision
      ? requested
      : undefined;
  }

  private hasActiveView(
    state: DesignCanvasSessionState,
    requested: DesignCanvasShowInput
  ): boolean {
    return Boolean(
      state.view &&
      !state.view.webContents.isDestroyed() &&
      state.active?.taskId === requested.taskId &&
      state.active.generationId === requested.generationId &&
      state.active.routeId === requested.routeId &&
      state.active.revision === requested.revision
    );
  }

  private deactivateOtherDesigns(selectedDesignId: string): void {
    for (const state of this.sessions.values()) {
      if (
        state.designId === selectedDesignId ||
        (!state.requestedShow && !state.view && state.mode === 'DENY_ALL')
      ) {
        continue;
      }
      this.deactivateCanvas(state, true);
      void state.session.closeAllConnections();
    }
  }

  private deactivateCanvas(
    state: DesignCanvasSessionState,
    preserveExternalApproval: boolean,
    ownerWindow = this.window
  ): void {
    state.requestedShow = undefined;
    this.denyNetwork(state);
    if (preserveExternalApproval) this.retainLatestExternalApproval(state);
    else state.pendingLinks.clear();
    this.destroyView(state, ownerWindow);
  }

  private denyNetwork(state: DesignCanvasSessionState): void {
    state.mode = 'DENY_ALL';
    state.allowedOrigins.clear();
    void state.active?.networkLease?.close().catch(() => undefined);
  }

  private retainLatestExternalApproval(state: DesignCanvasSessionState): void {
    this.prunePendingLinks(state);
    const latest = [...state.pendingLinks.entries()].at(-1);
    state.pendingLinks.clear();
    if (latest) state.pendingLinks.set(latest[0], latest[1]);
  }

  private assertReload(state: DesignCanvasSessionState, token: string): void {
    if (state.reloadToken !== token) throw new Error('Design canvas reload was superseded.');
  }

  private acceptRequest(state: DesignCanvasSessionState, requestId: number): boolean {
    if (!Number.isSafeInteger(requestId) || requestId < 0) return false;
    if (state.rendererEpoch !== this.rendererEpoch) return false;
    if (requestId < state.requestId) return false;
    state.requestId = requestId;
    return true;
  }

  private applyBounds(state: DesignCanvasSessionState, bounds: DesignCanvasBounds): boolean {
    const window = this.window;
    if (!window || window.isDestroyed() || !state.view) {
      this.deactivateCanvas(state, true);
      void state.session.closeAllConnections();
      return false;
    }
    const normalized = normalizeBounds(
      bounds,
      window.webContents.getZoomFactor(),
      window.getContentBounds()
    );
    if (!normalized) {
      this.deactivateCanvas(state, true);
      void state.session.closeAllConnections();
      return false;
    }
    state.view.setBounds(normalized);
    return true;
  }

  private attachView(state: DesignCanvasSessionState): void {
    const window = this.window;
    if (!window || window.isDestroyed() || !state.view) return;
    if (!state.attached) {
      window.contentView.addChildView(state.view);
      state.attached = true;
    }
    state.view.setVisible(!this.covered.has(state.designId));
  }

  private destroyView(state: DesignCanvasSessionState, ownerWindow = this.window): void {
    const view = state.view;
    if (!view) return;
    view.setVisible(false);
    if (state.attached && ownerWindow && !ownerWindow.isDestroyed()) {
      ownerWindow.contentView.removeChildView(view);
    }
    state.attached = false;
    state.view = undefined;
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  private prunePendingLinks(state: DesignCanvasSessionState): void {
    const now = this.options.runtime.now();
    for (const [id, pending] of state.pendingLinks) {
      if (pending.expiresAt < now) state.pendingLinks.delete(id);
    }
    while (state.pendingLinks.size > 16) {
      const first = state.pendingLinks.keys().next().value as string | undefined;
      if (!first) break;
      state.pendingLinks.delete(first);
    }
  }
}

export function normalizeDesignCanvasBounds(
  bounds: DesignCanvasBounds,
  zoomFactor: number,
  contentBounds: { width: number; height: number }
): DesignCanvasBounds | undefined {
  return normalizeBounds(bounds, zoomFactor, contentBounds);
}

function normalizeBounds(
  bounds: DesignCanvasBounds,
  zoomFactor: number,
  contentBounds: { width: number; height: number }
): DesignCanvasBounds | undefined {
  const values = [bounds.x, bounds.y, bounds.width, bounds.height];
  if (
    values.some((value) => !Number.isFinite(value)) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    !Number.isFinite(zoomFactor) ||
    zoomFactor <= 0 ||
    contentBounds.width <= 0 ||
    contentBounds.height <= 0
  ) {
    return;
  }
  const left = bounds.x * zoomFactor;
  const top = bounds.y * zoomFactor;
  const right = (bounds.x + bounds.width) * zoomFactor;
  const bottom = (bounds.y + bounds.height) * zoomFactor;
  if (right <= 0 || bottom <= 0 || left >= contentBounds.width || top >= contentBounds.height) {
    return;
  }
  const x = Math.max(0, Math.round(left));
  const y = Math.max(0, Math.round(top));
  const boundedRight = Math.min(contentBounds.width, Math.round(right));
  const boundedBottom = Math.min(contentBounds.height, Math.round(bottom));
  if (boundedRight <= x || boundedBottom <= y) return;
  return { x, y, width: boundedRight - x, height: boundedBottom - y };
}

function validateIdentity(identity: DesignCanvasRouteIdentity): void {
  for (const value of [identity.taskId, identity.generationId, identity.routeId, identity.revision]) {
    if (!value || value.length > 256 || value.includes('\0')) {
      throw new Error('Design canvas route identity is invalid.');
    }
  }
}

/** A route is plain http on loopback, reached through its network lease. */
function validateResolvedRoute(route: DesignCanvasHeldRoute): void {
  validateIdentity(route);
  const parsed = parseUrl(route.url);
  const loopback = Boolean(parsed && (parsed.hostname === '127.0.0.1' || parsed.hostname.endsWith('.localhost')));
  if (
    !parsed ||
    parsed.origin !== route.origin ||
    parsed.username ||
    parsed.password ||
    parsed.protocol !== 'http:' ||
    !loopback
  ) {
    throw new Error('Resolved Design canvas route is unsafe.');
  }
}

function routeNetworkOrigins(origin: string): Set<string> {
  const websocket = new URL(origin);
  websocket.protocol = 'ws:';
  return new Set([origin, websocket.origin]);
}

function runningWorkerForOrigin(session: CanvasSession, origin: string): boolean {
  return Object.values(session.serviceWorkers.getAllRunning()).some((worker) => {
    for (const candidate of [worker.scope, worker.scriptURL]) {
      const parsed = candidate ? parseUrl(candidate) : undefined;
      if (parsed?.origin === origin) return true;
    }
    return false;
  });
}

function partitionFor(designId: string): string {
  const digest = createHash('sha256').update(designId).digest('hex').slice(0, 32);
  return `task-monki-design-${digest}`;
}

function safeExternalUrl(candidate: string): boolean {
  const parsed = parseUrl(candidate);
  return Boolean(parsed && parsed.protocol === 'https:' && !parsed.username && !parsed.password);
}

function parseUrl(candidate: string): URL | undefined {
  try {
    return new URL(candidate);
  } catch {
    return;
  }
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= 500 ? message : `${message.slice(0, 497)}...`;
}
