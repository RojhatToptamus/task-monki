import fs from 'node:fs/promises';
import path from 'node:path';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import type { RunRecord } from '../../shared/contracts';
import type {
  AgentInteractionDecision,
  AgentInteractionRequestPayload,
  InteractionRequestType
} from '../../shared/agent';
import { serveCannedGitHub } from '../../testSupport/desktopGitHub';
import { git } from '../git/gitCli';
import {
  createScriptedAgentRuntimeFixture,
  TaskMonkiScenarioRegistry,
  type TaskMonkiScenario
} from '../../testSupport/taskMonkiScenario';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { AppEventBus } from '../runner/AppEventBus';
import { createDomainEvent } from '../storage/domainEvent';
import { TaskManagerService } from './TaskManagerService';
import { startedTurn } from '../../testSupport/startedTurn';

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

  it('observes post-run Git evidence after implementation completes', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-evidence-flow' });
    const task = await scenario.createTask({
      title: 'Evidence flow',
      prompt: 'Run through implementation evidence.'
    });

    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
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
    const run = await scenario.service.startRun({ taskId: task.id });
    const capture = holdPostRunCapture(scenario);
    // Every phase the task shows from the turn's completion until its Git outcome.
    const phases: string[] = [];
    const reconciled = scenario.waitForSnapshot((snapshot) => {
      const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);
      if (snapshot.runs.find((candidate) => candidate.id === run.id)?.status === 'COMPLETED') {
        phases.push(currentTask?.workflowPhase ?? 'MISSING');
      }
      return Boolean(
        snapshot.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId &&
          currentTask?.projection.implementationRetry?.runId === run.id
      );
    });
    await scenario.completeRun(run.id, 'Implemented the change.');
    await capture.entered;
    phases.push((await scenario.store.getTask(task.id))?.workflowPhase ?? 'MISSING');
    capture.release();
    const snapshot = await reconciled;
    const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);

    expect(phases).not.toContain('REVIEW');
    expect(currentTask?.workflowPhase).toBe('IN_PROGRESS');
    expect(currentTask?.projection.implementationRetry?.cause).toBe('NO_CHANGE');
    expect(currentTask?.projection.agentRun).toBe('COMPLETED');
    expect(currentTask?.projection.summary).toMatch(/without changing any files/);
    await expect(
      scenario.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' })
    ).rejects.toThrow(/without changing any files/);
  }, 15_000);

  it.each([
    ['declined', recordDeclinedCommand],
    ['canceled', recordCanceledCommand]
  ] as const)(
    'keeps a provider-completed implementation in progress when a %s execution produced no files changed',
    async (outcome, recordDecision) => {
      const scenario = await createTaskMonkiScenario({
        name: `task-monki-${outcome}-no-change`
      });
      const task = await scenario.createTask({
        title: 'Rejected command',
        prompt: 'Create a file with a command.'
      });
      await prepareTestWorktree(scenario.service, task.id);
      const run = await scenario.service.startRun({ taskId: task.id });
      await recordDecision(scenario, run);
      const retryReason = new RegExp(`${outcome}.*no files changed`, 'i');

      const reconciled = scenario.waitForSnapshot((snapshot) => {
        const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);
        const currentRun = snapshot.runs.find((candidate) => candidate.id === run.id);
        return Boolean(
          currentRun?.afterGitSnapshotId &&
            currentTask?.workflowPhase === 'IN_PROGRESS' &&
            currentTask.projection.requestedAction === 'FAILED'
        );
      });
      await scenario.completeRun(run.id, 'The requested command was not approved.');
      const reviewAttempt = expect(
        scenario.service.startReview({ taskId: task.id, runId: run.id })
      ).rejects.toThrow(retryReason);
      const snapshot = await reconciled;
      const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);
      const currentRun = snapshot.runs.find((candidate) => candidate.id === run.id);

      expect(currentRun?.status).toBe('COMPLETED');
      expect(currentTask?.projection.agentRun).toBe('COMPLETED');
      expect(currentTask?.projection.summary).toMatch(retryReason);
      expect(currentTask?.projection.implementationRetry?.cause).toBe('EXECUTION_REFUSED');
      expect(
        snapshot.events.some(
          (event) =>
            event.type === 'IMPLEMENTATION_OUTCOME_BLOCKED' && event.runId === run.id
        )
      ).toBe(true);
      await reviewAttempt;
      await expect(
        scenario.service.createDeliveryCommit({ taskId: task.id })
      ).rejects.toThrow(retryReason);
      await expect(
        scenario.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' })
      ).rejects.toThrow(retryReason);
      await expect(
        scenario.service.startRun({ taskId: task.id, mode: 'ANALYSIS' })
      ).rejects.toThrow(retryReason);
      const replacement = await startedTurn(scenario.service, scenario.service.retryRun({
        taskId: task.id,
        runId: run.id,
        strategy: 'SAME_SESSION'
      }));
      expect(replacement).toMatchObject({
        mode: 'RETRY',
        retryOfRunId: run.id,
        status: 'RUNNING'
      });
    },
    15_000
  );

  it('does not treat a declined MCP elicitation as rejected implementation execution', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-declined-mcp-elicitation'
    });
    const task = await scenario.createTask({
      title: 'Declined provider form',
      prompt: 'Finish without the optional provider form.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    await recordResolvedInteraction(scenario, run, {
      type: 'MCP_ELICITATION',
      request: {
        mode: 'form',
        serverName: 'optional-context',
        message: 'Share optional context?',
        requestedSchema: {}
      },
      decision: { interactionType: 'MCP_ELICITATION', action: 'DECLINE' },
      status: 'DECLINED'
    });

    await scenario.editWorktree(task.id);
    const postRunEvidence = scenario.waitForSnapshot((snapshot) =>
      snapshot.runs.some(
        (candidate) => candidate.id === run.id && Boolean(candidate.afterGitSnapshotId)
      )
    );
    await scenario.completeRun(run.id, 'Finished without optional context.');
    const snapshot = await postRunEvidence;
    const currentTask = snapshot.tasks.find((candidate) => candidate.id === task.id);

    expect(currentTask?.workflowPhase).toBe('REVIEW');
    expect(currentTask?.projection.implementationRetry).toBeUndefined();
  });

  it('allows review when implementation changed Git after an earlier declined execution', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-declined-with-change'
    });
    const task = await scenario.createTask({
      title: 'Declined optional command',
      prompt: 'Make the requested edit without the optional command.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    await recordDeclinedCommand(scenario, run);
    const worktree = await scenario.store.getCurrentWorktree(task.id);
    if (!worktree) throw new Error('Scenario worktree was not created.');
    await fs.writeFile(`${worktree.worktreePath}/implemented.txt`, 'implemented\n', 'utf8');

    const postRunEvidence = scenario.waitForSnapshot((snapshot) =>
      snapshot.runs.some(
        (candidate) => candidate.id === run.id && Boolean(candidate.afterGitSnapshotId)
      )
    );
    await scenario.completeRun(run.id, 'Implementation finished without the command.');
    const snapshot = await postRunEvidence;

    expect(snapshot.tasks.find((candidate) => candidate.id === task.id)?.workflowPhase).toBe(
      'REVIEW'
    );
    expect(
      snapshot.events.some(
        (event) => event.type === 'IMPLEMENTATION_OUTCOME_BLOCKED' && event.runId === run.id
      )
    ).toBe(false);
  });

  it('keeps storage open until terminal post-run evidence is recorded', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-evidence-shutdown'
    });
    const task = await scenario.createTask({
      title: 'Shutdown evidence flow',
      prompt: 'Finish while application shutdown begins.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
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
      prompt: 'Create a file after approval.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    await recordDeclinedCommand(scenario, run);
    let observeFailedCapture!: () => void;
    const failedCapture = new Promise<void>((resolve) => {
      observeFailedCapture = resolve;
    });
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementationOnce(async () => {
      observeFailedCapture();
      throw new Error('Transient Git inspection failure.');
    });

    await scenario.completeRun(run.id, 'The command was denied.');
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
      expect(recoveredTask?.workflowPhase).toBe('IN_PROGRESS');
      expect(recoveredTask?.projection.implementationRetry).toMatchObject({
        runId: run.id,
        reason: expect.stringMatching(/declined.*no files changed/i)
      });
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
    const run = await scenario.service.startRun({ taskId: task.id });
    await scenario.editWorktree(task.id);
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockRejectedValueOnce(new Error('Transient Git inspection failure.'));
    const settled = scenario.waitForEvent((event) => event.type === 'run.state.updated' && event.runId === run.id &&
      Object.prototype.hasOwnProperty.call(event.payload ?? {}, 'afterGitSnapshotId'));

    await scenario.completeRun(run.id, 'Implementation finished.');
    await settled;
    const detail = await scenario.service.getTaskDetail(task.id);
    expect(detail.task.workflowPhase).toBe('IN_PROGRESS');
    expect(detail.task.projection.implementationRetry).toBeUndefined();
    expect(detail.postRunEvidencePendingRunIds).not.toContain(run.id);
    expect(detail.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId).toBeUndefined();

    await expect(scenario.service.transitionTask({ taskId: task.id, toPhase: 'REVIEW' }))
      .resolves.toMatchObject({ workflowPhase: 'REVIEW' });
    const snapshot = await scenario.store.snapshot();
    expect(snapshot.runs.find((candidate) => candidate.id === run.id)?.afterGitSnapshotId).toBeTruthy();
    expect(snapshot.events.filter((event) => event.runId === run.id && event.type === 'IMPLEMENTATION_OUTCOME_READY'))
      .toHaveLength(1);
  }, 15_000);

  // A stop can come between the post-run snapshot and its outcome; a turn that changed nothing must
  // not stay in Review.
  it('decides on restart a completed turn whose post-run snapshot has no outcome yet', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-outcome-restart' });
    const task = await scenario.createTask({ title: 'Outcome restart', prompt: 'Add a file.' });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    const appendEvent = scenario.store.appendEvent.bind(scenario.store);
    let observeLostOutcome!: () => void;
    const lostOutcome = new Promise<void>((resolve) => { observeLostOutcome = resolve; });
    vi.spyOn(scenario.store, 'appendEvent').mockImplementation(async (event, ...rest) => {
      if (event.type === 'IMPLEMENTATION_OUTCOME_BLOCKED' || event.type === 'IMPLEMENTATION_OUTCOME_READY') {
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
      const recoveredTask = (await reopenedPersistence.tasks.snapshot()).tasks.find((candidate) => candidate.id === task.id);
      expect(recoveredTask?.workflowPhase).toBe('IN_PROGRESS');
      expect(recoveredTask?.projection.implementationRetry).toMatchObject({ runId: run.id, cause: 'NO_CHANGE' });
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
      prompt: 'Create a file after approval.'
    });
    await prepareTestWorktree(scenario.service, task.id);
    const run = await scenario.service.startRun({ taskId: task.id });
    await recordDeclinedCommand(scenario, run);
    let observeFailedCapture!: () => void;
    const failedCapture = new Promise<void>((resolve) => {
      observeFailedCapture = resolve;
    });
    vi.spyOn(scenario.store, 'recordGitSnapshot').mockImplementationOnce(async () => {
      observeFailedCapture();
      throw new Error('Transient Git inspection failure.');
    });

    await scenario.completeRun(run.id, 'The command was denied.');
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
      workflowPhase: 'IN_PROGRESS',
      resolution: 'NONE',
      projection: {
        merge: 'MERGED',
        implementationRetry: {
          runId: run.id,
          reason: expect.stringMatching(/declined.*no files changed/i)
        }
      }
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

async function recordDeclinedCommand(
  scenario: TaskMonkiScenario,
  run: RunRecord
): Promise<void> {
  return recordResolvedInteraction(scenario, run, {
    type: 'COMMAND_APPROVAL',
    request: {
      command: 'touch implemented.txt',
      startedAtMs: Date.now()
    },
    decision: { interactionType: 'COMMAND_APPROVAL', action: 'DECLINE' },
    status: 'DECLINED'
  });
}

async function recordCanceledCommand(
  scenario: TaskMonkiScenario,
  run: RunRecord
): Promise<void> {
  return recordResolvedInteraction(scenario, run, {
    type: 'COMMAND_APPROVAL',
    request: {
      command: 'touch implemented.txt',
      startedAtMs: Date.now()
    },
    decision: { interactionType: 'COMMAND_APPROVAL', action: 'CANCEL' },
    status: 'CANCELED'
  });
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

async function recordResolvedInteraction(
  scenario: TaskMonkiScenario,
  run: RunRecord,
  input: {
    type: InteractionRequestType;
    request: AgentInteractionRequestPayload;
    decision: AgentInteractionDecision;
    status: 'DECLINED' | 'CANCELED';
  }
): Promise<void> {
  const server = await scenario.runtimeStore.createAgentServer({
    runtimeId: run.runtimeId,
    runtimeKind: 'APP_SERVER',
    transport: 'STDIO',
    executable: 'scenario-agent',
    argv: ['serve']
  });
  await scenario.taskRuntime.updateRun(
    run.id,
    { serverInstanceId: server.id },
    `evidence-run-server:${run.id}`
  );
  const rawMessage = await scenario.runtimeStore.appendProtocolMessage(
    server.id,
    'INBOUND',
    JSON.stringify({
      method: 'session/request_permission',
      id: `resolved-${input.type.toLowerCase()}`
    })
  );
  const interaction = await scenario.taskRuntime.createInteractionRequest(
    {
      runtimeId: run.runtimeId,
      serverInstanceId: server.id,
      providerRequestId: `resolved-${input.type.toLowerCase()}`,
      taskId: run.taskId,
      iterationId: run.iterationId,
      runId: run.id,
      sessionId: run.sessionId,
      providerTurnId: run.providerTurnId,
      type: input.type,
      request: input.request,
      allowedActions: [input.status === 'CANCELED' ? 'CANCEL' : 'DECLINE'],
      policyWarnings: [],
      requestRawMessage: rawMessage
    },
    `evidence-interaction:${run.id}:${input.type}`
  );
  await scenario.taskRuntime.transitionInteractionRequest(
    interaction.id,
    'PENDING',
    {
      status: 'RESPONDING',
      decision: input.decision,
      respondedAt: new Date().toISOString()
    },
    `evidence-interaction-responding:${interaction.id}`
  );
  await scenario.taskRuntime.transitionInteractionRequest(
    interaction.id,
    'RESPONDING',
    {
      status: input.status,
      resolution: { outcome: input.status === 'CANCELED' ? 'canceled' : 'declined' },
      resolvedAt: new Date().toISOString()
    },
    `evidence-interaction-resolved:${interaction.id}`
  );
  const resolvedEvent = createDomainEvent({
    type: 'AGENT_INTERACTION_RESOLVED',
    taskId: run.taskId,
    iterationId: run.iterationId,
    runId: run.id,
    worktreeId: run.worktreeId,
    agentSessionId: run.sessionId,
    serverInstanceId: server.id,
    source: 'provider',
    payload: {
      interactionId: interaction.id,
      status: input.status,
      resumeConfirmed: true
    }
  });
  await scenario.taskRuntime.applyTaskRuntimeEvent(
    resolvedEvent,
    `evidence-interaction-event:${interaction.id}`
  );
}
