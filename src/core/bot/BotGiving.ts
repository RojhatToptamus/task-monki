import type { AgentExecutionSettings } from '../../shared/agent';
import { whoWorks } from '../../shared/agentWords';
import type { AgentUse, BotLead } from '../../shared/bot';
import { accessOf, accessSettings } from '../../shared/botAgents';
import { GO_ON_WORDS, type ChatMessage } from '../../shared/chat';
import type { RunRecord } from '../../shared/contracts';
import { chatRuns } from '../chat/chatConversation';
import type { AgentReading, BotHost } from './BotHost';
import { oneLine, reasonOf } from './botPrompts';

/** A change of who works on a task. */
export interface Gift {
  use: AgentUse;
  /** The id of the message with which the agent begins. The same change has the same one again. */
  id: string;
  /** What that message says. Without words the next turn of the task has the new agent, and none is opened. */
  words?: string;
  /** Ends the running turn first. */
  now?: boolean;
  /** The person's messages that led to it. */
  asked?: readonly string[];
}

/** The settings with which an agent does a piece of work, its access in the agent's own terms. */
export function settingsOf(use: AgentUse, agents: readonly AgentReading[]): AgentExecutionSettings & { runtimeId: string } {
  const { agent, model, modelProvider, effort, serviceTier, connectionId, access } = use;
  const reading = agents.find((candidate) => candidate.agent === agent);
  return {
    runtimeId: agent, ...(connectionId ? { connectionId } : {}), ...(model ? { model } : {}), ...(modelProvider ? { modelProvider } : {}), ...(effort ? { reasoningEffort: effort } : {}),
    ...(serviceTier ? { serviceTier } : {}), ...(reading && accessSettings(reading.presets, access, model ? reading.lacks[model] : undefined))
  };
}

/** "Opus 5.6, high", as the agent names its model. */
export function choiceWords({ agent, model, effort }: Pick<AgentUse, 'agent' | 'model' | 'effort'>, agents: ReadonlyArray<Pick<AgentReading, 'agent' | 'name' | 'models'>>): string {
  const reading = agents.find((candidate) => candidate.agent === agent);
  return [model ? reading?.models?.find(({ id }) => id === model)?.name ?? model : reading?.name ?? agent, effort].filter(Boolean).join(', ');
}

/**
 * Changes who works on a led task. The task keeps its branch, its files and its chat: another agent begins with the
 * story that the app writes and the words of the bot, in the turn after the one that runs. One chat runs one turn, so
 * two agents never work in one folder. The lead holds the change until the task has it, so a start after a crash ends it.
 */
export class BotGiving {
  /** The changes of each task, one after the other. */
  private readonly doing = new Map<string, Promise<unknown>>();

  constructor(private readonly host: BotHost) {}

  /** Changes that the end of the app cut. */
  async start(): Promise<void> {
    const { bots } = this.host.stores;
    for (const { taskId, giving } of await bots.list('leads')) {
      if (giving) await this.inTurn(taskId, async () => this.end(taskId)).catch((error: unknown) => this.host.log(`Task ${taskId} did not get its new agent: ${reasonOf(error)}`));
    }
  }

