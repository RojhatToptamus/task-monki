import { RUN_OUTPUT_EVENT_MAX_BYTES, type AppUpdateEvent, type RunOutputPayload, type RunRecord } from '../../shared/contracts';
import { withWords, type LiveWords } from '../../shared/liveWords';

/** At most one `run.output` event per run in this time, after the first: a fast stream stays a few events a second. */
export const LIVE_OUTPUT_INTERVAL_MS = 50;

type OutputRun = Pick<RunRecord, 'taskId' | 'iterationId' | 'id' | 'worktreeId'>;

/**
 * A turn's streamed words as they pass the redaction boundary, as the `run.output` events that
 * carry them, in order. They are live telemetry: the run's stored items and its output
 * artifact are written apart from them, so no word waits on disk to be shown. A run's first words
 * after a quiet interval go out at once; what follows within `LIVE_OUTPUT_INTERVAL_MS` goes out
 * together at its end.
 *
 * It alone holds what a message or a command wrote until its stored item says it (`end`), so a page
 * that opens in the middle reads it (`soFar`).
 */
export class LiveRunOutput {
  /** What waits to go out; a run's entry ends one quiet interval after its last words. */
  private readonly runs = new Map<string, { run: OutputRun; pending: RunOutputPayload[]; timer: NodeJS.Timeout }>();
  private readonly held = new Map<string, { run: OutputRun; words: LiveWords[] }>();

  constructor(private readonly events: { emit(event: AppUpdateEvent): void }) {}

  /** `from` counts for an item's first words alone: how much of its text is stored already. */
  add(run: OutputRun, added: RunOutputPayload): void {
    const payload = this.hold(run, added);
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

  /** The words of an item, or of all items of a run, that are not stored; they are held no more. */
  end(runId: string, itemId?: string): LiveWords[] {
    this.flush(runId);
    const held = this.held.get(runId);
    if (!held) return [];
    const ended = held.words.filter((words) => itemId === undefined || words.itemId === itemId);
    held.words = held.words.filter((words) => !ended.includes(words));
    if (held.words.length === 0) this.held.delete(runId);
    return ended;
  }

  /** What a task's running turns wrote so far, each item as one event that carries all of it. */
  soFar(taskId: string): AppUpdateEvent[] {
    return [...this.held.values()].filter(({ run }) => run.taskId === taskId)
      .flatMap(({ run, words }) => words.filter(({ text }) => text).map((payload) => outputEvent(run, payload)));
  }

  /** Keeps a message's words or a command's output, and gives them their place. */
  private hold(run: OutputRun, added: RunOutputPayload): RunOutputPayload {
    const { kind, itemId, text, from = 0, begunAt } = added;
    if (kind === 'OTHER' || !itemId) return added;
    const held = this.held.get(run.id) ?? { run, words: [] };
    const known = held.words.find((words) => words.itemId === itemId);
    const payload = { kind, itemId, text, from: known ? known.from + known.text.length : from, ...(begunAt ? { begunAt } : {}) };
    held.words = withWords(held.words, payload);
    this.held.set(run.id, held);
    return payload;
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
    }, LIVE_OUTPUT_INTERVAL_MS);
    timer.unref();
    return timer;
  }

  private emit(run: OutputRun, payloads: readonly RunOutputPayload[]): void {
    for (const payload of payloads) {
      let { from } = payload;
      for (const text of splitUtf8Text(payload.text, RUN_OUTPUT_EVENT_MAX_BYTES)) {
        this.events.emit(outputEvent(run, { ...payload, text, ...(from === undefined ? {} : { from }) }));
        if (from !== undefined) from += text.length;
      }
    }
  }
}

function outputEvent(run: OutputRun, payload: RunOutputPayload): AppUpdateEvent {
  return {
    type: 'run.output', scope: { kind: 'TASK', taskId: run.taskId }, iterationId: run.iterationId, runId: run.id, worktreeId: run.worktreeId,
    payload, at: new Date().toISOString()
  };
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
