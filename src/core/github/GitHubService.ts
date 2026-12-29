import type {
  CiRollupRecord,
  GitHubCheckDetailRecord,
  GitHubCheckStatus,
  GitHubRepositoryRecord,
  MergeSnapshotRecord,
  PullRequestSnapshotRecord,
  ReviewRollupRecord,
  Task,
  WorktreeRecord
} from '../../shared/contracts';
import { RAW_TAIL_CHARS, type PullRequestMergeOptions } from '../../shared/pullRequestActions';
import type { PullRequestFeedback } from '../../shared/pullRequestFeedback';
import { parseRemoteWorkReference, type RemoteRepositoryRef } from '../../shared/remoteWork';
import {
  GITHUB_FEEDBACK_QUERY,
  GITHUB_THREADS_PAGE_QUERY,
  GITHUB_THREAD_PAGES,
  parseGitHubPullRequestFeedback,
  type GitHubFeedbackData,
  type GitHubThreadConnection
} from './GitHubPullRequestFeedback';
import {
  GITHUB_ACTIONS_JOBS_QUERY,
  GITHUB_FORK_QUERY,
  GITHUB_MERGE_OPTIONS_QUERY,
  GITHUB_PULL_REQUEST_ID_QUERY,
  GITHUB_READY_FOR_REVIEW_MUTATION,
  GITHUB_RESOLVE_THREAD_MUTATION,
  GITHUB_UNRESOLVE_THREAD_MUTATION,
  GITHUB_THREAD_REPLY_MUTATION,
  gitHubMergeFailure,
  parseGitHubActionsJobs,
  parseGitHubMergeOptions,
  parseGitHubRepositoryRole
} from './GitHubPullRequestActions';
import { commitChecks, deliveryLoanRefusal, deliveryRemote, startEach, type CheckLogRead, type CommitChecks, type DeliveryRemote, type DeliveryTarget, type PullRequestAddress, type PullRequestDelivery, type PullRequestSync } from '../remote/PullRequestDelivery';
import { externalTargetBranch, listCheckoutRemoteRepositories } from '../remote/RemoteCheckout';
import { gitHostRefusalOf, RemoteWorkError } from '../remote/RemoteWorkError';
import { ciRollup, type CheckRow } from '../remote/ciRollup';
import { canonicalPlatformTime } from '../remote/platformTime';
import {
  COMMIT_CHECKS_QUERY, GitHubApi, LABELED_ISSUES_QUERY, OPEN_ISSUES_QUERY, OPEN_PULL_REQUESTS_QUERY, PULL_REQUEST_STATUS_QUERY, ghPullRequestView, type GitHubApiRepository, type GraphQlCommit
} from './GitHubApi';
import { UserFacingError } from '../../shared/userFacingError';

/**
 * GitHub's adapter for delivery: Task Monki reaches GitHub only through its API, from
 * this process, with the token its place lends for the operation under way, and pushes and fetches
 * over https with that loan. No CLI runs, and no stored credential is used.
 */
export class GitHubService implements PullRequestDelivery {
  readonly provider = 'GITHUB' as const;
  constructor(private readonly api = new GitHubApi()) {}

