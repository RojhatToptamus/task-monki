import { describe, expect, it } from 'vitest';
import {
  createInitialProjection,
  pullRequestRefreshHold,
  type BranchPublicationRecord,
  type CiRollupRecord,
  type GitSnapshotRecord,
  type MergeSnapshotRecord,
  type PullRequestMergeGate,
  type PullRequestSnapshotRecord,
  type ReviewRollupRecord,
  type Task
} from '../../shared/contracts';
import {
  buildFailingChecksInvestigationPrompt,
  buildPrStatusActionState,
  buildPrStatusCreateOrPushTitle,
  buildPrStatusViewModel,
  checksMayNotHaveStarted,
  mergeHoldLine,
  shouldShowPrStatusOnOverview
} from './prStatus';

const now = '2026-07-01T10:00:00.000Z';

describe('Refresh after reads that failed', () => {
  const failed = (receivedAt: string) => ({ type: 'GITHUB_SYNC_FAILED' as const, payload: { operation: 'pull-request-refresh', error: 'GitHub refused' }, receivedAt });

  it('holds longer with each failure since the last read that landed, to a bound, and a read ends it', () => {
    const lastRead = '2026-07-01T10:00:00.000Z';
    expect(pullRequestRefreshHold([], lastRead)).toBeUndefined();
    expect(pullRequestRefreshHold([failed('2026-07-01T10:00:20.000Z')], lastRead)?.toISOString()).toBe('2026-07-01T10:02:00.000Z');
    const repeated = Array.from({ length: 22 }, (_, index) => failed(`2026-07-01T10:${String(index + 1).padStart(2, '0')}:00.000Z`));
    // However often it failed, the wait is at most four minutes after the last failure.
    expect(pullRequestRefreshHold(repeated, lastRead)?.toISOString()).toBe('2026-07-01T10:26:00.000Z');
    // Failures before the last read that landed hold nothing.
    expect(pullRequestRefreshHold(repeated, '2026-07-01T10:30:00.000Z')).toBeUndefined();
  });

  it('disables Refresh with when it reads next while held', () => {
    const view = buildPrStatusViewModel({ task: taskFixture(), pullRequest: prFixture() });
    const held = buildPrStatusActionState({ view, refreshHeldUntil: new Date() });
    expect(held.refreshDisabled).toBe(true);
    expect(held.refreshReason).toMatch(/^Next read at /u);
    expect(buildPrStatusActionState({ view }).refreshDisabled).toBe(false);
  });
});

describe('a GitLab merge request', () => {
  const mergeRequest = { url: 'https://gitlab.com/group/project/-/merge_requests/82' };

  it('reads in GitLab words while GitHub tasks keep theirs', () => {
    const input = {
      task: taskFixture(),
      gitSnapshot: gitFixture(),
      pullRequest: prFixture({ ...mergeRequest, isDraft: true, status: 'OPEN_DRAFT' })
    };
    expect(buildPrStatusViewModel({ ...input, provider: 'GITLAB' })).toMatchObject({ headline: 'Draft MR' });
    expect(buildPrStatusViewModel(input)).toMatchObject({ headline: 'Draft PR' });
    // Before one exists, the reasons take GitLab's word with its article.
    expect(buildPrStatusViewModel({ task: taskFixture(), provider: 'GITLAB' }))
      .toMatchObject({ headline: 'No MR', leadLine: 'Refresh Git evidence before opening an MR.' });
  });

  it('shows the platform\'s own text as written: a push error, a check name', () => {
    const error = "unable to access 'https://gitlab.com/acme/PR-tools.git/': The requested URL returned error: 403";
    const unopened = buildPrStatusViewModel({
      provider: 'GITLAB', task: taskFixture(), gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' }),
      branchPublication: branchPublicationFixture({ status: 'FAILED', error })
    });
    expect(unopened).toMatchObject({ headline: 'No MR', leadLine: `Last push failed: ${error}` });
    const failed = buildPrStatusViewModel({
      provider: 'GITLAB', task: taskFixture(), pullRequest: prFixture(mergeRequest),
      ciRollup: ciFixture({ status: 'FAILING', totalCount: 1, failingCount: 1, checkDetails: [{ name: 'Mirror to GitHub', status: 'failed' }] })
    });
    expect(failed.fact).toBe('Mirror to GitHub failed');
  });
});

