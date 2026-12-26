import type { ReactNode } from 'react';

/** A list of facts to read (DESIGN.md §10): their names in one column, their values in the next. A value is cut at the end, or with `wraps` goes on in the next line. */
export function Facts({ wraps, children }: { wraps?: boolean; children: ReactNode }) {
  return <dl className="tm-factlist" data-wraps={wraps || undefined}>{children}</dl>;
}

/** One fact: its name, its value, and under the value what belongs to it in quiet ink. */
export function Fact({ label, note, children }: { label: ReactNode; note?: ReactNode; children: ReactNode }) {
  return <div className="tm-factlist__row"><dt>{label}</dt><dd>{children}{note ? <span className="tm-factlist__note" data-words="">{note}</span> : null}</dd></div>;
}
