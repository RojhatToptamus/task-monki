import { Fragment, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { BOT_ACTS, LOOK_PICTURES, type AwayFacts, type BotAct, type BotLogEntry, type BotPage, type BotPermission, type BotQuestion, type BotWork, type BotWorkRow, type LookPicture, type ShownTask } from '../../../shared/bot';
import { agentOf } from '../../../shared/agentWords';
import type { ChatPause } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';
import { ACT_WORDS, browserCard, isFinished, isOver, leadingAnswer, waitsItself, refusedCommand, resultLine, sinceThen, unseenLine, writerOf } from '../../model/bot/botChat';
import { formatClock } from '../../model/bot/botTime';
import { stageWords } from '../../model/bot/botWords';
import { agentsThat, type ModelChoice, otherAgentsModel, takesWork } from '../../model/chat/chatAgents';
import { capitalize, comingTime, listNames, pluralize, PROJECTS_NAMED } from '../../model/formatting';
import { failureMessage } from '../../model/failureMessage';
import { factLine } from '../../../shared/previewRun';
import { DESIGN_BROWSER } from '../../../shared/programs';
import { persistPreviewAgentOpen } from '../../model/workspaceLayout';
import { selectLatestCiRollup, selectLatestGitSnapshot, selectLatestPullRequest } from '../../model/selectors';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Checkbox, Checkboxes } from '../../parts/Checkbox';
import { Ask } from '../../parts/Composer';
import { Code, SyntaxCode } from '../../parts/Code';
import { StoryLine, StorySteps } from '../../parts/Disclosure';
import { Fact, Facts } from '../../parts/Facts';
import { PageShots, type ShotView } from '../../parts/Frame';
import { FactLine, Line } from '../../parts/Line';
import { List } from '../../parts/List';
import { Menu } from '../../parts/Menu';
import { Progress } from '../../parts/progress';
import { Quote } from '../../parts/Quote';
import { Row } from '../../parts/Row';
import { Segmented } from '../../parts/Segmented';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { TextField } from '../../parts/TextField';
import { useAction } from '../../parts/useAction';
import { useSyntaxLines } from '../../parts/useSyntaxLines';
import type { ChatAgents } from '../chat/chatHost';
import { useHeld } from '../chat/chatContext';
import { useChatStep } from '../chat/useChatStep';
import { quickKeys, useQuickAnswers } from '../chat/useQuickAnswers';
import { useDownloads } from '../useDownloads';
import { useHostTask } from '../useHostTask';
import { MergeStep } from './MergeStep';

/** So many answers of so few letters are buttons on the line of the question. More of them, or longer ones, are rows. */
const BUTTONS = { answers: 3, letters: 22 };

