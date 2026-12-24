import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ConnectableInstallation, TeamGitHost, TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { GitHubAccountRow, TeamGitHub } from './TeamGitHub';
import type { TeamRepositoryLists } from './useTeamRepositories';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

const github: TeamGitHost = { provider: 'GITHUB', connection: null };
const team: TeamView = {
  organizationId: 'org_acme', organizationName: 'Acme team', role: 'owner', members: [], invitations: [], runners: [], registrationTokens: [],
  gitHosts: [github]
};
/** No list: the team has no installation, or the reader is a member. */
const unread: TeamRepositoryLists = { lists: [], reload: () => undefined };

it('links the person\'s GitHub on the hub\'s page, and unlinks it once linked', async () => {
  const openHubPage = vi.fn(async () => undefined);
  const unlink = vi.fn(async () => undefined);
  const { rerender } = render(<GitHubAccountRow github={{ provider: 'GITHUB', account: null, relinkNeeded: false }} openHubPage={openHubPage} unlink={unlink} onError={() => undefined} />);
  expect(screen.getByText('Not linked')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Link GitHub' }));
  await waitFor(() => expect(openHubPage).toHaveBeenCalledWith('github-link'));

  rerender(<GitHubAccountRow github={{ provider: 'GITHUB', account: { login: 'dana' }, relinkNeeded: false }} openHubPage={openHubPage} unlink={unlink} onError={() => undefined} />);
  expect(screen.getByText('Linked as @dana')).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Unlink' })));
  expect(unlink).toHaveBeenCalledOnce();

  // A link GitHub no longer takes is linked again, not unlinked.
  rerender(<GitHubAccountRow github={{ provider: 'GITHUB', account: { login: 'dana' }, relinkNeeded: true }} openHubPage={openHubPage} unlink={unlink} onError={() => undefined} />);
  expect(screen.getByText('Link expired')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Link GitHub' })).toBeTruthy();
});

it('connects GitHub in one step: the one trip to GitHub with no installation, at once with one, a choice with several', async () => {
  const openHubPage = vi.fn(async () => undefined);
  let installations: ConnectableInstallation[] = [];
  const client = {
    githubInstallations: vi.fn(async () => installations),
    connectGitHub: vi.fn(async () => team)
  };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  const { rerender } = render(<TeamGitHub team={team} github={github} repositories={unread} openHubPage={openHubPage} change={change} />);
  const connect = () => act(async () => fireEvent.keyDown(screen.getByRole('button', { name: 'Connect GitHub' }), { key: 'Enter' }));

  expect(screen.getByText('Not connected')).toBeTruthy();
  await connect();
  // Connect GitHub's trip, for this team: the installation GitHub returns with is connected to it.
  await waitFor(() => expect(openHubPage).toHaveBeenCalledWith('github-connect', 'org_acme'));
  expect(screen.queryByRole('menu')).toBeNull();

  installations = [{ installationId: 176614235, accountLogin: 'acme' }];
  await connect();
  await waitFor(() => expect(client.connectGitHub).toHaveBeenCalledWith('org_acme', 176614235));
  expect(screen.queryByRole('menu')).toBeNull();

  installations = [{ installationId: 176614235, accountLogin: 'acme' }, { installationId: 176614236, accountLogin: 'dana' }];
  await connect();
  await act(async () => fireEvent.click(await screen.findByRole('menuitem', { name: 'dana' })));
  await waitFor(() => expect(client.connectGitHub).toHaveBeenLastCalledWith('org_acme', 176614236));
  expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeTruthy();

  // A member reads where it is installed, with no step.
  const connected: TeamGitHost = { ...github, connection: { accountLogin: 'acme', linkedAt: '2026-10-29T20:00:00.000Z' } };
  rerender(<TeamGitHub team={{ ...team, role: 'member' }} github={connected} repositories={unread} openHubPage={openHubPage} change={change} />);
  expect(screen.getByText('On acme')).toBeTruthy();
  expect(screen.queryAllByRole('button')).toEqual([]);
});

it('gives an installation that waits on GitHub its own row with the condition and its one action, and never connects it', async () => {
  const opened = vi.fn();
  vi.stubGlobal('open', opened);
  const installations: ConnectableInstallation[] = [
    { installationId: 1001, accountLogin: 'acme', reach: { condition: 'PERMISSION_PENDING', url: 'https://github.com/organizations/acme/settings/installations/1001' } },
    { installationId: 1003, accountLogin: 'dana' }
  ];
  const client = { githubInstallations: vi.fn(async () => installations), connectGitHub: vi.fn(async () => team) };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  render(<TeamGitHub team={team} github={github} repositories={unread} openHubPage={vi.fn(async () => undefined)} change={change} />);
  await act(async () => fireEvent.keyDown(screen.getByRole('button', { name: 'Connect GitHub' }), { key: 'Enter' }));

  // One ready is not connected at once while another waits: the menu offers the ready one alone.
  expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['dana', 'Install on another account']);
  expect(client.connectGitHub).not.toHaveBeenCalled();
  expect(screen.getByText('Approval pending')).toBeTruthy();
  expect(screen.getByText('acme needs to approve Task Monki\'s new permissions.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Review on GitHub' }));
  expect(opened).toHaveBeenCalledWith('https://github.com/organizations/acme/settings/installations/1001', '_blank', 'noopener,noreferrer');
});

