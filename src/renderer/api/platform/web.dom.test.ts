import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Board } from '../../../shared/contracts';
import type { PersonPreferences } from '../../../shared/personPreferences';
import { storedPreferencesCache } from './preferencesCache';

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('a page\'s last saved views and appearance', () => {
  // Catches a page that cannot start where it keeps no storage, or that applies a theme or a view
  // another version wrote and this one cannot read.
  it('keeps the last answer for the next page, and starts without one where it cannot read one', () => {
    const view: Board = { id: 'view-1', name: 'Mine', color: 'BLUE', repositoryIds: [], workflowPhases: ['IN_REVIEW'], locations: [], createdAt: '2026-11-23T10:00:00.000Z', updatedAt: '2026-11-23T10:00:00.000Z' };
    const kept: PersonPreferences = { appearance: { theme: 'light', themePreset: 'umber' }, views: [view], revision: 3 };
    storedPreferencesCache(window).write(kept);
    expect(storedPreferencesCache(window).read()).toEqual(kept);

    window.localStorage.setItem('task-monki.preferences', JSON.stringify({ ...kept, appearance: { theme: 'sepia', themePreset: 'umber' } }));
    expect(storedPreferencesCache(window).read()).toBeUndefined();
    window.localStorage.setItem('task-monki.preferences', JSON.stringify({ ...kept, views: [{ ...view, workflowPhases: ['SOMEDAY'] }] }));
    expect(storedPreferencesCache(window).read()).toBeUndefined();
    window.localStorage.setItem('task-monki.preferences', '{');
    expect(storedPreferencesCache(window).read()).toBeUndefined();

    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The site may not use storage.', 'SecurityError');
    });
    const cache = storedPreferencesCache(window);
    expect(() => cache.write({ appearance: { theme: 'dark', themePreset: 'graphite' }, views: [], revision: 1 })).not.toThrow();
    expect(cache.read()).toBeUndefined();
  });
});
