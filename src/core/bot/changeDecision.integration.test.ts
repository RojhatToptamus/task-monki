import { afterEach, expect, it } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

it('makes another way than the bot chose the person\'s own message, once, and keeps which one it was', async () => {
  const s = await openToolKit(cleanups);
  await s.ask('Go on.', [calls('decide', { text: 'Dates stand in local time.', or: ['Dates in UTC'] })]);
  const decided = async () => (await s.bots.logPage(s.main.id)).find(({ kind }) => kind === 'DECIDED')!;
  const { seq } = await decided();
  const { operations } = s.service.bots!;
  // Two presses at once, and the same one again after an answer that was lost.
  await Promise.all([operations.changeBotDecision!({ seq, to: 'Dates in UTC' }), operations.changeBotDecision!({ seq, to: 'Dates in UTC' })]);
  await operations.changeBotDecision!({ seq, to: 'Dates in UTC' });
  const theirs = (await s.tasks.listChatMessages(s.main.taskId)).filter(({ text }) => text.includes('instead of'));
  expect(theirs).toMatchObject([{ text: 'Dates in UTC instead of “Dates stand in local time”.' }]);
  // It counts as the person's word: no wake of the app, and nobody else wrote it.
  expect([theirs[0]!.wake, theirs[0]!.fromBot]).toEqual([undefined, undefined]);
  expect(await decided()).toMatchObject({ words: 'Dates stand in local time.', changed: { to: 'Dates in UTC' } });
  await expect(operations.changeBotDecision!({ seq, to: 'Something else' })).rejects.toThrow('You changed this already.');
  await s.settled(s.main.taskId, theirs[0]!.id);
}, 90_000);
