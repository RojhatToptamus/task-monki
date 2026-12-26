import { useEffect, useMemo, useState } from 'react';
import type { ReviewChangesResult } from '../../shared/contracts';
import { inspectGitDiffEvidence, type DiffFile } from '../model/diffEvidence';
import type { ReviewData } from '../api/reviewReads';
import { useHost } from './hostContext';
import { useKept } from './kept';
import { useReviewData } from './reviewData';

export interface ReviewChangesView {
  loading: boolean;
  /** The files changed since the review, exactly; absent while loading or when the review's code was not kept. */
  files?: DiffFile[];
}

/**
 * Reads under way, by source, then task, review and capture: the task page and the Review tab
 * read the same changes once, and the desktop's store and a hub never share a read.
 */
const readingBySource = new WeakMap<ReviewData, Map<string, Promise<ReviewChangesResult | undefined>>>();

function readReviewChanges(data: ReviewData, key: string, taskId: string, reviewRunId: string): Promise<ReviewChangesResult | undefined> {
  const reading = readingBySource.get(data) ?? new Map<string, Promise<ReviewChangesResult | undefined>>();
  readingBySource.set(data, reading);
  const known = reading.get(key);
  if (known) return known;
  const read = data.readReviewChanges({ taskId, reviewRunId })
    // A review whose code cannot be read falls back to the file comparison.
    .catch(() => undefined)
    .finally(() => reading.delete(key));
  reading.set(key, read);
  return read;
}

/**
 * What changed from the code a review read to the worktree now, read again
 * whenever the worktree's capture changes (`refreshKey`).
 */
export function useReviewChanges(taskId: string, reviewRunId: string | undefined, refreshKey: string | undefined): ReviewChangesView {
  const key = reviewRunId ? `${taskId}\u0000${reviewRunId}\u0000${refreshKey ?? ''}` : undefined;
  const data = useReviewData();
  // Two captures compared never change, so the answer to a key stands.
  const [value, take] = useKept<ReviewChangesResult>(useHost(), `changes ${key ?? ''}`);
  // A source that is new, such as a runner that came back, is asked again.
  const [failed, setFailed] = useState<{ key: string; data: ReviewData }>();
  const known = Boolean(value) || (key !== undefined && failed?.key === key && failed.data === data);

  useEffect(() => {
    if (!key || !reviewRunId || known) return;
    let canceled = false;
    void readReviewChanges(data, key, taskId, reviewRunId).then((value) => {
      if (canceled) return;
      if (value) take(value);
      else setFailed({ key, data });
    });
    return () => { canceled = true; };
  }, [key, known, reviewRunId, take, taskId, data]);

  const files = useMemo(
    // Named for what it is, its blocks never share an id with the Diff's or the walkthrough's of the same file.
    () => (value?.status === 'READY' ? inspectGitDiffEvidence(value.diff, 'Since the review').files : undefined),
    [value]
  );
  return { loading: Boolean(key) && !known, files };
}
