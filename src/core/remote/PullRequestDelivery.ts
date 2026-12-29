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
import type { PullRequestMergeMethod, PullRequestMergeOptions } from '../../shared/pullRequestActions';
import type { PullRequestFeedback } from '../../shared/pullRequestFeedback';
import { gitHostRefusalWords } from '../../shared/gitHost';
import { remoteProviderName, type RemoteProvider, type RemoteRepositoryOption, type RemoteRepositoryRef } from '../../shared/remoteWork';
import { currentGitHostCredential, lentFor } from '../githost/GitHostLender';

/**
 * Where a linked task's pull or merge request lives. Without a target, the
 * platform repository is found from the checkout. The branch is pushed to that
 * repository itself, never a fork.
 */
export interface DeliveryTarget {
  repository: RemoteRepositoryRef;
}

/** The state of the checks at one commit of a repository. */
export interface CommitChecks {
  commit: string;
  state: 'PASSED' | 'FAILED' | 'RUNNING';
  /** The names of those that failed. */
  failed: string[];
}

/** The checks of a commit together; nothing where it has none that count. */
export function commitChecks(commit: string, checks: ReadonlyArray<{ name?: string | null; status: GitHubCheckStatus }>): CommitChecks | undefined {
  const failed = checks.filter(({ status }) => status === 'failed').flatMap(({ name }) => name?.trim() || []);
  if (checks.every(({ status }) => status === 'skipped')) return undefined;
  const state = checks.some(({ status }) => status === 'failed') ? 'FAILED' : checks.some(({ status }) => status === 'pending') ? 'RUNNING' : 'PASSED';
  return { commit, state, failed: [...new Set(failed)] };
}

/** The remote a delivery pushes through. */
export interface DeliveryRemote {
  remoteName: string;
  remoteUrl: string;
  host: string;
  owner: string;
  repo: string;
}

/** A remote as a delivery reports it: the namespace, the project, and a URL without credentials. */
export function deliveryRemote(remote: RemoteRepositoryOption): DeliveryRemote {
  const split = remote.path.lastIndexOf('/');
  return {
    remoteName: remote.remoteName,
    remoteUrl: `https://${remote.host}/${remote.path}.git`,
    host: remote.host,
    owner: remote.path.slice(0, split),
    repo: remote.path.slice(split + 1)
  };
}

/**
 * Why delivering to `remote` on `provider`'s host cannot go ahead now, or nothing: the operation
 * under way must hold a loan for that very repository. With none, the host is not connected in
 * this place.
 */
export function deliveryLoanRefusal(remote: DeliveryRemote, provider: RemoteProvider): Pick<GitHubRepositoryRecord, 'status' | 'error'> | undefined {
  const credential = currentGitHostCredential();
  if (!credential) return { status: 'NOT_CONNECTED', error: gitHostRefusalWords({ condition: 'NOT_CONNECTED' }, { provider }) };
  const host = remoteProviderName(provider);
  const asked = `${remote.owner}/${remote.repo}`;
  return lentFor(remote.host, asked)
    ? undefined
    : { status: 'ERROR', error: `The ${host} access lent is for ${credential.repository.owner}/${credential.repository.name}, not ${asked}.` };
}

/** One observation of a pull or merge request, split into Task Monki's evidence records. */
export interface PullRequestSync {
  pullRequest: Omit<PullRequestSnapshotRecord, 'id' | 'observedAt'>;
  ci: Omit<CiRollupRecord, 'id' | 'observedAt'>;
  reviews: Omit<ReviewRollupRecord, 'id' | 'observedAt'>;
  merge: Omit<MergeSnapshotRecord, 'id' | 'observedAt'>;
  /** What people said on it; absent when it could not be read, so the last reading stands. */
  feedback?: PullRequestFeedback;
}

/** The pull or merge request an action addresses, as Task Monki last recorded it. */
export interface PullRequestAddress {
  number: number;
  url: string;
}

/** A check's log as read: `cut` when only its end was, so it begins inside a line. */
export interface CheckLogRead {
  text: string;
  cut: boolean;
}

/**
 * A platform's pull or merge request delivery. Git pushes stay with Git; this is
 * what the platform's API does: readiness, creation, lookup and status, and the
 * person's own steps on it: ready, merge, replies and resolving, review requests.
 */