  /** GitHub takes a change to a workflow file only from access that names workflows, which it says. */
  pushRefusal(pushOutput: string): string | undefined {
    const workflow = /to create or update workflow `([^`]+)`/iu.exec(pushOutput)?.[1];
    return workflow ? `Your GitHub access can't change ${workflow}. Push it yourself.` : undefined;
  }

  async isFork(repository: RemoteRepositoryRef): Promise<boolean> {
    const { owner, name } = gitHubRepositoryOf(repository);
    const data = await this.api.graphql<{ repository?: { isFork?: unknown } | null }>({ owner, name }, GITHUB_FORK_QUERY);
    return data.repository?.isFork === true;
  }

  async commitChecks(repository: RemoteRepositoryRef, commit: string): Promise<CommitChecks | undefined> {
    const data = await this.api.graphql<{ repository?: { object?: GraphQlCommit | null } | null }>(gitHubRepositoryOf(repository), COMMIT_CHECKS_QUERY, { commit });
    const found = data.repository?.object;
    return found?.oid ? commitChecks(found.oid, ghPullRequestView({ commits: { nodes: [{ commit: found }] } }).checks.map(checkRow)) : undefined;
  }

  async countIssues(repository: RemoteRepositoryRef, label?: string): Promise<number> {
    const data = await this.api.graphql<{ repository?: { issues?: { totalCount?: unknown } } | null }>(
      gitHubRepositoryOf(repository), label ? LABELED_ISSUES_QUERY : OPEN_ISSUES_QUERY, label ? { label } : {});
    const count = data.repository?.issues?.totalCount;
    if (typeof count !== 'number') throw new RemoteWorkError('FAILED', 'GitHub did not say how many issues are open.');
    return count;
  }

  async preflight(
    task: Task,
    worktree: WorktreeRecord,
    pushRemote?: DeliveryRemote
  ): Promise<Omit<GitHubRepositoryRecord, 'id' | 'checkedAt'>> {
    const owner = { taskId: task.id, iterationId: worktree.iterationId, worktreeId: worktree.id };
    const remote = pushRemote ?? await detectGitHubRemote(worktree.worktreePath);
    if (!remote) return { ...owner, status: 'MISSING_REMOTE', error: 'No GitHub remote was found.' };
    const refusal = deliveryLoanRefusal(remote, this.provider);
    return refusal ? { ...owner, ...remote, ...refusal } : { ...owner, ...remote, status: 'READY' };
  }

  async createOrFindDraftPullRequest(input: {
    worktree: WorktreeRecord;
    baseRef?: string;
    body: string;
    title: string;
    target?: DeliveryTarget;
  }): Promise<PullRequestSync> {
    const existing = await this.findOpenPullRequest(input.worktree, input.target);
    if (existing) {
      return existing;
    }

    const remote = !input.target && input.worktree.ownership === 'EXTERNAL' ? await detectGitHubRemote(input.worktree.worktreePath) : undefined;
    if (!input.target && input.worktree.ownership === 'EXTERNAL' && !remote) throw new UserFacingError('No GitHub remote was found.');
    const baseRef = input.baseRef ?? await this.pullRequestBase(input.worktree);
    const repository = await this.apiRepository(input.worktree, input.target, remote);
    const created = await this.api.rest<{ number?: unknown }>(repository, 'POST', 'pulls', { title: input.title, body: input.body, base: baseRef, head: input.worktree.branchName, draft: true });
    if (typeof created.number !== 'number') throw new UserFacingError('GitHub did not say which pull request it opened.');
    return this.viewPullRequest(input.worktree, created.number, input.target);
  }

  async findOpenPullRequest(worktree: WorktreeRecord, target?: DeliveryTarget): Promise<PullRequestSync | undefined> {
    if (target) {
      // An open pull request of the task branch in the target repository itself, never from a fork.
      const owner = headOwner(target.repository).toLowerCase();
      return this.findListedPullRequest(worktree, gitHubRepositoryOf(target.repository), (row) => {
        const item = row as { headRefName?: unknown; isCrossRepository?: unknown; headRepositoryOwner?: { login?: unknown } };
        return item.headRefName === worktree.branchName &&
          item.isCrossRepository === false &&
          typeof item.headRepositoryOwner?.login === 'string' && item.headRepositoryOwner.login.toLowerCase() === owner;
      }, target);
    }
    if (worktree.ownership === 'EXTERNAL') {
      const remote = await detectGitHubRemote(worktree.worktreePath);
      return remote
        ? this.findListedPullRequest(worktree, { host: remote.host, owner: remote.owner, name: remote.repo },
          (row) => matchesExternalPullRequest(row, worktree, remote))
        : undefined;
    }
    const rows = await this.openPullRequestRows(worktree, undefined);
    const match = rows.map((row) => parsePrView(row, worktree)).find((row) => row.pullRequest.number);
    return match?.pullRequest.number
      ? this.viewPullRequest(worktree, match.pullRequest.number)
      : match;
  }

  /** The one open pull request of the task branch that `matches` accepts; ten rows or more are too many to judge. */
  private async findListedPullRequest(
    worktree: WorktreeRecord,
    repository: GitHubRepositoryRef,
    matches: (row: unknown) => boolean,
    target?: DeliveryTarget
  ): Promise<PullRequestSync | undefined> {
    const rows = await this.openPullRequestRows(worktree, repository);
    if (rows.length >= 10) throw new UserFacingError('The pull request lookup is incomplete. Inspect the branch on GitHub.');
    const found = rows.filter(matches) as Array<{ number: number }>;
    if (found.length > 1) throw new UserFacingError('Multiple pull requests match this branch. Inspect the branch on GitHub.');
    return found[0] ? this.viewPullRequest(worktree, found[0].number, target) : undefined;
  }

  /** The open pull requests of the task branch in `repository` (the checkout's own without it), at most ten. */
  private async openPullRequestRows(worktree: WorktreeRecord, repository: GitHubRepositoryRef | undefined): Promise<unknown[]> {
    const data = await this.api.graphql<{ repository?: { pullRequests?: { nodes?: Array<Parameters<typeof ghPullRequestView>[0]> } } | null }>(
      await this.apiRepository(worktree, repository), OPEN_PULL_REQUESTS_QUERY, { head: worktree.branchName });
    return (data.repository?.pullRequests?.nodes ?? []).map((node) => ghPullRequestView(node).view);
  }

  /**
   * The repository a call through GitHub's API reaches: the one named, or the checkout's GitHub
   * remote, on github.com only.
   */
  private async apiRepository(worktree: WorktreeRecord, named?: GitHubRepositoryRef | DeliveryTarget, remote?: DeliveryRemote): Promise<GitHubApiRepository> {
    const repository = named && 'repository' in named ? gitHubRepositoryOf(named.repository)
      : named ?? (remote ? { host: remote.host, owner: remote.owner, name: remote.repo } : undefined)
        ?? await detectGitHubRemote(worktree.worktreePath).then((found) => found && { host: found.host, owner: found.owner, name: found.repo });
    if (!repository) throw new UserFacingError('No GitHub remote was found.');
    if (repository.host.toLowerCase() !== 'github.com') throw new RemoteWorkError('OTHER_REPOSITORY', `Task Monki reaches only github.com, not ${repository.host}.`);
    return { owner: repository.owner, name: repository.name };
  }

  /** The number of the pull request `selector` names in `repository`: a number, its link, or its open branch. */
  private async apiPullRequestNumber(worktree: WorktreeRecord, repository: GitHubApiRepository, selector: string | number): Promise<number> {
    if (typeof selector === 'number') return selector;
    if (/^\d+$/u.test(selector)) return Number(selector);
    const location = gitHubLocation(selector);
    if (location) {
      if (`${location.owner}/${location.name}`.toLowerCase() !== `${repository.owner}/${repository.name}`.toLowerCase()) {
        throw new UserFacingError('The pull request is not in the task\'s repository.');
      }
      return location.number;
    }
    const data = await this.api.graphql<{ repository?: { pullRequests?: { nodes?: Array<{ number?: unknown }> } } | null }>(
      repository, OPEN_PULL_REQUESTS_QUERY, { head: selector });
    const found = data.repository?.pullRequests?.nodes?.[0]?.number;
    if (typeof found !== 'number') throw new Error('no pull requests found');
    return found;
  }

  async pullRequestBase(worktree: WorktreeRecord, requestedBranch?: string): Promise<string> {
    if (worktree.ownership !== 'EXTERNAL') return requestedBranch ?? worktree.baseRef ?? 'main';
    const remote = await detectGitHubRemote(worktree.worktreePath);
    if (!remote) throw new UserFacingError('No GitHub remote was found.');
    const baseRef = await externalTargetBranch(worktree, requestedBranch, remote.remoteName, 'pull request');
    const branch = await this.api.rest<{ name?: unknown }>(await this.apiRepository(worktree, undefined, remote), 'GET', `branches/${encodeURIComponent(baseRef)}`);
    if (branch.name !== baseRef) throw new UserFacingError('GitHub did not confirm the selected target branch.');
    return baseRef;
  }

  async viewPullRequest(worktree: WorktreeRecord, selector: string | number, target?: DeliveryTarget, options: { feedback?: boolean } = {}): Promise<PullRequestSync> {
    const remote = !target && worktree.ownership === 'EXTERNAL' ? await detectGitHubRemote(worktree.worktreePath) : undefined;
    if (!target && worktree.ownership === 'EXTERNAL' && !remote) throw new UserFacingError('No GitHub remote was found.');
    // One GraphQL read of the pull request and its checks.
    const repository = await this.apiRepository(worktree, target, remote);
    const number = await this.apiPullRequestNumber(worktree, repository, selector);
    const data = await this.api.graphql<{ repository?: { pullRequest?: Parameters<typeof ghPullRequestView>[0] | null } | null }>(
      repository, PULL_REQUEST_STATUS_QUERY, { number });
    const node = data.repository?.pullRequest;
    if (!node) throw new Error('no pull requests found');
    const { view: raw, checks } = ghPullRequestView(node);
    if (remote && !matchesExternalPullRequest(raw, worktree, remote)) {
      throw new UserFacingError('The pull request does not match this external checkout.');
    }
    const sync = parsePrView(raw, worktree, checks);
    if (options.feedback === false) return sync;
    // Feedback is read from the pull request GitHub reported; without it, the status still stands.
    const feedback = await this.readPullRequestFeedback(sync.pullRequest.url).catch(() => undefined);
    return feedback ? { ...sync, feedback } : sync;
  }

  /**
   * What people said on the pull request: review threads, a page at a time up
   * to a bound, review summaries and the conversation.
   */
  async readPullRequestFeedback(url: string | undefined): Promise<PullRequestFeedback | undefined> {
    const location = gitHubLocation(url);
    if (!location) return undefined;
    const data = await this.pullRequestQuery<GitHubFeedbackData>(location, GITHUB_FEEDBACK_QUERY);
    const threads = data.repository?.pullRequest?.reviewThreads;
    if (threads) {
      let page: GitHubThreadConnection = threads;
      for (let pages = 1; page.pageInfo?.hasNextPage && page.pageInfo.endCursor && pages < GITHUB_THREAD_PAGES; pages += 1) {
        const next = (await this.pullRequestQuery<GitHubFeedbackData>(location, GITHUB_THREADS_PAGE_QUERY, { after: page.pageInfo.endCursor }))
          .repository?.pullRequest?.reviewThreads;
        if (!next) break;
        threads.nodes = [...(threads.nodes ?? []), ...(next.nodes ?? [])];
        page = next;
      }
    }
    return parseGitHubPullRequestFeedback(data, location.number, new Date().toISOString());
  }

  /** A GraphQL read of one pull request, which the query names by `owner`, `name` and `number`. */
  private async pullRequestQuery<T>(location: GitHubLocation, query: string, strings: Record<string, string> = {}): Promise<T> {
    return this.api.graphql<T>(apiRepositoryOf(location), query, { ...strings, number: location.number });
  }

  async markReadyForReview(_worktree: WorktreeRecord, address: PullRequestAddress): Promise<void> {
    const repository = apiRepositoryOf(requireGitHubLocation(address));
    const found = await this.api.graphql<{ repository?: { pullRequest?: { id?: unknown } | null } | null }>(
      repository, GITHUB_PULL_REQUEST_ID_QUERY, { number: address.number });
    const id = found.repository?.pullRequest?.id;
    if (typeof id !== 'string') throw new Error('no pull requests found');
    await this.api.mutation(repository, GITHUB_READY_FOR_REVIEW_MUTATION, { pullRequestId: id });
  }

  /**
   * With `gate`, the person's role on the repository too, read by their GitHub login with the loan
   * this read holds.
   */
  async readMergeOptions(_worktree: WorktreeRecord, address: PullRequestAddress, gate?: { login: string | undefined }): Promise<PullRequestMergeOptions> {
    const location = requireGitHubLocation(address);
    const repository = apiRepositoryOf(location);
    if (gate && !gate.login) throw new RemoteWorkError('SIGNED_OUT', 'Connect GitHub to merge.');
    const [data, role] = await Promise.all([
      this.pullRequestQuery<NonNullable<Parameters<typeof parseGitHubMergeOptions>[0]>>(location, GITHUB_MERGE_OPTIONS_QUERY),
      gate?.login ? this.api.rest<unknown>(repository, 'GET', `collaborators/${encodeURIComponent(gate.login)}/permission`).then(parseGitHubRepositoryRole) : undefined
    ]);
    return parseGitHubMergeOptions(data, role ? { repository: { owner: repository.owner, name: repository.name }, role } : undefined);
  }

  /**
   * Through the REST API, as the person whose own access on GitHub decides; only the head they saw
   * merges. The task's worktree is Task Monki's to manage, so no local branch moves.
   */
  async mergePullRequest(_worktree: WorktreeRecord, address: PullRequestAddress, input: {
    method: 'SQUASH' | 'MERGE' | 'REBASE';
    expectedHeadSha: string;
    base?: string;
    deleteBranch?: string;
  }): Promise<void> {
    const location = requireGitHubLocation(address);
    const repository = apiRepositoryOf(location);
    try {
      await this.api.rest(repository, 'PUT', `pulls/${location.number}/merge`, {
        merge_method: input.method.toLowerCase(), sha: input.expectedHeadSha
      });
    } catch (error) {
      // A loan that does not reach the repository, or a sign-in to renew, says so; GitHub's own
      // refusal reads in fixed words by its status.
      const refused = gitHostRefusalOf(error);
      if (error instanceof RemoteWorkError && ((error.code !== 'FAILED' && error.code !== 'NOT_FOUND') || refused?.condition === 'SSO_REQUIRED')) throw error;
      const status = refused?.status ?? Number(/^GitHub answered (\d{3})\b/u.exec(error instanceof Error ? error.message : '')?.[1]);
      throw new UserFacingError(gitHubMergeFailure(status, {
        repository: { owner: repository.owner, name: repository.name }, ...(input.base ? { base: input.base } : {})
      }));
    }
    if (input.deleteBranch) {
      // The repository may delete it itself; a branch already gone is the outcome asked for.
      await this.api.rest(repository, 'DELETE', `git/refs/heads/${input.deleteBranch.split('/').map(encodeURIComponent).join('/')}`)
        .catch(() => undefined);
    }
  }

  async replyToDiscussion(_worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, body: string): Promise<void> {
    await this.api.mutation(apiRepositoryOf(requireGitHubLocation(address)), GITHUB_THREAD_REPLY_MUTATION, { threadId: discussionId, body });
  }

  async resolveDiscussion(_worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, resolved = true): Promise<void> {
    await this.api.mutation(apiRepositoryOf(requireGitHubLocation(address)),
      resolved ? GITHUB_RESOLVE_THREAD_MUTATION : GITHUB_UNRESOLVE_THREAD_MUTATION, { threadId: discussionId });
  }

  async commentOnPullRequest(_worktree: WorktreeRecord, address: PullRequestAddress, body: string): Promise<void> {
    await this.api.rest(apiRepositoryOf(requireGitHubLocation(address)), 'POST', `issues/${address.number}/comments`, { body });
  }

  async requestReviewers(_worktree: WorktreeRecord, address: PullRequestAddress, names: string[]): Promise<void> {
    await this.api.rest(apiRepositoryOf(requireGitHubLocation(address)), 'POST', `pulls/${address.number}/requested_reviewers`, { reviewers: names });
  }

  /**
   * The GitHub Actions jobs of the head Task Monki read, by the address each check run names
   * (`parseGitHubActionsJobs`): the job a check is, never one an address names, which a commit
   * status's poster chooses. Refused once the pull request has another head: its checks are others.
   */
  private async actionsJobs(location: GitHubLocation, head: string | undefined): Promise<Map<string, { run: number; job: number }>> {
    const read = parseGitHubActionsJobs(await this.pullRequestQuery(location, GITHUB_ACTIONS_JOBS_QUERY));
    if (head && read.head && read.head !== head) {
      throw new RemoteWorkError('FAILED', 'The pull request has new commits since Task Monki read its checks. Refresh, then try again.');
    }
    return read.jobs;
  }

  async checkLogReader(_worktree: WorktreeRecord, address: PullRequestAddress, head: string | undefined): Promise<(check: GitHubCheckDetailRecord) => Promise<CheckLogRead | undefined>> {
    const location = requireGitHubLocation(address);
    const jobs = await this.actionsJobs(location, head);
    return async (check) => {
      const job = check.link ? jobs.get(check.link) : undefined;
      // Only the end of a log is read: a job's whole log can run to megabytes.
      return job ? this.api.downloadTail(apiRepositoryOf(location), `actions/jobs/${job.job}/logs`, RAW_TAIL_CHARS) : undefined;
    };
  }

  async rerunFailedChecks(_worktree: WorktreeRecord, address: PullRequestAddress, checks: readonly GitHubCheckDetailRecord[], head: string | undefined): Promise<number> {
    const location = requireGitHubLocation(address);
    // One request per run re-runs every failed job in it: the runs of the head's own failed jobs.
    const jobs = await this.actionsJobs(location, head);
    const runs = new Set(checks.flatMap((check) => (check.link ? jobs.get(check.link)?.run : undefined) ?? []));
    const repository = apiRepositoryOf(location);
    return startEach(runs, (run) => this.api.rest(repository, 'POST', `actions/runs/${run}/rerun-failed-jobs`));
  }
}

