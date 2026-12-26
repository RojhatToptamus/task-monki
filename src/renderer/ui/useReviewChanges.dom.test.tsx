import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import type { HostClient } from '../api/hostClient';
import { testHost } from '../../testSupport/hostTestKit';
import { HostContext } from './hostContext';
import { useReviewChanges } from './useReviewChanges';

it('reads what changed since a review again from a runner that came back', async () => {
  const away = testHost({ readReviewChanges: vi.fn(async () => { throw new Error('The runner is offline.'); }) });
  const back = testHost({ readReviewChanges: vi.fn(async () => ({ status: 'READY', diff: '' })) });
  let host: HostClient = away;
  const wrapper = ({ children }: { children: ReactNode }) => <HostContext.Provider value={host}>{children}</HostContext.Provider>;
  const view = renderHook(() => useReviewChanges('task-1', 'review-1', 'capture-1'), { wrapper });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.files).toBeUndefined();
  host = back;
  view.rerender();
  await waitFor(() => expect(view.result.current.files).toEqual([]));
});
