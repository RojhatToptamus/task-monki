import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { completeRun, createRun, openSeedContext, type SeedContext, type SeededTaskState } from '../../dev/seedData';
import type { ChatMessage } from '../../shared/chat';
import type { RunRecord } from '../../shared/contracts';
import { git } from '../git/gitCli';
import { testDirectory } from '../../testSupport/testDirectory';
import { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';
import { makeBot } from '../../testSupport/botRecords';
import { foldOldTurns } from './botFold';

const DAY = 24 * 60 * 60_000;

/** A bot whose chat has `count` turns, each in a session of its own. `asWake`: the app opened it. */
async function chatOf(count: number, asWake: (index: number) => boolean) {
  const root = await testDirectory('task-monki-bot-fold-');
  const projects = ['a', 'b'].map((name) => path.join(root, name)) as [string, string];
  for (const project of projects) {
    await fs.mkdir(project);
    await git(project, ['init', '--quiet', '--initial-branch', 'main']);
    await git(project, ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'First']);
  }
  const { ctx, persistence } = await openSeedContext({
    rootDir: root, profileRoot: path.join(root, 'profile'), repositoryPath: projects[0], secondaryRepositoryPath: projects[1],
    worktreeRoot: path.join(root, 'worktrees'), previewRoot: path.join(root, 'preview'), manifestPath: path.join(root, 'manifest.json'), envFilePath: path.join(root, 'env')
  }, 'agent');
  onTestFinished(() => persistence.close());
  const talk = await ctx.store.createTask({ title: 'Monki', prompt: 'Monki', repositoryId: ctx.repositoryId, talk: true });
  const bot = makeBot({ id: randomUUID(), taskId: talk.id });
  await persistence.bots.save('bots', bot);
  const state = { task: talk, ...await ctx.store.createIterationAndWorktree({ task: talk, worktreePath: projects[0], branchName: 'main', baseSha: ctx.baseSha, ownership: 'EXTERNAL' }) };
  const runs: RunRecord[] = [];
  for (let index = 0; index < count; index += 1) runs.push(await turn(ctx, persistence, state, index, asWake(index)));
  return { root, persistence, bot, runs, messages: () => persistence.tasks.listChatMessages(talk.id) };
}

async function turn(ctx: SeedContext, persistence: ApplicationPersistence, state: SeededTaskState, index: number, wake: boolean): Promise<RunRecord> {
  const run = await createRun(ctx, state, 'ANALYSIS', `Question ${index}`, { chatId: state.task.id });
  await persistence.tasks.updateChat(state.task.id, state.task.id, ({ messages }) => {
    const at = new Date().toISOString();
    const read = (text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
      id: randomUUID(), chatId: state.task.id, taskId: state.task.id, order: messages.length + 1, text, delivery: 'NEXT_STEP', state: 'READ', runId: run.id, sessionId: run.sessionId, createdAt: at, updatedAt: at, ...more
    });
    messages.push(read(`Question ${index}`, wake ? { wake: { notices: ['STUCK'], taskIds: [] } } : {}));
    if (index === 1) messages.push(read('And one more', { joined: true }));
  });
  await completeRun(ctx, run, `Answer ${index}`);
  return run;
}

it('keeps every word of both sides, and lets go of what weighs in turns that nothing goes on from', async () => {
  // The first six are beyond the newest forty: two wakes, one of which told something, and one turn from which a branch goes on.
  const { root, persistence, bot, runs, messages } = await chatOf(46, (index) => index === 2 || index === 3);
  await persistence.bots.save('said', { id: 'told', botId: bot.id, runId: runs[3]!.id, afterOrder: 5, at: runs[3]!.startedAt, text: 'The export is merged.' });
  await persistence.bots.log({ botId: bot.id, at: runs[0]!.startedAt, kind: 'TURN', words: 'Read storefront', runId: runs[0]!.id, steps: [] });
  const branch = await persistence.tasks.createTask({ title: 'Branch', prompt: 'Go on', repositoryId: (await persistence.tasks.snapshot()).repositories[0]!.id });
  await persistence.tasks.updateChat(branch.id, branch.id, ({ chat }) => { chat.startsFrom = { taskId: bot.taskId, chatId: bot.taskId, sessionId: runs[4]!.sessionId, runId: runs[4]!.id }; });
  const before = await messages();

  expect(await foldOldTurns(persistence, bot, Date.now() + 13 * DAY)).toBe(0);
  const later = Date.now() + 15 * DAY;
  // A fault in the middle of a session leaves that session whole.
  const cut = vi.spyOn(persistence.tasks, 'forgetTurns').mockRejectedValueOnce(new Error('The power went.'));
  await expect(foldOldTurns(persistence, bot, later)).rejects.toThrow('The power went.');
  cut.mockRestore();
  expect(await messages()).toEqual(before);
  expect((await persistence.tasks.snapshot()).runs).toHaveLength(46);
  expect(await persistence.bots.list('said')).toHaveLength(1);

  expect(await foldOldTurns(persistence, bot, later)).toBe(5);
  await persistence.close();
  const again = await ApplicationPersistence.open({ profileRoot: path.join(root, 'profile'), appVersion: 'fold-test' });
  onTestFinished(() => again.close());
  await again.tasks.init();

  const folded = new Set([0, 1, 2, 3, 5].map((index) => runs[index]!.id));
  expect(await again.tasks.listChatMessages(bot.taskId)).toEqual(before.filter((message) => !message.wake || message.runId !== runs[2]!.id));
  const said = await again.bots.list('said', { bot_id: bot.id });
  expect(said.map(({ text, afterOrder, line }) => [text, afterOrder, line])).toEqual([['Answer 0', 1, 'Read storefront'], ['Answer 1', 3, undefined], ['The export is merged.', 5, undefined], ['Answer 5', 7, undefined]]);
  const left = await again.tasks.snapshot();
  expect(left.runs.map(({ id }) => id).sort()).toEqual(runs.map(({ id }) => id).filter((id) => !folded.has(id)).sort());
  for (const records of [left.agentSessions.map(({ id }) => runs.find(({ sessionId }) => sessionId === id)?.id), left.artifacts.map(({ runId }) => runId), left.events.map(({ runId }) => runId)]) {
    expect(records.some((runId) => runId && folded.has(runId))).toBe(false);
  }
  expect(await foldOldTurns(again, bot, later)).toBe(0);
}, 60_000);
