import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Link } from '../../parts/Link';
import { Button } from '../../parts/Button';
import { ComposerStack } from '../../parts/Composer';
import { Thread, ThreadBlock } from '../../parts/Thread';
import { carriedSettings, choiceMoved, isTurnUnderWay, type AskSubject, type ChatBlocker, type ChatMessage, type ChatWaitCause } from '../../../shared/chat';
import { turnFailure } from '../../../shared/turnFailure';
import type { AgentExecutionSettings, AgentItemRecord, RunRecord } from '../../../shared/contracts';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { setupNeedsPerson } from '../../../shared/worktreeSetup';
import { RunningSetup, SetupQuestion } from './WorktreeSetup';
import { ableSettings, agentName, agentsThat, botAgents, chosenSettings, noVoiceReason, withModel, type ModelChoice } from '../../model/chat/chatAgents';
import type { BotSaid } from '../../../shared/bot';
import { chatThread, contextShare, type ChatBlock, type ChatRecords, type ChatThread, type ChatTurn, type KnownTurns } from '../../model/chat/chatThread';
import { comingTime, pluralize } from '../../model/formatting';
import { chatsNamedByTools } from '../../../shared/runActivity';
import { MarkdownFiles } from '../../parts/Prose';
import { useLiveOutput } from '../liveOutputContext';
import type { EarlierTurns } from '../useHostTask';
import type { ChatHost, GoingBack } from './chatHost';
import { ChatFind } from './ChatFind';
import { ChatField, type ChatFieldHandle, type ChatFieldProps, type FieldMessage } from './ChatField';
import { branchFrom } from './branchStep';
import { ChatContext, type ChatViewContext } from './chatContext';
import { AsideNote, ChatTurnView, Note, PersonMessage } from './ChatTurnView';
import { ChatTray, ConflictNotices, GoingBackStrip, KeptMessages } from './ChatTray';
import { chatReferences } from './chatHostBinding';
import { questionInField, RequestCard } from './RequestCard';
import { useLatest } from './useLatest';
import { useChatStep } from './useChatStep';
import { threadMove, useThreadScroll, type ReadingPlace } from './useThreadScroll';
import { ReplyStep } from './ReplyStep';
import { quotedAnswer } from '../../model/sideQuestions';
import { useLeaving, type OutgoingMessage, type Revising } from './writing';

function isFindKey(event: globalThis.KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

const onVisibility = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
};

/** Two presses of Escape within this time stop the agent. */
const ESCAPE_TWICE_MS = 600;
/** The host lets a message go after ten minutes, unless it hears that the person still changes it. */
const HOLD_AGAIN_MS = 5 * 60_000;
/** A message that is stored sooner is not shown on its way (`--motion-wait`). */
const SHOW_SENDING_MS = 300;

export interface ChatViewHandle {
  focus(): void;
  write(text: string, options?: { append?: boolean }): void;
  toEnd(): void;
  /** `words`: goes to their newest place. */
  find(words?: string): void;
}

/** What a bot's chat does in its own way: its words are the app's own voice, and what waits and what is asked stand at its field. */
export interface BotWays {
  /** Who answers here, whichever agent speaks for it. */
  name: string;
  Turn: ComponentType<{ turn: ChatTurn; last: boolean }>;
  Kept: ComponentType<{ said: BotSaid }>;
  said: readonly BotSaid[];
  /** The turns that show the card of a task. */
  shows: ReadonlySet<string>;
  /** Where the person read in its chat as they left it. */
  place: ReadingPlace;
  /** Its first words come, though nothing is stored yet. */
  began: boolean;
}

