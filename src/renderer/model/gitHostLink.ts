import { GITLAB_TOKEN_SCOPES, gitHostRefusalWords, type GitHostLinkError, type GitHostLinkStatus, type GitHostReach } from '../../shared/gitHost';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';

/** GitLab's link's row step: what its one action does. */
export type GitLabAction = 'CONNECT' | 'DISCONNECT';

/** A row's line: plain words, or words with identifiers GitLab names (a token's scopes), set as code. */
export type GitLabLine = string | ReadonlyArray<string | { code: string }>;

/**
 * What GitLab's row in Settings › Repositories shows of its link: its state at the right in a few
 * words and its ink, the step beside it, and, under the row, the one line a step needs.
 */
export interface GitLabRowView {
  state: string;
  tone?: 'waiting' | 'blocked';
  /** Under the row: why it failed, a token's scopes, or where to end the token. */
  line?: GitLabLine;
  /** A page the line links to: GitLab's page for the token, after a disconnect. */
  lineLink?: string;
  /** Whether Disconnect stands at the row's right. */
  disconnects?: true;
  /**
   * The pasted token's field, whose Connect is its step. `ASKED`: it opens under the row on Connect;
   * `OPEN`: it stands there, as a refused or expired token asks.
   */
  tokenField?: 'ASKED' | 'OPEN';
  /** In the row's overflow, while connected: the token on GitLab. */
  manage?: string;
}

/** GitLab's scopes a token needs, each as the identifier GitLab names it: "api and write_repository". */
function scopeWords(before: string, after: string): GitLabLine {
  const parts: Array<string | { code: string }> = [before];
  GITLAB_TOKEN_SCOPES.forEach((scope, index) => {
    if (index > 0) parts.push(index === GITLAB_TOKEN_SCOPES.length - 1 ? ' and ' : ', ');
    parts.push({ code: scope });
  });
  parts.push(after);
  return parts;
}

/** The fixed words of each failure. */
function errorWords(error: GitHostLinkError): GitLabLine {
  switch (error) {
    case 'SIGN_IN_FAILED': return 'Couldn\'t reach GitLab. Try again.';
    case 'TOKEN_MALFORMED': return 'That isn\'t a GitLab access token.';
    case 'TOKEN_REFUSED': return 'GitLab didn\'t accept that token.';
    case 'TOKEN_SCOPES': return scopeWords('That token needs the ', ' scopes.');
    case 'KEYCHAIN_UNAVAILABLE': return 'This computer can\'t keep your GitLab token safely.';
  }
}

/** GitLab's row view of its link's state. */
export function gitLabRowView(status: GitHostLinkStatus): GitLabRowView {
  switch (status.state) {
    case 'disconnected':
      return status.grantPage
        ? { state: 'Not connected', line: 'Revoke the token on GitLab too', lineLink: status.grantPage, tokenField: 'ASKED' }
        : { state: 'Not connected', line: scopeWords('Paste an access token with the ', ' scopes.'), tokenField: 'ASKED' };
    case 'connected':
      return { state: status.account ? `@${status.account.login}` : 'Connected', disconnects: true, ...(status.grantPage ? { manage: status.grantPage } : {}) };
    case 'expired':
      // The words every surface says of an expired link (New task, delivery).
      return { state: 'Expired', tone: 'waiting', line: gitHostRefusalWords({ condition: 'EXPIRED' }, { provider: 'GITLAB' }), tokenField: 'OPEN' };
    case 'error': {
      const error = status.error ?? 'SIGN_IN_FAILED';
      // Without a keychain, connecting again cannot keep the link either.
      return { state: 'Not connected', tone: 'blocked', line: errorWords(error), ...(error === 'KEYCHAIN_UNAVAILABLE' ? {} : { tokenField: 'OPEN' }) };
    }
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
