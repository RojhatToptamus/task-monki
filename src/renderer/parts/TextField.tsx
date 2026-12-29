import { useContext, type CSSProperties, type InputHTMLAttributes, type Ref, type TextareaHTMLAttributes } from 'react';
import { FieldTie } from './Field';

/** What a text field does like any other of the browser: its limits, what fills it in, and what it answers to. */
type Native<Element> = Pick<InputHTMLAttributes<Element> & TextareaHTMLAttributes<Element>,
  'aria-activedescendant' | 'aria-autocomplete' | 'aria-controls' | 'aria-expanded' | 'autoComplete' | 'defaultValue' | 'id' | 'inputMode' | 'max' | 'maxLength' | 'min' | 'minLength' | 'name' | 'onBlur' | 'onFocus' | 'onKeyDown' | 'onPaste' | 'pattern' | 'readOnly' | 'onSelect' | 'required' | 'role' | 'spellCheck' | 'step'>;

/**
 * Takes words: one line, or as many as are written, from `lines` on. `code` is for paths and names, which are set in the code
 * face. In a `Field` it takes its name, its help and its error from there, and elsewhere its name from `label`.
 */
export function TextField({ label, value, onChange, lines, code, reads, type = 'text', placeholder, disabled, starts, invalid, describedBy, ref, ...native }: {
  label?: string;
  /** Without it the field keeps its words itself, as for a secret, which never enters the state of the app. */
  value?: string;
  onChange?(value: string): void;
  lines?: number;
  code?: boolean;
  /** Its words are as large as what a person reads at length. */
  reads?: boolean;
  type?: 'text' | 'password' | 'email' | 'url' | 'number';
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  /** It has the focus as it shows. */
  starts?: boolean | undefined;
  /** What it holds cannot be taken, where no `Field` says so. */
  invalid?: boolean;
  describedBy?: string | undefined;
  ref?: Ref<HTMLElement>;
} & Native<HTMLInputElement & HTMLTextAreaElement>) {
  const field = useContext(FieldTie);
  const props = {
    ...native, id: native.id ?? field.control, ref: ref as Ref<HTMLInputElement & HTMLTextAreaElement>, className: 'p-textfield', 'data-code': code || undefined, 'data-reads': reads || undefined, 'aria-label': label, 'aria-describedby': describedBy ?? field.help, 'aria-invalid': invalid || field.invalid || undefined,
    value, placeholder, disabled, autoFocus: starts, spellCheck: native.spellCheck ?? (code ? false : undefined)
  } as const;
  return lines
    ? <textarea {...props} rows={lines} style={{ '--p-lines': lines } as CSSProperties} onChange={(event) => onChange?.(event.target.value)} />
    : <input {...props} type={type} onChange={(event) => onChange?.(event.target.value)} />;
}
