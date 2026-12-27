import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopHostConfiguration, HostStatus, HostToMainMessage, MainToHostMessage } from '../shared/host/desktopHost';
import { HostSupervisor, type HostProcess, type HostSupervisorOptions } from './hostSupervisor';

const configuration = { userDataDir: '/profile', mainExecutable: '/Task Monki' } as DesktopHostConfiguration;

/** A utility process as the supervisor sees it: messages both ways, its output, and its exit. */
class FakeHost extends EventEmitter implements HostProcess {
  readonly pid = 4242;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly received: MainToHostMessage[] = [];
  killed = false;
  postMessage(message: MainToHostMessage): void {
    this.received.push(message);
  }
  kill(): boolean {
    this.killed = true;
    this.exit(137);
    return true;
  }
  say(message: HostToMainMessage): void {
    this.emit('message', message);
  }
  exit(code: number): void {
    this.emit('exit', code);
  }
}

function supervise(options: { now?: () => number; connectionKey?: HostSupervisorOptions<string>['connectionKey'] } = {}) {
  const hosts: FakeHost[] = [];
  const statuses: HostStatus[] = [];
  const native = vi.fn(async () => 'answered');
  const awake: boolean[] = [];
  const timers: Array<{ ms: number; run(): void; cleared: boolean }> = [];
  const supervisor = new HostSupervisor<string>({
    configuration,
    fork: () => {
      const host = new FakeHost();
      hosts.push(host);
      return host;
    },
    channel: () => ({ port1: 'shell-end', port2: 'host-end' }),
    attachShell: vi.fn(),
    native,
    ...(options.connectionKey ? { connectionKey: options.connectionKey } : {}),
    onStatus: (status) => statuses.push(status),
    keepAwake: (on) => awake.push(on),
    log: () => undefined,
    now: options.now ?? (() => 0),
    setTimer: (run, ms) => {
      const timer = { ms, run, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { cleared: boolean }).cleared = true;
    }
  });
  const fire = () => {
    const due = timers.filter((timer) => !timer.cleared);
    timers.length = 0;
    for (const timer of due) timer.run();
    return due.map((timer) => timer.ms);
  };
  return { supervisor, hosts, statuses, native, awake, timers, fire };
}

