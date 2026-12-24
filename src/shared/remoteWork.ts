/**
 * Identity of the GitHub and GitLab repositories, issues and pull requests a
 * task can start from. Pure and transport-safe: no credentials and no I/O.
 * The platforms stay authoritative for these records; Task Monki keeps only
 * what a task was opened from.
 */

export type RemoteProvider = 'GITHUB' | 'GITLAB';
/** An issue, or a pull request (a merge request on GitLab). */
export type RemoteWorkKind = 'ISSUE' | 'PULL_REQUEST';

/**
 * The hosts Task Monki supports. GitHub Enterprise and self-managed GitLab are
 * not supported yet: their hosts cannot be told apart from a URL alone.
 */
const PROVIDER_HOSTS: Readonly<Record<string, RemoteProvider>> = {
  'github.com': 'GITHUB',
  'ssh.github.com': 'GITHUB',
  'gitlab.com': 'GITLAB',
  'altssh.gitlab.com': 'GITLAB'
};

const CANONICAL_HOSTS: Readonly<Record<RemoteProvider, string>> = {
  GITHUB: 'github.com',
  GITLAB: 'gitlab.com'
};

export interface RemoteRepositoryRef {
  provider: RemoteProvider;
  /** The platform's web host, lowercase: `github.com` or `gitlab.com`. */
  host: string;
  /** `owner/repo` on GitHub, `group/subgroup/project` on GitLab. */
  path: string;
}

export interface RemoteWorkRef {
  repository: RemoteRepositoryRef;
  kind: RemoteWorkKind;
  number: number;
}

/** A remote repository a registered checkout reaches through one of its Git remotes. */
export interface RemoteRepositoryOption extends RemoteRepositoryRef {
  remoteName: string;
}

export interface RemoteWorkSummary {
  ref: RemoteWorkRef;
  url: string;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  author?: string;
  updatedAt?: string;
  /** Pull requests only. */
  draft?: boolean;
  headRefName?: string;
  /** The pull request's branch lives in another repository, usually a fork. */
  crossRepository?: boolean;
  headRepositoryPath?: string;
  /** Where its reviews stand and how its head's checks ended, as the platform's list says: what to open first. */
  review?: 'CHANGES_REQUESTED' | 'APPROVED';
  checks?: 'FAILING' | 'PENDING' | 'PASSING';
  /** The task already opened from this item, or that delivered this pull request. */
  existingTaskId?: string;
  existingTaskTitle?: string;
  existingTaskPhase?: string;
}

export interface ListRemoteWorkRequest {
  repositoryId: string;
  kind: RemoteWorkKind;
  /** The remote repository to read; the checkout's default when absent. */
  remote?: RemoteRepositoryRef;
  /** Search words, a number such as `12` or `#12`, or a link. */
  query?: string;
}

export type RemoteWorkUnavailableCode =
  | 'NO_REMOTE'
  | 'SIGNED_OUT'
  | 'NOT_FOUND'
  | 'WRONG_KIND'
  | 'OTHER_REPOSITORY'
  /** A runner was asked to list more often than it lists in a minute. */
  | 'BUSY'
  | 'FAILED';

export interface RemoteWorkUnavailable {
  code: RemoteWorkUnavailableCode;
  message: string;
}

export interface RemoteWorkListing {
  /** Every supported remote repository of the checkout, default first. */
  repositories: RemoteRepositoryOption[];
  /** The repository the items come from. */
  remote?: RemoteRepositoryOption;
  items: RemoteWorkSummary[];
  /** The query named one item exactly: a link or a number. */
  exact: boolean;
  unavailable?: RemoteWorkUnavailable;
}

export interface OpenPullRequestRequest {
  repositoryId: string;
  pullRequest: RemoteWorkRef;
  title?: string;
  runtimeId?: import('./agent').AgentRuntimeId;
  agentSettings?: import('./agent').AgentExecutionSettings;
}

export interface SyncPullRequestRequest {
  taskId: string;
}

