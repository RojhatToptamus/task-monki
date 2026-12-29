import { nearlyDone, whenOut, type WhenOut } from '../../shared/agentOut';
import { agentOf, whoWorks } from '../../shared/agentWords';
import { BOT_LIMITS, type AgentChoice, type AnswerStep, type BotLead } from '../../shared/bot';
import { pickAgent } from '../../shared/botAgents';
import { GO_ON_WORDS } from '../../shared/chat';
import { comingTime } from '../../shared/comingTime';
import { turnFailure } from '../../shared/turnFailure';
import type { BotAgents } from './BotAgents';
import type { BotHost } from './BotHost';
import { standsAt } from './BotToolCall';
import type { BotWork } from './BotWork';
import { oneLine } from './botPrompts';
import { limitEnds, type LedTask } from './leadFacts';
import { madeFrom } from './madeFrom';

const MINUTE = 60_000;
type Step = () => Promise<unknown>;

/**
 * What becomes of a task whose agent is at its limit, signed out, or lacks the model now: it waits, another agent takes it
 * over, or the person is asked, because they chose this agent themself. What nothing settles is left to the bot.
 */
export class BotOut {
  /** The stop of each task since which its agent was seen out. Only then it can come back. */
  private readonly seenOut = new Map<string, string>();
  private readonly since: string;

  constructor(private readonly host: BotHost, private readonly agents: BotAgents, private readonly work: BotWork) {
    this.since = host.now().toISOString();
  }

  /** The step that is due, or nothing where the task waits as it should, or where the bot has to decide. */
  async next(led: LedTask): Promise<Step | undefined> {
    const { bot, lead, facts, records: { run, chat, messages, task } } = led;
    const stop = run && turnFailure(run) ? { id: run.id, at: run.endedAt ?? run.startedAt } : { id: messages.find(({ held }) => held)?.id ?? lead.taskId, at: chat?.pause?.at ?? lead.updatedAt };
    const limit = facts.halted === 'LIMIT';
    const now = this.host.now().toISOString();
    const until = limit ? limitEnds(led.records) : undefined;
    const [ends, plans] = [until !== undefined && until > now ? until : undefined, facts.goesOnAt !== undefined];
    // It goes on by itself at a known time. Only a person who chose the agent still has something to be asked.
    const chosen = lead.use.by === 'PERSON' || lead.use.by === 'WORDS';
    if (plans && (!chosen || await this.host.stores.bots.get('questions', madeFrom(lead.taskId, 'who', stop.id)))) return undefined;
    const agents = await this.agents.facts();
    const own = agents.find(({ agent }) => agent === lead.use.agent);
    if (!own?.ready || own.limit) this.seenOut.set(lead.taskId, stop.id);
    // Whether it holds only a turn shows, so there is one for each time that the agent was seen out.
    else if (!plans && (this.seenOut.get(lead.taskId) === stop.id || stop.at < this.since)) return () => this.goOn(led, stop.id);

    const input = {
      ...await this.agents.input(bot, { kind: lead.kind, ...(task ? { repositoryId: task.repositoryId } : {}), agents }), access: this.agents.accessFor(lead, undefined, false),
      needs: task?.kind === 'TALK' ? ['READ_ONLY' as const] : []
    };
    const decided = whenOut({ use: lead.use, before: lead.before, ...(limit ? { limit: ends ? { until: ends } : {} } : {}), nearlyDone: nearlyDone(facts, led.reviewNeed), pick: input });
    const wait = ends && !plans ? () => this.wait(led, ends) : undefined;
    const steps: Record<WhenOut['do'], () => Step | undefined | Promise<Step | undefined>> = {
      WAIT: () => wait,
      HAND_OVER: () => () => this.agents.giving.give(lead.taskId, {
        id: madeFrom(lead.taskId, 'out', stop.id), words: takeOver(lead, limit),
        use: { ...(decided as Extract<WhenOut, { use: unknown }>).use, why: `${agentOf(lead.use.agent)} ${limit ? 'reached its limit' : 'is signed out'}` }
      }),
      ASK_PERSON: async () => {
        if (wait) return wait;
        const { bots } = this.host.stores;
        const id = madeFrom(lead.taskId, 'who', stop.id);
        if (await bots.get('questions', id) || (await bots.list('questions', { bot_id: bot.id, state: 'OPEN' })).length >= BOT_LIMITS.openQuestions) return undefined;
        return () => this.ask(id, led, ends, this.other(lead, input));
      },
      // It hears first. What it leaves as it is goes on at the end of the limit.
      ASK_BOT: () => (lead.seen?.halted && lead.seen.run?.id === facts.run?.id ? wait : undefined)
    };
    return steps[decided.do]();
  }

  /** The model of a task is gone: its agent goes on with its own. Nothing where that is not known. */
  async modelGone({ lead, records }: LedTask): Promise<Step | undefined> {
    const own = (await this.agents.facts(lead.use.agent)).find(({ agent }) => agent === lead.use.agent);
    const standard = own?.models?.find(({ standard: takes }) => takes);
    if (!own?.ready || !standard || !lead.use.model || standard.id === lead.use.model || own.models!.some(({ id }) => id === lead.use.model)) return undefined;
    const { model, modelProvider: _provider, effort: _effort, serviceTier: _tier, ...use } = lead.use;
    return () => this.agents.giving.give(lead.taskId, {
      id: madeFrom(lead.taskId, 'model', records.run!.id), words: GO_ON_WORDS, use: { ...use, why: oneLine(`${model} is gone`, 400), since: this.host.now().toISOString() }
    });
  }

