import { useCallback, useEffect, useEffectEvent, useMemo, useRef, type RefObject } from 'react';
import { Icon } from '../../parts/Icon';
import type { AgentExecutionSettings, Repository } from '../../../shared/contracts';
import { taskGoal } from '../../../shared/promptTemplates';
import type { HostClient } from '../../api/hostClient';
import { chatRow, keepRows, type ChatRow } from '../../model/chat/chatList';
import { taskDetailRecords } from '../../model/taskDetailRecords';
import { failureMessage } from '../../model/failureMessage';
import { HostContext } from '../hostContext';
import { LiveOutputContext } from '../liveOutputContext';
import { Presence } from '../../parts/presence';
import { DockedPane, FloatingPane, useTaskSidePanelLayout } from '../../parts/Pane';
import { shortcut } from '../../parts/shortcut';
import { Tooltip } from '../../parts/Tooltip';
import { useAction } from '../../parts/useAction';
import { useHostTask } from '../useHostTask';
import { ChatSkeleton } from '../ChatSkeleton';
import { Skeleton } from '../../parts/Skeleton';
import { useTaskActions, type TaskPageEffect } from '../useTaskActions';
import { quotedAnswer } from '../../model/sideQuestions';
import type { ChatAgents } from './chatHost';
import { branchSteps } from './branchStep';
import { ChatView } from './ChatView';
import { NewChat } from './NewChat';
import { SideChat, sideChatItems, sideChats } from './SideChat';
import { TaskStart } from './TaskStart';
import { useChatStep } from './useChatStep';
import { useChatList } from './useChatList';
import { useListFrame, useWindowWidth, type BarSlots, type ListFrame } from './listFrame';
import type { ListWords } from './useListSteps';
import { Notice } from '../../parts/Notice';
import { piece } from '../../parts/piece';

/** Below this width a side chat takes the list's place. */
const LIST_AND_SIDE = 1_360;

const WORDS: ListWords = {
  One: 'Chat', one: 'chat', many: 'chats',
  deleting: (rows) => {
    const tasks = rows.filter((row) => row.task).length;
    const one = rows.length === 1;
    const goes = !tasks ? `${one ? 'Its' : 'Their'} messages are deleted.`
      : one ? 'Its task goes with it: the messages, the reviews and the attached files.'
        : `Their messages are deleted${tasks === rows.length ? ', and their tasks go with them' : `, and ${tasks} ${tasks === 1 ? 'task goes' : 'tasks go'} with them`}.`;
    return `${goes}${tasks ? ' Branches, commits and pull requests stay.' : ''} This cannot be undone.`;
  }
};

export interface ChatsPlace {
  /** The chat that shows; absent for a new one. */
  taskId?: string;
  sideChatId?: string;
}

/**
 * Every chat of This computer in one place: the list beside the rail, the chat in its sheet and a
 * side chat in a second one. A chat of a task is the same one that the task's page shows.
 */
