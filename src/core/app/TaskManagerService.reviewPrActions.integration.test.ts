import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import type { RunRecord, StartRunRequest } from '../../shared/contracts';
import { git } from '../git/gitCli';
import {
  TaskMonkiScenarioRegistry,
  type TaskMonkiScenario
} from '../../testSupport/taskMonkiScenario';
import { serveCannedGitHub, type DesktopGitHostMain } from '../../testSupport/desktopGitHub';
import { startedTurn } from '../../testSupport/startedTurn';

const scenarios = new TaskMonkiScenarioRegistry();
const createTaskMonkiScenario = scenarios.create.bind(scenarios);
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await scenarios.dispose();
  for (const close of closers.splice(0)) await close();
});

describe('TaskManagerService review and PR action coordination', () => {
  it('rejects review mode on the generic run entry point', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-generic-review-guard'
    });
    const task = await scenario.createTask({
      title: 'Review entry point guard',
      prompt: 'Keep review work on the shared read-only path.'
    });

    await expect(
      scenario.service.startRun({
        taskId: task.id,
        mode: 'REVIEW'
      } as unknown as StartRunRequest)
    ).rejects.toThrow('Start a code review with the review action.');
    expect(scenario.agent.startedTurns).toHaveLength(0);
    expect(scenario.agent.startedReviews).toHaveLength(0);
  });

  it('rejects review for a failed implementation and keeps retry recovery in progress', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-failed-run-review-guard'
    });
    const task = await scenario.createTask({
      title: 'Failed implementation',
      prompt: 'Fail before implementation completes.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });

    await scenario.transitionRun(run.id, {
      status: 'FAILED',
      terminalReason: 'Provider rejected the turn.'
    });

    await expect(
      scenario.service.startReview({ taskId: task.id, runId: run.id })
    ).rejects.toThrow(
      'A review requires a successfully completed implementation run. Retry the implementation or continue unfinished work first.'
    );
    expect((await scenario.store.getTask(task.id))?.workflowPhase).toBe('IN_PROGRESS');
    expect(scenario.agent.startedReviews).toHaveLength(0);
  });

  it('starts a review on a task whose own pull request is open, and leaves it In review', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-in-review-review'
    });
    const task = await scenario.createTask({
      title: 'Reviewed with its pull request open',
      prompt: 'Implement, open a pull request, then ask for a review.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    await scenario.editWorktree(task.id);
    await scenario.completeRun(run.id, 'Implementation finished.');
    // An open pull request moves the task to In review, which is still the Review lane.
    await scenario.store.transitionTask(task.id, 'IN_REVIEW', 'A matching open pull request.');

    await scenario.service.startReview({ taskId: task.id, runId: run.id });

    expect(scenario.agent.startedReviews).toHaveLength(1);
    expect((await scenario.store.getTask(task.id))?.workflowPhase).toBe('IN_REVIEW');
  });

  it('rejects a completed analysis run as a review source', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-analysis-review-guard'
    });
    const task = await scenario.createTask({
      title: 'Read-only analysis',
      prompt: 'Inspect without changing the worktree.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id, mode: 'ANALYSIS' });

    await scenario.completeRun(run.id, 'Analysis completed.');

    await expect(
      scenario.service.startReview({ taskId: task.id, runId: run.id })
    ).rejects.toThrow(
      'A review requires a successfully completed implementation run. Retry the implementation or continue unfinished work first.'
    );
    expect((await scenario.store.getTask(task.id))?.workflowPhase).toBe('IN_PROGRESS');
    expect(scenario.agent.startedReviews).toHaveLength(0);
  });

  it.each(['ANALYSIS', 'COMPACTION'] as const)(
    'keeps a historical review contextual after a completed %s run',
    async (mode) => {
      const scenario = await createTaskMonkiScenario({
        name: `task-monki-historical-review-${mode.toLowerCase()}`
      });
      const task = await scenario.createTask({
        title: 'Historical review context',
        prompt: 'Implement, review, then perform newer non-implementation work.'
      });
      await prepareTestWorktree(scenario.service, task.id);
      const implementation = await scenario.service.startRun({ taskId: task.id });
      await scenario.editWorktree(task.id);
      await scenario.completeRun(implementation.id, 'Implementation finished.');

      const historicalReview = await scenario.service.startReview({
        taskId: task.id,
        runId: implementation.id
      });
      await scenario.completeRun(historicalReview.id, 'The historical review passed.');

      const current = await scenario.service.startRun({ taskId: task.id, mode });
      await scenario.completeRun(current.id, `${mode} finished.`);

      const currentTask = await scenario.store.getTask(task.id);
      expect(currentTask).toMatchObject({
        currentRunId: current.id,
        workflowPhase: 'IN_PROGRESS',
        projection: {
          agentReview: {
            runId: historicalReview.id,
            sourceRunId: implementation.id,
            status: 'STALE'
          }
        }
      });

      await expect(
        scenario.service.startReview({ taskId: task.id, runId: implementation.id })
      ).rejects.toThrow(
        'A review requires a successfully completed implementation run. Retry the implementation or continue unfinished work first.'
      );
      await expect(
        scenario.service.startReview({ taskId: task.id, runId: current.id })
      ).rejects.toThrow(
        'A review requires a successfully completed implementation run. Retry the implementation or continue unfinished work first.'
      );
      expect(scenario.agent.startedReviews).toHaveLength(1);
    },
    15_000
  );

  it('makes review and PR actions deterministic around a running review', async () => {
    // GitHub reports the pull request's new head after a moment.
    const github = await serveCannedGitHub({
      repository: { owner: 'example', name: 'repo' },
      delayMs: 150,
      pulls: () => [{
        number: 82, url: 'https://github.com/example/repo/pull/82', state: 'OPEN', isDraft: false, headRefName: 'codex/review-pr-actions',
        headRefOid: 'fresh-head', baseRefName: 'main', title: 'Review and PR action task', reviewDecision: 'REVIEW_REQUIRED'
      }]
    });
    closers.push(github.close);
    const scenario = await createScenarioWithCompletedRun('task-monki-review-pr-actions', github.main);
    await recordPullRequestForRun(scenario.serviceHarness, scenario.taskId, scenario.run);

    const refreshBeforeReview = scenario.service.refreshGitHub({ taskId: scenario.taskId });
    await expect(refreshBeforeReview).resolves.toMatchObject({
      number: 82,
      headRefOid: 'fresh-head',
      status: 'OPEN_READY'
    });

    const first = scenario.service.startReview({
      taskId: scenario.taskId,
      runId: scenario.run.id
    });
    const second = scenario.service.startReview({
      taskId: scenario.taskId,
      runId: scenario.run.id
    });

    await expect(second).rejects.toThrow(/Agent review .*running|Wait for the agent review/);
    await expect(first).resolves.toMatchObject({
      taskId: scenario.taskId,
      mode: 'REVIEW',
      status: 'RUNNING'
    });
    const snapshotAfterStart = await scenario.serviceHarness.store.snapshot();
    const review = snapshotAfterStart.runs.find(
      (candidate) => candidate.taskId === scenario.taskId && candidate.mode === 'REVIEW'
    );
    expect(review).toBeDefined();

    await expect(
      scenario.service.startReview({ taskId: scenario.taskId, runId: scenario.run.id })
    ).rejects.toThrow('Wait for the agent review to finish before starting a review.');
    await expect(
      scenario.service.startRun({ taskId: scenario.taskId })
    ).rejects.toThrow('Wait for the agent review to finish before starting agent work.');
    await expect(
      startedTurn(scenario.service, scenario.service.continueRun({
        taskId: scenario.taskId,
        runId: scenario.run.id,
        instruction: 'Fix the failing checks.'
      }))
    ).rejects.toThrow('Wait for the agent review to finish before starting follow-up work.');
    await expect(
      scenario.service.createDeliveryCommit({ taskId: scenario.taskId })
    ).rejects.toThrow('Wait for the agent review to finish before creating a delivery commit.');
    await expect(
      scenario.service.publishBranch({ taskId: scenario.taskId })
    ).rejects.toThrow('Wait for the agent review to finish before publishing the branch.');
    await expect(
      scenario.service.createPullRequest({ taskId: scenario.taskId })
    ).rejects.toThrow('Wait for the agent review to finish before opening a pull request.');
    await expect(
      scenario.service.transitionTask({ taskId: scenario.taskId, toPhase: 'DONE' })
    ).rejects.toThrow('Wait for the agent review to finish before changing this task.');

    const refreshed = await scenario.service.refreshGitHub({ taskId: scenario.taskId });
    expect(refreshed).toMatchObject({
      number: 82,
      headRefOid: 'fresh-head',
      status: 'OPEN_READY'
    });

    const snapshot = await scenario.serviceHarness.store.snapshot();
    const currentReview = snapshot.runs.find((candidate) => candidate.id === review?.id);
    expect(currentReview).toMatchObject({ mode: 'REVIEW', status: 'RUNNING' });
    expect(scenario.serviceHarness.agent.startedTurns).toHaveLength(1);
    expect(scenario.serviceHarness.agent.startedReviews).toHaveLength(1);
  }, 15_000);
});

