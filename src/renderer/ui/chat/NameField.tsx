import { useEffect, useRef } from 'react';
import { TextField } from '../../parts/TextField';

/** A name that is changed where it stands: Enter and leaving it keep the new one, Escape the old one. */
export function NameField({ name, onDone }: { name: string; onDone(name: string | undefined): void }) {
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useEffect(() => { field.current?.select(); }, []);
  const done = (next: string | undefined) => {
    if (over.current) return;
    over.current = true;
    onDone(next);
  };
  return (
    <TextField ref={field} label="Name" starts defaultValue={name} maxLength={200} spellCheck={false} onBlur={(event) => done(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (event.key === 'Enter') done(event.currentTarget.value);
        if (event.key === 'Escape') done(undefined);
      }} />
  );
}
