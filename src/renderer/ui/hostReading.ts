import { useEffect, useMemo, useState } from 'react';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { HostClient } from '../api/hostClient';
import { isHostReconnected } from '../api/hostTransports';
import { failureMessage } from '../model/failureMessage';

/** What is read of a host for everything in the window that shows it. */
export interface HostReading<T> {
  value?: T;
  /** Why the last reading failed. What the one before it read stays. */
  error?: string;
}

interface ReadingStore<T> {
  subscribe(listener: () => void): () => void;
  get(): HostReading<T>;
  refresh(): Promise<void>;
}

/** What to read, and how long after an event it is read again; nothing for one that changes nothing in it. */
export interface HostReader<T> {
  /** `id`: the one thing that is read, where the host has several. */
  read(client: HostClient, id: string): Promise<T>;
  after(event: AppUpdateEvent): number | undefined;
  failed: string;
}

/** One reading of a host, whoever shows it, made again a moment after something in it changed, or after the host came back. */
export function hostReading<T>(reader: HostReader<T>): (client: HostClient | undefined, id?: string) => HostReading<T> & { refresh(): Promise<void> } {
  const hosts = new WeakMap<HostClient, Map<string, ReadingStore<T>>>();
  const storeOf = (client: HostClient, id: string): ReadingStore<T> => {
    const stores = hosts.get(client) ?? new Map<string, ReadingStore<T>>();
    hosts.set(client, stores);
    const store = stores.get(id) ?? makeStore(client, id, reader);
    stores.set(id, store);
    return store;
  };
  return (client, id = '') => {
    const store = useMemo(() => (client ? storeOf(client, id) : undefined), [client, id]);
    // Kept as state, not as an external store: that one draws at once, and would split what the page draws together.
    const [reading, setReading] = useState<HostReading<T>>(() => store?.get() ?? {});
    useEffect(() => {
      if (!store) return undefined;
      const take = () => setReading(store.get());
      take();
      return store.subscribe(take);
    }, [store]);
    return useMemo(() => ({ ...(store ? reading : {}), refresh: async () => store?.refresh() }), [reading, store]);
  };
}

function makeStore<T>(client: HostClient, id: string, { read, after, failed }: HostReader<T>): ReadingStore<T> {
  const listeners = new Set<() => void>();
  let reading: HostReading<T> = {};
  let reads = 0;
  let next: { timer: number; at: number } | undefined;
  let stop: (() => void) | undefined;
  let latest: Promise<void> = Promise.resolve();
  const forget = () => {
    window.clearTimeout(next?.timer);
    next = undefined;
  };
  /** Ends when what is read is on the screen: one that a newer reading overtook ends with that one. */
  const refresh = (): Promise<void> => {
    forget();
    const mine = ++reads;
    latest = read(client, id).then(
      (value): HostReading<T> => ({ value }),
      (caught: unknown): HostReading<T> => ({ ...reading, error: failureMessage(caught, failed) })
    ).then((made) => {
      if (mine !== reads) return latest;
      reading = made;
      listeners.forEach((listener) => listener());
      return undefined;
    });
    return latest;
  };
  return {
    get: () => reading,
    refresh,
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = client.onEvent((event) => {
          const delay = isHostReconnected(event) ? 0 : after(event);
          if (delay === undefined) return;
          // A reading that comes soon enough already stands for this change too.
          const at = performance.now() + delay;
          if (next && next.at <= at) return;
          forget();
          next = { at, timer: window.setTimeout(() => void refresh(), delay) };
        });
        void refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        forget();
        stop?.();
      };
    }
  };
}
