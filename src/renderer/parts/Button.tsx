import { useContext, useId, useLayoutEffect, type ButtonHTMLAttributes, type ComponentProps } from 'react';
import { Icon, type IconName } from './Icon';
import { StackedLabel } from './stackedLabel';
import { StepReasons } from './steps';
import { Tooltip } from './Tooltip';
import type { Action, ActionState } from './useAction';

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

/**
 * A step in words. A surface has one `main` step. The place decides how high it is and whether a plain one has a ground.
 * `held` says why it waits: it keeps the focus and its place for the keyboard, and does nothing. `disabled` is for the moment
 * in which another step runs, and `state` with its `busy` words for its own.
 */
export function Button({ look = 'plain', icon, state, busy, held, disabled = false, opens, controls, submits, onPress, children }: {
  look?: 'main' | 'plain' | 'danger';
  icon?: IconName;
  state?: ActionState | undefined;
  busy?: string;
  held?: string | undefined;
  disabled?: boolean;
  opens?: boolean;
  controls?: string;
  /** It sends its form. */
  submits?: boolean;
  onPress?(): void;
  children: string;
}) {
  const id = useId();
  const say = useContext(StepReasons);
  const runs = Boolean(state?.busy);
  const waits = Boolean(held) && !runs;
  useLayoutEffect(() => {
    say?.(id, held);
    return () => say?.(id, undefined);
  }, [say, id, held]);
  const button = (
    <button type={submits ? 'submit' : 'button'} className="p-button" data-look={look} disabled={disabled && !runs} aria-disabled={waits || undefined} aria-busy={runs || undefined}
      aria-expanded={opens} aria-controls={controls} aria-describedby={waits ? id : undefined} onClick={(event) => { if (waits || runs) event.preventDefault(); else onPress?.(); }}>
      {icon ? <Icon name={icon} /> : null}
      {busy ? <StackedLabel shown={state?.pending ? busy : children} labels={[children, busy]} centred /> : children}
      {waits ? <span id={id} hidden>{held}</span> : null}
    </button>
  );
  // Always in its tooltip: one that came with the reason would draw the button anew, and the focus would fall.
  return <Tooltip label={say || !waits ? undefined : held}>{button}</Tooltip>;
}