describe('a task opened from a pull request', () => {
  const opened = (crossRepository = false) => taskFixture({
    prompt: '',
    remoteSource: {
      provider: 'GITHUB', host: 'github.com', repositoryPath: 'example/repo', kind: 'PULL_REQUEST', number: 82,
      url: 'https://github.com/example/repo/pull/82', title: 'Odd Minute Check',
      snapshotArtifactId: '00000000-0000-4000-8000-000000000001', capturedAt: now,
      pullRequest: { headRefName: 'feature', baseRefName: 'main', crossRepository, headSha: 'aaa111', mergeBaseSha: 'base' }
    }
  });

  it('never offers to create a pull request while its own is unread', () => {
    const view = buildPrStatusViewModel({ task: opened(), gitSnapshot: gitFixture() });
    expect(view).toMatchObject({ canCreateDraftPr: false, canPushUpdate: false, canRefresh: true });
  });

  it('offers Sync branch when the pull request moved ahead of a clean worktree', () => {
    const view = buildPrStatusViewModel({
      task: opened(),
      gitSnapshot: gitFixture({ headSha: 'aaa111', upstreamSha: 'bbb222', behindCount: 1, status: 'PUSHED' }),
      pullRequest: prFixture({ headRefOid: 'bbb222' })
    });
    expect(view).toMatchObject({ kind: 'PR_NEWER_COMMITS', canSyncBranch: true, canPushUpdate: false });
    expect(buildPrStatusActionState({ view }).syncDisabled).toBe(false);
  });

  it('offers Sync branch after a rewrite only while the worktree holds nothing of its own', () => {
    const rewritten = { pullRequest: prFixture({ headRefOid: 'ccc333' }) };
    const atOldHead = buildPrStatusViewModel({
      task: opened(), ...rewritten, observedPullRequestHeads: ['ccc333', 'bbb222'],
      gitSnapshot: gitFixture({ headSha: 'bbb222', upstreamSha: 'ccc333', aheadCount: 1, behindCount: 1, status: 'DIVERGED' })
    });
    const withLocalCommit = buildPrStatusViewModel({
      task: opened(), ...rewritten, observedPullRequestHeads: ['ccc333', 'bbb222'],
      gitSnapshot: gitFixture({ headSha: 'ddd444', upstreamSha: 'ccc333', aheadCount: 2, behindCount: 1, status: 'DIVERGED' })
    });
    // Nothing of the worktree's own is at stake, so the card reads as a rewrite, not a conflict.
    expect(atOldHead).toMatchObject({ kind: 'BRANCH_DIVERGED', canSyncBranch: true, headline: 'PR rewritten', tone: 'action' });
    expect(withLocalCommit).toMatchObject({ kind: 'BRANCH_DIVERGED', canSyncBranch: false, headline: 'Branch diverged' });
  });

  it('holds Sync while the worktree has changes and states the reason', () => {
    const view = buildPrStatusViewModel({
      task: opened(),
      gitSnapshot: gitFixture({ headSha: 'aaa111', upstreamSha: 'bbb222', behindCount: 1, unstagedCount: 1, status: 'DIRTY' }),
      pullRequest: prFixture({ headRefOid: 'bbb222' })
    });
    expect(buildPrStatusActionState({ view })).toMatchObject({
      syncDisabled: true, syncReason: 'Commit or discard the worktree changes first.'
    });
  });

  it('offers no replacement draft when the pull request it was opened from closes', () => {
    const view = buildPrStatusViewModel({
      task: opened(),
      gitSnapshot: gitFixture({ headSha: 'eee555', upstreamSha: 'aaa111', aheadCount: 1, status: 'COMMITTED_UNPUSHED' }),
      pullRequest: prFixture({ headRefOid: 'aaa111', status: 'CLOSED_UNMERGED', state: 'CLOSED' })
    });
    expect(view).toMatchObject({ kind: 'CLOSED_UNMERGED', canCreateDraftPr: false });
  });

  it('brings in the commits a refused push could not overwrite, once the branch is seen to diverge', () => {
    const view = buildPrStatusViewModel({
      task: opened(),
      gitSnapshot: gitFixture({ headSha: 'ddd444', upstreamSha: 'ccc333', aheadCount: 1, behindCount: 1, status: 'DIVERGED' }),
      pullRequest: prFixture({ headRefOid: 'ccc333' }),
      branchPublication: branchPublicationFixture({
        status: 'FAILED', error: 'Remote branch has newer commits'
      })
    });
    expect(view).toMatchObject({ kind: 'BRANCH_DIVERGED', canPullChanges: true, canPushUpdate: false });
  });

  it('reads the pull request once after a refused push, then lets Git measured against it decide', () => {
    const refused = branchPublicationFixture({
      status: 'FAILED', headSha: 'ddd444', previousRemoteSha: 'ccc333', error: 'Remote branch has newer commits', updatedAt: '2026-07-01T10:05:00.000Z'
    });
    const unread = buildPrStatusViewModel({
      task: opened(), branchPublication: refused, pullRequest: prFixture({ headRefOid: 'ccc333', observedAt: '2026-07-01T10:04:00.000Z' }),
      gitSnapshot: gitFixture({ headSha: 'ddd444', upstreamSha: 'ccc333', aheadCount: 1, status: 'COMMITTED_UNPUSHED' })
    });
    // Bringing in ccc333 would merge only what the worktree holds: the step is reading the branch.
    expect(unread).toMatchObject({
      kind: 'STALE', headline: 'Push failed', tone: 'error', fact: 'Remote branch has newer commits',
      canPullChanges: false, canPushUpdate: false, canSyncBranch: false
    });
    const read = { task: opened(), branchPublication: refused, pullRequest: prFixture({ headRefOid: 'eee555', observedAt: '2026-07-01T10:06:00.000Z' }) };
    expect(buildPrStatusViewModel({ ...read, gitSnapshot: gitFixture({ headSha: 'ddd444', upstreamSha: 'eee555', aheadCount: 1, behindCount: 1, status: 'DIVERGED' }) }))
      .toMatchObject({ kind: 'BRANCH_DIVERGED', canPullChanges: true, canPushUpdate: false });
    // Once the worktree holds the head it read, the refused push is pushed again, not pulled again.
    expect(buildPrStatusViewModel({ ...read, gitSnapshot: gitFixture({ headSha: 'fff666', upstreamSha: 'eee555', aheadCount: 2, status: 'COMMITTED_UNPUSHED' }) }))
      .toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPullChanges: false, canPushUpdate: true });
  });

  it('leads with Push update while a merge Git stopped on is in progress, and offers no Pull changes beside it', () => {
    // Pulled beside its own commit, the worktree still reads as diverged until the merge is committed.
    const view = buildPrStatusViewModel({
      task: opened(), pullRequest: prFixture({ headRefOid: 'ccc333' }), observedPullRequestHeads: ['ccc333', 'aaa111'],
      gitSnapshot: gitFixture({
        headSha: 'ddd444', upstreamSha: 'ccc333', aheadCount: 1, behindCount: 1, conflictedCount: 2, status: 'CONFLICTED', operationInProgress: 'merge'
      })
    });
    // Git counts the files it stopped on as conflicted until the merge is committed, resolved or not, so
    // the fact counts none: Push update names a file that still holds a marker.
    expect(view).toMatchObject({
      kind: 'LOCAL_NOT_PUSHED', headline: 'Changes not pushed', mergeInProgress: true, fact: 'Merge in progress',
      canPushUpdate: true, canPullChanges: false, canSyncBranch: false
    });
    // While the agent resolves the files, the step waits on it.
    expect(buildPrStatusActionState({ view, pauseReason: 'implementation-running' }))
      .toMatchObject({ createOrPushDisabled: true, createOrPushReason: 'Delivery actions pause while the agent runs.' });
  });

  it('states that Task Monki does not push to a fork instead of offering an update that cannot run', () => {
    const view = buildPrStatusViewModel({
      task: opened(true),
      gitSnapshot: gitFixture({ headSha: 'eee555', upstreamSha: 'aaa111', aheadCount: 1, status: 'COMMITTED_UNPUSHED' }),
      pullRequest: prFixture({ headRefOid: 'aaa111' })
    });
    expect(view).toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPushUpdate: false, guidanceLine: 'Task Monki does not push to forks' });
  });

  it('names a fork\'s moved base as its state, as the board does, and offers no update it could not push', () => {
    const view = buildPrStatusViewModel({
      task: opened(true),
      gitSnapshot: gitFixture({ headSha: 'aaa111', upstreamSha: 'aaa111', status: 'PUSHED' }),
      pullRequest: prFixture({ headRefOid: 'aaa111' }),
      ciRollup: ciFixture({ headSha: 'aaa111', status: 'FAILING', totalCount: 1, failingCount: 1 }),
      mergeSnapshot: mergeFixture({ headSha: 'aaa111', status: 'BLOCKED', raw: { mergeStateStatus: 'BEHIND', mergeable: 'MERGEABLE' } })
    });
    expect(view).toMatchObject({
      headline: 'Merge blocked', fact: 'Behind main', baseUpdate: { base: 'main', reason: 'BEHIND' }, canUpdateBase: false
    });
  });
});

