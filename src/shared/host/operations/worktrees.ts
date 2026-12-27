import { command, object, query } from './spec';
import type { PrepareWorktreeOutcome, RemoteComparisonInput, RemotePrepareWorktreeInput, RemoteWorktreeFileInput, RemoteWorktreeSetupInput, TaskInput } from './remoteInputs';
import { prepareWorktreeResult } from './remoteInputs';
import type { ExecuteOpenTargetActionRequest, InspectOpenTargetRequest, InspectWorktreePreparationRequest, OpenTargetActionResult, OpenTargetInspection, PrepareWorktreeRequest, PrepareWorktreeResult, ReadIgnoredFilesRequest, ReadWorktreeFileRequest, ReconnectWorktreeRequest, RemoveWorktreeRequest, RunWorktreeSetupRequest, UpdateWorktreeComparisonRequest, WorktreeFileRead, WorktreePreparationInspection, WorktreeRecord } from '../../contracts';

/** A task's worktree: preparing, reconnecting, comparing, reading and opening it. */
export const WORKTREES_OPERATIONS = {
  inspectOpenTarget: query<InspectOpenTargetRequest, OpenTargetInspection>({ parse: object('the request') }),
  executeOpenTargetAction: command<ExecuteOpenTargetActionRequest, OpenTargetActionResult>({
    parse: object('the request'),
    // The others answer with a path or a text, which the window copies.
    needsScreen: ({ action }) => action === 'open' || action === 'reveal' || action === 'openTerminal'
  }),
  /** Through a hub, a file of the task's own worktree, read only where it resolves inside it. */
  readWorktreeFile: query<ReadWorktreeFileRequest, WorktreeFileRead, RemoteWorktreeFileInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** The files of a task's worktree that Git ignores and that a person could miss once it is gone. */
  readIgnoredFiles: query<ReadIgnoredFilesRequest, string[]>({ parse: object('the request') }),
  removeWorktree: command<RemoveWorktreeRequest, WorktreeRecord>({ parse: object('the request') }),
  reconnectWorktree: command<ReconnectWorktreeRequest, WorktreeRecord>({ parse: object('the request') }),
  /** Through a hub against a branch of the remote. */
  updateWorktreeComparison: command<UpdateWorktreeComparisonRequest, WorktreeRecord, RemoteComparisonInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** On a runner the bases are the remote's branches, as it names them now. */
  inspectWorktreePreparation: query<InspectWorktreePreparationRequest, WorktreePreparationInspection, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** On a runner from a branch of the remote, fetched first, at the commit the driver read. */
  prepareWorktree: command<PrepareWorktreeRequest, PrepareWorktreeResult, RemotePrepareWorktreeInput, PrepareWorktreeOutcome>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: prepareWorktreeResult }
  }),
  /** After a new worktree's setup failed, its driver runs it again or starts without it. */
  runWorktreeSetup: command<RunWorktreeSetupRequest, WorktreeRecord, RemoteWorktreeSetupInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
} as const;
