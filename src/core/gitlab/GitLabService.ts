import type {
  GitHubCheckDetailRecord,
  GitHubCheckStatus,
  GitHubRepositoryRecord,
  MergeStatus,
  PullRequestSnapshotRecord,
  ReviewStatus,
  Task,
  WorktreeRecord
} from '../../shared/contracts';
import { gitLabMergeReason, type PullRequestMergeMethod, type PullRequestMergeOptions } from '../../shared/pullRequestActions';
import type { PullRequestReviewer } from '../../shared/pullRequestFeedback';
import { parseRemoteWorkReference, type RemoteRepositoryOption, type RemoteRepositoryRef } from '../../shared/remoteWork';
import { ciRollup, type CheckRow } from '../remote/ciRollup';
import { externalTargetBranch, listCheckoutRemoteRepositories } from '../remote/RemoteCheckout';
import { RemoteWorkError } from '../remote/RemoteWorkError';
import { canonicalPlatformTime } from '../remote/platformTime';
import { commitChecks, deliveryLoanRefusal, deliveryRemote, startEach, type CheckLogRead, type CommitChecks, type DeliveryRemote, type DeliveryTarget, type PullRequestAddress, type PullRequestDelivery, type PullRequestSync } from '../remote/PullRequestDelivery';
import { GitLabApi, gitLabProject, gitLabState } from './GitLabApi';
import {
  GITLAB_DISCUSSION_PAGE,
  GITLAB_DISCUSSION_PAGES,
  gitLabReviewers,
  parseGitLabMergeRequestFeedback,
  type GitLabDiscussion,
  type GitLabReviewer
} from './GitLabPullRequestFeedback';
import { UserFacingError } from '../../shared/userFacingError';

interface GitLabMergeRequest {
  iid?: number;
  web_url?: string;
  title?: string;
  state?: string;
  draft?: boolean;
  source_branch?: string;
  target_branch?: string;
  source_project_id?: number;
  target_project_id?: number;
  /** The merge request's own choice, which a merge follows unless it says otherwise. */
  force_remove_source_branch?: boolean | null;
  sha?: string;
  merged_at?: string | null;
  merge_user?: { username?: string } | null;
  detailed_merge_status?: string;
  head_pipeline?: GitLabPipeline | null;
}

interface GitLabPipeline {
  id?: number;
  project_id?: number;
  sha?: string;
  ref?: string;
  status?: string;
  web_url?: string;
}

interface GitLabApprovals {
  approved?: boolean;
  approvals_left?: number;
  approved_by?: Array<{ user?: { username?: string } | null }>;
}

interface GitLabJob {
  name?: string;
  stage?: string;
  status?: string;
  allow_failure?: boolean;
  web_url?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

/**
 * Merge request delivery on GitLab through its REST API, with the token This computer's GitLab
 * link lends each operation (`GitLabApi`).
 */
export class GitLabService implements PullRequestDelivery {
  readonly provider = 'GITLAB' as const;

  constructor(private readonly api = new GitLabApi()) {}

  async isFork(repository: RemoteRepositoryRef): Promise<boolean> {
    const project = await this.api.request<{ forked_from_project?: unknown }>({
      repository, endpoint: `projects/${gitLabProject(repository.path)}`, subject: repository.path
    });
    return Boolean(project.forked_from_project);
  }

  async commitChecks(repository: RemoteRepositoryRef, commit: string): Promise<CommitChecks | undefined> {
    const project = `projects/${gitLabProject(repository.path)}`;
    const pipelines = await this.api.request<GitLabPipeline[]>({ repository, endpoint: `${project}/pipelines?${new URLSearchParams({ sha: commit, per_page: '1' })}`, subject: repository.path });
    const pipeline = Array.isArray(pipelines) ? pipelines[0] : undefined;
    if (!pipeline?.id) return undefined;
    const jobs = await this.api.request<unknown>({ repository, endpoint: `${project}/pipelines/${pipeline.id}/jobs?per_page=100` }).catch(() => undefined);
    return commitChecks(commit, pipelineChecks(pipeline, Array.isArray(jobs) ? jobs as GitLabJob[] : []));
  }

  async countIssues(repository: RemoteRepositoryRef, label?: string): Promise<number> {
    const { statistics } = await this.api.request<{ statistics?: { counts?: { opened?: unknown } } }>({
      repository, endpoint: `projects/${gitLabProject(repository.path)}/issues_statistics${label ? `?${new URLSearchParams({ labels: label })}` : ''}`, subject: repository.path
    });
    const count = statistics?.counts?.opened;
    if (typeof count !== 'number') throw new RemoteWorkError('FAILED', 'GitLab did not say how many issues are open.');
    return count;
  }

