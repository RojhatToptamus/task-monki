import { isValidElement, useId, type ReactNode, type Ref } from 'react';
import { List } from './List';
import { Steps } from './steps';
import { Table } from './Table';

/**
 * A raised object: what a person acts on, or sets something in. Its steps stand under its text, the main one first, on the
 * side that its place gives. With `onOpen` it opens as a whole. A card that holds only a list or a table is that list.
 */
export function Card({ title, titleRef, note, steps, label, onOpen, children }: {
  title?: ReactNode;
  /** Its title takes the focus where nothing else in it does. */
  titleRef?: Ref<HTMLHeadingElement>;
  note?: ReactNode;
  steps?: ReactNode;
  /** Its name, where the title is not. */
  label?: string;
  onOpen?(): void;
  children?: ReactNode;
}) {
  const id = useId();
  const flush = isValidElement(children) && (children.type === List || children.type === Table);
  return (
    <section className={onOpen ? 'p-card p-states' : 'p-card'} data-flush={flush || undefined} data-opens={onOpen ? '' : undefined} {...(label || !title ? { 'aria-label': label } : { 'aria-labelledby': id })}>
      {onOpen ? <button type="button" className="p-card__open" {...(label ? { 'aria-label': `Open ${label}` } : { 'aria-labelledby': id })} onClick={onOpen} /> : null}
      {title || note ? <header className="p-card__head">
        {title ? <h3 ref={titleRef} id={id} className="p-card__title" tabIndex={titleRef ? -1 : undefined}>{title}</h3> : null}
        {note ? <div className="p-card__note">{note}</div> : null}
      </header> : null}
      {children}
      {steps ? <div className="p-card__steps"><Steps>{steps}</Steps></div> : null}
    </section>
  );
}
