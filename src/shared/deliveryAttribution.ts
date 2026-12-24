import type { PersonActor } from './collab/actor';

/**
 * Who asked for the work a runner's delivery holds: the task's creator (`requestedBy`), and the
 * members whose requests its driver passed to the agent (`requestAuthors`), each once.
 */
export interface DeliveryRequesters {
  requestedBy?: PersonActor;
  requestAuthors: PersonActor[];
}
