import type { AgentModel } from '../../shared/contracts';

const KEY = 'tm-model-names';
const KEPT = 200;

/** The names of models as their agents gave them, by agent and id: an agent that is not asked yet is still named rightly. */
export function keptModelNames(): Readonly<Record<string, string>> {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as unknown;
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept as Record<string, string> : {};
  } catch {
    return {};
  }
}

export function keepModelNames(models: readonly AgentModel[]): void {
  const before = keptModelNames();
  const now = Object.fromEntries(models.flatMap((model) => (model.displayName && model.displayName !== model.model ? [[`${model.runtimeId}/${model.model}`, model.displayName]] : [])));
  if (Object.entries(now).every(([key, name]) => before[key] === name)) return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries({ ...before, ...now }).slice(-KEPT))));
  } catch {
    // Without storage a model that is not read yet has the name that its id gives.
  }
}
