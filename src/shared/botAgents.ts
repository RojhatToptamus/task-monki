import type { AgentExecutionPolicyPreset, AgentExecutionSettings, AgentRuntimeId, AgentSettingsObservationRecord } from './agent';
import { agentOf } from './agentWords';
import type { Access, AgentChoice, AgentUse, BotRule } from './bot';
import type { RunRecord } from './contracts';
import { leftOfLongest, usedUpWindow, type AgentUsageWindow } from './usageLimits';

/** The kinds of work that a task can have, and the one that rules know beside them. */
const TASK_KINDS = ['Interface', 'Logic', 'Tests', 'Documents', 'Small fixes', 'Failing checks', 'Research', 'Everything else'] as const;
export const REVIEWS = 'Reviews';
/** Work of its own kind, and in a rule all work that no other rule is about. */
export const EVERYTHING_ELSE = 'Everything else';

/** The kinds that a task can be given: the app's own, then those that the person added with a rule. */
export function workKinds(rules: readonly BotRule[]): string[] {
  const added = rules.filter(({ state, kind }) => state === 'ACTIVE' && kind !== REVIEWS).map(({ kind }) => kind);
  return [...new Set([...TASK_KINDS, ...added])];
}

export type AgentAbility = 'IMAGES' | 'REVIEW' | 'READ_ONLY';

export interface AgentModelFacts {
  id: string;
  /** As a person reads it: "Opus 5.6". */
  name: string;
  modelProvider?: string;
  /** Its agent takes it where none is chosen. */
  standard?: true;
  efforts?: string[];
  /** The one that it takes where none is chosen. */
  usualEffort?: string;
  images?: boolean;
}

/** What an agent said of itself and what the app saw of it. */
export interface AgentFacts {
  agent: AgentRuntimeId;
  name: string;
  ready: boolean;
  /** Why it takes no work, in the app's words. */
  unready?: string;
  /** The person switched it off in the settings. */
  off?: true;
  /** Its last turn stopped at a limit (`limitOf`). `until`: where it said when that ends. */
  limit?: { until?: string };
  /** How much of its limits the account used, as it said last. Nothing where it does not say. */
  windows?: AgentUsageWindow[];
  can: AgentAbility[];
  /** In its own order. Nothing where it does not say. */
  models?: AgentModelFacts[];
}

export interface PickInput {
  now: string;
  /** The person's choice on the row of this task. */
  onRow?: AgentChoice;
  /** The person's words for this task, which `findQuote` found. */
  inWords?: AgentChoice;
  /** The bot's own. `sameFault`: the agent of the task failed twice in the same way, so the bot may leave a rule. */
  own?: { choice: AgentChoice; why: string; sameFault?: true };
  /** The person's choice for new work. */
  standard: AgentChoice;
  rules: readonly BotRule[];
  kind: string;
  botId: string;
  repositoryId?: string;
  access: Access;
  planFirst?: true;
  /** How many percent of each limit stay for the person (`Bot.leaves`). Their own choice may use them. */
  leaves: number;
  needs: readonly AgentAbility[];
  /** The agent that wrote the change. Its reviewer is another one. */
  author?: AgentRuntimeId;
  /** What worked on this task before and does not come back by itself. */
  had?: readonly AgentChoice[];
  agents: readonly AgentFacts[];
}

/**
 * Who does a piece of work: the person's choice on the row, their words, their rule, the bot's own choice, their
 * default. The first of these counts. What the person chose for this work is never exchanged for another. Behind a rule
 * stand the backups that it names, and then the bot's own choice.
 */
