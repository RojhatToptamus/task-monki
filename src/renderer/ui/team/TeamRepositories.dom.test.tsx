import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TeamRepositories } from '../../../shared/teamAdmin';
import type { HubClient, TeamMembership } from '../../api/hubClient';
import { TeamRepositorySections } from './TeamRepositories';
import { useTeamRepositories } from './useTeamRepositories';

/** The sections as Settings › Repositories reads them: once, for the person's teams. */
function Sections({ client, teams }: { client: HubClient; teams: TeamMembership[] }) {
  return <TeamRepositorySections client={client} teams={teams} read={useTeamRepositories(client, teams.map((team) => team.organizationId))} />;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const CHOOSE = 'https://github.com/organizations/acme/settings/installations/176614235';
const membership = (organizationId: string, organizationName: string, role: TeamMembership['role']): TeamMembership =>
  ({ organizationId, organizationName, role, canDrive: true, repositoryRead: true });

// The hub keeps each team's list for a while, so on return from GitHub the page asks for a fresh one.
it('lists each team\'s repositories, offers Choose repositories to its owners and admins alone, and reads them from GitHub again on return', async () => {
  let acme: TeamRepositories = { repositories: [{ id: 'github:12', owner: 'acme', name: 'coupons', canPush: false, setup: false }], choose: CHOOSE };
  const client = {
    teamRepositories: vi.fn(async (organizationId: string): Promise<TeamRepositories> =>
      (organizationId === 'org_acme' ? acme : { empty: 'NOT_LINKED', repositories: [] })),
    refreshTeamRepositories: vi.fn(async (_organizationId: string): Promise<TeamRepositories> => acme)
  };
  const open = vi.fn();
  vi.stubGlobal('open', open);
  render(<Sections client={client as unknown as HubClient}
    teams={[membership('org_acme', 'Acme team', 'admin'), membership('org_other', 'Other team', 'member')]} />);

  const section = (name: string) => screen.getByRole('heading', { name }).closest('section')!;
  const coupons = await screen.findByRole('row', { name: /coupons/u });
  expect(within(coupons).getByText('Read only')).toBeTruthy();
  // A member of Other team sees why it lists nothing, and no step that is its owners'.
  expect(within(section('Other team')).getByText('GitHub not linked')).toBeTruthy();
  expect(within(section('Other team')).queryByRole('button')).toBeNull();

  acme = { repositories: [...acme.repositories, { id: 'github:34', owner: 'acme', name: 'billing', canPush: true, setup: false }], choose: CHOOSE };
  fireEvent.click(within(section('Acme team')).getByRole('button', { name: 'Choose repositories' }));
  expect(open).toHaveBeenCalledWith(CHOOSE, '_blank', 'noopener,noreferrer');
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(client.refreshTeamRepositories).toHaveBeenCalledWith('org_acme'));
  expect(await screen.findByRole('row', { name: /billing/u })).toBeTruthy();
  expect(client.refreshTeamRepositories).toHaveBeenCalledOnce();
});

const menuOf = async (name: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'ArrowDown' });
  return within(await screen.findByRole('menu', { name }));
};

// Catches a member offered to edit a repository's setup, a sheet that leaves the row's Setup note as
// it was before the sheet saved, and focus lost when the sheet closes.
it('opens a team repository\'s setup from its row, to edit for owners and admins and to read for members, and reads the list again on close', async () => {
  let saved = false;
  const coupons = () => ({ id: 'github:12' as const, owner: 'acme', name: 'coupons', canPush: true, setup: saved });
  const client = {
    teamRepositories: vi.fn(async (organizationId: string): Promise<TeamRepositories> => ({
      repositories: organizationId === 'org_acme' ? [coupons()] : [{ id: 'github:34', owner: 'other', name: 'widgets', canPush: true, setup: true }]
    })),
    repositorySetup: vi.fn(async () => ({ script: 'npm ci\n', environment: [], secrets: [] })),
    saveRepositorySetup: vi.fn(async (_organizationId: string, _repositoryId: string, setup: { script: string }) => {
      saved = true;
      return { ...setup, environment: [], secrets: [] };
    })
  };
  render(<Sections client={client as unknown as HubClient}
    teams={[membership('org_acme', 'Acme team', 'admin'), membership('org_other', 'Other team', 'member')]} />);

  const row = await screen.findByRole('row', { name: /coupons/u });
  expect(within(row).queryByText('Setup')).toBeNull();
  const trigger = screen.getByRole('button', { name: 'Actions for coupons' });
  fireEvent.click((await menuOf('Actions for coupons')).getByRole('menuitem', { name: 'Edit setup' }));
  const sheet = await screen.findByRole('dialog', { name: 'Setup for coupons' });
  expect(within(sheet).getByText('Runs with /bin/sh -e on the team\'s runners, in each new worktree, before the first turn.')).toBeTruthy();
  const reads = client.teamRepositories.mock.calls.length;
  fireEvent.click(await within(sheet).findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(client.teamRepositories.mock.calls.length).toBeGreaterThan(reads));
  expect(await within(screen.getByRole('row', { name: /coupons/u })).findByText('Setup')).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  // A member reads it: no form, no Save.
  expect(within(screen.getByRole('row', { name: /widgets/u })).getByText('Setup')).toBeTruthy();
  fireEvent.click((await menuOf('Actions for widgets')).getByRole('menuitem', { name: 'Setup' }));
  const read = await screen.findByRole('dialog', { name: 'Setup for widgets' });
  await within(read).findByText('npm ci');
  expect(within(read).queryByRole('button', { name: 'Save' })).toBeNull();
  fireEvent.click(within(read).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