/** Something only the person can decide. The answer is one press or its number, and the bot's own one leads. */
export function QuestionCard({ question, note, later, titleOf, onAnswer, onSignIn, onLater }: {
  question: BotQuestion;
  note: string | undefined;
  /** How many others wait behind this one. */
  later: number;
  titleOf(taskId: string): string | undefined;
  onAnswer(answer: { index: number; taskIds?: string[] }): Promise<unknown>;
  onSignIn?: ((agent: string) => void) | undefined;
  onLater(until: string): Promise<unknown>;
}) {
  const step = useAction<string>();
  const { answers, sides, words } = question;
  /** Of the question about the open tasks: those that the person picks instead of all. */
  const [picked, setPicked] = useState<readonly string[]>();
  const tasks = (question.about?.openTaskIds ?? []).flatMap((id) => { const title = titleOf(id); return title === undefined ? [] : [{ value: id, label: title }]; });
  const lead = leadingAnswer(question);
  const inOrder = [lead, ...answers.map((_, index) => index).filter((index) => index !== lead)].flatMap((index) => (answers[index] === undefined ? [] : [{ label: answers[index], index }]));
  const rows = answers.length > BUTTONS.answers || answers.some((label) => label.length > BUTTONS.letters);
  const ask = useRef<HTMLElement>(null);
  const answer = (index: number) => {
    const does = question.then?.[index];
    // The sign-in is no answer yet: the card stays until the agent is back.
    if (does?.do === 'SIGN_IN') onSignIn?.(does.agent);
    else void step.run(() => onAnswer({ index }), String(index));
  };
  useQuickAnswers(ask, picked || step.running ? 0 : inOrder.length, (at) => answer(inOrder[at]!.index));
  const failed = step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'The answer was not taken.')}</Text> : null;
  if (picked) return (
    <Ask title="Which ones should I look after?" steps={[
      <Button key="main" look="main" state={step.state('picked')} disabled={!picked.length || Boolean(step.running)} onPress={() => void step.run(() => onAnswer({ index: 0, taskIds: [...picked] }), 'picked')}>{picked.length ? `Look after ${picked.length}` : 'Look after them'}</Button>,
      <Button key="back" disabled={Boolean(step.running)} onPress={() => setPicked(undefined)}>Back</Button>
    ]}>
      <Checkboxes whole label="Open tasks" finds="Find a task" disabled={Boolean(step.running)} options={tasks} chosen={picked} onChange={setPicked} />
      {failed}
    </Ask>
  );
  const command = question.about?.step?.request?.command;
  const said = noteWith(later, note);
  return (
    <Ask ref={ask} title={words} note={command ? null : said} steps={answers.length ? [
      ...(rows ? [] : inOrder.slice(0, 1).map(({ label, index }, at) => <Button key={index} look="main" shortcut={quickKeys(at)!} state={step.state(String(index))} disabled={Boolean(step.running)} onPress={() => answer(index)}>{label}</Button>)),
      tasks.length > 1 ? <Button key="choose" disabled={Boolean(step.running)} onPress={() => setPicked(tasks.map(({ value }) => value))}>Choose…</Button> : null,
      ...(rows ? [] : inOrder.slice(1).map(({ label, index }, at) => <Button key={index} shortcut={quickKeys(at + 1)!} state={step.state(String(index))} disabled={Boolean(step.running)} onPress={() => answer(index)}>{label}</Button>).reverse()),
      waitsItself(question) ? null : (
        <Menu key="later" look="step" trigger="Later" label="Ask me later" side="top" items={laterTimes(new Date()).map(({ label, at }) => ({ id: label, label, onSelect: () => void step.run(() => onLater(at), 'later') }))} />
      )
    ] : null}>
      {command ? <><Code label="Command">{command}</Code>{said}</> : null}
      {sides?.length ? <Facts wraps>{sides.map((side) => <Fact key={side.title} label={side.title}>{side.words}</Fact>)}</Facts> : null}
      {rows ? <List label="Answers">{inOrder.map(({ label, index }, at) => <Row key={index} whole name={label} end={quickKeys(at)} disabled={Boolean(step.running)} onPress={() => answer(index)} />)}</List> : null}
      {failed}
    </Ask>
  );
}

/** What stands under the title of a card that asks. How many come after it is a line of its own. */
function noteWith(later: number, note?: string): ReactNode {
  const lines = [note, later ? `${pluralize(later, 'more question')} after this.` : undefined].filter(Boolean);
  return lines.length ? <Stack gap="lines">{lines.map((line) => <Text key={line} role="note">{line}</Text>)}</Stack> : null;
}

/** The browser that looks at pages, which is the one of Designs: its size and Download, how far it is, or why it ended. The bot looks by itself once it is there. */
export function BrowserCard({ question, later, onDownload, onNotNow }: { question: BotQuestion; later: number; onDownload(): Promise<unknown>; onNotNow(): Promise<unknown> }) {
  const step = useAction<'download' | 'later' | 'cancel'>();
  const downloads = useDownloads();
  const { title, note, percent, failed } = browserCard(question, downloads?.states[DESIGN_BROWSER]);
  const error = step.error ? failureMessage(step.error, 'The download did not start.') : undefined;
  return (
    <Ask title={title} note={error || failed ? <Text role="note" tone="failed" live="now">{error ?? note}</Text> : noteWith(later, note)} steps={percent === undefined ? [
      <Button key="download" look="main" state={step.state('download')} disabled={Boolean(step.running)} onPress={() => void step.run(onDownload, 'download')}>{failed ? 'Try again' : 'Download'}</Button>,
      <Button key="later" state={step.state('later')} disabled={Boolean(step.running)} onPress={() => void step.run(onNotNow, 'later')}>Not now</Button>
    ] : downloads && percent < 100 ? [
      <Button key="cancel" state={step.state('cancel')} busy="Canceling…" onPress={() => void step.run(() => downloads.store.cancel(DESIGN_BROWSER), 'cancel')}>Cancel</Button>
    ] : null}>
      {percent === undefined ? null : <Progress label="Browser download progress" percent={percent} />}
    </Ask>
  );
}

