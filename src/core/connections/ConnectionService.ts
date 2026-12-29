import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CONNECTION_CODE_MAX_LENGTH,
  CONNECTION_ERROR_CODES,
  type ActiveConnections,
  effectiveConnectionId,
  isSystemConnectionId,
  signInPort,
  storedConnectionId,
  systemConnectionId,
  type ConnectionAccount,
  type ConnectionBilling,
  type ConnectionErrorCode,
  type ConnectionKind,
  type ConnectionSignInMethod,
  type ConnectionSignInStep,
  type ConnectionSummary,
  type OwnInstall,
  type OwnLogin,
  type StartConnectionSignInRequest
} from '../../shared/connections';
import type { AgentPreflight, AgentRuntimeDescriptor, AgentWay } from '../../shared/agent';
import type {
  AgentConnectionLaunch,
  AgentConnectionResolver,
  AgentConnectionSignIn,
  AgentConnectionSignInResult,
  AgentRuntimeAdapter,
  AgentRuntimeConnectionSupport
} from '../agent/AgentRuntimeAdapter';
import { ConnectionRefusedError, connectionRefusalOf, type AgentConnectionRefusalReason } from '../agent/AgentConnectionRefusal';
import type { ProgramDownloads } from '../programs/ProgramDownloads';
import type { AppEventBus } from '../runner/AppEventBus';
import { nextConnectionState, SIGN_IN_TIMEOUT_MS, type ConnectionEvent } from './connectionStateMachine';
import type { ConnectionPatch, ConnectionStore, StoredConnection } from './ConnectionStore';
import type { ConnectionUsage } from './connectionUsage';
import { connectionErrorWords, NOTHING_CONNECTED_WORDS, notDownloadedWords, refusedTurnWords, WAY_GONE_WORDS } from './connectionWords';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * Main's keychain, as the host reaches it: a connection's key for one launch, its last four
 * characters for the page, and its deletion on Disconnect. Errors carry no value.
 */
export interface ConnectionKeyAccess {
  read(connectionId: string): Promise<string>;
  lastFour(connectionId: string): Promise<string | undefined>;
  delete(connectionId: string): Promise<void>;
}

/** The runtimes a host runs, as the service reaches their sign-ins. */
export interface ConnectionRuntimes {
  list(): readonly AgentRuntimeAdapter[];
  has(runtimeId: string): boolean;
  require(runtimeId: string): AgentRuntimeAdapter;
}

/** Each connection's models, kept from its last start (the registry's). */
export interface ConnectionCatalogs {
  /** `BUSY`: the connection's process restarts once its turns end; the models kept stay as they were. */
  read(adapter: AgentRuntimeAdapter, launch: AgentConnectionLaunch): Promise<'READ' | 'BUSY'>;
  forget(connectionId: string): void;
}

export interface ConnectionServiceOptions {
  store: ConnectionStore;
  events: AppEventBus;
  runtimes: ConnectionRuntimes;
  /**
   * Where each managed connection's home is (`<profile>/connections`). With it the host keeps one
   * connection of each kind, `disconnected` until used; without it every turn runs on its runtime's
   * system connection.
   */
  root?: string;
  keys?: ConnectionKeyAccess;
  /** Opens a browser sign-in's address in the person's browser (main's, on the desktop). */
  openSignInPage?: (url: string) => Promise<void>;
  /** What each runtime still downloads before its connections run here, by its id; absent where nothing is downloaded. */
  downloads?: Pick<ProgramDownloads, 'needs' | 'misses' | 'state' | 'download' | 'cancel'>;
  /** A runtime's download ended: it starts again on what was downloaded, before its connections are checked. */
  onDownloaded?: (runtimeId: string) => Promise<void>;
  /** What each connection is used by now, read on demand. */
  usage(): Promise<Map<string, ConnectionUsage>>;
  /** Stops these turns as each owner's Stop does, holding their tasks' queues. */
  stopTurns(runs: ConnectionUsage['runningRuns']): Promise<void>;
  catalogs?: ConnectionCatalogs;
  /** A provider-inert profile: no sign-in, status or sign-out runs. */
  providerStartupDisabledReason?: string;
  log?: (message: string) => void;
  /** How often Disconnect looks again, besides each turn's end, for its stopped turns having ended. */
  turnEndTickMs?: number;
  /** How long Disconnect waits before it asks a turn still running to stop again. */
  restopMs?: number;
  now?: () => Date;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** What a turn runs on, once admitted: its connection as the session stores it, and its billing. */
export interface AdmittedConnection {
  /** Absent for the runtime's system connection. */
  connectionId?: string;
  accountHash?: string;
  billing: ConnectionBilling;
  /**
   * Ends the admission once the turn's run is recorded, or the turn did not start: until then a
   * Disconnect waits for it, so it stops every turn on the connection, admitted ones included.
   */
  release(): void;
}

/** A connection's readiness to start a turn, from its own state, never another login's. */
export interface ConnectionReadiness {
  startable: boolean;
  unavailableReason?: string;
}

interface SignInInProgress {
  id: string;
  connectionId: string;
  method: ConnectionSignInMethod;
  startedAt: string;
  step?: ConnectionSignInStep;
  handle?: AgentConnectionSignIn;
  timer?: unknown;
  ended: boolean;
  openedUrls: Set<string>;
  disposeStep?: () => void;
}

/** Disconnect looks again this often, besides each turn's end, for its stopped turns having ended. */
const TURN_END_TICK_MS = 1_000;
/** A process that refused to stop, as one does while a turn of its connection runs, is asked again. */
const STOP_ATTEMPTS = 5;
/** A turn still running this long after its Stop is asked again. */
const RESTOP_MS = 5_000;
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/u;

/**
 * Connections: a person's AI accounts and keys on this host, their one state machine, their
 * sign-ins, Disconnect and Forget, and the launch each adapter resolves for a connection's process.
 * The runtime decides readiness; nothing polls: a connection is checked when the page opens, when a
 * sign-in ends, and when a turn is refused.
 */
export class ConnectionService {
  private readonly signIns = new Map<string, SignInInProgress>();
  /** The account each connection last reported, kept in memory only: SQLite never holds its name. */
  private readonly accounts = new Map<string, ConnectionAccount>();
  /** Each system connection's own install on This computer, as its last check found it. */
  private readonly ownInstalls = new Map<string, OwnInstall>();
  /** The connections that were checked since the app started, whatever came of it. */
  private readonly checked = new Set<string>();
  /** Connections being disconnected or forgotten, one change at a time each. */
  private readonly changing = new Map<string, Promise<unknown>>();
  /** Each stored connection's runtime, read with the records, for settings that name a connection. */
  private readonly runtimes = new Map<string, string>();
  /** Turns admitted on each connection whose runs are not recorded yet. */
  private readonly admissions = new Map<string, number>();
  private readonly admissionWaiters = new Map<string, Array<() => void>>();
  /** Connections whose Disconnect has begun: they admit no turn, from its first step. */
  private readonly closing = new Set<string>();
  /** One change at a time to each stored connection: refusals, checks, sign-ins' ends. */
  private readonly applying = new Map<string, Promise<void>>();
  /** Each connection's Disconnects begun: an account read that started before one is dropped. */
  private readonly disconnects = new Map<string, number>();
  /** Why a connection's last Disconnect did not finish; it stays `revoked`, and Disconnect again finishes it. */
  private readonly disconnectFailures = new Map<string, ConnectionErrorCode>();
  /** Connections whose models are read again once their process restarted (Replace key). */
  private readonly pendingModelReads = new Map<string, () => void>();
  /** The owner's active source of each provider, read at init and kept as it is set. */
  private active: Record<string, string> = {};
  private readonly now: () => Date;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private initialized?: Promise<void>;

