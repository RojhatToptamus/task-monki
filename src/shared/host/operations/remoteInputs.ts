import { type ReviewFindingDismissReason } from '../../agentReviewFindings';
import type { AgentInteractionDecision, AgentProtocolMessageReference } from '../../agent';
import {
  ATTACHMENT_MAX_COUNT,
  isAttachmentClientToken,
  type AttachmentDraftSnapshot,
  type AttachmentKind
} from '../../attachments';
import { type PointedElement } from '../../collab/previewMessages';
import {
  WORKFLOW_PHASES,
  type RequestMode,
  type RequestVerdict,
  type TaskModelChoice,
  type TaskTransitionPhase
} from '../../collab/domain';
import type { PreviewConfigurationFile } from '../../applicationPreview';
import { type AskSubject, type DesignDetailSnapshot, type RefinePromptResponse, type ReviewRequestRecord } from '../../contracts';
import { HostError } from '../errors';
import { type DesignDraftSaved } from '../../design';
import {
  PULL_REQUEST_REPLIES_LIMIT,
  type PullRequestMergeMethod,
  type PullRequestUpdate,
  type ReplyToPullRequestResult,
  type RerunPullRequestChecksResult
} from '../../pullRequestActions';
import { PULL_REQUEST_FEEDBACK_LIMITS } from '../../pullRequestFeedback';
import { type TaskReviewDraft } from '../../reviewDraft';
import {
  normalizeRepositoryPath,
  REMOTE_WORK_LIMITS,
  type RemoteRepositoryOption,
  type RemoteWorkKind,
  type RemoteWorkListing,
  type RemoteWorkSummary,
  type RemoteWorkUnavailableCode
} from '../../remoteWork';
import { counter, exactKeys, fail, LINK_LIMITS, oneOf, record, text, timestamp, uuid, wellFormed } from '../validation';

/**
 * What a client sends an operation through a hub, by type, and the checks of what comes back: an
 * answer is shown only in the shapes below.
 */

const instruction = (value: unknown, label = 'instruction') => text(value, label, LINK_LIMITS.instructionCharacters);

export interface TaskInput { taskId: string }
export interface TaskDetailInput { taskId: string; beforeRunId?: string }
/**
 * A new task under the id the hub reserved. `issue`: an issue of the repository's GitHub repository it
 * works on, whose text the runner captures, beside instructions that may then be empty. `choice`: New task's model, as `startRun`'s, which the runner resolves for its creator.
 * `repositoryName`: the repository's `owner/name` as the team's list shows it, which the hub checks
 * against that list: the label the runner's record of it takes until a fetch names it.
 */
export interface RemoteCreateTaskInput { taskId: string; title: string; prompt: string; repositoryId: string; repositoryName: string; issue?: number; choice?: TaskModelChoice }
/** A pull request of the repository's GitHub repository, opened as a task under the id the hub reserved. */
export interface RemoteOpenPullRequestInput { taskId: string; repositoryId: string; repositoryName: string; number: number; title?: string; choice?: TaskModelChoice }
/**
 * The task's turn on its prepared worktree: on `choice`, which the operator must allow, with the
 * words that start it, and the review request they answer, sent from Review before the first turn.
 */
export interface RemoteStartRunInput { taskId: string; instruction?: string; choice?: TaskModelChoice; reviewRequest?: ReviewRequestRecord }
/** Open issues or pull requests of the repository's GitHub repository, or the one a query names. */
export interface RemoteListWorkInput { repositoryId: string; repositoryName: string; kind: RemoteWorkKind; query?: string }
/** A description refined on the runner, for a task in one of its repositories; the operator chose the model. */
export interface RemoteRefinePromptInput { requestId: string; repositoryId: string; repositoryName: string; input: string; title?: string }
export interface RemoteRefinementInput { requestId: string }
export interface RemoteRunInput { taskId: string; runId: string }
export interface RemoteInstructionInput { taskId: string; runId: string; instruction: string }
/** A message that may carry the sender's own staged files (`attachmentDraftId`). */
export interface RemoteQueueInput extends RemoteInstructionInput { attachmentDraftId?: string }
export interface RemoteContinueInput { taskId: string; runId: string; instruction?: string; reviewRequest?: ReviewRequestRecord; attachmentDraftId?: string }
/** `FORK`: an alternative task on the same runner, which its sender drives. */
export interface RemoteRetryInput { taskId: string; runId: string; instruction?: string; strategy?: 'SAME_SESSION' | 'FORK'; attachmentDraftId?: string }
/**
 * `attachmentIds`: which of the message's own files stay with its new words. `expected`: its words
 * as the sender read them; absent only to withdraw another person's message, whose words the
 * sender does not read.
 */
