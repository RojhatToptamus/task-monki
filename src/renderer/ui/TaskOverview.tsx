import { createContext, useContext, type ComponentProps, type ReactNode, type RefObject } from 'react';
import type {
  AgentCommandApprovalRequest,
  AgentInteractionDecision,
  AgentUserInputRequest,
  InteractionRequestRecord
} from '../../shared/contracts';
import { attachmentKindWords, type TaskAttachmentRecord } from '../../shared/attachments';
import { displayPlatformText, type RemoteWorkSnapshot } from '../../shared/remoteWork';
import type { RemoteSourceView } from '../model/remoteWork';
import type { Tone } from '../model/viewTypes';
import { displayApprovalCommand, isWithinWorktree } from '../model/approvalCommand';
import { inboxInteractionDecisions } from '../model/inboxDecisions';
import { formatAttachmentBytes } from '../model/taskAttachmentDraft';
import { abbreviateHomePath } from '../model/repositories';
import { inkOf } from './ink';
import { Button } from '../parts/Button';
import { Card } from '../parts/Card';
import { Code } from '../parts/Code';
import { Line } from '../parts/Line';
import { Link } from '../parts/Link';
import { List } from '../parts/List';
import { LongText } from '../parts/LongText';
import { Menu } from '../parts/Menu';
import { ActionError, ErrorDetail } from '../parts/Notice';
import { Prose } from '../parts/Prose';
import { Quote } from '../parts/Quote';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { useAction, type ActionState } from '../parts/useAction';

export interface SlotAction {
  label: string;
  onClick(): void;
  /** It opens this place out of the app instead. */
  href?: string;
  /** It cannot be taken now: for `reason`, or while another step runs. */
  disabled?: boolean;
  /** Why the step waits. */
  reason?: string;
  /** What follows the open action, said where a reason is: one the hub keeps sends when its runner is back. */
  note?: string;
  /** The label while the step is under way, sharing the label's cell so the button keeps its width. */
  busyLabel?: string;
  /** Its control, while it runs and after it failed; another control's run holds it only where they conflict. */
  state?: ActionState;
}

export interface SlotFact {
  text: string;
  /** Only an unresolved fact takes a tone; the rest stay muted. */
  tone?: Tone;
  /** The words behind it, for the person who wants them. */
  detail?: string | undefined;
}

/** One step as its button: with a reason it waits and says why, and without one it holds while another step runs. */
export function StepButton({ step, look = 'plain' }: { step: SlotAction; look?: 'main' | 'plain' }) {
  const held = step.disabled ? step.reason : undefined;
  return <Button look={look} state={step.state} busy={step.busyLabel} held={held} disabled={step.disabled} {...(step.href ? { href: step.href } : { onPress: step.onClick })}>{step.label}</Button>;
}

interface StepChoices {
  primary?: SlotAction | undefined;
  secondary?: SlotAction[];
  /** Overrides, such as Mark done anyway: always under More, with their reasons inline. */
  overrides?: SlotAction[];
}

/**
 * The steps of a place, and what stands over them. Three steps fit beside each other; past that, the first two stay and the
 * rest wait under More with their reasons inline, as overrides always do. `quiet`: another place has the page's main step.
 */
export function stepsOf({ primary, secondary = [], overrides = [] }: StepChoices, quiet = false): { steps?: ReactNode; errors: ReactNode } {
  const all = [...(primary ? [primary] : []), ...secondary];
  const shown = all.length > 3 ? all.slice(0, 2) : all;
  const more = [...all.slice(shown.length), ...overrides];
  const notes = [...new Set(shown.flatMap((step) => (step.disabled ? [] : step.note ?? [])))];
  // Why a step failed stands there until it runs again, for the ones under More too.
  const errors = [...shown, ...more].flatMap((step) => step.state?.error ?? []);
  return {
    ...(shown.length + more.length ? { steps: [
      ...shown.map((step) => <StepButton key={step.label} look={step === primary && !quiet ? 'main' : 'plain'} step={step} />),
      ...(more.length ? [<Menu key="more" label="More actions" tooltip="More actions" side="bottom" align="start"
        items={more.map((step) => ({ label: step.label, disabled: step.disabled, disabledReason: step.reason, onSelect: step.onClick }))} />] : []),
      ...notes.map((note) => <Text key={note} role="note">{note}</Text>)
    ] } : {}),
    errors: errors.map((error) => <ActionError key={error.message} error={error} />)
  };
}

