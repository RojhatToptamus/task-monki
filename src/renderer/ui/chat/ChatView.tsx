import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';
import { carriedSettings, type AskSubject, type ChatMessage, type ChatWaitCause } from '../../../shared/chat';
import type { AgentExecutionSettings, RunRecord } from '../../../shared/contracts';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { agentName, chosenSettings } from '../../model/chat/chatAgents';
import { chatThread, contextShare, type ChatRecords, type ChatThread } from '../../model/chat/chatThread';
import { MarkdownFiles } from '../MessageMarkdown';
import { Tooltip } from '../Tooltip';
import { useLiveOutput } from '../liveOutputContext';
import type { ChatHost, GoingBack } from './chatHost';
import { ChatFind } from './ChatFind';
import { ChatField, type ChatFieldHandle, type FieldMessage } from './ChatField';
import { ChatContext, type ChatViewContext } from './chatContext';
import { AsideNote, ChatTurnView, PersonMessage } from './ChatTurnView';
import { ChatTray, ConflictNotices, GoingBackStrip, KeptMessages } from './ChatTray';
import { questionInField, RequestCard } from './RequestCard';
import { useChatStep } from './useChatStep';
import { useThreadScroll } from './useThreadScroll';

function isFindKey(event: globalThis.KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

/** Two presses of Escape within this time stop the agent. */
const ESCAPE_TWICE_MS = 600;

export interface ChatViewHandle {
  focus(): void;
  write(text: string, options?: { append?: boolean }): void;
}

export interface ChatViewProps {
  detail: ChatRecords;
  chatId: string;
  /** Began here and not on the host yet: the first message makes the chat. */
  begins?: 'SIDE' | 'PREVIEW';
  host: ChatHost;
  label: string;
  /** Older turns that the page has not read. */
  earlier?: { loading: boolean; onLoad(): void };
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
  before?: ReactNode;
  /** Stands in the field's place for someone who does not write here. */
  foot?: ReactNode;
  /** Something of the page that goes with the next message, such as an element pointed at in the preview. */
  quoted?: { wrap(text: string): string; onSent(): void };
  /** Changes when something elsewhere wants the field. */
  focusToken?: number;
  answerStep?(answer: string): ReactNode;
  handle?: { current: ChatViewHandle | null };
  /** Whether the chat is on the screen, so what arrives counts as seen. */
  seen?: boolean;
  autoFocus?: boolean;
}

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
  const { detail, chatId, host } = props;
  const { task } = detail;
  const live = useLiveOutput();
  const main = chat.kind === 'MAIN';
  const lastRun = useMemo(() => detail.runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT')
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined), [detail.runs, chatId]);
  const settings = useMemo(() => chosenSettings({
    ...(chat.settings ? { choice: chat.settings } : {}), ...(lastRun ? { last: carriedSettings(lastRun) } : {}),
    task: task.agentSettings, runtimeId: lastRun?.runtimeId ?? task.runtimeId
  }), [chat.settings, lastRun, task.agentSettings, task.runtimeId]);
  const workingRuntime = lastRun?.runtimeId ?? settings.runtimeId;
  const takesNextStep = useMemo(() => {
    const runtime = host.agents?.runtimes.find((candidate) => candidate.preflight.runtime.id === workingRuntime);
    return chat.kind !== 'PREVIEW' && Boolean(runtime) && projectAgentExecutionSupport(runtime!.preflight.capabilities, 'ACTIVE_TURN_STEERING').supported;
  }, [chat.kind, host.agents, workingRuntime]);

  const [hostCauses, setHostCauses] = useState<Record<string, ChatWaitCause>>();
  const thread = useMemo(() => chatThread(detail, chat, {
    live, takesNextStep, ...(hostCauses ? { hostCauses } : {}), ...(props.summaryRunIds ? { summaryRunIds: props.summaryRunIds } : {})
  }), [detail, chat, live, takesNextStep, hostCauses, props.summaryRunIds]);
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

  const { scroller, content, atEnd, toEnd, hold } = useThreadScroll({
    ...(props.earlier && !props.earlier.loading ? { onNearTop: props.earlier.onLoad } : {}),
    ...(chat.readAt && !thread.working ? { startAt: firstUnread(thread, chat.readAt) } : {})
  });
  const field = useRef<ChatFieldHandle>(null);
  const { handle } = props;
  useEffect(() => {
    if (!handle) return undefined;
    handle.current = {
      focus: () => field.current?.focus(),
      write: (text, options) => field.current?.write(text, options)
    };
    return () => { handle.current = null; };
  }, [handle]);
  useEffect(() => { if (props.autoFocus || props.focusToken) field.current?.focus(); }, [props.autoFocus, props.focusToken]);

  // What arrived while the chat is on the screen was seen.
  const ended = thread.turn?.run.endedAt;
  const { seen } = props;
  useEffect(() => {
    if (!seen || !ended || (chat.readAt && chat.readAt >= ended) || document.hidden) return;
    void host.update({ chatId, read: true }).catch(() => undefined);
  }, [seen, ended, chat.readAt, chatId, host]);

  // The hub keeps a driver's message for a runner that is away; everything else waits for it.
  const away = host.keeps && chat.kind === 'MAIN' ? undefined : host.away;
  const time = useCallback((at: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...(Date.parse(at) - Date.now() > 20 * 3_600_000 ? { weekday: 'short' as const } : {}) }).format(new Date(at)), []);
  const nameOf = useCallback((runtimeId: string) => agentName(host.agents, runtimeId), [host.agents]);
  const agent = nameOf(thread.working ? workingRuntime : settings.runtimeId);
  // Someone who only reads the main chat still writes in side chats of their own.
  const writing = chat.kind !== 'SIDE' && host.mainIsRead ? undefined : host.writing;

  // Going back: the strip above the field, and everything from that message on stands back meanwhile.
  // The words that stood in the field come back after.
  const [back, setBack] = useState<{ message: ChatMessage; going?: GoingBack; restore: boolean; kept: string }>();
  const latestBack = useRef(back);
  latestBack.current = back;
  const leaveBack = useCallback(() => {
    if (!latestBack.current) return;
    setBack(undefined);
    host.onDraft(chatId, latestBack.current.kept);
  }, [host, chatId]);
  const editFrom = useCallback((message: ChatMessage) => {
    if (!writing?.versions) return;
    setBack({ message, restore: false, kept: latestBack.current?.kept ?? host.draft(chatId).text });
    field.current?.write(message.text);
    void writing.versions.preview(message.id).then((going) => setBack((current) => (current?.message.id === message.id ? { ...current, going } : current)),
      () => { if (latestBack.current?.message.id === message.id) leaveBack(); });
  }, [chatId, host, writing, leaveBack]);

  // A waiting message goes back into the field to be changed; it and those behind it wait meanwhile.
  const [changing, setChanging] = useState<{ message: ChatMessage; kept: string }>();
  const editing = changing?.message;
  const edit = (message: ChatMessage) => {
    setChanging({ message, kept: changing?.kept ?? host.draft(chatId).text });
    field.current?.write(message.text);
  };
  const leaveEdit = () => {
    if (!changing) return;
    setChanging(undefined);
    host.onDraft(chatId, changing.kept);
  };
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId || !writing) return undefined;
    // One that went out meanwhile cannot be held: sending the change says so.
    const hold = (editing: boolean) => void writing.hold({ id: editingId, editing }).catch(() => undefined);
    hold(true);
    return () => hold(false);
  }, [editingId, writing]);

  // What waits, held, is the next step then: one button for it is enough.
  const held = thread.waiting.some(({ message }) => message.held);
  const act = useChatStep();
  const continueWork = useCallback(() => act(writing?.send({ chatId, id: crypto.randomUUID(), text: 'Continue' }), 'The message was not sent.'), [act, writing, chatId]);
  const chooseAgent = useCallback(() => field.current?.openModels(), []);
  const context = useMemo<ChatViewContext>(() => ({
    host, chatId, side: !main, agentName: nameOf, attachments: detail.attachments, time, hold,
    ...(main && writing ? { onEditFrom: editFrom } : {}), ...(main && task.kind === 'NORMAL' && writing?.versions?.branch ? { onBranch: writing.versions.branch } : {}), ...(writing ? { ...(held ? {} : { onContinue: continueWork }), onChooseAgent: chooseAgent } : {}),
    ...(props.answerStep ? { answerStep: props.answerStep } : {})
  }), [host, chatId, nameOf, detail.attachments, time, hold, main, task.kind, writing, editFrom, held, continueWork, chooseAgent, props.answerStep]);

  const send = async (written: FieldMessage) => {
    if (!writing) return;
    const message = props.quoted && !editing ? { ...written, text: props.quoted.wrap(written.text) } : written;
    if (changing && editing) {
      await writing.edit({ id: editing.id, text: message.text, expected: editing.text, ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}) });
      leaveEdit();
      return;
    }
    if (back && writing.versions) {
      await writing.versions.goBack({ messageId: back.message.id, id: crypto.randomUUID(), text: message.text, restoreFiles: back.restore });
      leaveBack();
      toEnd();
      return;
    }
    toEnd();
    const asked = !message.attachmentDraftId && message.delivery === 'NEXT_STEP' && !message.stopFirst ? questionInField(thread.requests) : undefined;
    if (asked) {
      await writing.answer(asked.request, asked.decision(message.text));
      return;
    }
    await writing.send({
      chatId, id: crypto.randomUUID(), text: message.text, delivery: message.delivery,
      ...(props.begins && !detail.chats.some((known) => known.id === chatId) ? { side: props.begins, settings } : {}),
      ...(message.stopFirst ? { stopFirst: true } : {}), ...(message.references.length ? { references: message.references } : {}),
      ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}), ...(props.subject ? { subject: props.subject } : {})
    });
    props.onSubjectSent?.();
    props.quoted?.onSent();
  };
  const stop = () => act(writing?.stop(chatId), 'The agent could not be stopped.');
  const stopping = thread.turn?.run.status === 'INTERRUPTING';
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!stopping) {
      setStuck(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setStuck(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [stopping]);

  const [finding, setFinding] = useState(false);
  const find = useCallback(() => setFinding(true), []);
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
    setFinding(false);
    field.current?.focus();
  };

  const escapeAt = useRef(0);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isFindKey(event.nativeEvent)) {
      event.preventDefault();
      find();
      return;
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (back || editing) {
      // Taken here, so a side chat does not close under the words.
      event.preventDefault();
      return back ? leaveBack() : leaveEdit();
    }
    if (!thread.working) return undefined;
    if (Date.now() - escapeAt.current < ESCAPE_TWICE_MS) stop();
    escapeAt.current = Date.now();
    event.stopPropagation();
    return undefined;
  };

  const from = back ? thread.blocks.findIndex((block) => (block.kind === 'turn' ? block.turn.message?.id : block.key) === back.message.id) : -1;
  const lastTurnKey = [...thread.blocks].reverse().find((block) => block.kind === 'turn')?.key;
  const question = questionInField(thread.requests) !== undefined;
  const fills = contextShare(detail, chatId);
  const lastWords = [...detail.chatMessages].filter((message) => message.chatId === chatId && !message.sender && !message.setAside).sort((left, right) => right.order - left.order)[0]?.text;
  return (
    <ChatContext.Provider value={context}>
      <MarkdownFiles.Provider value={host.openFile}>
        <div className="tm-chat" onKeyDown={onKeyDown} data-kind={chat.kind.toLowerCase()}>
          {finding ? <ChatFind thread={content} scroller={scroller} {...(props.earlier ? { earlier: props.earlier } : {})} onClose={stopFinding} /> : null}
          <div ref={scroller} className="tm-chat__scroll" tabIndex={0} role="region" aria-label={props.label} data-at-end={atEnd}>
            <div ref={content} className="tm-chat__thread">
              {/* It keeps its line while there are earlier messages, so nothing moves as they are read. */}
              {props.earlier ? <p className="tm-chat-note">{props.earlier.loading ? 'Reading earlier messages' : null}</p> : null}
              {props.cameFrom && !props.earlier ? (
                <p className="tm-chat-note"><span>This chat goes on from an answer in {props.cameFrom.title}</span>
                  {props.cameFrom.onOpen ? <button type="button" className="tm-chat-step" onClick={props.cameFrom.onOpen}>Open</button> : null}</p>
              ) : null}
              {thread.blocks.length === 0 && !props.cameFrom ? props.empty : null}
              {thread.blocks.map((block, index) => (
                <div key={block.key} className="tm-chat__block" data-aside={from >= 0 && index >= from ? true : undefined} inert={from >= 0 && index >= from ? true : undefined}>
                  {block.kind === 'turn' ? <ChatTurnView turn={block.turn} last={block.key === lastTurnKey} />
                    : block.kind === 'message' ? <PersonMessage message={block.message} starting={block.starting} />
                      : <AsideNote count={block.count} version={block.version} />}
                </div>
              ))}
            </div>
          </div>
          <div className="tm-chat__dock">
            <div className="tm-chat__column">
              {stuck && writing ? (
                <div className="tm-chat-note"><span>{agent} does not stop.</span>
                  <button type="button" className="tm-chat-step" onClick={() => act(writing.stop(chatId, { force: true }), 'The agent could not be ended.')}>End it</button></div>
              ) : null}
              {main && chat.conflicts ? <ConflictNotices conflicts={chat.conflicts} onOpen={host.openChat} /> : null}
              {props.above}
              {thread.requests.length ? (
                <RequestCard requests={thread.requests} sessions={detail.agentSessions} {...(host.away ? { unavailable: host.away } : {})}
                  {...(writing ? {} : { readOnly: host.answersWith ?? 'Someone else answers this' })}
                  onRespond={async (request, decision, reason) => {
                    await writing?.answer(request, decision);
                    // The reason stands in the chat, and is the next thing the agent reads after the refusal.
                    // One that was not sent stays in the field: the No itself was taken.
                    if (reason) act(writing?.send({ chatId, id: crypto.randomUUID(), text: reason }).catch((caught: unknown) => {
                      host.onDraft(chatId, reason);
                      throw caught;
                    }), 'Your reason was not sent.');
                    field.current?.focus();
                  }} />
              ) : null}
              <div className="tm-chat-stack">
                {back?.going ? <GoingBackStrip going={back.going} restore={back.restore} onRestore={(restore) => setBack({ ...back, restore })} />
                  : <ChatTray waiting={thread.waiting.filter(({ message }) => message.id !== editing?.id)} chatId={chatId} host={host} agent={agent} agentName={nameOf} time={time} onEdit={edit} onChooseAgent={chooseAgent} />}
                {main && host.kept?.length ? <KeptMessages kept={host.kept} words={host.keeps ?? 'Not sent'} onDismiss={host.onDismissKept} /> : null}
                {writing ? (
                  <ChatField ref={field} host={host} away={away} chatId={chatId} label={main ? 'Message' : 'Message in the side chat'}
                    placeholder={question ? 'Or write your own answer' : main ? 'Write a message' : chat.kind === 'PREVIEW' ? 'Ask about the preview' : 'Ask about this chat'}
                    settings={settings} {...(fills !== undefined ? { fills } : {})} onSettings={(next: AgentExecutionSettings) => act(host.update({ chatId, settings: next }))}
                    {...(detail.chatDrafts[chatId] ? { draftFiles: detail.chatDrafts[chatId] } : {})}
                    working={thread.working} choosesWhen={thread.working && !back && !editing && thread.requests.length === 0} agent={agent}
                    withAccess={main && task.kind !== 'TALK'} withEffort={main} picksAgent={chat.kind !== 'SIDE' || !host.answersSideChats}
                    {...(chat.kind === 'PREVIEW' ? { agentsFor: 'PREVIEW_AGENT' as const } : {})}
                    {...(props.before ? { before: props.before } : {})}
                    {...(back || editing ? { after: <button type="button" className="ghost-button button--sm" onClick={back ? leaveBack : leaveEdit}>Cancel</button> } : {})}
                    {...(lastWords ? { lastWords } : {})}
                    onSend={send} onStop={stop}
                    onOwnCommand={(name) => { if (name === 'clear') act(host.update({ chatId, fresh: true })); }} />
                ) : props.foot ?? null}
              </div>
              {chat.fresh ? <p className="tm-chat-note tm-chat-note--under"><span>The next message starts without the earlier words.</span>
                <button type="button" className="tm-chat-step" onClick={() => act(host.update({ chatId, fresh: false }))}>Keep them</button></p> : null}
            </div>
            <Tooltip label="Go to the end" side="top">
              <button type="button" className="tm-chat-latest" aria-label="Go to the end" data-shown={!atEnd} inert={atEnd ? true : undefined} onClick={toEnd}><ArrowDown size={16} aria-hidden="true" /></button>
            </Tooltip>
          </div>
        </div>
      </MarkdownFiles.Provider>
    </ChatContext.Provider>
  );
}

/** The first turn that ended since the person looked last. */
function firstUnread(thread: ChatThread, readAt: string): string | undefined {
  const block = thread.blocks.find((candidate) => candidate.kind === 'turn' && Boolean(candidate.turn.run.endedAt) && candidate.turn.run.endedAt! > readAt);
  return block?.key;
}
