import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeBot, makeLead, makePermission, minutes, NOW } from '../../testSupport/botRecords';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import { testDirectory } from '../../testSupport/testDirectory';
import { BOT_LIMITS, type Bot, type BotGoal, type BotLead, type BotNote, type BotPromise, type BotQuestion, type BotRule } from '../../shared/bot';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';

let root: string;
let persistence: ApplicationPersistence;
let repositoryId: string;
let bot: Bot;

const task = (title: string, talk = false) => persistence.tasks.createTask({ title, prompt: title, repositoryId, talk });
const open = async () => {
  persistence = await openTestPersistence(path.join(root, 'profile'));
  await persistence.tasks.init();
};

beforeEach(async () => {
  root = await testDirectory('task-monki-bot-store-');
  await open();
  repositoryId = (await addTestRepository(persistence.tasks, path.join(root, 'project'))).id;
  bot = makeBot({ id: randomUUID(), taskId: (await task('Monki', true)).id });
  await persistence.bots.save('bots', bot);
});

const note = (text: string, more: Partial<BotNote> = {}): BotNote => ({ id: randomUUID(), scope: 'PERSON', text, source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', givenTo: 0, createdAt: NOW, updatedAt: NOW, ...more });
const goal = (more: Partial<BotGoal> = {}): BotGoal => ({
  id: randomUUID(), botId: bot.id, title: 'Fast receipt', good: 'It opens in a second.', repositoryId, looks: 'CHANGES', then: 'PROPOSE', ends: false, measure: { kind: 'PAGE', path: '/receipt' },
  target: { is: 'UNDER', value: 1.5 }, values: [{ at: NOW, value: 2.6, tip: 'abc' }], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', refused: 0, results: [], createdAt: NOW, updatedAt: NOW, ...more
});
const question = (more: Partial<BotQuestion> = {}): BotQuestion => ({
  id: randomUUID(), botId: bot.id, waits: [], kind: 'QUESTION', words: 'How should refunds show up?', answers: ['Negative', 'Left out'], proposal: 0,
  then: [{ do: 'WRITE', message: 'Use negative amounts.' }, { do: 'GIVE', use: { agent: 'grok' }, handover: 'Leave them out.' }], state: 'OPEN', createdAt: NOW, updatedAt: NOW, ...more
});
const promise = (more: Partial<BotPromise> = {}): BotPromise => ({ id: randomUUID(), botId: bot.id, words: 'Look at the export', dueAt: minutes(60), every: 'WORKDAY', state: 'OPEN', createdAt: NOW, updatedAt: NOW, ...more });
const rule = (more: Partial<BotRule> = {}): BotRule => ({ id: randomUUID(), kind: 'Interface', use: { agent: 'claude', model: 'opus' }, backup: [{ agent: 'codex' }], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', createdAt: NOW, updatedAt: NOW, ...more });

describe('the records of the bots', () => {
  it('come back from the database as they were stored', async () => {
    const { bots } = persistence;
    const led = await task('Export orders');
    const records = {
      goals: goal(), notes: note('No tiny gray text', { source: { kind: 'SAID', quote: 'no tiny gray text', messageId: 'm', taskId: 't', at: NOW } }), rules: rule({ botId: bot.id }),
      questions: question({ taskId: led.id }), promises: promise(), permissions: makePermission({ id: randomUUID(), botId: bot.id, repositoryIds: [repositoryId] })
    };
    for (const [kind, record] of Object.entries(records)) await bots.save(kind as 'goals', record as BotGoal);
    const lead = makeLead({
      taskId: led.id, botId: bot.id, goalId: records.goals.id, looks: [{ path: '/', change: 'c1', at: NOW, status: 200, pictures: ['p1'] }],
      seen: { asks: [], approvals: [], refused: ['npm publish'], conflicts: [], phase: 'REVIEW', run: { id: 'run-1', status: 'COMPLETED', files: 2, startedAt: NOW, commandsMs: 5, step: { key: 'k', times: 1, since: NOW, command: false } } }
    });
    await bots.save('leads', lead);
    await persistence.close();
    await open();

    expect(await persistence.bots.bots()).toEqual([bot]);
    for (const [kind, record] of Object.entries(records)) expect(await persistence.bots.list(kind as 'goals'), kind).toEqual([record]);
    expect(await persistence.bots.get('leads', led.id)).toEqual(lead);
    // A changed record takes the place of the old one.
    await persistence.bots.save('leads', { ...lead, state: 'ENDED' });
    expect(await persistence.bots.list('leads', { bot_id: bot.id, state: 'LEADS' })).toEqual([]);
  });

  it('are refused where they are no such record, and nothing is stored', async () => {
    const { bots } = persistence;
    const wrong: Array<Promise<void>> = [
      bots.save('bots', { ...bot, access: 'FULL' as never }), bots.save('bots', { ...bot, always: ['MERGE' as never] }), bots.save('notes', note('two\nlines')),
      bots.save('notes', note('For a project', { scope: 'PROJECT' })), bots.save('goals', { ...goal(), color: 'red' } as never), bots.save('permissions', makePermission({ botId: bot.id, endsAt: undefined }))
    ];
    for (const result of await Promise.allSettled(wrong)) expect(result.status).toBe('rejected');
    expect([await bots.list('notes'), await bots.list('goals'), await bots.list('permissions'), await bots.bots()]).toEqual([[], [], [], [bot]]);
  });

  it('hold the rules that no code may get around: one main bot, one lead for each task, one given permission', async () => {
    const { bots } = persistence;
    const second = makeBot({ id: randomUUID(), main: false, name: 'Factory', character: 'factory', taskId: (await task('Factory', true)).id });
    await expect(bots.save('bots', { ...second, main: true })).rejects.toMatchObject({ kind: 'CONSTRAINT' });
    await bots.save('bots', second);
    const led = await task('Export orders');
    await bots.save('leads', makeLead({ taskId: led.id, botId: bot.id }));
    await bots.save('leads', makeLead({ taskId: led.id, botId: second.id }));
    expect((await bots.list('leads')).map(({ botId }) => botId)).toEqual([second.id]);
    await bots.save('permissions', makePermission({ id: 'p1', botId: bot.id }));
    await expect(bots.save('permissions', makePermission({ id: 'p2', botId: bot.id }))).rejects.toMatchObject({ kind: 'CONSTRAINT' });
    await expect(persistence.database.write((transaction) => transaction.run('DELETE FROM tasks WHERE id = ?', [bot.taskId]))).rejects.toMatchObject({ kind: 'CONSTRAINT' });
  });

  it('go with their task, and a task that waited for it still says for which', async () => {
    const { bots } = persistence;
    const [first, second] = [await task('First'), await task('Second')];
    const waiting = makeLead({ taskId: second.id, botId: bot.id, afterTaskId: first.id });
    await bots.save('leads', makeLead({ taskId: first.id, botId: bot.id }));
    await bots.save('leads', waiting);
    await bots.save('questions', question({ taskId: first.id }));
    await persistence.tasks.deleteTask(first.id);
    expect(await bots.list('leads')).toEqual([waiting]);
    expect(await bots.list('questions')).toEqual([]);
    await bots.save('leads', { ...waiting, told: 1 });
    expect(await bots.get('leads', second.id)).toEqual({ ...waiting, told: 1 });
  });

  it('stop at their limits, where a change of one that stands is no new one', async () => {
    const { bots } = persistence;
    const noticed = (index: number) => note(`Fact ${index}`, { scope: 'PROJECT', repositoryId, source: { kind: 'NOTICED', at: NOW } });
    const fill: Array<[number, (index: number) => Promise<void>, string]> = [
      [BOT_LIMITS.notesAboutPerson, (index) => bots.save('notes', note(`Note ${index}`)), 'too many notes'], [BOT_LIMITS.noticedOfProject, (index) => bots.save('notes', noticed(index)), 'too many noticed facts'],
      [BOT_LIMITS.rules, () => bots.save('rules', rule()), '20 rules at most'], [BOT_LIMITS.goals, () => bots.save('goals', goal()), '10 goals at most. Pause or end one'],
      [BOT_LIMITS.openQuestions, () => bots.save('questions', question()), '5 open questions'], [BOT_LIMITS.openPromises, () => bots.save('promises', promise()), '20 open promises']
    ];
    for (const [most, add, words] of fill) {
      for (let index = 0; index < most; index += 1) await add(index);
      await expect(add(most), words).rejects.toThrow(words);
    }
    const [one] = await bots.list('goals');
    await bots.save('goals', { ...one!, state: 'PAUSED' });
    await bots.save('goals', goal());
    await expect(bots.save('notes', note('NOTE 3', { scope: 'PERSON' }))).rejects.toThrow('This is noted already');
    await bots.save('notes', note('For the project', { scope: 'PROJECT', repositoryId }));
  });

  it('keep the newest rows of what happened, turns apart from the rest', async () => {
    const { bots } = persistence;
    const row = (kind: 'TURN' | 'NOTE', words: string) => ({ botId: bot.id, at: NOW, kind, words });
    await persistence.database.write(async () => {
      await bots.log(row('NOTE', 'the first'));
      for (let index = 0; index < BOT_LIMITS.logTurns + 5; index += 1) await bots.log({ ...row('TURN', `turn ${index}`), runId: `run-${index}`, steps: [] });
    });
    const count = await persistence.database.read((reader) => reader.all<{ kind: string; many: number }>('SELECT kind, count(*) AS many FROM bot_log GROUP BY kind ORDER BY kind'));
    expect(count.map(({ kind, many }) => [kind, Number(many)])).toEqual([['NOTE', 1], ['TURN', BOT_LIMITS.logTurns]]);
    const page = await bots.logPage(bot.id);
    expect([page.length, page[0]!.words]).toEqual([100, `turn ${BOT_LIMITS.logTurns + 4}`]);
    expect((await bots.logPage(bot.id, page.at(-1)!.seq))[0]!.seq).toBe(page.at(-1)!.seq - 1);
    expect(await bots.turnEntry(bot.id, 'run-9')).toMatchObject({ words: 'turn 9' });
  });
});

describe('a record that cannot be read', () => {
  const damage = async (sql: string) => {
    await persistence.close();
    const database = new DatabaseSync(path.join(root, 'profile', 'storage', 'task-monki.sqlite3'));
    database.exec(sql);
    database.close();
    await open();
  };

  it('turns its bot off and leaves the other bot, the tasks and the app as they were', async () => {
    const second = makeBot({ id: randomUUID(), main: false, name: 'Factory', character: 'factory', taskId: (await task('Factory', true)).id });
    await persistence.bots.save('bots', second);
    const ways: Array<[string, string]> = [
      ['no such payload', `UPDATE bots SET payload_json = '{}' WHERE id = '${bot.id}'`],
      ['a payload that says more than there is', `UPDATE bots SET payload_json = json_set('${JSON.stringify(bot)}', '$.access', 'FULL') WHERE id = '${bot.id}'`],
      ['a payload of another bot', `UPDATE bots SET payload_json = '${JSON.stringify({ ...bot, taskId: second.taskId })}' WHERE id = '${bot.id}'`]
    ];
    for (const [what, sql] of ways) {
      await damage(sql);
      const bots = await persistence.bots.bots();
      expect(bots.map(({ id, state }) => [id, state]), what).toEqual([[bot.id, 'OFF'], [second.id, 'ON']]);
      expect(persistence.bots.isDamaged(bot.id)).toBe(true);
      expect((await persistence.tasks.snapshot()).tasks).toHaveLength(2);
    }
  });

  it.each(['bot_goals', 'bot_leads', 'bot_permissions', 'bot_questions', 'bot_promises', 'bot_said'])('in %s is left out, and gives no right', async (table) => {
    const led: BotLead = makeLead({ taskId: (await task('Export')).id, botId: bot.id });
    await persistence.bots.save('goals', goal());
    await persistence.bots.save('leads', led);
    await persistence.bots.save('permissions', makePermission({ botId: bot.id }));
    await persistence.bots.save('questions', question());
    await persistence.bots.save('promises', promise());
    await persistence.bots.save('said', { id: 'said-1', botId: bot.id, afterOrder: 1, at: NOW, text: 'Done.' });
    await damage(`UPDATE ${table} SET payload_json = json_remove(payload_json, '$.botId')`);
    expect((await persistence.bots.bots())[0]!.state).toBe('OFF');
    expect(await persistence.bots.list(table.slice(4) as 'goals')).toEqual([]);
  });
});

describe('short ids', () => {
  it('never mean something else, also after what they named is gone', async () => {
    const { bots } = persistence;
    const [first, second] = [await task('First'), await task('Second')];
    expect(await bots.shortId(bot.id, 't', first.id)).toMatchObject({ kind: 't', number: 1, targetId: first.id });
    expect(await bots.shortId(bot.id, 'p', repositoryId)).toMatchObject({ number: 1 });
    await persistence.tasks.deleteTask(first.id);
    expect(await bots.shortId(bot.id, 't', second.id)).toMatchObject({ number: 2 });
    expect(await bots.shortId(bot.id, 't', first.id)).toMatchObject({ number: 1 });
    await persistence.close();
    await open();
    expect(await persistence.bots.shortId(bot.id, 't', 'later')).toMatchObject({ number: 3 });
    expect((await persistence.bots.shortIds(bot.id)).map(({ kind, number }) => `${kind}${number}`)).toEqual(['p1', 't1', 't2', 't3']);
  });

  it('are one for a thing and one thing for each, whoever asks at the same time', async () => {
    const targets = Array.from({ length: 20 }, (_, index) => `target-${index % 10}`);
    const refs = await Promise.all(targets.map((target) => persistence.bots.shortId(bot.id, 'q', target)));
    expect(new Set(refs.map(({ number }) => number)).size).toBe(10);
    refs.forEach((ref, index) => expect(ref).toEqual(refs[index % 10]));
  });
});
