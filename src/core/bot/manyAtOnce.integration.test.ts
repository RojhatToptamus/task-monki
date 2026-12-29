import { describe, expect, it, vi } from 'vitest';
import { ledWork, MINUTE, OTHER_AGENT, type LedWork } from '../../testSupport/ledWork';
import type { Task } from '../../shared/contracts';
import { withLimitEnd } from '../../shared/turnFailure';

/** One minute in which a turn ends, an agent reaches its limit, a check turns red and the person writes. */
const EVENTS = ['TURN_ENDS', 'LIMIT', 'RED_CHECK', 'PERSON_WRITES'] as const;
type Event = (typeof EVENTS)[number];
const orders = (left: readonly Event[]): Event[][] => (left.length ? left.flatMap((first) => orders(left.filter((event) => event !== first)).map((rest) => [first, ...rest])) : [[]]);

describe('a minute in which four things happen', () => {
  it.each(orders(EVENTS).map((order) => [order.join(', '), order] as const))('ends the same and wakes the bot once: %s', async (_name, order) => {
    const work = await ledWork();
    vi.spyOn(work.s.service, 'readPullRequestCheckLogs').mockResolvedValue([{ name: 'unit', truncated: false, text: ' FAIL  src/csv.test.ts > export > A shop name with a comma breaks the row' }]);
    vi.spyOn(work.s.service, 'branchChecks').mockResolvedValue({ commit: 'b'.repeat(40), state: 'PASSED', failed: [] });
    const [address, email, csv] = (await Promise.all(['Address form', 'Email the export', 'Export orders as CSV'].map((title) => work.lead(title, title === 'Email the export' ? { use: OTHER_AGENT } : {})))).map(({ task }) => task) as [Task, Task, Task];
    await work.finish(csv.id);
    work.reviewPasses();
    await work.reviewed(csv.id);
    const number = await work.pull(csv.id, { checks: 'PENDING' });
    // The bot knows all that is so far.
    await work.hearAll();
    const before = (await work.wakes()).length;

    const until = new Date(Date.now() + 90 * MINUTE).toISOString();
    let said: Awaited<ReturnType<LedWork['say']>> | undefined;
    const happens: Record<Event, () => Promise<unknown>> = {
      TURN_ENDS: () => {
        work.reviewPasses();
        return work.finish(address.id, { file: 'address.ts' });
      },
      LIMIT: () => work.fail(email.id, withLimitEnd('You reached your usage limit.', until)),
      RED_CHECK: () => work.pull(csv.id, { checks: 'FAILING', failing: ['unit'] }, number),
      PERSON_WRITES: async () => { said = await work.say('Can you also make the header smaller?'); }
    };
    for (const event of order) {
      await happens[event]();
      await work.pass(1_000);
    }
    await work.reviewed(address.id);
    // However long the news wait, they do not come between the person and their answer.
    await work.pass(MINUTE);
    await work.watch.settled();
    expect((await work.wakes()).length).toBe(before);

    const turn = await work.working(said!);
    await work.completeRun(turn.id, 'Opus is on it.');
    await work.settled(turn.id);
    await work.pass(1_000);
    const notices = await work.hears();
    expect(notices).toEqual([expect.stringMatching(/^t\d+ "Address form", repo: the review of Codex found nothing\. 1 file changed\. Read the change\.$/u)]);
    for (const wait of [MINUTE, 5 * MINUTE, 20 * MINUTE]) await work.pass(wait);
    expect((await work.wakes()).length).toBe(before + 1);

    // Each task went on by itself, once.
    const [reviews, texts] = [(await work.runsOf(address.id)).filter(({ mode }) => mode === 'REVIEW'), (await work.messagesOf(csv.id)).map(({ text }) => text)];
    expect(reviews.map(({ status }) => status)).toEqual(['COMPLETED']);
    expect((await work.store.getChat(email.id))?.goesOn?.at).toBe(until);
    expect((await work.messagesOf(email.id))).toHaveLength(1);
    expect(texts).toEqual(['Export orders as CSV.', expect.stringContaining('A shop name with a comma breaks the row')]);
    expect(await work.leadOf(csv.id)).toMatchObject({ repairs: 1, cause: { check: 'unit', words: 'A shop name with a comma breaks the row', from: 'TEST_NAME' } });
    expect((await work.runOf(csv.id))?.status).toBe('RUNNING');
  }, 30_000);
});
