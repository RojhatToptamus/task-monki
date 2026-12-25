import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, PanelLeft, PanelRight } from 'lucide-react';
import type { AgentExecutionSettings, Repository } from '../../../shared/contracts';
import { taskGoal } from '../../../shared/promptTemplates';
import type { HostClient } from '../../api/hostClient';
import { taskDetailRecords } from '../../model/taskDetailRecords';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { failureMessage } from '../ErrorDetail';
import { HostContext } from '../hostContext';
import { LiveOutputContext } from '../liveOutputContext';
import { Presence } from '../presence';
import { DockedSidePanel, FloatingSidePanel, useTaskSidePanelLayout } from '../TaskSidePanel';
import { Tooltip } from '../Tooltip';
import { useAction } from '../useAction';
import { useHostTask } from '../useHostTask';
import { useTaskActions, type TaskPageEffect } from '../useTaskActions';
import { quotedAnswer, appendToDraft } from '../../model/sideQuestions';
import type { ChatListEntry } from '../../../shared/chat';
import { ChatSkeleton } from '../ChatSkeleton';
import { Skeleton } from '../Skeleton';
import type { ChatAgents } from './chatHost';
import { ChatList } from './ChatList';
import { ChatView } from './ChatView';
import { NewChat } from './NewChat';
import { SideChat } from './SideChat';
import { TaskStart } from './TaskStart';
import { useChatStep } from './useChatStep';
import { useChatList } from './useChatList';

/** Below this width the list floats over the chat; below the second one a side chat takes the list's place. */
const LIST_FLOATS = 1_000;
const LIST_AND_SIDE = 1_360;

export interface ChatsPlace {
  /** The chat that shows; absent for a new one. */
  taskId?: string;
  sideChatId?: string;
}

/**
 * Every chat of This computer in one place: the list beside the rail, the chat in its sheet and a
 * side chat in a second one. A chat of a task is the same one that the task's page shows.
 */
export function ChatsPage({ client, repositories, agents, agentsReading, defaultSettings, place, onPlace, onOpenTask, onFind, onEffect, titlebarSlot, fallbackFocus }: {
  client: HostClient;
  /** Undefined until they are read. */
  repositories: readonly Repository[] | undefined;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  defaultSettings: AgentExecutionSettings;
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  onOpenTask(taskId: string): void;
  onFind(): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  titlebarSlot?: HTMLElement | null;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const entries = useChatList(client);
  const width = useWindowWidth();
  const floats = width < LIST_FLOATS;
  const [listed, setListed] = useState(true);
  const [floating, setFloating] = useState(false);
  const layout = useTaskSidePanelLayout(560);
  const docked = layout.docked;
  const squeezed = Boolean(place.sideChatId && docked) && width < LIST_AND_SIDE;
  const listShown = floats || squeezed ? floating : listed;
  const toggleList = useCallback(() => {
    if (floats || squeezed) setFloating((open) => !open);
    else setListed((open) => !open);
  }, [floats, squeezed]);
  useEffect(() => { setFloating(false); }, [place.taskId, place.sideChatId, floats]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'b') return;
      event.preventDefault();
      toggleList();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggleList]);
  const several = new Set(entries?.map((entry) => entry.repositoryId)).size > 1;
  const nameOf = (id: string) => repositories?.find((repository) => repository.id === id)?.name;
  const listToggle = (
    <Tooltip label={listShown ? 'Hide the list' : 'Show the list'} shortcut="⌘B">
      <button type="button" className="tm-iconbtn" aria-label={listShown ? 'Hide the list of chats' : 'Show the list of chats'} aria-pressed={listShown} onClick={toggleList}><PanelLeft size={16} aria-hidden="true" /></button>
    </Tooltip>
  );
  return <HostContext.Provider value={client}>
    {listShown ? (
      <div className="tm-chats__rail" data-floating={floats || squeezed || undefined}>
        <ChatList entries={entries} {...(place.taskId ? { chosen: place.taskId } : {})} {...(several ? { repositoryOf: nameOf } : {})}
          onChoose={(taskId, sideChatId) => onPlace({ taskId, ...(sideChatId ? { sideChatId } : {}) })} onNew={() => onPlace({})} onFind={onFind} />
      </div>
    ) : null}
    {place.taskId ? (
      <OpenChat key={place.taskId} client={client} taskId={place.taskId} listed={entries?.find((entry) => entry.taskId === place.taskId)} listToggle={listToggle} repositoryName={nameOf} place={place} onPlace={onPlace} layout={layout}
        onOpenTask={onOpenTask} onEffect={onEffect} titlebarSlot={titlebarSlot} fallbackFocus={fallbackFocus} />
    ) : (
      <main className="tm-detail tm-chats">
        {titlebarSlot ? createPortal(<div className="tm-chats__bar">{listToggle}<h1 className="tm-titlebar__title">New chat</h1></div>, titlebarSlot) : null}
        <NewChat client={client} repositories={repositories} agents={agents} agentsReading={agentsReading} defaultSettings={defaultSettings} onStarted={(taskId) => onPlace({ taskId })} />
      </main>
    )}
  </HostContext.Provider>;
}

