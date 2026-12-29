/** After a failure the same step waits so many minutes, and longer after each one that follows. */
const WAITS_MIN = [1, 5, 15, 45, 60];
/** After so many failures in a row nobody waits for the step any more. */
const GIVES_UP_AFTER = 3;

/**
 * Work that goes on beside a look at the tasks, one piece for each key at a time. A look never waits for Git or a Git
 * host, and what does not work is not asked again at once.
 */
export class Beside {
  private readonly pieces = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, { count: number; until: number }>();
  /** How many pieces came to an end so far. */
  done = 0;

  constructor(private readonly options: { now(): Date; ended(): void; log(line: string): void }) {}

  has(key: string): boolean {
    return this.pieces.has(key);
  }

  gaveUp(key: string): boolean {
    return (this.failures.get(key)?.count ?? 0) >= GIVES_UP_AFTER;
  }

  start(key: string, work: () => Promise<unknown>): void {
    const { now, ended, log } = this.options;
    if (this.pieces.has(key) || now().getTime() < (this.failures.get(key)?.until ?? 0)) return;
    this.pieces.set(key, work().then(() => void this.failures.delete(key), (error: unknown) => {
      const count = (this.failures.get(key)?.count ?? 0) + 1;
      this.failures.set(key, { count, until: now().getTime() + WAITS_MIN[Math.min(count, WAITS_MIN.length) - 1]! * 60_000 });
      log(`${key}: ${error instanceof Error ? error.message : String(error)}`);
    }).then(() => {
      this.pieces.delete(key);
      this.done += 1;
      ended();
    }));
  }

  /** Resolves once nothing works, whatever began meanwhile. */
  async settled(): Promise<void> {
    while (this.pieces.size > 0) await Promise.all(this.pieces.values());
  }
}