  /** Before a planned task begins: one whose agent is out by now begins with another, unless the person chose it. */
  async beforeStart({ bot, lead, records: { task } }: LedTask): Promise<void> {
    const agents = await this.agents.facts();
    const own = agents.find(({ agent }) => agent === lead.use.agent);
    if (own?.ready && !own.limit) return;
    const input = { ...await this.agents.input(bot, { kind: lead.kind, ...(task ? { repositoryId: task.repositoryId } : {}), agents }), access: lead.use.access, needs: task?.kind === 'TALK' ? ['READ_ONLY' as const] : [] };
    const decided = whenOut({ use: lead.use, before: lead.before, ...(own?.ready ? { limit: own.limit! } : {}), nearlyDone: false, pick: input });
    if (decided.do === 'HAND_OVER') {
      await this.agents.giving.give(lead.taskId, { id: madeFrom(lead.taskId, 'begins', lead.use.since), use: { ...decided.use, why: `${agentOf(lead.use.agent)} ${own?.ready ? 'reached its limit' : 'is signed out'}` } });
    }
  }

  /** Lets the task go on by itself at the end of the limit. */
  private async wait({ bot, lead, records }: LedTask, until: string): Promise<void> {
    await this.host.work.updateChat({ taskId: lead.taskId, goesOn: true }, { fromBot: { botId: bot.id, name: bot.name, noteIds: lead.noteIds } });
    const now = this.host.now();
    const minutes = Math.max(1, Math.round((Date.parse(until) - now.getTime()) / MINUTE));
    const time = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
    await this.host.stores.bots.log({
      botId: bot.id, taskId: lead.taskId, ...(records.task ? { repositoryId: records.task.repositoryId } : {}), at: now.toISOString(), kind: 'LIMIT', words: `${agentOf(records.run?.runtimeId ?? lead.use.agent)} hit its limit`, note: `Paused for ${time}`
    });
  }

  /** Whom the person can give it to: as their rules and default say, or else the first agent that can. */
  private other({ use, before }: BotLead, input: Awaited<ReturnType<BotAgents['input']>>): AgentChoice | undefined {
    const agents = input.agents.filter(({ agent }) => agent !== use.agent);
    for (const [rules, standard] of [[input.rules, input.standard], ...agents.map(({ agent }) => [[], { agent }])] as Array<[typeof input.rules, AgentChoice]>) {
      const picked = pickAgent({ ...input, agents, rules, standard, had: before });
      if (!('use' in picked)) continue;
      const { agent, connectionId, model, modelProvider, effort, serviceTier } = picked.use;
      return { agent, ...(connectionId ? { connectionId } : {}), ...(model ? { model } : {}), ...(modelProvider ? { modelProvider } : {}), ...(effort ? { effort } : {}), ...(serviceTier ? { serviceTier } : {}) };
    }
    return undefined;
  }

  private async ask(id: string, led: LedTask, until: string | undefined, other: AgentChoice | undefined): Promise<void> {
    const { bot, lead, facts } = led;
    const at = this.host.now().toISOString();
    const [agent, limit] = [agentOf(lead.use.agent), facts.halted === 'LIMIT'];
    const options: Array<[string, AnswerStep]> = [
      ...(other ? [[`Give it to ${whoWorks(other)}`, { do: 'GIVE', use: other, handover: takeOver(lead, limit) }] as [string, AnswerStep]] : []),
      limit ? ['Wait', { do: 'WAIT' }] : ['Sign in', { do: 'SIGN_IN', agent: lead.use.agent }]
    ];
    await this.host.stores.bots.save('questions', {
      id, botId: bot.id, taskId: lead.taskId, waits: [lead.taskId], kind: 'QUESTION',
      words: limit ? `${agent} is at its limit${until ? ` until ${comingTime(until, Date.parse(at))}` : ''}` : `${agent} is signed out`,
      answers: options.map(([label]) => label), then: options.map(([, step]) => step), askedOn: standsAt(led), state: 'OPEN', createdAt: at, updatedAt: at
    });
    this.host.changed({ botId: bot.id, what: 'QUESTION' });
  }

  /** The agent is back: what stood goes on where it stopped, and the card about it goes. */
  private async goOn({ bot, lead, records: { messages } }: LedTask, stop: string): Promise<void> {
    const { bots } = this.host.stores;
    const card = await bots.get('questions', madeFrom(lead.taskId, 'who', stop));
    if (card?.state === 'OPEN') {
      await bots.save('questions', { ...card, state: 'WITHDRAWN', updatedAt: this.host.now().toISOString() });
      this.host.changed({ botId: bot.id, what: 'QUESTION' });
    }
    this.seenOut.delete(lead.taskId);
    if (messages.some(({ held }) => held)) await this.host.work.resumeChat({ taskId: lead.taskId });
    else await this.work.send(bot, lead, { id: madeFrom(lead.taskId, 'back', stop), text: GO_ON_WORDS });
  }
}

const takeOver = ({ use }: BotLead, limit: boolean) =>
  `${agentOf(use.agent)} ${limit ? 'reached its limit' : 'was signed out'} in the middle of this task. Go on from what is there, and look at the files first: the last step may be half done.`;
