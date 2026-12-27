import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorktreeBaseOption } from '../../shared/contracts';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';
import { sendTurn } from '../../testSupport/chatTurn';

const scenarios = new TaskMonkiScenarioRegistry();
afterEach(() => scenarios.dispose());

describe('Explicit worktree base selection', () => {
  it('uses the selected local branch without copying dirty source files or switching the source checkout', async () => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    const sourceBranch = (await git(scenario.repositoryPath, ['branch', '--show-current'])).trim();
    await git(scenario.repositoryPath, ['checkout', '-b', 'backend-contract']);
    const featureSha = await scenario.commitFile('contract.txt', 'version 2\n');
    await git(scenario.repositoryPath, ['checkout', sourceBranch]);
    await fs.writeFile(path.join(scenario.repositoryPath, 'README.md'), 'source edit\n');
    await fs.writeFile(path.join(scenario.repositoryPath, 'untracked.txt'), 'source only\n');
    const inspection = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    expect(inspection.mode).toBe('CREATE');
    if (inspection.mode !== 'CREATE') throw new Error('Expected base selection.');
    const selected = inspection.bases.find((base) => base.refName === 'refs/heads/backend-contract')!;
    expect(selected.sha).toBe(featureSha);
    const result = await scenario.service.prepareWorktree(createInput(task.id, selected));
    expect(result.outcome).toBe('PREPARED');
    if (result.outcome !== 'PREPARED') throw new Error('Expected a prepared worktree.');
    expect(result.worktree).toMatchObject({ baseRef: 'backend-contract', baseSha: featureSha });
    await expect(fs.readFile(path.join(result.worktree.worktreePath, 'contract.txt'), 'utf8')).resolves.toBe('version 2\n');
    await expect(fs.readFile(path.join(result.worktree.worktreePath, 'README.md'), 'utf8')).resolves.toBe('# Scenario\n');
    await expect(fs.access(path.join(result.worktree.worktreePath, 'untracked.txt'))).rejects.toThrow();
    expect((await git(scenario.repositoryPath, ['branch', '--show-current'])).trim()).toBe(sourceBranch);
    await expect(fs.readFile(path.join(scenario.repositoryPath, 'README.md'), 'utf8')).resolves.toBe('source edit\n');
  }, 20_000);

  it('offers what is checked out first, then the default branch, then the newest work, and the branches of tasks last', async () => {
    const scenario = await scenarios.create();
    const repo = scenario.repositoryPath;
    const main = (await git(repo, ['branch', '--show-current'])).trim();
    const order = async () => (await scenario.service.inspectDesignRepository({ repositoryId: scenario.repositoryId })).bases.map((base) => base.displayName);
    /** A branch whose one commit is from that day. */
    const branch = async (name: string, day: number) => {
      const date = `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
      const sha = (await git(repo, ['commit-tree', '-p', main, '-m', name, `${main}^{tree}`], { env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } })).trim();
      await git(repo, ['branch', name, sha]);
    };
    await branch('fix/2', 9);
    await branch('fix/14', 3);
    await branch('task-monki/task-12345678-round-the-total', 28);
    await git(repo, ['checkout', '-q', 'fix/14']);
    // Without a default branch that Git knows, the newest work comes next.
    expect(await order()).toEqual(['fix/14', main, 'fix/2', 'task-monki/task-12345678-round-the-total']);
    await branch('next', 31);
    await git(repo, ['update-ref', 'refs/remotes/origin/fix/2', 'fix/2']);
    await git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/fix/2']);
    expect((await order()).slice(0, 2)).toEqual(['fix/14', 'fix/2']);
    // A task's branch that is checked out is what new work starts from.
    await git(repo, ['checkout', '-q', 'task-monki/task-12345678-round-the-total']);
    expect((await order())[0]).toBe('task-monki/task-12345678-round-the-total');
  }, 20_000);

  it('requires a new confirmation when a branch moves and keeps one bound base after repeated or conflicting requests', async () => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    await expect(scenario.service.prepareWorktree({ taskId: task.id } as never)).rejects.toThrow('explicit CREATE or RECOVER');
    const inspection = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (inspection.mode !== 'CREATE') throw new Error('Expected base selection.');
    const selected = inspection.bases.find((base) => base.current)!;
    const movedSha = await scenario.commitFile('later.txt', 'later\n');
    const changed = await scenario.service.prepareWorktree(createInput(task.id, selected));
    expect(changed).toMatchObject({ outcome: 'BASE_CHANGED' });
    expect((await scenario.store.snapshot()).worktrees).toHaveLength(0);
    expect((await scenario.store.snapshot()).iterations).toHaveLength(0);
    await expect(fs.access(path.join(scenario.worktreeRoot, task.id))).rejects.toThrow();
    if (changed.outcome !== 'BASE_CHANGED') throw new Error('Expected changed base.');
    const refreshed = changed.inspection.bases.find((base) => base.refName === selected.refName)!;
    expect(refreshed.sha).toBe(movedSha);
    const prepared = await scenario.service.prepareWorktree(createInput(task.id, refreshed));
    if (prepared.outcome !== 'PREPARED') throw new Error('Expected a prepared worktree.');
    // The same base again is the worktree it has; a base read before it moved, or one gone, is read again.
    await expect(scenario.service.prepareWorktree(createInput(task.id, refreshed))).resolves.toMatchObject({
      outcome: 'BASE_ALREADY_BOUND', worktree: { id: prepared.worktree.id, baseSha: movedSha }
    });
    for (const base of [selected, { ...selected, refName: 'refs/heads/other' }]) {
      await expect(scenario.service.prepareWorktree(createInput(task.id, base))).resolves.toMatchObject({ outcome: 'BASE_CHANGED' });
    }
    expect((await scenario.store.snapshot()).iterations).toHaveLength(1);
  }, 20_000);

  it('prepares the worktree again from another base before the agent\'s first turn, and never after it', async () => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    const sourceBranch = (await git(scenario.repositoryPath, ['branch', '--show-current'])).trim();
    await git(scenario.repositoryPath, ['checkout', '-b', 'release']);
    const releaseSha = await scenario.commitFile('release.txt', 'release\n');
    await git(scenario.repositoryPath, ['checkout', sourceBranch]);
    const first = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (first.mode !== 'CREATE') throw new Error('Expected base selection.');
    const prepared = await scenario.service.prepareWorktree(createInput(task.id, first.bases.find((base) => base.current)!));
    if (prepared.outcome !== 'PREPARED') throw new Error('Expected a prepared worktree.');

    // Prepared and never run, it offers the bases again.
    const again = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (again.mode !== 'CREATE') throw new Error('Expected base selection before the first turn.');
    // A person's change in it is never discarded.
    await fs.writeFile(path.join(prepared.worktree.worktreePath, 'mine.txt'), 'kept\n');
    const release = again.bases.find((base) => base.refName === 'refs/heads/release')!;
    await expect(scenario.service.prepareWorktree(createInput(task.id, release))).rejects.toThrow('uncommitted changes');
    await expect(fs.readFile(path.join(prepared.worktree.worktreePath, 'mine.txt'), 'utf8')).resolves.toBe('kept\n');
    await fs.rm(path.join(prepared.worktree.worktreePath, 'mine.txt'));
    // Nor is a file that Git ignores, which no commit and no page shows.
    await fs.writeFile(path.join(scenario.repositoryPath, '.git', 'info', 'exclude'), '.env\n');
    await fs.writeFile(path.join(prepared.worktree.worktreePath, '.env'), 'KEY=1\n');
    await expect(scenario.service.prepareWorktree(createInput(task.id, release))).rejects.toThrow('The worktree still has .env, which Git ignores. Move or delete it first.');
    await expect(fs.readFile(path.join(prepared.worktree.worktreePath, '.env'), 'utf8')).resolves.toBe('KEY=1\n');
    await fs.rm(path.join(prepared.worktree.worktreePath, '.env'));

    const rebased = await scenario.service.prepareWorktree(createInput(task.id, release));
    if (rebased.outcome !== 'PREPARED') throw new Error('Expected the worktree prepared again.');
    expect(rebased.worktree).toMatchObject({ baseRef: 'release', baseSha: releaseSha, worktreePath: prepared.worktree.worktreePath });
    expect(rebased.worktree.iterationId).not.toBe(prepared.worktree.iterationId);
    await expect(fs.readFile(path.join(rebased.worktree.worktreePath, 'release.txt'), 'utf8')).resolves.toBe('release\n');
    const detail = await scenario.service.getTaskDetail(task.id);
    expect(detail.worktrees.find((worktree) => worktree.id === prepared.worktree.id)?.status).toBe('REMOVED');

    // After a turn, the base stays: archive and create the task again instead.
    const run = await sendTurn(scenario.service, { taskId: task.id });
    await scenario.completeRun(run.id, 'Done.');
    expect(await scenario.service.inspectWorktreePreparation({ taskId: task.id })).toMatchObject({ mode: 'RECOVER' });
    const main = again.bases.find((base) => base.refName === `refs/heads/${sourceBranch}`)!;
    await expect(scenario.service.prepareWorktree(createInput(task.id, main))).resolves.toMatchObject({
      outcome: 'BASE_ALREADY_BOUND', worktree: { id: rebased.worktree.id, baseSha: releaseSha }
    });
  }, 30_000);

  it('offers detached HEAD explicitly and rejects deleted branches and arbitrary Git revisions', async () => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    await git(scenario.repositoryPath, ['branch', 'temporary-base']);
    const inspection = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (inspection.mode !== 'CREATE') throw new Error('Expected base selection.');
    const temporary = inspection.bases.find((base) => base.refName === 'refs/heads/temporary-base')!;
    await git(scenario.repositoryPath, ['branch', '-d', 'temporary-base']);
    for (const refName of [temporary.refName, 'HEAD', '--help', 'HEAD~0']) {
      await expect(scenario.service.prepareWorktree(createInput(task.id, { ...temporary, refName }))).resolves.toMatchObject({ outcome: 'BASE_CHANGED' });
    }
    expect((await scenario.store.snapshot()).worktrees).toHaveLength(0);
    await git(scenario.repositoryPath, ['checkout', '--detach', temporary.sha]);
    const detached = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (detached.mode !== 'CREATE') throw new Error('Expected base selection.');
    const selected = detached.bases.find((base) => base.current)!;
    expect(selected).toMatchObject({ displayName: 'Detached HEAD', sha: temporary.sha });
    expect(selected.refName).toBeUndefined();
    await expect(scenario.service.prepareWorktree(createInput(task.id, selected))).resolves.toMatchObject({
      outcome: 'PREPARED', worktree: { baseSha: temporary.sha }
    });
  }, 20_000);

  it('does not report a locked worktree whose folder is gone as restored', async () => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    const inspection = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (inspection.mode !== 'CREATE') throw new Error('Expected base selection.');
    const prepared = await scenario.service.prepareWorktree(createInput(task.id, inspection.bases[0]!));
    if (prepared.outcome !== 'PREPARED') throw new Error('Expected a prepared worktree.');
    await git(scenario.repositoryPath, ['worktree', 'lock', prepared.worktree.worktreePath]);
    await fs.rm(prepared.worktree.worktreePath, { recursive: true });
    await expect(scenario.service.prepareWorktree({ taskId: task.id, intent: 'RECOVER' }))
      .rejects.toThrow(/locked|registered/i);
    expect((await scenario.store.getCurrentWorktree(task.id))?.status)
      .toMatch(/^(LOCKED|ERROR)$/);
    expect((await scenario.store.snapshot()).runs).toHaveLength(0);
  }, 20_000);

  it.each(['unregistered', 'registered'] as const)('restores a %s missing checkout at the last verified commit for the next message, and refuses a conflicting branch', async (registration) => {
    const scenario = await scenarios.create();
    const task = await scenario.createTask();
    const inspection = await scenario.service.inspectWorktreePreparation({ taskId: task.id });
    if (inspection.mode !== 'CREATE') throw new Error('Expected base selection.');
    const base = inspection.bases.find((candidate) => candidate.current)!;
    const prepared = await scenario.service.prepareWorktree(createInput(task.id, base));
    if (prepared.outcome !== 'PREPARED') throw new Error('Expected a prepared worktree.');
    const worktree = prepared.worktree;
    await git(worktree.worktreePath, ['checkout', '-b', 'manually-switched']);
    await expect(sendTurn(scenario.service, { taskId: task.id })).rejects.toThrow('on another branch');
    expect((await scenario.store.snapshot()).runs).toHaveLength(0);
    await git(worktree.worktreePath, ['checkout', worktree.branchName]);
    await fs.writeFile(path.join(worktree.worktreePath, 'progress.txt'), 'saved work\n');
    await git(worktree.worktreePath, ['add', 'progress.txt']);
    await git(worktree.worktreePath, ['commit', '-m', 'Save task progress']);
    await scenario.service.refreshEvidence({ taskId: task.id });
    const savedSha = (await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim();
    if (registration === 'registered') await fs.rm(worktree.worktreePath, { recursive: true });
    else await git(scenario.repositoryPath, ['worktree', 'remove', worktree.worktreePath]);
    await expect(fs.access(worktree.worktreePath)).rejects.toThrow();
    await expect(scenario.service.prepareWorktree(createInput(task.id, base))).resolves.toMatchObject({ outcome: 'BASE_ALREADY_BOUND' });
    const run = await sendTurn(scenario.service, { taskId: task.id });
    expect(run.worktreeId).toBe(worktree.id);
    expect((await git(worktree.worktreePath, ['rev-parse', 'HEAD'])).trim()).toBe(savedSha);
    await expect(fs.readFile(path.join(worktree.worktreePath, 'progress.txt'), 'utf8')).resolves.toBe('saved work\n');
    await scenario.completeRun(run.id);
    await scenario.waitForSnapshot((state) => Boolean(state.runs[0]?.afterGitSnapshotId));
    await git(scenario.repositoryPath, ['worktree', 'remove', worktree.worktreePath]);
    await git(scenario.repositoryPath, ['branch', '-f', worktree.branchName, base.sha]);
    await expect(scenario.service.prepareWorktree({ taskId: task.id, intent: 'RECOVER' })).rejects.toThrow('moved outside Task Monki');
    await expect(sendTurn(scenario.service, { taskId: task.id, text: 'Go on.' })).rejects.toThrow('moved outside Task Monki');
    await expect(fs.access(worktree.worktreePath)).rejects.toThrow();
    expect((await scenario.store.snapshot()).iterations).toHaveLength(1);
  }, 20_000);
});

function createInput(taskId: string, base: WorktreeBaseOption) {
  return { taskId, intent: 'CREATE' as const, baseRef: base.refName, expectedBaseSha: base.sha };
}
