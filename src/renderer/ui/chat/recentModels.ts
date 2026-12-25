import type { ModelChoice } from '../../model/chat/chatAgents';

const KEY = 'tm-recent-models';
const KEPT = 8;

/** The models the person used last on this computer, the newest first. */
export function recentModels(): ModelChoice[] {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter((item): item is ModelChoice => typeof item?.runtimeId === 'string' && typeof item?.model === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberModel(choice: ModelChoice): void {
  const same = (item: ModelChoice) => item.runtimeId === choice.runtimeId && item.model === choice.model && item.modelProvider === choice.modelProvider;
  try {
    window.localStorage.setItem(KEY, JSON.stringify([
      { runtimeId: choice.runtimeId, model: choice.model, ...(choice.modelProvider ? { modelProvider: choice.modelProvider } : {}) },
      ...recentModels().filter((item) => !same(item))
    ].slice(0, KEPT)));
  } catch {
    // Without storage the list simply has no recent models.
  }
}

/** A model that its agent no longer knows leaves the recent ones. */
export function forgetModel(choice: ModelChoice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(recentModels().filter((item) => !(item.runtimeId === choice.runtimeId && item.model === choice.model))));
  } catch {
    // As above.
  }
}
