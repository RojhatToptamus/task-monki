import { memo, useId, useRef, useState, type RefObject } from 'react';
import { Icon } from '../Icon';
import type { ChatMessage } from '../../../shared/chat';
import type { ReviewRequestRecord, RunRecord } from '../../../shared/contracts';
import { failureWords, type ChatPart, type ChatTurn, type ChatWorking } from '../../model/chat/chatThread';
import { isActiveRunStatus, messageStatus, planMarker, reasoningLabel, type SessionStep } from '../../model/agentSession';
import { pluralize } from '../../model/formatting';
import { CopyButton, MessageMarkdown } from '../MessageMarkdown';
import { ActionContextMenu } from '../ActionMenu';
import { PlanCard } from '../Plan';
import { Presence } from '../presence';
import { ReviewAnswers, ReviewRequestItems } from '../ReviewRound';
import { StoredAttachmentChip } from '../AttachmentChip';
import { Tooltip } from '../Tooltip';
import { UserInputSummary } from '../UserInputSummary';
import { TurnDiff } from './TurnDiff';
import { useBilledTo } from '../billingReader';
import { branchItem } from './branchStep';
import { useChatStep } from './useChatStep';
import { useClock } from './useClock';
import { WorkingMark } from './WorkingMark';
import { OpenLine, useChatContext } from './chatContext';
import { piece, unseen } from '../piece';

export const ChatTurnView = memo(function ChatTurnView({ turn, last }: { turn: ChatTurn; last: boolean }) {
  const context = useChatContext();
  const act = useChatStep();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const { run } = turn;
  const agent = context.agentName(run.runtimeId);
  const billed = useBilledTo()(run.billing, turn.billedBefore);
  if (turn.summary) {
    return (
      <article className="tm-chat-turn">
        <p className="tm-chat-note">{turn.summary.from ?? 'Another person'} asked {agent}. They do not share this turn.{billed ? ` ${billed}` : ''}</p>
        <TurnEnd turn={turn} agent={agent} last={last} />
      </article>
    );
  }
  return (
    <article className="tm-chat-turn" data-run={run.id} onContextMenu={turn.answer && !turn.working ? (event) => {
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY });
    } : undefined}>
      {turn.message ? <PersonMessage message={turn.message} from={turn.opener?.from} />
        : turn.opener?.kind === 'prompt' ? <Words text={turn.opener.text} from={turn.opener.from} />
          : turn.opener ? <p className="tm-chat-note">{turn.opener.label}</p> : null}
      {billed ? <p className="tm-chat-billed">{billed}</p> : null}
      {run.handover ? <HandoverNote run={run} agent={agent} /> : null}
      <h3 {...unseen}>{agent}</h3>
      {turn.parts.map((part) => <Part key={part.key} part={part} run={run} {...(turn.message?.reviewRequest ? { request: turn.message.reviewRequest } : {})} />)}
      <TurnEnd turn={turn} agent={agent} last={last} />
      <Presence>{menu ? <AnswerMenu turn={turn} at={menu} act={act} onClose={() => setMenu(undefined)} /> : null}</Presence>
    </article>
  );
});

/** The steps of one answer, on a right click: what is selected in it, all of it, or a task that goes on from it. */
function AnswerMenu({ turn, at, act, onClose }: { turn: ChatTurn; at: { x: number; y: number }; act: ReturnType<typeof useChatStep>; onClose(): void }) {
  const { onBranch } = useChatContext();
  const [selected] = useState(() => window.getSelection()?.toString().trim() ?? '');
  const copy = (text: string) => act(navigator.clipboard.writeText(text), 'Nothing was copied.');
  return <ActionContextMenu label="Steps for this answer" position={at} onClose={onClose} items={[
    ...(selected ? [{ id: 'selection', label: 'Copy', onSelect: () => copy(selected) }] : []),
    { id: 'copy', label: 'Copy the answer', onSelect: () => copy(turn.answer!) },
    ...(onBranch ? [{ ...branchItem(onBranch, turn.run.id, act), separated: true }] : [])
  ]} />;
}

function Words({ text, from }: { text: string; from?: string }) {
  return (
    <div className="tm-chat-me">
      <h3 {...(from ? { className: 'tm-chat-me__from' } : unseen)}>{from ?? 'You'}</h3>
      <div className="tm-chat-me__text" {...piece('text-line')}>{text}</div>
    </div>
  );
}

