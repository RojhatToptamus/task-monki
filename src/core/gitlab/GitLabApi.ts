import { gitHostRefusalWords, redactGitHostTokens } from '../../shared/gitHost';
import type { RemoteRepositoryRef } from '../../shared/remoteWork';
import type { GitIdentity } from '../../shared/taskCommits';
import { currentGitHostCredential, hostRefusedCredential, lentFor, unlentWords, type GitHostCredential } from '../githost/GitHostLender';
import { boundedText } from '../remote/boundedResponse';
import { RemoteWorkError } from '../remote/RemoteWorkError';
import { GITLAB_CREDENTIAL_USER, GITLAB_ENDPOINTS, GITLAB_HOST, isGitLabToken } from './gitLabAccount';

/**
 * GitLab's REST API, called from this process with the token of the operation under way: Task
 * Monki reaches GitLab only here, never through glab. The token stays in this process's memory,
 * never in a child's environment or command line. Each call names the project its operation was
 * lent for, and goes ahead only while the loan is for that very project; it is sent only to
 * GitLab's API.
 *
 * The token is the person's own, with GitLab's `api` scope: on a group Owner's token, any call could
 * change or delete every project of the group. So every call is checked before it is sent
 * (`allowedGitLabCall`): it reaches the lent project, or is a read listed by name; it never deletes,
 * and never writes a project's or a group's settings.
 */

let apiUrl = GITLAB_ENDPOINTS.apiUrl;

/** Where GitLab's API is: gitlab.com's, or a stand-in's in development and tests. */
export function configureGitLabApi(url: string): void {
  apiUrl = url.replace(/\/+$/u, '');
}

/** A GitLab loan's credential: the person's access token, which Git sends as GitLab asks (`oauth2`). */
export function gitLabLoanCredential(input: {
  token: string;
  repository: { owner: string; name: string };
  urls: readonly string[];
  identity?: GitIdentity;
}): GitHostCredential {
  if (!isGitLabToken(input.token)) throw new Error('The GitLab token is not one Task Monki can pass on.');
  return { ...input, host: GITLAB_HOST, username: GITLAB_CREDENTIAL_USER };
}

/**
 * The writes Task Monki makes, below the lent project (`projects/<it>/`), each with the fields it
 * sends: open a merge request, retitle it (draft or ready), merge it, comment and reply, resolve a
 * thread, and retry a job. A field outside them, such as `target_project_id`, could reach elsewhere.
 */
const PROJECT_WRITES: ReadonlyArray<{ method: 'POST' | 'PUT'; path: RegExp; fields: readonly string[] }> = [
  { method: 'POST', path: /^merge_requests$/u, fields: ['source_branch', 'target_branch', 'title', 'description'] },
  { method: 'PUT', path: /^merge_requests\/\d+$/u, fields: ['title'] },
  { method: 'PUT', path: /^merge_requests\/\d+\/merge$/u, fields: ['sha', 'squash', 'should_remove_source_branch'] },
  { method: 'POST', path: /^merge_requests\/\d+\/notes$/u, fields: ['body'] },
  { method: 'POST', path: /^merge_requests\/\d+\/discussions\/[^/]+\/notes$/u, fields: ['body'] },
  { method: 'PUT', path: /^merge_requests\/\d+\/discussions\/[^/]+$/u, fields: ['resolved'] },
  { method: 'POST', path: /^jobs\/\d+\/retry$/u, fields: [] }
];

/**
 * The reads beyond the lent project, each named: the account the token is, and a project by its
 * numeric id with its pipelines' jobs, which a merge request from a fork names.
 */
const OTHER_READS: readonly RegExp[] = [/^user$/u, /^projects\/\d+$/u, /^projects\/\d+\/pipelines\/\d+\/jobs$/u];

/**
 * Whether Task Monki makes `method` on `endpoint` with a loan for `project` (its path): any read of
 * the project and below, a listed write below it with only its fields in `body`, or a listed read
 * elsewhere. Nothing deletes. The path checked is the one fetch sends: one a URL parser changes (a
 * tab or newline it drops, a dot segment or a backslash it resolves) is refused, as is an empty
 * segment or an encoded dot, which GitLab may resolve. A write carries no query, whose parameters
 * GitLab merges into the body's, and no encoded slash below the project, since none of its ids has
 * one.
 */