export function pickAgent(input: PickInput): { use: AgentUse } | { missing: string } {
  const { now, access, planFirst, own } = input;
  const rule = ruleFor(input);
  const ownWay = own ? [{ choice: own.choice, by: 'BOT' as const, why: own.why }] : [];
  const candidates: Array<{ choice: AgentChoice; by: AgentUse['by']; why: string; ruleId?: string }> =
    input.onRow ? [{ choice: input.onRow, by: 'PERSON', why: 'You chose it' }]
      : input.inWords ? [{ choice: input.inWords, by: 'WORDS', why: 'You said so' }]
        : own && (!rule || own.sameFault) ? ownWay
          : rule ? [
            { choice: rule.use, by: 'RULE', why: `Your rule for ${rule.kind.toLowerCase()}`, ruleId: rule.id },
            ...rule.backup.map((choice) => ({ choice, by: 'BACKUP' as const, why: `Your backup for ${rule.kind.toLowerCase()}`, ruleId: rule.id })),
            ...ownWay
          ]
            : [{ choice: input.standard, by: 'DEFAULT', why: 'Your default' }];
  const refusals: string[] = [];
  for (const { choice, by, why, ruleId } of candidates) {
    const checked = checkedChoice(choice, input, by === 'PERSON' || by === 'WORDS');
    if ('refused' in checked) refusals.push(checked.refused);
    else return { use: { ...checked.choice, access, ...(planFirst ? { planFirst } : {}), by, why: checked.why ?? why, ...(ruleId ? { ruleId } : {}), since: now } };
  }
  return { missing: refusals.join(' ') };
}

/** The rule for this kind before the one for everything else, of this bot before all bots, then of this project before all projects, then the newest. */
function ruleFor({ rules, kind, botId, repositoryId }: PickInput): BotRule | undefined {
  const rank = (rule: BotRule) => Number(rule.kind === kind) * 4 + Number(rule.botId !== undefined) * 2 + Number(rule.repositoryIds !== undefined);
  return rules
    .filter((rule) => rule.state === 'ACTIVE' && (rule.kind === kind || (rule.kind === EVERYTHING_ELSE && kind !== REVIEWS)) && (rule.botId === undefined || rule.botId === botId) &&
      (rule.repositoryIds === undefined || (repositoryId !== undefined && rule.repositoryIds.includes(repositoryId))))
    .sort((left, right) => rank(right) - rank(left) || right.createdAt.localeCompare(left.createdAt))[0];
}

/** The choice as its agent can do it. A model or an effort that is gone gives way to the agent's own. */
function checkedChoice(choice: AgentChoice, { agents, needs, author, had, leaves, now }: PickInput, ofPerson: boolean): { choice: AgentChoice; why?: string } | { refused: string } {
  const agent = agents.find((candidate) => candidate.agent === choice.agent);
  if (!agent?.ready) return { refused: `${agent?.name ?? choice.agent} takes no work now${agent?.unready ? `: ${agent.unready.replace(/\.$/u, '')}` : ''}.` };
  if (author === choice.agent) return { refused: `${agent.name} wrote this change itself.` };
  const model = modelOf(agent, choice);
  const same = (other: AgentChoice) => other.agent === choice.agent && (modelOf(agent, other)?.id ?? other.model) === (model?.id ?? choice.model);
  if (had?.some(same)) return { refused: `${agent.name} worked on this before.` };
  if (atLimit(agent, model?.name, now)) return { refused: `${agent.name} is at its limit.` };
  if (!ofPerson && (leftOfLongest(agent.windows, model?.name, Date.parse(now)) ?? 100) < leaves) return { refused: `What is left of the limit of ${agent.name} stays for the person.` };
  const lacks = needs.find((ability) => !agent.can.includes(ability) || (ability === 'IMAGES' && model?.images === false));
  if (lacks) return { refused: `${agent.name} cannot ${{ IMAGES: 'see pictures', REVIEW: 'review', READ_ONLY: 'work without changing files' }[lacks]}.` };
  if (choice.model !== undefined && agent.models && !model) {
    const { model: gone, modelProvider: _provider, effort: _effort, serviceTier: _tier, ...rest } = choice;
    return { choice: rest, why: `${gone} is gone` };
  }
  if (choice.effort !== undefined && model?.efforts && !model.efforts.includes(choice.effort)) {
    const { effort, ...rest } = choice;
    return { choice: rest, why: `${model.name} has no effort "${effort}"` };
  }
  return { choice };
}