export interface ChatViewProps {
  detail: ChatRecords;
  chatId: string;
  /** Began here and not on the host yet: the first message makes the chat. */
  begins?: 'SIDE' | 'PREVIEW';
  host: ChatHost;
  label: string;
  /** Older turns that the page has not read. */
  earlier?: EarlierTurns;
  summaryRunIds?: readonly string[];
  /** What the next message is about, in a side chat. */
  subject?: AskSubject;
  onSubjectSent?(): void;
  /** Said in an empty chat. */
  empty?: ReactNode;
  /** The chat this one was branched from, said above its first message. */
  cameFrom?: { title: string; onOpen?(): void };
  /** Above the field, such as the subject of a side question or the preview's proposal. */
  above?: ReactNode;
  /** What only the person can settle (`Ask`), on the field. What an agent of this chat waits for comes before it. */
  asks?: ReactNode;
  before?: ReactNode;
  /** Stands in the field's place for someone who does not write here. */
  foot?: ReactNode;
  /** Something of the page that goes with the next message, such as an element pointed at in the preview. */
  quoted?: { wrap(text: string): string; onSent(): void };
  /** Changes when something elsewhere wants the field. */
  focusToken?: number;
  answerStep?(answer: string): ReactNode;
  /** What a turn came to, at the end of its last row. */
  turnMark?: ChatViewContext['turnMark'];
  /** What the page knows that holds the next message up. */
  blocker?: ChatBlocker;
  /** What the place of the chat changes at its field. */
  field?: Partial<Pick<ChatFieldProps, 'label' | 'placeholder' | 'away' | 'held' | 'working' | 'choosesWhen' | 'onAdd' | 'top' | 'fileModel'>>;
  handle?: { current: ChatViewHandle | null };
  /** Opens the chat beside this one, for the command that asks for it. */
  onSideChat?(): void;
  bot?: BotWays;
  /** After the last words. */
  after?: ReactNode;
  /** Over the first ones, such as the life of the task. */
  over?: ReactNode;
  /** Whether the chat is on the screen, so what arrives counts as seen. */
  seen?: boolean;
  autoFocus?: boolean;
}

const BOT_LIMITS = { agent: noVoiceReason };

/** One chat: what was said and done, what waits and what is asked, and the field. The same everywhere a chat stands. */
export function ChatView(props: ChatViewProps) {
  const { detail, chatId } = props;
  const chat = detail.chats.find((candidate) => candidate.id === chatId) ??
    (props.begins ? { id: chatId, taskId: detail.task.id, kind: props.begins, createdAt: EPOCH, updatedAt: EPOCH } : undefined);
  if (!chat) return null;
  // Made anew for each chat: its scroll, its field and its way back are its own.
  return <OpenChat key={chatId} {...props} chat={chat} />;
}

const EPOCH = new Date(0).toISOString();

