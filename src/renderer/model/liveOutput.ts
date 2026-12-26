import type { AgentItemRecord, AppUpdateEvent, RunOutputPayload, RunRecord } from '../../shared/contracts';
import { AGENT_RUNTIME_LIMITS } from '../../shared/agentRuntime';
import { agentMessageText, isActiveRunStatus, type LiveMessage } from './agentSession';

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

/** As much text a run holds live as a stored item's payload may carry; the oldest words leave first. */
const MAX_LIVE_CHARS_PER_RUN = AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes;

/** As much of a running command's output as is held: its newest, since only that is shown until the command ends. */
const MAX_COMMAND_CHARS = 6_000;

/** Adds an event's words or command output; anything else, a finished run's or a finished item's, leaves the output as it is. */
export function withLiveOutput(live: LiveOutput, event: AppUpdateEvent, read: ReadTurns | undefined): LiveOutput {
  const payload = event.payload as Partial<RunOutputPayload> | null;
  const runId = event.runId;
  if (event.type !== 'run.output' || !runId || (payload?.kind !== 'MESSAGE' && payload?.kind !== 'COMMAND') || typeof payload.itemId !== 'string' || !payload.text) return live;
  const { itemId, text, begunAt } = payload;
  const run = read?.runs.find((candidate) => candidate.id === runId);
  if (run && !isActiveRunStatus(run.status)) return live;
  const stored = storedItem(read, runId, itemId);
  if (hasEnded(stored)) return live;
  const command = payload.kind === 'COMMAND';
  const messages = live.get(runId) ?? [];
  const index = messages.findIndex((message) => message.itemId === itemId);
  const next = index < 0
    ? [...messages, { ...(command ? { command } : {}), itemId, text: command ? text.slice(-MAX_COMMAND_CHARS) : text, at: event.at, ...(begunAt ? { begunAt } : {}), after: agentMessageText(stored).length }]
    : messages.map((message, at) => (at === index ? { ...message, text: command ? (message.text + text).slice(-MAX_COMMAND_CHARS) : message.text + text } : message));
  return new Map(live).set(runId, bounded(next));
}

/** What stays live after a read: words of runs still under way whose stored item has not changed since. */
export function liveAfterRead(live: LiveOutput, read: ReadTurns): LiveOutput {
  if (live.size === 0) return live;
  const next = new Map<string, readonly LiveMessage[]>();
  for (const [runId, messages] of live) {
    const run = read.runs.find((candidate) => candidate.id === runId);
    if (run && !isActiveRunStatus(run.status)) continue;
    const kept = messages.filter((message) => {
      const stored = storedItem(read, runId, message.itemId);
      return !hasEnded(stored) && agentMessageText(stored).length === message.after;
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

function bounded(messages: LiveMessage[]): LiveMessage[] {
  let excess = messages.reduce((total, message) => total + message.text.length, 0) - MAX_LIVE_CHARS_PER_RUN;
  const kept = [...messages];
  while (excess > 0 && kept.length > 1) excess -= kept.shift()!.text.length;
  return excess > 0 ? [{ ...kept[0]!, text: kept[0]!.text.slice(excess) }] : kept;
}
