import type { TurnChanges } from '../../shared/turnFacts';
import type { RunRecord } from '../../shared/contracts';
import type { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';

export interface TurnChangeCounterOptions {
  trees: Pick<ReviewSnapshotStore, 'capture' | 'pinTurn' | 'filesBetween'>;
  getRun(runId: string): Promise<RunRecord | undefined>;
  worktreePath(worktreeId: string): Promise<string | undefined>;
  store(runId: string, changes: TurnChanges): Promise<void>;
  /** The files differ from what they were before the turn. */
  changed(run: RunRecord, changes: TurnChanges): Promise<void>;
  log?: (line: string) => void;
}

/** How long after an agent's step the files are counted: steps that follow each other are counted once. */
const COUNT_DELAY_MS = 1_200;

/**
 * Counts what each turn changed, from the files before it to the files now, by Git and not by what
 * the agent says. It counts again after the agent's steps while the turn works, and once at its end.
 */
export class TurnChangeCounter {
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly work = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly options: TurnChangeCounterOptions) {}

  /** The agent of a turn took a step: its files may differ now. */
  touched(runId: string): void {
    if (this.closed || this.pending.has(runId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(runId);
      void this.count(runId, false);
    }, COUNT_DELAY_MS);
    timer.unref?.();
    this.pending.set(runId, timer);
  }

  /** The turn's last count, kept with its files as they were at its end. */
  async settle(runId: string): Promise<TurnChanges | undefined> {
    this.forget(runId);
    await this.count(runId, true);
    return (await this.options.getRun(runId))?.changes;
  }

  close(): void {
    this.closed = true;
    for (const runId of [...this.pending.keys()]) this.forget(runId);
  }

  private forget(runId: string): void {
    const timer = this.pending.get(runId);
    if (timer) clearTimeout(timer);
    this.pending.delete(runId);
  }

  private count(runId: string, last: boolean): Promise<void> {
    const work = (this.work.get(runId) ?? Promise.resolve()).then(() => this.countNow(runId, last))
      .catch((error: unknown) => this.options.log?.(`The changes of run ${runId} were not counted: ${error instanceof Error ? error.message : String(error)}`));
    this.work.set(runId, work);
    void work.then(() => { if (this.work.get(runId) === work) this.work.delete(runId); });
    return work;
  }

  private async countNow(runId: string, last: boolean): Promise<void> {
    const run = await this.options.getRun(runId);
    const known = run?.changes;
    if (!run || !known) return;
    const worktreePath = await this.options.worktreePath(run.worktreeId);
    if (!worktreePath) return;
    const after = await this.options.trees.capture(worktreePath);
    if (last) await this.options.trees.pinTurn(worktreePath, run.taskId, run.id, 'after', after);
    if (!last && after === (known.after ?? known.before)) return;
    const files = await this.options.trees.filesBetween(worktreePath, known.before, after);
    const changes: TurnChanges = {
      before: known.before,
      after,
      files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      at: new Date().toISOString()
    };
    await this.options.store(run.id, changes);
    if (changes.files > 0) await this.options.changed(run, changes);
  }
}
