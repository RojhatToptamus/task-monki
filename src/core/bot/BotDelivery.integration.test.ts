import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopAccess, lendingService } from '../../testSupport/desktopGitHub';
import { openDeliveryKit, PASSES } from '../../testSupport/deliveryKit';
import { git } from '../git/gitCli';
import { GitHubService } from '../github/GitHubService';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
}, 60_000);
const TIMEOUT = 120_000;

describe('the way of a change out of this computer', () => {
  it('asks with one card, and the press alone pushes it and opens a pull request that is ready', async () => {
    const k = await openDeliveryKit(cleanups);
    const taskId = await k.reviewed('Export orders');
    expect(await k.hand(taskId, 'PUSH')).toBe('A card asks the person. You need not ask them too.');
    await k.goOn(taskId);
    const [card, ...others] = await k.cards(taskId);
    expect(others).toEqual([]);
    expect(card).toMatchObject({ state: 'OPEN', words: 'Push “Export orders” and open a pull request?', answers: ['Not now', 'Always push', 'Push'] });
    expect([await k.out(taskId), k.pulls()]).toEqual([undefined, []]);

    await k.press(taskId, 'Push');
    const { worktreePath } = await k.worktree(taskId);
    expect(await k.out(taskId)).toBe((await git(worktreePath, ['rev-parse', 'HEAD'])).trim());
    const { pullRequests } = await k.s.service.getTaskDetail(taskId);
    expect(pullRequests[0]).toMatchObject({ status: 'OPEN_READY', title: 'Export orders' });
    expect(await k.rows(taskId)).toEqual([`PR_OPENED Pull request ${pullRequests[0]!.number}. You pressed it`]);
    // A press for this one change is no right for the next.
    expect((await k.s.bot()).always).toEqual([]);
    await k.s.operations.answerBotQuestion!({ id: card!.id, index: 2 });
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'OUT' });
    expect(k.pulls()).toHaveLength(1);
  }, TIMEOUT);

  it('comes back after "Not now" only when the person speaks to the bot', async () => {
    const k = await openDeliveryKit(cleanups);
    const taskId = await k.reviewed('Export orders');
    await k.hand(taskId, 'PUSH');
    await k.press(taskId, 'Not now');
    // The bot tries it again by itself.
    expect(await k.hand(taskId, 'PUSH')).toBe('The person answered "Not now" to this. Hand it in again when they speak of it.');
    expect((await k.cards(taskId)).filter(({ state }) => state === 'OPEN')).toEqual([]);
    await k.speak('You can push it now.');
    // Its words are no press: they bring the card, and nothing goes out.
    expect(await k.hand(taskId, 'PUSH')).toBe('A card asks the person. You need not ask them too.');
    expect(await k.out(taskId)).toBeUndefined();
  }, TIMEOUT);

  it('pushes by a lasting right only the change that the bot read, and only once a review passed', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.operations.updateBot!({ botId: k.s.main.id, always: ['PUSH'] });
    const unread = await k.reviewed('Order numbers', { review: false });
    expect(await k.hand(unread, 'PUSH')).toBe('It goes on once a review found nothing open.');
    const taskId = await k.reviewed('Export orders');
    const { worktreePath } = await k.worktree(taskId);
    const change = await k.change(taskId);
    await k.s.bots.changeLead(taskId, (lead) => ({ ...lead, deliver: { through: 'PUSH', change, at: new Date().toISOString() } }));
    // Somebody writes a line after the bot read it.
    await fs.writeFile(path.join(worktreePath, 'later.txt'), 'not read\n');
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'READ_AGAIN' });
    expect([(await k.lead(taskId)).deliver, await k.out(taskId)]).toEqual([undefined, undefined]);
    await fs.rm(path.join(worktreePath, 'later.txt'));
    expect(await k.hand(taskId, 'PUSH')).toMatch(/^Pull request \d+ is open\. Its checks run there/u);
    expect(await k.rows(taskId)).toEqual([expect.stringMatching(/^PR_OPENED Pull request \d+\. You always allow it$/u)]);
    expect(await k.out(unread)).toBeUndefined();
  }, TIMEOUT);

  it.each([
    ['End now', async (k: Awaited<ReturnType<typeof openDeliveryKit>>) => k.s.operations.takeBackBotPermission!({ id: (await k.s.bots.list('permissions', { state: 'GIVEN' }))[0]!.id })],
    ['Stop all', async (k: Awaited<ReturnType<typeof openDeliveryKit>>) => k.s.operations.stopAll!({ botId: k.s.main.id })]
  ])('is stopped by %s also while the push is prepared', async (_press, stops) => {
    const k = await openDeliveryKit(cleanups);
    const taskId = await k.reviewed('Export orders');
    await k.s.allow(['PUSH']);
    const lend = k.desk.main.lend.bind(k.desk.main);
    let reached = false;
    vi.spyOn(k.desk.main, 'lend').mockImplementation(async (request) => {
      const loan = await lend(request);
      // The way to the Git host is open already, and the push is the next thing to happen.
      if (request.operation === 'DELIVER') await stops(k).then(() => { reached = true; });
      return loan;
    });
    await k.hand(taskId, 'PUSH');
    expect([reached, await k.out(taskId), k.pulls(), await k.rows(taskId)]).toEqual([true, undefined, [], []]);
  }, TIMEOUT);

  it('comes to "Keep it" without a Git host: a commit on its branch, a task that is done, and no branch of the person moved', async () => {
    const k = await openDeliveryKit(cleanups, { host: false });
    const main = (await git(k.folder, ['rev-parse', 'main'])).trim();
    const taskId = await k.reviewed('Export orders');
    await k.hand(taskId, 'MERGE');
    const [card] = await k.cards(taskId);
    expect(card).toMatchObject({ words: 'Keep “Export orders”?', answers: ['Not now', 'Keep it'] });
    // The app refuses to close it: then nothing says that it is kept.
    const refuse = vi.spyOn(k.s.service, 'transitionTask').mockRejectedValueOnce(new Error('Not now.'));
    await expect(k.press(taskId, 'Keep it')).rejects.toThrow('Not now.');
    expect(await k.s.bots.list('said')).toEqual([]);
    refuse.mockRestore();
    await k.press(taskId, 'Keep it');
    const { worktreePath, branchName } = await k.worktree(taskId);
    expect((await git(worktreePath, ['status', '--porcelain'])).trim()).toBe('');
    expect((await git(k.folder, ['log', '-1', '--format=%s', branchName])).trim()).toBe('Export orders');
    expect((await k.s.service.getTaskDetail(taskId)).task.workflowPhase).toBe('DONE');
    expect((await git(k.folder, ['rev-parse', 'main'])).trim()).toBe(main);
    // The words that stay in the chat hold a command that does what they say.
    const [said, ...more] = await k.s.bots.list('said');
    expect(more).toEqual([]);
    const command = /```sh\n(git merge \S+)\n```$/u.exec(said!.text)![1]!;
    await git(k.folder, command.split(' ').slice(1));
    expect((await git(k.folder, ['diff', '--stat', `main..${branchName}`])).trim()).toBe('');
  }, TIMEOUT);
});

