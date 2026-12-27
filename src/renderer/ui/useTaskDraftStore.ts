import { useCallback, useEffect, useRef, useState } from 'react';

const KEPT_TASKS = 40;
/** A write refused as the host being away, while the page still shows it here, is tried again this soon. */
const AWAY_RETRY_MS = 5_000;

interface PendingWrite<T> {
  value: T;
  work?: Promise<void>;
  error?: string;
  /** A write that waits for the person to pause (`delayMs`). */
  timer?: ReturnType<typeof setTimeout>;
  /** The draft is wanted now: what changed while a write was in flight is written right after it. */
  now?: boolean;
  /** Its value is not written yet: it waits while the host is away (`held`), and goes when it is back. */
  unsaved?: boolean;
}

export interface TaskDraftStoreOptions<T> {
  /** A write starts once the person has paused this long. */
  delayMs?: number;
  /** The host is away: writes wait, unsaid, until it is back. */
  held?: boolean;
  /** Whether a failed write found the host away, so the draft waits rather than failing. */
  waits?(caught: unknown): boolean;
  /** Whether a failed write was refused for good (the task is gone, or not the person's to write): its kept draft goes. */
  refused?(caught: unknown): boolean;
  /** One task's drafts kept by the session beyond this store, until their host takes them. */
  kept?: KeptDrafts<T>;
}

/**
 * The drafts the session keeps for one task, its own page's alone, by their keys, until its host takes
 * them: one waiting for its host when the person opens another task is shown again, and written, when
 * that task opens again.
 */
export interface KeptDrafts<T> {
  all(): ReadonlyArray<readonly [key: string, value: T]>;
  keep(key: string, value: T): void;
  /** `value` was written: the kept draft goes, if it is still that one. */
  written(key: string, value: T): void;
  drop(key: string): void;
}

/**
 * A per-task draft kept in memory and saved through `write`, one write at a time
 * per task, so the last edit always lands. A failed save is reported per task and
 * the draft stays in memory. Only the most recent tasks are kept. `write` must be
 * stable. With `delayMs`, a write starts once the person has paused that long, and
 * an edit made while a write is in flight waits for the next pause; a flushed
 * draft, or one the store leaves as it goes, is written at once. A host reached
 * through a hub is written per pause, not per keystroke. Without, an edit
 * made while a write is in flight is saved right after it. While the host is away
 * (`held`, or a write it `waits` on), the draft stays as the person wrote it and
 * nothing is said; it is written once the host is back, or tried again shortly when
 * the page still shows the host here. With `kept`, its task's drafts not yet
 * written outlive the store, for the session.
 */
export function useTaskDraftStore<T>(write: (taskId: string, value: T) => Promise<void>, options: TaskDraftStoreOptions<T> = {}) {
  const { delayMs = 0, held = false, waits, refused, kept: keptDraft } = options;
  const [initial] = useState(() => keptDraft?.all() ?? []);
  const [values, setValues] = useState<Record<string, T>>(() => Object.fromEntries(initial));
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  // The drafts the session kept unwritten for this store's task are its to write, from its first render.
  const [writes] = useState(() => ({ current: new Map<string, PendingWrite<T>>(initial.map(([key, value]) => [key, { value, unsaved: true }])) }));
  const kept = useRef(keptDraft);
  kept.current = keptDraft;
  const refusedOf = useRef(refused);
  refusedOf.current = refused;
  const gone = useRef(false);
  const away = useRef(held);
  away.current = held;
  const waitsOn = useRef(waits);
  waitsOn.current = waits;

  const start = useCallback((taskId: string, entry: PendingWrite<T>) => {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.work || away.current) return;
    entry.work = (async () => {
      let saved: T;
      do {
        saved = entry.value;
        await write(taskId, saved);
      } while (saved !== entry.value && (delayMs <= 0 || entry.now || gone.current));
      entry.now = false;
      entry.unsaved = saved !== entry.value;
      if (entry.unsaved) entry.timer = setTimeout(() => start(taskId, entry), delayMs);
      else kept.current?.written(taskId, saved);
      setErrors((current) => ({ ...current, [taskId]: undefined }));
    })().catch((caught: unknown) => {
      entry.now = false;
      // A host that went away has nothing to say about the draft: it waits for the host's return, or
      // is tried again shortly when the page has not yet seen it go.
      if (away.current || waitsOn.current?.(caught)) {
        if (!away.current && !gone.current) entry.timer = setTimeout(() => start(taskId, entry), AWAY_RETRY_MS);
        return;
      }
      if (refusedOf.current?.(caught)) kept.current?.drop(taskId);
      entry.error = `Draft could not be saved: ${caught instanceof Error ? caught.message : String(caught)}`;
      setErrors((current) => ({ ...current, [taskId]: entry.error }));
      throw caught;
    }).finally(() => {
      entry.work = undefined;
      for (const [id, previous] of writes.current) {
        if (writes.current.size <= KEPT_TASKS) break;
        if (id !== taskId && !previous.work && !previous.timer && !previous.error && !previous.unsaved) writes.current.delete(id);
      }
    });
    void entry.work.catch(() => undefined);
  }, [write, delayMs]);

  const save = useCallback((taskId: string, value: T) => {
    setValues((current) => {
      const entries = Object.entries(current).filter(([id]) => id !== taskId).slice(-(KEPT_TASKS - 1));
      return { ...Object.fromEntries(entries), [taskId]: value };
    });
    const entry = writes.current.get(taskId) ?? { value };
    entry.value = value;
    entry.error = undefined;
    entry.unsaved = true;
    writes.current.set(taskId, entry);
    kept.current?.keep(taskId, value);
    if (entry.work || away.current) return;
    if (delayMs <= 0) {
      start(taskId, entry);
      return;
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => start(taskId, entry), delayMs);
  }, [start, delayMs]);

  /** Writes the task's draft now and waits for it; rejects when the last save failed. While the host is away it waits, and this ends at once. */
  const flush = useCallback(async (taskId: string) => {
    const pending = writes.current.get(taskId);
    if (pending && !away.current && (pending.timer || pending.work)) {
      pending.now = true;
      start(taskId, pending);
      await pending.work;
    }
    if (pending?.error) throw new Error(pending.error);
  }, [start]);

  /** Starts the write of every draft that waits for a pause. */
  const startAll = useCallback(() => {
    for (const [taskId, entry] of writes.current) if (entry.timer) start(taskId, entry);
  }, [start]);

  /** Writes every draft, as the page goes. Whether all are written, after `ms` at most. */
  const flushAll = useCallback(async (ms: number): Promise<boolean> => {
    startAll();
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...writes.current.values()].map(({ work }) => work)),
      new Promise((resolve) => { late = setTimeout(resolve, ms); })
    ]);
    clearTimeout(late);
    return [...writes.current.values()].every(({ unsaved, error }) => !unsaved && !error);
  }, [startAll]);

  // The host is back: what waited for it is written.
  useEffect(() => {
    if (held) return;
    for (const [taskId, entry] of writes.current) if (entry.unsaved && !entry.work) start(taskId, entry);
  }, [held, start]);

  // A write waiting for a pause starts when the store goes, and one in flight writes what changed
  // meanwhile, so the last edit still lands.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      startAll();
    };
  }, [startAll]);

  return { values, errors, save, flush, flushAll };
}
