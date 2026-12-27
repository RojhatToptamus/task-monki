import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acceptedRequestItems, type ReviewRequestRecord, type TaskSnapshot } from '../../shared/contracts';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();

afterEach(async () => {
  await scenarios.dispose();
});

const review = (body: object) => 'Review.\n```json\n' + JSON.stringify({ schemaVersion: 'agent-review/v1', ...body }) + '\n```';

function reviewOf(state: TaskSnapshot, taskId: string) {
  return state.tasks.find((candidate) => candidate.id === taskId)!.projection.agentReview;
}

describe('TaskManagerService review rounds', () => {
  it('keeps the exact code each review read and shows what changed since it', async () => {
    const s = await scenarios.create({ name: 'task-monki-review-snapshot' });
    const task = await s.createTask({ title: 'Review snapshots', prompt: 'Add the feature module.' });
    const worktree = await prepareTestWorktree(s.service, task.id);
    const implementation = await sendTurn(s.service, { taskId: task.id });
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'export const value = 1;\n');
    await s.completeRun(implementation.id, 'Implemented the feature module.');
    s.agent.nextRuntimeTurnResult = { output: review({ verdict: 'PASSED', summary: 'Fine.', findings: [] }) };
    const first = await s.service.startReview({ taskId: task.id, runId: implementation.id });
    const reviewed = await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'PASSED' && Boolean(reviewOf(state, task.id)?.reviewedTreeSha));
    const tree = reviewOf(reviewed, task.id)!.reviewedTreeSha!;

    expect(await s.service.readReviewChanges({ taskId: task.id, reviewRunId: first.id })).toEqual({ status: 'READY', reviewRunId: first.id, tree, diff: '' });
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'export const value = 2;\n');
    const changes = await s.service.readReviewChanges({ taskId: task.id, reviewRunId: first.id });
    expect(changes).toMatchObject({ status: 'READY', tree });
    expect(changes.status === 'READY' ? changes.diff : '').toContain('-export const value = 1;\n+export const value = 2;');
    await expect(s.service.readReviewChanges({ taskId: task.id, reviewRunId: implementation.id })).rejects.toThrow('This review is not part of the task.');
  }, 30_000);


  it('keeps finished work in Review after a message that was stopped, and gives it back after a request that was', async () => {
    const s = await scenarios.create({ name: 'task-monki-stopped-beside-work' });
    const task = await s.createTask({ title: 'Stopped beside work', prompt: 'Add the feature module.' });
    const worktree = await prepareTestWorktree(s.service, task.id);
    const change = (text: string) => fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), text);
    const now = async () => (await s.store.getTask(task.id))!;
    const stop = async (text: string, rest = {}, before?: () => Promise<void>) => {
      const run = await sendTurn(s.service, { taskId: task.id, text, ...rest });
      await before?.();
      await s.service.stopChat({ taskId: task.id });
      await s.waitForSnapshot((state) => Boolean(state.runs.find((item) => item.id === run.id && item.status === 'INTERRUPTED')?.afterGitSnapshotId));
      return run;
    };
    const implementation = await sendTurn(s.service, { taskId: task.id });
    await change('export const value = 1;\n');
    await s.completeRun(implementation.id, 'Implemented the feature module.');
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');

    // A question that the person stopped leaves the work reviewable, from the turn that is current now.
    const question = await stop('Why one?');
    expect((await now()).workflowPhase).toBe('REVIEW');
    s.agent.nextRuntimeTurnResult = {
      output: review({
        verdict: 'NEEDS_CHANGES', summary: 'One leak.',
        findings: [{ id: 'leak', severity: 'MAJOR', title: 'Listener leaks', explanation: 'It is never removed.', path: 'feature.ts', line: 1 }]
      })
    };
    const reviewed = await s.service.startReview({ taskId: task.id, runId: question.id });
    await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'NEEDS_CHANGES' &&
      Boolean(state.runs.find((run) => run.id === reviewed.id)?.afterGitSnapshotId));

    // A request moves the work to In Progress as it starts. Stopped before it changed a file, it gives it back.
    const reviewRequest: ReviewRequestRecord = {
      reviewRunId: reviewed.id, items: [{ number: 1, kind: 'FINDING', findingId: 'leak', severity: 'MAJOR', title: 'Listener leaks', path: 'feature.ts', line: 1 }]
    };
    await stop('Address the review.', { reviewRequest }, async () => expect((await now()).workflowPhase).toBe('IN_PROGRESS'));
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
    expect(reviewOf(await s.store.snapshot(), task.id)?.status).toBe('NEEDS_CHANGES');

    // One that changed a file is unfinished work: the person sees it and takes it to Review without another turn.
    await stop('Rename it.', {}, () => change('export const renamed = 1;\n'));
    expect((await now()).workflowPhase).toBe('IN_PROGRESS');
    expect(reviewOf(await s.store.snapshot(), task.id)?.status).toBe('STALE');
    // A message stopped after it changes nothing about that.
    await stop('And why?');
    expect((await now()).workflowPhase).toBe('IN_PROGRESS');
    expect((await s.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' })).workflowPhase).toBe('REVIEW');
  }, 60_000);

  it('judges what a turn changed by the files themselves, whatever the person left out of a commit in between', async () => {
    const s = await scenarios.create({ name: 'task-monki-left-out-beside-work' });
    const task = await s.createTask({ title: 'Left out beside work', prompt: 'Add the feature module.' });
    const worktree = await prepareTestWorktree(s.service, task.id);
    const put = (name: string, text: string) => fs.writeFile(path.join(worktree.worktreePath, name), text);
    const phase = async () => (await s.store.getTask(task.id))!.workflowPhase;
    const reviewed = async (runId: string) => {
      s.agent.nextRuntimeTurnResult = { output: review({ verdict: 'NEEDS_CHANGES', summary: 'One leak.',
        findings: [{ id: 'leak', severity: 'MAJOR', title: 'Listener leaks', explanation: 'It is never removed.', path: 'feature.ts', line: 1 }] }) };
      const run = await s.service.startReview({ taskId: task.id, runId });
      await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'NEEDS_CHANGES' && reviewOf(state, task.id)?.runId === run.id &&
        Boolean(state.runs.find((item) => item.id === run.id)?.afterGitSnapshotId));
      return { reviewRunId: run.id, items: [{ number: 1, kind: 'FINDING', findingId: 'leak', severity: 'MAJOR', title: 'Listener leaks', path: 'feature.ts', line: 1 }] } as ReviewRequestRecord;
    };
    const implementation = await sendTurn(s.service, { taskId: task.id });
    await put('feature.ts', 'export const value = 1;\n');
    await put('scratch.txt', 'what I tried\n');
    await s.completeRun(implementation.id, 'Implemented the feature module.');
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');
    const pending = (await s.service.readPendingCommit({ taskId: task.id }))!;
    await s.service.createDeliveryCommit({ taskId: task.id, commit: { seen: pending.seen, message: 'Add it', leaveOut: ['scratch.txt'] } });

    // The finished work is as the turn left it, so a request that is stopped before it changed anything gives it back.
    const request = await sendTurn(s.service, { taskId: task.id, text: 'Address the review.', reviewRequest: await reviewed(implementation.id) });
    expect(await phase()).toBe('IN_PROGRESS');
    await s.service.stopChat({ taskId: task.id });
    await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === request.id && run.status === 'INTERRUPTED')?.afterGitSnapshotId));
    await s.waitForSnapshot((state) => state.tasks[0]!.workflowPhase === 'REVIEW');

    // A turn that writes only what is left out changes nothing of the work.
    const scribble = await sendTurn(s.service, { taskId: task.id, text: 'Note why.' });
    await put('scratch.txt', 'what I tried, and why\n');
    await s.completeRun(scribble.id, 'Noted.');
    await s.waitForSnapshot((state) => Boolean(state.runs.find((run) => run.id === scribble.id)?.afterGitSnapshotId));
    expect(await phase()).toBe('REVIEW');
    expect(reviewOf(await s.store.snapshot(), task.id)?.status).toBe('NEEDS_CHANGES');
  }, 60_000);

  it('carries a request item by item, records the agent\'s answers, and gives the next review both', async () => {
    const s = await scenarios.create({ name: 'task-monki-review-round' });
    const task = await s.createTask({ title: 'Review rounds', prompt: 'Add the feature module.' });
    const worktree = await prepareTestWorktree(s.service, task.id);
    const implementation = await sendTurn(s.service, { taskId: task.id });
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'window.addEventListener("x", () => {});\n');
    await s.completeRun(implementation.id, 'Implemented the feature module.');
    s.agent.nextRuntimeTurnResult = {
      output: review({
        verdict: 'NEEDS_CHANGES',
        summary: 'One leak.',
        findings: [{ id: 'leak', severity: 'MAJOR', title: 'Listener leaks', explanation: 'It is never removed.', path: 'feature.ts', line: 1 }]
      })
    };
    const first = await s.service.startReview({ taskId: task.id, runId: implementation.id });
    await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'NEEDS_CHANGES' &&
      Boolean(state.runs.find((run) => run.id === first.id)?.afterGitSnapshotId));

    const request: ReviewRequestRecord = {
      reviewRunId: first.id,
      items: [
        { number: 1, kind: 'FINDING', findingId: 'leak', severity: 'MAJOR', title: 'Listener leaks', path: 'feature.ts', line: 1 },
        { number: 2, kind: 'COMMENT', path: 'feature.ts', side: 'NEW', line: 1, text: 'Should this be a named handler?' }
      ]
    };
    await expect(sendTurn(s.service, {
      taskId: task.id, text: 'Address the review.', reviewRequest: { ...request, items: [] }
    })).rejects.toThrow('The review request is not valid.');
    const followUp = await sendTurn(s.service, { taskId: task.id, text: 'Address the review.', reviewRequest: request });
    const sent = (await s.store.getTaskDetail(task.id)).chatMessages.find((item) => item.runId === followUp.id);
    expect(sent?.reviewRequest).toEqual(request);

    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'const onX = () => {};\nwindow.addEventListener("x", onX);\n');
    await s.completeRun(followUp.id, [
      'Removed the listener on close.',
      '```task-monki-review-response',
      JSON.stringify([
        { item: 1, outcome: 'FIXED', note: 'Removed on close.' },
        { item: 2, outcome: 'NEEDS_DECISION', note: 'Name it onResize or onX?' }
      ]),
      '```'
    ].join('\n'));
    const answered = await s.waitForSnapshot((state) => Boolean(reviewOf(state, task.id)?.requestAnswer));
    expect(reviewOf(answered, task.id)).toMatchObject({
      status: 'STALE', requestAnswer: { awaitingDecision: true }
    });
    expect((await s.service.getBoardSnapshot()).tasks.find((candidate) => candidate.id === task.id)?.projection.agentReview)
      .toMatchObject({ requestAnswered: { awaitingDecision: true } });

    // The person's reply starts a turn, so the answer no longer waits on them.
    const reply = await sendTurn(s.service, { taskId: task.id, text: 'Call it onX.' });
    expect(reviewOf(await s.store.snapshot(), task.id)?.requestAnswer).toBeUndefined();
    await s.completeRun(reply.id, 'Named it onX.');

    s.agent.nextRuntimeTurnResult = {
      output: review({
        verdict: 'PASSED',
        summary: 'The leak is fixed.',
        findings: [],
        resolvedFindings: [{ previousFindingId: 'leak', title: 'Listener leaks', note: 'Removed on close.' }]
      })
    };
    const second = await s.service.startReview({ taskId: task.id, runId: reply.id });
    const prompt = await s.runtimeStore.readArtifact(second.promptArtifactId);
    expect(prompt).toContain('- id leak: [MAJOR] Listener leaks at feature.ts:1 (open).');
    expect(prompt).toContain('Summary: One leak.');
    expect(prompt).toContain('1. Finding leak, [MAJOR] Listener leaks at feature.ts:1. Agent: fixed. Removed on close.');
    expect(prompt).toContain('2. Comment on feature.ts:1: Should this be a named handler? Agent: needs the person\'s decision. Name it onResize or onX?');
    expect(prompt).toContain('Report a new finding, one without previousFindingId, only when it is BLOCKER or MAJOR.');
    const rereviewed = await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'PASSED');
    expect(reviewOf(rereviewed, task.id)?.result?.resolvedFindings).toEqual([
      { previousFindingId: 'leak', title: 'Listener leaks', note: 'Removed on close.' }
    ]);

    // The request, the answer and the resolved finding reload through the store's validation.
    await s.service.shutdown();
    await s.persistence.close();
    const reopened = await openTestPersistence(path.join(s.rootDir, 'profile'));
    const restored = await reopened.tasks.snapshot();
    expect(restored.chatMessages.find((item) => item.runId === followUp.id)?.reviewRequest).toEqual(request);
    expect(reviewOf(restored, task.id)?.result?.resolvedFindings).toHaveLength(1);
    await reopened.close();
  }, 30_000);

  it('settles an answer only when the person accepts it, on the latest request after the review, and keeps that through a restart', async () => {
    const s = await scenarios.create({ name: 'task-monki-review-answer-decisions' });
    const task = await s.createTask({ title: 'Answer decisions', prompt: 'Add the feature module.' });
    const worktree = await prepareTestWorktree(s.service, task.id);
    const implementation = await sendTurn(s.service, { taskId: task.id });
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'window.addEventListener("x", () => {});\n');
    await s.completeRun(implementation.id, 'Implemented the feature module.');
    s.agent.nextRuntimeTurnResult = {
      output: review({
        verdict: 'NEEDS_CHANGES',
        summary: 'One leak.',
        findings: [{ id: 'leak', severity: 'MAJOR', title: 'Listener leaks', explanation: 'It is never removed.', path: 'feature.ts', line: 1 }]
      })
    };
    const reviewed = await s.service.startReview({ taskId: task.id, runId: implementation.id });
    await s.waitForSnapshot((state) => reviewOf(state, task.id)?.status === 'NEEDS_CHANGES' &&
      Boolean(state.runs.find((run) => run.id === reviewed.id)?.afterGitSnapshotId));

    const send = async (comment: string) => {
      const run = await sendTurn(s.service, {
        taskId: task.id, text: 'Address the review.',
        reviewRequest: { reviewRunId: reviewed.id, items: [
          { number: 1, kind: 'FINDING', findingId: 'leak', severity: 'MAJOR', title: 'Listener leaks', path: 'feature.ts', line: 1 },
          { number: 2, kind: 'COMMENT', path: 'feature.ts', side: 'NEW', line: 1, text: comment }
        ] }
      });
      return { run, message: (await s.store.getTaskDetail(task.id)).chatMessages.find((item) => item.runId === run.id)! };
    };
    const answer = async (runId: string) => {
      await s.completeRun(runId, ['Done.', '```task-monki-review-response',
        JSON.stringify([{ item: 1, outcome: 'FIXED', note: 'Removed on close.' }, { item: 2, outcome: 'NOT_CHANGED', note: 'The name is fine.' }]), '```'].join('\n'));
      await s.waitForSnapshot((state) => Boolean(reviewOf(state, task.id)?.requestAnswer));
    };
    const decide = (messageId: string, item: number, kind: 'ACCEPT' | 'REOPEN', reviewRunId = reviewed.id) =>
      s.service.decideReviewRequestItem({ taskId: task.id, reviewRunId, messageId, item, kind });

    const first = await send('Name the handler?');
    await expect(decide(first.message.id, 1, 'ACCEPT')).rejects.toThrow('Wait for the agent to answer the request.');
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'const onX = () => {};\nwindow.addEventListener("x", onX);\n');
    await answer(first.run.id);

    // The agent changed the code, so the review is out of date; the person still settles its answers, and only they do.
    expect(reviewOf(await s.store.snapshot(), task.id)?.status).toBe('STALE');
    await decide(first.message.id, 1, 'ACCEPT');
    await expect(decide(first.message.id, 1, 'ACCEPT')).rejects.toThrow('This answer is already accepted.');
    await expect(decide(first.message.id, 2, 'REOPEN')).rejects.toThrow('Only an accepted answer can be reopened.');
    await expect(decide(first.message.id, 3, 'ACCEPT')).rejects.toThrow('This item is not part of the request.');
    await expect(decide(first.message.id, 1, 'ACCEPT', randomUUID())).rejects.toThrow('no longer the task’s current review');
    await decide(first.message.id, 1, 'REOPEN');
    await decide(first.message.id, 2, 'ACCEPT');
    expect(acceptedRequestItems(reviewOf(await s.store.snapshot(), task.id)?.requestItemDecisions ?? [], first.message.id)).toEqual(new Set([2]));

    // A later request after the same review takes the decisions from then on.
    const second = await send('Name it onX.');
    await answer(second.run.id);
    await expect(decide(first.message.id, 1, 'ACCEPT')).rejects.toThrow('Only the latest request after the review takes decisions.');
    await decide(second.message.id, 1, 'ACCEPT');

    // The decisions reload through the store's validation.
    await s.service.shutdown();
    await s.persistence.close();
    const reopened = await openTestPersistence(path.join(s.rootDir, 'profile'));
    const restored = reviewOf(await reopened.tasks.snapshot(), task.id)?.requestItemDecisions ?? [];
    expect(restored.map((decision) => [decision.messageId === first.message.id ? 'first' : 'second', decision.item, decision.kind])).toEqual([
      ['first', 1, 'ACCEPT'], ['first', 1, 'REOPEN'], ['first', 2, 'ACCEPT'], ['second', 1, 'ACCEPT']
    ]);
    expect(acceptedRequestItems(restored, second.message.id)).toEqual(new Set([1]));
    await reopened.close();
  }, 30_000);
});
