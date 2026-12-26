import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { carriedSettings, choiceMoved, isTurnUnderWay, type AskSubject, type ChatBlocker, type ChatMessage, type ChatWaitCause } from '../../../shared/chat';
import type { AgentExecutionSettings, RunRecord } from '../../../shared/contracts';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { ableSettings, agentName, agentsThat, chosenSettings, withModel, type ModelChoice } from '../../model/chat/chatAgents';
import { chatThread, contextShare, type ChatRecords, type ChatThread, type KnownTurns } from '../../model/chat/chatThread';
import { MarkdownFiles } from '../MessageMarkdown';
import { Tooltip } from '../Tooltip';
import { useLiveOutput } from '../liveOutputContext';
import type { EarlierTurns } from '../useHostTask';
import type { ChatHost, ChatWriting, GoingBack } from './chatHost';
import { ChatFind } from './ChatFind';
import { ChatField, type ChatFieldHandle, type ChatFieldProps, type FieldMessage } from './ChatField';
import { branchFrom } from './branchStep';
import { ChatContext, type ChatViewContext } from './chatContext';
import { AsideNote, ChatTurnView, PersonMessage } from './ChatTurnView';
import { ChatTray, ConflictNotices, GoingBackStrip, KeptMessages } from './ChatTray';
import { questionInField, RequestCard } from './RequestCard';
import { useChatStep } from './useChatStep';
import { useThreadScroll } from './useThreadScroll';

function isFindKey(event: globalThis.KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

const onVisibility = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
};

/**
 * An old message in the field, with its new words: one that no agent has, or the place that the person
 * goes back to. Its words are its own: the chat's unsent ones, with their files, stay as they were.
 */
