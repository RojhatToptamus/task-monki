import { GIT_HOST_TOKEN_SCOPES, type GitHostAccount } from '../../shared/gitHost';

/**
 * A person's link to github.com on This computer, through GitHub CLI's sign-in or an access token
 * they paste: whose a token is, whether it may deliver, and what a loan of it carries. Electron main
 * runs it, since main holds the link; nothing here keeps a token.
 */

/** Where GitHub's pages and its API are: github.com's; a stand-in's in development and tests. */
export interface GitHubEndpoints {
  webUrl: string;
  apiUrl: string;
  fetch?: typeof fetch;
}

export const GITHUB_ENDPOINTS: GitHubEndpoints = { webUrl: 'https://github.com', apiUrl: 'https://api.github.com' };

/**
 * A token of GitHub's Task Monki can pass on. GitHub asks that tokens be treated as opaque, so only
 * the prefix is checked, followed by characters a header, a URL and Git's credential protocol carry
 * as they are, under a bound far above GitHub's.
 */
export function isGitHubToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4_096 && /^(?:gh[oprsu]|github_pat)_[A-Za-z0-9._-]{20,}$/u.test(value);
}

/** GitHub's answer to `GET /user`: whose the token is, and a classic token's scopes; `EXPIRED` where GitHub no longer takes it (401). */
async function readUser(endpoints: GitHubEndpoints, token: string): Promise<{ account: GitHostAccount; scopes?: string[] } | 'EXPIRED'> {
  const response = await (endpoints.fetch ?? fetch)(`${endpoints.apiUrl}/user`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'task-monki', authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  });
  if (response.status === 401) return 'EXPIRED';
  if (!response.ok) throw new Error(`GitHub did not say whose token this is (${response.status}).`);
  const body = await response.json() as { login?: unknown };
  if (typeof body.login !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(body.login)) {
    throw new Error('GitHub did not say whose token this is.');
  }
  const scopes = response.headers.get('x-oauth-scopes')?.split(',').map((scope) => scope.trim());
  return { account: { login: body.login }, ...(scopes ? { scopes } : {}) };
}

/** GitHub as this computer's link needs it: its tokens, whose one is, and what a loan of one carries. */
export function gitHubTokens(endpoints: GitHubEndpoints) {
  return {
    /** A personal access token, classic or fine-grained: what a person can make and paste. */
    isToken: (value: unknown): value is string => isGitHubToken(value) && /^(?:ghp|github_pat)_/u.test(value),
    async account(token: string): Promise<GitHostAccount | 'EXPIRED'> {
      const user = await readUser(endpoints, token);
      return user === 'EXPIRED' ? user : user.account;
    },
    async check(token: string): Promise<GitHostAccount | 'TOKEN_REFUSED' | 'TOKEN_SCOPES'> {
      const user = await readUser(endpoints, token);
      if (user === 'EXPIRED') return 'TOKEN_REFUSED';
      // GitHub names a classic token's scopes alone: what a fine-grained one lacks shows at its first use.
      const lacks = token.startsWith('ghp_') && !GIT_HOST_TOKEN_SCOPES.GITHUB.every((scope) => user.scopes?.includes(scope));
      return lacks ? 'TOKEN_SCOPES' : user.account;
    },
    /** A repository's https address, where Git may take a loan's token. */
    address: ({ owner, name }: { owner: string; name: string }) => `${endpoints.webUrl}/${owner}/${name}`,
    /** GitHub's page of the person's access tokens, where they revoke the one Task Monki held. */
    page: `${endpoints.webUrl}/settings/personal-access-tokens`
  };
}
