import { accessIn } from '../../../shared/chat';
import { AGENT_NAMES, isAgentId } from '../../../shared/agent';
import { BOT_EXTENSION, projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import type { AgentExecutionPolicyPreset, AgentExecutionSettings, AgentModel, AgentRuntimeState } from '../../../shared/contracts';
import type { ConnectionCatalog } from '../../../shared/connectionCatalog';
import { systemConnectionId, type ConnectionSummary } from '../../../shared/connections';
import { nearUsageLimit } from '../../../shared/usageLimits';
import { formatReasoningEffort, resolveReasoningEffort, selectModel } from '../agentExecutionSettings';
import { matchingExecutionPolicyPreset, presetRefusal, settingsForExecutionPolicyPreset } from '../agentPermissions';
import { connectionRuntimeIds, connectionRuntimeState, modelConnectionId, namedConnection, type ActiveConnections } from '../connections';
import { comingTime } from '../formatting';
import { runtimeReadinessView } from '../runtimeReadiness';

/** The agents and models a message can go to. */
export interface AgentCatalog {
  models: readonly AgentModel[];
  runtimes: readonly AgentRuntimeState[];
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  activeConnections?: ActiveConnections;
  /** Names of models that no catalog holds now, by `agent/id`. */
  names?: Readonly<Record<string, string>>;
  /** The agent and model that new work starts with. */
  usual?: AgentExecutionSettings & { runtimeId: string };
}

/** The agents of a chat that changes no files, as a side chat or the Preview's: one that cannot answer there is not a choice. */
export function agentsThat(catalog: AgentCatalog, work: 'READING_CHAT' | 'PREVIEW_AGENT' | 'BOT'): AgentCatalog {
  return withRuntimes(catalog, catalog.runtimes.filter((runtime) => projectAgentExecutionSupport(runtime.preflight.capabilities, work).supported));
}

/** The agents of a bot's chat: those that can speak for it, and those that say why they cannot now. */
export function botAgents(catalog: AgentCatalog): AgentCatalog {
  return withRuntimes(catalog, catalog.runtimes.filter(({ preflight }) => preflight.capabilities.extensions[BOT_EXTENSION]));
}

/** Why an agent cannot speak for a bot. */
export function noVoiceReason({ preflight }: AgentRuntimeState): string | undefined {
  const support = projectAgentExecutionSupport(preflight.capabilities, 'BOT');
  return support.supported ? undefined : support.reason;
}

function withRuntimes(catalog: AgentCatalog, runtimes: AgentRuntimeState[]): AgentCatalog {
  if (runtimes.length === catalog.runtimes.length) return catalog;
  const ids = new Set(runtimes.map((runtime) => runtime.preflight.runtime.id));
  return { ...catalog, runtimes, models: catalog.models.filter((model) => ids.has(model.runtimeId)) };
}

/** What a chat starts with where the agent of `settings` is none of its agents: what new work starts with, or else the first agent that takes work. */
export function ableSettings(every: AgentCatalog, able: AgentCatalog, settings: AgentExecutionSettings & { runtimeId: string }): AgentExecutionSettings & { runtimeId: string } {
  const has = (catalog: AgentCatalog) => catalog.runtimes.some((runtime) => runtime.preflight.runtime.id === settings.runtimeId);
  if (!has(every) || has(able)) return settings;
  return able.usual && takesWork(able, able.usual.runtimeId) ? able.usual : otherAgentsModel(able, settings.runtimeId) ?? settings;
}

export interface ModelChoice {
  runtimeId: string;
  model: string;
  modelProvider?: string;
}

/** What a page may say against an agent or one of its models, for the work it chooses them for. */
export interface ModelLimits {
  agent?(runtime: AgentRuntimeState): string | undefined;
  model?(model: AgentModel, runtime: AgentRuntimeState): string | undefined;
}

export interface ModelGroup {
  key: string;
  /** Whose models these are: the agent, and under it the provider where one agent serves several. */
  name: string;
  runtimeId: string;
  /** Said on the heading's line: why the agent cannot run. */
  note?: string;
  /** The agent names its models only when asked, and was not asked yet. */
  unread?: true;
  /** The agent only needs the person's account. */
  unconnected?: true;
  models: AgentModel[];
}

/** An agent's first models in its own order; the others stand behind one row. */
export const MODELS_SHOWN = 3;

export function agentName(catalog: Pick<AgentCatalog, 'runtimes'> | undefined, runtimeId: string): string {
  return catalog?.runtimes.find((runtime) => runtime.preflight.runtime.id === runtimeId)?.preflight.runtime.displayName ?? (isAgentId(runtimeId) ? AGENT_NAMES[runtimeId] : 'The agent');
}

function readiness(catalog: AgentCatalog, runtime: AgentRuntimeState) {
  const id = runtime.preflight.runtime.id;
  const connection = catalog.connections && connectionRuntimeIds(catalog.connections).has(id)
    ? namedConnection(catalog.connections, id, undefined, catalog.activeConnections ?? {}) : undefined;
  const state = connectionRuntimeState(runtime, connection, catalog.connectionCatalogs?.find((item) => item.connectionId === connection?.id));
  return { connection, view: runtimeReadinessView(state) };
}

/**
 * Each agent's models under the agent's name, or under the provider's where the agent serves several, in
 * the agent's own order.
 */
export function modelGroups(catalog: AgentCatalog, limits: ModelLimits = {}): ModelGroup[] {
  return catalog.runtimes.flatMap((runtime): ModelGroup[] => {
    const { id, displayName } = runtime.preflight.runtime;
    // An agent that the person turned off is not a choice.
    if (runtime.preflight.readiness.status === 'DISABLED') return [];
    const { connection, view } = readiness(catalog, runtime);
    if (connection && connection.state !== 'connected') {
      return [{ key: id, name: displayName, runtimeId: id, models: [], unconnected: true, note: view.canStart ? 'Not connected' : view.detail }];
    }
    const own = catalog.models.filter((model) => model.runtimeId === id && !model.hidden &&
      (!connection || !modelConnectionId(model) || modelConnectionId(model) === connection.id));
    const note = limits.agent?.(runtime) ?? (view.canStart ? undefined : view.detail);
    const unread = !note && own.length <= 1 && runtime.preflight.capabilities.modelCatalog.activation === 'EXPLICIT' &&
      runtime.preflight.readiness.checks.modelCatalog !== 'AVAILABLE';
    if (note || !own.length) return [{ key: id, name: displayName, runtimeId: id, models: [], ...(note ? { note } : {}), ...(unread ? { unread } : {}) }];
    const several = new Set(own.map((model) => model.modelProvider ?? '')).size > 1;
    const listed = new Map<string, ModelGroup>();
    for (const model of own) {
      const provider = several ? model.modelProvider ?? '' : '';
      const { by = providerName(provider) } = modelLabel(model);
      const key = `${id}:${provider}`;
      const group = listed.get(key) ?? { key, name: by && by !== displayName ? `${displayName}, ${by}` : displayName, runtimeId: id, models: [], ...(unread ? { unread } : {}) };
      group.models.push(model);
      listed.set(key, group);
    }
    return [...listed.values()];
  });
}

/**
 * Said beside the choice of agent and model where the account's limit is nearly used up; nothing while there is
 * enough, and nothing for an agent that does not say.
 */
export function usageWords(catalog: AgentCatalog, settings: AgentExecutionSettings, now = Date.now()): string | undefined {
  const { runtimeId } = settings;
  if (!runtimeId) return undefined;
  const connection = namedConnection(catalog.connections, runtimeId, settings.connectionId, catalog.activeConnections ?? {});
  const id = connection?.id ?? systemConnectionId(runtimeId);
  const model = findModel(catalog, settings);
  const near = nearUsageLimit(catalog.connectionCatalogs?.find((item) => item.connectionId === id)?.usage, model ? modelLabel(model).label : settings.model, now);
  if (!near) return undefined;
  const whose = near.model ?? agentName(catalog, runtimeId);
  const time = comingTime(near.resetsAt, now);
  return near.usedPercent >= 100 ? `${whose}’s limit ends at ${time}.` : `${whose} has ${Math.max(1, Math.round(100 - near.usedPercent))}% of its limit left until ${time}.`;
}

/** Whether an agent can take work now. */
export function takesWork(catalog: AgentCatalog, runtimeId: string): boolean {
  return modelGroups(catalog).some((group) => group.runtimeId === runtimeId && !group.note);
}

/** Another agent that can take the work now, with its own first choice of model. */
export function otherAgentsModel(catalog: AgentCatalog, runtimeId: string): ModelChoice | undefined {
  const model = modelGroups(catalog).find((group) => group.runtimeId !== runtimeId && !group.note && group.models.length)?.models
    .reduce((first, candidate) => (candidate.isDefault && !first.isDefault ? candidate : first));
  return model && { runtimeId: model.runtimeId, model: model.model, ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}) };
}

