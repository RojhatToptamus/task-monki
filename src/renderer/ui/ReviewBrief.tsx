import type { ReviewRequestItem, ReviewRequestRecord, ReviewResponseAnswer, TaskCommit } from '../../shared/contracts';
import { shortSha } from '../model/formatting';
import { formatShortAge } from '../model/timeAgo';
import { ReviewAnswers } from './ReviewRound';
import { Button } from '../parts/Button';
import { Columns } from '../parts/Columns';
import { Fold } from '../parts/Disclosure';
import { FactLine } from '../parts/Line';
import { LongText } from '../parts/LongText';
import { Quote } from '../parts/Quote';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';

export interface ReviewBriefContent {
  /** The task as asked. */
  asked?: string;
  /** What the implementation agent reported: a claim, quoted. */
  report?: { author: string; text: string };
  /** The reviewer's summary, quoted; the author names the runtime and model, one fact each. */
  reviewer?: { author: string[]; summary?: string };
  /** The agent's answers to the person's last request, until the next review reads them. */
  round?: {
    request: ReviewRequestRecord;
    answers: readonly ReviewResponseAnswer[];
    /** Items whose answer the person accepted. */
    accepted?: ReadonlySet<number>;
    onShowItem?(item: ReviewRequestItem): void;
    /** Present when an answer waits on the person's decision. */
    onReply?(): void;
    /** Who sent the request, when it was not the person reading. */
    by?: string;
  };
}

/**
 * The facts before the diff: what was asked, what the agent says it did, and
 * only then the reviewer's opinion, so the person forms a view before reading the
 * verdict. Folded, it is the request's first line.
 */
export function ReviewBrief({ content, folded, onFoldedChange }: {
  content: ReviewBriefContent;
  folded: boolean;
  onFoldedChange(folded: boolean): void;
}) {
  const { asked, report, reviewer, round } = content;
  return (
    <Fold label="Brief" open={!folded} onOpen={(open) => onFoldedChange(!open)} words={asked ?? report?.text ?? reviewer?.summary}>
      <Stack>
        {asked || report || reviewer?.summary ? <Columns kind="facts">
          {asked ? <Quote from="Request" lines={2} opens>{asked}</Quote> : null}
          {report ? <Quote from={report.author} lines={3} opens>{report.text}</Quote> : null}
          {reviewer?.summary ? <Quote from={<FactLine facts={['Review', ...reviewer.author.map((fact) => <Text key={fact} role="note">{fact}</Text>)]} />} lines={2} opens>{reviewer.summary}</Quote> : null}
        </Columns> : null}
        {round ? (
          <Section title={round.by ? `Answers to the request by ${round.by}` : 'Answers to your request'} steps={round.onReply ? <Button onPress={round.onReply}>Reply</Button> : null}>
            <ReviewAnswers request={round.request} answers={round.answers} accepted={round.accepted} onShowItem={round.onShowItem} />
          </Section>
        ) : null}
      </Stack>
    </Fold>
  );
}

/** A commit's brief, where the change's stands while the Diff reads one commit: which one it is, and its message. */
export function ReviewCommitBrief({ commit, number, total }: { commit: TaskCommit; number: number; total: number }) {
  const age = formatShortAge(commit.authoredAt);
  return (
    <Section label="Commit">
      <Text role="note"><FactLine facts={[
        `Commit ${number} of ${total}`,
        <Text key="sha" role="code" tone="quiet">{shortSha(commit.sha)}</Text>,
        ...(commit.author ? [commit.author] : []),
        ...(age ? [<Text key="age" role="note" title={new Date(commit.authoredAt).toLocaleString()}>{age}</Text>] : [])
      ]} /></Text>
      <Text role="name" block>{commit.subject}</Text>
      {commit.body ? <LongText lines={3}><Text block tone="soft">{commit.body}</Text></LongText> : null}
    </Section>
  );
}
