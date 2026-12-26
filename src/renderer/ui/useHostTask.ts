import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { eventTaskId, type AppUpdateEvent, type TaskDetailSnapshot } from '../../shared/contracts';
import type { TaskReviewDraft } from '../../shared/reviewDraft';
import type { SafeTaskView, TaskDetailPage } from '../../shared/taskDetailPage';
import type { HostClient } from '../api/hostClient';
import { HostRequestError, isHostReconnected } from '../api/hostTransports';
import { earlierPage, mergeTaskPages, summaryRunIds, withNewestPage } from '../model/taskPages';
import { createUpdateRefreshScheduler, taskDataRefreshPlan, type UpdateRefreshScheduler } from '../model/updateRefreshScheduler';
import { liveAfterRead, NO_LIVE_OUTPUT, withLiveOutput, type LiveOutput } from '../model/liveOutput';
import { failureMessage } from '../model/failureMessage';
import { forget, keep, kept } from './kept';

/** A change is read at once; a turn's streamed activity once a second, on every host. */
const AUTHORITATIVE_REFRESH_DELAY_MS = 50;
const ACTIVITY_REFRESH_DELAY_MS = 1_000;
/** Streamed words wait at most this many events for the next frame, which a hidden window may not draw. */
const MAX_WORDS_PER_FRAME = 256;

/** A task's detail as its host gives it to this person. */
export type HostTaskContent =
  /** The person does not read the repository: the task's title and phase, nothing derived from the agent. */
  | { kind: 'SAFE'; view: SafeTaskView }
  /** The detail merged from the pages read so far, with what the latest page alone carries. */
  | ({ kind: 'FULL'; detail: TaskDetailSnapshot } & Pick<TaskDetailPage, 'agents' | 'authorship' | 'requesters' | 'sharing' | 'summaryRunIds'>);

/** Older turns that the page has not read. `failed`: they could not be, so nothing but the person asks again until the task was read anew. */
export interface EarlierTurns { loading: boolean; failed?: true; onLoad(): void }

export interface HostTask {
  /** Undefined until the first read answers. */
  content?: HostTaskContent;
  error?: string;
  /** Older turns the host holds in earlier pages; absent once the pages reach the first run. */
  earlier?: EarlierTurns;
  /** Reads the task again now: a step the page shows the outcome of is done once it is read. */
  refresh(): Promise<void>;
  /** The host has this review draft, which no event says: the page shows it when it is opened again. */
  reviewDraftSaved(draft: TaskReviewDraft): void;
  /** The agent's words its turns streamed since the last read, for the turns to show as they arrive. */
  live: LiveOutput;
}

interface Held {
  taskId: string;
  /** Pages of the detail, newest first; empty for the safe view. */
  pages: readonly TaskDetailPage[];
  safe?: SafeTaskView;
  error?: string;
}

/** `held` with the review draft that the host was given last, which its newest page may not know. */
function withReviewDraft(held: Held, reviewDraft: TaskReviewDraft): Held {
  const [newest, ...older] = held.pages;
  if (!newest) return held;
  return { ...held, pages: [{ ...newest, detail: { ...newest.detail, task: { ...newest.detail.task, reviewDraft } } }, ...older] };
}

const heldKey = (taskId: string | undefined) => `task ${taskId ?? ''}`;

/**
 * One open task, read from its host: its newest page, read again as its events say it
 * changed and everything again after a reconnect, and the older pages the person loads. A host
 * that cannot answer now (a runner offline, the hub out of reach) leaves what was read; the page
 * says where the host stands, and the task is read again when the client's facts change. Without
 * `taskId` (a task no longer shared), nothing is read or followed.
 */