  async preflight(task: Task, worktree: WorktreeRecord, pushRemote?: DeliveryRemote): Promise<Omit<GitHubRepositoryRecord, 'id' | 'checkedAt'>> {
    const owner = { taskId: task.id, iterationId: worktree.iterationId, worktreeId: worktree.id };
    const remote = pushRemote ?? await detectGitLabRemote(worktree.worktreePath);
    if (!remote) return { ...owner, status: 'MISSING_REMOTE', error: 'No GitLab remote was found.' };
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
    if (existing) return existing;
    const project = input.target?.repository ?? await this.requireProject(input.worktree);
    const body = {
      source_branch: input.worktree.branchName,
      target_branch: input.baseRef ?? await this.pullRequestBase(input.worktree),
      title: draftTitle(input.title),
      description: input.body
    };
    const created = await this.api.request<GitLabMergeRequest>({
      repository: project, endpoint: `projects/${gitLabProject(project.path)}/merge_requests`, method: 'POST', body, subject: project.path, timeout: 120_000
    });
    if (typeof created.iid !== 'number') throw new RemoteWorkError('FAILED', 'GitLab did not report the new merge request.');
    return this.viewPullRequest(input.worktree, created.iid, { ...input.target, repository: project });
  }

  async findOpenPullRequest(worktree: WorktreeRecord, target?: DeliveryTarget): Promise<PullRequestSync | undefined> {
    const project = target?.repository ?? await detectGitLabProject(worktree.worktreePath);
    if (!project) return undefined;
    const query = new URLSearchParams({ state: 'opened', source_branch: worktree.branchName, per_page: '10' });
    const rows = await this.api.request<unknown>({
      repository: project, endpoint: `projects/${gitLabProject(project.path)}/merge_requests?${query}`, subject: project.path
    });
    if (!Array.isArray(rows)) throw new RemoteWorkError('FAILED', 'GitLab returned an invalid merge request list.');
    if (rows.length >= 10) throw new UserFacingError('The merge request lookup is incomplete. Inspect the branch on GitLab.');
    // The task branch in the project itself, never from a fork.
    const matches = (rows as GitLabMergeRequest[]).filter((row) =>
      row.source_branch === worktree.branchName && row.source_project_id === row.target_project_id);
    if (matches.length > 1) throw new UserFacingError('Multiple merge requests match this branch. Inspect the branch on GitLab.');
    return matches[0]?.iid ? this.viewPullRequest(worktree, matches[0].iid, { ...target, repository: project }) : undefined;
  }

  async viewPullRequest(worktree: WorktreeRecord, selector: string | number, target?: DeliveryTarget, options: { feedback?: boolean } = {}): Promise<PullRequestSync> {
    const project = target?.repository ?? await this.requireProject(worktree);
    const iid = typeof selector === 'number' ? selector : Number(/\/-\/merge_requests\/(\d+)/u.exec(selector)?.[1]);
    if (!Number.isSafeInteger(iid) || iid < 1) throw new UserFacingError('The merge request is not recorded.');
    const base = `projects/${gitLabProject(project.path)}/merge_requests/${iid}`;
    // Each read but the pipeline's jobs runs beside the merge request's; one that fails leaves its part unread.
    const approvalsRead = this.api.request<GitLabApprovals>({ repository: project, endpoint: `${base}/approvals` }).catch(() => undefined);
    const reviewersRead = this.api.request<unknown>({ repository: project, endpoint: `${base}/reviewers` }).catch(() => undefined);
    // A status-only read leaves what people said, and who read it, unread.
    const feedback = options.feedback !== false;
    const discussionsRead = feedback ? this.readDiscussions(project, base).catch(() => undefined) : Promise.resolve(undefined);
    const viewerRead = feedback
      ? this.api.request<{ username?: string }>({ repository: project, endpoint: 'user' }).catch(() => undefined)
      : Promise.resolve(undefined);
    const mergeRequest = await this.api.request<GitLabMergeRequest>({ repository: project, endpoint: base, subject: project.path });
    const [approvals, jobs, reviewers, discussions, viewer] = await Promise.all([
      approvalsRead,
      mergeRequest.head_pipeline?.id
        ? this.api.request<unknown>({
          repository: project,
          endpoint: `projects/${mergeRequest.head_pipeline.project_id ?? gitLabProject(project.path)}/pipelines/${mergeRequest.head_pipeline.id}/jobs?per_page=100`
        }).catch(() => undefined)
        : Promise.resolve([]),
      reviewersRead,
      discussionsRead,
      viewerRead
    ]);
    const people = Array.isArray(reviewers) || approvals?.approved_by
      ? gitLabReviewers(Array.isArray(reviewers) ? reviewers as GitLabReviewer[] : undefined, approvals?.approved_by)
      : undefined;
    const sync = parseMergeRequest(mergeRequest, worktree, approvals, Array.isArray(jobs) ? jobs as GitLabJob[] : undefined, people);
    // Without the discussions, the status still stands and the last reading of them is kept.
    if (!discussions || typeof mergeRequest.iid !== 'number') return sync;
    return {
      ...sync,
      feedback: parseGitLabMergeRequestFeedback({
        number: mergeRequest.iid,
        webUrl: mergeRequest.web_url,
        headSha: mergeRequest.sha,
        discussions: discussions.rows,
        reviewers: people ?? [],
        capturedAt: new Date().toISOString(),
        ...(viewer?.username ? { viewer: viewer.username } : {}),
        more: discussions.more
      })
    };
  }

