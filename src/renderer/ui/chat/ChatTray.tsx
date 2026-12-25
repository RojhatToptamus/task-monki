import { useState } from 'react';
import { Pencil, X } from 'lucide-react';
import type { ChatConflict, ChatMessage, ChatWaitCause } from '../../../shared/chat';
import { causeWords } from '../../model/chat/chatThread';
import { Tooltip } from '../Tooltip';
import type { ChatHost, GoingBack } from './chatHost';
import { useChatStep } from './useChatStep';

/**
 * What waits, on one ground with the field: each message under its cause, and beside the cause the
 * one step that ends the wait.
 */
export function ChatTray({ waiting, chatId, host, agent, agentName, time, onEdit, onChooseAgent }: {
  waiting: ReadonlyArray<{ message: ChatMessage; cause: ChatWaitCause }>;
  chatId: string;
  host: ChatHost;
  /** The agent that works now, or the chosen one. */
  agent: string;
  agentName(runtimeId: string): string;
  time(at: string): string;
  onEdit(message: ChatMessage): void;
  onChooseAgent?(): void;
}) {
  const { writing } = host;
  const act = useChatStep();
  let before = '';
  return <>{waiting.map(({ message, cause }) => {
    const { words, needsPerson } = causeWords(cause, agentName, agent, { time });
    const first = words !== before;
    before = words;
    const steps = first && writing ? stepsFor(cause, { host, chatId, ...(onChooseAgent ? { onChooseAgent } : {}), act }) : [];
    const from = message.sender?.title ?? (message.author && !host.mayChange?.(message) ? message.author.displayName : undefined);
    return (
      <div key={message.id} className="tm-chat-wait">
        {first ? (
          <div className="tm-chat-wait__cause">
            <span className={needsPerson ? 'tm-chat-needs' : undefined}>{words}</span>
            {steps.map((step) => <button key={step.label} type="button" className="outline-button button--sm" onClick={step.act}>{step.label}</button>)}
          </div>
        ) : null}
        {/* What waits for a yes is read in full before it is given. */}
        <div className="tm-chat-wait__row" data-asks={message.needsYes || undefined}>
          <span className="tm-chat-wait__words" tabIndex={message.needsYes ? 0 : undefined}>{from ? <span className="tm-chat-wait__from">{from}</span> : null}{message.text || 'Files'}</span>
          {writing && message.needsYes ? <button type="button" className="outline-button button--sm" onClick={() => act(writing.allow(message.id))}>Allow</button> : null}
          {writing && !message.sender && (host.mayChange?.(message) ?? true) ? (
            <Tooltip label="Edit"><button type="button" className="tm-iconbtn" aria-label="Edit" onClick={() => onEdit(message)}><Pencil size={16} aria-hidden="true" /></button></Tooltip>
          ) : null}
          {writing && (host.mayChange?.(message) ?? true) ? (
            <Tooltip label="Remove"><button type="button" className="tm-iconbtn" aria-label="Remove" onClick={() => act(writing.edit({ id: message.id }))}><X size={16} aria-hidden="true" /></button></Tooltip>
          ) : null}
        </div>
      </div>
    );
  })}</>;
}

/** What ends the wait: the step its cause asks for, and Resume for one who took it elsewhere. */
function stepsFor(cause: ChatWaitCause, context: { host: ChatHost; chatId: string; onChooseAgent?(): void; act(work: Promise<unknown>): void }): Array<{ label: string; act(): void }> {
  const { host, chatId, onChooseAgent, act } = context;
  const writing = host.writing!;
  if (cause.kind === 'CAPACITY') return [{ label: 'Start now', act: () => act(writing.startNow(chatId)) }];
  if (cause.kind !== 'PAUSED') return [];
  const resume = { label: 'Resume', act: () => act(writing.resume(chatId)) };
  if (cause.pause?.cause === 'SIGNED_OUT' && host.signIn) return [{ label: 'Sign in', act: host.signIn }, resume];
  if (cause.pause?.cause === 'LIMIT') return [...(onChooseAgent ? [{ label: 'Use another agent', act: onChooseAgent }] : []), resume];
  return [resume];
}

/** Before old words are sent again: what goes to an older version, and whether the files go back too. */
export function GoingBackStrip({ going, restore, onRestore }: { going: GoingBack; restore: boolean; onRestore(restore: boolean): void }) {
  const [listed, setListed] = useState(false);
  const own = going.files.filter((file) => file.own);
  return (
    <div className="tm-chat-back">
      <p>{going.messages === 1 ? 'This message and its answer go to an older version' : `${going.messages} messages and their answers go to an older version`}</p>
      {going.files.length ? <>
        <fieldset>
          <legend className="tm-visually-hidden">Files</legend>
          <label><input type="radio" name="going-back" checked={!restore} onChange={() => onRestore(false)} />Keep the files</label>
          <label><input type="radio" name="going-back" checked={restore} onChange={() => onRestore(true)} />Files go back too</label>
          <button type="button" className="tm-chat-step" aria-expanded={listed} onClick={() => setListed(!listed)}>{going.files.length} {going.files.length === 1 ? 'file' : 'files'}</button>
        </fieldset>
        {listed ? <ul className="tm-chat-back__files">{going.files.map((file) => <li key={file.path}><span className="tm-mono">{file.path}</span>{file.own ? <span className="tm-chat-needs">changed by you</span> : null}</li>)}</ul> : null}
        <p className="tm-chat-back__warning" role="status">{restore && own.length ? `Takes back your own ${own.length === 1 ? `change in ${own[0]!.path}` : `changes in ${own.length} files`}` : ''}</p>
      </> : null}
    </div>
  );
}

/** What the hub keeps for a runner that is away, and what never reached it. */
export function KeptMessages({ kept, words, onDismiss }: { kept: NonNullable<ChatHost['kept']>; words: string; onDismiss?(id: string): void }) {
  return <>{kept.map((message, index) => (
    <div key={message.id} className="tm-chat-wait" role="status">
      {message.error || index === 0 || kept[index - 1]!.error ? (
        <div className="tm-chat-wait__cause"><span className={message.error ? 'tm-chat-needs' : undefined}>{message.error ?? words}</span></div>
      ) : null}
      <div className="tm-chat-wait__row">
        <span className="tm-chat-wait__words">{message.text}</span>
        {message.error && onDismiss ? <Tooltip label="Remove"><button type="button" className="tm-iconbtn" aria-label="Remove" onClick={() => onDismiss(message.id)}><X size={16} aria-hidden="true" /></button></Tooltip> : null}
      </div>
    </div>
  ))}</>;
}

/** The chats whose branches change the same lines as this one: found before either is merged. */
export function ConflictNotices({ conflicts, onOpen }: { conflicts: readonly ChatConflict[]; onOpen?(chatId: string): void }) {
  return <>{conflicts.map((conflict) => (
    <div key={conflict.chatId} className="tm-chat-conflict" role="status">
      <span><span className="tm-chat-needs">Conflicts with {conflict.title}</span> in <span className="tm-mono">{conflict.files.slice(0, 2).join(', ')}</span>{conflict.files.length > 2 ? ` and ${conflict.files.length - 2} more` : ''}</span>
      {onOpen ? <button type="button" className="outline-button button--sm" onClick={() => onOpen(conflict.chatId)}>Open</button> : null}
    </div>
  ))}</>;
}
