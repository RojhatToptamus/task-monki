import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { TeamRunners } from './TeamRunners';
import type { HubSession } from './useHubSession';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

const team: TeamView = {
  organizationId: 'org_acme',
  organizationName: 'Acme team',
  role: 'owner',
  members: [],
  invitations: [],
  runners: [
    { hostId: 'host_build', name: 'build-01', state: 'ONLINE', lastSeenAt: '2026-10-31T01:00:00.000Z', offline: null },
    { hostId: 'host_spare', name: 'spare-02', state: 'OFFLINE', lastSeenAt: null, offline: 'UNREACHABLE' }
  ],
  registrationTokens: [{ id: '0123456789abcdef', createdBy: 'Ana', createdAt: '2026-10-31T01:00:00.000Z', expiresAt: '2026-11-01T01:00:00.000Z' }],
  gitHosts: []
};

/** The hub session as the team's section reaches it: each runner's facts, and its team calls. */
function session(membersOwnAccounts?: boolean) {
  const setMembersOwnAccounts = vi.fn(async (input: { allowed: boolean }) => input);
  const facts = { personalKeys: 'AVAILABLE' as const, hostPublicKey: 'MCowBQYDK2VwAyEA0000000000000000000000000000', agents: [],
    ...(membersOwnAccounts === undefined ? {} : { membersOwnAccounts }) };
  const value = {
    teamRunners: [{ hostId: 'host_build', organizationId: 'org_acme', name: 'build-01', mayCreate: true, state: 'ONLINE', lastSeenAt: null, connections: facts }],
    host: () => ({ remote: { setMembersOwnAccounts } })
  } as unknown as HubSession;
  return { value, setMembersOwnAccounts };
}

it('lets an owner turn members\' own AI accounts off on a runner from its menu, and shows the runner\'s answer', async () => {
  const hub = session();
  render(<TeamRunners team={team} session={hub.value} change={vi.fn()} />);
  const open = () => fireEvent.keyDown(within(screen.getByRole('row', { name: /build-01/u })).getByRole('button', { name: 'Actions for build-01' }), { key: 'ArrowDown' });
  open();
  const allowed = await screen.findByRole('menuitemcheckbox', { name: 'Members may use their own AI accounts' });
  expect(allowed.getAttribute('aria-checked')).toBe('true');
  await act(async () => fireEvent.click(allowed));
  expect(hub.setMembersOwnAccounts).toHaveBeenCalledWith({ allowed: false });
  open();
  expect((await screen.findByRole('menuitemcheckbox', { name: 'Members may use their own AI accounts' })).getAttribute('aria-checked')).toBe('false');
  // A runner that is away offers no switch there.
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  fireEvent.keyDown(within(screen.getByRole('row', { name: /spare-02/u })).getByRole('button', { name: 'Actions for spare-02' }), { key: 'ArrowDown' });
  await screen.findByRole('menuitem', { name: 'Revoke runner…' });
  expect(screen.queryByRole('menuitemcheckbox')).toBeNull();
});

it('lists an unused registration token among the runners until an owner withdraws it, and shows a member the runners alone', async () => {
  const client = { withdrawRunnerToken: vi.fn(async () => ({})) };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  const { unmount } = render(<TeamRunners team={team} session={session().value} change={change} />);

  expect(within(screen.getByRole('row', { name: /spare-02/u })).getByText('Not connected yet')).toBeTruthy();
  const token = screen.getByRole('row', { name: /Registration token/u });
  expect(within(token).getByText('Made by Ana')).toBeTruthy();
  fireEvent.keyDown(within(token).getByRole('button', { name: 'Actions for the token Ana made' }), { key: 'ArrowDown' });
  await act(async () => fireEvent.click(await screen.findByRole('menuitem', { name: 'Withdraw token' })));
  await waitFor(() => expect(client.withdrawRunnerToken).toHaveBeenCalledWith('org_acme', '0123456789abcdef'));
  unmount();

  render(<TeamRunners team={{ ...team, role: 'member' }} session={session().value} change={change} />);
  expect(screen.getByRole('row', { name: /build-01/u })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /Registration token/u })).toBeNull();
  expect(screen.queryAllByRole('button')).toEqual([]);
});
