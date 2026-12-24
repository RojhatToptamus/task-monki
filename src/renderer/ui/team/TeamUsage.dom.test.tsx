import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { TeamUsage as RunnerUsage } from '../../../shared/connections';
import type { TeamView } from '../../../shared/teamAdmin';
import { TeamUsage } from './TeamUsage';
import type { HubSession } from './useHubSession';

const team: TeamView = {
  organizationId: 'org_acme', organizationName: 'Acme team', role: 'admin', invitations: [], runners: [], registrationTokens: [], gitHosts: [],
  members: [
    { drives: 0, memberId: 'mem_a', personId: 'usr_ada', name: 'Ada', email: 'ada@example.invalid', role: 'admin', canDrive: true, repositoryRead: true },
    { drives: 0, memberId: 'mem_m', personId: 'usr_maya', name: 'maya@example.invalid', email: 'maya@example.invalid', role: 'member', canDrive: true, repositoryRead: true, monthlyLimitUsd: 50 }
  ]
};
const ownAccounts = { personalKeys: 'AVAILABLE', agents: [], hostPublicKey: 'h', sealKey: { keyId: 'k', publicKey: 'p', signature: 's' } };
const row = (personId: string | null, requests: number, outputTokens: number) => ({
  personId, requests, inputTokens: requests * 1000, cachedInputTokens: 0, outputTokens, costMicroUsd: outputTokens * 10_000
});

/** Ada, an admin of Acme team, whose two online runners answer `usage` each. */
function session(usage: Record<string, RunnerUsage>): HubSession {
  const runner = (hostId: string) => ({ hostId, organizationId: 'org_acme', name: hostId, state: 'ONLINE', lastSeenAt: null, mayCreate: true, repositories: [], connections: ownAccounts });
  return {
    teamRunners: Object.keys(usage).map(runner),
    host: (hostId: string) => ({ remote: { readTeamUsage: vi.fn(async () => usage[hostId]) } }),
    member: { user: { id: 'usr_ada', email: 'ada@example.invalid', name: 'Ada' }, invitations: [],
      memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role: 'admin', canDrive: true, repositoryRead: true }] }
  } as unknown as HubSession;
}

it('sums each person\'s calls and estimated spend over the team\'s runners this month, the most spent first, beside their limit', async () => {
  render(<TeamUsage team={team} session={session({
    host_a: { month: '2026-11', people: [row('usr_maya', 3, 900), row(null, 1, 50)] },
    host_b: { month: '2026-11', people: [row('usr_maya', 2, 1_200), row('usr_gone', 1, 10), row('usr_ada', 4, 1_500)] }
  })} />);
  const table = (await screen.findByRole('heading', { name: 'Usage in November' })).closest('section')!;
  const rows = within(table).getAllByRole('row').slice(1).map((line) => within(line).getAllByRole('cell').map((cell) => cell.textContent));
  expect(rows).toEqual([
    ['maya', '5', '5K', '2.1K', '$21.00 of $50'],
    ['Ada', '4', '4K', '1.5K', '$15.00'],
    ['The team', '1', '1K', '50', '$0.50'],
    ['Former member', '1', '1K', '10', '$0.10']
  ]);
});

it('shows nothing before the team\'s accounts paid for a call', async () => {
  const { container } = render(<TeamUsage team={team} session={session({ host_a: { month: '2026-11', people: [] } })} />);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(container.textContent).toBe('');
});
