import { GIT_HOST_TOKEN_SCOPES, gitHostRefusalWords, type GitHostLinkError, type GitHostLinkStatus, type GitHostReach } from '../../shared/gitHost';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';

/** A Git host's row's steps on its link. */
export type GitHostLinkAction = 'CONNECT' | 'DISCONNECT';

/** A row's line: words, with commands and identifiers set as code, and links to a host's own pages. */
export type GitHostLine = ReadonlyArray<string | { code: string } | { text: string; url: string }>;

/**
 * What a Git host's row in Settings › Repositories shows of its link: its state at the right in a few
 * words and its ink, the step beside it, and, under the row, the one line a step needs.
 */
export interface GitHostRowView {
  state: string;
  tone?: 'waiting' | 'blocked';
  /** Under the row: why it failed, how to connect, or where to end a token. */
  line?: GitHostLine;
  /** The line stands without the token's field: it asks for something itself. */
  standing?: true;
  /** Whether Disconnect stands at the row's right. */
  disconnects?: true;
  /**
   * The pasted token's field, whose Connect is its step. `OPEN`: it stands under the row, as a refused
   * or expired token asks; else it opens on the step this names.
   */
  tokenField?: 'OPEN' | 'Connect' | 'Use a token' | undefined;
  /** In the row's overflow, while a token is kept: the host's page for it. */
  manage?: string;
}

/**
 * Each host's page that makes a token with what delivering needs already chosen: scopes on GitLab,
 * and on GitHub a fine-grained token's permissions (checks have none a person may give).
 */
const NEW_TOKEN_PAGE: Record<RemoteProvider, string> = {
  GITHUB: 'https://github.com/settings/personal-access-tokens/new?name=Task+Monki&contents=write&pull_requests=write&issues=read&actions=write&statuses=read&workflows=write',
  GITLAB: `https://gitlab.com/-/user_settings/personal_access_tokens?name=Task+Monki&scopes=${GIT_HOST_TOKEN_SCOPES.GITLAB.join(',')}`
};

const SIGN_IN: GitHostLine[number] = { code: 'gh auth login' };

/** A host's scopes a token needs, each as the identifier the host names it: "api and write_repository". */
function scopeWords(provider: RemoteProvider): GitHostLine {
  const scopes = GIT_HOST_TOKEN_SCOPES[provider];
  return [...scopes.flatMap((scope, index) => [...(index > 0 ? [' and '] : []), { code: scope }]), scopes.length > 1 ? ' scopes.' : ' scope.'];
}

/** How to connect a host: on GitHub with GitHub CLI's own sign-in, and on both with a token. */
function connectLine(provider: RemoteProvider, status: GitHostLinkStatus): GitHostLine {
  const newToken = [' ', { text: 'Create a token', url: NEW_TOKEN_PAGE[provider] }];
  if (provider === 'GITLAB') return ['Paste an access token with the ', ...scopeWords(provider), ...newToken];
  if (status.cli === 'SIGNED_IN') return ['Paste an access token.', ...newToken];
  return status.cli === 'MISSING'
    ? ['Sign in with ', { text: 'GitHub CLI', url: 'https://cli.github.com' }, ', or paste an access token.', ...newToken]
    : ['Run ', SIGN_IN, ', or paste an access token.', ...newToken];
}

/** The words of each failure. */
function errorLine(provider: RemoteProvider, error: GitHostLinkError): GitHostLine {
  const host = remoteProviderName(provider);
  switch (error) {
    case 'SIGN_IN_FAILED': return [`Couldn't reach ${host}. Try again.`];
    case 'TOKEN_MALFORMED': return [`That isn't a ${host} access token.`];
    case 'TOKEN_REFUSED': return [`${host} didn't accept that token.`];
    case 'TOKEN_SCOPES': return ['That token needs the ', ...scopeWords(provider)];
    case 'KEYCHAIN_UNAVAILABLE': return [`This computer can't keep your ${host} token safely.`, ...(provider === 'GITHUB' ? [' Run ', SIGN_IN, '.'] : [])];
  }
}

