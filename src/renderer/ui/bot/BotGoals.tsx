import { useEffect, useId, useState } from 'react';
import type { BotGoal, BotPage, BotWorkRow } from '../../../shared/bot';
import { whoWorks } from '../../../shared/agentWords';
import type { HostClient } from '../../api/hostClient';
import { comingUp, goalMarks, goalShort, goalStands, goalTarget, goalValue, goalWork, largeGoal, longAgo } from '../../model/bot/botGoals';
import type { NameSources } from '../../model/bot/botNames';
import { stageWords } from '../../model/bot/botWords';
import { Button } from '../../parts/Button';
import { Empty } from '../../parts/Empty';
import { Line } from '../../parts/Line';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Menu } from '../../parts/Menu';
import { Presence } from '../../parts/presence';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { Trend } from '../../parts/Trend';
import { useNotify } from '../NotifyContext';
import { useChatStep } from '../chat/useChatStep';
import { GoalDialog } from './GoalDialog';
import { useMinute } from './useMinute';

/** What a bot looks after: one goal large, with its number over time and the tasks that moved it, the others in a line each, and what comes next. */
export function BotGoals({ client, page, names, onOpen }: {
  client: HostClient;
  page: BotPage;
  names: NameSources;
  onOpen(taskId: string): void;
}) {
  const { bot, goals, work, promises } = page;
  const { ops } = client;
  const now = useMinute();
  const act = useChatStep();
  const notify = useNotify();
  const [chosen, setChosen] = useState<string>();
  const [idea, setIdea] = useState<string>();
  const [edited, setEdited] = useState<BotGoal | 'new'>();
  const large = largeGoal(goals, chosen);
  const titleOf = (id: string) => names.tasks.find(({ taskId }) => taskId === id)?.title;
  const turn = (goal: BotGoal, state: Exclude<BotGoal['state'], 'PROPOSED'>) => ops.updateBotGoal({ id: goal.id, state });
  const goOn = (goal: BotGoal) => act(turn(goal, 'ACTIVE'), 'It does not go on.');
  const steps = (goal: BotGoal) => (
    <Menu label={`Steps for ${goal.title}`} side="bottom" items={[
      { id: 'edit', label: 'Edit…', onSelect: () => setEdited(goal) },
      goal.state === 'ACTIVE' ? { id: 'pause', label: 'Pause', onSelect: () => act(turn(goal, 'PAUSED'), 'It was not paused.') } : { id: 'on', label: 'Continue', onSelect: () => goOn(goal) },
      { id: 'end', label: 'End this goal', separated: true, onSelect: () => act(turn(goal, 'ENDED').then(() => notify('Goal ended.', 'success', { label: 'Undo', onSelect: () => { if (goal.state !== 'PROPOSED') act(turn(goal, goal.state), 'It could not be brought back.'); } })), 'It was not ended.') }
    ]} />
  );
  const held = goals.filter(({ state }) => state === 'ACTIVE').length >= 10 ? '10 goals at most. Pause or end one' : undefined;
  const create = <Button icon="plus" held={held} onPress={() => setEdited('new')}>New goal</Button>;
  const coming = comingUp(promises, now);
  return <>
    {large ? (
      <Section title={<Words>{large.title}</Words>} steps={steps(large)}>
        <Large goal={large} bot={bot.name} work={goalWork(large, work)} now={now} titleOf={titleOf} onOpen={onOpen} onContinue={() => goOn(large)} />
        <Idea client={client} goal={large} />
      </Section>
    ) : coming.length ? <Section title="No goals yet" steps={create}>{null}</Section> : null}
    {goals.length > 1 ? (
      <Section label="More goals"><Section title="Other goals" steps={create}>
        <List label="Other goals">{goals.filter((goal) => goal !== large).map((goal) => (
          <Row key={goal.id} ref={idea === goal.id ? showRow : undefined} whole name={<Words>{goal.title}</Words>} label={goal.title} note={goal.values.length || goal.state !== 'ACTIVE' ? undefined : goalStands(goal, bot.name, now)} onPress={() => setChosen(goal.id)}
            end={goal.values.length > 1 ? <><Trend label={numbers(goal, now)} values={goal.values} /><Text role="body">{goalShort(goal)}</Text></> : goalShort(goal) ? <Text role="body" tone="quiet">{goalShort(goal)}</Text> : undefined}
            steps={goal.proposal && goal.state === 'ACTIVE' ? <Button others={['Hide idea']} opens={idea === goal.id} onPress={() => setIdea(idea === goal.id ? undefined : goal.id)}>{idea === goal.id ? 'Hide idea' : 'See idea'}</Button> : goal.state === 'PAUSED' ? <Button label={`Continue ${goal.title}`} onPress={() => goOn(goal)}>Continue</Button> : undefined}>
            {idea === goal.id ? <Idea client={client} goal={goal} /> : null}
          </Row>
        ))}</List>
      </Section></Section>
    ) : goals.length ? <Line>{create}</Line> : null}
    {coming.length ? <Coming coming={coming} onRemove={(id) => act(ops.dropBotPromise({ id }), 'It was not removed.')} /> : null}
    {!goals.length && !coming.length ? <Empty action={create}>No goals yet</Empty> : null}
    <Presence>{edited ? <GoalDialog client={client} bot={bot} projects={names.projects} {...(edited === 'new' ? {} : { goal: edited })} onClose={() => setEdited(undefined)} onSaved={(goal) => { setChosen(goal.id); setEdited(undefined); }} /> : null}</Presence>
  </>;
}

