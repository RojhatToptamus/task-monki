import { describe, expect, it } from 'vitest';
import type { WorktreeRecord } from '../../shared/contracts';
import { gitHostRefusalWords } from '../../shared/gitHost';
import { withLentCredential } from '../../testSupport/gitHostLoan';
import { GitLabApi, gitLabLoanCredential } from './GitLabApi';
import { GitLabService, parseMergeRequest } from './GitLabService';

const worktree: WorktreeRecord = {
  id: 'worktree-1', taskId: 'task-1', iterationId: 'iteration-1', repositoryId: 'repository-1', ownership: 'MANAGED',
  worktreePath: '/tmp/worktree', branchName: 'task/save', baseSha: 'b'.repeat(40), status: 'PRESENT',
  createdAt: '2026-10-17T00:00:00.000Z', updatedAt: '2026-10-17T00:00:00.000Z'
};
const head = 'a'.repeat(40);
const mergeRequest = {
  iid: 7, web_url: 'https://gitlab.com/group/app/-/merge_requests/7', title: 'Save layouts', state: 'opened', draft: false,
  source_branch: 'task/save', target_branch: 'main', sha: head, detailed_merge_status: 'mergeable'
};

/** GitLab as it answers these paths below the project, and nothing else. */
const answering = (answers: Record<string, unknown>) => {
  const asked: string[] = [];
  const api = new GitLabApi({ fetch: async (url) => {
    const endpoint = String(url).split('/projects/group%2Fapp/')[1]!;
    asked.push(endpoint);
    return endpoint in answers ? new Response(JSON.stringify(answers[endpoint]), { status: 200 }) : new Response('{}', { status: 404 });
  } });
  const credential = gitLabLoanCredential({ token: `glpat-${'a'.repeat(20)}`, repository: { owner: 'group', name: 'app' }, urls: ['https://gitlab.com/group/app.git'] });
  return { asked, ask: <T>(read: (service: GitLabService) => Promise<T>) => withLentCredential(credential, () => read(new GitLabService(api))) };
};
const project = { provider: 'GITLAB' as const, host: 'gitlab.com', path: 'group/app' };

describe('a commit of a project', () => {
  it('has the checks of its newest pipeline under the names that a merge request has, and none without one', async () => {
    const pipeline = { [`pipelines?sha=${head}&per_page=1`]: [{ id: 3, status: 'failed' }] };
    const jobs = [{ name: 'unit', stage: 'test', status: 'failed' }, { name: 'e2e', stage: 'test', status: 'failed', allow_failure: true }, { name: 'lint', stage: 'test', status: 'success' }];
    const { ask } = answering({ ...pipeline, 'pipelines/3/jobs?per_page=100': jobs });
    expect(await ask((service) => service.commitChecks(project, head))).toEqual({ commit: head, state: 'FAILED', failed: ['test: unit'] });
    // The jobs could not be read, and the pipeline still says that it failed.
    expect(await answering(pipeline).ask((service) => service.commitChecks(project, head))).toEqual({ commit: head, state: 'FAILED', failed: ['Pipeline'] });
    expect(await answering({ [`pipelines?sha=${head}&per_page=1`]: [] }).ask((service) => service.commitChecks(project, head))).toBeUndefined();
  });

  it('is told apart from the number of its open issues, with a label or in all', async () => {
    const counts = (opened: number) => ({ statistics: { counts: { all: 90, opened } } });
    const { ask } = answering({ issues_statistics: counts(12), 'issues_statistics?labels=needs+design': counts(3) });
    expect([await ask((service) => service.countIssues(project)), await ask((service) => service.countIssues(project, 'needs design'))]).toEqual([12, 3]);
  });
});

