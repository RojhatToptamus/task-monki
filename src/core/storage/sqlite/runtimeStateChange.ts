import type { AgentRuntimeStoreState } from '../../../shared/agentRuntime';
import { listChange, type ListChange } from './listChange';
import { sameRecord } from './sameRecord';

/** The state's lists, each before the lists that refer to it. */
export const RUNTIME_COLLECTIONS = [
  'servers', 'sessions', 'runs', 'queueEntries', 'telemetryRecords', 'artifacts', 'items', 'interactions',
  'planRevisions', 'usageSnapshots', 'settingsObservations', 'subagentObservations'
] as const satisfies ReadonlyArray<keyof AgentRuntimeStoreState>;
export type RuntimeCollection = (typeof RUNTIME_COLLECTIONS)[number];
export type RuntimeCollectionRecord<K extends RuntimeCollection> = AgentRuntimeStoreState[K][number];

export type RuntimeStateChange = { readonly [K in RuntimeCollection]: ListChange<RuntimeCollectionRecord<K>> };

/**
 * A state for a write to change: lists of its own, with the records of `state` themselves. No record changes in
 * place, a write puts another one in its place, so what a write did shows without a look into any other record.
 */
export function draftOf(state: AgentRuntimeStoreState): AgentRuntimeStoreState {
  return {
    ...state,
    ...Object.fromEntries(RUNTIME_COLLECTIONS.map((key) => [key, [...state[key]]])) as Pick<AgentRuntimeStoreState, RuntimeCollection>
  };
}

/**
 * What `next` changed. Each record it wrote becomes the state's own, frozen copy, so that no caller can change what
 * is stored; one that says the same as before gives its place back to the stored one. A list with the same records
 * stays the same list.
 */
export function runtimeStateChange(previous: AgentRuntimeStoreState, next: AgentRuntimeStoreState): RuntimeStateChange {
  return Object.fromEntries(RUNTIME_COLLECTIONS.map((key) => {
    const change = collectionChange<{ id: string }>(previous[key], next[key]);
    if (!change.written.length && !change.removed.length) (next as unknown as Record<string, unknown>)[key] = previous[key];
    return [key, change];
  })) as unknown as RuntimeStateChange;
}

export function changedNothing(change: RuntimeStateChange): boolean {
  return RUNTIME_COLLECTIONS.every((key) => change[key].written.length === 0 && change[key].removed.length === 0);
}

function collectionChange<T extends { id: string }>(previous: readonly T[], next: T[]): ListChange<T> {
  const change = listChange(previous, next);
  const written: Array<{ record: T; before?: T }> = [];
  for (const { record, before } of change.written) {
    const index = next.indexOf(record);
    if (before && sameRecord(before, record)) {
      next[index] = before;
      continue;
    }
    const stored = storedCopy(record);
    next[index] = stored;
    written.push(before ? { record: stored, before } : { record: stored });
  }
  return { written, removed: change.removed };
}

/** A record as a load would give it, frozen: what stands in memory is what stands in the database. */
export function storedCopy<T extends object>(record: T): T {
  return frozen(JSON.parse(JSON.stringify(record)) as T);
}

/** Freezes a record with all it holds. */
export function frozen<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const part of Object.values(value)) frozen(part);
  return Object.freeze(value);
}