// The card counts the team's list, which holds only those the reader reaches, and names none: GitHub keeps
// some private repositories from an owner or admin.
it('counts the team\'s repositories the owner or admin reaches, or says why there are none, opens the installation\'s page on GitHub, and reads the list again on coming back', async () => {
  const opened = vi.fn();
  vi.stubGlobal('open', opened);
  const change = vi.fn(async () => undefined);
  const page = 'https://github.com/organizations/acme/settings/installations/1001';
  const connected: TeamGitHost = { provider: 'GITHUB', connection: { accountLogin: 'acme', linkedAt: '2026-10-29T20:00:00.000Z' }, choosePage: page };
  const repositories: TeamRepositoryLists = {
    lists: [{ organizationId: 'org_acme', repositories: [{ id: 'github:12', owner: 'acme', name: 'gadgets', canPush: true, setup: false }, { id: 'github:34', owner: 'acme', name: 'widgets', canPush: false, setup: false }] }],
    reload: vi.fn()
  };
  const { rerender } = render(<TeamGitHub team={team} github={connected} repositories={repositories} openHubPage={vi.fn(async () => undefined)} change={change} />);
  expect(screen.getByText('2 repositories')).toBeTruthy();
  expect(screen.queryByText(/gadgets|widgets/u)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Choose repositories' }));
  // A new tab, or the system browser on the desktop: never this page.
  expect(opened).toHaveBeenCalledWith(page, '_blank', 'noopener,noreferrer');
  expect(repositories.reload).not.toHaveBeenCalled();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(repositories.reload).toHaveBeenCalledWith(['org_acme']);
  // Once per opening.
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(repositories.reload).toHaveBeenCalledTimes(1);

  // None chosen yet: why, beside the step that chooses them.
  const none: TeamRepositoryLists = { lists: [{ organizationId: 'org_acme', empty: 'NOTHING_CHOSEN', repositories: [] }], reload: vi.fn() };
  rerender(<TeamGitHub team={team} github={connected} repositories={none} openHubPage={vi.fn(async () => undefined)} change={change} />);
  expect(screen.getByText('No repositories chosen')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Choose repositories' })).toBeTruthy();

  // A page off GitHub's own installation settings is never opened, whoever named it: the count alone.
  for (const elsewhere of ['https://github.example/settings/installations/1001', 'https://github.com/login?return_to=/settings/installations/1001',
    'http://github.com/settings/installations/1001', 'https://github.com/settings/installations/1001?next=https://elsewhere.example']) {
    rerender(<TeamGitHub team={team} github={{ ...connected, choosePage: elsewhere }} repositories={repositories} openHubPage={vi.fn(async () => undefined)} change={change} />);
    expect(screen.getByText('2 repositories')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose repositories' })).toBeNull();
  }

  // A member sees neither.
  rerender(<TeamGitHub team={{ ...team, role: 'member' }} github={connected} repositories={unread} openHubPage={vi.fn(async () => undefined)} change={change} />);
  expect(screen.queryByText('2 repositories')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Choose repositories' })).toBeNull();
  vi.unstubAllGlobals();
});
