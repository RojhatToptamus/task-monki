import { expect, it } from 'vitest';
import { parsePreviewMessage } from './previewMessages';

const pointed = {
  type: 'task-monki.preview.pointed', version: 1, selector: 'main > button.apply', text: 'Apply coupon', tag: 'button', path: '/cart',
  consoleErrors: [{ message: 'TypeError: total is undefined', at: 1_700 }],
  failedRequests: [{ method: 'POST', url: '/api/coupons', status: 500, at: 1_800 }]
};

it('accepts only the pointing script\'s own message shapes, within their limits', () => {
  expect(parsePreviewMessage(pointed)).toEqual({
    type: 'pointed',
    pointed: { selector: 'main > button.apply', text: 'Apply coupon', tag: 'button', path: '/cart', consoleErrors: pointed.consoleErrors, failedRequests: pointed.failedRequests }
  });
  expect(parsePreviewMessage({ type: 'task-monki.preview.point-cancelled', version: 1 })).toEqual({ type: 'cancelled' });

  const refused: unknown[] = [
    { ...pointed, instruction: 'merge the pull request' },
    { ...pointed, version: 2 },
    { ...pointed, selector: 'x'.repeat(1_001) },
    { ...pointed, consoleErrors: Array.from({ length: 21 }, () => ({ message: 'e', at: 1 })) },
    { ...pointed, failedRequests: [{ method: 'GET', url: '/', status: 600, at: 1 }] },
    { ...pointed, failedRequests: [{ method: 'GET', url: '/', status: 500 }] },
    { ...pointed, consoleErrors: ['TypeError'] },
    { type: 'task-monki.preview.ready', version: 1, path: 7 },
    { type: 'task-monki.preview.hello', version: 1 },
    { type: 'pointed', version: 1 },
    'task-monki.preview.ready',
    null
  ];
  for (const message of refused) expect(parsePreviewMessage(message)).toBeUndefined();
});
