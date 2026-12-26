import fs from 'node:fs/promises';
import path from 'node:path';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import type { RunRecord } from '../../shared/contracts';
import { sameFiles } from '../../shared/gitContent';
import { serveCannedGitHub } from '../../testSupport/desktopGitHub';
import { git } from '../git/gitCli';
import {
  createScriptedAgentRuntimeFixture,
  TaskMonkiScenarioRegistry,
  type TaskMonkiScenario
} from '../../testSupport/taskMonkiScenario';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { AppEventBus } from '../runner/AppEventBus';
import { TaskManagerService } from './TaskManagerService';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();
const createTaskMonkiScenario = scenarios.create.bind(scenarios);

afterEach(async () => {
  await scenarios.dispose();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('TaskManagerService evidence flow', () => {
  it('commits nothing while no one is named, and as the name the person gave from then on', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-commit-identity' });
    const globalConfig = path.join(scenario.rootDir, 'gitconfig');
    await fs.writeFile(globalConfig, '');
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    await git(scenario.repositoryPath, ['config', '--unset', 'user.name']);
    const task = await scenario.createTask({ title: 'Commit identity', prompt: 'Change a file.' });
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    await scenario.editWorktree(task.id);

    await expect(scenario.service.createDeliveryCommit({ taskId: task.id })).rejects.toMatchObject({ code: 'COMMIT_IDENTITY_REQUIRED' });
    await scenario.service.updateAppSettings({ commitIdentity: { name: 'Dana Reyes', email: 'dana@example.invalid' } });
    expect((await scenario.service.createDeliveryCommit({ taskId: task.id })).commitsAheadOfBase).toBe(1);
    expect((await git(worktree.worktreePath, ['log', '-1', '--format=%an <%ae>|%cn <%ce>'])).trim())
      .toBe('Dana Reyes <dana@example.invalid>|Dana Reyes <dana@example.invalid>');
  });

  it('reads the same files as the same, however much of them is committed', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-same-files' });
    const task = await scenario.createTask({ title: 'Same files', prompt: 'Add two files.' });
    const { worktreePath } = await prepareTestWorktree(scenario.service, task.id);
    const now = () => scenario.service.refreshEvidence({ taskId: task.id });
    const before = await now();
    await fs.writeFile(path.join(worktreePath, 'one.txt'), 'one\n');
    await fs.writeFile(path.join(worktreePath, 'two.txt'), 'two\n');
    const written = await now();
    expect(sameFiles(before, written)).toBe(false);
    // The person commits one of them by themselves, and Task Monki the rest.
    await git(worktreePath, ['add', 'one.txt']);
    await git(worktreePath, ['commit', '-m', 'One']);
    const partly = await now();
    const committed = await scenario.service.createDeliveryCommit({ taskId: task.id });
    expect([partly.commitsAheadOfBase, committed.commitsAheadOfBase, committed.untrackedCount]).toEqual([1, 2, 0]);
    expect([sameFiles(written, partly), sameFiles(written, committed)]).toEqual([true, true]);
    await fs.writeFile(path.join(worktreePath, 'two.txt'), 'three\n');
    expect(sameFiles(written, await now())).toBe(false);
  });

  it('observes post-run Git evidence after implementation completes', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-evidence-flow' });
    const task = await scenario.createTask({
      title: 'Evidence flow',
      prompt: 'Run through implementation evidence.'
    });

    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    expect(run.status).toBe('RUNNING');
    expect(scenario.agent.startedTurns).toHaveLength(1);
    await scenario.editWorktree(task.id);
    const capture = holdPostRunCapture(scenario);

    const postRunEvidence = scenario.waitForSnapshot((snapshot) =>
      snapshot.runs.some(
        (candidate) => candidate.id === run.id && Boolean(candidate.afterGitSnapshotId)
      )
    );
    const settledUpdate = scenario.waitForEvent((event) =>
      event.type === 'run.state.updated' && event.runId === run.id &&
      Boolean((event.payload as { afterGitSnapshotId?: string } | undefined)?.afterGitSnapshotId)
    );
    await scenario.completeRun(run.id, 'Implementation finished.');
    // Until Task Monki's Git outcome is recorded, the completed turn stays In Progress, capturing.
    await capture.entered;
    expect((await scenario.service.getTaskDetail(task.id))).toMatchObject({
      task: { workflowPhase: 'IN_PROGRESS' },
      postRunEvidencePendingRunIds: [run.id]
    });
    capture.release();
    await settledUpdate;
    expect((await scenario.service.getTaskDetail(task.id)).postRunEvidencePendingRunIds)
      .not.toContain(run.id);
    const afterRunSnapshot = await postRunEvidence;
    const afterRunTask = afterRunSnapshot.tasks.find((candidate) => candidate.id === task.id);
    const completedRun = afterRunSnapshot.runs.find((candidate) => candidate.id === run.id);

    expect(afterRunTask?.workflowPhase).toBe('REVIEW');
    expect(afterRunTask?.projection.agentRun).toBe('COMPLETED');
    expect(completedRun?.afterGitSnapshotId).toBeTruthy();
  }, 15_000);

  // A turn that could not run a command can complete with no file change. Task Monki's own Git
  // evidence keeps it In Progress.
  it('keeps a completed implementation that changed no file in progress, whatever the agent said', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-no-change' });
    const task = await scenario.createTask({ title: 'No change', prompt: 'Add a file.' });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    const capture = holdPostRunCapture(scenario);
    // Every phase the task shows from the turn's completion until its Git outcome.
    const phases: string[] = [];
    const reconciled = scenario.waitForSnapshot((snapshot) => {
      const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);
      if (snapshot.runs.find((candidate) => candidate.id === run.id)?.status === 'COMPLETED') {
        phases.push(currentTask?.workflowPhase ?? 'MISSING');
      }
      return Boolean(snapshot.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId);
    });
    await scenario.completeRun(run.id, 'Implemented the change.');
    await capture.entered;
    phases.push((await scenario.store.getTask(task.id))?.workflowPhase ?? 'MISSING');
    capture.release();
    const snapshot = await reconciled;
    const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);

    expect(phases).not.toContain('REVIEW');
    expect(currentTask?.workflowPhase).toBe('IN_PROGRESS');
    expect(currentTask?.projection.agentRun).toBe('COMPLETED');
    await expect(
      scenario.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' })
    ).rejects.toThrow('No files changed yet.');
    await expect(scenario.service.startReview({ taskId: task.id, runId: run.id })).rejects.toThrow();
    expect(scenario.agent.startedReviews).toEqual([]);
  }, 15_000);

  it('keeps storage open until terminal post-run evidence is recorded', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-evidence-shutdown'
    });
    const task = await scenario.createTask({
      title: 'Shutdown evidence flow',
      prompt: 'Finish while application shutdown begins.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    const originalRecordGitSnapshot = scenario.store.recordGitSnapshot.bind(scenario.store);
    let releaseEvidence!: () => void;
    const evidenceGate = new Promise<void>((resolve) => {
      releaseEvidence = resolve;
    });
    let markEvidenceEntered!: () => void;
    const evidenceEntered = new Promise<void>((resolve) => {
      markEvidenceEntered = resolve;
    });
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementation(async (...input) => {
      markEvidenceEntered();
      await evidenceGate;
      return originalRecordGitSnapshot(...input);
    });
    const updateRun = vi.spyOn(scenario.taskRuntime, 'updateRun');
    const closeStore = vi.spyOn(scenario.store, 'close');

    await scenario.completeRun(run.id, 'Implementation finished during shutdown.');
    await evidenceEntered;
    expect((await scenario.service.getTaskDetail(task.id)).postRunEvidencePendingRunIds)
      .toContain(run.id);
    const settledUpdate = scenario.waitForEvent((event) =>
      event.type === 'run.state.updated' && event.runId === run.id &&
      Boolean((event.payload as { afterGitSnapshotId?: string } | undefined)?.afterGitSnapshotId)
    );
    const shutdown = scenario.service.shutdown();
    await Promise.resolve();
    expect(closeStore).not.toHaveBeenCalled();

    releaseEvidence();
    await settledUpdate;
    await expect(shutdown).resolves.toBeUndefined();
    expect(updateRun).toHaveBeenCalledWith(
      run.id,
      expect.objectContaining({ afterGitSnapshotId: expect.any(String) }),
      expect.any(String)
    );
    expect(closeStore).toHaveBeenCalledOnce();
  });

  it('reconciles missing post-run outcome evidence when the service restarts', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-evidence-restart'
    });
    const task = await scenario.createTask({
      title: 'Restart reconciliation',
      prompt: 'Create a file.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.editWorktree(task.id);
    let observeFailedCapture!: () => void;
    const failedCapture = new Promise<void>((resolve) => {
      observeFailedCapture = resolve;
    });
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementationOnce(async () => {
      observeFailedCapture();
      throw new Error('Transient Git inspection failure.');
    });

    await scenario.completeRun(run.id, 'Created the file.');
    await failedCapture;
    await scenario.service.shutdown();
    await scenario.persistence.close();

    const reopenedPersistence = await openTestPersistence(
      scenario.persistence.paths.profileRoot
    );
    const reopenedStore = reopenedPersistence.tasks;
    const recoveredRuntime = createScriptedAgentRuntimeFixture(reopenedPersistence);
    const recoveredService = new TaskManagerService(
      reopenedStore,
      scenario.repositoryPath,
      new AppEventBus(),
      { ...testServiceExecutables(),
        ...recoveredRuntime.serviceOptions,
        worktreeRoot: scenario.worktreeRoot
      }
    );
    try {
      await recoveredService.init();
      const recovered = await reopenedStore.snapshot();
      const recoveredTask = recovered.tasks.find(
        (candidate) => candidate.id === task.id
      );
      const recoveredRun = recovered.runs.find(
        (candidate) => candidate.id === run.id
      );

      expect(recoveredRun?.afterGitSnapshotId).toBeTruthy();
      expect(recoveredTask?.workflowPhase).toBe('REVIEW');
    } finally {
      await recoveredService.shutdown();
      await reopenedPersistence.close();
    }
  }, 15_000);

  // A failed capture leaves the task In Progress without an outcome, never in Review with the
  // pre-run tree; Move to review captures again and decides.
  it('keeps a turn whose post-run capture failed in progress until Move to review decides it', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-failed-capture' });
    const task = await scenario.createTask({ title: 'Failed capture', prompt: 'Add a file.' });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.editWorktree(task.id);
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockRejectedValueOnce(new Error('Transient Git inspection failure.'));
    const settled = scenario.waitForEvent((event) => event.type === 'run.state.updated' && event.runId === run.id &&
      Object.prototype.hasOwnProperty.call(event.payload ?? {}, 'afterGitSnapshotId'));

    await scenario.completeRun(run.id, 'Implementation finished.');
    await settled;
    const detail = await scenario.service.getTaskDetail(task.id);
    expect(detail.task.workflowPhase).toBe('IN_PROGRESS');
    expect(detail.postRunEvidencePendingRunIds).not.toContain(run.id);
    expect(detail.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId).toBeUndefined();

    await expect(scenario.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' }))
      .resolves.toMatchObject({ workflowPhase: 'REVIEW' });
    const snapshot = await scenario.store.snapshot();
    expect(snapshot.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId).toBeTruthy();
    expect(snapshot.events.filter((event) => event.runId === run.id && event.type === 'IMPLEMENTATION_OUTCOME_READY'))
      .toHaveLength(1);
  }, 15_000);

  // A stop can come between the post-run snapshot and its outcome.
  it('decides on restart a completed turn whose post-run snapshot has no outcome yet', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-outcome-restart' });
    const task = await scenario.createTask({ title: 'Outcome restart', prompt: 'Add a file.' });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.editWorktree(task.id);
    const appendEvent = scenario.store.appendEvent.bind(scenario.store);
    let observeLostOutcome!: () => void;
    const lostOutcome = new Promise<void>((resolve) => { observeLostOutcome = resolve; });
    vi.spyOn(scenario.store, 'appendEvent').mockImplementation(async (event, ...rest) => {
      if (event.type === 'IMPLEMENTATION_OUTCOME_READY') {
        observeLostOutcome();
        throw new Error('The host stopped.');
      }
      return appendEvent(event, ...rest);
    });

    await scenario.completeRun(run.id, 'Implemented the change.');
    await lostOutcome;
    await scenario.service.shutdown();
    await scenario.persistence.close();

    const reopenedPersistence = await openTestPersistence(scenario.persistence.paths.profileRoot);
    const recoveredRuntime = createScriptedAgentRuntimeFixture(reopenedPersistence);
    const recoveredService = new TaskManagerService(reopenedPersistence.tasks, scenario.repositoryPath, new AppEventBus(), {
      ...testServiceExecutables(), ...recoveredRuntime.serviceOptions, worktreeRoot: scenario.worktreeRoot
    });
    try {
      const before = await reopenedPersistence.tasks.snapshot();
      expect(before.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId).toBeTruthy();
      expect(before.tasks.find((candidate) => candidate.id === task.id)?.workflowPhase).toBe('IN_PROGRESS');
      await recoveredService.init();
      const recovered = await reopenedPersistence.tasks.snapshot();
      expect(recovered.tasks.find((candidate) => candidate.id === task.id)?.workflowPhase).toBe('REVIEW');
      expect(recovered.events.filter((event) => event.runId === run.id && event.type === 'IMPLEMENTATION_OUTCOME_READY')).toHaveLength(1);
    } finally {
      await recoveredService.shutdown();
      await reopenedPersistence.close();
    }
  }, 15_000);

  it('reconciles missing post-run evidence before recording a merged GitHub refresh', async () => {
    const github = await serveCannedGitHub({
      repository: { owner: 'example', name: 'repo' },
      pulls: () => [{
        number: 82, url: 'https://github.com/example/repo/pull/82', state: 'MERGED', isDraft: false, headRefName: 'codex/reconcile-before-merge',
        headRefOid: 'head', baseRefName: 'main', title: 'Reconcile before merge', mergedAt: '2026-07-19T12:00:00.000Z',
        mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED'
      }]
    });
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-evidence-before-merge',
      gitHosts: github.main,
    });
    await git(scenario.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/repo.git']);
    const task = await scenario.createTask({
      title: 'Reconcile before merge',
      prompt: 'Create a file.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.editWorktree(task.id);
    let observeFailedCapture!: () => void;
    const failedCapture = new Promise<void>((resolve) => {
      observeFailedCapture = resolve;
    });
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementationOnce(async () => {
      observeFailedCapture();
      throw new Error('Transient Git inspection failure.');
    });

    await scenario.completeRun(run.id, 'Created the file.');
    await failedCapture;
    await recordOpenPullRequest(scenario, run);

    await expect(scenario.service.refreshGitHub({ taskId: task.id })).resolves.toMatchObject({
      number: 82,
      status: 'MERGED'
    });
    const snapshot = await scenario.store.snapshot();
    expect(
      snapshot.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId
    ).toBeTruthy();
    expect(snapshot.tasks.find((candidate) => candidate.id === task.id)).toMatchObject({
      // The turn's own file is not part of what was merged, so the task is not finished.
      workflowPhase: 'REVIEW',
      resolution: 'NONE',
      projection: { merge: 'MERGED' }
    });
    await github.close();
  });
});

