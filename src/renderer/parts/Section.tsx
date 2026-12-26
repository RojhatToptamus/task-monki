import { createContext, useContext, useId, type ReactNode } from 'react';

/** The name of a group on a page, and at the end of its line a fact or the one step it has. It is as high with a step as without one. */
export function SectionHead({ title, count, id, level = 3, children }: { title: ReactNode; count?: number | undefined; id?: string; level?: 2 | 3 | 4 | 5; children?: ReactNode }) {
  const Heading = `h${level}` as const;
  return <div className={level === 2 ? 'tm-sectionhead p-low' : 'tm-sectionhead p-quiet'} data-level={level === 2 ? 2 : undefined}><Heading id={id}><span className="p-small">{title}</span></Heading>{count === undefined ? null : <span className="tm-sectionhead__count">{count}</span>}{children}</div>;
}

/** How deep a heading stands: one step under the section around it. */
export const Level = createContext<2 | 3 | 4 | 5>(3);

/** The story and a form, on the page itself: a quiet name, a step at the end of its line, and the content. A section in a section has its heading one level lower. Beside a list with a name, the first one is what the person chose there. */
export function Section({ title, count, steps, label, children }: { title?: ReactNode; count?: number | undefined; steps?: ReactNode; label?: string; children: ReactNode }) {
  const id = useId();
  const level = useContext(Level);
  const under = level === 2 ? 3 : level === 3 ? 4 : 5;
  return (
    <section className="p-section" data-level={level === 2 ? 2 : undefined} {...(title ? { 'aria-labelledby': id } : { 'aria-label': label })}>
      {title ? <SectionHead id={id} level={level} title={title} count={count}>{steps}</SectionHead> : null}
      <Level.Provider value={under}>{children}</Level.Provider>
    </section>
  );
}
