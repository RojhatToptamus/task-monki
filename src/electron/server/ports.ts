import { once } from 'node:events';
import type { ClientHttp2Session } from 'node:http2';
import net from 'node:net';
import { signInPort } from '../../shared/connections';

const LOOPBACK = /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/u;
/** Below it are the ports of this computer's own services. */
const FIRST_PORT = 1024;

/** The port of the server that a link of its page leads to: a preview's address, or the one that a sign-in returns to. */
export function serverPort(link: string): number | undefined {
  if (!URL.canParse(link)) return undefined;
  const url = new URL(link);
  if (url.protocol !== 'http:' || !LOOPBACK.test(url.hostname) || url.username || url.password) return signInPort(link);
  return Number(url.port) >= FIRST_PORT ? Number(url.port) : undefined;
}

/**
 * Listens on this computer under the number of a port of the server, for its own programs alone. A
 * connection is a stream of its own to that port. It ends with the line, or when the server refuses one.
 */
export async function forwardPort(session: ClientHttp2Session, port: number, onEnd: () => void): Promise<void> {
  const reach = () => session.request({ ':method': 'POST', ':path': `/port/${port}` }).on('error', () => undefined);
  const over = () => session.closed || session.destroyed;
  const first = reach();
  const status = await new Promise((resolve) => first.once('response', (headers) => resolve(headers[':status'])).once('close', () => resolve(undefined)));
  first.close();
  if (status !== 200) throw new Error('Nothing on the server answers at this address any more.');

  const listener = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => undefined);
    if (over()) return void socket.destroy();
    const stream = reach();
    stream.on('response', (headers) => { if (headers[':status'] !== 200) end(); });
    // What came before the end still has to reach the browser.
    stream.on('close', () => socket.destroySoon());
    socket.on('close', () => stream.close());
    socket.pipe(stream).pipe(socket);
  });
  const end = () => {
    listener.close();
    onEnd();
  };
  try {
    await once(listener.listen(port, '127.0.0.1'), 'listening');
  } catch {
    throw new Error(`Port ${port} is in use on this computer. End the program that uses it, then try again.`);
  }
  // `once` took its listener with it: a later error, such as no free file for one more connection, is this one's.
  listener.on('error', end);
  if (over()) end();
  else session.once('close', end);
}
