import { describe, expect, it, vi } from 'vitest';
import type { TaskMonkiDesktopBridge } from '../../../shared/desktopBridge';
import { createDesktopPlatform } from './desktop';

type DesktopWindow = NonNullable<Parameters<typeof createDesktopPlatform>[0]>;

/** The window as main opens it: with everything that this computer has, and a server's name where it shows one. */
function open(server?: TaskMonkiDesktopBridge['server'], kept = new Map<string, string>()) {
  return createDesktopPlatform({
    addEventListener: () => undefined,
    localStorage: { get length() { return kept.size; }, key: (index: number) => [...kept.keys()][index] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) },
    designCanvas: {},
    taskMonkiDesktop: {
      ...(server ? { server } : {}),
      connectHost: () => new Promise(() => undefined), onHostStatus: () => () => undefined,
      native: {}, connectionKeys: {}, gitHosts: {}, servers: { names: ['my-server'] }
    }
  } as unknown as DesktopWindow);
}
const gitHub = { begin: vi.fn(async () => 1), end: vi.fn(async () => ({})), allow: vi.fn() };
const DARK = { theme: 'dark' as const, themePreset: 'night' as never };

describe('the page of a server', () => {
  it('has its name, and offers nothing that only this computer can do', () => {
    const { local } = open({ name: 'my-server', appearance: { read: vi.fn(), write: vi.fn() }, gitHub });
    expect(local!.host.facts).toMatchObject({ kind: 'local', name: 'my-server', server: true });
    expect(Object.keys(local!).sort()).toEqual(['engine', 'gitHosts', 'host']);
    expect(Object.keys(open().local!).sort()).toEqual(['connectionKeys', 'designs', 'engine', 'gitHosts', 'host']);
  });

  it('has this computer\'s appearance, and changes it there', async () => {
    const appearance = { read: vi.fn(async () => DARK), write: vi.fn(async () => DARK) };
    const { preferences } = open({ name: 'my-server', appearance, gitHub });
    expect(await preferences!.read()).toEqual(DARK);
    await preferences!.write({ theme: 'dark' });
    expect(appearance.write).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('keeps its views apart from this computer\'s and from another server\'s', () => {
    const view = { id: 'v', name: 'Mine', color: 'NEUTRAL', repositoryIds: [], workflowPhases: [], locations: [], createdAt: '2026-10-31T10:00:00.000Z', updatedAt: '2026-10-31T10:00:00.000Z' };
    const kept = new Map([['task-monki.preferences.this-computer@my-server', JSON.stringify({ appearance: { theme: 'dark', themePreset: 'graphite' }, views: [view], revision: 0 })]]);
    const appearance = { read: vi.fn(), write: vi.fn() };
    expect(open({ name: 'my-server', appearance, gitHub }, kept).views!.known!()?.map(({ name }) => name)).toEqual(['Mine']);
    expect(open({ name: 'another', appearance, gitHub }, kept).views!.known!()).toBeUndefined();
    expect(open(undefined, kept).views!.known!()).toBeUndefined();
  });

  it('keeps nothing of a server that is off the list, and all of the others', () => {
    const kept = new Map([['task-monki.new-chat.draft@me@gone', 'x'], ['task-monki.new-chat.draft@my-server', 'words'], ['task-monki.new-chat.draft', 'here'], ['another@gone', 'not ours']]);
    open(undefined, kept);
    expect([...kept.keys()]).toEqual(['task-monki.new-chat.draft@my-server', 'task-monki.new-chat.draft', 'another@gone']);
  });
});
