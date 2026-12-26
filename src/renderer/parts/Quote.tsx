import type { ReactNode } from 'react';

/** Somebody's words, repeated, under the name of who said them, so they never read as the app's own. `lines`: the most that show. */
export function Quote({ from, lines, children }: { from?: ReactNode; lines?: number; children: ReactNode }) {
  return (
    <figure className="p-quote">
      {from ? <figcaption className="p-quote__from">{from}</figcaption> : null}
      <blockquote className="p-quote__words" {...(lines ? { 'data-lines': '', style: { WebkitLineClamp: lines } } : {})}>{children}</blockquote>
    </figure>
  );
}