interface GitHubLocation {
  host: string;
  owner: string;
  name: string;
  number: number;
}

/** The repository and number a github.com pull request link names. */
function gitHubLocation(url: string | undefined): GitHubLocation | undefined {
  const reference = url ? parseRemoteWorkReference(url) : undefined;
  if (reference?.repository?.provider !== 'GITHUB' || reference.kind !== 'PULL_REQUEST') return undefined;
  const [owner, name] = reference.repository.path.split('/') as [string, string];
  return { host: reference.repository.host, owner, name, number: reference.number };
}

/** The repository a step on a github.com pull request reaches through GitHub's API. */
function apiRepositoryOf(location: GitHubLocation): GitHubApiRepository {
  if (location.host.toLowerCase() !== 'github.com') throw new RemoteWorkError('OTHER_REPOSITORY', `Task Monki reaches only github.com, not ${location.host}.`);
  return { owner: location.owner, name: location.name };
}

function requireGitHubLocation(address: PullRequestAddress): GitHubLocation {
  const location = gitHubLocation(address.url);
  if (!location || location.number !== address.number) throw new UserFacingError('The pull request is not recorded.');
  return location;
}

/** A repository on a host, by owner and name. */
interface GitHubRepositoryRef {
  host: string;
  owner: string;
  name: string;
}

