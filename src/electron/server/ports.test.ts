import { once } from 'node:events';
import http from 'node:http';
import http2, { type ClientHttp2Session, type ServerHttp2Stream } from 'node:http2';
import net from 'node:net';
import { expect, it, onTestFinished, vi } from 'vitest';
import { forwardPort, serverPort } from './ports';

it('finds the port behind a preview\'s address and behind a sign-in, and behind no other link', () => {
  const signIn = (back: string, origin = 'https://auth.openai.com') => `${origin}/oauth/authorize?redirect_uri=${encodeURIComponent(back)}`;
  for (const [link, port] of [
    ['http://127.0.0.1:41000/', 41000], ['http://localhost:3000/cart?x=1', 3000], ['http://shop--api.localhost:62492/', 62492],
    [signIn('http://127.0.0.1:1455/auth/callback'), 1455], [signIn('http://localhost:1455/auth/callback'), 1455]
  ] as const) expect(serverPort(link), link).toBe(port);
  for (const link of [
    'http://127.0.0.1/', 'http://127.0.0.1:631/', 'http://127.0.0.1:1023/', 'http://10.0.0.4:3000/', 'http://localhost.example.com:3000/', 'http://notlocalhost:3000/',
    'http://me@127.0.0.1:3000/', 'https://127.0.0.1:3000/', 'file:///etc/hosts', 'nothing',
    signIn('http://127.0.0.1:5432/'), signIn('http://127.0.0.1:14550/'), signIn('http://127.0.0.1:1455/auth/callback', 'https://auth.openai.com.example.com')
  ]) expect(serverPort(link), link).toBeUndefined();
});

it('carries whole answers both ways and at once, until the server refuses', async () => {
  const { session, port, state } = await server();
  const onEnd = vi.fn();
  await forwardPort(session, port, onEnd);
  const body = Buffer.alloc(5_000_000, 'long ');
  const answers = await Promise.all(Array.from({ length: 6 }, async () => (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body, headers: { connection: 'close' } })).arrayBuffer()));
  for (const answer of answers) expect(body.equals(Buffer.from(answer))).toBe(true);

  state.serves = false;
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow('fetch failed');
  expect(onEnd).toHaveBeenCalled();
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
});

it('listens for nothing that the server refuses, and says that a port is taken', async () => {
  const { session, port, state } = await server();
  const taken = net.createServer();
  await once(taken.listen(port, '127.0.0.1'), 'listening');
  await expect(forwardPort(session, port, vi.fn())).rejects.toThrow(`Port ${port} is in use on this computer.`);
  await new Promise((resolve) => taken.close(resolve));

  state.serves = false;
  await expect(forwardPort(session, port, vi.fn())).rejects.toThrow('Nothing on the server answers');
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
});

it('takes no connection more once the server said that it ends the session', async () => {
  const { session, port, leave } = await server();
  await forwardPort(session, port, vi.fn());
  // It lets what runs end first, so the session closes, and is not gone yet.
  const running = session.request({ ':method': 'POST', ':path': `/port/${port}` }).on('error', () => undefined);
  await once(running, 'response');
  leave();
  await vi.waitFor(() => expect(session.closed).toBe(true));
  expect(session.destroyed).toBe(false);
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow('fetch failed');
});

it('ends with the line, and with it a connection that is open', async () => {
  const { session, port } = await server();
  const onEnd = vi.fn();
  await forwardPort(session, port, onEnd);
  const open = net.connect(port, '127.0.0.1').on('error', () => undefined);
  open.write('GET / HTTP/1.1\r\n');
  await once(open, 'connect');
  session.destroy();
  await new Promise((resolve) => open.resume().once('close', resolve));
  // The connections go first, the listener with the session's own end.
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledOnce());
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
});

/** A server that has one preview, which answers with what it gets. Its port has another number there, as both are this computer. */
async function server() {
  const preview = http.createServer((request, response) => void request.pipe(response));
  await once(preview.listen(0, '127.0.0.1'), 'listening');
  const state = { serves: true };
  const door = http2.createServer();
  const sessions = new Set<http2.ServerHttp2Session>();
  door.on('session', (each) => void sessions.add(each));
  door.on('stream', (stream: ServerHttp2Stream, headers) => {
    stream.on('error', () => undefined);
    if (!state.serves || headers[':path'] !== `/port/${port}`) return stream.respond({ ':status': 404 }, { endStream: true });
    const socket = net.connect({ port: (preview.address() as net.AddressInfo).port, host: '127.0.0.1', allowHalfOpen: true }).on('error', () => undefined);
    stream.respond({ ':status': 200 });
    stream.on('close', () => socket.destroy());
    stream.pipe(socket).pipe(stream);
  });
  await once(door.listen(0, '127.0.0.1'), 'listening');
  const free = net.createServer();
  await once(free.listen(0, '127.0.0.1'), 'listening');
  const { port } = free.address() as net.AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  const session: ClientHttp2Session = http2.connect(`http://127.0.0.1:${(door.address() as net.AddressInfo).port}`).on('error', () => undefined);
  onTestFinished(() => {
    session.destroy();
    door.close();
    preview.close();
    preview.closeAllConnections();
  });
  return { session, port, state, leave: () => { for (const each of sessions) each.close(); } };
}
