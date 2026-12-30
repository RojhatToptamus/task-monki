import type { ChatMessage } from '../../../shared/chat';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { botHasProject, isAsked, type BotRef, type BotSaid, type BotSummary } from '../../../shared/bot';
import { runningOf, stoppedOf } from '../../../shared/botWork';
import { agentOf } from '../../../shared/agentWords';
import { insteadOf } from '../../../shared/botSteps';
import { doingWords } from '../../../shared/turnLine';
import { isPersonsWord, isTurnUnderWay } from '../../../shared/chat';
import type { RunRecord, TaskDetailSnapshot } from '../../../shared/contracts';
import { failureWords, turnFailure } from '../../../shared/turnFailure';
import type { HostClient } from '../../api/hostClient';
import { askedNote, askedNow, lapsedLine, listsFrom, presenceHere, presenceSaid, readyUnder, shownCards, writtenAgain } from '../../model/bot/botChat';
import { answerFacts, nameOfRef, rowOf } from '../../model/bot/botNames';
import { comingTime, pluralize } from '../../model/formatting';
import { keepSame } from '../../model/keepSame';
import { persistPreviewAgentOpen } from '../../model/workspaceLayout';
import { withModel } from '../../model/chat/chatAgents';
import { Bubble } from '../../parts/Bubble';
import { Button } from '../../parts/Button';
import { Perch, useCharacterReady, type CharacterHandle } from '../../parts/Character';
import { StoryLine } from '../../parts/Disclosure';
import { Link } from '../../parts/Link';
import type { MenuItem } from '../../parts/Menu';
import { Notice } from '../../parts/Notice';
import { Page } from '../../parts/Page';
import { DockedPane, FloatingPane, type SheetLayout } from '../../parts/Pane';
import { Presence } from '../../parts/presence';
import { Skeleton } from '../../parts/Skeleton';
import { ThreadBlock } from '../../parts/Thread';
import { pieces } from '../../parts/piece';
import type { ChatAgents, ChatHost } from '../chat/chatHost';
import { Note } from '../chat/ChatTurnView';
import { ChatView, type ChatViewHandle } from '../chat/ChatView';
import type { ListFrame } from '../chat/listFrame';
import { useChatStep } from '../chat/useChatStep';
import type { ReadingPlace } from '../chat/useThreadScroll';
import { useNotify } from '../NotifyContext';
import { useLeaving, useWriting, type WritingPlace } from '../chat/writing';
import { LiveOutputContext } from '../liveOutputContext';
import type { ProjectMaker } from '../NewProjectDialog';
import { useHostTask, type EarlierTurns, type HostTask } from '../useHostTask';
import { useOpenConnections } from '../useConnections';
import { useTaskActions, type TaskPageEffect } from '../useTaskActions';
import { MergeSeveral } from './BotMergeCard';
import { BrowserCard, hasVoice, PermissionCard, PreviewCard, QuestionCard, ResultCard, SinceThen, VoiceCard } from './BotChatCards';
import { BotKept, BotTalkContext, BotTurn } from './BotChatTurn';
import { BotAgents } from './BotAgents';
import { BotAllowed } from './BotAllowed';
import { BotFirst } from './BotFirst';
import { BotGoals } from './BotGoals';
import { BotMemory } from './BotMemory';
import { BOT_VIEWS, botViewTab, BotDoor, BotPanel, type BotBeside, type BotView } from './BotPanel';
import { useBotPage, type BotReading } from './useBots';

export interface BotNamesSources {
  tasks: ReadonlyArray<{ taskId: string; title: string; repositoryId: string }>;
  projects: ReadonlyArray<{ id: string; name: string }>;
}

/** Where the person read in the chat of each bot, for as long as the window is open. */
const places = new Map<string, ReadingPlace>();
function placeOf(botId: string): ReadingPlace {
  const place = places.get(botId) ?? {};
  places.set(botId, place);
  return place;
}