  /**
   * A merge request's discussions, oldest first, a page at a time up to a
   * bound; system notes fill pages too, so the newest are past the first page.
   */
  private async readDiscussions(project: RemoteRepositoryRef, base: string): Promise<{ rows: GitLabDiscussion[]; more: boolean } | undefined> {
    const rows: GitLabDiscussion[] = [];
    for (let page = 1; page <= GITLAB_DISCUSSION_PAGES; page += 1) {
      const batch = await this.api.request<unknown>({ repository: project, endpoint: `${base}/discussions?per_page=${GITLAB_DISCUSSION_PAGE}&page=${page}` });
      if (!Array.isArray(batch)) return undefined;
      rows.push(...(batch as GitLabDiscussion[]));
      if (batch.length < GITLAB_DISCUSSION_PAGE) return { rows, more: false };
    }
    return { rows, more: true };
  }

  async pullRequestBase(worktree: WorktreeRecord, requestedBranch?: string): Promise<string> {
    if (worktree.ownership !== 'EXTERNAL') return requestedBranch ?? worktree.baseRef ?? 'main';
    const project = await gitLabRemote(worktree.worktreePath);
    if (!project) throw new UserFacingError('No GitLab remote was found.');
    const branch = await externalTargetBranch(worktree, requestedBranch, project.remoteName, 'merge request');
    const found = await this.api.request<{ name?: string }>({
      repository: project, endpoint: `projects/${gitLabProject(project.path)}/repository/branches/${encodeURIComponent(branch)}`, subject: project.path
    });
    if (found.name !== branch) throw new UserFacingError('GitLab did not confirm the selected target branch.');
    return branch;
  }

  async markReadyForReview(worktree: WorktreeRecord, address: PullRequestAddress): Promise<void> {
    const { project, base } = recordedMergeRequest(address);
    const mergeRequest = await this.api.request<GitLabMergeRequest>({ repository: project, endpoint: base, subject: project.path });
    // GitLab marks a draft by its title, so ready is the title without the marker.
    const title = (mergeRequest.title ?? '').replace(DRAFT_PREFIX, '').trim();
    if (!title) throw new RemoteWorkError('FAILED', 'GitLab did not report the merge request title.');
    await this.api.request({ repository: project, endpoint: base, method: 'PUT', body: { title }, subject: project.path });
  }

  async readMergeOptions(worktree: WorktreeRecord, address: PullRequestAddress): Promise<PullRequestMergeOptions> {
    const { project, base } = recordedMergeRequest(address);
    const [settings, mergeRequest] = await Promise.all([
      this.api.request<GitLabProjectSettings>({ repository: project, endpoint: `projects/${gitLabProject(project.path)}`, subject: project.path }),
      this.api.request<GitLabMergeRequest>({ repository: project, endpoint: base, subject: project.path })
    ]);
    return gitLabMergeOptions(settings, mergeRequest);
  }

