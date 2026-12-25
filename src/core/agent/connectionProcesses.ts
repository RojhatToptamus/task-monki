import { MAX_CONCURRENT_TURNS } from './AgentOrchestrator';

/** How long a connection's provider process stays up with nothing to do. */
export const CONNECTION_PROCESS_IDLE_MS = 5 * 60_000;
/**
 * The connections' processes one runtime runs at once: one for each turn the host runs, and two more
 * for idle ones and those whose turn waits for the person. A turn that goes on keeps its process.
 */
export const MAX_CONNECTION_PROCESSES = MAX_CONCURRENT_TURNS + 2;
/** How soon a lane whose process must restart is tried again while its work goes on. */
export const RETIRE_RETRY_MS = 500;

/** A warm start found every slot taken: it stops no lane to make room. */
class NoFreeSlot extends Error {}

/** One connection's provider lane, as the pool keeps it. */
export interface ConnectionProcessLane {
  /** Whether a provider process of the connection runs or is starting. */
  hasProcess(): boolean;
  /** When the connection's provider last sent anything, in milliseconds since the epoch. */
  lastActivityAt(): number;
  /** Stops the connection's processes unless something of theirs is under way; whether they stopped. */
  stopIdleProcess(): Promise<boolean>;
  /** Whether the lane holds nothing to keep: no process, no safety fence, nothing loaded or buffered. */
  isDisposable(): boolean;
  shutdown(): Promise<void>;
}

interface PooledLane<Lane> {
  lane: Lane;
  /** Calls under way through the lane: none may overlap a stop. */
  inFlight: number;
  /** Admitted to start a process, which it may not show yet. */
  reserved: boolean;
  /** When Task Monki last called through the lane. */
  calledAt: number;
  stopping?: Promise<boolean>;
  timer?: NodeJS.Timeout;
  /**
   * Set while the lane's process must restart: what a call that would start work on the
   * old process is refused with.
   */
  retiring?: () => Error;
}

export interface ConnectionProcessesOptions<Lane> {
  create(connectionId: string): Lane;
  /** Why a process cannot start: every one the runtime may run is at work. */
  capacityError(): Error;
  /** A stop that failed: the lane is kept, fenced, and said. */
  reportStopFailure(connectionId: string, cause: unknown): void;
  idleMs?: number;
  capacity?: number;
}

/**
 * The provider processes a runtime runs beside its own, one per connection that Task Monki signs in.
 * A lane's process stops after `idleMs` with nothing to do, and at most `capacity` run at once: a
 * lane that needs one more stops the one idle longest, and is refused when none is idle. Every call
 * that may reach a lane's process goes through `serve`, so a stop never overlaps one.
 */
export class ConnectionProcesses<Lane extends ConnectionProcessLane> {
  private readonly lanes = new Map<string, PooledLane<Lane>>();
  private admission: Promise<unknown> = Promise.resolve();
  private readonly idleMs: number;
  private readonly capacity: number;

  constructor(private readonly options: ConnectionProcessesOptions<Lane>) {
    this.idleMs = options.idleMs ?? CONNECTION_PROCESS_IDLE_MS;
    this.capacity = options.capacity ?? MAX_CONNECTION_PROCESSES;
  }

  has(connectionId: string): boolean {
    return this.lanes.has(connectionId);
  }

  get size(): number {
    return this.lanes.size;
  }

  list(): Lane[] {
    return [...this.lanes.values()].map((pooled) => pooled.lane);
  }

  /**
   * Runs `operation` on the connection's lane. `starts`: the operation may start its process,
   * which is admitted first; an operation that starts none runs only on a lane there is, and is
   * otherwise not served (undefined).
   */
  serve<T>(connectionId: string, starts: boolean, operation: (lane: Lane) => Promise<T>): Promise<T> | undefined {
    if (!starts && !this.lanes.has(connectionId)) return undefined;
    return this.serveOn(connectionId, starts ? 'EVICT' : 'NONE', operation);
  }

