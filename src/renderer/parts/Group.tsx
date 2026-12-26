import { useContext, useId, type ReactNode } from 'react';
import { Level, SectionHead } from './Section';

/** Reference beside the work, on a quiet ground without an edge: a name, a step at the end of its line, and the content. In a dialog, whose title says what it is, it has no name of its own. */
export function Group({ title, label, steps, children }: { title?: ReactNode; label?: string; steps?: ReactNode; children: ReactNode }) {
  const id = useId();
  const level = useContext(Level);
  return <section className="p-group" data-bare={title ? undefined : ''} {...(title ? { 'aria-labelledby': id } : { 'aria-label': label })}>{title ? <SectionHead id={id} level={level} title={title}>{steps}</SectionHead> : null}<Level.Provider value={5}>{children}</Level.Provider></section>;
}
