import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HostClient } from '../../api/hostClient';
import type { NoteSpread } from '../../../shared/host/operations/bots';
import type { BotLogEntry, BotNote, BotPage, BotRef, BotSaid, BotStep } from '../../../shared/bot';
import { botReferences, factsAt, type AnswerFacts } from '../../../shared/botReferences';
import { stepWords, turnLine } from '../../../shared/turnLine';
import { whoWorks } from '../../../shared/agentWords';
import type { RunRecord } from '../../../shared/contracts';
import type { ChatTurn } from '../../model/chat/chatThread';
import { askedAgainUntil } from '../../model/bot/botChat';
import { nameOfRef, rowOf } from '../../model/bot/botNames';
import { spreadLine } from '../../model/bot/botNotes';
import { formatClock, since } from '../../model/bot/botTime';
import { stageWords } from '../../model/bot/botWords';
import { StoryLine, StorySteps, type StoryStep } from '../../parts/Disclosure';
import { IconButton } from '../../parts/IconButton';
import { Line } from '../../parts/Line';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Menu } from '../../parts/Menu';
import { Presence } from '../../parts/presence';
import { Prose } from '../../parts/Prose';
import { Row } from '../../parts/Row';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { Turn, TurnEnd } from '../../parts/Thread';
import { AnswerMenu, Part, PersonMessage } from '../chat/ChatTurnView';
import { useChatContext, useHeld } from '../chat/chatContext';
import { useChatStep } from '../chat/useChatStep';
import { useClock } from '../chat/useClock';
import { HostContext } from '../hostContext';
import { useNotify } from '../NotifyContext';
import { useBotNotes } from './useBots';

/** What every turn in a bot's chat reads beside the chat's own records. */
export interface BotTalk {
  page: BotPage;
  log: readonly BotLogEntry[];
  facts: AnswerFacts;
  /** The projects of the bot. */
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** What it told the person in a turn, beside or in place of an answer. */
  told: readonly BotSaid[];
  /** The cards of the tasks that it showed, by the turn whose words they stand under. */
  cards: ReadonlyMap<string, ReactNode>;
  /** The answers that were written again in the person's letters, by their first turn; null while one is under way, and empty where the first one stays. */
  again: Readonly<Record<string, string | null>>;
  /** Opens what a link names, in the same place. */
  onOpen(ref: BotRef): void;
  /** The line of the turn that works came into sight, or left it. */
  onLineSeen(seen: boolean): void;
}

export const BotTalkContext = createContext<BotTalk | undefined>(undefined);

function useTalk(): BotTalk {
  const talk = useContext(BotTalkContext);
  if (!talk) throw new Error('A turn of a bot needs its talk.');
  return talk;
}

/** Words of the bot: what it names by an id stands there by its present name, and is a link. */
export function BotWords({ text, at, unfinished = false }: { text: string; /** When it was said. */ at?: string | undefined; unfinished?: boolean }) {
  const { page, facts, onOpen } = useTalk();
  const named = useMemo(() => botReferences(text, factsAt(facts, at), unfinished), [text, facts, at, unfinished]);
  const references = useMemo(() => named.links.map((ref) => {
    const row = ref.kind === 'TASK' ? rowOf(page, ref.id) : undefined;
    const now = Date.now();
    return { tip: row ? [stageWords(row, { bot: page.bot.name, now }), row.since && since(row.since, now)].filter(Boolean).join(', ') : undefined, onPress: () => onOpen(ref) };
  }), [named, page, onOpen]);
  return <Prose text={named.text} unfinished={unfinished} references={references} />;
}

