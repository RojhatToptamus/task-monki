import type { ReactNode } from 'react';

/** Why a field's value cannot be taken, under the field in place of its help. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return children ? <small id={id} className="tm-field-error" role="alert">{children}</small> : null;
}
