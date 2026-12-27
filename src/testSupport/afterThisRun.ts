import { spawn } from 'node:child_process';

/**
 * Runs `command`, a line of the shell with `args` as `$0`, `$1` and so on, once this process is over, however it ends:
 * a run that is stopped comes to no `afterAll`. The shell waits for the end of a pipe that only this process holds.
 */
export function afterThisRun(command: string, ...args: string[]): void {
  const keeper = spawn('sh', ['-c', `cat > /dev/null; ${command}`, ...args], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  keeper.unref();
  (keeper.stdin as unknown as { unref(): void }).unref();
}