/** The project's preview: to set one up, or to start the one that it has. The yes to a start is for all that stands on the card, and for nothing else. */
export function PreviewCard({ question, later, onYes, onNo }: { question: BotQuestion; later: number; onYes(index: number): Promise<unknown>; onNo(): Promise<unknown> }) {
  const step = useAction<'yes' | 'always' | 'no'>();
  const { answers, answer, words, lines, about } = question;
  const preview = about?.preview?.step === 'START' ? about.preview : undefined;
  const failed = step.error ? failureMessage(step.error, 'It did not work.') : preview?.failed;
  const starts = preview !== undefined && answer !== undefined;
  const once = answers.length - 1;
  return (
    <Ask title={words} note={noteWith(later, lines)} steps={[
      <Button key="yes" look="main" state={starts ? { busy: true, pending: true } : step.state('yes')} busy={preview ? 'Starting…' : undefined} disabled={Boolean(step.running)} onPress={() => void step.run(() => onYes(once), 'yes')}>{failed ? 'Try again' : answers[once]}</Button>,
      once > 1 && !starts && !failed ? <Button key="always" state={step.state('always')} disabled={Boolean(step.running)} onPress={() => void step.run(() => onYes(1), 'always')}>{answers[1]}</Button> : null,
      <Button key="no" state={step.state('no')} disabled={Boolean(step.running)} onPress={() => void step.run(onNo, 'no')}>{starts ? 'Cancel' : answers[0]}</Button>
    ]}>
      {failed ? <Text role="note" tone="failed" live="now" block>{failed}</Text> : null}
      {preview ? <Facts wraps>{preview.runs.map(({ name, words: runs, code, facts }, index) => <Fact key={`${name} ${index}`} label={name} note={factLine(facts) || undefined}>{code ? <Text role="code">{runs}</Text> : runs}</Fact>)}</Facts> : null}
    </Ask>
  );
}

/** When a question can come back. */
export function laterTimes(now: Date): Array<{ label: string; at: string }> {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
  return [
    { label: 'In an hour', at: new Date(now.getTime() + 3_600_000).toISOString() },
    ...(now.getHours() < 18 ? [{ label: 'This evening', at: at(0, 19) }] : []),
    { label: 'Tomorrow morning', at: at(1, 9) }
  ];
}

