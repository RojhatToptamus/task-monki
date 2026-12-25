import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createPreviewRuntime, PreviewError, type AuthorizationRequest, type Failure, type PreviewRuntime, type RuntimeOptions } from 'previewhost';
import { PreviewFailure } from './PreviewFailure';

/**
 * The preview host: one Previewhost runtime in a process of its own, which Task Monki drives over
 * that process's IPC channel, so a preview's work never blocks the engine.
 *
 * Values cross as JSON. A function crosses as a callback the other side invokes back, released when
 * the call that carried it settles; an `AbortSignal` crosses as a signal the other side aborts; the
 * runtime's `PreviewError` arrives as a `PreviewFailure` with its code. No message names its values in an error or a log: the keystore's
 * password and secrets pass through here.
 */
export interface PreviewHostChannel {
  send(message: unknown): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
}

type AsyncCalls =
  | 'get' | 'list' | 'start' | 'replace' | 'stop' | 'cancel' | 'wait' | 'logs' | 'rerunJob' | 'deleteData' | 'inspect' | 'describe'
  | 'startAgain' | 'remove' | 'configureBindings' | 'allowSources' | 'prepareCandidate' | 'promote';
type KeystoreCalls = 'status' | 'unlock' | 'remember' | 'forget' | 'has' | 'list' | 'add' | 'update' | 'set' | 'remove';
type Keystore = PreviewRuntime['keystore'];

/** What Task Monki calls on Previewhost, each call asynchronous because it crosses a channel. */
export type PreviewHost = Pick<PreviewRuntime, AsyncCalls> & {
  sourceRoots(): Promise<string[]>;
  releaseSources(directories: string[]): Promise<void>;
  candidateUrl(name: string, attemptId: string): Promise<string>;
  /** Validates the run's private form and approves it, as an owner that already decided does. */
  approveSecretSetup(input: Parameters<PreviewRuntime['prepareSecretSetup']>[0], signal: AbortSignal): Promise<void>;
  keystore: Pick<Keystore, KeystoreCalls> & { lock(): Promise<void> };
  /** Closes the runtime, which stops its previews, and ends the host. */
  close(): Promise<void>;
  /** Settles once the host has ended, by a close or otherwise. */
  readonly ended: Promise<void>;
};

/** A runtime's options without its callbacks, which the host takes from the opening call. */
export type PreviewHostOptions = Omit<RuntimeOptions, 'authorize' | 'applicationProcesses'>;

const RUNTIME_CALLS: readonly string[] = [
  'get', 'list', 'start', 'replace', 'stop', 'cancel', 'wait', 'logs', 'rerunJob', 'deleteData', 'inspect', 'describe', 'startAgain',
  'remove', 'configureBindings', 'allowSources', 'prepareCandidate', 'promote', 'sourceRoots', 'releaseSources', 'candidateUrl'
];
const KEYSTORE_CALLS: readonly string[] = ['status', 'unlock', 'lock', 'remember', 'forget', 'has', 'list', 'add', 'update', 'set', 'remove'];
const OPEN = 'open';

type Wire =
  | { t: 'call'; id: number; path: string; args: unknown[] }
  | { t: 'done'; id: number; value: unknown }
  | { t: 'fail'; id: number; failure?: Failure; message: string }
  | { t: 'abort'; signal: number };

/** One side of the channel: calls the other side, and answers its calls with `serve`. */
class Peer {
  private next = 1;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly callbacks = new Map<number, (...args: unknown[]) => unknown>();
  private readonly remoteSignals = new Map<number, AbortController>();
  private closed = false;
  readonly ended: Promise<void>;

  /** `failed`: the error a failure of the other side becomes on this one. */
  constructor(
    private readonly channel: PreviewHostChannel,
    private readonly serve: (path: string) => ((...args: unknown[]) => unknown) | undefined,
    private readonly failed: (failure: Failure) => Error
  ) {
    let end!: () => void;
    this.ended = new Promise((resolve) => { end = resolve; });
    channel.on('message', (message) => void this.receive(message as Wire));
    channel.on('exit', () => {
      this.closed = true;
      for (const call of this.pending.values()) call.reject(new Error('The preview host ended.'));
      this.pending.clear();
      this.callbacks.clear();
      for (const controller of this.remoteSignals.values()) controller.abort();
      this.remoteSignals.clear();
      end();
    });
  }