  /**
   * Runs `operation` on the connection's lane ahead of a person's next turn, its process started only
   * in a free slot: a warm start never stops another lane, idle or at work. Whether it ran. It counts
   * as a call, so the lane's idle time starts again from it.
   */
  async warm(connectionId: string, operation: (lane: Lane) => Promise<void>): Promise<boolean> {
    try {
      await this.serveOn(connectionId, 'FREE_SLOT', operation);
      return true;
    } catch (cause) {
      if (cause instanceof NoFreeSlot) return false;
      throw cause;
    }
  }

  /**
   * Stops the connection's processes, as Disconnect needs once its turns stopped: false when
   * something of theirs is under way.
   */
  async stop(connectionId: string): Promise<boolean> {
    let pooled = this.lanes.get(connectionId);
    while (pooled?.stopping) {
      await pooled.stopping;
      pooled = this.lanes.get(connectionId);
    }
    if (!pooled) return true;
    return this.stopLane(connectionId, pooled);
  }

  /**
   * Restarts a lane's process so its next start reads its launch anew, as a replaced key needs:
   * now when it is idle, else as soon as its work ends. Meanwhile a call that would start
   * work on the old process is refused with `refusal`; a call that only reaches work under way
   * (an interrupt, an answer to a question) still is served.
   */
  async retire(connectionId: string, refusal: () => Error): Promise<void> {
    let pooled = this.lanes.get(connectionId);
    while (pooled?.stopping) {
      await pooled.stopping.catch(() => undefined);
      pooled = this.lanes.get(connectionId);
    }
    if (!pooled) return;
    if (!pooled.lane.hasProcess()) return;
    pooled.retiring = refusal;
    if (await this.stopLane(connectionId, pooled).catch(() => false)) {
      pooled.retiring = undefined;
      return;
    }
    if (pooled.inFlight === 0) this.scheduleIdleStop(connectionId, pooled, RETIRE_RETRY_MS);
  }

  async shutdown(): Promise<unknown[]> {
    const failures: unknown[] = [];
    for (const [connectionId, pooled] of [...this.lanes]) {
      clearTimeout(pooled.timer);
      pooled.timer = undefined;
      await pooled.stopping?.catch(() => undefined);
      try {
        await pooled.lane.shutdown();
        if (pooled.inFlight === 0 && this.lanes.get(connectionId) === pooled) this.lanes.delete(connectionId);
      } catch (cause) {
        failures.push(cause);
      }
    }
    return failures;
  }

  private async serveOn<T>(
    connectionId: string,
    admission: 'EVICT' | 'FREE_SLOT' | 'NONE',
    operation: (lane: Lane) => Promise<T>
  ): Promise<T> {
    const starts = admission !== 'NONE';
    let pooled = this.lanes.get(connectionId);
    while (pooled?.stopping) {
      await pooled.stopping.catch(() => undefined);
      // A lane stopped for good of what it held is forgotten; the connection gets a new one.
      pooled = this.lanes.get(connectionId);
    }
    if (!pooled) {
      pooled = { lane: this.options.create(connectionId), inFlight: 0, reserved: false, calledAt: Date.now() };
      this.lanes.set(connectionId, pooled);
    }
    if (pooled.retiring) {
      // Nothing new runs on a process that must restart; once it stopped, the next start is new.
      if (starts && pooled.lane.hasProcess()) throw pooled.retiring();
      if (!pooled.lane.hasProcess()) pooled.retiring = undefined;
    }
    // Counted with no await since the last stop seen, so no stop begins under this call.
    pooled.inFlight += 1;
    clearTimeout(pooled.timer);
    pooled.timer = undefined;
    const served = pooled;
    try {
      if (starts) await this.admit(connectionId, served, admission === 'EVICT');
      return await operation(served.lane);
    } finally {
      served.inFlight -= 1;
      served.calledAt = Date.now();
      if (served.inFlight === 0) {
        served.reserved = false;
        this.scheduleIdleStop(connectionId, served, this.idleMs);
      }
    }
  }

  private admit(connectionId: string, pooled: PooledLane<Lane>, evict: boolean): Promise<void> {
    const admitted = this.admission.then(() => this.admitInOrder(connectionId, pooled, evict));
    this.admission = admitted.catch(() => undefined);
    return admitted;
  }

