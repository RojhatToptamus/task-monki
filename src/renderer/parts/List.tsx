import type { ReactNode } from 'react';

/** Rows of one kind. Where it stands decides how high they are and what parts them. `ordered` where the order says something. */
export function List({ id, label, ordered, reads, asks, children }: {
  /** For the step that opens it. */
  id?: string;
  label?: string;
  ordered?: boolean;
  /** Its rows are sentences that a person reads: as large as reading text, with no line between them. */
  reads?: boolean;
  /** Each row asks the person for an answer: in a narrow place the answers stand under the words, which stay whole. */
  asks?: boolean;
  children: ReactNode;
}) {
  const Element = ordered ? 'ol' : 'ul';
  return <Element id={id} className="p-list" data-reads={reads || undefined} data-asks={asks || undefined} aria-label={label}>{children}</Element>;
}
