import { useContext, useId, type ReactNode } from 'react';
import { Level, SectionHead } from './Section';

/** Reference beside the work, on a quiet ground without an edge: a name, a step at the end of its line, and the content. */
export function Group({ title, steps, children }: { title: string; steps?: ReactNode; children: ReactNode }) {
  const id = useId();
  const level = useContext(Level);
  return <section className="p-group" aria-labelledby={id}><SectionHead id={id} level={level} title={title}>{steps}</SectionHead><Level.Provider value={5}>{children}</Level.Provider></section>;
}
