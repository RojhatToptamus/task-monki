import { createHash } from 'node:crypto';

/**
 * The id of what is made from something else, such as the task that one call of a tool starts. It is the same each time,
 * so whoever does the step again, also after a restart, finds what the first time left and makes nothing twice.
 */
export function madeFrom(...parts: readonly string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
