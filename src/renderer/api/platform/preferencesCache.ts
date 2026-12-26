import { isTaskManagerThemePreset, storedThemePreset } from '../../../shared/agent';
import { parseViewFilter, type PersonPreferences } from '../../../shared/personPreferences';
import type { PreferencesCache } from './platform';

const PREFERENCES_KEY = 'task-monki.preferences';
/** This computer's own, apart from a signed-in person's, which goes with them. */
export const LOCAL_PREFERENCES_KEY = 'task-monki.preferences.this-computer';

/**
 * The last saved views and appearance, a signed-in person's or under `LOCAL_PREFERENCES_KEY` This
 * computer's, in the browser's or the desktop page's own storage: the next page's first frame shows
 * them, and a page whose hub does not answer keeps them.
 * A private window, a blocked site or a full quota keeps none, and a value another version wrote
 * that this one cannot read is none: the page waits for the hub, as index.html starts.
 */
export function storedPreferencesCache(win: Pick<Window, 'localStorage'>, key = PREFERENCES_KEY): PreferencesCache {
  return {
    read() {
      try {
        const text = win.localStorage.getItem(key);
        return text ? parseKept(JSON.parse(text)) : undefined;
      } catch {
        return undefined;
      }
    },
    write(preferences) {
      try {
        win.localStorage.setItem(key, JSON.stringify(preferences));
      } catch {
        // The next page waits for the hub.
      }
    },
    clear() {
      try {
        win.localStorage.removeItem(key);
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
