import { createContext, useContext, type ReactNode } from 'react';
import { usePending } from './pending';
import { unseen } from './piece';

/**
 * One bone of a skeleton (DESIGN.md §6.6), always hidden from assistive technology: a line of the
 * text it stands in, at that text's own height (`size` short, medium or long; the whole line without one).
 */
export function Bone({ size }: { size?: 'short' | 'medium' | 'long' }) {
  return <span className="tm-bone" data-size={size} aria-hidden="true" />;
}

/** A skeleton in another one says nothing itself. */
const Within = createContext(false);

/**
 * A region read for the first time: its own layout from the first frame, so it has its size and what
 * is known stands for real, with bones where its content goes. The bones, and anything else that
 * only stands in (`.tm-wait`), show once the read has lasted `--motion-wait`, when one polite
 * "Loading" is said. The region sets `aria-busy` and hides the bones' parts.
 */
export function Skeleton({ open, children }: {
  /** How far it goes is not known: nothing is drawn around it, and what stands under it in its column comes with it. */
  open?: boolean;
  children?: ReactNode;
}) {
  const said = usePending(true, { hold: false });
  const content = <>
    {useContext(Within) ? null : <span {...unseen} role="status">{said ? 'Loading' : ''}</span>}
    <Within.Provider value>{children}</Within.Provider>
  </>;
  return open ? <div className="tm-skeleton" aria-busy="true" data-reading="">{content}</div> : content;
}

/**
 * Rows of a list still being read, a two-line row's height or as `row`, its own row's class, has it:
 * how many come is not known, so no line parts or closes them.
 */
export function RowsSkeleton({ row = 'tm-rowbones', rows = 3, lines = 1 }: { row?: string; rows?: number; lines?: 1 | 2 }) {
  return <>
    {Array.from({ length: rows }, (_, index) => (
      <div key={index} className={`${row} tm-unframed`} aria-hidden="true">
        <span className="tm-bonelines">
          <Bone size={index % 2 ? 'short' : 'medium'} />
          {lines === 2 ? <Bone size={index % 2 ? 'medium' : 'long'} /> : null}
        </span>
      </div>
    ))}
  </>;
}

/** Changed code still being read: a file's name, then lines. */
export function CodeSkeleton() {
  return <div className="tm-codeskeleton" aria-hidden="true">
    <Bone size="medium" />
    {(['long', 'medium', 'long', 'short'] as const).map((size, index) => <Bone key={index} size={size} />)}
  </div>;
}

/** What a read may bring holds the size of what it does bring, unseen, so what stands around it never moves when the answer comes. */
export function SameSize({ holds, children }: { holds: ReactNode; children: ReactNode }) {
  return <div className="tm-samesize"><div className="tm-samesize__holds" aria-hidden="true">{holds}</div><div>{children}</div></div>;
}
