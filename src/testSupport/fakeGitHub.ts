import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { git } from '../core/git/gitCli';
import { inspectGitDiffEvidence } from '../shared/diffEvidence';
import { writeFakeSsh } from './fakeExecutable';

/** An issue or pull request the fake platform serves. */
export interface FakeGitHubItem {
  owner: string;
  repo: string;
  number: number;
  kind: 'ISSUE' | 'PULL_REQUEST';
  title: string;
  body?: string;
  state?: 'OPEN' | 'CLOSED' | 'MERGED';
  author?: string;
  labels?: string[];
  comments?: Array<{ author: string; body: string; createdAt: string }>;
  updatedAt?: string;
  /** Pull requests. */
  isDraft?: boolean;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  baseRefOid?: string;
  headRepository?: string;
  isCrossRepository?: boolean;
  /** GitHub's review decision and merge state. */
  reviewDecision?: string;
  mergeStateStatus?: string;
  /** Review feedback the GraphQL API reports. */
  reviewThreads?: FakeGitHubReviewThread[];
  reviews?: Array<{ id: string; author: string; state: 'CHANGES_REQUESTED' | 'APPROVED' | 'COMMENTED' | 'DISMISSED'; body?: string; submittedAt: string }>;
  reviewRequests?: string[];
  /**
   * The pull request head's checks, which GitHub's API reports in GitHub's rollup as check runs, or
   * as commit statuses (`status`), in the shape GitHub returns. A check run whose link names an
   * Actions job is that job, in that run.
   */
  checks?: Array<{ name: string; bucket: 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel'; state?: string; workflow?: string; link?: string; status?: true }>;
  /** The commit that these checks ran for. Without it they stand for every head, and with it a new one has none yet, as on GitHub. */
  checksOf?: string;
  /** Whether these two commits change the same lines, which the fake finds with Git as it reads them. */
  sides?: { of: string; collide: boolean };
  /** GitHub Actions job logs by job id. */
  jobLogs?: Record<string, string>;
  /** How the pull request was merged, when the fake merged it, and by whom. */
  mergedWith?: string;
  mergedBy?: string;
  mergedAt?: string;
  /** Workflow runs whose failed jobs were asked to run again, by run id. */
  reruns?: number[];
  /** GitHub's reason for refusing a merge, such as a required check that has not run. */
  mergeRefusal?: string;
  /** Each person's role on the pull request's repository by login; anyone not named has `write`. */
  roles?: Record<string, string>;
}

export interface FakeGitHubReviewThread {
  id: string;
  path: string;
  /** The last line; absent for a comment on the whole file. */
  line?: number;
  startLine?: number;
  side?: 'LEFT' | 'RIGHT';
  resolved?: boolean;
  outdated?: boolean;
  comments: Array<{ id?: string; author: string; body: string; createdAt: string; minimized?: boolean }>;
}

/** A token as GitHub issues a person's: its kind's prefix, and letters and digits. */
export function fakeGitHubToken(prefix: 'gho' | 'ghp' | 'github_pat'): string {
  return `${prefix}_${randomBytes(27).toString('base64url').replace(/[-_]/gu, 'x')}`;
}

export type FakeGitHubPermission = 'contents' | 'issues' | 'pull_requests' | 'checks' | 'statuses' | 'actions';
export type FakeGitHubLevel = 'read' | 'write';

/**
 * A person's token the fake platform issued, which never reaches further than they do: GitHub CLI's
 * sign-in or a classic token by its scopes, or a fine-grained one in its repositories with its
 * permissions, none of which is checks.
 */
export interface FakeGitHubToken {
  token: string;
  user: string;
  /** GitHub CLI's sign-in (`gho_`) or a classic token (`ghp_`): its scopes, which GitHub names in each answer. */
  scopes?: string[];
  /** A fine-grained token (`github_pat_`). */
  fineGrained?: { repositories: string[]; permissions: Partial<Record<Exclude<FakeGitHubPermission, 'checks'>, FakeGitHubLevel>> };
  revoked?: boolean;
}

export interface FakeGitHubUser {
  id: number;
  name?: string;
  /** What the person may do in each repository, `owner/repo`. */
  access: Record<string, FakeGitHubLevel>;
}

export interface FakeGitHubState {
  viewer: string;
  items: FakeGitHubItem[];
  tokens?: FakeGitHubToken[];
  users?: Record<string, FakeGitHubUser>;
  /** Repositories GitHub calls forks, `owner/repo`. */
  forks?: string[];
  /** Repositories with another name now, by their old one. */
  moved?: Record<string, string>;
  /** GitHub's id of each hosted repository, `owner/repo`. */
  repositoryIds?: Record<string, number>;
  /** GitHub fails this many GraphQL queries whose text holds `match`, with its own error. */
  failingQueries?: { match: string; count: number };
}

/** A request the fake's API answered. */
export interface FakeGitHubApiRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
  status: number;
  /** The bearer token the request carried. */
  token?: string;
}

export interface FakeGitHubApi {
  apiUrl: string;
  requests(): FakeGitHubApiRequest[];
  close(): Promise<void>;
}

/** A request to the fake's Git server: which repository and service, the token it carried, and the answer. */
export interface FakeGitRequest {
  repository: string;
  service: 'git-upload-pack' | 'git-receive-pack';
  token?: string;
  status: number;
}

export interface FakeGitServer {
  /** The repository's address on this server, as a remote names it. */
  url(owner: string, repo: string): string;
  /**
   * Git configuration a client needs to reach it (a TLS server answers as `github.com`): put it in
   * the configuration Git reads, such as the file `GIT_CONFIG_GLOBAL` names.
   */
  gitConfig: Array<[string, string]>;
  /** The TLS server's certificate (PEM), for a trust store. */
  certificate?: string;
  requests(): FakeGitRequest[];
  close(): Promise<void>;
}

/**
 * Whether `token` may use `permission` at `level` on `repository`, as GitHub decides. Kept as
 * source, so the API server and the Git server decide alike.
 */
const ACCESS_SOURCE = `function access(state, token, repository, permission, level) {
  if (!token || token.revoked) return false;
  const repo = String(repository).toLowerCase();
  const holds = (granted) => granted === 'write' || (granted === 'read' && level === 'read');
  const listed = (list) => (list || []).some((candidate) => String(candidate).toLowerCase() === repo);
  const user = (state.users || {})[token.user];
  const own = user ? Object.entries(user.access || {}).find(([name]) => name.toLowerCase() === repo) : undefined;
  if (!own || !holds(own[1])) return false;
  if (token.fineGrained) return listed(token.fineGrained.repositories) && holds(token.fineGrained.permissions[permission]);
  return (token.scopes || []).includes('repo');
}`;
const fakeGitHubAccess = new Function(`${ACCESS_SOURCE}\nreturn access;`)() as (
  state: FakeGitHubState, token: FakeGitHubToken | undefined, repository: string, permission: FakeGitHubPermission, level: FakeGitHubLevel
) => boolean;

/**
 * Pull requests as the fake serves them, kept as source beside the access rule: where each head is
 * now, the fields GitHub's pull request reports, the checks in GitHub's rollup, and the review
 * feedback GraphQL reports.
 */
