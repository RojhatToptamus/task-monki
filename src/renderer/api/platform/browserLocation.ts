import type { AppLocation, AppPlace } from './platform';

/**
 * A browser page's address as where the person is (`/app/?task=<id>`, `/app/?view=<view>`), so a
 * reload keeps the place and a link opens it, and Back and Forward move through the places. A link
 * the hub sends (`?settings=team:<id>`) or a Design's page (`?design=<id>`) reads as its view.
 */
export function browserLocation(win: Window): AppLocation {
  const read = (): AppPlace => {
    const params = new URLSearchParams(win.location.search);
    const task = params.get('task');
    if (task && /^[0-9a-f-]{36}$/u.test(task)) return { task };
    const view = params.get('view') ?? (params.has('settings') ? 'settings' : params.has('design') ? 'designs' : undefined);
    return view ? { view } : {};
  };
  return {
    read,
    push(place) {
      const url = new URL(win.location.href);
      url.search = place.task ? `?task=${encodeURIComponent(place.task)}` : place.view ? `?view=${encodeURIComponent(place.view)}` : '';
      win.history.pushState(null, '', url);
    },
    onChange(listener) {
      const moved = () => listener(read());
      win.addEventListener('popstate', moved);
      return () => win.removeEventListener('popstate', moved);
    }
  };
}
