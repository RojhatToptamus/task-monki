import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import type { ConnectionsState, ConnectionsStore } from '../api/connections';

const NONE: ConnectionsState = {};
const nothing = () => () => undefined;

/**
 * This computer's connections as `store` holds them, read once when first shown; none without a
 * store. `reads: false`: the caller reads them itself, as the page checks them as it opens.
 */
export function useConnections(store: ConnectionsStore | undefined, reads = true): ConnectionsState {
  const read = store ? store.state : () => NONE;
  // A server render (New task's own test renders it to text) reads the same snapshot.
  const state = useSyncExternalStore(store ? store.subscribe : nothing, read, read);
  useEffect(() => {
    if (reads) store?.load();
  }, [store, reads]);
  return state;
}

/** Shows This computer's agents where the person is, `runtimeId`'s open: the step for one that is not connected or not downloaded. */
export type OpenConnections = (runtimeId?: string) => void;

/** Absent where no agent can be connected: then no such step is offered. */
export const OpenConnectionsContext = createContext<OpenConnections | undefined>(undefined);

/** Shows where the model of each kind of work is chosen, a review's and Refine's among them. Absent where This computer has no such choice. */
export const OpenModelsContext = createContext<(() => void) | undefined>(undefined);

export function useOpenModels(): (() => void) | undefined {
  return useContext(OpenModelsContext);
}

export function useOpenConnections(): OpenConnections | undefined {
  return useContext(OpenConnectionsContext);
}
