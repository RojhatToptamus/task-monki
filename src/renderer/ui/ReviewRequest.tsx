import { useEffect, useRef, type RefObject } from 'react';
import { StepReasons, saidHere } from '../parts/steps';
import { TextField } from '../parts/TextField';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import type { ReviewComment } from '../../shared/contracts';
import { formatFindingLocation } from '../model/findings';
import { isBlockingFinding, remoteProviderName } from '../../shared/contracts';
import { formatCommentLocation } from '../model/formatting';
import { discussionAuthor, discussionSummary, formatDiscussionLocation } from '../model/pullRequestFeedback';
import type { ReviewRequestPlan } from '../model/reviewFollowUp';
import { settledLabel, Severity } from './Severity';
import { SUBMIT_SHORTCUT } from '../parts/Tooltip';
import { ActionError } from '../parts/Notice';
import { type ActionState } from '../parts/useAction';
import { Ask, Composer } from '../parts/Composer';
import { Code } from '../parts/Code';
import { Disclosure } from '../parts/Disclosure';
import { Float } from '../parts/Float';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { State } from '../parts/State';
import { Text } from '../parts/Text';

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
 * The foot of the Review: the message to the agent, and in its tools what the request holds and the tab's one decision. It
 * is always here while a decision is possible, so it never appears under the reader; it changes its words. With something queued
 * the decision is Request changes; with nothing, it is the step that finishes the task.
 */
export function ReviewOutcome(props: ReviewOutcomeProps & { sheetId: string; summaryRef: RefObject<HTMLButtonElement | null> }) {
  const { plan, comments, request, finish } = props;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  // A sheet that closes on its own, once sent or emptied, takes the focus it held with it; the note gets it back.
  const sheetWasOpen = useRef(props.sheetOpen);
  useEffect(() => {
    if (sheetWasOpen.current && !props.sheetOpen && (!document.activeElement || document.activeElement === document.body)) {
      noteRef.current?.focus();
    }
    sheetWasOpen.current = props.sheetOpen;
  }, [props.sheetOpen]);
  const queued = plan.queued;
  const step = queued ? request : finish;
  return (
    <Stack gap="items">
      {/* The foot's step says why it failed above it, until it runs again. */}
      <ActionError error={step?.state?.error} />
      <Composer
        line
        hint={step?.disabledReason}
        toolbarStart={queued ? (
          <Button ref={props.summaryRef} icon="chevron-up" opens={props.sheetOpen} controls={props.sheetId} onPress={() => props.onSheetOpenChange(!props.sheetOpen)}>{requestSummary(plan, comments)}</Button>
        ) : null}
        toolbarAction={step ? <StepReasons.Provider value={saidHere}>{queued && request
          ? <Button look="main" shortcut={SUBMIT_SHORTCUT} state={request.state} held={request.disabledReason} onPress={request.onSubmit}>{requestVerb(plan, comments)}</Button>
          : !queued && finish ? <Button look={props.leads ? 'main' : 'plain'} state={finish.state} held={finish.disabledReason} onPress={finish.onRun}>{finish.label}</Button> : null}</StepReasons.Provider> : null}
      >
        <TextField ref={noteRef} label="A note for the agent" lines={1} value={props.note} placeholder="Add a note" onChange={props.onNoteChange} onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && queued && request && !request.disabledReason) {
            event.preventDefault();
            request.onSubmit();
          }
        }} />
      </Composer>
    </Stack>
  );
}

/**
 * The same request where the chat stands beside the Review: on the field that it goes through. What the person wrote in the field
 * goes with it as their note. With nothing queued there is nothing to ask.
 */
export function ReviewAsk(props: ReviewOutcomeProps & { sheetId: string; summaryRef: RefObject<HTMLButtonElement | null> }) {
  const { plan, comments, request } = props;
  if (!plan.queued || !request) return null;
  const held = requestSummary(plan, comments);
  return (
    <Ask title={plan.send.length && !plan.discussions.length && !comments.length ? `${held} from the review` : held}
      note={request.state?.error ? <ActionError error={request.state.error} /> : props.note.trim() && held !== 'Note' ? 'With your note' : undefined}
      steps={<>
        <Button look="main" state={request.state} held={request.disabledReason} onPress={request.onSubmit}>{requestVerb(plan, comments)}</Button>
        <IconButton ref={props.summaryRef} icon="chevron-up" label="What it holds" opens={props.sheetOpen} controls={props.sheetId} onPress={() => props.onSheetOpenChange(!props.sheetOpen)} />
      </>} />
  );
}

