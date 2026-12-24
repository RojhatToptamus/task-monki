import { HostError } from '../../shared/host/errors';
import type { GitIdentity } from '../../shared/taskCommits';
import { gitSucceeds } from './gitCli';

/**
 * The environment of a commit in `checkoutPath`. The person's own Git names its author and
 * committer; where it names none, `kept` does, the name and email the person gave Task Monki.
 * Git never guesses them from the computer's name.
 */
export async function commitIdentityEnvironment(checkoutPath: string, kept: GitIdentity | undefined): Promise<Record<string, string>> {
  const named = await Promise.all(['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((variable) =>
    gitSucceeds(checkoutPath, ['-c', 'user.useConfigOnly=true', 'var', variable])));
  if (named.every(Boolean)) return {};
  if (!kept) throw new HostError('COMMIT_IDENTITY_REQUIRED', 'Git has no name and email for your commits.');
  return {
    GIT_AUTHOR_NAME: kept.name, GIT_AUTHOR_EMAIL: kept.email, GIT_COMMITTER_NAME: kept.name, GIT_COMMITTER_EMAIL: kept.email
  };
}
