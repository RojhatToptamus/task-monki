import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { TeamView } from '../../../shared/teamAdmin';
import type { HubClient, TeamMembership } from '../../api/hubClient';
import { EmptyBoard } from './EmptyBoard';
import type { HubSession } from './useHubSession';

const acme: TeamView = {
  organizationId: 'org_acme', organizationName: 'Acme team', role: 'owner', invitations: [], runners: [], registrationTokens: [],
  members: [{ drives: 0, memberId: 'mem_o', personId: 'usr_o', name: 'Olga', email: 'olga@example.invalid', role: 'owner', canDrive: true, repositoryRead: true }],
  gitHosts: [{ provider: 'GITHUB', connection: null }]
};
const own: TeamMembership = { organizationId: 'org_own', organizationName: 'olga', role: 'owner', canDrive: false, repositoryRead: false, teamOfOne: true };

/** Olga, signed in, in Acme team with `role` and `rights`, and in her own team of one. */
function session(role: TeamMembership['role'], rights = { canDrive: true, repositoryRead: true }): HubSession {
  const client = { team: vi.fn(async () => ({ ...acme, role })), devices: vi.fn(async () => []) };
  return {
    client: client as unknown as HubClient, teamRunners: [], subscribe: () => () => undefined,
    member: { user: { id: 'usr_o', email: 'olga@example.invalid', name: 'Olga' }, invitations: [],
      memberships: [own, { organizationId: 'org_acme', organizationName: 'Acme team', role, ...rights }] }
  } as unknown as HubSession;
}

it('sends an owner whose team is not set up to its setup, before anything about tasks', async () => {
  const onSetUp = vi.fn();
  render(<EmptyBoard session={session('owner')} onSetUp={onSetUp} />);
  expect(await screen.findByText('Acme team is not set up')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
  expect(onSetUp).toHaveBeenCalledWith('org_acme');
  expect(screen.queryByText('No tasks')).toBeNull();
});

it('says only "No tasks" to a member, whatever they may do', () => {
  const { rerender } = render(<EmptyBoard session={session('member')} onSetUp={vi.fn()} />);
  expect(screen.getByText('No tasks')).toBeTruthy();
  rerender(<EmptyBoard session={session('member', { canDrive: false, repositoryRead: true })} onSetUp={vi.fn()} />);
  expect(screen.getByText('No tasks')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
