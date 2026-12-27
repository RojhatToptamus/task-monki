import type { BranchPublicationRecord, Task, WorktreeRecord } from '../../shared/contracts';
import { UNATTENDED_GIT_ENV, UNTRUSTED_CHECKOUT_GIT_ENV, git, gitSucceeds, isGitObjectId } from '../git/gitCli';
import { inspectExistingWorkSnapshot } from '../git/GitSnapshotService';
import { readPushedPaths } from '../git/pushedChanges';
import { GitHostTokenRefusedError } from '../githost/GitHostLender';
import type { PullRequestDelivery } from './PullRequestDelivery';
import { gitHostGitAddress } from './RemoteCheckout';
import { UserFacingError } from '../../shared/userFacingError';

/*
 * Publishing a task's branch, the same on every Git host: Git pushes the commit Task
 * Monki read, inside the operation's loan, over https to the host's own address, with no hook. How a
 * host words its refusal of a push the person can make themselves is its adapter's `pushRefusal`.
 */

/** What `publishBranch` found: the record, and for the caller alone what stands behind a failure. */
export interface PublishedBranch extends Omit<BranchPublicationRecord, 'id' | 'requestedAt' | 'updatedAt'> {
  /** The host refused the loan's token. */
  refused?: GitHostTokenRefusedError;
  /** `error` is Git's own output, not a sentence for the person. */
  gitOutput?: true;
}

export async function publishBranch(input: {
  task: Task;
  worktree: WorktreeRecord;
  remoteName?: string;
  remoteUrl?: string;
  /**
   * A managed task's verified push address: the push goes there, not to the remote read again by
   * name. Unlike an external checkout's `remoteUrl`, it is not recorded: recovery reads the remote
   * by name.
   */
  pushUrl?: string;
  /** The commit Task Monki read and publishes: never what the worktree has out now. */
  expectedHeadSha: string;
  expectedGitCommonDir?: string;
  /**
   * The branch of an opened pull request. The commit goes to that exact
   * branch, fast-forward only, without changing upstream configuration.
   */
  remoteBranch?: string;
  /** The branch's commit before this push, when known: still there means the push did not land. */
  previousRemoteSha?: string;
  /** The delivering host's reading of a push it refused. */
  refusal?: PullRequestDelivery['pushRefusal'];
}): Promise<PublishedBranch> {
  const remoteName = input.remoteName ?? 'origin';
  const branchName = input.remoteBranch ?? input.worktree.branchName;
  const external = input.worktree.ownership === 'EXTERNAL';
  const headSha = input.expectedHeadSha;
  const base = {
    taskId: input.task.id, iterationId: input.worktree.iterationId, worktreeId: input.worktree.id,
    remoteName, branchName, remoteRef: `${remoteName}/${branchName}`, headSha,
    ...(input.remoteUrl ? { remoteUrl: input.remoteUrl } : {}),
    ...(input.previousRemoteSha ? { previousRemoteSha: input.previousRemoteSha } : {})
  };
  if (!isGitObjectId(headSha)) return { ...base, status: 'FAILED', error: 'The branch’s last commit could not be read. Refresh, then push again.' };
  if (!external) {
    // The commit published is the one Task Monki read, on the task's own branch: whatever the
    // worktree has out now is not trusted.
    const refused = await unverifiedTaskCommit(input.worktree, headSha, !input.remoteBranch);
    if (refused) return { ...base, status: 'FAILED', error: refused };
  }
  // A pull request's branch moves only forward from the head last observed,
  // and only while it is still there: the lease refuses a branch that moved
  // or was deleted after its merge, and its author's hooks do not run.
  if (input.remoteBranch && (!input.previousRemoteSha ||
      !await gitSucceeds(input.worktree.worktreePath, ['merge-base', '--is-ancestor', input.previousRemoteSha, headSha]))) {
    return { ...base, status: 'FAILED', error: 'Push update only adds commits on top of the pull request.' };
  }
  if (input.remoteBranch) {
    try {
      await git(input.worktree.worktreePath, [
        'push', '--no-follow-tags', '--recurse-submodules=no',
        `--force-with-lease=refs/heads/${branchName}:${input.previousRemoteSha}`,
        '--', await gitHostAddress(input.worktree.worktreePath, remoteName), `${headSha}:refs/heads/${branchName}`
      ], { timeout: 120_000, env: { GIT_TERMINAL_PROMPT: '0', ...UNTRUSTED_CHECKOUT_GIT_ENV } });
      return { ...base, status: 'PUSHED' };
    } catch (error) {
      // The host refused the loan's token: the push did not land, and the caller hears it as that.
      if (error instanceof GitHostTokenRefusedError) return { ...base, status: 'FAILED', error: publishBranchErrorMessage(error), refused: error, gitOutput: true };
      const refused = input.refusal?.(pushOutput(error));
      if (refused) return { ...base, status: 'FAILED', error: refused };
      if (isRejectedPushError(error)) {
        return { ...base, status: 'FAILED', error: 'Remote branch has newer commits' };
      }
      return afterFailedPush(await reconcileBranchPublication({
        task: input.task,
        worktree: input.worktree,
        remoteName,
        remoteBranch: branchName,
        previousRemoteSha: input.previousRemoteSha,
        expectedHeadSha: headSha,
        failureDetail: publishBranchErrorMessage(error)
      }));
    }
  }
  if (external) {
    if (!input.remoteUrl || !input.expectedHeadSha || !input.expectedGitCommonDir) {
      throw new UserFacingError('Refresh the checkout, then push again.');
    }
    try {
      const snapshot = await inspectExistingWorkSnapshot(input.worktree);
      if (snapshot.headSha !== headSha || snapshot.gitCommonDir !== input.expectedGitCommonDir ||
          snapshot.stagedCount || snapshot.unstagedCount || snapshot.untrackedCount ||
          snapshot.conflictedCount || snapshot.operationInProgress) {
        throw new UserFacingError('The checkout changed meanwhile. Refresh, then push again.');
      }
    } catch (error) {
      return { ...base, status: 'FAILED', error: errorMessage(error), ...(error instanceof UserFacingError ? {} : { gitOutput: true }) };
    }
  }
  try {
    const env = { GIT_TERMINAL_PROMPT: '0', ...UNATTENDED_GIT_ENV };
    await git(input.worktree.worktreePath, [
      'push', '--no-follow-tags', '--recurse-submodules=no', '--',
      await gitHostAddress(input.worktree.worktreePath, external ? input.remoteUrl! : input.pushUrl ?? remoteName), `${headSha}:refs/heads/${branchName}`
    ], { timeout: 120_000, env });
    if (!external) {
      // What `push --set-upstream` to the remote did: its copy of the branch, and the branch
      // following it, which the branch's evidence reads.
      await git(input.worktree.worktreePath, ['update-ref', `refs/remotes/${remoteName}/${branchName}`, headSha]);
      await git(input.worktree.worktreePath, ['config', `branch.${branchName}.remote`, remoteName]);
      await git(input.worktree.worktreePath, ['config', `branch.${branchName}.merge`, `refs/heads/${branchName}`]);
    }
    return {
      ...base,
      status: 'PUSHED'
    };
  } catch (error) {
    if (error instanceof GitHostTokenRefusedError) return { ...base, status: 'FAILED', error: publishBranchErrorMessage(error), refused: error, gitOutput: true };
    const refused = input.refusal?.(pushOutput(error));
    if (refused) return { ...base, status: 'FAILED', error: refused };
    const pushError = publishBranchErrorMessage(error);
    if (isRejectedPushError(error)) {
      return {
        ...base,
        status: 'FAILED',
        error: pushError
      };
    }
    return afterFailedPush(await reconcileBranchPublication({
      task: input.task,
      worktree: input.worktree,
      remoteName,
      remoteUrl: input.remoteUrl,
      previousRemoteSha: input.previousRemoteSha,
      expectedHeadSha: headSha,
      failureDetail: pushError
    }));
  }
}

