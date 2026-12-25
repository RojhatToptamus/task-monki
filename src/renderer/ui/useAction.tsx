import { useContext, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from 'react';
import { errorDetail, HostRequestError } from '../api/hostTransports';
import { refusalStep } from '../model/teamDriving';
import { ErrorDetail } from './ErrorDetail';
import { usePending } from './pending';
import { StackedLabel } from './StackedLabel';
import { HubSessionContext } from './team/useHubSession';

/** The control that runs one step (DESIGN.md 6.5). */
export interface ActionState {
  /** Pressed: from the press until its pending mark ends. It refuses another press meanwhile. */
  busy: boolean;
  /** Its busy label shows: once the step has lasted `--motion-wait`, for at least `--motion-hold`. */
  pending: boolean;
  /** Its last run's failure, kept until it runs again. */
  error?: Error;
}

export interface Action<K extends string = string> {
  /** The step in flight, at once. */
  running?: K;
  /** The last run's failure, whichever step it was. */
  error?: Error;
  state(step?: K): ActionState;
  /** Runs `work` unless a step is in flight; resolves whether it ran and succeeded. */
  run(work: () => Promise<unknown>, step?: K): Promise<boolean>;
  /** Drops the last failure, where the person put away what it was about (a form they closed). */
  clear(): void;
}

const ONLY = 'run';

/**
 * Steps a surface runs one at a time, each named by the control that pressed it so that control
 * alone shows busy. A failure goes back to the surface, which says it where the step was taken.
 * Steps that do not conflict take separate hooks.
 */
export function useAction<K extends string = string>(): Action<K> {
  const inFlight = useRef(false);
  const [running, setRunning] = useState<K>();
  const [last, setLast] = useState<{ step: K; error?: Error }>();
  const shown = usePending(running !== undefined);
  return {
    ...(running ? { running } : {}),
    ...(last?.error ? { error: last.error } : {}),
    state(step = ONLY as K) {
      const pending = shown && last?.step === step;
      return { busy: running === step || pending, pending, ...(last?.step === step && last.error ? { error: last.error } : {}) };
    },
    async run(work, step = ONLY as K) {
      // One step at a time; the control its pending mark still holds refuses another press (DESIGN.md 6.5).
      if (inFlight.current || (shown && last?.step === step)) return false;
      inFlight.current = true;
      setRunning(step);
      setLast({ step });
      try {
        await work();
        return true;
      } catch (caught) {
        setLast({ step, error: caught instanceof Error ? caught : new Error('That did not work.') });
        return false;
      } finally {
        inFlight.current = false;
        setRunning(undefined);
      }
    },
    clear: () => setLast(undefined)
  };
}

/**
 * One of the four button families running a step, as its state says: pressed while it runs, never
 * disabled then, and its busy label in the label's cell so its width holds (DESIGN.md 6.3).
 */
export function BusyButton({ state, label, busyLabel, otherLabels = [], icon, disabled, ...button }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    state?: ActionState | undefined;
    label: string;
    busyLabel?: string | undefined;
    /** What its label may become while it stands, such as with another choice beside it: it keeps the width of the widest. */
    otherLabels?: readonly string[] | undefined;
    icon?: ReactNode;
  }) {
  const busy = Boolean(state?.busy);
  return (
    <button type="button" {...button} disabled={disabled && !busy} aria-busy={busy || undefined}>
      {icon}
      {busyLabel || otherLabels.length ? <StackedLabel shown={state?.pending && busyLabel ? busyLabel : label} labels={[...new Set([label, ...(busyLabel ? [busyLabel] : []), ...otherLabels])]} centred={!icon} /> : label}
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

/** The refusal behind a failure, as the hub or the runner coded it, kept as its cause where it was reworded. */
export function refusalCode(caught: unknown): string | undefined {
  const refused = caught instanceof Error && caught.cause instanceof HostRequestError ? caught.cause : caught;
  return refused instanceof HostRequestError ? refused.code : undefined;
}

/**
 * A step's failure, where the step was taken, with the one step that resolves it beside it: `action`,
 * such as Retry, or, for one that needs the person's GitHub link, linking it again.
 */
export function ActionError({ error, className, action }: { error: Error | undefined; className?: string; action?: ReactNode }) {
  const hub = useContext(HubSessionContext);
  if (!error) return null;
  const reconnect = hub && refusalStep(refusalCode(error) ?? '') === 'RECONNECT_GITHUB' ? hub.reconnectGitHub : undefined;
  const step = reconnect ? <button type="button" className="ghost-button button--sm" onClick={reconnect}>Reconnect GitHub</button> : action;
  const detail = errorDetail(error);
  const classes = ['tm-error', step ? 'tm-error--action' : '', className ?? ''].filter(Boolean).join(' ');
  if (detail) return <div className={classes} role="alert">{error.message}<ErrorDetail text={detail} />{step}</div>;
  return (
    <p className={classes} role="alert">
      {error.message}
      {step}
    </p>
  );
}