export interface RemoteEditInstructionInput { taskId: string; id: string; expected?: string; instruction?: string; attachmentDraftId?: string; attachmentIds?: string[] }
export interface RemoteSendInstructionInput { taskId: string; id: string; runId: string }
export interface RemoteFindingInput {
  taskId: string; reviewRunId: string; findingId: string; kind: 'DISMISS' | 'RESTORE'; dismissReason?: ReviewFindingDismissReason; note?: string;
}
export interface RemoteTransitionInput { taskId: string; toPhase: TaskTransitionPhase }
export interface RemoteInteractionInput { taskId: string; runId: string; interactionRequestId: string; decision: AgentInteractionDecision }
export interface RemoteReviewReadInput { taskId: string; reviewRunId: string }
export interface RemoteArtifactInput { taskId: string; artifactId: string }
export interface RemotePreviewLogInput { taskId: string; attemptId: string }
export interface RemotePreviewFileInput { taskId: string; draftId?: string }
export interface RemotePreviewSaveInput { taskId: string; original?: PreviewConfigurationFile; text: string }
/** Which of the worktree's two preview files to keep, with both as the person read them. */
export interface RemotePreviewChoiceInput { taskId: string; keep: PreviewConfigurationFile['name']; files: PreviewConfigurationFile[] }
export interface RemotePreviewAttemptInput { taskId: string; attemptId: string }
export interface RemotePreviewStopInput { taskId: string; expected: { active: string | null; candidate: string | null; latest: string | null } }
/** A run's configuration as it started: through a hub, with no binding changed. */
export interface RemotePreviewConfigurationInput { taskId: string; attemptId: string; changes: [] }
export interface RemotePreviewJobInput { taskId: string; attemptId: string; job: string }
export interface RemotePreviewDataInput {
  taskId: string;
  expected: { attemptId: string | null; resources: Array<{ name: string; type: PreviewDataResourceType }> };
}
/** `id`: an earlier message of the conversation, sent again; a new message takes the command id. */
export interface RemotePreviewMessageInput { taskId: string; text: string; id?: string }
export interface RemotePreviewDraftInput { taskId: string; draftId: string; yaml: string }
/** A capture of the task, by its id, whose commits are read; and one of them. */
export interface RemoteCommitsInput { taskId: string; gitSnapshotId: string }
export interface RemoteCommitDiffInput { taskId: string; gitSnapshotId: string; sha: string }
/** A file of the task's worktree, by a path inside it. */
export interface RemoteWorktreeFileInput { taskId: string; worktreeId: string; relativePath: string }
export interface RemoteRequestItemInput { taskId: string; reviewRunId: string; instructionId: string; item: number; kind: 'ACCEPT' | 'REOPEN' }
/** Opens the draft pull request under `title`, or, without one, pushes the update to the open one. */
export interface RemoteCreatePullRequestInput { taskId: string; title?: string }
export interface RemoteMergeInput { taskId: string; method: PullRequestMergeMethod; expectedHeadSha: string; deleteBranch: boolean }
export interface RemoteReplyInput {
  taskId: string;
  replies: Array<{ discussionId: string; body: string; resolve: boolean }>;
  requestReviewFrom: string[];
}
export interface RemoteDiscussionInput { taskId: string; discussionId: string; resolved: boolean }
export interface RemoteBranchUpdateInput { taskId: string; from: 'PULL_REQUEST' | 'BASE' }
/** The hub writes it from the request it holds; the token names the requester. */
export interface AcceptRequestInput { taskId: string; requestId: string; mode: RequestMode; runId: string; text: string; context?: PointedElement }
export interface JudgeRequestInput { taskId: string; requestId: string; verdict: RequestVerdict }
/** Whether the sender shares their conversation on the task. */
export interface ConversationSharingInput { taskId: string; shared: boolean }

/** An issue or pull request as GitHub numbers it. */
function workNumber(input: Record<string, unknown>, key: string): void {
  const value = input[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 999_999_999) fail(`${key} must be an issue or pull request number`);
}


/**
 * Answers a driver may not give through a hub: they change the runner's own command or network
 * policy beyond the task, for every task its agent runs. Those are its operator's to accept.
 */
export const HUB_REFUSED_DECISIONS: ReadonlySet<string> = new Set(['ACCEPT_EXEC_POLICY_AMENDMENT', 'APPLY_NETWORK_POLICY_AMENDMENT']);
const PREVIEW_DATA_TYPES = ['postgres', 'redis', 'compose-volume'] as const;
export type PreviewDataResourceType = (typeof PREVIEW_DATA_TYPES)[number];