/** The remote read after a push Git failed: where it did not land, the record holds Git's output. */
function afterFailedPush(publication: PublishedBranch): PublishedBranch {
  return publication.status === 'FAILED' ? { ...publication, gitOutput: true } : publication;
}

/**
 * Whether a push of `head` changes a file stored with Git LFS, by its attributes. LFS uploads its
 * files from a pre-push hook, and a push holding the person's token runs no repository hook
 * (`loanConnection`): it would land pointers whose files never reach the server.
 */
export async function pushesLfsFiles(input: Parameters<typeof readPushedPaths>[0]): Promise<boolean> {
  const changed = await readPushedPaths(input);
  if (!changed.length) return false;
  // `path NUL attribute NUL value NUL` for each file.
  const fields = (await git(input.cwd, ['check-attr', '-z', '--stdin', 'filter'], { stdin: `${changed.join('\0')}\0` })).split('\0');
  return fields.some((value, index) => index % 3 === 2 && value === 'lfs');
}

export async function reconcileBranchPublication(input: {
  task: Task;
  worktree: WorktreeRecord;
  remoteName: string;
  remoteUrl?: string;
  /** The recorded destination branch when it differs from the task branch. */
  remoteBranch?: string;
  /** The branch's commit before the push; finding it unchanged proves the push did not land. */
  previousRemoteSha?: string;
  expectedHeadSha?: string;
  failureDetail?: string;
}): Promise<Omit<BranchPublicationRecord, 'id' | 'requestedAt' | 'updatedAt'>> {
  const branchName = input.remoteBranch ?? input.worktree.branchName;
  const base = {
    taskId: input.task.id,
    iterationId: input.worktree.iterationId,
    worktreeId: input.worktree.id,
    remoteName: input.remoteName,
    ...(input.remoteUrl ? { remoteUrl: input.remoteUrl } : {}),
    branchName,
    remoteRef: `${input.remoteName}/${branchName}`,
    headSha: input.expectedHeadSha,
    // Kept on an unconfirmed record, so a later check can still prove the push did not land.
    ...(input.previousRemoteSha ? { previousRemoteSha: input.previousRemoteSha } : {})
  };
  let remoteHeadSha: string | undefined;
  if (input.worktree.ownership === 'EXTERNAL' && !input.remoteUrl) {
    return { ...base, status: 'AMBIGUOUS', error: 'It is not clear where the last push went. Check the branch on the remote, then push again.' };
  }
  try {
    const output = await git(input.worktree.worktreePath, [
      'ls-remote',
      '--heads',
      '--',
      await gitHostAddress(input.worktree.worktreePath, input.remoteUrl ?? input.remoteName),
      `refs/heads/${branchName}`
    ]);
    remoteHeadSha = output.trim().split(/\s+/)[0] || undefined;
  } catch (error) {
    return {
      ...base,
      status: 'AMBIGUOUS',
      error:
        // The first line is for the person, and the rest what Git said.
        `It is not clear whether the last push arrived. Push again to find out.\n${errorMessage(error)}` +
        (input.failureDetail ? ` Original push error: ${input.failureDetail}` : '')
    };
  }
  if (!remoteHeadSha) {
    return {
      ...base,
      status: 'FAILED',
      error:
        input.failureDetail ??
        'The push stopped before it reached the remote. Push again.'
    };
  }
  if (input.expectedHeadSha && remoteHeadSha === input.expectedHeadSha) {
    return {
      ...base,
      status: 'PUSHED'
    };
  }
  if (input.previousRemoteSha && remoteHeadSha === input.previousRemoteSha) {
    return {
      ...base,
      status: 'FAILED',
      error: input.failureDetail ?? 'The push did not reach the remote. Push again.'
    };
  }
  return {
    ...base,
    status: 'AMBIGUOUS',
    error: input.expectedHeadSha
      ? `Remote branch is at ${remoteHeadSha.slice(0, 12)}, not the attempted ${input.expectedHeadSha.slice(0, 12)}. Sync or inspect the remote before retrying.`
      : `Remote branch exists at ${remoteHeadSha.slice(0, 12)}, but the interrupted attempt did not record its local head. Inspect the remote before retrying.`
  };
}

