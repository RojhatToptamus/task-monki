import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  MessageChannelMain,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  screen,
  session,
  shell,
  utilityProcess,
  WebContentsView,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type OpenDialogOptions
} from 'electron';
import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDevSeedProfile } from './devSeedProfile';
import { DEV_SEED_AGENTS_DISABLED_REASON } from '../shared/devSeed';
import { ConnectionKeyVault } from './connectionKeys';
import { createGitHostLinks, gitHostEndpoints } from './gitHostLinks';
import type { TaskManagerAppSettings } from '../shared/agent';
import type { AppUpdateEvent } from '../shared/contracts';
import {
  ATTACHMENT_MAX_CLIPBOARD_IMAGE_PIXELS,
  ATTACHMENT_MAX_IMAGE_BYTES,
  type ClipboardAttachmentImage
} from '../shared/attachments';
import { AttachmentOperationGate } from '../shared/host/attachmentLimits';
import type { DesktopHostConfiguration, HostStatus } from '../shared/host/desktopHost';
import {
  rendererContentSecurityPolicy,
  VITE_REACT_REFRESH_PREAMBLE_SOURCE
} from '../shared/rendererSecurity';
import { buildDesktopCliPath } from './desktopCliPath';
import { getMacDockIconPath } from './dockIcon';
import { HostShellClient } from './hostShellClient';
import { HostSupervisor } from './hostSupervisor';
import { NativeServices } from './nativeServices';
import { desktopSurfaces } from './desktopSurfaces';
import { resolveProviderRuntimeCwd } from './providerRuntimeCwd';
import { ServerLink } from './server/ServerLink';
import { serverPort } from './server/ports';
import { GitHubSteps } from './server/gitHubSteps';
import { ServerList } from './server/serverList';
import { SleepBlocker } from './sleepBlocker';
import { firstWindowSize, firstZoomFactor, getMacTrafficLightPosition, getMainWindowChromeOptions, getTitleBarOverlay, smallestWindowSize } from './windowChrome';
import type { WindowChromeColors } from '../shared/shell';
import { shouldCreateWindowOnActivate } from './windowLifecycle';
import { SoftwareUpdateController } from './SoftwareUpdateController';
import {
  createRendererTrustPolicy,
  isSafeExternalUrl,
  isTrustedIpcInvokeEvent,
  isTrustedRendererPermissionRequest,
  type RendererTrustPolicy
} from './rendererTrust';
import {
  IPC_DESIGN_CANVAS_EVENT_CHANNEL,
  IPC_GIT_HOST_STATUS_CHANNEL,
  IPC_HOST_PORT_CHANNEL,
  IPC_HOST_STATUS_CHANNEL,
  IPC_SOFTWARE_UPDATE_CHANNEL,
  IPC_SERVERS_CHANNEL,
  IPC_WINDOW_CHROME_CHANNEL,
  type IpcInvokeChannel
} from '../shared/ipcChannels';
import type { DesignCanvasHostEvent, DesignCanvasRuntime } from './DesignCanvasHost';
import { DesignCanvasHost } from './DesignCanvasHost';
import type {
  ApproveDesignCanvasExternalRequest,
  CoverDesignCanvasRequest,
  HideDesignCanvasRequest,
  RefreshDesignCanvasRequest,
  ShowDesignCanvasRequest
} from '../shared/designCanvas';

let mainWindow: BrowserWindow | undefined;
/** This computer's host, in Electron's utility process: main holds no profile and no service. */
let hostSupervisor: HostSupervisor<MessagePortMain> | undefined;
/** The server whose host the window shows in place of this computer's, which goes on beside it. */
let serverLink: ServerLink | undefined;
const servers = new ServerList();
/** What the server that shows can do on GitHub while its page waits for a step. */
const gitHubSteps = new GitHubSteps({
  open: async (path) => serverLink?.step(path),
  github: () => gitHostLinks!.GITHUB,
  deliver: (step) => callThisComputer('answerServerStep', step),
  allowed: (repository) => servers.allows(repository),
  allow: (repository) => servers.allow(repository)
});
const shellClient = new HostShellClient();
/** Calls to this computer's host that wait while it starts. */
const hostWaits: Array<() => void> = [];
let designCanvasHost: DesignCanvasHost | undefined;
/** Connections' keys: kept here, lent to the host for one launch, never to the renderer. */
let connectionKeys: ConnectionKeyVault | undefined;
/** The person's Git host links: their secrets are kept here, and the host borrows a token per operation. */
let gitHostLinks: ReturnType<typeof createGitHostLinks> | undefined;
let softwareUpdateController: SoftwareUpdateController | undefined;
let ipcHandlersInstalled = false;
let quitAfterShutdown = false;
let shutdownPromise: Promise<void> | undefined;
let restartToInstallUpdate = false;
/** How long a quit waits for the host to give the person's update preference. */
const UPDATE_PREFERENCE_READ_MS = 5_000;
let operatingSystemSessionEnding = false;
let rendererTrustPolicy: RendererTrustPolicy | undefined;
const clipboardGate = new AttachmentOperationGate();
/** The packaged verifier's switch: start the host, read its settings, print them and quit. */
const VERIFY_HOST_SWITCH = 'task-monki-verify-host';
/**
 * For automated checks: the window is never shown or focused, and on macOS the app runs in the
 * background without a Dock icon, so a check never takes the screen of the person at the machine.
 * The page still renders, and a check drives it through DevTools.
 */