function gitHubRepositoryOf(repository: { host: string; path: string }): GitHubRepositoryRef {
  const split = repository.path.lastIndexOf('/');
  return { host: repository.host, owner: repository.path.slice(0, split), name: repository.path.slice(split + 1) };
}

function headOwner(repository: { path: string }): string {
  return repository.path.split('/')[0]!;
}

function matchesExternalPullRequest(raw: unknown, worktree: WorktreeRecord, remote: DeliveryRemote): boolean {
  if (!raw || typeof raw !== 'object') throw new Error('GitHub returned an invalid pull request.');
  const row = raw as Record<string, unknown>;
  const owner = row.headRepositoryOwner as { login?: string } | undefined;
  const repository = row.headRepository as { name?: string } | undefined;
  if (typeof row.number !== 'number' || typeof row.url !== 'string' || typeof row.headRefName !== 'string' ||
      typeof row.isCrossRepository !== 'boolean' || !owner?.login || !repository?.name) {
    throw new Error('GitHub did not return complete pull request identity.');
  }
  return row.isCrossRepository === false && row.headRefName === worktree.branchName &&
    owner.login.toLowerCase() === remote.owner.toLowerCase() && repository.name.toLowerCase() === remote.repo.toLowerCase() &&
    row.url.toLowerCase() === `https://${remote.host}/${remote.owner}/${remote.repo}/pull/${row.number}`.toLowerCase();
}