/** The model of a choice, or the one that its agent takes where none is chosen. */
function modelOf(agent: AgentFacts, { model, modelProvider }: Pick<AgentChoice, 'model' | 'modelProvider'>): AgentModelFacts | undefined {
  return agent.models?.find((candidate) => (model === undefined ? candidate.standard : candidate.id === model && (modelProvider === undefined || candidate.modelProvider === modelProvider)));
}

/** Whether a limit keeps an agent from a turn with this model: it said so itself, or its last turn stopped there and no other model's own limit explains it. */
function atLimit({ limit, windows }: Pick<AgentFacts, 'limit' | 'windows'>, model: string | undefined, now: string): boolean {
  const time = Date.parse(now);
  return usedUpWindow(windows, model, time) !== undefined ||
    (limit !== undefined && !windows?.some((window) => window.model !== undefined && usedUpWindow([window], window.model, time)));
}

/**
 * The settings with which an agent works at an access, in its own terms; none where it has no such access. An agent
 * without a reviewer of its own asks, and so does a model that offers none (`refused`: the presets that it lacks).
 */
export function accessSettings(presets: readonly AgentExecutionPolicyPreset[], access: Access, refused: readonly string[] = []): AgentExecutionSettings | undefined {
  const offered = presets.filter(({ id, offered: shown }) => shown !== false && !refused.includes(id));
  const asks = (reviewer: AgentExecutionPolicyPreset['approvalsReviewer']) => offered.find((preset) => preset.repositoryMutation !== 'DENY' && preset.approvalPolicy === 'on-request' && preset.approvalsReviewer === reviewer);
  const preset = {
    READ: () => offered.find(({ repositoryMutation }) => repositoryMutation === 'DENY'), ASK: () => asks('user'), REVIEWED: () => asks('auto_review') ?? asks('user'),
    FULL: () => offered.find(({ repositoryMutation, approvalPolicy }) => repositoryMutation === 'ALLOW' && approvalPolicy === 'never')
  }[access]();
  return preset && { sandbox: preset.sandbox, networkAccess: preset.networkAccess === 'REQUIRED', approvalPolicy: preset.approvalPolicy, approvalsReviewer: preset.approvalsReviewer };
}

/** The access that these settings give. */
export function accessOf({ sandbox, approvalPolicy, approvalsReviewer }: AgentExecutionSettings, presets: readonly AgentExecutionPolicyPreset[]): Access {
  const preset = presets.find((candidate) => candidate.sandbox === sandbox && candidate.approvalPolicy === approvalPolicy && candidate.approvalsReviewer === (approvalsReviewer ?? 'user'));
  if (preset?.repositoryMutation === 'DENY') return 'READ';
  if (approvalPolicy === 'never') return 'FULL';
  return approvalsReviewer === 'auto_review' ? 'REVIEWED' : 'ASK';
}

const plain = (words: string) => words.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every word is in the name, and a version begins as the one that was named: "gpt 5" is GPT-5.6, and "gpt 6" is not. */
function namesIt(words: string, name: string): boolean {
  const [asked, has] = [words.split(' '), name.split(' ')];
  const version = (parts: string[]) => parts.filter((part) => /^\d/u.test(part));
  return asked.every((word) => has.includes(word)) && version(asked).every((part, index) => version(has)[index] === part);
}

/**
 * What somebody named, as the agent knows it: "Opus", "high" is a model by its id and one of its efforts. What the
 * agent does not have is refused with what it has, so that nothing else runs in its place.
 */
