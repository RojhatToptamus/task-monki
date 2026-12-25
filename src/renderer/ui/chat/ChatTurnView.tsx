import { createContext, memo, useContext, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronRight, CircleAlert, GitBranch, Pencil, RotateCcw } from 'lucide-react';
import type { ChatMessage } from '../../../shared/chat';
import type { ReviewRequestRecord, RunRecord, TaskAttachmentRecord } from '../../../shared/contracts';
import { failureWords, type ChatPart, type ChatTurn, type ChatWorking } from '../../model/chat/chatThread';
import { isActiveRunStatus, messageStatus, planMarker, reasoningLabel, type SessionStep } from '../../model/agentSession';
import { pluralize } from '../../model/formatting';
import { CopyButton, MessageMarkdown } from '../MessageMarkdown';
import { PlanCard } from '../Plan';
import { ReviewAnswers, ReviewRequestItems } from '../ReviewRound';
import { StoredAttachmentChip } from '../AttachmentChip';
import { Tooltip } from '../Tooltip';
import { UserInputSummary } from '../UserInputSummary';
import { TurnDiff } from './TurnDiff';
import { useClock } from './useClock';
import { WorkingMark } from './WorkingMark';
import type { ChatHost } from './chatHost';

/** What every part of a thread reads of its chat. */
export interface ChatViewContext {
  host: ChatHost;
  chatId: string;
  /** It stands beside a main chat. */
  side: boolean;
  agentName(runtimeId: string): string;
  attachments: readonly TaskAttachmentRecord[];
  time(at: string): string;
  /** Keeps what was pressed where it is while something opens or closes beside it. */
  hold(element: HTMLElement): () => void;
  onEditFrom?(message: ChatMessage): void;
  /** A new task that goes on from a turn's answer. */
  onBranch?(runId: string): Promise<void>;
  onContinue?(): void;
  onChooseAgent?(): void;
  /** What a side chat offers on its answers. */
  answerStep?(answer: string): ReactNode;
}

export const ChatContext = createContext<ChatViewContext | undefined>(undefined);

export function useChatContext(): ChatViewContext {
  const context = useContext(ChatContext);
  if (!context) throw new Error('A part of a chat needs its chat.');
  return context;
}

/** A line that opens what stands under it, keeping itself where it is. */
export function OpenLine({ className = '', open, onToggle, controls, children, label }: {
  className?: string; open: boolean; onToggle(): void; controls: string; children: ReactNode; label?: string;
}) {
  const { hold } = useChatContext();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <button ref={button} type="button" className={`tm-chat-line ${className}`.trim()} aria-expanded={open} aria-controls={controls} aria-label={label}
      onClick={() => {
        const keep = button.current ? hold(button.current) : undefined;
        onToggle();
        if (keep) requestAnimationFrame(keep);
      }}>
      {children}
      <ChevronRight className="tm-chat-line__chevron" size={13} aria-hidden="true" />
    </button>
  );
}

export const ChatTurnView = memo(function ChatTurnView({ turn, last }: { turn: ChatTurn; last: boolean }) {
  const context = useChatContext();
  const { run } = turn;
  const agent = context.agentName(run.runtimeId);
  if (turn.summary) {
    return (
      <article className="tm-chat-turn">
        <p className="tm-chat-note">{turn.summary.from ?? 'Another person'} asked {agent}. They do not share this turn.</p>
        <TurnEnd turn={turn} agent={agent} last={last} />
      </article>
    );
  }
  return (
    <article className="tm-chat-turn" data-run={run.id}>
      {turn.message ? <PersonMessage message={turn.message} from={turn.opener?.from} />
        : turn.opener?.kind === 'prompt' ? <Words text={turn.opener.text} from={turn.opener.from} />
          : turn.opener ? <p className="tm-chat-note">{turn.opener.label}</p> : null}
      {run.handover ? <HandoverNote run={run} agent={agent} /> : null}
      <h3 className="tm-visually-hidden">{agent}</h3>
      {turn.parts.map((part) => <Part key={part.key} part={part} run={run} {...(turn.message?.reviewRequest ? { request: turn.message.reviewRequest } : {})} />)}
      <TurnEnd turn={turn} agent={agent} last={last} />
    </article>
  );
});

