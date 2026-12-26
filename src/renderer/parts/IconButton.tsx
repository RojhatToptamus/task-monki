import { useEffect, useId, useState, type MouseEvent, type Ref } from 'react';
import { Icon, type IconName } from './Icon';
import { spokenKeys } from './shortcut';
import { Tooltip } from './Tooltip';

/** Copies text and says for a moment that it did. */
export function useCopied(onFail?: () => void): [boolean, (text: string | Promise<string>) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async (text: string | Promise<string>) => {
    try {
      await navigator.clipboard.writeText(await text);
      setCopied(true);
    } catch {
      onFail?.();
    }
  };
  return [copied, (text) => void copy(text)];
}

/**
 * A step as a sign. Its label is its tooltip, so no sign stands without words. `pressed` is for something that stays on, `held`
 * says why it waits, and `disabled` is for the moment in which another step runs. The place decides its size.
 */
export function IconButton({ icon, label, shortcut, href, copies, onFail, pressed, opens, controls, held, busy, disabled, ref, onPress }: {
  /** One that copies has its own. */
  icon?: IconName;
  label: string;
  shortcut?: string;
  /** It opens a place out of the app. */
  href?: string;
  /** It copies this, and says so on itself. A function reads it at the press. */
  copies?: string | (() => string | Promise<string>);
  onFail?(): void;
  pressed?: boolean;
  opens?: boolean;
  controls?: string;
  held?: string | undefined;
  busy?: boolean;
  disabled?: boolean | undefined;
  ref?: Ref<HTMLButtonElement>;
  onPress?(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const id = useId();
  const [copied, copy] = useCopied(onFail);
  const name = copied ? 'Copied' : label;
  const drawing = copied ? 'check' : icon ?? 'copy';
  const sign = <><Icon name={drawing} /><Icon name={drawing} size={13} />{held ? <span id={id} hidden>{held}</span> : null}</>;
  if (href) return <Tooltip label={label}><a className="p-iconbutton" href={href} target="_blank" rel="noreferrer" aria-label={label}>{sign}</a></Tooltip>;
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    if (held || busy) return;
    if (copies !== undefined) copy(typeof copies === 'function' ? copies() : copies);
    onPress?.(event);
  };
  return (
    <Tooltip label={held ?? name} {...(shortcut && !held ? { shortcut } : {})}>
      <button ref={ref} type="button" className="p-iconbutton" aria-label={name} aria-keyshortcuts={shortcut ? spokenKeys(shortcut) : undefined} aria-pressed={pressed} aria-expanded={opens} aria-controls={controls} aria-busy={busy || undefined}
        aria-disabled={held ? true : undefined} aria-describedby={held ? id : undefined} disabled={disabled && !busy && !held} onClick={press}>{sign}</button>
    </Tooltip>
  );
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
