import { useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CircleX } from 'lucide-react';
import type { LocalEngine } from '../api/platform/platform';
import type { HostStatus } from '../../shared/host/desktopHost';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';
import {
  engineDetails,
  engineStopped,
  engineUpdateStep,
  engineWait,
  type EngineNotReady,
  type EngineStep
} from '../model/localEngine';
import { DisclosureChevron } from './DisclosureChevron';
import { Pending, usePending } from './pending';
import { BusyButton } from './useAction';

const READY: HostStatus = { state: 'ready' };
const noChanges = () => () => undefined;
const ready = () => READY;

/**
 * This computer's engine status; always ready where there is no engine to wait for. Read from the
 * transport itself, so a change between render and subscribe is not missed.
 */
export function useEngineStatus(engine: LocalEngine | undefined): HostStatus {
  const status = engine ? engine.status : ready;
  return useSyncExternalStore(engine ? engine.onStatus : noChanges, status, status);
}

/**
 * What stands for this computer's parts while its engine is not ready, for the app to
 * place: on a page of its own, under that page's head, the wait's line or the stopped block; on a
 * page that holds the team's tasks beside its own, a status on the title's line or one notice above them.
 */
export interface EngineView {
  content: ReactNode;
  mixed: { status: string } | { notice: ReactNode };
}

/** What a stopped state's step acts on: the engine, and the window's own updates where it has them. */
export interface EngineSteps {
  engine?: LocalEngine;
  update?: { state: SoftwareUpdateState; check(): void; download(): void; install(): void };
}

export function engineView(status: EngineNotReady, steps: EngineSteps): EngineView {
  if (status.state !== 'stopped') {
    const words = engineWait(status);
    return { content: <Pending><p className="tm-engine-wait" role="status">{words.line}</p></Pending>, mixed: { status: words.mixed } };
  }
  const view = engineStopped(status);
  const details = engineDetails(status);
  const update = view.step === 'update' && steps.update ? engineUpdateStep(steps.update.state) : undefined;
  const fact = view.fact ?? update?.fact;
  // A step this build cannot take (no updates of its own) leaves no place behind.
  const offered = view.step === 'update' ? Boolean(update) : Boolean(steps.engine);
  const step = (place: 'block' | 'notice') => (offered ? <EngineStepButton step={view.step} steps={steps} place={place} /> : null);
  return {
    content: <StoppedBlock title={view.title} {...(fact ? { fact } : {})} details={details} step={step('block')} />,
    mixed: { notice: <StoppedNotice title={view.title} details={details} step={step('notice')} /> }
  };
}

/**
 * A stopped state under its page's own head: one title, at most one fact, the one step that
 * helps, the output behind Details. Nothing takes the focus; the step leads the tab order.
 */
export function StoppedBlock({ title, fact, step, details }: { title: string; fact?: string; step: ReactNode; details?: string }) {
  return (
    <div role="alert" className="tm-engine-stopped">
      <div className="tm-engine-stopped__head">
        <h2>{title}</h2>
        {fact ? <p>{fact}</p> : null}
      </div>
      {step ? <div className="tm-engine-stopped__actions">{step}</div> : null}
      {details ? (
        <details className="tm-raw">
          <summary className="tm-disclosure__label"><DisclosureChevron />Details</summary>
          <pre>{details}</pre>
        </details>
      ) : null}
    </div>
  );
}

/** The same state on a page that holds the team's tasks too: one notice above them, which stay usable. */
export function StoppedNotice({ title, step, details }: { title: string; step: ReactNode; details?: string }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <>
      <div role="alert" className="tm-error tm-error--page tm-engine-notice">
        <CircleX size={16} aria-hidden="true" />
        <span>{title}</span>
        <span className="tm-engine-notice__actions">
          {/* The page block's disclosure, in the notice's ink. */}
          {details ? (
            <button type="button" className="ghost-button button--sm tm-disclosure__label tm-engine-notice__toggle"
              aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((shown) => !shown)}>
              <DisclosureChevron />Details
            </button>
          ) : null}
          {step}
        </span>
      </div>
      {open && details ? <pre id={detailsId} className="tm-engine-notice__details">{details}</pre> : null}
    </>
  );
}

/** The step itself: pending on the control until the state it starts replaces it (DESIGN.md 6.1). */
function EngineStepButton({ step, steps, place }: { step: EngineStep; steps: EngineSteps; place: 'block' | 'notice' }) {
  const [restarting, setRestarting] = useState(false);
  const restartShown = usePending(restarting);
  const quiet = place === 'notice' ? 'ghost-button button--sm' : undefined;
  if (step === 'restart' || step === 'fresh') {
    const { engine } = steps;
    const [label, busyLabel] = step === 'fresh' ? ['Start fresh', 'Starting…'] : ['Restart', 'Restarting…'];
    if (!engine) return null;
    return (
      <BusyButton className={quiet ?? 'primary-button'} state={{ busy: restarting, pending: restartShown }} label={label!} busyLabel={busyLabel!}
        onClick={() => {
          if (restarting) return;
          setRestarting(true);
          void (step === 'fresh' ? engine.startFresh() : engine.restart()).catch(() => setRestarting(false));
        }} />
    );
  }
  if (step === 'reveal') {
    const { engine } = steps;
    return engine ? <button type="button" className={quiet ?? 'outline-button'} onClick={() => void engine.revealData()}>Show data folder</button> : null;
  }
  const update = steps.update ? engineUpdateStep(steps.update.state) : undefined;
  if (!update || !steps.update) return null;
  const actions = steps.update;
  const run = update.run;
  return (
    <button type="button" className={quiet ?? 'primary-button'} disabled={!run}
      onClick={() => {
        if (run === 'check') actions.check();
        else if (run === 'download') actions.download();
        else if (run === 'install') actions.install();
      }}>
      {update.label}
    </button>
  );
}
