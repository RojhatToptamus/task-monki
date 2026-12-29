import {
  REMOTE_WORK_LIMITS,
  formatRemoteWorkNumber,
  normalizeRepositoryPath,
  type RemoteChange,
  type RemoteRepositoryRef,
  type RemoteWorkKind,
  type RemoteWorkRef,
  type RemoteWorkSummary
} from '../../shared/remoteWork';
import { isGitObjectId } from '../git/gitCli';
import { RemoteWorkError } from '../remote/RemoteWorkError';
import { buildRemoteWorkSnapshot, readChangedFiles, type RemotePullRequest, type RemoteWorkReader } from '../remote/RemoteWorkReader';
import { GitHubApi } from './GitHubApi';

const LIST_ISSUE_FIELDS = 'number title url state updatedAt author { login }';
// The review and checks a pull request row shows, read the same way for a listing and for one item.
const PULL_STATE_FIELDS = 'reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }';
const LIST_PULL_FIELDS = `${LIST_ISSUE_FIELDS} isDraft headRefName isCrossRepository headRepository { nameWithOwner } ${PULL_STATE_FIELDS}`;
const COMMENTS = `comments(last: ${REMOTE_WORK_LIMITS.comments}) { totalCount nodes { author { login } body createdAt } }`;
const LABELS = `labels(first: ${REMOTE_WORK_LIMITS.labels}) { nodes { name } }`;
const ISSUE_FIELDS = `number title url state body updatedAt author { login } ${LABELS} ${COMMENTS}`;
const PULL_FIELDS = `${ISSUE_FIELDS} isDraft merged headRefName headRefOid baseRefName baseRefOid isCrossRepository headRepository { nameWithOwner }
  ${PULL_STATE_FIELDS}`;

interface GitHubNode {
  __typename?: string;
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  body?: string;
  updatedAt?: string;
  author?: { login?: string } | null;
  labels?: { nodes?: Array<{ name?: string } | null> };
  comments?: { totalCount?: number; nodes?: Array<{ author?: { login?: string } | null; body?: string; createdAt?: string } | null> };
  isDraft?: boolean;
  merged?: boolean;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  baseRefOid?: string;
  isCrossRepository?: boolean;
  headRepository?: { nameWithOwner?: string } | null;
  repository?: { nameWithOwner?: string };
  reviewDecision?: string | null;
  commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { state?: string } | null } | null } | null> };
}

interface GitHubFile {
  filename?: string;
  previous_filename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}

const LIST_REVIEWS: Record<string, NonNullable<RemoteWorkSummary['review']>> = {
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  APPROVED: 'APPROVED'
};
const LIST_CHECKS: Record<string, NonNullable<RemoteWorkSummary['checks']>> = {
  FAILURE: 'FAILING',
  ERROR: 'FAILING',
  PENDING: 'PENDING',
  EXPECTED: 'PENDING',
  SUCCESS: 'PASSING'
};

/**
 * The GraphQL reads of a repository's issues or pull requests, by kind: a page of the open ones
 * (`LIST`), a search of them (`SEARCH`), or one by its number (`ITEM`). What each asks of GitHub is
 * what its token must be allowed to read.
 */
