import { memo, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Attachments, StoredAttachment } from '../../parts/Attachment';
import { Bubble } from '../../parts/Bubble';
import { Button } from '../../parts/Button';
import { Code } from '../../parts/Code';
import { DiffStat } from '../../parts/Diff';
import { Opened, OpenLine } from '../../parts/Disclosure';
import { Icon } from '../../parts/Icon';
import { IconButton } from '../../parts/IconButton';
import { Line } from '../../parts/Line';
import { Link } from '../../parts/Link';
import { Quote } from '../../parts/Quote';
import { Stack } from '../../parts/Stack';
import { StatusGlyph } from '../../parts/State';
import { Text } from '../../parts/Text';
import { LiveLines, Turn, TurnEnd as LastRow } from '../../parts/Thread';
import { isPersonsWord, type ChatMessage } from '../../../shared/chat';
import type { ReviewRequestRecord, RunRecord } from '../../../shared/contracts';
import { failureWords } from '../../../shared/turnFailure';
import { goingOnWords, type ChatPart, type ChatTurn, type ChatWorking } from '../../model/chat/chatThread';
import { isActiveRunStatus, messageStatus, planMarker, reasoningLabel, type SessionStep } from '../../model/agentSession';
import { pluralize } from '../../model/formatting';
import { Prose } from '../../parts/Prose';
import { ContextMenu } from '../../parts/Menu';
import { PlanCard } from '../Plan';
import { Presence } from '../../parts/presence';
import { ReviewAnswers, ReviewRequestItems } from '../ReviewRound';
import { UserInputSummary } from '../UserInputSummary';
import { TurnDiff } from './TurnDiff';
import { useBilledTo } from '../billingReader';
import { branchItem } from './branchStep';
import { chosenPart } from './chosenPart';
import { REPLY_SHORTCUT } from './ReplyStep';
import { useChatStep } from './useChatStep';
import { useClock } from './useClock';
import { Mark } from '../../parts/Mark';
import { useBriefFrom } from '../bot/BriefFrom';
import { useChatContext, useHeld } from './chatContext';

export const ChatTurnView = memo(function ChatTurnView({ turn, last }: { turn: ChatTurn; last: boolean }) {
  const context = useChatContext();
  const act = useChatStep();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const { run } = turn;
  const agent = context.agentName(run.runtimeId);
  const billed = useBilledTo()(run.billing, turn.billedBefore);
  const end = <TurnEnd turn={turn} agent={agent} last={last} />;
  if (turn.summary) return <Turn end={end}><Note>{turn.summary.from ?? 'Another person'} asked {agent}. They do not share this turn.{billed ? ` ${billed}` : ''}</Note></Turn>;
  return (
    <Turn id={run.id} agent={agent} end={end} onContextMenu={turn.answer && !turn.working ? (event) => {
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY });
    } : undefined} asked={<>
      {turn.message ? <PersonMessage message={turn.message} from={turn.opener?.from} />
        : turn.opener?.kind === 'prompt' ? <Bubble from={turn.opener.from}>{turn.opener.text}</Bubble>
          : turn.opener ? <Note>{turn.opener.label}</Note> : null}
      {billed ? <Line end={<Text role="note">{billed}</Text>} /> : null}
      {run.handover ? <HandoverNote run={run} agent={agent} /> : null}
    </>}>
      {turn.parts.map((part, index) => <Part key={part.key} part={part} run={run} last={index === turn.parts.length - 1} {...(turn.message?.reviewRequest ? { request: turn.message.reviewRequest } : {})} />)}
      <Presence>{menu ? <AnswerMenu turn={turn} at={menu} act={act} onClose={() => setMenu(undefined)} /> : null}</Presence>
    </Turn>
  );
});

/** The steps of one answer, on a right click: what is selected in it, all of it, or a task that goes on from it. */
export function AnswerMenu({ turn, at, act, onClose }: { turn: ChatTurn; at: { x: number; y: number }; act: ReturnType<typeof useChatStep>; onClose(): void }) {
  const { onBranch, onReply } = useChatContext();
  const [selected] = useState(() => window.getSelection()?.toString().trim() ?? '');
  const [part] = useState(() => (onReply ? chosenPart(document.body)?.text : undefined));
  const copy = (text: string) => act(navigator.clipboard.writeText(text), 'Nothing was copied.');
  return <ContextMenu label="Steps for this answer" position={at} onClose={onClose} items={[
    ...(selected ? [{ id: 'selection', label: 'Copy', onSelect: () => copy(selected) }] : []),
    ...(part ? [{ id: 'reply', label: 'Reply', shortcut: REPLY_SHORTCUT, onSelect: () => onReply!(part) }] : []),
    { id: 'copy', label: 'Copy the answer', onSelect: () => copy(turn.answer!) },
    ...(onBranch ? [{ ...branchItem(onBranch, turn.run.id, act), separated: true }] : [])
  ]} />;
}

