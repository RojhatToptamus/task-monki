import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export function resolveDesignBrowserSocketRoot(ownerRoot: string): string {
  const temporaryRoot = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
  const user = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const owner = createHash('sha256').update(path.resolve(ownerRoot)).digest('hex').slice(0, 4);
  return path.join(temporaryRoot, `tmd${user}-${owner}`);
}
