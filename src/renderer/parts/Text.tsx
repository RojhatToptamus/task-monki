import type { CSSProperties, ReactNode } from 'react';

/** What the ink of words says: how loud they are, or a state. */
export type TextTone = 'soft' | 'quiet' | 'waiting' | 'failed' | 'done' | 'info';

/** Words on a page, by what they are: `read` at length, `body`, the `name` of a thing, a `note` about it, or `code`. The titles belong to Page, Card, Section and Dialog. */
export function Text({ role = 'body', tone, block, lines, live, title, id, children }: {
  role?: 'read' | 'body' | 'name' | 'note' | 'code';
  tone?: TextTone;
  /** A paragraph of its own. */
  block?: boolean;
  /** The most lines that show. */
  lines?: number;
  /** It changes by itself, and a screen reader reads it out. */
  live?: boolean | undefined;
  title?: string | undefined;
  id?: string;
  children: ReactNode;
}) {
  const Element = block ? 'p' : 'span';
  const small = role === 'note' || role === 'code';
  return <Element id={id} title={title} className="p-text" data-role={role} data-tone={tone} aria-live={live ? 'polite' : undefined} {...(lines ? { 'data-lines': lines, style: { WebkitLineClamp: lines } as CSSProperties } : {})}>{role === 'code' ? <code className="p-small">{children}</code> : small ? <span className="p-small">{children}</span> : children}</Element>;
}