const PULLS_SOURCE = `const repoOf = (item) => item.owner + '/' + item.repo;
const itemUrl = (item) => 'https://github.com/' + repoOf(item) + '/' + (item.kind === 'ISSUE' ? 'issues' : 'pull') + '/' + item.number;
// As on GitHub, a same-repository pull request follows its branch, and refs/pull/N/head follows the head.
// A merged or closed one keeps reporting the head it ended at.
function followHeads(state, hostRoot, execFileSync, path) {
  // As on GitHub: two sides that change the same lines cannot merge.
  const collides = (gitDir, base, head) => { try { execFileSync('git', ['--git-dir', gitDir, 'merge-tree', '--write-tree', base, head], { stdio: 'ignore' }); return false; } catch (error) { return error.status === 1; } };
  const revParse = (gitDir, ref) => { try { return execFileSync('git', ['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' }).trim(); } catch { return undefined; } };
  for (const item of state.items) {
    if (item.kind !== 'PULL_REQUEST') continue;
    const gitDir = path.join(hostRoot, item.owner, item.repo + '.git');
    if ((item.state ?? 'OPEN') !== 'OPEN') {
      item.headRefOid = revParse(gitDir, 'refs/pull/' + item.number + '/head') ?? item.headRefOid;
      item.baseRefOid = revParse(gitDir, 'refs/heads/' + (item.baseRefName ?? 'main')) ?? item.baseRefOid;
      continue;
    }
    const branchHead = !item.isCrossRepository && item.headRefName ? revParse(gitDir, 'refs/heads/' + item.headRefName) : undefined;
    if (branchHead) {
      item.headRefOid = branchHead;
      execFileSync('git', ['--git-dir', gitDir, 'update-ref', 'refs/pull/' + item.number + '/head', branchHead]);
    } else {
      item.headRefOid = revParse(gitDir, 'refs/pull/' + item.number + '/head') ?? item.headRefOid;
    }
    if (item.checksOf && item.checksOf !== item.headRefOid) item.checks = [];
    item.baseRefOid = revParse(gitDir, 'refs/heads/' + (item.baseRefName ?? 'main')) ?? item.baseRefOid;
    const sides = item.baseRefOid + ' ' + item.headRefOid;
    if (item.sides?.of !== sides) item.sides = { of: sides, collide: Boolean(item.baseRefOid && item.headRefOid) && collides(gitDir, item.baseRefOid, item.headRefOid) };
  }
}
// A check in GitHub's rollup, as GraphQL returns it: its status is where the run is, its conclusion how it ended.
// A commit status has a state, and the address its poster gave.
function checkRun(check) {
  const ended = check.bucket !== 'pending';
  if (check.status) {
    return {
      __typename: 'StatusContext', context: check.name, state: { pass: 'SUCCESS', fail: 'FAILURE', pending: 'PENDING' }[check.bucket] ?? 'ERROR',
      targetUrl: check.link ?? '', description: '', startedAt: '2026-10-02T00:00:00Z', createdAt: '2026-10-02T00:00:00Z'
    };
  }
  return {
    __typename: 'CheckRun', name: check.name, workflowName: check.workflow ?? '', detailsUrl: check.link ?? '',
    status: ended ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion: { pass: 'SUCCESS', fail: 'FAILURE', skipping: 'SKIPPED', cancel: 'CANCELLED' }[check.bucket] ?? null,
    startedAt: '2026-10-02T00:00:00Z', completedAt: ended ? '2026-10-02T00:01:00Z' : '0001-01-01T00:00:00Z'
  };
}
// The head commit's check suites with GitHub's own ids: an Actions job's check run in its run's suite,
// another system's in a suite of no run. A commit status is in none.
function checkSuites(item) {
  const suites = [];
  for (const [index, check] of (item.checks ?? []).entries()) {
    if (check.status) continue;
    const job = /\\/actions\\/runs\\/(\\d+)\\/job\\/(\\d+)/.exec(check.link ?? '');
    const run = job ? Number(job[1]) : null;
    let suite = run === null ? undefined : suites.find((candidate) => candidate.workflowRun?.databaseId === run);
    if (!suite) {
      suite = { workflowRun: run === null ? null : { databaseId: run }, checkRuns: { nodes: [] } };
      suites.push(suite);
    }
    suite.checkRuns.nodes.push({ databaseId: job ? Number(job[2]) : 900000 + index, detailsUrl: check.link ?? '' });
  }
  return { data: { repository: { pullRequest: { commits: { nodes: [{ commit: { oid: item.headRefOid, checkSuites: { nodes: suites } } }] } } } } };
}
function prView(item) {
  return {
    number: item.number, url: itemUrl(item), state: item.state ?? 'OPEN', isDraft: Boolean(item.isDraft),
    mergedAt: item.state === 'MERGED' ? item.mergedAt ?? '2026-10-02T00:00:00Z' : null, mergedBy: item.mergedBy ? { login: item.mergedBy } : null, reviewDecision: item.reviewDecision ?? '', statusCheckRollup: (item.checks ?? []).map(checkRun),
    headRefOid: item.headRefOid, headRefName: item.headRefName, baseRefName: item.baseRefName,
    mergeable: item.sides?.collide ? 'CONFLICTING' : 'MERGEABLE', mergeStateStatus: item.mergeStateStatus ?? (item.isDraft ? 'DRAFT' : item.sides?.collide ? 'DIRTY' : 'CLEAN'), title: item.title,
    headRepository: { name: (item.headRepository ?? repoOf(item)).split('/')[1] },
    headRepositoryOwner: { login: (item.headRepository ?? repoOf(item)).split('/')[0] },
    isCrossRepository: Boolean(item.isCrossRepository)
  };
}
function prFeedback(state, item, after) {
    const comment = (thread, value, index) => ({ id: value.id ?? thread.id + '-' + index, body: value.body, createdAt: value.createdAt,
      url: itemUrl(item) + '#discussion_r' + (1000 + index), isMinimized: Boolean(value.minimized), author: { login: value.author } });
    const reviews = (item.reviews ?? []).map((review) => ({ id: review.id, state: review.state, body: review.body ?? '', submittedAt: review.submittedAt,
      url: itemUrl(item) + '#pullrequestreview-' + review.id, author: { login: review.author } }));
    // As on GitHub: a hundred threads a page, the next one after the cursor.
    const threads = item.reviewThreads ?? [];
    const start = after ? Number(after) : 0;
    const shown = threads.slice(start, start + 100);
    return { data: { viewer: { login: state.viewer }, repository: { pullRequest: {
      headRefOid: item.headRefOid,
      reviewThreads: { totalCount: threads.length, pageInfo: { hasNextPage: start + shown.length < threads.length, endCursor: String(start + shown.length) }, nodes: shown.map((thread) => ({
        id: thread.id, isResolved: Boolean(thread.resolved), isOutdated: Boolean(thread.outdated), path: thread.path,
        line: thread.outdated ? null : thread.line ?? null, startLine: thread.outdated ? null : thread.startLine ?? null,
        originalLine: thread.line ?? null, originalStartLine: thread.startLine ?? null,
        diffSide: thread.side ?? 'RIGHT', startDiffSide: thread.startLine ? thread.side ?? 'RIGHT' : null,
        subjectType: thread.line ? 'LINE' : 'FILE',
        first: { totalCount: thread.comments.length, nodes: thread.comments.slice(0, 1).map((value, index) => comment(thread, value, index)) },
        recent: { nodes: thread.comments.slice(-9).map((value, index) => comment(thread, value, thread.comments.length - Math.min(9, thread.comments.length) + index)) }
      })) },
      latestReviews: { nodes: reviews },
      latestOpinionatedReviews: { nodes: reviews.filter((review) => review.state !== 'COMMENTED') },
      reviewRequests: { nodes: (item.reviewRequests ?? []).map((login) => ({ requestedReviewer: { __typename: 'User', login } })) },
      comments: { totalCount: (item.comments ?? []).length, nodes: (item.comments ?? []).map((value, index) => ({ id: 'IC_' + item.number + '_' + index,
        body: value.body, createdAt: value.createdAt, url: itemUrl(item) + '#issuecomment-' + index, isMinimized: false, author: { __typename: 'User', login: value.author } })) }
    } } } };
}`;
const fakePulls = new Function(`${PULLS_SOURCE}\nreturn { repoOf, itemUrl, followHeads, checkRun, checkSuites, prView, prFeedback };`)() as {
  repoOf(item: FakeGitHubItem): string;
  itemUrl(item: FakeGitHubItem): string;
  followHeads(state: FakeGitHubState, hostRoot: string, run: typeof execFileSync, paths: typeof path): void;
  checkRun(check: NonNullable<FakeGitHubItem['checks']>[number]): Record<string, unknown>;
  checkSuites(item: FakeGitHubItem): { data: unknown };
  prView(item: FakeGitHubItem): Record<string, unknown>;
  prFeedback(state: FakeGitHubState, item: FakeGitHubItem, after: string | undefined): { data: unknown };
};

