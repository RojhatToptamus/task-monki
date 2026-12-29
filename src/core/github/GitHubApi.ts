import { gitHostRefusalWords, redactGitHostTokens, type GitHostCondition } from '../../shared/gitHost';
import { currentGitHostCredential, hostRefusedCredential, lentFor, unlentWords, type GitHostCredential } from '../githost/GitHostLender';
import { boundedText } from '../remote/boundedResponse';
import { RemoteWorkError } from '../remote/RemoteWorkError';
import { GITHUB_ENDPOINTS, isGitHubToken } from './gitHubAccount';

/**
 * GitHub's REST and GraphQL APIs, called from this process with the token of the operation under
 * way, on every host: Task Monki reaches GitHub only here, never through gh. Every GitHub
 * call of a pull request is made here, from opening and reading one to each step on it and a failed
 * job's log: the token stays in this process's memory, never in a child's environment or
 * command line, where a process of the same user (a preview) could read it. Each call names its
 * repository, and goes ahead only while the loan is for that very repository; it is sent only to
 * GitHub's API.
 */
export interface GitHubApiRepository {
  owner: string;
  name: string;
}

let apiUrl = GITHUB_ENDPOINTS.apiUrl;

/** Where GitHub's API is: github.com's, or a stand-in's in development and tests. */
export function configureGitHubApi(url: string): void {
  apiUrl = url.replace(/\/+$/u, '');
}

/** A GitHub loan's credential: the person's token, which Git sends as GitHub CLI does (`x-access-token`). */
export function gitHubLoanCredential(input: {
  token: string;
  repository: { owner: string; name: string };
  urls: readonly string[];
  login?: string;
}): GitHostCredential {
  if (!isGitHubToken(input.token)) throw new Error('The GitHub token is not one Task Monki can pass on.');
  return { ...input, host: GITHUB_HOST, username: 'x-access-token' };
}

/** The host GitHub's repositories and loans name, wherever its API is. */
const GITHUB_HOST = 'github.com';

const CHECKS = `statusCheckRollup { state contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { event workflow { name } } } }
    ... on StatusContext { context state targetUrl createdAt description }
  } } }`;

/** A pull request's fields as `gh pr view --json` names them, which the delivery reads. */
const PULL_REQUEST_FIELDS = `
  number url state isDraft mergedAt reviewDecision headRefOid headRefName baseRefName mergeable mergeStateStatus title mergedBy { login }
  isCrossRepository headRepository { name } headRepositoryOwner { login }
  commits(last: 1) { nodes { commit { ${CHECKS} } } }`;

export const PULL_REQUEST_STATUS_QUERY = `query PullRequestStatus($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PULL_REQUEST_FIELDS} } }
}`;

export const OPEN_PULL_REQUESTS_QUERY = `query OpenPullRequests($owner: String!, $name: String!, $head: String!) {
  repository(owner: $owner, name: $name) { pullRequests(states: OPEN, headRefName: $head, first: 10) { nodes { ${PULL_REQUEST_FIELDS} } } }
}`;

export const COMMIT_CHECKS_QUERY = `query CommitChecks($owner: String!, $name: String!, $commit: String!) {
  repository(owner: $owner, name: $name) { object(expression: $commit) { ... on Commit { oid ${CHECKS} } } }
}`;

export const OPEN_ISSUES_QUERY = `query CountIssues($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { issues(states: OPEN) { totalCount } }
}`;

export const LABELED_ISSUES_QUERY = `query CountIssues($owner: String!, $name: String!, $label: String!) {
  repository(owner: $owner, name: $name) { issues(states: OPEN, labels: [$label]) { totalCount } }
}`;

