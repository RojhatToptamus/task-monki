import { contextBridge, ipcRenderer } from 'electron';
import type { ClipboardAttachmentImage } from '../shared/attachments';
import type { TaskManagerShellApi, WindowChromePlatform } from '../shared/shell';
import type { SoftwareUpdateState } from '../shared/softwareUpdate';
import type { DesignCanvasApi, DesignCanvasEvent } from '../shared/designCanvas';
import type { HostStatus } from '../shared/host/desktopHost';
import type { GitHostLinkStatus } from '../shared/gitHost';
import {
  IPC_DESIGN_CANVAS_EVENT_CHANNEL,
  IPC_GITLAB_STATUS_CHANNEL,
  IPC_HOST_PORT_CHANNEL,
  IPC_HOST_STATUS_CHANNEL,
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
ipcRenderer.on(IPC_HOST_PORT_CHANNEL, (event, request: unknown) => {
  const [port] = event.ports;
  if (port && Number.isSafeInteger(request)) window.postMessage({ type: IPC_HOST_PORT_CHANNEL, request }, '/', [port]);
});

const desktop: TaskMonkiDesktopBridge = {
  connectHost: (request): Promise<HostStatus> => invokeIpc('host:connect', request),
  onHostStatus: (listener) => {
    const wrapped = (_: Electron.IpcRendererEvent, status: HostStatus) => listener(status);
    ipcRenderer.on(IPC_HOST_STATUS_CHANNEL, wrapped);
    return () => ipcRenderer.off(IPC_HOST_STATUS_CHANNEL, wrapped);
  },
  restartHost: () => invokeIpc('host:restart'),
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
  // This computer's GitLab link: main holds it, and no lent token crosses to the page.
  gitLab: {
    status: () => invokeIpc('gitLab:status'),
    connect: (token) => invokeIpc('gitLab:connect', token),
    disconnect: () => invokeIpc('gitLab:disconnect'),
    onStatus: (listener) => {
      const wrapped = (_: Electron.IpcRendererEvent, status: GitHostLinkStatus) => listener(status);
      ipcRenderer.on(IPC_GITLAB_STATUS_CHANNEL, wrapped);
      return () => ipcRenderer.off(IPC_GITLAB_STATUS_CHANNEL, wrapped);
    }
  }
};

contextBridge.exposeInMainWorld('taskMonkiDesktop', desktop);

const designCanvas: DesignCanvasApi = {
  show: (input) => invokeIpc('design:canvas:show', input),
  hide: (input) => invokeIpc('design:canvas:hide', input),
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
  syncWindowChrome: () => ipcRenderer.send(IPC_WINDOW_CHROME_CHANNEL),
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