/**
 * The checkout's GitHub remote a task pushes to and opens its pull request
 * from: `origin` when it is on GitHub (a contributor's fork or the repository
 * itself), otherwise the first GitHub remote, as on GitLab. It names the
 * canonical host and a URL without credentials, which preflight records.
 */
export async function detectGitHubRemote(worktreePath: string): Promise<DeliveryRemote | undefined> {
  const remotes = (await listCheckoutRemoteRepositories(worktreePath)).filter((candidate) => candidate.provider === 'GITHUB');
  const remote = remotes.find((candidate) => candidate.remoteName === 'origin') ?? remotes[0];
  return remote ? deliveryRemote(remote) : undefined;
}

export function parsePrView(
  raw: unknown,
  worktree: WorktreeRecord,
  rawCheckDetails?: unknown
): PullRequestSync {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const number = numberField(data, 'number');
  const headSha = stringField(data, 'headRefOid');
  const state = stringField(data, 'state');
  const isDraft = booleanField(data, 'isDraft');
  const reportedMergedAt = stringOrNullField(data, 'mergedAt');
  const status = derivePullRequestStatus({ state, isDraft, mergedAt: reportedMergedAt });
  const mergedAt = canonicalPlatformTime(reportedMergedAt);
  const mergedBy = (data.mergedBy as { login?: unknown } | null | undefined)?.login;

  return {
    pullRequest: {
      taskId: worktree.taskId,
      iterationId: worktree.iterationId,
      worktreeId: worktree.id,
      number,
      url: stringField(data, 'url'),
      status,
      state,
      isDraft,
      headRefName: stringField(data, 'headRefName'),
      headRefOid: headSha,
      baseRefName: stringField(data, 'baseRefName'),
      mergedAt,
      ...(typeof mergedBy === 'string' && mergedBy ? { mergedBy } : {}),
      title: stringField(data, 'title'),
      raw
    },
    ci: parseCiRollup(data.statusCheckRollup, worktree, number, headSha, rawCheckDetails),
    reviews: parseReviewRollup(data, worktree, number, headSha),
    merge: parseMergeSnapshot(data, worktree, number, headSha)
  };
}