const HIDDEN_WINDOW = process.env.TASK_MONKI_CHECK_HIDDEN_WINDOW === '1';
// Before the app finishes launching, so it never shows a Dock icon or becomes the active app.
if (HIDDEN_WINDOW && process.platform === 'darwin') app.setActivationPolicy('accessory');

// The terminal or the program that started the app can be gone, and its output with it. A line of the log that
// nobody reads must not stop the app.
for (const output of [process.stdout, process.stderr]) output.on('error', () => undefined);

/**
 * The app's native surfaces outside its window: a link, a file opened or revealed, the folder
 * picker and an error box. With a hidden window each is written to the console instead
 * (`desktopSurfaces`), so none reaches the screen of the person at the machine.
 */
const surfaces = desktopSurfaces(
  {
    shell,
    chooseFolder: async (title) => {
      const options: OpenDialogOptions = { title, properties: ['openDirectory'] };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return result.canceled ? undefined : result.filePaths[0];
    },
    // On the window, so that main goes on beside it.
    showErrorBox: (title, content) => (mainWindow ? void dialog.showMessageBox(mainWindow, { type: 'error', message: title, detail: content }) : dialog.showErrorBox(title, content))
  },
  HIDDEN_WINDOW ? async (line) => console.error(`Hidden window: ${line}`) : undefined
);

/** How long after a press its page can still open an address of a server, which the server names first. */
const PRESS_MS = 10_000;
let pressedAt = 0;

function openExternal(url: string): Promise<void> {
  return surfaces.openExternal(url);
}

// The app's data lives in a folder of its own, unless the command line names one. Versions up to
// 0.5.0 use Electron's default folder, which this app neither reads nor changes.
if (!app.commandLine.getSwitchValue('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), `${app.name} Data`));
}

// The verifier's switch runs only with a profile of its own, never the installed app's, which
// an empty --user-data-dir= would leave.
if (app.commandLine.hasSwitch(VERIFY_HOST_SWITCH) && !path.isAbsolute(app.commandLine.getSwitchValue('user-data-dir'))) {
  console.error(`--${VERIFY_HOST_SWITCH} needs --user-data-dir with an absolute path.`);
  app.exit(2);
}

const appId = 'dev.taskmonki.desktop';

const devSeedProfile = resolveDevSeedProfile({ isPackaged: app.isPackaged, env: process.env });
const devSeedProfileRoot = devSeedProfile.profileRoot;
if (devSeedProfileRoot) {
  app.setPath('userData', devSeedProfileRoot);
}
if (devSeedProfile.error) {
  // Quits below without opening any profile.
  console.error(devSeedProfile.error);
  surfaces.showError('Task Monki development seed', devSeedProfile.error);
}

const ownsSingleInstanceLock = !devSeedProfile.error && app.requestSingleInstanceLock();

if (!ownsSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (shutdownPromise) {
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (HIDDEN_WINDOW) return;
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    if (app.isReady() && ipcHandlersInstalled) {
      createWindow();
    }
  });
}

/** What the page last said of its theme, for the native window controls. */
let chromeColors: WindowChromeColors | undefined;

/** Keeps the native window controls in the renderer's titlebar, and the smallest window, at the page's zoom. */
function syncWindowChrome(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }
  const zoomFactor = window.webContents.getZoomFactor();
  const smallest = smallestWindowSize(zoomFactor, screen.getDisplayMatching(window.getBounds()).workAreaSize);
  window.setMinimumSize(smallest.width, smallest.height);
  if (process.platform === 'darwin') {
    window.setWindowButtonPosition(getMacTrafficLightPosition(zoomFactor));
  } else {
    window.setTitleBarOverlay(getTitleBarOverlay(zoomFactor, chromeColors));
  }
}

