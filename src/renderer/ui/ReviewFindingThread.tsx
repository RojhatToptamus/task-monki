import { useId, useRef, useState } from 'react';
import { TextField } from '../parts/TextField';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import type { ReviewFindingDismissReason } from '../../shared/contracts';
import { findingLevel } from '../model/findings';
import { isBlockingFinding } from '../../shared/contracts';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import { Menu, type MenuItem } from '../parts/Menu';
import { AnswerState, ReopenAnswer, RequestItemAnswer, type ItemAnswer } from './ReviewRound';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import type { ReviewHold } from '../model/reviewRounds';
import { Segmented } from '../parts/Segmented';
import { unseen } from '../parts/piece';

/** Why a finding is dismissed: the reviewer is wrong, the code is so on purpose, or it waits. */
const DISMISS_REASON_LABELS: Record<ReviewFindingDismissReason, string> = {
  NOT_A_PROBLEM: 'Incorrect',
  ACCEPTED: 'Intentional',
  DEFERRED: 'Won’t fix now'
};

const SETTLED_LABELS: Record<ReviewFindingDismissReason, string> = {
  NOT_A_PROBLEM: 'Marked incorrect',
  ACCEPTED: 'Marked intentional',
  DEFERRED: 'Won’t fix now'
};

export function severityLabel(finding: Pick<ReviewFindingView, 'severity'>): string {
  return findingLevel(finding.severity).label;
}

/** How a dismissed finding reads: its reason, and its note when it has one. */
export function settledLabel(finding: ReviewFindingView): string {
  const label = finding.dismissal ? SETTLED_LABELS[finding.dismissal.reason] : 'Dismissed';
  return finding.dismissal?.note ? `${label}: ${finding.dismissal.note}` : label;
}

/**
 * One finding under the line it is about: the reasoning, and Ask and Dismiss on
 * its title line, always visible. Blocker and Major go in the request; a Minor or
 * Nit is added from its title line. Dismissing asks why (incorrect, intentional,
 * or not now), optionally with a note; the next review honours the reason. A
 * dismissed finding folds to a line that keeps the reason. Once the agent
 * answered it in the person's request, its state is the answer, and accepting
 * the answer folds it to a line too. Folded or open, it is one element, so the
 * keys stay on it when it folds or opens.
 */