export function parseCiRollup(
  rawRollup: unknown,
  worktree: WorktreeRecord,
  pullRequestNumber?: number,
  headSha?: string,
  rawCheckDetails?: unknown
): Omit<CiRollupRecord, 'id' | 'observedAt'> {
  // Each check's state comes from the listed checks, or else from GitHub's rollup, whose check
  // runs also carry a name and a status ("COMPLETED") that is not their outcome.
  return ciRollup({
    worktree, pullRequestNumber, headSha, raw: rawRollup,
    checks: (Array.isArray(rawCheckDetails) ? rawCheckDetails : []).map(checkRow),
    statuses: (Array.isArray(rawRollup) ? rawRollup : []).map(normalizeRollupCheckStatus)
  });
}

export function parseReviewRollup(
  raw: Record<string, unknown>,
  worktree: WorktreeRecord,
  pullRequestNumber?: number,
  headSha?: string
): Omit<ReviewRollupRecord, 'id' | 'observedAt'> {
  const decision = stringField(raw, 'reviewDecision');
  const status =
    decision === 'APPROVED'
      ? 'APPROVED'
      : decision === 'CHANGES_REQUESTED'
        ? 'CHANGES_REQUESTED'
        : decision === 'REVIEW_REQUIRED'
          ? 'REQUESTED'
          : 'NOT_REQUESTED';

  return {
    taskId: worktree.taskId,
    iterationId: worktree.iterationId,
    worktreeId: worktree.id,
    pullRequestNumber,
    headSha,
    status,
    ...(decision ? { reviewDecision: decision } : {}),
    raw
  };
}

