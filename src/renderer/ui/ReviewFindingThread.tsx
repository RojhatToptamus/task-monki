import { useId, useRef, useState } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import type { ReviewFindingDismissReason } from '../../shared/contracts';
import { findingLevel } from '../model/findings';
import { isBlockingFinding } from '../../shared/contracts';
import type { ReviewFindingView } from '../model/reviewWorkspace';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { AnswerState, ReopenAnswer, RequestItemAnswer, type ItemAnswer } from './ReviewRound';
import { Tooltip } from './Tooltip';
import { AgentMark } from './UiIcons';
import { ActionError, useAction } from './useAction';
import type { ReviewHold } from '../model/reviewRounds';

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
          <button type="button" className="ghost-button tm-review-thread__undo" disabled={!decision.state('restore').busy && Boolean(held)}
            aria-busy={decision.state('restore').busy || undefined} aria-describedby={held?.id} onClick={() => run('restore', () => onRestore(finding.id))}>
            <Undo2 size={13} aria-hidden="true" />Restore
          </button>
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
  const dismissItems: ActionMenuItem[] = [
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
              <Tooltip label={inRequest ? 'Take out of the request' : 'Add to the request'} shortcut="F">
                <button type="button" className="ghost-button tm-review-thread__include" aria-pressed={inRequest} onClick={() => onToggleInclude(finding.id)}>
                  {inRequest ? <><Check size={13} aria-hidden="true" />In request</> : 'Add to request'}
                </button>
              </Tooltip>
            ) : null}
            {onAsk ? (
              <Tooltip label="Ask about this finding" shortcut="A">
                <button type="button" className="tm-iconbtn tm-review__mini" aria-label="Ask about this finding" onClick={() => onAsk(finding.id)}>
                  <AgentMark />
                </button>
              </Tooltip>
            ) : null}
            {onDismiss ? (
              <ActionMenu
                className="tm-review-thread__dismiss-menu"
                label="Dismiss this finding"
                tooltip="Dismiss"
                side="bottom"
                trigger={<X size={13} aria-hidden="true" />}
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
          <div className="segmented" role="group" aria-label="Why dismiss it">
            {(Object.keys(DISMISS_REASON_LABELS) as ReviewFindingDismissReason[]).map((value) => (
              <button key={value} type="button" className="segmented__btn" aria-pressed={reason === value} onClick={() => setReason(value)}>
                {DISMISS_REASON_LABELS[value]}
              </button>
            ))}
          </div>
          <label className="tm-visually-hidden" htmlFor={noteId}>A note for the next review (optional)</label>
          <input
            id={noteId}
            autoFocus
            type="text"
            maxLength={500}
            value={note}
            placeholder="Add a note"
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onDismissingChange(false); } }}
          />
          <button type="button" className="ghost-button" onClick={() => onDismissingChange(false)}>Cancel</button>
          <button type="submit" className="outline-button button--sm" aria-busy={decision.state('dismiss').busy || undefined}>Dismiss</button>
        </form>
      ) : null}
      <ActionError error={decision.error} />
    </article>
  );
}
