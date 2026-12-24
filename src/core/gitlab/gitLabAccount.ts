import { GITLAB_TOKEN_SCOPES, type GitHostAccount } from '../../shared/gitHost';
import type { GitIdentity } from '../../shared/taskCommits';

/**
 * A person's link to gitlab.com on This computer through an access token they paste: its check,
 * the account, the addresses Git may take it to, and the identity its commits carry. Electron main
 * runs it, since main keeps the token; nothing here keeps one.
 */

/** Where GitLab's pages and its API are: gitlab.com's; a stand-in's in development and tests. */
export interface GitLabEndpoints {
  webUrl: string;
  apiUrl: string;
  fetch?: typeof fetch;
}

export const GITLAB_ENDPOINTS: GitLabEndpoints = { webUrl: 'https://gitlab.com', apiUrl: 'https://gitlab.com/api/v4' };

/** The host GitLab's projects and loans name, wherever its API is. */
export const GITLAB_HOST = 'gitlab.com';

/** The user name Git sends with a GitLab token. */
export const GITLAB_CREDENTIAL_USER = 'oauth2';

/** A GitLab personal, group or project access token, as gitlab.com issues each (`glpat-`). */
export function isGitLabToken(value: unknown): value is string {
  return typeof value === 'string' && /^glpat-[A-Za-z0-9_.-]{20,300}$/u.test(value);
}

/** The account a token acts as; `EXPIRED` where GitLab no longer takes the token (401). */
export async function readGitLabAccount(endpoints: GitLabEndpoints, token: string): Promise<GitHostAccount | 'EXPIRED'> {
  const response = await (endpoints.fetch ?? fetch)(`${endpoints.apiUrl}/user`, {
    headers: { accept: 'application/json', 'user-agent': 'task-monki', authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  });
  if (response.status === 401) return 'EXPIRED';
  if (!response.ok) throw new Error(`GitLab did not say whose token this is (${response.status}).`);
  const body = await response.json() as { id?: unknown; username?: unknown; name?: unknown };
  if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || typeof body.username !== 'string' || !/^[A-Za-z0-9_.-]{1,255}$/u.test(body.username)) {
    throw new Error('GitLab did not say whose token this is.');
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : '';
  return { id: body.id, login: body.username, ...(name ? { name } : {}) };
}

/**
 * Whether GitLab says the token may deliver (`GET /personal_access_tokens/self`): active, not
 * revoked, with the `api` and `write_repository` scopes. A group or project access token is a
 * personal access token of its bot user, which that endpoint describes as it does a person's.
 * A 403 there means the token has neither `api` nor `read_api`, so it cannot deliver. `UNCHECKED`
 * where GitLab does not have the endpoint (404): the account check stands alone, and a push the
 * token may not make says so when it is refused.
 */
export async function gitLabTokenDelivers(endpoints: GitLabEndpoints, token: string): Promise<boolean | 'UNCHECKED'> {
  const response = await (endpoints.fetch ?? fetch)(`${endpoints.apiUrl}/personal_access_tokens/self`, {
    headers: { accept: 'application/json', 'user-agent': 'task-monki', authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  });
  if (response.status === 401 || response.status === 403) return false;
  if (response.status === 404) return 'UNCHECKED';
  if (!response.ok) throw new Error(`GitLab did not describe the token (${response.status}).`);
  const body = await response.json() as { active?: unknown; revoked?: unknown; scopes?: unknown };
  const scopes = Array.isArray(body.scopes) ? body.scopes : [];
  return body.active === true && body.revoked !== true && GITLAB_TOKEN_SCOPES.every((scope) => scopes.includes(scope));
}

/**
 * Who authors and commits a person's commits: their display name, else their user name, at their
 * numbered GitLab noreply address, so their private address never reaches GitLab.
 */
export function gitLabCommitIdentity(account: GitHostAccount): GitIdentity {
  return { name: account.name || account.login, email: `${account.id}-${account.login}@users.noreply.gitlab.com` };
}

/** The https addresses Git may take a loan's token to for a project: with and without `.git`. */
export function gitLabRepositoryAddresses(endpoints: Pick<GitLabEndpoints, 'webUrl'>, repository: { owner: string; name: string }): string[] {
  const base = `${endpoints.webUrl}/${repository.owner}/${repository.name}`;
  return [`${base}.git`, base];
}

/** GitLab's page of the person's access tokens, where they revoke the one Task Monki held. */
export function gitLabTokenPage(endpoints: Pick<GitLabEndpoints, 'webUrl'>): string {
  return `${endpoints.webUrl}/-/user_settings/personal_access_tokens`;
}
