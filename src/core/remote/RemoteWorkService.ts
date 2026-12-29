import {
  INVISIBLE_CHARACTERS,
  REMOTE_WORK_LIMITS,
  formatRemoteWorkNumber,
  parseRemoteWorkReference,
  remoteWorkKey,
  taskRemoteSourceRef,
  remoteWorkNoun,
  type ListRemoteWorkRequest,
  type RemoteChange,
  type RemoteProvider,
  type RemoteRepositoryOption,
  type RemoteWorkKind,
  type RemoteWorkListing,
  type RemoteWorkRef,
  type RemoteWorkSnapshot,
  type RemoteWorkSummary,
  type TaskRemoteSource
} from '../../shared/remoteWork';
import type { Repository, Task } from '../../shared/contracts';
import {
  fetchRemoteObjects,
  hasCommit,
  isAncestor,
  listCheckoutRemoteRepositories,
  mergeBase,
  requireCheckoutRemote
} from './RemoteCheckout';
import { isGitObjectId } from '../git/gitCli';
import { RemoteWorkError, remoteWorkUnavailable } from './RemoteWorkError';
import type { RemotePullRequest, RemoteWorkReader } from './RemoteWorkReader';

/** A remote item read for a new task: the identity to keep and the text agents read. */
export interface CapturedRemoteWork {
  source: Omit<TaskRemoteSource, 'snapshotArtifactId'>;
  snapshot: string;
}

/** A pull request whose exact head and merge base are present in the checkout. */
interface FetchedPullRequest extends CapturedRemoteWork {
  pullRequest: RemotePullRequest;
  mergeBaseSha: string;
}

/**
 * Reads GitHub and GitLab work for a registered checkout and brings pull
 * request revisions into it. It never writes to the platforms, never changes
 * a ref of the checkout, and never runs repository code.
 */
export class RemoteWorkService {
  constructor(private readonly readers: Readonly<Record<RemoteProvider, RemoteWorkReader>>) {}

  private reader(provider: RemoteProvider): RemoteWorkReader {
    return this.readers[provider];
  }

  /** The ref `provider` keeps a pull request's head at. */
  pullRequestHeadRef(provider: RemoteProvider, number: number): string {
    return this.reader(provider).pullRequestHeadRef(number);
  }

  async list(
    repository: Repository,
    input: ListRemoteWorkRequest,
    findTasks: (refs: readonly RemoteWorkRef[]) => Promise<ReadonlyMap<string, Task>>
  ): Promise<RemoteWorkListing> {
    const repositories = await listCheckoutRemoteRepositories(repository.path);
    if (repositories.length === 0) {
      return { repositories, items: [], exact: false, unavailable: { code: 'NO_REMOTE', message: 'This checkout has no GitHub or GitLab remote.' } };
    }
    let remote = repositories[0]!;
    try {
      remote = listingRemote(repositories, input);
      const query = input.query?.trim().slice(0, REMOTE_WORK_LIMITS.query) ?? '';
      const reference = query ? parseRemoteWorkReference(query) : undefined;
      if (reference) {
        const kind = reference.kind ?? this.reader(remote.provider).referenceKind(query) ?? input.kind;
        const ref: RemoteWorkRef = { repository: remote, kind: input.kind, number: reference.number };
        if (kind !== input.kind) {
          throw new RemoteWorkError('WRONG_KIND',
            `${formatRemoteWorkNumber(remote.provider, kind, reference.number)} is ${kind === 'ISSUE' ? 'an' : 'a'} ${remoteWorkNoun(remote.provider, kind)}.`);
        }
        const reader = this.reader(remote.provider);
        const item = input.kind === 'ISSUE'
          ? (await reader.readIssue(ref)).summary
          : (await reader.readPullRequest(ref)).summary;
        const items = await annotate([item], findTasks);
        // A link names one item, which the composer chooses: one no task holds is offered only while it
        // can start a task, as the list offers only open items.
        if (item.state !== 'OPEN' && !items[0]?.existingTaskId) {
          throw new RemoteWorkError('NOT_FOUND', closedItemMessage(remote.provider, input.kind, reference.number, item.state));
        }
        return { repositories, remote, items, exact: true };
      }
      const items = await this.reader(remote.provider).list(remote, input.kind, query || undefined);
      return { repositories, remote, items: await annotate(items, findTasks), exact: false };
    } catch (error) {
      return { repositories, remote, items: [], exact: false, unavailable: remoteWorkUnavailable(error) };
    }
  }