function Words({ text, from }: { text: string; from?: string }) {
  return (
    <div className="tm-chat-me">
      <h3 className={from ? 'tm-chat-me__from' : 'tm-visually-hidden'}>{from ?? 'You'}</h3>
      <div className="tm-chat-me__text">{text}</div>
    </div>
  );
}

/** What the person wrote, or an agent of another chat, with what it still says of its delivery. */
export function PersonMessage({ message, from, starting = false }: { message: ChatMessage; from?: string; starting?: boolean }) {
  const { host, attachments, onEditFrom, chatId } = useChatContext();
  const files = attachments.filter((file) => message.attachmentIds?.includes(file.id));
  const status = starting ? undefined : messageStatus(message);
  const unsent = message.state === 'NOT_SENT' || message.state === 'NOT_KNOWN';
  const { writing } = host;
  const words = message.reviewRequest ? undefined : message.text;
  if (message.sender) {
    return (
      <div className="tm-chat-from">
        <h3 className="tm-chat-from__name">{message.sender.title}</h3>
        <MessageMarkdown text={message.text} />
      </div>
    );
  }
  return (
    <div className="tm-chat-me" data-message={message.id}>
      <h3 className={from ? 'tm-chat-me__from' : 'tm-visually-hidden'}>{from ?? 'You'}</h3>
      {files.length ? (
        <ul className="task-attachments" aria-label="Files">
          {files.map((file) => <StoredAttachmentChip key={file.id} attachment={file} {...(host.readAttachment ? { onRead: () => host.readAttachment!(file.id) } : {})} />)}
        </ul>
      ) : null}
      {message.reviewRequest ? <ReviewRequestItems request={message.reviewRequest} /> : null}
      {words ? <div className="tm-chat-me__text">{words}</div> : null}
      <div className="tm-chat-me__under">
        {status ? <span className={message.state === 'NOT_SENT' ? 'tm-chat-me__failed' : undefined} role={unsent ? 'alert' : undefined}>
          {status}{message.detail && message.state === 'NOT_SENT' ? `: ${message.detail}` : ''}
        </span> : null}
        {unsent && writing ? <>
          <button type="button" className="tm-chat-step" onClick={() => void writing.resend(message.id)}>Send again</button>
          <button type="button" className="tm-chat-step" onClick={() => void writing.edit({ id: message.id }).then(() => host.onDraft(chatId, message.text))}>Edit</button>
        </> : null}
        {!status && !starting && words ? <span className="tm-chat-me__acts">
          {onEditFrom && writing?.versions ? (
            <Tooltip label="Edit and go back"><button type="button" className="tm-iconbtn" aria-label="Edit and go back" onClick={() => onEditFrom(message)}><Pencil size={16} aria-hidden="true" /></button></Tooltip>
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
  return (
    <div className="tm-chat-me">
      <h3 className={part.from ? 'tm-chat-me__from' : 'tm-visually-hidden'}>{part.from ?? 'You'}</h3>
      <div className="tm-chat-me__text">{part.text}</div>
      <div className="tm-chat-me__under">
        {part.status ? <span role="status">{part.status}</span> : <span className="tm-chat-me__acts"><CopyButton text={part.text} label="Copy" /></span>}
        {part.status === 'Perhaps not received' && part.messageId && host.writing ? (
          <button type="button" className="tm-chat-step" onClick={() => void host.writing!.resend(part.messageId!)}>Send again</button>
        ) : null}
      </div>
    </div>
  );
}

function Steps({ part }: { part: Extract<ChatPart, { kind: 'steps' }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="tm-chat-steps">
      <OpenLine open={open} onToggle={() => setOpen(!open)} controls={id}><span className="tm-chat-line__words">{part.words}</span></OpenLine>
      <div id={id} className="tm-chat-steps__list" hidden={!open}>{open ? part.steps.map((step) => <StepLine key={step.key} step={step} />) : null}</div>
    </div>
  );
}

function StepLine({ step }: { step: SessionStep }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = step.kind === 'reasoning'
    ? <span className="tm-chat-line__words">{reasoningLabel(step.seconds, step.active)}</span>
    : <span className="tm-chat-line__words">{step.row.label}{step.row.detail ? <> <span className={step.row.detailKind === 'command' || step.row.detailKind === 'path' ? 'tm-mono' : undefined}>{step.row.detail.split('\n')[0]}</span></> : null}</span>;
  const execution = step.kind === 'tool' ? step.row.execution : undefined;
  const command = execution?.command && (execution.command.includes('\n') || execution.command.length > 80) ? execution.command : undefined;
  const output = execution?.output?.trimEnd();
  const error = execution?.error?.trim();
  const inner = step.kind === 'reasoning' ? <div className="tm-chat-said tm-chat-said--quiet"><MessageMarkdown text={step.text} /></div>
    : command || output || error ? <pre className="tm-chat-output" tabIndex={0} role="group" aria-label="Output">{[command, error, output].filter(Boolean).join('\n\n')}</pre> : undefined;
  if (!inner) return <div className="tm-chat-line">{words}</div>;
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
  // A side chat always begins with the main chat's story; only a part of it is worth a word.
  if (side && handover.messages === handover.messagesTotal && handover.answers === handover.answersTotal) return null;
  const goesOn = handover.fromRuntimeId ? `${agent} goes on from here, after ${agentName(handover.fromRuntimeId)}` : `${agent} started a new session here`;
  const got = `It got ${handover.messages} of your ${pluralize(handover.messagesTotal, 'message')} and ${handover.answers} of ${pluralize(handover.answersTotal, 'answer')}`;
  return (
    <div className="tm-chat-note">
      <span>{goesOn}. {got}.</span>
      {host.readArtifact ? <button type="button" className="tm-chat-step" aria-expanded={open} aria-controls={id} onClick={() => {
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
  const { host, time, onContinue, onChooseAgent, onBranch, answerStep } = useChatContext();
  const [shown, setShown] = useState<'output' | 'files'>();
  const outputId = useId();
  const filesId = useId();
  const { run, working, failure, answer } = turn;
  const changes = run.changes && run.changes.files > 0 ? run.changes : undefined;
  const words = failure ? failureWords(failure, agent, { time }) : undefined;
  const step = words?.step === 'CONTINUE' && onContinue ? { label: 'Continue', act: onContinue }
    : words?.step === 'SIGN_IN' && host.signIn ? { label: 'Sign in', act: host.signIn }
      : (words?.step === 'MODEL' || words?.step === 'AGENT') && onChooseAgent ? { label: words.step === 'MODEL' ? 'Choose a model' : 'Use another agent', act: onChooseAgent } : undefined;
  const branch = onBranch && !working && answer;
  if (!working && !words && !answer && !changes) return null;
  return (
    <div className="tm-chat-end" data-last={last || undefined}>
      <div className="tm-chat-end__row">
        <span className="tm-chat-end__left">
          {working ? <WorkingLine working={working} open={shown === 'output'} controls={outputId} onToggle={() => setShown(shown === 'output' ? undefined : 'output')} />
            : failure?.cause === 'STOPPED' ? <span className="tm-chat-end__quiet">Stopped</span>
              : words ? <>
                <span className="tm-chat-end__failed" role={last ? 'alert' : undefined}><CircleAlert size={16} aria-hidden="true" /><span>{words.words}</span></span>
                {step && last ? <button type="button" className="outline-button button--sm" onClick={step.act}>{step.label}</button> : null}
              </>
                : answer ? <span className="tm-chat-end__acts">
                  <CopyButton text={answer} label="Copy the answer" />
                  {branch ? <Tooltip label="Branch into a new task"><button type="button" className="tm-iconbtn" aria-label="Branch into a new task" onClick={() => void onBranch(run.id)}><GitBranch size={16} aria-hidden="true" /></button></Tooltip> : null}
                </span> : null}
        </span>
        {!working && answer && answerStep ? answerStep(answer) : null}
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
  const versions = host.writing?.versions;
  return (
    <div className="tm-chat-note">
      <span>{pluralize(count, 'message')} in an older version</span>
      {versions ? <button type="button" className="tm-chat-step" onClick={() => void versions.returnTo(version)}><RotateCcw size={13} aria-hidden="true" />Return to it</button> : null}
    </div>
  );
}
