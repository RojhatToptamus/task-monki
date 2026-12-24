import { useMemo } from 'react';
import { hostPreviewReads, type PreviewData } from '../../api/previewReads';
import { useHost } from '../hostContext';

/** The preview's reads, from the task's host: This computer's Previewhost, or a runner's through the hub. */
export function usePreviewData(): PreviewData {
  const host = useHost();
  return useMemo(() => hostPreviewReads(host), [host]);
}