describe('buildPrStatusViewModel', () => {
  it('offers and says nothing of a PR for a Local only folder, which could open none', () => {
    const view = buildPrStatusViewModel({ task: taskFixture(), gitSnapshot: gitFixture({ headSha: 'aaa111', status: 'COMMITTED_UNPUSHED' }), localOnly: true });
    expect(view).toMatchObject({ canCreateDraftPr: false, overviewRelevant: false });
    expect(view.leadLine).toBeUndefined();
  });

  it('shows no PR before delivery exists', () => {
    const view = buildPrStatusViewModel({ task: taskFixture() });

    expect(view.headline).toBe('No PR');
    expect(view.canCreateDraftPr).toBe(true);
    expect(view.createDraftPrDisabledReason).toBe('Refresh Git evidence before opening a PR.');
    expect(view.canRefresh).toBe(false);
  });

  it('disables PR creation before click when there are no task changes to publish', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'PRESENT',
          git: 'CLEAN'
        }
      }),
      gitSnapshot: gitFixture({
        status: 'CLEAN',
        commitsAheadOfBase: 0,
        committedDiffFileCount: 0
      })
    });
    const actionState = buildPrStatusActionState({ view });

    expect(view.headline).toBe('No PR');
    expect(view.leadLine).toBe('Run implementation or make a task change before opening a PR.');
    expect(actionState.createOrPushDisabled).toBe(true);
    expect(actionState.createOrPushReason).toBe(
      'Run implementation or make a task change before opening a PR.'
    );
  });

  it('keeps delivery unavailable until a blocked implementation is retried', () => {
    const reason = 'Retry the implementation or continue unfinished work before review.';
    const task = taskFixture({
      currentRunId: 'run-1',
      projection: {
        ...createInitialProjection(now),
        worktree: 'PRESENT',
        git: 'DIRTY',
        implementationRetry: { runId: 'run-1', reason, cause: 'NO_CHANGE' }
      }
    });
    const view = buildPrStatusViewModel({
      task,
      gitSnapshot: gitFixture({ status: 'DIRTY', workingDiffFileCount: 1 })
    });
    const actions = buildPrStatusActionState({
      view,
      implementationRetryReason: reason
    });

    expect(view.canCreateDraftPr).toBe(true);
    expect(view.createDraftPrDisabledReason).toBe(reason);
    expect(actions.createOrPushDisabled).toBe(true);
    expect(actions.createOrPushReason).toBe(reason);
  });

  it('explains why no PR action is unavailable before a worktree exists', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'NOT_CREATED'
        }
      })
    });

    expect(view.canCreateDraftPr).toBe(false);
    expect(view.leadLine).toBe('A worktree is required before a draft PR can be opened.');
  });

  it('prioritizes failing checks over Waiting for review', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({
        status: 'FAILING',
        failingCount: 2,
        passingCount: 3,
        skippedCount: 1,
        checkDetails: [
          {
            name: 'lint-and-test',
            status: 'failed',
            workflow: 'CI',
            link: 'https://github.com/example/repo/actions/runs/1',
            startedAt: '2026-07-01T09:00:00.000Z',
            completedAt: '2026-07-01T09:03:02.000Z'
          }
        ]
      }),
      reviewRollup: {
        id: 'review-1',
        taskId: 'task-1',
        iterationId: 'iteration-1',
        worktreeId: 'worktree-1',
        pullRequestNumber: 82,
        headSha: 'abc123',
        status: 'REQUESTED',
        observedAt: now
      }
    });

    expect(view.headline).toBe('Checks failed');
    expect(view.checkSummaryLine).toBe('2 failed, 1 skipped, 3 passed');
    expect(view.guidanceLine).toBeUndefined();
    expect(view.canInvestigateFailure).toBe(true);
    expect(view.failingChecks.map((check) => check.status)).toEqual(['failed']);
  });

  it('allows blocked checks to start the same failure investigation flow', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({
        status: 'BLOCKED',
        failingCount: 0,
        totalCount: 0
      })
    });

    expect(view.headline).toBe('Checks failed');
    expect(view.guidanceLine).toBeUndefined();
    expect(view.canInvestigateFailure).toBe(true);
  });

  it('sends only the failed checks to Fix checks', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({
        status: 'FAILING',
        checkDetails: [
          { name: 'passed-check', status: 'passed' },
          { name: 'skipped-check', status: 'skipped' },
          { name: 'pending-check', status: 'pending' },
          { name: 'canceled-check', status: 'canceled' },
          { name: 'failed-check', status: 'failed' }
        ]
      })
    });

    expect(view.failingChecks.map((check) => check.name)).toEqual(['failed-check']);
  });

  it('uses the spec copy for the ready headline and refreshed time', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'PASSING', passingCount: 3 }),
      reviewRollup: reviewFixture({ status: 'APPROVED' }),
      mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });

    expect(view.headline).toBe('Ready to merge');
    expect(view.refreshedLine).not.toContain('Refreshed');
  });

  it('shows passing checks only when they match the current PR identity', () => {
    const stale = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ pullRequestNumber: 81, status: 'PASSING', passingCount: 2 })
    });
    const unknown = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ number: undefined }),
      ciRollup: ciFixture({ status: 'PASSING', passingCount: 2 })
    });

    expect(stale).toMatchObject({ kind: 'STALE', headline: 'Checks stale' });
    expect(unknown).toMatchObject({ kind: 'UNKNOWN', headline: 'Checks identity unknown' });
  });

  it('keeps skipped, no-check, and unknown CI states distinct', () => {
    const none = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'NO_CHECKS' })
    });
    const skipped = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'NO_CHECKS', totalCount: 2, skippedCount: 2 })
    });
    const unknown = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'UNKNOWN' })
    });

    expect(skipped.headline).toBe('Checks skipped');
    // No checks at all, or unknown checks, is evidence to state — not a headline
    // that outranks the pull request's own state (PR_STATUS_CARD_FLOW priority).
    expect(none.headline).toBe('Open PR');
    expect(unknown.headline).toBe('Open PR');
  });

  it('waits on reviewers once the person answered a review that requested changes', () => {
    const feedback = (lastViewerCommentAt?: string) => ({
      artifactId: '00000000-0000-4000-8000-000000000001', digest: 'a'.repeat(64), unresolvedCount: 1, discussionCount: 2,
      reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' as const }], lastOtherCommentAt: '2026-10-17T10:00:00.000Z',
      ...(lastViewerCommentAt ? { lastViewerCommentAt } : {})
    });
    const view = (lastViewerCommentAt?: string) => buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), ciRollup: ciFixture({ status: 'PASSING', totalCount: 1, passingCount: 1 }),
      reviewRollup: reviewFixture({ status: 'CHANGES_REQUESTED', feedback: feedback(lastViewerCommentAt) }), mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });
    expect(view()).toMatchObject({ kind: 'GITHUB_CHANGES_REQUESTED', headline: 'Changes requested', fact: 'alice requested changes, 1 unresolved thread' });
    expect(view('2026-10-17T10:05:00.000Z')).toMatchObject({ kind: 'GITHUB_REVIEW_WAITING', headline: 'Waiting for review', fact: 'Waiting on alice', canMerge: false });
  });

  it('does not call a pushed or re-run head ready to merge before its checks had a minute to start', () => {
    const pullRequest = prFixture();
    const earlier = ciFixture({ id: 'ci-0', headSha: 'old111', status: 'PASSING', totalCount: 2, passingCount: 2, observedAt: '2026-10-17T10:00:00.000Z' });
    const pushed = ciFixture({ headSha: 'abc123', status: 'NO_CHECKS', totalCount: 0, observedAt: '2026-10-17T10:05:00.000Z' });
    // Earlier heads had checks, so none yet for this one may only mean they have not started.
    expect(checksMayNotHaveStarted(pullRequest, [pushed, earlier])).toBe(true);
    const view = buildPrStatusViewModel({
      task: taskFixture(), pullRequest, ciRollup: pushed, checksMayNotHaveStarted: true,
      reviewRollup: reviewFixture({ status: 'NOT_REQUESTED' }), mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });
    // The record says the head's checks are not reported yet; the step has nothing to add.
    expect(view).toMatchObject({ kind: 'CHECKS_PENDING', headline: 'Checks pending', canMerge: false, checksNotReported: true });
    expect(view.fact).toBeUndefined();
    // A reading a minute after the head appeared that still has none says this head has no checks.
    const later = ciFixture({ id: 'ci-2', headSha: 'abc123', status: 'NO_CHECKS', totalCount: 0, observedAt: '2026-10-17T10:06:10.000Z' });
    expect(checksMayNotHaveStarted(pullRequest, [later, pushed, earlier])).toBe(false);
    // A pull request that never had checks is a repository without CI.
    expect(checksMayNotHaveStarted(pullRequest, [pushed])).toBe(false);
    // Failed checks run again: the platform lists none for this same head for a moment.
    const failed = ciFixture({ id: 'ci-3', headSha: 'abc123', status: 'FAILING', totalCount: 2, failingCount: 1, observedAt: '2026-10-17T10:08:00.000Z' });
    const rerun = ciFixture({ id: 'ci-4', headSha: 'abc123', status: 'NO_CHECKS', totalCount: 0, observedAt: '2026-10-17T10:09:00.000Z' });
    expect(checksMayNotHaveStarted(pullRequest, [rerun, failed])).toBe(true);
    const stillNone = ciFixture({ id: 'ci-5', headSha: 'abc123', status: 'NO_CHECKS', totalCount: 0, observedAt: '2026-10-17T10:10:05.000Z' });
    expect(checksMayNotHaveStarted(pullRequest, [stillNone, rerun, failed])).toBe(false);
  });

  it('keeps GitHub review and draft state visible in a repository without CI', () => {
    const changesRequested = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'NO_CHECKS' }),
      reviewRollup: reviewFixture({ status: 'CHANGES_REQUESTED' })
    });
    const draft = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ isDraft: true }),
      ciRollup: ciFixture({ status: 'NOT_APPLICABLE' })
    });

    expect(changesRequested.headline).toBe('Changes requested');
    expect(draft.headline).toBe('Draft PR');
  });

  it('does not apply delivery records without the current PR identity', () => {
    const failedChecks = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ headSha: undefined, status: 'FAILING', failingCount: 1 })
    });
    const requestedChanges = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      reviewRollup: reviewFixture({ headSha: undefined, status: 'CHANGES_REQUESTED' })
    });
    const terminalMerge = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      mergeSnapshot: mergeFixture({ headSha: undefined, status: 'MERGED' })
    });

    expect(failedChecks).toMatchObject({ kind: 'UNKNOWN', headline: 'Checks identity unknown' });
    expect(requestedChanges).toMatchObject({ kind: 'UNKNOWN', headline: 'Review identity unknown' });
    expect(terminalMerge).toMatchObject({ kind: 'OPEN', headline: 'Open PR' });
  });

  it('does not let a stale merge record make the current PR terminal', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ headRefOid: 'current-head' }),
      mergeSnapshot: mergeFixture({ headSha: 'old-head', status: 'MERGED' })
    });

    expect(view).toMatchObject({ kind: 'STALE', headline: 'Checks stale' });
  });

  it('does not call a PR ready to merge when CI or review evidence is missing', () => {
    const missingCi = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      reviewRollup: reviewFixture({ status: 'APPROVED' }),
      mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });
    const missingReview = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'PASSING', passingCount: 3 }),
      mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });

    expect(missingCi.headline).toBe('Open PR');
    expect(missingReview.headline).toBe('Open PR');
  });

  it('keeps draft PR ahead of ready-to-merge evidence', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ isDraft: true, status: 'OPEN_DRAFT' }),
      ciRollup: ciFixture({ status: 'PASSING', passingCount: 3 }),
      reviewRollup: reviewFixture({ status: 'APPROVED' }),
      mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });

    expect(view.headline).toBe('Draft PR');
  });

  it('says who asked for changes and what is unresolved, for the open pull request the feedback was read with', () => {
    const feedback = {
      artifactId: '00000000-0000-4000-8000-000000000002', digest: 'a'.repeat(64),
      unresolvedCount: 2, discussionCount: 3, reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' as const }]
    };
    const view = (pullRequest: Partial<PullRequestSnapshotRecord>, reviewRollup: Partial<ReviewRollupRecord> = {}) => buildPrStatusViewModel({
      task: taskFixture(), gitSnapshot: gitFixture(), pullRequest: prFixture(pullRequest),
      reviewRollup: reviewFixture({ status: 'CHANGES_REQUESTED', feedback, ...reviewRollup })
    });
    expect(view({})).toMatchObject({ headline: 'Changes requested', feedbackLine: 'alice requested changes, 2 unresolved threads' });
    // A merged pull request asks nothing more, and another pull request's feedback is not this one's.
    expect(view({ status: 'MERGED', state: 'MERGED' }).feedbackLine).toBeUndefined();
    expect(view({}, { pullRequestNumber: 81 }).feedbackLine).toBeUndefined();
  });

  it('covers the full PR status card state matrix', () => {
    const cases: Array<{
      name: string;
      input: Parameters<typeof buildPrStatusViewModel>[0];
      expected: {
        kind: string;
        headline: string;
        tone: string;
        canCreateDraftPr?: boolean;
        canRefresh?: boolean;
        canInvestigateFailure?: boolean;
        canPushUpdate?: boolean;
      };
    }> = [
      {
        name: 'no PR',
        input: { task: taskFixture() },
        expected: {
          kind: 'NO_PR',
          headline: 'No PR',
          tone: 'neutral',
          canCreateDraftPr: true,
          canRefresh: false
        }
      },
      {
        name: 'draft PR',
        input: { task: taskFixture(), pullRequest: prFixture({ isDraft: true, status: 'OPEN_DRAFT' }) },
        expected: { kind: 'DRAFT', headline: 'Draft PR', tone: 'info', canRefresh: true }
      },
      {
        name: 'open PR',
        input: { task: taskFixture(), pullRequest: prFixture() },
        expected: { kind: 'OPEN', headline: 'Open PR', tone: 'neutral', canRefresh: true }
      },
      {
        name: 'pending checks',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'PENDING', pendingCount: 2, passingCount: 1 })
        },
        expected: { kind: 'CHECKS_PENDING', headline: 'Checks pending', tone: 'action' }
      },
      {
        name: 'failed checks',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'FAILING', failingCount: 1 })
        },
        expected: {
          kind: 'CHECKS_FAILED',
          headline: 'Checks failed',
          tone: 'error',
          canInvestigateFailure: true
        }
      },
      {
        name: 'canceled checks',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'CANCELED', canceledCount: 1 })
        },
        expected: { kind: 'CHECKS_CANCELED', headline: 'Checks canceled', tone: 'action' }
      },
      {
        name: 'no required checks',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'NO_CHECKS', totalCount: 2, skippedCount: 2 })
        },
        expected: { kind: 'NO_REQUIRED_CHECKS', headline: 'Checks skipped', tone: 'action' }
      },
      {
        name: 'review waiting',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          reviewRollup: reviewFixture({ status: 'REQUESTED' })
        },
        expected: { kind: 'GITHUB_REVIEW_WAITING', headline: 'Waiting for review', tone: 'action' }
      },
      {
        name: 'changes requested',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          reviewRollup: reviewFixture({ status: 'CHANGES_REQUESTED' })
        },
        expected: {
          kind: 'GITHUB_CHANGES_REQUESTED',
          headline: 'Changes requested',
          tone: 'action'
        }
      },
      {
        name: 'ready to merge',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'PASSING', passingCount: 3 }),
          reviewRollup: reviewFixture({ status: 'APPROVED' }),
          mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
        },
        expected: { kind: 'READY_TO_MERGE', headline: 'Ready to merge', tone: 'success' }
      },
      {
        // A repository without CI never reports a check; the platform's merge state decides.
        name: 'ready to merge without CI',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          ciRollup: ciFixture({ status: 'NO_CHECKS', totalCount: 0 }),
          reviewRollup: reviewFixture({ status: 'NOT_REQUESTED' }),
          mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
        },
        expected: { kind: 'READY_TO_MERGE', headline: 'Ready to merge', tone: 'success' }
      },
      {
        name: 'merged',
        input: { task: taskFixture(), pullRequest: prFixture({ status: 'MERGED', state: 'MERGED' }) },
        expected: { kind: 'MERGED', headline: 'Merged', tone: 'success' }
      },
      {
        name: 'closed without merge',
        input: {
          task: taskFixture(),
          pullRequest: prFixture({ status: 'CLOSED_UNMERGED', state: 'CLOSED' }),
          gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' })
        },
        expected: {
          kind: 'CLOSED_UNMERGED',
          headline: 'Closed without merge',
          tone: 'error',
          canCreateDraftPr: true
        }
      },
      {
        name: 'branch diverged',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          gitSnapshot: gitFixture({ status: 'DIVERGED' })
        },
        expected: { kind: 'BRANCH_DIVERGED', headline: 'Branch diverged', tone: 'error' }
      },
      {
        name: 'stale evidence',
        input: {
          task: taskFixture(),
          pullRequest: prFixture({ headRefOid: 'new-head' }),
          ciRollup: ciFixture({ headSha: 'old-head', status: 'PASSING', passingCount: 2 })
        },
        expected: {
          kind: 'STALE',
          headline: 'Checks stale',
          tone: 'action',
          canInvestigateFailure: false
        }
      },
      {
        name: 'local changes not pushed',
        input: {
          task: taskFixture(),
          pullRequest: prFixture(),
          gitSnapshot: gitFixture({ unstagedCount: 1, workingDiffFileCount: 1, status: 'DIRTY' })
        },
        expected: {
          kind: 'LOCAL_NOT_PUSHED',
          headline: 'Changes not pushed',
          tone: 'action',
          canInvestigateFailure: false,
          canPushUpdate: true
        }
      },
      {
        name: 'PR has newer commits',
        input: {
          task: taskFixture(),
          pullRequest: prFixture({ headRefOid: 'remote-head' }),
          gitSnapshot: gitFixture({ headSha: 'local-head', status: 'CLEAN' }),
          branchPublication: branchPublicationFixture({ headSha: 'local-head' })
        },
        expected: { kind: 'PR_NEWER_COMMITS', headline: 'PR has newer commits', tone: 'action' }
      },
      {
        // Our push succeeded but the pull request was not read after it: the read is behind.
        name: 'own push newer than the pull request read',
        input: {
          task: taskFixture(),
          pullRequest: prFixture({ headRefOid: 'pr-head-before-push', observedAt: now }),
          gitSnapshot: gitFixture({ headSha: 'local-head', status: 'CLEAN' }),
          branchPublication: branchPublicationFixture({ headSha: 'local-head', updatedAt: '2026-07-01T10:05:00.000Z' })
        },
        expected: { kind: 'STALE', headline: 'Checks stale', tone: 'action', canRefresh: true }
      }
    ];

    for (const scenario of cases) {
      const view = buildPrStatusViewModel(scenario.input);
      expect(
        {
          kind: view.kind,
          headline: view.headline,
          tone: view.tone,
          canCreateDraftPr: view.canCreateDraftPr,
          canRefresh: view.canRefresh,
          canInvestigateFailure: view.canInvestigateFailure,
          canPushUpdate: view.canPushUpdate
        },
        scenario.name
      ).toMatchObject(scenario.expected);
    }
  });

  it('marks PR evidence stale when rollups are for a different PR head', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ headRefOid: 'new-head' }),
      ciRollup: ciFixture({ headSha: 'old-head', status: 'PASSING', passingCount: 3 })
    });

    expect(view.headline).toBe('Checks stale');
    expect(view.freshnessLine).toBe('From an earlier head');
  });

  it('does not offer failing-check investigation when check evidence is stale', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ headRefOid: 'new-head' }),
      ciRollup: ciFixture({
        headSha: 'old-head',
        status: 'FAILING',
        failingCount: 1,
        checkDetails: [
          {
            name: 'lint-and-test',
            status: 'failed',
            workflow: 'CI',
            link: 'https://github.com/example/repo/actions/runs/1'
          }
        ]
      })
    });

    expect(view.kind).toBe('STALE');
    expect(view.freshnessLine).toBe('From an earlier head');
    expect(view.canInvestigateFailure).toBe(false);
    expect(view.guidanceLine).toBeUndefined();
    expect(view.checkSummaryLine).toBeUndefined();
    expect(view.failingChecks).toEqual([]);
  });

  it('marks local commits as not pushed when local head differs from PR head', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ headRefOid: 'remote-head' }),
      gitSnapshot: gitFixture({ headSha: 'local-head', status: 'COMMITTED_UNPUSHED' }),
      branchPublication: {
        id: 'publication-1',
        taskId: 'task-1',
        iterationId: 'iteration-1',
        worktreeId: 'worktree-1',
        remoteName: 'origin',
        branchName: 'task/auth-refresh',
        remoteRef: 'origin/task/auth-refresh',
        headSha: 'remote-head',
        status: 'PUSHED',
        requestedAt: now,
        updatedAt: now
      }
    });

    expect(view.headline).toBe('Changes not pushed');
    expect(view.canPushUpdate).toBe(true);
  });

  it('does not inherit failing-check actions while local changes need to be pushed', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      gitSnapshot: gitFixture({ unstagedCount: 1, workingDiffFileCount: 1, status: 'DIRTY' }),
      ciRollup: ciFixture({
        status: 'FAILING',
        failingCount: 1,
        checkDetails: [
          {
            name: 'lint-and-test',
            status: 'failed',
            workflow: 'CI',
            link: 'https://github.com/example/repo/actions/runs/1'
          }
        ]
      })
    });

    expect(view.kind).toBe('LOCAL_NOT_PUSHED');
    expect(view.freshnessLine).toBe('Local worktree has uncommitted changes');
    // Push update commits them first: the step says how many.
    expect(view.fact).toBe('1 uncommitted file');
    expect(view.canPushUpdate).toBe(true);
    expect(view.canInvestigateFailure).toBe(false);
    expect(view.guidanceLine).toBeUndefined();
    expect(view.checkSummaryLine).toBeUndefined();
    expect(view.failingChecks).toEqual([]);
  });

  it('turns a rejected push into an actionable branch state', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED', headSha: 'local-head' }),
      // The refused push was of the head the worktree still holds.
      branchPublication: branchPublicationFixture({
        status: 'FAILED',
        headSha: 'local-head',
        error: 'Remote branch has newer commits'
      })
    });

    // The board's word for a push the remote refused, with what the remote said.
    expect(view.headline).toBe('Push failed');
    expect(view.freshnessLine).toBe(
      'Remote branch has newer commits'
    );
    expect(view.canPushUpdate).toBe(false);
  });

  it('asks for one read after a push refused on the task\'s own branch, never more', () => {
    const refused = branchPublicationFixture({ status: 'FAILED', headSha: 'local-head', error: 'Remote branch has newer commits', updatedAt: '2026-07-01T10:05:00.000Z' });
    const reading = (observedAt: string, git: Parameters<typeof gitFixture>[0]) => buildPrStatusViewModel({
      task: taskFixture(), branchPublication: refused, pullRequest: prFixture({ headRefOid: 'remote-head', observedAt }),
      gitSnapshot: gitFixture({ headSha: 'local-head', aheadCount: 1, status: 'COMMITTED_UNPUSHED', ...git })
    });
    expect(reading('2026-07-01T10:04:00.000Z', { upstreamSha: 'old-head' })).toMatchObject({ kind: 'STALE', headline: 'Push failed' });
    // Read since, with an upstream not fetched: the head is brought in from the pull request.
    expect(reading('2026-07-01T10:06:00.000Z', { upstreamSha: 'old-head' })).toMatchObject({ kind: 'BRANCH_DIVERGED', canPullChanges: true });
    // Pulled outside Task Monki, the upstream is the head read, and Git says the branch is ahead of it.
    expect(reading('2026-07-01T10:06:00.000Z', { headSha: 'merged-head', upstreamSha: 'remote-head' }))
      .toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPushUpdate: true, canPullChanges: false });
    // Pull changes merges the head in without moving the remote-tracking ref: the merge is pushed, not pulled again.
    expect(reading('2026-07-01T10:06:00.000Z', { headSha: 'merged-head', upstreamSha: 'old-head', aheadCount: 3 }))
      .toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPushUpdate: true, canPullChanges: false });
  });

  it('offers a safe remote recheck while an interrupted push remains ambiguous', () => {
    const reason =
      'Remote branch is at abc123, not the attempted def456. Sync or inspect the remote before retrying.';
    const withoutPr = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' }),
      branchPublication: branchPublicationFixture({
        status: 'AMBIGUOUS',
        error: reason
      })
    });
    const withPr = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' }),
      branchPublication: branchPublicationFixture({
        status: 'AMBIGUOUS',
        error: reason
      })
    });

    expect(withoutPr).toMatchObject({
      headline: 'No PR',
      leadLine: reason,
      canCreateDraftPr: true
    });
    expect(buildPrStatusActionState({ view: withoutPr }).createOrPushDisabled).toBe(
      false
    );
    expect(withPr).toMatchObject({
      headline: 'Push unconfirmed',
      freshnessLine: reason,
      fact: reason,
      canPushUpdate: true
    });
    expect(buildPrStatusActionState({ view: withPr }).createOrPushDisabled).toBe(
      false
    );
  });

  it('keeps retryable push failures visible without disabling the next push attempt', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED', headSha: 'local-head' }),
      branchPublication: branchPublicationFixture({
        status: 'FAILED',
        headSha: 'old-head',
        error: 'GitHub authentication required.'
      })
    });
    const actions = buildPrStatusActionState({ view });

    expect(view.headline).toBe('Push failed');
    expect(view.freshnessLine).toBe('Last push failed: GitHub authentication required.');
    expect(view.fact).toBe('GitHub authentication required.');
    expect(view.canPushUpdate).toBe(true);
    expect(actions.createOrPushDisabled).toBe(false);
  });

  it('keeps retryable PR creation publication failures visible without dead-ending the action', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' }),
      branchPublication: branchPublicationFixture({
        status: 'FAILED',
        error: 'GitHub authentication required.'
      })
    });
    const actions = buildPrStatusActionState({ view });

    expect(view.headline).toBe('No PR');
    expect(view.leadLine).toBe('Last push failed: GitHub authentication required.');
    expect(view.canCreateDraftPr).toBe(true);
    expect(actions.createOrPushDisabled).toBe(false);
  });

  it('allows creating a replacement draft PR after a PR is closed without merge', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ status: 'CLOSED_UNMERGED', state: 'CLOSED' }),
      gitSnapshot: gitFixture({ status: 'COMMITTED_UNPUSHED' })
    });
    const actions = buildPrStatusActionState({ view });

    expect(view.headline).toBe('Closed without merge');
    expect(view.canCreateDraftPr).toBe(true);
    expect(actions.createOrPushDisabled).toBe(false);
  });

  it('builds a targeted failing CI investigation prompt', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({
        status: 'FAILING',
        failingCount: 1,
        checkDetails: [
          {
            name: 'build',
            status: 'failed',
            workflow: 'CI',
            link: 'https://github.com/example/repo/actions/runs/2'
          }
        ]
      })
    });

    const prompt = buildFailingChecksInvestigationPrompt(view, 'GITHUB', { entries: [], boundary: 'a1b2c3d4' });
    // With no log read, the check list is still the pull request's text, quoted inside the boundary.
    expect(prompt).toContain('a1b2c3d4');
    expect(prompt).toContain('Fix the failing GitHub checks for pull request #82 at head abc123.');
    expect(prompt).toContain('- build (CI): status failed | https://github.com/example/repo/actions/runs/2');
    expect(prompt).toContain('Do not push; the person pushes the update from Task Monki.');
  });
});