/** The facts a step turns on, as plain words. `live`: they change without the step's doing, so they are read out. */
export function StepFacts({ facts, label, live }: { facts: readonly SlotFact[]; label?: string; live?: boolean }) {
  return facts.length ? <>
    <Line wraps list {...(label ? { label } : {})}>
      {facts.map((fact) => <Text key={fact.text} role="note" tone={fact.tone === 'info' ? 'soft' : inkOf(fact.tone)} live={live}>{fact.text}</Text>)}
    </Line>
    {facts.map((fact) => (fact.detail ? <ErrorDetail key={fact.text} text={fact.detail} /> : null))}
  </> : null;
}

/** Where the page finds the title of the step card, to give it the focus. */
export const NowTitle = createContext<RefObject<HTMLHeadingElement | null> | undefined>(undefined);

/**
 * The Overview's one raised element: what the task needs now. Every owner (an agent request, the checkout, recovery, running
 * work, the pull request, finishing, setup, or how a closed task ended) fills it, so the next step is always in the same
 * place (overviewDecision.ts orders them). Everything else on the Overview is a section or reference.
 */
export function NowCard(card: Omit<ComponentProps<typeof Card>, 'label' | 'titleRef' | 'onOpen'>) {
  const title = useContext(NowTitle);
  return <Card label="Current step" {...(title ? { titleRef: title } : {})} {...card} />;
}

/** The card for an owner that has no surface of its own: its title, what it turns on, and its steps. */
export function StepCard({ title, facts = [], factsLabel, live = false, detail, meta, reported, children, ...choices }: {
  title: ReactNode;
  facts?: readonly SlotFact[];
  factsLabel?: string;
  /** The facts change without the step's doing (the wheel moved to someone else). */
  live?: boolean;
  detail?: ReactNode;
  /** A quiet last fact, such as when the step happened. */
  meta?: string | undefined;
  /** The provider's words, never Task Monki's verdict. Without a source, the title names the agent already. */
  reported?: { source?: string; text: string } | undefined;
  children?: ReactNode;
} & StepChoices) {
  const { steps, errors } = stepsOf(choices);
  return (
    <NowCard title={title} steps={steps}
      note={facts.length || detail || meta ? <Stack gap="items">
        <StepFacts facts={facts} live={live} {...(factsLabel ? { label: factsLabel } : {})} />
        {detail ? <Text block tone="soft">{detail}</Text> : null}
        {meta ? <Text role="note">{meta}</Text> : null}
      </Stack> : undefined}>
      {reported ? <Quote from={reported.source} lines={5}>{reported.text}</Quote> : null}
      {children}
      {errors}
    </NowCard>
  );
}

/**
 * A pending agent request. A plain command is answerable here exactly as in the
 * Inbox (the same decision model, the same order as the Agent tab); anything
 * else is answered in the conversation, where the full request is shown.
 */