/** What the bot may do while the person is away, for how long and where. Nothing is given but what stands on the card. */
export function PermissionCard({ page, permission, later, projects, onAllow, onNothing }: {
  page: BotPage;
  later: number;
  permission: BotPermission;
  projects: ReadonlyArray<{ id: string; name: string }>;
  onAllow(given: { acts: BotAct[]; repositoryIds: string[]; endsAt: string }): Promise<unknown>;
  onNothing(): Promise<unknown>;
}) {
  // What it does without asking anyway, or what has nothing to do here, is no question.
  const { acts: open, onlyKnown, fullAccess, withoutChecks } : AwayFacts = page.away ?? { acts: [...BOT_ACTS], onlyKnown: [], fullAccess: 0, withoutChecks: [] };
  const [chosenActs, setActs] = useState<readonly BotAct[]>(permission.acts);
  // Who may merge a change may push it, so that box holds with the other.
  const acts = open.filter((act) => chosenActs.includes(act) || (act === 'PUSH' && chosenActs.includes('MERGE')));
  const [chosen, setChosen] = useState<readonly string[]>(permission.repositoryIds);
  const [ends, setEnds] = useState(() => permission.endsAt ?? nextMornings(new Date())[1]!);
  const step = useAction<'allow' | 'nothing'>();
  const names = projects.filter(({ id }) => chosen.includes(id)).map(({ name }) => name);
  const unchecked = projects.filter(({ id }) => chosen.includes(id) && withoutChecks.includes(id)).map(({ name }) => name);
  // A reviewer would take the words of an issue for the person's, so such work gets none.
  const known = capitalize(listNames([...onlyKnown.map((agent) => agentOf(agent)), 'work not from your words alone'], onlyKnown.length + 1));
  const until = comingTime(ends);
  const turn = <T,>(all: readonly T[], one: T) => (all.includes(one) ? all.filter((other) => other !== one) : [...all, one]);
  return (
    <Ask title="What can I do while you’re away?" note={noteWith(later)} steps={[
      <Button key="allow" look="main" state={step.state('allow')} disabled={!acts.length || !chosen.length || Boolean(step.running)} onPress={() => void step.run(() => onAllow({ acts: [...acts], repositoryIds: [...chosen], endsAt: ends }), 'allow')}>{`Allow until ${until}`}</Button>,
      <Button key="nothing" state={step.state('nothing')} disabled={Boolean(step.running)} onPress={() => void step.run(onNothing, 'nothing')}>Nothing</Button>
    ]}>
      <Stack gap="items">{open.map((act) => <Checkbox key={act} label={ACT_WORDS[act]} checked={acts.includes(act)} disabled={act === 'PUSH' && chosenActs.includes('MERGE')} onChange={() => setActs(turn(chosenActs, act))}
        note={act === 'APPROVE' ? `${known} only ${onlyKnown.length ? 'get' : 'gets'} commands you’ve approved before.` : act === 'MERGE' && unchecked.length ? `${listNames(unchecked, unchecked.length)} ${unchecked.length === 1 ? 'has' : 'have'} no checks, so merges there wait for you.` : undefined} />)}</Stack>
      <Text role="note">
        In <Menu look="word" align="start" closeOnSelect={false} label="Projects" trigger={names.length ? listNames(names, PROJECTS_NAMED) : 'no project'} items={projects.map(({ id, name }) => ({ id, label: name, pressed: chosen.includes(id), onSelect: () => setChosen(turn(chosen, id)) }))} />
        {' '}until <Menu look="word" align="start" selection="single" label="Until" trigger={until} items={nextMornings(new Date()).map((at) => ({ id: at, label: comingTime(at), pressed: at === ends, onSelect: () => setEnds(at) }))} />
      </Text>
      <Text block role="note">Leave the computer open and plugged in.{fullAccess ? ` ${pluralize(fullAccess, 'task')} ${fullAccess === 1 ? 'has' : 'have'} full access and ${fullAccess === 1 ? 'asks' : 'ask'} nobody.` : ''}</Text>
      {step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'Nothing was allowed.')}</Text> : null}
    </Ask>
  );
}

/** The next 07:00, 09:00 and 12:00. */
function nextMornings(now: Date): string[] {
  return [7, 9, 12].map((hour) => {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour);
    if (at <= now) at.setDate(at.getDate() + 1);
    return at.toISOString();
  });
}

/** The bot's own agent cannot speak now: when it is back, or how, and who can speak in its place. */
export function VoiceCard({ pause, agents, page, runtimeId, onWait, onTalkThrough, onSignIn }: {
  pause: ChatPause;
  agents: ChatAgents | undefined;
  page: BotPage;
  runtimeId: string;
  onWait(): void;
  onTalkThrough(choice: ModelChoice): void;
  onSignIn?: (() => void) | undefined;
}) {
  const agent = agentOf(pause.runtimeId ?? runtimeId);
  const other = agents && otherAgentsModel(agentsThat(agents, 'BOT'), pause.runtimeId ?? runtimeId);
  const talk = `Talk through ${other ? agentOf(other.runtimeId) : ''}`;
  const signedOut = pause.cause === 'SIGNED_OUT';
  const waiting = page.work.now.filter((row) => row.stage === 'LIMIT' && row.use.agent === (pause.runtimeId ?? runtimeId)).length;
  return signedOut ? (
    <Ask title={`${agent} is signed out`} note={<Text role="note">Your message goes out as soon as you’re signed in.</Text>} steps={[
      onSignIn ? <Button key="sign-in" look="main" onPress={onSignIn}>Sign in</Button> : null,
      other ? <Button key="talk" onPress={() => onTalkThrough(other)}>{talk}</Button> : null
    ]} />
  ) : (
    <Ask title={pause.until ? `${agent} is back at ${comingTime(pause.until)}` : `${agent} is at its limit`}
      note={waiting ? <Text role="note">{`${pluralize(waiting, 'task')} ${waiting === 1 ? 'waits' : 'wait'} for ${agent}.`}</Text> : null} steps={other ? [<Button key="talk" look="main" onPress={() => onTalkThrough(other)}>{talk}</Button>, <Button key="wait" onPress={onWait}>Wait</Button>] : null} />
  );
}

