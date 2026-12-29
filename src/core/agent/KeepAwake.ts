import type { AgentRuntimeRunRecord } from '../../shared/agentRuntime';
import type { AgentRuntimeStore } from './AgentRuntimeStore';
import { holdsTurn } from './AgentOrchestrator';

/**
 * Whether this computer has to stay awake: while a turn works on it, or work goes on by a right that the person gave a
 * bot until a time, and the person allows it.
 *
 * It reads the committed state of each run, so every way in which a turn ends or begins to wait for
 * the person ends it too. The host's end takes it away in main.
 */
export class KeepAwake {
  private works = false;
  private goesOn = false;
  private on = false;
  private stopWatching?: () => void;

  constructor(private readonly options: {
    store: Pick<AgentRuntimeStore, 'onRunStatus'>;
    allowed(): boolean;
    set(on: boolean): void;
  }) {}

  start(): void {
    this.stopWatching ??= this.options.store.onRunStatus((runs) => {
      this.works = runs.some(works);
      this.settle();
    });
  }

  /** Whether work can go on without the person, by a right of a bot. */
  keepFor(goesOn: boolean): void {
    this.goesOn = goesOn;
    this.settle();
  }

  /** Reads again whether the person allows it. */
  settle(): void {
    const on = this.stopWatching !== undefined && (this.works || this.goesOn) && this.options.allowed();
    if (on === this.on) return;
    this.on = on;
    this.options.set(on);
  }

  stop(): void {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.settle();
  }
}

/** An agent's own helpers count through the turn that started them: a record of one can outlive its work. */
function works(run: AgentRuntimeRunRecord): boolean {
  return holdsTurn(run.status) && run.status !== 'QUEUED' && run.purpose !== 'PROVIDER_SUBAGENT';
}