export class GitHubApi {
  constructor(private readonly options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {}

  /** A REST call on the repository, `route` below `repos/<owner>/<name>/`. */
  async rest<T>(repository: GitHubApiRepository, method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body?: unknown): Promise<T> {
    return await this.call(repository, method, restPath(repository, route), body) as T;
  }

  /**
   * Whether the repository is a fork, or the name it has now where GitHub sends its old one elsewhere: Git
   * and every other call go only to the address they were lent for, and would fail there without a word.
   */
  async about(repository: GitHubApiRepository): Promise<{ fork: boolean } | { movedTo: string }> {
    const token = grantedToken(repository);
    const read = (url: string) => this.request(url, { method: 'GET', headers: this.headers(token, false), redirect: 'manual' });
    const asked = await read(`${apiUrl}${restPath(repository, '').slice(0, -1)}`);
    const location = [301, 302, 307, 308].includes(asked.status) ? asked.headers.get('location') : null;
    const target = location ? new URL(location, apiUrl) : undefined;
    if (target && target.origin !== new URL(apiUrl).origin) throw new RemoteWorkError('FAILED', 'GitHub redirected to an address Task Monki does not follow.');
    const response = target ? await read(target.href) : asked;
    const refused = conditionError(response, repository);
    if (refused) throw refused;
    if (response.status === 404) throw new RemoteWorkError('NOT_FOUND', `Your GitHub access does not reach ${repository.owner}/${repository.name}.`);
    if (!response.ok) throw new RemoteWorkError('FAILED', `GitHub answered ${response.status}.`);
    const { fork, full_name: name } = JSON.parse(await boundedText(response, 'GitHub')) as { fork?: unknown; full_name?: unknown };
    return target && typeof name === 'string' ? { movedTo: name } : { fork: fork === true };
  }

  /**
   * A GraphQL query on the repository: `owner` and `name` are always the repository's own. A
   * number with no issue or pull request answers with its data, the item null, and a check run the
   * token may not read with that check run null.
   */
  async graphql<T>(repository: GitHubApiRepository, query: string, variables: Record<string, string | number> = {}): Promise<T> {
    return this.graphqlCall<T>(repository, query, { ...variables, owner: repository.owner, name: repository.name });
  }

  /**
   * A GraphQL mutation on what GitHub names by node id, such as a review thread the delivery read
   * on the repository's pull request, with the scope's grant for `repository`. Its variables are
   * its own: a mutation declares no repository.
   */
  async mutation<T>(repository: GitHubApiRepository, query: string, variables: Record<string, string>): Promise<T> {
    return this.graphqlCall<T>(repository, query, variables);
  }

  /**
   * A GraphQL search of the repository's issues or pull requests, with the scope's grant for
   * `repository`: its query names the repository (`repo:`), so it declares no repository variables.
   */
  async search<T>(repository: GitHubApiRepository, query: string, variables: Record<string, string>): Promise<T> {
    return this.graphqlCall<T>(repository, query, variables);
  }

  /**
   * The end of a file the repository's API serves by redirect, such as a job's log: at most
   * `maxBytes` of its last bytes, `cut` when there were more. The token goes to GitHub's API alone;
   * the address it redirects to, which carries its own short-lived signature, is fetched without
   * it, and must be https or the API's own origin (a test substitute's). Undefined when GitHub has
   * no such file.
   */
  async downloadTail(repository: GitHubApiRepository, route: string, maxBytes: number): Promise<{ text: string; cut: boolean } | undefined> {
    const token = grantedToken(repository);
    const api = apiUrl;
    let response = await this.request(`${api}${restPath(repository, route)}`, {
      method: 'GET', headers: this.headers(token, false), redirect: 'manual'
    });
    if (response.status === 404 || response.status === 410) return undefined;
    if (response.status === 301 || response.status === 302 || response.status === 303 || response.status === 307) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      const target = location ? safeUrl(location, api) : undefined;
      if (!target) throw new RemoteWorkError('FAILED', 'GitHub redirected to an address Task Monki does not follow.');
      response = await this.request(target, { method: 'GET', headers: { 'user-agent': 'task-monki' }, redirect: 'error' });
    }
    if (response.status >= 300) {
      throw conditionError(response, repository) ?? new RemoteWorkError(response.status === 404 ? 'NOT_FOUND' : 'FAILED', `GitHub answered ${response.status}.`);
    }
    return tailText(response, maxBytes);
  }

  private async graphqlCall<T>(repository: GitHubApiRepository, query: string, variables: Record<string, string | number>): Promise<T> {
    const answer = await this.call(repository, 'POST', '/graphql', { query, variables }) as {
      data?: T; errors?: Array<{ type?: unknown; path?: unknown; message?: unknown }>;
    };
    const errors = answer.errors ?? [];
    if (answer.data && errors.every((error) => Array.isArray(error.path) &&
      ((error.type === 'NOT_FOUND' && error.path.length > 1) || (error.type === 'FORBIDDEN' && namesCheckRun(error.path))))) return answer.data;
    if (errors.some((error) => error.type === 'NOT_FOUND')) {
      throw new RemoteWorkError('NOT_FOUND', `Your GitHub access does not reach ${repository.owner}/${repository.name}.`);
    }
    const refused = errors.find((error) => typeof error.message === 'string' && error.message);
    if (!refused) throw new RemoteWorkError('FAILED', 'GitHub returned an unreadable response.');
    // Where GitHub names the part it refused, so is it said: what a token was not given shows at once.
    const path = Array.isArray(refused.path) ? refused.path.filter((part) => typeof part === 'string').join('.') : '';
    const words = `GitHub refused${path ? ` ${path}` : ''}: ${redact(String(refused.message)).slice(0, 200)}`;
    throw new RemoteWorkError('FAILED', words);
  }