  constructor(private readonly options: ConnectionServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.setTimer = options.setTimer ?? ((callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref?.();
      return timer;
    });
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  /**
   * Records the system connection of each runtime that signs in, `disconnected` until its runtime
   * reports an account, and on This computer one managed connection of each kind whose runtime is
   * here. A connection left `revoked` by a stop mid-way through Disconnect stays so, admitting no
   * turn, until `startup` finishes its Disconnect.
   */
  init(): Promise<void> {
    this.initialized ??= this.initialize();
    return this.initialized;
  }

  private async initialize(): Promise<void> {
    const { root, runtimes, store } = this.options;
    for (const adapter of runtimes.list()) await this.ensureSystem(adapter.descriptor.id);
    // Core writes only declared kinds: each plan and key its runtimes declare.
    const kinds = root ? runtimes.list().flatMap((adapter) => adapter.descriptor.ways.filter((way) => way.way !== 'OWN_LOGIN').map((way) => way.kind)) : [];
    const existing = await store.list();
    for (const kind of kinds) {
      const runtimeId = this.declaring(kind)?.descriptor.id;
      if (!runtimeId || existing.some((record) => record.kind === kind)) continue;
      await store.create({ id: randomUUID(), kind, runtimeId, state: 'disconnected' });
    }
    await this.rememberRuntimes();
    this.active = await this.options.store.activeSources();
  }

  /** The owner's active source of each provider that has one. */
  async activeSources(): Promise<ActiveConnections> {
    await this.init();
    return { ...this.active } as ActiveConnections;
  }

  /**
   * The connection a turn of `runtimeId` runs on where it names none: the owner's active
   * source, as a session stores it; none for the own login, or where none is chosen. One that no
   * longer exists is named as it is, and its turn is refused: nothing falls back.
   */
  private activeConnectionOf(runtimeId: string): string | undefined {
    return storedConnectionId(runtimeId, this.active[runtimeId]);
  }

  /** The connection a turn runs on: the one it names (`system:<runtime>` its own login), else the active source. */
  async sourceFor(runtimeId: string, named?: string): Promise<string | undefined> {
    return named === undefined ? this.activeConnectionOf(runtimeId) : storedConnectionId(runtimeId, named);
  }

  /**
   * Chooses the owner's active source of a provider: one of its own connections or
   * `system:<runtime>`. It does not sign in. A connection of another provider, or of another owner,
   * is refused.
   */
  async setActiveSource(runtimeId: string, connectionId: string): Promise<ActiveConnections> {
    await this.init();
    if (!this.choosesSource(runtimeId)) throw new Error('That agent has no sources to choose between.');
    const id = typeof connectionId === 'string' ? connectionId.trim() : '';
    const owned = id === systemConnectionId(runtimeId) || (await this.stored(id))?.runtimeId === runtimeId;
    if (!id || !owned) throw new Error('That AI account is not one of this agent\'s connections.');
    await this.options.store.setActiveSource(runtimeId, id);
    this.active = { ...this.active, [runtimeId]: id };
    this.emit(id);
    return this.activeSources();
  }

  /**
   * As the app starts (the first page counts as the page opening): finishes each Disconnect a
   * stop cut short, its key deleted and its plan signed out before it is `disconnected`, and reads
   * each account once: a Mac with no login says so, and a sign-in that ended since, or that an updated
   * agent no longer takes, does not stay `connected` until a task fails. This computer's only; nothing polls.
   */
  async startup(): Promise<void> {
    await this.init();
    for (const record of await this.options.store.list()) {
      if (record.state !== 'revoked' || record.kind === 'system') continue;
      await this.exclusive(record.id, () => this.finishDisconnect(record.id))
        .catch((error: unknown) => this.log(`Connection ${record.id}'s Disconnect did not finish: ${message(error)}`));
    }
    if (!this.options.root || this.options.providerStartupDisabledReason) return;
    await this.readDownloads();
    const offered = (await this.options.store.list()).filter((record) => this.offered(record));
    await Promise.allSettled(offered.map((record) => this.check(record.id, { accountOnly: record.kind !== 'system' })));
  }

  /** Reads what each runtime here still has to download. */
  private async readDownloads(): Promise<void> {
    const { downloads, runtimes } = this.options;
    if (!downloads) return;
    await Promise.allSettled(runtimes.list().map(async (adapter) => {
      const missing = await adapter.missingPrograms?.();
      if (missing) downloads.needs(adapter.descriptor.id, missing);
    }));
  }

  private needsDownload(runtimeId: string): boolean {
    return this.options.downloads?.misses(runtimeId) === true;
  }

  /** Downloads what a runtime misses, and starts and checks its connections on it. Rejects when the download failed or was cancelled. */
  download(runtimeId: string): Promise<void> {
    return this.options.downloads?.download(runtimeId, () => this.downloaded(runtimeId)) ?? Promise.resolve();
  }

  /**
   * Before a turn takes any lock: where the connection it runs on is connected and only its agent's
   * program is missing, downloads it and waits. One that fails leaves the refusal to `admitTurn`.
   */
  async awaitProgram(runtimeId: string, named?: string): Promise<void> {
    await this.init();
    if (!this.options.downloads?.state(runtimeId)) return;
    const record = await this.stored(effectiveConnectionId(runtimeId, await this.sourceFor(runtimeId, named)));
    if (record?.state === 'connected') await this.download(runtimeId).catch(() => undefined);
  }

  private async downloaded(runtimeId: string): Promise<void> {
    await this.options.onDownloaded?.(runtimeId).catch((error: unknown) => this.log(`${runtimeId} did not start on its download: ${message(error)}`));
    for (const record of await this.options.store.list()) {
      if (record.runtimeId !== runtimeId || !this.offered(record)) continue;
      await this.check(record.id);
      const checked = await this.stored(record.id);
      if (checked?.state === 'connected') await this.adoptIfNone(checked);
    }
  }

  /**
   * The runtime a connection runs on: a system connection's from its id, any other's as it was last
   * read; undefined for one this host does not have.
   */
  runtimeOf(connectionId: string): string | undefined {
    if (isSystemConnectionId(connectionId)) return connectionId.slice('system:'.length);
    return this.runtimes.get(connectionId);
  }

  private async rememberRuntimes(): Promise<void> {
    const records = await this.options.store.list();
    this.runtimes.clear();
    for (const record of records) this.runtimes.set(record.id, record.runtimeId);
  }

  /** Ends every sign-in in progress; their connections return to where they were. */
  async shutdown(): Promise<void> {
    for (const dispose of this.pendingModelReads.values()) dispose();
    this.pendingModelReads.clear();
    await Promise.allSettled([...this.signIns.values()].map((signIn) => this.endSignIn(signIn, 'CANCELLED')));
  }

  /**
   * Re-reads a runtime's own login, and the accounts its other connections signed in, once its
   * executable changed: what it finds, its version and each state, emitted as `connection.updated` so
   * its card says so without a Recheck.
   */
  async recheckRuntime(runtimeId: string): Promise<void> {
    await this.init();
    if (this.options.providerStartupDisabledReason) return;
    await this.readDownloads();
    const offered = (await this.options.store.list()).filter((record) => record.runtimeId === runtimeId && this.offered(record));
    await Promise.allSettled(offered.map((record) => this.check(record.id)));
  }

  /** Settings › Agents, checked against each runtime when the page opens (`check`). */
  async list(input: { check?: boolean } = {}): Promise<ConnectionSummary[]> {
    await this.init();
    if (input.check && !this.options.providerStartupDisabledReason) {
      await this.readDownloads();
      const records = await this.options.store.list();
      await Promise.allSettled(records.filter((record) => this.offered(record)).map((record) => this.check(record.id)));
    }
    const usage = await this.options.usage();
    const stored = await this.options.store.list();
    for (const record of stored) this.runtimes.set(record.id, record.runtimeId);
    const records = stored.filter((record) => this.offered(record));
    return Promise.all(records.map((record) => this.summary(record, usage)));
  }

  /** One connection's summary. */
  async get(connectionId: string): Promise<ConnectionSummary> {
    await this.init();
    return this.summary(await this.require(connectionId), await this.options.usage());
  }

  /** The launch an adapter needs for a connection of its runtime; undefined for any other. */
  resolverFor(runtimeId: string): AgentConnectionResolver {
    return async (connectionId) => {
      if (connectionId === systemConnectionId(runtimeId)) return { connectionId, kind: 'system' };
      const record = await this.stored(connectionId);
      if (!record || record.runtimeId !== runtimeId || record.kind === 'system') return undefined;
      return this.launchOf(record);
    };
  }

  /** Starts a plan connection's sign-in: its runtime's own, in the connection's home, once what the runtime misses is downloaded. */
  async startSignIn(input: StartConnectionSignInRequest): Promise<ConnectionSummary> {
    await this.init();
    this.assertProvidersRun();
    const record = 'connectionId' in input
      ? await this.require(input.connectionId)
      : await this.requireManagedKind(input.kind);
    if (input.method !== 'BROWSER' && input.method !== 'DEVICE_CODE') throw new UserFacingError('Choose how to sign in.');
    if (this.isKey(record)) throw new UserFacingError('Add a key from Settings › Agents on the desktop.');
    if (this.changing.has(record.id)) throw new UserFacingError('This connection is changing. Try again in a moment.');
    const support = this.supportOf(record);
    const signedInBefore = this.signIns.get(record.id);
    nextConnectionState(record.kind, signedInBefore ? 'connecting' : record.state, { type: 'SIGN_IN_STARTED' });
    const signIn: SignInInProgress = {
      id: randomUUID(),
      connectionId: record.id,
      method: input.method,
      startedAt: this.now().toISOString(),
      ended: false,
      openedUrls: new Set()
    };
    this.signIns.set(record.id, signIn);
    this.emit(record.id);
    if (!this.needsDownload(record.runtimeId)) return this.beginSignIn(signIn, record, support);
    void this.download(record.runtimeId).then(
      async () => {
        if (!signIn.ended) await this.beginSignIn(signIn, record, support);
      },
      () => {
        // The download says why it ended.
        if (!signIn.ended) this.finish(signIn);
        this.emit(record.id);
      }
    ).catch((error: unknown) => this.log(`The sign-in of connection ${record.id} did not follow its download: ${message(error)}`));
    return this.get(record.id);
  }

  private async beginSignIn(signIn: SignInInProgress, record: StoredConnection, support: AgentRuntimeConnectionSupport): Promise<ConnectionSummary> {
    let handle: AgentConnectionSignIn;
    try {
      handle = await support.startSignIn(await this.launchOf(record), signIn.method);
    } catch (error) {
      this.signIns.delete(record.id);
      this.log(`The sign-in of connection ${record.id} could not start: ${message(error)}`);
      const code = errorCodeOf(error);
      await this.apply(record.id, { type: 'FAILED', code });
      throw new UserFacingError(connectionErrorWords(code, this.agentOf(record.runtimeId)), { cause: error });
    }
    if (signIn.ended) {
      await handle.cancel().catch(() => undefined);
      return this.get(record.id);
    }
    signIn.handle = handle;
    signIn.disposeStep = handle.onStep((step) => this.stepped(signIn, step));
    signIn.timer = this.setTimer(() => void this.endSignIn(signIn, 'TIMED_OUT'), SIGN_IN_TIMEOUT_MS[signIn.method]);
    void handle.done
      .then(
        (result) => this.signInDone(signIn, result),
        (error: unknown) => this.signInDone(signIn, { ok: false, code: 'SIGN_IN_FAILED', detail: message(error) })
      )
      .catch((error: unknown) => this.log(`Connection ${signIn.connectionId}'s sign-in could not be recorded: ${message(error)}`));
    return this.get(record.id);
  }

  /** A code pasted from the sign-in page, which goes only to that sign-in's process and is never kept. */
  async submitCode(input: { signInId: string; code: string }): Promise<ConnectionSummary> {
    const signIn = this.requireSignIn(input.signInId);
    const code = typeof input.code === 'string' ? input.code.trim() : '';
    if (!code || code.length > CONNECTION_CODE_MAX_LENGTH) throw new UserFacingError('Paste the code from the sign-in page.');
    if (!signIn.handle?.submitCode) throw new Error('This sign-in does not take a code.');
    await signIn.handle.submitCode(code);
    return this.get(signIn.connectionId);
  }

  /** Cancel: the sign-in's process ends, and the connection returns to where it was. */
  async cancelSignIn(input: { signInId: string }): Promise<ConnectionSummary> {
    const signIn = this.requireSignIn(input.signInId);
    const runtimeId = this.runtimeOf(signIn.connectionId);
    await this.endSignIn(signIn, 'CANCELLED');
    if (!signIn.handle && runtimeId) await this.options.downloads?.cancel(runtimeId);
    return this.get(signIn.connectionId);
  }

  /**
   * A key the person added through the desktop's bridge, which main now keeps: checked once,
   * by the runtime's account reading. It does not prove the provider accepts it; the first turn does.
   */
  async keyAdded(connectionId: string): Promise<ConnectionSummary> {
    await this.init();
    const record = await this.require(connectionId);
    if (!this.isKey(record)) throw new Error('Only a key connection takes a key.');
    if (this.options.providerStartupDisabledReason) throw new UserFacingError(this.options.providerStartupDisabledReason);
    if (this.closing.has(record.id) || record.state === 'revoked') throw new UserFacingError('This connection is disconnecting. Add the key once it has.');
    // Replace key: the connection's process starts again on the new key once its turns are done.
    await this.adapterOf(record)?.connections?.refreshConnection?.(record.id)
      .catch((error: unknown) => this.log(`Connection ${record.id}'s process did not restart: ${message(error)}`));
    await this.check(record.id, { keyAdded: true });
    const checked = await this.require(record.id);
    if (checked.state === 'connected') await this.adoptIfNone(checked);
    return this.get(record.id);
  }

  /**
   * Disconnect. From its first step the connection admits no turn, and is `revoked`; a key
   * connection's key is deleted from main's keychain at once. Every turn on it stops as Stop does,
   * holding its task's queue, admitted ones whose runs were not recorded yet included, and it stays
   * `revoked` until they have. Then it signs out and its process stops. Its home stays, since it
   * holds its sessions. A stop that cuts this short leaves it `revoked`; `startup` finishes it.
   */
  async disconnect(connectionId: string): Promise<ConnectionSummary> {
    // Synchronously, as Disconnect is asked and before anything awaits: no turn is admitted on it
    // from here. A request that turns out not to be a Disconnect opens it again.
    const closingHere = typeof connectionId === 'string' && !this.closing.has(connectionId) && !this.changing.has(connectionId);
    if (closingHere) this.closing.add(connectionId);
    let begun = false;
    try {
      await this.init();
      const record = await this.require(connectionId);
      if (record.kind === 'system') throw new Error('Task Monki never signs out your own login.');
      this.assertProvidersRun();
      if (this.changing.has(record.id)) throw new UserFacingError('This connection is already changing.');
      this.closing.add(record.id);
      begun = true;
      return await this.exclusive(record.id, async () => {
        try {
          const signIn = this.signIns.get(record.id);
          if (signIn) await this.endSignIn(signIn, 'CANCELLED');
          await this.apply(record.id, { type: 'DISCONNECT_STARTED' });
          await this.finishDisconnect(record.id);
        } finally {
          this.closing.delete(record.id);
        }
        return this.get(record.id);
      });
    } finally {
      if (closingHere && !begun) this.closing.delete(connectionId);
    }
  }

  /** The rest of a Disconnect, from `revoked`; also what `startup` runs for one a stop cut short. */
  private async finishDisconnect(connectionId: string): Promise<void> {
    this.closing.add(connectionId);
    this.disconnects.set(connectionId, (this.disconnects.get(connectionId) ?? 0) + 1);
    this.disconnectFailures.delete(connectionId);
    this.pendingModelReads.get(connectionId)?.();
    try {
      const record = await this.require(connectionId);
      if (this.isKey(record)) await this.options.keys?.delete(record.id);
      await this.stopTurnsOf(record.id);
      const support = this.adapterOf(record)?.connections;
      if (support && !this.options.providerStartupDisabledReason) {
        try {
          await support.signOut(await this.launchOf(record));
        } catch (error) {
          // Still `revoked`, admitting no turn: Disconnect again, or the next start, finishes it.
          this.log(`Connection ${record.id} could not sign out: ${message(error)}`);
          this.disconnectFailures.set(record.id, errorCodeOf(error));
          this.emit(record.id);
          throw new UserFacingError(`${connectionErrorWords(errorCodeOf(error), this.agentOf(record.runtimeId))} Disconnect again.`, { cause: error });
        }
        await this.stopProcess(record.id, support);
      }
      this.accounts.delete(record.id);
      this.options.catalogs?.forget(record.id);
      await this.apply(record.id, { type: 'DISCONNECTED' }, { clearAccount: true });
    } finally {
      this.closing.delete(connectionId);
    }
  }

  /**
   * Stops every turn on the connection, admitted ones included once their runs are recorded, and
   * waits until each has ended, looking again at each turn's end and on a slow tick. It never gives
   * up: the connection stays `revoked` meanwhile.
   */
  private async stopTurnsOf(connectionId: string): Promise<void> {
    // When each run was last asked to stop: one still running a while later is asked again.
    const asked = new Map<string, number>();
    for (;;) {
      await this.admissionsEnded(connectionId);
      // Listens before it looks: a turn can end while the others are asked to stop.
      const turnEnd = this.nextTurnEnd();
      const running = await this.options.usage().then((usage) => usage.get(connectionId)?.runningRuns ?? [], (error: unknown) => {
        turnEnd.cancel();
        throw error;
      });
      if (running.length === 0 && (this.admissions.get(connectionId) ?? 0) === 0) return turnEnd.cancel();
      const now = this.now().getTime();
      const due = running.filter((run) => {
        const last = asked.get(run.runId);
        return last === undefined || now - last >= (this.options.restopMs ?? RESTOP_MS);
      });
      for (const run of due) asked.set(run.runId, now);
      if (due.length > 0) {
        await this.options.stopTurns(due).catch((error: unknown) => this.log(`Connection ${connectionId}'s turns did not all stop: ${message(error)}`));
      }
      await turnEnd.reached;
    }
  }

  /** Stops the connection's process, asking again after its turns' ends while it refuses. */
  private async stopProcess(connectionId: string, support: AgentRuntimeConnectionSupport): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await support.stopConnection(connectionId);
        return;
      } catch (error) {
        if (attempt >= STOP_ATTEMPTS) {
          this.log(`Connection ${connectionId}'s process did not stop: ${message(error)}`);
          this.disconnectFailures.set(connectionId, 'RUNTIME_UNAVAILABLE');
          this.emit(connectionId);
          throw new UserFacingError(`${this.runtimeName(this.runtimeOf(connectionId) ?? '')} did not stop for this connection. Disconnect again.`, { cause: error });
        }
        await this.stopTurnsOf(connectionId);
        await this.nextTurnEnd().reached;
      }
    }
  }

  /** `reached`: the next turn's end from now on, or a slow tick, whichever comes first. `cancel` listens no more. */
  private nextTurnEnd(): { reached: Promise<void>; cancel(): void } {
    let cancel = () => {};
    const reached = new Promise<void>((resolve) => {
      const end = () => {
        clearTimeout(timer);
        dispose();
        resolve();
      };
      const timer = setTimeout(end, this.options.turnEndTickMs ?? TURN_END_TICK_MS);
      const dispose = this.options.events.on((event) => {
        if (event.type === 'run.terminal' || event.type === 'run.state.updated') end();
      });
      cancel = end;
    });
    return { reached, cancel: () => cancel() };
  }

  /** Waits until no admitted turn on the connection is still being recorded. */
  private admissionsEnded(connectionId: string): Promise<void> {
    if ((this.admissions.get(connectionId) ?? 0) === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const waiters = this.admissionWaiters.get(connectionId) ?? [];
      waiters.push(resolve);
      this.admissionWaiters.set(connectionId, waiters);
    });
  }

  private admit(connectionId: string): () => void {
    this.admissions.set(connectionId, (this.admissions.get(connectionId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.admissions.get(connectionId) ?? 1) - 1;
      if (left > 0) {
        this.admissions.set(connectionId, left);
        return;
      }
      this.admissions.delete(connectionId);
      for (const resolve of this.admissionWaiters.get(connectionId) ?? []) resolve();
      this.admissionWaiters.delete(connectionId);
    };
  }

  /**
   * Forget: removes the connection's home and the connection with it, and keeps a new one of
   * its kind in its place. Only when no unarchived task has a session on it; a task unarchived later
   * starts a new session.
   */
  async forget(connectionId: string): Promise<ConnectionSummary> {
    await this.init();
    const record = await this.require(connectionId);
    if (record.kind === 'system') throw new Error('Task Monki never forgets your own login.');
    return this.exclusive(record.id, async () => {
      const current = await this.require(record.id);
      if (current.state === 'connected' || this.signIns.has(current.id)) throw new UserFacingError('Disconnect this connection first.');
      const usage = (await this.options.usage()).get(current.id);
      if (usage && (usage.unarchivedTasks > 0 || usage.runningTurns > 0)) {
        throw new UserFacingError('A task still has a session on this connection. Archive it first.');
      }
      if (!(await this.homeHolds(current))) throw new Error('This connection holds nothing to forget.');
      await this.adapterOf(current)?.connections?.stopConnection(current.id).catch(() => undefined);
      if (this.isKey(current)) await this.options.keys?.delete(current.id);
      const home = this.homeOf(current);
      if (home) await fs.rm(home, { recursive: true, force: true });
      this.accounts.delete(current.id);
      this.options.catalogs?.forget(current.id);
      await this.options.store.delete(current.id);
      const replacement = await this.options.store.create({
        id: randomUUID(), kind: current.kind, runtimeId: current.runtimeId, state: 'disconnected'
      });
      await this.rememberRuntimes();
      if (this.active[current.runtimeId] === current.id) {
        await this.setActiveSource(current.runtimeId, replacement.id)
          .catch((error: unknown) => this.log(`The active source ${current.id} could not move to its replacement: ${message(error)}`));
      }
      this.emit(current.id);
      this.emit(replacement.id);
      return this.get(replacement.id);
    });
  }

  /**
   * Whether a turn may run on its connection, and what it is billed to. A missing, expired or
   * refused connection refuses it in fixed words; nothing falls back to another connection or to a
   * key in the environment. A turn that names none runs on its runtime's system connection.
   */
  async admitTurn(input: { runtimeId: string; connectionId?: string }): Promise<AdmittedConnection> {
    await this.init();
    const connectionId = effectiveConnectionId(input.runtimeId, input.connectionId);
    const download = this.options.downloads?.state(input.runtimeId);
    if (download) throw new ConnectionRefusedError(notDownloadedWords(this.runtimeName(input.runtimeId), download), connectionId);
    if (connectionId === systemConnectionId(input.runtimeId)) {
      if (!this.offered({ kind: 'system', runtimeId: input.runtimeId })) throw new ConnectionRefusedError(WAY_GONE_WORDS, connectionId);
      // The person's own login is theirs to fix, outside Task Monki: its runtime decides each turn,
      // and a refusal ends that turn in words.
      const record = await this.stored(connectionId);
      const accountHash = record?.accountHash;
      // Its kind and plan, never the account's name (SQLite holds none).
      return {
        ...(accountHash ? { accountHash } : {}),
        billing: { connectionId, kind: 'system', ...(record?.planLabel ? { plan: record.planLabel } : {}), ...(accountHash ? { accountHash } : {}) },
        release: () => undefined
      };
    }
    const record = await this.stored(connectionId);
    if (!record || record.kind === 'system') {
      throw new ConnectionRefusedError((await this.anyConnected()) ? 'That AI account is not connected. Choose another in the model list.' : NOTHING_CONNECTED_WORDS, connectionId);
    }
    if (record.runtimeId !== input.runtimeId) {
      throw new UserFacingError(`That AI account does not run ${this.options.runtimes.has(input.runtimeId) ? this.options.runtimes.require(input.runtimeId).descriptor.displayName : input.runtimeId}.`);
    }
    if (!this.offered(record)) throw new ConnectionRefusedError(WAY_GONE_WORDS, record.id);
    // Checked with nothing awaited after it: a Disconnect begun now refuses this turn, or waits for it.
    if (this.signIns.has(record.id) || this.closing.has(record.id) || record.state !== 'connected') {
      throw new ConnectionRefusedError(refusedTurnWords({ ...this.wordsOf(record), ...(record.errorCode ? { errorCode: record.errorCode } : {}) }), record.id);
    }
    const release = this.admit(record.id);
    return {
      connectionId: record.id,
      ...(record.accountHash ? { accountHash: record.accountHash } : {}),
      billing: {
        connectionId: record.id,
        kind: record.kind,
        ...(record.planLabel ? { plan: record.planLabel } : {}),
        ...(record.accountHash ? { accountHash: record.accountHash } : {})
      },
      release
    };
  }

  /**
   * Whether a turn can start on a connection now, from its own state: a connection Task
   * Monki signs in runs on its own process, whatever the person's own login says. A system
   * connection's readiness is its runtime's, which the caller reads.
   */
  readiness(summary: Pick<ConnectionSummary, 'kind' | 'runtimeId' | 'state' | 'error'>): ConnectionReadiness {
    const download = this.options.downloads?.state(summary.runtimeId);
    // A turn on what is connected waits for the download (`awaitProgram`).
    if (download && summary.state === 'connected') return { startable: true };
    if (download) return { startable: false, unavailableReason: notDownloadedWords(this.runtimeName(summary.runtimeId), download) };
    if (summary.kind === 'system') return { startable: true };
    if (summary.state === 'connected') return { startable: true };
    return {
      startable: false,
      unavailableReason: refusedTurnWords({ ...this.wordsOf(summary), ...(summary.error ? { errorCode: summary.error.code } : {}) })
    };
  }

  /**
   * Whether a turn on `connectionId` moves off `session`'s connection or account, and so starts a new
   * session: a session never changes its connection. A session may have no recorded account, so only
   * a recorded account is compared.
   */
  async movesSession(
    session: { runtimeId: string; connectionId?: string; accountHash?: string },
    connectionId: string | undefined
  ): Promise<boolean> {
    const next = effectiveConnectionId(session.runtimeId, connectionId);
    if (effectiveConnectionId(session.runtimeId, session.connectionId) !== next) return true;
    if (!session.accountHash) return false;
    const record = await this.stored(next);
    return Boolean(record?.accountHash && record.accountHash !== session.accountHash);
  }

  /**
   * A whole turn ran on this connection, so its sign-in holds: the person signed in outside of the app, with the
   * agent's own program. A turn that began before the refusal proves nothing.
   */
  async turnTaken({ runtimeId, connectionId, startedAt }: { runtimeId: string; connectionId?: string; startedAt: string }): Promise<void> {
    await this.init();
    const record = await this.stored(effectiveConnectionId(runtimeId, connectionId));
    if (record?.state === 'expired' && startedAt > record.updatedAt) await this.apply(record.id, { type: 'ACCOUNT_READ' });
  }

  /**
   * A provider refused a turn for its connection's sign-in or key: the connection turns
   * `expired`, or `error` for a refused key, and the turn ends in the words the page would say.
   */
  async turnRefused(input: { runtimeId: string; connectionId?: string; reason: AgentConnectionRefusalReason }): Promise<ConnectionRefusedError> {
    await this.init();
    const connectionId = effectiveConnectionId(input.runtimeId, input.connectionId);
    const record = connectionId === systemConnectionId(input.runtimeId)
      ? await this.ensureSystem(input.runtimeId)
      : await this.stored(connectionId);
    if (!record) return new ConnectionRefusedError(NOTHING_CONNECTED_WORDS, connectionId);
    const keyRefused = input.reason === 'KEY' && (this.isKey(record) || record.kind === 'system');
    await this.apply(record.id, keyRefused ? { type: 'FAILED', code: 'KEY_REFUSED' } : { type: 'SIGNED_OUT' });
    this.accounts.delete(record.id);
    // Where nothing else is connected either, nothing can run until an account is.
    const words = record.kind === 'system' && !keyRefused && !(await this.anyConnected())
      ? NOTHING_CONNECTED_WORDS
      : refusedTurnWords({ ...this.wordsOf(record), ...(keyRefused ? { errorCode: 'KEY_REFUSED' as const } : {}) });
    return new ConnectionRefusedError(words, record.id);
  }

  /**
   * Reads a connection's account from its runtime and records what it says: connected with its
   * account hash and plan, `expired` when it has none, or `error` when the runtime could not start.
   * `accountOnly` starts no process for its models, and an account it cannot read stays as it was.
   */
  private async check(connectionId: string, options: { keyAdded?: boolean; accountOnly?: boolean } = {}): Promise<void> {
    try {
      await this.read(connectionId, options);
    } finally {
      // An answer that changes nothing is news too, where nobody knew it.
      if (!this.checked.has(connectionId)) {
        this.checked.add(connectionId);
        this.emit(connectionId);
      }
    }
  }

  private async read(connectionId: string, options: { keyAdded?: boolean; accountOnly?: boolean }): Promise<void> {
    const record = await this.stored(connectionId);
    if (!record || this.signIns.has(record.id) || this.changing.has(record.id) || this.closing.has(record.id) || record.state === 'revoked') return;
    // A connection that is not signed in has nothing to read: a check never connects one by itself.
    // Only an added key is read from `disconnected`.
    if (record.kind !== 'system' && record.state === 'disconnected' && !options.keyAdded) return;
    const adapter = this.adapterOf(record);
    const support = adapter?.connections;
    const own = record.kind === 'system';
    if (this.needsDownload(record.runtimeId)) {
      if (own) this.ownInstalls.set(record.id, await support?.ownInstall().catch(() => undefined) ?? { found: false });
      // Kept in `error` until its runtime reads it, so the key is not asked for again.
      if (options.keyAdded) await this.apply(record.id, { type: 'FAILED', code: 'RUNTIME_UNAVAILABLE' });
      this.emit(record.id);
      // A connected runtime whose program is gone, as after an update of the app, downloads it again.
      if (options.keyAdded || record.state === 'connected') void this.download(record.runtimeId).catch(() => undefined);
      return;
    }
    if (!support) {
      if (options.keyAdded) await this.apply(record.id, { type: 'FAILED', code: 'RUNTIME_UNAVAILABLE' });
      // An agent that signs in nowhere but itself: its own login is what its runtime found.
      else if (own && adapter) await this.checkPreflight(record, await adapter.preflight());
      return;
    }
    if (this.isKey(record)) {
      // A key connection is connected only while main keeps its key.
      const lastFour = await this.options.keys?.lastFour(record.id).catch(() => undefined);
      if (!lastFour) {
        if (options.keyAdded) await this.apply(record.id, { type: 'FAILED', code: 'KEYCHAIN_UNAVAILABLE' });
        else if (record.state !== 'disconnected') await this.apply(record.id, { type: 'DISCONNECTED' }, { clearAccount: true });
        return;
      }
      // A key its provider refused stays refused until a new key is added: a runtime may read a key
      // as signed in without asking its provider. The system connection is read again.
      if (record.errorCode === 'KEY_REFUSED' && !options.keyAdded) return;
    }
    const launch = await this.launchOf(record);
    const disconnects = this.disconnects.get(record.id) ?? 0;
    // A Disconnect begun while the runtime was reading: what it read is no longer the connection's.
    const outrun = () => this.closing.has(record.id) || (this.disconnects.get(record.id) ?? 0) !== disconnects;
    const read = await support.readAccount(launch).then(
      (result) => ({ result }),
      (error: unknown) => ({ error })
    );
    if (outrun()) return;
    // The person's own install, read with the check, so the page says why their login does not run.
    if (own) {
      const install = await support.ownInstall().catch(() => undefined);
      if (install) this.ownInstalls.set(record.id, install);
      else this.ownInstalls.delete(record.id);
      if (outrun()) return;
    }
    if ('error' in read) {
      this.log(`Connection ${record.id}'s account could not be read: ${message(read.error)}`);
      // As the app starts, the computer can be offline: only an account that is gone ends a sign-in.
      if (options.accountOnly) return;
      await this.apply(record.id, { type: 'FAILED', code: errorCodeOf(read.error) });
      return;
    }
    const { result } = read;
    if (result.signedIn) {
      if (result.account) this.accounts.set(record.id, { ...result.account });
      await this.apply(record.id, { type: 'ACCOUNT_READ' }, { account: result.account, accountHash: result.accountHash });
      if (!outrun() && !options.accountOnly) await this.readModels(record.id, adapter, launch);
    } else {
      this.accounts.delete(record.id);
      await this.apply(record.id, this.isKey(record) ? { type: 'FAILED', code: 'KEY_REFUSED' } : { type: 'SIGNED_OUT' });
    }
  }

  /** The own login of an agent that signs in nowhere but itself, as its runtime's last start found it. */
  private async checkPreflight(record: StoredConnection, preflight: AgentPreflight): Promise<void> {
    const { readiness } = preflight;
    this.ownInstalls.set(record.id, {
      found: readiness.checks.discovery === 'FOUND',
      ...(preflight.runtimeVersion ? { version: preflight.runtimeVersion } : {}),
      ...(preflight.oldestRuntimeVersion ? { oldest: preflight.oldestRuntimeVersion } : {})
    });
    await this.apply(record.id, readiness.canStart ? { type: 'ACCOUNT_READ' }
      : readiness.status === 'AUTHENTICATION_REQUIRED' ? { type: 'SIGNED_OUT' }
        : { type: 'FAILED', code: readiness.diagnostics.some((diagnostic) => diagnostic.code === 'RUNTIME_TOO_OLD') ? 'RUNTIME_TOO_OLD' : 'RUNTIME_UNAVAILABLE' });
  }

  /** The ports that sign-ins under way wait on for the person's browser. */
  signInPorts(): number[] {
    return [...this.signIns.values()].flatMap(({ step }) => (step && signInPort(step.url)) ?? []);
  }

  private stepped(signIn: SignInInProgress, step: ConnectionSignInStep): void {
    if (signIn.ended) return;
    signIn.step = step;
    if (step.kind === 'BROWSER' && !signIn.openedUrls.has(step.url) && this.options.openSignInPage) {
      signIn.openedUrls.add(step.url);
      void this.options.openSignInPage(step.url).catch((error: unknown) => this.log(`The sign-in page did not open: ${message(error)}`));
    }
    this.emit(signIn.connectionId);
  }

  private async signInDone(signIn: SignInInProgress, result: AgentConnectionSignInResult): Promise<void> {
    if (signIn.ended) return;
    // A runtime's own clock may end it as ours does: past its time, it is a Cancel.
    const elapsed = this.now().getTime() - Date.parse(signIn.startedAt);
    if (!result.ok && elapsed >= SIGN_IN_TIMEOUT_MS[signIn.method]) {
      await this.endSignIn(signIn, 'TIMED_OUT');
      return;
    }
    this.finish(signIn);
    const record = await this.stored(signIn.connectionId);
    if (!record) return;
    if (!result.ok) {
      this.log(`Connection ${record.id}'s sign-in did not finish (${result.code}).`);
      await this.apply(record.id, { type: 'FAILED', code: result.code });
      return;
    }
    // The account comes from the runtime: as the sign-in reported it, or read once it ended.
    let account = result.account;
    let accountHash = result.accountHash;
    const adapter = this.adapterOf(record);
    const launch = await this.launchOf(record);
    if (!account && adapter?.connections) {
      const read = await adapter.connections.readAccount(launch).catch(() => undefined);
      if (read?.signedIn) {
        account = read.account;
        accountHash ??= read.accountHash;
      }
    }
    if (account) this.accounts.set(record.id, { ...account });
    await this.apply(record.id, { type: 'ACCOUNT_READ' }, { account, accountHash, clearAccount: true });
    await this.adoptIfNone(record);
    if (!adapter) return;
    // A process that started before the sign-in runs without it.
    await adapter.connections?.refreshConnection?.(record.id)
      .catch((error: unknown) => this.log(`Connection ${record.id}'s process did not restart: ${message(error)}`));
    await this.readModels(record.id, adapter, launch);
  }

  /** A connection signed in is its provider's active source where none is set. */
  private async adoptIfNone(record: StoredConnection): Promise<void> {
    if (record.kind === 'system' || this.active[record.runtimeId] || !this.choosesSource(record.runtimeId)) return;
    await this.setActiveSource(record.runtimeId, record.id)
      .catch((error: unknown) => this.log(`Connection ${record.id} could not become its provider's source: ${message(error)}`));
  }

  /**
   * Reads a connection's models from its own process. One restarting once its turns end (Replace
   * key) keeps the models it had, and they are read again at the first turn's end that leaves the
   * connection idle.
   */
  private async readModels(connectionId: string, adapter: AgentRuntimeAdapter, launch: AgentConnectionLaunch): Promise<void> {
    const catalogs = this.options.catalogs;
    if (!catalogs || this.closing.has(connectionId)) return;
    const read = await catalogs.read(adapter, launch).catch(async (error: unknown) => {
      this.log(`Connection ${connectionId}'s models could not be read: ${message(error)}`);
      // An agent can report an account that its provider no longer takes: no model of it can run.
      const reason = connectionRefusalOf(error);
      if (reason) await this.turnRefused({ runtimeId: adapter.descriptor.id, connectionId, reason });
      return 'READ' as const;
    });
    // The page read the list when the account did; the models came after.
    if (read === 'READ') this.emit(connectionId);
    if (read !== 'BUSY' || this.pendingModelReads.has(connectionId)) return;
    let reading = false;
    const dispose = this.options.events.on((event) => {
      if (event.type !== 'run.terminal' || reading) return;
      reading = true;
      void (async () => {
        if ((await this.options.usage()).get(connectionId)?.runningTurns) return;
        stop();
        await this.readModels(connectionId, adapter, launch);
      })().catch((error: unknown) => this.log(`Connection ${connectionId}'s models could not be read: ${message(error)}`))
        .finally(() => { reading = false; });
    });
    const stop = () => {
      dispose();
      if (this.pendingModelReads.get(connectionId) === stop) this.pendingModelReads.delete(connectionId);
    };
    this.pendingModelReads.set(connectionId, stop);
  }

  /** Ends a sign-in by Cancel, its time or a Disconnect: its process ends and the connection returns to where it was. */
  private async endSignIn(signIn: SignInInProgress, why: 'CANCELLED' | 'TIMED_OUT'): Promise<void> {
    if (signIn.ended) return;
    this.finish(signIn);
    await signIn.handle?.cancel().catch((error: unknown) => this.log(`A sign-in did not end cleanly: ${message(error)}`));
    if (why === 'TIMED_OUT') this.log(`Connection ${signIn.connectionId}'s sign-in ran out of time.`);
    this.emit(signIn.connectionId);
  }

  private finish(signIn: SignInInProgress): void {
    signIn.ended = true;
    if (signIn.timer !== undefined) this.clearTimer(signIn.timer);
    signIn.disposeStep?.();
    if (this.signIns.get(signIn.connectionId) === signIn) this.signIns.delete(signIn.connectionId);
  }

  private requireSignIn(signInId: string): SignInInProgress {
    const signIn = this.signInOf(signInId);
    if (!signIn) throw new UserFacingError('That sign-in has ended. Start it again.');
    return signIn;
  }

  private signInOf(signInId: string): SignInInProgress | undefined {
    return [...this.signIns.values()].find((candidate) => candidate.id === signInId);
  }

  /**
   * Moves a stored connection by the state machine and records what came with it, one change at a
   * time per connection: refusals, checks and sign-ins' ends read the state the last one left.
   */
  private apply(
    connectionId: string,
    event: ConnectionEvent,
    extra: { account?: ConnectionAccount; accountHash?: string; clearAccount?: boolean; force?: boolean } = {}
  ): Promise<void> {
    const previous = this.applying.get(connectionId) ?? Promise.resolve();
    const next = previous.then(() => this.applyNow(connectionId, event, extra));
    const settled = next.then(() => undefined, () => undefined);
    this.applying.set(connectionId, settled);
    void settled.then(() => {
      if (this.applying.get(connectionId) === settled) this.applying.delete(connectionId);
    });
    return next;
  }

  private async applyNow(
    connectionId: string,
    event: ConnectionEvent,
    extra: { account?: ConnectionAccount; accountHash?: string; clearAccount?: boolean; force?: boolean }
  ): Promise<void> {
    const record = await this.stored(connectionId);
    if (!record) return;
    const next = extra.force && event.type === 'FAILED'
      ? { state: 'error' as const, errorCode: event.code }
      : nextConnectionState(record.kind, record.state, event);
    const state = next.state === 'connecting' ? record.state : next.state;
    const patch: ConnectionPatch = { state, errorCode: next.errorCode };
    if (extra.clearAccount || state === 'disconnected') {
      patch.accountHash = undefined;
      patch.planLabel = undefined;
    }
    if (extra.accountHash) patch.accountHash = extra.accountHash.slice(0, 128);
    if (extra.account?.plan) patch.planLabel = extra.account.plan.slice(0, 128);
    await this.options.store.update(record.id, record.recordRevision, patch);
    this.emit(record.id);
  }

  private async summary(record: StoredConnection, usage: Map<string, ConnectionUsage>): Promise<ConnectionSummary> {
    const signIn = this.signIns.get(record.id);
    const used = usage.get(record.id);
    const account = this.accounts.get(record.id);
    const keyLastFour = this.isKey(record) && record.state !== 'disconnected' && this.options.keys
      ? await this.options.keys.lastFour(record.id).catch(() => undefined)
      : undefined;
    return {
      id: record.id,
      kind: record.kind,
      runtimeId: record.runtimeId,
      place: { kind: 'THIS_COMPUTER' },
      state: signIn ? 'connecting' : record.state,
      ...(account ? { account: { ...account, ...(record.planLabel && !account.plan ? { plan: record.planLabel } : {}) } } : {}),
      ...(keyLastFour ? { keyLastFour } : {}),
      ...(record.errorCode && !signIn
        ? { error: { code: record.errorCode, message: connectionErrorWords(record.errorCode, this.agentOf(record.runtimeId), this.ownInstalls.get(record.id)) } }
        : {}),
      // A Disconnect that did not finish: still `revoked`, and Disconnect is offered again.
      ...(record.state === 'revoked' && !this.changing.has(record.id) && this.disconnectFailures.has(record.id)
        ? { error: { code: this.disconnectFailures.get(record.id)!, message: `${connectionErrorWords(this.disconnectFailures.get(record.id)!, this.agentOf(record.runtimeId))} Disconnect again.` } }
        : {}),
      ...(signIn ? { signIn: { id: signIn.id, ...(signIn.step ? { step: structuredClone(signIn.step) } : {}), startedAt: signIn.startedAt } } : {}),
      runningTurns: used?.runningTurns ?? 0,
      ...(used?.recoveringTurns ? { recoveringTurns: used.recoveringTurns } : {}),
      // Only a connection whose home holds a sign-in or sessions has something to forget.
      forgettable: record.kind !== 'system' && record.state !== 'connected' && !signIn &&
        (used?.unarchivedTasks ?? 0) === 0 && (used?.runningTurns ?? 0) === 0 && await this.homeHolds(record),
      ...(this.ownInstalls.has(record.id) ? { own: ownLogin(record, this.ownInstalls.get(record.id)!, this.needsDownload(record.runtimeId)) } : {}),
      ...(record.kind === 'system' && record.state === 'disconnected' && !this.checked.has(record.id) && !this.options.providerStartupDisabledReason ? { unread: true as const } : {})
    };
  }

  /**
   * A connection's launch: its home, which holds its sessions (and a plan's sign-in, never a key),
   * and for a key connection the key, read from main's keychain for each launch.
   */
  private async launchOf(record: StoredConnection): Promise<AgentConnectionLaunch> {
    if (record.kind === 'system') return { connectionId: record.id, kind: 'system' };
    const home = this.homeOf(record);
    if (!home) throw new Error('This host keeps no connection homes.');
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    await fs.chmod(home, 0o700);
    if (this.isKey(record)) {
      const keys = this.options.keys;
      return {
        connectionId: record.id,
        kind: record.kind,
        home,
        readKey: () => keys ? keys.read(record.id) : Promise.reject(new KeychainUnavailableError())
      };
    }
    return { connectionId: record.id, kind: record.kind, home };
  }

  /** Whether a connection's home holds anything: a sign-in, or its sessions. */
  private async homeHolds(record: StoredConnection): Promise<boolean> {
    const home = this.homeOf(record);
    if (!home) return false;
    return (await fs.readdir(home).catch(() => [])).length > 0;
  }

  /** The homes of an agent's own connections. Its system connection has the person's, which no record names. */
  async homes(runtimeId: string): Promise<string[]> {
    return (await this.options.store.list()).filter((record) => record.runtimeId === runtimeId).flatMap((record) => this.homeOf(record) ?? []);
  }

  private homeOf(record: StoredConnection): string | undefined {
    if (!this.options.root || record.kind === 'system') return undefined;
    if (!SAFE_ID.test(record.id)) throw new Error('A connection id is not a usable folder name.');
    return path.join(this.options.root, record.id);
  }

  private async ensureSystem(runtimeId: string): Promise<StoredConnection> {
    if (!this.options.runtimes.has(runtimeId)) throw new Error(`There is no agent runtime ${runtimeId}.`);
    const id = systemConnectionId(runtimeId);
    return (await this.stored(id)) ??
      // Not known to be signed in until its runtime says so (startup's check, or the page's).
      this.options.store.create({ id, kind: 'system', runtimeId, state: 'disconnected' });
  }

  private stored(connectionId: string): Promise<StoredConnection | undefined> {
    return this.options.store.get(connectionId);
  }

  private async require(connectionId: string): Promise<StoredConnection> {
    if (typeof connectionId !== 'string' || !connectionId) throw new UserFacingError('Name the connection.');
    const record = await this.stored(connectionId);
    if (!record) throw new UserFacingError('That connection no longer exists.');
    return record;
  }

  private async requireManagedKind(kind: ConnectionKind): Promise<StoredConnection> {
    if (!this.declaring(kind)) throw new Error('That is not a kind of connection.');
    const record = (await this.options.store.list()).find((candidate) => candidate.kind === kind);
    if (!record) throw new Error('This computer has no such connection.');
    return record;
  }

  /** Whether its runtime is here and declares its way, the own login's too: only then is a connection listed, and does a turn run on it. */
  private offered(record: Pick<StoredConnection, 'kind' | 'runtimeId'>): boolean {
    return this.wayOf(record) !== undefined;
  }

  private adapterOf(record: Pick<StoredConnection, 'runtimeId'>): AgentRuntimeAdapter | undefined {
    return this.options.runtimes.has(record.runtimeId) ? this.options.runtimes.require(record.runtimeId) : undefined;
  }

  private supportOf(record: StoredConnection): AgentRuntimeConnectionSupport {
    const support = this.adapterOf(record)?.connections;
    if (!support) throw new UserFacingError(`${this.runtimeName(record.runtimeId)} cannot sign in from Task Monki yet.`);
    return support;
  }

  private runtimeName(runtimeId: string): string {
    return this.agentOf(runtimeId).displayName;
  }

  private agentOf(runtimeId: string): Pick<AgentRuntimeDescriptor, 'displayName'> {
    return this.options.runtimes.has(runtimeId) ? this.options.runtimes.require(runtimeId).descriptor : { displayName: runtimeId };
  }

  /** The runtime that declares a kind among its ways. */
  private declaring(kind: ConnectionKind): AgentRuntimeAdapter | undefined {
    return this.options.runtimes.list().find((adapter) => kind !== 'system' && adapter.descriptor.ways.some((way) => way.kind === kind));
  }

  /** A connection's way, as its runtime declares it; none for a kind its runtime no longer declares. */
  private wayOf(record: Pick<StoredConnection, 'kind' | 'runtimeId'>): AgentWay | undefined {
    return this.adapterOf(record)?.descriptor.ways.find((way) => way.kind === record.kind);
  }

  private isKey(record: Pick<StoredConnection, 'kind' | 'runtimeId'>): boolean {
    return this.wayOf(record)?.way === 'KEY';
  }

  /** Whether an agent has sources to choose between: more than one way to connect. */
  private choosesSource(runtimeId: string): boolean {
    return this.options.runtimes.has(runtimeId) && this.options.runtimes.require(runtimeId).descriptor.ways.length > 1;
  }

  /** What a connection's words name: its way, its agent and whom it bills. */
  private wordsOf(record: Pick<StoredConnection, 'kind' | 'runtimeId'>): Parameters<typeof refusedTurnWords>[0] {
    const descriptor = this.adapterOf(record)?.descriptor;
    return { way: this.wayOf(record)?.way ?? 'OWN_LOGIN', agent: descriptor?.displayName ?? record.runtimeId, ...(descriptor?.billing ? { billing: descriptor.billing } : {}) };
  }

  /** Whether any connection of a runtime here is known to be signed in, its sign-in not under way. */
  private async anyConnected(): Promise<boolean> {
    return (await this.options.store.list()).some((record) =>
      record.state === 'connected' && !this.signIns.has(record.id) && this.offered(record));
  }

  private assertProvidersRun(): void {
    if (this.options.providerStartupDisabledReason) throw new UserFacingError(this.options.providerStartupDisabledReason);
  }

  private exclusive<T>(connectionId: string, work: () => Promise<T>): Promise<T> {
    if (this.changing.has(connectionId)) return Promise.reject(new UserFacingError('This connection is already changing.'));
    const running = work().finally(() => this.changing.delete(connectionId));
    this.changing.set(connectionId, running);
    return running;
  }

  private emit(connectionId: string): void {
    this.options.events.emit({
      type: 'connection.updated',
      scope: { kind: 'APP' },
      payload: { connectionId },
      at: this.now().toISOString()
    });
  }

  private log(text: string): void {
    this.options.log?.(text);
  }
}

