import { useEffect, useLayoutEffect, useId, useRef, type RefObject } from 'react';
import { StepReasons, saidHere } from '../parts/steps';
import { TextField } from '../parts/TextField';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Icon } from '../parts/Icon';
import type { ReviewComment } from '../../shared/contracts';
import { formatFindingLocation } from '../model/findings';
import { isBlockingFinding, remoteProviderName } from '../../shared/contracts';
import { formatCommentLocation } from '../model/formatting';
import { discussionAuthor, discussionSummary, formatDiscussionLocation } from '../model/pullRequestFeedback';
import type { ReviewRequestPlan } from '../model/reviewFollowUp';
import { settledLabel, severityLabel } from './ReviewFindingThread';
import { SUBMIT_SHORTCUT } from '../parts/Tooltip';
import { Presence, usePresenceProps } from '../parts/presence';
import { ActionError } from '../parts/Notice';
import { type ActionState } from '../parts/useAction';
import { PanelHead } from '../parts/Pane';
import { SectionHead } from '../parts/Section';
import { StateWord } from '../parts/State';
import { Disclosure } from '../parts/Disclosure';
import { piece, unseen } from '../parts/piece';

export interface ReviewRequestAction {
  disabledReason?: string;
  /** Sending, and why it last failed. */
  state?: ActionState;
  onSubmit(): void;
  /** The exact text the implementation agent will receive. */
  instruction(): string;
}

export interface ReviewFinishAction {
  label: string;
  disabledReason?: string;
  /** Under way, and why it last failed. */
  state?: ActionState;
  onRun(): void;
}

export interface ReviewOutcomeProps {
  plan: ReviewRequestPlan;
  comments: readonly ReviewComment[];
  note: string;
  onNoteChange(note: string): void;
  request?: ReviewRequestAction;
  /** With nothing to send, the step that finishes the task: the Overview's next action. */
  finish?: ReviewFinishAction;
  /** Whether the foot's step is the tab's primary; an out-of-date review's run leads until a request is written. */
  leads: boolean;
  sheetOpen: boolean;
  onSheetOpenChange(open: boolean): void;
  onIncludeFinding(findingId: string, included: boolean): void;
  onIncludeDiscussion(discussionId: string, included: boolean): void;
  /** A blocking finding leaves the request only by being dismissed. */
  onDismissFinding(findingId: string): void;
  onDeleteComment(commentId: string): void;
  onShowFinding(findingId: string): void;
  onShowComment(commentId: string): void;
  onShowDiscussion(discussionId: string): void;
}

