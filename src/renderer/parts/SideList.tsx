import type { ReactNode } from 'react';

/** Where a person can go, from edge to edge beside a page: a name, a search or steps, and the places as a `List` of `Row`. */
export function SideList({ label, title, head, children }: { label: string; title?: string; head?: ReactNode; children: ReactNode }) {
  return <nav className="p-sidelist" aria-label={label}>{title ? <h1 className="p-sidelist__title">{title}</h1> : null}{head ? <div className="p-sidelist__head">{head}</div> : null}{children}</nav>;
}