/** One turn of a bot: the person's words, one line of what it did, and what it says. */
export function BotTurn({ turn, last }: { turn: ChatTurn; last: boolean }) {
  const { page, log, told, cards, again } = useTalk();
  const act = useChatStep();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const { run, message, failure } = turn;
  const rewritten = again[run.id];
  const own = turn.parts.filter((part) => part.kind === 'message');
  const written = own.flatMap((part) => (part.author === 'Agent' ? [part.text] : [])).join('\n');
  // Nobody reads words first that are then replaced: they wait until it is sure that they stay.
  const waitsForWords = useMayBeAskedAgain(run, written, page.bot.language) && rewritten === undefined;
  const held = !message?.wake && (rewritten === null || waitsForWords);
  const entry = log.find((candidate) => candidate.kind === 'TURN' && candidate.runId === run.id);
  const said = told.filter(({ runId }) => runId === run.id);
  // What it writes after the app woke it reaches nobody but by what it tells.
  const wakes = Boolean(message?.wake);
  const answer = wakes || held ? undefined : rewritten || turn.answer;
  const working = turn.working ?? (held ? { since: run.startedAt } : undefined);
  // A bot's chat has no plan and no steps of its agent: one line says what the bot did.
  const words = own.filter((part) => part.author === 'You' || (!wakes && !held && !rewritten));
  const speaks = words.some(({ author }) => author === 'Agent');
  const stopped = failure?.cause === 'STOPPED';
  return (
    <Turn id={run.id} agent={page.bot.name} asked={message && !message.wake ? <PersonMessage message={message} /> : null}
      end={answer && !working ? <Told text={answer} at={run.endedAt ?? run.startedAt} /> : null}
      onContextMenu={answer && !working ? (event) => {
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY });
      } : undefined}>
      {/* Without a step the first words take the place of "Thinking", on the same line. */}
      {entry?.steps?.length || (working && !speaks) || (stopped && !speaks) ? <BotLine steps={entry?.steps ?? NO_STEPS} stopped={stopped && !speaks} {...(working ? { since: working.since } : {})} /> : entry && !working && !entry.shows ? <StoryLine>{entry.words}</StoryLine> : null}
      {said.map(({ id, text, at }) => <BotWords key={id} text={text} at={at} />)}
      {said.length ? <Answers of={message?.wake?.taskIds ?? []} until={run.startedAt} /> : null}
      {words.map((part, index) => (part.author === 'Agent'
        ? <BotWords key={part.key} text={part.text} at={run.endedAt} unfinished={index === words.length - 1 && run.status !== 'COMPLETED'} />
        : <Part key={part.key} part={part} run={run} last={last} />))}
      {rewritten ? <BotWords text={rewritten} at={run.endedAt} /> : null}
      {stopped && speaks ? <Text block tone="quiet">Stopped</Text> : null}
      {/* Words that still come would push it down. */}
      {working ? null : <><Noted of={run.id} />{cards.get(run.id)}</>}
      <Presence>{menu ? <AnswerMenu turn={turn} at={menu} act={act} onClose={() => setMenu(undefined)} /> : null}</Presence>
    </Turn>
  );
}

const NO_STEPS: readonly BotStep[] = [];

/** What each agent said to the question that the bot answers here. Its chat has the rest. One that came after this turn began stands under the turn that has it. */
function Answers({ of, until }: { of: readonly string[]; until: string }) {
  const { page, onOpen } = useTalk();
  const answers = page.answers.filter(({ taskId, at }) => of.includes(taskId) && at <= until);
  return answers.length ? (
    <List label="What each agent said">{answers.map(({ taskId, use, words, at }) => (
      <Row key={taskId} whole name={whoWorks(use)} note={words} end={formatClock(at)} onPress={() => onOpen({ kind: 'TASK', id: taskId })} />
    ))}</List>
  ) : null;
}

/** What it kept or forgot in a turn, a note, a rule or a habit, for as long as the person can take that back here. */
function Noted({ of }: { of: string }) {
  const { log } = useTalk();
  const entries = log.filter(({ kind, runId, undo }) => kind === 'NOTE' && runId === of && undo !== undefined);
  return entries.length ? <NotedLines entries={entries} /> : null;
}

function NotedLines({ entries }: { entries: readonly BotLogEntry[] }) {
  const client = useContext(HostContext);
  const { value: notes, refresh } = useBotNotes(client);
  const act = useChatStep();
  if (!client || !notes) return null;
  const { ops } = client;
  return <>{entries.map((entry) => {
    const { seq, undo } = entry;
    if (undo?.kind === 'NOTE') {
      const note = notes.find(({ id }) => id === undo.id);
      // It was changed since, here or in Memory, so this is not what stands now.
      return note ? <NoteLine key={seq} client={client} entry={entry} note={note} onChanged={refresh} /> : null;
    }
    if (undo?.kind === 'FORGOTTEN') {
      return notes.some(({ id }) => id === undo.id) ? null
        : <KeptLine key={seq} entry={entry} onUndo={() => act(ops.restoreBotNote({ id: undo.id }).then(refresh), 'The note did not come back.')} />;
    }
    // The host leaves the way back out once a rule or a habit changed.
    return <KeptLine key={seq} entry={entry} onUndo={() => act(ops.undoBotChange({ seq }), 'It was not taken back.')} />;
  })}</>;
}

function KeptLine({ entry: { note, words }, more, onUndo }: { entry: BotLogEntry; more?: ReactNode; onUndo(): void }) {
  return <Line wraps><Text tone="quiet">{`${note}: ${words.replace(/\.$/u, '')}.`}</Text>{more ? <Text tone="quiet">{more}</Text> : null}<Text tone="quiet"><Link onPress={onUndo}>Undo</Link></Text></Line>;
}

/** A note about the person counts in every project, and one press lets it count in one alone. */
function NoteLine({ client: { ops }, entry, note, onChanged }: { client: HostClient; entry: BotLogEntry; note: BotNote; onChanged(): Promise<void> }) {
  const { page, projects } = useTalk();
  const act = useChatStep();
  const notify = useNotify();
  const said = (words: string, spread: NoteSpread) => spreadLine(words, spread, (taskId) => rowOf(page, taskId));
  const only = ({ id, name }: { id: string; name: string }) => act(ops.saveBotNote({ id: note.id, scope: 'PROJECT', repositoryId: id, text: note.text }).then(async (spread) => {
    await onChanged();
    notify(said(`This counts only in ${name} now`, spread), 'success', { label: 'Undo', onSelect: () => act(ops.restoreBotNote({ id: note.id }).then(onChanged), 'The note did not change back.') });
  }), 'The note was not changed.');
  const [first] = projects;
  return <KeptLine entry={entry}
    more={note.scope !== 'PERSON' || !first ? undefined : projects.length === 1 ? <Link onPress={() => only(first)}>Only {first.name}</Link>
      : <Menu look="word" align="start" label="Only in one project" trigger="Only in one project" items={projects.map((project) => ({ id: project.id, label: project.name, onSelect: () => only(project) }))} />}
    onUndo={() => act(ops.forgetBotNote({ id: note.id }).then((spread) => notify(said('Note forgotten', spread), 'success')).then(onChanged), 'The note was not forgotten.')} />;
}