describe('buildPrStatusActionState', () => {
  it('keeps refresh available but pauses mutating PR actions while review runs', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'FAILING', failingCount: 1 })
    });

    const actions = buildPrStatusActionState({
      view,
      pauseReason: 'review-running',
      hasInvestigationSource: true
    });

    expect(actions.refreshDisabled).toBe(false);
    expect(actions.createOrPushDisabled).toBe(true);
    expect(actions.investigateDisabled).toBe(true);
    expect(actions.investigateReason).toBe('Delivery actions pause while review runs.');
    expect(actions.hint).toBe('Delivery actions pause while review runs.');
  });

  it('disables all PR actions while a delivery action is already running', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      gitSnapshot: gitFixture({ unstagedCount: 1, workingDiffFileCount: 1, status: 'DIRTY' })
    });

    const actions = buildPrStatusActionState({
      view,
      deliveryBusy: true,
      hasInvestigationSource: true
    });

    expect(actions.refreshDisabled).toBe(true);
    expect(actions.createOrPushDisabled).toBe(true);
    expect(actions.investigateDisabled).toBe(true);
    expect(actions.refreshReason).toBe('Action in progress');
    expect(actions.hint).toBe('Action in progress');
  });

  it('explains when failing checks cannot be investigated from a source run', () => {
    const view = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture(),
      ciRollup: ciFixture({ status: 'FAILING', failingCount: 1 })
    });

    const actions = buildPrStatusActionState({
      view,
      hasInvestigationSource: false
    });

    expect(actions.refreshDisabled).toBe(false);
    expect(actions.investigateDisabled).toBe(true);
    expect(actions.investigateReason).toBe('No completed run is available.');
    expect(actions.hint).toBe('No completed run is available.');
  });
});

