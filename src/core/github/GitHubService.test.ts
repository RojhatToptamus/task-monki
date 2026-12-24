import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PULL_REQUEST_FEEDBACK_LIMITS, type Task, type WorktreeRecord } from '../../shared/contracts';
import { deliverFoldersToGitHub } from '../../testSupport/desktopGitHub';
import { createFakeGitHub } from '../../testSupport/fakeGitHub';
import { configureGitHubApi } from './GitHubApi';
import { lentGitHubCredential, withLentCredential } from '../../testSupport/gitHostLoan';
import { testDirectory } from '../../testSupport/testDirectory';
import { publishBranch } from '../remote/BranchPublisher';

import {
  GitHubService,
  detectGitHubRemote,
  parseCiRollup,
  parsePrView
} from './GitHubService';

const execFileAsync = promisify(execFile);
const now = '2026-06-20T10:00:00.000Z';
afterAll(deliverFoldersToGitHub());
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  configureGitHubApi('https://api.github.com');
});

describe('GitHub remote detection', () => {
  // The remote grammar itself is covered beside parseRemoteRepositoryUrl; these are the remotes delivery picks.
  it.each([
    'ssh://git@ssh.github.com:443/acme/widgets.git',
    'https://GitHub.com/acme/widgets.git/'
  ])('delivers through %s as acme/widgets on github.com', async (url) => {
    const { repo } = await checkout({ origin: url });
    expect(await detectGitHubRemote(repo)).toEqual({
      remoteName: 'origin', remoteUrl: 'https://github.com/acme/widgets.git', host: 'github.com', owner: 'acme', repo: 'widgets'
    });
  });

  it('delivers through origin, not a fork remote listed before it', async () => {
    const { repo } = await checkout({ fork: 'git@github.com:someone/widgets.git', origin: 'https://github.com/acme/widgets.git' });
    expect(await detectGitHubRemote(repo)).toMatchObject({ remoteName: 'origin', owner: 'acme', repo: 'widgets' });
  });

  it('records the remote preflight checked without its credentials, and with no loan, that GitHub is not connected', async () => {
    const { repo } = await checkout({ origin: 'https://x-access-token:ghp_secret@github.com/acme/widgets.git' });
    const service = new GitHubService();
    const credential = lentGitHubCredential({ token: `ghu_${'d'.repeat(36)}`, repository: { owner: 'acme', name: 'widgets' }, urls: ['https://github.com/acme/widgets.git'] });
    const record = await withLentCredential(credential, () => service.preflight(taskFixture(repo), worktreeFixture(repo)));
    expect(record).toMatchObject({
      status: 'READY', remoteName: 'origin', remoteUrl: 'https://github.com/acme/widgets.git', host: 'github.com', owner: 'acme', repo: 'widgets'
    });
    expect(JSON.stringify(record)).not.toContain('ghp_secret');
    expect(await service.preflight(taskFixture(repo), worktreeFixture(repo))).toMatchObject({ status: 'NOT_CONNECTED', error: 'Connect GitHub to deliver.' });
  });
});

describe('GitHub refusals', () => {
  it('says why GitHub refused a merge in fixed words by its answer, never GitHub\'s own text', async () => {
    const dir = await testDirectory('task-manager-merge-refused-');
    const { github, lent } = await apiGitHub(dir);
    const merge = (input: { expectedHeadSha?: string; base?: string } = {}) => lent(() => new GitHubService().mergePullRequest(worktreeFixture(dir),
      { number: 9, url: 'https://github.com/acme/widgets/pull/9' }, { method: 'MERGE', expectedHeadSha: 'a'.repeat(40), ...input }));
    await github.setItem({
      owner: 'acme', repo: 'widgets', number: 9, kind: 'PULL_REQUEST', title: 'Save layouts', headRefName: 'feature',
      mergeRefusal: 'Required status check "build" is expected. <script>'
    });
    await expect(merge({ base: 'main' })).rejects.toMatchObject({ message: 'GitHub\'s rules for main hold this merge.' });
  });
});