/** A commit Git names in full: SHA-1 or SHA-256. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
/**
 * A discussion as the platform names it (a review thread's, a review's or a comment's node id), or
 * a reviewer by their login: no space, no control character, no path.
 */
const DISCUSSION = /^[A-Za-z0-9_=+/:.-]{1,200}$/u;
const REVIEWER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
/** A worktree path a read names: at most this many characters, and this many folders deep. */
const WORKTREE_PATH_CHARACTERS = 1_024;
const WORKTREE_PATH_SEGMENTS = 64;

function commit(input: Record<string, unknown>, key: string): void {
  if (typeof input[key] !== 'string' || !COMMIT.test(input[key])) fail(`${key} must be a full commit id`);
}

/** A path inside a checkout, as `worktreeFileInput` takes one. */
function relativePath(value: unknown, label: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > WORKTREE_PATH_CHARACTERS) fail(`${label} must be a path within the worktree`);
  if (/[\u0000-\u001f\u007f\\]/u.test(value)) fail(`${label} must hold no control character or backslash`);
  // A lone surrogate (what `isWellFormed` refuses) names no file, and reaches Git as another character.
  if (/\p{Cs}/u.test(value)) fail(`${label} must be well-formed text`);
  const segments = value.split('/');
  if (segments.length > WORKTREE_PATH_SEGMENTS || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    fail(`${label} must name a file inside the worktree`);
  }
}

function discussionId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !DISCUSSION.test(value)) fail(`${label} must name a discussion`);
  return value;
}

/** A command's result as the hub keeps it with the outcome, in UTF-8 JSON. */
export const COMMAND_RESULT_MAX_BYTES = 64 * 1024;
/** The files a merge stopped on that cross the hub. */
export const UPDATE_CONFLICTS_LIMIT = 100;
/** A text a command's result names: a branch, a file, a failure's words. */
export const RESULT_TEXT_CHARACTERS = 1_024;

function count(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail(`${label} must be a count`);
  return value;
}

function boundedResult<T>(value: T): T {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > COMMAND_RESULT_MAX_BYTES) fail('the result is too large');
  return value;
}

/** What `mergePullRequestUpdate` answers through the hub: the commit merged, and the files Git stopped on. */
export function pullRequestUpdateResult(value: unknown): PullRequestUpdate {
  const update = record(value, 'the update');
  exactKeys(update, ['sha', 'ref', 'commits', 'conflicts'], [], 'the update');
  commit(update, 'sha');
  text(update.ref, 'ref', RESULT_TEXT_CHARACTERS);
  count(update.commits, 'commits');
  if (!Array.isArray(update.conflicts) || update.conflicts.length > UPDATE_CONFLICTS_LIMIT) fail('conflicts must be a bounded list');
  for (const file of update.conflicts) text(file, 'a conflict', RESULT_TEXT_CHARACTERS);
  return boundedResult(update as unknown as PullRequestUpdate);
}

/** What `replyToPullRequest` answers through the hub: counts, and what the platform refused, in the runner's fixed words. */
export function replyResult(value: unknown): ReplyToPullRequestResult {
  const result = record(value, 'the replies');
  exactKeys(result, ['posted', 'resolved', 'requested', 'failed'], [], 'the replies');
  count(result.posted, 'posted');
  count(result.resolved, 'resolved');
  if (!Array.isArray(result.requested) || result.requested.length > PULL_REQUEST_FEEDBACK_LIMITS.reviewers) fail('requested must be a bounded list');
  for (const name of result.requested) if (typeof name !== 'string' || !REVIEWER.test(name)) fail('requested must name reviewers');
  if (!Array.isArray(result.failed) || result.failed.length > PULL_REQUEST_REPLIES_LIMIT + 1) fail('failed must be a bounded list');
  for (const entry of result.failed) {
    const failure = record(entry, 'a failure');
    exactKeys(failure, ['error'], ['discussionId', 'reviewer', 'replied'], 'a failure');
    text(failure.error, 'error', RESULT_TEXT_CHARACTERS);
    if (failure.discussionId !== undefined) discussionId(failure.discussionId, 'a failure\'s discussionId');
    if (failure.reviewer !== undefined) text(failure.reviewer, 'a failure\'s reviewer', RESULT_TEXT_CHARACTERS);
    if (failure.replied !== undefined && failure.replied !== true) fail('replied is true when present');
  }
  return boundedResult(result as unknown as ReplyToPullRequestResult);
}

/** What `rerunPullRequestChecks` answers through the hub: how many runs started again. */
export function rerunResult(value: unknown): RerunPullRequestChecksResult {
  const result = record(value, 'the re-run');
  exactKeys(result, ['started'], [], 'the re-run');
  count(result.started, 'started');
  return result as unknown as RerunPullRequestChecksResult;
}

