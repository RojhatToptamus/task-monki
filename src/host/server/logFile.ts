import fs from 'node:fs';

const MAX_BYTES = 1024 * 1024;

/** Sends what this process logs to a file. A full file becomes `<path>.1`, in place of the one before it. */
export function logToFile(path: string): void {
  let bytes = fs.statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  const write = (said: string | Uint8Array) => {
    const chunk = Buffer.from(said).subarray(0, MAX_BYTES);
    try {
      if (bytes + chunk.length > MAX_BYTES) {
        fs.renameSync(path, `${path}.1`);
        bytes = 0;
      }
      fs.appendFileSync(path, chunk, { mode: 0o600 });
      bytes += chunk.length;
    } catch {
      // A full disk loses the log, never the host.
    }
    return true;
  };
  process.stdout.write = write;
  process.stderr.write = write;
}
