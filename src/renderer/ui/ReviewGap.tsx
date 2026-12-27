import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { gapSteps } from '../model/reviewContext';
import type { ReviewDiffRow } from '../model/reviewWorkspace';
import { pluralize } from '../model/formatting';
import { keepInView } from './travel';
import { useOptionalReviewActions } from './useReviewModel';
import { IconButton } from '../parts/IconButton';
import { pieces } from '../parts/piece';
import { DiffGap } from '../parts/Diff';

type GapRow = Extract<ReviewDiffRow, { kind: 'gap' }>;

/**
 * The unchanged lines between two hunks, as one dense row. When the checkout
 * still holds the captured file, the row is the control: its label shows every
 * hidden line, and a gap longer than one step also opens 20 lines at a time from
 * the gutter, up from the change below or down from the change above. Revealed
 * lines become ordinary rows and the gap shrinks, or goes when none are left.
 * `end`: the step of the change that it leads into.
 */
export function ReviewGap({ row, end, onReveal }: { row: GapRow; end?: ReactNode; onReveal?(from: number, to: number): void }) {
  const actions = useOptionalReviewActions();
  const words = pluralize(row.hidden, 'unchanged line');
  if (!row.reveal || !onReveal || !actions) return <DiffGap words={row.hidden > 0 ? words : undefined} heading={row.heading} end={end} />;
  const steps = gapSteps(row.reveal);
  const reveal = (range: readonly [number, number]) => (event: ReactMouseEvent<HTMLElement>) =>
    revealInPlace(actions.scroller(), event, () => onReveal(range[0], range[1]));
  return (
    <DiffGap words={words} heading={row.heading} end={end} label={`Expand ${words}`} onPress={reveal([row.reveal.from, row.reveal.to])} steps={<>
      {steps.up ? <IconButton icon="lines-above" label="Expand up" onPress={reveal(steps.up)} /> : null}
      {steps.down ? <IconButton icon="lines-below" label="Expand down" onPress={reveal(steps.down)} /> : null}
    </>} />
  );
}

/**
 * Reveals lines so that nothing above the gap moves: the file grows downward
 * from it, as it reads. The browser's scroll anchoring would otherwise pick a
 * row below and shift the page by part of the new height. A step whose button
 * goes (the gap is down to one step) hands focus to the gap's label, and a step
 * taken from the keyboard keeps its control in view, wherever the gap moved to.
 */
function revealInPlace(scroller: HTMLElement | null, event: ReactMouseEvent<HTMLElement>, reveal: () => void) {
  const control = event.currentTarget;
  const row = control.closest(pieces('review-gap'));
  const top = scroller?.scrollTop;
  flushSync(reveal);
  if (scroller && top !== undefined) scroller.scrollTop = top;
  const focused = control.isConnected ? control : row?.isConnected ? row.querySelector<HTMLElement>(pieces('review-gap-label')) : null;
  if (focused !== control) focused?.focus({ preventScroll: true });
  if (event.detail === 0 && scroller && focused) keepInView(scroller, focused);
}
