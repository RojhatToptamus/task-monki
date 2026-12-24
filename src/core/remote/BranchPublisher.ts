import type { BranchPublicationRecord, Task, WorktreeRecord } from '../../shared/contracts';
import { UNATTENDED_GIT_ENV, UNTRUSTED_CHECKOUT_GIT_ENV, git, gitSucceeds, isGitObjectId } from '../git/gitCli';
import { inspectExistingWorkSnapshot } from '../git/GitSnapshotService';
import { readPushedChanges } from '../git/pushedChanges';
import { GitHostTokenRefusedError } from '../githost/GitHostLender';
import type { PushProtection } from './PullRequestDelivery';
import { gitHostGitAddress } from './RemoteCheckout';

/*
 * Publishing a task's branch, the same on every Git host: Git pushes the commit Task
 * Monki read, inside the operation's loan, over https to the host's own address, with no hook. What
 * a host refuses to take from Task Monki is its adapter's `pushProtection`.
 */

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
  /** What the delivering host refuses to take from Task Monki: a change to one of its paths is not pushed. */
  protection?: PushProtection;
  /**
   * The task branch's heads on the remote that Task Monki recorded (the last it pushed, its pull
   * request's observed head): where the push's change starts. Not read for a pull request's branch.
   */
  remoteHeads?: ReadonlyArray<string | undefined>;
}): Promise<Omit<BranchPublicationRecord, 'id' | 'requestedAt' | 'updatedAt'> & { refused?: GitHostTokenRefusedError }> {
  const remoteName = input.remoteName ?? 'origin';
  const branchName = input.remoteBranch ?? input.worktree.branchName;
  const external = input.worktree.ownership === 'EXTERNAL';
  const headSha = input.expectedHeadSha;
  const base = {
    taskId: input.task.id, iterationId: input.worktree.iterationId, worktreeId: input.worktree.id,
    remoteName, branchName, remoteRef: `${remoteName}/${branchName}`, headSha,
    ...(input.remoteUrl ? { remoteUrl: input.remoteUrl } : {}),
    ...(input.remoteBranch && input.previousRemoteSha ? { previousRemoteSha: input.previousRemoteSha } : {})
  };
  if (!isGitObjectId(headSha)) return { ...base, status: 'FAILED', error: 'Publishing needs the full commit Task Monki read.' };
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
  // What the push changes is read before anything is sent, the same on every host, so nothing lands partly.
  const changes = await readPushedChanges({
    cwd: input.worktree.worktreePath, base: input.worktree.baseSha, head: headSha,
    // A pull request's branch is leased on its observed head.
    remoteHeads: input.remoteBranch ? [input.previousRemoteSha] : input.remoteHeads ?? [],
    protectedPaths: input.protection?.paths ?? []
  });
  const refused = changes.protectedChange && input.protection?.refusal(changes.protectedChange, changes.remoteAhead);
  if (refused) return { ...base, status: 'FAILED', ...refused };
  // Git LFS uploads its files from a pre-push hook, and a push holding the person's token runs no
  // repository hook (`loanConnection`): it would land pointers whose files never reach the server.
  if (await holdsLfsFiles(input.worktree.worktreePath, changes.paths)) {
    return { ...base, status: 'FAILED', error: 'This change holds Git LFS files, which Task Monki does not push. Push it yourself.' };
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
      if (error instanceof GitHostTokenRefusedError) return { ...base, status: 'FAILED', error: publishBranchErrorMessage(error), refused: error };
      const refused = protectedPushRefusal(error, input.protection);
      if (refused) return { ...base, status: 'FAILED', ...refused };
      if (isRejectedPushError(error)) {
        return { ...base, status: 'FAILED', error: 'Remote branch has newer commits' };
      }
      return reconcileBranchPublication({
        task: input.task,
        worktree: input.worktree,
        remoteName,
        remoteBranch: branchName,
        previousRemoteSha: input.previousRemoteSha,
        expectedHeadSha: headSha,
        failureDetail: publishBranchErrorMessage(error)
      });
    }
  }
  if (external) {
    if (!input.remoteUrl || !input.expectedHeadSha || !input.expectedGitCommonDir) {
      throw new Error('External publication requires a verified commit and an explicit destination.');
    }
    try {
      const snapshot = await inspectExistingWorkSnapshot(input.worktree);
      if (snapshot.headSha !== headSha || snapshot.gitCommonDir !== input.expectedGitCommonDir ||
          snapshot.stagedCount || snapshot.unstagedCount || snapshot.untrackedCount ||
          snapshot.conflictedCount || snapshot.operationInProgress) {
        throw new Error('The external checkout changed before publication. Refresh and try again.');
      }
    } catch (error) {
      return { ...base, status: 'FAILED', error: errorMessage(error) };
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
    if (error instanceof GitHostTokenRefusedError) return { ...base, status: 'FAILED', error: publishBranchErrorMessage(error), refused: error };
    const refused = protectedPushRefusal(error, input.protection);
    if (refused) return { ...base, status: 'FAILED', ...refused };
    const pushError = publishBranchErrorMessage(error);
    if (isRejectedPushError(error)) {
      return {
        ...base,
        status: 'FAILED',
        error: pushError
      };
    }
    return reconcileBranchPublication({
      task: input.task,
      worktree: input.worktree,
      remoteName,
      remoteUrl: input.remoteUrl,
      expectedHeadSha: headSha,
      failureDetail: pushError
    });
  }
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
    return { ...base, status: 'AMBIGUOUS', error: 'The interrupted push has no recorded destination. Inspect the remote before retrying.' };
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
        `Could not confirm the remote branch after an interrupted push: ${errorMessage(error)}` +
        (input.failureDetail ? ` Original push error: ${input.failureDetail}` : '')
    };
  }
  if (!remoteHeadSha) {
    return {
      ...base,
      status: 'FAILED',
      error:
        input.failureDetail ??
        'Branch publication was interrupted before the remote ref was created. Retry is safe.'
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
      error: input.failureDetail ?? 'The push did not reach the remote branch. Retry is safe.'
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

/** Whether a file a push changes is stored with Git LFS, by its attributes. */
async function holdsLfsFiles(cwd: string, changed: readonly string[]): Promise<boolean> {
  if (!changed.length) return false;
  // `path NUL attribute NUL value NUL` for each file.
  const fields = (await git(cwd, ['check-attr', '-z', '--stdin', 'filter'], { stdin: `${changed.join('\0')}\0` })).split('\0');
  return fields.some((value, index) => index % 3 === 2 && value === 'lfs');
}

/** The host's own refusal of a push for a protected path, as its adapter reads the push's output: nothing landed. */
function protectedPushRefusal(error: unknown, protection: PushProtection | undefined): Pick<BranchPublicationRecord, 'condition' | 'error'> | undefined {
  const paths = protection?.refusedPaths(pushOutput(error));
  return paths?.length ? protection!.refusal({ cause: 'OWN', paths }, false) : undefined;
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
