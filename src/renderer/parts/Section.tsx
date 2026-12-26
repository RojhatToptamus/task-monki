import { createContext, useContext, useId, type ReactNode } from 'react';

/** The name of a group on a page, and at the end of its line a fact or the one step it has. It is as high with a step as without one. */
export function SectionHead({ title, id, level = 3, children }: { title: ReactNode; id?: string; level?: 3 | 4 | 5; children?: ReactNode }) {
  const Heading = `h${level}` as const;
  return <div className="tm-sectionhead p-quiet"><Heading id={id}><span className="p-small">{title}</span></Heading>{children}</div>;
}

/** How deep a heading stands: one step under the section around it. */
export const Level = createContext<3 | 4 | 5>(3);

/** The story and a form, on the page itself: a quiet name, a step at the end of its line, and the content. A section in a section has its heading one level lower. */
export function Section({ title, steps, label, children }: { title?: ReactNode; steps?: ReactNode; label?: string; children: ReactNode }) {
  const id = useId();
  const level = useContext(Level);
  return (
    <section className="p-section" {...(title ? { 'aria-labelledby': id } : { 'aria-label': label })}>
      {title ? <SectionHead id={id} level={level} title={title}>{steps}</SectionHead> : null}
      <Level.Provider value={level === 3 ? 4 : 5}>{children}</Level.Provider>
    </section>
  );
}