// The composer and its runs.

/** What a file a person attaches through a hub may be called: one name, no folder, no control character. */
const ATTACHMENT_NAME_CHARACTERS = 255;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;

/** One file of a batch, as its sender declares it: its bytes follow the call in parts. */
export interface RemoteAttachmentFile { clientToken: string; displayName: string; declaredMediaType?: string; byteCount: number; sha256: string }
export interface RemoteAttachmentBatchInput { taskId: string; attachments: RemoteAttachmentFile[] }
/** A draft the sender staged for the task. */
export interface RemoteAttachmentDraftInput { taskId: string; draftId: string }
/**
 * A page of one of the task's files, or of the sender's own staged draft, from `offset`: a file is
 * read through a hub a page at a time (`ATTACHMENT_READ_PAGE_BYTES`).
 */
export interface RemoteAttachmentReadInput { taskId: string; attachmentId: string; draftId?: string; offset: number }
/** A page of a file as it crosses the hub: its bytes from `offset`, in base64. */
export interface AttachmentPage {
  attachmentId: string;
  displayName: string;
  kind: AttachmentKind;
  mediaType: string;
  byteCount: number;
  /** The whole file's, which the client checks once it has every page. */
  sha256: string;
  offset: number;
  data: string;
}
/** The sender's own message draft on the task: its words, its staged files, or both. `null` lets the files go. */
export interface RemoteAgentDraftInput { taskId: string; text?: string; attachmentDraftId?: string | null }
export interface RemoteReviewDraftInput { taskId: string; draft: TaskReviewDraft }
/** A provider session's control as the driver sets it; the runner takes only the model, within its operator's policy. */
export interface RemoteNativeSessionInput { taskId: string; sessionId: string; controlId: string; value: string | boolean; revision: string }
/** The task's prompt before its first turn: its words, and the sender's own staged files. */
export interface RemotePromptInput { taskId: string; prompt: string; draftOnly?: boolean; attachmentDraftId?: string }
/** On a runner a worktree starts from a branch of the remote, by its name and the commit the driver read. */
export type RemotePrepareWorktreeInput =
  | { taskId: string; intent: 'CREATE'; baseRef: string; expectedBaseSha: string }
  | { taskId: string; intent: 'RECOVER' };
export interface RemoteComparisonInput { taskId: string; baseRef: string }
export interface RemoteWorktreeSetupInput { taskId: string; intent: 'RUN' | 'SKIP' }
/** Which journal message a record names, as a reader's view carries it: never where it lies or what it hashes to. */
export type ProtocolMessageLocator = Pick<AgentProtocolMessageReference, 'serverInstanceId' | 'segment' | 'sequence' | 'direction' | 'recordedAt'>;
export interface RemoteProtocolMessageInput { taskId: string; reference: ProtocolMessageLocator }
/** A question in the sender's own thread, on the task's runtime and the operator's default model. */
export interface RemoteAskInput { taskId: string; threadId: string; messageId: string; text: string; subject?: AskSubject }
export interface RemoteThreadInput { taskId: string; threadId: string }
/** What a retry answers through a hub: the task its turn runs in, the alternative's for a fork. */
export interface RetryResult { taskId: string }
/** What preparing a worktree answers through a hub: how it went; a client reads the bases again when they moved. */
export interface PrepareWorktreeOutcome { outcome: 'PREPARED' | 'BASE_CHANGED' | 'BASE_ALREADY_BOUND' }

/** A page of a file read through a hub: its base64 stays well inside a read's budget. */
export const ATTACHMENT_READ_PAGE_BYTES = 640 * 1024;

function attachmentName(value: unknown, label: string): void {
  text(value, label, ATTACHMENT_NAME_CHARACTERS);
  if (/[\u0000-\u001f\u007f/\\]/u.test(value as string) || value === '.' || value === '..') fail(`${label} must be a file's name`);
}

function digest(value: unknown, label: string): void {
  if (typeof value !== 'string' || !SHA256.test(value)) fail(`${label} must be a SHA-256 digest`);
}