describe('a read of the task\'s own pull request', () => {
  // Catches a pull request read that holds the task's action lock while GitHub answers, so Stop and
  // an answer to the agent are refused ("Refresh is already running for this task."), and a read
  // that lands after a newer one replaces it.
  it('never holds Stop or an answer to the agent, and gives way to a reading recorded meanwhile', async () => {
    const github = await serveCannedGitHub({
      repository: { owner: 'example', name: 'repo' },
      delayMs: 400,
      pulls: () => [{
        number: 82, url: 'https://github.com/example/repo/pull/82', state: 'OPEN', isDraft: false, headRefName: 'codex/review-pr-actions',
        headRefOid: 'fresh-head', baseRefName: 'main', title: 'Review and PR action task', reviewDecision: 'REVIEW_REQUIRED'
      }]
    });
    closers.push(github.close);
    const scenario = await createScenarioWithCompletedRun('task-monki-pr-read-holds-nothing', github.main);
    await recordPullRequestForRun(scenario.serviceHarness, scenario.taskId, scenario.run);
    const turn = await startedTurn(scenario.service, scenario.service.continueRun({
      taskId: scenario.taskId, runId: scenario.run.id, instruction: 'Keep going.'
    }));
    const agents = (scenario.service as unknown as { agents: { respondToInteraction(input: unknown): Promise<unknown> } }).agents;
    const answer = vi.spyOn(agents, 'respondToInteraction').mockResolvedValue({});

    const reading = scenario.service.refreshGitHub({ taskId: scenario.taskId });
    await vi.waitFor(() => expect(github.asked.length).toBeGreaterThan(0));
    await expect(scenario.service.respondToInteraction({
      taskId: scenario.taskId, runId: turn.id, interactionRequestId: 'interaction-1', decision: { action: 'ACCEPT' }
    } as never)).resolves.toBeDefined();
    expect(answer).toHaveBeenCalledOnce();
    await expect(scenario.service.cancelRun({ runId: turn.id })).resolves.toBeUndefined();
    // Another step records a reading while this one waits on GitHub: that one is newer and stays.
    await recordPullRequestForRun(scenario.serviceHarness, scenario.taskId, scenario.run);
    const newer = await scenario.serviceHarness.store.getLatestPullRequest(scenario.taskId);
    await expect(reading).resolves.toMatchObject({ id: newer!.id, headRefOid: 'old-head' });
    expect((await scenario.serviceHarness.store.getLatestPullRequest(scenario.taskId))?.id).toBe(newer!.id);
  }, 15_000);
});