describe('buildPrStatusCreateOrPushTitle', () => {
  it('omits a disabled action title when the same reason is already visible', () => {
    expect(
      buildPrStatusCreateOrPushTitle(
        { leadLine: 'Run implementation or make a task change before opening a PR.' },
        'Run implementation or make a task change before opening a PR.'
      )
    ).toBeUndefined();
  });

  it('keeps paused action titles when they are not visible in the card', () => {
    expect(
      buildPrStatusCreateOrPushTitle(
        { leadLine: 'Run implementation or make a task change before opening a PR.' },
        'Delivery actions pause while the agent runs.'
      )
    ).toBe('Delivery actions pause while the agent runs.');
  });
});

describe('shouldShowPrStatusOnOverview', () => {
  it('hides neutral unstarted states and keeps blockers, delivery decisions, or evidence visible', () => {
    const cleanNoChange = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({
        commitsAheadOfBase: 0,
        committedDiffFileCount: 0
      })
    });
    const dirty = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({
        unstagedCount: 1,
        workingDiffFileCount: 1,
        status: 'DIRTY'
      })
    });
    const publicationFailed = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture(),
      branchPublication: branchPublicationFixture({
        status: 'FAILED',
        error: 'Push failed. Try again.'
      })
    });
    const diverged = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({ status: 'DIVERGED', behindCount: 1 })
    });
    const existing = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture()
    });
    const stale = buildPrStatusViewModel({
      task: taskFixture(),
      gitSnapshot: gitFixture({
        headSha: 'local-newer',
        commitsAheadOfBase: 2,
        committedDiffFileCount: 2
      }),
      pullRequest: prFixture({ headRefOid: 'published-older' })
    });
    const terminal = buildPrStatusViewModel({
      task: taskFixture(),
      pullRequest: prFixture({ status: 'MERGED', state: 'MERGED' })
    });
    const notCreated = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'NOT_CREATED'
        }
      })
    });
    const notInspected = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'PRESENT',
          git: 'NOT_INSPECTED'
        }
      })
    });
    const missingWorktree = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'MISSING'
        }
      })
    });
    const worktreeError = buildPrStatusViewModel({
      task: taskFixture({
        projection: {
          ...createInitialProjection(now),
          worktree: 'ERROR'
        }
      })
    });

    expect(shouldShowPrStatusOnOverview(cleanNoChange)).toBe(false);
    expect(shouldShowPrStatusOnOverview(notCreated)).toBe(false);
    expect(shouldShowPrStatusOnOverview(notInspected)).toBe(false);
    for (const view of [
      dirty,
      publicationFailed,
      diverged,
      existing,
      stale,
      terminal,
      missingWorktree,
      worktreeError
    ]) {
      expect(shouldShowPrStatusOnOverview(view)).toBe(true);
    }
  });
});