/**
 * A local stand-in for github.com: bare repositories reached through
 * `ssh://git@github.com/<owner>/<repo>.git` by an ssh shim or over Git's smart HTTP
 * (`serveGit`), and GitHub's API (`serveApi`), answering from fixture state. Real Git
 * fetches, pushes and refs run against it.
 */
export interface FakeGitHub {
  /** Set as `GIT_SSH_COMMAND` while the fake serves Git traffic. */
  sshCommand: string;
  remoteUrl(owner: string, repo: string): string;
  barePath(owner: string, repo: string): string;
  /** Creates the repository on the fake platform from a local repository's `main`. */
  publish(owner: string, repo: string, sourceRepository: string): Promise<void>;
  /** Points a ref of the hosted repository at a commit of a local repository. */
  pushRef(owner: string, repo: string, sourceRepository: string, sha: string, ref: string): Promise<void>;
  refSha(owner: string, repo: string, ref: string): Promise<string | undefined>;
  /** The repository's id on the stand-in, as GitHub names a repository; undefined for one it does not hold. */
  repositoryId(owner: string, repo: string): Promise<number | undefined>;
  setItem(item: FakeGitHubItem): Promise<void>;
  /** The item as the fake holds it now, after any writes through its API. */
  item(owner: string, repo: string, number: number): Promise<FakeGitHubItem | undefined>;
  setUser(login: string, user: FakeGitHubUser): Promise<void>;
  /** A token of the person's, valid until revoked: GitHub CLI's sign-in, unless `kind` names another. */
  issueToken(login: string, kind?: { classic: string[] } | { fineGrained: NonNullable<FakeGitHubToken['fineGrained']> }): Promise<string>;
  /** Makes GitHub call the repository a fork. */
  setFork(owner: string, repo: string): Promise<void>;
  /** Gives a repository another name for the API, which redirects from the old one. */
  move(from: string, to: string): Promise<void>;
  revokeToken(token: string): Promise<void>;
  token(token: string): Promise<FakeGitHubToken | undefined>;
  /**
   * Serves the hosted repositories over Git's smart HTTP on loopback, as github.com does: every
   * request needs a token that may read the repository, and a push one that may write it.
   * `holdPush` runs before each push is served, for looking at the machine while one is under way. `gone`: whoever
   * pushes hung up, and nothing of it is served.
   */
  serveGit(options?: FakeGitServeOptions): Promise<FakeGitServer>;
  /** The next `count` GraphQL queries whose text holds `match` fail as GitHub's do when it breaks while answering. */
  failQueries(match: string, count: number): Promise<void>;
  /** GitHub's API: the pull request calls Task Monki makes. */
  serveApi(): Promise<FakeGitHubApi>;
}

export interface FakeGitServeOptions {
  holdPush?: (gone: Promise<void>) => Promise<void>;
  /** Repositories, as `owner/name`, that anyone may read without a token, as GitHub's public ones. */
  publicRepositories?: readonly string[];
  /**
   * Serves over TLS as `github.com` on its own port (`https://github.com:<port>/<owner>/<repo>.git`),
   * with a certificate of its own that `gitConfig` trusts and a resolve entry that sends Git there,
   * so remotes read as GitHub's.
   */
  tls?: boolean;
  /**
   * The port to listen on. 443 serves `https://github.com/<owner>/<repo>.git` itself, for a machine
   * whose hosts file sends github.com to loopback and whose trust store holds the certificate
   * (`certificate`).
   */
  port?: number;
}