  private async call(repository: GitHubApiRepository, method: string, path: string, body: unknown): Promise<unknown> {
    const token = grantedToken(repository);
    const response = await this.request(`${apiUrl}${path}`, {
      method,
      headers: { ...this.headers(token, path === '/graphql'), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // The token goes to GitHub's API and nowhere a redirect points.
      redirect: 'error'
    });
    const text = await boundedText(response, 'GitHub');
    const refused = conditionError(response, repository);
    if (refused) throw refused;
    if (response.status >= 300) {
      const detail = (() => {
        try {
          const message = (JSON.parse(text) as { message?: unknown }).message;
          return typeof message === 'string' ? `: ${redact(message).slice(0, 200)}` : '';
        } catch {
          return '';
        }
      })();
      const words = `GitHub answered ${response.status}${detail}.`;
      throw new RemoteWorkError(response.status === 404 ? 'NOT_FOUND' : 'FAILED', words);
    }
    if (!text) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new RemoteWorkError('FAILED', 'GitHub returned an unreadable response.');
    }
  }

  private headers(token: string, graphql: boolean): Record<string, string> {
    return {
      // GitHub's merge state (`mergeStateStatus`) is a preview field of its GraphQL API.
      accept: graphql ? 'application/vnd.github.merge-info-preview+json' : 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'task-monki',
      authorization: `Bearer ${token}`
    };
  }

