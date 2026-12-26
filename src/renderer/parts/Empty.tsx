import type { ReactNode } from 'react';

/**
 * What a place says that holds nothing (DESIGN.md §10): one quiet fact where its first row would stand, as high as that
 * row and on its text edge, and at most the one step that fills it. `sm` stands in a rail, a menu or a small list.
 */
export function Empty({ size, action, children }: { size?: 'sm'; action?: ReactNode; children: ReactNode }) {
  return <div className="tm-empty p-low" data-size={size}>{children}{action}</div>;
}