/** What a task was opened from: immutable after creation. */
export interface TaskRemoteSource {
  provider: RemoteProvider;
  host: string;
  repositoryPath: string;
  kind: RemoteWorkKind;
  number: number;
  url: string;
  title: string;
  /** The captured text agents read, an immutable `remote-source` artifact of this task. */
  snapshotArtifactId: string;
  capturedAt: string;
  /** A pull or merge request: the exact revisions that were opened. */
  pullRequest?: TaskRemotePullRequest;
}

interface TaskRemotePullRequest {
  headRefName: string;
  /** Absent when the head repository was deleted. */
  headRepositoryPath?: string;
  crossRepository: boolean;
  baseRefName: string;
  headSha: string;
  /** The merge base of the head and the target branch: the platform's diff base. */
  mergeBaseSha: string;
}

export const REMOTE_WORK_SNAPSHOT_SCHEMA = 'task-monki/remote-work-snapshot/v1';
export const REMOTE_WORK_LIMITS = {
  title: 512,
  body: 16_000,
  comment: 4_000,
  comments: 10,
  labels: 20,
  listItems: 30,
  query: 256
} as const;

/** The remote text a task captured, as stored in its `remote-source` artifact. */
export interface RemoteWorkSnapshot {
  schema: typeof REMOTE_WORK_SNAPSHOT_SCHEMA;
  number: number;
  url: string;
  title: string;
  state: string;
  author?: string;
  labels: string[];
  body: string;
  bodyTruncated: boolean;
  /** The most recent comments, oldest first. */
  comments: RemoteWorkComment[];
  commentCount: number;
  capturedAt: string;
}

/**
 * The captured text of a remote source, or undefined when it is unreadable:
 * every field the Overview and an agent's prompt read is checked, so a damaged
 * artifact reads as unavailable rather than failing the task's runs.
 */
