import { createContext, useId, type ReactNode } from 'react';

/** Why a field's value cannot be taken, under the field in place of its help. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return children ? <small id={id} className="p-field-error" role="alert">{children}</small> : null;
}

/** What ties a control to its field: the id it takes from there, the id of its name, of its help or its error, and whether what it holds cannot be taken. */
export const FieldTie = createContext<{ control?: string; name?: string; help?: string; invalid?: boolean }>({});

/** The name of a control in a form, its help, and in place of the help why its value cannot be taken. `end`: a step at the end of the name. As a `group` it names several controls that belong together. */
export function Field({ label, end, help, error, group, children }: { label: string; end?: ReactNode; help?: ReactNode; error?: string | undefined; group?: boolean; children?: ReactNode }) {
  const id = useId();
  return (
    <div className="p-field" {...(group ? { role: 'group', 'aria-labelledby': `${id}-name`, ...(help ? { 'aria-describedby': `${id}-help` } : {}) } : {})}>
      {group ? <span id={`${id}-name`} className="p-field__name">{label}</span> : <label id={`${id}-name`} className="p-field__name" htmlFor={id}>{label}</label>}
      {end ? <div className="p-field__end p-quiet">{end}</div> : null}
      <FieldTie.Provider value={group ? {} : { control: id, name: `${id}-name`, ...(error || help ? { help: `${id}-help`, invalid: Boolean(error) } : {}) }}>{children}</FieldTie.Provider>
      {error ? <FieldError id={`${id}-help`}>{error}</FieldError> : help ? <small id={`${id}-help`} className="p-field__help" data-words="">{help}</small> : null}
    </div>
  );
}
