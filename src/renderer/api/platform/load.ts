import { pageWindow, type DesktopWindow } from './desktopWindow';
import type { Platform } from './platform';

/**
 * The platform the page runs on, built from its own module alone: a hub serving this build
 * marks its index for the hub's transport; the desktop's preload gives the page its bridge;
 * anything else is the development host.
 */
export async function loadPlatform(win: DesktopWindow = pageWindow()): Promise<Platform> {
  if (win.document.querySelector('meta[name="task-monki-transport"]')?.getAttribute('content') === 'hub') {
    return (await import('./web')).createWebPlatform(win);
  }
  if (win.taskMonkiDesktop) return (await import('./desktop')).createDesktopPlatform(win);
  return (await import('./development')).createDevelopmentPlatform(win);
}
