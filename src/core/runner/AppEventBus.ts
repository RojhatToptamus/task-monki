import { EventEmitter } from 'node:events';
import type { AppUpdateEvent, TaskAppUpdateEvent } from '../../shared/contracts';

export class AppEventBus {
  private readonly emitter = new EventEmitter();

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
