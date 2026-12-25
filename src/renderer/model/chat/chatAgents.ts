import type { AgentExecutionPolicyPreset, AgentExecutionSettings, AgentModel, AgentRuntimeState } from '../../../shared/contracts';
import type { ConnectionCatalog } from '../../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../../shared/connections';
import { formatReasoningEffort, resolveReasoningEffort, selectModel } from '../agentExecutionSettings';
import { inferAgentPermissionMode, matchingExecutionPolicyPreset, settingsForExecutionPolicyPreset } from '../agentPermissions';
import { connectionRuntimeIds, connectionRuntimeState, modelConnectionId, namedConnection, type ActiveConnections } from '../connections';
import { runtimeReadinessView } from '../runtimeReadiness';

/** The agents and models a message can go to. */
export interface AgentCatalog {
  models: readonly AgentModel[];
  runtimes: readonly AgentRuntimeState[];
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  activeConnections?: ActiveConnections;
}

export interface ModelChoice {
  runtimeId: string;
  model: string;
  modelProvider?: string;
}

export interface ModelRow extends ModelChoice {
  key: string;
  label: string;
  efforts: readonly string[];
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
  rows: ModelRow[];
}

/** Lists of up to this many models need no search box: typing filters them. */
export const SHORT_MODEL_LIST = 12;
export const RECENT_MODELS = 3;

export function agentName(catalog: Pick<AgentCatalog, 'runtimes'> | undefined, runtimeId: string): string {
  return catalog?.runtimes.find((runtime) => runtime.preflight.runtime.id === runtimeId)?.preflight.runtime.displayName ?? KNOWN_NAMES[runtimeId] ?? 'The agent';
}

/** For a chat whose agents the page has not read. */
const KNOWN_NAMES: Readonly<Record<string, string>> = {
  codex: 'Codex', 'claude-agent-acp': 'Claude', opencode: 'OpenCode', 'grok-acp': 'Grok', 'antigravity-acp': 'Antigravity'
};

function readiness(catalog: AgentCatalog, runtime: AgentRuntimeState) {
  const id = runtime.preflight.runtime.id;
  const connection = catalog.connections && connectionRuntimeIds(catalog.connections).has(id)
    ? namedConnection(catalog.connections, id, undefined, catalog.activeConnections ?? {}) : undefined;
  const state = connectionRuntimeState(runtime, connection, catalog.connectionCatalogs?.find((item) => item.connectionId === connection?.id));
  return { connection, view: runtimeReadinessView(state) };
}

/** Each agent's models under the agent's name, or under the provider's where the agent serves several. */
export function modelGroups(catalog: AgentCatalog, query = ''): ModelGroup[] {
  const wanted = query.trim().toLocaleLowerCase();
  return catalog.runtimes.flatMap((runtime): ModelGroup[] => {
    const { id, displayName } = runtime.preflight.runtime;
    const { connection, view } = readiness(catalog, runtime);
    const own = catalog.models.filter((model) => model.runtimeId === id && !model.hidden &&
      (!connection || !modelConnectionId(model) || modelConnectionId(model) === connection.id));
    const providers = new Set(own.map((model) => model.modelProvider ?? ''));
    const groups = new Map<string, ModelGroup>();
    for (const model of own) {
      const provider = providers.size > 1 ? model.modelProvider ?? '' : '';
      const name = provider ? `${displayName}, ${providerName(provider)}` : displayName;
      const label = model.displayName || model.model;
      if (wanted && !`${name} ${label} ${model.model}`.toLocaleLowerCase().includes(wanted)) continue;
      const key = `${id}:${provider}`;
      const group = groups.get(key) ?? { key, name, runtimeId: id, rows: [] };
      group.rows.push({
        key: `${id}/${model.modelProvider ?? ''}/${model.model}`, runtimeId: id, model: model.model, label,
        ...(model.modelProvider ? { modelProvider: model.modelProvider } : {}), efforts: model.supportedReasoningEfforts
      });
      groups.set(key, group);
    }
    const note = view.canStart ? undefined : view.detail;
    const unread = !note && own.length <= 1 && runtime.preflight.capabilities.modelCatalog.activation === 'EXPLICIT';
    const listed = [...groups.values()].map((group) => ({ ...group, ...(note ? { note, rows: [] } : {}), ...(unread ? { unread } : {}) }));
    if (listed.length) return listed;
    return wanted ? [] : [{ key: id, name: displayName, runtimeId: id, rows: [], note: note ?? 'No models yet', ...(unread ? { unread } : {}) }];
  });
}

const PROVIDERS: Readonly<Record<string, string>> = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'github-copilot': 'GitHub Copilot', openrouter: 'OpenRouter', xai: 'xAI', groq: 'Groq', opencode: 'OpenCode Zen'
};

