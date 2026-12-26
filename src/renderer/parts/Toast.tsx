import { useLayoutEffect, useRef } from 'react';
import { piece, pieces } from './piece';
import { usePresence } from './presence';
import { StatusGlyph } from './State';

export type NotificationTone = 'info' | 'success' | 'error';

/** The one step a toast offers on the outcome it reports, such as Undo on "Task archived.". */
export interface NotificationAction {
  label: string;
  onSelect(): void;
}

export interface AppNotification {
  id: string;
  tone: NotificationTone;
  message: string;
  action?: NotificationAction;
  /** Replaced or expired: it stays on screen until its exit ends. */
  leaving?: boolean;
}

/** The toast's place at rest above the window's bottom edge. */
const TOAST_INSET = 24;
const TOAST_GAP = 8;

/**
 * The one toast, at the window's bottom center, lifted above a control at the foot beneath it so it
 * never covers one (DESIGN.md 6.5). A new toast replaces the one shown, which leaves as it enters.
 */
export function Toasts({ notifications, onAction, onHold }: {
  notifications: AppNotification[];
  onAction(id: string): void;
  /** Whether the pointer or the focus is on the toast, which then stands until it is let go. */
  onHold(id: string, held: boolean): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = notifications.filter((notification) => !notification.leaving).at(-1);
  // Measured once as each toast enters: where it would stand, and the top of any foot under it.
  useLayoutEffect(() => {
    const notifier = ref.current;
    const toast = notifier?.lastElementChild;
    if (!notifier || !shown || !toast) return;
    const width = toast.getBoundingClientRect().width;
    const left = (window.innerWidth - width) / 2;
    const tops = [...document.querySelectorAll(pieces('sheet-foot'))].map((foot) => foot.getBoundingClientRect())
      .filter((rect) => rect.height > 0 && rect.right > left && rect.left < left + width && rect.bottom > window.innerHeight - TOAST_INSET - TOAST_GAP)
      .map((rect) => rect.top);
    const bottom = tops.length ? Math.max(TOAST_INSET, window.innerHeight - Math.min(...tops) + TOAST_GAP) : TOAST_INSET;
    notifier.style.setProperty('--tm-notifier-bottom', `${bottom}px`);
  }, [shown?.id]);
  return (
    <div ref={ref} className="tm-notifier" aria-live="polite" aria-atomic="false">
      {notifications.map((notification) => (
        <Toast key={notification.id} notification={notification} onAction={onAction} onHold={onHold} />
      ))}
    </div>
  );
}

/** What happened somewhere else, in one sentence, with at most one step. It stands while the pointer or the focus is on it. */
export function Toast({ notification, onAction, onHold }: {
  notification: AppNotification;
  onAction(id: string): void;
  onHold(id: string, held: boolean): void;
}) {
  const presence = usePresence(!notification.leaving);
  const held = useRef({ pointer: false, focus: false });
  const hold = (part: 'pointer' | 'focus', value: boolean) => {
    held.current = { ...held.current, [part]: value };
    onHold(notification.id, held.current.pointer || held.current.focus);
  };
  if (!presence.mounted) return null;
  return (
    <div
      {...piece('toast')}
      className={`tm-notifier__item tm-notifier__item--${notification.tone}`}
      {...presence.props}
      onPointerEnter={() => hold('pointer', true)}
      onPointerLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) hold('focus', false); }}
    >
      <StatusGlyph
        kind={
          notification.tone === 'success'
            ? 'verified'
            : notification.tone === 'error'
              ? 'blocked'
              : 'idle'
        }
      />
      <strong>{notification.message}</strong>
      {notification.action ? (
        <button type="button" className="ghost-button button--sm" onClick={() => onAction(notification.id)}>
          {notification.action.label}
        </button>
      ) : null}
    </div>
  );
}