describe('HostSupervisor', () => {
  it('lends a connection\'s key to the host by its own message, and a refusal carries only its code', async () => {
    const key = 'sk-test-0123456789-WXYZ';
    const connectionKey = vi.fn(async ({ connectionId, request }: { connectionId: string; request: string }) => {
      if (connectionId === 'missing') throw Object.assign(new Error(`No key for ${key}`), { code: 'NO_KEY' });
      if (connectionId === 'broken') throw new Error(`decrypt failed near ${key}`);
      return request === 'READ' ? { key } : request === 'LAST_FOUR' ? { lastFour: 'WXYZ' } : {};
    });
    const { supervisor, hosts, native } = supervise({ connectionKey });
    supervisor.start();
    // Before the host is ready, an added key is not announced; after, it is, with no key.
    expect(supervisor.connectionKeyAdded('conn-openai')).toBe(false);
    hosts[0]!.say({ type: 'ready' });
    expect(supervisor.connectionKeyAdded('conn-openai')).toBe(true);
    expect(hosts[0]!.received.at(-1)).toEqual({ type: 'connection-key-added', connectionId: 'conn-openai' });

    hosts[0]!.say({ type: 'connection-key', id: 1, connectionId: 'conn-openai', request: 'READ' });
    hosts[0]!.say({ type: 'connection-key', id: 2, connectionId: 'conn-openai', request: 'LAST_FOUR' });
    hosts[0]!.say({ type: 'connection-key', id: 3, connectionId: 'missing', request: 'READ' });
    hosts[0]!.say({ type: 'connection-key', id: 4, connectionId: 'broken', request: 'READ' });
    await vi.waitFor(() => expect(hosts[0]!.received.filter((message) => message.type === 'connection-key-result')).toHaveLength(4));
    const results = hosts[0]!.received.filter((message) => message.type === 'connection-key-result');
    expect(results).toEqual([
      { type: 'connection-key-result', id: 1, ok: true, key },
      { type: 'connection-key-result', id: 2, ok: true, lastFour: 'WXYZ' },
      { type: 'connection-key-result', id: 3, ok: false, code: 'NO_KEY' },
      { type: 'connection-key-result', id: 4, ok: false, code: 'UNREADABLE' }
    ]);
    // A key travels only as READ's answer, never in a refusal; no native call carries one.
    expect(JSON.stringify(results.slice(2))).not.toContain(key);
    expect(native).not.toHaveBeenCalled();
  });

  it('configures the host with main\'s shell port, says it is ready, and hands renderer ports only then', () => {
    const { supervisor, hosts, statuses } = supervise();
    supervisor.start();
    expect(hosts[0]!.received[0]).toEqual({ type: 'configure', configuration });
    expect(supervisor.connect('renderer-port')).toBe(false);

    hosts[0]!.say({ type: 'ready' });
    expect(statuses.map((status) => status.state)).toEqual(['starting', 'ready']);
    expect(supervisor.connect('renderer-port')).toBe(true);
    expect(hosts[0]!.received.at(-1)).toEqual({ type: 'connect' });
  });

  it('never restarts a host that failed before it was ready, and shows why with its last output', () => {
    const { supervisor, hosts, statuses, timers } = supervise();
    supervisor.start();
    hosts[0]!.stderr.write('SqlitePersistenceError: file is not a database\n');
    hosts[0]!.say({ type: 'failed', reason: 'PROFILE_CORRUPT', message: 'file is not a database' });
    hosts[0]!.exit(66);

    expect(statuses.at(-1)).toEqual({ state: 'stopped', reason: 'PROFILE_CORRUPT', message: 'file is not a database', details: 'SqlitePersistenceError: file is not a database\n' });
    expect(timers).toEqual([]);
    expect(hosts).toHaveLength(1);

    // A failure message lost with the process still reads its exit code.
    const second = supervise();
    second.supervisor.start();
    second.hosts[0]!.exit(64);
    expect(second.statuses.at(-1)).toMatchObject({ state: 'stopped', reason: 'PROFILE_LOCKED' });
  });

  it('restarts a host that crashed while ready after 1, 5 and 15 seconds, then stops within five minutes', () => {
    let now = 0;
    const { supervisor, hosts, statuses, fire } = supervise({ now: () => now });
    supervisor.start();
    const delays: number[] = [];
    for (let crash = 0; crash < 3; crash += 1) {
      hosts.at(-1)!.say({ type: 'ready' });
      hosts.at(-1)!.exit(1);
      expect(statuses.at(-1)).toMatchObject({ state: 'restarting' });
      now += 1_000;
      delays.push(...fire());
    }
    expect(delays).toEqual([1_000, 5_000, 15_000]);
    expect(hosts).toHaveLength(4);
    hosts.at(-1)!.say({ type: 'ready' });
    hosts.at(-1)!.exit(1);
    expect(statuses.at(-1)).toMatchObject({ state: 'stopped', reason: 'CRASHED' });
    expect(fire()).toEqual([]);

    // Restart from the stopped state starts afresh.
    supervisor.restart();
    expect(hosts).toHaveLength(5);
    expect(statuses.at(-1)).toEqual({ state: 'starting' });
  });

  it('counts only crashes within five minutes', () => {
    let now = 0;
    const { supervisor, hosts, fire } = supervise({ now: () => now });
    supervisor.start();
    for (let crash = 0; crash < 5; crash += 1) {
      hosts.at(-1)!.say({ type: 'ready' });
      hosts.at(-1)!.exit(1);
      expect(fire()).toEqual([1_000]);
      now += 6 * 60_000;
    }
  });

  it('asks the host to stop and kills it once the budget is spent', async () => {
    const { supervisor, hosts, fire } = supervise();
    supervisor.start();
    hosts[0]!.say({ type: 'ready' });
    const stopped = supervisor.shutdown();
    expect(hosts[0]!.received.at(-1)).toEqual({ type: 'shutdown' });
    expect(fire()).toEqual([60_000]);
    await stopped;
    expect(hosts[0]!.killed).toBe(true);
    // A host that stops in time is not killed, and a stopped one is not restarted.
    const clean = supervise();
    clean.supervisor.start();
    clean.hosts[0]!.say({ type: 'ready' });
    const done = clean.supervisor.shutdown();
    clean.hosts[0]!.exit(0);
    await done;
    expect(clean.hosts[0]!.killed).toBe(false);
    expect(clean.timers.every((timer) => timer.cleared || timer.ms === 60_000)).toBe(true);
    expect(clean.hosts).toHaveLength(1);
  });

  it('lets the computer sleep once the host that kept it awake crashed or has to stop', async () => {
    const { supervisor, hosts, awake, fire } = supervise();
    supervisor.start();
    hosts[0]!.say({ type: 'ready' });
    hosts[0]!.say({ type: 'keep-awake', on: true });
    hosts[0]!.exit(1);
    expect(awake).toEqual([true, false]);
    // What the dead host still says counts for nothing.
    hosts[0]!.say({ type: 'keep-awake', on: true });
    fire();
    hosts[1]!.say({ type: 'ready' });
    hosts[1]!.say({ type: 'keep-awake', on: true });
    expect(awake).toEqual([true, false, true]);
    const stopped = supervisor.shutdown();
    expect(awake.at(-1)).toBe(false);
    hosts[1]!.say({ type: 'keep-awake', on: true });
    expect(awake.at(-1)).toBe(false);
    hosts[1]!.exit(0);
    await stopped;
  });

  it('answers the host\'s native calls', async () => {
    const { supervisor, hosts, native } = supervise();
    supervisor.start();
    hosts[0]!.say({ type: 'native-call', id: 7, method: 'revealPath', args: ['/tmp/a'] });
    await vi.waitFor(() => expect(hosts[0]!.received.at(-1)).toEqual({ type: 'native-result', id: 7, ok: true, value: 'answered' }));
    expect(native).toHaveBeenCalledWith({ method: 'revealPath', args: ['/tmp/a'] });
  });
});
