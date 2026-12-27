import type { OpenTargetAppId, OpenTargetInspection } from '../../shared/contracts';

const KEY = 'tm-open-apps';
const KEPT = 8;

/** The editors and terminals that the person opened something in on this computer, the newest first. */
export function usedOpenApps(): OpenTargetAppId[] {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((id): id is OpenTargetAppId => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberOpenApp(id: OpenTargetAppId): void {
  if (id === 'default') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify([id, ...usedOpenApps().filter((used) => used !== id)].slice(0, KEPT)));
  } catch {
    // Without storage the first app that is installed leads.
  }
}

/** The editor that opens a file: the one that was used last, or the first one that is installed. */
export function editorFor({ apps, preferredAppId }: Pick<OpenTargetInspection, 'apps' | 'preferredAppId'>): OpenTargetAppId {
  return usedOpenApps().find((id) => apps.some((app) => app.id === id)) ?? preferredAppId;
}