  /** Answers with why it did not happen, or with nothing where it did. A repeat finds what it did before. */
  give(taskId: string, gift: Gift): Promise<string | undefined> {
    return this.inTurn(taskId, async () => {
      const { bots, tasks } = this.host.stores;
      const lead = await bots.get('leads', taskId);
      if (lead?.state !== 'LEADS') return 'The bot does not lead this task any more.';
      const messages = await tasks.listChatMessages(taskId);
      if (lead.giving?.messageId === gift.id) return this.end(taskId);
      if (messages.some(({ id }) => id === gift.id)) return undefined;
      const agents = await this.host.work.readAgents();
      const use = named(gift.use, lead.use, agents);
      if (same(use, lead.use)) return `${choiceWords(use, agents)} works on it already.`;
      const runs = chatRuns(await tasks.getTaskDetail(taskId), taskId);
      // One that was chosen and never began did nothing here.
      const worked = runs.some(({ startedAt }) => startedAt >= lead.use.since);
      const begun = runs.length > 0 || messages.some(({ setAside }) => !setAside);
      const words = !begun ? undefined : gift.words ?? (gift.now ? GO_ON_WORDS : undefined);
      await bots.changeLead(taskId, ({ resumed: _resumed, ...rest }) => ({
        ...rest, use, before: worked ? [...lead.before, lead.use] : lead.before, told: 0,
        giving: { messageId: gift.id, ...(words ? { words } : {}), ...(gift.now ? { now: true } : {}), ...(gift.asked?.length ? { asked: [...gift.asked] } : {}) }
      }));
      try {
        // An agent that was chosen before this one and did not begin yet does not begin any more.
        for (const { id } of messages.filter(waitsToBegin)) await this.host.work.takeBack({ taskId, id });
        await this.end(taskId);
      } catch (error) {
        await bots.changeLead(taskId, ({ giving: _giving, ...rest }) => ({ ...rest, use: lead.use, before: lead.before }));
        return reasonOf(error);
      }
      await this.log(lead, use, agents);
      return undefined;
    });
  }

  /** Brings a stored change into the task. */
  private async end(taskId: string): Promise<undefined> {
    const { bots, tasks } = this.host.stores;
    const lead = await bots.get('leads', taskId);
    if (!lead?.giving) return;
    const { giving } = lead;
    const bot = (await bots.bots()).find(({ id }) => id === lead.botId);
    if (lead.state === 'LEADS' && bot?.state === 'ON') {
      const { messageId: id, words, now, asked } = giving;
      const settings = settingsOf(lead.use, await this.host.work.readAgents());
      const [chat, messages] = [await tasks.getChat(taskId), await tasks.listChatMessages(taskId)];
      // What the person stopped goes on by their word alone. The end of a turn that this change asked for is no such stop.
      const stopped = chat?.pause?.cause === 'STOPPED' && !(now && messages.some((message) => message.id === id));
      if (words) {
        await this.host.work.sendChatMessage({ taskId, id, text: words, settings, ...(now ? { stopFirst: true } : {}) }, {
          fromBot: { botId: bot.id, name: bot.name, noteIds: lead.noteIds, asked: [...new Set([...lead.asked ?? [], ...messages.flatMap(({ fromBot }) => fromBot?.asked ?? []), ...asked ?? []])], begins: true }
        });
      } else await this.host.work.updateChat({ taskId, settings });
      if (words && !stopped && (await tasks.listChatMessages(taskId)).some(({ held }) => held)) await this.host.work.resumeChat({ taskId });
    }
    await bots.changeLead(taskId, ({ giving: _done, ...rest }) => rest);
    this.host.changed({ botId: lead.botId, what: 'WORK' });
  }

