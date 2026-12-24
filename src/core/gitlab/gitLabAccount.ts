import { GIT_HOST_TOKEN_SCOPES, type GitHostAccount } from '../../shared/gitHost';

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
async function readGitLabAccount(endpoints: GitLabEndpoints, token: string): Promise<GitHostAccount | 'EXPIRED'> {
  const response = await (endpoints.fetch ?? fetch)(`${endpoints.apiUrl}/user`, {
    headers: { accept: 'application/json', 'user-agent': 'task-monki', authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  });
  if (response.status === 401) return 'EXPIRED';
  if (!response.ok) throw new Error(`GitLab did not say whose token this is (${response.status}).`);
  const body = await response.json() as { username?: unknown };
  if (typeof body.username !== 'string' || !/^[A-Za-z0-9_.-]{1,255}$/u.test(body.username)) {
    throw new Error('GitLab did not say whose token this is.');
  }
  return { login: body.username };
}

/**
 * Whether GitLab says the token may deliver (`GET /personal_access_tokens/self`): active, not
 * revoked, with the `api` and `write_repository` scopes. A group or project access token is a
 * personal access token of its bot user, which that endpoint describes as it does a person's.
 * A 403 there means the token has neither `api` nor `read_api`, so it cannot deliver. `UNCHECKED`
 * where GitLab does not have the endpoint (404): the account check stands alone, and a push the
 * token may not make says so when it is refused.
 */
async function gitLabTokenDelivers(endpoints: GitLabEndpoints, token: string): Promise<boolean | 'UNCHECKED'> {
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
  return body.active === true && body.revoked !== true && GIT_HOST_TOKEN_SCOPES.GITLAB.every((scope) => scopes.includes(scope));
}

/** GitLab as this computer's link needs it: its tokens, whose one is, and what a loan of one carries. */
export function gitLabTokens(endpoints: GitLabEndpoints) {
  return {
    isToken: isGitLabToken,
    account: (token: string) => readGitLabAccount(endpoints, token),
    async check(token: string): Promise<GitHostAccount | 'TOKEN_REFUSED' | 'TOKEN_SCOPES'> {
      const [account, delivers] = await Promise.all([readGitLabAccount(endpoints, token), gitLabTokenDelivers(endpoints, token)]);
      // GitLab refused it (401), or took it without both scopes (or answered 403 for them).
      return account === 'EXPIRED' ? 'TOKEN_REFUSED' : delivers === false ? 'TOKEN_SCOPES' : account;
    },
    /** A project's https address, where Git may take a loan's token. */
    address: ({ owner, name }: { owner: string; name: string }) => `${endpoints.webUrl}/${owner}/${name}`,
    /** GitLab's page of the person's access tokens, where they revoke the one Task Monki held. */
    page: `${endpoints.webUrl}/-/user_settings/personal_access_tokens`
  };
}
