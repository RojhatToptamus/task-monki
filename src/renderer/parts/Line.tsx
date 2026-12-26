import { Children, type ReactNode } from 'react';

/** Things side by side, and at the end of the line what belongs there. With `wraps` they go on in the next line, and with `list` a screen reader hears how many there are. */
export function Line({ wraps, end, list, label, children }: { wraps?: boolean; end?: ReactNode; list?: boolean; label?: string; children?: ReactNode }) {
  const last = end ? <span className="p-line__end">{end}</span> : null;
  return list
    ? <ul className="p-line" data-wraps={wraps || undefined} aria-label={label}>{Children.map(children, (child) => <li>{child}</li>)}{last ? <li className="p-line__end">{end}</li> : null}</ul>
    : <div className="p-line" data-wraps={wraps || undefined} {...(label ? { role: 'group', 'aria-label': label } : {})}>{children}{last}</div>;
}
