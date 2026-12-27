import { describe, expect, it, vi } from 'vitest';
import type { TaskMonkiDesktopBridge } from '../shared/desktopBridge';

const electron = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(),
  invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>()
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: unknown) => electron.exposed.set(key, api)
  },
  ipcRenderer: { invoke: electron.invoke, on: vi.fn(), off: vi.fn(), send: vi.fn(), sendSync: vi.fn(() => ({ names: [] })) }
}));

import './preload';

describe('preload IPC', () => {
  it('rejects renderer calls with the handler message, not Electron remote-method text', async () => {
    const desktop = electron.exposed.get('taskMonkiDesktop') as TaskMonkiDesktopBridge;
    // What Electron gives the renderer when a main-process handler throws.
    electron.invoke
      .mockRejectedValueOnce(new Error(
        "Error invoking remote method 'repository:chooseFolder': Error: ENOENT: no such file or directory, open '/data/settings.json'"
      ))
      .mockRejectedValueOnce(new Error(
        "Error invoking remote method 'attachment:clipboard:readImage': Error: The clipboard image is too large to attach."
      ))
      .mockRejectedValueOnce(new Error(
        "Error invoking remote method 'host:connect': TypeError [ERR_INVALID_ARG_TYPE]: The \"path\" argument must be of type string. Received undefined"
      ));

    await expect(desktop.native.chooseRepositoryFolder())
      .rejects.toEqual(new Error("ENOENT: no such file or directory, open '/data/settings.json'"));
    await expect(desktop.native.readClipboardImage())
      .rejects.toEqual(new Error('The clipboard image is too large to attach.'));
    await expect(desktop.connectHost(1))
      .rejects.toEqual(new Error('The "path" argument must be of type string. Received undefined'));
  });

  it('exposes no host operation: window.taskManager and window.previewSecrets are gone', () => {
    expect([...electron.exposed.keys()].sort()).toEqual(['taskManagerShell', 'taskMonkiDesktop'].concat(process.platform === 'darwin' ? ['designCanvas'] : []).sort());
  });
});
