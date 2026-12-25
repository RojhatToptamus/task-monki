import { Icon } from './Icon';

/** The visible radio or checkbox for a choice row (`.interaction-choice`); the native input stays for semantics. */
export function ChoiceMark({ kind }: { kind: 'radio' | 'checkbox' }) {
  return (
    <span className="interaction-choice__mark" data-kind={kind} aria-hidden="true">
      {kind === 'checkbox' ? <Icon name="check" size={13} /> : null}
    </span>
  );
}
