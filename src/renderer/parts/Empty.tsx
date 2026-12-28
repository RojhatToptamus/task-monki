import type { ReactNode } from 'react';

/**
 * What a place says that holds nothing (DESIGN.md §10): one quiet fact where its first row would stand, as high as that
 * row and on its text edge, and at most the one step that fills it. `sm` stands in a rail, a menu or a small list.
 */
export function Empty({ size, live, action, children }: {
  size?: 'sm';
  /** It says what the place waits for, and a screen reader reads it out. */
  live?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return <div className="p-empty p-low" data-empty="" data-size={size} role={live ? 'status' : undefined}>{children}{action}</div>;
}
