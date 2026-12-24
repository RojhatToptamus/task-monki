import { describe, expect, it } from 'vitest';
import { ConnectionProcesses, type ConnectionProcessLane } from './connectionProcesses';

class FakeLane implements ConnectionProcessLane {
  running = false;
  stopGate?: Promise<void>;
  readonly log: string[];
  constructor(readonly name: string, log: string[]) {
    this.log = log;
  }
  hasProcess(): boolean {
    return this.running;
  }
  lastActivityAt(): number {
    return 0;
  }
  async stopIdleProcess(): Promise<boolean> {
    this.log.push(`stop ${this.name}`);
    await this.stopGate;
    this.running = false;
    this.log.push(`stopped ${this.name}`);
    return true;
  }
  isDisposable(): boolean {
    return !this.running;
  }
  async shutdown(): Promise<void> {
    this.running = false;
  }
}

describe('a runtime\'s connection processes', () => {
  // A turn never reaches a connection's process while it is being stopped, nor a second lane beside
  // the stopping one.
  it('runs a call that arrives while its connection\'s process stops only once it has stopped, on a lane of its own', async () => {
    const log: string[] = [];
    const lanes: FakeLane[] = [];
    const pool = new ConnectionProcesses<FakeLane>({
      create: (connectionId) => {
        const lane = new FakeLane(`${connectionId}#${lanes.length + 1}`, log);
        lanes.push(lane);
        return lane;
      },
      capacityError: () => new Error('No process is free.'),
      reportStopFailure: () => undefined
    });
    await pool.serve('conn-a', true, async (lane) => {
      lane.running = true;
    });
    let release!: () => void;
    lanes[0]!.stopGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const stopping = pool.stop('conn-a');
    const call = pool.serve('conn-a', true, async (lane) => {
      log.push(`call on ${lane.name}`);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toEqual(['stop conn-a#1']);

    release();
    expect(await stopping).toBe(true);
    await call;
    expect(log).toEqual(['stop conn-a#1', 'stopped conn-a#1', 'call on conn-a#2']);
    await pool.shutdown();
  });

  // The call may be a turn being started.
  it('refuses to stop a connection\'s process while a call to it is under way', async () => {
    const log: string[] = [];
    const pool = new ConnectionProcesses<FakeLane>({
      create: (connectionId) => new FakeLane(connectionId, log),
      capacityError: () => new Error('No process is free.'),
      reportStopFailure: () => undefined
    });
    let finish!: () => void;
    const call = pool.serve('conn-a', true, async (lane) => {
      lane.running = true;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(await pool.stop('conn-a')).toBe(false);
    finish();
    await call;
    expect(await pool.stop('conn-a')).toBe(true);
    expect(log).toEqual(['stop conn-a', 'stopped conn-a']);
    await pool.shutdown();
  });

  // A call can reach a lane after the candidates are chosen, such as a turn still attaching its
  // session, while the longest-idle lane refuses its stop.
  it('gives way only with a lane that is idle when its turn to stop comes', async () => {
    const log: string[] = [];
    const lanes = new Map<string, FakeLane>();
    const pool = new ConnectionProcesses<FakeLane>({
      create: (connectionId) => {
        const lane = new FakeLane(connectionId, log);
        lanes.set(connectionId, lane);
        return lane;
      },
      capacityError: () => new Error('No process is free.'),
      reportStopFailure: () => undefined,
      capacity: 2
    });
    for (const connectionId of ['conn-a', 'conn-b']) {
      await pool.serve(connectionId, true, async (lane) => {
        lane.running = true;
      });
    }
    // The longest idle refuses its stop, slowly: its provider waits for an approval.
    let refuse!: () => void;
    const a = lanes.get('conn-a')!;
    a.stopIdleProcess = async () => {
      log.push('stop conn-a');
      await new Promise<void>((resolve) => {
        refuse = resolve;
      });
      return false;
    };
    lanes.get('conn-b')!.lastActivityAt = () => Date.now() + 60_000;

    const extra = pool.serve('conn-c', true, async () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    let attached!: () => void;
    const attaching = pool.serve('conn-b', true, () => new Promise<void>((resolve) => {
      attached = resolve;
    }));
    await new Promise((resolve) => setImmediate(resolve));
    refuse();

    await expect(extra).rejects.toThrow('No process is free.');
    expect(log).toEqual(['stop conn-a']);
    attached();
    await attaching;
    await pool.shutdown();
  });
});

describe('warming a connection\'s process ahead of the person\'s turn', () => {
  // An open page or composer never stops another connection's process, idle or at work, to warm its
  // own, and a warmed process stays while the person still writes.
  it('starts a process only in a free slot, stops no other lane for it, and starts its idle time again', async () => {
    const log: string[] = [];
    const lanes: FakeLane[] = [];
    const running = () => lanes.filter((lane) => lane.running).map((lane) => lane.name).sort();
    const pool = new ConnectionProcesses<FakeLane>({
      create: (connectionId) => {
        const lane = new FakeLane(connectionId, log);
        lanes.push(lane);
        return lane;
      },
      capacityError: () => new Error('No process is free.'),
      reportStopFailure: () => undefined,
      capacity: 2,
      idleMs: 60
    });
    const start = (connectionId: string) => pool.serve(connectionId, true, async (lane) => { lane.running = true; })!;
    await start('conn-a');

    // A free slot: the warm-up starts its process.
    expect(await pool.warm('conn-b', async (lane) => { lane.running = true; })).toBe(true);
    expect(running()).toEqual(['conn-a', 'conn-b']);

    // Every slot taken, by idle lanes too: it stops none, starts nothing, and keeps no lane.
    expect(await pool.warm('conn-c', async (lane) => { lane.running = true; })).toBe(false);
    expect(log.filter((line) => line.startsWith('stop'))).toEqual([]);
    expect(running()).toEqual(['conn-a', 'conn-b']);
    // A turn still gives way.
    await start('conn-c');
    expect(log.filter((line) => line.startsWith('stopped'))).toHaveLength(1);

    // Warming a lane already up counts as a call: its idle time starts again from it.
    const warmed = running().find((key) => key !== 'conn-c')!;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await pool.warm(warmed, async () => undefined)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(running().includes(warmed)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(running().includes(warmed)).toBe(false);
    await pool.shutdown();
  });
});
