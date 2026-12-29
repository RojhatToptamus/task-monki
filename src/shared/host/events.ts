import type { AppUpdateEvent } from '../contracts';

/**
 * The only events a client receives with their payload: the page applies these directly.
 * Every other event reaches it as an invalidation, and the page reads what changed: a Preview
 * agent's proposal (`preview.recipe-generation.updated`) is read again from its host, This
 * computer's or a runner's alike. A turn's output (`run.output`) keeps its payload only
 * where it is the agent's message or a command's output, on This computer's own projection (`src/host/events.ts`).
 */
export const CLIENT_PAYLOAD_EVENTS: ReadonlySet<AppUpdateEvent['type']> = new Set<AppUpdateEvent['type']>([
  'repository.arriving',
  'design.updated',
  'bot.updated'
]);
