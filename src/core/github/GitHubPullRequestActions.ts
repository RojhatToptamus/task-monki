import {
  GITHUB_REPOSITORY_ROLES, MERGE_HEAD_MOVED_LINE, mergeRoleLine, mergeRulesLine,
  type GitHubRepositoryRole, type PullRequestMergeGate, type PullRequestMergeMethod, type PullRequestMergeOptions
} from '../../shared/pullRequestActions';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * What the repository allows when this pull request merges, and GitHub's merge state at its head
 * now, readable by anyone who can read it.
 */
export const GITHUB_MERGE_OPTIONS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge viewerDefaultMergeMethod
    defaultBranchRef { name }
    pullRequest(number: $number) { headRefName baseRefName isCrossRepository headRefOid isDraft mergeable mergeStateStatus reviewDecision }
  }
}`;

/** Whether a repository is a fork of another. */
export const GITHUB_FORK_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { isFork } }`;

/** A pull request's node id, which a mutation on it names. */
export const GITHUB_PULL_REQUEST_ID_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
}`;

export const GITHUB_READY_FOR_REVIEW_MUTATION = `mutation($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) { pullRequest { isDraft } }
}`;

export const GITHUB_THREAD_REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { id } }
}`;

export const GITHUB_RESOLVE_THREAD_MUTATION = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;

export const GITHUB_UNRESOLVE_THREAD_MUTATION = `mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;

interface GitHubMergeOptionsData {
  repository?: {
    mergeCommitAllowed?: boolean;
    squashMergeAllowed?: boolean;
    rebaseMergeAllowed?: boolean;
    deleteBranchOnMerge?: boolean;
    viewerDefaultMergeMethod?: string;
    defaultBranchRef?: { name?: string } | null;
    pullRequest?: {
      headRefName?: string; baseRefName?: string; isCrossRepository?: boolean;
      headRefOid?: string; isDraft?: boolean; mergeable?: string; mergeStateStatus?: string; reviewDecision?: string | null;
    } | null;
  } | null;
}

// GitHub's own order in its merge button.
const GITHUB_METHODS: Array<[PullRequestMergeMethod, keyof NonNullable<GitHubMergeOptionsData['repository']>]> = [
  ['MERGE', 'mergeCommitAllowed'],
  ['SQUASH', 'squashMergeAllowed'],
  ['REBASE', 'rebaseMergeAllowed']
];

/**
 * The options, and with `role`, the person's role read beside them, GitHub's word on the merge
 * at the head it reports.
 */
export function parseGitHubMergeOptions(
  data: GitHubMergeOptionsData | undefined,
  gate?: { repository: { owner: string; name: string }; role: GitHubRepositoryRole }
): PullRequestMergeOptions {
  const repository = data?.repository;
  const pullRequest = repository?.pullRequest;
  if (!repository || !pullRequest) throw new UserFacingError('GitHub did not report how this pull request can merge.');
  const methods = GITHUB_METHODS.filter(([, field]) => repository[field] === true).map(([method]) => method);
  if (methods.length === 0) throw new UserFacingError('This repository allows no merge method.');
  const preferred = repository.viewerDefaultMergeMethod as PullRequestMergeMethod | undefined;
  const head = pullRequest.headRefName || undefined;
  return {
    methods,
    defaultMethod: preferred && methods.includes(preferred) ? preferred : methods[0]!,
    deletesBranchOnMerge: repository.deleteBranchOnMerge === true,
    canDeleteBranch: pullRequest.isCrossRepository === false && Boolean(head) && head !== repository.defaultBranchRef?.name,
    ...(head ? { head } : {}),
    ...(pullRequest.baseRefName ? { base: pullRequest.baseRefName } : {}),
    ...(gate ? { gate: mergeGate(pullRequest, gate) } : {})
  };
}

function mergeGate(
  pullRequest: NonNullable<NonNullable<GitHubMergeOptionsData['repository']>['pullRequest']>,
  gate: { repository: { owner: string; name: string }; role: GitHubRepositoryRole }
): PullRequestMergeGate {
  if (typeof pullRequest.headRefOid !== 'string' || typeof pullRequest.mergeStateStatus !== 'string') {
    throw new UserFacingError('GitHub did not report how this pull request can merge.');
  }
  return {
    repository: { ...gate.repository },
    role: gate.role,
    mergeStateStatus: pullRequest.mergeStateStatus.toUpperCase(),
    mergeable: typeof pullRequest.mergeable === 'string' ? pullRequest.mergeable.toUpperCase() : 'UNKNOWN',
    ...(pullRequest.reviewDecision ? { reviewDecision: pullRequest.reviewDecision.toUpperCase() } : {}),
    isDraft: pullRequest.isDraft === true,
    headSha: pullRequest.headRefOid
  };
}

/**
 * The person's role on the repository from GitHub's collaborator permission (REST
 * `collaborators/{login}/permission`): its `role_name` where it is a base role, as it names
 * `maintain` and `triage`, else its `permission`, the base role a custom role builds on. Anything
 * else may not merge.
 */
export function parseGitHubRepositoryRole(answer: unknown): GitHubRepositoryRole {
  const record = answer && typeof answer === 'object' ? answer as Record<string, unknown> : {};
  const base = (value: unknown) => (GITHUB_REPOSITORY_ROLES as readonly unknown[]).includes(value) ? value as GitHubRepositoryRole : undefined;
  return base(record.role_name) ?? base(record.permission) ?? 'none';
}

/**
 * The check runs of a pull request's head commit with their own ids, by suite: a GitHub Actions
 * job's check run is the job, and its suite's workflow run is the job's run. Commit statuses are
 * not asked for: whoever may post one names any address in it, another run's included.
 */
export const GITHUB_ACTIONS_JOBS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { oid checkSuites(first: 50) { nodes {
        workflowRun { databaseId }
        checkRuns(first: 100) { nodes { databaseId detailsUrl } }
      } } } } }
    }
  }
}`;