/** A fact of the app between what was said, with its one step. */
export function Note({ step, children }: { step?: ReactNode; children: ReactNode }) {
  return <Text block tone="quiet">{children}{step ? <> {step}</> : null}</Text>;
}

/** What the person wrote, or an agent of another chat, with what it still says of its delivery. */
export function PersonMessage({ message, from, starting = false }: { message: ChatMessage; from?: string; starting?: boolean }) {
  const { host, attachments, onEditFrom, onEdit } = useChatContext();
  const act = useChatStep();
  const brief = useBriefFrom(message);
  const files = attachments.filter((file) => message.attachmentIds?.includes(file.id));
  const status = starting ? undefined : messageStatus(message);
  const unsent = message.state === 'NOT_SENT' || message.state === 'NOT_KNOWN';
  const { writing } = host;
  const words = message.reviewRequest ? undefined : message.text;
  const says = message.fromBot?.says;
  if (message.sender) {
    const { chatId, title } = message.sender;
    return <Quote from={host.openChat ? <Link onPress={() => host.openChat!(chatId)}>{title}</Link> : title}><Prose text={message.text} /></Quote>;
  }
  return (
    <Bubble id={message.id} from={brief.from ?? from} failed={unsent}
      files={brief.notes || files.length ? <>{brief.notes}{files.length ? (
        <Attachments label="Files">
          {files.map((file) => <StoredAttachment key={file.id} attachment={file} {...(host.readAttachment ? { onRead: () => host.readAttachment!(file.id) } : {})} {...(host.onFileShown ? { onPreviewOpenChange: host.onFileShown } : {})} />)}
        </Attachments>
      ) : null}</> : null}
      state={status ? `${status}${message.detail && message.state === 'NOT_SENT' ? `: ${message.detail}` : ''}` : null} detail={message.output}
      steps={unsent && writing ? <>
        <Link onPress={() => act(writing.resend(message.id))}>Send again</Link>
        {words && onEdit && !host.fixedWords ? <Link onPress={() => onEdit(message)}>Edit</Link> : null}
        {host.fixedWords ? null : <Link onPress={() => act(writing.edit({ id: message.id }))}>Remove</Link>}
      </> : null}
      acts={!starting && words && !says ? <>
        {onEditFrom && writing?.versions ? <IconButton icon="edit" label="Edit and go back" onPress={() => onEditFrom(message)} /> : null}
        <IconButton copies={words} label="Copy" />
      </> : null}>
      {message.reviewRequest ? <ReviewRequestItems request={message.reviewRequest} /> : says ? <SaidShort says={says} text={message.text} /> : words}
    </Bubble>
  );
}

