import { useEffect, useId, useState } from 'react';
import { Icon, type IconName } from './Icon';
import { Tooltip } from './Tooltip';

/** Copies text and reports success for a moment, so the control that copied can say so itself. */
export function useCopied(onError?: () => void): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = (text: string) => {
    const write = navigator.clipboard?.writeText(text);
    if (!write) return onError?.();
    void write.then(() => setCopied(true), () => onError?.());
  };
  return [copied, copy];
}

/** The copy glyph, swapped for a check while the copy is confirmed. */
export function CopyGlyph({ copied, size = 16 }: { copied: boolean; size?: 13 | 16 }) {
  return copied ? <Icon name="check" size={size} /> : <Icon name="copy" size={size} />;
}

/** An icon button that copies a value; it confirms on itself rather than elsewhere on the page. */
export function CopyIconButton({ value, label, size = 16, className = 'tm-iconbtn', onError }: {
  /** The text, or a function that reads it when the button is pressed. */
  value: string | (() => string);
  /** What is copied, as the button's accessible name, such as "Copy response". */
  label: string;
  size?: 13 | 16;
  className?: string;
  onError?(): void;
}) {
  const [copied, copy] = useCopied(onError);
  const name = copied ? 'Copied' : label;
  return (
    <Tooltip label={name}>
      <button type="button" className={className} aria-label={name} onClick={() => copy(typeof value === 'function' ? value() : value)}>
        <CopyGlyph copied={copied} size={size} />
      </button>
    </Tooltip>
  );
}

/** A step as a sign. Its label is its tooltip, so no sign stands without words. `pressed` is for something that stays on, and `held` says why it waits. */
export function IconButton({ icon, label, shortcut, href, pressed, opens, controls, held, busy, onPress }: {
  icon: IconName;
  label: string;
  shortcut?: string;
  /** It opens a place out of the app. */
  href?: string;
  pressed?: boolean;
  opens?: boolean;
  controls?: string;
  held?: string | undefined;
  busy?: boolean;
  onPress?(): void;
}) {
  const id = useId();
  const sign = <><Icon name={icon} />{held ? <span id={id} hidden>{held}</span> : null}</>;
  return (
    <Tooltip label={held ?? label} {...(shortcut && !held ? { shortcut } : {})}>
      {href ? <a className="p-iconbutton" href={href} target="_blank" rel="noreferrer" aria-label={label}>{sign}</a>
        : <button type="button" className="p-iconbutton" aria-label={label} aria-pressed={pressed} aria-expanded={opens} aria-controls={controls} aria-busy={busy || undefined}
          aria-disabled={held ? true : undefined} aria-describedby={held ? id : undefined} onClick={() => { if (!held && !busy) onPress?.(); }}>{sign}</button>}
    </Tooltip>
  );
}
