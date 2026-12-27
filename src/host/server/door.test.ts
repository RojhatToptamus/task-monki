import { once } from 'node:events';
import http2, { type ClientHttp2Session, type ClientHttp2Stream } from 'node:http2';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { Duplex } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { AppEventBus } from '../../core/runner/AppEventBus';
import type { AppUpdateEvent } from '../../shared/contracts';
import { testDirectory } from '../../testSupport/testDirectory';
import { createDoor, type DoorOptions } from './door';
import { ServerGitHub } from './gitHubSteps';
import { hostSocketPath, readLine } from './line';

/** The host's part of a socket: a dispatcher that answers with what it was asked. */
function fakeHost(overrides: Partial<{ hasWork: () => Promise<boolean>; browserPorts: () => Promise<number[]>; init: () => Promise<void> }> = {}) {
  const events = new AppEventBus();
  const calls: unknown[][] = [];
  const host = {
    events,
    init: overrides.init ?? (async () => undefined),
    dispatcher: { call: async (...call: unknown[]) => { calls.push(call); return { asked: call[0], input: call[1] }; } },
    service: { hasWork: overrides.hasWork ?? (async () => false), browserPorts: overrides.browserPorts ?? (async () => []) }
  } as unknown as DoorOptions['host'];
  return { host, events, calls };
}

async function open(host: DoorOptions['host'], stop = () => undefined as void): Promise<string> {
  const socketPath = hostSocketPath(await testDirectory('tm-door-'));
  const door = createDoor({ version: '0.8.0', github: new ServerGitHub(), host, stop });
  const sockets = new Set<net.Socket>();
  door.on('connection', (socket) => sockets.add(socket));
  await once(door.listen(socketPath), 'listening');
  onTestFinished(() => {
    door.close();
    for (const socket of sockets) socket.destroy();
  });
  return socketPath;
}

/** All that the host answers to `text` until it closes the connection. */
async function said(socketPath: string, text: string): Promise<string> {
  const socket = net.connect(socketPath);
  socket.on('error', () => undefined);
  let answer = '';
  socket.on('data', (chunk) => { answer += chunk.toString(); });
  socket.write(text);
  await closed(socket);
  return answer;
}

async function connect(socketPath: string): Promise<{ session: ClientHttp2Session; socket: net.Socket }> {
  const socket = net.connect(socketPath);
  socket.write('connect 0.8.0\n');
  expect(await readLine(socket, 1_000)).toBe('{"version":"0.8.0"}');
  // The host's first HTTP/2 bytes can stand right behind its line.
  const session = http2.connect('http://host', { createConnection: () => Duplex.from({ readable: socket, writable: socket } as unknown as Iterable<never>) });
  session.on('error', () => undefined);
  onTestFinished(() => session.destroy());
  return { session, socket };
}

function request(session: ClientHttp2Session, target: string): ClientHttp2Stream {
  const stream = session.request({ ':method': 'POST', ':path': target });
  stream.on('error', () => undefined);
  return stream;
}

