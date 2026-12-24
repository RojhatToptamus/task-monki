import { RUN_OUTPUT_EVENT_MAX_BYTES, type RunOutputPayload, type RunRecord } from '../../shared/contracts';
import type { AppEventBus } from '../runner/AppEventBus';

/** At most one `run.output` event per run in this time, after the first: a fast stream stays a few events a second. */
export const LIVE_OUTPUT_INTERVAL_MS = 50;

type OutputRun = Pick<RunRecord, 'taskId' | 'iterationId' | 'id' | 'worktreeId'>;

/**
 * A turn's streamed words as they pass the redaction boundary, as the `run.output` events that
 * carry them, in order. They are live telemetry: the run's stored items and its output
 * artifact are written apart from them, so no word waits on disk to be shown. A run's first words
 * after a quiet interval go out at once; what follows within `LIVE_OUTPUT_INTERVAL_MS` goes out
 * together at its end. A run's entry ends one quiet interval after its last words.
 */
export class LiveRunOutput {
  private readonly runs = new Map<string, { run: OutputRun; pending: RunOutputPayload[]; timer: NodeJS.Timeout }>();

  constructor(private readonly events: Pick<AppEventBus, 'emit'>, private readonly intervalMs = LIVE_OUTPUT_INTERVAL_MS) {}

  add(run: OutputRun, payload: RunOutputPayload): void {
    const entry = this.runs.get(run.id);
    if (!entry) {
      this.emit(run, [payload]);
      this.runs.set(run.id, { run, pending: [], timer: this.expiry(run.id) });
      return;
    }
    const last = entry.pending.at(-1);
    if (last && last.kind === payload.kind && last.itemId === payload.itemId) last.text += payload.text;
    else entry.pending.push({ ...payload });
  }

  /** Sends what a run holds now: before its stored record moves on, such as its end. */
  flush(runId: string): void {
    const entry = this.runs.get(runId);
    if (!entry || entry.pending.length === 0) return;
    this.emit(entry.run, entry.pending);
    entry.pending = [];
  }

  close(): void {
    for (const entry of this.runs.values()) clearTimeout(entry.timer);
    this.runs.clear();
  }

  private expiry(runId: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      const entry = this.runs.get(runId);
      if (!entry) return;
      if (entry.pending.length === 0) {
        this.runs.delete(runId);
        return;
      }
      this.flush(runId);
      entry.timer = this.expiry(runId);
    }, this.intervalMs);
    timer.unref();
    return timer;
  }

  private emit(run: OutputRun, payloads: readonly RunOutputPayload[]): void {
    for (const payload of payloads) {
      for (const text of splitUtf8Text(payload.text, RUN_OUTPUT_EVENT_MAX_BYTES)) {
        this.events.emit({
          type: 'run.output', taskId: run.taskId, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
          payload: { ...payload, text }, at: new Date().toISOString()
        });
      }
    }
  }
}

/** Text in parts of at most `maxBytes` UTF-8 bytes, never splitting a character. */
export function splitUtf8Text(value: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let rest = value;
  while (rest) {
    const bytes = Buffer.from(rest, 'utf8');
    if (bytes.byteLength <= maxBytes) {
      parts.push(rest);
      break;
    }
    let end = maxBytes;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    const part = bytes.subarray(0, end).toString('utf8');
    if (!part) break;
    parts.push(part);
    rest = rest.slice(part.length);
  }
  return parts;
}