/** What the app wrote for the agent, in a few words. */
function SaidShort({ says, text }: { says: string; text: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <Stack gap="items"><Text block>{says} <Link opens={open} controls={id} onPress={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</Link></Text><Opened id={id} open={open}><Code label="What it got">{text}</Code></Opened></Stack>;
}

/** One part of an answer, in its place. */
export function Part({ part, run, last, request }: { part: ChatPart; run: RunRecord; last: boolean; request?: ReviewRequestRecord }) {
  switch (part.kind) {
    case 'message': return part.author === 'You'
      ? <JoinedMessage part={part} />
      : <Stack>
        {part.text ? <Prose text={part.text} unfinished={last && run.status !== 'COMPLETED'} /> : null}
        {part.answers && request ? <ReviewAnswers request={request} answers={part.answers} /> : null}
      </Stack>;
    case 'steps': return <Steps part={part} />;
    case 'interaction': return <UserInputSummary interaction={part.interaction} />;
    case 'plan': return <PlanCard steps={part.plan.steps} marker={planMarker(run, part.plan)} live={isActiveRunStatus(run.status)} />;
  }
}

function JoinedMessage({ part }: { part: Extract<ChatPart, { kind: 'message' }> }) {
  const { host } = useChatContext();
  const act = useChatStep();
  return (
    <Bubble from={part.from} acts={<IconButton copies={part.text} label="Copy" />}
      state={part.status} steps={part.resendId && host.writing ? <Link onPress={() => act(host.writing!.resend(part.resendId!))}>Send again</Link> : null}>{part.text}</Bubble>
  );
}

function Steps({ part }: { part: Extract<ChatPart, { kind: 'steps' }> }) {
  const [open, setOpen] = useState(false);
  const held = useHeld();
  const id = useId();
  const [only, ...others] = part.steps;
  // One step is its own line: it opens to what came of it, or not at all where the line says everything.
  if (only?.kind === 'tool' && !others.length && !only.row.children?.length) {
    if (shownOutput(only)) return <StepLine step={only} words={part.words} />;
    if (part.words.includes(only.row.detail ?? '')) return <OpenLine>{part.words}</OpenLine>;
  }
  return (
    <Stack gap="items">
      <OpenLine open={open} controls={id} onPress={(event) => held(event.currentTarget, () => setOpen(!open))}>{part.words}</OpenLine>
      <Opened inner id={id} open={open}><Stack gap="items">{open ? part.steps.map((step) => <StepLine key={step.key} step={step} />) : null}</Stack></Opened>
    </Stack>
  );
}

/** What a step shows when it is opened: a command that does not fit its line, and what came of it. */
function shownOutput(step: Extract<SessionStep, { kind: 'tool' }>): string {
  const { command, error, output } = step.row.execution ?? {};
  const long = command && (command.includes('\n') || command.length > 80) ? command : undefined;
  return [long, error?.trim(), output?.trimEnd()].filter(Boolean).join('\n\n');
}

function StepLine({ step, words: said }: { step: SessionStep; words?: string }) {
  const [open, setOpen] = useState(false);
  const held = useHeld();
  const id = useId();
  const detail = step.kind === 'tool' ? step.row.detail?.split('\n')[0] : undefined;
  const words = said ?? (step.kind === 'reasoning' ? reasoningLabel(step.seconds, step.active)
    : [step.row.label, detail].filter(Boolean).join(' '));
  const output = step.kind === 'tool' ? shownOutput(step) : '';
  // Programs say last what went wrong.
  const from = step.kind === 'tool' && step.row.status === 'failed' ? 'end' : 'start';
  const inner = step.kind === 'reasoning' ? <Prose text={step.text} /> : output ? <Code label="Output" from={from}>{output}</Code> : undefined;
  if (!inner) return <OpenLine>{words}</OpenLine>;
  return (
    <Stack gap="items">
      <OpenLine open={open} controls={id} onPress={(event) => held(event.currentTarget, () => setOpen(!open))}>{words}</OpenLine>
      <Opened id={id} open={open}>{inner}</Opened>
    </Stack>
  );
}

function HandoverNote({ run, agent }: { run: RunRecord; agent: string }) {
  const { host, agentName, side } = useChatContext();
  const [text, setText] = useState<string>();
  const [open, setOpen] = useState(false);
  const id = useId();
  const handover = run.handover!;
  const whole = handover.messages === handover.messagesTotal && handover.answers === handover.answersTotal;
  // A side chat always begins with the main chat's story; only a part of it is worth a word.
  if (side && whole) return null;
  const goesOn = handover.fromRuntimeId ? `${agent} goes on from here, after ${agentName(handover.fromRuntimeId)}` : `${agent} started a new session here`;
  const got = whole ? 'It got all that was said' : `It got ${handover.messages} of your ${pluralize(handover.messagesTotal, 'message')}${handover.answersTotal ? ` and ${handover.answers} of ${pluralize(handover.answersTotal, 'answer')}` : ''}`;
  return (
    <Stack gap="items">
      <Note step={host.readArtifact ? <Link opens={open} controls={id} onPress={() => {
        setOpen(!open);
        if (!text) void host.readArtifact!(run.promptArtifactId).then(setText, () => setText('The text could not be read.'));
      }}>{open ? 'Hide' : 'Show'}</Link> : null}>{goesOn}. {got}.</Note>
      <Opened id={id} open={open}>{text ? <Code label="What it got">{text}</Code> : null}</Opened>
    </Stack>
  );
}

/**
 * The last row of a turn, in every state. On its left stands what happens now, what went wrong, or
 * Copy. On its right stand the files as Git counts them, which open the diff and never move.
 */
function TurnEnd({ turn, agent, last }: { turn: ChatTurn; agent: string; last: boolean }) {
  const { host, time, onContinue, onChooseAgent, onEditFrom, onWriteAgain, onGoOnLater, plan, heldAtLimit, answerStep, turnMark } = useChatContext();
  const [shown, setShown] = useState<'output' | 'files'>();
  const held = useHeld();
  const toggle = (what: 'output' | 'files') => setShown(shown === what ? undefined : what);
  const outputId = useId();
  const filesId = useId();
  const { run, working, failure, answer } = turn;
  const changes = run.changes && run.changes.files > 0 ? run.changes : undefined;
  const later = last && onGoOnLater && failure?.cause === 'LIMIT' && failure.until && Date.parse(failure.until) > Date.now() ? failure.until : undefined;
  const words = failure ? failureWords(failure, agent, { time, held: last && heldAtLimit, endSaid: Boolean(later) }) : undefined;
  // Words that perhaps never arrived are sent again from their own line: going on without them would lose them.
  const unread = turn.message?.state === 'NOT_KNOWN' || turn.message?.state === 'NOT_SENT';
  // Going back takes the blocked words out of what the agent reads. Where a chat cannot, they come back into its field alone.
  const writeAgain = host.writing?.versions ? onEditFrom : onWriteAgain;
  const own = turn.message && isPersonsWord(turn.message) && turn.message.text ? turn.message : undefined;
  const step = words?.step === 'CONTINUE' && onContinue && !unread ? { label: 'Continue', act: onContinue }
    : words?.step === 'SIGN_IN' && host.signIn ? { label: 'Sign in', act: host.signIn }
      : (words?.step === 'MODEL' || words?.step === 'AGENT') && onChooseAgent ? { label: words.step === 'MODEL' ? 'Choose a model' : 'Use another agent', act: onChooseAgent }
        : words?.step === 'EDIT' && own && writeAgain ? { label: 'Edit', act: () => writeAgain(own) } : undefined;
  const planned = last && onGoOnLater && plan?.runId === run.id ? plan : undefined;
  const mark = working ? undefined : turnMark?.(run.id);
  const left = turn.leftRunning ? turn.leftRunning === 1 ? 'Left a command running' : `Left ${turn.leftRunning} commands running` : undefined;
  if (!working && !words && !answer && !changes && !mark && !left) return null;
  const addsAnswer = !working && answer && answerStep ? answerStep(answer) : null;
  return (
    <LastRow last={last}
      now={working ? <WorkingLine working={working} open={shown === 'output'} controls={outputId} onPress={() => toggle('output')} />
        : failure?.cause === 'STOPPED' ? <Text block tone="quiet">Stopped</Text>
          : planned ? <><Text block tone="quiet" live="now">{goingOnWords(planned, { time })}</Text><Button onPress={() => onGoOnLater!(false)}>Cancel</Button></>
            : words ? <><Failed live={last}>{words.words}</Failed>{later ? <Button onPress={() => onGoOnLater!(true)}>{`Go on at ${time(later)}`}</Button> : null}{step && last ? <Button onPress={step.act}>{step.label}</Button> : null}</> : null}
      acts={answer && !working ? <IconButton copies={answer} label="Copy the answer" /> : null}
      end={addsAnswer || mark || changes || left ? <>
        {addsAnswer}
        {mark?.row}
        {left ? <Text role="note">{left}</Text> : null}
        {changes ? (
          <OpenLine open={shown === 'files'} controls={filesId} onPress={(event) => held(event.currentTarget, () => toggle('files'))} end={<DiffStat additions={changes.additions} deletions={changes.deletions} />}
            label={`${pluralize(changes.files, 'file')} changed, ${changes.additions} lines added, ${changes.deletions} removed`}>{pluralize(changes.files, 'file')}</OpenLine>
        ) : null}
      </> : null}>
      {words?.detail && failure?.cause !== 'STOPPED' ? <Text block tone="soft">{words.detail}</Text> : null}
      {mark?.detail ? <Text block tone="soft">{mark.detail}</Text> : null}
      {working ? <Opened id={outputId} open={shown === 'output'}><LiveLines text={working.output ?? ''} /></Opened> : null}
      {changes ? <Opened id={filesId} open={shown === 'files'}><TurnDiff run={run} /></Opened> : null}
    </LastRow>
  );
}

/** What went wrong with a turn, in its last row. */
export function Failed({ live, children }: { live?: boolean; children: string }) {
  return <Line><StatusGlyph kind="blocked" /><Text block live={live ? 'now' : undefined}>{children}</Text></Line>;
}

/** What happens now. It stands last, so a reader at the end stays there as its output opens and is written. It opens once a command wrote something, and stays open until the person closes it. */
function WorkingLine({ working, open, controls, onPress }: { working: ChatWorking; open: boolean; controls: string; onPress(): void }) {
  const words = useRef<HTMLSpanElement>(null);
  const clock = useClock(working.since);
  return <OpenLine live lead={<Mark work={working.state} words={words as RefObject<HTMLElement | null>} />} wordsRef={words} end={clock} open={open} controls={controls} {...(open || working.output?.trim() ? { onPress } : {})}>{working.words}</OpenLine>;
}

export function AsideNote({ count, version }: { count: number; version: string }) {
  const { host } = useChatContext();
  const act = useChatStep();
  const versions = host.writing?.versions;
  return <Note step={versions ? <Link onPress={() => act(versions.returnTo(version))}>Return to it</Link> : null}>{pluralize(count, 'message')} in an older version</Note>;
}