export async function createFakeGitHub(rootDir: string): Promise<FakeGitHub> {
  const hostRoot = path.join(rootDir, 'fake-github');
  const binDir = path.join(rootDir, 'fake-github-bin');
  const statePath = path.join(rootDir, 'fake-github-state.json');
  await fs.mkdir(hostRoot, { recursive: true });
  const state: FakeGitHubState = { viewer: 'octo-tester', items: [] };
  await writeState();
  const sshCommand = await writeFakeSsh(binDir, hostRoot);

  // The API server's requests and the changes made here take turns: each reads the state and
  // writes it whole, so one at a time loses none.
  const lock = new StateLock();

  async function writeState(): Promise<void> {
    await writeStateFile(statePath, state);
  }
  /** Changes the state as it is on disk now: the API server writes it too. */
  function update(change: (current: FakeGitHubState) => void): Promise<void> {
    return lock.run(async () => {
      Object.assign(state, JSON.parse(await fs.readFile(statePath, 'utf8')) as FakeGitHubState);
      change(state);
      await writeState();
    });
  }
  const barePath = (owner: string, repo: string) => path.join(hostRoot, owner, `${repo}.git`);
  return {
    sshCommand,
    remoteUrl: (owner, repo) => `ssh://git@github.com/${owner}/${repo}.git`,
    barePath,
    async publish(owner, repo, sourceRepository) {
      await update((current) => {
        const ids = current.repositoryIds ?? {};
        ids[`${owner}/${repo}`] ??= 1000 + Object.keys(ids).length;
        current.repositoryIds = ids;
      });
      await fs.mkdir(path.dirname(barePath(owner, repo)), { recursive: true });
      await git(rootDir, ['init', '--bare', '-b', 'main', barePath(owner, repo)]);
      await git(sourceRepository, ['push', barePath(owner, repo), 'main:refs/heads/main']);
    },
    async pushRef(owner, repo, sourceRepository, sha, ref) {
      await git(sourceRepository, ['push', '--force', barePath(owner, repo), `${sha}:${ref}`]);
    },
    async repositoryId(owner, repo) {
      return (JSON.parse(await fs.readFile(statePath, 'utf8')) as FakeGitHubState).repositoryIds?.[`${owner}/${repo}`];
    },
    async refSha(owner, repo, ref) {
      return git(barePath(owner, repo), ['rev-parse', '--verify', '--quiet', ref]).then((value) => value.trim(), () => undefined);
    },
    setItem: (item) => update((current) => {
      current.items = [...current.items.filter((candidate) =>
        !(candidate.owner === item.owner && candidate.repo === item.repo && candidate.number === item.number)), item];
    }),
    async item(owner, repo, number) {
      const current = JSON.parse(await fs.readFile(statePath, 'utf8')) as FakeGitHubState;
      return current.items.find((candidate) => candidate.owner === owner && candidate.repo === repo && candidate.number === number);
    },
    setUser: (login, user) => update((current) => { current.users = { ...current.users, [login]: user }; }),
    async issueToken(login, kind) {
      const fineGrained = kind && 'fineGrained' in kind ? kind.fineGrained : undefined;
      const scopes = kind && 'classic' in kind ? kind.classic : ['repo', 'read:org', 'gist'];
      const token = fakeGitHubToken(fineGrained ? 'github_pat' : kind ? 'ghp' : 'gho');
      await update((current) => { current.tokens = [...(current.tokens ?? []), { token, user: login, ...(fineGrained ? { fineGrained } : { scopes }) }]; });
      return token;
    },
    move: (from, to) => update((current) => { current.moved = { ...current.moved, [from]: to }; }),
    setFork: (owner, repo) => update((current) => { current.forks = [...(current.forks ?? []), `${owner}/${repo}`]; }),
    revokeToken: (token) => update((current) => {
      for (const candidate of current.tokens ?? []) if (candidate.token === token) candidate.revoked = true;
    }),
    async token(token) {
      const current = JSON.parse(await fs.readFile(statePath, 'utf8')) as FakeGitHubState;
      return current.tokens?.find((candidate) => candidate.token === token);
    },
    serveGit: (options = {}) => serveGit(hostRoot, statePath, options, rootDir),
    failQueries: (match, count) => update((current) => { current.failingQueries = { match, count }; }),
    serveApi: () => serveApi(statePath, hostRoot, lock)
  };
}

/** Writes the state whole, so a reader (its servers, a test) never reads it half written. */
async function writeStateFile(statePath: string, state: FakeGitHubState): Promise<void> {
  const temporary = `${statePath}.${randomBytes(6).toString('hex')}`;
  await fs.writeFile(temporary, JSON.stringify(state), 'utf8');
  await fs.rename(temporary, statePath);
}

/** One at a time: whatever runs in it reads the fake's state and writes it whole. */
class StateLock {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.tail.then(work, work);
    this.tail = turn.catch(() => undefined);
    return turn;
  }
}

