import { createContext, useId, type ReactNode } from 'react';

/** Why a field's value cannot be taken, under the field in place of its help. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return children ? <small id={id} className="tm-field-error" role="alert">{children}</small> : null;
}

/** What ties a control to its field: the id of its help or its error, and whether what it holds cannot be taken. */
export const FieldTie = createContext<{ help?: string; invalid?: boolean }>({});

/** The name of a control in a form, its help, and in place of the help why its value cannot be taken. `end`: a step at the end of the name. */
export function Field({ label, end, help, error, children }: { label: string; end?: ReactNode; help?: ReactNode; error?: string | undefined; children: ReactNode }) {
  const id = useId();
  return (
    <div className="p-field">
      <label className="p-field__name"><span>{label}</span>
        <FieldTie.Provider value={error || help ? { help: id, invalid: Boolean(error) } : {}}>{children}</FieldTie.Provider></label>
      {end ? <div className="p-field__end p-quiet">{end}</div> : null}
      {error ? <FieldError id={id}>{error}</FieldError> : help ? <small id={id} className="p-field__help">{help}</small> : null}
    </div>
  );
}