function taskFixture(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    kind: overrides.kind ?? 'NORMAL',
    runtimeId: 'codex',
    title: 'Task',
    prompt: 'Prompt',
    repositoryId: '/tmp/repo',
    workflowPhase: 'REVIEW',
    resolution: 'NONE',
    completionPolicy: 'LOCAL_ACCEPTANCE',
    phaseVersion: 1,
    forkedAlternativeTaskIds: [],
    agentSettings: {},
    createdAt: now,
    updatedAt: now,
    projection: {
      ...createInitialProjection(now),
      worktree: 'PRESENT'
    },
    ...overrides
  };
}

describe('the pull request step', () => {
  it('offers ready for review only for a current draft whose checks did not fail, and merge only when the evidence says it would merge', () => {
    const draft = (extra: Partial<Parameters<typeof buildPrStatusViewModel>[0]> = {}) => buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture({ status: 'OPEN_DRAFT', isDraft: true }), gitSnapshot: gitFixture({ status: 'PUSHED' }),
      branchPublication: branchPublicationFixture(), ...extra
    });
    expect(draft()).toMatchObject({ kind: 'DRAFT', canMarkReady: true, canMerge: false });
    // Work the draft does not hold yet is pushed first; a failure is fixed first.
    expect(draft({ gitSnapshot: gitFixture({ status: 'DIRTY', unstagedCount: 1 }) })).toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canMarkReady: false });
    const failed = draft({ ciRollup: ciFixture({ status: 'FAILING', totalCount: 2, failingCount: 2, checkDetails: [
      { name: 'unit', status: 'failed' }, { name: 'lint', status: 'failed' }
    ] }) });
    expect(failed).toMatchObject({ kind: 'CHECKS_FAILED', canMarkReady: false, fact: 'unit and lint failed' });

    const ready = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ status: 'PUSHED' }), branchPublication: branchPublicationFixture(),
      ciRollup: ciFixture({ status: 'PASSING', totalCount: 3, passingCount: 3 }),
      reviewRollup: reviewFixture({ status: 'APPROVED' }), mergeSnapshot: mergeFixture({ status: 'MERGEABLE' })
    });
    expect(ready).toMatchObject({ kind: 'READY_TO_MERGE', canMerge: true, canMarkReady: false });
    const waiting = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ status: 'PUSHED' }), branchPublication: branchPublicationFixture(),
      reviewRollup: reviewFixture({ status: 'REQUESTED' }), mergeSnapshot: mergeFixture({ status: 'NOT_MERGED' })
    });
    expect(waiting).toMatchObject({ kind: 'GITHUB_REVIEW_WAITING', canMerge: false });

    // A base that moved holds the merge back; Task Monki can merge it in, and the step says which way it moved.
    const behind = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ status: 'PUSHED' }), branchPublication: branchPublicationFixture(),
      reviewRollup: reviewFixture({ status: 'APPROVED' }),
      mergeSnapshot: mergeFixture({ status: 'BLOCKED', raw: { mergeStateStatus: 'BEHIND', mergeable: 'MERGEABLE' } })
    });
    expect(behind).toMatchObject({ baseUpdate: { base: 'main', reason: 'BEHIND' }, canUpdateBase: true, headline: 'Merge blocked', fact: 'Behind main', canMerge: false });
    // The moved base leads failed checks too, as its step does; fixing the checks stays offered behind it.
    const conflictingAndFailing = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ status: 'PUSHED' }), branchPublication: branchPublicationFixture(),
      ciRollup: ciFixture({ status: 'FAILING', totalCount: 2, failingCount: 1, passingCount: 1 }),
      mergeSnapshot: mergeFixture({ status: 'BLOCKED', raw: { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' } })
    });
    expect(conflictingAndFailing).toMatchObject({
      kind: 'CHECKS_FAILED', headline: 'Merge blocked', tone: 'error', fact: 'Conflicts with main',
      baseUpdate: { base: 'main', reason: 'CONFLICTS' }, canUpdateBase: true, canInvestigateFailure: true
    });
    // Commits on the pull request's branch beside the worktree's own are pulled in, never pushed over.
    const diverged = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ status: 'DIVERGED', aheadCount: 1, behindCount: 2 }),
      branchPublication: branchPublicationFixture()
    });
    expect(diverged).toMatchObject({ kind: 'BRANCH_DIVERGED', canPullChanges: true, canPushUpdate: false });
  });

  it('offers no update again while the merge it started is in progress, and none in an imported checkout', () => {
    const stopped = { conflictedCount: 1, status: 'CONFLICTED' as const, operationInProgress: 'merge' };
    // Update with main stopped on conflicts: the moved base is not offered again.
    const updating = buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), branchPublication: branchPublicationFixture(), gitSnapshot: gitFixture(stopped),
      mergeSnapshot: mergeFixture({ status: 'BLOCKED', raw: { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' } })
    });
    expect(updating).toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPushUpdate: true, canUpdateBase: false, fact: 'Merge in progress' });
    expect(updating.baseUpdate).toBeUndefined();
    // Pull changes after a refused push stopped too: the worktree still holds the refused head, which
    // otherwise reads as the step to pull again. The merge is pushed instead.
    const pulling = buildPrStatusViewModel({
      task: taskFixture(),
      branchPublication: branchPublicationFixture({
        status: 'FAILED', headSha: 'local-head', error: 'Remote branch has newer commits', updatedAt: '2026-07-01T10:05:00.000Z'
      }),
      pullRequest: prFixture({ headRefOid: 'remote-head', observedAt: '2026-07-01T10:06:00.000Z' }),
      gitSnapshot: gitFixture({ headSha: 'local-head', upstreamSha: 'old-head', aheadCount: 1, ...stopped })
    });
    expect(pulling).toMatchObject({ kind: 'LOCAL_NOT_PUSHED', canPushUpdate: true, canPullChanges: false });
    // With every conflict staged by hand, the merge still waits on Push update.
    expect(buildPrStatusViewModel({
      task: taskFixture(), pullRequest: prFixture(), gitSnapshot: gitFixture({ stagedCount: 1, status: 'DIRTY', operationInProgress: 'merge' })
    })).toMatchObject({ fact: 'Merge in progress', canPushUpdate: true });

    // An imported checkout is its owner's: its moved base and its diverged branch are named, never merged here.
    const imported = {
      id: 'worktree-1', taskId: 'task-1', iterationId: 'iteration-1', repositoryId: 'repository-1', ownership: 'EXTERNAL' as const,
      worktreePath: '/tmp/repo', branchName: 'feature', baseRef: 'main', baseSha: 'base', status: 'PRESENT' as const, createdAt: now, updatedAt: now
    };
    expect(buildPrStatusViewModel({
      task: taskFixture(), worktree: imported, pullRequest: prFixture(), branchPublication: branchPublicationFixture(), gitSnapshot: gitFixture({ status: 'PUSHED' }),
      mergeSnapshot: mergeFixture({ status: 'BLOCKED', raw: { mergeStateStatus: 'BEHIND', mergeable: 'MERGEABLE' } })
    })).toMatchObject({ headline: 'Merge blocked', baseUpdate: { base: 'main', reason: 'BEHIND' }, canUpdateBase: false });
    expect(buildPrStatusViewModel({
      task: taskFixture(), worktree: imported, pullRequest: prFixture(), branchPublication: branchPublicationFixture(),
      gitSnapshot: gitFixture({ status: 'DIVERGED', aheadCount: 1, behindCount: 2 })
    })).toMatchObject({ kind: 'BRANCH_DIVERGED', canPullChanges: false });
  });
});

