import type { LogOptions, LogResult, PreviewDescription } from 'previewhost';
import type { ApplicationPreviewAttemptRequest, ApplicationPreviewSnapshot } from '../../shared/applicationPreview';
import { serves, type HostClient } from './hostClient';
import { HostRequestError } from './hostTransports';

/**
 * A task's preview as the Preview panel reads it from either location: its host's
 * Previewhost snapshot, a runner's without its own addresses, and with a run's approval only where
 * the driver gives it.
 */
export interface PreviewReading {
  /** null: the task's runner runs no preview for it. */
  snapshot: ApplicationPreviewSnapshot | null;
  /** A run the runner canceled because it could not approve it, and why. */
  stopped?: { attemptId: string; reason: string };
}

/**
 * Where the Preview panel reads a task's preview: its host's Previewhost, This computer's or a runner's
 * through the hub. One panel reads either; a read the host does not serve is absent.
 */
export interface PreviewData {
  read(taskId: string): Promise<PreviewReading>;
  /** How long the preview waits before it is read again, sooner while a run starts. */
  statusPollMs(starting: boolean): number;
  /** Hears of a run its log says ended, so the preview is read again at once. */
  onRunEnded?(listener: (attemptId: string) => void): () => void;
  /**
   * A run's log: the page after `after`, or with `whole`, all the run holds now each time, and
   * whether the run still writes to it. A log the source cannot give rejects with `PreviewLogUnavailable`.
   */
  readLogs(input: ApplicationPreviewAttemptRequest & LogOptions): Promise<LogResult & { live?: boolean }>;
  whole?: boolean;
  /** How long a live run's log waits before it is read again. */
  pollMs: number;
  /** What the run was declared with, which orders its services; without it they come as they appear. */
  describeRun?(input: ApplicationPreviewAttemptRequest): Promise<PreviewDescription>;
}

/** A run's log a source cannot give: one it no longer keeps, or one too large to show here. */
export class PreviewLogUnavailable extends Error {
  constructor(readonly reason: 'EXPIRED' | 'TOO_LARGE') {
    super(reason === 'EXPIRED' ? 'Log no longer available' : 'This log is too large to show here');
  }
}

/** Through a hub: while a run starts, its services move on without the directory hearing of each. */
const STARTING_READ_MS = 5_000;
/** Through a hub: a serving preview can be replaced on the runner's desktop while the directory still says it serves. */
const SERVING_READ_MS = 15_000;

/**
 * A task's preview on its host: its Previewhost snapshot and its runs' logs, with what a run
 * was declared with where the host serves that to this page. Through a hub the snapshot is
 * the team's view of the runner's preview: its own worktree's folders, no addresses or
 * folders of the runner's machine, and read less often; a run's log comes whole each time, since
 * no page may carry part of a line.
 */
export function hostPreviewReads(host: Pick<HostClient, 'ops' | 'facts'>): PreviewData {
  const { ops, facts } = host;
  const throughHub = facts.kind === 'runner';
  const ended = new Set<(attemptId: string) => void>();
  return {
    read: async (taskId) => {
      const { shared, ...snapshot } = await within(ops.getApplicationPreview({ taskId }), () => new Error('The preview is too large to show here.'));
      if (shared?.none) return { snapshot: null };
      return { snapshot, ...(shared?.stopped ? { stopped: shared.stopped } : {}) };
    },
    statusPollMs: (starting) => (!throughHub ? 1_000 : starting ? STARTING_READ_MS : SERVING_READ_MS),
    readLogs: async (input) => {
      const log = await within(
        ops.readApplicationPreviewLogs(throughHub ? { taskId: input.taskId, attemptId: input.attemptId } : input),
        (code) => new PreviewLogUnavailable(code)
      );
      if (throughHub && !log.live) for (const listener of ended) listener(input.attemptId);
      return log;
    },
    pollMs: throughHub ? 3_000 : 750,
    ...(throughHub ? {
      whole: true,
      onRunEnded: (listener: (attemptId: string) => void) => {
        ended.add(listener);
        return () => ended.delete(listener);
      }
    } : {}),
    ...(serves(facts, 'inspectApplicationPreviewConfiguration') ? {
      describeRun: async (input: ApplicationPreviewAttemptRequest) => (await ops.inspectApplicationPreviewConfiguration({ ...input, changes: [] })).description
    } : {})
  };
}

/** A read within a page's budget: what the host no longer keeps, or what is larger, as the panel says it. */
async function within<T>(read: Promise<T>, unavailable: (code: 'EXPIRED' | 'TOO_LARGE') => Error): Promise<T> {
  try {
    return await read;
  } catch (caught) {
    if (caught instanceof HostRequestError && (caught.code === 'EXPIRED' || caught.code === 'TOO_LARGE')) throw unavailable(caught.code);
    throw caught;
  }
}