interface BotPageProps {
  client: HostClient;
  bot: BotSummary;
  strip: ListFrame['strip'];
  names: BotNamesSources;
  maker: ProjectMaker;
  agents: ChatAgents | undefined;
  agentsReading: boolean;
  /** Told as another question stands above the field, or was just answered there, so the list does not ask it again. */
  onAsked(taskId: string | undefined, answered: boolean): void;
  /** Counts the presses that go to the field. */
  focusToken: number;
  onOpen(taskId: string): void;
  onOpenTask(taskId: string, tab?: 'review' | 'preview'): void;
  onProject(repositoryId: string): void;
  onAgents(): void;
  onFind(): void;
  /** What stands beside the chat, and where it has room. */
  beside: BotBeside;
  layout: SheetLayout;
  /** What somebody was led to: words of the talk, or a note. */
  shows: { words?: string; note?: string } | undefined;
  onNewBot(): void;
  onSettings(): void;
  onEffect(effect: TaskPageEffect): void | Promise<void>;
  fallbackFocus: RefObject<HTMLElement | null>;
}

/** So long the page waits for the first words of a bot that was just started. */
const FIRST_WORDS_MS = 30_000;

/** A bot's own page: before its first day the one card that starts it, and from then on its talk and what it holds. */
export function BotPage(props: BotPageProps) {
  const { client, bot, strip } = props;
  const reading = useBotPage(client, bot.id);
  const act = useChatStep();
  const notify = useNotify();
  const view = useRef<ChatViewHandle>(null);
  const read = reading.value;
  // Read here, also under the first card: then the talk takes its place in one frame, and the character goes over.
  const task = useHostTask(client, bot.taskId);
  const drawn = useCharacterReady(bot.character);
  const { shows, beside, layout } = props;
  const { view: shown, last } = beside;
  const door = useRef<HTMLButtonElement>(null);
  const shut = useRef<HTMLButtonElement>(null);
  /** Where the focus goes once the panel came or went: the step that was pressed goes with it. */
  const next = useRef<'door' | 'view'>(undefined);
  const turn = (view: BotView | undefined, focus?: 'door' | 'view') => {
    next.current = focus;
    beside.show(view);
  };
  useEffect(() => {
    if (next.current === 'door') (shown ? shut : door).current?.focus({ preventScroll: true });
    else if (next.current === 'view' && shown) document.getElementById(botViewTab(shown))?.focus({ preventScroll: true });
    next.current = undefined;
  }, [shown]);
  const show = useEffectEvent(beside.show);
  useEffect(() => { if (shows?.note) show('memory'); }, [shows]);
  const on = (read?.page.bot.state ?? bot.state) === 'ON';
  const onPanelKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!on || !(event.metaKey || event.ctrlKey) || event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'b') return;
    event.preventDefault();
    turn(shown ? undefined : last);
  });
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => onPanelKey(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const [began, setBegan] = useState(false);
  useEffect(() => {
    if (!began) return undefined;
    const timer = window.setTimeout(() => setBegan(false), FIRST_WORDS_MS);
    return () => window.clearTimeout(timer);
  }, [began]);
  const voice = props.agentsReading || !props.agents || hasVoice(props.agents);
  if (!on || (began && !task.content && !task.error)) {
    const named = strip({ name: bot.name });
    return !read || !drawn ? <Page width="card" busy={!reading.error} strip={named}>{reading.error ? <Notice place="page">{reading.error}</Notice> : <Skeleton />}</Page> : <BotFirst key="first" strip={named} client={client} page={read.page} voice={voice} agents={props.agents} projects={props.names.projects} maker={props.maker} onAgents={props.onAgents} onConnect={props.onAgents}
      onStarted={(starts) => { setBegan(starts); return reading.refresh(); }} />;
  }
  const permission = read?.page.permission;
  const { ops } = client;
  const failed = reading.error ?? task.error;
  const talk = read && drawn && task.content?.kind === 'FULL' ? { read, detail: task.content.detail } : undefined;
  const more: MenuItem[] = [
    { id: 'find', label: 'Find in this chat', onSelect: () => view.current?.find() },
    { id: 'fresh', label: 'Start fresh', onSelect: () => act(ops.updateChat({ taskId: bot.taskId, chatId: bot.taskId, fresh: true })) },
    { id: 'stop', label: 'Stop all', separated: true, onSelect: () => act(ops.stopAll({ botId: bot.id }).then(({ working }) => {
      const [first] = working;
      // Its program runs other chats of the person too, so only they can end it.
      if (first) notify(`${pluralize(working.length, 'agent')} ${working.length === 1 ? 'does' : 'do'} not stop.`, 'error', { label: 'Open task', onSelect: () => props.onOpenTask(first) });
    }), 'The tasks were not stopped.') },
    { id: 'new', label: 'New bot…', separated: true, onSelect: props.onNewBot },
    { id: 'settings', label: 'Settings', onSelect: props.onSettings }
  ];
  const close = () => turn(undefined, 'door');
  const panel = shown ? (
    <BotPanel name={bot.name} view={shown} docked={layout.docked} door={door} shut={shut} onView={turn} onClose={close}>
      {!read ? failed ? <Notice>{failed}</Notice> : <Skeleton />
        : shown === 'agents' ? <BotAgents client={client} page={read.page} agents={props.agents} names={props.names} />
          : shown === 'memory' ? <BotMemory key={shows?.note} client={client} page={read.page} names={props.names} open={shows?.note} />
            : <BotGoals client={client} page={read.page} names={props.names} onOpen={props.onOpen} />}
    </BotPanel>
  ) : null;
  return <>
    <Page key="talk" fills busy={!talk && !failed} strip={strip({
      name: bot.name, more, end: permission?.endsAt ? <BotAllowed client={client} permission={{ ...permission, endsAt: permission.endsAt }} projects={props.names.projects} onEnded={reading.refresh} />
        : read && !permission ? <Button onPress={() => act(ops.askForAway({ botId: bot.id }), 'The card could not be made.')}>Going away…</Button> : null,
      door: shown && layout.docked ? null : <BotDoor ref={door} open={Boolean(shown)} onPress={() => (shown ? close() : turn(last, 'door'))} />
    })}
      over={<Presence key={String(layout.docked)}>{panel && !layout.docked ? <FloatingPane>{panel}</FloatingPane> : null}</Presence>}>
      {talk ? <BotTalkView {...props} {...talk} task={task} began={began} view={view} refresh={reading.refresh} onBeside={shown ? undefined : (next) => turn(next, 'view')} />
        // The field comes with the character on it.
        : failed ? <Notice place="page">{failed}</Notice> : <Skeleton />}
    </Page>
    <Presence key={String(layout.docked)}>{panel && layout.docked ? (
      <DockedPane layout={layout} label={`the panel of ${bot.name}`}>{panel}</DockedPane>
    ) : null}</Presence>
  </>;
}

