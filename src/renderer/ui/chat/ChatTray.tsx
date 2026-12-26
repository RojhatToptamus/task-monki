import { useState } from 'react';
import type { ChatConflict, ChatMessage, ChatWaitCause } from '../../../shared/chat';
import { otherAgentsModel, takesWork, type ModelChoice } from '../../model/chat/chatAgents';
import { causeWords } from '../../model/chat/chatThread';
import { pluralize } from '../../model/formatting';
import type { ChatHost, GoingBack } from './chatHost';
import { useChatStep } from './useChatStep';
import { Link } from '../../parts/Link';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { unseen } from '../../parts/piece';

/**
 * What waits, on one ground with the field: each message under its cause, and beside the cause the
 * one step that ends the wait.
 */
export function ChatTray({ waiting, chatId, host, agent, agentName, chosen, time, onEdit, onSendWith }: {
  waiting: ReadonlyArray<{ message: ChatMessage; cause: ChatWaitCause }>;
  chatId: string;
  host: ChatHost;
  /** The agent that works now, or the chosen one. */
  agent: string;
  agentName(runtimeId: string): string;
  /** The agent the next message goes to. */
  chosen: string;
  time(at: string): string;
  onEdit(message: ChatMessage): void;
  /** Chooses another agent and lets what waits go to it. */
  onSendWith?(choice: ModelChoice): void;
}) {
  const { writing } = host;
  const act = useChatStep();
  let before = '';
  return <>{waiting.map(({ message, cause }) => {
    const { words, needsPerson } = causeWords(cause, agentName, agent, { time });
    const first = words !== before;
    before = words;
    const step = first && writing ? stepFor(cause, { host, chatId, chosen, agentName, ...(onSendWith ? { onSendWith } : {}), act }) : undefined;
    const from = message.sender?.title ?? (message.author && !host.mayChange?.(message) ? message.author.displayName : undefined);
    return (
      <div key={message.id} className="tm-chat-wait">
        {first ? (
          <div className="tm-chat-wait__cause">
            <span className={needsPerson ? 'tm-chat-needs' : undefined}>{words}</span>
            {step ? <Button onPress={step.act}>{step.label}</Button> : null}
          </div>
        ) : null}
        {/* What waits for a yes is read in full before it is given. */}
        <div className="tm-chat-wait__row" data-asks={message.needsYes || undefined}>
          <span className="tm-chat-wait__words" tabIndex={message.needsYes ? 0 : undefined}>{from ? <span className="tm-chat-wait__from">{from}</span> : null}{message.text || 'Files'}</span>
          {writing && message.needsYes ? <Button onPress={() => act(writing.allow(message.id))}>Allow</Button> : null}
          {writing && !message.sender && !host.fixedWords && (host.mayChange?.(message) ?? true) ? (
            <IconButton icon="edit" label="Edit" onPress={() => onEdit(message)} />
          ) : null}
          {writing && (host.mayChange?.(message) ?? true) ? (
            <IconButton icon="close" label="Remove" onPress={() => act(writing.edit({ id: message.id }))} />
          ) : null}
        </div>
      </div>
    );
  })}</>;
}

/** The one step that ends the wait: what its cause asks for, or Resume once that is done. */
function stepFor(cause: ChatWaitCause, { host, chatId, chosen, agentName, onSendWith, act }: {
  host: ChatHost; chatId: string; chosen: string; agentName(runtimeId: string): string; onSendWith?(choice: ModelChoice): void; act(work: Promise<unknown>): void;
}): { label: string; act(): void } | undefined {
  const writing = host.writing!;
  if (cause.kind === 'CAPACITY') return { label: 'Start now', act: () => act(writing.startNow(chatId)) };
  if (cause.kind !== 'PAUSED') return undefined;
  const { pause } = cause;
  const stopped = pause?.runtimeId ?? chosen;
  // The person chose another agent since, which goes on without the first.
  if (host.agents && chosen === stopped) {
    if (pause?.cause === 'SIGNED_OUT' && host.signIn && !takesWork(host.agents, stopped)) return { label: 'Sign in', act: host.signIn };
    const other = pause?.cause === 'LIMIT' && onSendWith && !(pause.until && Date.parse(pause.until) <= Date.now()) ? otherAgentsModel(host.agents, stopped) : undefined;
    if (other) return { label: `Send with ${agentName(other.runtimeId)}`, act: () => onSendWith!(other) };
  }
  return { label: 'Resume', act: () => act(writing.resume(chatId)) };
}

