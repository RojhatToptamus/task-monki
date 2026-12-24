
/** `bytes`' SHA-256, lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The media type of a call's body that carries bytes. */
export const CALL_BODY_TYPE = 'application/octet-stream';

/**
 * The body a client posts the hub for a call that carries bytes: the envelope's length as four
 * bytes, big-endian, the envelope as UTF-8 JSON (`{input, commandId}`), then the bytes in order.
 */
export function encodeCallBody(envelope: unknown, files: readonly Uint8Array[]): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify(envelope));
  const size = files.reduce((sum, file) => sum + file.byteLength, 0);
  const body = new Uint8Array(4 + head.byteLength + size);
  new DataView(body.buffer).setUint32(0, head.byteLength, false);
  body.set(head, 4);
  let offset = 4 + head.byteLength;
  for (const file of files) {
    body.set(file, offset);
    offset += file.byteLength;
  }
  return body;
}