  /** A request, and reading its answer, end after the timeout. */
  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await (this.options.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000) });
    } catch (error) {
      throw new RemoteWorkError('FAILED', `Could not reach github.com: ${redact(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
    }
  }
}

/** Whether a GraphQL error's path ends at one check run: GitHub shows them to no fine-grained personal token. */
function namesCheckRun(path: readonly unknown[]): boolean {
  return typeof path.at(-1) === 'number' && path.at(-2) === 'nodes' && (path.at(-3) === 'contexts' || path.at(-3) === 'checkRuns' || path.at(-3) === 'checkSuites');
}

function restPath(repository: GitHubApiRepository, route: string): string {
  return `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/${route}`;
}

/** A redirect's target Task Monki follows without the token: https, or the API's own origin, as a test substitute serves one. */
function safeUrl(location: string, api: string): string | undefined {
  let target: URL;
  try {
    target = new URL(location, api);
  } catch {
    return undefined;
  }
  if (target.username || target.password) return undefined;
  return target.protocol === 'https:' || target.origin === new URL(api).origin ? target.toString() : undefined;
}

/**
 * The last `maxBytes` of a response, read as it streams, so a log of any size holds at most that
 * much; `cut` when there was more.
 */
async function tailText(response: Response, maxBytes: number): Promise<{ text: string; cut: boolean }> {
  if (!response.body) return { text: '', cut: false };
  const chunks: Buffer[] = [];
  let kept = 0;
  let cut = false;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.from(chunk));
    kept += chunk.byteLength;
    while (kept - chunks[0]!.byteLength >= maxBytes) {
      kept -= chunks.shift()!.byteLength;
      cut = true;
    }
  }
  const bytes = Buffer.concat(chunks);
  cut ||= bytes.byteLength > maxBytes;
  // A cut inside a character reads as one replacement character in the first line, which `boundCheckLog` drops.
  return { text: bytes.subarray(Math.max(0, bytes.byteLength - maxBytes)).toString('utf8'), cut };
}

/** The loan's token, when it was lent for `repository`; refused otherwise. */
function grantedToken(repository: GitHubApiRepository): string {
  const credential = currentGitHostCredential();
  const asked = `${repository.owner}/${repository.name}`;
  // None lent here: This computer's link is not connected, or its lender said why not.
  if (!credential) throw new RemoteWorkError('SIGNED_OUT', unlentWords('GITHUB', `${repository.owner}/${repository.name}`));
  const lent = lentFor(GITHUB_HOST, asked);
  if (!lent) throw new RemoteWorkError('OTHER_REPOSITORY', `The GitHub access lent is for ${credential.repository.owner}/${credential.repository.name}, not ${asked}.`);
  return lent.token;
}

/**
 * A refused call that names a condition, in its words, with GitHub's status and the condition: 401 is
 * a sign-in GitHub no longer takes, which keeps `SIGNED_OUT` and which the place that lent it hears
 * (`hostRefusedCredential`); a 403 with `X-GitHub-SSO` is single sign-on not authorized for the
 * organization. Any other refusal reads in GitHub's own words.
 */
function conditionError(response: Response, repository: GitHubApiRepository): RemoteWorkError | undefined {
  const condition: GitHostCondition | undefined = response.status === 401 ? 'EXPIRED'
    : response.status === 403 && response.headers.has('x-github-sso') ? 'SSO_REQUIRED' : undefined;
  if (!condition) return undefined;
  if (condition === 'EXPIRED') hostRefusedCredential();
  const words = gitHostRefusalWords({ condition }, { provider: 'GITHUB', owner: repository.owner, repository: repository.name });
  return new RemoteWorkError(condition === 'EXPIRED' ? 'SIGNED_OUT' : 'FAILED', words, { status: response.status, condition });
}

function redact(text: string): string {
  return redactGitHostTokens(text, '[token]');
}

export interface GraphQlCommit {
  oid?: string;
  statusCheckRollup?: { state?: string; contexts?: { nodes?: Array<GraphQlCheck | null> } } | null;
}

interface GraphQlPullRequest {
  [field: string]: unknown;
  commits?: { nodes?: Array<{ commit?: GraphQlCommit }> };
}

type GraphQlCheck = {
  __typename?: string;
  name?: string; status?: string; conclusion?: string | null; startedAt?: string; completedAt?: string | null; detailsUrl?: string | null;
  checkSuite?: { workflowRun?: { event?: string; workflow?: { name?: string } } | null } | null;
  context?: string; state?: string; targetUrl?: string | null; createdAt?: string; description?: string | null;
};

/**
 * A pull request as `gh pr view --json` reports it, its checks in GitHub's rollup, and its checks as
 * `gh pr checks --json` lists them, from one GraphQL read: the delivery's parsers read the same.
 * Where the token may not read a check run, one row named Checks stands for them all, with GitHub's
 * own verdict on the head, so checks nobody could list never read as none.
 */
export function ghPullRequestView(node: GraphQlPullRequest): { view: Record<string, unknown>; checks: Array<Record<string, unknown>> } {
  const { commits, ...fields } = node;
  const listed = commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const nodes = listed?.contexts?.nodes ?? [];
  const contexts: GraphQlCheck[] = nodes.includes(null)
    ? [{ __typename: 'StatusContext', context: 'Checks', state: listed?.state }]
    : nodes as GraphQlCheck[];
  const rollup = contexts.map((check) => check.__typename === 'StatusContext'
    ? { __typename: 'StatusContext', context: check.context, state: check.state, targetUrl: check.targetUrl ?? '', startedAt: check.createdAt }
    : {
      __typename: 'CheckRun', name: check.name, workflowName: check.checkSuite?.workflowRun?.workflow?.name ?? '', detailsUrl: check.detailsUrl ?? '',
      status: check.status, conclusion: check.conclusion ?? null, startedAt: check.startedAt, completedAt: check.completedAt
    });
  const checks = contexts.map((check) => {
    const state = check.__typename === 'StatusContext' ? check.state : check.status === 'COMPLETED' ? check.conclusion ?? undefined : check.status;
    return check.__typename === 'StatusContext'
      ? { bucket: bucketOf(state), state, name: check.context, workflow: '', link: check.targetUrl ?? '', description: check.description ?? '', event: '', startedAt: check.createdAt, completedAt: check.createdAt }
      : {
        bucket: bucketOf(state), state, name: check.name, workflow: check.checkSuite?.workflowRun?.workflow?.name ?? '', link: check.detailsUrl ?? '',
        description: '', event: check.checkSuite?.workflowRun?.event ?? '', startedAt: check.startedAt, completedAt: check.completedAt
      };
  });
  return { view: { ...fields, statusCheckRollup: rollup }, checks };
}

/** gh's bucket for a check's state. */
function bucketOf(state: string | undefined): string {
  switch (state) {
    case 'SUCCESS':
      return 'pass';
    case 'SKIPPED':
    case 'NEUTRAL':
      return 'skipping';
    case 'ERROR':
    case 'FAILURE':
    case 'TIMED_OUT':
    case 'ACTION_REQUIRED':
      return 'fail';
    case 'CANCELLED':
      return 'cancel';
    default:
      return 'pending';
  }
}