  private async admitInOrder(connectionId: string, pooled: PooledLane<Lane>, evict: boolean): Promise<void> {
    if (pooled.reserved || pooled.lane.hasProcess()) return;
    const occupied = [...this.lanes].filter(([key, other]) =>
      key !== connectionId && (other.reserved || other.lane.hasProcess()));
    if (occupied.length < this.capacity) {
      pooled.reserved = true;
      return;
    }
    if (!evict) throw new NoFreeSlot();
    const idle = occupied
      .filter(([, other]) => other.inFlight === 0 && !other.stopping)
      .sort(([, left], [, right]) => this.idleSince(left) - this.idleSince(right));
    // Each is checked again as its turn comes: a call may have reached it meanwhile.
    for (const [key, other] of idle) {
      // A stop that fails is said, and its lane kept fenced; the next one idle may still give way.
      if (await this.stopLane(key, other).catch(() => false)) {
        pooled.reserved = true;
        return;
      }
    }
    throw this.options.capacityError();
  }

  private idleSince(pooled: PooledLane<Lane>): number {
    return Math.max(pooled.calledAt, pooled.lane.lastActivityAt());
  }

  /**
   * The one way a lane is stopped. A lane a call is under way on, or one already stopping, or
   * one forgotten, is not: false, as for a lane whose work is under way.
   */
  private stopLane(connectionId: string, pooled: PooledLane<Lane>): Promise<boolean> {
    if (pooled.inFlight > 0 || pooled.stopping || this.lanes.get(connectionId) !== pooled) {
      return Promise.resolve(false);
    }
    clearTimeout(pooled.timer);
    pooled.timer = undefined;
    const stopping = pooled.lane.stopIdleProcess().catch((cause: unknown) => {
      this.options.reportStopFailure(connectionId, cause);
      throw cause;
    });
    pooled.stopping = stopping;
    return stopping.finally(() => {
      if (pooled.stopping === stopping) pooled.stopping = undefined;
      this.forgetIfDisposable(connectionId, pooled);
    });
  }

  private scheduleIdleStop(connectionId: string, pooled: PooledLane<Lane>, delayMs: number): void {
    clearTimeout(pooled.timer);
    pooled.timer = undefined;
    if (!pooled.lane.hasProcess()) {
      pooled.retiring = undefined;
      this.forgetIfDisposable(connectionId, pooled);
      return;
    }
    pooled.timer = setTimeout(() => {
      pooled.timer = undefined;
      this.stopWhenIdle(connectionId, pooled);
    }, pooled.retiring ? Math.min(delayMs, RETIRE_RETRY_MS) : delayMs);
    pooled.timer.unref();
  }

  private stopWhenIdle(connectionId: string, pooled: PooledLane<Lane>): void {
    if (this.lanes.get(connectionId) !== pooled || pooled.inFlight > 0 || pooled.stopping) return;
    const idleFor = Date.now() - this.idleSince(pooled);
    // A process that must restart stops as soon as its work ends, however recently it worked.
    if (!pooled.retiring && idleFor < this.idleMs) {
      this.scheduleIdleStop(connectionId, pooled, this.idleMs - idleFor);
      return;
    }
    void this.stopLane(connectionId, pooled).then(
      (stopped) => {
        if (stopped) pooled.retiring = undefined;
        // Something of the connection's is under way (a turn, a request waiting for its answer).
        else if (pooled.inFlight === 0) this.scheduleIdleStop(connectionId, pooled, this.idleMs);
      },
      // Said through reportStopFailure; the fenced lane stays until Task Monki restarts.
      () => undefined
    );
  }

  private forgetIfDisposable(connectionId: string, pooled: PooledLane<Lane>): void {
    if (
      this.lanes.get(connectionId) === pooled &&
      pooled.inFlight === 0 &&
      !pooled.reserved &&
      !pooled.stopping &&
      pooled.lane.isDisposable()
    ) {
      clearTimeout(pooled.timer);
      this.lanes.delete(connectionId);
    }
  }
}
