import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostRequestError } from './hostTransports';
import { createHubClient, HubRequestError, type HubSignal } from './hubClient';

/** A WebSocket the test drives: it records what the client sends and plays the hub's side. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }
  send(data: string) { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close() { this.drop(); }
  open() { this.readyState = FakeSocket.OPEN; this.dispatchEvent(new Event('open')); }
  drop() { this.readyState = FakeSocket.CLOSED; this.dispatchEvent(new Event('close')); }
  deliver(frame: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })); }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.all = [];
});

const taskId = '0c1f8a5e-7a2b-4c3d-9e8f-1a2b3c4d5e6f';
const event = (sequence: number) => ({ type: 'event', event: { taskId, sequence, leaseVersion: 1, type: 'run.output', at: '2026-10-26T10:00:00.000Z' } });

describe('the app\'s hub connection', () => {
  it('tells a read that never reached the hub from one the hub refused', async () => {
    const client = createHubClient({ base: 'https://hub.example.invalid' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(client.tasks()).rejects.toMatchObject({ name: 'HubRequestError', status: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Sign in first.' }), { status: 401 })));
    const refused = await client.tasks().catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(HubRequestError);
    expect(refused).toMatchObject({ status: 401, message: 'Sign in first.' });
  });

  it('turns hub frames into signals, ignores a watch\'s acknowledgement, and watches again after a loss from the last event seen', () => {
    vi.useFakeTimers();
    const signals: HubSignal[] = [];
    const events = createHubClient({ base: 'https://hub.example.invalid', webSocket: FakeSocket as unknown as typeof WebSocket, minDelayMs: 1_000, maxDelayMs: 4_000 })
      .connect((signal) => signals.push(signal));
    const first = FakeSocket.all[0]!;
    expect(first.url).toBe('wss://hub.example.invalid/v1/client');
    first.open();
    events.watch(taskId, 4);
    expect(first.sent).toEqual([expect.objectContaining({ type: 'watch', taskId, after: 4 })]);

    first.deliver({ type: 'lease', requestId: first.sent[0]!.requestId, taskId, leaseVersion: 1, holderPersonId: 'usr_dana' });
    first.deliver(event(5));
    first.deliver(event(6));
    first.deliver({ type: 'resync', taskId });
    first.deliver({ type: 'directory' });
    // An event of the person's own conversation, with the runner it is on.
    const own = { type: 'discourse.summary.updated', conversationId: '27a4b756-bfc2-4d46-9e8d-8bd48b67cd70', at: '2026-11-06T12:00:00.000Z' };
    first.deliver({ type: 'personEvent', hostId: 'linux-runner', event: own });
    // A turn's words as they stream, which move no cursor.
    const words = { taskId, runId: '4c1d7e2a-9b3f-4a6e-8d5c-2f7b9e1a3c6d', itemId: 'msg_1', text: 'Rounding down.' };
    first.deliver({ type: 'liveOutput', ...words });
    expect(signals).toEqual([
      { kind: 'connected' }, { kind: 'task', taskId, eventType: 'run.output' }, { kind: 'task', taskId, eventType: 'run.output' },
      { kind: 'task', taskId }, { kind: 'directory' }, { kind: 'personEvent', hostId: 'linux-runner', event: own }, { kind: 'liveOutput', ...words }
    ]);

    // A minute-long loss: retries back off to the ceiling, then the hub is back.
    first.drop();
    vi.advanceTimersByTime(1_000);
    FakeSocket.all[1]!.drop();
    vi.advanceTimersByTime(2_000);
    FakeSocket.all[2]!.drop();
    vi.advanceTimersByTime(4_000);
    for (let index = 0; index < 13; index += 1) {
      FakeSocket.all.at(-1)!.drop();
      vi.advanceTimersByTime(4_000);
    }
    const back = FakeSocket.all.at(-1)!;
    back.open();
    expect(back.sent).toEqual([expect.objectContaining({ type: 'watch', taskId, after: 6 })]);
    expect(signals.at(-1)).toEqual({ kind: 'connected' });
    expect(signals.filter((signal) => signal.kind === 'disconnected').length).toBe(16);

    // Unwatched, the task is not watched again.
    events.unwatch(taskId);
    expect(back.sent.at(-1)).toEqual({ type: 'unwatch', taskId });
    back.drop();
    vi.advanceTimersByTime(1_000);
    FakeSocket.all.at(-1)!.open();
    expect(FakeSocket.all.at(-1)!.sent).toEqual([]);

    const last = FakeSocket.all.at(-1);
    events.close();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.all.at(-1)).toBe(last);
  });

  it('takes the wheel at the lease seen, and says when someone moved it first or the hub went away', async () => {
    const signals: HubSignal[] = [];
    const events = createHubClient({ base: 'https://hub.example.invalid', webSocket: FakeSocket as unknown as typeof WebSocket }).connect((signal) => signals.push(signal));
    const socket = FakeSocket.all.at(-1)!;
    await expect(events.takeWheel(taskId, 3)).rejects.toMatchObject({ status: 0 });
    socket.open();
    const taken = events.takeWheel(taskId, 3);
    expect(socket.sent.at(-1)).toMatchObject({ type: 'takeWheel', taskId, expectedLeaseVersion: 3 });
    socket.deliver({ type: 'lease', requestId: socket.sent.at(-1)!.requestId, taskId, leaseVersion: 4, holderPersonId: 'usr_ali' });
    await expect(taken).resolves.toEqual({ taskId, leaseVersion: 4, holderPersonId: 'usr_ali' });
    expect(signals).toContainEqual({ kind: 'directory' });

    const raced = events.takeWheel(taskId, 3);
    socket.deliver({ type: 'refused', requestId: socket.sent.at(-1)!.requestId, reason: 'CONFLICT' });
    await expect(raced).rejects.toMatchObject({ status: 409, message: 'Someone else changed this first.' });

    const lost = events.takeWheel(taskId, 4);
    socket.drop();
    await expect(lost).rejects.toMatchObject({ status: 0 });

    // Closed by its owner, nothing waits for an answer that cannot come.
    const after = FakeSocket.all.at(-1);
    events.close();
    expect(FakeSocket.all.at(-1)).toBe(after);
  });

  it('passes a command\'s outcome on from the hub, whoever waits for it', () => {
    const signals: HubSignal[] = [];
    createHubClient({ base: 'https://hub.example.invalid', webSocket: FakeSocket as unknown as typeof WebSocket }).connect((signal) => signals.push(signal));
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    const outcome = { commandId: randomId(), taskId, status: 'REJECTED', reason: 'EXPIRED' };
    socket.deliver({ type: 'outcome', outcome });
    expect(signals).toContainEqual({ kind: 'outcome', outcome });
  });
});

describe('a call on a runner\'s operation', () => {
  const client = () => createHubClient({ base: 'https://hub.example.invalid' });
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('posts the input and command id to the runner\'s operation, and reads a value, an outcome or a command the hub keeps', async () => {
    const fetchMock = answer(200, { value: { kind: 'SAFE', taskId, title: 'Round the tax', workflowPhase: 'IN_PROGRESS' } });
    vi.stubGlobal('fetch', fetchMock);
    await expect(client().call('linux-runner', 'getTaskDetail', { input: { taskId } })).resolves.toMatchObject({ value: { kind: 'SAFE' } });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://hub.example.invalid/v1/hosts/linux-runner/ops/getTaskDetail');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ input: { taskId } }) });

    const commandId = randomId();
    vi.stubGlobal('fetch', answer(202, { held: commandId }));
    await expect(client().call('linux-runner', 'cancelRun', { input: { taskId, runId: randomId() }, commandId })).resolves.toEqual({ held: commandId });
  });

  it('refuses with the operation\'s code, the hub\'s own words, or, with status 0, as never having reached the hub', async () => {
    vi.stubGlobal('fetch', answer(503, { error: { code: 'HOST_OFFLINE', message: 'linux-runner is unreachable, so this was not sent.', retryable: true } }));
    const offline = await client().call('linux-runner', 'cancelRun', { input: { taskId, runId: randomId() }, commandId: randomId() }).catch((caught: unknown) => caught);
    expect(offline).toBeInstanceOf(HostRequestError);
    expect(offline).toMatchObject({ code: 'HOST_OFFLINE', status: 503, retryable: true, message: 'linux-runner is unreachable, so this was not sent.' });

    // A desktop on another protocol is told to update, in the hub's words.
    vi.stubGlobal('fetch', answer(426, { error: 'Update Task Monki to use this hub.' }));
    await expect(client().call('linux-runner', 'getTaskDetail', { input: { taskId } }))
      .rejects.toMatchObject({ status: 426, message: 'Update Task Monki to use this hub.' });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(client().call('linux-runner', 'getTaskDetail', { input: { taskId } })).rejects.toMatchObject({ status: 0 });
  });
});

describe('the runners of the person\'s teams', () => {
  // A member who may not create a task still keeps their own key on the runner.
  it('lists every runner of the person\'s teams with whether they may create a task there and its connection facts', async () => {
    const listed = (hostId: string, mayCreate: boolean) => ({
      hostId, organizationId: 'org_acme', name: hostId, state: 'ONLINE', lastSeenAt: null, mayCreate,
      repositories: mayCreate ? [{ repositoryId: randomId(), name: 'coupons', delivery: 'READY' }] : [],
      connections: { personalKeys: 'NO_AGENT_USER', hostPublicKey: 'MCowBQYDK2VwAyEA', agents: [] }
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ runners: [listed('drives-here', true), listed('watches-here', false)] }), { status: 200 })));
    const hub = createHubClient({ base: 'https://hub.example.invalid' });
    expect((await hub.runners()).map((runner) => [runner.hostId, runner.mayCreate, runner.connections?.personalKeys]))
      .toEqual([['drives-here', true, 'NO_AGENT_USER'], ['watches-here', false, 'NO_AGENT_USER']]);
  });
});

function randomId() {
  return crypto.randomUUID();
}
