import { randomUUID } from 'node:crypto';
import { AGENT_NAMES } from '../../shared/agent';
import { limitOf, sameFaultTwice } from '../../shared/agentOut';
import { botHasProject, type AgentChoice, type AgentUse, type Bot, type BotLead, type BotRule, type BotSource, type KeptChange } from '../../shared/bot';
import { pickAgent, readChoice, REVIEWS, ruleSentence, workKinds, type AgentAbility, type AgentFacts, type PickInput } from '../../shared/botAgents';
import { checksFailed } from '../../shared/botLead';
import { GO_ON_WORDS } from '../../shared/chat';
import { systemConnectionId } from '../../shared/connections';
import type { TaskSnapshot } from '../../shared/contracts';
import type { ChooseTaskAgentRequest, SaveBotRuleRequest } from '../../shared/host/operations/bots';
import type { BotOperations } from '../../shared/host/operations';
import { longestWindow, usedUpWindow } from '../../shared/usageLimits';
import { turnFailure } from '../../shared/turnFailure';
import { UserFacingError } from '../../shared/userFacingError';
import { chatRuns } from '../chat/chatConversation';
import { BotGiving, choiceWords, settingsOf } from './BotGiving';
import { sameWork } from './keptChange';
import { BotPart, type AgentReading, type BotHost } from './BotHost';
import { oneLine, when } from './botPrompts';
import type { AgentWish, AgentWord } from './BotToolContract';

/** How the model names each agent. */
const BY_WORD: Record<AgentWord, keyof typeof AGENT_NAMES> = { codex: 'codex', claude: 'claude-agent-acp', grok: 'grok-acp', antigravity: 'antigravity-acp', opencode: 'opencode' };
/** So many models of an agent stand in the sheet. */
const MODELS_IN_SHEET = 6;