export function parseRemoteWorkSnapshot(text: string, number: number): RemoteWorkSnapshot | undefined {
  try {
    const parsed = JSON.parse(text) as RemoteWorkSnapshot;
    return parsed?.schema === REMOTE_WORK_SNAPSHOT_SCHEMA && parsed.number === number &&
      typeof parsed.title === 'string' && typeof parsed.state === 'string' && typeof parsed.body === 'string' &&
      Array.isArray(parsed.labels) && parsed.labels.every((label) => typeof label === 'string') &&
      Array.isArray(parsed.comments) && parsed.comments.every((comment) => typeof comment?.body === 'string') &&
      Number.isSafeInteger(parsed.commentCount)
      ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export interface RemoteWorkComment {
  author?: string;
  createdAt?: string;
  body: string;
  truncated: boolean;
}

export function remoteProviderForHost(host: string): RemoteProvider | undefined {
  return PROVIDER_HOSTS[host.toLowerCase()];
}

export function remoteProviderName(provider: RemoteProvider): 'GitHub' | 'GitLab' {
  return provider === 'GITHUB' ? 'GitHub' : 'GitLab';
}

/** What the platform calls the item: an issue, a pull request or a merge request. */
export function remoteWorkNoun(provider: RemoteProvider, kind: RemoteWorkKind): string {
  return kind === 'ISSUE' ? 'issue' : provider === 'GITLAB' ? 'merge request' : 'pull request';
}

/** What the platform calls the item, as a label: Issue, Pull request or Merge request. */
export function remoteWorkLabel(provider: RemoteProvider, kind: RemoteWorkKind): string {
  const noun = remoteWorkNoun(provider, kind);
  return `${noun[0]!.toUpperCase()}${noun.slice(1)}`;
}

/** `#12`, or `!12` for a GitLab merge request. */
export function formatRemoteWorkNumber(provider: RemoteProvider, kind: RemoteWorkKind, number: number): string {
  return `${provider === 'GITLAB' && kind === 'PULL_REQUEST' ? '!' : '#'}${number}`;
}

/** The item a task was opened from: `owner/repo#12`, or `group/app!7` for a GitLab merge request. */
export function formatTaskRemoteReference(source: Pick<TaskRemoteSource, 'provider' | 'repositoryPath' | 'kind' | 'number'>): string {
  return `${source.repositoryPath}${formatRemoteWorkNumber(source.provider, source.kind, source.number)}`;
}

export function sameRemoteRepository(left: RemoteRepositoryRef, right: RemoteRepositoryRef): boolean {
  return left.provider === right.provider && left.host === right.host &&
    left.path.toLowerCase() === right.path.toLowerCase();
}

/** One key per remote item across hosts and repositories; repository paths are case-insensitive on both platforms. */
export function remoteWorkKey(ref: RemoteWorkRef): string {
  return `${ref.repository.provider}:${ref.repository.host}/${ref.repository.path.toLowerCase()}:${ref.kind}:${ref.number}`;
}

export function taskRemoteSourceRef(source: Pick<TaskRemoteSource, 'provider' | 'host' | 'repositoryPath' | 'kind' | 'number'>): RemoteWorkRef {
  return {
    repository: { provider: source.provider, host: source.host, path: source.repositoryPath },
    kind: source.kind,
    number: source.number
  };
}

/**
 * The repository a Git remote URL names, or undefined for anything else.
 * Accepts `https://`, `ssh://` and `user@host:path` forms. Credentials in the
 * URL are never kept, and a path segment that could be read as a command-line
 * option is refused.
 */
export function parseRemoteRepositoryUrl(url: string): RemoteRepositoryRef | undefined {
  const value = url.trim();
  let host: string | undefined;
  let rawPath: string | undefined;
  const scheme = /^(https|ssh):\/\/(?:[^@/?#]*@)?([^/:?#]+)(?::\d{1,5})?\/([^?#]*)$/iu.exec(value);
  if (scheme) {
    host = scheme[2];
    rawPath = scheme[3];
  } else {
    const scp = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!\/\/)([^?#]*)$/u.exec(value);
    if (scp) {
      host = scp[1];
      rawPath = scp[2];
    }
  }
  if (!host || rawPath === undefined) return undefined;
  const provider = remoteProviderForHost(host);
  if (!provider) return undefined;
  const path = normalizeRepositoryPath(provider, rawPath.replace(/\/+$/u, '').replace(/\.git$/iu, ''));
  return path ? { provider, host: CANONICAL_HOSTS[provider], path } : undefined;
}

/** A repository path the platform could serve, or undefined. */
export function normalizeRepositoryPath(provider: RemoteProvider, value: string): string | undefined {
  const segments = value.split('/');
  if (provider === 'GITHUB' ? segments.length !== 2 : segments.length < 2 || segments.length > 20) return undefined;
  return segments.every(isRepositorySegment) ? segments.join('/') : undefined;
}

function isRepositorySegment(segment: string): boolean {
  return /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/u.test(segment) && segment !== '.' && segment !== '..';
}

interface ParsedRemoteWorkReference {
  /** Absent for a bare number, which names an item in the selected repository. */
  repository?: RemoteRepositoryRef;
  /** Absent when the reference does not say: a GitHub `#12` can be either. */
  kind?: RemoteWorkKind;
  number: number;
}

/**
 * Reads a pasted link or a short reference: `12`, `#12`, `!12` (a GitLab merge
 * request), `owner/repo#12`, or an issue, pull request or merge request URL.
 */
export function parseRemoteWorkReference(input: string): ParsedRemoteWorkReference | undefined {
  const value = input.trim();
  const bare = /^([#!]?)(\d{1,9})$/u.exec(value);
  if (bare) {
    return { ...(bare[1] === '!' ? { kind: 'PULL_REQUEST' as const } : {}), number: Number(bare[2]) };
  }
  const short = /^([A-Za-z0-9_.][A-Za-z0-9_./-]*)([#!])(\d{1,9})$/u.exec(value);
  if (short) {
    const segments = short[1]!.split('/');
    const provider: RemoteProvider = short[2] === '!' || segments.length > 2 ? 'GITLAB' : 'GITHUB';
    const path = normalizeRepositoryPath(provider, short[1]!);
    return path ? {
      repository: { provider, host: CANONICAL_HOSTS[provider], path },
      ...(short[2] === '!' ? { kind: 'PULL_REQUEST' as const } : {}),
      number: Number(short[3])
    } : undefined;
  }
  const link = /^https:\/\/([^/?#@]+)\/([^?#]+?)\/?(?:[?#].*)?$/iu.exec(value);
  if (!link) return undefined;
  const provider = remoteProviderForHost(link[1]!);
  if (!provider) return undefined;
  const segments = link[2]!.split('/');
  const host = CANONICAL_HOSTS[provider];
  if (provider === 'GITHUB') {
    const [owner, repo, kind, number] = segments;
    const path = owner && repo ? normalizeRepositoryPath(provider, `${owner}/${repo}`) : undefined;
    if (!path || !number || !/^\d{1,9}$/u.test(number)) return undefined;
    if (kind === 'issues') return { repository: { provider, host, path }, kind: 'ISSUE', number: Number(number) };
    if (kind === 'pull') return { repository: { provider, host, path }, kind: 'PULL_REQUEST', number: Number(number) };
    return undefined;
  }
  const marker = segments.indexOf('-');
  if (marker < 2) return undefined;
  const path = normalizeRepositoryPath(provider, segments.slice(0, marker).join('/'));
  const kind = segments[marker + 1];
  const number = segments[marker + 2];
  if (!path || !number || !/^\d{1,9}$/u.test(number)) return undefined;
  if (kind === 'issues' || kind === 'work_items') return { repository: { provider, host, path }, kind: 'ISSUE', number: Number(number) };
  if (kind === 'merge_requests') return { repository: { provider, host, path }, kind: 'PULL_REQUEST', number: Number(number) };
  return undefined;
}

/** The checkout's remote repositories, default first: `upstream`, then `origin`, then by name. */
export function selectRemoteRepositories(
  remotes: ReadonlyArray<{ name: string; url: string; direction: 'fetch' | 'push' }>
): RemoteRepositoryOption[] {
  const rank = (name: string) => (name === 'upstream' ? 0 : name === 'origin' ? 1 : 2);
  const options: RemoteRepositoryOption[] = [];
  for (const remote of [...remotes]
    .filter((candidate) => candidate.direction === 'fetch')
    .sort((left, right) => rank(left.name) - rank(right.name) || left.name.localeCompare(right.name))) {
    const repository = parseRemoteRepositoryUrl(remote.url);
    if (repository && !options.some((option) => sameRemoteRepository(option, repository))) {
      options.push({ ...repository, remoteName: remote.name });
    }
  }
  return options;
}

/**
 * The hosts this build reads issues and pull requests from and delivers to: a folder whose remotes
 * are on no such host is Local only.
 */
export const FOLDER_HOSTS: ReadonlySet<RemoteProvider> = new Set(['GITLAB']);

/** Whether a folder added by hand reaches `provider`'s repositories. */
export function isFolderHost(provider: RemoteProvider): boolean {
  return FOLDER_HOSTS.has(provider);
}

/** The remote repositories a folder added by hand reaches, default first. */
export function folderRemotes(remotes: Parameters<typeof selectRemoteRepositories>[0]): RemoteRepositoryOption[] {
  return selectRemoteRepositories(remotes).filter((remote) => isFolderHost(remote.provider));
}

/** The remote of those a folder delivers through: `origin`, else the first; undefined where it is Local only. */
export function folderRemote(remotes: readonly RemoteRepositoryOption[]): RemoteRepositoryOption | undefined {
  return remotes.find((remote) => remote.remoteName === 'origin') ?? remotes[0];
}

/**
 * Heads a worktree may move off when its pull request is rewritten: the ones
 * the platform reported, never one this task pushed, which holds its own commits.
 */
export function leavablePullRequestHeads(
  openedHead: string | undefined,
  pullRequests: readonly { headRefOid?: string }[],
  publications: readonly { headSha?: string }[]
): string[] {
  const pushed = new Set(publications.flatMap((record) => record.headSha ? [record.headSha] : []));
  return [...new Set([openedHead, ...pullRequests.map((record) => record.headRefOid)])]
    .filter((head): head is string => Boolean(head) && !pushed.has(head!));
}

/**
 * Characters that change no visible glyph: zero-width spaces and joiners,
 * invisible operators, the byte-order mark, direction marks and controls, and
 * Unicode tag characters, which can carry text no reader sees. The pattern is
 * global, so it serves `replace` and never `test`.
 */
export const INVISIBLE_CHARACTERS = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

/**
 * Platform text as a reader sees it. Invisible characters are dropped, and so
 * are HTML comments, which GitHub and GitLab hide; code, fenced or inline,
 * keeps every character it shows. What remains is what Task Monki shows the
 * person, and only that is ever sent to an agent.
 */
export function visibleRemoteText(value: string | undefined): string {
  return (value ?? '').replace(/\r\n?/gu, '\n').replace(INVISIBLE_CHARACTERS, '')
    .replace(CODE_OR_COMMENT, (_match, code: string | undefined) => code ?? '');
}

/**
 * Code, fenced or inline, and HTML comments, read left to right: whichever
 * starts first wins, as the platforms render them. A comment holding backticks
 * is still a comment, and `<!--` inside code is code.
 */
const CODE_OR_COMMENT = /(```[\s\S]*?```|`[^`\n]+`)|<!--[\s\S]*?-->/gu;

/** HTML GitHub and GitLab render; a tag outside this set, such as `List<String>` in prose, stays text. */
const PLATFORM_TAG = /<\/?(details|summary|blockquote|p|div|span|br|hr|sub|sup|b|i|u|strong|em|ins|del|s|kbd|a|img|picture|source|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|h[1-6]|dl|dt|dd|center|code|pre)\b[^>]*>/giu;
const BLOCK_TAG = /^(details|summary|blockquote|p|div|br|hr|table|thead|tbody|tfoot|tr|ul|ol|li|h[1-6]|dl|dt|dd|center|pre)$/iu;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/**
 * Platform text as Task Monki shows it, and so as an agent is sent it. The
 * platforms render HTML, which the app's markdown would show as tags, so the
 * tags give way to their text: a collapsed `<details>` reads as its summary and
 * its contents, and an attribute no reader sees, such as an image's alt text,
 * is gone. Code, fenced or inline, keeps every character.
 */
export function displayPlatformText(body: string): string {
  return body.split(/(```[\s\S]*?```)/u).map((part, fence) => fence % 2 === 1 ? part
    : part.split(/(`[^`\n]+`)/u).map((piece, code) => code % 2 === 1 ? piece
      : piece
        .replace(PLATFORM_TAG, (_tag, name: string) => (BLOCK_TAG.test(name) ? '\n' : ''))
        .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/gu, (entity) => ENTITIES[entity] ?? entity)).join('')).join('')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/**
 * The pull request was rewritten under a worktree that holds nothing of its
 * own: the branch and the pull request diverged, and the worktree is still at
 * a head the pull request had. Sync moves it and loses nothing. While the last
 * push is unconfirmed, the remote branch is unknown, so it is not.
 */
export function pullRequestRewrittenUnder(input: {
  /** Heads the worktree may move off, from `leavablePullRequestHeads`. */
  leavableHeads: readonly string[];
  localHead?: string;
  diverged: boolean;
  pushUnconfirmed: boolean;
}): boolean {
  return input.diverged && !input.pushUnconfirmed && Boolean(input.localHead) && input.leavableHeads.includes(input.localHead!);
}

/** Bounded text, cut at a character boundary. */
export function boundRemoteText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const characters = Array.from(text);
  return characters.length <= limit
    ? { text, truncated: false }
    : { text: characters.slice(0, limit).join(''), truncated: true };
}
