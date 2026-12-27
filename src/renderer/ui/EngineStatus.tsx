import { useState, useSyncExternalStore, type ReactNode } from 'react';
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
import { ErrorDetail } from '../parts/Notice';
import { Pending, usePending } from '../parts/pending';
import { Button } from '../parts/Button';
import { Card } from '../parts/Card';
import { Code } from '../parts/Code';
import { ConfirmDialog } from '../parts/Dialog';
import { Empty } from '../parts/Empty';
import { Notice } from '../parts/Notice';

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
    // A percent that is read aloud each time says nothing else.
    return { content: <Pending><Empty live={!(status.state === 'starting' && status.installing)}>{words.line}</Empty></Pending>, mixed: { status: words.mixed } };
  }
  const view = engineStopped(status);
  const details = engineDetails(status);
  const update = view.step === 'update' && steps.update ? engineUpdateStep(steps.update.state) : undefined;
  const fact = view.fact ?? update?.fact;
  // A step this build cannot take (no updates of its own) leaves no place behind.
  const offered = view.step === 'update' ? Boolean(update) : Boolean(steps.engine);
  const step = (place: 'block' | 'notice') => (view.step && offered ? <EngineStepButton key={view.step} step={view.step} steps={steps} place={place} {...(status.reason === 'SERVER' ? { server: status.server } : {})} /> : null);
  return {
    content: <StoppedBlock title={view.title} {...(fact ? { fact } : {})} {...(view.command ? { command: view.command } : {})} details={details} step={step('block')} />,
    mixed: { notice: <StoppedNotice title={view.title} details={details} step={step('notice')} /> }
  };
}

/**
 * A stopped state under its page's own head: one title, at most one fact, the one step that
 * helps, a command for a terminal, the output behind Details. Nothing takes the focus; the step leads the tab order.
 */
export function StoppedBlock({ title, fact, command, step, details }: { title: string; fact?: string; command?: string; step: ReactNode; details?: string }) {
  return (
    <Card urgent title={title} note={fact} steps={step}>
      {command ? <Code copies={command}>{command}</Code> : null}
      {details ? <ErrorDetail text={details} /> : null}
    </Card>
  );
}

/** The same state on a page that holds the team's tasks too: one notice above them, which stay usable. */
export function StoppedNotice({ title, step, details }: { title: string; step: ReactNode; details?: string }) {
  return <Notice action={step} detail={details}>{title}</Notice>;
}

/** The steps that start the engine or connect again. */
const STARTS: Partial<Record<EngineStep, { label: string; busy: string }>> = {
  restart: { label: 'Restart', busy: 'Restarting…' },
  fresh: { label: 'Start fresh', busy: 'Starting…' },
  again: { label: 'Try again', busy: 'Connecting…' },
  connect: { label: 'Connect now', busy: 'Connecting…' },
  stopWork: { label: 'Stop the work and update', busy: 'Stopping…' }
};

/** The step itself: pending on the control until the state it starts replaces it (DESIGN.md 6.1). */
function EngineStepButton({ step, steps, place, server }: { step: EngineStep; steps: EngineSteps; place: 'block' | 'notice'; server?: string }) {
  // The update comes by itself once the work ends, so nothing asks for this one.
  const look = place === 'block' && step !== 'stopWork' ? 'main' : 'plain';
  const [restarting, setRestarting] = useState(false);
  const restartShown = usePending(restarting);
  const { engine } = steps;
  const [asks, setAsks] = useState(false);
  const starts = STARTS[step];
  if (starts) {
    if (!engine) return null;
    const start = () => {
      setAsks(false);
      setRestarting(true);
      void (step === 'fresh' ? engine.startFresh() : engine.restart(step === 'stopWork' ? { stopWork: true } : undefined)).catch(() => setRestarting(false));
    };
    return (
      <>
        <Button look={look} state={{ busy: restarting, pending: restartShown }} busy={starts.busy} onPress={step === 'stopWork' ? () => setAsks(true) : start}>{starts.label}</Button>
        {asks ? (
          <ConfirmDialog title={`Stop the work on ${server ?? 'the server'}?`} body="Each turn that runs there ends now. Its changes stay in the worktree."
            confirmLabel="Stop and update" onCancel={() => setAsks(false)} onConfirm={start} />
        ) : null}
      </>
    );
  }
  if (step === 'reveal') return engine ? <Button onPress={() => void engine.revealData()}>Show data folder</Button> : null;
  const update = steps.update ? engineUpdateStep(steps.update.state) : undefined;
  if (!update || !steps.update) return null;
  const actions = steps.update;
  const { run } = update;
  return <Button look={look} disabled={!run} onPress={() => { if (run) actions[run](); }}>{update.label}</Button>;
}
