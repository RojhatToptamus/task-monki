import { INVISIBLE_CHARACTERS } from './remoteWork';
import { UserFacingError } from './userFacingError';

/**
 * What a person can do to a pull or merge request from Task Monki beyond
 * creating it and pushing to it: mark it ready, merge it, answer its reviewers,
 * and read why its checks failed. Every write is the person's explicit step;
 * nothing here runs on its own or on an agent's behalf.
 */

/** How a pull or merge request lands on its base. */
export const PULL_REQUEST_MERGE_METHODS = ['SQUASH', 'MERGE', 'REBASE'] as const;
export type PullRequestMergeMethod = (typeof PULL_REQUEST_MERGE_METHODS)[number];

/** What the platform lets this pull request do when it merges. */
export interface PullRequestMergeOptions {
  /** The methods the repository allows, in the platform's order; never empty. */
  methods: PullRequestMergeMethod[];
  /** The method the platform offers first. */
  defaultMethod: PullRequestMergeMethod;
  /** The method that the person chose last in this project, where the repository still allows it. */
  chosen?: PullRequestMergeMethod;
  /** The platform deletes the branch itself after a merge. */
  deletesBranchOnMerge: boolean;
  /** The branch lives in the same repository and is not its default, so it can be deleted with the merge. */
  canDeleteBranch: boolean;
  /** The branch that merges, and the base it merges into. */
  head?: string;
  base?: string;
  /** GitHub's word on whether the person may merge it now; GitLab gives none. */
  gate?: PullRequestMergeGate;
}

/** The options with the person's last choice in this project first. `chosen`: their methods there, the newest last. */
export function withLastChoice(options: PullRequestMergeOptions, chosen: readonly unknown[]): PullRequestMergeOptions {
  const last = options.methods.find((method) => method === chosen.at(-1));
  return last ? { ...options, defaultMethod: last, chosen: last } : options;
}

/** A person's role on a GitHub repository, as GitHub names its base roles. */
export const GITHUB_REPOSITORY_ROLES = ['admin', 'maintain', 'write', 'triage', 'read', 'none'] as const;
export type GitHubRepositoryRole = (typeof GITHUB_REPOSITORY_ROLES)[number];

/**
 * What GitHub says of a merge at the moment the dialog reads it: the person's role on the
 * repository, read by their GitHub login, and the pull request's merge state at the head GitHub
 * holds then. GitHub has no field for whether a person may merge: the role says who, the merge
 * state says whether its rules let it now.
 */
export interface PullRequestMergeGate {
  repository: { owner: string; name: string };
  role: GitHubRepositoryRole;
  /** GitHub's `mergeStateStatus` and `mergeable`, as it names them. */
  mergeStateStatus: string;
  mergeable: string;
  /** GitHub's `reviewDecision`; none where the repository requires no review. */
  reviewDecision?: string;
  isDraft: boolean;
  headSha: string;
}

/** The words for a merge GitHub holds, before it is asked or after it refused; never GitHub's own text. */
export function mergeRoleLine(repository: { owner: string; name: string }): string {
  return `Your GitHub account cannot merge into ${repository.owner}/${repository.name}. It needs write access.`;
}

export function mergeRulesLine(base: string | undefined): string {
  return base ? `GitHub's rules for ${base} hold this merge.` : 'GitHub\'s rules hold this merge.';
}

export const MERGE_HEAD_MOVED_LINE = 'The pull request changed since Task Monki read it. Refresh, then merge.';

export interface ReadPullRequestMergeOptionsRequest {
  taskId: string;
}

export interface MergePullRequestRequest {
  taskId: string;
  method: PullRequestMergeMethod;
  /** The head the person saw; the platform refuses the merge when the pull request moved since. */
  expectedHeadSha: string;
  /** Delete the branch after the merge, when it can be deleted. */
  deleteBranch: boolean;
}

export interface MarkPullRequestReadyRequest {
  taskId: string;
}

export const PULL_REQUEST_REPLY_BODY_LIMIT = 4_000;
export const PULL_REQUEST_REPLIES_LIMIT = 50;

/** One answer to a discussion, posted as the signed-in person. */
export interface PullRequestReply {
  discussionId: string;
  body: string;
  /** Resolve the thread after the reply lands; only a resolvable, open thread can be resolved. */
  resolve: boolean;
}

export interface ReplyToPullRequestRequest {
  taskId: string;
  replies: PullRequestReply[];
  /** Reviewers to ask for another review, by the names the feedback reading gave. */
  requestReviewFrom: string[];
}