export function choiceOf({ agent, model, effort }: Pick<AgentWish, 'agent' | 'model' | 'effort'>): AgentChoice {
  return { agent: BY_WORD[agent], ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

type KnownAgent = AgentReading & Pick<AgentFacts, 'limit'>;

/** Which agents there are, what is left of their limits, and who does a piece of work. */
export class BotAgents extends BotPart {
  readonly giving: BotGiving;
  private stopListening?: () => void;

  override readonly operations: Partial<BotOperations> = {
    readBotAgents: async () => (await this.facts()).map(({ connectionId: _connection, presets: _presets, lacks: _lacks, ...facts }) => facts),
    saveBotRule: (input) => this.saveRule(input),
    removeBotRule: ({ id }) => this.removeRule(id),
    chooseTaskAgent: (input) => this.choose(input)
  };

  constructor(host: BotHost) {
    super(host);
    this.giving = new BotGiving(host);
  }

  override async start(): Promise<void> {
    await this.giving.start();
    this.stopListening = this.host.onEvent(({ type, scope, payload }) => {
      if (type !== 'chat.updated' || scope.kind !== 'TASK' || (payload as { chatId?: string }).chatId !== scope.taskId) return;
      void this.giving.heed(scope.taskId).catch((error: unknown) => this.host.log(`The choice of an agent in task ${scope.taskId} was not read: ${String(error)}`));
    });
  }

  override async stop(): Promise<void> {
    this.stopListening?.();
    await this.giving.settled();
  }

  /** What the app knows of each agent now. `models`: the one whose models have to be known. */
  async facts(models?: string, all?: TaskSnapshot): Promise<KnownAgent[]> {
    const { runs } = all ?? await this.host.stores.tasks.snapshot();
    const now = this.host.now();
    return (await this.host.work.readAgents(models)).map((agent) => {
      const full = usedUpWindow(agent.windows, undefined, now.getTime());
      const own = runs.filter((run) => run.runtimeId === agent.agent && (run.billing?.connectionId ?? run.requestedSettings.connectionId ?? systemConnectionId(agent.agent)) === agent.connectionId);
      const limit = full ? { until: full.resetsAt } : limitOf(own, now.toISOString());
      return { ...agent, ...(limit ? { limit } : {}) };
    });
  }

  /** One line for each agent, as the sheet has them, or all that is known of one. */
  async sheetLines(only?: AgentWord): Promise<string[]> {
    const time = { now: this.host.now().toISOString(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    const agents = (await this.facts(only && BY_WORD[only])).filter(({ agent }) => !only || agent === BY_WORD[only]);
    return agents.map(({ name, ready, unready, limit, windows, models, can }) => {
      if (!ready) return `${name}: takes no work now. ${sentence(unready ?? 'The app does not know why')}`;
      const longest = longestWindow(windows, undefined, Date.parse(time.now));
      const left = limit ? `at its limit${limit.until ? ` until ${when(limit.until, time)}` : ', and it did not say until when'}` : longest ? `ready, ${Math.round(longest.left)}% ${lengthOf(longest.minutes)} left` : 'ready, limit not known';
      const shown = models?.slice(0, only ? models.length : MODELS_IN_SHEET).map((model) => `${model.name}${model.efforts?.length ? ` (${model.efforts.join(', ')})` : ''}`) ?? [];
      const more = (models?.length ?? 0) - shown.length;
      const reads = can.includes('REVIEW') && can.includes('READ_ONLY') ? 'Reviews and answers questions.' : 'Works on tasks alone: it cannot review or answer a question.';
      return `${name}: ${left}. ${shown.length ? `Models: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.` : 'It did not name its models yet.'} ${reads}`;
    });
  }

  /** The rules that count for a bot, each as a sentence. */
  async ruleLines(bot: Bot, projectName: (id: string) => string | undefined): Promise<string[]> {
    const rules = (await this.host.stores.bots.list('rules', { state: 'ACTIVE' })).filter(({ botId }) => botId === undefined || botId === bot.id);
    const agents = rules.length ? await this.host.work.readAgents() : [];
    const names = { project: (id: string) => projectName(id) ?? 'another project', agent: ({ agent, model }: AgentChoice) => choiceWords({ agent, ...(model ? { model } : {}) }, agents) };
    return rules.map((rule) => ruleSentence(rule, names).map(({ text }) => text).join(''));
  }

  /** Who does new work. `quoted`: the person named the agent themself. */
  async pick(bot: Bot, { kind, repositoryId, wish, quoted, needs, reads }: {
    kind: string; repositoryId?: string; wish?: AgentWish; quoted: boolean; needs: readonly AgentAbility[]; reads: boolean;
  }): Promise<{ use: AgentUse } | { missing: string }> {
    const agents = await this.facts(wish?.model ? BY_WORD[wish.agent] : undefined);
    const read = wish && readChoice(choiceOf(wish), agents);
    if (read && 'refused' in read) return { missing: read.refused };
    return pickAgent({
      ...await this.input(bot, { kind, ...(repositoryId ? { repositoryId } : {}), agents }), needs,
      ...(wish && read ? quoted ? { inWords: read.choice } : { own: { choice: read.choice, why: wish.why } } : {}),
      // Its agent asks. Who answers in the person's place is lent to each turn, and never stands in the task (`BotAccess`).
      access: reads ? 'READ' : 'ASK', ...(wish?.careful ? { planFirst: true as const } : {})
    });
  }

  /**
   * Who reads a change: as the person's rule says, then as their choice for reviews does, then any other agent that can, and
   * last the author itself, in a session that knows nothing of the work. `tried`: those that came to no verdict.
   */
  async pickReviewer(bot: Bot, { repositoryId, author, tried }: { repositoryId: string; author: string; tried: readonly string[] }): Promise<{ use: AgentUse } | { missing: string }> {
    const agents = (await this.facts()).filter(({ agent }) => !tried.includes(agent));
    const { reviewRuntimeId, reviewModel, reviewModelProvider, reviewReasoningEffort } = await this.host.stores.settings.get();
    const chosen: AgentChoice[] = reviewRuntimeId ? [{
      agent: reviewRuntimeId, ...(reviewModel ? { model: reviewModel } : {}), ...(reviewModelProvider ? { modelProvider: reviewModelProvider } : {}), ...(reviewReasoningEffort ? { effort: reviewReasoningEffort } : {})
    }] : [];
    const input: PickInput = { ...await this.input(bot, { kind: REVIEWS, repositoryId, agents }), access: 'READ', needs: ['REVIEW'] };
    const orders = [...chosen, ...agents.map(({ agent }) => ({ agent }))];
    // The first with the person's rules, and behind them each agent by itself.
    const every: PickInput[] = orders.length ? [{ ...input, standard: orders[0]! }, ...orders.map((standard) => ({ ...input, rules: [], standard }))] : [];
    const why: string[] = [];
    for (const one of [...every.map((other) => ({ ...other, author })), ...every]) {
      const picked = pickAgent(one);
      if ('use' in picked) return picked;
      why.push(picked.missing);
    }
    return { missing: [...new Set(why)].filter((words) => !/ (?:cannot review|wrote this change itself)\.$/u.test(words)).join(' ') };
  }

  /** What each choice for a bot begins from: the person's rules and their default. */
  async input(bot: Bot, { kind, repositoryId, agents }: { kind: string; repositoryId?: string; agents: readonly KnownAgent[] }): Promise<PickInput> {
    const { bots, settings } = this.host.stores;
    const { defaultRuntimeId, defaultModel, defaultModelProvider, defaultReasoningEffort } = await settings.get();
    return {
      now: this.host.now().toISOString(), rules: await bots.list('rules', { state: 'ACTIVE' }), kind, botId: bot.id, ...(repositoryId ? { repositoryId } : {}), access: 'ASK', leaves: bot.leaves, needs: [], agents,
      standard: {
        agent: defaultRuntimeId, ...(defaultModel ? { model: defaultModel } : {}), ...(defaultModelProvider ? { modelProvider: defaultModelProvider } : {}), ...(defaultReasoningEffort ? { effort: defaultReasoningEffort } : {})
      }
    };
  }

  /** The settings with which this one works, its access in the agent's own terms. */
  async settingsFor(use: AgentUse): Promise<ReturnType<typeof settingsOf>> {
    return settingsOf(use, await this.host.work.readAgents());
  }

  /**
   * Gives a task to another agent, model or effort, and answers with who works on it now. A rule of the person stands
   * against the bot's own wish, but not after the same fault twice or where nothing that it names can work.
   */
  async change(bot: Bot, lead: BotLead, { id, wish, quoted, handover, now, asked }: {
    id: string; wish: AgentWish; quoted: boolean; handover: string; now: boolean; asked: readonly string[];
  }): Promise<{ use: AgentUse } | { refused: string }> {
    const { tasks } = this.host.stores;
    // The same call again: what it did stands already.
    if (lead.giving?.messageId === id || (await tasks.listChatMessages(lead.taskId)).some((message) => message.id === id)) return this.given(lead.taskId, { use: lead.use, id });
    const all = await tasks.snapshot();
    const task = all.tasks.find((candidate) => candidate.id === lead.taskId);
    const agents = await this.facts(wish.model ? BY_WORD[wish.agent] : undefined, all);
    const read = readChoice(choiceOf(wish), agents);
    if ('refused' in read) return read;
    const reads = task?.kind === 'TALK';
    const picked = pickAgent({
      ...await this.input(bot, { kind: lead.kind, ...(task ? { repositoryId: task.repositoryId } : {}), agents }), needs: reads ? ['READ_ONLY'] : [],
      ...(quoted ? { inWords: read.choice } : { own: { choice: read.choice, why: oneLine(wish.why, 400), ...(this.failsAgain(all, lead) ? { sameFault: true as const } : {}) } }),
      access: reads ? 'READ' : this.accessFor(lead, read.choice, wish.careful === true), ...(wish.careful ? { planFirst: true as const } : {})
    });
    if ('missing' in picked) return { refused: picked.missing };
    const { use } = picked;
    if (use.by !== 'BOT' && !quoted && use.agent === lead.use.agent && (use.model ?? lead.use.model) === lead.use.model && (use.effort ?? lead.use.effort) === lead.use.effort) {
      return { refused: `The person has a rule for ${lead.kind.toLowerCase()}: ${choiceWords(use, agents)}. Leave it, or ask them.` };
    }
    return this.given(lead.taskId, { use, id, words: handover, now, asked });
  }

  private async given(taskId: string, gift: Parameters<BotGiving['give']>[1]): Promise<{ use: AgentUse } | { refused: string }> {
    const refused = await this.giving.give(taskId, gift);
    return refused === undefined ? { use: (await this.host.stores.bots.get('leads', taskId))?.use ?? gift.use } : { refused };
  }

  /** What the task has stays with its agent. More than asking was given to that one and not to the next. */
  accessFor({ use }: BotLead, next: Pick<AgentChoice, 'agent'> | undefined, careful: boolean): AgentUse['access'] {
    if (use.access === 'READ') return 'READ';
    return careful || next?.agent !== use.agent ? 'ASK' : use.access;
  }

  /** The agent of a task failed twice in the same way: its turns did, or the checks after it had their log twice. */
  private failsAgain(all: TaskSnapshot, { taskId, repairs, seen }: BotLead): boolean {
    return sameFaultTwice(all.runs.filter((run) => run.chatId === taskId && run.mode !== 'SUBAGENT' && run.mode !== 'COMPACTION')) || (repairs >= 2 && seen?.pull !== undefined && checksFailed(seen.pull));
  }

  /** The person's own press, in a list or on a card. Nothing but another word of theirs changes it. `words`: with what the new agent begins; absent, it waits for the next turn. */
  async choosePersonally(taskId: string, { id, use, access, planFirst, words, now }: { id: string; use: AgentChoice; access?: AgentUse['access']; planFirst?: true; words?: string; now?: boolean }): Promise<string | undefined> {
    const { bots } = this.host.stores;
    const lead = await bots.get('leads', taskId);
    const bot = (await bots.bots()).find((candidate) => candidate.id === lead?.botId);
    if (!lead || !bot) return 'No bot leads this task any more.';
    return this.giving.give(taskId, {
      id, ...(words ? { words } : {}), ...(now ? { now } : {}),
      use: { ...use, access: access ?? this.accessFor(lead, use, false), ...(planFirst ? { planFirst } : {}), by: 'PERSON', why: 'You chose it', since: this.host.now().toISOString() }
    });
  }

  private async choose({ taskId, use, access, planFirst, now }: ChooseTaskAgentRequest): Promise<void> {
    const last = chatRuns(await this.host.stores.tasks.getTaskDetail(taskId), taskId).at(-1);
    // Where the agent before is out, nothing else would open the next turn.
    const out = last && ['LIMIT', 'SIGNED_OUT', 'MODEL_NOT_FOUND'].includes(turnFailure(last)?.cause ?? '');
    const refused = await this.choosePersonally(taskId, { id: randomUUID(), use, ...(access ? { access } : {}), ...(planFirst ? { planFirst } : {}), ...(out ? { words: GO_ON_WORDS } : {}), now: now === true });
    if (refused) throw new UserFacingError(refused);
  }

  /** Keeps a rule in the place of the one for the same kind of work and the same projects. A second bot makes rules for itself alone. */
  async keepRule(bot: Bot, { id, kind, repositoryIds, use, backup, source }: { id: string; kind: string; repositoryIds?: string[]; use: AgentWish; backup: readonly AgentWish[]; source: BotSource }): Promise<{ rule: BotRule; nameOf(choice: AgentChoice): string; before: string[] } | { refused: string }> {
    const agents = await this.facts(use.model ? BY_WORD[use.agent] : undefined);
    const choices: AgentChoice[] = [];
    for (const wish of [use, ...backup]) {
      const read = readChoice(choiceOf(wish), agents);
      if ('refused' in read) return read;
      choices.push(read.choice);
    }
    const at = this.host.now().toISOString();
    const rule: BotRule = { id, ...(bot.main ? {} : { botId: bot.id }), kind, ...(repositoryIds?.length ? { repositoryIds } : {}), use: choices[0]!, backup: choices.slice(1), source, state: 'ACTIVE', createdAt: at, updatedAt: at };
    return { rule, nameOf: ({ agent, model }) => choiceWords({ agent, ...(model ? { model } : {}) }, agents), before: await this.store(rule) };
  }

  /** The person's own rule, new or changed in place. */
  private async saveRule({ id, botId, kind, repositoryIds, use, backup }: SaveBotRuleRequest): Promise<BotRule> {
    const { bots } = this.host.stores;
    const old = id === undefined ? undefined : await bots.get('rules', id);
    if (id !== undefined && old?.state !== 'ACTIVE') throw new UserFacingError('This rule is gone.');
    const at = this.host.now().toISOString();
    const known = workKinds(await bots.list('rules', { state: 'ACTIVE' })).find((candidate) => candidate.toLowerCase() === kind.trim().toLowerCase());
    const rule: BotRule = {
      id: id ?? randomUUID(), ...(botId ? { botId } : {}), kind: known ?? kind.trim(), ...(repositoryIds?.length ? { repositoryIds } : {}), use, backup, source: { kind: 'WRITTEN', at }, state: 'ACTIVE',
      createdAt: old?.createdAt ?? at, updatedAt: at
    };
    await this.store(rule);
    return rule;
  }

  /** Answers with the rules that gave way to it. */
  private async store(rule: BotRule): Promise<string[]> {
    const { bots, database } = this.host.stores;
    const before = await database.write(async () => {
      const old = (await this.sameRules(rule)).filter(({ id }) => id !== rule.id);
      for (const one of old) await bots.save('rules', { ...one, state: 'REPLACED', updatedAt: rule.updatedAt });
      await bots.save('rules', rule);
      return old.map(({ id }) => id);
    });
    await this.changedRules(rule);
    return before;
  }

  private async removeRule(id: string): Promise<void> {
    const { bots } = this.host.stores;
    const rule = await bots.get('rules', id);
    if (rule?.state !== 'ACTIVE') return;
    await bots.save('rules', { ...rule, state: 'REMOVED', updatedAt: this.host.now().toISOString() });
    await this.changedRules(rule);
  }

  /** Every bot for which it counts shows it. */
  private async changedRules({ botId, repositoryIds }: BotRule): Promise<void> {
    for (const bot of await this.host.stores.bots.bots()) {
      if ((botId === undefined || botId === bot.id) && (!repositoryIds || repositoryIds.some((id) => botHasProject(bot, id)))) this.host.changed({ botId: bot.id, what: 'RULE' });
    }
  }

  /** Takes back what counts for a kind of work. Answers with the rules that went. */
  async dropRule(bot: Bot, kind: string, repositoryIds?: string[]): Promise<string[]> {
    const old = await this.sameRules({ kind, ...(bot.main ? {} : { botId: bot.id }), ...(repositoryIds?.length ? { repositoryIds } : {}) });
    for (const { id } of old) await this.removeRule(id);
    return old.map(({ id }) => id);
  }

  /** Puts back what stood before a rule that a bot made or dropped. */
  async undoRule({ id, before }: Extract<KeptChange, { kind: 'RULE' }>): Promise<void> {
    const { bots, database } = this.host.stores;
    const at = this.host.now().toISOString();
    const moved = await database.write(async () => {
      const rules = (await Promise.all([...(id ? [id] : []), ...before].map((one) => bots.get('rules', one)))).filter((rule) => rule !== undefined);
      for (const rule of rules) await bots.save('rules', { ...rule, state: rule.id === id ? 'REMOVED' : 'ACTIVE', updatedAt: at });
      return rules;
    });
    for (const rule of moved) await this.changedRules(rule);
  }

  private async sameRules(wanted: Pick<BotRule, 'kind' | 'botId' | 'repositoryIds'>): Promise<BotRule[]> {
    return (await this.host.stores.bots.list('rules', { state: 'ACTIVE' })).filter((rule) => sameWork(rule, wanted));
  }
}

const sentence = (words: string) => (/[.!?]$/u.test(words) ? words : `${words}.`);

/** The length of a limit's window, after a number of percent. */
function lengthOf(minutes: number | undefined): string {
  if (minutes === undefined) return 'of its limit';
  const [days, hours] = [minutes / 1_440, minutes / 60];
  if (days === 7) return 'of the week';
  return Number.isInteger(days) ? `of ${days} day${days === 1 ? '' : 's'}` : `of ${Math.round(hours)} hours`;
}
