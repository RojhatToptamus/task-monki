import { RemoteWorkError } from './RemoteWorkError';

/** At most this much of a Git host API's answer is read. */
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/**
 * A Git host API's answer as text, read as it streams and refused past 20 MiB, so no answer holds
 * more than that in memory. `host` names the host in the refusal.
 */
export async function boundedText(response: Response, host: string): Promise<string> {
  if (!response.body) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await response.body.cancel().catch(() => undefined);
      throw new RemoteWorkError('FAILED', `${host}'s answer is too large.`);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
