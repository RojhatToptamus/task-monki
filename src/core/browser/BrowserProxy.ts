import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';

export interface BrowserLease {
  origin: string;
  entryPath: string;
  allowedOrigins: string[];
  proxyUrl: string;
  traffic: PageTraffic;
  close(): Promise<void>;
}

const QUIET_MS = 500;
const LONGEST_WAIT_MS = 15_000;

/** What a page asked for through the proxy, from the last `begin` on. */
export class PageTraffic {
  /** The newest document in the page itself, with the status that it came with. */
  document?: { url: string; status: number };
  /** Scripts and styles of the page that did not come: it cannot look as it was made. */
  broken: string[] = [];
  private readonly open = new Set<object>();
  private first?: number;
  private last = 0;

  /** A page begins to open. */
  begin(): void {
    this.document = undefined;
    this.broken = [];
    this.first = undefined;
  }

  /** A request came in. The answer is called with its status, and again when it is over. */
  asked(url: URL, destination: unknown): { answered(status: number, endless: boolean): void; over(): void } {
    const request = {};
    this.open.add(request);
    this.last = performance.now();
    this.first ??= this.last;
    const over = () => {
      if (this.open.delete(request)) this.last = performance.now();
    };
    return {
      over,
      answered: (status, endless) => {
        if (destination === 'document') this.document = { url: url.href, status };
        else if (status >= 400 && (destination === 'script' || destination === 'style')) this.broken.push(url.pathname);
        // An open stream of events never ends, and the page is there without it.
        if (endless) over();
      }
    };
  }

  /**
   * Waits until nothing was on its way for half a second, for 15 seconds at most. Answers with the time from the first
   * request to the last answer, or with nothing where the page did not come to rest.
   */
  async rest(signal: AbortSignal): Promise<number | undefined> {
    const from = performance.now();
    for (;;) {
      signal.throwIfAborted();
      const now = performance.now();
      if (this.open.size === 0 && now - Math.max(this.last, from) >= QUIET_MS) return this.first === undefined ? undefined : this.last - this.first;
      if (now - from >= LONGEST_WAIT_MS) return undefined;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** Through it the browser reaches the declared HTTP origins of one attempt of a preview, and nothing else on this computer or its network. */
export async function openBrowserProxy(input: {
  origin: string;
  entryPath: string;
  routes: Record<string, string>;
  isCurrent(): Promise<boolean>;
}): Promise<BrowserLease> {
  const routes = new Map(
    Object.entries(input.routes).map(([origin, destination]) => {
      const source = localOrigin(origin);
      const target = localOrigin(destination);
      return [source.origin, target] as const;
    })
  );
  if (!routes.has(input.origin))
    throw new Error(
      'Browser access requires its selected application origin.'
    );
  const traffic = new PageTraffic();
  const sockets = new Set<net.Socket>();
  let closed = false;
  const track = (socket: net.Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  const destination = (request: http.IncomingMessage) => {
    try {
      const url = new URL(request.url ?? '', `http://${request.headers.host}`);
      if (url.protocol === 'ws:') url.protocol = 'http:';
      const target = routes.get(url.origin);
      return target && !url.username && !url.password
        ? { url, target }
        : undefined;
    } catch {
      return undefined;
    }
  };
  const server = http.createServer((request, response) => {
    const selected = destination(request);
    const asked = selected && traffic.asked(selected.url, request.headers['sec-fetch-dest']);
    response.once('close', () => asked?.over());
    void input.isCurrent().then(
      (current) => {
        if (closed || !current || !selected) {
          asked?.answered(403, false);
          response.writeHead(403).end();
          return;
        }
        const { target, url } = selected;
        const upstream = http.request(
          {
            hostname: '127.0.0.1',
            port: target.port,
            path: `${url.pathname}${url.search}`,
            method: request.method,
            headers: { ...safeHeaders(request.headers), host: target.host }
          },
          (result) => {
            asked?.answered(result.statusCode ?? 502, String(result.headers['content-type']).startsWith('text/event-stream'));
            response.writeHead(
              result.statusCode ?? 502,
              safeHeaders(result.headers)
            );
            result.pipe(response);
          }
        );
        upstream.on('socket', track);
        upstream.setTimeout(30_000, () =>
          upstream.destroy(new Error('The request timed out.'))
        );
        upstream.once('error', () => {
          if (!response.headersSent) {
            asked?.answered(502, false);
            response.writeHead(502).end();
          }
          else response.destroy();
        });
        request.once('aborted', () => upstream.destroy());
        response.once('close', () => {
          if (!response.writableEnded) upstream.destroy();
        });
        request.pipe(upstream);
      },
      () => {
        asked?.answered(503, false);
        response.writeHead(503).end();
      }
    );
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.maxConnections = 64;
  server.on('connection', track);
  server.on('connect', (_request, socket) =>
    takeOver(socket).end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  );
  server.on('upgrade', (request, socket, head) => {
    takeOver(socket);
    const selected = destination(request);
    void input.isCurrent().then(
      (current) => {
        if (closed || !current || !selected) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          return;
        }
        const upstream = net.connect(Number(selected.target.port), '127.0.0.1');
        track(upstream);
        upstream.setTimeout(30_000, () => upstream.destroy());
        upstream.once('connect', () => {
          upstream.setTimeout(0);
          const headers = {
            ...safeHeaders(request.headers),
            host: selected.target.host,
            connection: 'Upgrade',
            upgrade: 'websocket'
          };
          const lines = [
            `GET ${selected.url.pathname}${selected.url.search} HTTP/1.1`
          ];
          for (const [key, value] of Object.entries(headers)) {
            for (const item of Array.isArray(value) ? value : [value])
              if (item !== undefined) lines.push(`${key}: ${item}`);
          }
          upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
          if (head.length) upstream.write(head);
          socket.pipe(upstream).pipe(socket);
        });
        upstream.once('error', () =>
          socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
        );
        socket.once('error', () => upstream.destroy());
        socket.once('close', () => upstream.destroy());
      },
      () =>
        socket.end(
          'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'
        )
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('The proxy\'s address is unavailable.');
  return {
    origin: input.origin,
    entryPath: input.entryPath,
    allowedOrigins: [...routes.keys()],
    proxyUrl: `http://127.0.0.1:${address.port}`,
    traffic,
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  };
}

/**
 * A CONNECT's or an upgrade's connection, which the server hands over without the error handling of
 * an ordinary request: the browser resetting it (as it gives up on a page, while the lease is
 * checked or after a refusal) would otherwise raise an error nothing hears, which ends the process.
 * From here on a failure ends this connection alone; the handler's own listeners still hear it.
 */
function takeOver<T extends Duplex>(socket: T): T {
  socket.on('error', () => socket.destroy());
  return socket;
}

function localOrigin(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    (url.hostname !== '127.0.0.1' && !url.hostname.endsWith('.localhost')) ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Browser access requires exact loopback origins.');
  }
  return url;
}
function safeHeaders(
  headers: http.IncomingHttpHeaders
): http.OutgoingHttpHeaders {
  const omitted = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    ...String(headers.connection ?? '')
      .toLowerCase()
      .split(',')
      .map((value) => value.trim())
  ]);
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([key, value]) => value !== undefined && !omitted.has(key.toLowerCase())
    )
  );
}
