import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { BotGoal } from '../../shared/bot';
import type { Repository, TaskSnapshot } from '../../shared/contracts';
import { goalPoints, goalState } from '../../shared/goalPoints';
import { DAY, HOUR, ledWork } from '../../testSupport/ledWork';
import { BotMeasures } from './BotMeasures';

/** A goal of the bot in the project, with what the test changes of it. */
async function goals() {
  const work = await ledWork();
  const goal = async (change: Partial<BotGoal>) => {
    const at = new Date().toISOString();
    const made: BotGoal = {
      id: randomUUID(), botId: (await work.bot()).id, title: 'No open to-dos', good: 'Nobody leaves a to-do behind.', repositoryId: work.repositoryId, looks: 'CHANGES', then: 'PROPOSE', ends: false,
      values: [], source: { kind: 'WRITTEN', at }, state: 'ACTIVE', refused: 0, results: [], createdAt: at, updatedAt: at, ...change
    };
    await work.bots.save('goals', made);
    return { id: made.id, now: async () => (await work.bots.get('goals', made.id))! };
  };
  return { ...work, goal };
}

describe('the number of a goal', () => {
  it('is taken by code when the code changed, and a point names the task that Git has between two readings', async () => {
    const work = await goals();
    await work.commitFile('a.txt', 'TODO one\nTODO two\nTODO three\n');
    const { id, now } = await work.goal({ measure: { kind: 'COUNT', words: 'TODO' }, target: { is: 'UNDER', value: 0 } });
    const { task } = await work.lead('Clear the list', { goalId: id });
    await work.watch.settled();
    expect((await now()).values.map(({ value }) => value)).toEqual([3]);
    // Without another commit there is no other reading, however long it takes.
    await work.pass(5 * HOUR);
    await work.watch.settled();
    expect((await now()).values).toHaveLength(1);

    const number = await work.pull(task.id, { status: 'MERGED', checks: 'PASSING' });
    await work.finish(task.id, { file: null });
    await work.commitFile('a.txt', 'TODO three\n', `Clear the list (#${number})`);
    await work.pass(HOUR);
    await work.watch.settled();
    const { values, last } = await now();
    expect(values.map(({ value, by }) => [value, by])).toEqual([[3, undefined], [1, [task.id]]]);
    expect(goalPoints(values)).toMatchObject([{ value: 1, taskIds: [task.id] }]);
    expect(last).toMatchObject({ state: 'ON_THE_WAY', line: '1 place', from: 'APP' });
    // None of it was a turn of the bot, beyond the look that a goal off its target asks for.
    expect((await work.wakes()).flatMap(({ wake }) => wake!.notices).every((notice) => /^Goal g1 is due: |^t1 /u.test(notice))).toBe(true);
  }, 60_000);

  it('of a page is the time that the app took, for the code that it opened, and is taken again where it could not', async () => {
    const work = await goals();
    const opened = vi.spyOn(work.service.bots!.looks, 'openingTime').mockRejectedValueOnce(new Error('The preview did not start.')).mockResolvedValue({ seconds: 1.2149, spread: 0.3, tip: '' });
    const { now } = await work.goal({ title: 'Fast start', measure: { kind: 'PAGE', path: '/' }, target: { is: 'UNDER', value: 1.5 } });
    await work.pass(1_000);
    await work.watch.settled();
    expect([opened.mock.calls.length, (await now()).values]).toEqual([1, []]);
    await work.pass(2 * 60_000);
    await work.watch.settled();
    expect((await now()).values).toEqual([expect.objectContaining({ value: 1.21, spread: 0.3 })]);
    expect(opened).toHaveBeenLastCalledWith((await work.bot()).id, work.repositoryId, '/', { commit: (await now()).values[0]!.tip });
    for (const wait of [HOUR, DAY]) await work.pass(wait);
    expect(opened).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('that can end asks the person as it is reached, and after their "Not yet" only once it was missed in between', async () => {
    const work = await goals();
    await work.commitFile('a.txt', 'TODO\n'.repeat(4));
    const { id, now } = await work.goal({ measure: { kind: 'COUNT', words: 'TODO' }, target: { is: 'UNDER', value: 1 }, ends: true });
    const cards = async () => (await work.bots.list('questions', { bot_id: (await work.bot()).id })).filter(({ about }) => about?.goalId === id);
    const reads = async (text: string) => {
      await work.commitFile('a.txt', text);
      vi.setSystemTime(Date.now() + 2 * HOUR);
      await work.watch.settled();
      return (await cards()).length;
    };
    expect(await reads('TODO\n'.repeat(3))).toBe(0);
    expect(await reads('TODO\n')).toBe(1);
    expect(await cards()).toMatchObject([{ words: 'Is this goal reached?', lines: 'No open to-dos. The app measured 1 place, and the goal is at most 1 place.', answers: ['Not yet', 'Yes, done'] }]);
    await work.service.bots!.operations.answerBotQuestion!({ id: (await cards())[0]!.id, index: 0 });
    expect([await reads('one\n'), (await now()).state]).toEqual([1, 'ACTIVE']);
    // One worse reading is no news, two in a row are.
    expect([await reads('TODO\n'.repeat(3)), await reads('TODO\n'.repeat(4)), await reads('two\n')]).toEqual([1, 1, 2]);
  }, 60_000);

  it('is the new one that the bot hears after a change, however long the app takes to read it', async () => {
    const work = await goals();
    const opened = vi.spyOn(work.service.bots!.looks, 'openingTime').mockResolvedValueOnce({ seconds: 3, spread: 0, tip: 'a'.repeat(40) });
    const { id, now } = await work.goal({ title: 'Fast start', measure: { kind: 'PAGE', path: '/' }, target: { is: 'UNDER', value: 1 } });
    await work.pass(1_000);
    await work.watch.settled();
    expect(await work.hearAll()).toEqual([expect.stringContaining('The app measured 3 s.')]);
    await work.service.bots!.goals.result(await now(), { state: 'ON_THE_WAY', line: 'Too slow', from: 'APP' });

    const looks = async () => (await work.wakes()).filter(({ wake }) => wake!.notices.some((notice) => notice.startsWith('Goal'))).length;
    // Somebody else's change is known, and no look is due for it yet.
    opened.mockResolvedValueOnce({ seconds: 2.5, spread: 0, tip: 'b'.repeat(40) });
    await work.commitFile('b.txt', 'other\n');
    for (const wait of [HOUR, HOUR]) { await work.pass(wait); await work.watch.settled(); }
    expect((await now()).values).toHaveLength(2);

    let read: (seconds: number) => void = () => undefined;
    opened.mockImplementationOnce(() => new Promise((resolve) => { read = (seconds) => resolve({ seconds, spread: 0, tip: 'c'.repeat(40) }); }));
    await work.commitFile('a.txt', 'smaller\n');
    // Git answers late after a night with the lid closed. What was known before it counts no more.
    let fetched: () => void = () => undefined;
    const tip = work.service.defaultTip.bind(work.service);
    vi.spyOn(work.service, 'defaultTip').mockImplementationOnce(async (...given) => { await new Promise<void>((resolve) => { fetched = resolve; }); return tip(...given); });
    for (const wait of [DAY, 60_000, 60_000]) await work.pass(wait);
    expect(await looks()).toBe(1);
    fetched();
    // The newest code is read beside the look, and then its number.
    await vi.waitFor(async () => { await work.pass(1_000); expect(opened).toHaveBeenCalledTimes(3); });
    // The preview still starts, and nobody is told of a number that is no longer so.
    for (const wait of [60_000, 60_000, 60_000]) await work.pass(wait);
    expect(await looks()).toBe(1);
    read(2);
    await vi.waitFor(async () => expect((await work.bots.get('goals', id))!.values).toHaveLength(3));
    expect(await work.hearAll()).toEqual([expect.stringContaining('The app measured 2 s.')]);
  }, 60_000);

  it('costs no turn at its target, and one after it slipped in two readings', async () => {
    const work = await goals();
    const { now } = await work.goal({ measure: { kind: 'COUNT', words: 'TODO' }, target: { is: 'UNDER', value: 2 } });
    const readings: Array<[text: string, state: string, heard: number]> = [['TODO\n', 'REACHED', 0], ['TODO\n'.repeat(4), 'REACHED', 0], ['TODO\n'.repeat(4).concat('more\n'), 'SLIPPED', 1]];
    for (const [text, state, heard] of readings) {
      await work.commitFile('a.txt', text);
      vi.setSystemTime(Date.now() + 2 * HOUR);
      await work.watch.settled();
      await work.watch.settled();
      expect(goalState(await now())).toBe(state);
      const news = await work.hearAll();
      expect(news).toHaveLength(heard);
      if (heard) expect(news[0]).toMatch(/^Goal g1 is due: "No open to-dos", repo\. Good is: .*\nThe app measured 4 places\. It is to be at most 2\.\nEnd the look with goal_result\. If something is missing, propose one task with it\.$/u);
    }
    // A look without a result is over after a day.
    expect((await now()).looking).toBeDefined();
    await work.pass(DAY);
    await work.watch.settled();
    expect(await now()).toMatchObject({ last: { line: 'Didn\'t finish checking', state: 'ON_THE_WAY', from: 'APP' }, results: [{ line: 'Didn\'t finish checking' }] });
  }, 90_000);
});

describe('a goal without a number', () => {
  it('is looked at after a change, a day apart, with the commits since the last look, and ends by itself after two refusals', async () => {
    const work = await goals();
    const { id, now } = await work.goal({ title: 'Clear errors', good: 'Each error says what to do.' });
    const { operations, goals: part } = { operations: work.service.bots!.operations, goals: work.service.bots!.goals };
    expect(await work.hearAll()).toEqual([expect.stringMatching(/^Goal g1 is due: "Clear errors", repo\. Good is: "Each error says what to do\."\nEnd the look/u)]);
    const answer = async (line: string) => part.result(await now(), { state: 'MISSING', line, from: 'BOT' }, { id: randomUUID(), title: 'Say why', brief: 'Say why an import failed.' });
    await answer('Two errors say nothing');
    // A proposal waits for the person, so nothing is looked at.
    await work.commitFile('b.txt', 'one\n', 'Import orders "fast"');
    for (const wait of [DAY, DAY]) await work.pass(wait);
    expect(await work.hearAll()).toEqual([]);

    // It is asked in the chat too, and an answer on either page is one for both.
    const card = async () => { const { questions } = (await operations.getBot!({ botId: (await work.bot()).id }))!; return questions.map(({ kind, words, answers, lines }) => [kind, words, answers, lines]); };
    expect(await card()).toEqual([['PROPOSAL', 'Start “Say why”?', ['Not this one', 'Start'], 'For “Clear errors”. Say why an import failed.']]);
    const refuse = async () => operations.answerBotProposal!({ goalId: id, proposalId: (await now()).proposal!.id, start: false });
    await refuse();
    expect(await card()).toEqual([]);
    const heard = await work.hearAll();
    expect(heard).toEqual([expect.stringMatching(/Last look .*: "Two errors say nothing"\nCommits since then, quoted: "[0-9a-f]+ Import orders 'fast'"\nChanged files: b\.txt\n/u)]);
    // The person's press starts the work, and the same press a second time nothing.
    await answer('One is left');
    const { proposal } = await now();
    for (let press = 0; press < 2; press += 1) await operations.answerBotQuestion!({ id: proposal!.id, index: 1 });
    const [started] = (await work.bots.list('leads', { goal_id: id }));
    await work.works(started!.taskId);
    expect((await work.messagesOf(started!.taskId)).map(({ text }) => text)).toEqual(['Say why an import failed.']);
    expect(await now()).toMatchObject({ refused: 0, state: 'ACTIVE' });
    expect((await now()).proposal).toBeUndefined();
    await work.finish(started!.taskId, { file: null });
    await work.service.transitionTask({ taskId: started!.taskId, toPhase: 'ARCHIVED' });
    await work.hearAll();
    // What a bot led to its end is not new to the person among their chats.
    expect((await work.store.getChat(started!.taskId))?.readAt).toBeTruthy();
    for (const line of ['One is left', 'Still one']) {
      await answer(line);
      await refuse();
    }
    expect(await now()).toMatchObject({ state: 'PAUSED', pausedBecause: 'REFUSED_TWICE' });
    await work.commitFile('c.txt', 'two\n');
    await work.pass(2 * DAY);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  it('comes to the bot with the names of what is red now, where it is about a green main branch', async () => {
    const work = await goals();
    await work.commitFile('a.txt', 'one\n');
    vi.spyOn(work.service, 'branchChecks').mockImplementation(async (_project, commit) => ({ commit: commit ?? '', state: 'FAILED', failed: ['unit tests', 'lint'] }));
    await work.goal({ title: 'Green main', measure: { kind: 'MAIN' }, target: { is: 'OVER', value: 95 }, then: 'START' });
    await work.watch.settled();
    expect((await work.hearAll()).join('\n')).toMatch(/Failed on its newest commit [0-9a-f]{7}: "unit tests", "lint"\n.*start one task for it\./su);
  }, 60_000);

  it('begins and ends only with the press on its card, and the person\'s own words begin nothing', async () => {
    const work = await ledWork();
    const { operations, goals: part } = work.service.bots!;
    const propose = async () => {
      const [id, card] = [randomUUID(), randomUUID()];
      await part.propose(await work.bot(), { id, title: 'Clear errors', good: 'Each error says what to do.', repositoryId: work.repositoryId, looks: 'CHANGES', then: 'PROPOSE', ends: true }, card);
      return { id, card, state: async () => (await work.bots.get('goals', id))!.state };
    };
    const [no, words, yes] = [await propose(), await propose(), await propose()];
    // The card says what the press sets going.
    expect((await work.bots.get('questions', yes.card))!.lines).toBe('Each error says what to do. I check it after changes and suggest what to do.');
    await work.pass(DAY);
    expect([await no.state(), await work.hearAll()]).toEqual(['PROPOSED', []]);
    await operations.answerBotQuestion!({ id: no.card, index: 0 });
    await operations.answerBotQuestion!({ id: words.card, words: 'Only for the import' });
    expect([await no.state(), await words.state()]).toEqual(['ENDED', 'ENDED']);
    expect((await work.messagesOf(work.chatId)).map(({ text }) => text)).toEqual(['Only for the import']);
    for (let press = 0; press < 2; press += 1) await operations.answerBotQuestion!({ id: yes.card, index: 1 });
    expect(await yes.state()).toBe('ACTIVE');
    // The bot calls it reached, and the person has the last word.
    await part.result((await work.bots.get('goals', yes.id))!, { state: 'GOOD', line: 'Each error says it', from: 'BOT' });
    const asked = async () => (await work.bots.list('questions', { bot_id: (await work.bot()).id, state: 'OPEN' })).filter(({ about }) => about?.goalId === yes.id);
    expect((await asked()).map((question) => [question.words, question.lines])).toEqual([['Is this goal reached?', 'Clear errors. Each error says it.']]);
    await operations.answerBotQuestion!({ id: (await asked())[0]!.id, index: 1 });
    expect(await yes.state()).toBe('REACHED');
  }, 60_000);
});

describe('BotMeasures', () => {
  const NOW = Date.parse('2027-01-08T12:00:00.000Z');
  const hoursAgo = (hours: number) => NOW - hours * HOUR;
  const goal = (measure: BotGoal['measure']) => ({ botId: 'bot-1', measure }) as BotGoal & { measure: NonNullable<BotGoal['measure']> };
  const measures = (work: object) => new BotMeasures({ now: () => new Date(NOW), work, stores: {} } as never, { openingTime: async () => { throw new Error('No page here.'); } });
  const repository = { id: 'project-1', path: '/project' } as Repository;

  it('counts for how much of a week main was green, by the time and not by the commits, and asks about each commit once', async () => {
    const commits: Array<[commit: string, hours: number, state: 'PASSED' | 'FAILED' | 'RUNNING' | undefined]> = [['e', 1, 'RUNNING'], ['d', 24, 'FAILED'], ['c', 48, 'PASSED'], ['b', 60, undefined], ['a', 24 * 30, 'PASSED']];
    const branchChecks = vi.fn(async (_project: string, commit: string) => {
      const state = commits.find(([id]) => id === commit)![2];
      return state && { commit, state, failed: [] };
    });
    const read = measures({ branchChecks, readGit: async () => commits.map(([commit, hours]) => `${commit} ${hoursAgo(hours) / 1_000}`).join('\n') });
    // Green from day 7 to hour 60 and from hour 48 to 24, red from 24 to 1. The rest is not known.
    const green = (168 - 60) + 24;
    expect(await read.read(goal({ kind: 'MAIN' }), repository, 'e', {} as TaskSnapshot)).toEqual({ value: Math.round((green / (green + 23)) * 100) });
    await read.read(goal({ kind: 'MAIN' }), repository, 'e', {} as TaskSnapshot);
    expect(branchChecks.mock.calls.filter(([, commit]) => commit === 'd')).toHaveLength(1);
  });

  it('gives no number of the issues where there is no Git host', async () => {
    const read = (countIssues: () => Promise<number | undefined>) => measures({ countIssues }).read(goal({ kind: 'ISSUES', label: 'bug' }), repository, 'tip', {} as TaskSnapshot);
    expect(await read(async () => 0)).toEqual({ value: 0 });
    expect(await read(async () => undefined)).toBeUndefined();
  });
});