/** What opens under a row can lie below what is seen. */
const showRow = (row: HTMLElement | null) => row?.scrollIntoView?.({ block: 'nearest' });

/** A sentence of the person, whose code stands as code. */
const Words = ({ children }: { children: string }) => <>{children.split('`').map((part, index) => (index % 2 ? <Text key={index} role="code">{part}</Text> : part))}</>;

/** The numbers of a goal for a screen reader. */
function numbers(goal: BotGoal, now: number): string {
  const [first, last] = [goal.values[0]!, goal.values.at(-1)!];
  return [`${goalValue(goal, last.value)} now`, goal.values.length > 1 ? `${goalValue(goal, first.value)} ${longAgo(first.at, now, 'earlier today')}` : '', goal.target ? `the goal is ${goalTarget(goal)}` : ''].filter(Boolean).join(', ');
}

/** Where a goal stands: the number now and before, its line, and who works on it. */
function Large({ goal, bot, work, now, titleOf, onOpen, onContinue }: {
  goal: BotGoal;
  bot: string;
  work: ReturnType<typeof goalWork>;
  now: number;
  titleOf(taskId: string): string | undefined;
  onOpen(taskId: string): void;
  onContinue(): void;
}) {
  const [first, newest, target] = [goal.values[0], goal.values.at(-1), goalTarget(goal)];
  const [several, setSeveral] = useState<{ goalId: string; taskIds: string[] }>();
  const shown = several?.goalId === goal.id ? several.taskIds : undefined;
  return <Stack gap="items">
    {newest || target ? <Line wraps>
      {newest ? <Text role="figure">{goalValue(goal, newest.value)}</Text> : null}
      {target ? <Text tone="quiet">Goal: {target}</Text> : null}
      {newest && first && first !== newest ? <Text tone="quiet">{goalValue(goal, first.value)} {longAgo(first.at, now, 'earlier today')}</Text> : null}
    </Line> : null}
    {newest ? <Trend label={numbers(goal, now)} values={goal.values} target={goal.target?.value}
      points={goalMarks(goal, titleOf).map(({ taskIds, ...mark }) => ({ ...mark, onPress: () => (taskIds.length === 1 ? onOpen(taskIds[0]!) : setSeveral(shown ? undefined : { goalId: goal.id, taskIds })) }))} /> : null}
    {shown ? <List label="Merged together">{shown.map((id) => <Row key={id} name={titleOf(id)} onPress={() => onOpen(id)} />)}</List> : null}
    <Text>{work ? <WorkOn row={work} bot={bot} now={now} onOpen={onOpen} /> : <>{`${goalStands(goal, bot, now)}.`}{goal.state === 'PAUSED' ? <> <Link onPress={onContinue}>Continue</Link></> : null}</>}</Text>
  </Stack>;
}

/** Who works for the goal, or in the words of the list where its task stands. */
function WorkOn({ row, bot, now, onOpen }: { row: BotWorkRow; bot: string; now: number; onOpen(taskId: string): void }) {
  const task = <Link onPress={() => onOpen(row.taskId)}>{row.title}</Link>;
  if (row.running || row.stage === 'WAITS_FOR_TASK') return <>{whoWorks(row.use)} is on {task}{row.running ? ' now.' : ' next.'}</>;
  return <>{task}. {stageWords(row, { bot, now }).replace(/([^.?!])$/u, '$1.')}</>;
}

/** What the bot would do next for a goal, which waits for a word of the person. */
function Idea({ client, goal }: { client: HostClient; goal: BotGoal }) {
  const act = useChatStep();
  const { proposal } = goal;
  if (!proposal || goal.state !== 'ACTIVE') return null;
  const answer = (start: boolean) => act(client.ops.answerBotProposal({ goalId: goal.id, proposalId: proposal.id, start }), 'The answer was not taken.');
  return <Stack gap="items">
    <Stack gap="lines"><Text>{proposal.title}</Text><Text role="read" tone="quiet">{proposal.brief}</Text></Stack>
    <Line><Button look="main" onPress={() => answer(true)}>Start</Button><Button onPress={() => answer(false)}>Not this one</Button></Line>
  </Stack>;
}

/** What comes next in one line, and all of it under that. */
function Coming({ coming, onRemove }: { coming: ReturnType<typeof comingUp>; onRemove(id: string): void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [next] = coming;
  // It is the last thing of its page, so what opens can lie below what is seen.
  useEffect(() => { if (open) document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' }); }, [open, id]);
  return (
    <Stack gap="items">
      <Line wraps>{open ? <Text role="note">Coming up</Text> : <><Text role="note">{next!.when}</Text><Text>{next!.words}</Text></>}<Link opens={open} controls={id} onPress={() => setOpen(!open)}>{open ? 'Less' : 'All that’s coming up'}</Link></Line>
      {open ? <List id={id} label="Coming up">{coming.map(({ id: promise, when, words, every }) => (
        <Row key={promise} whole name={words} note={every ? `${when}, ${every}` : when} steps={<Button label={`Remove: ${words}`} onPress={() => onRemove(promise)}>Remove</Button>} />
      ))}</List> : null}
    </Stack>
  );
}