describe('parseMergeRequest', () => {
  it('names who merged it', () => {
    expect(parseMergeRequest({ ...mergeRequest, state: 'merged', merge_user: { username: 'alice' } }, worktree).pullRequest).toMatchObject({ status: 'MERGED', mergedBy: 'alice' });
    expect(parseMergeRequest(mergeRequest, worktree).pullRequest).not.toHaveProperty('mergedBy');
  });

  it('reads the pipeline status that its listed jobs do not account for: never no checks, never passing while it failed or runs', () => {
    const pipeline = (status: string) => ({
      ...mergeRequest, head_pipeline: { id: 3, sha: head, status, web_url: 'https://gitlab.com/group/app/-/pipelines/3' }
    });
    // The jobs read failed, so there are none to list.
    expect(parseMergeRequest(pipeline('failed'), worktree, undefined, undefined).ci).toMatchObject({ status: 'FAILING', headSha: head });
    // A pipeline of trigger jobs only lists no jobs either.
    expect(parseMergeRequest(pipeline('failed'), worktree, undefined, []).ci.status).toBe('FAILING');
    // A trigger job, or a job past the first page, failed the pipeline while every listed job passed.
    const passed = [{ name: 'unit', stage: 'test', status: 'success' }, { name: 'lint', stage: 'test', status: 'success' }];
    const failed = parseMergeRequest(pipeline('failed'), worktree, undefined, passed).ci;
    expect(failed).toMatchObject({ status: 'FAILING', failingCount: 1, passingCount: 2 });
    expect(failed.checkDetails.find((check) => check.status === 'failed'))
      .toMatchObject({ name: 'Pipeline', link: 'https://gitlab.com/group/app/-/pipelines/3' });
    expect(parseMergeRequest(pipeline('running'), worktree, undefined, passed).ci).toMatchObject({ status: 'PENDING', pendingCount: 1, passingCount: 2 });
    // A listed job that reads as the pipeline does accounts for it: one failure counts once.
    expect(parseMergeRequest(pipeline('failed'), worktree, undefined, [...passed, { name: 'e2e', stage: 'test', status: 'failed' }]).ci)
      .toMatchObject({ status: 'FAILING', totalCount: 3, failingCount: 1 });
    // Only a merge request with no pipeline at all has no checks.
    expect(parseMergeRequest(mergeRequest, worktree, undefined, []).ci.status).toBe('NO_CHECKS');
  });

  it('reads the review from people, not from the merge state: approved once someone approves, and steady while GitLab\'s reason moves', () => {
    // A project without approval rules reports itself approved before anyone approved.
    const noRules = { approved: true, approvals_left: 0, approved_by: [] };
    expect(parseMergeRequest(mergeRequest, worktree, noRules, []).reviews.status).toBe('NOT_REQUESTED');
    expect(parseMergeRequest(mergeRequest, worktree, { ...noRules, approved_by: [{ user: { username: 'alice' } }] }, []).reviews.status)
      .toBe('APPROVED');
    // Waiting on an approval while GitLab's first reason moves on is one review reading, not one per reason.
    const waiting = { approved: false, approvals_left: 1, approved_by: [] };
    const [first, ...later] = ['checking', 'ci_still_running', 'not_approved'].map((reason) =>
      parseMergeRequest({ ...mergeRequest, detailed_merge_status: reason }, worktree, waiting, []).reviews);
    expect(first).toMatchObject({ status: 'REQUESTED' });
    for (const reading of later) expect(reading).toEqual(first);
  });

  it('keeps a merge request that is merging open, and its merged-results pipeline as evidence for its head', () => {
    const merging = parseMergeRequest({
      ...mergeRequest, state: 'locked',
      head_pipeline: { id: 4, sha: 'c'.repeat(40), ref: 'refs/merge-requests/7/merge', status: 'success' }
    }, worktree, undefined, [{ name: 'test', stage: 'test', status: 'success' }]);
    expect(merging.pullRequest.status).toBe('OPEN_READY');
    expect(merging.merge.status).not.toBe('CLOSED_UNMERGED');
    expect(merging.ci).toMatchObject({ status: 'PASSING', headSha: head });
  });
});

describe('GitLabService merge', () => {
  it('tells an account GitLab does not let merge from a token it no longer accepts, though GitLab answers 401 to both', async () => {
    // GitLab answers 401 to every request but, for a token it still takes, the account's own.
    const gitLab = (signedIn: boolean): typeof fetch => async (url) => (signedIn && String(url).endsWith('/user')
      ? new Response('{"id":42,"username":"lab-tester"}', { status: 200 })
      : new Response('{"message":"401 Unauthorized"}', { status: 401 }));
    const credential = gitLabLoanCredential({ token: `glpat-${'a'.repeat(20)}`, repository: { owner: 'group', name: 'app' }, urls: ['https://gitlab.com/group/app.git'] });
    const merge = (signedIn: boolean) => withLentCredential(credential, () => new GitLabService(new GitLabApi({ fetch: gitLab(signedIn) }))
      .mergePullRequest(worktree, { number: 7, url: 'https://gitlab.com/group/app/-/merge_requests/7' }, { method: 'MERGE', expectedHeadSha: head }));
    await expect(merge(true)).rejects.toThrow('The signed-in GitLab account cannot merge this merge request.');
    // An expired token, in the words the card and New task say it.
    await expect(merge(false)).rejects.toThrow(gitHostRefusalWords({ condition: 'EXPIRED' }, { provider: 'GITLAB' }));
  });
});