const onNetwork = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};
export const useOnline = () => useSyncExternalStore(onNetwork, () => navigator.onLine, () => true);

function BotTalkView({ client, bot, names, shows: ledTo, agents, read, task, detail, refresh, began, view, focusToken, onAsked, onOpen, onOpenTask, onProject, onEffect, fallbackFocus, onBeside }: BotPageProps & { onBeside: ((view: BotView) => void) | undefined; read: BotReading; task: HostTask; detail: TaskDetailSnapshot; began: boolean; refresh(): Promise<void>; view: RefObject<ChatViewHandle | null> }) {
  const { page, log } = read;
  const { said, earlier } = useOldWords(client, bot.id, read.said);
  const { ops } = client;
  const { taskId } = bot;
  const { chat: own, modal } = useTaskActions(client, taskId, { read: task, detail, onEffect, fallbackFocus, covered: false });
  const act = useChatStep();
  const character = useRef<CharacterHandle>(null);
  const online = useOnline();
  const connect = useOpenConnections();
  const facts = useMemo(() => answerFacts(page, names), [page, names]);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [waits, setWaits] = useState<string>();
  const [lineSeen, setLineSeen] = useState(true);
  /** The person goes through what is ready one at a time. */
  const [oneByOne, setOneByOne] = useState(false);

  const words = ledTo?.words;
  const drawn = Boolean(detail);
  useEffect(() => { if (words && drawn) view.current?.find(words); }, [words, drawn, view]);

  const theirs = detail.chatMessages.filter(({ chatId, wake }) => chatId === taskId && !wake).reduce<ChatMessage | undefined>((last, message) => (!last || message.createdAt > last.createdAt ? message : last), undefined);
  const asked = askedNow(page, Date.now(), answered, theirs && { from: theirs.createdAt, to: detail.runs.find(({ id }) => id === theirs.runId)?.endedAt });
  const { question, permission } = asked;
  const setsUp = !permission && question?.about?.preview?.step === 'SET_UP' ? question.about.preview.repositoryId : undefined;
  // One that was just answered is still in what was read last.
  const askedTask = (question ?? page.questions.find(({ id }) => answered.has(id)))?.taskId;
  const pressed = !question;
  useEffect(() => { onAsked(askedTask, pressed); return () => onAsked(undefined, false); }, [askedTask, pressed, onAsked]);

  /** The card goes at once, and comes back if the answer was not taken. */
  const settle = async (id: string, work: Promise<unknown>) => {
    character.current?.nudge();
    setAnswered((known) => new Set([...known, id]));
    view.current?.focus();
    try {
      await work;
      await refresh();
    } catch (caught) {
      setAnswered((known) => new Set([...known].filter((other) => other !== id)));
      throw caught;
    }
  };
  const host = useMemo<ChatHost | undefined>(() => {
    if (!own?.writing) return own;
    const { writing } = own;
    return {
      ...own, writing: {
        ...writing,
        // The body answers before any agent does.
        send: (message) => {
          character.current?.nudge();
          return writing.send(message);
        }
      }
    };
  }, [own]);

  const lastRun = detail.runs.filter((run) => run.chatId === taskId).reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined);
  // The last turn that said something. One that the app opened can end without a word, and what it did is told by the list.
  // The person changed a decision there with a press, and has the list still before them.
  const changes = new Set(log.flatMap(({ words, changed, kind }) => (kind === 'DECIDED' && changed ? [insteadOf(words, changed.to)] : [])));
  const opened = new Set(detail.chatMessages.flatMap(({ wake, text, runId }) => (wake || changes.has(text) ? [runId] : [])));
  // A wake whose agent could not start leaves a turn without a message, and hid what happened before it.
  const personTurns = new Set(detail.chatMessages.flatMap(({ runId, chatId }) => (runId && chatId === taskId && !opened.has(runId) ? [runId] : [])));
  const spoke = detail.runs.filter((run) => run.chatId === taskId && (personTurns.has(run.id) || said.some(({ runId }) => runId === run.id)))
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined);
  // Where the person left: with the answer to their last words, or as they said what the bot can do meanwhile.
  const left = [...detail.chatMessages.flatMap(({ chatId, runId, createdAt }) => (opened.has(runId) || chatId !== taskId ? [] : [detail.runs.find(({ id }) => id === runId)?.endedAt ?? createdAt])),
    ...log.flatMap(({ kind, at }) => (kind === 'PERMISSION' ? [at] : []))].sort().at(-1);
  const place = own?.place(taskId);
  const sent = useSent(place, detail.chatMessages);
  const rewritten = useRef<Record<string, string | null>>({});
  const again = rewritten.current = keepSame(rewritten.current, writtenAgain(detail.runs, detail.chatMessages, Date.now()));
  const comes = began && !lastRun;
  const runs = comes || Boolean(lastRun && isTurnUnderWay(lastRun.status)) || Object.values(again).includes(null);
  const chat = detail.chats.find(({ id }) => id === taskId);
  const pause = chat?.pause && ['LIMIT', 'SIGNED_OUT'].includes(chat.pause.cause) && waits !== chat.pause.at ? chat.pause : undefined;
  // It is stored, and its turn begins in a moment.
  const goesOut = online && !chat?.pause && detail.chatMessages.some((message) => message.chatId === taskId && message.state === 'WAITING' && !message.held);
  const works = runs || goesOut;
  const held = Boolean(detail.chatMessages.some((message) => message.chatId === taskId && message.state === 'WAITING'));
  const failure = !works && !pause && lastRun ? turnFailure(lastRun) : undefined;
  const lastWords = detail.chatMessages.filter((message) => message.runId === lastRun?.id && !message.wake && !message.joined).at(-1);

  const open = useCallback((ref: BotRef) => {
    if (ref.kind === 'PULL_REQUEST') onProject(ref.repositoryId);
    else if (ref.kind === 'TASK') onOpen(ref.id);
    else onProject(ref.id);
  }, [onOpen, onProject]);
  const shown = useMemo(() => shownCards(log, page, detail.runs), [log, page, detail.runs]);
  // Those of one project that can go in now are one decision, also where turns showed some of them.
  const together = useMemo(() => {
    const ready = page.work.needs.filter((row) => !row.asks && row.stage === 'CAN_MERGE' && !row.alone);
    return oneByOne ? [] : ready.map(({ repositoryId }) => ready.filter((row) => row.repositoryId === repositoryId)).find((rows) => rows.length > 1) ?? [];
  }, [page.work.needs, oneByOne]);
  // It stands where the last of them became ready. A turn that said nothing shows nowhere, and one that runs has no cards yet.
  const under = readyUnder(together, detail.runs.filter((run) => run.chatId === taskId && !isTurnUnderWay(run.status) && (personTurns.has(run.id) || shown.has(run.id) || said.some(({ runId }) => runId === run.id)))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt)));
  const several = useMemo(() => (together.length ? (
    <MergeSeveral key="several" client={client} rows={together} project={names.projects.find(({ id }) => id === together[0]!.repositoryId)?.name} onOpenTask={onOpenTask} onOneByOne={() => setOneByOne(true)} fallbackFocus={fallbackFocus} />
  ) : null), [together, client, names.projects, onOpenTask, fallbackFocus]);
  const results = useMemo(() => new Map([...shown].map(([runId, tasks]) => [runId, tasks.map(({ row, claims, lines }) => (
    <ResultCard key={row.taskId} client={client} bot={bot.name} row={row} claims={claims} lines={lines} project={names.projects.find(({ id }) => id === row.repositoryId)?.name} noBrowser={page.noBrowser} asksForPreview={setsUp === row.repositoryId} onOpenTask={onOpenTask} fallbackFocus={fallbackFocus} />
  ))])), [shown, client, bot.name, page.noBrowser, setsUp, names.projects, onOpenTask, fallbackFocus]);
  const cards = useMemo(() => (under ? new Map([...results, [under, [...results.get(under) ?? [], several]]]) : results), [results, under, several]);
  const talk = useMemo(() => ({ page, log, facts, projects: names.projects.filter(({ id }) => botHasProject(page.bot, id)), again, told: said, cards, onOpen: open, onLineSeen: setLineSeen }), [page, log, facts, again, said, cards, open, names.projects]);
  const showing = [...shown.keys()].join(' ');
  const shows = useMemo(() => new Set(showing.split(' ')), [showing]);
  const ways = useMemo(() => ({ Turn: BotTurn, Kept: BotKept, name: bot.name, place: placeOf(bot.id), said, shows, began: comes || sent.length > 0 }), [bot.id, bot.name, said, shows, comes, sent.length]);

  useNewRow(page.work.now.map((row) => row.taskId), character);
  useDone(page.work.today.length, character);

  if (!host) return null;

  const card = permission ? (
    <PermissionCard key={permission.id} page={page} permission={permission} later={asked.later} projects={names.projects}
      onAllow={(given) => settle(permission.id, ops.giveBotPermission({ id: permission.id, ...given }))} onNothing={() => settle(permission.id, ops.takeBackBotPermission({ id: permission.id }))} />
  ) : pause ? (
    <VoiceCard key={pause.at} pause={pause} agents={agents} page={page} runtimeId={lastRun?.runtimeId ?? detail.task.runtimeId} onWait={() => setWaits(pause.at)} onSignIn={own?.signIn}
      onTalkThrough={(choice) => act(host.update({ chatId: taskId, settings: withModel(agents!, { ...chat?.settings, runtimeId: detail.task.runtimeId }, choice) }).then(() => host.writing?.resume(taskId)))} />
  ) : question?.kind === 'BROWSER' ? (
    <BrowserCard key={question.id} question={question} later={asked.later} onDownload={() => ops.answerBotQuestion({ id: question.id, index: 1 })} onNotNow={() => settle(question.id, ops.answerBotQuestion({ id: question.id, index: 0 }))} />
  ) : question?.kind === 'PREVIEW' ? (
    <PreviewCard key={question.id} question={question} later={asked.later} onNo={() => settle(question.id, ops.answerBotQuestion({ id: question.id, index: 0 }))}
      onYes={(index) => ops.answerBotQuestion({ id: question.id, index }).then(({ opens }) => {
        if (!opens) return;
        persistPreviewAgentOpen(true);
        onOpenTask(opens, 'preview');
      })} />
  ) : question ? (
    <QuestionCard key={question.id} question={question} later={asked.later} note={askedNote(question, (id) => rowOf(page, id)?.title)} titleOf={(id) => names.tasks.find((task) => task.taskId === id)?.title}
      onAnswer={(answer) => settle(question.id, ops.answerBotQuestion({ id: question.id, ...answer }))} onSignIn={connect} onLater={(until) => settle(question.id, ops.putOffQuestion({ id: question.id, until }))} />
  ) : undefined;
  const now = works && !lineSeen ? doingWords(log.find((entry) => entry.runId === lastRun?.id)?.steps ?? [], nameOfRef(facts)) : undefined;
  const agent = agentOf(lastRun?.runtimeId ?? detail.task.runtimeId);
  const stopped = stoppedOf(page.work);
  const says: [ReactNode, ReactNode?] | undefined = !online ? [`You’re offline.${held ? ' Your message goes out when you’re back.' : ''}`]
    : pause && held ? ['Your message is waiting']
      // The same words would be refused again.
      : failure?.cause === 'BLOCKED' && lastWords ? [failureWords(failure, agent, { time: comingTime }).words, <Button key="edit" onPress={() => host.place(taskId).append(lastWords.text)}>Edit</Button>]
      : failure && failure.cause !== 'STOPPED' && lastWords ? [`${agent} stopped halfway. Your message is safe`, <Button key="again" onPress={() => act(host.writing!.send({ chatId: taskId, id: crypto.randomUUID(), text: lastWords.text }), 'The message was not sent.')}>Send again</Button>]
        : now ? [now.charAt(0).toUpperCase() + now.slice(1), <Link key="down" onPress={() => view.current?.toEnd()}>Show</Link>]
          : page.bot.breakUntil && !works ? [`Taking a break until ${comingTime(page.bot.breakUntil)}`, <Button key="on" onPress={() => act(ops.goOnNow({ botId: bot.id }), 'It did not go on.')}>Continue now</Button>]
            : stopped.length && !works ? [`${pluralize(stopped.length, 'task')} stopped`, <Button key="stopped" onPress={() => act(ops.continueStopped({ botId: bot.id }), 'They do not go on.')}>Continue</Button>] : undefined;
  // One thing at a time: the others wait in the list. One that a turn showed has its card there.
  const inTurns = new Set([...shown.values()].flatMap((tasks) => tasks.map(({ taskId: id }) => id)));
  const result = page.work.needs.find((row) => !row.asks && ['CAN_MERGE', 'READY'].includes(row.stage) && !inTurns.has(row.taskId));
  const allowed = page.permission?.endsAt && !permission ? `Allowed until ${comingTime(page.permission.endsAt)}. Good night.` : undefined;
  // It stands until the person writes again, or gives another one.
  const lapsed = page.lapsed && !page.permission && !detail.chatMessages.some((message) => message.chatId === taskId && isPersonsWord(message) && message.createdAt > page.lapsed!.endedAt) ? lapsedLine(page.lapsed, page.work.needs.map(({ title }) => title)) : undefined;
  // What the app says to the bot shows nowhere, so it does not count.
  const quiet = !works && !detail.chatMessages.some((message) => message.chatId === taskId && !message.wake) && !said.length;
  return (
    <LiveOutputContext.Provider value={task.live}><BotTalkContext.Provider value={talk}>
      <ChatView detail={detail} chatId={taskId} host={host} label={`Chat with ${bot.name}`} seen autoFocus focusToken={focusToken} handle={view} bot={ways}
        {...(task.earlier ?? earlier ? { earlier: task.earlier ?? earlier } : {})}
        field={{ label: `Message to ${bot.name}`, placeholder: `Write to ${bot.name}` }}
        after={<>
          {sent.map(({ id, text }) => <ThreadBlock key={id}><Bubble acts={null}>{text}</Bubble></ThreadBlock>)}
          {comes || ((sent.length || goesOut) && !runs) ? <ThreadBlock><StoryLine now="Thinking" /></ThreadBlock> : null}
          {lapsed ? <ThreadBlock><Note>{lapsed}</Note></ThreadBlock> : null}
          {works || sent.length ? null : <ThreadBlock><SinceThen client={client} log={log} work={page.work} from={listsFrom(spoke, { wakes: opened.has(spoke?.id), left }) ?? said.at(-1)?.at ?? page.bot.createdAt} /></ThreadBlock>}
          {several ? under ? null : <ThreadBlock>{several}</ThreadBlock>
            : result ? <ThreadBlock key={result.taskId}><ResultCard client={client} bot={bot.name} row={result} project={names.projects.find(({ id }) => id === result.repositoryId)?.name} noBrowser={page.noBrowser} asksForPreview={setsUp === result.repositoryId} onOpenTask={onOpenTask} fallbackFocus={fallbackFocus} /></ThreadBlock> : null}
          {allowed ? <ThreadBlock><Note>{allowed}</Note></ThreadBlock> : null}
        </>}
        above={<BotPerch bot={bot} place={host.place(taskId)} handle={character} large={quiet && !comes && !sent.length && !card} running={runningOf(page.work)} words={says?.[0]} step={says?.[1]}
          doors={onBeside ? BOT_VIEWS.map(({ value, label }) => <Button key={value} onPress={() => onBeside(value)}>{label}</Button>) : null}
          on={card?.key ?? undefined} moment={{ page, works, asks: Boolean(card) && !pause && !(question && !permission && !isAsked(question)), online }} />}
        asks={card} />
      {modal}
    </BotTalkContext.Provider></LiveOutputContext.Provider>
  );
}