export function ReviewFindingThread({
  finding, location, about, round, answer, focused, actionable, inRequest, dismissing, onDismissingChange, onFocus, onDismiss, onRestore, onAsk, onToggleInclude, held
}: {
  finding: ReviewFindingView;
  /** Its file and lines, above the files where no row says them. */
  location?: string;
  /** Its lines in words on its title line, where its place does not say them: "Line 12", "Lines 4–9". */
  about?: string;
  /** In a re-review: an earlier finding still open, or one the earlier review did not raise. */
  round?: 'STILL_OPEN' | 'NEW';
  /** The agent's answer to it in the person's latest request. */
  answer?: ItemAnswer;
  focused: boolean;
  actionable: boolean;
  inRequest: boolean;
  dismissing: boolean;
  onDismissingChange(open: boolean): void;
  onFocus(): void;
  onDismiss?(findingId: string, reason: ReviewFindingDismissReason, note?: string): Promise<void>;
  onRestore?(findingId: string): Promise<void>;
  onAsk?(findingId: string): void;
  onToggleInclude?(findingId: string): void;
  /** Why dismissing and restoring wait, such as the task's runner being offline: they keep their place, held. */
  held?: ReviewHold;
}) {
  const [reason, setReason] = useState<ReviewFindingDismissReason>('NOT_A_PROBLEM');
  const [note, setNote] = useState('');
  // Dismissing or restoring, one at a time; a failure stays on the thread, which keeps its input for a retry.
  const decision = useAction<'dismiss' | 'restore'>();
  const noteId = useId();
  const rootRef = useRef<HTMLElement>(null);

  const run = (step: 'dismiss' | 'restore', action: () => Promise<void>) => void decision.run(async () => {
    await action();
    onDismissingChange(false);
    setNote('');
    // What was pressed went with the fold, or with the opening: the finding keeps the keys.
    rootRef.current?.focus({ preventScroll: true });
  }, step);

  if (finding.state !== 'OPEN') {
    return (
      <article ref={rootRef} className="tm-review-thread tm-review-thread--folded" data-finding-id={finding.id} tabIndex={-1}>
        <span className="tm-review__severity" data-severity={finding.severity}>{severityLabel(finding)}</span>
        <span className="tm-review-thread__struck" title={finding.title}>{finding.title}</span>
        <span>{settledLabel(finding)}</span>
        {finding.state === 'DISMISSED' && actionable && onRestore ? (
          <Button state={decision.state('restore')} held={held?.reason} onPress={() => run('restore', () => onRestore(finding.id))}>Restore</Button>
        ) : null}
        <ActionError error={decision.error} />
      </article>
    );
  }

  if (answer?.accepted) {
    return (
      <article ref={rootRef} className="tm-review-thread tm-review-thread--folded" data-finding-id={finding.id} tabIndex={-1}>
        <span className="tm-review__severity" data-severity={finding.severity}>{severityLabel(finding)}</span>
        <span className="tm-review-answer__settled" title={finding.title}>{finding.title}</span>
        <span>Accepted</span>
        <ReopenAnswer answer={answer} />
      </article>
    );
  }

  const blocking = isBlockingFinding(finding);
  const dismissItems: MenuItem[] = [
    ...(Object.keys(DISMISS_REASON_LABELS) as ReviewFindingDismissReason[]).map((value) => ({
      id: value, label: DISMISS_REASON_LABELS[value], onSelect: () => { if (onDismiss) run('dismiss', () => onDismiss(finding.id, value)); }
    })),
    { id: 'note', label: 'With a note…', separated: true, onSelect: () => onDismissingChange(true) }
  ];
  return (
    <article
      ref={rootRef}
      className={`tm-review-thread${focused ? ' tm-review-thread--focused' : ''}${actionable ? '' : ' tm-review-thread--earlier'}`}
      data-finding-id={finding.id}
      tabIndex={-1}
      onFocus={onFocus}
      aria-label={`${severityLabel(finding)} finding: ${finding.title}`}
    >
      <header className="tm-review-thread__head">
        <span className="tm-review__severity" data-severity={finding.severity}>{severityLabel(finding)}</span>
        {round ? <span className="tm-review-thread__round">{round === 'STILL_OPEN' ? 'Still open' : 'New'}</span> : null}
        <strong>{finding.title}</strong>
        {about ? <span className="tm-review-thread__about">{about}</span> : null}
        {answer ? <AnswerState answer={answer} /> : null}
        <span className="tm-review-thread__spacer" />
        {actionable ? (
          <span className="tm-review-thread__actions">
            {/* Blocker and Major are in the request already; a suggestion is added here, or under the agent's answer once it has one. */}
            {!blocking && (!answer || inRequest) && onToggleInclude ? (
              <Button {...(inRequest ? { icon: 'check' } : {})} shortcut="F" pressed={inRequest} onPress={() => onToggleInclude(finding.id)}>{inRequest ? 'In request' : 'Add to request'}</Button>
            ) : null}
            {onAsk ? (
              <IconButton icon="side-chat" label="Ask about this finding" shortcut="A" onPress={() => onAsk(finding.id)} />
            ) : null}
            {onDismiss ? (
              <Menu
                label="Dismiss this finding"
                tooltip="Dismiss"
                side="bottom"
                icon="close"
                items={dismissItems}
                disabled={Boolean(held)}
              />
            ) : null}
          </span>
        ) : null}
      </header>
      {location ? <span className="tm-review-thread__location">{location}</span> : null}
      <p className="tm-review-thread__why">{finding.explanation}</p>
      {finding.recommendation ? <p className="tm-review-thread__fix">{finding.recommendation}</p> : null}
      {answer ? <RequestItemAnswer answer={answer} /> : null}
      {dismissing && onDismiss && !held ? (
        <form className="tm-review-thread__dismiss" onSubmit={(event) => { event.preventDefault(); run('dismiss', () => onDismiss(finding.id, reason, note.trim() || undefined)); }}>
          <Segmented label="Why dismiss it" value={reason} onChange={setReason}
            options={(Object.keys(DISMISS_REASON_LABELS) as ReviewFindingDismissReason[]).map((value) => ({ value, label: DISMISS_REASON_LABELS[value] }))} />
          <label {...unseen} htmlFor={noteId}>A note for the next review (optional)</label>
          <TextField id={noteId} starts maxLength={500} value={note} placeholder="Add a note" onChange={setNote}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onDismissingChange(false); } }} />
          <Button onPress={() => onDismissingChange(false)}>Cancel</Button>
          <Button look="main" state={decision.state('dismiss')} submits>Dismiss</Button>
        </form>
      ) : null}
      <ActionError error={decision.error} />
    </article>
  );
}