  async mergePullRequest(worktree: WorktreeRecord, address: PullRequestAddress, input: {
    method: PullRequestMergeMethod;
    expectedHeadSha: string;
    deleteBranch?: string;
  }): Promise<void> {
    const { project, base } = recordedMergeRequest(address);
    try {
      await this.api.request({
        repository: project, endpoint: `${base}/merge`, method: 'PUT', timeout: 120_000,
        body: {
          sha: input.expectedHeadSha,
          squash: input.method === 'SQUASH',
          // Sent only to delete: an explicit false would override the merge request's own choice to delete.
          ...(input.deleteBranch ? { should_remove_source_branch: true } : {})
        }
      });
    } catch (error) {
      throw await this.mergeRefusal(error, project);
    }
  }

  /**
   * Why GitLab did not merge, in words that say what to do about it. What the API
   * told apart, such as a token it refused, stands as it said it; but GitLab also
   * answers 401 to an account that may not merge, and one it still answers is signed in.
   */
  private async mergeRefusal(error: unknown, project: RemoteRepositoryRef): Promise<Error> {
    if (error instanceof RemoteWorkError && error.code === 'SIGNED_OUT') {
      const signedIn = await this.api.request({ repository: project, endpoint: 'user' }).then(() => true, () => false);
      return signedIn ? new UserFacingError(GITLAB_MERGE_NOT_ALLOWED) : error;
    }
    if (error instanceof RemoteWorkError && error.code !== 'FAILED') return error;
    return new UserFacingError(gitLabMergeFailure(error instanceof Error ? error.message : String(error)));
  }

  async replyToDiscussion(worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, body: string): Promise<void> {
    const { project, base } = recordedMergeRequest(address);
    await this.api.request({
      repository: project, endpoint: `${base}/discussions/${encodeURIComponent(discussionId)}/notes`, method: 'POST', body: { body }, timeout: 60_000
    });
  }

  async resolveDiscussion(worktree: WorktreeRecord, address: PullRequestAddress, discussionId: string, resolved = true): Promise<void> {
    const { project, base } = recordedMergeRequest(address);
    await this.api.request({
      repository: project, endpoint: `${base}/discussions/${encodeURIComponent(discussionId)}`, method: 'PUT', body: { resolved }, timeout: 60_000
    });
  }

  async commentOnPullRequest(worktree: WorktreeRecord, address: PullRequestAddress, body: string): Promise<void> {
    const { project, base } = recordedMergeRequest(address);
    await this.api.request({ repository: project, endpoint: `${base}/notes`, method: 'POST', body: { body }, timeout: 60_000 });
  }

  async checkLogReader(worktree: WorktreeRecord, address: PullRequestAddress): Promise<(check: GitHubCheckDetailRecord) => Promise<CheckLogRead | undefined>> {
    const { project } = recordedMergeRequest(address);
    return async (check) => {
      const job = ownJobId(check.link, project);
      if (!job) return undefined;
      const text = await this.api.requestText({ repository: project, endpoint: `projects/${gitLabProject(project.path)}/jobs/${job}/trace`, timeout: 60_000 });
      return { text, cut: false };
    };
  }

  async rerunFailedChecks(worktree: WorktreeRecord, address: PullRequestAddress, checks: readonly GitHubCheckDetailRecord[]): Promise<number> {
    const { project } = recordedMergeRequest(address);
    const jobs = checks.flatMap((check) => ownJobId(check.link, project) ?? []);
    return startEach(jobs, (job) => this.api.request({
      repository: project, endpoint: `projects/${gitLabProject(project.path)}/jobs/${job}/retry`, method: 'POST', timeout: 60_000
    }));
  }