describe('GitHub PR rollups', () => {
  it('separates PR, CI, review, and merge facts', () => {
    const worktree = worktreeFixture('/tmp/repo');
    const parsed = parsePrView(
      {
        number: 7,
        url: 'https://github.com/openai/task-manager/pull/7',
        state: 'OPEN',
        isDraft: true,
        headRefName: 'codex/task',
        headRefOid: 'abc',
        baseRefName: 'main',
        reviewDecision: 'REVIEW_REQUIRED',
        statusCheckRollup: [
          { name: 'test', conclusion: 'SUCCESS' },
          { name: 'lint', status: 'IN_PROGRESS' }
        ]
      },
      worktree,
      [
        {
          name: 'test',
          bucket: 'pass',
          state: 'SUCCESS',
          workflow: 'CI',
          link: 'https://github.com/openai/task-manager/actions/runs/1'
        },
        {
          name: 'lint',
          bucket: 'pending',
          state: 'IN_PROGRESS',
          workflow: 'CI'
        }
      ]
    );

    expect(parsed.pullRequest.status).toBe('OPEN_DRAFT');
    expect(parsed.ci.status).toBe('PENDING');
    expect(parsed.ci.checkDetails).toEqual([
      {
        name: 'test',
        status: 'passed',
        state: 'SUCCESS',
        workflow: 'CI',
        link: 'https://github.com/openai/task-manager/actions/runs/1',
        description: undefined,
        event: undefined,
        startedAt: undefined,
        completedAt: undefined
      },
      {
        name: 'lint',
        status: 'pending',
        state: 'IN_PROGRESS',
        workflow: 'CI',
        link: undefined,
        description: undefined,
        event: undefined,
        startedAt: undefined,
        completedAt: undefined
      }
    ]);
    expect(parsed.reviews.status).toBe('REQUESTED');
    expect(parsed.merge.status).toBe('NOT_MERGED');
  });

  it('reads mergeability from GitHub\'s merge state, which conflicts alone do not decide', () => {
    const merge = (mergeStateStatus: string | undefined, mergeable = 'MERGEABLE', isDraft = false) => parsePrView({
      number: 9, url: 'https://github.com/openai/task-manager/pull/9', state: 'OPEN', isDraft,
      headRefOid: 'abc', mergeable, ...(mergeStateStatus ? { mergeStateStatus } : {})
    }, worktreeFixture('/tmp/repo')).merge.status;

    expect(merge('CLEAN')).toBe('MERGEABLE');
    // Checks that are not required may fail; the checks say so.
    expect(merge('UNSTABLE')).toBe('MERGEABLE');
    // A draft, and a pull request held by required reviews or checks, can merge cleanly and still not merge.
    expect(merge('DRAFT', 'MERGEABLE', true)).toBe('NOT_MERGED');
    expect(merge('BLOCKED')).toBe('NOT_MERGED');
    // Conflicts and a branch that must be updated block it.
    expect(merge('DRAFT', 'CONFLICTING', true)).toBe('BLOCKED');
    expect(merge('DIRTY', 'CONFLICTING')).toBe('BLOCKED');
    expect(merge('BEHIND')).toBe('BLOCKED');
    expect(merge('UNKNOWN', 'UNKNOWN')).toBe('UNKNOWN');
    // Without a merge state, Git's answer is all there is.
    expect(merge(undefined)).toBe('MERGEABLE');
  });

  it('keeps GitHub\'s merge time in the store\'s canonical form', () => {
    const parsed = parsePrView({
      number: 9, url: 'https://github.com/openai/task-manager/pull/9', state: 'MERGED', headRefOid: 'abc',
      mergedAt: '2026-10-17T00:51:22Z'
    }, worktreeFixture('/tmp/repo'));
    expect(parsed.pullRequest).toMatchObject({ status: 'MERGED', mergedAt: '2026-10-17T00:51:22.000Z' });
    expect(parsed.merge).toMatchObject({ status: 'MERGED', mergedAt: '2026-10-17T00:51:22.000Z' });
  });

  it('omits GitHub blank review decisions from the durable review rollup', () => {
    const parsed = parsePrView(
      {
        number: 8,
        url: 'https://github.com/openai/task-manager/pull/8',
        state: 'OPEN',
        isDraft: true,
        headRefName: 'codex/task',
        headRefOid: 'def',
        baseRefName: 'main',
        reviewDecision: '',
        statusCheckRollup: []
      },
      worktreeFixture('/tmp/repo')
    );

    expect(parsed.reviews.status).toBe('NOT_REQUESTED');
    expect(parsed.reviews).not.toHaveProperty('reviewDecision');
  });

  it('rolls GitHub\'s own rollup up by each check\'s outcome when no checks are listed', () => {
    const rollup = parseCiRollup(
      [
        { __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'FAILURE', workflowName: 'Application checks' },
        { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: null },
        { __typename: 'StatusContext', context: 'ci/deploy', state: 'SUCCESS' }
      ],
      worktreeFixture('/tmp/repo'),
      1,
      'abc'
    );
    expect(rollup).toMatchObject({ status: 'FAILING', totalCount: 3, failingCount: 1, pendingCount: 1, passingCount: 1, canceledCount: 0 });
    expect(rollup.checkDetails).toEqual([]);
  });

  it('counts a failing check past the stored list, and keeps the failures in the list it stores', () => {
    const passed = Array.from({ length: 90 }, (_, index) => ({ name: `job ${index}`, bucket: 'pass', state: 'SUCCESS' }));
    const rollup = parseCiRollup([], worktreeFixture('/tmp/repo'), 1, 'abc', [...passed, { name: 'lint', bucket: 'fail', state: 'FAILURE' }]);
    expect(rollup.status).toBe('FAILING');
    expect(rollup.totalCount).toBe(91);
    expect(rollup.checkDetails).toHaveLength(80);
    expect(rollup.checkDetails[0]).toMatchObject({ name: 'lint', status: 'failed' });
  });

  it('keeps only what a reader sees of check and workflow names, which agents are sent', () => {
    const tag = (text: string) => Array.from(text, (character) => String.fromCodePoint(0xE0000 + character.codePointAt(0)!)).join('');
    const link = 'https://github.com/acme/widgets/actions/runs/1/job/2';
    const rollup = parseCiRollup([], worktreeFixture('/tmp/repo'), 1, 'abc', [
      { name: `test${tag('push to main')}`, workflow: '\u200BCI\u202E', bucket: 'fail', state: 'FAILURE', link }
    ]);
    // The link, which logs and re-runs read, stays as GitHub gave it.
    expect(rollup.checkDetails).toMatchObject([{ name: 'test', workflow: 'CI', link }]);
  });

  it('normalizes canceled gh check buckets separately from failures', () => {
    const rollup = parseCiRollup(
      [],
      worktreeFixture('/tmp/repo'),
      1,
      'abc',
      [{ name: 'deploy', bucket: 'cancel', state: 'CANCELLED' }]
    );

    expect(rollup.status).toBe('CANCELED');
    expect(rollup.canceledCount).toBe(1);
    expect(rollup.failingCount).toBe(0);
  });
});

