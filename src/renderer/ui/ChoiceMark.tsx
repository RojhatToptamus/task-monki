import { Check } from 'lucide-react';

/** The visible radio or checkbox for a choice row (`.interaction-choice`); the native input stays for semantics. */
export function ChoiceMark({ kind }: { kind: 'radio' | 'checkbox' }) {
  return (
    <span className="interaction-choice__mark" data-kind={kind} aria-hidden="true">
      {kind === 'checkbox' ? <Check size={13} /> : null}
    </span>
  );
}