  /** The person chose in the task itself: whatever stands in its chat and did not come from here is their choice. */
  heed(taskId: string): Promise<void> {
    return this.inTurn(taskId, async () => {
      const { bots, tasks } = this.host.stores;
      const chosen = (await tasks.getChat(taskId))?.settings;
      const lead = chosen && await bots.get('leads', taskId);
      if (!lead || lead.state !== 'LEADS' || lead.giving) return;
      const agents = await this.host.work.readAgents();
      const runs = chatRuns(await tasks.getTaskDetail(taskId), taskId);
      const last: Partial<RunRecord['requestedSettings']> = runs.at(-1)?.runtimeId === lead.use.agent ? runs.at(-1)!.requestedSettings : {};
      const own = settingsOf(lead.use, agents);
      const access = ACCESS.every((key) => chosen[key] === undefined || own[key] === undefined || chosen[key] === own[key]) ? lead.use.access
        : accessOf(chosen, agents.find(({ agent }) => agent === (chosen.runtimeId ?? lead.use.agent))?.presets ?? []);
      // What the settings leave out is no choice.
      const kept = (now: string | undefined, before: string | undefined) => now === undefined || now === before;
      const stays = kept(chosen.runtimeId, lead.use.agent) && kept(chosen.model, lead.use.model ?? last.model) && kept(chosen.reasoningEffort, lead.use.effort ?? last.reasoningEffort);
      if (stays && access === lead.use.access) return;
      const at = this.now();
      const use: AgentUse = stays ? { ...lead.use, access } : {
        agent: chosen.runtimeId ?? lead.use.agent, ...(chosen.connectionId ? { connectionId: chosen.connectionId } : {}), ...(chosen.model ? { model: chosen.model } : {}),
        ...(chosen.modelProvider ? { modelProvider: chosen.modelProvider } : {}), ...(chosen.reasoningEffort ? { effort: chosen.reasoningEffort } : {}), ...(chosen.serviceTier ? { serviceTier: chosen.serviceTier } : {}),
        access, by: 'PERSON', why: 'You chose it', since: at
      };
      const worked = !stays && runs.some(({ startedAt }) => startedAt >= lead.use.since);
      await bots.changeLead(taskId, (current) => ({ ...current, use, before: worked ? [...lead.before, lead.use] : lead.before }));
      if (!stays) await this.log(lead, use, agents);
      this.host.changed({ botId: lead.botId, what: 'WORK' });
    });
  }

  private async log(lead: BotLead, use: AgentUse, agents: readonly AgentReading[]): Promise<void> {
    const task = await this.host.stores.tasks.getTask(lead.taskId);
    const [who, from] = [whoWorks(use), whoWorks(lead.use)];
    const why = use.by === 'RULE' || use.by === 'BACKUP' || use.by === 'PERSON' ? use.why : oneLine(use.why, 300);
    await this.host.stores.bots.log({
      botId: lead.botId, taskId: lead.taskId, ...(task ? { repositoryId: task.repositoryId } : {}), at: this.now(), kind: 'HANDED_OVER', words: oneLine(task?.title ?? 'Task', 200), ...(use.by === 'PERSON' ? { own: true as const } : {}),
      note: `${who === from ? `${who} goes on with ${choiceWords(use, agents)}` : `${who} took over from ${from}`}. ${why}`
    });
  }

  /** Runs once the changes of this task before it are over. */
  private inTurn<T>(taskId: string, change: () => Promise<T>): Promise<T> {
    const turn = (this.doing.get(taskId) ?? Promise.resolve()).catch(() => undefined).then(change);
    this.doing.set(taskId, turn);
    return turn.finally(() => {
      if (this.doing.get(taskId) === turn) this.doing.delete(taskId);
    });
  }

  async settled(): Promise<void> {
    await Promise.allSettled(this.doing.values());
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

const ACCESS = ['sandbox', 'approvalPolicy', 'approvalsReviewer'] as const;
const waitsToBegin = ({ fromBot, state, runId }: ChatMessage) => fromBot?.begins === true && state === 'WAITING' && !runId;

/**
 * With the model and the effort that will run, where nobody named them: the same agent keeps the effort that it had if the
 * model offers it, and another one takes its own. So a row never leaves out what is used.
 */
function named(use: AgentUse, before: AgentUse, agents: readonly AgentReading[]): AgentUse {
  const models = agents.find(({ agent }) => agent === use.agent)?.models;
  const model = models?.find((candidate) => (use.model === undefined ? candidate.standard : candidate.id === use.model && (use.modelProvider === undefined || candidate.modelProvider === use.modelProvider)));
  if (!model) return use;
  const kept = use.agent === before.agent && before.effort !== undefined && model.efforts?.includes(before.effort) ? before.effort : undefined;
  const effort = use.effort ?? kept ?? model.usualEffort;
  return { ...use, model: model.id, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}), ...(effort ? { effort } : {}) };
}

function same(left: AgentUse, right: AgentUse): boolean {
  return (['agent', 'connectionId', 'model', 'effort', 'serviceTier', 'access', 'planFirst', 'by'] as const).every((key) => left[key] === right[key]);
}