/** Holds the next post-run Git snapshot until `release`, to read the task while its outcome is pending. */
function holdPostRunCapture(scenario: TaskMonkiScenario): { entered: Promise<void>; release: () => void } {
  const record = scenario.store.recordGitSnapshot.bind(scenario.store);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementationOnce(async (...input) => {
    enter();
    await gate;
    return record(...input);
  });
  return { entered, release };
}

async function recordOpenPullRequest(
  scenario: TaskMonkiScenario,
  run: RunRecord
): Promise<void> {
  const worktree = await scenario.store.getCurrentWorktree(run.taskId);
  if (!worktree) throw new Error('Scenario worktree was not created.');
  await scenario.store.recordPullRequestSync({
    pullRequest: {
      taskId: run.taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      number: 82,
      url: 'https://github.com/example/repo/pull/82',
      status: 'OPEN_READY',
      state: 'OPEN',
      isDraft: false,
      headRefName: worktree.branchName,
      headRefOid: 'head',
      baseRefName: 'main'
    },
    ci: {
      taskId: run.taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'head',
      status: 'PASSING',
      requiredStatus: 'PASSING',
      totalCount: 1,
      pendingCount: 0,
      passingCount: 1,
      failingCount: 0,
      skippedCount: 0,
      canceledCount: 0,
      checkDetails: []
    },
    reviews: {
      taskId: run.taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'head',
      status: 'NOT_REQUESTED'
    },
    merge: {
      taskId: run.taskId,
      iterationId: run.iterationId,
      worktreeId: run.worktreeId,
      pullRequestNumber: 82,
      headSha: 'head',
      status: 'NOT_MERGED'
    }
  });
}
