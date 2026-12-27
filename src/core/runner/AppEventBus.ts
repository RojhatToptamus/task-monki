import { EventEmitter } from 'node:events';
import type { AppUpdateEvent, TaskAppUpdateEvent } from '../../shared/contracts';
import { LiveRunOutput } from '../agent/runOutput';

export class AppEventBus {
  private readonly emitter = new EventEmitter();
  /** The words of this host's running turns, which every runtime streams through it. */
  readonly liveOutput = new LiveRunOutput(this);

  emit(event: AppUpdateEvent | TaskAppUpdateEvent): void {
    if ('taskId' in event) {
      const { taskId, ...rest } = event;
      event = { ...rest, scope: { kind: 'TASK', taskId } };
    }
    this.emitter.emit('update', event);
  }

  on(listener: (event: AppUpdateEvent) => void): () => void {
    this.emitter.on('update', listener);
    return () => this.emitter.off('update', listener);
  }
}
