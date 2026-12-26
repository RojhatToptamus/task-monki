import { useRef } from 'react';

/** A name that is changed where it stands: Enter and leaving it keep the new one, Escape the old one. */
export function NameField({ name, className, onDone }: { name: string; className: string; onDone(name: string | undefined): void }) {
  const over = useRef(false);
  const done = (next: string | undefined) => {
    if (over.current) return;
    over.current = true;
    onDone(next);
  };
  return (
    <input className={className} aria-label="Name" defaultValue={name} autoFocus maxLength={200} spellCheck={false} onFocus={(event) => event.target.select()}
      onBlur={(event) => done(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (event.key === 'Enter') done(event.currentTarget.value);
        if (event.key === 'Escape') done(undefined);
      }} />
  );
}