function OpenChat({ chat, ...props }: ChatViewProps & { chat: ChatThread['chat'] }) {
  const { detail, chatId } = props;
  const { task } = detail;
  const live = useLiveOutput();
  const main = chat.kind === 'MAIN';
  // Someone who only reads the main chat still writes in side chats of their own.
  const writing = chat.kind !== 'SIDE' && props.host.mainIsRead ? undefined : props.host.writing;
  const side = chat.kind === 'MAIN' ? undefined : chat.kind;
  const work = props.bot ? 'BOT' : chat.kind === 'PREVIEW' ? 'PREVIEW_AGENT' : side || task.kind === 'TALK' ? 'READING_CHAT' : undefined;
  // The host as this chat uses it: what the person may do in it, its agents, and its kind, with which its first word begins it.
  const host = useMemo<ChatHost>(() => {
    const { writing: _every, agents, ...rest } = props.host;
    // A side chat of a host that takes no files there has none: long words that are pasted stay words.
    const { files, ...words } = writing ?? {} as Partial<NonNullable<ChatHost['writing']>>;
    const own = writing && side === 'SIDE' && files && !files.inSideChats ? words as NonNullable<ChatHost['writing']> : writing;
    return {
      ...rest, ...(own ? { writing: own } : {}), ...(agents ? { agents: work === 'BOT' ? botAgents(agents) : work ? agentsThat(agents, work) : agents } : {}),
      ...(side ? {
        place: (id) => props.host.place(id, side), update: (change) => props.host.update({ ...change, side })
      } : {})
    };
  }, [props.host, writing, side, work]);
  const lastRun = useMemo(() => detail.runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT')
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined), [detail.runs, chatId]);
  const everyAgent = props.host.agents;
  const settings = useMemo(() => {
    const own = chosenSettings({
      ...(chat.settings ? { choice: chat.settings } : {}), ...(lastRun ? { last: carriedSettings(lastRun) } : {}),
      task: task.agentSettings, main: chat.kind === 'MAIN', runtimeId: lastRun?.runtimeId ?? task.runtimeId
    });
    return everyAgent && work ? ableSettings(everyAgent, agentsThat(everyAgent, work), own) : own;
  }, [chat.settings, chat.kind, lastRun, task.agentSettings, task.runtimeId, everyAgent, work]);
  const workingRuntime = lastRun?.runtimeId ?? settings.runtimeId;
  const takesNextStep = useMemo(() => {
    const runtime = host.agents?.runtimes.find((candidate) => candidate.preflight.runtime.id === workingRuntime);
    if (chat.kind === 'PREVIEW' || !runtime || !projectAgentExecutionSupport(runtime.preflight.capabilities, 'ACTIVE_TURN_STEERING').supported) return false;
    // Words for another agent, model, effort or access wait for the turn's end.
    return !lastRun || !isTurnUnderWay(lastRun.status) || !choiceMoved(chat.settings, lastRun, detail.chatMessages.find((message) => message.runId === lastRun.id && !message.joined)?.settings);
  }, [chat.kind, chat.settings, host.agents, workingRuntime, lastRun, detail.chatMessages]);

  const [hostCauses, setHostCauses] = useState<Record<string, ChatWaitCause>>();
  const known = useRef<KnownTurns>(new Map());
  const chatNames = useChatNames(host, detail.agentItems);
  const { said, shows } = props.bot ?? {};
  // One that says the same is the same, however often the page is drawn.
  const blockerKey = JSON.stringify(props.blocker);
  const thread = useMemo(() => chatThread(detail, chat, {
    live, takesNextStep, known: known.current, ...(blockerKey ? { blocker: JSON.parse(blockerKey) as ChatBlocker } : {}), ...(hostCauses ? { hostCauses } : {}), ...(props.summaryRunIds ? { summaryRunIds: props.summaryRunIds } : {}), ...(chatNames ? { chatNames } : {}), ...(said && shows ? { bot: { said, shows } } : {})
  }), [detail, chat, live, takesNextStep, hostCauses, props.summaryRunIds, blockerKey, chatNames, said, shows]);
  const begins = thread.blocks.length === 0 && thread.waiting.length === 0 && !props.cameFrom;
  // A bot's field stands in the middle until something is said.
  const empty = Boolean(props.bot) && begins && !props.bot!.began;
  const setup = chat.kind === 'MAIN' ? detail.worktrees.find((worktree) => worktree.id === task.currentWorktreeId)?.setup : undefined;
  const asksForSetup = setupNeedsPerson(setup, task) && thread.waiting.length > 0;
  const starts = thread.blocks.some((block) => block.kind === 'message' && block.starting) || thread.waiting.some(({ cause }) => cause.kind === 'CAPACITY');
  useEffect(() => {
    // Only the host sees that the agents of other tasks hold every place.
    if (!starts || !host.waits) return undefined;
    let current = true;
    const ask = () => void host.waits!({ chatId }).then((causes) => { if (current) setHostCauses(causes); }, () => undefined);
    const soon = window.setTimeout(ask, 250);
    const again = window.setInterval(ask, 3_000);
    return () => {
      current = false;
      window.clearTimeout(soon);
      window.clearInterval(again);
    };
  }, [starts, host, chatId, detail.chatMessages]);

  const visible = useSyncExternalStore(onVisibility, () => !document.hidden, () => true);
  const arrived = useArrival(visible);
  const readAt = useReadBefore(chat.readAt, thread.turn?.run.endedAt);
  const newFrom = readAt && !thread.working ? firstNew(thread, readAt, new Date(arrived).toISOString()) : undefined;
  const freshKey = useNewLine(newFrom, arrived, Boolean(thread.working));
  const { scroller, content, atEnd, toEnd, move, hold } = useThreadScroll({
    ...(props.earlier && !props.earlier.loading && !props.earlier.failed ? { onNearTop: props.earlier.onLoad } : {}),
    arrived, newFrom, empty, asked: begins && !props.bot, place: props.bot?.place
  });
  const [finding, setFinding] = useState<{ words: string }>();
  const field = useRef<ChatFieldHandle>(null);
  const { handle } = props;
  useEffect(() => {
    if (!handle) return undefined;
    handle.current = {
      focus: () => field.current?.focus(),
      write: (text, options) => field.current?.write(text, options),
      toEnd, find: (words = '') => setFinding({ words })
    };
    return () => { handle.current = null; };
  }, [handle, toEnd]);
  useEffect(() => { if (props.autoFocus || props.focusToken) field.current?.focus(); }, [props.autoFocus, props.focusToken]);

  // What arrived while the chat is on the screen was seen.
  const ended = thread.turn?.run.endedAt;
  const { seen } = props;
  // Told once for each end, so a chat that the person marks as unread stays so while it is open.
  const told = useRef<string>(undefined);
  useEffect(() => {
    if (!seen || !visible || !ended || told.current === ended) return;
    told.current = ended;
    if (chat.readAt && chat.readAt >= ended) return;
    void host.update({ chatId, read: true }).catch(() => undefined);
  }, [seen, visible, ended, chat.readAt, chatId, host]);

  // The hub keeps a driver's message for a runner that is away; everything else waits for it.
  const away = host.keeps && chat.kind === 'MAIN' ? undefined : host.away;
  const time = useCallback((at: string) => comingTime(at), []);
  const nameOf = useCallback((runtimeId: string) => agentName(everyAgent, runtimeId), [everyAgent]);
  const agent = nameOf(thread.working ? workingRuntime : settings.runtimeId);

  /**
   * One old message at a time is in the field: a waiting one to be changed, one that was not sent, or the
   * place to go back to. Its words are a record of their own: the chat's unsent ones stay as they were,
   * and both stay when the person looks at another chat.
   */
  const place = host.place(chatId);
  const { revising, sending } = useLeaving(place);
  const old = revising && detail.chatMessages.find((message) => message.id === revising.messageId);
  const back = old && revising.kind === 'back' ? old : undefined;
  const editing = old && revising.kind === 'edit' ? old : undefined;
  const oldPlace = old ? place.of(revising!.kind, old.id).follow({ text: old.text }) : undefined;
  const fieldPlace = oldPlace ?? place;
  const leave = useCallback(() => place.revise(undefined), [place]);
  /** The person takes the change back. */
  const cancel = () => {
    oldPlace?.clear();
    if (oldPlace) place.desk.drop(oldPlace.key);
    leave();
  };
  const [going, setGoing] = useState<{ messageId: string; preview: GoingBack }>();
  const edit = useCallback((message: ChatMessage) => place.revise({ kind: 'edit', messageId: message.id, restore: false }), [place]);
  const writeAgain = useCallback((message: ChatMessage) => { place.append(message.text); }, [place]);
  const editFrom = useCallback((message: ChatMessage) => place.revise({ kind: 'back', messageId: message.id, restore: false }), [place]);
  const versions = useLatest(writing?.versions);
  const backId = back?.id;
  useEffect(() => {
    if (!backId || !versions.current) return undefined;
    let current = true;
    void versions.current.preview(backId).then((preview) => { if (current) setGoing({ messageId: backId, preview }); }, () => { if (current) leave(); });
    return () => { current = false; };
  }, [backId, versions, leave]);
  // It and those behind it wait while the person changes it, however often the page is read meanwhile. One
  // that went out already cannot be held: sending the change says so.
  const editingId = editing?.state === 'WAITING' ? editing.id : undefined;
  const holdMessage = useLatest(writing?.hold);
  const editingText = useLatest(editing?.text);
  useEffect(() => {
    if (!editingId) return undefined;
    const changed = place.of('edit', editingId);
    const was = editingText.current;
    const hold = (editing: boolean) => void holdMessage.current?.({ id: editingId, editing }).catch(() => undefined);
    hold(true);
    const again = window.setInterval(() => hold(true), HOLD_AGAIN_MS);
    return () => {
      window.clearInterval(again);
      // Changed words that are on their way or still stand here keep it back: the old ones must not go in their place.
      const { text, sending: leaving } = changed.read();
      if (!leaving.length && (!text || text === was)) hold(false);
    };
  }, [editingId, place, holdMessage, editingText]);
  const fieldKey = fieldPlace.key;
  const fieldHost = useMemo<ChatHost>(() => {
    if (!revising || !host.writing) return host;
    const { files, ...words } = host.writing;
    return { ...host, writing: files && (revising.kind === 'edit' || host.writing.versions?.takesFiles) ? { ...words, files } : words };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, revising?.kind]);
  const shownKey = useRef(fieldKey);
  useEffect(() => {
    if (shownKey.current === fieldKey) return;
    shownKey.current = fieldKey;
    field.current?.focus({ atEnd: true });
  }, [fieldKey]);
  // A message that came back into the field, though the host has it: its answer was lost.
  useEffect(() => {
    const known = (id: string) => detail.chatMessages.some((message) => message.id === id);
    place.arrived(({ id, text, about }) => known(id) || detail.interactionRequests.some((request) => about === `answer:${request.id}` && JSON.stringify(request.decision ?? '').includes(JSON.stringify(text))));
    if (oldPlace && old && oldPlace.arrived(({ id, text }) => known(id) || (revising!.kind === 'edit' && old.text === text))) cancel();
  });

  // One that the page shows already is no longer on its way.
  const onWay = sending.filter(({ id }) => !detail.chatMessages.some((message) => message.id === id));
  const leavesNow = onWay.length > 0;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!leavesNow) return undefined;
    const timer = window.setTimeout(() => setSlow(true), SHOW_SENDING_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [leavesNow]);

  // What waits or starts is the next step then: one more message for it is one too many.
  const quiet = !thread.working && thread.waiting.length === 0;
  const act = useChatStep();
  const continuing = useRef(false);
  const lastRunId = lastRun?.id;
  const continueWork = useCallback(() => {
    if (!writing || continuing.current) return;
    continuing.current = true;
    act(place.desk.once(`${place.key}:continue`, String(lastRunId), () => 'Continue', (id, text) => writing.send({ chatId, id, text }))
      .finally(() => { continuing.current = false; }), 'The message was not sent.');
  }, [act, writing, chatId, place, lastRunId]);
  const goOnAtLimitEnd = useCallback((goesOn: boolean) => act(host.update({ chatId, goesOn })), [act, host, chatId]);
  const limitSaid = chat.pause?.cause === 'LIMIT' || Boolean(chat.goesOn) || (quiet && lastRun !== undefined && turnFailure(lastRun)?.cause === 'LIMIT');
  const plan = chat.goesOn && !chat.goesOn.began ? chat.goesOn : undefined;
  const heldAtLimit = thread.waiting.some(({ cause }) => cause.kind === 'PAUSED' && cause.pause?.cause === 'LIMIT');
  const picksAgent = Boolean(host.agents || host.agentsReading) && (chat.kind !== 'SIDE' || !host.operated);
  const chooseAgent = useCallback(() => field.current?.openModels(), []);
  const sendWith = (choice: ModelChoice) => act(host.update({ chatId, settings: withModel(host.agents!, settings, choice) }).then(() => writing?.resume(chatId)));
  const branch = main && writing ? branchFrom(task, host) : undefined;
  const onReply = useCallback((text: string) => {
    window.getSelection()?.removeAllRanges();
    field.current?.write(quotedAnswer(text), { append: true });
  }, []);
  const context = useMemo<ChatViewContext>(() => ({
    host, chatId, side: !main, agentName: nameOf, attachments: detail.attachments, time, hold,
    ...(main && writing ? { onEditFrom: editFrom } : {}), ...(branch ? { onBranch: branch } : {}), ...(writing ? { onEdit: edit, onWriteAgain: writeAgain, onReply, ...(quiet ? { onContinue: continueWork, ...(host.goesOnByItself ? { onGoOnLater: goOnAtLimitEnd } : {}) } : {}), ...(plan ? { plan } : {}), ...(heldAtLimit ? { heldAtLimit } : {}), ...(picksAgent ? { onChooseAgent: chooseAgent } : {}) } : {}),
    ...(props.answerStep ? { answerStep: props.answerStep } : {}), ...(props.turnMark ? { turnMark: props.turnMark } : {})
  }), [host, chatId, nameOf, detail.attachments, time, hold, main, branch, writing, editFrom, edit, writeAgain, onReply, quiet, continueWork, goOnAtLimitEnd, plan, heldAtLimit, picksAgent, chooseAgent, props.answerStep, props.turnMark]);

  const asked = questionInField(thread.requests);
  const latest = useLatest(props);
  /** What else goes with the words now: a thing pointed at, what they are about, or the question they answer. */
  const about = old ? (back ? String(revising!.restore) : '')
    : asked ? `answer:${asked.request.id}` : props.quoted || props.subject ? JSON.stringify([props.quoted?.wrap(''), props.subject]) : '';
  const deliver = (message: FieldMessage): Promise<void> => {
    const { quoted, subject } = props;
    if (asked && !message.attachmentDraftId && message.delivery === 'NEXT_STEP' && !message.stopFirst) return writing!.answer(asked.request, asked.decision(message.text));
    const references = chatReferences(message.references);
    const designReferenceIds = message.references.flatMap((reference) => (reference.kind === 'DESIGN' ? [reference.id] : []));
    return writing!.send({
      chatId, id: message.id, text: quoted ? quoted.wrap(message.text) : message.text, delivery: message.delivery,
      ...(props.begins && !detail.chatMessages.some((known) => known.chatId === chatId) ? { side: props.begins, settings } : {}),
      ...(message.stopFirst ? { stopFirst: true } : {}), ...(references.length ? { references } : {}),
      ...(designReferenceIds.length ? { designReferenceIds } : {}),
      ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}), ...(subject ? { subject } : {})
    }).then(() => {
      // Only what went with this message: the person can have pointed at something else since.
      const now = latest.current;
      if (subject && now.subject && JSON.stringify(now.subject) === JSON.stringify(subject)) now.onSubjectSent?.();
      if (quoted && now.quoted?.wrap('') === quoted.wrap('')) now.quoted.onSent();
    });
  };
  /** The changed words of an old message. They stand in its field again where the host did not take them. */
  const deliverOld = async (message: OutgoingMessage, { kind, restore }: Revising, was: ChatMessage): Promise<void> => {
    const files = message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {};
    try {
      if (kind === 'back') await writing!.versions!.goBack({ messageId: was.id, id: message.id, text: message.text, restoreFiles: restore, ...files });
      else {
        await writing!.edit({ id: was.id, text: message.text, expected: was.text, ...files });
        if (was.state !== 'WAITING') await writing!.resend(was.id);
      }
      // Changed again, it starts from the words that it has now.
      place.desk.drop(place.of(kind, was.id).key);
    } catch (caught) {
      if (!place.read().revising) place.revise({ kind, messageId: was.id, restore });
      throw caught;
    }
  };
  const send = (message: FieldMessage) => (old ? deliverOld(message, revising!, old) : deliver(message));
  const stop = () => act(writing?.stop(chatId), 'The agent could not be stopped.');
  const ownCommand = (name: string) => {
    if (name === 'clear') act(host.update({ chatId, fresh: true }));
    else if (name === 'side') props.onSideChat?.();
    else if (name === 'back') {
      const last = [...thread.blocks].reverse().find((block) => block.kind === 'turn' && block.turn.message && !block.turn.message.sender);
      if (last?.kind === 'turn') editFrom(last.turn.message!);
    }
  };
  const stopping = thread.turn?.run.status === 'INTERRUPTING';
  /** The agent does not stop; `others`: the chats that end with it, because one program runs them. */
  const [stuck, setStuck] = useState<{ others: number }>();
  const endsWith = useLatest(host.endsWith);
  useEffect(() => {
    if (!stopping) {
      setStuck(undefined);
      return undefined;
    }
    let current = true;
    const timer = window.setTimeout(() => {
      void (endsWith.current?.({ chatId }) ?? Promise.resolve(0)).catch(() => 0).then((others) => { if (current) setStuck({ others }); });
    }, 8_000);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [stopping, chatId, endsWith]);

  const find = useCallback(() => setFinding({ words: '' }), []);
  // The page's main chat takes the key where nothing holds the focus; a side chat only its own.
  useEffect(() => {
    if (!main) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isFindKey(event) || event.defaultPrevented || document.activeElement !== document.body) return;
      event.preventDefault();
      find();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [find, main]);
  const stopFinding = () => {
    setFinding(undefined);
    field.current?.focus();
  };

  const escapeAt = useRef(0);
  const onKeyDown = (event: React.KeyboardEvent) => {
    // A dialog that something in the chat opened stands over the app, and has its keys for itself.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const to = threadMove(event, scroller.current);
    if (to !== undefined) {
      event.preventDefault();
      move(to);
      return;
    }
    if (isFindKey(event.nativeEvent)) {
      event.preventDefault();
      find();
      return;
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (oldPlace) {
      // Taken here, so a side chat does not close under the words. Words that were changed go with Cancel alone.
      event.preventDefault();
      return oldPlace.read().text === old!.text && !oldPlace.read().files.read().items.length ? cancel() : undefined;
    }
    if (!thread.working) return undefined;
    if (Date.now() - escapeAt.current < ESCAPE_TWICE_MS) stop();
    escapeAt.current = Date.now();
    event.stopPropagation();
    return undefined;
  };

  const from = back ? thread.blocks.findIndex((block) => (block.kind === 'turn' ? block.turn.message?.id : block.key) === back.id) : -1;
  const lastTurnKey = [...thread.blocks].reverse().find((block) => block.kind === 'turn')?.key;
  const fills = useMemo(() => contextShare(detail, chatId), [detail, chatId]);
  const lastWords = useMemo(() => detail.chatMessages.filter((message) => message.chatId === chatId && !message.sender && !message.setAside)
    .reduce<ChatMessage | undefined>((last, message) => (!last || message.order > last.order ? message : last), undefined)?.text, [detail.chatMessages, chatId]);
  return (
    <ChatContext.Provider value={context}>
      <MarkdownFiles.Provider value={host.openFile}>
        <Thread label={props.label} scroller={scroller} column={content} low={Boolean(props.bot)} starts={empty} atEnd={atEnd} onToEnd={toEnd} onKeyDown={onKeyDown}
          over={<>
            {finding ? <ChatFind key={finding.words} first={finding.words} thread={content} scroller={scroller} {...(props.earlier ? { earlier: props.earlier } : {})} onClose={stopFinding} /> : null}
            {writing ? <ReplyStep scroller={scroller} onReply={onReply} /> : null}
          </>}
          foot={<>
            {stuck && writing ? (
              <Note step={<Link onPress={() => act(writing.stop(chatId, { force: true }), 'The agent could not be ended.')}>{stuck.others ? `End it and ${pluralize(stuck.others, 'other chat')}` : 'End it'}</Link>}>{agent} does not stop.</Note>
            ) : null}
            {main && chat.conflicts ? <ConflictNotices conflicts={chat.conflicts} onOpen={host.openChat} /> : null}
            {props.above}
            {/* One thing at a time: what an agent of this chat waits for comes before what stands there already. */}
            <ComposerStack asks={thread.requests.length ? (
              <RequestCard requests={thread.requests} sessions={detail.agentSessions} {...(host.away ? { unavailable: host.away } : {})}
                {...(writing ? {} : { readOnly: host.answersWith ?? 'Someone else answers this' })}
                onRespond={async (request, decision, reason) => {
                  await writing?.answer(request, decision);
                  // The reason stands in the chat, and is the next thing the agent reads after the refusal.
                  // One that was not sent comes into the field: the No itself was taken.
                  if (reason) void place.tell(reason, ({ id, text }) => writing!.send({ chatId, id, text }));
                  field.current?.focus();
                }} />
            ) : props.asks} waiting={<>
              {back && going?.messageId === back.id ? <GoingBackStrip going={going.preview} restore={revising!.restore} onRestore={(restore) => place.revise({ ...revising!, restore })} />
                : <ChatTray waiting={thread.waiting.filter(({ message }) => message.id !== editing?.id && !sending.some(({ of }) => of === message.id))} chatId={chatId} host={host} agent={agent} who={props.bot?.name} agentName={nameOf} time={time} afterSetup={asksForSetup} onEdit={edit} chosen={settings.runtimeId} {...(host.goesOnByItself ? { onGoOnLater: goOnAtLimitEnd } : {})} {...(plan ? { plan } : {})} {...(picksAgent ? { onSendWith: sendWith } : {})} />}
              {slow && onWay.length && !props.bot ? <KeptMessages kept={onWay} words="Sending" /> : null}
              {main && host.kept?.length ? <KeptMessages kept={host.kept} words={host.keeps ?? 'Not sent'} onDismiss={host.onDismissKept} /> : null}
            </>}>
              {writing ? (
                <ChatField key={fieldKey} ref={field} host={fieldHost} place={fieldPlace} away={away} chatId={chatId} label={main ? 'Message' : 'Message in the side chat'}
                  settings={settings} {...(fills !== undefined && !props.bot ? { fills } : {})} onSettings={(next: AgentExecutionSettings) => act(host.update({ chatId, settings: next }))}
                  working={thread.working && thread.requests.length === 0} choosesWhen={thread.working && !old && thread.requests.length === 0} agent={agent} who={props.bot?.name}
                  withAccess={main && task.kind !== 'TALK' && !host.operated} withEffort={main} picksAgent={picksAgent} {...(chat.kind === 'SIDE' ? { offersFiles: false } : {})}
                  {...(limitSaid ? { saysLimit: true } : {})} {...(props.bot ? { limits: BOT_LIMITS } : {})}
                  {...(props.before ? { before: props.before } : {})}
                  {...(old ? { after: <Button onPress={cancel}>Cancel</Button> } : {})}
                  {...(lastWords ? { lastWords } : {})}
                  {...props.field}
                  placeholder={asked && !old ? 'Or write your own answer' : props.field?.placeholder ?? (main ? 'Write a message' : chat.kind === 'PREVIEW' ? 'Ask about the preview' : 'Ask about this chat')}
                  about={about} onSend={send} onLeft={() => (old ? leave() : toEnd())} onStop={stop}
                  onOwnCommand={ownCommand} />
              ) : props.foot ?? null}
            </ComposerStack>
          </>}
          under={chat.fresh ? <Note step={writing ? <Link onPress={() => act(host.update({ chatId, fresh: false }))}>Keep them</Link> : null}>The next message starts without the earlier words.</Note> : null}>
          {/* It keeps its line while there are earlier messages, so nothing moves as they are read. */}
          {props.earlier ? <Note>{props.earlier.loading ? 'Reading earlier messages' : '\u00a0'}</Note> : null}
          {props.cameFrom && !props.earlier ? <Note step={props.cameFrom.onOpen ? <Link onPress={props.cameFrom.onOpen}>Open</Link> : null}>This chat goes on from an answer in {props.cameFrom.title}</Note> : null}
          {begins ? props.empty : null}
          {props.over}
          {thread.blocks.map((block, index) => (
            <Block key={block.key} block={block} aside={from >= 0 && index >= from} last={block.key === lastTurnKey} ways={props.bot} fresh={Boolean(props.bot) && block.key === freshKey && byItself(block)} />
          ))}
          {empty ? null : props.after}
          {setup?.status === 'RUNNING' ? <RunningSetup setup={setup} />
            : asksForSetup && !begins ? <ThreadBlock><SetupQuestion setup={setup!} {...(writing && host.runSetup ? { onRun: host.runSetup } : {})} /></ThreadBlock> : null}
        </Thread>
      </MarkdownFiles.Provider>
    </ChatContext.Provider>
  );
}

/** One thing in the chat. While words stream in, only the turn that is written is drawn again, however many stand before it. */
const Block = memo(function Block({ block, aside, last, ways, fresh }: { block: ChatBlock; aside: boolean; last: boolean; ways: BotWays | undefined; fresh: boolean }) {
  const Turn = ways?.Turn ?? ChatTurnView;
  const Kept = ways?.Kept;
  return (
    <ThreadBlock aside={aside}>
      {fresh ? <Note>New</Note> : null}
      {block.kind === 'turn' ? <Turn turn={block.turn} last={last} />
        : block.kind === 'kept' ? <>{block.message ? <PersonMessage message={block.message} /> : null}{Kept ? <Kept said={block.said} /> : null}</>
        : block.kind === 'message' ? <PersonMessage message={block.message} starting={block.starting} />
          : <AsideNote count={block.count} version={block.version} />}
    </ThreadBlock>
  );
});

/** The names of the other chats that the steps on the page are about, asked for once for each set of them. */
function useChatNames(host: ChatHost, items: readonly AgentItemRecord[]): ReadonlyMap<string, string> | undefined {
  const named = useMemo(() => chatsNamedByTools(items).sort().join(' '), [items]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    if (!named || !host.chatNames) return undefined;
    let current = true;
    // Without its name a step says "another chat".
    void host.chatNames(named.split(' ')).then((next) => { if (current) setNames(next); }, () => undefined);
    return () => { current = false; };
  }, [named, host]);
  return names;
}

