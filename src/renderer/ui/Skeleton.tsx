import type { ReactNode } from 'react';
import { usePending } from './pending';

/**
 * One bone of a skeleton (DESIGN.md §6.6), always hidden from assistive technology: a line of the
 * text it stands in, at that text's own height (`size` short, medium or long; the whole line without one).
 */
export function Bone({ size }: { size?: 'short' | 'medium' | 'long' }) {
  return <span className="tm-bone" data-size={size} aria-hidden="true" />;
}

/**
 * A region read for the first time: its own layout from the first frame, so it has its size and what
 * is known stands for real, with bones where its content goes. The bones, and anything else that
 * only stands in (`.tm-wait`), show once the read has lasted `--motion-wait`, when one polite
 * "Loading" is said. The region sets `aria-busy` and hides the bones' parts.
 */
export function Skeleton({ children }: { children?: ReactNode }) {
  const said = usePending(true, { hold: false });
  return <>
    <span className="tm-visually-hidden" role="status">{said ? 'Loading' : ''}</span>
    {children}
  </>;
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

/** A list rail's rows (`.tm-listrail__item`): a title and a meta line each. */
export function ListRailRowsSkeleton() {
  return <>
    {(['long', 'medium', 'long', 'medium'] as const).map((size, index) => (
      <span key={index} className="tm-listrail__item" aria-hidden="true">
        <span className="tm-listrail__item-title"><Bone size={size} /></span>
        <span className="tm-listrail__item-meta"><Bone size="short" /></span>
      </span>
    ))}
  </>;
}
