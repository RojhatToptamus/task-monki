import { afterEach, describe, expect, it } from 'vitest';
import { openToolKit } from '../../testSupport/botToolKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

/** A person whose tasks are older than their bot, right after they got started. */
async function started(titles: readonly string[]) {
  const s = await openToolKit(cleanups);
  await s.bots.change(s.main.id, (bot) => ({ ...bot, state: 'NEW' }));
  const tasks = [];
  for (const title of titles) tasks.push(await s.service.createTask({ title, prompt: `${title}.`, repositoryId: s.repository.id, agentSettings: s.SETTINGS }));
  const { operations } = s.service.bots!;
  await operations.beginBot!({ botId: s.main.id, noteIds: [] });
  return { s, tasks, operations, question: async () => (await s.bots.list('questions', { bot_id: s.main.id }))[0] };
}

describe('the open tasks of a person who gets started', () => {
  it('go to the bot only as far as the person says, and nothing about them changes', async () => {
    const { s, tasks, operations, question } = await started(['Export orders', 'Address form', 'Landing page']);
    const asked = (await question())!;
    expect(asked).toMatchObject({ words: 'Should I look after the three that are open?', answers: ['Yes, all three', 'Leave them'], state: 'OPEN' });
    expect(await s.bots.list('leads')).toEqual([]);

    const before = await s.tasks.snapshot();
    const chosen = [tasks[0]!.id, tasks[2]!.id];
    // The same press twice is one answer.
    await Promise.all([operations.answerBotQuestion!({ id: asked.id, index: 0, taskIds: chosen }), operations.answerBotQuestion!({ id: asked.id, index: 0, taskIds: chosen })]);
    expect((await s.bots.list('leads')).map(({ taskId, state }) => [taskId, state]).sort()).toEqual(chosen.map((id) => [id, 'LEADS']).sort());
    const told = (await s.tasks.listChatMessages(s.main.taskId)).filter(({ wake }) => wake?.taskIds.length);
    expect(told).toHaveLength(1);
    expect(told[0]!.wake).toMatchObject({ taskIds: expect.arrayContaining(chosen), notices: [expect.stringContaining('Start nothing in them now')] });
    await s.settled(s.main.taskId, told[0]!.id);
    const after = await s.tasks.snapshot();
    for (const { id } of tasks) {
      expect(after.runs.filter((run) => run.taskId === id)).toEqual([]);
      expect(after.tasks.find((task) => task.id === id)!.agentSettings).toEqual(before.tasks.find((task) => task.id === id)!.agentSettings);
    }
  }, 90_000);

  it('stay the person’s own where they say so, and without one there is no question', async () => {
    const { s, operations, question } = await started(['Export orders']);
    await operations.answerBotQuestion!({ id: (await question())!.id, index: 1 });
    expect(await s.bots.list('leads')).toEqual([]);
    expect((await s.tasks.listChatMessages(s.main.taskId)).filter((message) => !message.wake)).toEqual([]);
    expect(await (await started([])).question()).toBeUndefined();
  }, 90_000);
});
