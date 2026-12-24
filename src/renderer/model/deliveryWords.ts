import {
  remoteProviderForHost,
  type RemoteProvider,
  type Repository,
  type Task
} from '../../shared/contracts';
import { gitHostRepositoryOf } from './repositories';

/**
 * The platform that delivers a task, read as core reads it: its repository's record, a Git host's
 * repository or a folder's remote on a host folders deliver to (`gitHostRepositoryOf`). Where
 * this client holds no record of the repository (a runner's task), the platform it was opened from
 * or its recorded pull request's says it. GitHub otherwise, whose words a Local only task never shows.
 */
export function deliveryProvider(
  task: Pick<Task, 'remoteSource'> & { projection: Pick<Task['projection'], 'githubPullRequestUrl'> },
  repository?: Pick<Repository, 'kind' | 'gitHost' | 'remotes'>
): RemoteProvider {
  const recorded = repository ? gitHostRepositoryOf(repository).gitHost?.provider : undefined;
  if (recorded) return recorded;
  if (task.remoteSource) return task.remoteSource.provider;
  const url = task.projection.githubPullRequestUrl;
  if (url) {
    try {
      const provider = remoteProviderForHost(new URL(url).host);
      if (provider) return provider;
    } catch {
      // An unreadable URL says nothing about the platform.
    }
  }
  return 'GITHUB';
}

/** What the platform calls its pull request, short: PR on GitHub, MR on GitLab. */
export function deliveryNoun(provider: RemoteProvider): 'PR' | 'MR' {
  return provider === 'GITLAB' ? 'MR' : 'PR';
}
