import { isImplementationRunMode, type AgentRunMode } from './agent';
import type { PersonActor } from './collab/actor';
import type { ChatMessage } from './chat';
import type { DomainEvent, RunRecord, Task } from './contracts';

/**
 * A run of the task's own conversation: a turn, a person's own when they sent it through a hub.
 * A review is the Review, an answer in Ask its asker's, and a Design's turns and the
 * Preview agent's messages stay as they are.
 */
function isTurnMode(mode: AgentRunMode): boolean {
  return isImplementationRunMode(mode) || mode === 'ANALYSIS' || mode === 'BOT';
}

/**
 * Who started each run, by run: the person its start names (`AGENT_RUN_STARTED`'s actor), where they
 * asked for it through a hub. A run whose start names no person, such as one started on its host,
 * names no one.
 */
export function startersOf(events: readonly Pick<DomainEvent, 'type' | 'runId' | 'actor'>[]): ReadonlyMap<string, PersonActor> {
  const starters = new Map<string, PersonActor>();
  for (const event of events) {
    if (event.type === 'AGENT_RUN_STARTED' && event.runId && event.actor?.kind === 'PERSON') starters.set(event.runId, event.actor);
  }
  return starters;
}

/**
 * The person a message is: who sent it, the driver who passed a request on, or else its author. A
 * request passed on with no sender recorded is no one's: whose turn it is, is not known.
 */
export function messageSender(message: Pick<ChatMessage, 'author' | 'sentBy' | 'requestId'>): PersonActor | undefined {
  if (message.requestId !== undefined && !message.sentBy) return undefined;
  return message.sentBy ?? message.author;
}

/**
 * The person whose provider session is open on the task: the starter of the latest turn in its
 * current session. Undefined for no one: no session yet, or one whose latest turn names no one.
 */
export function openSessionPerson(
  task: Pick<Task, 'currentAgentSessionId'>,
  runs: readonly Pick<RunRecord, 'id' | 'sessionId' | 'mode' | 'startedAt'>[],
  starters: ReadonlyMap<string, PersonActor>
): string | undefined {
  if (!task.currentAgentSessionId) return undefined;
  const latest = runs
    .filter((run) => run.sessionId === task.currentAgentSessionId && isTurnMode(run.mode))
    .reduce<Pick<RunRecord, 'id' | 'startedAt'> | undefined>((last, run) => (!last || run.startedAt >= last.startedAt ? run : last), undefined);
  return latest ? starters.get(latest.id)?.personId : undefined;
}