/** A staged draft as it crosses the hub, rebuilt from the fields Task Monki knows. */
export function attachmentDraftResult(value: unknown): AttachmentDraftSnapshot {
  const draft = record(value, 'the draft');
  exactKeys(draft, ['id', 'attachments', 'createdAt', 'updatedAt'], [], 'the draft');
  uuid(draft, 'id');
  timestamp(draft, 'createdAt');
  timestamp(draft, 'updatedAt');
  if (!Array.isArray(draft.attachments) || draft.attachments.length > ATTACHMENT_MAX_COUNT) fail('attachments must be a bounded list');
  const attachments = draft.attachments.map((entry) => {
    const file = record(entry, 'a staged file');
    exactKeys(file, ['id', 'draftId', 'ordinal', 'displayName', 'kind', 'mediaType', 'byteCount', 'sha256', 'createdAt'], ['clientToken'], 'a staged file');
    uuid(file, 'id');
    if (file.draftId !== draft.id) fail('a staged file belongs to its draft');
    counter(file, 'ordinal', 0);
    attachmentName(file.displayName, 'displayName');
    oneOf(file.kind, ['image', 'text'] as const, 'kind');
    if (typeof file.mediaType !== 'string' || !MEDIA_TYPE.test(file.mediaType)) fail('mediaType must be a media type');
    counter(file, 'byteCount', 0);
    digest(file.sha256, 'sha256');
    timestamp(file, 'createdAt');
    if (file.clientToken !== undefined && !isAttachmentClientToken(file.clientToken)) fail('clientToken must be a client token');
    return {
      id: file.id, draftId: file.draftId, ordinal: file.ordinal, displayName: file.displayName, kind: file.kind, mediaType: file.mediaType,
      byteCount: file.byteCount, sha256: file.sha256, createdAt: file.createdAt, ...(file.clientToken !== undefined ? { clientToken: file.clientToken } : {})
    };
  });
  return { id: draft.id, attachments, createdAt: draft.createdAt, updatedAt: draft.updatedAt } as AttachmentDraftSnapshot;
}

/** A page of a file as a client takes it from a hub. */
export function attachmentPage(value: unknown): AttachmentPage {
  const page = record(value, 'the page');
  exactKeys(page, ['attachmentId', 'displayName', 'kind', 'mediaType', 'byteCount', 'sha256', 'offset', 'data'], [], 'the page');
  uuid(page, 'attachmentId');
  digest(page.sha256, 'sha256');
  attachmentName(page.displayName, 'displayName');
  oneOf(page.kind, ['image', 'text'] as const, 'kind');
  if (typeof page.mediaType !== 'string' || !MEDIA_TYPE.test(page.mediaType)) fail('mediaType must be a media type');
  counter(page, 'byteCount', 0);
  counter(page, 'offset', 0);
  if (typeof page.data !== 'string' || page.data.length > Math.ceil(ATTACHMENT_READ_PAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(page.data)) {
    fail('data must be a page in base64');
  }
  return page as unknown as AttachmentPage;
}

/** What `retryRun` answers through the hub: the task its turn runs in. */
export function retryResult(value: unknown): RetryResult {
  const result = record(value, 'the retry');
  exactKeys(result, ['taskId'], [], 'the retry');
  uuid(result, 'taskId');
  return { taskId: result.taskId as string };
}

/** What `prepareWorktree` answers through the hub: its outcome alone. */
export function prepareWorktreeResult(value: unknown): PrepareWorktreeOutcome {
  const result = record(value, 'the preparation');
  exactKeys(result, ['outcome'], [], 'the preparation');
  return { outcome: oneOf(result.outcome, ['PREPARED', 'BASE_CHANGED', 'BASE_ALREADY_BOUND'] as const, 'outcome') };
}

// Import and creation.

/**
 * What a runner says of a listing it could not read, by its cause: fixed words, never GitHub's, Git's
 * or the runner's own.
 */
export const REMOTE_WORK_UNAVAILABLE_WORDS: Readonly<Record<RemoteWorkUnavailableCode, string>> = {
  NO_REMOTE: 'This repository has no GitHub repository on the runner.',
  SIGNED_OUT: 'The runner has no GitHub access to this repository now.',
  NOT_FOUND: 'GitHub has no open item by that number here.',
  WRONG_KIND: 'That number is the other kind of item.',
  OTHER_REPOSITORY: 'That is another repository than this one.',
  BUSY: 'Too many listings on this runner just now. Try again in a minute.',
  FAILED: 'The runner could not read GitHub. Try again shortly.'
};

/** What a refinement through a hub says when it kept the description as it was. */
export const REFINEMENT_KEPT = 'The runner could not refine the description, so it is unchanged.';

const GITHUB_HOST = 'github.com';
const REMOTE_NAME = /^[A-Za-z0-9._-]{1,100}$/u;
/** A login or a branch as a listing shows it: one line, no control character. */
const LISTED_TEXT = /^[^\u0000-\u001f\u007f]*$/u;

function githubPath(value: unknown, label: string): string {
  if (typeof value !== 'string' || normalizeRepositoryPath('GITHUB', value) !== value) fail(`${label} must be a GitHub repository`);
  return value;
}

function listedText(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || !LISTED_TEXT.test(value)) fail(`${label} must be one line of text`);
  wellFormed(value, label);
  return value;
}

