import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

const READ_TIMEOUT_MS = 10_000;

/**
 * When the process with this number started, as the text that the system gives: the same for as long
 * as the process lives, and another for a later process with its number, after a restart of the
 * machine too. Undefined where the system does not say, and on Windows, where each answer costs the
 * start of a PowerShell. Locks on disk keep it, so its form never changes.
 */
export async function readProcessStart(pid: number): Promise<string | undefined> {
  try {
    if (process.platform === 'linux') return await fromProc(pid);
    if (process.platform === 'darwin') {
      // In the person's language and time zone, the same start would read differently.
      const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
        env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: READ_TIMEOUT_MS
      });
      return stdout.trim() || undefined;
    }
  } catch {
    // Unknown, as below.
  }
  return undefined;
}

async function fromProc(pid: number): Promise<string | undefined> {
  const [boot, stat] = await Promise.all([
    fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    fs.readFile(`/proc/${pid}/stat`, 'utf8')
  ]);
  // Field 22 counts from the machine's start. The name, field 2, can hold spaces and brackets.
  const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  return boot.trim() && ticks ? `${boot.trim()} ${ticks}` : undefined;
}