function createWindow(): void {
  const rendererFilePath = path.join(__dirname, '../../dist-renderer/index.html');
  const trustPolicy = createRendererTrustPolicy({
    isPackaged: app.isPackaged,
    rendererFilePath,
    devServerUrl: process.env.VITE_DEV_SERVER_URL
  });
  const display = screen.getPrimaryDisplay();
  const zoomFactor = firstZoomFactor(display.size);
  const smallest = smallestWindowSize(zoomFactor, display.workAreaSize);
  const window = new BrowserWindow({
    ...firstWindowSize(zoomFactor, display.workAreaSize),
    minWidth: smallest.width,
    minHeight: smallest.height,
    title: windowTitle(),
    backgroundColor: '#101217',
    // Shown once the page has drawn itself, in the person's own theme.
    show: false,
    ...(HIDDEN_WINDOW ? { focusable: false } : {}),
    ...getMainWindowChromeOptions(process.platform, zoomFactor),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      webviewTag: false,
      zoomFactor,
      // A hidden window's page keeps its timers and painting, as a shown one does.
      ...(HIDDEN_WINDOW ? { backgroundThrottling: false } : {})
    }
  });
  mainWindow = window;
  // The page's own title does not know the computer.
  window.on('page-title-updated', (event) => event.preventDefault());
  if (!HIDDEN_WINDOW) {
    const show = () => { if (!window.isDestroyed() && !window.isVisible()) window.show(); };
    window.once('ready-to-show', show);
    // A page that cannot load still has its window.
    window.webContents.once('did-fail-load', show);
    window.webContents.once('render-process-gone', show);
  }
  rendererTrustPolicy = trustPolicy;

  hardenRendererWindow(window, trustPolicy);
  designCanvasHost?.attachWindow(window as never);
  window.once('closed', () => {
    if (mainWindow === window) {
      mainWindow = undefined;
      rendererTrustPolicy = undefined;
    }
  });
  if (process.platform === 'win32') {
    window.on('session-end', () => {
      operatingSystemSessionEnding = true;
    });
  }

  const createdWindow = mainWindow;
  // The calls of a page that is gone wait for nothing.
  createdWindow.webContents.on('did-navigate', () => gitHubSteps.endAll());
  createdWindow.webContents.on('render-process-gone', () => gitHubSteps.endAll());
  createdWindow.webContents.on('did-finish-load', () => {
    syncWindowChrome(createdWindow);
  });
  createdWindow.webContents.on('zoom-changed', () => {
    setTimeout(() => {
      syncWindowChrome(createdWindow);
    }, 0);
  });

  if (trustPolicy.kind === 'development-server') {
    void window.loadURL(trustPolicy.entryUrl);
  } else {
    void window.loadFile(rendererFilePath);
  }
}

function hardenRendererWindow(
  window: BrowserWindow,
  trustPolicy: RendererTrustPolicy
): void {
  window.webContents.on('will-navigate', (event) => {
    if (!trustPolicy.isTrustedUrl(event.url)) {
      event.preventDefault();
    }
  });
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !trustPolicy.isTrustedUrl(event.url)) {
      event.preventDefault();
    }
  });
  window.webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || !trustPolicy.isTrustedUrl(event.url)) {
      event.preventDefault();
    }
  });
  window.webContents.on('input-event', (_event, { type }) => {
    if (type === 'mouseDown' || type === 'rawKeyDown') pressedAt = Date.now();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!trustPolicy.isTrustedUrl(window.webContents.getURL())) return { action: 'deny' };
    const port = serverLink && serverPort(url);
    if (serverLink && port) {
      // The server names the address, so one press of the person opens one port at most.
      if (Date.now() - pressedAt < PRESS_MS) {
        pressedAt = 0;
        void serverLink.forward(port).then(() => openExternal(url)).catch((error: unknown) => {
          surfaces.showError('The page could not be opened', error instanceof Error ? error.message : String(error));
        });
      }
    } else if (isSafeExternalUrl(url)) {
      void openExternal(url).catch((error: unknown) => {
        console.error('Task Monki could not open an external link.', error);
      });
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  const rendererSession = window.webContents.session;
  rendererSession.webRequest.onHeadersReceived(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      if (!trustPolicy.isTrustedUrl(details.url)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            rendererContentSecurityPolicy(
              trustPolicy.kind === 'development-server'
                ? {
                    developmentWebSocketOrigin: webSocketOrigin(trustPolicy.entryUrl),
                    developmentScriptSources: [VITE_REACT_REFRESH_PREAMBLE_SOURCE]
                  }
                : undefined
            )
          ],
          'X-Frame-Options': ['DENY'],
          'X-Content-Type-Options': ['nosniff'],
          'Referrer-Policy': ['no-referrer']
        }
      });
    }
  );
  rendererSession.setPermissionCheckHandler(
    (webContents, permission, _requestingOrigin, details) =>
      isTrustedRendererPermissionRequest(
        {
          permission,
          requestingUrl: details.requestingUrl ?? webContents?.getURL(),
          isMainFrame: details.isMainFrame,
          senderMatches:
            webContents === window.webContents &&
            trustPolicy.isTrustedUrl(window.webContents.getURL())
        },
        trustPolicy
      )
  );
  rendererSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      callback(
        isTrustedRendererPermissionRequest(
          {
            permission,
            requestingUrl: details.requestingUrl,
            isMainFrame: details.isMainFrame,
            senderMatches:
              webContents === window.webContents &&
              trustPolicy.isTrustedUrl(window.webContents.getURL())
          },
          trustPolicy
        )
      );
    }
  );
  rendererSession.setDevicePermissionHandler(() => false);
}