function remoteRepository(value: unknown, label: string): RemoteRepositoryOption {
  const repository = record(value, label);
  exactKeys(repository, ['provider', 'host', 'path', 'remoteName'], [], label);
  if (repository.provider !== 'GITHUB' || repository.host !== GITHUB_HOST) fail(`${label} must be on GitHub`);
  const path = githubPath(repository.path, `${label}.path`);
  if (typeof repository.remoteName !== 'string' || !REMOTE_NAME.test(repository.remoteName)) fail(`${label}.remoteName must name a remote`);
  return { provider: 'GITHUB', host: GITHUB_HOST, path, remoteName: repository.remoteName };
}

function workSummary(value: unknown): RemoteWorkSummary {
  const item = record(value, 'an item');
  exactKeys(item, ['ref', 'url', 'title', 'state'], [
    'author', 'updatedAt', 'draft', 'headRefName', 'crossRepository', 'headRepositoryPath', 'review', 'checks',
    'existingTaskId', 'existingTaskTitle', 'existingTaskPhase'
  ], 'an item');
  const ref = record(item.ref, 'ref');
  exactKeys(ref, ['repository', 'kind', 'number'], [], 'ref');
  const repository = record(ref.repository, 'ref.repository');
  exactKeys(repository, ['provider', 'host', 'path'], [], 'ref.repository');
  if (repository.provider !== 'GITHUB' || repository.host !== GITHUB_HOST) fail('ref.repository must be on GitHub');
  const path = githubPath(repository.path, 'ref.repository.path');
  const kind = oneOf(ref.kind, ['ISSUE', 'PULL_REQUEST'] as const, 'ref.kind');
  workNumber(ref, 'number');
  const number = ref.number as number;
  // Its address is the item's own on GitHub, so a link never leads elsewhere.
  const url = `https://${GITHUB_HOST}/${path}/${kind === 'ISSUE' ? 'issues' : 'pull'}/${number}`;
  if (typeof item.url !== 'string' || item.url.toLowerCase() !== url.toLowerCase()) fail('url must be the item\'s own address');
  const title = listedText(item.title, 'title', REMOTE_WORK_LIMITS.title);
  const state = oneOf(item.state, ['OPEN', 'CLOSED', 'MERGED'] as const, 'state');
  const pull = kind === 'PULL_REQUEST';
  if (!pull && ['draft', 'headRefName', 'crossRepository', 'headRepositoryPath', 'review', 'checks'].some((key) => item[key] !== undefined)) {
    fail('only a pull request names its branch, review and checks');
  }
  if (item.updatedAt !== undefined) timestamp(item, 'updatedAt');
  for (const key of ['draft', 'crossRepository']) if (item[key] !== undefined && typeof item[key] !== 'boolean') fail(`${key} must be a boolean`);
  const existing = item.existingTaskId !== undefined;
  if (existing) uuid(item, 'existingTaskId');
  if (existing !== (item.existingTaskTitle !== undefined) || existing !== (item.existingTaskPhase !== undefined)) fail('an existing task names its title and phase');
  return {
    ref: { repository: { provider: 'GITHUB', host: GITHUB_HOST, path }, kind, number },
    url: item.url, title, state,
    ...(item.author !== undefined ? { author: listedText(item.author, 'author', 100) } : {}),
    ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt as string } : {}),
    ...(item.draft !== undefined ? { draft: item.draft as boolean } : {}),
    ...(item.headRefName !== undefined ? { headRefName: listedText(item.headRefName, 'headRefName', 255) } : {}),
    ...(item.crossRepository !== undefined ? { crossRepository: item.crossRepository as boolean } : {}),
    ...(item.headRepositoryPath !== undefined ? { headRepositoryPath: githubPath(item.headRepositoryPath, 'headRepositoryPath') } : {}),
    ...(item.review !== undefined ? { review: oneOf(item.review, ['CHANGES_REQUESTED', 'APPROVED'] as const, 'review') } : {}),
    ...(item.checks !== undefined ? { checks: oneOf(item.checks, ['FAILING', 'PENDING', 'PASSING'] as const, 'checks') } : {}),
    ...(existing ? {
      existingTaskId: item.existingTaskId as string,
      existingTaskTitle: listedText(item.existingTaskTitle, 'existingTaskTitle', LINK_LIMITS.titleCharacters),
      existingTaskPhase: oneOf(item.existingTaskPhase, WORKFLOW_PHASES, 'existingTaskPhase')
    } : {})
  };
}

