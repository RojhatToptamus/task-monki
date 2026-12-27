import http2, { type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import net from 'node:net';
import { decodeBinary, encodeBinary } from '../../shared/host/codec';
import { ATTACHMENT_MAX_INPUT_BYTES } from '../../shared/host/operations/spec';
import type { Host } from '../composeHost';
import { serveMessagePort, type HostPort } from '../transports/messagePort';
import { readLine } from './line';

const QUESTION_TIME_MS = 10_000;
/** The largest call, an attachment batch, with its bytes as base64. */
const MAX_FRAME_BYTES = Math.ceil(ATTACHMENT_MAX_INPUT_BYTES * 4 / 3) + 64 * 1024;
/** What may wait for a client that does not read. Past it the client is cut off, and reads again once it connects. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;
const MAX_STREAMS = 128;

export interface DoorOptions {
  version: string;
  host: Pick<Host, 'dispatcher' | 'events' | 'init'> & { service: Pick<Host['service'], 'hasWork' | 'previewPorts'> };
  /** Ends the host, and this process with it. */
  stop(): void;
}

/**
 * The host's socket. A connection says one line and gets one line of JSON. Every later version must
 * understand these four, so they never change (`docs/architecture/OWN_SERVER.md`):
 * `version`, `work`, `stop`, and `connect <version>`, after which the connection is HTTP/2.
 */
export function createDoor({ version, host, stop }: DoorOptions): net.Server {
  const http = http2.createServer({ settings: { enablePush: false, maxConcurrentStreams: MAX_STREAMS } });
  http.on('stream', (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    // A stream that breaks ends alone.
    stream.on('error', () => undefined);
    void serveStream(stream, String(headers[':path']), host).catch(() => stream.close());
  });
  // So does a connection that says no HTTP/2.
  http.on('sessionError', () => undefined);

  return net.createServer((socket) => {
    socket.on('error', () => undefined);
    void answer(socket).catch(() => socket.destroy());
  });

  async function answer(socket: net.Socket): Promise<void> {
    const line = await readLine(socket, QUESTION_TIME_MS);
    // Who asks waits for the answer.
    if (socket.readableLength > 0) return void socket.destroy();
    const say = (value: object) => socket.write(`${JSON.stringify(value)}\n`);
    if (line === 'version') {
      say({ version });
      socket.end();
    } else if (line === 'work') {
      say({ work: await host.service.hasWork() });
      socket.end();
    } else if (line === 'stop') {
      // It closes with this process, which tells the caller that the host ended.
      say({ stopping: true });
      stop();
    } else if (line?.startsWith('connect ')) {
      // Once it serves every call: a start that fails ends the connection, and the exit code says why.
      await host.init();
      say({ version });
      if (line === `connect ${version}`) http.emit('connection', socket);
      else socket.end();
    } else socket.destroy();
  }
}

/** `/host` carries the frames of a window and this host; `/port/<n>` a connection to a running preview. */
async function serveStream(stream: ServerHttp2Stream, path: string, host: DoorOptions['host']): Promise<void> {
  if (path === '/host') {
    stream.respond({ ':status': 200 });
    serveMessagePort(framePort(stream), host, 'remote');
    return;
  }
  const port = Number(/^\/port\/(\d{1,5})$/u.exec(path)?.[1]);
  if (!port || !(await host.service.previewPorts()).includes(port)) {
    stream.respond({ ':status': 404 }, { endStream: true });
    return;
  }
  const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  socket.on('connect', () => stream.respond({ ':status': 200 }));
  socket.on('error', () => stream.close(http2.constants.NGHTTP2_CONNECT_ERROR));
  stream.on('close', () => socket.destroy());
  stream.pipe(socket).pipe(stream);
}

/** One frame a line, as JSON. */
function framePort(stream: ServerHttp2Stream): HostPort {
  let receive: (event: { data: unknown }) => void = () => undefined;
  let parts: Buffer[] = [];
  let bytes = 0;
  const read = (chunk: Buffer) => {
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      const line = Buffer.concat([...parts, chunk.subarray(from, end)]).toString('utf8');
      [parts, bytes, from] = [[], 0, end + 1];
      try {
        receive({ data: decodeBinary(JSON.parse(line)) });
      } catch {
        stream.close(http2.constants.NGHTTP2_PROTOCOL_ERROR);
        return;
      }
    }
    parts.push(chunk.subarray(from));
    bytes += chunk.length - from;
    if (bytes > MAX_FRAME_BYTES) stream.close(http2.constants.NGHTTP2_FRAME_SIZE_ERROR);
  };
  return {
    on(event: 'message' | 'close', listener: never) {
      if (event === 'message') receive = listener;
      else stream.on('close', listener);
    },
    postMessage(message) {
      if (stream.destroyed || stream.writableEnded) return;
      if (stream.writableLength > MAX_UNREAD_BYTES) stream.close(http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
      else stream.write(`${JSON.stringify(encodeBinary(message))}\n`);
    },
    start: () => void stream.on('data', read),
    close: () => void stream.end()
  };
}