  /** Calls `path` on the other side; the callbacks and signals in `args` live until it settles. */
  call(path: string, args: unknown[], keep = false): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('The preview host ended.'));
    const id = this.next++;
    const owned: number[] = [];
    const cleanups: Array<() => void> = [];
    const encoded = args.map((arg) => this.encode(arg, owned, cleanups));
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.channel.send({ t: 'call', id, path, args: encoded } satisfies Wire);
    }).finally(() => {
      if (!keep) for (const callback of owned) this.callbacks.delete(callback);
      for (const cleanup of cleanups) cleanup();
    });
  }

  private encode(value: unknown, owned: number[], cleanups: Array<() => void>): unknown {
    if (value === undefined) return { $undefined: true };
    if (typeof value === 'function') {
      const id = this.next++;
      this.callbacks.set(id, value as (...args: unknown[]) => unknown);
      owned.push(id);
      return { $callback: id };
    }
    if (value instanceof AbortSignal) {
      const id = this.next++;
      const abort = () => this.channel.send({ t: 'abort', signal: id } satisfies Wire);
      if (value.aborted) queueMicrotask(abort);
      else {
        value.addEventListener('abort', abort, { once: true });
        cleanups.push(() => value.removeEventListener('abort', abort));
      }
      return { $signal: id };
    }
    if (Array.isArray(value)) return value.map((item) => this.encode(item, owned, cleanups));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.encode(item, owned, cleanups)]));
    }
    return value;
  }

  private decode(value: unknown, signals: number[]): unknown {
    if (Array.isArray(value)) return value.map((item) => this.decode(item, signals));
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    if (record.$undefined === true) return undefined;
    if (typeof record.$callback === 'number') {
      const id = record.$callback;
      return (...args: unknown[]) => this.call(`$callback:${id}`, args);
    }
    if (typeof record.$signal === 'number') {
      const controller = new AbortController();
      this.remoteSignals.set(record.$signal, controller);
      signals.push(record.$signal);
      return controller.signal;
    }
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, this.decode(item, signals)]));
  }

  private async receive(message: Wire): Promise<void> {
    if (message.t === 'abort') {
      this.remoteSignals.get(message.signal)?.abort();
      return;
    }
    if (message.t === 'done' || message.t === 'fail') {
      const call = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.t === 'done') call?.resolve(this.decode(message.value, []));
      else call?.reject(message.failure ? this.failed(message.failure) : new Error(message.message));
      return;
    }
    const signals: number[] = [];
    try {
      const callback = message.path.startsWith('$callback:') ? this.callbacks.get(Number(message.path.slice('$callback:'.length))) : this.serve(message.path);
      if (!callback) throw new Error('The preview host has no such call.');
      const value = await callback(...(this.decode(message.args, signals) as unknown[]));
      if (!this.closed) this.channel.send({ t: 'done', id: message.id, value: this.encode(value, [], []) } satisfies Wire);
    } catch (error) {
      // Only the error's own words cross: never the call's arguments, which may hold a password.
      const text = error instanceof Error ? error.message : 'The preview host call failed.';
      const failure = error instanceof PreviewError ? error.toJSON() : error instanceof PreviewFailure ? error.failure : undefined;
      if (!this.closed) this.channel.send({ t: 'fail', id: message.id, ...(failure ? { failure } : {}), message: text } satisfies Wire);
    } finally {
      for (const signal of signals) this.remoteSignals.delete(signal);
    }
  }
}

/**
 * Opens a preview host on `channel`: the host takes `options` and asks `authorize` before each start
 * or replace, as Previewhost's `authorize` does in-process.
 */
export async function openPreviewHost(
  channel: PreviewHostChannel,
  options: PreviewHostOptions,
  authorize: NonNullable<RuntimeOptions['authorize']>
): Promise<PreviewHost> {
  const peer = new Peer(channel, () => undefined, (failure) => new PreviewFailure(failure));
  await peer.call(OPEN, [options, authorize], true);
  const call = (path: string) => (...args: unknown[]) => peer.call(path, args);
  const host = Object.fromEntries([...RUNTIME_CALLS, 'approveSecretSetup'].map((path) => [path, call(path)]));
  return {
    ...host,
    keystore: Object.fromEntries(KEYSTORE_CALLS.map((path) => [path, call(`keystore.${path}`)])),
    close: async () => {
      await peer.call('close', []).catch(() => undefined);
      await peer.ended;
    },
    ended: peer.ended
  } as unknown as PreviewHost;
}

