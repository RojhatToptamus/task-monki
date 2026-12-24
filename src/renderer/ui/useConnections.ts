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

/**
 * Opens Settings at Agents, where the app has Settings: the picker's and New task's link for a
 * connection that is not connected. Absent, they offer no link.
 */
export const OpenConnectionsContext = createContext<(() => void) | undefined>(undefined);

export function useOpenConnections(): (() => void) | undefined {
  return useContext(OpenConnectionsContext);
}
