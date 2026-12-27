import type { GitHubRepositoryRecord, GitSnapshotRecord, Repository, Task, WorktreeRecord } from '../../shared/contracts';
import type { GitHostLinkStatus } from '../../shared/gitHost';
import { folderRemote, selectRemoteRepositories, type RemoteProvider } from '../../shared/remoteWork';

/** What a task offers in place of its delivery where Task Monki does not push its branch itself. */
export interface PushYourself {
  /** The command that pushes the branch from the person's repository, while it holds commits to push. */
  command?: string;
  /** Why Task Monki does not push it, as its delivery check found. */
  reason?: string;
  /** The Git host whose link would let Task Monki deliver. */
  connects?: RemoteProvider;
  /** The folder's remotes are on no Git host Task Monki delivers to: no pull request opens from here. */
  noHost?: true;
}

/**
 * Why the person pushes a task's branch themselves, or undefined where Task Monki delivers it: the
 * folder is on no Git host; before a pull request, its host is not connected; or the last delivery
 * check found a push only the person can make: to a fork, for as long as the folder delivers there,
 * or of a commit with Git LFS files, until it is pushed.
 */
export function pushYourself(input: {
  task: Pick<Task, 'remoteSource'>;
  repository: Pick<Repository, 'kind' | 'remotes'> | undefined;
  worktree: Pick<WorktreeRecord, 'status' | 'branchName'> | undefined;
  gitSnapshot: Pick<GitSnapshotRecord, 'status' | 'headSha' | 'commitsAheadOfBase'> | undefined;
  check: Pick<GitHubRepositoryRecord, 'status' | 'host' | 'owner' | 'repo' | 'headSha' | 'error'> | undefined;
  links: Partial<Record<RemoteProvider, GitHostLinkStatus>> | undefined;
  hasPullRequest: boolean;
  /** Its host is a person's server, whose pushes go to GitHub alone. */
  server?: boolean | undefined;
}): PushYourself | undefined {
  const { repository, worktree, gitSnapshot, check, hasPullRequest } = input;
  if (repository?.kind !== 'FOLDER' || worktree?.status !== 'PRESENT') return undefined;
  const named = folderRemote(selectRemoteRepositories(repository.remotes));
  const remote = input.server && named?.provider !== 'GITHUB' ? undefined : named;
  const link = remote && input.links?.[remote.provider];
  const connects = !hasPullRequest && link && link.state !== 'connected' ? remote.provider : undefined;
  const fork = check?.status === 'FORK' && remote?.host === check.host && remote?.path === `${check.owner}/${check.repo}`;
  const lfs = check?.status === 'LFS_FILES' && check.headSha === gitSnapshot?.headSha && gitSnapshot?.status !== 'PUSHED';
  const reason = fork || lfs ? check.error : undefined;
  if (hasPullRequest ? !reason : remote && !connects && !reason) return undefined;
  const remotes = repository.remotes.filter((candidate) => candidate.direction === 'push').map((candidate) => candidate.name);
  const remoteName = remote?.remoteName ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
  const pushes = gitSnapshot?.status === 'COMMITTED_UNPUSHED' && gitSnapshot.commitsAheadOfBase > 0;
  // A task opened from a pull request pushes to that pull request's branch, under its name there.
  const opened = input.task.remoteSource?.pullRequest?.headRefName;
  const target = opened ? [shellWord(`${worktree.branchName}:${opened}`)] : [shellWord(worktree.branchName)];
  return {
    ...(remoteName && pushes ? { command: ['git push', ...(opened ? [] : ['-u']), shellWord(remoteName), ...target].join(' ') } : {}),
    ...(reason ? { reason } : {}),
    ...(connects ? { connects } : {}),
    ...(remote ? {} : { noHost: true as const })
  };
}

/** A name as one word of a shell command: quoted where it holds anything a shell would read. */
function shellWord(name: string): string {
  return /^[\w./:-]+$/u.test(name) ? name : `'${name.replace(/'/gu, `'\\''`)}'`;
}
