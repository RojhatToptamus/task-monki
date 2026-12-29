import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { LeadStage } from '../../shared/bot';
import { withLimitEnd } from '../../shared/turnFailure';
import { serveCannedGitHub } from '../../testSupport/desktopGitHub';
import { HOUR, ledWork, MINUTE, type LedWork, NOBODY_ELSE } from '../../testSupport/ledWork';
import { git } from '../git/gitCli';
import { ReviewSnapshotStore } from '../git/ReviewSnapshotStore';

const FOUND = `Read it.\n\`\`\`json\n${JSON.stringify({
  schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'One thing.',
  findings: [{ id: 'cells', severity: 'MAJOR', title: 'Cells are not quoted', explanation: 'A comma breaks the row.', path: 'export.ts', line: 1 }]
})}\n\`\`\``;

/** What a bot was told, in the words after the task's name. */
const said = (notices: readonly string[]) => notices.map((notice) => notice.replace(/^t\d+ "[^"]*", repo: /u, ''));

describe('every stage of a led task', () => {
  const stageOf = async (work: LedWork, taskId: string): Promise<LeadStage | undefined> => {
    const { work: rows } = (await work.service.bots!.operations.getBot!({ botId: (await work.bot()).id }))!;
    return [...rows.needs, ...rows.now, ...rows.next].find((row) => row.taskId === taskId)?.stage;
  };

  it('leaves a fault by going on once, and then by the bot', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.fail(task.id, 'The agent stopped unexpectedly.');
    await work.pass(1_000);
    await work.watch.settled();
    expect((await work.messagesOf(task.id)).map(({ text }) => text)).toEqual(['Export orders.', 'Continue']);
    expect(await work.bot()).not.toHaveProperty('wake');
    await work.works(task.id);
    await work.fail(task.id, 'The agent stopped unexpectedly.');
    expect(said(await work.hearAll())).toEqual(['Codex ended twice in the middle of its turn: its program closed.']);
    expect(await stageOf(work, task.id)).toBe('FAILED');
    // A turn that ends well makes the fault past.
    await work.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Try it this way.' }, { fromBot: { botId: (await work.bot()).id, name: 'Monki', noteIds: [] } });
    await work.works(task.id);
    await work.finish(task.id, { file: null });
    await work.pass(1_000);
    expect(await work.leadOf(task.id)).not.toHaveProperty('resumed');
  }, 60_000);

  it('ends a turn for its bot only once the app read what it left', async () => {
    const work = await ledWork();
    const { task, run } = await work.lead('Export orders');
    let read!: () => void;
    const reading = new Promise<void>((resolve) => { read = resolve; });
    const between = ReviewSnapshotStore.prototype.filesBetween;
    const count = vi.spyOn(ReviewSnapshotStore.prototype, 'filesBetween').mockImplementation(async function (this: ReviewSnapshotStore, ...args) {
      await reading;
      return between.apply(this, args);
    });
    await work.editWorktree(task.id, 'export.ts');
    await work.completeRun(run.id, 'Done.');
    await vi.waitFor(() => expect(count).toHaveBeenCalled(), 20_000);
    for (const wait of [1_000, 20_000, 30_000]) await work.pass(wait);
    expect((await work.runOf(task.id))!).toMatchObject({ status: 'COMPLETED', changes: { files: 0 } });
    expect([await stageOf(work, task.id), (await work.bot()).wake, await work.wakes()]).toEqual(['WORKS', undefined, []]);

    work.reviewPasses();
    read();
    await work.settled(run.id);
    await work.pass(1_000);
    await work.reviewed(task.id);
    expect(said(await work.hearAll())).toEqual(['the review of Codex found nothing. 1 file changed. Read the change.']);
    expect((await work.leadOf(task.id)).seen!.run).toMatchObject({ files: 1 });
  }, 60_000);

  it('reads a turn again where that failed, and says that it could not where it fails on', async () => {
    const work = await ledWork();
    const { task, run } = await work.lead('Export orders');
    const service = work.service as unknown as { refreshEvidenceInternal(input: unknown): Promise<unknown> };
    const broken = vi.spyOn(service, 'refreshEvidenceInternal').mockRejectedValue(new Error('Git does not answer.'));
    await work.editWorktree(task.id, 'export.ts');
    await work.completeRun(run.id, 'Done.');
    await vi.waitFor(() => expect(broken).toHaveBeenCalled(), 20_000);
    for (const wait of [1, 2, 6]) {
      await work.pass(wait * MINUTE);
      await work.watch.settled();
    }
    expect(said(await work.hearAll())).toEqual(['the turn of Codex ended, and the app could not read what it changed. Its last words, quoted: "Done."']);

    broken.mockRestore();
    work.reviewPasses();
    await work.pass(16 * MINUTE);
    await work.watch.settled();
    await work.pass(1_000);
    await work.reviewed(task.id);
    expect(said(await work.hearAll())).toEqual(['the review of Codex found nothing. 1 file changed. Read the change.']);
  }, 60_000);

  it('leaves a limit at its end, and by the bot where nobody knows the end', async () => {
    const work = await ledWork();
    const [known, unknown] = [(await work.lead('Known')).task, (await work.lead('Unknown', NOBODY_ELSE)).task];
    const until = new Date(Date.now() + 40 * MINUTE).toISOString();
    await work.fail(known.id, withLimitEnd('You reached your usage limit.', until));
    await work.fail(unknown.id, 'You reached your usage limit.');
    await work.watch.settled();
    expect(said(await work.hearAll())).toEqual(['Antigravity is at its limit, and nobody knows until when. The task waits. You can give it to another agent.']);
    expect([await stageOf(work, known.id), await stageOf(work, unknown.id)]).toEqual(['LIMIT', 'LIMIT']);
    expect((await work.store.getChat(known.id))?.goesOn?.at).toBe(until);
    const { now } = (await work.service.bots!.operations.getBot!({ botId: (await work.bot()).id }))!.work;
    expect(now.map((row) => [row.title, row.until])).toEqual(expect.arrayContaining([['Known', until], ['Unknown', undefined]]));
    // The word that goes out then is not the person's, so the bot keeps its hand on the task.
    await work.pass(41 * MINUTE);
    await work.works(known.id);
    expect((await work.messagesOf(known.id)).at(-1)).toMatchObject({ text: 'Continue', fromBot: { name: 'Monki' } });
    expect(await stageOf(work, known.id)).toBe('WORKS');
    expect((await work.bots.logPage((await work.bot()).id)).filter(({ kind }) => kind === 'LIMIT').map(({ words, note }) => [words, note])).toEqual([['Codex hit its limit', 'Paused for 40 min']]);
  }, 60_000);

  it('is not forgotten where the bot heard of its end and did nothing, except while it waits for the person', async () => {
    const work = await ledWork();
    const [forgotten, asked] = [(await work.lead('Forgotten')).task, (await work.lead('Asked')).task];
    for (const { id } of [forgotten, asked]) await work.finish(id, { file: null });
    const steps = async () => (await work.service.bots!.operations.getBot!({ botId: (await work.bot()).id }))!.work.now.map(({ step, idle }) => (idle ? 'idle' : step));
    expect(await steps()).toEqual(['Monki reads it next', 'Monki reads it next']);
    expect(await work.hearAll()).toHaveLength(2);
    expect(await steps()).toEqual(['idle', 'idle']);
    const at = new Date().toISOString();
    await work.bots.save('questions', { id: randomUUID(), botId: (await work.bot()).id, taskId: asked.id, waits: [], kind: 'QUESTION', words: 'Which one?', answers: [], state: 'OPEN', createdAt: at, updatedAt: at });
    await work.pass(HOUR);
    expect(await work.hearAll()).toEqual([expect.stringMatching(/"Forgotten", repo: nobody works on it since \d\d:\d\d\. Go on with it, or tell the person what it waits for\.$/u)]);
    await work.pass(5 * HOUR);
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  it('leaves silence by the bot, once for each turn', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.awake(14 * MINUTE);
    expect(await stageOf(work, task.id)).toBe('WORKS');
    await work.awake(MINUTE);
    expect(await stageOf(work, task.id)).toBe('STUCK');
    expect(said(await work.hearAll())).toEqual([expect.stringMatching(/^no sign of Codex since \d\d:\d\d, and it did no step before\.$/u)]);
    await work.awake(HOUR);
    expect(await work.wakes()).toHaveLength(1);
  }, 30_000);

  it('leaves a review with its findings and the lines beside them, or by the next agent, or by the bot', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    work.agent.nextRuntimeTurnResult = { output: FOUND };
    await work.finish(task.id);
    await work.reviewed(task.id);
    const line = fs.readFile(`${(await work.store.getCurrentWorktree(task.id))!.worktreePath}/export.ts`, 'utf8');
    expect(said(await work.hearAll())).toEqual([
      `the review of Codex found 1 thing. The app put the lines beside each. A review can be wrong.\nmajor, "Cells are not quoted", export.ts:1 now reads: ${(await line).trim()}`
    ]);
    expect(await stageOf(work, task.id)).toBe('SENT_BACK');

    const { task: second } = await work.lead('Import orders');
    work.agent.nextRuntimeTurnResult = { output: '', status: 'failed', error: 'It broke.' };
    await work.finish(second.id, { file: 'import.ts' });
    await work.reviewed(second.id);
    // There is one agent here, so no other can take it, and the same is not asked twice.
    expect(said(await work.hearAll())).toEqual(['no connected agent can review this change. It broke.']);
    expect((await work.runsOf(second.id)).filter(({ mode }) => mode === 'REVIEW')).toHaveLength(1);
  }, 60_000);

  it('keeps its review when only the base moved, and not after another edit', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    work.reviewPasses();
    await work.finish(task.id);
    await work.reviewed(task.id);
    await work.hearAll();
    await work.service.createDeliveryCommit({ taskId: task.id });
    const change = (await work.store.getLatestGitSnapshot(task.id))!.changeId!;
    await work.bots.changeLead(task.id, (lead) => ({ ...lead, deliver: { through: 'PUSH', change, at: new Date().toISOString() } }));
    // The app asks the person for its next step, and touches the folder no more while this test does.
    await work.watch.settled();
    expect(await stageOf(work, task.id)).toBe('READY');

    const base = await work.commitFile('other.txt', 'New on main.\n');
    const tree = (await work.store.getCurrentWorktree(task.id))!;
    await git(tree.worktreePath, ['merge', '--no-edit', base]);
    await work.store.updateWorktreeBase(tree.id, { baseRef: 'main', baseSha: base, headSha: (await git(tree.worktreePath, ['rev-parse', 'HEAD'])).trim() });
    await work.service.refreshEvidence({ taskId: task.id });
    // For the person the review is of the code before. The change that it read is still the same.
    expect((await work.store.getTask(task.id))!.projection.agentReview?.status).toBe('STALE');
    expect(await work.hearAll()).toEqual([]);
    expect(await stageOf(work, task.id)).toBe('READY');
    expect((await work.runsOf(task.id)).filter(({ mode }) => mode === 'REVIEW')).toHaveLength(1);

    await work.editWorktree(task.id, 'export.ts');
    await work.service.refreshEvidence({ taskId: task.id });
    work.reviewPasses();
    await work.watch.settled();
    await work.reviewed(task.id);
    expect((await work.runsOf(task.id)).filter(({ mode }) => mode === 'REVIEW')).toHaveLength(2);
  }, 60_000);

  it('leaves a collision with its base by the bot where the agent kept both sides, and else ends that merge before one review', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    work.reviewPasses();
    await work.finish(task.id);
    await work.reviewed(task.id);
    await work.hearAll();
    await work.service.createDeliveryCommit({ taskId: task.id });
    const base = await work.commitFile('export.ts', 'export const other = 1;\n');
    const { worktreePath } = (await work.store.getCurrentWorktree(task.id))!;
    await git(worktreePath, ['merge', base]).catch(() => undefined);
    const send = async (text: string) => {
      const id = randomUUID();
      await work.service.sendChatMessage({ taskId: task.id, id, text }, { fromBot: { botId: (await work.bot()).id, name: 'Monki', noteIds: [] } });
      await work.works(task.id);
    };
    const reviews = async () => (await work.runsOf(task.id)).filter(({ mode }) => mode === 'REVIEW').length;

    await send('Bring both sides together.');
    await work.finish(task.id, { file: null, words: 'They want different things.' });
    expect(said(await work.hearAll())).toEqual(['the turn of Codex ended without changing a file. Its files still hold both sides of a conflict with its base. Its last words, quoted: "They want different things."']);
    expect(await reviews()).toBe(1);

    await send('Keep ours.');
    await fs.writeFile(path.join(worktreePath, 'export.ts'), 'export const both = 2;\n');
    work.reviewPasses();
    await work.finish(task.id, { file: null });
    await work.watch.settled();
    await work.reviewed(task.id);
    await work.hearAll();
    // Read once, and the change that was read is the one that goes out: the base is in the branch already.
    const { changeId, operationInProgress } = await work.service.refreshEvidence({ taskId: task.id });
    expect([await reviews(), operationInProgress, (await git(worktreePath, ['merge-base', 'HEAD', base])).trim()]).toEqual([2, undefined, base]);
    expect((await work.leadOf(task.id)).seen?.change).toBe(changeId);
  }, 90_000);

  it('leaves red checks by the agent twice, and then by the bot with the cause', async () => {
    const work = await ledWork();
    const logs = vi.spyOn(work.s.service, 'readPullRequestCheckLogs').mockResolvedValue([{ name: 'unit', truncated: false, text: ' FAIL  src/csv.test.ts > A shop name with a comma breaks the row' }]);
    vi.spyOn(work.s.service, 'branchChecks').mockResolvedValue({ commit: 'b'.repeat(40), state: 'PASSED', failed: [] });
    const { task } = await work.lead('Export orders');
    work.reviewPasses();
    await work.finish(task.id);
    await work.reviewed(task.id);
    await work.hearAll();
    const number = await work.pull(task.id, { checks: 'FAILING', failing: ['unit'], head: '1'.repeat(40) });
    for (const head of ['1', '2']) {
      if (head === '2') await work.pull(task.id, { checks: 'FAILING', failing: ['unit'], head: head.repeat(40) }, number);
      await work.pass(1_000);
      await work.watch.settled();
      await work.works(task.id);
      expect((await work.messagesOf(task.id)).at(-1)!.text).toContain(`for commit ${head.repeat(12)}:`);
      await work.finish(task.id, { file: null });
    }
    const before = (await work.messagesOf(task.id)).length;
    await work.hearAll();
    await work.pull(task.id, { checks: 'FAILING', failing: ['unit'], head: '3'.repeat(40) }, number);
    expect(said(await work.hearAll())).toEqual(['checks failed a third time: unit. The log says, quoted: "A shop name with a comma breaks the row"']);
    expect([(await work.messagesOf(task.id)).length, logs.mock.calls.length, (await work.leadOf(task.id)).repairs]).toEqual([before, 3, 2]);
  }, 90_000);

  it('reads its pull request often while the checks run and seldom after them, with the access that a press would borrow', async () => {
    let checks: string | null = null;
    const head = 'a'.repeat(40);
    const github = await serveCannedGitHub({
      repository: { owner: 'example', name: 'repo' },
      pulls: () => [{
        number: 41, url: 'https://github.com/example/repo/pull/41', state: 'OPEN', isDraft: false, headRefName: 'codex/work', headRefOid: head, baseRefName: 'main', title: 'Work', mergeStateStatus: 'CLEAN',
        commits: { nodes: [{ commit: { statusCheckRollup: { state: checks ?? 'PENDING', contexts: { nodes: [{ __typename: 'StatusContext', context: 'unit', state: checks ?? 'PENDING' }] } } } }] }
      }]
    });
    onTestFinished(github.close);
    const work = await ledWork({ gitHosts: github.main });
    await git(work.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/repo.git']);
    const { task } = await work.lead('Export orders');
    await work.finish(task.id, { file: null });
    const run = (await work.runOf(task.id))!;
    await work.store.recordBranchPublication({
      taskId: task.id, iterationId: run.iterationId, worktreeId: run.worktreeId, branchName: 'codex/work', remoteName: 'origin', remoteRef: 'refs/heads/codex/work', status: 'PUSHED', headSha: head
    });
    await work.pull(task.id, { checks: 'PENDING', head }, 41);
    const readsIn = async (time: number) => {
      const before = github.asked.filter(({ query }) => query.includes('query PullRequestStatus')).length;
      for (let passed = 0; passed < time; passed += 20_000) {
        await work.pass(20_000);
        await work.watch.settled();
      }
      return github.asked.filter(({ query }) => query.includes('query PullRequestStatus')).length - before;
    };
    expect(await readsIn(9 * MINUTE)).toBe(9);
    await readsIn(MINUTE);
    expect(await readsIn(9 * MINUTE)).toBe(3);
    checks = 'SUCCESS';
    await readsIn(3 * MINUTE);
    expect((await work.store.getTask(task.id))?.projection.ciChecks).toBe('PASSING');
    expect(await readsIn(30 * MINUTE)).toBe(2);
  }, 60_000);

  it('leaves checks that were red on main before by the bot, and sends nothing to the agent', async () => {
    const work = await ledWork();
    const checks = vi.spyOn(work.s.service, 'branchChecks').mockResolvedValue({ commit: 'b'.repeat(40), state: 'FAILED', failed: ['e2e'] });
    const { task } = await work.lead('Export orders');
    work.reviewPasses();
    await work.finish(task.id);
    await work.reviewed(task.id);
    await work.hearAll();
    await work.pull(task.id, { checks: 'FAILING', failing: ['e2e'] });
    expect(said(await work.hearAll())).toEqual(['e2e failed, and they were red on main before this change. Nothing was sent to its agent.']);
    expect(await work.messagesOf(task.id)).toHaveLength(1);
    // The commit is asked about once.
    expect(checks).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('leaves the wait for another task when that is merged, or by the bot when it never will be', async () => {
    const work = await ledWork();
    const [first, lost] = [(await work.lead('First')).task, (await work.lead('Lost')).task];
    const [second, orphan] = [await work.planned('Second', first.id), await work.planned('Orphan', lost.id)];
    await work.finish(first.id);
    await work.finish(lost.id, { file: null });
    await work.hearAll();
    expect([await stageOf(work, second.id), await stageOf(work, orphan.id)]).toEqual(['WAITS_FOR_TASK', 'WAITS_FOR_TASK']);

    await work.pull(first.id, { status: 'MERGED', checks: 'PASSING', mergedBy: 'kerem' });
    await work.service.transitionTask({ taskId: lost.id, toPhase: 'ARCHIVED' });
    const heard = await work.hearAll();
    expect(heard).toEqual([expect.stringMatching(/"Orphan", repo: "Lost" won't be finished\. This one waited for it, and does not start by itself\.$/u), expect.stringMatching(/"First", repo: merged at \d\d:\d\d by kerem\.$/u)]);
    await work.works(second.id);
    expect(await work.messagesOf(orphan.id)).toEqual([]);
    expect([(await work.leadOf(first.id)).state, (await work.leadOf(lost.id)).state]).toEqual(['ENDED', 'ENDED']);
  }, 90_000);

  it('keeps the bot\'s hands off while the person works there, and for ten quiet minutes', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.finish(task.id, { file: null });
    await work.hearAll();
    const { id } = await work.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Use the shop\'s time zone.' });
    await work.working({ id, taskId: task.id });
    await work.finish(task.id);
    await work.pass(1_000);
    await work.pass(9 * MINUTE);
    await work.watch.settled();
    expect((await work.runsOf(task.id)).some(({ mode }) => mode === 'REVIEW')).toBe(false);
    work.reviewPasses();
    await work.pass(2 * MINUTE);
    await work.reviewed(task.id);
  }, 60_000);

  it('hears after a longer absence once from when to when nothing ran, and goes on by itself', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await work.pass(MINUTE);
    const closed = Date.now();
    await work.fail(task.id, 'Task Monki closed during this turn.');
    await work.watch.stop();
    vi.setSystemTime(closed + 3 * HOUR);
    await work.s.store.snapshot();
    await work.watch.start();
    const heard = await work.hearAll();
    expect(heard).toEqual([expect.stringMatching(/^Task Monki was closed from \d\d:\d\d to .*\. Cut off: "Export orders"\.$/u)]);
    expect((await work.messagesOf(task.id)).at(-1)!.text).toBe('Continue');
    await work.watch.stop();
    await work.watch.start();
    expect(await work.hearAll()).toEqual([]);
  }, 60_000);

  const CRASHED = 'Task Monki closed unexpectedly twice during this work';
  const cards = async (work: LedWork, taskId: string) => (await work.bots.list('questions', { task_id: taskId, state: 'OPEN' })).map(({ words, answers }) => [words, ...answers]);
  const wrote = async (work: LedWork, taskId: string) => (await work.messagesOf(taskId)).filter(({ text }) => text === 'Continue').length;
  /** The app ends during the task's turn, and a new turn begins by itself. */
  const goesOnAfter = async (work: LedWork, taskId: string, how: 'QUIT' | 'CRASH') => {
    const before = await wrote(work, taskId);
    await work.appEnds(taskId, how);
    await work.pass(1_000);
    await work.watch.settled();
    await work.works(taskId);
    expect([await wrote(work, taskId), await cards(work, taskId)]).toEqual([before + 1, []]);
  };
  const staysAfterCrash = async (work: LedWork, taskId: string) => {
    const before = await wrote(work, taskId);
    await work.appEnds(taskId, 'CRASH');
    for (const wait of [1_000, MINUTE, HOUR]) {
      await work.pass(wait);
      await work.watch.settled();
    }
    expect([await wrote(work, taskId), await stageOf(work, taskId)]).toEqual([before, 'STUCK']);
  };
  const pressContinue = async (work: LedWork, taskId: string) => {
    const [card] = await work.bots.list('questions', { task_id: taskId, state: 'OPEN' });
    await work.service.bots!.operations.answerBotQuestion!({ id: card!.id, index: 0 });
    await work.pass(1_000);
    await work.watch.settled();
  };

  it('goes on after every quit, and that takes nothing from the one try of a fault', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    for (let quit = 0; quit < 3; quit += 1) await goesOnAfter(work, task.id, 'QUIT');
    await work.fail(task.id, 'The agent’s program closed.');
    await work.pass(1_000);
    await work.watch.settled();
    await work.works(task.id);
    await goesOnAfter(work, task.id, 'QUIT');
    expect(await stageOf(work, task.id)).toBe('WORKS');
    expect(await work.hearAll()).toEqual([]);
    await work.fail(task.id, 'The agent’s program closed.');
    expect(await work.hearAll()).toHaveLength(1);
    expect(await stageOf(work, task.id)).toBe('FAILED');
  }, 60_000);

  it('stops after two crashes in a row, with the same agent and no turn of the bot, until the person lets it go on', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await goesOnAfter(work, task.id, 'CRASH');
    await staysAfterCrash(work, task.id);
    expect(await cards(work, task.id)).toEqual([[CRASHED, 'Continue']]);
    expect((await work.service.bots!.operations.getBot!({ botId: (await work.bot()).id }))!.work.needs.map(({ taskId, asks }) => [taskId, asks])).toEqual([[task.id, CRASHED]]);
    expect(await work.wakes()).toEqual([]);
    expect(await work.leadOf(task.id)).toMatchObject({ use: { agent: 'codex' }, before: [] });

    // Their press is good for one turn.
    await pressContinue(work, task.id);
    await work.works(task.id);
    expect([await stageOf(work, task.id), await cards(work, task.id)]).toEqual(['WORKS', []]);
    await staysAfterCrash(work, task.id);
    expect(await cards(work, task.id)).toEqual([['Task Monki closed unexpectedly 3 times during this work', 'Continue']]);

    await pressContinue(work, task.id);
    await work.works(task.id);
    await work.finish(task.id, { file: null });
    await work.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Now the totals.' }, { fromBot: { botId: (await work.bot()).id, name: 'Monki', noteIds: [] } });
    await work.works(task.id);
    await goesOnAfter(work, task.id, 'CRASH');
  }, 90_000);

  it('goes on after a crash where the app was quit since the one before', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    for (const how of ['CRASH', 'QUIT', 'CRASH'] as const) await goesOnAfter(work, task.id, how);
    await staysAfterCrash(work, task.id);
  }, 60_000);

  it('takes back its question where the person wrote in the task instead', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    await goesOnAfter(work, task.id, 'CRASH');
    await staysAfterCrash(work, task.id);
    await work.service.sendChatMessage({ taskId: task.id, id: randomUUID(), text: 'Leave the totals out.' });
    await work.works(task.id);
    await work.pass(1_000);
    await work.watch.settled();
    expect(await cards(work, task.id)).toEqual([]);
  }, 60_000);

  it('begins no third review after two crashes during its reviews', async () => {
    const work = await ledWork();
    const { task } = await work.lead('Export orders');
    const reviews = async () => (await work.runsOf(task.id)).filter(({ mode }) => mode === 'REVIEW');
    const reviewRuns = async (count: number) => {
      await work.pass(1_000);
      await work.watch.settled();
      await vi.waitFor(async () => expect((await reviews()).map(({ status }) => status)).toEqual([...Array<string>(count - 1).fill('FAILED'), 'RUNNING']), 20_000);
    };
    work.agent.nextRuntimeTurnResult = undefined;
    await work.finish(task.id);
    await reviewRuns(1);
    await work.appEnds(task.id, 'CRASH');
    await reviewRuns(2);
    await staysAfterCrash(work, task.id);
    expect([(await reviews()).length, await cards(work, task.id)]).toEqual([2, [[CRASHED, 'Continue']]]);
    await pressContinue(work, task.id);
    await reviewRuns(3);
    expect(await wrote(work, task.id)).toBe(0);
  }, 90_000);
});
