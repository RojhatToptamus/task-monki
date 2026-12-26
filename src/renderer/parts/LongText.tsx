import { useId, useRef, useState, type ReactNode } from 'react';
import { Link } from './Link';
import { useClampOverflow } from './useClampOverflow';

/** A long text that opens in place. A text that fits has no step under it. */
export function LongText({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const long = useClampOverflow(box, open, children);
  const id = useId();
  return (
    <div className="p-longtext">
      <div ref={box} id={id} className="p-longtext__words" data-open={open || undefined}>{children}</div>
      {long || open ? <Link opens={open} controls={id} onPress={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</Link> : null}
    </div>
  );
}
