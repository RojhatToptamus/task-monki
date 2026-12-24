import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveCannedGitHub, type CannedPullRequest } from '../../testSupport/desktopGitHub';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { TaskMonkiScenarioRegistry } from '../../testSupport/taskMonkiScenario';
import { git } from '../git/gitCli';
import * as gitCli from '../git/gitCli';
import * as branchPublisher from '../remote/BranchPublisher';
import { GitHubService } from './GitHubService';

const scenarios = new TaskMonkiScenarioRegistry();
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await scenarios.dispose();
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

describe('External checkout delivery', () => {
  it.each(['HEAD', 'commit'])('creates and updates a PR independently of a %s comparison and retries after creation failure', async (comparison) => {
    let remote = '';
    let failCreate = true;
    let opened: Record<string, unknown> | undefined;
    // GitHub's answers: the pull request once opened, at the head the remote has now.
    const github = await serveCannedGitHub({
      repository: { owner: 'example', name: 'project' },
      branches: ['release/next'],
      open: (body) => {
        if (failCreate) return undefined;
        opened = { number: 71, url: 'https://github.com/example/project/pull/71', state: 'OPEN', isDraft: true, title: body.title,
          headRefName: 'feature/imported', baseRefName: body.base, isCrossRepository: false, headRepository: { name: 'project' }, headRepositoryOwner: { login: 'example' } };
        return 71;
      },
      pulls: () => (opened
        ? [{ ...opened, number: 71, headRefOid: execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/feature/imported'], { encoding: 'utf8' }).trim() }]
        : [])
    });
    closers.push(github.close);
    const s = await scenarios.create({ gitHosts: github.main });
    remote = path.join(s.rootDir, 'delivery.git');
    await git(s.rootDir, ['init', '--bare', remote]);
    await git(s.repositoryPath, ['switch', '-c', 'feature/imported']);
    await s.commitFile('feature.txt', 'existing feature\n');
    const head = (await git(s.repositoryPath, ['rev-parse', 'HEAD'])).trim();
    const baseRef = comparison === 'HEAD' ? 'HEAD' : head;
    await git(s.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/project.git']);
    const task = await s.service.importTask({ repositoryId: s.repositoryId, worktreePath: s.repositoryPath,
      branchName: 'feature/imported', baseRef, title: 'Imported PR', prompt: 'Existing work.' });
    const worktree = (await s.store.getCurrentWorktree(task.id))!;
    const evidence = (await s.store.getLatestGitSnapshot(task.id))!;
    expect(evidence).toMatchObject({ commitsAheadOfBase: 0, committedDiffFileCount: 0 });
    const configBefore = await git(s.repositoryPath, ['config', '--local', '--list']);
    // Replace only the network destination. Publication still executes real Git
    // against a disposable bare repository and persists through the real service,
    // outside the loan, whose Git reaches nothing but its own https addresses.
    const publish = branchPublisher.publishBranch;
    const outsideLoan = AsyncLocalStorage.snapshot();
    const publishing = vi.spyOn(branchPublisher, 'publishBranch').mockImplementation((input) => {
      expect(input.remoteUrl).toBe('https://github.com/example/project.git');
      return outsideLoan(() => publish({ ...input, remoteUrl: remote }));
    });
    await expect(s.service.createPullRequest({ taskId: task.id })).rejects.toThrow('target branch');
    await expect(s.service.createPullRequest({ taskId: task.id, baseBranch: 'missing' })).rejects.toThrow();
    expect(publishing).not.toHaveBeenCalled();
    expect((await s.store.snapshot()).branchPublications).toEqual([]);
    await expect(s.service.createPullRequest({ taskId: task.id, baseBranch: 'release/next' })).rejects.toThrow();
    expect((await s.store.snapshot()).branchPublications[0]).toMatchObject({ status: 'PUSHED', headSha: head });
    expect((await git(s.rootDir, ['--git-dir', remote, 'rev-parse', 'refs/heads/feature/imported'])).trim()).toBe(head);
    failCreate = false;
    const pr = await s.service.createPullRequest({ taskId: task.id, title: 'Independent target', baseBranch: 'release/next' });
    expect(pr).toMatchObject({ number: 71, baseRefName: 'release/next', headRefOid: head });
    expect(publishing).toHaveBeenCalledOnce();
    expect(await s.store.getCurrentWorktree(task.id)).toMatchObject({ baseRef: worktree.baseRef, baseSha: worktree.baseSha });
    expect((await s.store.getLatestGitSnapshot(task.id))?.id).toBe(evidence.id);
    await s.commitFile('update.txt', 'new local work\n');
    const newerHead = (await git(s.repositoryPath, ['rev-parse', 'HEAD'])).trim();
    const updated = await s.service.createPullRequest({ taskId: task.id, baseBranch: 'must-not-retarget' });
    expect(updated).toMatchObject({ number: 71, baseRefName: 'release/next', headRefOid: newerHead });
    expect(publishing).toHaveBeenCalledTimes(2);
    expect(await git(s.repositoryPath, ['config', '--local', '--list'])).toBe(configBefore);
    const opens = github.rest.filter((call) => call.method === 'POST' && call.path.endsWith('/pulls'));
    expect(opens.length).toBeGreaterThan(0);
    expect(opens.every((call) => call.body.base === 'release/next')).toBe(true);
    expect(github.rest.some((call) => call.method === 'PATCH' || JSON.stringify(call).includes('must-not-retarget'))).toBe(false);
  }, 30_000);

  it('pushes only the verified commit without changing upstream settings, and recovers against the recorded destination', async () => {
    const s = await scenarios.create();
    const remote = path.join(s.rootDir, 'remote.git');
    const other = path.join(s.rootDir, 'other.git');
    await git(s.rootDir, ['init', '--bare', remote]);
    await git(s.rootDir, ['init', '--bare', other]);
    await git(s.repositoryPath, ['remote', 'add', 'origin', remote]);
    await git(s.repositoryPath, ['config', 'push.followTags', 'true']);
    await git(s.repositoryPath, ['tag', '-a', 'private-note', '-m', 'Do not publish this tag']);
    const task = await s.service.importTask({
      repositoryId: s.repositoryId, worktreePath: s.repositoryPath,
      branchName: 'main', baseRef: 'HEAD', title: 'External publication', prompt: 'Existing work.'
    });
    const worktree = (await s.store.getCurrentWorktree(task.id))!;
    const observed = (await s.store.getLatestGitSnapshot(task.id))!;
    const configBefore = await git(s.repositoryPath, ['config', '--local', '--list']);
    const input = {
      task, worktree, remoteName: 'origin', remoteUrl: remote,
      expectedHeadSha: observed.headSha!, expectedGitCommonDir: observed.gitCommonDir,
      protection: new GitHubService().pushProtection
    };
    const executeGit = gitCli.git;
    const unavailablePatch = vi.spyOn(gitCli, 'git').mockImplementation((cwd, args, options) => {
      if (args.length === 2 && args[0] === 'diff' && args[1] === `${worktree.baseSha}..HEAD`) {
        return Promise.reject(new Error('Patch export exceeds the output limit'));
      }
      return executeGit(cwd, args, options);
    });
    expect(await branchPublisher.publishBranch(input)).toMatchObject({ status: 'PUSHED', headSha: observed.headSha, remoteUrl: remote });
    unavailablePatch.mockRestore();
    expect(await git(s.repositoryPath, ['config', '--local', '--list'])).toBe(configBefore);
    expect((await git(s.repositoryPath, ['ls-remote', '--refs', remote])).trim()).toBe(`${observed.headSha}\trefs/heads/main`);

    await fs.writeFile(path.join(s.repositoryPath, 'newer.txt'), 'not yet committed\n');
    expect(await branchPublisher.publishBranch(input)).toMatchObject({ status: 'FAILED' });
    await s.commitFile('newer.txt', 'not the approved commit\n');
    expect(await branchPublisher.publishBranch(input)).toMatchObject({ status: 'FAILED' });
    await git(s.repositoryPath, ['remote', 'set-url', 'origin', other]);
    expect(await branchPublisher.reconcileBranchPublication(input)).toMatchObject({ status: 'PUSHED', headSha: observed.headSha, remoteUrl: remote });
    expect(await git(s.repositoryPath, ['ls-remote', other])).toBe('');
  });

  it('discovers one same-repository PR, rejects ambiguous or incomplete results, and preserves lookup errors', async () => {
    let pulls: CannedPullRequest[] = [];
    let failing = false;
    const github = await serveCannedGitHub({ repository: { owner: 'example', name: 'project' }, pulls: () => pulls, failing: () => failing });
    closers.push(github.close);
    const s = await scenarios.create();
    await git(s.repositoryPath, ['remote', 'add', 'origin', 'https://github.com/example/project.git']);
    const task = await s.service.importTask({
      repositoryId: s.repositoryId, worktreePath: s.repositoryPath, branchName: 'main',
      baseRef: 'HEAD', title: 'Existing PR', prompt: 'Existing work.'
    });
    const worktree = (await s.store.getCurrentWorktree(task.id))!;
    const service = new GitHubService();
    const credential = lentGitHubCredential({ token: `ghu_${'c'.repeat(36)}`, repository: { owner: 'example', name: 'project' }, urls: ['https://github.com/example/project.git'] });
    const find = () => withLentCredential(credential, () => service.findOpenPullRequest(worktree), 'REFRESH');
    const matching: CannedPullRequest = {
      number: 42, url: 'https://github.com/example/project/pull/42', state: 'OPEN', isDraft: true,
      headRefName: 'main', headRefOid: worktree.headSha, baseRefName: 'release', isCrossRepository: false,
      headRepository: { name: 'project' }, headRepositoryOwner: { login: 'example' }
    };
    const fork = { ...matching, number: 43, url: 'https://github.com/example/project/pull/43',
      isCrossRepository: true, headRepositoryOwner: { login: 'someone-else' } };
    pulls = [fork, matching];
    expect((await find())?.pullRequest.number).toBe(42);
    pulls = [matching, { ...matching, number: 44, url: 'https://github.com/example/project/pull/44' }];
    await expect(find()).rejects.toThrow('Multiple pull requests');
    pulls = [{ number: 42 }];
    await expect(find()).rejects.toThrow('complete pull request identity');
    failing = true;
    await expect(find()).rejects.toThrow();
    // Every lookup is a read of this repository: no write, and nothing named but example/project.
    expect(github.rest).toEqual([]);
    expect(github.asked.length).toBeGreaterThan(0);
    expect(github.asked.every(({ query, variables }) => !/mutation/u.test(query) && variables.owner === 'example' && variables.name === 'project')).toBe(true);
  });
});
