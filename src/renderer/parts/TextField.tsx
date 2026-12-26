import { useContext, type CSSProperties, type Ref } from 'react';
import { FieldTie } from './Field';

/** Takes words: one line, or as many as are written, from `lines` on. `code` is for paths and names, which are set in the code face. In a `Field` it takes its name from there, and elsewhere from `label`. */
export function TextField({ label, value, onChange, lines, code, type = 'text', placeholder, disabled, starts, inputRef }: {
  label?: string;
  value: string;
  onChange(value: string): void;
  lines?: number;
  code?: boolean;
  type?: 'text' | 'password' | 'email' | 'url' | 'number';
  placeholder?: string;
  disabled?: boolean;
  /** It has the focus as it shows. */
  starts?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const { help, invalid } = useContext(FieldTie);
  const props = {
    className: code ? 'tm-input tm-input--mono' : 'tm-input', 'aria-label': label, 'aria-describedby': help, 'aria-invalid': invalid || undefined, value, placeholder, disabled, autoFocus: starts
  } as const;
  return lines
    ? <textarea {...props} rows={lines} style={{ '--p-lines': lines } as CSSProperties} onChange={(event) => onChange(event.target.value)} />
    : <input ref={inputRef} {...props} type={type} spellCheck={code ? false : undefined} onChange={(event) => onChange(event.target.value)} />;
}