/** The newest words that no turn holds, and page by page those before them. */
function useOldWords(client: HostClient, botId: string, newest: readonly BotSaid[]): { said: readonly BotSaid[]; earlier?: EarlierTurns } {
  const [older, setOlder] = useState<readonly BotSaid[]>([]);
  const [state, setState] = useState<'more' | 'loading' | 'failed' | 'all'>('more');
  const said = useMemo(() => [...older, ...newest.filter(({ id }) => !older.some((known) => known.id === id))], [older, newest]);
  const first = said[0]?.afterOrder;
  const onLoad = () => {
    if (state === 'loading' || first === undefined) return;
    setState('loading');
    client.ops.listBotSaid({ botId, before: first }).then((page) => {
      const fresh = page.filter(({ id }) => !said.some((known) => known.id === id));
      setOlder([...fresh, ...said]);
      setState(fresh.length ? 'more' : 'all');
    }, () => setState('failed'));
  };
  return { said, ...(first && state !== 'all' ? { earlier: { loading: state === 'loading', ...(state === 'failed' ? { failed: true as const } : {}), onLoad } } : {}) };
}

/** What the person sent and the host has not stored yet: it stands in the chat from the press on. */
function useSent(place: WritingPlace | undefined, stored: readonly { id: string }[] | undefined): readonly { id: string; text: string }[] {
  const sending = useSyncExternalStore(place?.subscribe ?? never, () => place?.read().sending ?? NONE, () => NONE);
  return stored ? sending.filter(({ id }) => !stored.some((message) => message.id === id)) : NONE;
}
const NONE: readonly { id: string; text: string }[] = [];
const never = () => () => undefined;

