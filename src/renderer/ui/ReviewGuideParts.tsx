import type { GuideAttention, GuideInline, GuideSpan } from '../model/reviewWalkthrough';
import { Severity } from './Severity';
import { Term } from '../parts/Link';
import { List } from '../parts/List';
import { LongText } from '../parts/LongText';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Text } from '../parts/Text';
import type { ReviewActions } from './useReviewModel';

/** The walkthrough's words with their code spans. */
export function GuideInlines({ parts }: { parts: readonly GuideInline[] }) {
  return <>{parts.map((part, index) => (part.kind === 'code' ? <Text key={index} role="code">{part.text}</Text> : part.text))}</>;
}

/** "Walkthrough by" and the agent that wrote it, said once for the whole Guide. */
export function guideByline(author?: string): string {
  return author ? `Walkthrough by ${author}` : 'Walkthrough';
}

/**
 * A stage's explanation: its words, and its terms tied to the lines that implement them. Under the pointer or the keys a term's
 * lines light where they are in view, without rendering a row; pressed, it opens whatever hides them, moves there and keeps
 * them chosen until the next move.
 */
export function GuideExplanation({ spans, actions }: { spans: readonly GuideSpan[]; actions: ReviewActions }) {
  return (
    <LongText>
      <Text block>{spans.map((span, index) => {
        if (span.kind !== 'term') return <GuideInlines key={index} parts={span.inlines} />;
        const { fileId, anchors, label } = span.target;
        return (
          <Term key={span.id} label={label} onPoint={(here) => (here ? actions.lightLines(fileId, anchors) : actions.lightLines())} onPress={() => actions.showLines(fileId, anchors, { mark: true })}>
            <GuideInlines parts={span.inlines} />
          </Term>
        );
      })}</Text>
    </LongText>
  );
}

/**
 * What deserves attention: each fact, and under one that lands on a finding, the finding's file and line. A finding's fact leads
 * with its severity. A fact that lands on a file already names it.
 */
export function GuideAttentionList({ items, actions }: { items: readonly GuideAttention[]; actions: ReviewActions }) {
  const go = (item: GuideAttention) => {
    if (item.target?.kind === 'finding') actions.showFinding(item.target.findingId);
    else if (item.target?.kind === 'file') actions.showFile(item.target.fileId, { open: true });
    else actions.showStage(item.stage);
  };
  return (
    <Section title="Attention"><List ordered>
      {items.map((item, index) => (
        <Row key={index} whole onPress={() => go(item)} name={<>{item.target?.kind === 'finding' ? <><Severity finding={item.target} /> </> : null}<GuideInlines parts={item.text} /></>}
          note={item.target?.kind === 'finding' ? <Text role="code" tone="quiet">{item.target.place}</Text> : null} />
      ))}
    </List></Section>
  );
}
