import { Fragment, useState } from 'react';
import type { ChatConflict, ChatGoingOn, ChatMessage, ChatWaitCause } from '../../../shared/chat';
import { ownWords } from '../../../shared/quotedText';
import { otherAgentsModel, takesWork, type ModelChoice } from '../../model/chat/chatAgents';
import { causeWords, goingOnWords } from '../../model/chat/chatThread';
import { pluralize } from '../../model/formatting';
import type { ChatHost, GoingBack } from './chatHost';
import { useChatStep } from './useChatStep';
import { Button } from '../../parts/Button';
import { IconButton } from '../../parts/IconButton';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Notice } from '../../parts/Notice';
import { Row } from '../../parts/Row';
import { Segmented } from '../../parts/Segmented';
import { State } from '../../parts/State';
import { Text } from '../../parts/Text';

/**
 * What waits, on one ground with the field: each message under its cause, and beside the cause the
 * one step that ends the wait.
 */
export function ChatTray({ waiting, chatId, host, agent, who, agentName, chosen, time, afterSetup, onEdit, onSendWith, onGoOnLater, plan }: {
  waiting: ReadonlyArray<{ message: ChatMessage; cause: ChatWaitCause }>;
  chatId: string;
  host: ChatHost;
  /** The agent that works now, or the chosen one. */
  agent: string;
  /** The bot that the person talks with. */
  who?: string | undefined;
  agentName(runtimeId: string): string;
  /** The agent the next message goes to. */
  chosen: string;
  time(at: string): string;
  /** The chat asks about the worktree's setup, whose steps let what waits go. */
  afterSetup?: boolean;
  onEdit(message: ChatMessage): void;
  /** Chooses another agent and lets what waits go to it. */
  onSendWith?(choice: ModelChoice): void;
  /** Lets the chat go on by itself when the limit ends, or takes that back. */
  onGoOnLater?(goesOn: boolean): void;
  plan?: ChatGoingOn;
}) {
  const { writing } = host;
  const act = useChatStep();
  let before = '';
  if (!waiting.length) return null;
  return <List label="Waiting messages">{waiting.map(({ message, cause }) => {
    const setup = afterSetup && cause.kind === 'PAUSED';
    const until = !setup && cause.kind === 'PAUSED' && cause.pause?.cause === 'LIMIT' && !passed(cause.pause.until) ? cause.pause.until : undefined;
    const { words, needsPerson } = setup ? { words: 'After the setup', needsPerson: false }
      : plan && cause.kind === 'PAUSED' ? { words: goingOnWords(plan, { time }), needsPerson: false }
        : causeWords(cause, agentName, agent, { time, who, endSaid: Boolean(until && writing && onGoOnLater) });
    const first = words !== before;
    before = words;
    const step = first && writing && !setup ? stepFor(cause, { host, chatId, chosen, agentName, ...(onSendWith ? { onSendWith } : {}), act }) : undefined;
    const later = !first || !writing || setup || !onGoOnLater ? null
      : plan ? <Button onPress={() => onGoOnLater(false)}>Cancel</Button>
        : until ? <Button onPress={() => onGoOnLater(true)}>{`Go on at ${time(until)}`}</Button> : null;
    const from = message.sender?.title ?? (message.author && !host.mayChange?.(message) ? message.author.displayName : undefined);
    const mine = writing && (host.mayChange?.(message) ?? true);
    return (
      <Fragment key={message.id}>
        {first ? <Row name={<Text role="note" {...(needsPerson ? { tone: 'waiting' } : {})}>{words}</Text>} steps={step || later ? <>{step ? <Button onPress={step.act}>{step.label}</Button> : null}{later}</> : null} /> : null}
        {/* What waits for a yes is read in full before it is given. */}
        <Row whole={Boolean(message.needsYes)} name={<>{from ? <><Text role="note">{from}</Text>{message.needsYes ? '\n' : ' '}</> : null}{(message.needsYes ? message.text : ownWords(message.text)) || 'Files'}</>} steps={<>
          {writing && message.needsYes ? <Button onPress={() => act(writing.allow(message.id))}>Allow</Button> : null}
          {mine && !message.sender && !host.fixedWords ? <IconButton icon="edit" label="Edit" onPress={() => onEdit(message)} /> : null}
          {mine ? <IconButton icon="close" label="Remove" onPress={() => act(writing.edit({ id: message.id }))} /> : null}
        </>} />
      </Fragment>
    );
  })}</List>;
}

function passed(at: string | undefined): boolean {
  return at !== undefined && Date.parse(at) <= Date.now();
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
    const other = pause?.cause === 'LIMIT' && onSendWith && !passed(pause.until) ? otherAgentsModel(host.agents, stopped) : undefined;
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
    <List label="Going back">
      <Row name={<Text role="note">{going.messages === 1 ? 'This message and its answer go to an older version' : `${going.messages} messages and their answers go to an older version`}</Text>} whole />
      {goes.length ? <Row whole name={<Segmented label="Files" value={restore ? 'back' : 'stay'} options={[{ value: 'stay', label: 'Keep the files' }, { value: 'back', label: 'Files go back too' }]} onChange={(value) => onRestore(value === 'back')} />}
        steps={restore ? <Link opens={listed} onPress={() => setListed(!listed)}>{pluralize(goes.length, 'file')}</Link> : null} /> : null}
      {restore && own.length ? <Row whole name={<Text role="note" tone="waiting" live>{`Takes back your own ${own.length === 1 ? `change in ${own[0]!.path}` : `changes in ${own.length} files`}`}</Text>} /> : null}
      {goes.length && restore && kept.length ? <Row whole name={<Text role="note">{kept.slice(0, 3).join(', ')}{kept.length > 3 ? ` and ${kept.length - 3} more` : ''} {kept.length === 1 ? 'stays as it is: no version could bring it back' : 'stay as they are: no version could bring them back'}</Text>} /> : null}
      {restore && listed ? goes.map((file) => <Row key={file.path} code name={file.path} end={file.own ? <State tone="waiting">changed by you</State> : null} />) : null}
    </List>
  );
}

/** What is on its way to the host, what the hub keeps for a runner that is away, and what never reached it. */
export function KeptMessages({ kept, words, onDismiss }: { kept: NonNullable<ChatHost['kept']>; words: string; onDismiss?(id: string): void }) {
  return <List label={words}>{kept.map((message, index) => (
    <Fragment key={message.id}>
      {message.error || index === 0 || kept[index - 1]!.error ? <Row whole name={<Text role="note" live {...(message.error ? { tone: 'waiting' } : {})}>{message.error ?? words}</Text>} /> : null}
      <Row name={ownWords(message.text) || 'Files'} steps={message.error && onDismiss ? <IconButton icon="close" label="Remove" onPress={() => onDismiss(message.id)} /> : null} />
    </Fragment>
  ))}</List>;
}

/** The chats whose branches change the same lines as this one: found before either is merged. */
export function ConflictNotices({ conflicts, onOpen }: { conflicts: readonly ChatConflict[]; onOpen?(chatId: string): void }) {
  return <>{conflicts.map((conflict) => (
    <Notice key={conflict.chatId} tone="waiting" action={onOpen ? <Button onPress={() => onOpen(conflict.chatId)}>Open</Button> : null}>
      Conflicts with {conflict.title} in <Text role="code" tone="waiting">{conflict.files.slice(0, 2).join(', ')}</Text>{conflict.files.length > 2 ? ` and ${conflict.files.length - 2} more` : ''}
    </Notice>
  ))}</>;
}
