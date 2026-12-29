import type { CSSProperties, ReactNode } from 'react';
import { unseen } from './piece';

/** What the ink of words says: how loud they are, or a state. */
export type TextTone = 'soft' | 'quiet' | 'waiting' | 'failed' | 'done' | 'info';

/** Words on a page, by what they are: `read` at length, `body`, the `name` of a thing, a `note` about it, `code`, or the `figure` that a page is about. The titles belong to Page, Card, Section and Dialog. */
export function Text({ role = 'body', tone, strong, struck, block, lines, live, title, id, children }: {
  role?: 'read' | 'body' | 'name' | 'note' | 'code' | 'figure';
  tone?: TextTone;
  /** It leads the words beside it. */
  strong?: boolean;
  /** It counts no more. */
  struck?: boolean;
  /** A paragraph of its own. */
  block?: boolean;
  /** The most lines that show. */
  lines?: number;
  /** It changes by itself, and a screen reader reads it out, or `now` breaks in with it. */
  live?: boolean | 'now' | undefined;
  title?: string | undefined;
  id?: string;
  children: ReactNode;
}) {
  const Element = block ? 'p' : 'span';
  const small = role === 'note' || role === 'code';
  return <Element id={id} title={title} className="p-text" data-role={role} data-tone={tone} data-strong={strong || undefined} data-struck={struck || undefined} role={live === 'now' ? 'alert' : live ? 'status' : undefined} {...(lines ? { 'data-lines': lines, style: { WebkitLineClamp: lines } as CSSProperties } : {})}>{role === 'code' ? <code className="p-small">{children}</code> : small ? <span className="p-small">{children}</span> : children}</Element>;
}

/** Short signs, such as "3/8", which a screen reader says in `words`. */
export function Spoken({ words, children }: { words: string; children: ReactNode }) {
  return <><span aria-hidden="true">{children}</span><span {...unseen}>{words}</span></>;
}

/** A time of the day as the system writes it, with the whole date in its tooltip. */
export function Time({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return <time dateTime={value} title={date.toLocaleString()}>{new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)}</time>;
}