export interface PullRequestDelivery {
  readonly provider: RemoteProvider;
  /** Why the platform refused a push the person can make themselves, read from what the push printed; undefined for any other failure. */
  pushRefusal?(pushOutput: string): string | undefined;
  /** Whether the platform calls the repository a fork of another, where a pull request opened in it reaches no one. */
  isFork(repository: RemoteRepositoryRef): Promise<boolean>;
  /** The checks of a commit itself, beside any pull request. Nothing where it has none. */
  commitChecks(repository: RemoteRepositoryRef, commit: string): Promise<CommitChecks | undefined>;
  /** How many issues are open, with this label or in all. */
  countIssues(repository: RemoteRepositoryRef, label?: string): Promise<number>;
  preflight(task: Task, worktree: WorktreeRecord, pushRemote?: DeliveryRemote): Promise<Omit<GitHubRepositoryRecord, 'id' | 'checkedAt'>>;
  createOrFindDraftPullRequest(input: {
    worktree: WorktreeRecord;
    baseRef?: string;
    body: string;
    title: string;
    target?: DeliveryTarget;
  }): Promise<PullRequestSync>;
  findOpenPullRequest(worktree: WorktreeRecord, target?: DeliveryTarget): Promise<PullRequestSync | undefined>;
  /** Reads the status and what people said; with `feedback: false`, the status alone, as a wait for a step to show needs. */
  viewPullRequest(worktree: WorktreeRecord, selector: string | number, target?: DeliveryTarget, options?: { feedback?: boolean }): Promise<PullRequestSync>;
  pullRequestBase(worktree: WorktreeRecord, requestedBranch?: string): Promise<string>;
  markReadyForReview(worktree: WorktreeRecord, address: PullRequestAddress): Promise<void>;
  /**
   * What the repository allows when the pull request merges. With `gate`, the merge dialog's read:
   * on GitHub also the role of the GitHub account `gate.login` names, and the merge state
   * GitHub holds now; a GitHub read without a login is refused. GitLab has no gate.
   */
  readMergeOptions(worktree: WorktreeRecord, address: PullRequestAddress, gate?: { login: string | undefined }): Promise<PullRequestMergeOptions>;
  /** Merges exactly `expectedHeadSha`; the platform refuses when the head moved. */
  mergePullRequest(worktree: WorktreeRecord, address: PullRequestAddress, input: {
    method: PullRequestMergeMethod;
    expectedHeadSha: string;
    /** The branch it merges into, which a refusal names. */
    base?: string;
    /** The branch to delete after the merge, when the person asked and it can be deleted. */
    deleteBranch?: string;
  }): Promise<void>;
  /** Replies on a thread; a review or a comment has none, so its answer is a comment on the pull request. */
  replyToDiscussion(worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, body: string): Promise<void>;
  /** Resolves a thread, or reopens it when `resolved` is false. */
  resolveDiscussion(worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, resolved?: boolean): Promise<void>;
  commentOnPullRequest(worktree: WorktreeRecord, address: PullRequestAddress, body: string): Promise<void>;
  /** Asks people for another review; absent where the platform cannot be asked from here. */
  requestReviewers?(worktree: WorktreeRecord, address: PullRequestAddress, names: string[]): Promise<void>;
  /**
   * What reads the raw logs of failing checks of `head`, the head Task Monki read, from one reading
   * of the platform's own jobs: a check that is a job it serves reads whole, or `cut` to its end
   * where only that was read; any other answers undefined at once. A pull request whose head moved
   * since is refused.
   */
  checkLogReader(worktree: WorktreeRecord, address: PullRequestAddress, head: string | undefined): Promise<(check: GitHubCheckDetailRecord) => Promise<CheckLogRead | undefined>>;
  /**
   * Runs the failed checks of `head` again where the platform ran them: GitHub Actions
   * re-runs each run's failed jobs, GitLab retries each failed job. Only checks
   * of the pull request's own repository; returns how many runs or jobs started.
   * A pull request whose head moved since Task Monki read it is refused.
   */
  rerunFailedChecks(worktree: WorktreeRecord, address: PullRequestAddress, checks: readonly GitHubCheckDetailRecord[], head: string | undefined): Promise<number>;
}

/**
 * Starts each item on its own, for a re-run of failed checks: one the platform
 * refuses does not stop the rest, and only when none started is the refusal the answer.
 */
export async function startEach<T>(items: Iterable<T>, start: (item: T) => Promise<unknown>): Promise<number> {
  let started = 0;
  let refused: unknown;
  for (const item of items) {
    try {
      await start(item);
      started += 1;
    } catch (error) {
      refused ??= error;
    }
  }
  if (started === 0 && refused !== undefined) throw refused;
  return started;
}
