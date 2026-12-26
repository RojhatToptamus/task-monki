import { useState, type FormEvent } from 'react';
import type { ActionState } from '../parts/useAction';
import { BusyButton } from '../parts/Button';

/**
 * A secret's field and its one step, in a settings row: an agent's API key, a Git host's access
 * token. The typed secret lives here alone: the form forgets it once it got there, and with the
 * form, as when the card no longer offers it. It goes to main through the desktop's own bridge.
 */
export function KeyForm({ label, placeholder, submit, variant = 'primary', invalid, describedBy, state, disabled, onSave }: {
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
      <input className="tm-input tm-key-form__field" type="password" aria-label={label} placeholder={placeholder}
        aria-invalid={invalid} {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        value={key} disabled={disabled || state.busy} autoComplete="off" spellCheck={false} data-next-step=""
        onChange={(event) => setKey(event.target.value)} />
      <BusyButton type="submit" className={variant === 'primary' ? 'primary-button' : 'outline-button'} state={state} label={submit[0]} busyLabel={submit[1]}
        disabled={disabled || !key.trim()} />
    </form>
  );
}