/** What the person wrote, or an agent of another chat, with what it still says of its delivery. */
export function PersonMessage({ message, from, starting = false }: { message: ChatMessage; from?: string; starting?: boolean }) {
  const { host, attachments, onEditFrom, onEdit } = useChatContext();
  const act = useChatStep();
  const files = attachments.filter((file) => message.attachmentIds?.includes(file.id));
  const status = starting ? undefined : messageStatus(message);
  const unsent = message.state === 'NOT_SENT' || message.state === 'NOT_KNOWN';
  const { writing } = host;
  const words = message.reviewRequest ? undefined : message.text;
  if (message.sender) {
    return (
      <div className="tm-chat-from">
        <h3 className="tm-chat-from__name">{host.openChat
          ? <button type="button" className="link-button" onClick={() => host.openChat!(message.sender!.chatId)}>{message.sender.title}</button> : message.sender.title}</h3>
        <MessageMarkdown text={message.text} />
      </div>
    );
  }
  return (
    <div className="tm-chat-me" data-message={message.id}>
      <h3 {...(from ? { className: 'tm-chat-me__from' } : unseen)}>{from ?? 'You'}</h3>
      {files.length ? (
        <ul className="task-attachments" aria-label="Files">
          {files.map((file) => <StoredAttachmentChip key={file.id} attachment={file} {...(host.readAttachment ? { onRead: () => host.readAttachment!(file.id) } : {})} {...(host.onFileShown ? { onPreviewOpenChange: host.onFileShown } : {})} />)}
        </ul>
      ) : null}
      {message.reviewRequest ? <ReviewRequestItems request={message.reviewRequest} /> : null}
      {words ? <div className="tm-chat-me__text" {...piece('text-line')}>{words}</div> : null}
      <div className="tm-chat-me__under">
        {status ? <span className={message.state === 'NOT_SENT' ? 'tm-chat-me__failed' : undefined} role={unsent ? 'alert' : undefined}>
          {status}{message.detail && message.state === 'NOT_SENT' ? `: ${message.detail}` : ''}
        </span> : null}
        {unsent && writing ? <>
          <button type="button" className="link-button" onClick={() => act(writing.resend(message.id))}>Send again</button>
          {words && onEdit && !host.fixedWords ? <button type="button" className="link-button" onClick={() => onEdit(message)}>Edit</button> : null}
          {host.fixedWords ? null : <button type="button" className="link-button" onClick={() => act(writing.edit({ id: message.id }))}>Remove</button>}
        </> : null}
        {!status && !starting && words ? <span className="tm-chat-me__acts">
          {onEditFrom && writing?.versions ? (
            <Tooltip label="Edit and go back"><button type="button" className="tm-iconbtn" aria-label="Edit and go back" onClick={() => onEditFrom(message)}><Icon name="edit" /></button></Tooltip>
          ) : null}
          <CopyButton text={words} label="Copy" />
        </span> : null}
      </div>
    </div>
  );
}

function Part({ part, run, request }: { part: ChatPart; run: RunRecord; request?: ReviewRequestRecord }) {
  switch (part.kind) {
    case 'message': return part.author === 'You'
      ? <JoinedMessage part={part} />
      : <div className="tm-chat-said">
        {part.text ? <MessageMarkdown text={part.text} /> : null}
        {part.answers && request ? <ReviewAnswers request={request} answers={part.answers} /> : null}
      </div>;
    case 'steps': return <Steps part={part} />;
    case 'interaction': return <UserInputSummary interaction={part.interaction} />;
    case 'plan': return <PlanCard steps={part.plan.steps} marker={planMarker(run, part.plan)} live={isActiveRunStatus(run.status)} />;
  }
}

function JoinedMessage({ part }: { part: Extract<ChatPart, { kind: 'message' }> }) {
  const { host } = useChatContext();
  const act = useChatStep();
  return (
    <div className="tm-chat-me">
      <h3 {...(part.from ? { className: 'tm-chat-me__from' } : unseen)}>{part.from ?? 'You'}</h3>
      <div className="tm-chat-me__text" {...piece('text-line')}>{part.text}</div>
      <div className="tm-chat-me__under">
        {part.status ? <span role="status">{part.status}</span> : <span className="tm-chat-me__acts"><CopyButton text={part.text} label="Copy" /></span>}
        {part.resendId && host.writing ? (
          <button type="button" className="link-button" onClick={() => act(host.writing!.resend(part.resendId!))}>Send again</button>
        ) : null}
      </div>
    </div>
  );
}