async function serveApi(statePath: string, hostRoot: string, lock: StateLock): Promise<FakeGitHubApi> {
  const requests: FakeGitHubApiRequest[] = [];
  const read = () => JSON.parse(readFileSync(statePath, 'utf8')) as FakeGitHubState;
  const save = (state: FakeGitHubState) => writeStateFile(statePath, state);
  // One request at a time, and none while the fake is changed from outside: each reads the state,
  // changes it and writes it whole, so two at once would lose one's change.
  const server = http.createServer((request, response) => {
    void lock.run(() => handle(request, response)).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: error instanceof Error ? error.message : String(error) }));
    });
  });
  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake-github.invalid');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = !text ? {} : (request.headers['content-type'] ?? '').includes('json')
      ? JSON.parse(text) as Record<string, unknown> : Object.fromEntries(new URLSearchParams(text));
    const sent = /^(?:Bearer|token)\s+(\S+)$/iu.exec(request.headers.authorization ?? '')?.[1];
    const record: FakeGitHubApiRequest = { method: request.method ?? 'GET', path: url.pathname + url.search, ...(text ? { body } : {}), status: 0, ...(sent ? { token: sent } : {}) };
    requests.push(record);
    const answer = (status: number, value?: unknown, headers: http.OutgoingHttpHeaders = {}) => {
      record.status = status;
      response.writeHead(status, { ...(value === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    const state = read();
    const bearer = /^(?:Bearer|token)\s+(\S+)$/iu.exec(request.headers.authorization ?? '')?.[1];
    const tokenOf = () => state.tokens?.find((candidate) => candidate.token === bearer && !candidate.revoked);
    const route = `${request.method} ${url.pathname}`;
    // Whose the token is, with a classic token's scopes, which GitHub names for no fine-grained one.
    if (route === 'GET /api/user') {
      const token = tokenOf();
      const user = token && state.users?.[token.user];
      if (!token || !user) return answer(401, { message: 'Bad credentials' });
      return answer(200, { login: token.user, id: user.id, name: user.name ?? null }, token.scopes ? { 'x-oauth-scopes': token.scopes.join(', ') } : {});
    }
    // The pull request calls Task Monki makes, with the token it was lent.
    if (route === 'POST /api/graphql' || /^POST \/api\/repos\/[^/]+\/[^/]+\/pulls$/u.test(route)) {
      const token = tokenOf();
      if (!token) return answer(401, { message: 'Bad credentials' });
      fakePulls.followHeads(state, hostRoot, execFileSync, path);
      await save(state);
      if (route === 'POST /api/graphql') {
        const failing = state.failingQueries;
        if (failing && failing.count > 0 && String(body.query ?? '').includes(failing.match)) {
          failing.count -= 1;
          await save(state);
          return answer(200, { data: null, errors: [{ message: 'Something went wrong while executing your query.' }] });
        }
        const value = graphql(state, token, String(body.query ?? ''), (body.variables ?? {}) as Record<string, unknown>);
        // A mutation changed the state.
        await save(state);
        return answer(200, value);
      }
      const [, , , owner, repo] = url.pathname.split('/') as [string, string, string, string, string];
      if (!fakeGitHubAccess(state, token, `${owner}/${repo}`, 'pull_requests', 'write')) return answer(403, { message: 'Resource not accessible by personal access token' });
      const head = String(body.head ?? '');
      const branch = head.includes(':') ? head.split(':')[1]! : head;
      const headOwner = head.includes(':') ? head.split(':')[0]! : owner;
      const headSha = (() => {
        try {
          return execFileSync('git', ['--git-dir', path.join(hostRoot, headOwner, `${repo}.git`), 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { encoding: 'utf8' }).trim();
        } catch {
          return undefined;
        }
      })();
      if (!headSha) return answer(422, { message: 'Validation Failed', errors: [{ field: 'head', code: 'invalid' }] });
      const number = Math.max(0, ...state.items.filter((item) => item.owner === owner && item.repo === repo).map((item) => item.number)) + 1;
      const item: FakeGitHubItem = {
        owner, repo, number, kind: 'PULL_REQUEST', title: String(body.title ?? ''), body: String(body.body ?? ''), isDraft: body.draft === true,
        headRefName: branch, headRefOid: headSha, baseRefName: String(body.base ?? 'main'), headRepository: `${headOwner}/${repo}`, isCrossRepository: headOwner !== owner,
        author: token.user
      };
      state.items.push(item);
      await save(state);
      return answer(201, { number, html_url: fakePulls.itemUrl(item), draft: item.isDraft, head: { ref: branch, sha: headSha }, base: { ref: item.baseRefName } });
    }
    // A repository itself, by its name or, as a redirect from an old name says it, by its id.
    const itself = /^GET \/api\/(?:repos\/([^/]+\/[^/]+)|repositories\/(.+))$/u.exec(route);
    if (itself) {
      const token = tokenOf();
      if (!token) return answer(401, { message: 'Bad credentials' });
      const name = itself[1] ?? Buffer.from(itself[2]!, 'hex').toString();
      const moved = state.moved?.[name];
      if (moved) return answer(301, { message: 'Moved Permanently' }, { location: `http://${request.headers.host}/api/repositories/${Buffer.from(moved).toString('hex')}` });
      if (!fakeGitHubAccess(state, token, name, 'contents', 'read')) return answer(404, { message: 'Not Found' });
      return answer(200, { full_name: name, fork: Boolean(state.forks?.includes(name)) });
    }
    // The steps on a pull request, and the reads of a failed job's log.
    const repoRoute = /^(GET|PUT|POST|DELETE) \/api\/repos\/([^/]+)\/([^/]+)\/(.+)$/u.exec(route);
    if (repoRoute && repoRoute[4] !== 'pulls') {
      const token = tokenOf();
      if (!token) return answer(401, { message: 'Bad credentials' });
      const [, method, owner, repo, rest] = repoRoute as unknown as [string, string, string, string, string];
      const permission: FakeGitHubPermission = /^actions\//u.test(rest) ? 'actions'
        : /requested_reviewers|\/files$|^issues\/|^collaborators\//u.test(rest) ? 'pull_requests' : 'contents';
      if (!fakeGitHubAccess(state, token, `${owner}/${repo}`, permission, method === 'GET' ? 'read' : 'write')) {
        return answer(403, { message: 'Resource not accessible by personal access token' });
      }
      fakePulls.followHeads(state, hostRoot, execFileSync, path);
      const pull = /^(?:pulls|issues)\/(\d+)\/(merge|requested_reviewers|comments|files)$/u.exec(rest);
      const item = pull && state.items.find((candidate) => candidate.kind === 'PULL_REQUEST' && candidate.owner === owner && candidate.repo === repo && candidate.number === Number(pull[1]));
      if (pull && !item) return answer(404, { message: 'Not Found' });
      const actor = token.user;
      if (item && pull![2] === 'files' && method === 'GET') {
        const [page, size] = [Number(url.searchParams.get('page') ?? 1), Number(url.searchParams.get('per_page') ?? 30)];
        const files = changedInGit(path.join(hostRoot, owner, `${repo}.git`), item.baseRefOid ?? item.baseRefName ?? 'main', `refs/pull/${item.number}/head`);
        return answer(200, files.slice((page - 1) * size, page * size).map(({ path: filename, oldPath, status, ...file }) => ({
          filename, status: status === 'deleted' ? 'removed' : status, ...(oldPath ? { previous_filename: oldPath } : {}), changes: file.additions + file.deletions, ...file
        })));
      }
      // A person who may not push may not merge.
      if (item && pull![2] === 'merge' && method === 'PUT' && ['read', 'triage', 'none'].includes(item.roles?.[actor] ?? 'write')) {
        return answer(403, { message: 'Must have push access to this repository.' });
      }
      if (item && pull![2] === 'merge' && method === 'PUT') {
        if ((item.state ?? 'OPEN') !== 'OPEN') return answer(405, { message: 'Pull Request is not mergeable' });
        if (item.isDraft) return answer(405, { message: 'Pull Request is still a draft' });
        if (item.sides?.collide) return answer(405, { message: 'Pull Request has merge conflicts' });
        if (item.mergeRefusal) return answer(405, { message: item.mergeRefusal });
        if (body.sha !== item.headRefOid) return answer(409, { message: 'Head branch was modified. Review and try the merge again.' });
        item.state = 'MERGED';
        item.mergedWith = String(body.merge_method ?? 'merge');
        item.mergedBy = actor;
        item.mergedAt = new Date().toISOString();
        await save(state);
        return answer(200, { sha: item.headRefOid, merged: true, message: 'Pull Request successfully merged' });
      }
      if (item && pull![2] === 'requested_reviewers' && method === 'POST') {
        item.reviewRequests = [...new Set([...(item.reviewRequests ?? []), ...((body.reviewers as string[] | undefined) ?? [])])];
        await save(state);
        return answer(201, { number: item.number });
      }
      if (item && pull![2] === 'comments' && method === 'POST') {
        item.comments = [...(item.comments ?? []), { author: actor, body: String(body.body ?? ''), createdAt: new Date().toISOString() }];
        await save(state);
        return answer(201, { id: item.comments.length });
      }
      // A person's role on the repository, as the pull requests there name it.
      const collaborator = /^collaborators\/([^/]+)\/permission$/u.exec(rest);
      if (collaborator && method === 'GET') {
        const login = decodeURIComponent(collaborator[1]!);
        const named = state.items.find((candidate) => candidate.owner === owner && candidate.repo === repo && candidate.roles?.[login] !== undefined);
        const role = named?.roles?.[login] ?? 'write';
        const permission = role === 'maintain' ? 'write' : role === 'triage' ? 'read' : role;
        return answer(200, { permission, role_name: role, user: { login } });
      }
      const ref = /^git\/refs\/heads\/(.+)$/u.exec(rest);
      if (ref && method === 'DELETE') {
        const gitDir = path.join(hostRoot, owner, `${repo}.git`);
        try {
          execFileSync('git', ['--git-dir', gitDir, 'update-ref', '-d', `refs/heads/${decodeURIComponent(ref[1]!)}`], { stdio: 'ignore' });
        } catch {
          return answer(422, { message: 'Reference does not exist' });
        }
        return answer(204);
      }
      const rerun = /^actions\/runs\/(\d+)\/rerun-failed-jobs$/u.exec(rest);
      if (rerun && method === 'POST') {
        const item = state.items.find((candidate) => candidate.owner === owner && candidate.repo === repo && (candidate.checks ?? []).some((check) => check.link?.includes(`/actions/runs/${rerun[1]}/`)));
        if (item) item.reruns = [...(item.reruns ?? []), Number(rerun[1])];
        await save(state);
        return answer(201);
      }
      // As GitHub: a job's log is a redirect to a short-lived address that takes no token.
      const job = /^actions\/jobs\/(\d+)\/logs$/u.exec(rest);
      if (job && method === 'GET') {
        const log = state.items.find((candidate) => candidate.owner === owner && candidate.repo === repo && candidate.jobLogs?.[job[1]!] !== undefined);
        if (!log) return answer(404, { message: 'Not Found' });
        const port = (server.address() as { port: number }).port;
        return answer(302, undefined, { location: `http://127.0.0.1:${port}/logs/${owner}/${repo}/${job[1]}?sig=fake` });
      }
      return answer(404, { message: 'Not Found' });
    }
    const download = /^GET \/logs\/([^/]+)\/([^/]+)\/(\d+)$/u.exec(route);
    if (download) {
      const log = state.items.find((candidate) => candidate.owner === download[1] && candidate.repo === download[2] && candidate.jobLogs?.[download[3]!] !== undefined);
      if (!log) return answer(404, { message: 'Not Found' });
      record.status = 200;
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(log.jobLogs![download[3]!]);
      return;
    }
    return answer(404, { message: 'Not Found' });
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    apiUrl: `http://127.0.0.1:${port}/api`,
    requests: () => requests.map((request) => ({ ...request })),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}

/**
 * GitHub's refusal of a whole read one of whose parts the token may not read: a field needs its
 * type's permission. Undefined when the token may read all of it.
 */
function unreadable(state: FakeGitHubState, token: FakeGitHubToken, repository: string, query: string): unknown {
  const permission = /\bissues\(|\.\.\. on Issue\b/u.test(query) ? 'issues' : 'pull_requests';
  return !fakeGitHubAccess(state, token, repository, permission, 'read') ? { data: null, errors: [{ type: 'FORBIDDEN', path: [permission], message: 'Resource not accessible by personal access token' }] } : undefined;
}

/**
 * The GraphQL reads Task Monki makes, as GitHub answers them: a pull request and its checks, the
 * open pull requests of a branch, and a pull request's review feedback. A token that may not read
 * the repository's pull requests is refused as GitHub refuses it.
 */
function graphql(shared: FakeGitHubState, token: FakeGitHubToken, query: string, variables: Record<string, unknown>): unknown {
  // Whoever asks is the viewer.
  const state: FakeGitHubState = { ...shared, viewer: token.user };
  if (/^\s*mutation/u.test(query)) return graphqlMutation(state, token, query, variables);
  const searched = typeof variables.q === 'string' ? /\brepo:(\S+)/u.exec(variables.q)?.[1] : undefined;
  const named = searched ?? `${String(variables.owner ?? '')}/${String(variables.name ?? '')}`;
  if (state.repositoryIds?.[named]) {
    const refused = unreadable(state, token, named, query);
    if (refused) return refused;
  }
  const work = remoteWork(state, token, query, variables);
  if (work) return work;
  const owner = String(variables.owner ?? '');
  const name = String(variables.name ?? '');
  if (!state.repositoryIds?.[`${owner}/${name}`]) {
    return { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${owner}/${name}'.` }] };
  }
  if (!fakeGitHubAccess(state, token, `${owner}/${name}`, 'pull_requests', 'read')) {
    return { data: { repository: null }, errors: [{ type: 'FORBIDDEN', path: ['repository'], message: 'Resource not accessible by personal access token' }] };
  }
  const pulls = state.items.filter((item) => item.kind === 'PULL_REQUEST' && item.owner.toLowerCase() === owner.toLowerCase() && item.repo.toLowerCase() === name.toLowerCase());
  const node = (item: FakeGitHubItem) => {
    const { statusCheckRollup: _rollup, ...view } = fakePulls.prView(item);
    // Checks as GraphQL nests them: the head commit's rollup, its check runs in their suites.
    const contexts = (item.checks ?? []).map((check) => {
      const { workflowName, ...run } = fakePulls.checkRun(check);
      return check.status ? run : { ...run, checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: workflowName } } } };
    });
    const states = (item.checks ?? []).map((check) => check.bucket);
    const verdict = states.includes('fail') || states.includes('cancel') ? 'FAILURE' : states.includes('pending') ? 'PENDING' : 'SUCCESS';
    // As GitHub: a token that may not read checks gets the rollup's verdict, and each check run null with an error of its own.
    const hidden = !fakeGitHubAccess(state, token, `${owner}/${name}`, 'checks', 'read');
    const nodes = contexts.map((context) => (hidden && context.__typename === 'CheckRun' ? null : context));
    return { ...view, commits: { nodes: [{ commit: { statusCheckRollup: contexts.length ? { state: verdict, contexts: { nodes } } : null } }] } };
  };
  /** The errors GitHub answers beside a pull request's null check runs. */
  const refusedChecks = (at: Array<string | number>, shown: ReturnType<typeof node>) => (shown.commits.nodes[0]!.commit.statusCheckRollup?.contexts.nodes ?? [])
    .flatMap((context, index) => (context === null ? [{ type: 'FORBIDDEN', path: [...at, 'commits', 'nodes', 0, 'commit', 'statusCheckRollup', 'contexts', 'nodes', index], message: 'Resource not accessible by personal access token' }] : []));
  const answered = (data: unknown, errors: unknown[]) => ({ data, ...(errors.length ? { errors } : {}) });
  if (/\{ isFork \}/u.test(query)) return { data: { repository: { isFork: Boolean(state.forks?.includes(`${owner}/${name}`)) } } };
  if (/pullRequest\(number: \$number\) \{ id \}/u.test(query)) {
    const item = pulls.find((candidate) => candidate.number === Number(variables.number));
    return { data: { repository: { pullRequest: item ? { id: `PR_${item.owner}_${item.repo}_${item.number}` } : null } } };
  }
  if (query.includes('checkSuites')) {
    const item = pulls.find((candidate) => candidate.number === Number(variables.number));
    if (!item) return { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'], message: 'Could not resolve to a PullRequest.' }] };
    return fakePulls.checkSuites(item);
  }
  if (query.includes('squashMergeAllowed')) {
    const item = pulls.find((candidate) => candidate.number === Number(variables.number));
    // Every method is allowed, merge commits by default.
    return { data: { repository: {
      mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, deleteBranchOnMerge: false, viewerDefaultMergeMethod: 'MERGE',
      defaultBranchRef: { name: 'main' },
      pullRequest: item ? {
        headRefName: item.headRefName, baseRefName: item.baseRefName ?? 'main', isCrossRepository: Boolean(item.isCrossRepository),
        headRefOid: item.headRefOid, isDraft: Boolean(item.isDraft), mergeable: item.sides?.collide ? 'CONFLICTING' : 'MERGEABLE',
        mergeStateStatus: item.mergeStateStatus ?? (item.isDraft ? 'DRAFT' : item.sides?.collide ? 'DIRTY' : 'CLEAN'), reviewDecision: item.reviewDecision ?? null
      } : null
    } } };
  }
  if (query.includes('reviewThreads')) {
    const item = pulls.find((candidate) => candidate.number === Number(variables.number));
    if (!item) return { data: { viewer: { login: state.viewer }, repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'], message: 'Could not resolve to a PullRequest.' }] };
    return fakePulls.prFeedback(state, item, typeof variables.after === 'string' ? variables.after : undefined);
  }
  if (query.includes('query OpenPullRequests')) {
    const nodes = pulls.filter((item) => (item.state ?? 'OPEN') === 'OPEN' && item.headRefName === variables.head).slice(0, 10).map(node);
    return answered({ repository: { pullRequests: { nodes } } }, nodes.flatMap((shown, index) => refusedChecks(['repository', 'pullRequests', 'nodes', index], shown)));
  }
  if (query.includes('query PullRequestStatus')) {
    const item = pulls.find((candidate) => candidate.number === Number(variables.number));
    if (!item) return { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'], message: 'Could not resolve to a PullRequest.' }] };
    const shown = node(item);
    return answered({ repository: { pullRequest: shown } }, refusedChecks(['repository', 'pullRequest'], shown));
  }
  return { errors: [{ message: 'The fake does not answer this query.' }] };
}

/**
 * What Task Monki reads of a repository's issues and pull requests: a search, one item, or a page
 * of open ones, as GitHub's API answers them, each needing its kind's permission. Undefined for any
 * other query.
 */
function remoteWork(state: FakeGitHubState, token: FakeGitHubToken, query: string, variables: Record<string, unknown>): unknown {
  const listing = /\b(issues|pullRequests)\(first:/u.exec(query);
  if (!query.includes('search(') && !query.includes('issueOrPullRequest') && !listing) return undefined;
  const forbidden = { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] };
  const permission = (kind: FakeGitHubItem['kind']) => (kind === 'ISSUE' ? 'issues' : 'pull_requests');
  const node = (item: FakeGitHubItem) => ({
    __typename: item.kind === 'ISSUE' ? 'Issue' : 'PullRequest',
    number: item.number, title: item.title, url: `https://github.com/${item.owner}/${item.repo}/${item.kind === 'ISSUE' ? 'issues' : 'pull'}/${item.number}`,
    body: item.body ?? '', state: item.state === 'MERGED' ? 'MERGED' : item.state ?? 'OPEN', merged: item.state === 'MERGED',
    updatedAt: item.updatedAt ?? '2026-10-01T00:00:00Z', author: { login: item.author ?? 'someone' },
    labels: { nodes: (item.labels ?? []).map((name) => ({ name })) },
    comments: { totalCount: (item.comments ?? []).length, nodes: (item.comments ?? []).map((comment) => ({ author: { login: comment.author }, body: comment.body, createdAt: comment.createdAt })) },
    isDraft: Boolean(item.isDraft), headRefName: item.headRefName, headRefOid: item.headRefOid,
    baseRefName: item.baseRefName, baseRefOid: item.baseRefOid, isCrossRepository: Boolean(item.isCrossRepository),
    headRepository: item.headRepository ? { nameWithOwner: item.headRepository } : null,
    repository: { nameWithOwner: `${item.owner}/${item.repo}` },
    reviewDecision: item.reviewDecision ?? null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }
  });
  const open = (item: FakeGitHubItem) => (item.state ?? 'OPEN') === 'OPEN';
  if (query.includes('search(')) {
    const q = String(variables.q ?? '');
    const kind = q.includes('is:pr') ? 'PULL_REQUEST' : 'ISSUE';
    const repository = /repo:(\S+)/u.exec(q)?.[1] ?? '';
    if (!fakeGitHubAccess(state, token, repository, permission(kind), 'read')) return forbidden;
    const words = q.replace(/\S+:\S+/gu, '').trim().toLowerCase();
    return { data: { search: { nodes: state.items.filter((item) => item.kind === kind && `${item.owner}/${item.repo}`.toLowerCase() === repository.toLowerCase()
      && open(item) && item.title.toLowerCase().includes(words)).map(node) } } };
  }
  const owner = String(variables.owner ?? '');
  const name = String(variables.name ?? '');
  const kind = listing ? (listing[1] === 'issues' ? 'ISSUE' : 'PULL_REQUEST') : query.includes('... on Issue') ? 'ISSUE' : 'PULL_REQUEST';
  if (!state.repositoryIds?.[`${owner}/${name}`]) {
    return { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${owner}/${name}'.` }] };
  }
  if (!fakeGitHubAccess(state, token, `${owner}/${name}`, permission(kind), 'read')) return forbidden;
  const items = state.items.filter((item) => item.owner.toLowerCase() === owner.toLowerCase() && item.repo.toLowerCase() === name.toLowerCase());
  if (listing) return { data: { repository: { [listing[1]!]: { nodes: items.filter((item) => item.kind === kind && open(item)).map(node) } } } };
  const item = items.find((candidate) => candidate.number === Number(variables.number));
  if (!item) return { data: { repository: { issueOrPullRequest: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'issueOrPullRequest'], message: 'Could not resolve to an issue or pull request.' }] };
  return { data: { repository: { issueOrPullRequest: node(item) } } };
}

/**
 * The mutations Task Monki makes on what GitHub names by node id: marking a pull request ready,
 * replying on a review thread, resolving or reopening one. The node's repository decides the
 * access, as on GitHub.
 */
function graphqlMutation(state: FakeGitHubState, token: FakeGitHubToken, query: string, variables: Record<string, unknown>): unknown {
  const actor = token.user;
  const notFound = (id: unknown) => ({ data: null, errors: [{ type: 'NOT_FOUND', path: ['node'], message: `Could not resolve to a node with the global id of '${String(id)}'.` }] });
  const allowed = (item: FakeGitHubItem) => fakeGitHubAccess(state, token, `${item.owner}/${item.repo}`, 'pull_requests', 'write');
  const forbidden = { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] };
  if (query.includes('markPullRequestReadyForReview')) {
    const item = state.items.find((candidate) => `PR_${candidate.owner}_${candidate.repo}_${candidate.number}` === variables.pullRequestId);
    if (!item) return notFound(variables.pullRequestId);
    if (!allowed(item)) return forbidden;
    item.isDraft = false;
    return { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } };
  }
  for (const item of state.items) {
    const thread = (item.reviewThreads ?? []).find((candidate) => candidate.id === variables.threadId);
    if (!thread) continue;
    if (!allowed(item)) return forbidden;
    if (query.includes('addPullRequestReviewThreadReply')) {
      thread.comments.push({ author: actor, body: String(variables.body ?? ''), createdAt: new Date().toISOString() });
      return { data: { addPullRequestReviewThreadReply: { comment: { id: `PRRC_${thread.comments.length}` } } } };
    }
    thread.resolved = !query.includes('unresolveReviewThread');
    return { data: { [thread.resolved ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: thread.id, isResolved: thread.resolved } } } };
  }
  return notFound(variables.threadId ?? variables.pullRequestId);
}

/** Git's smart HTTP over the hosted repositories, through `git http-backend`, with GitHub's token rules. */
async function serveGit(hostRoot: string, statePath: string, options: FakeGitServeOptions, rootDir: string): Promise<FakeGitServer> {
  const requests: FakeGitRequest[] = [];
  const listener = (request: http.IncomingMessage, response: http.ServerResponse) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500);
      response.end(error instanceof Error ? error.message : String(error));
    });
  };
  const certificate = options.tls ? await hostCertificate(rootDir, 'github.com') : undefined;
  const server = certificate ? https.createServer({ key: certificate.key, cert: certificate.cert }, listener) : http.createServer(listener);
  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake-github.invalid');
    const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/u.exec(url.pathname);
    const service = match?.[3] === 'info/refs' ? url.searchParams.get('service') : match?.[3];
    if (!match || (service !== 'git-upload-pack' && service !== 'git-receive-pack')) {
      response.writeHead(404).end('Not Found');
      return;
    }
    const [, owner, repo, route] = match as unknown as [string, string, string, string];
    const repository = `${owner}/${repo}`;
    const token = basicCredentials(request.headers.authorization)?.password;
    const record: FakeGitRequest = { repository, service, ...(token ? { token } : {}), status: 0 };
    requests.push(record);
    const answer = (status: number, text: string, headers: http.OutgoingHttpHeaders = {}) => {
      record.status = status;
      response.writeHead(status, headers).end(text);
    };
    if (!token && service === 'git-upload-pack' && options.publicRepositories?.includes(repository)) {
      // A public repository is read without a token, as on GitHub.
      record.status = await runGitBackend(request, response, hostRoot, `/${owner}/${repo}.git/${route}`, url.search.slice(1));
      return;
    }
    if (!token) return answer(401, 'Authentication required', { 'WWW-Authenticate': 'Basic realm="GitHub"' });
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as FakeGitHubState;
    const grant = state.tokens?.find((candidate) => candidate.token === token);
    if (!grant || grant.revoked) return answer(401, 'Bad credentials', { 'WWW-Authenticate': 'Basic realm="GitHub"' });
    if (!fakeGitHubAccess(state, grant, repository, 'contents', service === 'git-receive-pack' ? 'write' : 'read')) {
      return answer(403, `Permission to ${repository}.git denied.`);
    }
    const gitDir = path.join(hostRoot, owner, `${repo}.git`);
    if (!(await fs.stat(gitDir).catch(() => undefined))?.isDirectory()) return answer(404, 'Repository not found.');
    if (service === 'git-receive-pack' && route !== 'info/refs') {
      await options.holdPush?.(new Promise((resolve) => { response.once('close', () => resolve()); }));
      if (response.destroyed) return;
    }
    record.status = await runGitBackend(request, response, hostRoot, `/${owner}/${repo}.git/${route}`, url.search.slice(1));
  }
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const standard = Boolean(certificate) && port === 443;
  return {
    url: (owner, repo) => standard ? `https://github.com/${owner}/${repo}.git`
      : certificate ? `https://github.com:${port}/${owner}/${repo}.git` : `http://127.0.0.1:${port}/${owner}/${repo}.git`,
    gitConfig: certificate && !standard ? [['http.curloptResolve', `github.com:${port}:127.0.0.1`], ['http.sslCAInfo', certificate.path]] : [],
    ...(certificate ? { certificate: certificate.cert.toString('utf8') } : {}),
    requests: () => requests.map((request) => ({ ...request })),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    })
  };
}

