import { isTaskManagerThemePreset, storedThemePreset } from '../../../shared/agent';
import { parseViewFilter, type PersonPreferences } from '../../../shared/personPreferences';
import type { PreferencesCache } from './platform';

const PREFERENCES_KEY = 'task-monki.preferences';

/**
 * A signed-in person's last saved views and appearance, in the browser's or the desktop page's own
 * storage: the next page's first frame shows them, and a page whose hub does not answer keeps them.
 * A private window, a blocked site or a full quota keeps none, and a value another version wrote
 * that this one cannot read is none: the page waits for the hub, as index.html starts.
 */
export function storedPreferencesCache(win: Pick<Window, 'localStorage'>): PreferencesCache {
  return {
    read() {
      try {
        const text = win.localStorage.getItem(PREFERENCES_KEY);
        return text ? parseKept(JSON.parse(text)) : undefined;
      } catch {
        return undefined;
      }
    },
    write(preferences) {
      try {
        win.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
      } catch {
        // The next page waits for the hub.
      }
    },
    clear() {
      try {
        win.localStorage.removeItem(PREFERENCES_KEY);
      } catch {
        // Nothing was kept.
      }
    }
  };
}

function parseKept(value: unknown): PersonPreferences | undefined {
  const kept = (value ?? {}) as Partial<Record<keyof PersonPreferences, unknown>>;
  const appearance = (kept.appearance ?? {}) as { theme?: unknown; themePreset?: unknown };
  const theme = appearance.theme;
  const themePreset = storedThemePreset(appearance.themePreset);
  if (!(theme === 'light' || theme === 'dark' || theme === 'device') || !isTaskManagerThemePreset(themePreset)) return undefined;
  if (typeof kept.revision !== 'number' || !Array.isArray(kept.views)) return undefined;
  const views = kept.views.map((entry: unknown) => {
    const { id, createdAt, updatedAt, ...filter } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || typeof createdAt !== 'string' || typeof updatedAt !== 'string') throw new Error('A kept view is unreadable.');
    return { id, ...parseViewFilter(filter), createdAt, updatedAt };
  });
  return { appearance: { theme, themePreset }, views, revision: kept.revision };
}
