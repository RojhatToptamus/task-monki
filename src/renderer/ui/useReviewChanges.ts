import { useEffect, useMemo, useState } from 'react';
import type { ReviewChangesResult } from '../../shared/contracts';
import { inspectGitDiffEvidence, type DiffFile } from '../model/diffEvidence';
import type { ReviewData } from '../api/reviewReads';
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
  const [result, setResult] = useState<{ key: string; value?: ReviewChangesResult }>();
  const key = reviewRunId ? `${taskId}\u0000${reviewRunId}\u0000${refreshKey ?? ''}` : undefined;
  const data = useReviewData();

  useEffect(() => {
    if (!key || !reviewRunId) return;
    let canceled = false;
    void readReviewChanges(data, key, taskId, reviewRunId).then((value) => { if (!canceled) setResult({ key, value }); });
    return () => { canceled = true; };
  }, [key, reviewRunId, taskId, data]);

  const current = result?.key === key ? result : undefined;
  const files = useMemo(
    // Named for what it is, its blocks never share an id with the Diff's or the walkthrough's of the same file.
    () => (current?.value?.status === 'READY' ? inspectGitDiffEvidence(current.value.diff, 'Since the review').files : undefined),
    [current]
  );
  return { loading: Boolean(key) && !current, files };
}
