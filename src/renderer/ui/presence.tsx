import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type TransitionEvent } from 'react';
import { prefersReducedMotion } from './expandMotion';
import { tokenMs } from './pending';

export type PresenceState = 'open' | 'closed';

/**
 * What a surface's root takes: `data-presence` gives it the shared transitions (base-components.css),
 * `data-state` turns them, and the end of its exit removes it.
 */
export interface PresenceProps {
  'data-presence': '';
  'data-state': PresenceState;
  onTransitionEnd(event: TransitionEvent): void;
}

/** How long a surface takes to leave (`--motion-fast`); none under reduced motion or where no stylesheet sets it. */
function leaveMs(): number {
  return prefersReducedMotion() ? 0 : tokenMs('--motion-fast');
}

/**
 * Enter and leave (DESIGN.md §12): a surface stays mounted while it leaves, its `data-state` turning
 * `closed`, and is removed when its exit transition ends, or after `--motion-fast` should that event
 * never come. It enters by transition from `@starting-style`, so reopening halfway turns it back from
 * where it is. Under reduced motion, or where nothing transitions, it is removed at once.
 */
export function usePresence(open: boolean): { mounted: boolean; props: PresenceProps } {
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open && leaveMs() > 0);
  }
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(() => setLeaving(false), leaveMs());
    return () => window.clearTimeout(timer);
  }, [leaving]);
  const onTransitionEnd = useCallback((event: TransitionEvent) => {
    // The surface's own fade, not a child's that bubbled up.
    if (!open && event.target === event.currentTarget && event.propertyName === 'opacity') setLeaving(false);
  }, [open]);
  const props = useMemo<PresenceProps>(() => ({ 'data-presence': '', 'data-state': open ? 'open' : 'closed', onTransitionEnd }), [open, onTransitionEnd]);
  return { mounted: open || leaving, props };
}

const PresenceContext = createContext<PresenceProps>({ 'data-presence': '', 'data-state': 'open', onTransitionEnd: () => undefined });

/**
 * A surface its parent shows conditionally (`<Presence>{open ? <Dialog /> : null}</Presence>`), kept on
 * screen as it was last shown while it leaves. The surface's root spreads `usePresenceProps()`. A change
 * of `key` replaces it at once, for a surface that moves rather than leaves.
 */
export function Presence({ children }: { children: ReactNode }) {
  const open = Boolean(children);
  const kept = useRef<ReactNode>(null);
  if (open) kept.current = children;
  const { mounted, props } = usePresence(open);
  if (!mounted) return null;
  return <PresenceContext.Provider value={props}>{kept.current}</PresenceContext.Provider>;
}

/** The presence of the surface around the caller: open where no `Presence` holds it. */
export function usePresenceProps(): PresenceProps {
  return useContext(PresenceContext);
}