export function remoteWorkQuery(read: 'LIST' | 'SEARCH' | 'ITEM', kind: RemoteWorkKind): string {
  const type = kind === 'ISSUE' ? 'Issue' : 'PullRequest';
  const fields = kind === 'ISSUE' ? LIST_ISSUE_FIELDS : LIST_PULL_FIELDS;
  switch (read) {
    case 'SEARCH':
      return `query($q: String!) { search(query: $q, type: ISSUE, first: ${REMOTE_WORK_LIMITS.listItems}) { nodes { __typename ... on ${type} { ${fields} repository { nameWithOwner } } } } }`;
    case 'LIST':
      return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${kind === 'ISSUE' ? 'issues' : 'pullRequests'}(first: ${REMOTE_WORK_LIMITS.listItems}, states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${fields} } } } }`;
    case 'ITEM':
      return `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on ${type} { ${kind === 'ISSUE' ? ISSUE_FIELDS : PULL_FIELDS} } } } }`;
  }
}

/**
 * GitHub issues and pull requests through GitHub's API, with the token its place lends for the read.
 */
export class GitHubRemoteWork implements RemoteWorkReader {
  pullRequestHeadRef(number: number): string {
    return `refs/pull/${number}/head`;
  }

  /** GitHub numbers issues and pull requests alike with `#`. */
  referenceKind(): undefined {
    return undefined;
  }

  constructor(private readonly api = new GitHubApi()) {}

  async list(repository: RemoteRepositoryRef, kind: RemoteWorkKind, words: string | undefined): Promise<RemoteWorkSummary[]> {
    const [owner, name] = repository.path.split('/') as [string, string];
    // The service passes the search words trimmed and bounded.
    if (words) {
      // Search qualifiers in the words can widen the query, so results are filtered to this repository.
      const data = await this.graphql<{ search?: { nodes?: Array<GitHubNode | null> } }>(repository, remoteWorkQuery('SEARCH', kind),
        { q: `repo:${repository.path} is:${kind === 'ISSUE' ? 'issue' : 'pr'} is:open ${words} sort:updated-desc` });
      return (data.search?.nodes ?? [])
        .filter((node): node is GitHubNode => Boolean(node) &&
          node!.__typename === (kind === 'ISSUE' ? 'Issue' : 'PullRequest') &&
          node!.repository?.nameWithOwner?.toLowerCase() === repository.path.toLowerCase())
        .map((node) => summary(repository, kind, node));
    }
    const connection = kind === 'ISSUE' ? 'issues' : 'pullRequests';
    const data = await this.graphql<{ repository?: Record<string, { nodes?: Array<GitHubNode | null> } | null> | null }>(repository,
      remoteWorkQuery('LIST', kind), { owner, name });
    if (!data.repository) throw notFound(repository);
    return (data.repository[connection]?.nodes ?? [])
      .filter((node): node is GitHubNode => Boolean(node))
      .map((node) => summary(repository, kind, node));
  }

  async readIssue(ref: RemoteWorkRef) {
    const node = await this.readItem(ref);
    return { summary: summary(ref.repository, 'ISSUE', node), snapshot: snapshot(ref, node, node.state ?? 'UNKNOWN') };
  }

  async readPullRequest(ref: RemoteWorkRef): Promise<RemotePullRequest> {
    const node = await this.readItem(ref);
    const headSha = node.headRefOid;
    const baseSha = node.baseRefOid;
    if (!node.headRefName || !node.baseRefName || !isGitObjectId(headSha) || !isGitObjectId(baseSha) ||
        typeof node.isCrossRepository !== 'boolean') {
      throw new RemoteWorkError('FAILED', 'GitHub did not report the pull request’s branches.');
    }
    const headRepositoryPath = node.headRepository?.nameWithOwner
      ? normalizeRepositoryPath('GITHUB', node.headRepository.nameWithOwner) : undefined;
    return {
      summary: summary(ref.repository, 'PULL_REQUEST', node),
      snapshot: snapshot(ref, node, pullState(node)),
      headRefName: node.headRefName,
      headSha,
      ...(headRepositoryPath ? { headRepositoryPath } : {}),
      crossRepository: node.isCrossRepository,
      baseRefName: node.baseRefName,
      baseSha,
      baseIsMergeBase: false
    };
  }

  readChange(ref: RemoteWorkRef): Promise<RemoteChange> {
    const [owner, name] = ref.repository.path.split('/') as [string, string];
    return readChangedFiles(async (page, size) => {
      const rows = await this.api.rest<unknown>({ owner, name }, 'GET', `pulls/${ref.number}/files?per_page=${size}&page=${page}`);
      if (!Array.isArray(rows)) throw new RemoteWorkError('FAILED', 'GitHub returned an invalid list.');
      return (rows as GitHubFile[]).filter(({ filename }) => filename).map((file) => ({
        path: file.filename!, ...(file.previous_filename ? { oldPath: file.previous_filename } : {}),
        status: file.status === 'added' ? 'added' : file.status === 'removed' ? 'deleted' : file.status === 'renamed' ? 'renamed' : 'modified',
        additions: file.additions ?? 0, deletions: file.deletions ?? 0, ...(file.patch ? { patch: file.patch } : {})
      }));
    });
  }

  private async readItem(ref: RemoteWorkRef): Promise<GitHubNode> {
    const [owner, name] = ref.repository.path.split('/') as [string, string];
    const data = await this.graphql<{ repository?: { issueOrPullRequest?: GitHubNode | null } | null }>(ref.repository,
      remoteWorkQuery('ITEM', ref.kind), { owner, name }, { number: ref.number });
    if (!data.repository) throw notFound(ref.repository);
    const node = data.repository.issueOrPullRequest;
    const number = formatRemoteWorkNumber('GITHUB', ref.kind, ref.number);
    if (!node) throw new RemoteWorkError('NOT_FOUND', `${ref.repository.path}${number} does not exist.`);
    const expected = ref.kind === 'ISSUE' ? 'Issue' : 'PullRequest';
    if (node.__typename !== expected) {
      throw new RemoteWorkError('WRONG_KIND', `${number} is ${expected === 'Issue' ? 'a pull request' : 'an issue'}.`);
    }
    return node;
  }

  private graphql<T>(
    repository: RemoteRepositoryRef,
    query: string,
    strings: Record<string, string>,
    integers: Record<string, number> = {}
  ): Promise<T> {
    const [owner, name] = repository.path.split('/') as [string, string];
    // A search names the repository in its words; every other read names it by its variables.
    return 'q' in strings ? this.api.search<T>({ owner, name }, query, strings) : this.api.graphql<T>({ owner, name }, query, integers);
  }
}