function prFixture(overrides: Partial<PullRequestSnapshotRecord> = {}): PullRequestSnapshotRecord {
  return {
    id: 'pr-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    number: 82,
    url: 'https://github.com/example/repo/pull/82',
    status: 'OPEN_READY',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'task/auth-refresh',
    headRefOid: 'abc123',
    baseRefName: 'main',
    title: 'Odd Minute Check',
    observedAt: now,
    ...overrides
  };
}

function ciFixture(overrides: Partial<CiRollupRecord> = {}): CiRollupRecord {
  return {
    id: 'ci-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    pullRequestNumber: 82,
    headSha: 'abc123',
    status: 'PASSING',
    requiredStatus: 'UNKNOWN',
    totalCount: 0,
    pendingCount: 0,
    passingCount: 0,
    failingCount: 0,
    skippedCount: 0,
    canceledCount: 0,
    checkDetails: [],
    observedAt: now,
    ...overrides
  };
}

function gitFixture(overrides: Partial<GitSnapshotRecord> = {}): GitSnapshotRecord {
  return {
    id: 'git-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    worktreePath: '/tmp/repo',
    repoRoot: '/tmp/repo',
    gitCommonDir: '/tmp/repo/.git',
    headSha: 'abc123',
    branch: 'task/auth-refresh',
    baseSha: 'base',
    aheadCount: 0,
    behindCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictedCount: 0,
    commitsAheadOfBase: 1,
    committedDiffFileCount: 1,
    workingDiffFileCount: 0,
    diffStat: '',
    dirtyFingerprint: 'clean',
    status: 'CLEAN',
    capturedAt: now,
    ...overrides
  };
}

