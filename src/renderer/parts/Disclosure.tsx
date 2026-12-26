import { useId, type ReactNode } from 'react';
import { Icon } from './Icon';

/**
 * A line that opens what stands under it (DESIGN.md §10): the chevron before its words, and after them a count or a
 * state. `open` is how it begins; from then on it is the person's, or its page's with `onToggle`. A row that opens as a whole is a `Row` with `opens`.
 */
export function Disclosure({ label, end, open, onOpen, onToggle, children }: { label: ReactNode; end?: ReactNode; open?: boolean; onOpen?(): void; onToggle?(open: boolean): void; children: ReactNode }) {
  return (
    <details className="tm-disclosure" open={open || undefined} onToggle={onOpen ? (event) => { if (event.currentTarget.open) onOpen(); } : undefined}>
      <summary onClick={onToggle ? (event) => { event.preventDefault(); onToggle(!open); } : undefined}><DisclosureChevron /><span className="tm-disclosure__words" data-words="">{label}</span>{end !== undefined && end !== null ? <span className="tm-disclosure__end">{end}</span> : null}</summary>
      <div className="tm-disclosure__body">{children}</div>
    </details>
  );
}

/** The one chevron that turns to what it opened, wherever it stands. */
export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <Icon name="chevron-right" className={['tm-disclosure__chevron', className].filter(Boolean).join(' ')} size={13} />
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
