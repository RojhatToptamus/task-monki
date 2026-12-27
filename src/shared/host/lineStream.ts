import http2, { type Http2Stream } from 'node:http2';
import { ATTACHMENT_MAX_INPUT_BYTES } from './operations/spec';

/** The largest frame, an attachment batch, with its bytes as base64. */
const MAX_LINE_BYTES = Math.ceil(ATTACHMENT_MAX_INPUT_BYTES * 4 / 3) + 64 * 1024;
/** What may wait for a side that does not read. Past it the stream ends, and the client reads again once it connects. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;

/**
 * How much may travel unread: on one stream, and on a connection. Node's own 64 KiB for both cost a
 * round trip each: at 100 ms, 1 MB took 2.6 seconds, and takes 0.1 with these.
 */
export const STREAM_WINDOW_BYTES = 1024 * 1024;
export const LINE_WINDOW_BYTES = 4 * STREAM_WINDOW_BYTES;

/**
 * A stream between a host and a client on another computer: one frame a line. Gives each line to
 * `receive`, and returns what sends one. A side that breaks a limit loses its stream.
 */
export function lineStream(stream: Http2Stream, receive: (line: string) => void): (line: string) => void {
  let parts: Buffer[] = [];
  let bytes = 0;
  stream.on('data', (chunk: Buffer) => {
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0 && !stream.closed; end = chunk.indexOf(10, from)) {
      const line = Buffer.concat([...parts, chunk.subarray(from, end)]).toString('utf8');
      [parts, bytes, from] = [[], 0, end + 1];
      receive(line);
    }
    parts.push(chunk.subarray(from));
    bytes += chunk.length - from;
    if (bytes > MAX_LINE_BYTES) stream.close(http2.constants.NGHTTP2_FRAME_SIZE_ERROR);
  });
  return (line) => {
    if (stream.destroyed || stream.closed || stream.writableEnded) return;
    if (stream.writableLength > MAX_UNREAD_BYTES) stream.close(http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
    else stream.write(`${line}\n`);
  };
}