describe('a merge', () => {
  it('happens once when nothing speaks against it, at the commit that was checked, and says that the app did it', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.reviewed('Export orders');
    expect(await k.hand(taskId, 'MERGE')).toMatch(/^Pull request \d+ is open\. It is not merged yet: no check ran for it\./u);
    expect(k.merges()).toEqual([]);
    const number = await k.says(taskId);
    expect(await k.goOn(taskId)).toMatchObject({ did: ['MERGE'], waits: 'OVER', pull: number });
    expect(k.merges().map(({ status, body }) => [status, body])).toEqual([[200, { merge_method: 'squash', sha: await k.out(taskId) }]]);
    const { events, task } = await k.s.service.getTaskDetail(taskId);
    expect(events.filter(({ type }) => type === 'PR_MERGE_REQUESTED').map(({ payload }) => payload)).toEqual([expect.objectContaining({ number, botId: k.s.main.id, deleteBranch: false })]);
    expect(task.projection.githubPullRequest).toBe('MERGED');
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'OVER' });
    expect(k.merges()).toHaveLength(1);
  }, TIMEOUT);

  it('whose answer was lost shows in what the Git host says, and is not asked for a second time', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.open('Export orders');
    const merge = GitHubService.prototype.mergePullRequest;
    vi.spyOn(GitHubService.prototype, 'mergePullRequest').mockImplementationOnce(async function (this: GitHubService, ...input) {
      await merge.apply(this, input);
      // The network goes with the answer, and with it the reading that would tell.
      k.desk.main.connected = false;
      throw new Error('socket hang up');
    });
    await expect(k.goOn(taskId)).rejects.toThrow('socket hang up');
    k.desk.main.connected = true;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'OVER' });
    expect(k.merges().map(({ status }) => status)).toEqual([200]);
  }, TIMEOUT);

  it('stays away where a fact speaks against it or is not known', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.open('Export orders');
    const comment = { id: 'c1', author: 'visitor', body: 'Why?', createdAt: '2026-12-01T10:00:00.000Z' };
    const against: Array<[Parameters<typeof k.says>[1], object]> = [
      [{ checks: [{ name: 'test', bucket: 'pending' }] }, { waits: 'CHECKS', held: 'CHECKS' }],
      [{ checks: [{ name: 'test', bucket: 'fail' }, { name: 'lint', bucket: 'pass' }] }, { waits: 'CHECKS', held: 'CHECKS' }],
      [{ checks: [{ name: 'test', bucket: 'cancel' }, { name: 'lint', bucket: 'pass' }] }, { waits: 'CHECKS', held: 'CHECKS' }],
      [{ checks: [] }, { waits: 'CHECKS', held: 'NO_CHECKS' }],
      [{ checks: PASSES, reviewThreads: [{ id: 't1', path: 'README.md', line: 1, comments: [comment] }] }, { waits: 'THEIRS', held: 'PEOPLE' }],
      [{ reviewThreads: [], reviewDecision: 'CHANGES_REQUESTED' }, { waits: 'THEIRS', held: 'PEOPLE' }],
      // The rules of the project ask for somebody's review. The app does not try a merge that they refuse.
      [{ reviewDecision: '', mergeStateStatus: 'BLOCKED' }, { waits: 'THEIRS', held: 'REFUSED' }],
      [{ mergeStateStatus: 'BLOCKED', checks: [{ name: 'test', bucket: 'pending' }] }, { waits: 'CHECKS', held: 'CHECKS' }],
      [{ mergeStateStatus: 'CLEAN', checks: PASSES, roles: { dana: 'read' } }, { waits: 'THEIRS', held: 'REFUSED' }]
    ];
    for (const [change, outcome] of against) {
      await k.says(taskId, change);
      expect(await k.goOn(taskId), JSON.stringify(change)).toMatchObject({ did: [], ...outcome });
    }
    await k.says(taskId, { roles: {} });
    await k.s.bots.save('questions', { id: crypto.randomUUID(), botId: k.s.main.id, taskId, waits: [taskId], kind: 'QUESTION', words: 'Which one?', answers: ['This', 'That'], state: 'OPEN', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'WORKS' });
    await k.s.bots.save('questions', { ...(await k.s.bots.list('questions', { task_id: taskId, state: 'OPEN' }))[0]!, state: 'WITHDRAWN' });
    // The platform calls it mergeable, but somebody else merged meanwhile.
    await k.baseMoves('other.txt', 'other\n');
    expect(await k.goOn(taskId)).toMatchObject({ did: ['BRING_BASE', 'PUSH'], waits: 'CHECKS', held: 'NO_CHECKS' });
    expect(k.merges()).toEqual([]);
    expect(await k.rows(taskId)).toContainEqual(expect.stringMatching(/^PUSHED Pushed with the newest \S*main\. /u));
    // The change is the same one, so its review holds, and the checks of the new commit are the last word.
    await k.says(taskId);
    expect(await k.goOn(taskId)).toMatchObject({ did: ['MERGE'] });
    expect(k.merges().map(({ body }) => body?.sha)).toEqual([await k.out(taskId)]);
    // One reason is one row, however often the app looks.
    expect((await k.rows(taskId)).filter((row) => row.startsWith('NOT_MERGED'))).toEqual(['NOT_MERGED Somebody asked for a change', 'NOT_MERGED The Git host does not let you merge it']);
  }, TIMEOUT);

  it('waits for the person where its branch has commits that the app did not push', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.open('Export orders');
    const { worktreePath, branchName } = await k.worktree(taskId);
    const other = (await git(worktreePath, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Somebody was here'])).trim();
    await k.desk.github.pushRef('acme', 'shop', worktreePath, other, `refs/heads/${branchName}`);
    await k.says(taskId);
    // Right after a push the Git host can still name the commit before it.
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'CHECKS' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 60_000 });
    cleanups.push(async () => { vi.useRealTimers(); });
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'THEIRS', held: 'MOVED' });
    expect([k.merges(), await k.rows(taskId)]).toEqual([[], expect.arrayContaining(['NOT_MERGED Its branch has commits from elsewhere'])]);
  }, TIMEOUT);

  it('stays away while the comments cannot be read, although the last ones are still known', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.open('Export orders');
    await k.desk.github.failQueries('reviewThreads', 5);
    await expect(k.goOn(taskId)).rejects.toThrow('The comments on the pull request could not all be read.');
    expect(k.merges()).toEqual([]);
  }, TIMEOUT);

  it('stops where the right ends when the Git host is about to be asked', async () => {
    const k = await openDeliveryKit(cleanups);
    const id = await k.s.allow(['MERGE']);
    const taskId = await k.open('Export orders');
    const lend = k.desk.main.lend.bind(k.desk.main);
    vi.spyOn(k.desk.main, 'lend').mockImplementation(async (request) => {
      const loan = await lend(request);
      if (request.operation === 'MERGE') await k.s.operations.takeBackBotPermission!({ id });
      return loan;
    });
    expect(await k.goOn(taskId)).toMatchObject({ did: [], waits: 'THEIRS', held: 'NO_PERMISSION' });
    expect(k.merges()).toEqual([]);
  }, TIMEOUT);

  it('of what changes the checks waits for the person, whose press merges it', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.allow(['MERGE']);
    const taskId = await k.open('Faster checks', { files: { '.github/workflows/ci.yml': 'on: push\n' } });
    expect(await k.goOn(taskId)).toMatchObject({ waits: 'THEIRS', held: 'TOUCHES_CHECKS' });
    expect((await k.rows(taskId)).at(-1)).toBe('NOT_MERGED Changes how the checks run');
    await k.s.operations.mergeReady!({ taskIds: [taskId], method: 'MERGE' });
    expect(k.merges().map(({ body }) => body?.merge_method)).toEqual(['merge']);
    expect((await k.s.service.getTaskDetail(taskId)).events.filter(({ type }) => type === 'PR_MERGE_REQUESTED').map(({ payload }) => (payload as { botId?: string }).botId)).toEqual([undefined]);
  }, TIMEOUT);

  it('that waits for its checks is past with "Stop all", also where the bot hands in the same change once more', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.operations.updateBot!({ botId: k.s.main.id, always: ['PUSH'] });
    const taskId = await k.open('Export orders');
    await k.says(taskId, { checks: [{ name: 'test', bucket: 'pending' }] });
    await k.s.operations.mergeReady!({ taskIds: [taskId], method: 'SQUASH' });
    await k.s.operations.stopAll!({ botId: k.s.main.id });
    await k.says(taskId);
    // By itself the bot gets nothing out of a task that the person stopped.
    expect(await k.hand(taskId, 'MERGE')).toBe('This task was stopped, so nothing went out.');
    await k.speak('Go on with the export.');
    expect(await k.hand(taskId, 'MERGE')).toMatch(/You have no right to merge, so the person merges it\.$/u);
    await k.s.service.bots!.delivery.mergePressed();
    expect(k.merges()).toEqual([]);
  }, TIMEOUT);

  it('of a change that collides with its base goes to the agent that wrote it, and nothing of it goes out', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.operations.updateBot!({ botId: k.s.main.id, always: ['PUSH'] });
    const taskId = await k.open('Export orders');
    const out = await k.out(taskId);
    const { worktreePath } = await k.worktree(taskId);
    const [file] = (await git(worktreePath, ['diff', '--name-only', 'main...HEAD'])).trim().split('\n');
    await k.baseMoves(file!, 'Somebody else wrote this.\n');
    // The host calls it blocked. That is no refusal: the row says what it is, and the person's press on it settles it.
    await lendingService(k.s.service, desktopAccess(k.desk.main, () => k.s.service)).refreshGitHub({ taskId });
    const row = async () => Object.values((await k.s.operations.getBot!({ botId: k.s.main.id }))!.work).flat().find((one) => one.taskId === taskId);
    expect(await row()).toMatchObject({ stage: 'CAN_MERGE', collides: 'main' });
    await k.s.operations.mergeReady!({ taskIds: [taskId], method: 'SQUASH' });
    const sent = (await k.s.service.getTaskDetail(taskId)).chatMessages.at(-1)!;
    expect(sent).toMatchObject({ fromBot: { botId: k.s.main.id, says: `main changed the same lines of ${file} meanwhile. Bring both sides together.` } });
    expect(sent.text).toContain(`- \`${file}\``);
    expect(sent.text).toContain('If the two sides want different things of the product, choose none of them');
    await k.s.ended(taskId);
    await k.goOn(taskId).catch(() => undefined);
    expect([await k.out(taskId), k.merges()]).toEqual([out, []]);
    expect((await k.rows(taskId)).at(-1)).toBe('SENT_BACK Sent back: it changes the same lines as main');
  }, TIMEOUT);

  it('of several goes in their order, waits for the checks of the next, and ends at the first that does not pass', async () => {
    const k = await openDeliveryKit(cleanups);
    await k.s.operations.updateBot!({ botId: k.s.main.id, always: ['PUSH'] });
    const [first, second, third] = [await k.open('One'), await k.open('Two'), await k.open('Three')];
    await k.says(second, { checks: [{ name: 'test', bucket: 'pending' }] });
    await k.s.operations.mergeReady!({ taskIds: [first, second, third], method: 'SQUASH' });
    const merged = async () => Promise.all([first, second, third].map(async (id) => (await k.s.service.getTaskDetail(id)).task.projection.githubPullRequest === 'MERGED'));
    expect(await merged()).toEqual([true, false, false]);
    await k.says(second, { checks: [{ name: 'test', bucket: 'fail' }] });
    await k.s.service.bots!.delivery.mergePressed();
    // The press is over: a check that passes later merges nothing by itself.
    await k.says(second);
    await k.s.service.bots!.delivery.mergePressed();
    expect(await k.goOn(second)).toMatchObject({ did: [], waits: 'THEIRS', held: 'NO_PERMISSION' });
    expect(await merged()).toEqual([true, false, false]);
  }, TIMEOUT);
});