  /** Reads one item of the checkout's own remote repository as it is now, open or not. */
  async read(repository: Repository, kind: RemoteWorkKind, number: number): Promise<RemoteWorkSnapshot> {
    const [remote] = await listCheckoutRemoteRepositories(repository.path);
    if (!remote) throw new RemoteWorkError('NO_REMOTE', 'This checkout has no GitHub or GitLab remote.');
    const ref: RemoteWorkRef = { repository: remote, kind, number };
    const reader = this.reader(remote.provider);
    return (kind === 'ISSUE' ? await reader.readIssue(ref) : await reader.readPullRequest(ref)).snapshot;
  }

  /** What a pull request of the checkout's own remote repository changes. */
  async readChange(repository: Repository, number: number): Promise<RemoteChange> {
    const [remote] = await listCheckoutRemoteRepositories(repository.path);
    if (!remote) throw new RemoteWorkError('NO_REMOTE', 'This checkout has no GitHub or GitLab remote.');
    return this.reader(remote.provider).readChange({ repository: remote, kind: 'PULL_REQUEST', number });
  }

  /** Reads an issue of one of the checkout's remote repositories for a new task. */
  async captureIssue(repository: Repository, ref: RemoteWorkRef): Promise<CapturedRemoteWork> {
    if (ref.kind !== 'ISSUE') throw new RemoteWorkError('WRONG_KIND', 'Choose an issue.');
    const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repository.path), ref.repository);
    const { snapshot } = await this.reader(remote.provider).readIssue({ ...ref, repository: remote });
    if (snapshot.state !== 'OPEN') throw new RemoteWorkError('NOT_FOUND', closedItemMessage(remote.provider, 'ISSUE', ref.number, snapshot.state));
    return {
      source: {
        provider: remote.provider,
        host: remote.host,
        repositoryPath: remote.path,
        kind: 'ISSUE',
        number: ref.number,
        url: snapshot.url,
        title: snapshot.title,
        capturedAt: snapshot.capturedAt
      },
      snapshot: JSON.stringify(snapshot)
    };
  }

  /**
   * Reads an open pull request and fetches its exact head and its target into
   * the checkout's object store, then finds the merge base the platform diffs
   * against. No branch, remote-tracking ref or FETCH_HEAD changes.
   */
  async fetchPullRequest(repository: Repository, ref: RemoteWorkRef): Promise<FetchedPullRequest> {
    if (ref.kind !== 'PULL_REQUEST') throw new RemoteWorkError('WRONG_KIND', 'Choose a pull request.');
    const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repository.path), ref.repository);
    const pullRequest = await this.reader(remote.provider).readPullRequest({ ...ref, repository: remote });
    const noun = remoteWorkNoun(remote.provider, 'PULL_REQUEST');
    if (pullRequest.snapshot.state !== 'OPEN') {
      throw new RemoteWorkError('NOT_FOUND', `This ${noun} is ${pullRequest.snapshot.state === 'MERGED' ? 'merged' : 'closed'}.`);
    }
    const mergeBaseSha = await this.fetchRevisions(repository.path, remote, pullRequest);
    return {
      pullRequest,
      mergeBaseSha,
      source: {
        provider: remote.provider,
        host: remote.host,
        repositoryPath: remote.path,
        kind: 'PULL_REQUEST',
        number: ref.number,
        url: pullRequest.snapshot.url,
        title: pullRequest.snapshot.title,
        capturedAt: pullRequest.snapshot.capturedAt,
        pullRequest: {
          headRefName: pullRequest.headRefName,
          ...(pullRequest.headRepositoryPath ? { headRepositoryPath: pullRequest.headRepositoryPath } : {}),
          crossRepository: pullRequest.crossRepository,
          baseRefName: pullRequest.baseRefName,
          headSha: pullRequest.headSha,
          mergeBaseSha
        }
      },
      snapshot: JSON.stringify(pullRequest.snapshot)
    };
  }

  /** Reads the pull request again and, while it is open, fetches its head and target for Sync. */
  async refetchPullRequest(repository: Repository, source: TaskRemoteSource): Promise<{ pullRequest: RemotePullRequest; mergeBaseSha?: string }> {
    const remote = requireCheckoutRemote(await listCheckoutRemoteRepositories(repository.path), taskRemoteSourceRef(source).repository);
    const pullRequest = await this.reader(remote.provider).readPullRequest(
      { repository: remote, kind: 'PULL_REQUEST', number: source.number });
    // A deleted or renamed fork changes only the name shown: the head is read from
    // the pull request itself, and pushes go to its own branch under a lease.
    if (pullRequest.snapshot.state !== 'OPEN') return { pullRequest };
    return { pullRequest, mergeBaseSha: await this.fetchRevisions(repository.path, remote, pullRequest) };
  }

  /**
   * Fetches an open pull request's head and target and finds the merge base,
   * for opening it and for each Sync. Its branch names are taken as they are
   * read here, so they are checked here.
   */
  private async fetchRevisions(repositoryPath: string, remote: RemoteRepositoryOption, pullRequest: RemotePullRequest): Promise<string> {
    const noun = remoteWorkNoun(remote.provider, 'PULL_REQUEST');
    // Branch names are identities, so they are kept exactly or not at all.
    if (![pullRequest.headRefName, pullRequest.baseRefName].every((name) => name && name.trim() === name)) {
      throw new RemoteWorkError('FAILED', `Task Monki cannot use this ${noun}: a branch name begins or ends with a space.`);
    }
    // Agents read branch names, so one that holds characters a reader cannot see is refused.
    if (![pullRequest.headRefName, pullRequest.baseRefName].every((name) => name.replace(INVISIBLE_CHARACTERS, '') === name)) {
      throw new RemoteWorkError('FAILED', `Task Monki cannot use this ${noun}: a branch name holds invisible characters.`);
    }
    const head = this.pullRequestHeadRef(remote.provider, pullRequest.snapshot.number);
    await fetchRemoteObjects(repositoryPath, remote, pullRequest.baseIsMergeBase ? [head] : [head, `refs/heads/${pullRequest.baseRefName}`]);
    if (!await hasCommit(repositoryPath, pullRequest.headSha) || !await hasCommit(repositoryPath, pullRequest.baseSha)) {
      throw new RemoteWorkError('FAILED', `The ${noun} changed while it was being read. Try again.`);
    }
    const base = pullRequest.baseIsMergeBase
      ? pullRequest.baseSha
      : await mergeBase(repositoryPath, pullRequest.baseSha, pullRequest.headSha);
    if (!isGitObjectId(base) || !await isAncestor(repositoryPath, base, pullRequest.headSha)) {
      throw new RemoteWorkError('FAILED', `The ${noun} has no common history with its target branch.`);
    }
    return base;
  }
}

