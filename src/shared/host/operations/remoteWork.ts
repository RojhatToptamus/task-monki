import { command, object, query } from './spec';
import type { RemoteListWorkInput, RemoteOpenPullRequestInput, TaskInput } from './remoteInputs';
import { remoteWorkListingResult } from './remoteInputs';
import type { Task } from '../../contracts';
import type { ListRemoteWorkRequest, OpenPullRequestRequest, RemoteWorkListing, SyncPullRequestRequest } from '../../remoteWork';

/**
 * Issues and pull requests of a checkout's remote repository. Through a hub they are its
 * GitHub repository's, read with the hub's read-only installation access: a listing for a member who
 * may drive there; a pull request opened as a task under the id the hub reserved; and Sync, the
 * driver's.
 */
export const REMOTE_WORK_OPERATIONS = {
  listRemoteWork: query<ListRemoteWorkRequest, RemoteWorkListing, RemoteListWorkInput, RemoteWorkListing>({
    parse: object('the request'),
    remote: { access: 'create', onHost: { access: 'create' }, result: remoteWorkListingResult }
  }),
  openPullRequest: command<OpenPullRequestRequest, Task, RemoteOpenPullRequestInput>({
    parse: object('the request'),
    remote: { access: 'create', delivery: 'held' }
  }),
  syncPullRequest: command<SyncPullRequestRequest, Task, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
} as const;
