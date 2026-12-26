import { useState, type FormEvent, type Ref } from 'react';
import { TextField } from '../parts/TextField';
import { Button } from '../parts/Button';
import type { ActionState } from '../parts/useAction';

/**
 * A secret's field and its one step, in a settings row: an agent's API key, a Git host's access
 * token. The typed secret lives here alone: the form forgets it once it got there, and with the
 * form, as when the card no longer offers it. It goes to main through the desktop's own bridge.
 */
export function KeyForm({ label, placeholder, submit, variant = 'primary', invalid, describedBy, state, disabled, fieldRef, onSave }: {
  label: string;
  placeholder: string;
  /** The step's label, and its label while pending. */
  submit: [string, string];
  /** The step's emphasis: secondary where another step on the surface is its one primary (DESIGN.md 10). */
  variant?: 'primary' | 'secondary';
  invalid: boolean;
  describedBy?: string;
  /** Its own step: pressed while the key goes, its pending label once that lasts. */
  state: ActionState;
  /** Another step of the row runs. */
  disabled: boolean;
  fieldRef?: Ref<HTMLElement>;
  onSave(key: string): Promise<boolean>;
}) {
  const [key, setKey] = useState('');
  const send = (event: FormEvent) => {
    event.preventDefault();
    const typed = key.trim();
    if (!typed || disabled || state.busy) return;
    void onSave(typed).then((kept) => { if (kept) setKey(''); });
  };
  return (
    <form className="tm-key-form" onSubmit={send}>
      <TextField ref={fieldRef} type="password" label={label} placeholder={placeholder} invalid={invalid} describedBy={describedBy}
        value={key} disabled={disabled || state.busy} autoComplete="off" onChange={setKey} />
      <Button look={variant === 'primary' ? 'main' : 'plain'} state={state} busy={submit[1]} submits disabled={disabled || !key.trim()}>{submit[0]}</Button>
    </form>
  );
}
