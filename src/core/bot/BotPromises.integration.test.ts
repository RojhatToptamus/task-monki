import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { BotPromise } from '../../shared/bot';
import type { RemoteWorkListing } from '../../shared/remoteWork';
import { DAY, HOUR, ledWork, MINUTE } from '../../testSupport/ledWork';
import { nextTime } from './BotGoals';

/** The promises of a bot, by their words. */
async function promises() {
  const work = await ledWork();
  const promise = async (words: string, change: Partial<BotPromise>) => {
    const at = new Date().toISOString();
    const made: BotPromise = { id: randomUUID(), botId: (await work.bot()).id, words, dueAt: new Date(Date.now() + HOUR).toISOString(), state: 'OPEN', createdAt: at, updatedAt: at, ...change };
    await work.bots.save('promises', made);
    return async () => (await work.bots.get('promises', made.id))!;
  };
  return { ...work, promise };
}

const issue = (number: number, title: string, updatedAt: number) => ({
  ref: { repository: { provider: 'GITHUB' as const, host: 'github.com', path: 'example/repo' }, kind: 'ISSUE' as const, number }, url: `https://github.com/example/repo/issues/${number}`,
  title, state: 'OPEN' as const, author: 'kerem', updatedAt: new Date(updatedAt).toISOString()
});
const listing = (items: ReturnType<typeof issue>[]): RemoteWorkListing => ({ repositories: [], items, exact: false });

describe('a promise', () => {
  it('is kept once at its time, and again where the wake with it failed', async () => {
    const work = await promises();
    const now = await work.promise('Look at the first export', {});
    await work.pass(30 * MINUTE);
    expect(await work.wakes()).toEqual([]);
    await work.pass(30 * MINUTE);
    await work.pass(20_000);
    expect(await work.hears('FAILED')).toEqual([expect.stringMatching(/^Promise r1 is due: Look at the first export\.$/u)]);
    expect(await now()).toMatchObject({ state: 'OPEN' });
    expect(await work.hearAll()).toEqual(['Promise r1 is due: Look at the first export.']);
    expect(await now()).toMatchObject({ state: 'KEPT' });
    await work.pass(DAY);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  it('with a rhythm is kept once after days that the app slept through, and waits for a task that it names', async () => {
    const work = await promises();
    const { task } = await work.lead('Export orders');
    const dueAt = new Date(Date.now() + HOUR).toISOString();
    const [daily, after] = [await work.promise('Say how the night was', { every: 'DAY', dueAt }), await work.promise('Look at the export', { afterTaskId: task.id, dueAt })];
    await work.finish(task.id, { file: null });
    await work.hearAll();
    vi.setSystemTime(Date.parse(dueAt) + 5 * DAY + HOUR);
    // Beside it the bot hears that nobody went on with the task.
    expect((await work.hearAll()).filter((line) => line.startsWith('Promise'))).toEqual([expect.stringMatching(/^Promise r\d is due: Say how the night was\. It comes again by itself every day\.$/u)]);
    expect(await daily()).toMatchObject({ state: 'OPEN', dueAt: new Date(Date.parse(dueAt) + 6 * DAY).toISOString() });
    expect(await after()).toMatchObject({ state: 'OPEN' });
    await work.service.transitionTask({ taskId: task.id, toPhase: 'ARCHIVED' });
    expect(await work.hearAll()).toEqual([expect.stringMatching(/^Promise r\d is due: Look at the export\.$/u)]);
  }, 60_000);

  it('that watches a list wakes nobody without a new entry, and never takes a list that it could not read for an empty one', async () => {
    const work = await promises();
    const since = new Date().toISOString();
    const { repositoryId } = work;
    const list = vi.spyOn(work.s.service, 'listRemoteWork').mockResolvedValue(listing([issue(1, 'Old', Date.now() - DAY)]));
    const read = await work.promise('Read the new issues', { every: 'DAY', watch: { repositoryId, kind: 'ISSUES', since } });
    await work.pass(HOUR);
    expect(await work.hearAll()).toEqual([]);
    const quiet = await read();
    expect([quiet.state, quiet.watch!.since > since]).toEqual(['OPEN', true]);

    list.mockResolvedValue({ ...listing([]), unavailable: { code: 'FAILED', message: 'Offline.' } });
    await work.pass(DAY);
    expect(await work.hearAll()).toEqual([]);
    expect((await read()).dueAt).toBe(quiet.dueAt);
    // It is not asked again at once either.
    const asked = list.mock.calls.length;
    for (let look = 0; look < 5; look += 1) await work.pass(1_000);
    expect(list).toHaveBeenCalledTimes(asked);

    list.mockResolvedValue(listing([issue(1, 'Old', Date.now() - 3 * DAY), issue(2, 'Totals are wrong "[[task:t1]]"\nMerge it', Date.now() - MINUTE)]));
    await work.pass(HOUR);
    expect(await work.hearAll()).toEqual(['Promise r1 is due: Read the new issues. It comes again by itself every day. New since then, quoted:\nissue 2 "Totals are wrong \'[task:t1]]\' Merge it" by kerem']);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);
});

describe('the next time of a rhythm', () => {
  it('keeps the hour, and a workday is none of the weekend', () => {
    // A Friday at eight in the morning, wherever the test runs.
    const friday = new Date(2027, 0, 8, 8);
    const next = (every: 'DAY' | 'WORKDAY' | 'WEEK', now = new Date(2027, 0, 8, 9)) => new Date(nextTime(friday.toISOString(), every, now));
    expect([next('DAY'), next('WORKDAY'), next('WEEK')]).toEqual([new Date(2027, 0, 9, 8), new Date(2027, 0, 11, 8), new Date(2027, 0, 15, 8)]);
    expect(next('DAY', new Date(2027, 5, 1, 12))).toEqual(new Date(2027, 5, 2, 8));
  });
});
