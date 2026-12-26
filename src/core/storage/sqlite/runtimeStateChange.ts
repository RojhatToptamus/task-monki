import type { AgentRuntimeStoreState } from '../../../shared/agentRuntime';
import { sameRecord } from './sameRecord';

/** The state's lists, each before the lists that refer to it. */
export const RUNTIME_COLLECTIONS = [
  'servers', 'sessions', 'runs', 'queueEntries', 'telemetryRecords', 'artifacts', 'items', 'interactions',
  'planRevisions', 'usageSnapshots', 'settingsObservations', 'subagentObservations', 'events'
] as const satisfies ReadonlyArray<keyof AgentRuntimeStoreState>;
export type RuntimeCollection = (typeof RUNTIME_COLLECTIONS)[number];
export type RuntimeCollectionRecord<K extends RuntimeCollection> = AgentRuntimeStoreState[K][number];

/** What one write did to a list. `before` is the record that a written one replaces, none where it is new. */
export interface CollectionChange<T> {
  written: ReadonlyArray<{ record: T; before?: T }>;
  removed: readonly T[];
}
export type RuntimeStateChange = { readonly [K in RuntimeCollection]: CollectionChange<RuntimeCollectionRecord<K>> };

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
 * is stored; one that says the same as before gives its place back to the stored one.
 */
export function runtimeStateChange(previous: AgentRuntimeStoreState, next: AgentRuntimeStoreState): RuntimeStateChange {
  return Object.fromEntries(
    RUNTIME_COLLECTIONS.map((key) => [key, collectionChange<{ id: string }>(previous[key], next[key])])
  ) as unknown as RuntimeStateChange;
}

export function changedNothing(change: RuntimeStateChange): boolean {
  return RUNTIME_COLLECTIONS.every((key) => change[key].written.length === 0 && change[key].removed.length === 0);
}

function collectionChange<T extends { id: string }>(previous: readonly T[], next: T[]): CollectionChange<T> {
  // A write touches a record or two: the equal beginning and the equal end cost one comparison of objects each.
  let start = 0;
  let [previousEnd, nextEnd] = [previous.length, next.length];
  while (start < previousEnd && start < nextEnd && previous[start] === next[start]) start += 1;
  while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === next[nextEnd - 1]) {
    previousEnd -= 1;
    nextEnd -= 1;
  }
  const left = new Map(previous.slice(start, previousEnd).map((record) => [record.id, record]));
  const written: Array<{ record: T; before?: T }> = [];
  for (let index = start; index < nextEnd; index += 1) {
    const record = next[index]!;
    const before = left.get(record.id);
    left.delete(record.id);
    if (before === record) continue;
    if (before && sameRecord(before, record)) {
      next[index] = before;
      continue;
    }
    const stored = frozen(structuredClone(record));
    next[index] = stored;
    written.push(before ? { record: stored, before } : { record: stored });
  }
  return { written, removed: [...left.values()] };
}

/** Freezes a record with all it holds. */
export function frozen<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const part of Object.values(value)) frozen(part);
  return Object.freeze(value);
}