export function readChoice(named: Pick<AgentChoice, 'agent' | 'model' | 'effort'>, agents: readonly AgentFacts[]): { choice: AgentChoice } | { refused: string } {
  const agent = agents.find((candidate) => candidate.agent === named.agent);
  if (!agent?.models) return { choice: named };
  const words = plain(named.model ?? '');
  const exact = agent.models.filter(({ id, name }) => plain(id) === words || plain(name) === words);
  // "Opus" fits several: the one that its agent takes by itself, or else the first of its own order.
  const fits = exact.length ? exact : agent.models.filter(({ id, name }) => namesIt(words, plain(id)) || namesIt(words, plain(name)));
  const model = named.model === undefined ? modelOf(agent, named) : fits.find(({ standard }) => standard) ?? fits[0];
  if (named.model !== undefined && !model) return { refused: `${agent.name} has no model "${named.model}". It has ${listed(agent.models.map(({ name }) => name))}.` };
  const effort = named.effort && (model?.efforts?.find((candidate) => plain(candidate) === plain(named.effort!)) ?? (model?.efforts ? undefined : named.effort));
  if (named.effort && !effort) {
    return { refused: `${model!.name} has no effort "${named.effort}". ${model!.efforts!.length ? `It has ${listed(model!.efforts!)}.` : 'It takes none.'}` };
  }
  return {
    choice: {
      agent: named.agent, ...(named.model !== undefined && model ? { model: model.id, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}) } : {}),
      ...(effort ? { effort } : {})
    }
  };
}

/**
 * The model and the effort that a turn ran with, where its agent reported others than it was asked for. What a session
 * had before the turn's own settings counts for nothing, and neither does what the agent did not say.
 */
export function ranOtherwise(run: Pick<RunRecord, 'sessionId' | 'startedAt' | 'endedAt' | 'requestedSettings'>, observed: ReadonlyArray<Pick<AgentSettingsObservationRecord, 'sessionId' | 'source' | 'observedAt' | 'settings'>>): Pick<AgentChoice, 'model' | 'effort'> | undefined {
  const own = observed.filter(({ sessionId, source, observedAt }) => sessionId === run.sessionId && !source.endsWith('_RESPONSE') && observedAt >= run.startedAt && (!run.endedAt || observedAt <= run.endedAt))
    .sort((left, right) => left.observedAt.localeCompare(right.observedAt));
  const last = (key: 'model' | 'reasoningEffort') => own.map(({ settings }) => settings[key]).filter((value) => value !== undefined).at(-1);
  const { model: askedModel, reasoningEffort: askedEffort } = run.requestedSettings;
  const [model, effort] = [last('model'), last('reasoningEffort')];
  const other = (askedModel !== undefined && model !== undefined && model !== askedModel) || (askedEffort !== undefined && effort !== undefined && effort !== askedEffort);
  return other ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined;
}

/** A part of a rule's sentence. One with a kind can be changed where it stands. `index`: which of those who take over. */
export interface SentencePart {
  text: string;
  changes?: 'KIND' | 'PROJECTS' | 'AGENT' | 'BACKUP';
  index?: number;
}

/** "Small fixes in storefront go to Grok 5, low, or to Sonnet if Grok can’t." */
export function ruleSentence({ use, backup, ...rule }: Pick<BotRule, 'kind' | 'repositoryIds' | 'use' | 'backup'>, names: { project(id: string): string; agent(choice: AgentChoice): string }): SentencePart[] {
  const kind = rule.kind === 'Interface' ? 'Interface work' : rule.kind;
  const projects = rule.repositoryIds?.map((id) => names.project(id));
  const who = (choice: AgentChoice) => [names.agent(choice), choice.effort].filter(Boolean).join(', ');
  return [
    { text: kind, changes: 'KIND' },
    ...(projects ? [{ text: ' in ' }, { text: listed(projects), changes: 'PROJECTS' as const }] : []),
    { text: kind.endsWith('s') ? ' go to ' : ' goes to ' },
    { text: who(use), changes: 'AGENT' },
    ...backup.flatMap((choice, index): SentencePart[] => [{ text: ', or to ' }, { text: who(choice), changes: 'BACKUP', index }]),
    { text: `${backup.length ? ` if ${agentOf(use.agent)} can’t` : ''}${rule.kind === REVIEWS ? `, or to someone else if ${agentOf(use.agent)} wrote it` : ''}.` }
  ];
}

function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