function webSocketOrigin(entryUrl: string): string {
  const url = new URL(entryUrl);
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
}

function configureMacDockIcon(): void {
  // A check's app has no Dock icon to set.
  if (process.platform !== 'darwin' || HIDDEN_WINDOW) {
    return;
  }

  const iconPath = getMacDockIconPath({
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged
  });
  if (iconPath !== undefined && fs.existsSync(iconPath)) {
    app.dock?.setIcon(iconPath);
  }
}

function installConnectionKeyHandlers(): void {
  const vault = () => {
    if (!connectionKeys) throw new Error('Keys are not ready.');
    return connectionKeys;
  };
  handleTrustedIpc('connectionKeys:available', () => vault().available());
  // The key goes no further than main: the host is told only that one was added, and checks it.
  handleTrustedIpc('connectionKeys:save', async (_event, input: unknown) => {
    const { connectionId, key } = (input && typeof input === 'object' ? input : {}) as { connectionId?: unknown; key?: unknown };
    const saved = await vault().save(connectionId, key);
    hostSupervisor?.connectionKeyAdded(String(connectionId));
    return saved;
  });
}

function installGitHostHandlers(): void {
  const link = (provider: unknown) => {
    if (!gitHostLinks || (provider !== 'GITHUB' && provider !== 'GITLAB')) throw new Error('That Git host is not ready.');
    return gitHostLinks[provider];
  };
  handleTrustedIpc('gitHost:status', (_event, provider: unknown) => link(provider).status());
  // A pasted token goes no further than main, which checks it and keeps it.
  handleTrustedIpc('gitHost:connect', (_event, provider: unknown, token: unknown) => link(provider).connect(typeof token === 'string' ? token.trim() : undefined));
  handleTrustedIpc('gitHost:disconnect', (_event, provider: unknown) => link(provider).disconnect());
}

