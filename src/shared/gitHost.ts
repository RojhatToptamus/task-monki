import type { HostErrorCode } from './host/errors';
import { remoteProviderName, type RemoteProvider } from './remoteWork';
import type { GitHostRepositoryId } from './gitHostRepository';

/**
 * What Task Monki borrows a Git host credential for: one step of one operation.
 * The first seven only read: the repository's contents, a pull request with its checks and
 * feedback, its merge options, its checks' logs, a page of issues or pull requests, one issue, one
 * pull request. The rest act as the person: delivering, and the steps on its pull request.
 */
export type GitHostOperation =
  | 'FETCH' | 'REFRESH' | 'MERGE_OPTIONS' | 'CHECK_LOGS' | 'LIST' | 'ISSUE' | 'PULL_REQUEST'
  | 'DELIVER' | 'READY' | 'REPLY' | 'RESOLVE' | 'MERGE' | 'RERUN';

/**
 * A Git host's token in text, whole: GitHub's by its prefixes, with the dots and the closing dash one
 * may hold, but not the full stop after it; a fine-grained personal one; and GitLab's.
 */
const GIT_HOST_TOKEN_IN_TEXT =
  /\b(?:gh[oprsu]_[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+){0,2}|github_pat_[A-Za-z0-9_]{20,}\b|gl(?:pat|oas|dt|rt|ptt|soat|ft|imt|cbt|agent|ffct)-[A-Za-z0-9_.-]{16,}\b)/gu;

export function redactGitHostTokens(text: string, replacement: string): string {
  return text.replace(GIT_HOST_TOKEN_IN_TEXT, replacement);
}

/**
 * A person's link to a Git host in one place: none; one that lends; one whose token expired; one
 * that failed; one being disconnected.
 */
export type GitHostLinkState = 'disconnected' | 'connected' | 'expired' | 'error' | 'revoked';

/**
 * Why a link failed, each in fixed words: the host could not be reached, the pasted text is not the
 * host's access token (decided here, before the host sees it), the host did not take the token (401),
 * the host took it but it lacks the scopes delivering needs, or this computer has no keychain.
 */
export type GitHostLinkError =
  | 'SIGN_IN_FAILED' | 'TOKEN_MALFORMED' | 'TOKEN_REFUSED' | 'TOKEN_SCOPES' | 'KEYCHAIN_UNAVAILABLE';

/**
 * The scopes a token needs to deliver: on GitLab the API, and Git over https; on GitHub, for a classic
 * token. A fine-grained GitHub token has permissions instead, which GitHub does not list for it.
 */
export const GIT_HOST_TOKEN_SCOPES: Readonly<Record<RemoteProvider, readonly string[]>> = {
  GITHUB: ['repo'],
  GITLAB: ['api', 'write_repository']
};

/** The account a link signed in as, as its host names it. */
export interface GitHostAccount {
  login: string;
}

/** A link as its card shows it: never a token. */
export interface GitHostLinkStatus {
  state: GitHostLinkState;
  account?: GitHostAccount;
  error?: GitHostLinkError;
  /** While `revoked`: the disconnect failed and can be tried again. */
  disconnectFailed?: true;
  /**
   * GitHub alone, while no pasted token is kept: GitHub CLI on this computer. `SIGNED_IN` lends its
   * own sign-in, which the person manages with `gh`.
   */
  cli?: 'SIGNED_IN' | 'SIGNED_OUT' | 'MISSING';
  /**
   * The host's page for the app's grant: where a connected person manages it, and, after a
   * disconnect on this computer, ends it too, which only the host can do.
   */
  grantPage?: string;
}

/**
 * Why a Git host step cannot go ahead for a repository, which the person can act on: no
 * link here; a sign-in that expired; the host's app is not on the owner, or not given the
 * repository; the person may not push; single sign-on not authorized; permissions the owner has not
 * approved yet. Unreachable or rate-limited is not a condition.
 */
export const GIT_HOST_CONDITIONS = [
  'NOT_CONNECTED', 'EXPIRED', 'NOT_COVERED', 'NOT_SELECTED', 'NO_PUSH', 'SSO_REQUIRED', 'PERMISSION_PENDING'
] as const;
export type GitHostCondition = (typeof GIT_HOST_CONDITIONS)[number];

