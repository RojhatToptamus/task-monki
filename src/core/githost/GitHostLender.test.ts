import { describe, expect, it } from 'vitest';
import { gitHostRefusalOf } from '../remote/RemoteWorkError';
import { currentGitHostCredential, GitHostTokenRefusedError, lentFor, refusedLoanAuthentication, withGitHostLoan, type GitHostCredential, type GitHostLender } from './GitHostLender';

interface TestLoan extends GitHostCredential {
  loanId: number;
}

const identity = { name: 'Dana Reyes', email: '7+dana@users.noreply.github.com' };

/** A lender that records what it lent and what came back. */
function recordingLender(refuse = false) {
  const released: number[] = [];
  let lent = 0;
  const lender: GitHostLender<{ operation: 'DELIVER'; repositoryPath: string }, TestLoan> = {
    lend: async () => {
      if (refuse) throw new Error('No credential for this operation.');
      lent += 1;
      return {
        loanId: lent, token: `ghu_${'d'.repeat(36)}`, username: 'x-access-token', host: 'github.com', repository: { owner: 'acme', name: 'widgets' },
        urls: ['https://github.com/acme/widgets.git', 'https://github.com/acme/widgets'], identity
      };
    },
    release: (loan) => released.push(loan.loanId)
  };
  return { lender, released };
}

const request = { operation: 'DELIVER' as const, repositoryPath: '/work/widgets' };

describe('a Git host loan', () => {
  // The place that owns the link revokes a token when its loan ends: a loan the host never
  // released would leave a token valid until it expires on the host's clock.
  it('holds the credential and its identity alone for its work, and is released once when the work ends, whether it succeeds or throws', async () => {
    const { lender, released } = recordingLender();

    const seen = await withGitHostLoan(lender, request, async (loan) => ({ loanId: loan.loanId, scope: currentGitHostCredential() }));
    expect(seen).toEqual({
      loanId: 1,
      // What else the loan carries stays with the caller.
      scope: {
        token: `ghu_${'d'.repeat(36)}`, username: 'x-access-token', host: 'github.com', repository: { owner: 'acme', name: 'widgets' },
        urls: ['https://github.com/acme/widgets.git', 'https://github.com/acme/widgets'], identity
      }
    });
    expect(released).toEqual([1]);

    await expect(withGitHostLoan(lender, request, async () => { throw new Error('push rejected'); })).rejects.toThrow('push rejected');
    expect(released).toEqual([1, 2]);
    expect(currentGitHostCredential()).toBeUndefined();
  });

  it('runs nothing when no credential is lent, and releases nothing', async () => {
    const { lender, released } = recordingLender(true);
    let ran = false;
    await expect(withGitHostLoan(lender, request, async () => { ran = true; })).rejects.toThrow('No credential for this operation.');
    expect(ran).toBe(false);
    expect(released).toEqual([]);
  });

  // An SSH checkout still delivers over https to the loan's address, and only for the repository
  // it was lent for: another repository, or another host's repository of the same path, such as a
  // GitLab mirror beside a GitHub origin, gets no token.
  it('answers for its own host\'s repository alone', async () => {
    const { lender } = recordingLender();
    expect(lentFor('github.com', 'acme/widgets')).toBeUndefined();
    await withGitHostLoan(lender, request, async () => {
      expect(lentFor('GitHub.com', 'Acme/Widgets')?.urls[0]).toBe('https://github.com/acme/widgets.git');
      expect(lentFor('github.com', 'acme/other')).toBeUndefined();
      expect(lentFor('gitlab.com', 'acme/widgets')).toBeUndefined();
    });
  });

  // Other output can name a refused authentication, as an agent's nested repository named so in a
  // `git add`. Read as the host's refusal, it would expire the sign-in.
  it('reads a refused token only from Git\'s own fatal line for one of the loan\'s addresses, never from other words', () => {
    const urls = ['https://github.com/acme/widgets.git'];
    expect(refusedLoanAuthentication('remote: Invalid username or token.\nfatal: Authentication failed for \'https://github.com/acme/widgets.git/\'\n', urls)).toBe(true);
    for (const stderr of [
      'warning: adding embedded git repository: Authentication failed for \'x',
      'fatal: Authentication failed for \'https://github.com/acme/other.git/\'',
      'error: pathspec \'fatal: Authentication failed for \'https://github.com/acme/widgets.git/\'\' did not match'
    ]) expect(refusedLoanAuthentication(stderr, urls), stderr).toBe(false);
    expect(gitHostRefusalOf(new Error('fatal: Authentication failed for \'https://github.com/acme/widgets.git/\''))).toBeUndefined();
    expect(gitHostRefusalOf(new GitHostTokenRefusedError(new Error('fatal: Authentication failed')))).toEqual({ status: 401, condition: 'EXPIRED' });
  });
});