function installIpcHandlers(): void {
  installConnectionKeyHandlers();
  installGitHostHandlers();
  ipcMain.on(IPC_SERVERS_CHANNEL, (event: IpcMainEvent) => { event.returnValue = { names: servers.names, ...(servers.shown ? { shown: servers.shown } : {}) }; });
  ipcMain.on(IPC_WINDOW_CHROME_CHANNEL, (event: IpcMainEvent, colors?: WindowChromeColors) => {
    const window = mainWindow;
    const trustPolicy = rendererTrustPolicy;
    if (
      !window ||
      window.isDestroyed() ||
      !trustPolicy ||
      !isTrustedIpcInvokeEvent(event, window.webContents, trustPolicy)
    ) {
      return;
    }
    chromeColors = colors;
    syncWindowChrome(window);
  });
  // Of this computer, whichever computer the page shows.
  const appearance = async (op: 'getAppSettings' | 'updateAppSettings', change?: object) => {
    const { theme, themePreset } = await callThisComputer<TaskManagerAppSettings>(op, change);
    return { theme, themePreset };
  };
  handleTrustedIpc('appearance:read', () => appearance('getAppSettings'));
  handleTrustedIpc('appearance:write', (_event, change?: { theme?: unknown; themePreset?: unknown }) => appearance('updateAppSettings', {
    ...(change?.theme === undefined ? {} : { theme: change.theme }), ...(change?.themePreset === undefined ? {} : { themePreset: change.themePreset })
  }));
  handleTrustedIpc('repository:chooseFolder', () => surfaces.chooseFolder('Choose folder'));
  handleTrustedIpc('softwareUpdate:get', () => requireSoftwareUpdateController().getState());
  handleTrustedIpc('softwareUpdate:check', () =>
    requireSoftwareUpdateController().checkForUpdates()
  );
  handleTrustedIpc('softwareUpdate:download', () =>
    requireSoftwareUpdateController().downloadUpdate()
  );
  handleTrustedIpc('softwareUpdate:install', async () => {
    if (!requireSoftwareUpdateController().hasDownloadedUpdate()) {
      throw new Error('No downloaded update is ready to install.');
    }
    restartToInstallUpdate = true;
    await beginApplicationShutdown();
  });
  handleTrustedIpc('attachment:clipboard:readImage', () =>
    clipboardGate.run(ATTACHMENT_MAX_IMAGE_BYTES, () => readClipboardImage())
  );
  handleTrustedIpc(
    'design:canvas:show',
    async (_, input: ShowDesignCanvasRequest) => {
      if (input.designId !== input.taskId) {
        throw new Error('The Design canvas task identity does not match the Design.');
      }
      return requireDesignCanvasHost().show(input);
    }
  );
  handleTrustedIpc(
    'design:canvas:hide',
    async (_, input: HideDesignCanvasRequest) => {
      if (shutdownPromise) return;
      requireDesignCanvasHost().hide(input);
    }
  );
  handleTrustedIpc('design:canvas:picture', async (_, designId: string) => requireDesignCanvasHost().picture(designId));
  handleTrustedIpc('design:canvas:cover', async (_, input: CoverDesignCanvasRequest) => {
    if (!shutdownPromise) requireDesignCanvasHost().cover(input);
  });
  handleTrustedIpc(
    'design:canvas:refresh',
    async (_, input: RefreshDesignCanvasRequest) =>
      requireDesignCanvasHost().refresh(input)
  );
  handleTrustedIpc(
    'design:canvas:approve-external',
    async (_, input: ApproveDesignCanvasExternalRequest) =>
      requireDesignCanvasHost().approveExternal(input)
  );

  // The renderer's port to This computer's host, posted to the trusted main frame, which hands it to the page.
  // The port carries the page's request number, so the page takes only the port it asked for.
  handleTrustedIpc('host:connect', (event, request: unknown) => {
    if (!Number.isSafeInteger(request)) throw new Error('A host connection needs its request number.');
    const host = serverLink ?? hostSupervisor;
    if (!host) return { state: 'starting' } satisfies HostStatus;
    const { port1, port2 } = new MessageChannelMain();
    if (host.connect(port1)) {
      event.sender.postMessage(IPC_HOST_PORT_CHANNEL, { request, lines: host === serverLink }, [port2]);
    } else {
      port1.close();
      port2.close();
    }
    return host.status();
  });
  handleTrustedIpc('host:restart', (_event, options?: { setAsideOlderData?: boolean; stopWork?: boolean }) => (serverLink
    ? serverLink.restart({ stopWork: options?.stopWork === true })
    : hostSupervisor?.restart({ setAsideOlderData: options?.setAsideOlderData === true })));
  handleTrustedIpc('servers:add', (_event, name: unknown) => servers.add(name).then(showComputer));
  handleTrustedIpc('gitHubStep:begin', (_event, op: unknown, subject: unknown) => {
    // Only a press gets a new repository, and only a press says yes to one.
    if (op === 'getGitHubRepository') requirePress();
    return gitHubSteps.begin({ op, subject });
  });
  handleTrustedIpc('gitHubStep:end', (_event, step: unknown, done: unknown) => gitHubSteps.end(step, done));
  handleTrustedIpc('gitHubStep:allow', (_event, repository: unknown) => {
    requirePress();
    return gitHubSteps.allow(repository);
  });
  handleTrustedIpc('servers:withGitHub', () => servers.withGitHub);
  handleTrustedIpc('servers:disallowGitHub', (_event, name: unknown) => {
    gitHubSteps.endAll();
    return servers.disallow(name);
  });
  handleTrustedIpc('servers:show', (_event, name: unknown) => servers.show(name).then(showComputer));
  handleTrustedIpc('servers:forget', (_event, name: unknown) => servers.forget(name).then(showComputer));
  handleTrustedIpc('servers:delete', async (_event, name: unknown) => {
    // Only what the person sees, and so knows what goes.
    if (!serverLink || serverLink.name !== name) throw new Error('Show this server first.');
    await serverLink.uninstall();
    await servers.forget(name);
    showComputer();
  });
  // Unreadable data stays as it is: the person moves it aside or sends it (PERSISTENCE_ARCHITECTURE.md).
  handleTrustedIpc('host:revealData', () => surfaces.showItemInFolder(app.getPath('userData')));
  ipcHandlersInstalled = true;
}

function requirePress(): void {
  if (Date.now() - pressedAt > PRESS_MS) throw new Error('Press the button again.');
}

/** Connects to the server that shows, or to none for this computer. */
function connectShown(): void {
  gitHubSteps.endAll();
  serverLink?.close();
  const { shown: name } = servers;
  serverLink = name === undefined ? undefined : new ServerLink({
    name, version: app.getVersion(), buildProgram: (system) => callThisComputer<string>('buildServerProgram', system), onStatus: (status) => mainWindow?.webContents.send(IPC_HOST_STATUS_CHANNEL, status)
  });
  serverLink?.restart();
}

