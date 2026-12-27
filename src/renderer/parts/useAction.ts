import { useRef, useState } from 'react';
import { usePending } from './pending';

/** The person canceled a question that a step asked: the step ends, and nothing says so. */
export class Canceled extends Error {}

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
  /** Runs `work` unless a step is in flight; resolves whether it ran and succeeded. A `Canceled` one did not, and has no failure. */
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
        if (!(caught instanceof Canceled)) setLast({ step, error: caught instanceof Error ? caught : new Error('That did not work.') });
        return false;
      } finally {
        inFlight.current = false;
        setRunning(undefined);
      }
    },
    clear: () => setLast(undefined)
  };
}
