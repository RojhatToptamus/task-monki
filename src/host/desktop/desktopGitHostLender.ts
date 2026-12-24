import type { TaskManagerService } from '../../core/app/TaskManagerService';
import {
  GitHostConditionError, withGitHostLoan, withoutGitHostLoan, type GitHostCredential, type GitHostLender, type GitHostLoanRequest
} from '../../core/githost/GitHostLender';
import { gitHubLoanCredential } from '../../core/github/GitHubApi';
import { gitLabLoanCredential } from '../../core/gitlab/GitLabApi';
import { httpsRepositoryAddresses } from '../../core/remote/RemoteCheckout';
import { RemoteWorkError } from '../../core/remote/RemoteWorkError';
import type { GitHostLendRequest, GitHostLoan, GitHostLoanRefusal } from '../../shared/host/desktopHost';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';
import type { GitHostOperation } from '../../shared/gitHost';
import type { OperationName } from '../../shared/host/operations';
import type { GitHostAccess } from '../dispatcher';

export interface DesktopLoanRequest extends GitHostLoanRequest {
  /** The Git host and its repository the operation reaches (`gitHostTarget`). */
  provider: RemoteProvider;
  repository: { owner: string; name: string };
}

/** A loan of main's, with the host whose link lent it. */
export interface DesktopLoan extends GitHostCredential {
  provider: RemoteProvider;
}

/** Electron main's side of This computer's Git host links: a loan for one operation, and a host's refusal of a token it lent. */
export interface DesktopGitHostMain {
  lend(request: GitHostLendRequest): Promise<{ ok: true; loan: GitHostLoan } | { ok: false; refusal: GitHostLoanRefusal }>;
  refused(provider: RemoteProvider): void;
}

/** Each host's credential from what main lent: its token's check and the user name Git sends, from its adapter. */
const LOAN_CREDENTIAL: Record<RemoteProvider, typeof gitHubLoanCredential> = { GITHUB: gitHubLoanCredential, GITLAB: gitLabLoanCredential };

/**
 * This computer's Git host lender: Electron main holds the person's link to each Git host, and
 * lends its token for one operation on one repository by a typed message (`git-host-lend`), as it
 * lends a connection's key. The token may go to the addresses main names and the checkout's
 * own https addresses of that repository; the person main names authors and commits under it.
 * Nothing is kept here: a loan ends with its operation. When the host refused the token meanwhile,
 * main hears it for that host: GitHub's next loan refreshes the sign-in, and a GitLab token GitLab
 * no longer takes expires.
 */
export class DesktopGitHostLender implements GitHostLender<DesktopLoanRequest, DesktopLoan> {
  constructor(private readonly main: DesktopGitHostMain) {}

  async lend(request: DesktopLoanRequest): Promise<DesktopLoan> {
    const { provider, repository } = request;
    const answer = await this.main.lend({ provider, repository, operation: request.operation });
    if (!answer.ok) {
      const host = remoteProviderName(provider);
      if (answer.refusal === 'UNAVAILABLE') throw new RemoteWorkError('FAILED', `Could not reach ${host} to refresh the sign-in. Try again.`);
      throw new GitHostConditionError(answer.refusal, { provider, owner: repository.owner, repository: repository.name });
    }
    // The checkout's own https addresses first: where its remote is https, Git goes where it always did.
    const own = await httpsRepositoryAddresses(request.repositoryPath, provider, repository);
    const credential = LOAN_CREDENTIAL[provider]({
      token: answer.loan.token, repository, urls: [...new Set([...own, ...answer.loan.urls])], identity: answer.loan.identity,
      ...(answer.loan.login ? { login: answer.loan.login } : {})
    });
    return { ...credential, provider };
  }

  release(loan: DesktopLoan, refused: boolean): void {
    // Main keeps no record of a loan; it hears only that the host refused one.
    if (refused) this.main.refused(loan.provider);
  }
}

/**
 * The step of each operation that reaches a Git host. Committing a task's work for delivery borrows
 * as delivering does, since the person the loan names commits it.
 */
export const GIT_HOST_STEPS: Readonly<Partial<Record<OperationName, GitHostOperation>>> = {
  listRemoteWork: 'LIST',
  createTask: 'ISSUE',
  openPullRequest: 'PULL_REQUEST',
  syncPullRequest: 'PULL_REQUEST',
  inspectWorktreePreparation: 'FETCH',
  prepareWorktree: 'FETCH',
  refinePrompt: 'FETCH',
  createDesign: 'FETCH',
  mergePullRequestUpdate: 'FETCH',
  refreshGitHub: 'REFRESH',
  createDeliveryCommit: 'DELIVER',
  createPullRequest: 'DELIVER',
  markPullRequestReady: 'READY',
  replyToPullRequest: 'REPLY',
  resolvePullRequestDiscussion: 'RESOLVE',
  mergePullRequest: 'MERGE',
  rerunPullRequestChecks: 'RERUN',
  readPullRequestMergeOptions: 'MERGE_OPTIONS',
  readPullRequestCheckLogs: 'CHECK_LOGS'
};

/** The steps that act as the person: they stop when nothing is lent. */
const ACTS_AS_PERSON: ReadonlySet<GitHostOperation> = new Set(['DELIVER', 'READY', 'REPLY', 'RESOLVE', 'MERGE', 'RERUN']);

/**
 * Runs each of this computer's calls that reaches a Git host in a loan of its own: for the call's
 * Git host repository (`gitHostTarget`) and the operation its step is. Creating a task borrows only
 * for an issue, and recovering a worktree never. A step that acts as the person stops when nothing
 * is lent, with the condition's words; a read goes ahead without a loan, offline too, and fails only
 * if it reaches the host, with that condition's words. A call that reaches no Git host repository
 * borrows nothing.
 */
export function desktopGitHostAccess(service: Pick<TaskManagerService, 'gitHostTarget'>, lender: DesktopGitHostLender): GitHostAccess {
  return async (op, input, run) => {
    const operation = GIT_HOST_STEPS[op as OperationName];
    if (!operation || !borrows(op, input)) return run();
    const target = await service.gitHostTarget((input ?? {}) as Parameters<TaskManagerService['gitHostTarget']>[0]);
    if (!target) return run();
    // Only the lender's own refusal is told apart: the call's errors are its own, and it never runs twice.
    const lending: GitHostLender<DesktopLoanRequest, DesktopLoan> = {
      lend: (request) => lender.lend(request).catch((error: unknown) => { throw new LoanRefused(error); }),
      release: (loan, refused) => lender.release(loan, refused)
    };
    try {
      return await withGitHostLoan(lending, { operation, ...target }, run);
    } catch (error) {
      if (!(error instanceof LoanRefused)) throw error;
      if (ACTS_AS_PERSON.has(operation)) throw error.cause;
      // A read goes ahead without one; a call in it that needs a token says why none was lent.
      return error.cause instanceof GitHostConditionError ? withoutGitHostLoan(error.cause.condition, run) : run();
    }
  };
}

/** Whether a call borrows at all: a task created from an issue, a worktree not recovered. */
function borrows(op: string, input: unknown): boolean {
  const fields = (input ?? {}) as { issue?: unknown; intent?: unknown };
  if (op === 'createTask') return fields.issue !== undefined;
  if (op === 'prepareWorktree') return fields.intent !== 'RECOVER';
  return true;
}

class LoanRefused extends Error {
  constructor(override readonly cause: unknown) {
    super('The loan was refused.');
  }
}
