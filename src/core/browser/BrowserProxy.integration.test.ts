import http from 'node:http';
import net from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { openBrowserProxy } from './BrowserProxy';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n';

/**
 * An application that answers `/page`, and dies partway through anything else: after part of a
 * response, or after accepting a WebSocket upgrade, it resets the connection.
 */
async function dyingApplication(): Promise<string> {
  const app = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (chunk) => {
      const text = chunk.toString('latin1');
      if (text.startsWith('GET /page ')) {
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
        return;
      }
      socket.write(/^upgrade: websocket/imu.test(text)
        ? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\npartial'
        : 'HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npartial');
      setTimeout(() => socket.resetAndDestroy(), 20);
    });
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => app.close(() => resolve())));
  return `http://127.0.0.1:${(app.address() as net.AddressInfo).port}`;
}

/** Sends `text` to the proxy as a browser would and reports how the connection ended, after `resetAfterMs` if given. */
function exchange(proxyUrl: string, text: string, resetAfterMs?: number): Promise<{ received: string; ended: 'closed' | 'reset' }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve) => {
    let received = '';
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => {
      socket.write(text);
      if (resetAfterMs !== undefined) setTimeout(() => { socket.resetAndDestroy(); resolve({ received, ended: 'reset' }); }, resetAfterMs);
    });
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve({ received, ended: 'closed' }));
  });
}

// Node hands the proxy the connection of a CONNECT or a WebSocket upgrade without an error listener.
// A browser that gives up on a candidate whose application is dying resets it, and an unheard
// ECONNRESET would end the process.
it('ends only the connection a browser or a dying application resets, and goes on serving the next request', async () => {
  const origin = await dyingApplication();
  const host = new URL(origin).host;
  // Each check of the lease takes a while, as a read of Previewhost does.
  const lease = await openBrowserProxy({
    origin, entryPath: '/', routes: { [origin]: origin },
    isCurrent: () => new Promise((resolve) => setTimeout(() => resolve(true), 100))
  });
  cleanups.push(() => lease.close());

  // The application dies partway through a response, and partway through a WebSocket: the browser's
  // connection ends with it.
  expect((await exchange(lease.proxyUrl, `GET ${origin}/dying HTTP/1.1\r\nHost: ${host}\r\n\r\n`)).ended).toBe('closed');
  const upgraded = await exchange(lease.proxyUrl, `GET ${origin}/socket HTTP/1.1\r\nHost: ${host}\r\n${UPGRADE}\r\n`);
  expect(upgraded).toMatchObject({ ended: 'closed', received: expect.stringContaining('101 Switching Protocols') });
  // The browser resets a refused CONNECT, and a WebSocket upgrade while the proxy checks its lease.
  await exchange(lease.proxyUrl, `CONNECT fonts.example:443 HTTP/1.1\r\nHost: fonts.example:443\r\n\r\n`, 20);
  await exchange(lease.proxyUrl, `GET ${origin}/socket HTTP/1.1\r\nHost: ${host}\r\n${UPGRADE}\r\n`, 20);
  await new Promise((resolve) => setTimeout(resolve, 200));

  // The proxy, and the process holding it, still serve the next request.
  const page = await new Promise<string>((resolve, reject) => {
    const proxy = new URL(lease.proxyUrl);
    http.get({ host: proxy.hostname, port: proxy.port, path: `${origin}/page`, headers: { host } }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += String(chunk); });
      response.on('end', () => resolve(body));
    }).on('error', reject);
  });
  expect(page).toBe('ok');
});

// A look waits until a page is there, and must not take a page for whole that lacks a script or is an error.
it('says how the page and its own files were answered, and when they are all there', async () => {
  const app = http.createServer((request, response) => {
    if (request.url === '/events') return void response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
    setTimeout(() => response.writeHead(request.url === '/gone.js' ? 404 : 200).end('ok'), request.url === '/slow.css' ? 300 : 0);
  });
  await new Promise<void>((resolve) => { app.listen(0, '127.0.0.1', resolve); });
  cleanups.push(() => new Promise<void>((resolve) => { app.close(() => resolve()); app.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${(app.address() as net.AddressInfo).port}`;
  const lease = await openBrowserProxy({ origin, entryPath: '/', routes: { [origin]: origin }, isCurrent: async () => true });
  cleanups.push(() => lease.close());
  const get = (path: string, destination: string) => http.get({
    host: '127.0.0.1', port: new URL(lease.proxyUrl).port, path: `${origin}${path}`, headers: { host: new URL(origin).host, 'sec-fetch-dest': destination }
  }, (response) => response.resume()).on('error', () => undefined);

  // A stream of events stays open, and holds nothing back.
  for (const [path, destination] of [['/page', 'document'], ['/slow.css', 'style'], ['/gone.js', 'script'], ['/gone.png', 'image'], ['/events', 'empty']] as const) get(path, destination);
  const took = await lease.traffic.rest(new AbortController().signal);
  expect(took).toBeGreaterThanOrEqual(290);
  expect(took).toBeLessThan(5_000);
  expect([lease.traffic.document, lease.traffic.broken]).toEqual([{ url: `${origin}/page`, status: 200 }, ['/gone.js']]);
  lease.traffic.begin();
  expect([lease.traffic.document, lease.traffic.broken]).toEqual([undefined, []]);
});
