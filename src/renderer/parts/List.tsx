import type { ReactNode } from 'react';

/** Rows of one kind. Where it stands decides how high they are and what parts them. `ordered` where the order says something. */
export function List({ label, ordered, children }: { label?: string; ordered?: boolean; children: ReactNode }) {
  const Element = ordered ? 'ol' : 'ul';
  return <Element className="p-list" aria-label={label}>{children}</Element>;
}