/** The page loads anew: nothing of the other computer stays in it, and it knows the list. */
function showComputer(): void {
  if (serverLink?.name !== servers.shown) connectShown();
  mainWindow?.setTitle(windowTitle());
  mainWindow?.webContents.reload();
}

/** The system's lists of windows name the computer too. */
function windowTitle(): string {
  return servers.shown ? `Task Monki on ${servers.shown}` : 'Task Monki';
}

/** A call to this computer's host, which can still start while a server's page shows. */
async function callThisComputer<T>(op: string, input?: unknown): Promise<T> {
  while (hostSupervisor && ['starting', 'restarting'].includes(hostSupervisor.status().state)) await new Promise<void>((resolve) => hostWaits.push(resolve));
  return shellClient.call<T>(op, input);
}

function readClipboardImage(): ClipboardAttachmentImage | undefined {
  const image = clipboard.readImage();
  if (image.isEmpty()) {
    return undefined;
  }
  const size = image.getSize();
  if (
    !Number.isSafeInteger(size.width) ||
    !Number.isSafeInteger(size.height) ||
    size.width <= 0 ||
    size.height <= 0 ||
    size.width * size.height > ATTACHMENT_MAX_CLIPBOARD_IMAGE_PIXELS
  ) {
    throw new Error('The clipboard image is too large to attach.');
  }
  const png = image.toPNG();
  if (png.byteLength === 0 || png.byteLength > ATTACHMENT_MAX_IMAGE_BYTES) {
    throw new Error('The clipboard image is too large to attach.');
  }
  const copy = Uint8Array.from(png);
  return {
    displayName: 'Pasted image.png',
    mediaType: 'image/png',
    bytes: copy.buffer
  };
}
type TrustedIpcHandler<TArgs extends unknown[], TResult> = (
  event: IpcMainInvokeEvent,
  ...args: TArgs
) => TResult | Promise<TResult>;

function handleTrustedIpc<TArgs extends unknown[], TResult>(
  channel: IpcInvokeChannel,
  handler: TrustedIpcHandler<TArgs, TResult>
): void {
  ipcMain.handle(channel, (event, ...args: TArgs) => {
    const window = mainWindow;
    const trustPolicy = rendererTrustPolicy;
    if (
      !window ||
      window.isDestroyed() ||
      !trustPolicy ||
      !isTrustedIpcInvokeEvent(event, window.webContents, trustPolicy)
    ) {
      throw new Error('Blocked IPC request from an untrusted renderer.');
    }
    return handler(event, ...args);
  });
}

/** The canvas's own events, on a channel of their own. */
function broadcastDesignCanvasEvent(event: DesignCanvasHostEvent): void {
  mainWindow?.webContents.send(IPC_DESIGN_CANVAS_EVENT_CHANNEL, event);
}

function broadcastSoftwareUpdate(state: import('../shared/softwareUpdate').SoftwareUpdateState): void {
  mainWindow?.webContents.send(IPC_SOFTWARE_UPDATE_CHANNEL, state);
}

function requireSoftwareUpdateController(): SoftwareUpdateController {
  if (!softwareUpdateController) {
    throw new Error('Software updates are not initialized.');
  }
  return softwareUpdateController;
}

function requireDesignCanvasHost(): DesignCanvasHost {
  if (shutdownPromise) {
    throw new Error('The Design canvas is shutting down.');
  }
  if (!designCanvasHost) {
    throw new Error('The Design canvas is available in the macOS desktop app.');
  }
  return designCanvasHost;
}

function createDesignCanvasRuntime(): DesignCanvasRuntime {
  return {
    sessionForPartition: (partition) => session.fromPartition(partition) as never,
    createView: ({ webPreferences }) => {
      const { session: targetSession, ...preferences } = webPreferences;
      return new WebContentsView({
        webPreferences: {
          ...preferences,
          session: targetSession as never
        }
      }) as never;
    },
    openExternal,
    wait: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
    now: () => Date.now()
  };
}

function previewGenerationUnavailable(event: AppUpdateEvent): string | undefined {
  if (
    event.type !== 'preview.updated' ||
    !event.previewGenerationId ||
    !event.payload ||
    typeof event.payload !== 'object'
  ) {
    return;
  }
  const state = (event.payload as { state?: unknown }).state;
  return [
    'STOPPING',
    'STOPPED',
    'FAILED',
    'RECOVERY_REQUIRED',
    'CLEANUP_INCOMPLETE'
  ].includes(String(state))
    ? event.previewGenerationId
    : undefined;
}


function beginApplicationShutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  // On a task of its own: Electron's quit is not re-entrant. With no host to wait for, as once it
  // has stopped, the rest would run while before-quit is still being dispatched, and the quit it
  // asks for would be undone when that dispatch returns prevented.
  shutdownPromise = new Promise<void>((resolve) => setImmediate(resolve))
    .then(readAutoInstallUpdatesOnQuit)
    .then(async (autoInstallUpdatesOnQuit) => {
      serverLink?.close();
      await hostSupervisor?.shutdown();
      await designCanvasHost?.shutdown().catch((error: unknown) => {
        console.error('Failed to shut down the Design canvas cleanly.', error);
      });
      quitAfterShutdown = true;
      softwareUpdateController?.dispose();
      const installUpdate =
        softwareUpdateController?.hasDownloadedUpdate() &&
        !operatingSystemSessionEnding &&
        (restartToInstallUpdate || autoInstallUpdatesOnQuit);
      if (installUpdate) {
        try {
          softwareUpdateController!.installUpdate(restartToInstallUpdate);
          return;
        } catch (error) {
          console.error('Task Monki could not start the update installer.', error);
        }
      }
      app.quit();
    });
  return shutdownPromise;
}

/**
 * The person's update preference, read from the host as main quits. Main never sees the setting
 * change, so a host that cannot answer in time means no install: a downloaded update waits for a
 * later quit rather than going against a choice main could not read. The read is bounded, so a
 * stuck host still reaches the supervisor's shutdown budget.
 */