type Revision = { message: ChatMessage; text: string } & ({ kind: 'edit' } | { kind: 'back'; going?: GoingBack; restore: boolean });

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
  field?: Partial<Pick<ChatFieldProps, 'label' | 'placeholder' | 'away' | 'working' | 'choosesWhen' | 'onAdd' | 'top' | 'fileModel'>>;
  handle?: { current: ChatViewHandle | null };
  /** Opens the chat beside this one, for the command that asks for it. */
  onSideChat?(): void;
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
  const { detail, chatId } = props;
  const { task } = detail;
  const live = useLiveOutput();
  const main = chat.kind === 'MAIN';
  // Someone who only reads the main chat still writes in side chats of their own.
  const writing = chat.kind !== 'SIDE' && props.host.mainIsRead ? undefined : props.host.writing;
  const side = chat.kind === 'MAIN' ? undefined : chat.kind;
  const work = chat.kind === 'PREVIEW' ? 'PREVIEW_AGENT' : side || task.kind === 'TALK' ? 'READING_CHAT' : undefined;
  // The host as this chat uses it: what the person may do in it, its agents, and its kind, with which its first word begins it.
  const host = useMemo<ChatHost>(() => {
    const { writing: _every, agents, ...rest } = props.host;
    return {
      ...rest, ...(writing ? { writing } : {}), ...(agents ? { agents: work ? agentsThat(agents, work) : agents } : {}),
      ...(side ? {
        draft: (id) => props.host.draft(id, side), onDraft: (id, text) => props.host.onDraft(id, text, side), update: (change) => props.host.update({ ...change, side })
      } : {})
    };
  }, [props.host, writing, side, work]);
  const lastRun = useMemo(() => detail.runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT')
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined), [detail.runs, chatId]);
  const everyAgent = props.host.agents;
  const settings = useMemo(() => {
    const own = chosenSettings({
      ...(chat.settings ? { choice: chat.settings } : {}), ...(lastRun ? { last: carriedSettings(lastRun) } : {}),
      task: task.agentSettings, runtimeId: lastRun?.runtimeId ?? task.runtimeId
    });
    return everyAgent && host.agents ? ableSettings(everyAgent, host.agents, own) : own;
  }, [chat.settings, lastRun, task.agentSettings, task.runtimeId, everyAgent, host.agents]);
  const workingRuntime = lastRun?.runtimeId ?? settings.runtimeId;
  const takesNextStep = useMemo(() => {
    const runtime = host.agents?.runtimes.find((candidate) => candidate.preflight.runtime.id === workingRuntime);
    if (chat.kind === 'PREVIEW' || !runtime || !projectAgentExecutionSupport(runtime.preflight.capabilities, 'ACTIVE_TURN_STEERING').supported) return false;
    // Words for another agent, model, effort or access wait for the turn's end.
    return !lastRun || !isTurnUnderWay(lastRun.status) || !choiceMoved(chat.settings, lastRun, detail.chatMessages.find((message) => message.runId === lastRun.id && !message.joined)?.settings);
  }, [chat.kind, chat.settings, host.agents, workingRuntime, lastRun, detail.chatMessages]);

  const [hostCauses, setHostCauses] = useState<Record<string, ChatWaitCause>>();
  const known = useRef<KnownTurns>(new Map());
  // One that says the same is the same, however often the page is drawn.
  const blockerKey = JSON.stringify(props.blocker);
  const thread = useMemo(() => chatThread(detail, chat, {
    live, takesNextStep, known: known.current, ...(blockerKey ? { blocker: JSON.parse(blockerKey) as ChatBlocker } : {}), ...(hostCauses ? { hostCauses } : {}), ...(props.summaryRunIds ? { summaryRunIds: props.summaryRunIds } : {})
  }), [detail, chat, live, takesNextStep, hostCauses, props.summaryRunIds, blockerKey]);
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
    ...(props.earlier && !props.earlier.loading && !props.earlier.failed ? { onNearTop: props.earlier.onLoad } : {}),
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
  const visible = useSyncExternalStore(onVisibility, () => !document.hidden, () => true);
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
  const time = useCallback((at: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...(Date.parse(at) - Date.now() > 20 * 3_600_000 ? { weekday: 'short' as const } : {}) }).format(new Date(at)), []);
  const nameOf = useCallback((runtimeId: string) => agentName(everyAgent, runtimeId), [everyAgent]);
  const agent = nameOf(thread.working ? workingRuntime : settings.runtimeId);

  // One old message at a time is in the field: a waiting one to be changed, one that was not sent, or the place to go back to.
  const [revision, setRevision] = useState<Revision>();
  const latest = useRef(revision);
  latest.current = revision;
  const leave = useCallback(() => setRevision(undefined), []);
  const edit = useCallback((message: ChatMessage) => setRevision({ kind: 'edit', message, text: message.text }), []);
  const back = revision?.kind === 'back' ? revision : undefined;
  const editing = revision?.kind === 'edit' ? revision.message : undefined;
  const editFrom = useCallback((message: ChatMessage) => {
    if (!writing?.versions) return;
    setRevision({ kind: 'back', message, text: message.text, restore: false });
    const same = (current: Revision | undefined) => current?.kind === 'back' && current.message.id === message.id;
    void writing.versions.preview(message.id).then((going) => setRevision((current) => (same(current) ? { ...current as Revision & { kind: 'back' }, going } : current)),
      () => setRevision((current) => (same(current) ? undefined : current)));
  }, [writing]);
  const editingId = editing?.state === 'WAITING' ? editing.id : undefined;
  useEffect(() => {
    if (!editingId || !writing) return undefined;
    // It and those behind it wait meanwhile. One that went out already cannot be held: sending the change says so.
    const hold = (editing: boolean) => void writing.hold({ id: editingId, editing }).catch(() => undefined);
    hold(true);
    return () => hold(false);
  }, [editingId, writing]);
  // The field of an old message is a field of its own, with its own words and files.
  const fieldKey = revision ? `${revision.kind}:${revision.message.id}` : 'draft';
  const fieldHost = useMemo<ChatHost>(() => {
    if (fieldKey === 'draft') return host;
    const { writing: all, ...rest } = host;
    const { files, ...words } = all ?? {} as ChatWriting;
    return {
      ...rest, ...(all ? { writing: files && (fieldKey.startsWith('edit') || all.versions?.takesFiles) ? { ...words, files } : words } : {}),
      draft: () => ({ text: latest.current?.text ?? '' }),
      onDraft: (_id, text) => setRevision((current) => (current ? { ...current, text } : current))
    };
  }, [host, fieldKey]);
  const shownKey = useRef(fieldKey);
  useEffect(() => {
    if (shownKey.current === fieldKey) return;
    shownKey.current = fieldKey;
    field.current?.focus({ atEnd: true });
  }, [fieldKey]);

  // What waits or starts is the next step then: one more message for it is one too many.
  const quiet = !thread.working && thread.waiting.length === 0;
  const act = useChatStep();
  const continuing = useRef(false);
  const continueWork = useCallback(() => {
    if (!writing || continuing.current) return;
    continuing.current = true;
    act(writing.send({ chatId, id: crypto.randomUUID(), text: 'Continue' }).finally(() => { continuing.current = false; }), 'The message was not sent.');
  }, [act, writing, chatId]);
  const picksAgent = Boolean(host.agents) && (chat.kind !== 'SIDE' || !host.operated);
  const chooseAgent = useCallback(() => field.current?.openModels(), []);
  const sendWith = (choice: ModelChoice) => act(host.update({ chatId, settings: withModel(host.agents!, settings, choice) }).then(() => writing?.resume(chatId)));
  const branch = main && writing ? branchFrom(task, host) : undefined;
  const context = useMemo<ChatViewContext>(() => ({
    host, chatId, side: !main, agentName: nameOf, attachments: detail.attachments, time, hold,
    ...(main && writing ? { onEditFrom: editFrom } : {}), ...(branch ? { onBranch: branch } : {}), ...(writing ? { onEdit: edit, ...(quiet ? { onContinue: continueWork } : {}), ...(picksAgent ? { onChooseAgent: chooseAgent } : {}) } : {}),
    ...(props.answerStep ? { answerStep: props.answerStep } : {}), ...(props.turnMark ? { turnMark: props.turnMark } : {})
  }), [host, chatId, nameOf, detail.attachments, time, hold, main, branch, writing, editFrom, edit, quiet, continueWork, picksAgent, chooseAgent, props.answerStep, props.turnMark]);

  const send = async (written: FieldMessage) => {
    if (!writing) return;
    if (editing) {
      await writing.edit({ id: editing.id, text: written.text, expected: editing.text, ...(written.attachmentDraftId ? { attachmentDraftId: written.attachmentDraftId } : {}) });
      if (editing.state !== 'WAITING') await writing.resend(editing.id);
      leave();
      return;
    }
    if (back && writing.versions) {
      await writing.versions.goBack({ messageId: back.message.id, id: crypto.randomUUID(), text: written.text, restoreFiles: back.restore, ...(written.attachmentDraftId ? { attachmentDraftId: written.attachmentDraftId } : {}) });
      leave();
      toEnd();
      return;
    }
    const message = props.quoted ? { ...written, text: props.quoted.wrap(written.text) } : written;
    toEnd();
    const asked = !message.attachmentDraftId && message.delivery === 'NEXT_STEP' && !message.stopFirst ? questionInField(thread.requests) : undefined;
    if (asked) {
      await writing.answer(asked.request, asked.decision(message.text));
      return;
    }
    await writing.send({
      chatId, id: crypto.randomUUID(), text: message.text, delivery: message.delivery,
      ...(props.begins && !detail.chatMessages.some((known) => known.chatId === chatId) ? { side: props.begins, settings } : {}),
      ...(message.stopFirst ? { stopFirst: true } : {}), ...(message.references.length ? { references: message.references } : {}),
      ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}), ...(props.subject ? { subject: props.subject } : {})
    });
    props.onSubjectSent?.();
    props.quoted?.onSent();
  };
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
    if (revision) {
      // Taken here, so a side chat does not close under the words.
      event.preventDefault();
      return leave();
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
              {props.earlier?.loading ? <p className="tm-chat-note">Reading earlier messages</p> : null}
              {props.cameFrom && !props.earlier ? (
                <p className="tm-chat-note"><span>This chat goes on from an answer in {props.cameFrom.title}</span>
                  {props.cameFrom.onOpen ? <button type="button" className="link-button" onClick={props.cameFrom.onOpen}>Open</button> : null}</p>
              ) : null}
              {thread.blocks.length === 0 && thread.waiting.length === 0 && !props.cameFrom ? props.empty : null}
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
                  <button type="button" className="link-button" onClick={() => act(writing.stop(chatId, { force: true }), 'The agent could not be ended.')}>End it</button></div>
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
                      const since = host.draft(chatId).text;
                      host.onDraft(chatId, since.trim() ? `${reason}\n\n${since}` : reason);
                      throw caught;
                    }), 'Your reason was not sent.');
                    field.current?.focus();
                  }} />
              ) : null}
              <div className="tm-chat-stack">
                <div className="tm-chat-tray">{back?.going ? <GoingBackStrip going={back.going} restore={back.restore} onRestore={(restore) => setRevision({ ...back, restore })} />
                  : <ChatTray waiting={thread.waiting.filter(({ message }) => message.id !== editing?.id)} chatId={chatId} host={host} agent={agent} agentName={nameOf} time={time} onEdit={edit} chosen={settings.runtimeId} {...(picksAgent ? { onSendWith: sendWith } : {})} />}
                {main && host.kept?.length ? <KeptMessages kept={host.kept} words={host.keeps ?? 'Not sent'} onDismiss={host.onDismissKept} /> : null}</div>
                {writing ? (
                  <ChatField key={fieldKey} ref={field} host={fieldHost} {...(revision ? { apart: true } : {})} away={away} chatId={chatId} label={main ? 'Message' : 'Message in the side chat'}
                    settings={settings} {...(fills !== undefined ? { fills } : {})} onSettings={(next: AgentExecutionSettings) => act(host.update({ chatId, settings: next }))}
                    {...(detail.chatDrafts[chatId] && !revision ? { draftFiles: detail.chatDrafts[chatId] } : {})}
                    working={thread.working && thread.requests.length === 0} choosesWhen={thread.working && !revision && thread.requests.length === 0} agent={agent}
                    withAccess={main && task.kind !== 'TALK' && !host.operated} withEffort={main} picksAgent={picksAgent} {...(chat.kind === 'SIDE' ? { offersFiles: false } : {})}
                    {...(props.before ? { before: props.before } : {})}
                    {...(revision ? { after: <button type="button" className="ghost-button button--sm" onClick={leave}>Cancel</button> } : {})}
                    {...(lastWords ? { lastWords } : {})}
                    {...props.field}
                    placeholder={question ? 'Or write your own answer' : props.field?.placeholder ?? (main ? 'Write a message' : chat.kind === 'PREVIEW' ? 'Ask about the preview' : 'Ask about this chat')}
                    onSend={send} onStop={stop}
                    onOwnCommand={ownCommand} />
                ) : props.foot ?? null}
              </div>
              {chat.fresh ? <p className="tm-chat-note tm-chat-note--under"><span>The next message starts without the earlier words.</span>
                {writing ? <button type="button" className="link-button" onClick={() => act(host.update({ chatId, fresh: false }))}>Keep them</button> : null}</p> : null}
            </div>
            <Tooltip label="Go to the end" side="top">
              <button type="button" className="tm-chat-latest" aria-label="Go to the end" data-shown={!atEnd} inert={atEnd ? true : undefined} onClick={toEnd}><Icon name="down" /></button>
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
