import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react';
import { LIST_WIDTH, persistOpensOnChats } from '../../model/workspaceLayout';
import type { AgentExecutionSettings, Repository } from '../../../shared/contracts';
import { taskGoal } from '../../../shared/promptTemplates';
import type { HostClient } from '../../api/hostClient';
import { NO_PROJECT, chatRow, keepRows, type ChatRow } from '../../model/chat/chatList';
import { useBotList } from '../bot/useBotList';
import { useBotBeside } from '../bot/BotPanel';
import { BotPage } from '../bot/BotChat';
import { useBotOnTask, type Leader } from '../bot/BotOnTask';
import { taskDetailRecords } from '../../model/taskDetailRecords';
import { failureMessage } from '../../model/failureMessage';
import { HostContext } from '../hostContext';
import { LiveOutputContext } from '../liveOutputContext';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { Presence } from '../../parts/presence';
import { DockedPane, FloatingPane, useTaskSidePanelLayout, type SheetLayout } from '../../parts/Pane';
import { shortcut } from '../../parts/shortcut';
import { useAction } from '../../parts/useAction';
import { useHostTask } from '../useHostTask';
import { ChatSkeleton } from '../ChatSkeleton';
import { Skeleton } from '../../parts/Skeleton';
import { useTaskActions, type TaskPageEffect } from '../useTaskActions';
import { quotedAnswer } from '../../model/sideQuestions';
import type { ChatAgents } from './chatHost';
import { branchSteps } from './branchStep';
import { ChatView } from './ChatView';
import { lastProjectFirst, NewChat } from './NewChat';
import { NewBot } from '../bot/NewBot';
import { NewProjectDialog, type ProjectMaker } from '../NewProjectDialog';
import { SideChat, sideChatItems, sideChats } from './SideChat';
import { setsUpPreview } from '../../../shared/botLead';
import { TaskStart } from './TaskStart';
import { useChatStep } from './useChatStep';
import { useChatList } from './useChatList';
import { useListFrame, useWindowWidth, type ListFrame } from './listFrame';
import type { ListWords } from './useListSteps';
import { Notice } from '../../parts/Notice';
import { Page } from '../../parts/Page';
import { Text } from '../../parts/Text';

/** Below this width a side chat takes the list's place. */
const LIST_AND_SIDE = 1_360;

/** The first step of the page of a new bot. */
export const ASK = 'ask';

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
  /** The main bot with the caret in its field, or a new chat where the person has none. */
  main?: true;
  /** The chat that shows; absent for a new one. */
  taskId?: string;
  sideChatId?: string;
  /** The page of a new bot: `ask`, or the purpose that was chosen there. */
  newBot?: string;
  /** What somebody was led to at a bot: words of its talk, or a note. */
  shows?: { words?: string; note?: string };
}

/**
 * Every chat of This computer in one place: the list beside the rail, the chat in its sheet and a
 * side chat in a second one. A chat of a task is the same one that the task's page shows.
 */
