import { useEffect, useMemo, type ReactNode } from 'react';
import { takesOwnAccounts } from '../../../shared/host/hubLink';
import type { ConnectionsState, ConnectionsStore, RunnerConnectionOperations, TeamConnectionOperations } from '../../api/connections';
import type { RemoteCommands } from '../../api/hubHost';
import { createRunnerConnectionsStore, runnerConnectionsStore, type RunnerIdentities } from '../../api/runnerConnections';
import { BillingReaderContext } from '../billingReader';
import type { RunnerConnectionsAccess } from '../TeamConnections';
import { useConnections } from '../useConnections';
import type { HubSession } from './useHubSession';

/**
 * The person's own connections on a runner through the hub session: one store per runner for
 * the session, read through the runner's `read` host calls and again on the runner host's
 * `connection.updated`, which the hub sends that person alone.
 */
function storeOf(session: HubSession, hostId: string): ConnectionsStore {
  return runnerConnectionsStore(session.client, hostId, () => createRunnerConnectionsStore(runnerOperations(session.host(hostId).remote),
    // Every client of the runner the session gives shares its link's events.
    (listener) => session.host(hostId).onEvent(listener)));
}

/** The person's connection calls on a runner, each with the input the hub carries for it. */
function runnerOperations(remote: RemoteCommands): RunnerConnectionOperations {
  return {
    listConnections: (input) => remote.listConnections(input),
    getConnectionCatalog: () => remote.getConnectionCatalog({}),
    getActiveConnections: () => remote.getActiveConnections({}),
    setActiveConnection: (input) => remote.setActiveConnection(input),
    disconnectConnection: (input) => remote.disconnectConnection(input),
    forgetConnection: (input) => remote.forgetConnection(input),
    getSealChallenge: () => remote.getSealChallenge({}),
    addConnectionKey: (input) => remote.addConnectionKey(input),
    startConnectionSignIn: (input) => remote.startConnectionSignIn(input),
    submitConnectionCode: (input) => remote.submitConnectionCode(input),
    cancelConnectionSignIn: (input) => remote.cancelConnectionSignIn(input)
  };
}

/** The team's connection calls on a runner, an owner's or admin's. */
function teamOperations(remote: RemoteCommands): TeamConnectionOperations {
  return {
    listTeamConnections: () => remote.listTeamConnections({}),
    addTeamConnectionKey: (input) => remote.addTeamConnectionKey(input),
    removeTeamConnectionKey: (input) => remote.removeTeamConnectionKey(input),
    setMembersOwnAccounts: (input) => remote.setMembersOwnAccounts(input),
    readTeamUsage: () => remote.readTeamUsage({}),
    getSealChallenge: () => remote.getSealChallenge({})
  };
}

/** What the Team section's cards reach through the hub session: absent until the session knows the person. */
export function hubRunnerConnections(session: HubSession, identities?: RunnerIdentities): RunnerConnectionsAccess | undefined {
  const member = session.member;
  if (!member) return undefined;
  return {
    personId: member.user.id,
    of: (hostId) => ({ store: storeOf(session, hostId), ops: runnerOperations(session.host(hostId).remote) }),
    // The hub and the runner check the role again on each call; this only decides what the page offers.
    team: (runner) => member.memberships.some((membership) => membership.organizationId === runner.organizationId
      && (membership.role === 'owner' || membership.role === 'admin')) ? { ops: teamOperations(session.host(runner.hostId).remote) } : undefined,
    readRunner: async (hostId) => (await session.client.runners()).find((runner) => runner.hostId === hostId),
    ...(identities ? { identities } : {})
  };
}

/**
 * The person's own connections on the runner `hostId`, with the team's account beside them, as a
 * runner task's picker and its turns read them. Read only where the directory says the runner
 * takes people's own accounts and is online, and read again as it comes back. Undefined for This
 * computer's tasks and any other runner.
 */
export function useRunnerConnections(session: HubSession | undefined, hostId: string | undefined): ConnectionsState | undefined {
  const runner = session && hostId ? session.teamRunners.find((candidate) => candidate.hostId === hostId) : undefined;
  const available = takesOwnAccounts(runner?.connections) && runner?.state === 'ONLINE';
  const store = session && hostId && available ? storeOf(session, hostId) : undefined;
  const state = useConnections(store);
  // Back online, or taking accounts again since the directory last said: what changed meanwhile was not sent.
  useEffect(() => {
    if (store?.state().connections) void store.refresh();
  }, [store]);
  return store ? state : undefined;
}

/** Reads the person's own connections on the runner `hostId` again, as a picker's Retry asks. */
export function readRunnerConnectionsAgain(session: HubSession, hostId: string): Promise<void> {
  return storeOf(session, hostId).refresh();
}

/**
 * For whom a runner task's turns billed: the agents the runner declares; nothing on
 * This computer (`session` absent).
 */
export function RunnerBillingProvider({ session, hostId, children }: { session: HubSession | undefined; hostId: string; children: ReactNode }) {
  const agents = session?.teamRunners.find((runner) => runner.hostId === hostId)?.connections?.agents;
  // A new value only as the runner's agents are read again.
  const onRunner = Boolean(session);
  const reader = useMemo(() => (onRunner ? { agents: agents ?? [] } : undefined), [onRunner, agents]);
  return <BillingReaderContext.Provider value={reader}>{children}</BillingReaderContext.Provider>;
}