function count(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`;
}

/**
 * The foot of the Review tab: what the request holds, a note for the agent, and
 * the tab's one decision. It is always here while a decision is possible, so it
 * never appears under the reader; it changes its words. With something queued
 * the decision is Request changes; with nothing, it is the step that finishes
 * the task. The summary opens the request sheet.
 */
export function ReviewOutcome(props: ReviewOutcomeProps) {
  const { plan, comments, request, finish } = props;
  const sheetId = useId();
  const summaryRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  // A sheet that closes on its own, once sent or emptied, takes the focus it held with it; the note gets it back.
  const sheetWasOpen = useRef(props.sheetOpen);
  useEffect(() => {
    if (sheetWasOpen.current && !props.sheetOpen && (!document.activeElement || document.activeElement === document.body)) {
      noteRef.current?.focus();
    }
    sheetWasOpen.current = props.sheetOpen;
  }, [props.sheetOpen]);
  const findings = plan.send;
  const queued = plan.queued;
  const discussions = plan.discussions;
  const platform = discussions[0] ? remoteProviderName(discussions[0].provider) : '';
  const verb = requestVerb(plan, comments);
  const summary = findings.length || discussions.length || comments.length
    ? [
      findings.length ? count(findings.length, 'fix', 'fixes') : '',
      discussions.length ? count(discussions.length, `${platform} comment`, `${platform} comments`) : '',
      comments.length ? count(comments.length, 'comment', 'comments') : ''
    ].filter(Boolean).join(', ')
    : plan.reviewNotes ? 'Review notes' : 'Note';
  const primary = queued && request ? (
    <>
      {request.disabledReason ? <span className="tm-review__request-reason" aria-hidden="true">{request.disabledReason}</span> : null}
      <Button look={props.sheetOpen ? 'plain' : 'main'} shortcut={SUBMIT_SHORTCUT} state={request.state} held={request.disabledReason} onPress={request.onSubmit}>{verb}</Button>
    </>
  ) : !queued && finish ? (
    <>
      {finish.disabledReason ? <span className="tm-review__request-reason" aria-hidden="true">{finish.disabledReason}</span> : null}
      <Button look={props.leads ? 'main' : 'plain'} state={finish.state} held={finish.disabledReason} onPress={finish.onRun}>{finish.label}</Button>
    </>
  ) : null;

  return (
    <div className="tm-review__foot" {...piece('sheet-foot')}>
      {/* The foot's step says why it failed above it, until it runs again. */}
      <ActionError error={(queued ? request?.state : finish?.state)?.error} place="edge" />
      <div className="tm-review__request">
        <label className="tm-review__note">
          <span {...unseen}>A note for the agent</span>
          <TextField ref={noteRef} lines={1} value={props.note} placeholder="Add a note" onChange={props.onNoteChange} onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && queued && request && !request.disabledReason) {
                event.preventDefault();
                request.onSubmit();
              }
            }}
          />
        </label>
        {/* The summary sits by the decision, so the note's edge never moves. */}
        {queued ? (
          <button
            ref={summaryRef}
            type="button"
            className="tm-review__request-summary"
            aria-expanded={props.sheetOpen}
            aria-controls={props.sheetOpen ? sheetId : undefined}
            onClick={() => props.onSheetOpenChange(!props.sheetOpen)}
          >
            {summary}
            <Icon name="chevron-up" size={13} />
          </button>
        ) : null}
        <StepReasons.Provider value={saidHere}>{primary}</StepReasons.Provider>
      </div>
      <Presence>{props.sheetOpen ? <ReviewRequestSheet {...props} id={sheetId} summaryRef={summaryRef} /> : null}</Presence>
    </div>
  );
}

/**
 * Exactly what Request changes sends, in send order: the findings to fix, the
 * person's comments, and what is left out on purpose, with the exact instruction
 * one disclosure away. It rises over the diff without blocking it.
 */
function ReviewRequestSheet(props: ReviewOutcomeProps & { id: string; summaryRef: RefObject<HTMLButtonElement | null> }) {
  const { plan, comments, request, onSheetOpenChange, summaryRef } = props;
  const sheetRef = useRef<HTMLDivElement>(null);
  const findings = plan.send;
  const leftOut = [...plan.suggestions, ...plan.settled];
  const discussions = plan.discussions;
  const platform = [...discussions, ...plan.discussionsLeftOut][0];
  const platformName = platform ? remoteProviderName(platform.provider) : '';
  const instruction = request?.instruction() ?? '';
  const verb = requestVerb(plan, comments);
  // It grows from the summary that opened it.
  useLayoutEffect(() => {
    const from = summaryRef.current?.getBoundingClientRect();
    const sheet = sheetRef.current;
    if (from && sheet) sheet.style.transformOrigin = `${from.left + from.width / 2 - sheet.getBoundingClientRect().right + sheet.offsetWidth}px 100%`;
  }, [summaryRef]);

  // Escape and a click outside close the sheet; the summary toggles it itself.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (sheetRef.current?.contains(target) || summaryRef.current?.contains(target)) return;
      onSheetOpenChange(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onSheetOpenChange(false); summaryRef.current?.focus(); }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onSheetOpenChange, summaryRef]);

  const presence = usePresenceProps();
  let position = 0;
  return (
    <div ref={sheetRef} id={props.id} {...presence} className="tm-review-sheet" role="dialog" aria-label={verb}>
      <PanelHead title={verb}>
        <IconButton icon="close" label="Close" onPress={() => onSheetOpenChange(false)} />
      </PanelHead>
      <div className="tm-review-sheet__body">
        {findings.length ? (
          <section className="tm-review-sheet__group" aria-label="To fix">
            <SectionHead title="To fix" />
            {findings.map((finding) => (
              <div key={finding.id} className="tm-review-sheet__item">
                <span className="tm-review-sheet__n">{(position += 1)}</span>
                <span className="tm-review__severity" data-severity={finding.severity}>{severityLabel(finding)}</span>
                <button type="button" className="tm-review-sheet__title" onClick={() => props.onShowFinding(finding.id)}>{finding.title}</button>
                <code className="tm-review-sheet__loc">{formatFindingLocation(finding)}</code>
                <IconButton icon="close" label={isBlockingFinding(finding) ? `Dismiss ${finding.title}` : `Take ${finding.title} out of the request`} onPress={() => (isBlockingFinding(finding) ? props.onDismissFinding(finding.id) : props.onIncludeFinding(finding.id, false))} />
              </div>
            ))}
          </section>
        ) : null}
        {discussions.length ? (
          <section className="tm-review-sheet__group" aria-label={`From ${platformName}`}>
            <SectionHead title={`From ${platformName}`} />
            {discussions.map((discussion) => {
              const location = formatDiscussionLocation(discussion);
              return (
                <div key={discussion.id} className="tm-review-sheet__item tm-review-sheet__item--discussion">
                  <span className="tm-review-sheet__n">{(position += 1)}</span>
                  <span className="tm-review-sheet__who">{discussionAuthor(discussion) ?? 'Unknown'}</span>
                  <button type="button" className="tm-review-sheet__title" onClick={() => props.onShowDiscussion(discussion.id)}>{discussionSummary(discussion)}</button>
                  {location ? <code className="tm-review-sheet__loc">{location}</code> : <span />}
                  <IconButton icon="close" label={`Take the comment by ${discussionAuthor(discussion) ?? 'unknown'} out of the request`} onPress={() => props.onIncludeDiscussion(discussion.id, false)} />
                </div>
              );
            })}
          </section>
        ) : null}
        {comments.length ? (
          <section className="tm-review-sheet__group" aria-label="Your comments">
            <SectionHead title="Your comments" />
            {comments.map((comment) => (
              <div key={comment.id} className="tm-review-sheet__item tm-review-sheet__item--comment">
                <span className="tm-review-sheet__n">{(position += 1)}</span>
                <button type="button" className="tm-review-sheet__title" onClick={() => props.onShowComment(comment.id)}>{comment.text}</button>
                <code className="tm-review-sheet__loc">{formatCommentLocation(comment)}</code>
                <IconButton icon="close" label="Delete comment" onPress={() => props.onDeleteComment(comment.id)} />
              </div>
            ))}
          </section>
        ) : null}
        {leftOut.length || plan.discussionsLeftOut.length ? (
          <section className="tm-review-sheet__group" aria-label="Left out">
            <SectionHead title="Left out" />
            {plan.discussionsLeftOut.map((discussion) => (
              <div key={discussion.id} className="tm-review-sheet__item tm-review-sheet__item--out tm-review-sheet__item--discussion-out">
                <span className="tm-review-sheet__who">{discussionAuthor(discussion) ?? 'Unknown'}</span>
                <button type="button" className="tm-review-sheet__title" onClick={() => props.onShowDiscussion(discussion.id)}>{discussionSummary(discussion)}</button>
                {formatDiscussionLocation(discussion) ? <code className="tm-review-sheet__loc">{formatDiscussionLocation(discussion)}</code> : <span />}
                <Button onPress={() => props.onIncludeDiscussion(discussion.id, true)}>Add</Button>
              </div>
            ))}
            {leftOut.map((finding) => (
              <div key={finding.id} className="tm-review-sheet__item tm-review-sheet__item--out">
                <span className="tm-review__severity" data-severity={finding.severity}>{severityLabel(finding)}</span>
                <button type="button" className="tm-review-sheet__title" onClick={() => props.onShowFinding(finding.id)}>{finding.title}</button>
                <StateWord>{finding.state === 'OPEN' ? 'Suggestion' : settledLabel(finding)}</StateWord>
                {finding.state === 'OPEN' ? (
                  <Button onPress={() => props.onIncludeFinding(finding.id, true)}>Add</Button>
                ) : <span />}
              </div>
            ))}
          </section>
        ) : null}
        {instruction ? (
          <Disclosure label="Instruction">
            <pre>{instruction}</pre>
          </Disclosure>
        ) : null}
      </div>
      {/* A disabled send states its reason once, in the foot below. */}
      <div className="tm-review-sheet__foot">
        <span className="tm-review-sheet__spacer" />
        <Button onPress={() => onSheetOpenChange(false)}>Cancel</Button>
        {request ? (
          <StepReasons.Provider value={saidHere}><Button look="main" state={request.state} held={request.disabledReason} disabled={!plan.queued} onPress={request.onSubmit}>{verb}</Button></StepReasons.Provider>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The request's verb. Only the pull request's comments queued is the Overview's
 * Address comments; on the platform, Request changes is a reviewer's verdict,
 * not the follow-up the agent is sent.
 */
function requestVerb(plan: ReviewOutcomeProps['plan'], comments: ReviewOutcomeProps['comments']): string {
  return plan.discussions.length > 0 && plan.send.length === 0 && comments.length === 0 ? 'Address comments' : 'Request changes';
}