function OpenChat({ client, taskId, listed, listToggle, repositoryName, place, onPlace, layout, onOpenTask, onEffect, titlebarSlot, fallbackFocus }: {
  client: HostClient;
  taskId: string;
  /** What the list says of the chat, while the rest of it is read. */
  listed: Pick<ChatListEntry, 'title' | 'repositoryId'> | undefined;
  listToggle: ReactNode;
  repositoryName(id: string): string | undefined;
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  layout: ReturnType<typeof useTaskSidePanelLayout>;
  onOpenTask(taskId: string): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  titlebarSlot?: HTMLElement | null;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const read = useHostTask(client, taskId);
  const detail = read.content?.kind === 'FULL' ? read.content.detail : undefined;
  const records = useMemo(() => (detail ? taskDetailRecords(detail) : undefined), [detail]);
  // A branch opens here as the next chat, unless the person went to another one meanwhile; everything else goes to the app.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const effect = useCallback((asked: TaskPageEffect) => {
    if (asked.kind !== 'open') return onEffect(asked);
    if (here.current) onPlace({ taskId: asked.taskId });
    return undefined;
  }, [onEffect, onPlace]);
  const { chat, modal } = useTaskActions(client, taskId, { read, ...(detail ? { detail } : {}), ...(records ? { records } : {}), onEffect: effect, fallbackFocus, covered: false });
  const step = useAction<'task' | 'start'>();
  const act = useChatStep();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const sideToggle = useRef<HTMLButtonElement>(null);
  const task = detail?.task;
  const talk = task?.kind === 'TALK';
  const started = Boolean(detail?.chatMessages.some((message) => message.chatId === taskId));
  const sides = detail?.chats.filter((candidate) => candidate.kind === 'SIDE').sort((left, right) => right.createdAt.localeCompare(left.createdAt)) ?? [];
  const openSide = (id?: string) => onPlace({ taskId, sideChatId: id ?? crypto.randomUUID() });
  const toggleSide = () => (place.sideChatId ? onPlace({ taskId }) : openSide(sides[0]?.id));
  const onSideKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'b') return;
    event.preventDefault();
    if (started) toggleSide();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onSideKey(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const rename = async (title: string) => {
    setRenaming(false);
    if (title.trim() && title.trim() !== task?.title) await client.ops.renameTask({ taskId, title });
    await read.refresh();
  };
  const remove = async () => {
    setDeleting(false);
    await client.ops.deleteTask({ taskId, removeWorktree: false });
    onPlace({});
    await onEffect({ kind: 'changed' });
  };
  const bar = titlebarSlot && task ? createPortal(
    <div className="tm-chats__bar">
      {listToggle}
      {renaming ? (
        <input className="tm-chats__name" aria-label="Name" defaultValue={task.title} autoFocus maxLength={200} onFocus={(event) => event.target.select()}
          onBlur={(event) => act(rename(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') { event.stopPropagation(); setRenaming(false); }
          }} />
      ) : <h1 className="tm-titlebar__title" title={task.title}>{task.title}</h1>}
      <ActionMenu label="More" tooltip="More" trigger={<Ellipsis size={16} aria-hidden="true" />} align="start" items={[
        { id: 'rename', label: 'Rename', onSelect: () => setRenaming(true) },
        ...(talk ? [] : [{ id: 'open', label: 'Open task', onSelect: () => onOpenTask(taskId) }]),
        { id: 'clear', label: 'Start the next message fresh', onSelect: () => act(chat?.update({ chatId: taskId, fresh: true })) },
        ...(talk ? [{ id: 'delete', label: 'Delete chat', danger: true, separated: true, onSelect: () => setDeleting(true) }] : [])
      ]} />
      <span className="tm-chats__repo">{repositoryName(task.repositoryId)}</span>
      <span className="tm-chat-tools__space" />
      {step.error ? <span className="tm-chat-needs" role="alert">{failureMessage(step.error, 'That did not work.')}</span> : null}
      {talk ? (
        <button type="button" className="outline-button button--sm" disabled={!started || Boolean(step.running)} onClick={() => void step.run(async () => {
          await client.ops.makeTalkTask({ taskId });
          await read.refresh();
          await onEffect({ kind: 'changed' });
        }, 'task')}>{step.running === 'task' ? 'Making a branch…' : 'Make it a task'}</button>
      ) : <button type="button" className="outline-button button--sm" onClick={() => onOpenTask(taskId)}>Open task</button>}
      {started ? (
        <Tooltip label={place.sideChatId ? 'Close the side chat' : 'Side chat'} shortcut="⇧⌘B">
          <button ref={sideToggle} type="button" className="tm-iconbtn" aria-label="Side chat" aria-pressed={Boolean(place.sideChatId)}
            onClick={toggleSide}><PanelRight size={16} aria-hidden="true" /></button>
        </Tooltip>
      ) : null}
    </div>, titlebarSlot) : titlebarSlot ? createPortal(
    <div className="tm-chats__bar">
      {listToggle}
      <h1 className="tm-titlebar__title" title={listed?.title}>{listed?.title}</h1>
      <button type="button" className="tm-iconbtn" disabled aria-hidden="true"><Ellipsis size={16} /></button>
      <span className="tm-chats__repo">{listed ? repositoryName(listed.repositoryId) : null}</span>
    </div>, titlebarSlot) : null;
  const side = place.sideChatId && chat && detail ? (
    <SideChat detail={detail} host={chat} chatId={place.sideChatId} onChat={openSide} onClose={() => onPlace({ taskId })} docked={layout.docked} returnFocusRef={sideToggle} focusToken={1}
      answerStep={(answer) => <button type="button" className="tm-chat-step" onClick={() => chat.onDraft(taskId, appendToDraft(chat.draft(taskId).text, quotedAnswer(answer)))}>Add to chat</button>} />
  ) : null;
  const origin = detail?.chats.find((candidate) => candidate.id === taskId)?.cameFrom;
  return <LiveOutputContext.Provider value={read.live}>
    <main className="tm-detail tm-chats" aria-busy={detail || read.error ? undefined : true}>
      {bar}
      {chat && detail && task ? (
        <ChatView detail={detail} chatId={taskId} host={chat} label={`Chat: ${task.title}`} seen autoFocus
          {...(origin ? { cameFrom: { title: origin.title, onOpen: () => onPlace({ taskId: origin.chatId }) } } : {})}
          {...(read.earlier ? { earlier: read.earlier } : {})}
          empty={talk ? undefined : <TaskStart task={task} attachments={detail.attachments} {...(chat.readAttachment ? { onReadAttachment: chat.readAttachment } : {})}
            action={{ label: 'Start work', busyLabel: 'Starting…', disabled: false, state: step.state('start'), onClick: () => void step.run(() => chat.writing!.send({
              chatId: taskId, id: crypto.randomUUID(), text: taskGoal(task), ...(task.initialAttachmentIds?.length ? { attachmentIds: task.initialAttachmentIds } : {})
            }), 'start') }} />} />
      ) : read.error ? <p className="tm-error tm-error--page">{read.error}</p> : <Skeleton><ChatSkeleton placeholder="Write a message" /></Skeleton>}
      {modal}
      <Presence>{deleting ? <ConfirmDialog title="Delete chat?" body="Its messages are deleted with it. This can't be undone." confirmLabel="Delete chat"
        onCancel={() => setDeleting(false)} onConfirm={() => act(remove(), 'The chat was not deleted.')} /> : null}</Presence>
      <Presence key={String(layout.docked)}>{side && !layout.docked ? <FloatingSidePanel>{side}</FloatingSidePanel> : null}</Presence>
    </main>
    <Presence key={String(layout.docked)}>{side && layout.docked ? (
      <DockedSidePanel width={layout.width} maxWidth={layout.maxWidth} onWidthChange={layout.setWidth} label="Side chat">{side}</DockedSidePanel>
    ) : null}</Presence>
  </LiveOutputContext.Provider>;
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1_440 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}
