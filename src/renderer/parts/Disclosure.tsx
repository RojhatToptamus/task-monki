import type { ReactNode } from 'react';
import { Icon } from './Icon';

/**
 * A line that opens what stands under it (DESIGN.md §10): the chevron before its words, and after them a count or a
 * state. `open` is how it begins; from then on it is the person's. A row that opens as a whole is a `Row` with `opens`.
 */
export function Disclosure({ label, end, open, onOpen, children }: { label: ReactNode; end?: ReactNode; open?: boolean; onOpen?(): void; children: ReactNode }) {
  return (
    <details className="tm-disclosure" open={open || undefined} onToggle={onOpen ? (event) => { if (event.currentTarget.open) onOpen(); } : undefined}>
      <summary><DisclosureChevron /><span className="tm-disclosure__words" data-words="">{label}</span>{end !== undefined && end !== null ? <span className="tm-disclosure__end">{end}</span> : null}</summary>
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
