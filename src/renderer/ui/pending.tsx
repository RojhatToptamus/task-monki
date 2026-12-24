import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A token's milliseconds as the stylesheet sets them; none where no stylesheet sets them (a test document, markup rendered without one). */
export function tokenMs(name: string): number {
  if (typeof document === 'undefined') return 0;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.endsWith('ms') ? amount : amount * 1000;
}

/**
 * Whether a pending mark shows (DESIGN.md 6.5): only once `active` has lasted `--motion-wait`, so a
 * quick action shows nothing, and once shown, for at least `--motion-hold`, so it never flashes.
 * `hold: false` where what replaces the mark is content (a working line giving way to the answer).
 */
export function usePending(active: boolean, { hold = true }: { hold?: boolean } = {}): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  const [times] = useState(() => ({ wait: tokenMs('--motion-wait'), hold: hold ? tokenMs('--motion-hold') : 0 }));
  const immediate = times.wait === 0 && times.hold === 0;
  useEffect(() => {
    if (immediate || active === shown) return undefined;
    const delay = active ? times.wait : times.hold - (performance.now() - shownAt.current);
    const timer = window.setTimeout(() => {
      shownAt.current = performance.now();
      setShown(active);
    }, Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [active, shown, immediate, times]);
  return immediate ? active : shown;
}

/** What a wait says (a "Checking…" line), shown only once the wait has lasted the pending delay. */
export function Pending({ children }: { children: ReactNode }) {
  return usePending(true, { hold: false }) ? children : null;
}
