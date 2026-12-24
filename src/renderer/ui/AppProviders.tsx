import { useCallback, useRef, useState, type ReactNode } from 'react';
import { GlobalNotifier, type AppNotification, type NotificationAction, type NotificationTone } from './AppOverlays';
import { NotifyProvider } from './NotifyContext';
import { TooltipProvider } from './Tooltip';

/** How long a toast stands, counted only while it is neither hovered nor focused. */
const TOAST_STANDS = 4200;
/** A toast that offers a step stands long enough to take it. */
const TOAST_WITH_ACTION_STANDS = 8000;

/** The toast standing now: its timer runs while nothing holds it, and `remaining` is what is left. */
interface Standing { id: string; tone: NotificationTone; message: string; action?: NotificationAction; remaining: number; since: number; timer?: number }

/**
 * What every root mounts around the app: tooltips, and the toast that reports an outcome
 * nothing else on screen confirms, with the region that shows it. A notice raised anywhere below
 * reaches it, in the desktop app as in the browser. One toast stands at a time: a new one replaces it,
 * and the one replaced leaves through its presence (a toast that has left is dropped with the next).
 */
export function AppProviders({ children }: { children: ReactNode }) {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const shown = useRef<Standing>(undefined);
  const leave = useCallback((id: string) => {
    setNotifications((current) => current.map((notification) =>
      notification.id === id ? { ...notification, leaving: true } : notification));
  }, []);
  const run = useCallback((standing: Standing) => {
    standing.since = performance.now();
    standing.timer = window.setTimeout(() => {
      if (shown.current !== standing) return;
      shown.current = undefined;
      leave(standing.id);
    }, standing.remaining);
  }, [leave]);
  const notify = useCallback((message: string, tone: NotificationTone = 'info', action?: NotificationAction) => {
    const stands = action ? TOAST_WITH_ACTION_STANDS : TOAST_STANDS;
    const previous = shown.current;
    if (previous) window.clearTimeout(previous.timer);
    // The same notice raised again stands longer rather than entering again; one with a step is new.
    if (previous && !action && !previous.action && previous.tone === tone && previous.message === message) {
      previous.remaining = stands;
      if (previous.timer !== undefined) run(previous);
      return;
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const standing: Standing = { id, tone, message, remaining: stands, since: 0, ...(action ? { action } : {}) };
    shown.current = standing;
    run(standing);
    setNotifications((current) => [
      ...current.filter((notification) => !notification.leaving)
        .map((notification) => notification.id === previous?.id ? { ...notification, leaving: true } : notification),
      { id, tone, message, ...(action ? { action } : {}) }
    ]);
  }, [run]);
  // Hovered or focused, the toast stands until it is let go, then for what was left.
  const hold = useCallback((id: string, held: boolean) => {
    const standing = shown.current;
    if (standing?.id !== id) return;
    if (held && standing.timer !== undefined) {
      window.clearTimeout(standing.timer);
      standing.timer = undefined;
      standing.remaining -= performance.now() - standing.since;
    } else if (!held && standing.timer === undefined) {
      run(standing);
    }
  }, [run]);
  // Its step taken, the toast leaves: the step reports its own outcome.
  const act = useCallback((id: string) => {
    const current = shown.current;
    if (current?.id !== id || !current.action) return;
    window.clearTimeout(current.timer);
    shown.current = undefined;
    leave(id);
    current.action.onSelect();
  }, [leave]);
  return (
    <TooltipProvider>
      <NotifyProvider value={notify}>
        {children}
        <GlobalNotifier notifications={notifications} onAction={act} onHold={hold} />
      </NotifyProvider>
    </TooltipProvider>
  );
}