/**
 * The host's side (`previewHostMain.ts`): answers the opening call with a runtime, then the calls in
 * `PreviewHost` on it. `exit` ends the process once the runtime closed.
 */
export function servePreviewHost(channel: PreviewHostChannel, exit: () => void): void {
  let runtime: PreviewRuntime | undefined;
  const serve = (path: string): ((...args: unknown[]) => unknown) | undefined => {
    if (path === OPEN) {
      return async (options, authorize) => {
        if (runtime) throw new Error('The preview host is open already.');
        runtime = await createPreviewRuntime({ ...(options as PreviewHostOptions), authorize: authorize as RuntimeOptions['authorize'] });
      };
    }
    if (!runtime) return undefined;
    const open = runtime;
    if (path === 'close') {
      return async () => {
        await open.close();
        setImmediate(exit);
      };
    }
    if (path === 'approveSecretSetup') {
      return async (input, signal) => {
        const setup = await open.prepareSecretSetup(input as Parameters<PreviewRuntime['prepareSecretSetup']>[0], signal as AbortSignal);
        await setup.approve?.(signal as AbortSignal);
      };
    }
    if (path.startsWith('keystore.')) {
      const name = path.slice('keystore.'.length);
      return KEYSTORE_CALLS.includes(name) ? (open.keystore as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!.bind(open.keystore) : undefined;
    }
    return RUNTIME_CALLS.includes(path) ? (open as unknown as Record<string, (...args: unknown[]) => unknown>)[path]!.bind(open) : undefined;
  };
  new Peer(channel, serve, ({ code, message, requirements, outcome }) => new PreviewError(code, message, { requirements, outcome }));
  // The parent went away: what this host ran stops with it.
  channel.on('exit', () => void (runtime?.close() ?? Promise.resolve()).finally(exit));
}

/** The preview host's entry point, built beside this module. */
export const PREVIEW_HOST_MODULE = path.join(__dirname, 'previewHostMain.js');

/**
 * How the preview host's process starts: `module` (`PREVIEW_HOST_MODULE`) on `executable`
 * (Electron's own binary as Node on the desktop), which runs Previewhost's `supervisor` too.
 */
export interface PreviewHostLaunch {
  executable: string;
  module: string;
  supervisor: string;
  env?: Record<string, string>;
}

/**
 * Starts the preview host's process with its private `root` of sources, state, data and keystore, and
 * opens it: it asks `authorize` before each start or replace. A host that failed to open has ended
 * when this rejects, so no second one shares its state.
 */
export async function startPreviewHost(input: {
  root: string;
  launch: PreviewHostLaunch;
  authorize(host: PreviewHost, request: AuthorizationRequest): Promise<boolean>;
}): Promise<PreviewHost> {
  const { root, launch } = input;
  const sources = path.join(root, 'sources');
  await fs.mkdir(sources, { recursive: true, mode: 0o700 });
  const child = fork(launch.module, [], {
    execPath: launch.executable,
    env: { ...process.env, ...launch.env },
    serialization: 'json',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  // A child that could not start (an executable missing) has ended as surely as one that exited.
  const channel: PreviewHostChannel = {
    send: (message) => child.connected && child.send(message as never),
    on: (event: 'message' | 'exit', listener: (message?: unknown) => void) => {
      child.on(event, listener);
      if (event === 'exit') child.on('error', () => listener());
      return channel;
    }
  };
  const exited = new Promise<void>((resolve) => channel.on('exit', resolve));
  let host: PreviewHost | undefined;
  try {
    host = await openPreviewHost(
      channel,
      {
        allowedRoots: [sources],
        stateDirectory: path.join(root, 'state'),
        dataDirectory: path.join(root, 'data'),
        keystoreDirectory: path.join(root, 'secrets'),
        supervisor: { executable: launch.executable, module: launch.supervisor, ...(launch.env ? { env: launch.env } : {}) }
      },
      (request) => input.authorize(host!, request)
    );
    return host;
  } catch (error) {
    child.kill('SIGKILL');
    await exited;
    throw error;
  }
}
