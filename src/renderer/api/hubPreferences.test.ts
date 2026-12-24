import { describe, expect, it, vi } from 'vitest';
import type { Board, CreateBoardRequest } from '../../shared/contracts';
import { DEFAULT_PERSON_APPEARANCE, type PersonPreferences } from '../../shared/personPreferences';
import type { HubClient, HubSignal } from './hubClient';
import { hubStores } from './hubPreferences';
import type { Appearance, PreferencesCache } from './platform/platform';

const review: CreateBoardRequest = { name: 'Mine to check', color: 'AMBER', repositoryIds: [], workflowPhases: ['REVIEW'], locations: [] };

/**
 * One person's preferences at the hub, read by each of their sessions; `hold` keeps reads waiting
 * until the test answers them, as a slow connection would. Every change tells each session.
 */
function personHub() {
  let kept: PersonPreferences = { appearance: DEFAULT_PERSON_APPEARANCE, views: [], revision: 0 };
  const sessions = new Set<(signal: HubSignal) => void>();
  const held: Array<() => void> = [];
  let hold = false;
  const changed = (next: Omit<PersonPreferences, 'revision'>) => {
    kept = { ...next, revision: kept.revision + 1 };
    for (const session of sessions) session({ kind: 'preferences' });
    return kept;
  };
  const client = (): HubClient => ({
    preferences: vi.fn(() => {
      const answer = structuredClone(kept);
      return hold ? new Promise((resolve) => held.push(() => resolve(answer))) : Promise.resolve(answer);
    }),
    async createView(input: CreateBoardRequest) {
      const view: Board = { id: `view-${kept.revision + 1}`, ...input, createdAt: '2026-11-23T10:00:00.000Z', updatedAt: '2026-11-23T10:00:00.000Z' };
      return { ...changed({ ...kept, views: [view, ...kept.views] }), view };
    },
    async changeAppearance(change: Partial<Appearance>) {
      return changed({ ...kept, appearance: { ...kept.appearance, ...change } });
    }
  }) as unknown as HubClient;
  /** A session of the person's: its client, and its stores following the session's signals. */
  const session = (cache?: PreferencesCache) => {
    const hub = client();
    const stores = hubStores(hub, cache);
    sessions.add((signal) => stores.signal(signal));
    return { hub, ...stores };
  };
  return { session, hold: (on: boolean) => { hold = on; }, answerHeld: () => { for (const answer of held.splice(0)) answer(); } };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a signed-in person\'s saved views and appearance', () => {
  // Catches a client that does not hear of a change made on another client of the person's, or
  // that reads the hub once per store for one change.
  it('reaches every session of the person: a change on one is read again on the other once, for its views and appearance', async () => {
    const hub = personHub();
    const desktop = hub.session();
    const browser = hub.session();
    expect(await browser.views.list()).toEqual([]);
    const changed = vi.fn();
    browser.views.onChange(changed);

    const view = await desktop.views.create(review);
    await settled();
    expect(changed).toHaveBeenCalledOnce();
    expect(await browser.views.list()).toEqual([view]);
    await desktop.preferences.write({ theme: 'light' });
    await settled();
    expect(await browser.preferences.read()).toEqual({ ...DEFAULT_PERSON_APPEARANCE, theme: 'light' });
    // One read for the first list, then one for each change.
    expect(browser.hub.preferences).toHaveBeenCalledTimes(3);

    // The connection back is a reason to read again; a read that finds nothing new tells no one.
    changed.mockClear();
    browser.signal({ kind: 'connected' });
    await settled();
    expect(browser.hub.preferences).toHaveBeenCalledTimes(4);
    expect(changed).not.toHaveBeenCalled();
  });

  // Catches a read asked before the person's own change that answers after it and undoes it.
  it('never lets a read asked before a change undo it, and keeps the newest appearance for the next page', async () => {
    const hub = personHub();
    const cached: PersonPreferences[] = [];
    const browser = hub.session({ read: () => cached.at(-1), write: (preferences) => { cached.push(preferences); }, clear: () => undefined });
    hub.hold(true);
    const before = browser.preferences.read();
    hub.hold(false);
    expect(await browser.preferences.write({ themePreset: 'umber' })).toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
    hub.answerHeld();
    expect(await before).toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
    expect(await browser.preferences.read()).toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
    expect(cached.at(-1)?.appearance).toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
    expect(browser.preferences.known?.()).toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
    // The next page starts from what this one cached, before the hub answers.
    expect(hub.session({ read: () => cached.at(-1), write: () => undefined, clear: () => undefined }).preferences.known?.())
      .toEqual({ ...DEFAULT_PERSON_APPEARANCE, themePreset: 'umber' });
  });

  // Catches a signed-in desktop that loses its saved views and appearance whenever its hub is away.
  it('keeps the last answer where the hub does not answer, and takes the hub\'s again once it does', async () => {
    const hub = personHub();
    const cached: PersonPreferences[] = [];
    const desktop = hub.session({ read: () => cached.at(-1), write: (preferences) => { cached.push(preferences); }, clear: () => undefined });
    await desktop.views.create(review);
    const away = hub.session({ read: () => cached.at(-1), write: () => undefined, clear: () => undefined });
    vi.mocked(away.hub.preferences).mockRejectedValueOnce(new Error('The hub cannot be reached.'));
    expect((await away.views.list()).map((view) => view.name)).toEqual([review.name]);
    expect(await away.views.list()).toHaveLength(1);
    expect(vi.mocked(away.hub.preferences)).toHaveBeenCalledTimes(2);

    // Another hub, or the person's hub started afresh, answers a lower revision: its answer is the person's now.
    const afresh = personHub().session({ read: () => cached.at(-1), write: () => undefined, clear: () => undefined });
    expect(await afresh.views.list()).toEqual([]);
  });
});