/** The first thing that was said between the time when the person looked last and the time when they came. */
function firstNew(thread: ChatThread, readAt: string, arrived: string): string | undefined {
  return thread.blocks.find((block) => {
    const at = block.kind === 'turn' ? block.turn.run.endedAt : block.kind === 'kept' ? block.said.at : undefined;
    return at !== undefined && at > readAt && at < arrived;
  })?.key;
}

/** Words that nobody asked for: they alone need a word that they are new. */
const byItself = (block: ChatBlock) => (block.kind === 'turn' ? Boolean(block.turn.message?.wake) : block.kind === 'kept' && !block.message);

/** Where the new part began as the person came. It stays while they read, though the chat counts as read by then, and goes with the next turn. */
function useNewLine(newFrom: string | undefined, arrived: number, working: boolean): string | undefined {
  const kept = useRef<{ arrived: number; key?: string | undefined; over?: boolean }>({ arrived });
  if (kept.current.arrived !== arrived) kept.current = { arrived };
  if (working) kept.current = { arrived, over: true };
  else if (!kept.current.over) kept.current.key ??= newFrom;
  return kept.current.key;
}

/** Up to when the person had read the chat before its last turn ended. That it is read now does not change what is new to them. */
function useReadBefore(readAt: string | undefined, ended: string | undefined): string | undefined {
  const known = useRef({ readAt, ended });
  if (known.current.ended !== ended) known.current = { readAt, ended };
  return known.current.readAt;
}

/** When the person came: as the chat opened, and each time as they come back to its window. */
function useArrival(visible: boolean): number {
  const [arrival, setArrival] = useState(() => ({ visible, at: Date.now() }));
  if (arrival.visible !== visible) setArrival({ visible, at: visible ? Date.now() : arrival.at });
  return arrival.at;
}
