import { Icon } from '../parts/Icon';
import type { TaskLifecycleStep } from '../model/taskLifecycle';
import { StatusGlyph, statusGlyphFor } from '../parts/State';
import { unseen } from '../parts/piece';

/**
 * The task's path through the board's lanes, always in the same four words.
 * The current stage takes a glyph only when the task needs the user, has
 * failed, or has work in flight; its exact status is announced, not repeated.
 */
export function TaskLifecycleTrack({ steps }: { steps: TaskLifecycleStep[] }) {
  return (
    <ol className="tm-lifecycle" aria-label="Lifecycle">
      {steps.map((step, index) => {
        const glyph = step.status ? statusGlyphFor(step.status.tone, Boolean(step.inFlight)) : undefined;
        return (
          <li
            key={step.key}
            className={`tm-lifecycle__step tm-lifecycle__step--${step.state}`}
            aria-current={step.state === 'current' ? 'step' : undefined}
            title={step.status?.label}
          >
            {index > 0 ? (
              <Icon name="chevron-right" className="tm-lifecycle__sep" size={13} />
            ) : null}
            {glyph ? <StatusGlyph kind={glyph} /> : null}
            <span className="tm-lifecycle__label">{step.label}</span>
            {step.status && step.status.label !== step.label ? (
              <span {...unseen}>, {step.status.label}</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
