import { useId, useState, type ReactNode } from 'react';
import { agentOf } from '../../../shared/agentWords';
import type { BotLead, BotLeadStory, BotSummary } from '../../../shared/bot';
import { isTurnUnderWay } from '../../../shared/chat';
import type { TaskDetailSnapshot } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import { redCheck } from '../../model/bot/botChat';
import { formatClock } from '../../model/bot/botTime';
import { clockOrDay } from '../../model/formatting';
import { lifeLine } from '../../model/bot/lifeLine';
import { selectLatestCiRollup } from '../../model/selectors';
import { Button } from '../../parts/Button';
import { Card } from '../../parts/Card';
import { Perch } from '../../parts/Character';
import { StoryLine, StorySteps } from '../../parts/Disclosure';
import { Link } from '../../parts/Link';
import { Stack } from '../../parts/Stack';
import { Text } from '../../parts/Text';
import { ThreadBlock } from '../../parts/Thread';
import { useHeld } from '../chat/chatContext';
import { useChatStep } from '../chat/useChatStep';
import { useBotLead } from './useBots';

/** What the list knows already of the bot that leads a task, while the rest is read. `leads`: the task is not done. */
export interface Leader { bot: Pick<BotSummary, 'id' | 'name' | 'character'>; agent: string; leads: boolean }

/**
 * What a task's own chat shows of the bot that leads it: its life over the first words, and the bot at the field with the way to take
 * it over. The bot stands there from the first frame, so it goes from its own field to this one and is never gone between the two.
 */
export function useBotOnTask(client: HostClient, taskId: string, leader: Leader | undefined, talks: boolean, detail: TaskDetailSnapshot | undefined): { over?: ReactNode; above?: ReactNode; after?: ReactNode; field?: { placeholder: string } } {
  const { value: story, refresh } = useBotLead(talks && !leader ? undefined : client, taskId);
  const act = useChatStep();
  const known: Leader | undefined = story ? { bot: story.bot, agent: story.lead.use.agent, leads: story.lead.state === 'LEADS' } : leader;
  if (!known || story?.lead.state === 'HANDED_BACK') return {};
  const { bot, leads } = known;
  const agent = agentOf(known.agent);
  const merged = story?.log.filter(({ kind }) => kind === 'MERGED').at(-1);
  const mergedAt = merged && clockOrDay(merged.at);
  const words = leads ? `${bot.name} is on this task, and waits while you write.` : mergedAt ? `Merged ${mergedAt.today ? 'at' : 'on'} ${mergedAt.text}. The branch stays, its folder goes in 7 days.` : undefined;
  return {
    field: { placeholder: `Write to ${agent}` },
    after: leads && story?.lead.cause && detail ? <RedCheck cause={story.lead.cause} agent={agent} detail={detail} /> : null,
    over: story ? <ThreadBlock><Life story={story} /></ThreadBlock> : null,
    above: words || !story ? <Perch id={bot.id} kind={bot.character === 'none' ? undefined : bot.character} body={20} state="here" label={words ?? `${bot.name} led this task`} words={words}
      step={leads ? <Link onPress={() => act(client.ops.leadTask({ taskId }).then(refresh), 'The task was not taken over.')}>Take over</Link> : null} /> : null
  };
}

/** Why a check is red, while it is. */
function RedCheck({ cause, agent, detail }: { cause: NonNullable<BotLead['cause']>; agent: string; detail: TaskDetailSnapshot }) {
  const checks = selectLatestCiRollup(detail, detail.task);
  if (!checks?.failingCount) return null;
  const link = checks.checkDetails.find(({ name }) => name === cause.check)?.link;
  const fixes = detail.runs.some((run) => run.chatId === detail.task.id && isTurnUnderWay(run.status)) ? agent : undefined;
  const { title, line } = redCheck({ checks: { passed: checks.passingCount, failed: checks.failingCount, waiting: checks.pendingCount }, cause, fixes });
  return (
    <ThreadBlock>
      <Card title={title} steps={link ? <Button href={link}>Show the log</Button> : undefined}>
        <Text role="note">{line}</Text>
      </Card>
    </ThreadBlock>
  );
}

/** The whole way of a task in one line, which opens to its steps. */
function Life({ story }: { story: BotLeadStory }) {
  const [open, setOpen] = useState(false);
  const held = useHeld();
  const id = useId();
  const life = lifeLine(story);
  if (!life) return null;
  return (
    <Stack gap="items">
      <StoryLine label={`The life of this task: ${life.words}`} open={open} controls={id} onPress={(press) => held(press, () => setOpen(!open))}>{life.words}</StoryLine>
      {open ? <StorySteps id={id} steps={life.steps.map(({ at, words, note }, index) => ({ key: `${at} ${index}`, time: formatClock(at), words, note }))} /> : null}
    </Stack>
  );
}
