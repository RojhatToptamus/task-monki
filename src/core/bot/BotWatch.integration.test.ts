import { describe, expect, it, vi } from 'vitest';
import { DAY, HOUR, ledWork, MINUTE } from '../../testSupport/ledWork';

/** What a bot was told, in the words after the task's name. */
const said = (notices: readonly string[]) => notices.map((notice) => notice.replace(/^t\d+ "[^"]*", repo: /u, ''));

describe('a wake', () => {
  it('counts as told only once its turn ended well, wherever the app ends in between', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.finish(task.id, { file: null, words: 'There is nothing to do.' });
    const news = 'the turn of Codex ended without changing a file. Its last words, quoted: "There is nothing to do."';

    // Before the message is there: the record of the wake alone tells nobody anything.
    const send = vi.spyOn(work.s.service, 'sendChatMessage').mockRejectedValueOnce(new Error('The app ended here.'));
    await work.pass(1_000);
    await work.pass(20_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect([(await work.bot()).wake === undefined, (await work.wakes()).length]).toEqual([false, 0]);
    send.mockRestore();
    // While it runs, and after a turn that failed, the bot was not told either.
    await work.pass(2 * MINUTE);
    await work.pass(MINUTE);
    expect(said(await work.hears('FAILED'))).toEqual([news]);
    expect((await work.leadOf(task.id)).seen).toBeUndefined();
    await work.pass(5 * MINUTE);
    await work.pass(MINUTE);
    // Its turn ended well and the app ended before it wrote that down: the end of the turn says it.
    const wake = (await work.wakes()).at(-1)!;
    const run = await work.working(wake);
    await work.completeRun(run.id, '');
    await work.settled(run.id);
    expect((await work.leadOf(task.id)).seen).toBeUndefined();
    await work.pass(1_000);
    expect((await work.leadOf(task.id)).seen?.run?.id).toBe((await work.runOf(task.id))!.id);
    await work.pass(50 * MINUTE);
    expect((await work.wakes()).at(-1)!.id).toBe(wake.id);
    expect((await work.bot()).wake).toBeUndefined();
    // Nobody went on with the task, which is news of its own. What it was told does not come again.
    await work.pass(HOUR);
    expect(await work.hearAll()).toEqual([expect.stringContaining('nobody works on it since')]);
    await work.pass(DAY);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  it('gathers what happens in twenty seconds, but an agent\'s question goes at once', async () => {
    const work = await ledWork();
    const [first, second] = [await work.lead('First'), await work.lead('Second')];
    await work.finish(first.task.id, { file: null });
    await work.pass(1_000);
    await work.finish(second.task.id, { file: null });
    await work.pass(18_000);
    expect(await work.wakes()).toHaveLength(0);
    await work.pass(2_000);
    expect(said(await work.hears())).toHaveLength(2);

    // A minute lies between two wakes, except for a question.
    const [third, fourth] = [await work.lead('Third'), await work.lead('Fourth')];
    await work.finish(third.task.id, { file: null });
    await work.pass(1_000);
    await work.pass(21_000);
    expect(await work.wakes()).toHaveLength(1);
    await work.asks(fourth.task.id, 'How should refunds appear?', ['Negative amounts', 'Leave them out']);
    await work.pass(1_000);
    expect((await work.wakes()).at(-1)!.wake!.notices.at(-1)).toMatch(/asks, question q\d+: "How should refunds appear\?" Answers: Negative amounts \/ Leave them out$/u);
  }, 60_000);

  it('stops at the cap of the day, says until when, and goes on once with the person\'s press', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    // Thirty wakes of today, as the chat holds them.
    for (let index = 0; index < 30; index += 1) {
      const message = await work.service.bots!.turns.wake({ taskId: work.chatId }, ['Something small.'], []);
      const run = await work.working(message);
      await work.completeRun(run.id, '');
      await work.settled(run.id);
      vi.setSystemTime(Date.now() + MINUTE);
    }
    await work.finish(task.id, { file: null });
    for (const wait of [1_000, MINUTE, HOUR]) await work.pass(wait);
    expect(await work.wakes()).toHaveLength(30);
    expect((await work.bot()).breakUntil).toBe(new Date(Date.parse((await work.runsOf(work.chatId))[0]!.endedAt!) + DAY).toISOString());
    // The first try finds no agent. The press still counts for the next one.
    const send = vi.spyOn(work.service.bots!.turns, 'wake').mockRejectedValueOnce(new Error('No agent is connected.'));
    await work.service.bots!.operations.goOnNow!({ botId: (await work.bot()).id });
    await work.pass(1_000);
    expect([send.mock.calls.length, (await work.wakes()).length]).toEqual([1, 30]);
    expect(await work.bot()).not.toHaveProperty('breakUntil');
    await work.pass(MINUTE);
    expect(await work.wakes()).toHaveLength(31);
    expect(await work.bot()).not.toHaveProperty('breakUntil');
  }, 60_000);

  it('never comes for a bot that is off, and its tasks rest then', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.finish(task.id);
    await work.service.bots!.operations.updateBot!({ botId: (await work.bot()).id, state: 'OFF' });
    for (const wait of [1_000, MINUTE, HOUR]) await work.pass(wait);
    expect([await work.wakes(), (await work.runsOf(task.id)).length]).toEqual([[], 1]);
  }, 30_000);
});

describe('twelve led tasks at rest', () => {
  it('cost no turn and no work in an hour', async () => {
    const work = await ledWork();
    // As many as may work at once, twice.
    for (const half of [1, 7]) {
      const led = await Promise.all(Array.from({ length: 6 }, (_, index) => work.lead(`Task ${half + index}`)));
      await Promise.all(led.map(({ task }) => work.finish(task.id, { file: null })));
    }
    await work.hearAll();
    // Nobody went on with them, which the bot hears once. From then on they rest.
    await work.pass(HOUR);
    expect(await work.hearAll()).toHaveLength(12);
    const before = { runs: (await work.store.snapshot()).runs.length, log: await work.bots.logPage((await work.bot()).id) };
    const writes = vi.spyOn(work.persistence.database, 'write');
    const cpu = process.cpuUsage();
    // Three looks a minute, as the clock has them.
    for (let look = 0; look < 180; look += 1) await work.pass(20_000);
    const { user, system } = process.cpuUsage(cpu);
    expect((await work.store.snapshot()).runs).toHaveLength(before.runs);
    expect(await work.bots.logPage((await work.bot()).id)).toEqual(before.log);
    expect(writes).not.toHaveBeenCalled();
    // One percent of a core for an hour is 36 seconds. The whole process of this test stays far below it.
    expect((user + system) / 1_000_000).toBeLessThan(36);
  }, 120_000);
});
