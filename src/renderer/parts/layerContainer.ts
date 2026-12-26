import { useCallback, useState, type CSSProperties } from 'react';
import { pieces } from './piece';

/**
 * Where a floating layer (a menu, a tooltip) is drawn: inside the modal its trigger sits in, so it
 * stays above that modal and in its layer (DESIGN.md 11.2); elsewhere on the page's body. Attach
 * the returned ref to the trigger, and pass the container to the layer's portal.
 */
export function useLayerContainer(): [HTMLElement | undefined, (trigger: Element | null) => void] {
  const [container, setContainer] = useState<HTMLElement>();
  const anchor = useCallback((trigger: Element | null) => {
    // Unmounting, the layer goes with its trigger: the last container stays until then.
    if (trigger) setContainer(trigger.closest<HTMLElement>(pieces('modal')) ?? undefined);
  }, []);
  return [container, anchor];
}

/** The most that a menu of choices takes. */
const TALL = 420;

/**
 * Where a menu stands beside its control. One in a message field stands clear of the whole field, so
 * it never covers the words. A list of choices goes below the field where it has more room there.
 */
export function menuPlace(trigger: Element | null | undefined, side: 'top' | 'bottom', list = false): { side: 'top' | 'bottom'; sideOffset: number; style?: CSSProperties } {
  const field = trigger?.closest(pieces('chat-field'))?.getBoundingClientRect();
  if (!field || !trigger) return { side, sideOffset: 4 };
  const control = trigger.getBoundingClientRect();
  const above = control.top - field.top + 6;
  const below = field.bottom - control.bottom + 4;
  if (side === 'bottom' || (list && field.top < TALL && window.innerHeight - field.bottom > field.top)) return { side: 'bottom', sideOffset: below };
  // The menu turns to the other side by itself where it finds no room above.
  return { side, sideOffset: above, style: { '--tm-menu-below-field': `${below - above}px` } as CSSProperties };
}