/** A repository's condition with what its words and its one action need. */
export interface GitHostReach {
  condition: GitHostCondition;
  /** The host page the condition's action opens, where it has one. */
  url?: string;
}

/**
 * Why a team's Git host step was refused, as reads and commands both carry it through the hub: the
 * code, and where one is known the condition a person can act on. The host is the repository's own,
 * which the words name (`teamGitHost`).
 */
export const GIT_HOST_REFUSAL_CODES = ['GIT_HOST_LINK_REQUIRED', 'GIT_HOST_ACCESS_DENIED', 'GIT_HOST_UNAVAILABLE'] as const satisfies readonly HostErrorCode[];
export type GitHostRefusalCode = (typeof GIT_HOST_REFUSAL_CODES)[number];

export function isGitHostRefusal(code: string): code is GitHostRefusalCode {
  return (GIT_HOST_REFUSAL_CODES as readonly string[]).includes(code);
}

/** A Git host as the hub's paths name it: `github` for GitHub, as in `/github/link`. */
export function gitHostSlug(provider: RemoteProvider): string {
  return provider.toLowerCase();
}

/** The words of a team's step on a Git host through its hub (`gitHostRefusalWords`). */
export function teamGitHost(provider: RemoteProvider): { provider: RemoteProvider; team: true } {
  return { provider, team: true };
}

/**
 * A refused Git host step in words, by its condition, else by its code: the one source for every
 * surface that says one (Settings' card, New task, delivery, the hub's answers, the task page).
 * Each says what is wrong, who puts it right and the one thing they do. `team`: a team's task
 * through its hub, where the person links their account and a team owner connects the App and
 * chooses its repositories; else the person's own link on This computer, which they connect again.
 */
export function gitHostRefusalWords(
  refusal: { code?: GitHostRefusalCode; condition?: GitHostCondition | undefined },
  words: { provider: RemoteProvider; owner?: string; repository?: string; team?: boolean }
): string {
  const host = remoteProviderName(words.provider);
  const owner = words.owner ?? 'its owner';
  const repository = words.repository ?? 'this repository';
  const team = Boolean(words.team);
  const notLinked = team ? `Your ${host} account is not linked to Task Monki. Link it to go on.` : `Connect ${host} to deliver.`;
  switch (refusal.condition) {
    case 'NOT_CONNECTED': return notLinked;
    case 'EXPIRED':
      return team ? `Your ${host} link expired. Reconnect ${host} to go on.` : `Your ${host} access expired. Connect ${host} again.`;
    case 'NOT_COVERED': return team
      ? `Task Monki's ${host} App is not installed for this repository. A team owner connects it again in team settings.`
      : `Not covered. Install Task Monki on ${owner}.`;
    case 'NOT_SELECTED': return team
      ? `This repository is not chosen for Task Monki on ${host}. A team owner adds it there.`
      : `Add ${repository} to Task Monki on ${host}.`;
    case 'NO_PUSH': return team
      ? `Your ${host} account cannot push to ${repository}. A repository admin on ${host} gives you write access.`
      : `You can't push to ${repository}.`;
    case 'SSO_REQUIRED': return `Authorize ${team ? 'Task Monki' : `your ${host} access`} for ${owner} single sign-on.`;
    case 'PERMISSION_PENDING': return `${owner} needs to approve Task Monki's new permissions.`;
    case undefined: break;
  }
  switch (refusal.code) {
    case 'GIT_HOST_ACCESS_DENIED': return `${host} refused Task Monki's app for ${repository}. A team owner checks the app's access on ${host}.`;
    case 'GIT_HOST_UNAVAILABLE': return `${host} did not answer. Try again in a moment.`;
    case 'GIT_HOST_LINK_REQUIRED':
    case undefined: return notLinked;
  }
}

/**
 * A GitHub repository as a team's list names it for one person. Its id, its labels, and whether GitHub lets them push to it:
 * tasks run without, and delivery is refused.
 */
export interface GitHubRepositoryRow {
  id: GitHostRepositoryId;
  owner: string;
  name: string;
  canPush: boolean;
}