/**
 * Why a managed worktree's commit is not the one to publish, or nothing: its branch must still point
 * at it, and a task's own commit builds on the task's base.
 */
async function unverifiedTaskCommit(worktree: WorktreeRecord, headSha: string, fromBase: boolean): Promise<string | undefined> {
  const tip = await git(worktree.worktreePath, ['rev-parse', '--verify', '--quiet', `refs/heads/${worktree.branchName}^{commit}`])
    .then((value) => value.trim(), () => undefined);
  if (tip !== headSha) return `${worktree.branchName} is not at the commit Task Monki read. Refresh and try again.`;
  if (fromBase && !await gitSucceeds(worktree.worktreePath, ['merge-base', '--is-ancestor', worktree.baseSha, headSha])) {
    return `The commit does not build on the task's base. Inspect ${worktree.branchName} before publishing.`;
  }
  return undefined;
}

/** Where Git reaches `destination`, a remote's name or an address: a Git host's repository as `gitHostGitAddress` says, anything else as it is. */
async function gitHostAddress(cwd: string, destination: string): Promise<string> {
  const url = /^[A-Za-z0-9._-]+$/u.test(destination)
    ? (await git(cwd, ['remote', 'get-url', '--push', '--', destination]).catch(() => '')).trim()
    : destination;
  return (url && gitHostGitAddress(url)) || destination;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function publishBranchErrorMessage(error: unknown): string {
  const message = errorMessage(error);
  if (isRejectedPushError(error)) {
    return 'Remote branch has newer commits';
  }
  return message;
}

/** Everything a failed push printed, with its error. */
function pushOutput(error: unknown): string {
  const execError: { stdout?: string | Buffer; stderr?: string | Buffer } =
    typeof error === 'object' && error !== null ? (error as { stdout?: string | Buffer; stderr?: string | Buffer }) : {};
  return [errorMessage(error), bufferToString(execError.stdout), bufferToString(execError.stderr)].join('\n');
}

function isRejectedPushError(error: unknown): boolean {
  const normalized = pushOutput(error).toLowerCase();
  return (
    normalized.includes('fetch first') ||
    normalized.includes('non-fast-forward') ||
    normalized.includes('remote contains work') ||
    normalized.includes('updates were rejected') ||
    // A lease that no longer holds: the branch moved or was deleted, and nothing landed.
    normalized.includes('stale info')
  );
}

function bufferToString(value: string | Buffer | undefined): string {
  if (typeof value === 'string') {
    return value;
  }
  return value?.toString('utf8') ?? '';
}