export function ChatsPage({ client, repositories, agents, agentsReading, defaultSettings, place, onPlace, onOpenTask, onFind, onEffect, slots, fallbackFocus }: {
  client: HostClient;
  /** Undefined until they are read. */
  repositories: readonly Repository[] | undefined;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  defaultSettings: AgentExecutionSettings & { runtimeId: string };
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  onOpenTask(taskId: string): void;
  onFind(): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  slots: BarSlots;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const { entries, error, refresh } = useChatList(client);
  const nameOf = useCallback((id: string) => repositories?.find((repository) => repository.id === id)?.name, [repositories]);
  const kept = useRef<ChatRow[]>([]);
  const rows = useMemo(() => entries && (kept.current = keepRows(kept.current, entries.map((entry) => chatRow(entry, nameOf(entry.repositoryId))))), [entries, nameOf]);
  const layout = useTaskSidePanelLayout(560);
  const width = useWindowWidth();
  // What the board shows of a task changes with its chat.
  const changed = async (work: Promise<unknown>) => {
    await work;
    await onEffect({ kind: 'changed' });
  };
  const { ops } = client;
  const frame = useListFrame({
    place: 'chats', rows, ...(error ? { error } : {}), words: WORDS, open: place.taskId, ...(place.sideChatId ? { sideChatId: place.sideChatId } : {}),
    squeezed: Boolean(place.sideChatId && layout.docked) && width < LIST_AND_SIDE, slots,
    host: {
      open: (taskId, sideChatId) => onPlace({ ...(taskId ? { taskId } : {}), ...(sideChatId ? { sideChatId } : {}) }),
      begin: () => onPlace({}),
      find: onFind,
      openTask: onOpenTask,
      rename: (taskId, title) => changed(ops.renameTask({ taskId, title })),
      pin: (taskIds, pinned, before) => ops.arrangeChats({ taskIds: [...taskIds], pinned, ...(before ? { before } : {}) }),
      mark: (taskId, read) => ops.updateChat({ taskId, read }),
      archive: (taskId) => changed(ops.transitionTask({ taskId, toPhase: 'ARCHIVED' })),
      restore: (taskId) => changed(ops.reopenTask({ taskId })),
      // The host refuses to remove a worktree that holds work which no commit has.
      remove: (taskId, worktree) => changed(ops.deleteTask({ taskId, removeWorktree: worktree })),
      search: async (query) => (await ops.listChats({ query })).map((entry) => entry.taskId),
      refresh
    }
  });
  return <HostContext.Provider value={client}>
    {frame.list}
    {place.taskId ? (
      <OpenChat key={place.taskId} client={client} taskId={place.taskId} bar={frame.bar} repositoryName={nameOf} place={place} onPlace={onPlace} layout={layout}
        onOpenTask={onOpenTask} onEffect={onEffect} fallbackFocus={fallbackFocus} />
    ) : (
      <main className="tm-detail tm-chats">
        {frame.bar({ name: 'New chat' })}
        <NewChat client={client} repositories={repositories} agents={agents} agentsReading={agentsReading} defaultSettings={defaultSettings} onStarted={(taskId) => onPlace({ taskId })} />
      </main>
    )}
  </HostContext.Provider>;
}

function OpenChat({ client, taskId, bar, repositoryName, place, onPlace, layout, onOpenTask, onEffect, fallbackFocus }: {
  client: HostClient;
  taskId: string;
  bar: ListFrame['bar'];
  repositoryName(id: string): string | undefined;
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  layout: ReturnType<typeof useTaskSidePanelLayout>;
  onOpenTask(taskId: string): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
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
  const sideToggle = useRef<HTMLButtonElement>(null);
  const task = detail?.task;
  const talk = task?.kind === 'TALK';
  const started = Boolean(detail?.chatMessages.some((message) => message.chatId === taskId));
  const sides = detail ? sideChats(detail) : [];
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
  const side = place.sideChatId && chat && detail ? (
    <SideChat bare detail={detail} host={chat} chatId={place.sideChatId} onChat={openSide} onClose={() => onPlace({ taskId })} docked={layout.docked} returnFocusRef={sideToggle} focusToken={1}
      answerStep={(answer) => <button type="button" {...piece('text-line')} className="tm-chat-line tm-chat-end__add" onClick={() => chat.place(taskId).append(quotedAnswer(answer))}>Add to my message</button>} />
  ) : null;
  const origin = detail?.chats.find((candidate) => candidate.id === taskId)?.cameFrom;
  return <LiveOutputContext.Provider value={read.live}>
    <main className="tm-detail tm-chats" aria-busy={detail || read.error ? undefined : true}>
      {bar({
        name: task?.title ?? '', ...(task ? { repository: repositoryName(task.repositoryId) ?? '' } : {}),
        more: started && task && detail ? [
          { id: 'clear', label: 'Start the next message fresh', onSelect: () => act(chat?.update({ chatId: taskId, fresh: true })) },
          ...branchSteps(task, detail.runs, chat, act).map((item) => ({ ...item, separated: false })),
          ...(chat && sides.length ? [{ id: 'sides', label: 'Side chats', items: sideChatItems({ detail, host: chat, chatId: place.sideChatId, onChat: openSide, act }) }] : [])
        ] : [],
        end: task ? <>
          {step.error ? <span className="tm-chat-needs" role="alert">{failureMessage(step.error, 'That did not work.')}</span> : null}
          {talk ? (
            <button type="button" className="ghost-button button--sm" disabled={!started || Boolean(step.running)} onClick={() => void step.run(async () => {
              await client.ops.makeTalkTask({ taskId });
              await read.refresh();
              await onEffect({ kind: 'changed' });
            }, 'task')}>{step.running === 'task' ? 'Making a branch…' : 'Make it a task'}</button>
          ) : <button type="button" className="ghost-button button--sm" onClick={() => onOpenTask(taskId)}>Open task</button>}
          {started ? (
            <Tooltip label={place.sideChatId ? 'Close the side chat' : 'Side chat'} shortcut={shortcut('B', { shift: true })}>
              <button ref={sideToggle} type="button" className="tm-iconbtn tm-iconbtn--panel" aria-label="Side chat" aria-pressed={Boolean(place.sideChatId)}
                onClick={toggleSide}><Icon name="side-chat" /></button>
            </Tooltip>
          ) : null}
        </> : null
      })}
      {chat && detail && task ? (
        <ChatView detail={detail} chatId={taskId} host={chat} label={`Chat: ${task.title}`} seen autoFocus onSideChat={() => openSide(sides[0]?.id)}
          {...(origin ? { cameFrom: { title: origin.title, onOpen: () => onPlace({ taskId: origin.chatId }) } } : {})}
          {...(read.earlier ? { earlier: read.earlier } : {})}
          empty={talk ? undefined : <TaskStart task={task} attachments={detail.attachments} {...(chat.readAttachment ? { onReadAttachment: chat.readAttachment } : {})}
            action={{ label: 'Start work', busyLabel: 'Starting…', disabled: false, state: step.state('start'), onClick: () => void step.run(() => chat.writing!.send({
              chatId: taskId, id: crypto.randomUUID(), text: taskGoal(task), ...(task.initialAttachmentIds?.length ? { attachmentIds: task.initialAttachmentIds } : {})
            }), 'start') }} />} />
      ) : read.error ? <Notice place="page">{read.error}</Notice> : <Skeleton><ChatSkeleton placeholder="Write a message" /></Skeleton>}
      {modal}
      <Presence key={String(layout.docked)}>{side && !layout.docked ? <FloatingPane>{side}</FloatingPane> : null}</Presence>
    </main>
    <Presence key={String(layout.docked)}>{side && layout.docked ? (
      <DockedPane width={layout.width} maxWidth={layout.maxWidth} onWidthChange={layout.setWidth} label="Side chat">{side}</DockedPane>
    ) : null}</Presence>
  </LiveOutputContext.Provider>;
}
