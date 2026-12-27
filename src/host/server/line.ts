import path from 'node:path';
import type { Socket } from 'node:net';

/** The longest path of a socket file: 108 bytes on Linux and 104 on macOS, with the zero at its end. */
const MAX_SOCKET_PATH_BYTES = process.platform === 'linux' ? 107 : 103;
const MAX_LINE_BYTES = 256;

/** Where the host of this folder answers. Fixed: a later version asks an older host there. */
export function hostSocketPath(dataRoot: string): string {
  const socketPath = path.join(dataRoot, 'host.sock');
  const bytes = Buffer.byteLength(socketPath);
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`${socketPath} has ${bytes} bytes, and a socket's path can have ${MAX_SOCKET_PATH_BYTES}.`);
  }
  return socketPath;
}

/**
 * The first line of a connection; what came after it stays in the socket. Undefined, and the
 * connection closed, when it ends, says too much without a line, or says nothing in time.
 */
export function readLine(socket: Socket, withinMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let said = Buffer.alloc(0);
    const done = (line?: string) => {
      clearTimeout(timer);
      socket.pause().off('data', read).off('close', closed);
      if (line === undefined) socket.destroy();
      resolve(line);
    };
    const read = (chunk: Buffer) => {
      said = Buffer.concat([said, chunk]);
      const end = said.indexOf(10);
      if (end < 0) {
        if (said.length > MAX_LINE_BYTES) done();
        return;
      }
      done(said.toString('utf8', 0, end));
      if (end + 1 < said.length) socket.unshift(said.subarray(end + 1));
    };
    const closed = () => done();
    const timer = setTimeout(done, withinMs);
    socket.on('data', read).on('close', closed);
  });
}
