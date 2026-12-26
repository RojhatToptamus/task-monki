import type { ReactNode } from 'react';
import { ErrorDetail } from './ErrorDetail';

/**
 * What went wrong, or what the person must know now, where it matters (DESIGN.md §10): one sentence, and at most one
 * step at its end. It stands in its container's own gap. `page` is a page's own, on its text edge; `edge` runs from
 * edge to edge under a bar. Nothing to say draws nothing.
 */
export function Notice({ tone = 'blocked', place, action, detail, id, children }: {
  tone?: 'blocked' | 'waiting';
  place?: 'page' | 'edge';
  /** The one step that resolves it. */
  action?: ReactNode;
  /** The words behind it, for the person who wants them. */
  detail?: string | undefined;
  id?: string;
  children: ReactNode;
}) {
  if (!children) return null;
  return (
    <div id={id} className="tm-notice" data-tone={tone} data-place={place} role={tone === 'blocked' ? 'alert' : 'status'}>
      <div className="tm-notice__words">{children}{detail ? <ErrorDetail text={detail} /> : null}</div>
      {action}
    </div>
  );
}

/** Why a field's value cannot be taken, under the field in place of its help. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return children ? <small id={id} className="tm-field-error" role="alert">{children}</small> : null;
}
