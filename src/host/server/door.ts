import http2, { type IncomingHttpHeaders, type ServerHttp2Stream } from 'node:http2';
import net from 'node:net';
import { decodeBinary, encodeBinary } from '../../shared/host/codec';
import { LINE_WINDOW_BYTES, lineStream, STREAM_WINDOW_BYTES } from '../../shared/host/lineStream';
import type { Host } from '../composeHost';
import { serveMessagePort, type HostPort } from '../transports/messagePort';
import type { ServerGitHub } from './gitHubSteps';
import { readLine } from './line';

const QUESTION_TIME_MS = 10_000;
const MAX_STREAMS = 128;

export interface DoorOptions {
  version: string;
  host: Pick<Host, 'dispatcher' | 'events' | 'init'> & { service: Pick<Host['service'], 'hasWork' | 'browserPorts'> };
  /** Takes the stream of a step on GitHub, for the call that the page makes next. */
  github: Pick<ServerGitHub, 'offer' | 'from'>;
  /** Ends the host, and this process with it. */
  stop(): void;
}

/**
 * The host's socket. A connection says one line and gets one line of JSON. Every later version must
 * understand these four, so they never change (`docs/architecture/OWN_SERVER.md`):
 * `version`, `work`, `stop`, and `connect <version>`, after which the connection is HTTP/2.
 */
export function createDoor({ version, host, github, stop }: DoorOptions): net.Server {
  const http = http2.createServer({ settings: { enablePush: false, maxConcurrentStreams: MAX_STREAMS, initialWindowSize: STREAM_WINDOW_BYTES } });
  http.on('session', (session) => session.setLocalWindowSize(LINE_WINDOW_BYTES));
  http.on('stream', (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    // A stream that breaks ends alone.
    stream.on('error', () => undefined);
    void serveStream(stream, String(headers[':path']), host, github).catch(() => stream.close());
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

/**
 * `/host` carries the frames of a window and this host; `/port/<n>` a connection to a running preview or a sign-in;
 * `/step/<operation>/<task>` what this host asks the app for in that step.
 */
async function serveStream(stream: ServerHttp2Stream, path: string, host: DoorOptions['host'], github: DoorOptions['github']): Promise<void> {
  if (path === '/host') {
    stream.respond({ ':status': 200 });
    serveMessagePort(framePort(stream, (work) => github.from(stream.session, work)), host, 'remote');
    return;
  }
  if (path.startsWith('/step/')) {
    stream.respond({ ':status': 200 });
    github.offer(path, stream);
    return;
  }
  const port = Number(/^\/port\/(\d{1,5})$/u.exec(path)?.[1]);
  if (!port || !(await host.service.browserPorts()).includes(port)) {
    stream.respond({ ':status': 404 }, { endStream: true });
    return;
  }
  const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  socket.on('connect', () => stream.respond({ ':status': 200 }));
  socket.on('error', () => stream.close(http2.constants.NGHTTP2_CONNECT_ERROR));
  stream.on('close', () => socket.destroy());
  stream.pipe(socket).pipe(stream);
}

/** A window's stream as the port that `serveMessagePort` serves: each frame a line of JSON, which is heard in `within`. */
function framePort(stream: ServerHttp2Stream, within: (work: () => void) => void): HostPort {
  let receive: (event: { data: unknown }) => void = () => undefined;
  const send = lineStream(stream, (line) => {
    try {
      const data = decodeBinary(JSON.parse(line));
      within(() => receive({ data }));
    } catch {
      stream.close(http2.constants.NGHTTP2_PROTOCOL_ERROR);
    }
  });
  return {
    on(event: 'message' | 'close', listener: never) {
      if (event === 'message') receive = listener;
      else stream.on('close', listener);
    },
    postMessage: (message) => send(JSON.stringify(encodeBinary(message))),
    start: () => undefined,
    close: () => void stream.end()
  };
}
