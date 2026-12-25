import { gitHostRefusalWords, type GitHostCondition, type GitHostOperation } from '../../shared/gitHost';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';
import {
  openGitHostScope,
  readGitHostScope,
  readUnlentReason,
  refuseGitHostScope,
  runUnlent,
  type GitHostCredential,
  type UnlentReason
} from './gitHostScope';
import { UserFacingError } from '../../shared/userFacingError';

export type { GitHostCredential } from './gitHostScope';

/** What a lender is asked for: a credential for one operation in one checkout. */
export interface GitHostLoanRequest {
  operation: GitHostOperation;
  /** The checkout the operation runs in: the credential may go only to its own addresses for the repository it is lent for. */
  repositoryPath: string;
}

/**
 * The only way a host gets a Git host credential: lent for one operation and released when that
 * operation ends, so the place that owns the link can revoke it. This computer's lender asks
 * Electron main, which holds the person's link. A lender may ask for more than the request names,
 * and lend more than the credential, such as the person it acts as.
 */
export interface GitHostLender<Request extends GitHostLoanRequest = GitHostLoanRequest, Loan extends GitHostCredential = GitHostCredential> {
  /** A credential for `request`; throws when none is lent. */
  lend(request: Request): Promise<Loan>;
  /**
   * Ends a loan. Called once for each loan `lend` returned, with whether the host refused its
   * token while it was held (`hostRefusedCredential`), so the place that owns the link hears it.
   */
  release(loan: Loan, refused: boolean): void;
}

/** A lender refused a loan, or the host refused a call made with one, for a condition the person can act on. */
export class GitHostConditionError extends UserFacingError {
  override readonly name = 'GitHostConditionError';

  constructor(readonly condition: GitHostCondition, words: Parameters<typeof gitHostRefusalWords>[1]) {
    super(gitHostRefusalWords({ condition }, words));
  }
}

/**
 * Git's own refusal of a loan's token: a `fetch`, `push` or `ls-remote` holding it was told
 * `fatal: Authentication failed for '<one of the loan's addresses>'`, which is the host's 401. Only
 * Task Monki's Git raises it, from that command's own error output, never from other words.
 */
export class GitHostTokenRefusedError extends Error {
  override readonly name = 'GitHostTokenRefusedError';
  readonly refused: { status: number; condition: GitHostCondition } = { status: 401, condition: 'EXPIRED' };
  readonly stdout: unknown;
  readonly stderr: unknown;
  readonly code: unknown;

  constructor(failure: Error & { stdout?: unknown; stderr?: unknown; code?: unknown }) {
    super(failure.message, { cause: failure });
    // As Git's own failure, which a caller reads its output from.
    this.stdout = failure.stdout;
    this.stderr = failure.stderr;
    this.code = failure.code;
  }
}

/** Whether Git's error output holds its own refusal of authentication for one of `urls`, line for line. */
export function refusedLoanAuthentication(stderr: string, urls: readonly string[]): boolean {
  const lines = new Set(stderr.split('\n').map((line) => line.trimEnd()));
  return urls.some((url) => [url, `${url}/`].some((address) => lines.has(`fatal: Authentication failed for '${address}'`)));
}

/**
 * Runs `work` with a credential lent for `request` in a scope of its own, and releases the loan
 * when the work ends, whether it succeeds or throws. Only the credential, and the
 * account its place names, reach the scope, never what else the loan carries. This is the only way a scope opens.
 */
export async function withGitHostLoan<Request extends GitHostLoanRequest, Loan extends GitHostCredential, T>(
  lender: GitHostLender<Request, Loan>, request: Request, work: (loan: Loan) => Promise<T>
): Promise<T> {
  const loan = await lender.lend(request);
  let refused = false;
  try {
    const { token, username, host, repository, urls, login } = loan;
    return await openGitHostScope({ token, username, host, repository, urls, ...(login ? { login } : {}) }, () => work(loan), (was) => {
      refused = was;
    });
  } finally {
    lender.release(loan, refused);
  }
}

/**
 * The host refused the token of the loan this runs in (its API answered 401, or Git's
 * authentication failed): its lender hears it when the loan ends, though the work handled the
 * refusal itself, as a listing that shows it does.
 */
export function hostRefusedCredential(): void {
  refuseGitHostScope();
}

/** The credential of the loan this runs in, while its work is under way. */
export function currentGitHostCredential(): GitHostCredential | undefined {
  return readGitHostScope();
}

/**
 * Runs `work`, a read that goes ahead without a loan because its lender refused one for `reason`: a
 * call in it that needs a token then says that reason (`unlentWords`).
 */
export function withoutGitHostLoan<T>(reason: UnlentReason, work: () => Promise<T>): Promise<T> {
  return runUnlent(reason, work);
}

/** What is said where a host could not be reached to lend for it. */
export function unavailableWords(provider: RemoteProvider): string {
  return `Could not reach ${remoteProviderName(provider)}. Try again.`;
}

/**
 * Why a call that needs a token for the repository at `path` on `provider` holds none, in words: the
 * condition its lender refused a loan for (an expired link says it expired), or, with none, that
 * the host is not connected here. The same words on every surface that reads, whatever it reads.
 */
export function unlentWords(provider: RemoteProvider, path: string): string {
  const reason = readUnlentReason();
  if (reason === 'UNAVAILABLE') return unavailableWords(provider);
  if (!reason || reason === 'NOT_CONNECTED') return `Connect ${remoteProviderName(provider)} to read ${path}.`;
  // A GitLab namespace may hold groups within groups: the name is the last segment.
  const split = path.lastIndexOf('/');
  return gitHostRefusalWords({ condition: reason }, { provider, owner: path.slice(0, split), repository: path.slice(split + 1) });
}

/**
 * The credential of the loan this runs in, where it was lent for the repository at `path` on
 * `host`; otherwise undefined. A loan for one host never answers for another host's repository of
 * the same path.
 */
export function lentFor(host: string, path: string): GitHostCredential | undefined {
  const credential = readGitHostScope();
  if (!credential || credential.host.toLowerCase() !== host.toLowerCase()) return undefined;
  return `${credential.repository.owner}/${credential.repository.name}`.toLowerCase() === path.toLowerCase() ? credential : undefined;
}