function summary(repository: RemoteRepositoryRef, kind: RemoteWorkKind, node: GitHubNode): RemoteWorkSummary {
  if (typeof node.number !== 'number' || !node.url) {
    throw new RemoteWorkError('FAILED', 'GitHub did not report the item’s identity.');
  }
  const headRepositoryPath = node.headRepository?.nameWithOwner;
  const review = node.reviewDecision ? LIST_REVIEWS[node.reviewDecision] : undefined;
  const checkState = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  const checks = checkState ? LIST_CHECKS[checkState] : undefined;
  return {
    ref: { repository, kind, number: node.number },
    url: node.url,
    title: (node.title ?? '').trim(),
    state: kind === 'PULL_REQUEST' ? pullState(node) as RemoteWorkSummary['state'] : node.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
    ...(node.author?.login ? { author: node.author.login } : {}),
    ...(node.updatedAt ? { updatedAt: node.updatedAt } : {}),
    ...(kind === 'PULL_REQUEST' ? {
      draft: Boolean(node.isDraft),
      ...(node.headRefName ? { headRefName: node.headRefName } : {}),
      crossRepository: Boolean(node.isCrossRepository),
      ...(headRepositoryPath ? { headRepositoryPath } : {}),
      ...(review ? { review } : {}),
      ...(checks ? { checks } : {})
    } : {})
  };
}

function pullState(node: GitHubNode): string {
  return node.merged || node.state === 'MERGED' ? 'MERGED' : node.state === 'CLOSED' ? 'CLOSED' : 'OPEN';
}

/** The captured text of an issue or a pull request: they differ only in the state read. */
function snapshot(ref: RemoteWorkRef, node: GitHubNode, state: string) {
  return buildRemoteWorkSnapshot({
    ref, url: requireUrl(ref, node), title: node.title ?? '', state,
    author: node.author?.login, labels: labels(node), body: node.body,
    comments: comments(node), commentCount: node.comments?.totalCount ?? 0, capturedAt: new Date().toISOString()
  });
}

function requireUrl(ref: RemoteWorkRef, node: GitHubNode): string {
  const expected = `https://${ref.repository.host}/${ref.repository.path}/${ref.kind === 'ISSUE' ? 'issues' : 'pull'}/${ref.number}`;
  if (node.number !== ref.number || node.url?.toLowerCase() !== expected.toLowerCase()) {
    throw new RemoteWorkError('FAILED', 'GitHub returned a different item than requested.');
  }
  return node.url;
}

function labels(node: GitHubNode): string[] {
  return (node.labels?.nodes ?? []).flatMap((label) => (label?.name ? [label.name] : []));
}

function comments(node: GitHubNode) {
  return (node.comments?.nodes ?? []).flatMap((comment) => comment ? [{
    author: comment.author?.login,
    createdAt: comment.createdAt,
    body: comment.body
  }] : []);
}


function notFound(repository: RemoteRepositoryRef): RemoteWorkError {
  return new RemoteWorkError('NOT_FOUND', `${repository.path} is not available on ${repository.host}.`);
}