async function readAutoInstallUpdatesOnQuit(): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The host did not give its settings in time.')), UPDATE_PREFERENCE_READ_MS);
  });
  try {
    return (await Promise.race([shellClient.call<TaskManagerAppSettings>('getAppSettings'), late])).autoInstallUpdatesOnQuit;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function configureDesktopCliPath(): void {
  // The HOME the app was given, as its children see it: Electron's home path is the account's,
  // whatever HOME says.
  process.env.PATH = buildDesktopCliPath({ platform: process.platform, environment: process.env });
}

function resolveDefaultRepositoryPath(): string {
  if (process.env.TASK_MANAGER_REPO_PATH !== undefined) {
    return process.env.TASK_MANAGER_REPO_PATH;
  }
  return app.isPackaged ? '' : process.cwd();
}

/** What This computer's host needs from Electron: the profile, the app's paths and main's own binary. */
function desktopHostConfiguration(): DesktopHostConfiguration {
  const endpoints = gitHostEndpoints(process.env, app.isPackaged);
  const defaultRepositoryPath = resolveDefaultRepositoryPath();
  const userDataDir = app.getPath('userData');
  return {
    userDataDir,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    mainExecutable: process.execPath,
    defaultRepositoryPath,
    providerRuntimeCwd: resolveProviderRuntimeCwd({ defaultRepositoryPath, userDataDir }),
    ...(devSeedProfileRoot ? { agentsDisabledReason: DEV_SEED_AGENTS_DISABLED_REASON } : {}),
    designCanvas: designCanvasHost !== undefined,
    gitHostApiUrls: { GITHUB: endpoints.GITHUB.apiUrl, GITLAB: endpoints.GITLAB.apiUrl }
  };
}

function startHost(): HostSupervisor<MessagePortMain> {
  const native = new NativeServices(surfaces);
  const sleepBlocker = new SleepBlocker(powerSaveBlocker);
  const supervisor = new HostSupervisor<MessagePortMain>({
    configuration: desktopHostConfiguration(),
    fork: () => utilityProcess.fork(path.join(__dirname, '../host/desktop/main.js'), [], {
      serviceName: 'Task Monki Host',
      stdio: 'pipe'
    }) as never,
    channel: () => new MessageChannelMain(),
    attachShell: (port) => shellClient.attach(port),
    native: (call) => native.call(call),
    connectionKey: async ({ connectionId, request }) => {
      if (!connectionKeys) throw Object.assign(new Error('keychain'), { code: 'KEYCHAIN_UNAVAILABLE' });
      if (request === 'READ') return { key: connectionKeys.read(connectionId) };
      if (request === 'LAST_FOUR') {
        const lastFour = connectionKeys.lastFour(connectionId);
        return lastFour ? { lastFour } : {};
      }
      await connectionKeys.delete(connectionId);
      return {};
    },
    gitHost: {
      lend: async (request) => gitHostLinks?.[request.provider].lend(request) ?? { ok: false, refusal: 'NOT_CONNECTED' },
      refused: (provider) => void gitHostLinks?.[provider].refused()
    },
    keepAwake: (on) => sleepBlocker.set(on),
    onStatus: (status) => {
      for (const go of hostWaits.splice(0)) go();
      if (!serverLink) mainWindow?.webContents.send(IPC_HOST_STATUS_CHANNEL, status);
      // A canvas route and its lease belong to the host that gave them.
      if (status.state === 'ready') {
        void designCanvasHost?.hostStarted();
      } else {
        designCanvasHost?.hostStopped();
      }
    },
    log: (text) => process.stderr.write(`[host] ${text}`)
  });
  // The canvas follows the host: a generation that goes away, and a deleted Design.
  shellClient.onEvent((event) => {
    const unavailableGenerationId = previewGenerationUnavailable(event);
    if (unavailableGenerationId) designCanvasHost?.handleGenerationUnavailable(unavailableGenerationId);
    if (event.type === 'task.deleted' && event.scope.kind === 'DESIGN') {
      void designCanvasHost?.close(event.scope.designId).catch((error: unknown) => {
        console.error('Task Monki could not close the deleted Design canvas.', error);
      });
    }
  });
  supervisor.start();
  return supervisor;
}

/**
 * The packaged verifier only (with a fresh --user-data-dir): starts the host, reads its settings
 * through main's client, prints them and quits with what outlived nothing.
 */
async function verifyHost(): Promise<void> {
  const supervisor = startHost();
  hostSupervisor = supervisor;
  let code = 1;
  try {
    for (const deadline = Date.now() + 120_000; supervisor.status().state !== 'ready'; await new Promise((resolve) => setTimeout(resolve, 100))) {
      const status = supervisor.status();
      if (status.state === 'stopped' && status.reason !== 'SERVER') throw new Error(`${status.reason}: ${status.message}`);
      if (Date.now() > deadline) throw new Error('The host did not start in time.');
    }
    process.stdout.write(`${JSON.stringify({ settings: await shellClient.call('getAppSettings') })}\n`);
    code = 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
  await supervisor.shutdown();
  quitAfterShutdown = true;
  app.exit(code);
}

void app.whenReady().then(async () => {
  if (!ownsSingleInstanceLock) {
    return;
  }
  app.setAppUserModelId(appId);
  configureDesktopCliPath();
  if (app.commandLine.hasSwitch(VERIFY_HOST_SWITCH)) {
    await verifyHost();
    return;
  }
  configureMacDockIcon();
  if (process.platform === 'darwin') {
    designCanvasHost = new DesignCanvasHost({
      runtime: createDesignCanvasRuntime(),
      resolveRoute: (identity) => shellClient.canvasRoute(identity),
      emit: broadcastDesignCanvasEvent
    });
  }
  // Before the host: its recovery may launch a key connection's process, which borrows the key.
  connectionKeys = new ConnectionKeyVault({ file: path.join(app.getPath('userData'), 'connection-keys.json'), encryption: safeStorage });
  await connectionKeys.load();
  // Before the host too: its first operations may borrow a Git host's token.
  gitHostLinks = createGitHostLinks({
    userDataDir: app.getPath('userData'),
    encryption: safeStorage,
    endpoints: gitHostEndpoints(process.env, app.isPackaged),
    emitStatus: (provider, status) => mainWindow?.webContents.send(IPC_GIT_HOST_STATUS_CHANNEL, provider, status)
  });
  await Promise.all([servers.load(path.join(app.getPath('userData'), 'servers.json')), ...Object.values(gitHostLinks).map((link) => link.load())]);
  // The host starts before the window, which shows it starting until it is ready.
  hostSupervisor = startHost();
  connectShown();
  softwareUpdateController = new SoftwareUpdateController(
    autoUpdater,
    app.isPackaged && autoUpdater.isUpdaterActive(),
    app.getVersion(),
    broadcastSoftwareUpdate
  );
  powerMonitor.on('resume', () => serverLink?.wake());
  powerMonitor.on('shutdown', () => {
    operatingSystemSessionEnding = true;
  });
  installIpcHandlers();
  createWindow();
  softwareUpdateController.start();
}).catch(async (error: unknown) => {
  console.error('Task Monki failed to start.', error);
  await hostSupervisor?.shutdown();
  await designCanvasHost?.shutdown().catch((shutdownError: unknown) => {
    console.error('Failed to close the Design canvas after startup failed.', shutdownError);
  });
  quitAfterShutdown = true;
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (quitAfterShutdown || !hostSupervisor) {
    return;
  }
  event.preventDefault();
  void beginApplicationShutdown();
});

app.on('activate', () => {
  if (
    ownsSingleInstanceLock &&
    shouldCreateWindowOnActivate({
      ipcHandlersInstalled,
      openWindowCount: BrowserWindow.getAllWindows().length,
      shuttingDown: shutdownPromise !== undefined
    })
  ) {
    createWindow();
  }
});
