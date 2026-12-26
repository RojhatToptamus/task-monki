import { isValidElement, useContext, useId, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { List } from './List';
import { Level } from './Section';
import { Steps } from './steps';
import { Table } from './Table';

/**
 * A raised object: what a person acts on, or sets something in. Its steps stand under its text, the main one first, on the
 * side that its place gives. With `onOpen` it opens as a whole: over its title stands where it belongs and its state, and its
 * menu shows with the pointer or the focus. A card that holds only a list or a table is that list.
 */
export function Card({ title, titleRef, urgent, place, state, menu, note, steps, label, reading, pressRef, press, onOpen, children }: {
  title?: ReactNode;
  /** Its title takes the focus where nothing else in it does. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** It says at once that something failed. */
  urgent?: boolean;
  /** Where it belongs, in quiet words over its title. */
  place?: ReactNode;
  /** Its state, at the end of that line. */
  state?: ReactNode;
  /** Its other steps, behind one sign at the end of its title. */
  menu?: ReactNode;
  note?: ReactNode;
  steps?: ReactNode;
  /** Its name, where the title is not. */
  label?: string;
  /** It is still read: its first lines stand where they will be, and its ground comes with them. */
  reading?: boolean;
  pressRef?: Ref<HTMLButtonElement>;
  /** What its press does among others of its kind, as on a board, and the marks by which its page finds it. */
  press?: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'tabIndex' | 'onFocus' | 'onKeyDown'> & Readonly<Record<`data-${string}`, string>>;
  onOpen?(press: HTMLElement): void;
  children?: ReactNode;
}) {
  const id = useId();
  const Heading = `h${useContext(Level)}` as const;
  const flush = isValidElement(children) && (children.type === List || children.type === Table);
  return (
    <section role={urgent ? 'alert' : undefined} className={onOpen ? 'p-card p-states' : 'p-card'} data-flush={flush || undefined} data-opens={onOpen ? '' : undefined} data-reading={reading || undefined} aria-hidden={reading || undefined} {...(label || !title ? { 'aria-label': label } : { 'aria-labelledby': id })}>
      {onOpen && !reading ? <button type="button" ref={pressRef} className="p-card__open" {...(label ? { 'aria-label': `Open ${label}` } : { 'aria-labelledby': id })} {...press} onClick={(event) => onOpen(event.currentTarget)} /> : null}
      {place || state ? <div className="p-card__top">{place ? <span className="p-card__place">{place}</span> : null}{state}</div> : null}
      {title || note ? <header className="p-card__head">
        {title ? <div className="p-card__line p-quiet"><Heading ref={titleRef} id={id} className="p-card__title" tabIndex={titleRef ? -1 : undefined}>{title}</Heading>{menu}</div> : null}
        {note ? <div className="p-card__note">{note}</div> : null}
      </header> : null}
      {children}
      {steps ? <div className="p-card__steps"><Steps>{steps}</Steps></div> : null}
    </section>
  );
}