/** Before old words are sent again: what goes to an older version, and whether the files go back too. */
export function GoingBackStrip({ going, restore, onRestore }: { going: GoingBack; restore: boolean; onRestore(restore: boolean): void }) {
  const [listed, setListed] = useState(false);
  const own = going.files.filter((file) => file.own);
  const goes = going.files.filter((file) => !file.kept);
  const kept = going.files.filter((file) => file.kept).map((file) => file.path);
  return (
    <div className="tm-chat-back">
      <p>{going.messages === 1 ? 'This message and its answer go to an older version' : `${going.messages} messages and their answers go to an older version`}</p>
      {goes.length ? <>
        <fieldset>
          <legend {...unseen}>Files</legend>
          <label><input type="radio" name="going-back" checked={!restore} onChange={() => onRestore(false)} />Keep the files</label>
          <label><input type="radio" name="going-back" checked={restore} onChange={() => onRestore(true)} />Files go back too</label>
          {restore ? <Link opens={listed} onPress={() => setListed(!listed)}>{pluralize(goes.length, 'file')}</Link> : null}
          <p className="tm-chat-back__warning" role="status">{restore && own.length ? `Takes back your own ${own.length === 1 ? `change in ${own[0]!.path}` : `changes in ${own.length} files`}` : ''}</p>
        </fieldset>
        {restore && kept.length ? <p>{kept.slice(0, 3).join(', ')}{kept.length > 3 ? ` and ${kept.length - 3} more` : ''} {kept.length === 1 ? 'stays as it is: no version could bring it back' : 'stay as they are: no version could bring them back'}</p> : null}
        {restore && listed ? <ul className="tm-chat-back__files">{goes.map((file) => <li key={file.path}><span className="tm-mono">{file.path}</span>{file.own ? <span className="tm-chat-needs">changed by you</span> : null}</li>)}</ul> : null}
      </> : null}
    </div>
  );
}

/** What is on its way to the host, what the hub keeps for a runner that is away, and what never reached it. */
export function KeptMessages({ kept, words, onDismiss }: { kept: NonNullable<ChatHost['kept']>; words: string; onDismiss?(id: string): void }) {
  return <>{kept.map((message, index) => (
    <div key={message.id} className="tm-chat-wait" role="status">
      {message.error || index === 0 || kept[index - 1]!.error ? (
        <div className="tm-chat-wait__cause"><span className={message.error ? 'tm-chat-needs' : undefined}>{message.error ?? words}</span></div>
      ) : null}
      <div className="tm-chat-wait__row">
        <span className="tm-chat-wait__words">{message.text || 'Files'}</span>
        {message.error && onDismiss ? <IconButton icon="close" label="Remove" onPress={() => onDismiss(message.id)} /> : null}
      </div>
    </div>
  ))}</>;
}

/** The chats whose branches change the same lines as this one: found before either is merged. */
export function ConflictNotices({ conflicts, onOpen }: { conflicts: readonly ChatConflict[]; onOpen?(chatId: string): void }) {
  return <>{conflicts.map((conflict) => (
    <div key={conflict.chatId} className="tm-chat-conflict" role="status">
      <span><span className="tm-chat-needs">Conflicts with {conflict.title}</span> in <span className="tm-mono">{conflict.files.slice(0, 2).join(', ')}</span>{conflict.files.length > 2 ? ` and ${conflict.files.length - 2} more` : ''}</span>
      {onOpen ? <Button onPress={() => onOpen(conflict.chatId)}>Open</Button> : null}
    </div>
  ))}</>;
}
