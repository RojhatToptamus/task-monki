import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ActiveConnections, ConnectionSummary, StartRunnerSignInRequest, SubmitRunnerConnectionCodeRequest } from '../../shared/connections';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { RendererOperations, RunnerConnectionOperation, TeamConnectionOperation } from '../../shared/host/operations';
import type { HostClient } from './hostClient';
import { isHostOffline } from './hostTransports';

/**
 * This computer's connection operations, as its host serves them by name. A key is never
 * one of them: the person gives it to the desktop's own bridge (`LocalPlatform.connectionKeys`).
 */
export type ConnectionOperations = Pick<RendererOperations,
  | 'listConnections' | 'startConnectionSignIn' | 'submitConnectionCode' | 'cancelConnectionSignIn'
  | 'disconnectConnection' | 'forgetConnection' | 'getConnectionCatalog' | 'getActiveConnections'>;

/**
 * A person's own connections on a runner, as the hub carries them: `read` host calls the
 * runner answers from that person's own service. A key reaches it only sealed (`addConnectionKey`,
 * after `getSealChallenge`), and a plan's pasted code likewise (`submitConnectionCode`).
 */
export type RunnerConnectionOperations = Pick<RendererOperations, Exclude<RunnerConnectionOperation, 'startConnectionSignIn' | 'submitConnectionCode' | TeamConnectionOperation>> & {
  startConnectionSignIn(input: StartRunnerSignInRequest): Promise<ConnectionSummary>;
  submitConnectionCode(input: SubmitRunnerConnectionCodeRequest): Promise<ConnectionSummary>;
};

/** The team's connections on a runner, an admin's calls through the hub; a team key reaches it only sealed. */
export type TeamConnectionOperations = Pick<RendererOperations, TeamConnectionOperation | 'getSealChallenge'>;

/** Where This computer's connections stand: undefined until first read. */
export interface ConnectionsState {
  connections?: readonly ConnectionSummary[];
  /** Each connection's models, which the pickers group by connection. */
  catalogs?: readonly ConnectionCatalog[];
  /** Each agent's active source, as the host keeps it (`provider_active_sources`). */
  active?: ActiveConnections;
  /** Why they could not be read. */
  error?: string;
  /** Why their models could not be read, while no earlier reading of them stands in. */
  catalogError?: string;
  /** They could not be read because their host went away before it answered (`HOST_OFFLINE`). */
  offline?: boolean;
}

/**
 * One reading of This computer's connections for every surface that shows them (DESIGN.md 6.4): the
 * page, the pickers and New task. Read once when first asked; checked against each runtime only as
 * the page opens (`check`); read again, unchecked, when `connection.updated` says one changed and
 * after an operation answers. Nothing polls.
 */
export interface ConnectionsStore {
  state(): ConnectionsState;
  subscribe(listener: () => void): () => void;
  /** Reads them unless they were read or are being read. */
  load(): void;
  /** Reads them now, after any read under way; `check`: each runtime reads its account (the page's open). */
  refresh(options?: { check?: boolean }): Promise<void>;
  /** Takes what an operation answered of one connection; `replacing`: the id it had, which Forget changes. */
  take(connection: ConnectionSummary, replacing?: string): void;
  /** Takes the active sources `setActiveConnection` answered. */
  takeActive(active: ActiveConnections): void;
}

/**
 * Makes a connection its runtime's active source: what every turn that names no connection
 * runs on, from each task's next turn. Choosing one does not sign it in.
 */
export async function setActiveConnection(host: HostClient, input: { runtimeId: string; connectionId: string }): Promise<void> {
  const active = await host.ops.setActiveConnection({ runtimeId: input.runtimeId, connectionId: input.connectionId });
  connectionsStore(host).takeActive(active);
}

const stores = new WeakMap<HostClient, ConnectionsStore>();

/** The store of `host`'s connections, one per host. */
export function connectionsStore(host: HostClient): ConnectionsStore {
  const known = stores.get(host);
  if (known) return known;
  // A turn that starts or ends changes its connection's turns, which hold its agent on.
  const store = createConnectionsStore(host.ops, (listener) => host.onEvent((event) =>
    listener(event.type === 'run.started' || event.type === 'run.terminal' ? { ...event, type: 'connection.updated' } : event)), host.facts.server && host.facts.name);
  stores.set(host, store);
  return store;
}

/** Whether a host event says a connection changed: an invalidation, read the list again. */
export function isConnectionEvent(event: Pick<AppUpdateEvent, 'type'>): boolean {
  return event.type === 'connection.updated';
}

export function createConnectionsStore(
  ops: Pick<ConnectionOperations, 'listConnections' | 'getConnectionCatalog' | 'getActiveConnections'>,
  onEvent: (listener: (event: AppUpdateEvent) => void) => () => void,
  server?: string
): ConnectionsStore {
  let state: ConnectionsState = {};
  let reading: Promise<void> | undefined;
  // What a step answered and the store took since a read started: that read is older than it, so
  // its answer is dropped and the list read again (a choice is never undone by a read under way).
  let changes = 0;
  // A read asked for while one is under way runs after it, so what changed meanwhile is read.
  let again: { check: boolean } | undefined;
  let following: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const set = (next: ConnectionsState) => {
    state = server && next.connections ? { ...next, connections: next.connections.map((connection) => ({ ...connection, place: { kind: 'THIS_COMPUTER', server } })) } : next;
    for (const listener of listeners) listener();
  };
  const read = async (check: boolean): Promise<void> => {
    const started = changes;
    try {
      const [connections, catalog, active] = await Promise.all([
        ops.listConnections(check ? { check: true } : undefined),
        // A catalog that fails keeps the last one; with none read yet, it says why.
        ops.getConnectionCatalog().then((catalogs) => ({ catalogs }), (caught: unknown) => (state.catalogs && !state.catalogError
          ? { catalogs: state.catalogs }
          : { catalogs: [], catalogError: caught instanceof Error ? caught.message : 'Their models could not be read.' })),
        ops.getActiveConnections().catch(() => state.active ?? {})
      ]);
      if (changes !== started) {
        again = { check: Boolean(again?.check || check) };
        return;
      }
      set({ connections, ...catalog, active });
    } catch (caught) {
      if (changes !== started) {
        again = { check: Boolean(again?.check || check) };
        return;
      }
      const { offline: _was, ...rest } = state;
      set({ ...rest, error: caught instanceof Error ? caught.message : 'Connections could not be read.', ...(isHostOffline(caught) ? { offline: true } : {}) });
    }
  };
  const refresh = (options: { check?: boolean } = {}): Promise<void> => {
    if (reading) {
      again = { check: Boolean(again?.check || options.check) };
      return reading;
    }
    const run = (async () => {
      await read(Boolean(options.check));
      while (again) {
        const next = again;
        again = undefined;
        await read(next.check);
      }
    })().finally(() => {
      reading = undefined;
    });
    reading = run;
    return run;
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      // Followed while anything shows them, so a change in between is not missed.
      following ??= onEvent((event) => {
        if (isConnectionEvent(event)) void refresh();
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          following?.();
          following = undefined;
        }
      };
    },
    load() {
      if (!reading && !state.connections) void refresh();
    },
    refresh,
    takeActive(active) {
      changes += 1;
      set({ ...state, active });
    },
    take(connection, replacing) {
      changes += 1;
      const list = (state.connections ?? []).filter((known) => known.id !== replacing || replacing === connection.id);
      set({
        ...state,
        connections: list.some((known) => known.id === connection.id)
          ? list.map((known) => (known.id === connection.id ? connection : known))
          : [...list, connection]
      });
    }
  };
}