/** An agent that serves the models of several providers can write "Provider / Model". */
export function modelLabel(model: AgentModel): { by?: string; label: string } {
  const whole = model.displayName || model.model;
  const at = model.modelProvider ? whole.indexOf(' / ') : -1;
  return at > 0 ? { by: whole.slice(0, at), label: whole.slice(at + 3) } : { label: whole };
}

/** The name of a model that no catalog holds now: the one its agent gave it before, or its id in words. */
export function modelNameOf(catalog: Pick<AgentCatalog, 'names'>, choice: { runtimeId?: string; model: string }): string {
  const kept = catalog.names?.[`${choice.runtimeId}/${choice.model}`];
  if (kept) return kept;
  return choice.model.slice(choice.model.lastIndexOf('/') + 1).split(/[-_\s]+/u).filter(Boolean)
    // Letters without a vowel are an abbreviation.
    .map((part) => (/^[^\daeiouy]+$/iu.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1))).join(' ') || choice.model;
}

function providerName(id: string): string {
  return id.split(/[-_]/u).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

export function findModel(catalog: Pick<AgentCatalog, 'models'>, choice: Pick<AgentExecutionSettings, 'runtimeId' | 'model' | 'modelProvider'>): AgentModel | undefined {
  return choice.model ? catalog.models.find((model) => model.runtimeId === choice.runtimeId && model.model === choice.model &&
    (!choice.modelProvider || !model.modelProvider || model.modelProvider === choice.modelProvider)) : undefined;
}

/**
 * The model as a control shows it. The name alone is enough, unless two agents, or two providers of one
 * agent, offer a model of that name; `spoken` always has the agent too.
 */
export function modelWords(catalog: AgentCatalog, choice: Pick<AgentExecutionSettings, 'runtimeId' | 'model' | 'modelProvider'>): { shown: string; spoken: string } {
  const agent = agentName(catalog, choice.runtimeId ?? '');
  const known = findModel(catalog, choice) ?? (choice.model ? undefined : catalog.models.find((model) => model.runtimeId === choice.runtimeId && model.isDefault));
  const { by, label } = known ? modelLabel(known) : { by: undefined, label: choice.model ? modelNameOf(catalog, { runtimeId: choice.runtimeId, model: choice.model }) : `${agent}, its default` };
  const twins = catalog.models.filter((model) => modelLabel(model).label === label);
  const whole = by && twins.some((model) => model.runtimeId === known!.runtimeId && modelLabel(model).by !== by) ? `${label} from ${by}` : label;
  const named = catalog.runtimes.some((runtime) => runtime.preflight.runtime.id === choice.runtimeId) || isAgentId(choice.runtimeId);
  return { shown: twins.some((model) => model.runtimeId !== twins[0]!.runtimeId) ? `${whole} in ${agent}` : whole, spoken: named ? `${whole} in ${agent}` : whole };
}

/**
 * What the next turn runs with, from the person's choice, what the last turn ran with, and the task's own settings. In the `main` chat
 * of a task the access is the task's own: its last turn can have had more, for that turn alone.
 */
export function chosenSettings(input: {
  choice?: AgentExecutionSettings; last?: AgentExecutionSettings; task?: AgentExecutionSettings; main?: boolean; runtimeId: string;
}): AgentExecutionSettings & { runtimeId: string } {
  const runtimeId = input.choice?.runtimeId ?? input.runtimeId;
  const access = input.main && input.task ? { ...(input.task.runtimeId ? { runtimeId: input.task.runtimeId } : {}), ...accessIn(input.task) } : undefined;
  const own = [input.task, input.last, access, input.choice].filter((settings) => settings && (settings.runtimeId ?? input.runtimeId) === runtimeId);
  const merged = Object.assign({}, ...own.map((settings) => Object.fromEntries(Object.entries(settings!).filter(([, value]) => value !== undefined)))) as AgentExecutionSettings;
  return { ...merged, runtimeId };
}

/** The settings of a newly chosen model: its own effort where the kept one does not exist there, and access in its agent's terms. */
export function withModel(catalog: AgentCatalog, current: AgentExecutionSettings, choice: ModelChoice): AgentExecutionSettings {
  const model = findModel(catalog, choice) ?? selectModel([...catalog.models], choice.model, choice.runtimeId, choice.modelProvider);
  const next: AgentExecutionSettings = {
    ...current, runtimeId: choice.runtimeId, model: choice.model, modelProvider: choice.modelProvider,
    reasoningEffort: resolveReasoningEffort(model, current.reasoningEffort)
  };
  delete next.connectionId;
  if (choice.runtimeId === current.runtimeId) return next;
  const presets = accessPresets(catalog, choice.runtimeId).filter((preset) => !presetRefusal(preset, model));
  // The access that reads the same to the person, whatever each agent calls it.
  const wanted = accessWords(catalog, current);
  // Where the next agent has none of that name, it asks the person.
  const preset = presets.find((candidate) => candidate.label === wanted) ??
    presets.find((candidate) => candidate.approvalPolicy === 'on-request' && candidate.approvalsReviewer === 'user') ?? presets[0];
  return preset ? { ...next, ...settingsForExecutionPolicyPreset(preset) } : next;
}

export function effortWords(effort: string | undefined): string | undefined {
  return effort ? formatReasoningEffort(effort) : undefined;
}

function accessPresets(catalog: Pick<AgentCatalog, 'runtimes'>, runtimeId: string): readonly AgentExecutionPolicyPreset[] {
  return catalog.runtimes.find((runtime) => runtime.preflight.runtime.id === runtimeId)?.preflight.capabilities.executionPolicy.presets ?? [];
}

/** What the agent of these settings may do, and which of it they say. */
export function accessOf(catalog: Pick<AgentCatalog, 'runtimes'>, settings: AgentExecutionSettings): { presets: readonly AgentExecutionPolicyPreset[]; selected: AgentExecutionPolicyPreset | undefined } {
  const presets = accessPresets(catalog, settings.runtimeId ?? '');
  return { presets, selected: matchingExecutionPolicyPreset(presets, settings) };
}

/** The agent's words for the access of these settings; none where they match nothing that it offers. */
export function accessWords(catalog: Pick<AgentCatalog, 'runtimes'>, settings: AgentExecutionSettings): string | undefined {
  return accessOf(catalog, settings).selected?.label;
}
