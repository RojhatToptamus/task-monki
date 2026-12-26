import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useClampOverflow } from './useClampOverflow';

/** Somebody's words, repeated, under the name of who said them, so they never read as the app's own. `lines`: the most that show, and with `opens` a press on them shows the rest. */
export function Quote({ from, lines, opens, children }: { from?: ReactNode; lines?: number; opens?: boolean; children: ReactNode }) {
  const words = useRef<HTMLQuoteElement>(null);
  const [open, setOpen] = useState(false);
  const long = useClampOverflow(words, open, children);
  const press = opens && (long || open) ? {
    role: 'button', tabIndex: 0, 'aria-expanded': open, onClick: () => setOpen(!open),
    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(!open); } }
  } : {};
  return (
    <figure className="p-quote">
      {from ? <figcaption className="p-quote__from">{from}</figcaption> : null}
      <blockquote ref={words} className="p-quote__words" data-words="" data-opens={opens || undefined} {...press} {...(lines && !open ? { 'data-lines': '', style: { WebkitLineClamp: lines } } : {})}>{children}</blockquote>
    </figure>
  );
}
