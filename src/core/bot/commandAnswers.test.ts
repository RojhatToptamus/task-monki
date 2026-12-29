import { expect, it } from 'vitest';
import { mayBeReviewed } from './commandAnswers';

it('lets a second agent decide only outside of a sandbox and in work that words of the person began', () => {
  const [open, sandboxed] = [{ sandbox: 'DANGER_FULL_ACCESS' as const }, { sandbox: 'WORKSPACE_WRITE' as const }];
  const lead = { taskId: 'task-1', startMessageId: 'message-1' };
  const source = { remoteSource: { kind: 'ISSUE' } } as unknown as Parameters<typeof mayBeReviewed>[1];
  expect(mayBeReviewed({ ...lead, asked: ['words'] }, {}, open)).toBe(true);
  // A task that the person handed over began with their own message.
  expect(mayBeReviewed({ ...lead, startMessageId: 'task-1' }, {}, open)).toBe(true);
  expect(mayBeReviewed({ ...lead, asked: ['words'] }, {}, sandboxed)).toBe(false);
  expect(mayBeReviewed(lead, {}, open)).toBe(false);
  // Anybody can write an issue, also one that the person asked to work on.
  expect(mayBeReviewed({ ...lead, asked: ['words'] }, source, open)).toBe(false);
  expect(mayBeReviewed({ ...lead, startMessageId: 'task-1' }, source, open)).toBe(false);
  // Later words can bring them too.
  expect(mayBeReviewed({ ...lead, asked: ['words'], strangers: true }, {}, open)).toBe(false);
});