/** What the request holds, in words: "2 fixes, 1 comment". */
function requestSummary(plan: ReviewRequestPlan, comments: readonly ReviewComment[]): string {
  const platform = plan.discussions[0] ? remoteProviderName(plan.discussions[0].provider) : '';
  const held = [
    plan.send.length ? count(plan.send.length, 'fix', 'fixes') : '',
    plan.discussions.length ? count(plan.discussions.length, `${platform} comment`, `${platform} comments`) : '',
    comments.length ? count(comments.length, 'comment', 'comments') : ''
  ].filter(Boolean).join(', ');
  return held || (plan.reviewNotes ? 'Review notes' : 'Note');
}

/**
 * Exactly what Request changes sends, in send order: the findings to fix, the person's comments, and what is left out on
 * purpose, with the exact instruction one disclosure away. It stands over the diff without blocking it, and the step that sends
 * it stays in the foot under it.
 */
export function ReviewRequestSheet(props: ReviewOutcomeProps & { id: string; summaryRef: RefObject<HTMLButtonElement | null> }) {
  const { plan, comments, request, onSheetOpenChange, summaryRef } = props;
  const leftOut = [...plan.suggestions, ...plan.settled];
  const platform = [...plan.discussions, ...plan.discussionsLeftOut][0];
  const platformName = platform ? remoteProviderName(platform.provider) : '';
  const instruction = request?.instruction() ?? '';
  let position = 0;
  const number = () => (position += 1);
  const place = (location: string | undefined) => (location ? { note: <Text role="code" tone="quiet">{location}</Text> } : {});
  return (
    <Float id={props.id} at="foot" label={requestVerb(plan, comments)} title={requestVerb(plan, comments)} opener={summaryRef} onClose={() => onSheetOpenChange(false)}>
      {plan.send.length ? (
        <Section title="To fix"><List>
          {plan.send.map((finding) => (
            <Row key={finding.id} number={number()} name={finding.title} end={<Severity finding={finding} />} {...place(formatFindingLocation(finding))} label={finding.title} onPress={() => props.onShowFinding(finding.id)}
              steps={<IconButton icon="close" label={isBlockingFinding(finding) ? `Dismiss ${finding.title}` : `Take ${finding.title} out of the request`} onPress={() => (isBlockingFinding(finding) ? props.onDismissFinding(finding.id) : props.onIncludeFinding(finding.id, false))} />} />
          ))}
        </List></Section>
      ) : null}
      {plan.discussions.length ? (
        <Section title={`From ${platformName}`}><List>
          {plan.discussions.map((discussion) => (
            <Row key={discussion.id} number={number()} name={discussionSummary(discussion)} end={discussionAuthor(discussion) ?? 'Unknown'} {...place(formatDiscussionLocation(discussion))} label={discussionSummary(discussion)} onPress={() => props.onShowDiscussion(discussion.id)}
              steps={<IconButton icon="close" label={`Take the comment by ${discussionAuthor(discussion) ?? 'unknown'} out of the request`} onPress={() => props.onIncludeDiscussion(discussion.id, false)} />} />
          ))}
        </List></Section>
      ) : null}
      {comments.length ? (
        <Section title="Your comments"><List>
          {comments.map((comment) => (
            <Row key={comment.id} number={number()} name={comment.text} {...place(formatCommentLocation(comment))} label={comment.text} onPress={() => props.onShowComment(comment.id)}
              steps={<IconButton icon="close" label="Delete comment" onPress={() => props.onDeleteComment(comment.id)} />} />
          ))}
        </List></Section>
      ) : null}
      {leftOut.length || plan.discussionsLeftOut.length ? (
        <Section title="Left out"><List>
          {plan.discussionsLeftOut.map((discussion) => (
            <Row key={discussion.id} name={discussionSummary(discussion)} end={discussionAuthor(discussion) ?? 'Unknown'} {...place(formatDiscussionLocation(discussion))} label={discussionSummary(discussion)} onPress={() => props.onShowDiscussion(discussion.id)}
              steps={<Button onPress={() => props.onIncludeDiscussion(discussion.id, true)}>Add</Button>} />
          ))}
          {leftOut.map((finding) => (
            <Row key={finding.id} quiet={finding.state !== 'OPEN'} name={finding.title} label={finding.title} onPress={() => props.onShowFinding(finding.id)}
              end={<><Severity finding={finding} quiet={finding.state !== 'OPEN'} /><State>{finding.state === 'OPEN' ? 'Suggestion' : settledLabel(finding)}</State></>}
              {...(finding.state === 'OPEN' ? { steps: <Button onPress={() => props.onIncludeFinding(finding.id, true)}>Add</Button> } : {})} />
          ))}
        </List></Section>
      ) : null}
      {instruction ? <Disclosure label="Instruction"><Code>{instruction}</Code></Disclosure> : null}
    </Float>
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