function branchPublicationFixture(
  overrides: Partial<BranchPublicationRecord> = {}
): BranchPublicationRecord {
  return {
    id: 'publication-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    remoteName: 'origin',
    branchName: 'task/auth-refresh',
    remoteRef: 'origin/task/auth-refresh',
    headSha: 'abc123',
    status: 'PUSHED',
    requestedAt: now,
    updatedAt: now,
    ...overrides
  };
}

function reviewFixture(overrides: Partial<ReviewRollupRecord> = {}): ReviewRollupRecord {
  return {
    id: 'review-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    pullRequestNumber: 82,
    headSha: 'abc123',
    status: 'REQUESTED',
    observedAt: now,
    ...overrides
  };
}

function mergeFixture(overrides: Partial<MergeSnapshotRecord> = {}): MergeSnapshotRecord {
  return {
    id: 'merge-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    pullRequestNumber: 82,
    headSha: 'abc123',
    status: 'MERGEABLE',
    observedAt: now,
    ...overrides
  };
}

describe('the merge dialog\'s word from GitHub', () => {
  const gate = (change: Partial<PullRequestMergeGate> = {}): PullRequestMergeGate => ({
    repository: { owner: 'acme', name: 'coupons' }, role: 'write', mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', isDraft: false, headSha: 'a'.repeat(40), ...change
  });
  const seen = { headSha: 'a'.repeat(40), base: 'main' };

  it('lets a person with write access or more merge the head they saw in a state GitHub merges in', () => {
    for (const role of ['write', 'maintain', 'admin'] as const) {
      for (const state of ['CLEAN', 'UNSTABLE', 'HAS_HOOKS']) expect(mergeHoldLine(gate({ role, mergeStateStatus: state }), seen)).toBeUndefined();
    }
  });

  it('names GitHub\'s reason in fixed words, the person\'s role first, and never a merge state it does not know as mergeable', () => {
    for (const role of ['triage', 'read', 'none'] as const) {
      expect(mergeHoldLine(gate({ role }), seen)).toBe('Your GitHub account cannot merge into acme/coupons. It needs write access.');
    }
    expect(mergeHoldLine(gate({ headSha: 'b'.repeat(40) }), seen)).toBe('The pull request changed since Task Monki read it. Refresh, then merge.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }), seen)).toBe('GitHub requires an approving review.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'BLOCKED', reviewDecision: 'CHANGES_REQUESTED' }), seen)).toBe('A reviewer requested changes.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'BLOCKED', reviewDecision: 'APPROVED' }), seen)).toBe('GitHub\'s rules for main hold this merge.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'UNKNOWN' }), seen)).toBe('GitHub is still checking this merge. Try again shortly.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'SOMETHING_NEW' }), seen)).toBe('GitHub\'s rules for main hold this merge.');
    expect(mergeHoldLine(gate({ isDraft: true, mergeStateStatus: 'DRAFT' }), seen)).toBe('The PR is a draft. Mark it as ready first.');
    expect(mergeHoldLine(gate({ mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' }), seen)).toBeTruthy();
    expect(mergeHoldLine(gate({ mergeStateStatus: 'BEHIND' }), seen)).toBeTruthy();
  });
});
