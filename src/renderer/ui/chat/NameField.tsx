import { useEffect, useRef } from 'react';
import { TextField } from '../../parts/TextField';

/** A name that is changed where it stands: Enter and leaving it keep the new one, Escape the old one. A name that may take more lines there does so in the field (`whole`). */
export function NameField({ name, whole, onDone }: { name: string; whole?: boolean; onDone(name: string | undefined): void }) {
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useEffect(() => {
    if (!field.current) return;
    field.current.select();
    // A name longer than its field shows its first words.
    field.current.scrollLeft = 0;
  }, []);
  const done = (next: string | undefined) => {
    if (over.current) return;
    over.current = true;
    onDone(next);
  };
  return (
    <TextField ref={field} {...(whole ? { lines: 1 } : {})} label="Name" starts defaultValue={name} maxLength={200} spellCheck={false} onBlur={(event) => done(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (event.key === 'Enter') { event.preventDefault(); done(event.currentTarget.value); }
        if (event.key === 'Escape') done(undefined);
      }} />
  );
}
