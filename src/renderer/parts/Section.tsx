import type { ReactNode } from 'react';

/** The name of a group on a page, and at the end of its line a fact or the one step it has. It is as high with a step as without one. */
export function SectionHead({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) {
  return <div className="tm-sectionhead"><h3 id={id}>{title}</h3>{children}</div>;
}
