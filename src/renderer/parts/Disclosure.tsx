import { useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { piece } from './piece';

/**
 * A line that opens what stands under it (DESIGN.md §10): the chevron before its words, and after them a count or a
 * state. `open` is how it begins; from then on it is the person's, or its page's with `onToggle`. A row that opens as a whole is a `Row` with `opens`.
 */
export function Disclosure({ label, end, open, onOpen, onToggle, children }: { label: ReactNode; end?: ReactNode; open?: boolean; onOpen?(): void; onToggle?(open: boolean): void; children: ReactNode }) {
  return (
    <details className="p-disclosure" open={open || undefined} onToggle={onOpen ? (event) => { if (event.currentTarget.open) onOpen(); } : undefined}>
      <summary onClick={onToggle ? (event) => { event.preventDefault(); onToggle(!open); } : undefined}><DisclosureChevron /><span className="p-disclosure__words" data-words="">{label}</span>{end !== undefined && end !== null ? <span className="p-disclosure__end">{end}</span> : null}</summary>
      <div className="p-disclosure__body">{children}</div>
    </details>
  );
}

/** The one chevron that turns to what it opened, wherever it stands. */
export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <Icon name="chevron-right" className={['p-disclosure__chevron', className].filter(Boolean).join(' ')} size={13} />
  );
}

/** A part of a page that folds to one line of its `words`. Its chevron stands before both. */
export function Fold({ label, open, words, onOpen, children }: { label: string; open: boolean; words?: ReactNode; onOpen(open: boolean): void; children: ReactNode }) {
  const id = useId();
  return (
    <section className="p-fold" aria-label={label} data-open={open || undefined}>
      <button type="button" className="p-fold__press" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${open ? 'Fold' : 'Show'} the ${label.toLowerCase()}`} onClick={() => onOpen(!open)}>
        <DisclosureChevron />{open ? null : <span>{words}</span>}
      </button>
      {open ? <div id={id} className="p-fold__body">{children}</div> : null}
    </section>
  );
}

/**
 * A line of a story that says what was done, and opens to it. Its page holds whether it is open, and shows that in an `Opened`,
 * under it or elsewhere. Without `onPress` it is the words alone, on the same edge. A `live` line gets and loses its press as
 * there is something to open, and its sign moves on meanwhile.
 */
export function OpenLine({ lead, open, controls, label, wordsRef, live, end, onPress, children }: {
  lead?: ReactNode;
  open?: boolean;
  controls?: string;
  label?: string;
  /** The words, for a mark that runs its light through them. */
  wordsRef?: Ref<HTMLSpanElement>;
  /** It says what happens now, and a screen reader reads each change. */
  live?: boolean;
  /** A count behind the words, which never gives way to them. A `live` line has its time there, which nobody hears. */
  end?: ReactNode;
  onPress?(event: MouseEvent<HTMLButtonElement>): void;
  children: ReactNode;
}) {
  const wordsId = useId();
  const content = <>{lead}<span ref={wordsRef} id={live ? wordsId : undefined} className="p-openline__words" data-words="" aria-live={live ? 'polite' : undefined}>{children}</span>{end ? <span className="p-openline__end" aria-hidden={live || undefined}>{end}</span> : null}</>;
  if (live) {
    return (
      <div className="p-openline" data-live="" data-state={onPress && open ? 'open' : undefined} {...piece('text-line')}>
        {content}{onPress ? <><LivePress aria-expanded={open} aria-controls={controls} {...(label ? { 'aria-label': label } : { 'aria-labelledby': wordsId })} onClick={onPress} /><DisclosureChevron /></> : null}
      </div>
    );
  }
  return onPress
    ? <button type="button" className="p-openline" {...piece('text-line')} aria-expanded={open} aria-controls={controls} aria-label={label} onClick={onPress}>{content}<DisclosureChevron /></button>
    : <div className="p-openline" {...piece('text-line')}>{content}</div>;
}

/** The press of a line that says what happens now, over all of it. If it goes while it has the keys, the place around it takes them. */
function LivePress(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const press = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = press.current!;
    return () => { if (document.activeElement === button) button.parentElement?.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true }); };
  }, []);
  return <button {...props} ref={press} type="button" className="p-openline__press" />;
}

/** What an `OpenLine` opens. `inner`: more lines of its kind, one step in. */
export function Opened({ id, open, inner, children }: { id: string; open: boolean; inner?: boolean; children?: ReactNode }) {
  return <div id={id} className="p-opened" data-inner={inner || undefined} hidden={!open}>{open ? children : null}</div>;
}