async function createScenarioWithCompletedRun(
  name: string,
  gitHub?: DesktopGitHostMain
): Promise<{
  serviceHarness: TaskMonkiScenario;
  service: TaskMonkiScenario['service'];
  taskId: string;
  run: RunRecord;
}> {
  const serviceHarness = await createTaskMonkiScenario({ name, ...(gitHub ? { gitHosts: gitHub } : {}) });
  await git(serviceHarness.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/repo.git']);
  const task = await serviceHarness.createTask({
    title: 'Review and PR action task',
    prompt: 'Exercise review and PR action coordination.'
  });
  await prepareTestWorktree(serviceHarness.service, task.id);
  const run = await serviceHarness.service.startRun({ taskId: task.id });
  await serviceHarness.editWorktree(task.id);
  await serviceHarness.completeRun(run.id, 'Implementation finished.');
  return {
    serviceHarness,
    service: serviceHarness.service,
    taskId: task.id,
    run
  };
}

async function recordPullRequestForRun(
  scenario: TaskMonkiScenario,
  taskId: string,
  run: RunRecord
): Promise<void> {
  await scenario.store.recordPullRequestSync({
    pullRequest: {
      taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      number: 82,
      url: 'https://github.com/example/repo/pull/82',
      status: 'OPEN_READY',
      state: 'OPEN',
      isDraft: false,
      headRefName: 'codex/review-pr-actions',
      headRefOid: 'old-head',
      baseRefName: 'main',
      title: 'Review and PR action task'
    },
    ci: {
      taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'old-head',
      status: 'PASSING',
      requiredStatus: 'UNKNOWN',
      totalCount: 1,
      pendingCount: 0,
      passingCount: 1,
      failingCount: 0,
      skippedCount: 0,
      canceledCount: 0,
      checkDetails: []
    },
    reviews: {
      taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'old-head',
      status: 'NOT_REQUESTED'
    },
    merge: {
      taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'old-head',
      status: 'NOT_MERGED'
    }
  });
}
