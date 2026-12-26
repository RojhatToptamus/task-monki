import { useEffect, useMemo, useState } from 'react';
import {
  parseReviewWalkthrough,
  type ReviewChangesResult,
  type ReviewWalkthrough,
  type ReviewWalkthroughState
} from '../../shared/contracts';
import { inspectGitDiffEvidence, type DiffFile } from '../model/diffEvidence';
import { useHost } from './hostContext';
import { keep, kept } from './kept';
import { useReviewData } from './reviewData';

export interface WalkthroughView {
  /** A stored walkthrough or its change is still being read. */
  loading: boolean;
  /** The walkthrough as Task Monki checked and kept it; absent when none is stored or it could not be read. */
  walkthrough?: ReviewWalkthrough;
  /** The change it describes, as the Diff's files; absent while loading or when it cannot be shown. */
  files?: DiffFile[];
  /** Why the change cannot be shown. */
  diffUnavailable?: Extract<ReviewChangesResult, { status: 'UNAVAILABLE' }>['reason'];
}

interface Reading {
  key: string;
  /** Where it was read: a failure there is read again from a new source, such as a runner come back. */
  data: unknown;
  walkthrough?: ReviewWalkthrough;
  diff: ReviewChangesResult;
}

const readWhole = (reading: Reading) => Boolean(reading.walkthrough) && !(reading.diff.status === 'UNAVAILABLE' && reading.diff.reason === 'UNREADABLE');

/**
 * The review gate's stored walkthrough with the change it describes: the diff
 * from the base the review compared against to the code it read, so a worktree
 * edited since still reads with one set of line numbers. Both are immutable for
 * their review, read together once, so they always belong to one revision.
 */
export function useWalkthrough(taskId: string, state: ReviewWalkthroughState | undefined): WalkthroughView {
  const stored = state?.status === 'STORED' ? state : undefined;
  const reviewRunId = stored?.reviewRunId;
  const artifactId = stored?.artifactId;
  const key = reviewRunId && artifactId ? `${taskId}\u0000${reviewRunId}\u0000${artifactId}` : undefined;
  const host = useHost();
  const [read, setReading] = useState<Reading>();
  const reading = read?.key === key ? read : key ? kept<Reading>(host, `walkthrough ${key}`) : undefined;
  const data = useReviewData();

  // Both are immutable for their review: a reading already held for this one is not read again,
  // unless part of it failed and there is a new source to read it from.
  const held = reading !== undefined && reading.key === key && (reading.data === data || readWhole(reading));
  useEffect(() => {
    if (!key || !reviewRunId || !artifactId || held) return;
    let canceled = false;
    void Promise.all([
      data.readArtifact({ taskId, artifactId }).then((text) => parseReviewWalkthrough(text, reviewRunId), () => undefined),
      data.readReviewedDiff({ taskId, reviewRunId })
        .catch((): ReviewChangesResult => ({ status: 'UNAVAILABLE', reason: 'UNREADABLE' }))
    ]).then(([walkthrough, diff]) => {
      const whole = { key, data, ...(walkthrough ? { walkthrough } : {}), diff };
      if (readWhole(whole)) keep(host, `walkthrough ${key}`, whole);
      if (!canceled) setReading(whole);
    });
    return () => { canceled = true; };
  }, [host, key, taskId, reviewRunId, artifactId, held, data]);

  const current = reading?.key === key ? reading : undefined;
  const files = useMemo(
    // Named for what it is, its blocks never share an id with the Diff's or what changed since of the same file.
    () => (current?.diff.status === 'READY' ? inspectGitDiffEvidence(current.diff.diff, 'Reviewed code').files : undefined),
    [current]
  );
  return {
    loading: Boolean(key) && !current,
    ...(current?.walkthrough ? { walkthrough: current.walkthrough } : {}),
    ...(files ? { files } : {}),
    ...(current?.diff.status === 'UNAVAILABLE' ? { diffUnavailable: current.diff.reason } : {})
  };
}
