import { useMemo } from 'react';
import type { RefinePromptResponse } from '../../../shared/contracts';
import type { RemoteListWorkInput, RemoteRefinePromptInput } from '../../../shared/host/operations/remoteInputs';
import type { RemoteWorkListing } from '../../../shared/remoteWork';
import { HostRequestError } from '../../api/hostTransports';
import type { HubHostClient } from '../../api/hubHost';
import type { TeamRunner } from '../../api/hubClient';
import type { RunnerTaskInput } from '../../model/runnerTask';
import type { CreatedTask, RunnerTaskCreation, SendCreation } from '../../model/runnerTaskCreation';
import { commandRejection, operationRefusal } from '../../model/teamDriving';
import type { HubSession } from './useHubSession';

export interface RunnerHub {
  /** The runners the person may create a task on; undefined until the hub first answers. */
  runners?: readonly TeamRunner[];
  /** Each of the person's teams by id. */
  teams?: ReadonlyMap<string, string>;
  /** Why the runners could not be read. */
  error?: string;
  /** The hub's signal connection is open, so what the runners list is current. */
  connected: boolean;
  /** Reads the runners again. */
  retry(): void;
  /**
   * Creates the task through the hub on the runner `hostId`. Resolves with the new task's runner
   * and id once its runner applied it, or once the hub keeps it for a runner that went offline;
   * rejects with why it was not created. Sent again unchanged after no answer, it is the same
   * creation (`runnerTaskCreation`), even from a New task opened again.
   */
  create(hostId: string, input: RunnerTaskInput): Promise<CreatedTask>;
  /** Sends the creation that got no answer again, as it went. */
  resend(): Promise<CreatedTask>;
  /** The team repository's open issues or pull requests, read on the runner `hostId`. */
  listWork(hostId: string, input: RemoteListWorkInput): Promise<RemoteWorkListing>;
  /** A refined description from the runner `hostId`, and stopping one. */
  refine(hostId: string, input: RemoteRefinePromptInput): Promise<RefinePromptResponse>;
  cancelRefinement(hostId: string, requestId: string): Promise<void>;
}

/**
 * New task's Runner, read from the app's one session with the team's hub: the runners a task
 * may run on, kept current as the directory changes (a runner going offline or coming back), and its
 * connection, over which the task is created on the runner chosen.
 */
export function useRunnerHub(session: HubSession | undefined, creation: RunnerTaskCreation): RunnerHub {
  return useMemo(() => {
    /** To the runner, as its operation through the hub. */
    const send: SendCreation = async (hostId, create) => {
      if (!session) throw new Error('Sign in to your team first.');
      const { remote } = session.host(hostId);
      try {
        if (create.op === 'openPullRequest') await remote.openPullRequest(create.input);
        else await remote.createTask(create.input);
      } catch (caught) {
        // An unanswered creation keeps its error, so it goes again as the same creation.
        if (caught instanceof HostRequestError && caught.status !== 0 && caught.code !== 'TIMEOUT') {
          // The runner's outcome by its reason; the hub's refusal (it carries a status) in the hub's words.
          throw new Error((caught.status === undefined ? commandRejection(caught.code, create.op) : undefined) ?? caught.message);
        }
        throw caught;
      }
    };
    /** The client of a runner of the person's teams. */
    const runnerOf = (hostId: string): HubHostClient => {
      if (!session) throw new Error('Sign in to your team first.');
      return session.host(hostId);
    };
    /** A call on the runner that belongs to no task, in the hub's words, or the runner's for its code. */
    const onRunner = async <T,>(op: string, call: () => Promise<T>): Promise<T> => {
      try {
        return await call();
      } catch (caught) {
        if (caught instanceof HostRequestError) throw new Error(operationRefusal(caught.code, op) ?? caught.message);
        throw caught;
      }
    };
    const teams = session?.member
      ? new Map(session.member.memberships.map((membership) => [membership.organizationId, membership.organizationName]))
      : undefined;
    return {
      // A first read that failed has no runners to show; a later one keeps those read before.
      ...(session?.loaded && (!session.error || session.runners.length > 0) ? { runners: session.runners } : {}),
      ...(teams ? { teams } : {}),
      ...(session?.error ? { error: session.error } : {}),
      connected: Boolean(session?.connected),
      retry: () => void session?.reload(),
      create: (hostId, input) => creation.create(input, hostId, send),
      resend: () => creation.resend(send),
      listWork: (hostId, input) => onRunner('listRemoteWork', async () => runnerOf(hostId).remote.listRemoteWork(input)),
      refine: (hostId, input) => onRunner('refinePrompt', async () => runnerOf(hostId).remote.refinePrompt(input)),
      cancelRefinement: (hostId, requestId) => onRunner('cancelPromptRefinement', async () => runnerOf(hostId).remote.cancelPromptRefinement({ requestId }))
    };
  }, [session, creation]);
}