/** A host's row view of its link's state. */
export function gitHostRowView(provider: RemoteProvider, status: GitHostLinkStatus): GitHostRowView {
  const host = remoteProviderName(provider);
  const revoke: Pick<GitHostRowView, 'line' | 'standing'> = status.grantPage
    ? { line: [{ text: `Revoke the token on ${host} too`, url: status.grantPage }], standing: true } : {};
  // Why the last paste failed stands with its field, open again; without a keychain, none could be kept.
  const failed: Omit<GitHostRowView, 'state'> | undefined = status.error
    ? { tone: 'blocked', line: errorLine(provider, status.error), standing: true, tokenField: status.error === 'KEYCHAIN_UNAVAILABLE' ? undefined : 'OPEN' } : undefined;
  switch (status.state) {
    case 'disconnected':
    case 'error':
      return { state: 'Not connected', tokenField: 'Connect', line: connectLine(provider, status), ...revoke, ...failed };
    case 'connected': {
      const account = status.account ? `@${status.account.login}` : 'Connected';
      if (status.cli === 'SIGNED_IN') {
        return { state: `${account} with GitHub CLI`, tokenField: 'Use a token', line: connectLine(provider, status), ...revoke, ...failed };
      }
      return { state: account, disconnects: true, ...(status.grantPage ? { manage: status.grantPage } : {}) };
    }
    case 'expired':
      return {
        state: 'Expired', tone: 'waiting', tokenField: 'OPEN', standing: true, line: connectLine(provider, status), ...(status.cli ? {} : { disconnects: true }), ...failed
      };
    case 'revoked':
      return status.disconnectFailed
        ? { state: 'Disconnect didn\'t finish', tone: 'blocked', disconnects: true }
        : { state: 'Disconnecting…' };
  }
}

/** A repository's condition in its row: the short state, its words, and the one action that resolves it. */
export interface RepositoryReachView {
  label: string;
  words: string;
  action?: { label: string; url: string };
}

/**
 * What an installation's row in a team's GitHub says of where it stands. A link not connected or
 * expired is its host row's to say, once, so rows say nothing then.
 */
export function repositoryReachView(
  reach: GitHostReach | null | undefined,
  repository: { provider: RemoteProvider; owner: string; name?: string }
): RepositoryReachView | undefined {
  if (!reach || reach.condition === 'NOT_CONNECTED' || reach.condition === 'EXPIRED') return undefined;
  const host = remoteProviderName(repository.provider);
  const words = gitHostRefusalWords({ condition: reach.condition }, { provider: repository.provider, owner: repository.owner, ...(repository.name ? { repository: repository.name } : {}) });
  const action = (label: string) => (reach.url ? { action: { label, url: reach.url } } : {});
  switch (reach.condition) {
    case 'NOT_COVERED': return { label: 'Not covered', words, ...action(`Install on ${host}`) };
    case 'NOT_SELECTED': return { label: 'Not added', words, ...action(`Configure on ${host}`) };
    case 'NO_PUSH': return { label: 'Read only', words };
    case 'SSO_REQUIRED': return { label: 'SSO required', words, ...action('Authorize') };
    case 'PERMISSION_PENDING': return { label: 'Approval pending', words, ...action(`Review on ${host}`) };
  }
}

/**
 * An installation's page on GitHub that Choose repositories may open: on github.com over
 * https, at an account's or an organization's installation settings, with nothing else in it.
 * Undefined for any other address, whoever named it, and then the row offers no Choose repositories.
 */
export function gitHubInstallationPageToOpen(page: string | undefined): string | undefined {
  if (!page) return undefined;
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return undefined;
  }
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return undefined;
  return /^\/(?:organizations\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/)?settings\/installations\/[1-9][0-9]{0,15}$/u.test(url.pathname) ? url.href : undefined;
}
