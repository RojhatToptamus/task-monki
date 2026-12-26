import type { ReactNode } from 'react';

/** A surface over the page that the page does not wait for: at its `top` a search, over its `foot` a request that is written, and at the `end` of a thread the way back to it. */
export function Float({ label, at, children }: { label: string; at: 'top' | 'foot' | 'end'; children: ReactNode }) {
  return <section className="p-float" data-at={at} aria-label={label}>{children}</section>;
}
