import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeLead, makePermission, minutes, NOW } from '../../testSupport/botRecords';
import { deterministicAcpEnvironment } from '../../testSupport/deterministicAcpHost';
import { openBotHost } from '../../testSupport/deterministicBotHost';
import { addBot } from './addBot';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const TRIAGE = { name: 'Issues', character: 'triage' as const, purpose: 'Read new issues every morning.' };

async function host() {
  const environment = await deterministicAcpEnvironment();
  const { service, persistence, close } = await openBotHost(environment);
  cleanups.push(close);
  const { bots } = persistence;
  const { createBot, deleteBot, updateBot } = service.bots!.operations;
  /** A task that the bot leads, with an open question about it, a right and a promise. */
  const work = async (botId: string) => {
    const repository = await service.addRepository(environment.repository);
    const task = await service.createTask({ title: 'Export orders', prompt: 'Export.', repositoryId: repository.id });
    await bots.save('leads', makeLead({ taskId: task.id, botId, startMessageId: randomUUID() }));
    const question = { id: randomUUID(), botId, taskId: task.id, waits: [], kind: 'QUESTION' as const, words: 'Which date?', answers: [], state: 'OPEN' as const, createdAt: NOW, updatedAt: NOW };
    const permission = makePermission({ id: randomUUID(), botId, repositoryIds: [repository.id] });
    await bots.save('questions', question);
    await bots.save('permissions', permission);
    await bots.save('promises', { id: randomUUID(), botId, words: 'Look again', dueAt: minutes(60), state: 'OPEN', createdAt: NOW, updatedAt: NOW });
    await bots.save('notes', { id: randomUUID(), scope: 'PERSON', text: 'No tiny gray text', source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', givenTo: 0, createdAt: NOW, updatedAt: NOW });
    return { task, question, permission };
  };
  const add = (name: string) => addBot(persistence, async () => (await persistence.tasks.snapshot()).repositories.find(({ noProject }) => noProject)!, { ...TRIAGE, name, main: false, state: 'NEW' });
  return { service, bots, add, tasks: persistence.tasks, createBot: createBot!, deleteBot: deleteBot!, updateBot: updateBot!, work };
}

describe('the bots of a person', () => {
  it('begin with a purpose and without a right, in a chat of their own, and do its work first', async () => {
    const s = await host();
    const { botId } = await s.createBot(TRIAGE);
    const [main, bot] = await s.bots.bots();
    expect(bot).toMatchObject({ ...TRIAGE, id: botId, main: false, state: 'ON', always: [], access: 'ASK' });
    expect(bot!.taskId).not.toBe(main!.taskId);
    const { task, chatMessages } = await s.service.getTaskDetail(bot!.taskId);
    expect([task.kind, task.botId, task.title]).toEqual(['TALK', botId, 'Issues']);
    expect(chatMessages[0]?.wake?.notices[0]).toContain('your purpose says what for');

    // The others only fill the places. Each would start an agent that nobody waits for.
    for (let more = 0; more < 3; more += 1) await s.add(`Bot ${more}`);
    const talks = async () => (await s.tasks.snapshot()).tasks.filter(({ kind }) => kind === 'TALK').length;
    await expect(s.createBot(TRIAGE)).rejects.toThrow('You can have 5 bots');
    expect(await talks()).toBe(5);
  });

  it('lose every right and question as one is turned off, and keep the rest', async () => {
    const s = await host();
    const { botId } = await s.createBot(TRIAGE);
    const { question, permission } = await s.work(botId);
    await s.updateBot({ botId, state: 'OFF' });
    expect(await s.bots.get('permissions', permission.id)).toMatchObject({ state: 'ENDED', endedBecause: 'BOT_OFF' });
    expect(await s.bots.get('questions', question.id)).toMatchObject({ state: 'WITHDRAWN' });
    expect(await s.bots.list('promises', { bot_id: botId })).toMatchObject([{ state: 'OPEN' }]);
  });

  it('go with their chat, goals and promises in the middle of a turn, and leave the tasks and notes to the person', async () => {
    const s = await host();
    const { botId } = await s.createBot(TRIAGE);
    const bot = (await s.bots.bots()).find(({ id }) => id === botId)!;
    const { task } = await s.work(botId);
    const { id } = await s.service.sendChatMessage({ taskId: bot.taskId, id: randomUUID(), text: '[agent-test:cancel] Think.' });
    await vi.waitFor(async () => {
      const { chatMessages, runs } = await s.service.getTaskDetail(bot.taskId);
      expect(runs.find((run) => run.id === chatMessages.find((message) => message.id === id)?.runId)?.status).toBe('RUNNING');
    }, { timeout: 30_000, interval: 25 });

    await s.deleteBot({ botId });
    expect((await s.bots.bots()).map(({ main }) => main)).toEqual([true]);
    const left = await s.tasks.snapshot();
    expect(left.tasks.some(({ id: taskId }) => taskId === bot.taskId)).toBe(false);
    expect(left.tasks.find(({ id: taskId }) => taskId === task.id)?.workflowPhase).toBe(task.workflowPhase);
    for (const kind of ['leads', 'questions', 'permissions', 'promises'] as const) expect(await s.bots.list(kind), kind).toEqual([]);
    expect(await s.bots.list('notes')).toHaveLength(1);
    // The same press a second time changes nothing.
    await s.deleteBot({ botId });
  }, 60_000);

  it('keep the main one, which can only be turned off', async () => {
    const s = await host();
    const main = (await s.bots.bots())[0]!;
    await expect(s.deleteBot({ botId: main.id })).rejects.toThrow('Monki stays. You can turn it off.');
    await expect(s.service.deleteTask({ taskId: main.taskId })).rejects.toThrow('This chat belongs to a bot');
    expect((await s.bots.bots())[0]?.state).toBe('NEW');
  });
});
