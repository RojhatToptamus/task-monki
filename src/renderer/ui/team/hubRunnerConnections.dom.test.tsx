import { describe, expect, it } from 'vitest';
import type { TeamMembership, TeamRunner } from '../../api/hubClient';
import { RUNNER_CLAUDE } from '../../test/runnerIdentity';
import { hubRunnerConnections } from './hubRunnerConnections';
import type { HubSession } from './useHubSession';

const HOST = 'host-1';

/** The hub session as Settings reaches it: the directory's runner, and the runner's client. */
function session(runner: Partial<TeamRunner>) {
  const listed: TeamRunner = { hostId: HOST, organizationId: 'org-1', name: 'linux-runner', mayCreate: false, state: 'ONLINE', lastSeenAt: null, ...runner };
  return { value: { client: {}, runners: [], teamRunners: [listed], host: () => ({ remote: {}, onEvent: () => () => undefined }) } as unknown as HubSession };
}

const keeps = { connections: { personalKeys: 'AVAILABLE' as const, hostPublicKey: 'MCowBQYDK2VwAyEA0000000000000000000000000000', agents: [RUNNER_CLAUDE] } };

describe('the team\'s connections on a runner', () => {
  it('are offered to an owner or admin of the runner\'s team alone', () => {
    const hub = session(keeps);
    const runner = hub.value.teamRunners[0]!;
    const as = (role: TeamMembership['role'], organizationId = runner.organizationId) => hubRunnerConnections({
      ...hub.value,
      member: { user: { id: 'person-1', email: 'ali@example.invalid', name: 'Ali' }, invitations: [],
        memberships: [{ organizationId, organizationName: 'Acme', role, canDrive: true, repositoryRead: true }] }
    })?.team?.(runner);
    expect(as('owner')).toBeDefined();
    expect(as('admin')).toBeDefined();
    expect(as('member')).toBeUndefined();
    // An admin of another team is a member here.
    expect(as('admin', 'org-2')).toBeUndefined();
  });
});