export function allowedGitLabCall(method: string, endpoint: string, project: string, body?: object): boolean {
  const path = endpoint.split('?')[0]!;
  if (new URL(`https://gitlab.invalid/${endpoint}`).pathname !== `/${path}` || path.split('/').includes('') || /%2e/iu.test(path)) return false;
  const own = `projects/${gitLabProject(project)}`;
  const below = path.toLowerCase().startsWith(`${own.toLowerCase()}/`) ? path.slice(own.length + 1) : undefined;
  if (method === 'GET') return path.toLowerCase() === own.toLowerCase() || below !== undefined || OTHER_READS.some((read) => read.test(path));
  if (endpoint !== path || below === undefined || /%2f/iu.test(below)) return false;
  return PROJECT_WRITES.some((write) => write.method === method && write.path.test(below)
    && Object.keys(body ?? {}).every((field) => write.fields.includes(field)));
}

export interface GitLabRequest {
  /** The project the operation's loan is for; a listed read may reach another, such as a fork of it (`allowedGitLabCall`). */
  repository: RemoteRepositoryRef;
  /** The path below the API, such as `projects/<id>/merge_requests`. */
  endpoint: string;
  method?: 'GET' | 'POST' | 'PUT';
  body?: Record<string, string | number | boolean>;
  /** Names the project in a not-found message. */
  subject?: string;
  timeout?: number;
}

export class GitLabApi {
  constructor(private readonly options: { fetch?: typeof fetch } = {}) {}

  async request<T>(input: GitLabRequest): Promise<T> {
    const text = await this.requestText(input);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new RemoteWorkError('FAILED', 'GitLab returned an unreadable response.');
    }
  }

  /** A response that is text, not JSON, such as a job's log. */
  async requestText(input: GitLabRequest): Promise<string> {
    const token = grantedToken(input.repository);
    const method = input.method ?? 'GET';
    if (!allowedGitLabCall(method, input.endpoint, input.repository.path, input.body)) {
      throw new RemoteWorkError('OTHER_REPOSITORY', `Task Monki does not make that GitLab call (${method} ${input.endpoint.split('?')[0]}).`);
    }
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${apiUrl}/${input.endpoint}`, {
        method,
        headers: {
          accept: 'application/json', 'user-agent': 'task-monki', authorization: `Bearer ${token}`,
          ...(input.body ? { 'content-type': 'application/json' } : {})
        },
        ...(input.body ? { body: JSON.stringify(input.body) } : {}),
        // The token goes to GitLab's API and nowhere a redirect points.
        redirect: 'error',
        signal: AbortSignal.timeout(input.timeout ?? 30_000)
      });
    } catch {
      throw new RemoteWorkError('FAILED', `Could not reach ${input.repository.host}.`);
    }
    const text = await boundedText(response, 'GitLab');
    if (response.ok) return text;
    if (response.status === 401) {
      hostRefusedCredential();
      throw new RemoteWorkError('SIGNED_OUT', gitHostRefusalWords({ condition: 'EXPIRED' }, { provider: 'GITLAB' }));
    }
    if (response.status === 404) {
      throw new RemoteWorkError('NOT_FOUND', input.subject ? `${input.subject} is not available on ${input.repository.host}.` : 'GitLab could not find it.');
    }
    throw new RemoteWorkError('FAILED', `GitLab answered ${response.status}${detail(text)}.`);
  }
}

/** The loan's token, when it was lent for `repository`; refused otherwise. */
function grantedToken(repository: RemoteRepositoryRef): string {
  const credential = currentGitHostCredential();
  // None lent here: This computer's GitLab link is not connected, or its lender said why not.
  if (!credential) throw new RemoteWorkError('SIGNED_OUT', unlentWords('GITLAB', repository.path));
  const lent = lentFor(repository.host, repository.path);
  if (!lent) {
    throw new RemoteWorkError('OTHER_REPOSITORY', `The GitLab access lent is for ${credential.repository.owner}/${credential.repository.name}, not ${repository.path}.`);
  }
  return lent.token;
}

/** GitLab's own words for a refusal, without a token, bounded. */
function detail(text: string): string {
  try {
    const { message, error } = JSON.parse(text) as { message?: unknown; error?: unknown };
    const said = typeof message === 'string' ? message : typeof error === 'string' ? error : undefined;
    return said ? `: ${redactGitHostTokens(said, '[token]').slice(0, 200)}` : '';
  } catch {
    return '';
  }
}

/** An issue's or merge request's state. `locked` is a merge in progress: still open until GitLab reports it merged. */
export function gitLabState(state: string | undefined): 'OPEN' | 'MERGED' | 'CLOSED' {
  return state === 'merged' ? 'MERGED' : state === 'opened' || state === 'locked' ? 'OPEN' : 'CLOSED';
}

/** A project path as one URL path segment, as GitLab's API expects it. */
export function gitLabProject(path: string): string {
  return encodeURIComponent(path);
}
