import { contextBridge, ipcRenderer } from 'electron';
import type { ClipboardAttachmentImage } from '../shared/attachments';
import type { TaskManagerShellApi, WindowChromePlatform } from '../shared/shell';
import type { SoftwareUpdateState } from '../shared/softwareUpdate';
import type { DesignCanvasApi, DesignCanvasEvent } from '../shared/designCanvas';
import type { HostStatus } from '../shared/host/desktopHost';
import type { GitHostLinkStatus } from '../shared/gitHost';
import type { RemoteProvider } from '../shared/remoteWork';
import {
  IPC_DESIGN_CANVAS_EVENT_CHANNEL,
  IPC_GIT_HOST_STATUS_CHANNEL,
  IPC_HOST_PORT_CHANNEL,
  IPC_HOST_STATUS_CHANNEL,
  IPC_SERVERS_CHANNEL,
  IPC_SOFTWARE_UPDATE_CHANNEL,
  IPC_WINDOW_CHROME_CHANNEL,
  type IpcInvokeChannel
} from '../shared/ipcChannels';
import type { TaskMonkiDesktopBridge } from '../shared/desktopBridge';

// Electron rejects an invoke with "Error invoking remote method '<channel>': "
// and the handler error's toString(); the renderer receives only its message.
const REMOTE_ERROR_NAME = /^\w*Error(?: \[\w+\])?: /u;

function invokeIpc(channel: IpcInvokeChannel, ...args: unknown[]): Promise<any> {
  return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
    const prefix = `Error invoking remote method '${channel}': `;
    if (!(error instanceof Error) || !error.message.startsWith(prefix)) throw error;
    throw new Error(error.message.slice(prefix.length).replace(REMOTE_ERROR_NAME, ''));
  });
}

function getWindowChromePlatform(): WindowChromePlatform {
  if (process.platform === 'darwin') {
    return 'macos';
  }
  if (process.platform === 'win32') {
    return 'windows';
  }
  if (process.platform === 'linux') {
    return 'linux';
  }
  return 'other';
}

// This computer's host: main posts a port here after `host:connect`, and the page gets it from
// the window itself. A port cannot cross the context bridge; the page takes it only from this window.
ipcRenderer.on(IPC_HOST_PORT_CHANNEL, (event, { request, lines }: { request: number; lines: boolean }) => {
  const [port] = event.ports;
  if (port) window.postMessage({ type: IPC_HOST_PORT_CHANNEL, request, lines }, '/', [port]);
});

// The page's first frame already names it.
const known = ipcRenderer.sendSync(IPC_SERVERS_CHANNEL) as { names: string[]; shown?: string };

const desktop: TaskMonkiDesktopBridge = {
  ...(known.shown ? {
    server: {
      name: known.shown,
      appearance: { read: () => invokeIpc('appearance:read'), write: (change) => invokeIpc('appearance:write', change) },
      gitHub: {
        begin: (op, subject) => invokeIpc('gitHubStep:begin', op, subject),
        end: (step, done) => invokeIpc('gitHubStep:end', step, done),
        allow: (repository) => invokeIpc('gitHubStep:allow', repository)
      }
    }
  } : {}),
  servers: {
    names: known.names,
    add: (name) => invokeIpc('servers:add', name),
    show: (name) => invokeIpc('servers:show', name),
    forget: (name) => invokeIpc('servers:forget', name),
    delete: (name) => invokeIpc('servers:delete', name),
    withGitHub: () => invokeIpc('servers:withGitHub'),
    disallowGitHub: (name) => invokeIpc('servers:disallowGitHub', name)
  },
  connectHost: (request): Promise<HostStatus> => invokeIpc('host:connect', request),
  onHostStatus: (listener) => {
    const wrapped = (_: Electron.IpcRendererEvent, status: HostStatus) => listener(status);
    ipcRenderer.on(IPC_HOST_STATUS_CHANNEL, wrapped);
    return () => ipcRenderer.off(IPC_HOST_STATUS_CHANNEL, wrapped);
  },
  restartHost: (options) => invokeIpc('host:restart', options),
  revealData: () => invokeIpc('host:revealData'),
  native: {
    chooseRepositoryFolder: (): Promise<string | undefined> => invokeIpc('repository:chooseFolder'),
    readClipboardImage: (): Promise<ClipboardAttachmentImage | undefined> => invokeIpc('attachment:clipboard:readImage')
  },
  // A connection's key goes to main's keychain alone, never to the host's port.
  connectionKeys: {
    available: (): Promise<boolean> => invokeIpc('connectionKeys:available'),
    save: (input): Promise<{ lastFour: string }> => invokeIpc('connectionKeys:save', input)
  },
  // This computer's Git host links: main holds them, and no lent token crosses to the page.
  gitHosts: {
    status: (provider) => invokeIpc('gitHost:status', provider),
    connect: (provider, token) => invokeIpc('gitHost:connect', provider, token),
    disconnect: (provider) => invokeIpc('gitHost:disconnect', provider),
    onStatus: (listener) => {
      const wrapped = (_: Electron.IpcRendererEvent, provider: RemoteProvider, status: GitHostLinkStatus) => listener(provider, status);
      ipcRenderer.on(IPC_GIT_HOST_STATUS_CHANNEL, wrapped);
      return () => ipcRenderer.off(IPC_GIT_HOST_STATUS_CHANNEL, wrapped);
    }
  }
};

contextBridge.exposeInMainWorld('taskMonkiDesktop', desktop);

const designCanvas: DesignCanvasApi = {
  show: (input) => invokeIpc('design:canvas:show', input),
  hide: (input) => invokeIpc('design:canvas:hide', input),
  picture: (designId) => invokeIpc('design:canvas:picture', designId),
  cover: (input) => invokeIpc('design:canvas:cover', input),
  refresh: (input) => invokeIpc('design:canvas:refresh', input),
  approveExternal: (input) =>
    invokeIpc('design:canvas:approve-external', input),
  onEvent: (listener) => {
    const wrapped = (_: Electron.IpcRendererEvent, event: DesignCanvasEvent) => listener(event);
    ipcRenderer.on(IPC_DESIGN_CANVAS_EVENT_CHANNEL, wrapped);
    return () => ipcRenderer.off(IPC_DESIGN_CANVAS_EVENT_CHANNEL, wrapped);
  }
};
if (process.platform === 'darwin') {
  contextBridge.exposeInMainWorld('designCanvas', designCanvas);
}
const shellApi: TaskManagerShellApi = {
  windowChromePlatform: getWindowChromePlatform(),
  syncWindowChrome: (colors) => ipcRenderer.send(IPC_WINDOW_CHROME_CHANNEL, colors),
  getSoftwareUpdateState: () => invokeIpc('softwareUpdate:get'),
  checkForSoftwareUpdates: () => invokeIpc('softwareUpdate:check'),
  downloadSoftwareUpdate: () => invokeIpc('softwareUpdate:download'),
  installSoftwareUpdate: () => invokeIpc('softwareUpdate:install'),
  onSoftwareUpdateState: (listener: (state: SoftwareUpdateState) => void) => {
    const wrapped = (_: Electron.IpcRendererEvent, state: SoftwareUpdateState) => listener(state);
    ipcRenderer.on(IPC_SOFTWARE_UPDATE_CHANNEL, wrapped);
    return () => ipcRenderer.off(IPC_SOFTWARE_UPDATE_CHANNEL, wrapped);
  }
};

contextBridge.exposeInMainWorld('taskManagerShell', shellApi);