  private async requireProject(worktree: WorktreeRecord): Promise<RemoteRepositoryRef> {
    const project = await detectGitLabProject(worktree.worktreePath);
    if (!project) throw new UserFacingError('No GitLab remote was found.');
    return project;
  }
}

/** The project and API path of the merge request a task recorded. */
function recordedMergeRequest(address: PullRequestAddress): { project: RemoteRepositoryRef; base: string } {
  if (!Number.isSafeInteger(address.number) || address.number < 1) throw new UserFacingError('The merge request is not recorded.');
  // The recorded merge request names its project, as on GitHub: a remote added since does not move it.
  const recorded = parseRemoteWorkReference(address.url);
  if (!recorded?.repository || recorded.kind !== 'PULL_REQUEST' || recorded.number !== address.number) {
    throw new UserFacingError('The merge request is not recorded.');
  }
  const project = recorded.repository;
  return { project, base: `projects/${gitLabProject(project.path)}/merge_requests/${address.number}` };
}

/** The id of a job of this merge request's own project; a link elsewhere is not its to read or retry. */
function ownJobId(link: string | undefined, project: RemoteRepositoryRef): string | undefined {
  const match = /^https:\/\/([^/]+)\/(.+)\/-\/jobs\/(\d+)(?:[/?#].*)?$/u.exec(link ?? '');
  return match && match[1]!.toLowerCase() === project.host.toLowerCase() && match[2]!.toLowerCase() === project.path.toLowerCase() ? match[3] : undefined;
}

/**
 * The checkout's GitLab remote a task pushes to and opens its merge request
 * from: `origin` when it is on GitLab, a contributor's fork or the project
 * itself, as on GitHub; otherwise the first GitLab remote.
 */
async function gitLabRemote(worktreePath: string): Promise<RemoteRepositoryOption | undefined> {
  const remotes = (await listCheckoutRemoteRepositories(worktreePath)).filter((candidate) => candidate.provider === 'GITLAB');
  return remotes.find((candidate) => candidate.remoteName === 'origin') ?? remotes[0];
}

async function detectGitLabProject(worktreePath: string): Promise<RemoteRepositoryRef | undefined> {
  const remote = await gitLabRemote(worktreePath);
  return remote ? { provider: remote.provider, host: remote.host, path: remote.path } : undefined;
}

async function detectGitLabRemote(worktreePath: string): Promise<DeliveryRemote | undefined> {
  const remote = await gitLabRemote(worktreePath);
  return remote ? deliveryRemote(remote) : undefined;
}

const DRAFT_PREFIX = /^\s*(?:draft:|\[draft\]|\(draft\))\s*/iu;
const MERGE_REF_PIPELINE = /^refs\/merge-requests\/\d+\/(?:merge|train)$/u;

/** GitLab marks a draft by its title. */
function draftTitle(title: string): string {
  return DRAFT_PREFIX.test(title) ? title : `Draft: ${title}`;
}

interface GitLabProjectSettings {
  default_branch?: string;
  squash_option?: string;
}

/**
 * GitLab merges the way the project is set up (a merge commit, semi-linear or
 * fast-forward); squashing is the choice a merge request makes, as the project allows.
 */
function gitLabMergeOptions(settings: GitLabProjectSettings, mergeRequest: GitLabMergeRequest): PullRequestMergeOptions {
  const squash = settings.squash_option ?? 'default_off';
  const methods: PullRequestMergeMethod[] = squash === 'never' ? ['MERGE']
    : squash === 'always' ? ['SQUASH']
      : squash === 'default_on' ? ['SQUASH', 'MERGE'] : ['MERGE', 'SQUASH'];
  const head = mergeRequest.source_branch || undefined;
  return {
    methods,
    defaultMethod: methods[0]!,
    // The project's default only sets the box when the merge request is created; its own setting is what a merge follows.
    deletesBranchOnMerge: mergeRequest.force_remove_source_branch === true,
    canDeleteBranch: mergeRequest.source_project_id === mergeRequest.target_project_id && Boolean(head) && head !== settings.default_branch,
    ...(head ? { head } : {}),
    ...(mergeRequest.target_branch ? { base: mergeRequest.target_branch } : {})
  };
}

const GITLAB_MERGE_NOT_ALLOWED = 'The signed-in GitLab account cannot merge this merge request.';

/** A merge GitLab refused, from its answer, in words that say what to do about it. */
function gitLabMergeFailure(text: string): string {
  if (/\b409\b|sha does not match/iu.test(text)) return 'The merge request changed since Task Monki read it. Refresh, then merge.';
  if (/\b405\b|method not allowed|not mergeable|cannot be merged/iu.test(text)) return 'GitLab refused the merge: the merge request cannot merge yet.';
  if (/\b403\b|forbidden/iu.test(text)) return GITLAB_MERGE_NOT_ALLOWED;
  return 'GitLab could not merge the merge request.';
}

/** One GitLab observation split into Task Monki's PR, check, review and merge evidence. */
export function parseMergeRequest(
  raw: GitLabMergeRequest,
  worktree: WorktreeRecord,
  approvals?: GitLabApprovals,
  jobs?: readonly GitLabJob[],
  /** Reviewers' own states: a request for changes holds even when GitLab reports another reason first, such as a draft. */
  reviewers?: readonly PullRequestReviewer[]
): PullRequestSync {
  const owner = { taskId: worktree.taskId, iterationId: worktree.iterationId, worktreeId: worktree.id };
  const number = raw.iid;
  const headSha = raw.sha;
  const state = gitLabState(raw.state);
  const status: PullRequestSnapshotRecord['status'] = state === 'MERGED' ? 'MERGED'
    : state === 'CLOSED' ? 'CLOSED_UNMERGED' : raw.draft ? 'OPEN_DRAFT' : 'OPEN_READY';
  const pipeline = raw.head_pipeline ?? undefined;
  const checks = pipelineChecks(pipeline, jobs ?? []);
  const changesRequested = raw.detailed_merge_status === 'requested_changes' ||
    Boolean(reviewers?.some((reviewer) => reviewer.state === 'CHANGES_REQUESTED'));
  // A project without approval rules reports itself approved before anyone approved: only an approver approves.
  const reviewStatus: ReviewStatus = changesRequested ? 'CHANGES_REQUESTED'
    : approvals?.approved && (approvals.approvals_left ?? 0) === 0 && (approvals.approved_by?.length ?? 0) > 0 ? 'APPROVED'
      : (approvals?.approvals_left ?? 0) > 0 || raw.detailed_merge_status === 'not_approved' ? 'REQUESTED'
        : 'NOT_REQUESTED';
  const mergeStatus: MergeStatus = state === 'MERGED' ? 'MERGED'
    : state === 'CLOSED' ? 'CLOSED_UNMERGED'
      : gitLabMergeReason(raw.detailed_merge_status)?.merge ?? 'UNKNOWN';
  return {
    pullRequest: {
      ...owner,
      number,
      url: raw.web_url,
      status,
      state,
      isDraft: Boolean(raw.draft),
      headRefName: raw.source_branch,
      headRefOid: headSha,
      baseRefName: raw.target_branch,
      mergedAt: canonicalPlatformTime(raw.merged_at) ?? null,
      ...(raw.merge_user?.username ? { mergedBy: raw.merge_user.username } : {}),
      title: raw.title,
      // What the reading turned on, not the whole response: a description can be a megabyte.
      raw: { state: raw.state, draft: raw.draft, sha: raw.sha, detailed_merge_status: raw.detailed_merge_status, head_pipeline: pipeline }
    },
    // A pipeline for an older commit is evidence for that commit, which PR Status marks stale. A
    // merged-results or merge-train pipeline runs on a merge commit GitLab makes for the current head.
    ci: ciRollup({ worktree, pullRequestNumber: number, headSha: pipeline?.sha && !MERGE_REF_PIPELINE.test(pipeline.ref ?? '') ? pipeline.sha : headSha, checks }),
    // GitLab's merge reason is merge evidence: it changes from one reading to the next while the review stands.
    reviews: { ...owner, pullRequestNumber: number, headSha, status: reviewStatus, raw: approvals },
    merge: { ...owner, pullRequestNumber: number, headSha, status: mergeStatus, mergedAt: canonicalPlatformTime(raw.merged_at) ?? null, raw: { detailed_merge_status: raw.detailed_merge_status } }
  };
}

/**
 * A pipeline's jobs in the shape every host's checks take. The jobs read leaves out trigger jobs, stops at its first
 * page and can fail, so the pipeline's own status is evidence too: unless a listed job reads the same, it stands as a
 * check of its own, and a pipeline that failed or still runs never reads as passing.
 */
function pipelineChecks(pipeline: GitLabPipeline | undefined, listed: readonly GitLabJob[]): CheckRow[] {
  const own: GitLabJob | undefined = pipeline?.status
    ? { name: 'Pipeline', status: pipeline.status, ...(pipeline.web_url ? { web_url: pipeline.web_url } : {}) }
    : undefined;
  const rows = own && !listed.some((job) => checkStatus(job) === checkStatus(own)) ? [own, ...listed] : listed;
  return rows.map((job) => ({
    name: [job.stage?.trim(), job.name?.trim()].filter(Boolean).join(': ') || 'Unnamed job',
    status: checkStatus(job),
    state: job.status,
    workflow: job.stage,
    link: job.web_url,
    startedAt: job.started_at ?? undefined,
    completedAt: job.finished_at ?? undefined
  }));
}

/** A job's or pipeline's outcome as a check; a job allowed to fail cannot block. */
function checkStatus(job: GitLabJob): GitHubCheckStatus {
  return job.status === 'success' ? 'passed'
    : job.status === 'failed' ? (job.allow_failure ? 'skipped' : 'failed')
      : job.status === 'canceled' ? 'canceled'
        : job.status === 'skipped' || job.status === 'manual' ? 'skipped'
          : 'pending';
}
