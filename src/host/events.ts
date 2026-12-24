import type { AppUpdateEvent, RunOutputPayload } from '../shared/contracts';
import { CLIENT_PAYLOAD_EVENTS } from '../shared/host/events';

/** An event as a client sees it: its identity and scope, and its payload only where the rule keeps it. */
export function projectAppUpdateEventForClient(event: AppUpdateEvent): AppUpdateEvent {
  return {
    type: event.type,
    scope: event.scope,
    taskId: event.taskId,
    iterationId: event.iterationId,
    runId: event.runId,
    worktreeId: event.worktreeId,
    previewGenerationId: event.previewGenerationId,
    payload: CLIENT_PAYLOAD_EVENTS.has(event.type) || agentMessage(event) ? event.payload : null,
    at: event.at
  };
}

/** The agent's words a turn streamed, which the open turn shows as they arrive; the rest of its output stays in the run's artifact. */
function agentMessage(event: AppUpdateEvent): boolean {
  return event.type === 'run.output' && (event.payload as Partial<RunOutputPayload> | null)?.kind === 'MESSAGE';
}
