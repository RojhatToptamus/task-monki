import { expect, it } from 'vitest';
import type { PointedElement } from '../../shared/collab/previewMessages';
import { CLOSED_PREVIEW, nextPreviewState, previewButtons, type TeamPreviewState } from './teamPreview';

const pointed: PointedElement = { selector: 'button', text: 'Apply', tag: 'button', path: '/cart', consoleErrors: [], failedRequests: [] };

it('keeps what was pointed at across the window closing and reopening, and a late answer makes the page ready', () => {
  let state: TeamPreviewState = CLOSED_PREVIEW;
  for (const event of [{ kind: 'loading' }, { kind: 'unavailable' }, { kind: 'ready', path: '/' }] as const) state = nextPreviewState(state, event);
  expect(state).toEqual({ status: 'ready' });

  state = nextPreviewState(state, { kind: 'pointed', pointed });
  state = nextPreviewState(state, { kind: 'closed' });
  state = nextPreviewState(state, { kind: 'failed', message: 'The runner holding this task is offline.' });
  expect(state).toEqual({ status: 'failed', error: 'The runner holding this task is offline.', pointed });
});

it('offers the preview and Point while one serves, says why not otherwise, and holds Point while the page loads or refuses', () => {
  const buttons = (state: Parameters<typeof previewButtons>[0]['state'], window: TeamPreviewState = CLOSED_PREVIEW) =>
    previewButtons({ state, online: true, window, points: true });
  for (const [state, reason] of [['STOPPED', 'No preview running'], ['UNAVAILABLE', 'No preview set up'],
    ['STARTING', 'The preview is starting'], ['FAILED', 'The preview did not start']] as const) {
    expect(buttons(state)).toMatchObject({ label: 'Open preview', disabled: true, reason });
    expect(buttons(state).point).toBeUndefined();
  }
  expect(buttons('SERVING', { status: 'unavailable' })).toMatchObject({ disabled: false, point: { disabled: true }, reason: 'Pointing is blocked on this page' });
  expect(buttons('SERVING', { status: 'ready' })).toMatchObject({ disabled: false, point: { disabled: false } });
  expect(buttons('SERVING', { status: 'loading' }).point).toEqual({ disabled: true });
  // No window open yet: Point opens one, and points once its page answers.
  for (const status of ['closed', 'blocked', 'failed'] as const) expect(buttons('SERVING', { status }).point).toEqual({ disabled: false });
  // Where the preview opens in the system browser, nothing in this client can point at it.
  expect(previewButtons({ state: 'SERVING', online: true, window: CLOSED_PREVIEW, points: false }).point).toBeUndefined();
  // Offline, nothing waits on the preview's own state: the page says the runner is offline.
  expect(previewButtons({ state: 'SERVING', online: false, window: CLOSED_PREVIEW, points: true })).toMatchObject({ disabled: true });
  expect(previewButtons({ state: 'SERVING', online: false, window: CLOSED_PREVIEW, points: true }).reason).toBeUndefined();
});
