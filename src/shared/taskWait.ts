import type { TaskAttention } from './collab/domain';

/**
 * What a task waits on its driver for, from its projection: the wait of its current turn, on any
 * runtime. This computer's card and Inbox and a runner's directory read this one rule, so a request
 * beside the turn (a Preview agent's, a question no person answers) never makes a task wait.
 */
export function taskWait(projection: { agentRun: string }): TaskAttention | null {
  return projection.agentRun === 'AWAITING_APPROVAL' ? 'NEEDS_APPROVAL' : projection.agentRun === 'AWAITING_USER_INPUT' ? 'NEEDS_INPUT' : null;
}
