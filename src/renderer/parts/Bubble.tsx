import type { ReactNode } from 'react';

/** A person's words in a chat, at the right. `from` names who wrote them, where more than one person writes. */
export function Bubble({ from, children }: { from?: string; children: ReactNode }) {
  return <div className="p-bubble">{from ? <span className="p-bubble__from">{from}</span> : null}<div className="p-bubble__words">{children}</div></div>;
}