/** Whether any connected agent can speak for a bot. */
export function hasVoice(agents: ChatAgents): boolean {
  const able = agentsThat(agents, 'BOT');
  return able.runtimes.some(({ preflight }) => takesWork(able, preflight.runtime.id));
}

/** A finished change: what the app saw of it, what an agent only claims, and the step that is left. */
export function ResultCard({ client, bot, row, claims = [], lines, project, noBrowser, asksForPreview = false, onOpenTask, fallbackFocus }: {
  client: HostClient;
  /** The name of the bot that leads it. */
  bot: string;
  row: BotWorkRow;
  claims?: ShownTask['claims'] | undefined;
  lines?: ShownTask['lines'] | undefined;
  project: string | undefined;
  /** Nothing of the app can look here, so the person's own look leads. */
  noBrowser?: true | undefined;
  /** The card at the field offers to set up its preview, so this one does not. */
  asksForPreview?: boolean;
  onOpenTask(taskId: string, tab?: 'review' | 'preview'): void;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const { content } = useHostTask(client, row.taskId);
  const detail = content?.kind === 'FULL' ? content.detail : undefined;
  const hasPreview = useHasPreview(client, row.taskId, detail && selectLatestGitSnapshot(detail, detail.task)?.id);
  const trying = useAction<'try'>();
  const shotsId = useId();
  const [pagePath, setPagePath] = useState<string>();
  const [view, setView] = useState('After');
  // It opens at its last size, so it comes with its facts.
  if (!detail || hasPreview === undefined) return null;
  const { task } = detail;
  const pull = selectLatestPullRequest(detail, task);
  const checks = selectLatestCiRollup(detail, task);
  const git = selectLatestGitSnapshot(detail, task);
  const gate = task.projection.agentReview;
  // One that came to no verdict read nothing.
  const review = gate?.result ? detail.runs.find(({ id }) => id === gate.runId) : undefined;
  const files = git ? git.committedDiffFileCount + git.workingDiffFileCount : 0;
  const unseen = row.unseen !== undefined;
  // Then the look at the page is what is left, and stands beside what says so.
  // A look at a page that still changes would be for nothing.
  const wantsLook = unseen && isFinished(row) && !isOver(row) && !row.collides;
  const shown = row.seen?.find(({ path }) => path === pagePath) ?? row.seen?.[0];
  const views = shown ? shotViews(client, row.taskId, shown) : [];
  const pages = shown ? <Menu look="step" align="start" selection="single" label="Page" trigger={shown.path} items={row.seen!.map(({ path }) => ({ id: path, label: path, pressed: path === shown.path, onSelect: () => setPagePath(path) }))} /> : null;
  // Pictures say more of a page than its code. Lines of a change that moved since say nothing true any more.
  const code = !shown && lines && lines.change === row.change ? lines : undefined;
  const { ops } = client;
  const tryIt = async () => {
    const tried = await ops.tryTask({ taskId: row.taskId, ...(shown ? { path: shown.path } : {}) });
    if ('waits' in tried) {
      // The page of the task says what is missing, and asks for the approval where that is all.
      await ops.startApplicationPreview({ taskId: row.taskId }).catch(() => undefined);
      onOpenTask(row.taskId, 'preview');
    // Else its card stands above the field now, and the page opens after the yes.
    } else if ('url' in tried && !tried.opened) window.open(tried.url, '_blank', 'noopener,noreferrer');
  };
  const look = wantsLook ? 'main' as const : 'plain' as const;
  const page: ReactNode = isOver(row) ? null : hasPreview ? <Button key="try" look={look} state={trying.state('try')} busy="Starting…" onPress={() => void trying.run(tryIt, 'try')}>{wantsLook ? 'Look at it' : 'Try it'}</Button>
    : (shown || unseen) && !asksForPreview ? <Button key="setup" look={look} onPress={() => { persistPreviewAgentOpen(true); onOpenTask(row.taskId, 'preview'); }}>Set up preview</Button> : null;
  const merge: ReactNode = pull && row.stage === 'CAN_MERGE' ? <MergeStep key="merge" client={client} taskId={row.taskId} look={wantsLook ? 'plain' : 'main'} fallbackFocus={fallbackFocus} {...(row.alone ? { alone: true } : {})} /> : null;
  const open: ReactNode = <Button key="open" look={!isOver(row) && !wantsLook && !merge ? 'main' : 'plain'} onPress={() => (unseen || !files ? onOpenTask(row.taskId) : onOpenTask(row.taskId, 'review'))}>{unseen || !files ? 'Open task' : `See ${files === 1 ? 'the file' : files === 2 ? 'both files' : `all ${files} files`}`}</Button>;
  return (
    <Card place={shown ? <FactLine facts={[project, ...(row.seen!.length > 1 ? [pages] : [shown.path])]} /> : code ? <FactLine facts={[project, code.path]} /> : project} state={shown ? <Segmented label={shown.path} value={view} options={views} panel={shotsId} onChange={setView} /> : null} title={row.title} steps={wantsLook ? [open, merge] : merge ? [merge, page, open] : [open, page]}>
      {shown ? <PageShots id={shotsId} label={shown.path} views={views} value={view} onChange={setView} /> : null}
      {code ? <CodeLines {...code} /> : null}
      {wantsLook ? <Line end={page}><Text role="note">{unseenLine(bot, row.unseen!, noBrowser)}</Text></Line> : null}
      <Text role="note">{resultLine(row, {
        ...(checks ? { checks: { passed: checks.passingCount, failed: checks.failingCount, waiting: checks.pendingCount } } : {}), wrote: writerOf(detail.runs, row.taskId) ?? row.use,
        ...(review ? { reviewer: { agent: review.runtimeId, ...(review.requestedSettings?.model ? { model: review.requestedSettings.model } : {}) } } : {}),
        open: task.projection.agentReview?.result?.findings.length ?? 0
      }, stageWords(row, { bot, now: Date.now() }))}</Text>
      {claims.map(({ from, words }) => <Quote key={`${from} ${words}`} from={`${agentOf(from)} says, not verified`}>{words}</Quote>)}
      {trying.error ? <Text role="note" tone="failed" live="now">{failureMessage(trying.error, 'The page did not open.')}</Text> : null}
    </Card>
  );
}

function CodeLines({ path, text }: { path: string; text: string }) {
  const lines = useMemo(() => text.split('\n'), [text]);
  const tokens = useSyntaxLines(path, lines);
  return <Code whole label={`Lines of ${path}`}>{lines.map((line, index) => <Fragment key={index}>{index ? '\n' : ''}<SyntaxCode text={line} {...(tokens?.[index] ? { tokens: tokens[index] } : {})} /></Fragment>)}</Code>;
}

/** Whether the task has a preview that could start; undefined until it is known. It is asked again as the change moves. */
function useHasPreview(client: HostClient, taskId: string, change: string | undefined): boolean | undefined {
  const [has, setHas] = useState<boolean>();
  const read = useEffectEvent(() => client.ops.getApplicationPreview({ taskId }));
  useEffect(() => {
    let wanted = true;
    void read().then(({ hasConfigurationFile }) => hasConfigurationFile, () => false).then((now) => { if (wanted) setHas(now); });
    return () => { wanted = false; };
  }, [taskId, change]);
  return has;
}

type SeenPage = NonNullable<BotWorkRow['seen']>[number];
const VIEWS: ReadonlyArray<{ label: string; shows: readonly LookPicture[] }> = [
  { label: 'After', shows: ['WIDE_LIGHT'] }, { label: 'Before', shows: ['BEFORE'] }, { label: 'Phone', shows: ['PHONE_LIGHT', 'PHONE_DARK'] }, { label: 'Dark', shows: ['WIDE_DARK'] }
];

/** The views of one page as the bot saw it: the new one first, and the one from before one press away. */
function shotViews({ ops }: HostClient, taskId: string, { pictures }: SeenPage): ShotView[] {
  return VIEWS.flatMap(({ label, shows }) => {
    const shots = shows.flatMap((of) => {
      const id = pictures[LOOK_PICTURES.indexOf(of)];
      const size = of.startsWith('PHONE') ? { width: 390, height: 844 } : { width: 1280, height: 800 };
      return id ? [{ id, ...size, read: () => ops.readBotLook({ taskId, picture: id }).then(({ bytes }) => bytes) }] : [];
    });
    return shots.length ? [{ value: label, label, shots }] : [];
  });
}

/** What went on while nobody was there: a row for each thing that the person can still change, and one line for the rest. */
export function SinceThen({ client, log, from, work }: { client: HostClient; log: readonly BotLogEntry[]; from: string; work: BotWork }) {
  const act = useChatStep();
  const held = useHeld();
  const id = useId();
  const [shown, setShown] = useState(false);
  const { change, rest } = sinceThen(log, from, new Set([...work.needs, ...work.now, ...work.next].map(({ taskId }) => taskId)));
  const { ops } = client;
  if (!change.length && !rest.length) return null;
  const count = pluralize(rest.length, 'update');
  return (
    <Stack>
      {change.length ? (
        <List label="What you can still change">{change.map((entry) => {
          const command = refusedCommand(entry);
          return command ? <Row key={entry.seq} whole name={<>Refused <Text role="code">{command}</Text></>} note={entry.note}
            steps={<Button onPress={() => act(ops.allowRefused({ taskId: entry.taskId!, command }), 'It was not allowed.')}>Allow it</Button>} />
            : <Decision key={entry.seq} entry={entry} onChange={(to) => ops.changeBotDecision({ seq: entry.seq, to })} />;
        })}</List>
      ) : null}
      {rest.length ? <Stack gap="items">
        <StoryLine label={`${shown ? 'Hide' : 'Show'} ${count}`} open={shown} controls={id} onPress={(press) => held(press, () => setShown(!shown))}>{`${count} since ${formatClock(from)}`}</StoryLine>
        {shown ? <StorySteps id={id} steps={rest.map((entry) => ({ key: String(entry.seq), time: formatClock(entry.at), words: entry.words.replaceAll('`', ''), note: !entry.changed ? entry.note : entry.kind === 'REFUSED' ? 'You allowed it' : entry.kind === 'NOTE' ? 'You took it back' : `You changed it: ${entry.changed.to}` }))} /> : null}
      </Stack> : null}
    </Stack>
  );
}

/** What opens at the end of the chat would lie behind the field. */
const showRow = (row: HTMLElement | null) => row?.scrollIntoView?.({ block: 'center' });

/** Something that the bot decided by itself. Another way is one press, or the person's own words, and becomes their message. */
function Decision({ entry, onChange }: { entry: BotLogEntry; onChange(to: string): Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const step = useAction<string>();
  const busy = Boolean(step.running);
  const own = words.trim();
  const change = (to: string, key: string) => void step.run(() => onChange(to), key);
  return (
    <Row ref={open ? showRow : undefined} whole name={entry.words} note={`I decided this at ${formatClock(entry.at)}`} steps={<Button others={['Close']} label={`${open ? 'Close' : 'Change'}: ${entry.words}`} opens={open} onPress={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</Button>}>
      {open ? <Stack gap="items">
        {entry.or?.length ? <Line wraps>{entry.or.map((to) => <Button key={to} state={step.state(to)} disabled={busy} onPress={() => change(to, to)}>{to}</Button>)}</Line> : null}
        <Line end={<Button state={step.state('own')} disabled={!own || busy} onPress={() => change(own, 'own')}>Use this</Button>}>
          <TextField label="Something else" placeholder="Something else" value={words} onChange={setWords} maxLength={400} disabled={busy} starts={!entry.or?.length}
            onKeyDown={(event) => { if (event.key === 'Enter' && own && !event.nativeEvent.isComposing) { event.preventDefault(); change(own, 'own'); } }} />
        </Line>
        {step.error ? <Text role="note" tone="failed" live="now">{failureMessage(step.error, 'The decision was not changed.')}</Text> : null}
      </Stack> : null}
    </Row>
  );
}