export interface ReplyToPullRequestResult {
  posted: number;
  resolved: number;
  /** Reviewers the platform was asked to review again. */
  requested: string[];
  /** What the platform refused, by discussion or reviewer, with its reason. */
  failed: Array<{
    discussionId?: string;
    reviewer?: string;
    error: string;
    /** The reply itself landed; only resolving its thread failed. */
    replied?: boolean;
  }>;
}

/**
 * Commits the worktree lacks, merged into its branch by Task Monki: the pull
 * request's own newer commits, or its base that moved ahead. The agent runs
 * without network and writes no Git history, so Task Monki fetches and merges
 * them; the agent only resolves the files a merge stops on.
 */
export interface MergePullRequestUpdateRequest {
  taskId: string;
  from: 'PULL_REQUEST' | 'BASE';
  /** As in `CreatePullRequestRequest`. */
  committed?: true;
}

export interface PullRequestUpdate {
  /** The commit merged, present in the checkout's objects. */
  sha: string;
  /** What it is, as the request names it: the base branch, or the pull request's branch. */
  ref: string;
  /** Commits the merge brought in; 0 when the branch already held them. */
  commits: number;
  /** Files Git stopped on. The merge stays in progress until Push update finishes it; empty when it merged. */
  conflicts: string[];
}

export interface ReadPullRequestCheckLogsRequest {
  taskId: string;
}

/** The end of a failing check's log, as plain text. */
export interface PullRequestCheckLog {
  name: string;
  link?: string;
  text: string;
  /** Earlier lines were left out. */
  truncated: boolean;
}

/**
 * Git states in which a worktree may hold work its pull request does not:
 * uncommitted, committed but not pushed, diverged, or mid-conflict.
 */
const UNSHIPPED_GIT_STATUSES: ReadonlySet<string> = new Set(['DIRTY', 'COMMITTED_UNPUSHED', 'DIVERGED', 'CONFLICTED']);

/**
 * The worktree holds work the pull request at `headSha` lacks, so a merge would
 * leave it behind: it neither merges nor completes a task. A push by URL, as
 * imported work is published, sets no upstream; a head that is the pull
 * request's own is shipped all the same.
 */
export function holdsUnshippedWork(git: { status: string; headSha?: string }, pullRequestHeadSha: string | undefined): boolean {
  return UNSHIPPED_GIT_STATUSES.has(git.status) &&
    !(git.status === 'COMMITTED_UNPUSHED' && Boolean(pullRequestHeadSha) && git.headSha === pullRequestHeadSha);
}

export const CHECK_LOG_LIMITS = {
  /** Failing checks read per request. */
  checks: 3,
  lines: 150,
  chars: 10_000
} as const;

/**
 * Why a platform holds a pull request back on its base, from the merge state
 * it reported: GitHub's `mergeStateStatus` and `mergeable`, or GitLab's
 * `detailed_merge_status`. Anything else is not a base that moved.
 */
export function baseMovedReason(raw: unknown): 'BEHIND' | 'CONFLICTS' | undefined {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const state = typeof record.mergeStateStatus === 'string' ? record.mergeStateStatus.toUpperCase() : '';
  const gitLab = typeof record.detailed_merge_status === 'string' ? record.detailed_merge_status : '';
  const conflicting = typeof record.mergeable === 'string' && record.mergeable.toUpperCase() === 'CONFLICTING';
  if (state === 'BEHIND' || gitLab === 'need_rebase') return 'BEHIND';
  if (state === 'DIRTY' || conflicting || gitLab === 'conflict') return 'CONFLICTS';
  return undefined;
}

/** How a GitLab merge request's merge reads from its `detailed_merge_status`. */
export interface GitLabMergeReason {
  merge: 'MERGEABLE' | 'COMPUTING' | 'NOT_MERGED' | 'BLOCKED';
  /** What the Merge gate says of a reason no other gate states. */
  gate?: string;
}

/**
 * GitLab reports the first reason a merge request cannot merge. A reason a
 * person settles on GitLab leaves it not mergeable yet, and the Merge gate names
 * it unless the draft, review, check or thread evidence already states it, or
 * GitLab is merging it (`not_open`). A conflict or a branch that must change
 * blocks it; a base that moved reads as `baseMovedReason` says. A reason GitLab
 * adds later is unknown, not a block.
 */
