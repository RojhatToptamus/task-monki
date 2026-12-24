import { withGitHostLoan, type GitHostCredential } from '../core/githost/GitHostLender';
import type { GitHostOperation } from '../shared/gitHost';

/** A GitHub credential as a lender lends it: a token for one repository's addresses, sent as GitHub asks. */
export function lentGitHubCredential(input: Omit<GitHostCredential, 'username' | 'host'>): GitHostCredential {
  return { ...input, host: 'github.com', username: 'x-access-token' };
}

/**
 * Runs `work` in a loan of `credential`, as a place's lender lends one for an operation: the only
 * way a scope opens (`withGitHostLoan`).
 */
export function withLentCredential<T>(credential: GitHostCredential, work: () => Promise<T>, operation: GitHostOperation = 'DELIVER'): Promise<T> {
  return withGitHostLoan({ lend: async () => credential, release: () => undefined }, { operation, repositoryPath: '' }, () => work());
}