/**
 * What `listRemoteWork` answers through a hub, rebuilt from the fields Task Monki knows: one
 * GitHub repository, a page of its items with their own addresses, and why it could not be read in
 * the runner's fixed words.
 */
export function remoteWorkListingResult(value: unknown): RemoteWorkListing {
  const listing = record(value, 'the listing');
  exactKeys(listing, ['repositories', 'items', 'exact'], ['remote', 'unavailable'], 'the listing');
  if (!Array.isArray(listing.repositories) || listing.repositories.length > 1) fail('repositories must be the repository\'s own');
  const repositories = listing.repositories.map((entry) => remoteRepository(entry, 'a repository'));
  const remote = listing.remote === undefined ? undefined : remoteRepository(listing.remote, 'remote');
  if (remote && remote.path !== repositories[0]?.path) fail('remote must be the repository listed');
  if (!Array.isArray(listing.items) || listing.items.length > REMOTE_WORK_LIMITS.listItems) fail('items must be a page of a listing');
  const items = listing.items.map(workSummary);
  if (remote && items.some((item) => item.ref.repository.path !== remote.path)) fail('an item belongs to the repository listed');
  if (typeof listing.exact !== 'boolean') fail('exact must be a boolean');
  let unavailable: RemoteWorkListing['unavailable'];
  if (listing.unavailable !== undefined) {
    const problem = record(listing.unavailable, 'unavailable');
    exactKeys(problem, ['code', 'message'], [], 'unavailable');
    const code = oneOf(problem.code, Object.keys(REMOTE_WORK_UNAVAILABLE_WORDS) as RemoteWorkUnavailableCode[], 'unavailable.code');
    if (problem.message !== REMOTE_WORK_UNAVAILABLE_WORDS[code]) fail('unavailable.message must be the runner\'s words for its code');
    unavailable = { code, message: REMOTE_WORK_UNAVAILABLE_WORDS[code] };
  }
  return { repositories, ...(remote ? { remote } : {}), items, exact: listing.exact, ...(unavailable ? { unavailable } : {}) };
}

/** Repository files a refinement names as read, at most as many as the refiner keeps. */
const REFINEMENT_FILES = 64;

/**
 * What `refinePrompt` answers through a hub, rebuilt from the fields Task Monki knows: the
 * description and title, which files of the repository it read by their paths inside it, and, kept
 * unchanged, that in the runner's fixed words. No files are attached through a hub.
 */
export function refinementResult(value: unknown): RefinePromptResponse {
  const refined = record(value, 'the refinement');
  exactKeys(refined, ['prompt', 'titleSuggestion', 'source', 'evidence'], ['warning'], 'the refinement');
  instruction(refined.prompt, 'prompt');
  text(refined.titleSuggestion, 'titleSuggestion', LINK_LIMITS.titleCharacters);
  const source = oneOf(refined.source, ['model', 'unchanged-fallback'] as const, 'source');
  const evidence = record(refined.evidence, 'evidence');
  exactKeys(evidence, ['repositoryInspection', 'repositoryFilesInspected', 'attachmentIdsInspected', 'attachmentIdsReferenced'], [], 'evidence');
  const repositoryInspection = oneOf(evidence.repositoryInspection, ['none', 'focused', 'expanded'] as const, 'evidence.repositoryInspection');
  if (!Array.isArray(evidence.repositoryFilesInspected) || evidence.repositoryFilesInspected.length > REFINEMENT_FILES) fail('evidence.repositoryFilesInspected must be a bounded list');
  evidence.repositoryFilesInspected.forEach((file) => relativePath(file, 'a file inspected'));
  for (const key of ['attachmentIdsInspected', 'attachmentIdsReferenced']) {
    if (!Array.isArray(evidence[key]) || evidence[key].length > 0) fail(`evidence.${key} must be empty: nothing is attached through a hub`);
  }
  if (refined.warning !== undefined && refined.warning !== REFINEMENT_KEPT) fail('warning must be the runner\'s words');
  return {
    prompt: refined.prompt as string, titleSuggestion: refined.titleSuggestion as string, source,
    evidence: { repositoryInspection, repositoryFilesInspected: [...evidence.repositoryFilesInspected as string[]], attachmentIdsInspected: [], attachmentIdsReferenced: [] },
    ...(refined.warning !== undefined ? { warning: REFINEMENT_KEPT } : {})
  };
}
/** The references one turn or draft names: at most this many of the Design's own. */
export const DESIGN_REFERENCES_PER_TURN = 64;

export interface RemoteDesignInput { designId: string }
/**
 * A Design made on a runner under the id the hub reserved, in one of the team's repositories (named
 * as `createTask` names it), at its default branch, on the runtime and model its operator chose: its
 * brief alone.
 */
