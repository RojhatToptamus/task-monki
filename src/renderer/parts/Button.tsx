import { useContext, useId, useLayoutEffect, type MouseEvent, type Ref, type ButtonHTMLAttributes, type ComponentProps } from 'react';
import { Icon, type IconName } from './Icon';
import { spokenKeys } from './shortcut';
import { StackedLabel } from './stackedLabel';
import { StepReasons } from './steps';
import { Tooltip } from './Tooltip';
import type { Action, ActionState } from './useAction';

/**
 * A step in words. A surface has one `main` step. The place decides how high it is and whether a plain one has a ground.
 * `held` says why it waits: it keeps the focus and its place for the keyboard, and does nothing. `disabled` is for the moment
 * in which another step runs, and `state` with its `busy` words for its own.
 */
export function Button({ look = 'plain', icon, label, others, shortcut, state, busy, held, disabled = false, pressed, opens, controls, href, submits, describedBy, ref, onPress, children }: {
  look?: 'main' | 'plain' | 'danger';
  icon?: IconName;
  /** Its name for a screen reader, where its words alone do not say what they are about. */
  label?: string | undefined;
  /** What else it says while it stands, such as with another choice beside it: it keeps the width of the widest. */
  others?: readonly string[];
  /** The keys that do the same, in its tooltip. */
  shortcut?: string;
  state?: ActionState | undefined;
  busy?: string | undefined;
  held?: string | undefined;
  disabled?: boolean | undefined;
  /** It turns something on that stays on. */
  pressed?: boolean;
  opens?: boolean;
  controls?: string;
  /** It opens a place out of the app. */
  href?: string;
  /** It sends its form. */
  submits?: boolean;
  /** The id of what it is about, where its words do not say it. */
  describedBy?: string | undefined;
  ref?: Ref<HTMLElement>;
  onPress?(event: MouseEvent<HTMLButtonElement>): void;
  children: string;
}) {
  const id = useId();
  const say = useContext(StepReasons);
  const runs = Boolean(state?.busy);
  const waits = Boolean(held) && !runs;
  useLayoutEffect(() => {
    say?.(id, waits ? held : undefined);
    return () => say?.(id, undefined);
  }, [say, id, waits, held]);
  const words = <>
    {icon ? <Icon name={icon} /> : null}
    {busy || others ? <StackedLabel shown={busy && state?.pending ? busy : children} labels={[...new Set([children, ...(busy ? [busy] : []), ...(others ?? [])])]} centred /> : children}
  </>;
  if (href) return <a ref={ref as Ref<HTMLAnchorElement>} className="p-button" data-look={look} href={href} target="_blank" rel="noreferrer" aria-label={label}>{words}</a>;
  const button = (
    <button ref={ref as Ref<HTMLButtonElement>} type={submits ? 'submit' : 'button'} className="p-button" data-look={look} disabled={disabled && !runs && !waits} aria-disabled={waits || undefined} aria-busy={runs || undefined}
      aria-label={label} aria-keyshortcuts={shortcut ? spokenKeys(shortcut) : undefined} aria-pressed={pressed} aria-expanded={opens} aria-controls={controls} aria-describedby={[describedBy, waits ? id : ''].filter(Boolean).join(' ') || undefined}
      onClick={(event) => { if (waits || runs) event.preventDefault(); else onPress?.(event); }}>
      {words}
      {waits ? <span id={id} hidden>{held}</span> : null}
    </button>
  );
  // Always in its tooltip: one that came with the reason would draw the button anew, and the focus would fall.
  return <Tooltip label={waits ? (say ? undefined : held) : shortcut ? label ?? children : undefined} {...(shortcut && !waits ? { shortcut } : {})}>{button}</Tooltip>;
}

/**
 * One of the four button families running a step, as its state says: pressed while it runs, never
 * disabled then, and its busy label in the label's cell so its width holds (DESIGN.md 6.3).
 */
export function BusyButton({ state, label, busyLabel, otherLabels = [], disabled, ...button }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    state?: ActionState | undefined;
    label: string;
    busyLabel?: string | undefined;
    /** What its label may become while it stands, such as with another choice beside it: it keeps the width of the widest. */
    otherLabels?: readonly string[];
  }) {
  const busy = Boolean(state?.busy);
  return (
    <button type="button" {...button} disabled={disabled && !busy} aria-busy={busy || undefined}>
      {busyLabel ? <StackedLabel shown={state?.pending ? busyLabel : label} labels={[...new Set([label, busyLabel, ...otherLabels])]} centred /> : label}
    </button>
  );
}

/** A `BusyButton` that runs its step through `action`; without `onRun` it submits its form, whose submit runs the step. */
export function ActionButton<K extends string>({ action, step, onRun, ...button }:
  Omit<ComponentProps<typeof BusyButton>, 'state' | 'onClick'> & {
    action: Action<K>;
    step?: K;
    onRun?(): Promise<unknown>;
  }) {
  return <BusyButton {...button} state={action.state(step)} onClick={onRun ? () => void action.run(onRun, step) : undefined} />;
}
