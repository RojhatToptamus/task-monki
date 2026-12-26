import type { AgentModel, AgentRuntimeCatalog, AgentRuntimeState } from '../../agent';
import { exactKeys, fail, record, runtimeId, text, timestamp, wellFormed } from '../validation';

/** A runner's task runtime and the others a new task there may take: a few, never a catalog's worth. */
const RUNTIMES_MAX = 16;
const MODELS_MAX = 200;
const WAYS_MAX = 8;
const OPTIONS_MAX = 16;
const NAME_CHARACTERS = 100;
/** A model's own names may run longer than a runtime's, on one line, and its lists stay short. */
const MODEL_NAME_CHARACTERS = 500;
const MODEL_LIST_MAX = 32;
const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f]*$/u;
/** The whole answer: a runtime's descriptor and capabilities are small, its models bounded above. */
const CATALOG_MAX_CHARACTERS = 256 * 1024;

/**
 * A runner's answer to `getAgentRuntimeCatalog`: the runtimes a new task there may
 * take, as a picker reads them, and nothing of the runner's own. A runtime carries its descriptor,
 * a readiness and its capabilities, never its version, account, native catalog or session controls,
 * and only models it names. A runner that offers no choice answers no runtime.
 */
export function agentRuntimeCatalogResult(value: unknown): AgentRuntimeCatalog {
  if (JSON.stringify(value ?? null).length > CATALOG_MAX_CHARACTERS) fail('the catalog must be bounded');
  const catalog = record(value, 'the catalog');
  exactKeys(catalog, ['runtimes', 'models', 'defaultRuntimeId', 'refreshedAt'], [], 'the catalog');
  if (!Array.isArray(catalog.runtimes) || catalog.runtimes.length > RUNTIMES_MAX) fail('runtimes must be a bounded list');
  const runtimes = catalog.runtimes.map(runtimeEntry);
  const ids = new Set(runtimes.map((runtime) => runtime.preflight.runtime.id));
  const defaultRuntimeId = runtimeId(catalog.defaultRuntimeId, 'defaultRuntimeId');
  if (runtimes.length > 0 && runtimes[0]!.preflight.runtime.id !== defaultRuntimeId) fail('the task runtime must come first');
  timestamp(catalog, 'refreshedAt');
  if (!Array.isArray(catalog.models) || catalog.models.length > MODELS_MAX) fail('models must be a bounded list');
  const models = catalog.models.map(modelEntry);
  if (models.some((model) => model.runtimeId !== defaultRuntimeId)) fail('a model must be the task runtime\'s');
  if (ids.size !== runtimes.length) fail('a runtime is listed once');
  return { runtimes, models, defaultRuntimeId, refreshedAt: catalog.refreshedAt as string };
}

function runtimeEntry(value: unknown): AgentRuntimeState {
  const runtime = record(value, 'a runtime');
  exactKeys(runtime, ['preflight', 'models', 'refreshedAt'], [], 'a runtime');
  timestamp(runtime, 'refreshedAt');
  const preflight = record(runtime.preflight, 'preflight');
  exactKeys(preflight, ['runtime', 'readiness', 'capabilities'], [], 'preflight');
  const descriptor = record(preflight.runtime, 'preflight.runtime');
  exactKeys(descriptor, ['id', 'displayName', 'kind', 'transport', 'lifecycleScope', 'ways'], ['startupPolicy', 'billing', 'options'], 'preflight.runtime');
  const id = runtimeId(descriptor.id, 'preflight.runtime.id');
  text(descriptor.displayName, 'preflight.runtime.displayName', NAME_CHARACTERS);
  for (const key of ['kind', 'transport', 'lifecycleScope'] as const) text(descriptor[key], `preflight.runtime.${key}`, NAME_CHARACTERS);
  if (descriptor.startupPolicy !== undefined) text(descriptor.startupPolicy, 'preflight.runtime.startupPolicy', NAME_CHARACTERS);
  if (descriptor.billing !== undefined) {
    const billing = record(descriptor.billing, 'preflight.runtime.billing');
    exactKeys(billing, ['provider'], ['plan'], 'preflight.runtime.billing');
    text(billing.provider, 'billing.provider', NAME_CHARACTERS);
    if (billing.plan !== undefined) text(billing.plan, 'billing.plan', NAME_CHARACTERS);
  }
  if (!Array.isArray(descriptor.ways) || descriptor.ways.length > WAYS_MAX) fail('preflight.runtime.ways must be a bounded list');
  for (const way of descriptor.ways) exactKeys(record(way, 'a way'), ['kind', 'way'], ['signIn', 'runner'], 'a way');
  if (descriptor.options !== undefined && (!Array.isArray(descriptor.options) || descriptor.options.length > OPTIONS_MAX)) fail('preflight.runtime.options must be a bounded list');
  const readiness = record(preflight.readiness, 'preflight.readiness');
  if (typeof readiness.canStart !== 'boolean') fail('preflight.readiness.canStart must be a boolean');
  const capabilities = record(preflight.capabilities, 'preflight.capabilities');
  if (capabilities.runtimeId !== id) fail('preflight.capabilities must be the runtime\'s own');
  if (!Array.isArray(runtime.models) || runtime.models.length > MODELS_MAX) fail('models must be a bounded list');
  const models = runtime.models.map(modelEntry);
  if (models.some((model) => model.runtimeId !== id)) fail('a runtime\'s model names another runtime');
  return { ...(runtime as unknown as AgentRuntimeState), models };
}

/** A model as a runner's answer carries it, in a runtime catalog and in a connection's: by name, without the runtime's own metadata. */
export function modelEntry(value: unknown): AgentModel {
  const model = record(value, 'a model');
  exactKeys(model, ['id', 'runtimeId', 'model', 'displayName', 'hidden', 'supportedReasoningEfforts', 'serviceTiers', 'inputModalities', 'isDefault'],
    ['modelProvider', 'defaultReasoningEffort'], 'a model');
  const strings = (key: string) => {
    const list = model[key];
    if (!Array.isArray(list) || list.length > MODEL_LIST_MAX) fail(`${key} must be a bounded list`);
    return list.map((item, index) => line(item, `${key}[${index}]`, NAME_CHARACTERS));
  };
  for (const key of ['hidden', 'isDefault']) if (typeof model[key] !== 'boolean') fail(`${key} must be a boolean`);
  return {
    id: line(model.id, 'id'), runtimeId: line(model.runtimeId, 'runtimeId'), model: line(model.model, 'model'), displayName: line(model.displayName, 'displayName'),
    hidden: model.hidden as boolean, supportedReasoningEfforts: strings('supportedReasoningEfforts'), serviceTiers: strings('serviceTiers'),
    inputModalities: strings('inputModalities'), isDefault: model.isDefault as boolean,
    ...optionalLine(model, 'modelProvider'), ...optionalLine(model, 'defaultReasoningEffort')
  } as AgentModel;
}

function line(value: unknown, label: string, most = MODEL_NAME_CHARACTERS): string {
  if (typeof value !== 'string' || value.length > most || !ONE_LINE.test(value)) fail(`${label} must be one line of text`);
  wellFormed(value, label);
  return value;
}

function optionalLine(source: Record<string, unknown>, key: string): Record<string, string> {
  return source[key] === undefined ? {} : { [key]: line(source[key], key) };
}