export interface RemoteCreateDesignInput { designId: string; repositoryId: string; repositoryName: string; brief: string }
export interface RemoteDesignTargetInput { designId: string; target: { routeId: string; entryPath: string } }
export interface RemoteStartDesignInput { designId: string; acceptWorkspaceSnapshotId?: string }
/** A message to the Design's agent: the command id is its retry key, as a steer's is. */
export interface RemoteDesignTurnInput { designId: string; message: string; referenceIds: string[]; attachmentDraftId?: string }
export interface RemoteDesignReferencesInput { designId: string; attachmentDraftId: string }
export interface RemoteDesignReferenceInput { designId: string; referenceId: string }
export interface RemoteDesignTurnRefInput { designId: string; turnId: string }
export interface RemoteDesignConversationInput { designId: string; beforeCursor?: string; limit?: number }
/** A page of a file of the driver's draft, from `offset`, as a task's file is read through a hub. */
export interface RemoteDesignDraftAttachmentInput { designId: string; attachmentId: string; offset: number }
export interface RemoteSaveDesignDraftInput { designId: string; expectedRevision: number; body: string; referenceIds: string[]; attachmentDraftId?: string }
export interface RemoteDeleteDesignDraftInput { designId: string; expectedRevision: number }
export interface RemoteRestartDesignInput { designId: string; revisionId?: string }
/** A revision to restore or copy: the command id is the action's retry key. */
export interface RemoteDesignRevisionInput { designId: string; revisionId: string }
export interface RemoteRenameDesignInput { designId: string; title: string }
/** What duplicating answers through a hub: the copy, which its sender drives. */
export interface DesignResult { designId: string }

/** What `duplicateDesign` answers through the hub: the copy's id alone. */
export function designResult(value: unknown): DesignResult {
  const result = record(value, 'the Design');
  exactKeys(result, ['designId'], [], 'the Design');
  uuid(result, 'designId');
  return { designId: result.designId as string };
}

/** What a saved draft answers its saver through a hub (`DesignDraftSaved`): never its words, so it fits an outcome. */
export function designDraftSavedResult(value: unknown): DesignDraftSaved {
  const draft = record(value, 'the saved draft');
  exactKeys(draft, ['designId', 'recordRevision', 'referenceIds', 'updatedAt'], ['attachmentDraftId', 'attachmentDraft'], 'the saved draft');
  return designDraftFields(draft);
}

function designDraftFields(draft: Record<string, unknown>): DesignDraftSaved {
  uuid(draft, 'designId');
  counter(draft, 'recordRevision', 0);
  if (!Array.isArray(draft.referenceIds) || draft.referenceIds.length > DESIGN_REFERENCES_PER_TURN) fail('referenceIds must be a bounded list');
  draft.referenceIds.forEach((_id, index) => uuid(draft.referenceIds as unknown as Record<string, unknown>, String(index)));
  timestamp(draft, 'updatedAt');
  if (draft.attachmentDraftId !== undefined) uuid(draft, 'attachmentDraftId');
  const attachmentDraft = draft.attachmentDraft === undefined ? undefined : attachmentDraftResult(draft.attachmentDraft);
  if (attachmentDraft && attachmentDraft.id !== draft.attachmentDraftId) fail('attachmentDraft must be the draft\'s staged files');
  return {
    designId: draft.designId as string, recordRevision: draft.recordRevision as number,
    referenceIds: [...draft.referenceIds as string[]], updatedAt: draft.updatedAt as string,
    ...(draft.attachmentDraftId !== undefined ? { attachmentDraftId: draft.attachmentDraftId as string } : {}),
    ...(attachmentDraft ? { attachmentDraft } : {})
  };
}

/**
 * What one read of a Design takes through a hub, as a task's page is held to a megabyte
 * (`pageTaskDetail`): well inside a frame of the hub link with its envelope. The runner trims
 * the view to it; the hub and the client refuse a larger one.
 */
export const DESIGN_VIEW_MAX_BYTES = 1024 * 1024;

/** A Design's view as it crosses the hub: one Design's, within `DESIGN_VIEW_MAX_BYTES`. */
export function designViewResult(value: unknown): DesignDetailSnapshot {
  const view = record(value, 'the Design');
  const task = record(view.task, 'task');
  const design = record(view.design, 'design');
  uuid(task, 'id');
  if (task.kind !== 'DESIGN' || design.id !== task.id) fail('the view must name its Design');
  if (new TextEncoder().encode(JSON.stringify(view)).byteLength > DESIGN_VIEW_MAX_BYTES) {
    throw new HostError('TOO_LARGE', 'This Design is too large to show here.');
  }
  return view as unknown as DesignDetailSnapshot;
}