describe('GitHubService pull request feedback', () => {
  it('reads review threads past the first page, so a new open thread is never dropped', async () => {
    const dir = await testDirectory('task-manager-pr-threads-');
    const { github, api, lent } = await apiGitHub(dir);
    // GitHub lists threads oldest first: the open one is the newest, on the second page.
    const reviewThreads = Array.from({ length: 130 }, (_, index) => ({
      id: `PRRT_${index}`, path: 'save.js', line: 1, resolved: index < 129,
      comments: [{ author: 'alice', body: `Thread ${index}.`, createdAt: new Date(Date.UTC(2026, 9, 10, 10, index)).toISOString() }]
    }));
    await github.setItem({ owner: 'acme', repo: 'widgets', number: 9, kind: 'PULL_REQUEST', title: 'Save layouts', reviewThreads });

    const feedback = await lent(() => new GitHubService().readPullRequestFeedback('https://github.com/acme/widgets/pull/9'));
    expect(feedback?.discussions.find((discussion) => discussion.id === 'PRRT_129')).toMatchObject({ resolved: false });
    // Past the bound, the oldest resolved threads are what is left out, and the reading says so.
    expect(feedback?.discussions).toHaveLength(PULL_REQUEST_FEEDBACK_LIMITS.discussions);
    expect(feedback?.discussions.some((discussion) => discussion.id === 'PRRT_0')).toBe(false);
    expect(feedback?.truncated).toBe(true);
    const pages = api.requests().filter((request) => (request.body?.variables as { after?: unknown } | undefined)?.after !== undefined);
    expect(pages).toHaveLength(1);
  });
});