const GITLAB_MERGE_REASONS: ReadonlyMap<string, GitLabMergeReason> = new Map<string, GitLabMergeReason>([
  ['mergeable', { merge: 'MERGEABLE' }],
  ['checking', { merge: 'COMPUTING' }],
  ['unchecked', { merge: 'COMPUTING' }],
  ['preparing', { merge: 'COMPUTING' }],
  ['approvals_syncing', { merge: 'COMPUTING' }],
  ['draft_status', { merge: 'NOT_MERGED' }],
  ['requested_changes', { merge: 'NOT_MERGED' }],
  ['ci_must_pass', { merge: 'NOT_MERGED' }],
  ['ci_still_running', { merge: 'NOT_MERGED' }],
  ['discussions_not_resolved', { merge: 'NOT_MERGED' }],
  ['not_open', { merge: 'NOT_MERGED' }],
  ['not_approved', { merge: 'NOT_MERGED', gate: 'Needs approval' }],
  ['status_checks_must_pass', { merge: 'NOT_MERGED', gate: 'Waiting on status checks' }],
  ['security_policy_pipeline_check', { merge: 'NOT_MERGED', gate: 'Waiting on security policies' }],
  ['merge_time', { merge: 'NOT_MERGED', gate: 'Waiting on merge time' }],
  ['jira_association_missing', { merge: 'NOT_MERGED', gate: 'Needs an issue reference' }],
  ['title_regex', { merge: 'NOT_MERGED', gate: 'Needs a matching title' }],
  ['conflict', { merge: 'BLOCKED' }],
  ['need_rebase', { merge: 'BLOCKED' }],
  ['commits_status', { merge: 'BLOCKED' }],
  ['merge_request_blocked', { merge: 'BLOCKED' }],
  ['locked_paths', { merge: 'BLOCKED' }],
  ['locked_lfs_files', { merge: 'BLOCKED' }],
  ['security_policy_violations', { merge: 'BLOCKED' }],
  ['broken_status', { merge: 'BLOCKED' }],
  ['blocked_status', { merge: 'BLOCKED' }]
]);

/** GitLab's reason as Task Monki reads it; none for a reason it does not know. */
export function gitLabMergeReason(detailedMergeStatus: unknown): GitLabMergeReason | undefined {
  return typeof detailedMergeStatus === 'string' ? GITLAB_MERGE_REASONS.get(detailedMergeStatus) : undefined;
}

/**
 * Whether the platform's own rules hold the merge, from the merge state it reported. GitHub says `BLOCKED` also while
 * required checks run and while a thread is open. A base that moved is no rule (`baseMovedReason`).
 */
export function rulesHoldMerge(raw: unknown): boolean {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  if (baseMovedReason(record)) return false;
  const reason = gitLabMergeReason(record.detailed_merge_status);
  return reason ? reason.merge === 'BLOCKED' || reason.gate !== undefined : record.mergeStateStatus === 'BLOCKED';
}

// Terminal colour and cursor sequences, GitLab's collapsible section markers,
// and the timestamp GitHub Actions puts before every line. A marker's options are
// bounded, so a log of markers left open reads in linear time.
const ANSI_SEQUENCE = /\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/gu;
const GITLAB_SECTION = /section_(?:start|end):\d+:[A-Za-z0-9_.-]+(?:\[[^\]\r\n]{0,256}\])?\r?/gu;
const ACTIONS_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/u;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;

/**
 * Bounds a failing check's log to its end, as the text a terminal would show.
 * A log that marks its error (GitHub's `##[error]`) ends just after the last
 * one, so the cleanup steps that follow a failure do not crowd it out.
 * `redact` cleans the kept lines before the last cut, which can fall inside a
 * long line.
 */
export function boundCheckLog(raw: string, redact: (text: string) => string = (text) => text, cut = false): { text: string; truncated: boolean } {
  // Only the end is shown, so only the end is cleaned: a job's full log can run to megabytes. A log
  // cut to its end, here or as it was read (`cut`), begins inside a line, which goes.
  const start = Math.max(0, raw.length - RAW_TAIL_CHARS);
  let truncated = cut || start > 0;
  const newline = raw.indexOf('\n', start);
  const tail = truncated ? raw.slice(newline >= 0 ? newline + 1 : start) : raw;
  const marked = tail
    .replace(ANSI_SEQUENCE, '')
    .replace(GITLAB_SECTION, '')
    .split('\n')
    // A carriage return redraws the line; what a terminal shows is the last draw.
    .map((line) => line.slice(line.lastIndexOf('\r', line.length - 2) + 1).replace(/\r$/u, ''))
    .map((line) => line.replace(ACTIONS_TIMESTAMP, '').replace(CONTROL_CHARACTERS, '').replace(INVISIBLE_CHARACTERS, '').trimEnd())
    .flatMap((line) => actionsLine(line));
  let lines = marked.map((line) => line.text);
  let lastError = -1;
  marked.forEach((line, index) => { if (line.error) lastError = index; });
  // What follows the last error is the job cleaning up; leaving it out drops no earlier line.
  if (lastError >= 0) lines = lines.slice(0, lastError + 1);
  while (lines.length > 0 && !lines.at(-1)) lines.pop();
  truncated = truncated || lines.length > CHECK_LOG_LIMITS.lines;
  // Credentials go before the last cut, which can fall inside a long line and split one beyond recognition.
  let text = redact(lines.slice(-CHECK_LOG_LIMITS.lines).join('\n'));
  if (text.length > CHECK_LOG_LIMITS.chars) {
    const cut = text.slice(-CHECK_LOG_LIMITS.chars);
    text = cut.slice(cut.indexOf('\n') + 1);
    truncated = true;
  }
  return { text, truncated };
}