function Steps({ part }: { part: Extract<ChatPart, { kind: 'steps' }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [only, ...others] = part.steps;
  // One step that has no more to show than its line opens nothing.
  if (only?.kind === 'tool' && !others.length && !shownOutput(only) && [only.row.label, only.row.detail].filter(Boolean).join(' ') === part.words) {
    return <div className="tm-chat-steps"><div className="tm-chat-line" {...piece('text-line')}><span className="tm-chat-line__words">{part.words}</span></div></div>;
  }
  return (
    <div className="tm-chat-steps">
      <OpenLine open={open} onToggle={() => setOpen(!open)} controls={id}><span className="tm-chat-line__words">{part.words}</span></OpenLine>
      <div id={id} className="tm-chat-steps__list" hidden={!open}>{open ? part.steps.map((step) => <StepLine key={step.key} step={step} />) : null}</div>
    </div>
  );
}

/** What a step shows when it is opened: a command that does not fit its line, and what came of it. */
function shownOutput(step: Extract<SessionStep, { kind: 'tool' }>): string {
  const { command, error, output } = step.row.execution ?? {};
  const long = command && (command.includes('\n') || command.length > 80) ? command : undefined;
  return [long, error?.trim(), output?.trimEnd()].filter(Boolean).join('\n\n');
}

function StepLine({ step }: { step: SessionStep }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = step.kind === 'reasoning'
    ? <span className="tm-chat-line__words">{reasoningLabel(step.seconds, step.active)}</span>
    : <span className="tm-chat-line__words">{step.row.label}{step.row.detail ? <> <span className={step.row.detailKind === 'command' || step.row.detailKind === 'path' ? 'tm-mono' : undefined}>{step.row.detail.split('\n')[0]}</span></> : null}</span>;
  const output = step.kind === 'tool' ? shownOutput(step) : '';
  const inner = step.kind === 'reasoning' ? <div className="tm-chat-said tm-chat-said--quiet"><MessageMarkdown text={step.text} /></div>
    : output ? <pre className="tm-chat-output" tabIndex={0} role="group" aria-label="Output">{output}</pre> : undefined;
  if (!inner) return <div className="tm-chat-line" {...piece('text-line')}>{words}</div>;
  return (
    <div>
      <OpenLine open={open} onToggle={() => setOpen(!open)} controls={id}>{words}</OpenLine>
      <div id={id} hidden={!open}>{open ? inner : null}</div>
    </div>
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
    <div className="tm-chat-note" {...piece('text-line')}>
      <span>{goesOn}. {got}.</span>
      {host.readArtifact ? <button type="button" className="link-button" aria-expanded={open} aria-controls={id} onClick={() => {
        setOpen(!open);
        if (!text) void host.readArtifact!(run.promptArtifactId).then(setText, () => setText('The text could not be read.'));
      }}>{open ? 'Hide' : 'Show'}</button> : null}
      <div id={id} hidden={!open}>{open && text ? <pre className="tm-chat-output" tabIndex={0}>{text}</pre> : null}</div>
    </div>
  );
}

/**
 * The last row of a turn, in every state. On its left stands what happens now, what went wrong, or
 * Copy. On its right stand the files as Git counts them, which open the diff and never move.
 */
function TurnEnd({ turn, agent, last }: { turn: ChatTurn; agent: string; last: boolean }) {
  const { host, time, onContinue, onChooseAgent, answerStep, turnMark } = useChatContext();
  const [shown, setShown] = useState<'output' | 'files'>();
  const outputId = useId();
  const filesId = useId();
  const { run, working, failure, answer } = turn;
  const changes = run.changes && run.changes.files > 0 ? run.changes : undefined;
  const words = failure ? failureWords(failure, agent, { time }) : undefined;
  // Words that perhaps never arrived are sent again from their own line: going on without them would lose them.
  const unread = turn.message?.state === 'NOT_KNOWN' || turn.message?.state === 'NOT_SENT';
  const step = words?.step === 'CONTINUE' && onContinue && !unread ? { label: 'Continue', act: onContinue }
    : words?.step === 'SIGN_IN' && host.signIn ? { label: 'Sign in', act: host.signIn }
      : (words?.step === 'MODEL' || words?.step === 'AGENT') && onChooseAgent ? { label: words.step === 'MODEL' ? 'Choose a model' : 'Use another agent', act: onChooseAgent } : undefined;
  const mark = working ? undefined : turnMark?.(run.id);
  if (!working && !words && !answer && !changes && !mark) return null;
  const addsAnswer = !working && answer && answerStep ? answerStep(answer) : null;
  // Copy alone takes no room under an older answer: it shows in the space before the next message.
  const copyAlone = !last && !working && !words && !changes && !mark && !addsAnswer;
  return (
    <div className="tm-chat-end" data-last={last || undefined} data-copy-alone={copyAlone || undefined}>
      <div className="tm-chat-end__row">
        <span className="tm-chat-end__left">
          {working ? <WorkingLine working={working} open={shown === 'output'} controls={outputId} onToggle={() => setShown(shown === 'output' ? undefined : 'output')} />
            : failure?.cause === 'STOPPED' ? <span className="tm-chat-end__quiet">Stopped</span>
              : words ? <>
                <span className="tm-chat-end__failed" role={last ? 'alert' : undefined}><Icon name="failed" /><span>{words.words}</span></span>
                {step && last ? <button type="button" className="outline-button button--sm" onClick={step.act}>{step.label}</button> : null}
              </>
                : answer ? <span className="tm-chat-end__acts">
                  <CopyButton text={answer} label="Copy the answer" />
                </span> : null}
        </span>
        {addsAnswer}
        {mark ? <span className="tm-chat-end__mark">{mark.row}</span> : null}
        {changes ? (
          <OpenLine className="tm-chat-end__files" open={shown === 'files'} controls={filesId} onToggle={() => setShown(shown === 'files' ? undefined : 'files')}
            label={`${pluralize(changes.files, 'file')} changed, ${changes.additions} lines added, ${changes.deletions} removed`}>
            <span>{pluralize(changes.files, 'file')}</span>
            {changes.additions ? <span className="tm-chat-plus">+{changes.additions}</span> : null}
            {changes.deletions ? <span className="tm-chat-minus">−{changes.deletions}</span> : null}
          </OpenLine>
        ) : null}
      </div>
      {words?.detail && failure?.cause !== 'STOPPED' ? <p className="tm-chat-end__detail">{words.detail}</p> : null}
      {mark?.detail ? <p className="tm-chat-end__detail">{mark.detail}</p> : null}
      {working ? <LiveOutput id={outputId} open={shown === 'output'} output={working.output} /> : null}
      <div id={filesId} hidden={shown !== 'files'}>{shown === 'files' && changes ? <TurnDiff run={run} /> : null}</div>
    </div>
  );
}

function WorkingLine({ working, open, controls, onToggle }: { working: ChatWorking; open: boolean; controls: string; onToggle(): void }) {
  const words = useRef<HTMLSpanElement>(null);
  const clock = useClock(working.since);
  return (
    <OpenLine className="tm-chat-line--live" open={open} onToggle={onToggle} controls={controls}>
      <WorkingMark state={working.state} words={words as RefObject<HTMLElement | null>} />
      <span ref={words} className="tm-chat-line__words" aria-live="polite">{working.words}</span>
      <time aria-hidden="true">{clock}</time>
    </OpenLine>
  );
}

/** The last five lines of what the step writes, at one height whatever arrives, filled from the top. */
function LiveOutput({ id, open, output }: { id: string; open: boolean; output?: string }) {
  const lines = open ? (output ?? '').trimEnd().split('\n').slice(-5).join('\n') : '';
  return <div id={id} className="tm-chat-live" hidden={!open}><div>{lines}</div></div>;
}

export function AsideNote({ count, version }: { count: number; version: string }) {
  const { host } = useChatContext();
  const act = useChatStep();
  const versions = host.writing?.versions;
  return (
    <div className="tm-chat-note" {...piece('text-line')}>
      <span>{pluralize(count, 'message')} in an older version</span>
      {versions ? <button type="button" className="link-button" onClick={() => act(versions.returnTo(version))}><Icon name="again" size={13} />Return to it</button> : null}
    </div>
  );
}
