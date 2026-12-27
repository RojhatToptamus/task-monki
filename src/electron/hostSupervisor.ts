import type {
  ConnectionKeyErrorCode, ConnectionKeyRequest, DesktopHostConfiguration, GitHostLendRequest, GitHostLoan, GitHostLoanRefusal, HostFailureReason, HostStatus,
  HostToMainMessage, MainToHostMessage, NativeCall
} from '../shared/host/desktopHost';
import type { RemoteProvider } from '../shared/remoteWork';

/** The parts of Electron's `UtilityProcess` the supervisor uses. */
export interface HostProcess {
  readonly pid: number | undefined;
  postMessage(message: MainToHostMessage, transfer?: unknown[]): void;
  on(event: 'message', listener: (message: HostToMainMessage) => void): unknown;
  once(event: 'exit', listener: (code: number) => void): unknown;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  kill(): boolean;
}

/** A pair of entangled ports: Electron's `MessageChannelMain`. */
export interface PortPair<Port> {
  port1: Port;
  port2: Port;
}

export interface HostSupervisorOptions<Port> {
  configuration: DesktopHostConfiguration;
  fork(): HostProcess;
  channel(): PortPair<Port>;
  /** Main's own client gets one end of each host's shell port, before the host starts its service. */
  attachShell(port: Port): void;
  native(call: NativeCall): Promise<unknown>;
  /**
   * Main's keychain for connections' keys: a key for one launch, its last four characters, or
   * its deletion. A refusal is a fixed code; nothing here logs a key.
   */
  connectionKey?(request: { connectionId: string; request: ConnectionKeyRequest }): Promise<{ key?: string; lastFour?: string }>;
  /** Main's Git host links: a token for one operation, and a host's refusal of one it lent. */
  gitHost?: {
    lend(request: GitHostLendRequest): Promise<{ ok: true; loan: GitHostLoan } | { ok: false; refusal: GitHostLoanRefusal }>;
    refused(provider: RemoteProvider): void;
  };
  onStatus(status: HostStatus): void;
  /** Whether the host needs the computer awake: false as soon as it ends or is asked to stop. */
  keepAwake(on: boolean): void;
  log(text: string): void;
  restartDelaysMs?: readonly number[];
  restartWindowMs?: number;
  shutdownBudgetMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => { unref?: () => void } | unknown;
  clearTimer?: (timer: unknown) => void;
}

/** After a crash while ready, a restart after 1 s, 5 s and 15 s, at most three in five minutes. */
const RESTART_DELAYS_MS = [1_000, 5_000, 15_000];
const RESTART_WINDOW_MS = 5 * 60_000;
const SHUTDOWN_BUDGET_MS = 60_000;
const STDERR_TAIL_BYTES = 4 * 1024;
const FAILURES_BY_EXIT_CODE: Record<number, HostFailureReason> = { 64: 'PROFILE_LOCKED', 65: 'PROFILE_OTHER_VERSION', 66: 'PROFILE_CORRUPT', 67: 'STARTUP', 68: 'PROFILE_OLDER_VERSION' };

/**
 * Runs This computer's host in a utility process: starts it before the window, says what the window
 * should show, restarts it after a crash within the limits above, and never restarts a host that
 * failed before it was ready, which is a profile or configuration problem.
 */
export class HostSupervisor<Port> {
  private child: HostProcess | undefined;
  private current: HostStatus = { state: 'starting' };
  private failure: { reason: HostFailureReason; message: string } | undefined;
  private crashes: number[] = [];
  private stderrTail = '';
  private restartTimer: unknown;
  private stopping: Promise<void> | undefined;
  private setAsideOlderData = false;
  private readonly now: () => number;
  private readonly setTimer: NonNullable<HostSupervisorOptions<Port>['setTimer']>;
  private readonly clearTimer: NonNullable<HostSupervisorOptions<Port>['clearTimer']>;

