import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { calls, openToolKit } from '../../testSupport/botToolKit';
import { git } from '../git/gitCli';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

it('finds what was said, a note and a file of the default branch, and no file that can hold a secret', async () => {
  const s = await openToolKit(cleanups);
  const folder = s.repository.path;
  await fs.mkdir(path.join(folder, 'src'), { recursive: true });
  for (const file of ['src/refund.ts', 'src/refundTotals.test.ts', '.env.refund']) await fs.writeFile(path.join(folder, file), 'export {};\n');
  await git(folder, ['add', '-A', '-f']);
  await git(folder, ['commit', '-qm', 'Add refunds']);
  await fs.writeFile(path.join(folder, 'src/refundDraft.ts'), 'export {};\n');
  const { operations } = s.service.bots!;
  await operations.saveBotNote!({ scope: 'PROJECT', repositoryId: s.repository.id, text: 'Show refunds with a minus' });
  await s.ask('Refunds are always negative.', []);
  const { task } = await s.led('Export orders');
  await s.wake('News.', [calls('tell_person', { about: 'RESULT', text: `Both are **ready**.\n\n- [[task:t1]] shows each refund in its own row, ${'as you asked for it '.repeat(8)}` })]);

  const found = await operations.findInBots!({ words: 'refund' });
  expect(found.said.find(({ messageId }) => messageId)).toMatchObject({ botId: s.main.id, messageId: expect.any(String), text: expect.stringContaining('Refunds are always negative.') });
  // What the bot said is found as the person reads it: one line of it, with the name of the task and no mark.
  expect(found.said.find(({ messageId }) => !messageId)!.text).toMatch(new RegExp(`^${task.title} shows each refund in its own row, as you.*…$`, 'u'));
  expect(found.notes.map(({ text }) => text)).toEqual(['Show refunds with a minus']);
  expect(found.files.map((file) => file.path)).toEqual(['src/refund.ts', 'src/refundTotals.test.ts']);

  // The names are read again once the branch moved.
  await git(folder, ['add', '-A']);
  await git(folder, ['commit', '-qm', 'Add a draft']);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
  expect((await operations.findInBots!({ words: 'refund draft' })).files.map((file) => file.path)).toEqual(['src/refundDraft.ts']);
}, 90_000);
