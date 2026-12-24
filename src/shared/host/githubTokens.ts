/**
 * The GitHub tokens the hub and a runner pass on, as they check them. GitHub asks that tokens be
 * treated as opaque: since its 2026 rollout an installation token is `ghs_<app id>_<JWT>`, about
 * 520 characters with dots, and its length varies. So only the prefix is checked, followed by
 * characters a header, a URL and Git's credential protocol carry as they are, under a bound far
 * above GitHub's.
 */
export type GitHubTokenPrefix = 'ghs' | 'ghu' | 'ghr';

export const GITHUB_TOKEN_MAX_CHARACTERS = 4_096;

const GITHUB_TOKEN = /^(gh[a-z])_[A-Za-z0-9._-]{20,}$/u;

export function isGitHubToken(value: unknown, prefixes: readonly GitHubTokenPrefix[]): value is string {
  if (typeof value !== 'string' || value.length > GITHUB_TOKEN_MAX_CHARACTERS) return false;
  const prefix = GITHUB_TOKEN.exec(value)?.[1];
  return prefixes.some((allowed) => allowed === prefix);
}

/**
 * A GitHub token in text, whole: an installation token's JWT with its two dots and a dash it ends
 * on, but not a full stop after it or, after an installation token, the next sentence.
 */
const GITHUB_TOKEN_IN_TEXT = /\bgh[oprsu]_[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+){0,2}/gu;

export function redactGitHubTokens(text: string, replacement: string): string {
  return text.replace(GITHUB_TOKEN_IN_TEXT, replacement);
}