export function InteractionDecision({
  interaction,
  worktreePath,
  agentName = 'The agent',
  onRespond,
  onOpenConversation
}: {
  interaction: InteractionRequestRecord;
  worktreePath?: string;
  /** The runtime's name, so the request reads as the agent's own. */
  agentName?: string;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onOpenConversation(): void;
}) {
  // One answer at a time; a failure stays over the choices for another try.
  const answer = useAction<'deny' | 'approve'>();
  const inline = inboxInteractionDecisions(interaction);
  const responding = interaction.status === 'RESPONDING';
  // A command is shown whatever happens next, so a warning is never about
  // something the user cannot see; the directory is named when it is outside
  // the task worktree.
  const command =
    interaction.type === 'COMMAND_APPROVAL'
      ? (interaction.request as AgentCommandApprovalRequest)
      : undefined;
  const subject = inline.subject ?? displayApprovalCommand(command?.command);
  const outsideDirectory =
    command?.cwd && !isWithinWorktree(command.cwd, worktreePath) ? command.cwd : undefined;
  const about = subject ? { describedBy: SUBJECT_ID } : {};
  const respond = (key: 'deny' | 'approve') => {
    const choice = inline[key];
    return choice ? <Button key={key} {...(key === 'approve' ? { look: 'main' as const } : {})} {...about} state={answer.state(key)} disabled={Boolean(answer.running)}
      onPress={() => void answer.run(() => onRespond(interaction, choice.decision), key)}>{choice.label}</Button> : null;
  };

  return (
    <NowCard title={interactionHeadline(interaction, agentName)}
      steps={responding ? undefined : [
        respond('deny'), respond('approve'),
        <Button key="open" look={inline.approve ? 'plain' : 'main'} onPress={onOpenConversation}>{inline.approve
          ? 'Open conversation'
          : interaction.type === 'USER_INPUT'
            ? 'Answer in conversation'
            : 'Review in conversation'}</Button>
      ]}>
      {subject ? <Code id={SUBJECT_ID}>{subject}</Code> : null}
      {outsideDirectory ? <Text block tone="soft">Runs in <Text role="code" title={outsideDirectory}>{abbreviateHomePath(outsideDirectory)}</Text></Text> : null}
      {responding ? <Text block tone="soft">Answered. Waiting for the agent to confirm.</Text>
        : interaction.policyWarnings.map((warning) => <Text key={warning} block tone="waiting">{warning}</Text>)}
      {responding ? null : <ActionError error={answer.error} />}
    </NowCard>
  );
}

/** One request holds the card at a time, so its command has one name. */
const SUBJECT_ID = 'current-step-command';

export function interactionHeadline(interaction: InteractionRequestRecord, agent: string): string {
  switch (interaction.type) {
    case 'COMMAND_APPROVAL':
      return `${agent} wants to run a command`;
    case 'FILE_CHANGE_APPROVAL':
      return `${agent} wants to change files`;
    case 'PERMISSION_APPROVAL':
      return `${agent} asks for more access`;
    case 'USER_INPUT': {
      const count = (interaction.request as AgentUserInputRequest).questions?.length ?? 0;
      return count > 1 ? `${agent} asked ${count} questions` : `${agent} asked a question`;
    }
    case 'MCP_ELICITATION':
      return 'A tool needs your input';
    case 'DYNAMIC_TOOL':
      return `${agent} called a tool Task Monki does not have`;
  }
}

/** The request as written: prose first, collapsed past a few lines. */
export function OverviewRequest({ prompt, attachments, source, sourceTitle, snapshot, linked = true }: {
  prompt: string;
  attachments: TaskAttachmentRecord[];
  /** The issue or pull request the task was opened from: its link, then its text as captured. */
  source?: RemoteSourceView;
  /** Its title, only when the task's own title differs. */
  sourceTitle?: string;
  snapshot?: RemoteWorkSnapshot;
  /** False where another surface already links the source. */
  linked?: boolean;
}) {
  const quoted = source ? snapshot?.body.trim() : undefined;
  return (
    <Section title="Request">
      <Stack gap="items">
        {source && linked ? <Line wraps><Link href={source.url}>{source.reference}</Link>{sourceTitle ? <Text tone="soft">{sourceTitle}</Text> : null}</Line> : null}
        {/* The platform's text, quoted and attributed: other people wrote it. It is markdown there, and here too. */}
        {quoted ? <Quote from={snapshot?.author ?? source?.providerName}><LongText><Prose text={displayPlatformText(quoted)} /></LongText></Quote> : null}
        {prompt ? <LongText><Text block>{prompt}</Text></LongText> : null}
        {attachments.length > 0 ? (
          <List label="Task attachments">
            {attachments.map((attachment) => <Row key={attachment.id} name={attachment.displayName}
              end={<><Text role="note">{attachmentKindWords(attachment)}</Text><Text role="note">{formatAttachmentBytes(attachment.byteCount)}</Text></>} />)}
          </List>
        ) : null}
      </Stack>
    </Section>
  );
}
