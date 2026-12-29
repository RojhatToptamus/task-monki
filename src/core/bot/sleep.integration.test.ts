import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { withLimitEnd } from '../../shared/turnFailure';
import { makePermission } from '../../testSupport/botRecords';
import { DAY, HOUR, ledWork, MINUTE } from '../../testSupport/ledWork';
import type { BotPermissions } from './BotPermissions';

/** What a bot was told, without the names of the tasks before it. */
const said = (notices: readonly string[]) => notices.map((notice) => notice.replace(/^t\d+ "([^"]*)", repo: /u, '$1: '));
const iso = (at: number) => new Date(at).toISOString();

describe('nine hours in which the computer sleeps', () => {
  it('lose and double nothing, give no right a longer life, and call no agent silent that slept too', async () => {
    const work = await ledWork();
    const { bots, watch } = work;
    const bot = await work.bot();
    const [works, limited, checks, ended] = [await work.lead('Works'), await work.lead('Limited'), await work.lead('Checks'), await work.lead('Ended')].map(({ task }) => task.id) as [string, string, string, string];
    const evening = Date.now();
    const [limitEnds, permissionEnds, dueAt] = [iso(evening + 2 * HOUR), iso(evening + 3 * HOUR), iso(evening + HOUR)];

    await work.fail(limited, withLimitEnd('You reached your usage limit.', limitEnds));
    const run = (await work.runOf(checks))!;
    await work.finish(checks, { file: null });
    await work.hearAll();
    const head = 'a'.repeat(40);
    await work.store.recordBranchPublication({
      taskId: checks, iterationId: run.iterationId, worktreeId: run.worktreeId, branchName: 'codex/work', remoteName: 'origin', remoteRef: 'refs/heads/codex/work', status: 'PUSHED', headSha: head
    });
    await work.pull(checks, { checks: 'PENDING', head }, 41);
    const permission = makePermission({ id: randomUUID(), botId: bot.id, acts: ['PUSH'], repositoryIds: [work.repositoryId], givenAt: iso(Date.now()), endsAt: permissionEnds });
    await bots.save('permissions', permission);
    await bots.log({ botId: bot.id, taskId: checks, at: iso(Date.now() + 1), kind: 'PUSHED', words: 'Checks' });
    const promise = { id: randomUUID(), botId: bot.id, words: 'Read the new issues', dueAt, every: 'DAY' as const, state: 'OPEN' as const, createdAt: iso(evening), updatedAt: iso(evening) };
    await bots.save('promises', promise);
    // The bot reads a wake as the lid closes.
    await work.finish(ended, { file: null });
    for (const wait of [1_000, MINUTE]) await work.pass(wait);
    const wake = (await work.wakes()).at(-1)!;
    const turn = await work.working(wake);
    const before = (await work.wakes()).length;

    vi.setSystemTime(Date.now() + 9 * HOUR);
    const morning = Date.now();
    await work.pass(0);
    await watch.settled();
    // Nothing comes between the bot and its turn, and that turn is not over because of the clock.
    expect((await work.wakes()).length).toBe(before);
    expect(await work.service.bots!.turns.mayCall(turn.id)).toBe(true);
    expect((await work.runsOf(work.chatId)).at(-1)!.status).toBe('RUNNING');
    // What does not need the bot went on by itself, once, and the right ended as the computer fell asleep, not when its time came.
    await work.works(limited);
    expect((await work.messagesOf(limited)).map(({ text }) => text)).toEqual(['Limited.', 'Continue']);
    expect(await bots.get('permissions', permission.id)).toMatchObject({ state: 'ENDED', endedBecause: 'SLEPT' });
    const { lapsed } = (await work.service.bots!.operations.getBot!({ botId: bot.id }))!;
    expect(lapsed).toMatchObject({ because: 'SLEPT', merged: 0, opened: 0, pushed: 1 });
    expect(Date.parse(lapsed!.endedAt) - evening).toBeLessThan(10 * MINUTE);

    await work.completeRun(turn.id, '');
    await work.settled(turn.id);
    const heard = said(await work.hearAll());
    expect(heard).toHaveLength(2);
    expect(heard).toEqual(expect.arrayContaining([
      expect.stringMatching(/^The permission ended at .*, because the computer slept from then on\. Under it: 0 merged, 1 pushed\. The person reads this in the chat already\.$/u), expect.stringMatching(/^Promise r1 is due: Read the new issues\. It comes again by itself every day\.$/u)
    ]));
    // Its next time is the first one after now, not one for each that passed.
    expect((await bots.get('promises', promise.id))!.dueAt).toBe(iso(Date.parse(dueAt) + DAY));

    // From here on the time counts again, for the agent and for the checks.
    await work.awake(morning + 10 * MINUTE - Date.now());
    expect(said(await work.hearAll()).filter((line) => /Works|Checks/u.test(line))).toEqual([]);
    await work.pull(checks, { checks: 'PENDING', head }, 41);
    await work.awake(10 * MINUTE);
    const later = said(await work.hearAll());
    expect(later.filter((line) => line.startsWith('Works: '))).toEqual([expect.stringMatching(/^Works: no sign of Codex since /u)]);
    expect(later.filter((line) => line.startsWith('Checks: '))).toHaveLength(1);
    expect((await work.runOf(works))!.status).toBe('RUNNING');
  }, 60_000);

  it('do not leave a bot in a turn whose agent did not come back: it ends, and its news come again', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.finish(task.id, { file: null });
    for (const wait of [1_000, MINUTE]) await work.pass(wait);
    const wake = (await work.wakes()).at(-1)!;
    const turn = await work.working(wake);
    await work.awake(MINUTE);
    vi.setSystemTime(Date.now() + 9 * HOUR);
    await work.awake(14 * MINUTE);
    expect((await work.runsOf(work.chatId)).at(-1)!.status).toBe('RUNNING');
    await work.awake(6 * MINUTE);
    await work.watch.settled();
    await work.settled(turn.id);
    expect((await work.leadOf(task.id)).seen).toBeUndefined();
    await work.awake(2 * MINUTE);
    expect((await work.wakes()).at(-1)!.wake!.notices).toEqual(wake.wake!.notices);
    expect((await work.wakes()).length).toBe(2);
  }, 60_000);

  /** Who gives or reads the first sign of the app in the morning. */
  const FIRST = ['the watch', 'the clock of the permission', 'a look that began before the sleep', 'a press for a new permission'] as const;
  it.each(FIRST)('end the permission and are seen by the watch, whoever comes first: %s', async (first) => {
    const work = await ledWork();
    const { bots, watch } = work;
    const bot = await work.bot();
    const { permissions } = watch as unknown as { permissions: BotPermissions };
    const { task } = await work.lead('Works');
    const evening = Date.now();
    // It would last until noon, so only the sleep can end it.
    const permission = makePermission({ id: randomUUID(), botId: bot.id, acts: ['PUSH'], repositoryIds: [work.repositoryId], givenAt: iso(evening), endsAt: iso(evening + 15 * HOUR) });
    await bots.save('permissions', permission);
    await work.awake(2 * MINUTE);
    const lastSign = (await work.bot()).aliveAt!;
    expect(await permissions.given(bot.id)).toMatchObject({ id: permission.id });

    const sleeps = () => { vi.setSystemTime(Date.now() + 9 * HOUR); };
    const { givenAt: _given, ...open } = permission;
    if (first === 'a look that began before the sleep') {
      // The lid closes after this look asked for the permission, and before it wrote its sign.
      const asks = vi.spyOn(permissions, 'given').mockImplementationOnce(async () => { sleeps(); return permission; });
      await work.pass(MINUTE);
      expect(asks).toHaveBeenCalled();
      expect((await work.bot()).aliveAt! > lastSign).toBe(true);
    } else sleeps();
    if (first === 'the clock of the permission') await permissions.given(bot.id);
    // The person goes away again. A card of the evening before is not open any more.
    const card = { ...open, id: randomUUID(), askedAt: iso(Date.now()), state: 'ASKED' as const };
    if (first === 'a press for a new permission') {
      await bots.save('permissions', card);
      await work.service.bots!.operations.giveBotPermission!({ id: card.id, acts: ['PUSH'], repositoryIds: [work.repositoryId], endsAt: iso(Date.now() + HOUR) });
    }
    const morning = Date.now();
    await work.pass(0);
    await watch.settled();

    // The old right is over, and only a new press gives one.
    expect(await bots.get('permissions', permission.id)).toMatchObject(first === 'a press for a new permission' ? { state: 'ENDED' } : { state: 'ENDED', endedBecause: 'SLEPT' });
    expect(Date.parse((await bots.get('permissions', permission.id))!.endedAt!)).toBeLessThan(evening + 9 * HOUR + (first === 'a press for a new permission' ? HOUR : 0));
    expect((await permissions.given(bot.id))?.id).toBe(first === 'a press for a new permission' ? card.id : undefined);
    // The agent slept too: it is silent only a quarter of an hour from now.
    expect((await work.bot()).awakeAt! > iso(evening + 9 * HOUR)).toBe(true);
    await work.awake(morning + 10 * MINUTE - Date.now());
    expect(await work.hearAll()).toEqual([]);
    await work.awake(6 * MINUTE);
    expect(said(await work.hearAll())).toEqual([expect.stringMatching(/^Works: no sign of Codex since /u)]);
    expect((await work.runOf(task.id))!.status).toBe('RUNNING');
  }, 60_000);
});
