import { useContext, type ComponentProps } from 'react';
import { Card } from '../parts/Card';
import { Steps } from '../parts/steps';
import { Button } from '../parts/Button';
import { Line } from '../parts/Line';
import { Text } from '../parts/Text';
import { Icon } from '../parts/Icon';
import { NowCard, NowTitle, type SlotAction, type SlotFact, StepButton } from './TaskOverview';
import { RequestDecision } from './TaskRequests';
import { Notice } from '../parts/Notice';
import { Quote } from '../parts/Quote';

/**
 * Where a Runner task runs, where a list names a local task's repository: the runner's glyph, so its
 * name never reads as a repository's, and while it is away its state word after it.
 */
export function RunnerTag({ name, state }: { name: string; state?: string }) {
  return <Line><Icon name="runner" size={13} label="Runner" /><Text role="note" lines={1}>{name}</Text>{state ? <Text role="note" lines={1}>{state}</Text> : null}</Line>;
}

/**
 * The place of the field on the Agent tab for someone who does not drive: who drives, and the steps open to them. Asking
 * stays quiet beside the wheel, which is the main step while nobody drives.
 */
export function RunnerDriveBar({ who, steps }: {
  /** Who drives, who took the wheel first when the reader's own try lost, or why it did not move. */
  who: SlotFact;
  steps: ReadonlyArray<SlotAction & { look: 'main' | 'plain' }>;
}) {
  return (
    <Card>
      <Line end={<Steps side="end">{steps.map((step) => <StepButton key={step.label} look={step.look} step={step} />)}</Steps>}>
        <Text role="note" {...(who.tone === 'error' ? { tone: 'failed' } : who.tone === 'action' ? { tone: 'waiting' } : {})} lines={1} live>{who.text}</Text>
      </Line>
    </Card>
  );
}

/**
 * A request holding the step card of a Runner task: the oldest one waiting on the driver,
 * to pass on or decline, or the person's own, back from the agent, to check. Its title is the
 * task's word, as the card says it; the request is quoted with its author, and the last step
 * opens where the rest is read: the requests, or the changes its turn left.
 * Deciding here moves the focus to the card's title, which the next request then takes.
 */
export function RequestSlot({ title, author, link, error, onDecided, ...decision }: {
  title: string;
  /** "You", or the author's name. */
  author: string;
  link: { label: string; onClick(): void };
  /** Why the last decision on it did not reach the hub. */
  error?: string;
  /** A decision on the request was taken here: the page keeps the focus in the card until it moves on. */
  onDecided?(requestId: string): void;
} & Omit<ComponentProps<typeof RequestDecision>, 'place' | 'children'>) {
  const heading = useContext(NowTitle);
  // The steps hold while the hub answers, which would drop the focus: the title keeps it.
  const decide = <A extends unknown[]>(handler: (...args: A) => void) => (...args: A) => {
    heading?.current?.focus({ preventScroll: true });
    onDecided?.(decision.request.id);
    handler(...args);
  };
  // Keyed by the request, so a note begun on one never carries to the next that takes its place.
  return (
    <RequestDecision key={decision.request.id} place="card" {...decision}
      onAccept={decide(decision.onAccept)} onDecline={decide(decision.onDecline)} onJudge={decide(decision.onJudge)}>
      {(field, steps) => (
        <NowCard title={title} steps={[...steps, <Button key="where" onPress={link.onClick}>{link.label}</Button>]}>
          <Quote from={author} lines={3}>{decision.request.text}</Quote>
          {field}
          <Notice>{error}</Notice>
        </NowCard>
      )}
    </RequestDecision>
  );
}
