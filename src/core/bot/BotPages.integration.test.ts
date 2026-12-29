import { afterEach, expect, it, vi } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

// Catches a bot that says "New" in the list after each piece of work that it did in silence.
it('has something new for the person once it told or answered them, and not after work in silence', async () => {
  const s = await openToolKit(cleanups);
  const isNew = async () => (await s.service.bots!.operations.listBots!())!.find(({ id }) => id === s.main.id)!.unread;
  await s.wake('A task moved on.', []);
  expect(await isNew()).toBe(false);
  await s.wake('A task is done.', [calls('tell_person', { about: 'RESULT', text: 'The export is ready.' })]);
  expect(await isNew()).toBe(true);
  await s.service.updateChat({ taskId: s.main.taskId, read: true });
  expect(await isNew()).toBe(false);
  await s.ask('And now?', []);
  await vi.waitFor(async () => expect(await isNew()).toBe(true), s.WAIT);
}, 90_000);