function providerName(id: string): string {
  return PROVIDERS[id] ?? id.split(/[-_]/u).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

export function findModel(catalog: Pick<AgentCatalog, 'models'>, choice: Pick<AgentExecutionSettings, 'runtimeId' | 'model' | 'modelProvider'>): AgentModel | undefined {
  return choice.model ? catalog.models.find((model) => model.runtimeId === choice.runtimeId && model.model === choice.model &&
    (!choice.modelProvider || !model.modelProvider || model.modelProvider === choice.modelProvider)) : undefined;
}

/**
 * The model as a control shows it. The name alone is enough, unless two agents offer a model of that
 * name; `spoken` always has the agent too.
 */
export function modelWords(catalog: AgentCatalog, choice: Pick<AgentExecutionSettings, 'runtimeId' | 'model' | 'modelProvider'>): { shown: string; spoken: string } {
  const agent = agentName(catalog, choice.runtimeId ?? '');
  const known = findModel(catalog, choice) ?? (choice.model ? undefined : catalog.models.find((model) => model.runtimeId === choice.runtimeId && model.isDefault));
  const label = known?.displayName ?? choice.model ?? `${agent}, its default`;
  const twins = new Set(catalog.models.filter((model) => (model.displayName || model.model) === label).map((model) => model.runtimeId));
  return { shown: twins.size > 1 ? `${label} in ${agent}` : label, spoken: `${label} in ${agent}` };
}

/** What the next turn runs with, from the person's choice, what the last turn ran with, and the task's own settings. */
export function chosenSettings(input: {
  choice?: AgentExecutionSettings; last?: AgentExecutionSettings; task?: AgentExecutionSettings; runtimeId: string;
}): AgentExecutionSettings & { runtimeId: string } {
  const runtimeId = input.choice?.runtimeId ?? input.runtimeId;
  const own = [input.task, input.last, input.choice].filter((settings) => settings && (settings.runtimeId ?? input.runtimeId) === runtimeId);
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
  const presets = accessPresets(catalog, choice.runtimeId);
  // The access that reads the same to the person, whatever each agent calls it.
  const wanted = accessWords(current, acceptsEdits(accessPresets(catalog, current.runtimeId ?? '')));
  const preset = presets.find((candidate) => accessWords(settingsForExecutionPolicyPreset(candidate), acceptsEdits(presets)) === wanted) ??
    matchingExecutionPolicyPreset(presets, current) ??
    presets.find((candidate) => candidate.sandbox !== 'DANGER_FULL_ACCESS' && candidate.repositoryMutation === 'ALLOW') ?? presets[0];
  return preset ? { ...next, ...settingsForExecutionPolicyPreset(preset, { networkAccess: current.networkAccess }) } : next;
}

export function effortWords(effort: string | undefined): string | undefined {
  return effort ? formatReasoningEffort(effort) : undefined;
}

function accessPresets(catalog: Pick<AgentCatalog, 'runtimes'>, runtimeId: string): readonly AgentExecutionPolicyPreset[] {
  return catalog.runtimes.find((runtime) => runtime.preflight.runtime.id === runtimeId)?.preflight.capabilities.executionPolicy.presets ?? [];
}

/** Whether the agent can take edits without asking, which is what "Can edit" says then. */
function acceptsEdits(presets: readonly AgentExecutionPolicyPreset[]): boolean {
  return presets.some((preset) => preset.approvalPolicy === 'auto-accept-edits');
}

export interface AccessChoice {
  key: string;
  label: string;
  selected: boolean;
  settings: AgentExecutionSettings;
}

/** What the agent may do in this chat, in the person's words: only what the agent offers. */
export function accessChoices(catalog: Pick<AgentCatalog, 'runtimes'>, settings: AgentExecutionSettings): AccessChoice[] {
  const presets = accessPresets(catalog, settings.runtimeId ?? '');
  const accepts = acceptsEdits(presets);
  const current = matchingExecutionPolicyPreset(presets, settings);
  const seen = new Set<string>();
  return presets.flatMap((preset) => {
    const label = accessWords(settingsForExecutionPolicyPreset(preset), accepts);
    if (seen.has(label)) return [];
    seen.add(label);
    return [{ key: `${preset.sandbox}:${preset.approvalPolicy}:${preset.approvalsReviewer}`, label, selected: preset === current, settings: settingsForExecutionPolicyPreset(preset, { networkAccess: settings.networkAccess }) }];
  });
}

export function accessWords(settings: AgentExecutionSettings, acceptsEdits = false): string {
  if (settings.sandbox === 'READ_ONLY') return 'Can read';
  switch (inferAgentPermissionMode(settings)) {
    case 'FULL_ACCESS': return 'Full access';
    case 'AUTO_ACCEPT_EDITS': return 'Can edit';
    case 'APPROVE_FOR_ME': return 'Can edit, a reviewer approves';
    case 'RESTRICTED': return 'Can edit, never asks';
    case 'ASK_FOR_APPROVAL': return acceptsEdits ? 'Asks first' : 'Can edit';
    default: return 'Own access';
  }
}
