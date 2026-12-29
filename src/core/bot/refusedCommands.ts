import type { TaskSnapshot } from '../../shared/contracts';
import { commandOf } from './commandAnswers';

/** A turn is stopped long before it. */
const MOST = 100;

/** The commands that nobody let through in a turn, as often as they were asked for: those that the app refused, and those that the agent's own reviewer did. `byPerson`: those of the person too. */
export function refusedIn({ interactionRequests, events }: Pick<TaskSnapshot, 'interactionRequests' | 'events'>, runId: string | undefined, { byPerson = false } = {}): string[] {
  if (!runId) return [];
  const refused = interactionRequests.flatMap((request) =>
    request.runId === runId && (byPerson || request.answeredBy === 'APP') && ['DECLINE', 'DECLINE_FOR_SESSION', 'CANCEL'].includes(request.decision?.action ?? '') ? commandOf(request) ?? [] : []);
  const reviewed = events.flatMap(({ type, runId: ofRun, payload }) => {
    if (type !== 'AGENT_ACTIVITY_RECEIVED' || ofRun !== runId) return [];
    const { eventType, status, action } = payload as { eventType?: string; status?: string; action?: { command?: string } };
    return eventType === 'autoApprovalReview/completed' && (status === 'denied' || status === 'timedOut') ? action?.command?.trim() || [] : [];
  });
  return [...refused, ...reviewed].slice(-MOST);
}
