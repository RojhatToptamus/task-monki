import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotAct } from '../../shared/bot';
import { mayAct } from '../../shared/botRights';
import { BOTS_OPERATIONS } from '../../shared/host/operations/bots';
import { commands, openAccessKit } from '../../testSupport/botAccessKit';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 60_000);

const TIMEOUT = 90_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ALL: BotAct[] = ['APPROVE', 'PUSH', 'MERGE'];

/** A kit with the clock of the computer in the test's hand. Timers run on, as after a sleep. */
async function kit(options: Parameters<typeof openAccessKit>[1] = {}) {
  const s = await openAccessKit(cleanups, options);
  const clock = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });
  /** What the next turn of a task would get: the one way in which each part asks. */
  const holds = async (taskId: string) => {
    await s.send(taskId, '[agent-test:complete] Work.');
    const run = await s.ended(taskId);
    const { blocks } = (await s.ran()).filter(({ event }) => event === 'turn').at(-1)!;
    return run.status === 'COMPLETED' && blocks.join('\n').includes('the person is not asked to approve');
  };
  const last = async () => (await s.bots.list('permissions')).at(-1)!;
  return Object.assign(s, { clock, holds, last });
}

describe('a permission', () => {
  it('is asked for with the choices of the last time, and nothing holds before the press', async () => {
    const s = await kit();
    await s.operations.askForAway!({ botId: s.main.id });
    await s.operations.askForAway!({ botId: s.main.id });
    expect(await s.bots.list('permissions')).toMatchObject([{ state: 'ASKED', repositoryIds: [s.repository.id], acts: ['APPROVE'] }]);
    const taskId = await s.lead('Work');
    expect(await s.holds(taskId)).toBe(false);
    const asked = await s.last();
    // "Nothing" closes the card.
    await s.operations.takeBackBotPermission!({ id: asked.id });
    expect(await s.last()).toMatchObject({ state: 'REFUSED' });

    const endsAt = new Date(Date.now() + 5 * HOUR);
    const id = await s.allow(['APPROVE'], 5 * HOUR);
    await s.operations.takeBackBotPermission!({ id });
    await s.operations.askForAway!({ botId: s.main.id });
    const again = new Date((await s.last()).endsAt!);
    expect([again.getHours(), again.getMinutes()]).toEqual([endsAt.getHours(), endsAt.getMinutes()]);
    expect(again.getTime()).toBeGreaterThan(Date.now());
  }, TIMEOUT);

  it('is asked for on the page also while another one holds, and no longer once the person was away', async () => {
    const s = await kit();
    await s.allow(['APPROVE'], 2 * HOUR);
    const { id } = await s.last();
    const page = async () => (await s.operations.getBot!({ botId: s.main.id }))!;
    await s.operations.askForAway!({ botId: s.main.id });
    const { asks, permission, away } = await page();
    expect([permission?.id, asks?.state, away?.acts.length]).toEqual([id, 'ASKED', expect.any(Number)]);
    // The next morning the person comes back to what happened, and not to a card for the night before.
    s.clock(5 * HOUR);
    expect((await page()).asks).toBeUndefined();
    await expect(s.operations.giveBotPermission!({ id: asks!.id, acts: ['APPROVE'], repositoryIds: [s.repository.id], endsAt: new Date(Date.now() + HOUR).toISOString() })).rejects.toThrow('This card is not open any more.');
    // Who goes away again gets a new one.
    await s.operations.askForAway!({ botId: s.main.id });
    expect((await page()).asks?.id).not.toBe(asks!.id);
    expect((await page()).asks?.state).toBe('ASKED');
  }, TIMEOUT);

  it('gives exactly what the card said, for 72 hours at most, to one bot and its projects', async () => {
    const s = await kit();
    await s.operations.askForAway!({ botId: s.main.id });
    const { id } = await s.last();
    const give = (change: object) => s.operations.giveBotPermission!({ id, acts: ALL, repositoryIds: [s.repository.id], endsAt: new Date(Date.now() + HOUR).toISOString(), ...change });
    await expect(give({ id: 'permission-of-nobody' })).rejects.toThrow('This card is not open any more.');
    await expect(give({ acts: [] })).rejects.toThrow('Choose what the bot may do.');
    await expect(give({ repositoryIds: ['project-of-nobody'] })).rejects.toThrow('Choose one of the bot’s projects.');
    await expect(give({ endsAt: new Date(Date.now() - 1).toISOString() })).rejects.toThrow('This time is over.');
    await expect(give({ endsAt: new Date(Date.now() + 73 * HOUR).toISOString() })).rejects.toThrow('A permission lasts 72 hours at most.');
    expect((await s.last()).state).toBe('ASKED');
    const endsAt = new Date(Date.now() + HOUR).toISOString();
    await give({ endsAt });
    // The answer was lost, and the page sends the same press again.
    await give({ endsAt });
    await expect(give({ endsAt, acts: ['MERGE'] })).rejects.toThrow('This card is not open any more.');
    expect(await s.bots.list('permissions', { state: 'GIVEN' })).toMatchObject([{ id, acts: ALL, endsAt }]);
    expect((await s.log('PERMISSION')).map(({ note }) => note)).toEqual(['approve commands, push, merge, repository']);
    // One holds at a time.
    const next = await s.allow(['PUSH']);
    expect(await s.bots.list('permissions', { state: 'GIVEN' })).toMatchObject([{ id: next }]);
  }, TIMEOUT);

  it('ends at its time, also over a sleep, and with an app that was away', async () => {
    const s = await kit();
    const taskId = await s.lead('Work');
    await s.allow(['APPROVE'], 5 * MINUTE);
    expect(await s.holds(taskId)).toBe(true);
    s.clock(5 * MINUTE + 1_000);
    expect(await s.holds(taskId)).toBe(false);
    expect(await s.last()).toMatchObject({ state: 'ENDED', endedBecause: 'TIME' });
    vi.useRealTimers();

    // The computer slept: its clock jumped, and no timer of the app ran in between.
    await s.allow(['APPROVE'], 5 * HOUR);
    s.clock(11 * MINUTE);
    expect(await s.holds(taskId)).toBe(false);
    expect(await s.last()).toMatchObject({ state: 'ENDED', endedBecause: 'SLEPT' });
  }, TIMEOUT);

  it('outlives a restart of seconds, and neither eleven minutes away nor a restored profile', async () => {
    const s = await kit();
    const profile = path.join(s.environment.root, 'profile');
    await s.allow(['APPROVE'], 5 * HOUR);
    await s.restart(() => fs.cp(profile, `${profile}-backup`, { recursive: true }));
    expect(await s.last()).toMatchObject({ state: 'GIVEN' });
    await s.restart(async () => { s.clock(11 * MINUTE); });
    expect(await s.last()).toMatchObject({ state: 'ENDED', endedBecause: 'APP_CLOSED' });
    await s.restart(async () => {
      await fs.rm(profile, { recursive: true });
      await fs.rename(`${profile}-backup`, profile);
    });
    expect(await s.last()).toMatchObject({ state: 'ENDED', endedBecause: 'APP_CLOSED' });
  }, TIMEOUT);

  it('ends with End now and with the bot, and counts in no other project', async () => {
    const s = await kit();
    const taskId = await s.lead('Work');
    const id = await s.allow();
    await s.operations.takeBackBotPermission!({ id });
    await s.operations.takeBackBotPermission!({ id });
    expect(await s.holds(taskId)).toBe(false);
    expect((await s.log('PERMISSION')).map(({ words }) => words)).toEqual([expect.stringMatching(/^Allowed until /u), 'You ended the permission']);

    await s.allow();
    await s.operations.updateBot!({ botId: s.main.id, state: 'OFF' });
    expect(await s.holds(taskId)).toBe(false);
    expect(await s.last()).toMatchObject({ state: 'ENDED', endedBecause: 'BOT_OFF' });
    await expect(s.operations.askForAway!({ botId: s.main.id })).rejects.toThrow('Monki is off.');
  }, TIMEOUT);
});