/** Main keeps no key here, or this system has no keychain for one. */
export class KeychainUnavailableError extends UserFacingError {
  override readonly name = 'KeychainUnavailableError';
  constructor(message = 'This computer has no keychain to keep the key in.') {
    super(message);
  }
}

function isKeychainError(error: unknown): boolean {
  return error instanceof KeychainUnavailableError || (error instanceof Error && error.name === 'KeychainUnavailableError');
}

/**
 * Why a runtime could not do what a connection asked, as a fixed code: the one its error names
 * (an agent too old says `RUNTIME_TOO_OLD`), a keychain that holds no key,
 * or that its runtime could not start.
 */
function errorCodeOf(error: unknown): ConnectionErrorCode {
  if (isKeychainError(error)) return 'KEYCHAIN_UNAVAILABLE';
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return CONNECTION_ERROR_CODES.includes(code as ConnectionErrorCode) ? code as ConnectionErrorCode : 'RUNTIME_UNAVAILABLE';
}

/**
 * The person's own login as the page says it: usable while its system connection is
 * connected, else why not, from its state and what its runtime found.
 */
function ownLogin(record: StoredConnection, install: OwnInstall, needsDownload: boolean): OwnLogin {
  // One too old or too new to run is no reason: the download runs in its place.
  if (needsDownload) return { ...install, usable: false, ...(install.found ? {} : { reason: 'NOT_FOUND' as const }) };
  if (record.state === 'connected') return { ...install, usable: true };
  if (record.errorCode === 'RUNTIME_TOO_NEW') return { ...install, usable: false, reason: 'TOO_NEW' };
  if (record.errorCode === 'RUNTIME_TOO_OLD') return { ...install, usable: false, reason: 'TOO_OLD' };
  if (!install.found) return { ...install, usable: false, reason: 'NOT_FOUND' };
  return { ...install, usable: false, reason: record.state === 'error' ? 'FAILED' : 'SIGNED_OUT' };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