// Far more than the lines kept, so a cut here never reaches what is shown.
export const RAW_TAIL_CHARS = 1_000_000;

/** GitHub Actions' workflow commands, in the words its log viewer shows; only its own error marks are errors. */
function actionsLine(line: string): Array<{ text: string; error?: boolean }> {
  const command = /^##\[(group|endgroup|error|warning|notice|debug|command)\](.*)$/u.exec(line);
  if (!command) return [{ text: line }];
  switch (command[1]) {
    case 'endgroup':
    case 'debug':
      return [];
    case 'error':
      return [{ text: `Error: ${command[2]}`, error: true }];
    case 'warning':
      return [{ text: `Warning: ${command[2]}` }];
    case 'notice':
      return [{ text: `Notice: ${command[2]}` }];
    default:
      return [{ text: command[2]! }];
  }
}

/** Checks a merge request as the renderer sends it; throws on anything else. */
export function assertMergePullRequestRequest(value: unknown): asserts value is MergePullRequestRequest {
  const record = isRecord(value) ? value : fail('The merge request is not valid.');
  if (!(PULL_REQUEST_MERGE_METHODS as readonly unknown[]).includes(record.method)) fail('Choose how to merge.');
  if (typeof record.expectedHeadSha !== 'string' || !/^[0-9a-f]{7,64}$/u.test(record.expectedHeadSha)) {
    fail('The merge request is not valid.');
  }
  if (typeof record.deleteBranch !== 'boolean' || typeof record.taskId !== 'string') fail('The merge request is not valid.');
}

/** Runs the current head's failed checks again where the platform ran them. */
export interface RerunPullRequestChecksRequest {
  taskId: string;
}

/** How many runs (GitHub Actions) or jobs (GitLab) started again. */
export interface RerunPullRequestChecksResult {
  started: number;
}

/** Resolves one thread Task Monki read on the task's pull request, or reopens it. */
export interface ResolvePullRequestDiscussionRequest {
  taskId: string;
  discussionId: string;
  resolved: boolean;
}

export function assertResolvePullRequestDiscussionRequest(value: unknown): asserts value is ResolvePullRequestDiscussionRequest {
  const record = isRecord(value) ? value : fail('The thread is not valid.');
  if (typeof record.taskId !== 'string' || typeof record.discussionId !== 'string' || !record.discussionId || record.discussionId.length > 200 ||
    typeof record.resolved !== 'boolean') {
    fail('The thread is not valid.');
  }
}

/** Checks replies as the renderer sends them; throws on anything else. */
export function assertReplyToPullRequestRequest(value: unknown): asserts value is ReplyToPullRequestRequest {
  const record = isRecord(value) ? value : fail('The replies are not valid.');
  if (typeof record.taskId !== 'string') fail('The replies are not valid.');
  if (!Array.isArray(record.replies) || record.replies.length > PULL_REQUEST_REPLIES_LIMIT) fail('The replies are not valid.');
  if (!Array.isArray(record.requestReviewFrom) || record.requestReviewFrom.some((name) => typeof name !== 'string' || !name.trim())) {
    fail('The reviewers are not valid.');
  }
  if (record.replies.length === 0 && record.requestReviewFrom.length === 0) fail('Nothing to post.');
  const seen = new Set<string>();
  for (const reply of record.replies as unknown[]) {
    if (!isRecord(reply) || typeof reply.discussionId !== 'string' || !reply.discussionId || seen.has(reply.discussionId)) {
      fail('The replies are not valid.');
    }
    seen.add(reply.discussionId as string);
    if (typeof reply.body !== 'string' || !reply.body.trim()) fail('Write each reply first.');
    if ((reply.body as string).length > PULL_REQUEST_REPLY_BODY_LIMIT) fail(`A reply is longer than ${PULL_REQUEST_REPLY_BODY_LIMIT} characters.`);
    if (typeof reply.resolve !== 'boolean') fail('The replies are not valid.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new UserFacingError(message);
}