export function ChatsPage({ client, repositories, projects, agents, agentsReading, defaultSettings, place, onPlace, onOpenTask, onProject, onAgents, onBotSettings, onFind, onEffect, fallbackFocus }: {
  client: HostClient;
  /** Undefined until they are read. */
  repositories: readonly Repository[] | undefined;
  projects: ProjectMaker;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  defaultSettings: AgentExecutionSettings & { runtimeId: string };
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  onOpenTask(taskId: string, tab?: 'review' | 'preview'): void;
  /** Opens a project, and the agents of this computer. */
  onProject(repositoryId: string): void;
  onAgents(): void;
  onBotSettings(): void;
  onFind(): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const { value: entries, error, refresh } = useChatList(client);
  const nameOf = useCallback((id: string) => repositories?.find((repository) => repository.id === id)?.name, [repositories]);
  const kept = useRef<ChatRow[]>([]);
  const bots = useBotList(client, { agents, agentsReading, open: place.main ? undefined : place.taskId, onOpen: (taskId) => onPlace({ taskId }), onOpenTask, onChanged: () => onEffect({ kind: 'changed' }) });
  // The bots' own talks have their rows over the list, and both come together.
  const rows = useMemo(() => (entries && bots.read ? kept.current = keepRows(kept.current, entries.filter((entry) => !bots.talks.has(entry.taskId)).map((entry) => chatRow(entry, nameOf(entry.repositoryId)))) : undefined), [entries, nameOf, bots.read, bots.talks]);
  const { main } = bots;
  const bot = bots.bots.find(({ taskId }) => taskId === (place.main ? main : place.taskId));
  const readBots = bots.read;
  const { toField, talks } = bots;
  const go = useEffectEvent(onPlace);
  useEffect(() => {
    if (readBots) persistOpensOnChats(main !== undefined);
  }, [readBots, main]);
  useEffect(() => {
    if (!readBots) return;
    if (place.main) {
      if (main && !place.shows) toField();
      go(main ? { taskId: main, ...(place.shows ? { shows: place.shows } : {}) } : {});
    } else if (place.taskId && !bot && talks.has(place.taskId)) go({});
  }, [place, readBots, main, toField, bot, talks]);
  const names = useMemo(() => ({ tasks: entries ?? [], projects: (repositories ?? []).filter((repository) => !repository.noProject && repository.status === 'AVAILABLE') }), [entries, repositories]);
  const width = useWindowWidth();
  // Where the list stays beside a panel, the panel leaves it its room.
  const layout = useTaskSidePanelLayout(560 + (width >= LIST_AND_SIDE ? LIST_WIDTH.usual : 0));
  const beside = useBotBeside(bot?.state === 'ON' ? bot.id : undefined, { docked: layout.docked, led: Boolean(place.shows?.note) });
  // What the board shows of a task changes with its chat.
  const changed = async (work: Promise<unknown>) => {
    await work;
    await onEffect({ kind: 'changed' });
  };
  const { ops } = client;
  const frame = useListFrame({
    place: 'chats', rows, lead: bots.lead, ...(error ? { error } : {}), words: WORDS, open: bot?.taskId ?? place.taskId, ...(place.sideChatId ? { sideChatId: place.sideChatId } : {}),
    squeezed: Boolean((place.sideChatId || beside.view) && layout.docked) && width < LIST_AND_SIDE,
    places: (repositories?.filter((repository) => !repository.noProject).length ?? 0) > 1,
    host: {
      open: (taskId, sideChatId) => (taskId && !sideChatId && bots.opens(taskId)) || onPlace({ ...(taskId ? { taskId } : {}), ...(sideChatId ? { sideChatId } : {}) }),
      begin: () => onPlace({}),
      ...(main ? { beginBot: () => onPlace({ newBot: ASK }) } : {}),
      find: onFind,
      openTask: onOpenTask,
      rename: (taskId, title) => changed(ops.renameTask({ taskId, title })),
      pin: (taskIds, pinned, before) => ops.arrangeChats({ taskIds: [...taskIds], pinned, ...(before ? { before } : {}) }),
      mark: (taskId, read) => ops.updateChat({ taskId, read }),
      archive: (taskId) => changed(ops.transitionTask({ taskId, toPhase: 'ARCHIVED' })),
      restore: (taskId) => changed(ops.reopenTask({ taskId })),
      // The host refuses to remove a worktree that holds work which no commit has.
      remove: (taskId, worktree, ignoredFiles) => changed(ops.deleteTask({ taskId, removeWorktree: worktree, ...(worktree ? { ignoredFiles } : {}) })),
      ignoredFiles: (taskId) => ops.readIgnoredFiles({ taskId }),
      search: async (query) => (await ops.listChats({ query })).map((entry) => entry.taskId),
      refresh
    }
  });
  return <HostContext.Provider value={client}>
    {frame.list}
    {bot ? (
      <BotPage key={bot.id} client={client} bot={bot} beside={beside} layout={layout} shows={place.shows} strip={frame.strip} names={names} maker={projects} agents={agents} agentsReading={agentsReading} focusToken={bots.focusToken} onAsked={bots.onAsked}
        onOpen={(taskId) => onPlace({ taskId })} onOpenTask={onOpenTask} onProject={onProject} onAgents={onAgents} onFind={onFind} onNewBot={() => onPlace({ newBot: ASK })} onSettings={onBotSettings} onEffect={onEffect} fallbackFocus={fallbackFocus} />
    ) : place.main ? (
      <Page fills busy strip={frame.strip({ name: '' })}><Skeleton /></Page>
    ) : place.newBot ? (
      <Page width="form" headed strip={frame.strip({ name: 'New bot', shows: true })}>
        <NewBot client={client} step={place.newBot === ASK ? undefined : place.newBot} bots={bots.all} repositories={lastProjectFirst(repositories ?? [], client.facts)} onStep={(step) => onPlace({ newBot: step ?? ASK })} onMade={(taskId) => onPlace({ taskId })} />
      </Page>
    ) : place.taskId ? (
      <OpenChat key={place.taskId} client={client} taskId={place.taskId} leader={bots.leaderOf(place.taskId)} strip={frame.strip} repositoryName={nameOf} projects={projects} place={place} onPlace={onPlace} layout={layout}
        onOpenTask={onOpenTask} onEffect={onEffect} fallbackFocus={fallbackFocus} />
    ) : (
      <Page fills strip={frame.strip({ name: 'New chat' })}>
        <NewChat client={client} repositories={repositories} projects={projects} agents={agents} agentsReading={agentsReading} defaultSettings={defaultSettings} onStarted={(taskId) => onPlace({ taskId })} />
      </Page>
    )}
  </HostContext.Provider>;
}

function OpenChat({ client, taskId, leader, strip, repositoryName, projects, place, onPlace, layout, onOpenTask, onEffect, fallbackFocus }: {
  client: HostClient;
  taskId: string;
  leader: Leader | undefined;
  strip: ListFrame['strip'];
  repositoryName(id: string): string | undefined;
  projects: ProjectMaker;
  place: ChatsPlace;
  onPlace(place: ChatsPlace): void;
  layout: SheetLayout;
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
  const noProject = detail?.repository?.noProject === true;
  /** Where the project of this chat would go, while the person is asked for it. */
  const [making, setMaking] = useState<string>();
  const became = async () => {
    await read.refresh();
    await onEffect({ kind: 'changed' });
  };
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
    <SideChat detail={detail} host={chat} chatId={place.sideChatId} onChat={openSide} onClose={() => onPlace({ taskId })} docked={layout.docked} returnFocusRef={sideToggle} focusToken={1}
      answerStep={(answer) => <Button onPress={() => chat.place(taskId).append(quotedAnswer(answer))}>Add to my message</Button>} />
  ) : null;
  const led = useBotOnTask(client, taskId, leader, talk !== false, detail);
  const origin = detail?.chats.find((candidate) => candidate.id === taskId)?.cameFrom;
  return <LiveOutputContext.Provider value={read.live}>
    <Page fills busy={!detail && !read.error}
      strip={strip({
        name: task?.title ?? '', ...(task ? { repository: noProject ? NO_PROJECT : repositoryName(task.repositoryId) ?? '' } : {}),
        more: started && task && detail ? [
          { id: 'clear', label: 'Start the next message fresh', onSelect: () => act(chat?.update({ chatId: taskId, fresh: true })) },
          ...branchSteps(task, detail.runs, chat, act).map((item) => ({ ...item, separated: false })),
          ...(chat && sides.length ? [{ id: 'sides', label: 'Side chats', items: sideChatItems({ detail, host: chat, chatId: place.sideChatId, onChat: openSide, act }) }] : [])
        ] : [],
        end: task ? <>
          {step.error ? <Text role="note" tone="failed" live>{failureMessage(step.error, 'That did not work.')}</Text> : null}
          {talk ? (
            <Button state={step.state('task')} busy="Making a branch…" disabled={!started || Boolean(step.running)} onPress={() => void step.run(async () => {
              if (noProject) return setMaking(await projects.place());
              await client.ops.makeTalkTask({ taskId });
              await became();
            }, 'task')}>Make it a task</Button>
          ) : <Button onPress={() => onOpenTask(taskId)}>Open task</Button>}
          {started ? (
            <IconButton ref={sideToggle} icon="side-chat" label="Side chat" shortcut={shortcut('B', { shift: true })} opens={Boolean(place.sideChatId)} onPress={toggleSide} />
          ) : null}
        </> : null
      })}>
      {chat && detail && task ? (
        <ChatView detail={detail} chatId={taskId} host={chat} label={`Chat: ${task.title}`} seen autoFocus onSideChat={() => openSide(sides[0]?.id)}
          {...(origin ? { cameFrom: { title: origin.title, onOpen: () => onPlace({ taskId: origin.chatId }) } } : {})}
          {...(read.earlier ? { earlier: read.earlier } : {})} {...led}
          empty={talk ? undefined : <TaskStart task={task} attachments={detail.attachments} {...(chat.readAttachment ? { onReadAttachment: chat.readAttachment } : {})}
            {...(leader?.leads && setsUpPreview(detail, taskId) ? {} : { action: { label: 'Start work', busyLabel: 'Starting…', disabled: false, state: step.state('start'), onClick: () => void step.run(() => chat.writing!.send({
              chatId: taskId, id: crypto.randomUUID(), text: taskGoal(task), ...(task.initialAttachmentIds?.length ? { attachmentIds: task.initialAttachmentIds } : {})
            }), 'start') } })} />} />
      ) : read.error ? <Notice place="page">{read.error}</Notice> : <Skeleton><ChatSkeleton placeholder="Write a message" {...led.field} above={led.above} /></Skeleton>}
      {modal}
      <Presence>{making !== undefined && task ? (
        <NewProjectDialog maker={projects} place={making} title={task.title} taskId={taskId} onClose={() => setMaking(undefined)} onMade={() => {
          setMaking(undefined);
          void became();
        }} />
      ) : null}</Presence>
      <Presence key={String(layout.docked)}>{side && !layout.docked ? <FloatingPane>{side}</FloatingPane> : null}</Presence>
    </Page>
    <Presence key={String(layout.docked)}>{side && layout.docked ? (
      <DockedPane layout={layout} label="Side chat">{side}</DockedPane>
    ) : null}</Presence>
  </LiveOutputContext.Provider>;
}