  constructor(private readonly options: HostSupervisorOptions<Port>) {
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  status(): HostStatus {
    return this.current;
  }

  start(): void {
    if (this.stopping || this.child) return;
    this.failure = undefined;
    // A restart keeps saying so until the host is ready again.
    if (this.current.state !== 'restarting') this.setStatus({ state: 'starting' });
    const child = this.options.fork();
    this.child = child;
    let ready = false;
    const capture = (stream: NodeJS.ReadableStream | null, error: boolean) => {
      stream?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        this.options.log(text);
        if (error) this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_BYTES);
      });
    };
    capture(child.stdout, false);
    capture(child.stderr, true);
    child.on('message', (message) => {
      if (this.child !== child) return;
      if (message.type === 'ready') {
        ready = true;
        this.setStatus({ state: 'ready' });
      } else if (message.type === 'failed') {
        this.failure = { reason: message.reason, message: message.message };
      } else if (message.type === 'keep-awake') {
        // A host that stops asks for nothing more, whatever it still says.
        if (!this.stopping) this.options.keepAwake(message.on);
      } else if (message.type === 'native-call') {
        const { id, type: _type, ...call } = message;
        void this.options.native(call as NativeCall).then(
          (value) => child.postMessage({ type: 'native-result', id, ok: true, value }),
          (error: unknown) => child.postMessage({ type: 'native-result', id, ok: false, message: error instanceof Error ? error.message : String(error) })
        );
      } else if (message.type === 'connection-key') {
        const { id } = message;
        const keys = this.options.connectionKey;
        const answer = keys
          ? keys({ connectionId: message.connectionId, request: message.request })
          : Promise.reject(Object.assign(new Error('keychain'), { code: 'KEYCHAIN_UNAVAILABLE' }));
        void answer.then(
          (value) => child.postMessage({ type: 'connection-key-result', id, ok: true, ...value }),
          // Only the error's code crosses: whatever else it says stays in main.
          (error: unknown) => child.postMessage({ type: 'connection-key-result', id, ok: false, code: connectionKeyErrorCode(error) })
        );
      } else if (message.type === 'git-host-lend') {
        const { id, provider, repository, operation } = message;
        const lender = this.options.gitHost;
        const answer = lender ? lender.lend({ provider, repository, operation }) : Promise.resolve({ ok: false as const, refusal: 'NOT_CONNECTED' as const });
        // Only a refusal's code crosses on failure: whatever an error says stays in main.
        void answer.catch(() => ({ ok: false as const, refusal: 'UNAVAILABLE' as const }))
          .then((value) => child.postMessage({ type: 'git-host-loan', id, ...value }));
      } else if (message.type === 'git-host-refused') {
        this.options.gitHost?.refused(message.provider);
      }
    });
    child.once('exit', (code) => this.exited(child, code, ready));
    const { port1, port2 } = this.options.channel();
    this.options.attachShell(port1);
    const configuration = { ...this.options.configuration, ...(this.setAsideOlderData ? { setAsideOlderData: true as const } : {}) };
    this.setAsideOlderData = false;
    child.postMessage({ type: 'configure', configuration }, [port2]);
  }

  /** Hands a renderer's port to the host once it is ready; false otherwise. */
  connect(port: Port): boolean {
    if (!this.child || this.current.state !== 'ready') return false;
    this.child.postMessage({ type: 'connect' }, [port]);
    return true;
  }

  /** Tells the host main now keeps a key the person added; the host checks it once. False before it is ready. */
  connectionKeyAdded(connectionId: string): boolean {
    if (!this.child || this.current.state !== 'ready') return false;
    this.child.postMessage({ type: 'connection-key-added', connectionId });
    return true;
  }

  /** The stopped state's Restart, with the crash count reset; and Start fresh, which this one start moves older data aside for. */
  restart(options: { setAsideOlderData?: boolean } = {}): void {
    if (this.current.state !== 'stopped' || this.stopping) return;
    this.setAsideOlderData = options.setAsideOlderData === true && this.current.reason === 'PROFILE_OLDER_VERSION';
    this.crashes = [];
    this.start();
  }

  /** Asks the host to stop, and kills it once the budget is spent. */
  shutdown(): Promise<void> {
    this.options.keepAwake(false);
    this.stopping ??= new Promise<void>((resolve) => {
      if (this.restartTimer !== undefined) this.clearTimer(this.restartTimer);
      const child = this.child;
      if (!child) {
        resolve();
        return;
      }
      const budget = this.setTimer(() => {
        this.options.log('Task Monki\'s host did not stop in time; ending it.\n');
        child.kill();
      }, this.options.shutdownBudgetMs ?? SHUTDOWN_BUDGET_MS);
      child.once('exit', () => {
        this.clearTimer(budget);
        resolve();
      });
      child.postMessage({ type: 'shutdown' });
    });
    return this.stopping;
  }

  private exited(child: HostProcess, code: number, ready: boolean): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.options.keepAwake(false);
    if (this.stopping) return;
    const failure = this.failure ?? (!ready && FAILURES_BY_EXIT_CODE[code] ? { reason: FAILURES_BY_EXIT_CODE[code]!, message: 'Task Monki could not open its data.' } : undefined);
    if (failure || !ready) {
      this.setStatus({
        state: 'stopped',
        reason: failure?.reason ?? 'STARTUP',
        message: failure?.message ?? `Task Monki stopped on this computer while starting (exit ${code}).`,
        details: this.stderrTail
      });
      return;
    }
    const now = this.now();
    const window = this.options.restartWindowMs ?? RESTART_WINDOW_MS;
    this.crashes = [...this.crashes.filter((at) => now - at < window), now];
    const delays = this.options.restartDelaysMs ?? RESTART_DELAYS_MS;
    const delay = delays[this.crashes.length - 1];
    if (delay === undefined) {
      this.setStatus({ state: 'stopped', reason: 'CRASHED', message: `Task Monki stopped on this computer ${this.crashes.length} times in a few minutes.`, details: this.stderrTail });
      return;
    }
    this.setStatus({ state: 'restarting', details: this.stderrTail });
    this.restartTimer = this.setTimer(() => {
      this.restartTimer = undefined;
      this.start();
    }, delay);
  }

  private setStatus(status: HostStatus): void {
    this.current = status;
    this.options.onStatus(status);
  }
}

const KEY_ERROR_CODES: readonly ConnectionKeyErrorCode[] = ['NO_KEY', 'KEYCHAIN_UNAVAILABLE', 'UNREADABLE', 'INVALID'];

function connectionKeyErrorCode(error: unknown): ConnectionKeyErrorCode {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return KEY_ERROR_CODES.includes(code as ConnectionKeyErrorCode) ? code as ConnectionKeyErrorCode : 'UNREADABLE';
}
