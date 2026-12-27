import { prepareTestWorktree } from '../../testSupport/prepareWorktree';
import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git } from '../git/gitCli';
import { parsePrView } from '../github/GitHubService';
import { WorktreeService } from '../worktree/WorktreeService';
import { SqliteTaskStore } from '../storage/SqliteTaskStore';
import {
  createScriptedAgentRuntimeFixture,
  TaskMonkiScenarioRegistry,
  type TaskMonkiScenario
} from '../../testSupport/taskMonkiScenario';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { desktopAccess, lendingService, serveCannedGitHub, type CannedPullRequest, type DesktopGitHostMain } from '../../testSupport/desktopGitHub';
import { TaskManagerService } from './TaskManagerService';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();
const createTaskMonkiScenario = scenarios.create.bind(scenarios);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await scenarios.dispose();
});

describe('TaskManagerService crash recovery', () => {
  it('does not publish duplicate worktree or Git evidence when startup observes no change', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-unchanged-restart'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    const before = await scenario.store.snapshot();

    const restarted = await restartScenario(scenario);
    try {
      const after = await restarted.store.snapshot();
      expect(
        after.gitSnapshots.filter(
          (candidate) => candidate.worktreeId === worktree.id
        )
      ).toHaveLength(
        before.gitSnapshots.filter(
          (candidate) => candidate.worktreeId === worktree.id
        ).length
      );
      expect(
        after.events.filter(
          (event) =>
            event.worktreeId === worktree.id &&
            ['WORKTREE_VERIFIED', 'GIT_SNAPSHOT_CAPTURED'].includes(event.type)
        )
      ).toHaveLength(
        before.events.filter(
          (event) =>
            event.worktreeId === worktree.id &&
            ['WORKTREE_VERIFIED', 'GIT_SNAPSHOT_CAPTURED'].includes(event.type)
        ).length
      );
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('says after a power cut that the folder is there, and makes it whole for the person\'s word or the next message', async () => {
    const scenario = await createTaskMonkiScenario({ name: 'task-monki-power-cut' });
    const tasks = [await scenario.createTask(), await scenario.createTask()];
    const folders: string[] = [];
    for (const task of tasks) {
      const { worktreePath, branchName } = await prepareTestWorktree(scenario.service, task.id);
      folders.push(worktreePath);
      await fs.writeFile(path.join(worktreePath, 'mine.ts'), 'export {};\n');
      const link = path.join(worktreePath, '.git');
      const own = (await fs.readFile(link, 'utf8')).replace('gitdir:', '').trim();
      for (const file of [link, path.join(own, '../../refs/heads', branchName), ...['gitdir', 'commondir', 'index', 'HEAD'].map((name) => path.join(own, name))]) await fs.writeFile(file, '');
    }
    const restarted = await restartScenario(scenario);
    try {
      for (const { id } of tasks) {
        expect(await restarted.store.getCurrentWorktree(id)).toMatchObject({ status: 'MISSING', damaged: true, error: 'Its folder is there, but Git can no longer read it.' });
        expect((await restarted.store.getTask(id))?.projection).toMatchObject({ worktree: 'MISSING', worktreeDamaged: true });
      }
      expect(await restarted.service.prepareWorktree({ taskId: tasks[0]!.id, intent: 'RECOVER' })).toMatchObject({ outcome: 'PREPARED', worktree: { status: 'PRESENT' } });
      expect((await restarted.store.getTask(tasks[0]!.id))?.projection.worktreeDamaged).toBeUndefined();
      await sendTurn(restarted.service, { taskId: tasks[1]!.id });
      for (const folder of folders) {
        expect(await fs.readFile(path.join(folder, 'mine.ts'), 'utf8')).toBe('export {};\n');
        expect(await git(folder, ['status', '--porcelain'])).toContain('?? mine.ts');
      }
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('keeps a completed review recorded once, with no new Git evidence, across repeated restarts', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-review-restart'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    const implementation = await sendTurn(scenario.service, { taskId: task.id });
    await fs.writeFile(path.join(worktree.worktreePath, 'feature.ts'), 'export const value = 1;\n');
    await scenario.completeRun(implementation.id, 'Implemented the feature module.');
    scenario.agent.nextRuntimeTurnResult = { output: 'Looked at the diff; no structured verdict.' };
    const review = await scenario.service.startReview({ taskId: task.id, runId: implementation.id });
    await scenario.waitForSnapshot((state) =>
      state.tasks.find((candidate) => candidate.id === task.id)?.projection.agentReview?.status ===
        'INCONCLUSIVE' &&
      Boolean(state.runs.find((candidate) => candidate.id === review.id)?.afterGitSnapshotId));
    // Shutdown drains the post-run evidence that a terminal event triggers.
    await scenario.service.shutdown();
    await scenario.persistence.close();
    const recorded = await readReviewRecord(scenario, review.id);
    expect(recorded.completions).toHaveLength(1);
    // The run keeps the provider's completion time after post-run evidence is captured.
    expect(recorded.endedAt).toBe(recorded.completions[0]!.occurredAt);

    for (let restart = 0; restart < 2; restart += 1) {
      const restarted = await openRestartedScenario(scenario);
      await restarted.close();
      expect(await readReviewRecord(scenario, review.id)).toEqual(recorded);
    }
  }, 30_000);

  it('adopts a created worktree and commit whose completion was not persisted', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-worktree-commit'
    });
    const task = await scenario.createTask();
    const baseSha = (await git(scenario.repositoryPath, ['rev-parse', 'HEAD'])).trim();
    const created = await scenario.store.createIterationAndWorktree({
      task,
      branchName: 'task-monki/recover-created-worktree',
      worktreePath: path.join(scenario.worktreeRoot, task.id),
      baseRef: 'main',
      baseSha
    });
    const actual = await new WorktreeService(scenario.worktreeRoot).create(
      created.worktree,
      scenario.repositoryPath
    );
    await fs.writeFile(path.join(actual.worktreePath, 'recovered.txt'), 'recovered\n');
    await git(actual.worktreePath, ['add', 'recovered.txt']);
    await git(actual.worktreePath, ['commit', '-m', 'Commit before crash']);
    const committedHead = (await git(actual.worktreePath, ['rev-parse', 'HEAD'])).trim();

    const restarted = await restartScenario(scenario);
    try {
      const snapshot = await restarted.store.snapshot();
      expect(
        snapshot.worktrees.find((worktree) => worktree.id === created.worktree.id)
      ).toMatchObject({
        id: created.worktree.id,
        status: 'PRESENT',
        headSha: committedHead
      });
      expect(
        snapshot.gitSnapshots.find(
          (candidate) => candidate.worktreeId === created.worktree.id
        )
      ).toMatchObject({
        headSha: committedHead,
        status: 'COMMITTED_UNPUSHED'
      });
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('marks an absent interrupted worktree missing and retries the same owned record explicitly', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-retry-worktree'
    });
    const task = await scenario.createTask();
    const baseSha = (await git(scenario.repositoryPath, ['rev-parse', 'HEAD'])).trim();
    const created = await scenario.store.createIterationAndWorktree({
      task,
      branchName: 'task-monki/retry-missing-worktree',
      worktreePath: path.join(scenario.worktreeRoot, task.id),
      baseRef: 'main',
      baseSha
    });

    const restarted = await restartScenario(scenario);
    try {
      await expect(restarted.store.getCurrentWorktree(task.id)).resolves.toMatchObject({
        id: created.worktree.id,
        status: 'MISSING'
      });
      const retried = await prepareTestWorktree(restarted.service, task.id);
      expect(retried).toMatchObject({
        id: created.worktree.id,
        iterationId: created.iteration.id,
        status: 'PRESENT'
      });
      expect((await restarted.store.snapshot()).iterations).toHaveLength(1);
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('marks repository and worktree evidence unavailable when the checkout moved while stopped', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-moved-repository'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    await fs.rename(
      scenario.repositoryPath,
      path.join(scenario.rootDir, 'repository-moved')
    );

    const restarted = await restartScenario(scenario);
    try {
      await expect(
        restarted.store.getRepository(scenario.repositoryId)
      ).resolves.toMatchObject({ status: 'MISSING' });
      await expect(
        restarted.store.getCurrentWorktree(task.id)
      ).resolves.toMatchObject({
        id: worktree.id,
        status: 'ERROR',
        error: expect.stringContaining('could not be read after a restart')
      });
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('adopts a remotely completed push and does not repeat it after restart', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-push'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    await fs.writeFile(path.join(worktree.worktreePath, 'push.txt'), 'push\n');
    await git(worktree.worktreePath, ['add', 'push.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Push before crash']);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    const remotePath = path.join(scenario.rootDir, 'remote.git');
    await git(scenario.rootDir, ['init', '--bare', remotePath]);
    await git(worktree.worktreePath, ['remote', 'add', 'origin', remotePath]);
    await scenario.store.recordBranchPublishRequested(
      task,
      worktree,
      'origin',
      headSha
    );
    await git(worktree.worktreePath, ['push', '--set-upstream', 'origin', 'HEAD']);

    const restarted = await restartScenario(scenario);
    try {
      const publications = (await restarted.store.snapshot()).branchPublications
        .filter((publication) => publication.iterationId === worktree.iterationId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      expect(publications[0]).toMatchObject({
        status: 'PUSHED',
        headSha
      });
      expect(
        (await git(worktree.worktreePath, [
          'ls-remote',
          '--heads',
          'origin',
          `refs/heads/${worktree.branchName}`
        ])).trim()
      ).toContain(headSha);
      expect(publications.filter((publication) => publication.status === 'PUSHING')).toHaveLength(1);
      expect(publications.filter((publication) => publication.status === 'PUSHED')).toHaveLength(1);
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('turns an unstarted persisted push into a proven retryable failure', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-unstarted-push'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    await fs.writeFile(path.join(worktree.worktreePath, 'not-pushed.txt'), 'pending\n');
    await git(worktree.worktreePath, ['add', 'not-pushed.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Pending push']);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    const remotePath = path.join(scenario.rootDir, 'empty-remote.git');
    await git(scenario.rootDir, ['init', '--bare', remotePath]);
    await git(worktree.worktreePath, ['remote', 'add', 'origin', remotePath]);
    await scenario.store.recordBranchPublishRequested(
      task,
      worktree,
      'origin',
      headSha
    );

    const restarted = await restartScenario(scenario);
    try {
      const latest = (await restarted.store.snapshot()).branchPublications
        .filter((publication) => publication.iterationId === worktree.iterationId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
      expect(latest).toMatchObject({ status: 'FAILED', headSha });
      expect(latest.error).toMatch(/push again/iu);
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('rechecks an ambiguous push before creating a local delivery commit', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recheck-before-commit'
    });
    const task = await scenario.createTask();
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    const worktree = await scenario.store.getCurrentWorktree(task.id);
    if (!worktree) throw new Error('Scenario worktree was not created.');
    await fs.writeFile(path.join(worktree.worktreePath, 'implemented.txt'), 'implemented\n');
    await git(worktree.worktreePath, ['add', 'implemented.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Implementation']);
    const attemptedHead = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    await scenario.completeRun(run.id, 'Implementation finished.');

    const remotePath = path.join(scenario.rootDir, 'mismatched-remote.git');
    await git(scenario.rootDir, ['init', '--bare', remotePath]);
    await git(worktree.worktreePath, ['remote', 'add', 'origin', remotePath]);
    await git(worktree.worktreePath, [
      'push',
      'origin',
      `${worktree.baseSha}:refs/heads/${worktree.branchName}`
    ]);
    await scenario.store.recordBranchPublishRequested(
      task,
      worktree,
      'origin',
      attemptedHead
    );
    await fs.writeFile(path.join(worktree.worktreePath, 'after-push.txt'), 'still dirty\n');

    await expect(
      scenario.service.publishBranch({ taskId: task.id })
    ).rejects.toThrow(/Remote branch is at/);
    expect(
      (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim()
    ).toBe(attemptedHead);
    expect(await git(worktree.worktreePath, ['status', '--porcelain'])).toContain(
      'after-push.txt'
    );
    await scenario.service.shutdown();
  }, 30_000);

  it('rechecks an ambiguous push before a pull request action auto-commits', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recheck-pr-before-commit'
    });
    const task = await scenario.createTask();
    await prepareTestWorktree(scenario.service, task.id);
    const run = await sendTurn(scenario.service, { taskId: task.id });
    const worktree = await scenario.store.getCurrentWorktree(task.id);
    if (!worktree) throw new Error('Scenario worktree was not created.');
    await fs.writeFile(path.join(worktree.worktreePath, 'implemented.txt'), 'implemented\n');
    await git(worktree.worktreePath, ['add', 'implemented.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Implementation']);
    const attemptedHead = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    await scenario.completeRun(run.id, 'Implementation finished.');

    const remotePath = path.join(scenario.rootDir, 'mismatched-pr-remote.git');
    await git(scenario.rootDir, ['init', '--bare', remotePath]);
    await git(worktree.worktreePath, ['remote', 'add', 'origin', remotePath]);
    // The folder delivers to its GitLab project; a Local only folder opens no pull request at all.
    await git(worktree.worktreePath, ['remote', 'add', 'upstream', 'https://gitlab.com/acme/tools.git']);
    await git(worktree.worktreePath, [
      'push',
      'origin',
      `${worktree.baseSha}:refs/heads/${worktree.branchName}`
    ]);
    await scenario.store.recordBranchPublishRequested(
      task,
      worktree,
      'origin',
      attemptedHead
    );
    await fs.writeFile(path.join(worktree.worktreePath, 'after-push.txt'), 'still dirty\n');

    await expect(
      scenario.service.createPullRequest({ taskId: task.id })
    ).rejects.toThrow(/Remote branch is at/);
    expect(
      (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim()
    ).toBe(attemptedHead);
    expect(await git(worktree.worktreePath, ['status', '--porcelain'])).toContain(
      'after-push.txt'
    );
    await scenario.service.shutdown();
  }, 30_000);

  it('rechecks an ambiguous push and adopts a later externally completed result', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recheck-ambiguous-push'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    await fs.writeFile(path.join(worktree.worktreePath, 'ambiguous.txt'), 'local\n');
    await git(worktree.worktreePath, ['add', 'ambiguous.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Attempted push']);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    const remotePath = path.join(scenario.rootDir, 'ambiguous-remote.git');
    await git(scenario.rootDir, ['init', '--bare', remotePath]);
    await git(worktree.worktreePath, ['remote', 'add', 'origin', remotePath]);
    await git(worktree.worktreePath, [
      'push',
      'origin',
      `${worktree.baseSha}:refs/heads/${worktree.branchName}`
    ]);
    await scenario.store.recordBranchPublishRequested(
      task,
      worktree,
      'origin',
      headSha
    );

    const firstRestart = await restartScenario(scenario);
    const ambiguous = (await firstRestart.store.snapshot()).branchPublications
      .filter((publication) => publication.iterationId === worktree.iterationId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    expect(ambiguous).toMatchObject({ status: 'AMBIGUOUS', headSha });
    await firstRestart.close();

    const unchangedRestart = await openRestartedScenario(scenario);
    const unchangedPublications = (await unchangedRestart.store.snapshot()).branchPublications
      .filter((publication) => publication.iterationId === worktree.iterationId);
    expect(
      unchangedPublications.filter(
        (publication) => publication.status === 'AMBIGUOUS'
      )
    ).toHaveLength(1);

    await git(worktree.worktreePath, [
      'push',
      '--force',
      'origin',
      `HEAD:refs/heads/${worktree.branchName}`
    ]);
    await unchangedRestart.close();

    const completedRestart = await openRestartedScenario(scenario);
    try {
      const publications = (await completedRestart.store.snapshot()).branchPublications
        .filter((publication) => publication.iterationId === worktree.iterationId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      expect(publications[0]).toMatchObject({ status: 'PUSHED', headSha });
      expect(
        publications.filter((publication) => publication.status === 'AMBIGUOUS')
      ).toHaveLength(1);
      expect(
        publications.filter((publication) => publication.status === 'PUSHING')
      ).toHaveLength(1);
    } finally {
      await completedRestart.close();
    }
  }, 30_000);

  it('adopts a PR created before the local create result was persisted', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-pr'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    const github = await cannedGitHub(scenario, () => [pull(42, worktree.branchName, headSha, 'Recovered PR')]);
    await scenario.store.recordPullRequestCreateRequested(task, worktree);

    const restarted = await restartScenario(scenario, github.main);
    try {
      const snapshot = await restarted.store.snapshot();
      expect(snapshot.pullRequests[0]).toMatchObject({
        number: 42,
        status: 'OPEN_DRAFT',
        headRefOid: headSha
      });
      expect(
        snapshot.tasks.find((candidate) => candidate.id === task.id)
      ).toMatchObject({
        workflowPhase: 'IN_REVIEW'
      });
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('records an honest failure when interrupted PR recovery cannot inspect GitHub', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-failed-pr-recovery'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    const github = await cannedGitHub(scenario, () => [], { failing: () => true });
    await scenario.store.recordPullRequestCreateRequested(task, worktree);

    const restarted = await restartScenario(scenario, github.main);
    try {
      const snapshot = await restarted.store.snapshot();
      expect(snapshot.pullRequests).toHaveLength(0);
      expect(snapshot.events).toContainEqual(
        expect.objectContaining({
          type: 'GITHUB_SYNC_FAILED',
          taskId: task.id,
          payload: expect.objectContaining({
            operation: 'pull-request-recovery'
          })
        })
      );
      // It looked for the pull request, and opened none.
      expect(github.asked.some(({ query }) => query.includes('pullRequests(states: OPEN'))).toBe(true);
      expect(github.asked.some(({ query }) => /mutation|createPullRequest/u.test(query))).toBe(false);
    } finally {
      await restarted.close();
    }
  }, 20_000);

  it('keeps the last complete GitHub snapshot without repeating an interrupted refresh', async () => {
    const scenario = await createTaskMonkiScenario({
      name: 'task-monki-recover-github-refresh'
    });
    const task = await scenario.createTask();
    const worktree = await prepareTestWorktree(scenario.service, task.id);
    const headSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    await scenario.store.recordPullRequestSync(
      parsePrView(
        {
          number: 43,
          url: 'https://github.com/example/repo/pull/43',
          state: 'OPEN',
          isDraft: true,
          headRefOid: headSha,
          headRefName: worktree.branchName,
          baseRefName: 'main',
          title: 'Last complete snapshot',
          statusCheckRollup: []
        },
        worktree
      )
    );
    const github = await cannedGitHub(scenario, () => [pull(43, worktree.branchName, headSha, 'Explicitly refreshed snapshot')]);

    const restarted = await restartScenario(scenario, github.main);
    try {
      // Restarting asks GitHub nothing: no delivery was interrupted.
      expect(github.asked).toEqual([]);
      expect((await restarted.store.getLatestPullRequest(task.id))?.title).toBe(
        'Last complete snapshot'
      );

      const refreshed = await restarted.service.refreshGitHub({ taskId: task.id });
      expect(refreshed?.title).toBe('Explicitly refreshed snapshot');
      expect(github.asked.some(({ query, variables }) => query.includes('PullRequestStatus') && variables.number === 43)).toBe(true);
    } finally {
      await restarted.close();
    }
  }, 20_000);
});

/** A pull request of example/repo as GitHub answers it. */
function pull(number: number, headRefName: string, headRefOid: string, title: string): CannedPullRequest {
  return {
    number, url: `https://github.com/example/repo/pull/${number}`, state: 'OPEN', isDraft: true, mergedAt: null, reviewDecision: '',
    headRefOid, headRefName, baseRefName: 'main', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN', title
  };
}

/** The checkout delivers to example/repo, which GitHub answers as `pulls` says, through This computer's link. */
async function cannedGitHub(scenario: TaskMonkiScenario, pulls: () => CannedPullRequest[], options: { failing?: () => boolean } = {}) {
  await git(scenario.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/repo.git']);
  const github = await serveCannedGitHub({ repository: { owner: 'example', name: 'repo' }, pulls, ...options });
  closers.push(github.close);
  return github;
}

async function restartScenario(
  scenario: TaskMonkiScenario,
  gitHub?: DesktopGitHostMain
): Promise<RestartedScenario> {
  await scenario.service.shutdown();
  await scenario.persistence.close();
  return openRestartedScenario(scenario, gitHub);
}

async function openRestartedScenario(
  scenario: TaskMonkiScenario,
  gitHub?: DesktopGitHostMain
): Promise<RestartedScenario> {
  const persistence = await openTestPersistence(scenario.persistence.paths.profileRoot);
  const store = persistence.tasks;
  const scriptedRuntime = createScriptedAgentRuntimeFixture(persistence);
  // Its recovery reads GitHub with This computer's link, as composeHost gives it.
  let built: TaskManagerService | undefined;
  const gitHostAccess = gitHub ? desktopAccess(gitHub, () => built!) : undefined;
  const service = new TaskManagerService(store, scenario.repositoryPath, undefined, { ...testServiceExecutables(),
    ...(gitHostAccess ? { gitHostAccess } : {}),
    ...scriptedRuntime.serviceOptions,
    worktreeRoot: scenario.worktreeRoot
  });
  built = service;
  await service.init();
  return {
    store,
    service: gitHostAccess ? lendingService(service, gitHostAccess) : service,
    async close() {
      await service.shutdown();
      await persistence.close();
    }
  };
}

interface RestartedScenario {
  store: SqliteTaskStore;
  service: TaskManagerService;
  close(): Promise<void>;
}

/** What a review run leaves in History and Git evidence, read from the closed profile. */
async function readReviewRecord(scenario: TaskMonkiScenario, reviewRunId: string) {
  const persistence = await openTestPersistence(scenario.persistence.paths.profileRoot);
  try {
    await persistence.agentRuntime.init();
    const state = await persistence.tasks.snapshot();
    return {
      completions: state.events.filter(
        (event) => event.runId === reviewRunId && event.type === 'AGENT_RUN_COMPLETED'
      ),
      endedAt: state.runs.find((run) => run.id === reviewRunId)?.endedAt,
      gitSnapshotIds: state.gitSnapshots.map((snapshot) => snapshot.id),
      gitEvidenceEvents: state.events.filter((event) =>
        ['WORKTREE_VERIFIED', 'DIFF_ARTIFACT_CREATED', 'GIT_SNAPSHOT_CAPTURED'].includes(event.type)
      ).length
    };
  } finally {
    await persistence.close();
  }
}