/** The bot at its field: it hears the person write, and the first letter wakes it. */
function BotPerch({ bot, place, handle, large, running, moment, words, step, doors, on }: {
  bot: BotSummary;
  place: WritingPlace;
  handle: RefObject<CharacterHandle | null>;
  large: boolean;
  running: number;
  moment: Omit<Parameters<typeof presenceHere>[0], 'typing'>;
  words: ReactNode;
  step: ReactNode;
  /** The ways into its panel, in words. */
  doors: ReactNode;
  /** What asks under it. */
  on: string | undefined;
}) {
  const { text } = useWriting(place);
  const leaves = useLeaving(place).sending.length > 0;
  const small = useSyncExternalStore(onSize, () => window.innerWidth < 1_000, () => false);
  const state = presenceHere({ ...moment, works: moment.works || leaves, typing: Boolean(text.trim()) });
  useEffect(() => {
    if (!text) return;
    const field = document.activeElement?.closest(pieces('chat-field'))?.getBoundingClientRect();
    // Its eyes go with the words over the field.
    if (field) handle.current?.lookAt(field.left + Math.min(1, (text.length - text.lastIndexOf('\n')) / 80) * field.width, field.top + field.height / 2);
  }, [text, handle]);
  return (
    <Perch id={bot.id} kind={bot.character === 'none' ? undefined : bot.character} body={large ? (small ? 120 : 152) : 32} state={state} running={running} label={presenceSaid(bot.name, state)} handle={handle} words={words} step={step} doors={large ? null : doors} on={on} />
  );
}

const onSize = (changed: () => void) => {
  window.addEventListener('resize', changed);
  return () => window.removeEventListener('resize', changed);
};

/** A task that starts opens its row in the list, and the character looks there. */
function useNewRow(ids: readonly string[], character: RefObject<CharacterHandle | null>): void {
  const known = useRef(ids);
  const key = ids.join(' ');
  useEffect(() => {
    const fresh = key.split(' ').find((id) => id && !known.current.includes(id));
    known.current = key.split(' ');
    if (!fresh) return undefined;
    const timer = window.setTimeout(() => {
      const row = document.querySelector(`[data-row="${CSS.escape(fresh)}"]`)?.getBoundingClientRect();
      if (row) character.current?.lookAt(row.left + row.width / 2, row.top + row.height / 2);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [key, character]);
}

function useDone(count: number, character: RefObject<CharacterHandle | null>): void {
  const known = useRef(count);
  useEffect(() => {
    if (count > known.current) character.current?.celebrate();
    known.current = count;
  }, [count, character]);
}
