import type { ButtonHTMLAttributes, ComponentProps } from 'react';
import { StackedLabel } from './stackedLabel';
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
