import { createHostClient, keptBy } from '../hostClient';
import { createMessagePortHostTransport } from '../hostTransports';
import { LOCAL_PREFERENCES_KEY, storedPreferencesCache } from './preferencesCache';
import { hostStores } from './hostStore';
import { noHubAccount } from './hubAccounts';
import { pageWindow, type DesktopWindow } from './desktopWindow';
import { storedRunnerIdentities } from './runnerIdentities';
import { callWithSteps } from '../serverSteps';
import type { NativeAdapters, Platform } from './platform';

/**
 * The desktop app: This computer's host over the port main hands the trusted page, its
 * engine, the hub through main's sealed session, the machine's own pickers and clipboard, the
 * window and its updates, and the Design canvas. Saved views and appearance are This computer's
 * while the person is not signed in to a hub.
 */
export function createDesktopPlatform(win: DesktopWindow = pageWindow()): Platform {
  const desktop = win.taskMonkiDesktop;
  if (!desktop) throw new Error('The desktop bridge is missing.');
  const canvas = win.designCanvas;
  const transport = createMessagePortHostTransport(desktop, win);
  const machine = {
    chooseRepositoryFolder: () => desktop.native.chooseRepositoryFolder(),
    readClipboardImage: () => desktop.native.readClipboardImage()
  };
  // Main opens a link the trusted page asks for in the system browser; its clipboard reader serves runner tasks too.
  const native: NativeAdapters = { openExternal: (url) => void win.open(url, '_blank', 'noopener,noreferrer'), readClipboardImage: machine.readClipboardImage };
  const { server } = desktop;
  // A server's views are its own. The appearance is this computer's on every page.
  dropForgotten(pageStorage(win), desktop.servers.names);
  const raw = createHostClient(server ? { ...transport, call: callWithSteps(transport, server) } : transport, machine, { previewSecrets: true, server: server?.name, allowGitHub: server?.gitHub.allow });
  const { host, views, preferences } = hostStores(raw, storedPreferencesCache(win, keptBy(LOCAL_PREFERENCES_KEY, raw.facts)), server?.appearance);
  // The diagnostic handle on This computer's host, which checks drive.
  win.taskMonkiHost = host.ops;
  return {
    local: {
      host,
      // A Design is made on the canvas, which main has only where it can keep the page apart.
      ...(canvas && !server ? { designs: true } : {}),
      engine: {
        status: () => transport.status(),
        onStatus: (listener) => transport.onStatus(listener),
        restart: (options) => desktop.restartHost(options),
        startFresh: () => desktop.restartHost({ setAsideOlderData: true }),
        revealData: () => desktop.revealData()
      },
      // Keys go to main's own keychain, never to a host operation; where main keeps them.
      ...(desktop.connectionKeys && !server ? { connectionKeys: desktop.connectionKeys } : {}),
      // Git host links stay in main; the page starts and ends them. A server's steps use this computer's too.
      ...(desktop.gitHosts ? { gitHosts: desktop.gitHosts } : {})
    },
    servers: {
      names: desktop.servers.names,
      ...(server ? { shown: server.name } : {}),
      add: (name) => transport.settled().then(() => desktop.servers.add(name)),
      show: (name) => transport.settled().then(() => desktop.servers.show(name)),
      forget: (name) => transport.settled().then(() => desktop.servers.forget(name)),
      delete: (name) => desktop.servers.delete(name),
      withGitHub: () => desktop.servers.withGitHub(),
      disallowGitHub: (name) => desktop.servers.disallowGitHub(name)
    },
    // This build offers no team.
    hub: noHubAccount(),
    native,
    ...(win.taskManagerShell ? { window: win.taskManagerShell } : {}),
    ...(canvas ? { designCanvas: canvas } : {}),
    views,
    preferences,
    // A signed-in person's are the hub's: the page keeps the last it read, for its first frame and while the hub is away.
    preferencesCache: storedPreferencesCache(win),
    // The trusted page's own profile keeps them, as it keeps the window's layout.
    runnerIdentities: storedRunnerIdentities(pageStorage(win))
  };
}

/** What the page kept of a server (`keptBy`) goes once that is off the list. */
function dropForgotten(storage: Storage | undefined, names: readonly string[]): void {
  for (const key of Array.from({ length: storage?.length ?? 0 }, (_, index) => storage!.key(index)!)) {
    const at = key.indexOf('@');
    if (at >= 0 && key.startsWith('task-monki.') && !names.includes(key.slice(at + 1))) storage!.removeItem(key);
  }
}

function pageStorage(win: DesktopWindow): Storage | undefined {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}
