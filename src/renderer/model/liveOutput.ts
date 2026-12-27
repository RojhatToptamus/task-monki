import type { AgentItemRecord, AppUpdateEvent, RunOutputPayload, RunRecord } from '../../shared/contracts';
import { agentMessageText, withWords } from '../../shared/liveWords';
import { isActiveRunStatus, type LiveMessage } from './agentSession';

/**
 * The agent's words and its commands' output that the open task's turns streamed (`run.output`) and no read holds yet, by run in
 * the order their words began, so a running turn shows output as it arrives (DESIGN.md 6.6).
 * Telemetry: nothing decides on it, and a read that brings the stored item replaces it.
 */
export type LiveOutput = ReadonlyMap<string, readonly LiveMessage[]>;

export const NO_LIVE_OUTPUT: LiveOutput = new Map();

/**
 * The words of one open task, held apart from it: they come many times a second, and only who shows them hears of each, so
 * the rest of the page is not drawn again. A listener is told at once, so what a read takes out of them leaves together with
 * the read.
 */
export class LiveWords {
  private readonly listeners = new Set<(output: LiveOutput) => void>();

  constructor(public output: LiveOutput = NO_LIVE_OUTPUT) {}

  change(next: (output: LiveOutput) => LiveOutput): void {
    const output = next(this.output);
    if (output === this.output) return;
    this.output = output;
    for (const listener of this.listeners) listener(output);
  }

  follow(listener: (output: LiveOutput) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

/** What a read holds of the task's turns. */
type ReadTurns = { runs: readonly RunRecord[]; agentItems: readonly AgentItemRecord[] };

/**
 * Adds an event's words or command output where they belong in the item's text; those without a place
 * follow what is held, or what is stored. Anything else, a finished run's or a finished item's, leaves
 * the output as it is.
 */
export function withLiveOutput(live: LiveOutput, event: AppUpdateEvent, read: ReadTurns | undefined): LiveOutput {
  const payload = event.payload as Partial<RunOutputPayload> | null;
  const runId = event.runId;
  if (event.type !== 'run.output' || !runId || (payload?.kind !== 'MESSAGE' && payload?.kind !== 'COMMAND') || typeof payload.itemId !== 'string' || !payload.text) return live;
  const { kind, itemId, text, begunAt } = payload;
  const run = read?.runs.find((candidate) => candidate.id === runId);
  if (run && !isActiveRunStatus(run.status)) return live;
  const stored = storedItem(read, runId, itemId);
  if (hasEnded(stored)) return live;
  const messages = live.get(runId) ?? [];
  const known = messages.find((message) => message.itemId === itemId);
  const from = payload.from ?? (known ? known.from + known.text.length : agentMessageText(stored).length);
  return new Map(live).set(runId, withWords(messages, { kind, itemId, text, from, at: event.at, ...(begunAt ? { begunAt } : {}) }));
}

/**
 * What stays live after a read: words of runs still under way, joined with what the read gives of them
 * so far (`given`). Where it gives none, a stored item that holds more than stood before the words
 * replaces them.
 */
export function liveAfterRead(live: LiveOutput, read: ReadTurns, given: readonly AppUpdateEvent[] = []): LiveOutput {
  const joined = given.reduce((now, event) => withLiveOutput(now, event, read), live);
  if (joined.size === 0) return joined;
  const next = new Map<string, readonly LiveMessage[]>();
  for (const [runId, messages] of joined) {
    const run = read.runs.find((candidate) => candidate.id === runId);
    if (run && !isActiveRunStatus(run.status)) continue;
    const kept = messages.filter(({ itemId, from }) => {
      const stored = storedItem(read, runId, itemId);
      return !hasEnded(stored) && (agentMessageText(stored).length <= from ||
        given.some((event) => event.runId === runId && (event.payload as RunOutputPayload).itemId === itemId));
    });
    if (kept.length) next.set(runId, kept);
  }
  return next;
}

/** The stored item holds all that was said or written. */
function hasEnded(stored: AgentItemRecord | undefined): boolean {
  return stored !== undefined && ['COMPLETED', 'FAILED', 'DECLINED', 'INTERRUPTED'].includes(stored.status);
}

function storedItem(read: ReadTurns | undefined, runId: string, itemId: string): AgentItemRecord | undefined {
  return read?.agentItems.find((item) => item.runId === runId && item.providerItemId === itemId);
}
