import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTurnUnderWay } from '../../shared/chat';
import { commands, openAccessKit } from '../../testSupport/botAccessKit';
import { readLead } from './leadFacts';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const TIMEOUT = 90_000;
const QUIET_MS = 1_500;

async function kit() {
  const s = await openAccessKit(cleanups, { agents: ['codex'] });
  const running = (taskId: string) => s.until(async () => expect((await s.runs(taskId)).at(-1)?.status).toBe('RUNNING'));
  const works = async () => (await s.tasks.snapshot()).runs.filter(({ status }) => isTurnUnderWay(status)).map(({ taskId }) => taskId);
  const stage = async (taskId: string) => {
    const [all, lead, bot] = [await s.tasks.snapshot(), (await s.bots.get('leads', taskId))!, await s.bot()];
    return readLead(all, lead, bot, undefined, new Date().toISOString())!.facts;
  };
  return Object.assign(s, { running, works, stage });
}

describe('Stop all', () => {
  it('ends the right first, then every turn of the bot in whatever state it is, and nothing goes on after it', async () => {
    const s = await kit();
    const permission = await s.allow(['APPROVE', 'PUSH', 'MERGE']);
    const [works, waits, ready] = [await s.lead('Works'), await s.lead('Waits'), await s.lead('Ready')];
    const asks = await s.lead('Asks');
    await s.send(works, '[agent-test:cancel] Work.');
    await s.send(waits, '[agent-test:cancel] Work.');
    await s.send(asks, '[agent-test:question] Work.');
    await s.send(ready, '[agent-test:complete] Work.');
    await s.running(works);
    await s.running(waits);
    await s.ended(ready);
    const later = await s.service.sendChatMessage({ taskId: waits, id: randomUUID(), text: '[agent-test:complete] And this.', delivery: 'AFTER_TURN' });
    await s.bots.changeLead(ready, (lead) => ({ ...lead, deliver: { through: 'MERGE', change: 'c1', at: new Date().toISOString() } }));
    await s.service.sendChatMessage({ taskId: s.main.taskId, id: randomUUID(), text: '[agent-test:cancel] Think.', settings: { runtimeId: 'deterministic-acp', model: 'deterministic', modelProvider: 'task-monki-test' } });
    await s.running(s.main.taskId);
    // The person's own work is not the bot's.
    const own = await s.service.createTask({ title: 'My own', prompt: 'Mine.', repositoryId: s.repository.id, runtimeId: 'codex', agentSettings: { runtimeId: 'codex', model: 'deterministic', modelProvider: 'task-monki-test', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user' } });
    await s.send(own.id, '[agent-test:cancel] Mine.');
    await s.running(own.id);

    expect(await s.operations.stopAll!({ botId: s.main.id })).toEqual({ working: [] });
    expect(await s.bots.get('permissions', permission)).toMatchObject({ state: 'TAKEN_BACK' });
    expect(await s.works()).toEqual([own.id]);
    expect((await s.bots.get('leads', ready))!.deliver).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(await s.works()).toEqual([own.id]);
    expect((await s.tasks.listChatMessages(waits)).find(({ id }) => id === later.id)).toMatchObject({ state: 'WAITING', held: true });
    // Also a task whose turn was over stands as stopped, so no step of the app goes on with it.
    for (const taskId of [works, waits, asks, ready]) expect((await s.stage(taskId)).halted, taskId).toBe('STOPPED');
    expect((await s.log('STOPPED')).map(({ words, note }) => [words, note]).sort()).toEqual([['Asks', 'Stopped. You stopped everything'], ['Waits', 'Stopped. You stopped everything'], ['Works', 'Stopped. You stopped everything']]);
    // Nothing was deleted, and the person's word goes on.
    await s.send(ready, '[agent-test:answer] Go on.');
    await s.ended(ready);
    expect((await s.stage(ready)).halted).toBeUndefined();
  }, TIMEOUT);

  it('is taken back with one press: what was cut gets a word, what waited goes out, and nothing else begins', async () => {
    const s = await kit();
    const permission = await s.allow(['PUSH']);
    const [works, waits, done] = [await s.lead('Works'), await s.lead('Waits'), await s.lead('Done')];
    const tell = (taskId: string, text: string, more = {}) => s.service.sendChatMessage({ taskId, id: randomUUID(), text, ...more }, { fromBot: { botId: s.main.id, name: 'Monki', noteIds: [] } });
    for (const taskId of [works, waits]) await tell(taskId, '[agent-test:cancel] Work.');
    await tell(done, '[agent-test:answer] Say it.');
    for (const taskId of [works, waits]) await s.running(taskId);
    await s.ended(done);
    const later = await tell(waits, '[agent-test:answer] And this.', { delivery: 'AFTER_TURN' });
    await s.operations.stopAll!({ botId: s.main.id });
    const rows = async () => (await s.operations.getBot!({ botId: s.main.id }))!.work.now.map(({ title, stage }) => [title, stage]).sort();
    await s.until(async () => expect(await rows()).toEqual([['Done', 'STOPPED'], ['Waits', 'STOPPED'], ['Works', 'STOPPED']]));

    for (let press = 0; press < 2; press += 1) await s.operations.continueStopped!({ botId: s.main.id });
    const messages = (taskId: string) => s.tasks.listChatMessages(taskId);
    const words = async (taskId: string) => (await messages(taskId)).filter(({ text }) => text === 'Continue').length;
    expect([await words(works), await words(waits), await words(done)]).toEqual([1, 0, 0]);
    expect((await messages(waits)).find(({ id }) => id === later.id)).not.toHaveProperty('held');
    await s.until(async () => expect((await rows()).flat()).not.toContain('STOPPED'));
    // A right that ended with the stop is given anew or not at all.
    expect(await s.bots.get('permissions', permission)).toMatchObject({ state: 'TAKEN_BACK' });
  }, TIMEOUT);

  it('ends an agent that does not answer', async () => {
    const s = await kit();
    const taskId = await s.lead('Deaf');
    await s.send(taskId, '[agent-test:cancel] [agent-test:deaf] Work.');
    await s.running(taskId);
    expect(await s.operations.stopAll!({ botId: s.main.id })).toEqual({ working: [] });
    expect(await s.works()).toEqual([]);
  }, TIMEOUT);

  it('leaves an agent alone that runs a chat of the person too, and names its task', async () => {
    const s = await kit();
    const own = await s.service.createTask({ title: 'My own', prompt: 'Mine.', repositoryId: s.repository.id, runtimeId: 'codex', agentSettings: { runtimeId: 'codex', model: 'deterministic', modelProvider: 'task-monki-test', sandbox: 'DANGER_FULL_ACCESS', networkAccess: true, approvalPolicy: 'on-request', approvalsReviewer: 'user' } });
    await s.send(own.id, '[agent-test:cancel] Mine.');
    await s.running(own.id);
    const taskId = await s.lead('Deaf', { agent: 'codex' });
    await s.send(taskId, '[agent-test:cancel] [agent-test:deaf] Work.');
    await s.running(taskId);
    const [mine, deaf] = [(await s.runs(own.id))[0]!, (await s.runs(taskId))[0]!];
    expect(deaf.serverInstanceId).toBe(mine.serverInstanceId);
    const forced = vi.spyOn(s.service, 'stopChat');
    await s.operations.stopAll!({ botId: s.main.id });
    expect(forced.mock.calls.filter(([{ force }]) => force)).toEqual([]);
  }, TIMEOUT);

  it('ends a turn that waits for a yes, and gives none', async () => {
    const s = await kit();
    const taskId = await s.lead('Waits for a yes');
    await s.send(taskId, `Work. ${commands({ command: 'npm install' })}`);
    await s.asks(taskId);
    expect(await s.operations.stopAll!({ botId: s.main.id })).toEqual({ working: [] });
    expect((await s.ran()).filter(({ event }) => event === 'command')).toEqual([]);
    expect(await s.bots.list('questions', { state: 'OPEN' })).toEqual([]);
  }, TIMEOUT);
});