export function useHostTask(client: HostClient, taskId: string | undefined): HostTask {
  // Opened again, the task shows what it showed while it is read again.
  const [held, setHeld] = useState<Held>(() => kept<Held>(client, heldKey(taskId)) ?? { taskId: taskId ?? '', pages: [] });
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  /** The newest page as it was when earlier turns could not be read: the next read of it asks again. */
  const [unread, setUnread] = useState<unknown>();
  // Apart from the read, so streamed words re-project only the turns, not the whole detail.
  const [live, setLive] = useState<{ taskId: string; output: LiveOutput }>({ taskId: taskId ?? '', output: NO_LIVE_OUTPUT });
  const heldNow = useRef(held);
  heldNow.current = held;
  const reads = useRef(0);
  /** The last read that began before a step changed the task: until a later one answers, what is held is not kept. */
  const outdated = useRef(0);
  /** The review draft saved last, and the last read that began before it: a later one knows it. */
  const saved = useRef<{ read: number; draft: TaskReviewDraft }>(undefined);
  useEffect(() => {
    if (held.taskId && !held.error && !outdated.current && (held.safe || held.pages.length)) keep(client, heldKey(held.taskId), held);
  }, [client, held]);
  const changeLive = useCallback((change: (output: LiveOutput) => LiveOutput) => setLive((previous) => {
    const output = change(previous.taskId === taskId ? previous.output : NO_LIVE_OUTPUT);
    return previous.taskId === taskId && output === previous.output ? previous : { taskId: taskId ?? '', output };
  }), [taskId]);
  // An older read never replaces a newer one, and is stopped once a newer one starts: through a hub it
  // holds one of the person's places there until it is answered.
  const reading = useRef<AbortController>(undefined);
  const current = useRef({ client, taskId });
  current.current = { client, taskId };
  // The reads the task's events schedule, which a step's own read joins.
  const scheduled = useRef<UpdateRefreshScheduler>(undefined);

  const readNewest = useCallback(async () => {
    if (!taskId) return;
    const read = ++reads.current;
    const fresh = () => read === reads.current && current.current.client === client && current.current.taskId === taskId;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const result = await client.ops.getTaskDetail({ taskId }, { signal: controller.signal });
      if (!fresh()) return;
      // A reader who does not read the repository reads no words of its agent.
      changeLive((output) => (result.kind === 'FULL' ? liveAfterRead(output, result.detail) : NO_LIVE_OUTPUT));
      if (read > outdated.current) outdated.current = 0;
      if (saved.current && read > saved.current.read) saved.current = undefined;
      const draft = saved.current?.draft;
      setHeld((previous) => {
        const pages = previous.taskId === taskId ? previous.pages : [];
        if (result.kind === 'SAFE') return { taskId, pages: [], safe: result };
        const next = { taskId, pages: withNewestPage(pages, result) };
        return draft ? withReviewDraft(next, draft) : next;
      });
    } catch (caught) {
      if (!fresh() || unanswerable(caught)) return;
      setHeld((previous) => ({
        ...(previous.taskId === taskId ? previous : { taskId, pages: [] }), error: messageOf(caught, 'The task could not be read.')
      }));
    }
  }, [client, taskId, changeLive]);

  useEffect(() => {
    if (!taskId) return;
    const timers = {
      setTimer: (callback: () => void, delayMs: number) => window.setTimeout(callback, delayMs),
      clearTimer: (handle: unknown) => window.clearTimeout(handle as number)
    };
    const view = createUpdateRefreshScheduler({ delayMs: AUTHORITATIVE_REFRESH_DELAY_MS, refresh: readNewest, ...timers });
    const activity = createUpdateRefreshScheduler({ delayMs: ACTIVITY_REFRESH_DELAY_MS, refresh: readNewest, ...timers });
    scheduled.current = view;
    // Followed from before the read, so nothing that changes in between is missed.
    const unwatch = client.watch(taskId);
    // Streamed words are shown once a frame, however many events carry them.
    let words: AppUpdateEvent[] = [];
    let frame: number | undefined;
    const showWords = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      if (words.length === 0) return;
      const arrived = words;
      words = [];
      const read = heldNow.current;
      if (read.taskId === taskId && read.safe) return;
      const detail = read.taskId === taskId ? read.pages[0]?.detail : undefined;
      changeLive((output) => arrived.reduce((live, event) => withLiveOutput(live, event, detail), output));
    };
    const stop = client.onEvent((event) => {
      if (isHostReconnected(event)) {
        if (event.scope.kind !== 'TASK' || event.scope.taskId === taskId) view.request();
        return;
      }
      if (event.type === 'run.output' && eventTaskId(event) === taskId) {
        // The first word since the last frame asks for the next one; a full batch is shown at once.
        if (words.push(event) >= MAX_WORDS_PER_FRAME) showWords();
        else if (words.length === 1) frame = window.requestAnimationFrame(showWords);
        return;
      }
      // What an event asks of the open task, as the board's reads decide it.
      const detail = taskDataRefreshPlan(event, { open: true, taskId }).detail;
      if (detail === 'SELECTED_ACTIVITY') activity.request();
      else if (detail === 'IMMEDIATE') {
        activity.cancelPending();
        view.request();
      }
    });
    void readNewest();
    return () => {
      stop();
      unwatch();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      view.dispose();
      activity.dispose();
      if (scheduled.current === view) scheduled.current = undefined;
      reads.current += 1;
      reading.current?.abort();
    };
  }, [client, taskId, readNewest, changeLive]);

  const refresh = useCallback(() => {
    // A page left before the read answers must not show the task of before the step when it is opened again.
    outdated.current = reads.current;
    if (taskId) forget(current.current.client, heldKey(taskId));
    return scheduled.current?.now() ?? Promise.resolve();
  }, [taskId]);
  const reviewDraftSaved = useCallback((draft: TaskReviewDraft) => {
    if (!taskId) return;
    saved.current = { read: reads.current, draft };
    setHeld((previous) => (previous.taskId === taskId ? withReviewDraft(previous, draft) : previous));
    // A save that ends after the page is gone still reaches what the next page begins with.
    const { client: now } = current.current;
    const known = kept<Held>(now, heldKey(taskId));
    if (known) keep(now, heldKey(taskId), withReviewDraft(known, draft));
  }, [taskId]);

  const pages = taskId && held.taskId === taskId ? held.pages : undefined;
  const content = useMemo((): HostTaskContent | undefined => {
    if (!taskId || held.taskId !== taskId) return undefined;
    if (held.safe) return { kind: 'SAFE', view: held.safe };
    const [newest] = held.pages;
    if (!newest) return undefined;
    const summarized = summaryRunIds(held.pages);
    return {
      kind: 'FULL', detail: mergeTaskPages(held.pages),
      ...(newest.agents ? { agents: newest.agents } : {}),
      ...(newest.authorship ? { authorship: newest.authorship } : {}),
      ...(newest.requesters ? { requesters: newest.requesters } : {}),
      ...(newest.sharing !== undefined ? { sharing: newest.sharing } : {}),
      ...(summarized.length ? { summaryRunIds: summarized } : {})
    };
  }, [held, taskId]);

  const cursor = pages ? earlierPage(pages) : undefined;
  const loadEarlier = async () => {
    if (!cursor || !taskId) return;
    setLoadingEarlier(true);
    try {
      const older = await client.ops.getTaskDetail({ taskId, beforeRunId: cursor });
      if (older.kind !== 'FULL') return;
      setHeld((previous) => (previous.taskId === taskId ? { ...previous, pages: [...previous.pages, older], error: undefined } : previous));
    } catch (caught) {
      setUnread(pages?.[0]);
      if (unanswerable(caught)) return;
      setHeld((previous) => (previous.taskId === taskId ? { ...previous, error: messageOf(caught, 'Earlier turns could not be read.') } : previous));
    } finally {
      setLoadingEarlier(false);
    }
  };

  return {
    ...(content ? { content } : {}),
    ...(taskId && held.taskId === taskId && held.error ? { error: held.error } : {}),
    ...(cursor ? { earlier: { loading: loadingEarlier, ...(unread !== undefined && unread === pages?.[0] ? { failed: true as const } : {}), onLoad: () => void loadEarlier() } } : {}),
    refresh,
    reviewDraftSaved,
    live: taskId && live.taskId === taskId ? live.output : NO_LIVE_OUTPUT
  };
}

/**
 * The host could not answer now: a runner offline, which the page says as the directory does, or
 * the hub out of reach, which its connection's state says. What was read stays.
 */
function unanswerable(caught: unknown): boolean {
  return caught instanceof HostRequestError && (caught.code === 'HOST_OFFLINE' || caught.status === 0 || caught.status === 401);
}

function messageOf(caught: unknown, fallback: string): string {
  return failureMessage(caught, fallback);
}