export function parseMergeSnapshot(
  raw: Record<string, unknown>,
  worktree: WorktreeRecord,
  pullRequestNumber?: number,
  headSha?: string
): Omit<MergeSnapshotRecord, 'id' | 'observedAt'> {
  const state = stringField(raw, 'state');
  const reportedMergedAt = stringOrNullField(raw, 'mergedAt');
  const mergedAt = canonicalPlatformTime(reportedMergedAt);
  const status: MergeSnapshotRecord['status'] = reportedMergedAt
    ? 'MERGED'
    : state === 'CLOSED'
      ? 'CLOSED_UNMERGED'
      : state === 'MERGED'
        ? 'MERGED'
        : gitHubMergeStatus(stringField(raw, 'mergeStateStatus')?.toUpperCase(), stringField(raw, 'mergeable')?.toUpperCase());
  return {
    taskId: worktree.taskId,
    iterationId: worktree.iterationId,
    worktreeId: worktree.id,
    pullRequestNumber,
    headSha,
    status,
    mergedAt,
    raw
  };
}

/**
 * An open pull request's merge state. `mergeable` speaks only of Git
 * conflicts, so GitHub's merge state decides: a draft, or one held by branch
 * protection (required reviews, checks or resolved conversations), is not
 * mergeable yet, for reasons its own evidence states, and only conflicts or a
 * branch that must be updated block it outright.
 */