/** Whether the app may still ask for these words once more, in the letters that the person writes. */
function useMayBeAskedAgain(run: RunRecord, words: string, language: string | undefined): boolean {
  const [now, setNow] = useState(() => Date.now());
  const until = askedAgainUntil(run, words, language);
  useEffect(() => {
    if (until === undefined || until === Infinity) return undefined;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  return until !== undefined && until > now;
}

/** Its time and Copy come with the pointer or the focus, in the room that stands under an answer anyway. */
function Told({ text, at }: { text: string; at: string }) {
  const { facts } = useTalk();
  return <TurnEnd last={false} acts={<><IconButton copies={() => botReferences(text, factsAt(facts, at)).text.replace(/\[([^\]]+)\]\(#ref-\d+\)/gu, '$1')} label="Copy the answer" /><Text role="note">{formatClock(at)}</Text></>} />;
}

/** Words of old turns, whose steps are gone, and what the bot told by itself. */
export function BotKept({ said }: { said: BotSaid }) {
  const { page } = useTalk();
  return <Turn id={said.id} agent={page.bot.name} end={<Told text={said.text} at={said.at} />}>{said.line ? <StoryLine>{said.line}</StoryLine> : null}<BotWords text={said.text} at={said.at} /></Turn>;
}

/** What the bot does and did in a turn, as one line of one height. It opens to the steps, also while it works. */
function BotLine({ steps, since: from, stopped = false }: { steps: readonly BotStep[]; since?: string; /** The person ended it. */ stopped?: boolean }) {
  const { page, facts, onOpen, onLineSeen } = useTalk();
  const [open, setOpen] = useState(false);
  const held = useHeld();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const works = from !== undefined;
  const nameOf = nameOfRef(facts);
  const read = turnLine(steps, nameOf, works);
  const line = useCalm(stopped ? { past: read.past ? `${read.past}, stopped` : 'Stopped' } : read, works);
  const clock = useClock(from ?? '');
  useEffect(() => {
    if (!works || !box.current || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => onLineSeen(entry!.isIntersecting));
    observer.observe(box.current);
    return () => {
      observer.disconnect();
      onLineSeen(true);
    };
  }, [works, onLineSeen]);
  const now = works ? line.now ?? (line.past ? undefined : 'Thinking') : undefined;
  const rows = steps.map((step): StoryStep => {
    const words = stepWords(step, nameOf);
    const about = step.about[0];
    const title = about && nameOf(about);
    return {
      key: `${step.at} ${step.act} ${JSON.stringify(step.about)}`, time: formatClock(step.at), note: step.note,
      words: linked(words.charAt(0).toUpperCase() + words.slice(1), title, about && (() => onOpen(about))),
      more: step.agent && step.state !== 'FAILED' && step.act === 'STARTED' ? `with ${whoWorks(step.agent)}` : undefined
    };
  });
  return (
    <Stack gap="items">
      <StoryLine box={box} label={rows.length ? `What ${page.bot.name} did, ${rows.length} ${rows.length === 1 ? 'step' : 'steps'}` : undefined} said={works ? undefined : line.past}
        now={now} end={works ? clock : undefined} open={open} controls={id}
        {...(rows.length ? { onPress: (press: HTMLElement) => held(press, () => setOpen(!open)) } : {})}>{line.past}</StoryLine>
      {open ? <StorySteps id={id} steps={rows} /> : null}
    </Stack>
  );
}

/** The name in a sentence as the way to the thing. */
function linked(words: string, name: string | undefined, onPress: (() => void) | undefined): ReactNode {
  const at = name && onPress ? words.indexOf(name) : -1;
  if (at < 0) return words;
  return <>{words.slice(0, at)}<Link onPress={onPress!}>{name}</Link>{words.slice(at + name!.length)}</>;
}

/** So often at most the line of a turn that works changes: what was faster stands in what is done right away. */
const CALM_MS = 500;

function useCalm<T extends object>(next: T, works: boolean): T {
  const key = JSON.stringify(next);
  const [shown, setShown] = useState({ key, value: next, at: 0 });
  useEffect(() => {
    if (shown.key === key) return undefined;
    const change = () => setShown({ key, value: next, at: performance.now() });
    const wait = works ? shown.at + CALM_MS - performance.now() : 0;
    if (wait <= 0) {
      change();
      return undefined;
    }
    const timer = window.setTimeout(change, wait);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, works, shown]);
  return works ? shown.value : next;
}
