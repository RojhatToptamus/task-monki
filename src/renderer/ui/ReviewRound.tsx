import { type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import {
  remoteProviderName,
  type ReviewRequestItem,
  type ReviewRequestItemDecisionKind,
  type ReviewRequestRecord,
  type ReviewResponseAnswer,
  type ReviewResponseOutcome
} from '../../shared/contracts';
import { ownWords, saidParts } from '../../shared/quotedText';
import { REVIEW_OUTCOME_LABELS, requestItemLocation, requestItemText } from '../model/reviewRounds';
import { BAND } from './reviewPlace';
import { Severity } from './Severity';
import { PersonWords } from '../parts/Bubble';
import { FactLine, Line } from '../parts/Line';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { Quote } from '../parts/Quote';
import { Row } from '../parts/Row';
import { Stack } from '../parts/Stack';
import { Text, type TextTone, Time } from '../parts/Text';
import { Button } from '../parts/Button';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import type { ReviewHold } from '../model/reviewRounds';

/** A request sent from the Review tab, as it reads in the chat: item by item, then the note. */
export function ReviewRequestItems({ request }: { request: ReviewRequestRecord }) {
  return (
    <Stack gap="items">
      <Text role="name" block>Requested changes</Text>
      <List ordered>
        {request.items.map((item) => (
          <RoundItem key={item.number} item={item}
            lead={item.kind === 'FINDING' ? <Severity finding={{ severity: item.severity }} />
              : <Text role="note" strong>{item.kind === 'DISCUSSION' ? item.author ?? remoteProviderName(item.provider) : 'Comment'}</Text>} />
        ))}
      </List>
      {request.note ? <PersonWords>{request.note}</PersonWords> : null}
    </Stack>
  );
}

/**
 * The agent's answer to each item of a request; an item it left out reads as
 * unanswered, and one whose answer the person accepted reads as accepted.
 */
export function ReviewAnswers({ request, answers, accepted, onShowItem }: {
  request: ReviewRequestRecord;
  answers: readonly ReviewResponseAnswer[];
  /** Items whose answer the person accepted. */
  accepted?: ReadonlySet<number>;
  /** Shows the item where it is in the diff, on the Review tab. */
  onShowItem?(item: ReviewRequestItem): void;
}) {
  const byItem = new Map(answers.map((answer) => [answer.item, answer]));
  return (
    <List ordered label="Answers to the review request">
      {request.items.map((item) => {
        const answer = byItem.get(item.number);
        const settled = Boolean(answer && accepted?.has(item.number));
        return (
          <RoundItem key={item.number} item={item} note={answer?.note} {...(onShowItem ? { onShow: onShowItem } : {})}
            lead={<Text role="note" strong tone={settled || !answer ? 'quiet' : OUTCOME_TONES[answer.outcome]}>{settled ? 'Accepted' : answer ? REVIEW_OUTCOME_LABELS[answer.outcome] : 'No answer'}</Text>} />
        );
      })}
    </List>
  );
}

const OUTCOME_TONES: Partial<Record<ReviewResponseOutcome, TextTone>> = { FIXED: 'done', NEEDS_DECISION: 'waiting' };

/** One item: its number, what it says, where it is, and the answer. */
function RoundItem({ item, lead, note, onShow }: {
  item: ReviewRequestItem;
  lead: ReactNode;
  note?: string | undefined;
  onShow?(item: ReviewRequestItem): void;
}) {
  const location = requestItemLocation(item);
  const words = requestItemText(item);
  const own = ownWords(words);
  // What the person quoted from an earlier round stands under their words.
  const quoted = item.kind === 'COMMENT' ? saidParts(words).filter((part) => part.quoted && part.text !== own) : [];
  return (
    <Row whole lead={<Text role="note">{item.number}</Text>} name={<>{lead} {item.kind === 'COMMENT' ? own : words}</>} note={location || note || quoted.length ? (
      <Stack gap="lines">
        {quoted.map((part, index) => <Quote key={index}>{part.text}</Quote>)}
        {location ? <Text role="code" tone="quiet">{onShow && item.path ? <Link onPress={() => onShow(item)}>{location}</Link> : location}</Text> : null}
        {note ? <Quote>{note}</Quote> : null}
      </Stack>
    ) : null} />
  );
}

/** The agent's answer to an item of the person's request, as the item's band shows it. */
export interface ItemAnswer {
  outcome: ReviewResponseOutcome;
  note?: string;
  /** Who answered, and when its reply finished. */
  agent?: string;
  at?: string;
  /** The person accepted it, which settles the item. */
  accepted: boolean;
  /** Records the person's decision; absent when the answer takes none, such as one to an earlier request. */
  onDecide?(kind: ReviewRequestItemDecisionKind): Promise<void>;
  /** Puts the item in the person's request again, in their own words. */
  onRequestAgain?(): void;
  /** Why the decision waits, such as the task's runner being offline: it keeps its place, held. */
  held?: ReviewHold;
}

/** An item's state on its band's head: the agent's answer under its mark, or Accepted once the person settled it. */
export function AnswerState({ answer }: { answer: Pick<ItemAnswer, 'outcome' | 'accepted'> }) {
  return <Text role="note">{answer.accepted ? 'Accepted' : REVIEW_OUTCOME_LABELS[answer.outcome]}</Text>;
}

/** The agent's own words on an answer, quoted under its name and the time it answered. */
export function AnswerQuote({ agent, at, note }: Pick<ItemAnswer, 'agent' | 'at'> & { note: string }) {
  return <Quote from={agent || at ? <FactLine facts={[...(agent ? [agent] : []), ...(at ? [<Time key="at" value={at} />] : [])]} /> : undefined}>{note}</Quote>;
}

/**
 * The person's decision on an answer: pressed on its own control until it lands, and why it failed under it.
 * The control goes with the decision, as the item folds or opens, so the item's band takes the keys first.
 */
function useAnswerDecision(answer: ItemAnswer) {
  const decision = useAction<ReviewRequestItemDecisionKind>();
  const decide = (kind: ReviewRequestItemDecisionKind, event: ReactMouseEvent<HTMLElement>) => {
    if (!answer.onDecide || answer.held) return;
    event.currentTarget.closest<HTMLElement>(BAND)?.focus({ preventScroll: true });
    void decision.run(() => answer.onDecide!(kind), kind);
  };
  return { decision, decide };
}

/**
 * Under the item on its band: the agent's note, quoted, then the person's
 * choices. The agent's word never settles an item, even Fixed: Accept answer
 * does, and Reopen at the row's end takes it back. Add to request sends the
 * item again.
 */
export function RequestItemAnswer({ answer }: { answer: ItemAnswer }) {
  const { decision, decide } = useAnswerDecision(answer);
  const choices = answer.accepted ? Boolean(answer.onDecide) : Boolean(answer.onDecide || answer.onRequestAgain);
  if (!answer.note && !choices) return null;
  return (
    <Stack gap="items">
      {answer.note ? <AnswerQuote agent={answer.agent} at={answer.at} note={answer.note} /> : null}
      {choices ? (
        <Line tools>
          {answer.accepted ? <ReopenAnswer answer={answer} /> : (
            <>
              {answer.onDecide ? (
                <Button state={decision.state('ACCEPT')} held={answer.held?.reason} onPress={(event) => decide('ACCEPT', event)}>Accept answer</Button>
              ) : null}
              {answer.onRequestAgain ? <Button onPress={answer.onRequestAgain}>Add to request</Button> : null}
            </>
          )}
        </Line>
      ) : null}
      <ActionError error={decision.error} />
    </Stack>
  );
}

/** A settled item's way back, at the end of its row, where Restore sits on a dismissed finding. */
export function ReopenAnswer({ answer }: { answer: ItemAnswer }) {
  const { decision, decide } = useAnswerDecision(answer);
  if (!answer.onDecide) return null;
  return (
    <>
      <Button state={decision.state('REOPEN')} held={answer.held?.reason} onPress={(event) => decide('REOPEN', event)}>Reopen</Button>
      <ActionError error={decision.error} />
    </>
  );
}
