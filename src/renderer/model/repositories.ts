import type { Repository } from '../../shared/contracts';
import { folderRemote, selectRemoteRepositories, type RemoteProvider } from '../../shared/remoteWork';

export interface RepositoryOption {
  id: string;
  path: string;
  name: string;
  displayPath: string;
  taskCount: number;
  status: Repository['status'];
  /** What its second part is, where a picker mixes kinds: a checkout path, or a name such as its owner. */
  detail?: 'path' | 'name';
  /**
   * The Git host repository its delivery reaches: a Git host's repository is its record's; a
   * folder added by hand reaches its remote on a host folders deliver to, `origin` first. Its host's
   * card says where it stands.
   */
  gitHost?: { provider: RemoteProvider; owner: string; name: string };
}

export function gitHostRepositoryOf(repository: Pick<Repository, 'kind' | 'gitHost' | 'remotes'>): Pick<RepositoryOption, 'gitHost'> {
  if (repository.kind === 'GIT_HOST' && repository.gitHost) {
    const { provider, owner, name } = repository.gitHost;
    return { gitHost: { provider, owner, name } };
  }
  const remote = repository.kind === 'FOLDER' ? folderRemote(selectRemoteRepositories(repository.remotes ?? [])) : undefined;
  if (!remote) return {};
  // A GitLab project's namespace may hold groups within groups: the name is its last segment.
  const split = remote.path.lastIndexOf('/');
  return { gitHost: { provider: remote.provider, owner: remote.path.slice(0, split), name: remote.path.slice(split + 1) } };
}

export type RepositorySetupState = 'loading' | 'needsRepository' | 'needsReview' | 'complete';

export function repositoryName(repositoryPath: string): string {
  const normalized = repositoryPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? normalized;
}

export function repositoryDisplayPath(repositoryPath: string): string {
  const normalized = repositoryPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  const suffix = parts.slice(-2).join('/');
  return suffix && parts.length > 2 ? `…/${suffix}` : normalized.replace(/\\/g, '/');
}

/** A full path with the user's home folder written as `~`, for display only. */
export function abbreviateHomePath(repositoryPath: string): string {
  return repositoryPath.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, '~');
}

export function filterRepositoryOptions(
  options: readonly RepositoryOption[],
  query: string
): RepositoryOption[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [...options];
  return options.filter((option) =>
    `${option.name}\n${option.path}`.toLocaleLowerCase().includes(normalizedQuery)
  );
}

/** How many tasks each repository holds, by its id. */
export function repositoryTaskCounts(tasks: ReadonlyArray<{ repositoryId: string }>): Map<string, number> {
  const taskCounts = new Map<string, number>();
  for (const task of tasks) taskCounts.set(task.repositoryId, (taskCounts.get(task.repositoryId) ?? 0) + 1);
  return taskCounts;
}

export function buildRepositoryOptions(input: {
  repositories: Repository[];
  tasks: Array<{ repositoryId: string }>;
}): RepositoryOption[] {
  const taskCounts = repositoryTaskCounts(input.tasks);
  const displayPaths = buildDistinctRepositoryDisplayPaths(input.repositories);
  return input.repositories.map((repository) => ({
    id: repository.id,
    path: repository.path,
    name: repository.name,
    displayPath: displayPaths.get(repository.id) ?? repositoryDisplayPath(repository.path),
    taskCount: taskCounts.get(repository.id) ?? 0,
    status: repository.status,
    ...gitHostRepositoryOf(repository)
  }));
}

function buildDistinctRepositoryDisplayPaths(
  repositories: readonly Repository[]
): Map<string, string> {
  const pathParts = repositories.map((repository) => ({
    id: repository.id,
    normalizedPath: repository.path.replace(/[\\/]+$/, '').replace(/\\/g, '/'),
    parts: repository.path.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean)
  }));
  const displayPaths = new Map<string, string>();

  for (const candidate of pathParts) {
    let suffixLength = Math.min(2, candidate.parts.length);
    while (
      suffixLength < candidate.parts.length &&
      pathParts.some(
        (other) =>
          other.id !== candidate.id &&
          other.parts
            .slice(-suffixLength)
            .join('/')
            .toLocaleLowerCase() ===
            candidate.parts.slice(-suffixLength).join('/').toLocaleLowerCase()
      )
    ) {
      suffixLength += 1;
    }
    const suffix = candidate.parts.slice(-suffixLength).join('/');
    displayPaths.set(
      candidate.id,
      suffixLength < candidate.parts.length ? `…/${suffix}` : candidate.normalizedPath
    );
  }

  return displayPaths;
}

export function resolveSelectedRepositoryId(
  options: RepositoryOption[],
  requestedRepositoryId: string
): string {
  if (requestedRepositoryId && options.some((option) => option.id === requestedRepositoryId)) {
    return requestedRepositoryId;
  }
  return options.find((option) => option.status === 'AVAILABLE')?.id ?? options[0]?.id ?? '';
}

export function resolveRepositorySetupState(input: {
  loading: boolean;
  options: RepositoryOption[];
  activeRepositoryId: string;
  firstLaunchSetupCompleted: boolean;
}): RepositorySetupState {
  if (input.loading) {
    return 'loading';
  }
  // Setup can finish without a folder: New task also lists the repositories of the person's teams.
  if (input.firstLaunchSetupCompleted) {
    return 'complete';
  }
  return !input.activeRepositoryId && input.options.length === 0 ? 'needsRepository' : 'needsReview';
}