/** Settles when the stream or socket ended, however it did. */
function closed(stream: { closed?: boolean; on(event: 'close', listener: () => void): unknown }): Promise<void> {
  return new Promise((resolve) => (stream.closed ? resolve() : void stream.on('close', resolve)));
}

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('the socket of a host on a server', () => {
  // A later version asks an older host with these bytes. If this test fails, the change is wrong, not the test.
  it('answers the four fixed lines, byte for byte', async () => {
    const stop = vi.fn();
    let recovered!: () => void;
    const init = new Promise<void>((resolve) => { recovered = resolve; });
    const socketPath = await open(fakeHost({ hasWork: async () => true, init: () => init }).host, stop);
    expect(path.basename(socketPath)).toBe('host.sock');

    // Also while it recovers.
    expect(await said(socketPath, 'version\n')).toBe('{"version":"0.8.0"}\n');
    expect(await said(socketPath, 'work\n')).toBe('{"work":true}\n');
    recovered();
    expect(await said(socketPath, 'connect 0.9.0\n')).toBe('{"version":"0.8.0"}\n');

    const stopping = net.connect(socketPath);
    stopping.write('stop\n');
    expect((await once(stopping, 'data')).toString()).toBe('{"stopping":true}\n');
    expect(stop).toHaveBeenCalledTimes(1);
    // The connection closes with the host's process.
    expect(stopping.readableEnded).toBe(false);
    stopping.destroy();
  });

  it('closes a connection that says anything else, and goes on for the others', async () => {
    const { host } = fakeHost();
    const socketPath = await open(host);
    expect(await said(socketPath, 'versions\n')).toBe('');
    expect(await said(socketPath, 'x'.repeat(10_000))).toBe('');
    expect(await said(socketPath, 'version\nwork\n')).toBe('');
    // One that agrees to connect and then speaks no HTTP/2.
    const other = net.connect(socketPath).on('error', () => undefined).resume();
    other.write('connect 0.8.0\n');
    await once(other, 'data');
    other.write('GET / HTTP/1.1\r\n\r\n');
    await closed(other);
    expect(await said(socketPath, 'version\n')).toBe('{"version":"0.8.0"}\n');
  }, 15_000);

  it('carries the frames of a window, with bytes, as calls from another computer', async () => {
    const { host, events, calls } = fakeHost();
    const { session } = await connect(await open(host));
    const stream = request(session, '/host');
    const lines = readline.createInterface({ input: stream })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value as string) as unknown;
    expect(await next()).toEqual({ t: 'welcome' });

    // A frame that comes in pieces, and two in one piece.
    stream.write('{"t":"call","id":1,"op":"read');
    stream.write('Grüße","input":{"file":{"$bytes":"AAEC"}}}\n{"t":"call","id":2,"op":"second"}\n');
    expect([await next(), await next()]).toEqual([
      { t: 'result', id: 1, ok: true, value: { asked: 'readGrüße', input: { file: { $bytes: 'AAEC' } } } },
      { t: 'result', id: 2, ok: true, value: { asked: 'second' } }
    ]);
    expect(calls[0]).toEqual(['readGrüße', { file: new Uint8Array([0, 1, 2]).buffer }, 'remote']);

    events.emit({ type: 'task.updated', scope: { kind: 'TASK', taskId: 't' }, payload: { secret: true }, at: 'now' } as AppUpdateEvent);
    expect(await next()).toMatchObject({ t: 'event', event: { type: 'task.updated', payload: null } });
  });

  it('ends a stream that breaks the form, and the other streams go on', async () => {
    const { host } = fakeHost();
    const { session } = await connect(await open(host));
    const good = request(session, '/host');
    await once(good, 'data');

    const broken = request(session, '/host');
    broken.write('no frame\n');
    await closed(broken);
    const half = request(session, '/host');
    half.write('{"t":"call","id":1');
    half.close();
    const unknown = request(session, '/debug');
    const [headers] = await once(unknown, 'response');
    expect(headers[':status']).toBe(404);
    const endless = request(session, '/host').resume();
    const part = Buffer.alloc(4 * 1024 * 1024, 'x');
    let sent = 0;
    while (!endless.closed && sent < 100 * 1024 * 1024) {
      sent += part.length;
      if (!endless.write(part)) await Promise.race([new Promise((resolve) => endless.once('drain', resolve)), closed(endless)]);
    }
    expect(sent).toBeLessThan(60 * 1024 * 1024);

    good.write('{"t":"call","id":7,"op":"still"}\n');
    expect(JSON.parse((await once(good, 'data')).toString())).toMatchObject({ id: 7, ok: true });
  });

  it('cuts off a client that does not read, and holds no more than its limit for it', async () => {
    const { host, events } = fakeHost();
    const socketPath = await open(host);
    const [frozen, reading] = [await connect(socketPath), await connect(socketPath)];
    const stopped = request(frozen.session, '/host');
    await once(stopped, 'data');
    frozen.socket.pause();
    stopped.pause();
    const other = request(reading.session, '/host');
    // Its welcome: from here on it hears each event.
    await once(other, 'data');
    let read = 0;
    let caughtUp = () => undefined as void;
    other.on('data', (chunk: Buffer) => {
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, at + 1)) read += 1;
      caughtUp();
    });

    const event = { type: 'design.updated', scope: { kind: 'DESIGN', designId: 'd' }, payload: { text: 'x'.repeat(64 * 1024) }, at: 'now' } as unknown as AppUpdateEvent;
    const before = process.memoryUsage().rss;
    for (let sent = 0; sent < 2_000; sent += 20) {
      const all = new Promise<void>((resolve) => { caughtUp = () => { if (read === sent + 20) resolve(); }; });
      for (let count = 0; count < 20; count += 1) events.emit(event);
      await all;
    }
    // 128 MB of events went out.
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
    stopped.resume();
    await closed(stopped);
    expect(stopped.rstCode).toBe(http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
  }, 15_000);

  it('connects to the port of a running preview, and to no other', async () => {
    const server = net.createServer({ allowHalfOpen: true }, (socket) => socket.pipe(socket));
    await once(server.listen(0, '127.0.0.1'), 'listening');
    onTestFinished(() => void server.close());
    const { port } = server.address() as net.AddressInfo;
    const ports: number[] = [];
    const { session } = await connect(await open(fakeHost({ browserPorts: async () => ports }).host));
    const status = async (target: string) => (await once(request(session, target), 'response'))[0][':status'];
    expect(await status(`/port/${port}`)).toBe(404);

    ports.push(port);
    expect(await status(`/port/0${port}`)).toBe(404);
    const stream = request(session, `/port/${port}`);
    stream.end('there and back');
    let back = '';
    for await (const chunk of stream) back += chunk;
    expect(back).toBe('there and back');
  });
});

it('says that a socket path is too long', () => {
  expect(() => hostSocketPath(`/${'x'.repeat(120)}`)).toThrow(/has 131 bytes, and a socket's path can have 10[37]\./u);
});