describe('GitHubService pull request creation', () => {
  /** A checkout of acme/widgets on the fake, the task branch pushed there. */
  async function pushedBranch(dir: string) {
    const { github, api, lent } = await apiGitHub(dir);
    const { repo } = await checkout({ origin: 'https://github.com/acme/widgets.git' });
    await git(repo, ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-q', '-m', 'Start']);
    await github.pushRef('acme', 'widgets', repo, (await git(repo, ['rev-parse', 'HEAD'])).trim(), 'refs/heads/codex/task-test');
    return { github, api, lent, worktree: worktreeFixture(repo) };
  }

  it('opens a draft with the requested title and the description, and reuses an open one without creating or retitling it', async () => {
    const dir = await testDirectory('task-manager-pr-title-');
    const { api, lent, worktree } = await pushedBranch(dir);
    const service = new GitHubService();

    const sync = await lent(() => service.createOrFindDraftPullRequest({ worktree, baseRef: 'main', body: '## Summary\n\nPrivate draft body.\n', title: 'Custom PR title' }));
    expect(sync.pullRequest).toMatchObject({ title: 'Custom PR title', status: 'OPEN_DRAFT' });
    const creates = () => api.requests().filter((request) => request.method === 'POST' && request.path === '/api/repos/acme/widgets/pulls');
    expect(creates().map((request) => request.body)).toEqual([expect.objectContaining({ title: 'Custom PR title', body: '## Summary\n\nPrivate draft body.\n', draft: true })]);

    const again = await lent(() => service.createOrFindDraftPullRequest({ worktree, baseRef: 'main', body: 'unused', title: 'Edited title' }));
    expect(again.pullRequest).toMatchObject({ number: sync.pullRequest.number, title: 'Custom PR title' });
    expect(creates()).toHaveLength(1);
  });
});

describe('GitHubService workflow refusal', { timeout: 15_000 }, () => {
  /** A task branch off a pushed `main`, and a way to commit files on whichever branch is out. */
  async function workflowRepo() {
    const dir = await testDirectory('task-manager-workflows-');
    const remote = path.join(dir, 'remote.git');
    const repo = path.join(dir, 'repo');
    await git(dir, ['init', '--bare', remote]);
    await fs.mkdir(repo);
    await git(repo, ['init', '--initial-branch=main']);
    await git(repo, ['config', 'user.email', 'test@example.com']);
    await git(repo, ['config', 'user.name', 'Test User']);
    await git(repo, ['remote', 'add', 'origin', remote]);
    const commitFiles = async (files: Record<string, string>, message: string) => {
      for (const [file, content] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
        await fs.writeFile(path.join(repo, file), content, 'utf8');
      }
      await git(repo, ['add', '-A']);
      await git(repo, ['commit', '-m', message]);
      return (await git(repo, ['rev-parse', 'HEAD'])).trim();
    };
    const base = await commitFiles({ 'README.md': '# Repo\n', 'ci/deploy.yml': 'on: push\n', '.github/workflows/old.yml': 'on: push\n' }, 'init');
    await git(repo, ['push', 'origin', 'main']);
    await git(repo, ['checkout', '-b', 'codex/task-test']);
    const service = new GitHubService();
    /** `recorded`: the task's base and remote heads as Task Monki's records hold them. */
    const publish = async (recorded: { base?: string; remoteHeads?: string[] } = {}, paths: readonly string[] = service.pushProtection.paths) =>
      publishBranch({
        task: taskFixture(repo),
        worktree: { ...worktreeFixture(repo, recorded.base ?? base), baseRef: 'main' },
        remoteName: 'origin',
        expectedHeadSha: (await git(repo, ['rev-parse', 'HEAD'])).trim(),
        remoteHeads: recorded.remoteHeads ?? [],
        protection: { ...service.pushProtection, paths }
      });
    const remoteBranch = async () => (await git(repo, ['ls-remote', '--heads', 'origin', 'codex/task-test'])).split('\t')[0] || undefined;
    return { repo, remote, commitFiles, publish, remoteBranch };
  }

  it('refuses a change to a workflow file before anything is pushed, naming the first and how many more', async () => {
    const { commitFiles, publish, remoteBranch } = await workflowRepo();
    await commitFiles({ 'src/app.ts': 'export {};\n', '.github/workflows/deploy.yml': 'on: push\n', '.github/workflows/test.yml': 'on: push\n' }, 'change');

    expect(await publish()).toMatchObject({
      status: 'FAILED',
      condition: 'PROTECTED_PATH',
      error: 'This change edits .github/workflows/deploy.yml and 1 more. The connected GitHub access cannot change workflow files. Remove that change, or push it yourself.'
    });
    expect(await remoteBranch()).toBeUndefined();
  });

  it('counts a rename into or out of the workflow folder as a workflow change', async () => {
    for (const [from, to] of [['ci/deploy.yml', '.github/workflows/deploy.yml'], ['.github/workflows/old.yml', 'ci/old.yml']] as const) {
      const { repo, publish, remoteBranch } = await workflowRepo();
      await git(repo, ['mv', from, to]);
      await git(repo, ['commit', '-m', 'move']);

      expect(await publish()).toMatchObject({ status: 'FAILED', condition: 'PROTECTED_PATH', error: expect.stringContaining('.github/workflows/') });
      expect(await remoteBranch()).toBeUndefined();
    }
  });

  it('refuses a merged base\'s workflow change on a pushed branch until the branch holds the remote\'s own update', async () => {
    const { repo, commitFiles, publish, remoteBranch } = await workflowRepo();
    const pushed = await commitFiles({ 'fix.txt': 'fixed\n' }, 'fix');
    expect(await publish()).toMatchObject({ status: 'PUSHED' });
    // The base changes a workflow; Task Monki merges it into the branch and records it as the task's base.
    await git(repo, ['checkout', '--quiet', 'main']);
    const moved = await commitFiles({ '.github/workflows/old.yml': 'on: pull_request\n' }, 'base workflow');
    await git(repo, ['push', 'origin', 'main']);
    await git(repo, ['checkout', '--quiet', 'codex/task-test']);
    await git(repo, ['merge', '--no-edit', 'main']);

    expect(await publish({ base: moved, remoteHeads: [pushed] })).toMatchObject({
      status: 'FAILED',
      condition: 'PROTECTED_PATH',
      error: 'The base branch changed workflow files since this branch started. Update the branch on GitHub, then deliver again.'
    });
    expect(await remoteBranch()).toBe(pushed);

    // The branch is updated on GitHub with that base: while the branch lacks the update, the remote is ahead.
    await git(repo, ['reset', '--quiet', '--hard', pushed]);
    await git(repo, ['merge', '--no-edit', '-m', 'Update branch on GitHub', moved]);
    const updated = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    await git(repo, ['push', 'origin', 'HEAD:refs/heads/codex/task-test']);
    await git(repo, ['reset', '--quiet', '--hard', pushed]);
    await git(repo, ['merge', '--no-edit', 'main']);
    expect(await publish({ base: moved, remoteHeads: [pushed, updated] })).toMatchObject({ status: 'FAILED', error: 'Remote branch has newer commits' });

    // Holding it, the push changes no workflow on the remote branch.
    await git(repo, ['merge', '--no-edit', updated]);
    expect(await publish({ base: moved, remoteHeads: [pushed, updated] })).toMatchObject({ status: 'PUSHED' });
  });

  it('publishes a new branch whose recorded base is the newer base Task Monki merged, with its workflow change', async () => {
    const { repo, commitFiles, publish, remoteBranch } = await workflowRepo();
    await commitFiles({ 'fix.txt': 'fixed\n' }, 'fix');
    await git(repo, ['checkout', '--quiet', 'main']);
    const moved = await commitFiles({ '.github/workflows/old.yml': 'on: pull_request\n' }, 'base workflow');
    await git(repo, ['push', 'origin', 'main']);
    await git(repo, ['checkout', '--quiet', 'codex/task-test']);
    await git(repo, ['merge', '--no-edit', 'main']);

    expect(await publish({ base: moved })).toMatchObject({ status: 'PUSHED' });
    expect(await remoteBranch()).toBe((await git(repo, ['rev-parse', 'HEAD'])).trim());
  });

  it('is not misled by refs the agent moves: a workflow edit merged from local main is still the change\'s', async () => {
    const { repo, commitFiles, publish, remoteBranch } = await workflowRepo();
    await commitFiles({ 'fix.txt': 'fixed\n' }, 'fix');
    await git(repo, ['checkout', '--quiet', 'main']);
    await commitFiles({ '.github/workflows/old.yml': 'on: workflow_dispatch\n' }, 'sneak a workflow in');
    await git(repo, ['checkout', '--quiet', 'codex/task-test']);
    await git(repo, ['merge', '--no-edit', 'main']);
    // Both the base branch's and the task branch's remote copies are moved to look current.
    await git(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
    await git(repo, ['update-ref', 'refs/remotes/origin/codex/task-test', 'HEAD']);

    expect(await publish()).toMatchObject({
      status: 'FAILED',
      condition: 'PROTECTED_PATH',
      error: expect.stringContaining('This change edits .github/workflows/old.yml.')
    });
    expect(await remoteBranch()).toBeUndefined();
  });

  it('records GitHub\'s own refusal of a workflow change as the condition, not an unconfirmed push', async () => {
    const { remote, commitFiles, publish, remoteBranch } = await workflowRepo();
    // GitHub's words for an App without `workflows`, from the remote, where Task Monki's check did not run.
    await fs.writeFile(path.join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\necho "refusing to allow a GitHub App to create or update workflow \\`.github/workflows/ci.yml\\` without \\`workflows\\` permission" >&2\nexit 1\n',
      { mode: 0o755 });
    await commitFiles({ 'fix.txt': 'fixed\n' }, 'fix');

    expect(await publish({}, [])).toMatchObject({
      status: 'FAILED',
      condition: 'PROTECTED_PATH',
      error: 'This change edits .github/workflows/ci.yml. The connected GitHub access cannot change workflow files. Remove that change, or push it yourself.'
    });
    expect(await remoteBranch()).toBeUndefined();
  });
});

/**
 * GitHub's API as the fake serves it, with a person's token lent for acme/widgets: what a place's
 * lender gives an operation.
 */
async function apiGitHub(root: string) {
  const github = await createFakeGitHub(root);
  const source = path.join(root, 'source');
  await git(root, ['init', '-q', '-b', 'main', source]);
  await git(source, ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-q', '-m', 'Start']);
  await github.publish('acme', 'widgets', source);
  const api = await github.serveApi();
  configureGitHubApi(api.apiUrl);
  cleanups.push(() => api.close());
  await github.setUser('dana', { id: 7, name: 'Dana Reyes', access: { 'acme/widgets': 'write' } });
  await github.setInstallation({ id: 176614235, repositories: ['acme/widgets'] });
  const token = await github.issueMemberToken('dana');
  const credential = lentGitHubCredential({ token, repository: { owner: 'acme', name: 'widgets' }, urls: ['https://github.com/acme/widgets.git'] });
  return { github, api, lent: <T>(work: () => Promise<T>) => withLentCredential(credential, work) };
}

function taskFixture(repositoryId: string): Task {
  return {
    id: 'task-1',
    kind: 'NORMAL',
    runtimeId: 'codex',
    title: 'Test task',
    prompt: 'Do work.',
    repositoryId,
    workflowPhase: 'REVIEW',
    resolution: 'NONE',
    completionPolicy: 'LOCAL_ACCEPTANCE',
    phaseVersion: 1,
    currentIterationId: 'iteration-1',
    currentWorktreeId: 'worktree-1',
    forkedAlternativeTaskIds: [],
    agentSettings: {},
    createdAt: now,
    updatedAt: now,
    projection: {
      requestedAction: 'NONE',
      agentRun: 'COMPLETED',
      repositoryPreflight: 'VALID',
      worktree: 'PRESENT',
      git: 'COMMITTED_UNPUSHED',
      githubRepository: 'READY',
      branchPublication: 'NOT_PUSHED',
      githubPullRequest: 'UNLINKED',
      ciChecks: 'NOT_APPLICABLE',
      reviews: 'NOT_APPLICABLE',
      merge: 'NOT_APPLICABLE',
      health: 'HEALTHY',
      summary: 'Ready.',
      findings: [],
      updatedAt: now
    }
  };
}

function worktreeFixture(worktreePath: string, baseSha = 'base'): WorktreeRecord {
  return {
    id: 'worktree-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    repositoryId: 'repository-1',
    ownership: 'MANAGED' as const,
    worktreePath,
    branchName: 'codex/task-test',
    baseSha,
    status: 'PRESENT',
    createdAt: now,
    updatedAt: now
  };
}

async function git(cwd: string, argv: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', argv, { cwd });
  return stdout;
}

/** A scratch checkout with these remotes, in a directory of its own. */
async function checkout(remotes: Record<string, string>): Promise<{ root: string; repo: string }> {
  const root = await testDirectory('task-manager-remotes-');
  const repo = path.join(root, 'repo');
  await fs.mkdir(repo);
  await git(repo, ['init', '--quiet']);
  for (const [name, url] of Object.entries(remotes)) await git(repo, ['remote', 'add', name, url]);
  return { root, repo };
}
