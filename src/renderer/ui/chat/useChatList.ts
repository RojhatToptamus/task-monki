import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';
import { isHostReconnected } from '../../api/hostTransports';
import { failureMessage } from '../../model/failureMessage';

const READ_DELAY_MS = 250;
const CHANGES = new Set(['chat.updated', 'run.state.updated', 'task.updated', 'task.deleted', 'interaction.updated']);

export interface ReadChats {
  entries?: ChatListEntry[];
  /** Why the last reading failed. The entries of the one before it stay. */
  error?: string;
}

interface ChatListStore {
  subscribe(listener: () => void): () => void;
  get(): ReadChats;
  refresh(): Promise<void>;
}

/** One reading of a host's chats for everything in the window that shows them, again a moment after something about one changed, or after the host came back. */
const stores = new WeakMap<HostClient, ChatListStore>();

function storeOf(client: HostClient): ChatListStore {
  const known = stores.get(client);
  if (known) return known;
  const listeners = new Set<() => void>();
  let read: ReadChats = {};
  let reads = 0;
  let timer: number | undefined;
  let stop: (() => void) | undefined;
  let latest: Promise<void> = Promise.resolve();
  /** Ends when what is read is on the screen: one that a newer reading overtook ends with that one. */
  const refresh = (): Promise<void> => {
    window.clearTimeout(timer);
    const mine = ++reads;
    latest = client.ops.listChats({}).then(
      (entries): ReadChats => ({ entries }),
      (caught: unknown): ReadChats => ({ ...read, error: failureMessage(caught, 'The chats could not be read.') })
    ).then((next) => {
      if (mine !== reads) return latest;
      read = next;
      listeners.forEach((listener) => listener());
      return undefined;
    });
    return latest;
  };
  const store: ChatListStore = {
    get: () => read,
    refresh,
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = client.onEvent((event) => {
          if (!CHANGES.has(event.type) && !isHostReconnected(event)) return;
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void refresh(), READ_DELAY_MS);
        });
        void refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        window.clearTimeout(timer);
        stop?.();
      };
    }
  };
  stores.set(client, store);
  return store;
}

const NOTHING: ReadChats = {};

/** The chats of This computer as the host lists them, archived ones too. */
export function useChatList(client: HostClient | undefined): ReadChats & { refresh(): Promise<void> } {
  const store = useMemo(() => (client ? storeOf(client) : undefined), [client]);
  // Kept as state, not as an external store: that one draws at once, and would split what the page draws together.
  const [read, setRead] = useState<ReadChats>(() => store?.get() ?? NOTHING);
  useEffect(() => {
    if (!store) return undefined;
    const take = () => setRead(store.get());
    take();
    return store.subscribe(take);
  }, [store]);
  return useMemo(() => ({ ...(store ? read : NOTHING), refresh: async () => store?.refresh() }), [read, store]);
}

/** What a search finds, with the words it was found for: it can be older than what the person typed since. */
export function useFound<T>(query: string, find: (query: string) => Promise<readonly T[]>): { query: string; found: readonly T[] } | undefined {
  const [found, setFound] = useState<{ query: string; found: readonly T[] }>();
  const latest = useRef(find);
  latest.current = find;
  useEffect(() => {
    let current = true;
    latest.current(query).then((next) => { if (current) setFound({ query, found: next }); }, () => undefined);
    return () => { current = false; };
  }, [query]);
  return found;
}