/** What `to` changes since it left `from`, in a hosted repository: one entry for each file, with its lines from the first hunk on. */
export function changedInGit(gitDir: string, from: string, to: string): Array<{ path: string; oldPath?: string; status: string; additions: number; deletions: number; patch?: string }> {
  const diff = execFileSync('git', ['--git-dir', gitDir, 'diff', '--no-color', '--find-renames', `${from}...${to}`], { encoding: 'utf8' });
  const parts = diff.split(/^diff --git /mu).slice(1);
  return inspectGitDiffEvidence(diff).files.map(({ path: name, oldPath, status, additions, deletions }, index) => {
    const lines = parts[index]!.indexOf('\n@@');
    return { path: name, ...(status === 'renamed' && oldPath ? { oldPath } : {}), status, additions, deletions, ...(lines < 0 ? {} : { patch: parts[index]!.slice(lines + 1).trimEnd() }) };
  });
}

/** A certificate for `host` (`github.com`, `gitlab.com`) of a fake's own, made once with the machine's openssl. */
export async function hostCertificate(rootDir: string, host: string): Promise<{ key: Buffer; cert: Buffer; path: string }> {
  const directory = path.join(rootDir, `fake-${host}-tls`);
  const keyPath = path.join(directory, 'key.pem');
  const certPath = path.join(directory, 'cert.pem');
  if (!(await fs.stat(certPath).catch(() => undefined))) {
    await fs.mkdir(directory, { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '2',
      '-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`], { stdio: 'ignore' });
  }
  return { key: await fs.readFile(keyPath), cert: await fs.readFile(certPath), path: certPath };
}

/** One request through `git http-backend` (CGI); resolves with the status it answered. */
export function runGitBackend(request: http.IncomingMessage, response: http.ServerResponse, root: string, pathInfo: string, query: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const header = (name: string) => request.headers[name] as string | undefined;
    const backend = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? root,
        GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: pathInfo, QUERY_STRING: query,
        REQUEST_METHOD: request.method ?? 'GET', REMOTE_USER: 'fake-github', REMOTE_ADDR: '127.0.0.1',
        CONTENT_TYPE: header('content-type') ?? '',
        ...(header('content-length') ? { CONTENT_LENGTH: header('content-length') } : {}),
        ...(header('content-encoding') ? { HTTP_CONTENT_ENCODING: header('content-encoding') } : {}),
        ...(header('git-protocol') ? { HTTP_GIT_PROTOCOL: header('git-protocol') } : {}),
        // The hosted repositories may be another user's.
        GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'http.receivepack', GIT_CONFIG_VALUE_0: 'true',
        GIT_CONFIG_KEY_1: 'safe.directory', GIT_CONFIG_VALUE_1: '*'
      },
      stdio: ['pipe', 'pipe', 'inherit']
    });
    request.pipe(backend.stdin);
    let head = Buffer.alloc(0);
    let status = 200;
    let started = false;
    backend.stdout.on('data', (chunk: Buffer) => {
      if (started) {
        response.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString('latin1').split('\r\n')) {
        const split = line.indexOf(':');
        const name = line.slice(0, split).trim();
        const value = line.slice(split + 1).trim();
        if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10);
        else headers[name] = value;
      }
      response.writeHead(status, headers);
      started = true;
      response.write(head.subarray(end + 4));
    });
    backend.once('error', reject);
    backend.once('close', () => {
      if (!started) response.writeHead(502);
      response.end();
      resolve(started ? status : 502);
    });
  });
}

/** The user name and password of a Basic authorization: where Git sends a token. */
export function basicCredentials(authorization: string | undefined): { username: string; password: string } | undefined {
  const encoded = /^Basic\s+(\S+)$/iu.exec(authorization ?? '')?.[1];
  if (!encoded) return undefined;
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const split = decoded.indexOf(':');
  return split >= 0 && decoded.slice(split + 1) ? { username: decoded.slice(0, split), password: decoded.slice(split + 1) } : undefined;
}
