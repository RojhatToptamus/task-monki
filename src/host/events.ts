import type { AppUpdateEvent, RunOutputPayload } from '../shared/contracts';
import { CLIENT_PAYLOAD_EVENTS } from '../shared/host/events';

/** An event as a client sees it: its identity and scope, and its payload only where the rule keeps it. */
export function projectAppUpdateEventForClient(event: AppUpdateEvent): AppUpdateEvent {
  return {
    type: event.type,
    scope: event.scope,
    iterationId: event.iterationId,
    runId: event.runId,
    worktreeId: event.worktreeId,
    previewGenerationId: event.previewGenerationId,
    payload: CLIENT_PAYLOAD_EVENTS.has(event.type) || shownOutput(event) ? event.payload : null,
    at: event.at
  };
}

/** What a turn streamed that the open turn shows as it arrives: the agent's words and a command's output. */
function shownOutput(event: AppUpdateEvent): boolean {
  if (event.type !== 'run.output') return false;
  const kind = (event.payload as Partial<RunOutputPayload> | null)?.kind;
  return kind === 'MESSAGE' || kind === 'COMMAND';
}
