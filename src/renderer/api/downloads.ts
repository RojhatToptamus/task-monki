import type { ProgramDownloadStates } from '../../shared/programs';
import type { HostClient } from './hostClient';
import { isHostReconnected } from './hostTransports';

/** What This computer still downloads: read when first shown, and again as `download.updated` says it changed. */
export interface DownloadsStore {
  state(): ProgramDownloadStates;
  subscribe(listener: () => void): () => void;
  /** Starts a download, or goes on with one that was stopped. */
  start(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

const stores = new WeakMap<HostClient, DownloadsStore>();

/** The store of `host`'s downloads, one per host. */
export function downloadsStore(host: HostClient): DownloadsStore {
  const known = stores.get(host);
  if (known) return known;
  const store = createDownloadsStore(host);
  stores.set(host, store);
  return store;
}

export function createDownloadsStore({ ops, onEvent }: {
  ops: Pick<HostClient['ops'], 'listProgramDownloads' | 'startProgramDownload' | 'cancelProgramDownload'>;
  onEvent: HostClient['onEvent'];
}): DownloadsStore {
  let state: ProgramDownloadStates = {};
  let reads = 0;
  let following: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const read = async () => {
    const started = ++reads;
    const next = await ops.listProgramDownloads().catch(() => undefined);
    // A later read answers what this one was asked for, and one that found nothing new says nothing.
    if (!next || started !== reads || JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!following) {
        following = onEvent((event) => {
          if (event.type === 'download.updated' || isHostReconnected(event)) void read();
        });
        void read();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        following?.();
        following = undefined;
      };
    },
    start: (id) => ops.startProgramDownload({ id }),
    cancel: (id) => ops.cancelProgramDownload({ id })
  };
}