async function annotate(
  items: readonly RemoteWorkSummary[],
  findTasks: (refs: readonly RemoteWorkRef[]) => Promise<ReadonlyMap<string, Task>>
): Promise<RemoteWorkSummary[]> {
  const tasks = await findTasks(items.map((item) => item.ref));
  return items.map((item) => {
    const task = tasks.get(remoteWorkKey(item.ref));
    return task
      ? { ...item, existingTaskId: task.id, existingTaskTitle: task.title, existingTaskPhase: task.workflowPhase }
      : item;
  });
}

/** Why an item that is no longer open cannot start a task. */
function closedItemMessage(provider: RemoteProvider, kind: RemoteWorkKind, number: number, state: string): string {
  return `${formatRemoteWorkNumber(provider, kind, number)} is ${state === 'MERGED' ? 'merged' : 'closed'}.`;
}


/**
 * The remote a listing reads: the one its query names (`group/project#12` or a link), else the one
 * it asks for, else the checkout's default. `group/project#12` names no host: it means the
 * checkout's own repository of that path. Throws where the checkout has no such remote.
 */
export function listingRemote(
  repositories: readonly RemoteRepositoryOption[],
  input: Pick<ListRemoteWorkRequest, 'remote' | 'query'>
): RemoteRepositoryOption {
  const query = input.query?.trim().slice(0, REMOTE_WORK_LIMITS.query) ?? '';
  const named = query ? parseRemoteWorkReference(query)?.repository : undefined;
  if (named) {
    return requireCheckoutRemote(repositories, /^https:\/\//iu.test(query) ? named
      : repositories.find((candidate) => candidate.path.toLowerCase() === named.path.toLowerCase()) ?? named);
  }
  return input.remote ? requireCheckoutRemote(repositories, input.remote) : repositories[0]!;
}
