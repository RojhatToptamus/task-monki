import { useMemo } from 'react';
import { hostReviewReads, type ReviewData } from '../api/reviewReads';
import { useHost } from './hostContext';

/** The task page's diff and review reads, from its host: This computer's, or a runner's through the hub. */
export function useReviewData(): ReviewData {
  const host = useHost();
  return useMemo(() => hostReviewReads(host), [host]);
}
