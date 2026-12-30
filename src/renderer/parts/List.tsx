import type { ReactNode } from 'react';

/** Rows of one kind, the same wherever they stand. `ordered` where the order says something. */
export function List({ id, label, ordered, asks, children }: {
  /** For the step that opens it. */
  id?: string;
  label?: string;
  ordered?: boolean;
  /** Each row asks the person for an answer: in a narrow place the answers stand under the words, which stay whole. */
  asks?: boolean;
  children: ReactNode;
}) {
  const Element = ordered ? 'ol' : 'ul';
  return <Element id={id} className="p-list" data-asks={asks || undefined} aria-label={label}>{children}</Element>;
}
