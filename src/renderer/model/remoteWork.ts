import {
  formatRemoteWorkNumber,
  formatTaskRemoteReference,
  remoteProviderName,
  sameRemoteRepository,
  selectRemoteRepositories,
  type RemoteProvider,
  type RemoteWorkKind,
  type Repository,
  type Task
} from '../../shared/contracts';

/** The host New task reads a folder's issues and pull requests from, by its recorded remotes; none where it is Local only. */
export function folderWorkProvider(repository: Pick<Repository, 'remotes'> | undefined): RemoteProvider | undefined {
  return repository ? selectRemoteRepositories(repository.remotes)[0]?.provider : undefined;
}

export interface RemoteSourceView {
  /** `#12` (`!12` on GitLab) in its own repository; `acme/widgets#12` from another. */
  reference: string;
  url: string;
  title: string;
  providerName: string;
  kind: RemoteWorkKind;
}

/** The issue or pull request a task was opened from, for display. */
export function remoteSourceView(
  task: Pick<Task, 'remoteSource'>,
  repository?: Pick<Repository, 'remotes'>
): RemoteSourceView | undefined {
  const source = task.remoteSource;
  if (!source) return undefined;
  // In its own repository a number names it, as the platform writes it there.
  const own = Boolean(repository) && selectRemoteRepositories(repository!.remotes).some((remote) =>
    sameRemoteRepository(remote, { provider: source.provider, host: source.host, path: source.repositoryPath }));
  return {
    reference: own ? formatRemoteWorkNumber(source.provider, source.kind, source.number) : formatTaskRemoteReference(source),
    url: source.url,
    title: source.title,
    providerName: remoteProviderName(source.provider),
    kind: source.kind
  };
}