function gitHubMergeStatus(mergeStateStatus: string | undefined, mergeable: string | undefined): MergeSnapshotRecord['status'] {
  switch (mergeStateStatus) {
    case 'CLEAN':
    case 'HAS_HOOKS':
    // Mergeable while checks that are not required fail; the checks say so.
    case 'UNSTABLE':
      return 'MERGEABLE';
    case 'DIRTY':
    case 'BEHIND':
      return 'BLOCKED';
    case 'DRAFT':
    case 'BLOCKED':
      return mergeable === 'CONFLICTING' ? 'BLOCKED' : 'NOT_MERGED';
    case 'UNKNOWN':
      return 'UNKNOWN';
    default:
      return mergeable === 'MERGEABLE' ? 'MERGEABLE'
        : mergeable === 'CONFLICTING' ? 'BLOCKED'
          : mergeable === 'UNKNOWN' ? 'UNKNOWN'
            : 'NOT_MERGED';
  }
}

/** One of GitHub's listed checks, in the shape every host's checks take. */
function checkRow(row: unknown): CheckRow {
  const item = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
  const text = (key: string) => stringField(item, key);
  return {
    name: text('name'),
    status: normalizeCheckStatus(text('bucket'), text('state')),
    state: text('state'),
    workflow: text('workflow'),
    link: text('link'),
    description: text('description'),
    event: text('event'),
    startedAt: text('startedAt'),
    completedAt: text('completedAt')
  };
}

function normalizeRollupCheckStatus(row: unknown): GitHubCheckStatus {
  const item = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
  const value =
    stringField(item, 'conclusion') ??
    stringField(item, 'state') ??
    stringField(item, 'status');
  return normalizeCheckStatus(undefined, value);
}

function normalizeCheckStatus(bucket?: string, state?: string): GitHubCheckStatus {
  const normalizedBucket = bucket?.toLowerCase();
  if (normalizedBucket === 'pass') {
    return 'passed';
  }
  if (normalizedBucket === 'fail') {
    return 'failed';
  }
  if (normalizedBucket === 'skipping') {
    return 'skipped';
  }
  if (normalizedBucket === 'cancel') {
    return 'canceled';
  }
  if (normalizedBucket === 'pending') {
    return 'pending';
  }

  const normalizedState = state?.toUpperCase();
  if (!normalizedState || ['PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'].includes(normalizedState)) {
    return 'pending';
  }
  if (['SUCCESS', 'PASSING', 'PASSED'].includes(normalizedState)) {
    return 'passed';
  }
  if (['SKIPPED', 'NEUTRAL'].includes(normalizedState)) {
    return 'skipped';
  }
  if (['CANCELLED', 'CANCELED', 'CANCEL'].includes(normalizedState)) {
    return 'canceled';
  }
  if (['FAILURE', 'FAILED', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(normalizedState)) {
    return 'failed';
  }
  return 'pending';
}

function derivePullRequestStatus(input: {
  state?: string;
  isDraft?: boolean;
  mergedAt?: string | null;
}): PullRequestSnapshotRecord['status'] {
  if (input.mergedAt || input.state === 'MERGED') {
    return 'MERGED';
  }
  if (input.state === 'CLOSED') {
    return 'CLOSED_UNMERGED';
  }
  if (input.state === 'OPEN') {
    return input.isDraft ? 'OPEN_DRAFT' : 'OPEN_READY';
  }
  return 'UNKNOWN';
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

function stringOrNullField(payload: Record<string, unknown>, key: string): string | null | undefined {
  const value = payload[key];
  return typeof value === 'string' || value === null ? value : undefined;
}

function numberField(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === 'number' ? value : undefined;
}

function booleanField(payload: Record<string, unknown>, key: string): boolean | undefined {
  const value = payload[key];
  return typeof value === 'boolean' ? value : undefined;
}