it('keeps the computer awake while work can go on without the person, and lets it sleep otherwise', async () => {
  const awake: boolean[] = [];
  const s = await kit({ keepAwake: (on) => awake.push(on) });
  // Nothing is there to go on.
  const first = await s.allow();
  expect(awake).toEqual([]);
  await s.operations.takeBackBotPermission!({ id: first });
  const taskId = await s.lead('Work');
  await s.send(taskId, '[agent-test:question] Work.');
  await s.asks(taskId);
  // An agent that asks works no more, but its bot can answer it.
  await s.until(async () => expect(awake.at(-1)).toBe(false));
  const second = await s.allow();
  expect(awake.at(-1)).toBe(true);
  await s.operations.takeBackBotPermission!({ id: second });
  expect(awake.at(-1)).toBe(false);
}, TIMEOUT);

describe('a lasting right', () => {
  it('never holds merging, whatever a card or a record says', async () => {
    const s = await kit();
    expect(() => BOTS_OPERATIONS.updateBot.parse({ botId: 'bot-1', always: ['MERGE'] })).toThrow();
    const at = new Date().toISOString();
    const card = { id: 'card-1', botId: s.main.id, waits: [], kind: 'STEP' as const, words: 'Merge?', answers: ['Not now', 'Always merge', 'Merge'], about: { step: { taskId: 'task-1', act: 'MERGE' as const } }, state: 'OPEN' as const, createdAt: at, updatedAt: at };
    await s.bots.save('questions', card);
    await expect(s.operations.answerBotQuestion!({ id: card.id, index: 1 })).rejects.toThrow('Merging always asks, or ends at a time.');
    const bot = await s.bot();
    expect(bot.always).toEqual([]);
    expect(mayAct(bot, undefined, 'MERGE', s.repository.id, at)).toBe(false);
  }, TIMEOUT);

  it('never comes with the answer to a question of the bot, whatever its buttons say', async () => {
    const s = await kit();
    const at = new Date().toISOString();
    const step = { taskId: 'task-1', act: 'PUSH' as const };
    await s.bots.save('questions', { id: 'question-1', botId: s.main.id, waits: [], kind: 'QUESTION', words: 'Push it?', answers: ['Not now', 'Always push', 'Push'], about: { step }, state: 'OPEN', createdAt: at, updatedAt: at });
    await s.operations.answerBotQuestion!({ id: 'question-1', index: 1 });
    expect(await s.bot()).toMatchObject({ access: 'ASK', always: [] });
    expect(await s.bots.list('permissions')).toEqual([]);
  }, TIMEOUT);

  it('comes with the card of the first step, and Not now gives nothing', async () => {
    const s = await kit();
    const taskId = await s.lead('Work');
    await s.send(taskId, `Work. ${commands({ command: 'npm install' })}`);
    await s.until(async () => expect(await s.bots.list('questions', { state: 'OPEN' })).toHaveLength(1));
    const [card] = await s.bots.list('questions', { state: 'OPEN' });
    await s.operations.answerBotQuestion!({ id: card!.id, index: 0 });
    expect(await s.bot()).toMatchObject({ access: 'ASK', always: [] });
    // The agent waits for the person in its task, as without a bot.
    expect((await s.asks(taskId)).status).toBe('PENDING');
  }, TIMEOUT);
});

it('every press that gives a right counts from the page of this computer alone', () => {
  for (const name of ['giveBotPermission', 'answerBotQuestion', 'allowRefused', 'updateBot', 'mergeReady'] as const) expect(BOTS_OPERATIONS[name].needsScreen({} as never), name).toBe(true);
});
