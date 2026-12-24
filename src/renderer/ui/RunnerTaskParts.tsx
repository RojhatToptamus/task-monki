import { useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { Server } from 'lucide-react';
import { DecisionSlot, type SlotAction, type SlotFact } from './TaskOverview';
import { RequestDecision } from './TaskRequests';
import { BusyButton } from './useAction';

/**
 * Where a runner task runs, on the head's context line after the branch: the runner's glyph and
 * name, as the repository has its own, and while it is away its state word in the line's muted
 * ink (one vocabulary, DESIGN.md Appendix B), then Reconnecting… while this app's link is down.
 * The wheel and the preview are the page's steps, not the title row's: the Now panel, the Agent
 * tab's foot and the Preview tab hold them.
 */
export function RunnerPlace({ name, words }: { name: string; words: readonly string[] }) {
  return (
    <span className="tm-detail__repo tm-detail__runner">
      <Server size={13} aria-label="Runner" />
      <span>{name}</span>
      {words.map((word) => <span key={word}>{word}</span>)}
    </span>
  );
}

/**
 * Where a Runner task runs, where a list names a local task's repository: the runner's glyph, so its
 * name never reads as a repository's, and while it is away its state word after it.
 */
export function RunnerTag({ name, state, className }: { name: string; state?: string; className?: string }) {
  return (
    <span className={className ? `${className} tm-runner-tag` : 'tm-runner-tag'}>
      <Server size={13} aria-label="Runner" />
      <span className="tm-runner-tag__name">{name}</span>
      {state ? <span className="tm-runner-tag__state">{state}</span> : null}
    </span>
  );
}

/**
 * The composer's place on the Agent tab for someone who does not drive: who drives, why a step
 * waits, then the steps open to them, in the composer's own frame at its toolbar height. Asking
 * stays quiet beside the wheel; the wheel is the primary while nobody drives.
 */
export function RunnerDriveBar({ who, steps, menu }: {
  /** Who drives, who took the wheel first when the reader's own try lost, or why it did not move. */
  who: SlotFact;
  steps: ReadonlyArray<SlotAction & { look: 'primary' | 'outline' | 'ghost' }>;
  /** The conversation's menu, last: the reader's own setting on it. */
  menu?: ReactNode;
}) {
  const reasonId = useId();
  const reason = steps.find((step) => step.disabled && !step.state?.busy && step.reason)?.reason;
  return (
    <div className="tm-drivebar">
      <span className={`tm-drivebar__who${who.tone ? ` tm-drivebar__who--${who.tone}` : ''}`} aria-live="polite">{who.text}</span>
      {reason ? <span id={reasonId} className="tm-drivebar__reason">{reason}</span> : null}
      {steps.map((step) => (
        <BusyButton key={step.label} className={`${step.look}-button button--sm`} state={step.state} label={step.label} busyLabel={step.busyLabel}
          icon={step.icon ? <step.icon size={13} aria-hidden="true" /> : null} disabled={step.disabled}
          aria-describedby={step.disabled && step.reason ? reasonId : undefined} onClick={step.onClick} />
      ))}
      {menu}
    </div>
  );
}

/**
 * A request holding the Now panel of a Runner task: the oldest one waiting on the driver,
 * to pass on or decline, or the person's own, back from the agent, to check. Its title is the
 * task's word, as the card says it; the request is quoted with its author in front, and the link
 * at the title's right opens where the rest is read: the requests, or the changes its turn left.
 * Deciding here moves the focus to the panel's title, which the next request then takes.
 */
export function RequestSlot({ title, author, link, error, ...decision }: {
  title: string;
  /** "You", or the author's name. */
  author: string;
  link: { label: string; onClick(): void };
  /** Why the last decision on it did not reach the hub. */
  error?: string;
  /** A decision on the request was taken here: the page keeps the focus in the panel until it moves on. */
  onDecided?(requestId: string): void;
} & Omit<ComponentProps<typeof RequestDecision>, 'place' | 'reasonId'>) {
  const { onDecided, ...steps } = decision;
  const headline = useRef<HTMLHeadingElement>(null);
  // The steps hold while the hub answers, which would drop the focus: the title keeps it.
  const decide = <A extends unknown[]>(handler: (...args: A) => void) => (...args: A) => {
    headline.current?.focus({ preventScroll: true });
    onDecided?.(steps.request.id);
    handler(...args);
  };
  return (
    <DecisionSlot>
      <div className="tm-slot__head">
        <div className="tm-osection__head">
          <h3 ref={headline} className="tm-slot__headline" tabIndex={-1}>{title}</h3>
          <div className="tm-osection__aside">
            <button type="button" className="tm-osection__link" onClick={link.onClick}>{link.label}</button>
          </div>
        </div>
        <p className="tm-slot__reported tm-slot__reported--clamped"><span>{author}</span> {steps.request.text}</p>
      </div>
      {/* Keyed by the request, so a note begun on one never carries to the next that takes its place. */}
      <RequestDecision key={steps.request.id} place="slot" {...steps}
        onAccept={decide(steps.onAccept)} onDecline={decide(steps.onDecline)} onJudge={decide(steps.onJudge)} />
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
    </DecisionSlot>
  );
}