interface GitHubActionsJobsData {
  repository?: { pullRequest?: { commits?: { nodes?: Array<{ commit?: { oid?: unknown; checkSuites?: { nodes?: Array<{
    workflowRun?: { databaseId?: unknown } | null;
    checkRuns?: { nodes?: Array<{ databaseId?: unknown; detailsUrl?: unknown } | null> } | null;
  } | null> } | null } | null } | null> } | null } | null } | null;
}

/**
 * The head and its GitHub Actions jobs, by the address each check run names, the only checks whose
 * logs GitHub serves and whose runs it runs again: each with its own id and its run's, as GitHub
 * gives them, never as an address reads. The head's first 50 check suites and each one's first 100
 * check runs: a job beyond them is passed over.
 */
export function parseGitHubActionsJobs(data: GitHubActionsJobsData): { head?: string; jobs: Map<string, { run: number; job: number }> } {
  const jobs = new Map<string, { run: number; job: number }>();
  const commit = data.repository?.pullRequest?.commits?.nodes?.[0]?.commit;
  for (const suite of commit?.checkSuites?.nodes ?? []) {
    const run = suite?.workflowRun?.databaseId;
    if (!Number.isSafeInteger(run)) continue;
    for (const check of suite?.checkRuns?.nodes ?? []) {
      if (Number.isSafeInteger(check?.databaseId) && typeof check?.detailsUrl === 'string' && check.detailsUrl) {
        jobs.set(check.detailsUrl, { run: run as number, job: check.databaseId as number });
      }
    }
  }
  return { ...(typeof commit?.oid === 'string' ? { head: commit.oid } : {}), jobs };
}

/**
 * A merge GitHub refused, by the status it answered, in fixed words that say what to do about it,
 * never GitHub's own text: a head that moved is refused with 409, a merge the person may not
 * make with 403, one GitHub's rules or state hold with 405.
 */
export function gitHubMergeFailure(status: number | undefined, merge: { repository: { owner: string; name: string }; base?: string }): string {
  switch (status) {
    case 409: return MERGE_HEAD_MOVED_LINE;
    case 403: return mergeRoleLine(merge.repository);
    case 405: return mergeRulesLine(merge.base);
    default: return 'GitHub could not merge the pull request.';
  }
}
