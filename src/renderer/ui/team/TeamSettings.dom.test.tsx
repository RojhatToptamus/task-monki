import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SignedInDevice, TeamView } from '../../../shared/teamAdmin';
import type { TeamHubStatus } from '../../../shared/teamHub';
import type { HubClient, TeamMember } from '../../api/hubClient';
import type { Appearance, HubAccount } from '../../api/platform/platform';
import { SettingsView } from '../SettingsView';
import type { HubSession } from './useHubSession';
import { TeamSettings } from './TeamSettings';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

/** An account that signs in itself: it stands where it was last pushed. */
function device(initial: TeamHubStatus) {
  let state = { status: initial };
  const listeners = new Set<() => void>();
  const signingIn: TeamHubStatus = {
    hubUrl: 'https://hub.example.test', state: 'SIGNING_IN',
    signIn: { userCode: 'ABCDEFGH', verificationUrl: 'https://hub.example.test/device?user_code=ABCDEFGH', expiresAt: Date.now() + 60_000 }
  };
  const hub = {
    state: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    signIn: vi.fn(async () => undefined),
    openSignInPage: vi.fn(async () => undefined),
    cancelSignIn: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    onSignedOut: vi.fn(),
    openHubPage: vi.fn(async () => undefined),
    openPreview: { kind: 'window' }
  } satisfies HubAccount;
  const push = (status: TeamHubStatus) => act(() => {
    state = { status };
    for (const listener of listeners) listener();
  });
  return { hub, signingIn, push };
}

const team = (organizationId: string, organizationName: string): TeamView => ({
  organizationId, organizationName, role: 'member', invitations: [], runners: [], registrationTokens: [], gitHosts: [],
  members: [{ drives: 0, memberId: `mem_${organizationId}`, personId: 'usr_sam', name: 'Sam', email: 'sam@example.invalid', role: 'member', canDrive: true, repositoryRead: true }]
});
const membership = ({ organizationId, organizationName }: TeamView) =>
  ({ organizationId, organizationName, role: 'member' as const, canDrive: true, repositoryRead: true });
const thisComputer: SignedInDevice = { id: 'ses_desktop', userAgent: 'TaskMonkiDesktop/0.9', createdAt: '2026-10-31T09:02:00.000Z', expiresAt: '2026-11-30T09:02:00.000Z', current: true };

/** Sam, signed in, with the teams the hub shows them and the devices they signed in on. */
function signedIn(teams: TeamView[], extra: Partial<TeamMember> = {}) {
  const client = {
    team: vi.fn(async (organizationId: string) => teams.find((candidate) => candidate.organizationId === organizationId)!),
    devices: vi.fn(async () => [thisComputer]),
    answerInvitation: vi.fn(async () => ({}))
  };
  const member: TeamMember = { user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' }, memberships: teams.map(membership), invitations: [], ...extra };
  const session = { client: client as unknown as HubClient, member, runners: [], teamRunners: [], reload: vi.fn(async () => undefined), subscribe: () => () => undefined } as unknown as HubSession;
  return { client, session };
}

const appearance = { appearance: { theme: 'device', themePreset: 'graphite' } as Appearance, onChange: vi.fn() };
const sections = () => within(screen.getByRole('navigation', { name: 'Settings' })).getAllByRole('button').map((item) => item.textContent);

it('signs in by a code approved on the hub page it opens, then shows Account and one section per team, and signs out', async () => {
  const { hub, signingIn, push } = device({ state: 'SIGNED_OUT' });
  const { rerender } = render(<SettingsView team={{ hub }} appearance={appearance} />);

  // Signed out, one section signs in; the person names their team's hub.
  expect(sections()).toEqual(['Team', 'Agents', 'Appearance']);
  const field = await screen.findByRole('textbox', { name: 'Hub' }) as HTMLInputElement;
  expect(field.value).toBe('');
  fireEvent.change(field, { target: { value: 'https://hub.example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(hub.signIn).toHaveBeenCalledWith('https://hub.example.test'));
  // The hub's page approves every device sign-in: it opens at once, and again on Open hub.
  await waitFor(() => expect(hub.openSignInPage).toHaveBeenCalledOnce());
  push(signingIn);
  expect(screen.getByText('Approve this code on hub.example.test')).toBeTruthy();
  // The code to compare reads in groups, and copies in one step as it reads.
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('ABCD-EFGH'));
  Reflect.deleteProperty(navigator, 'clipboard');
  fireEvent.click(screen.getByRole('button', { name: 'Open hub' }));
  await waitFor(() => expect(hub.openSignInPage).toHaveBeenCalledTimes(2));

  // Approved: Account, the person's own, then each team named for it.
  const { session } = signedIn([team('org_acme', 'Acme team'), team('org_other', 'Other team')]);
  push({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' });
  rerender(<SettingsView team={{ hub, session }} appearance={appearance} />);
  expect(sections()).toEqual(['Account', 'Acme team', 'Other team', 'Repositories', 'Agents', 'Appearance']);
  expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy();
  expect(screen.getByText('sam@example.invalid on hub.example.test')).toBeTruthy();
  const own = await screen.findByRole('row', { name: /Task Monki desktop app/u });
  expect(within(own).getByText('This computer')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Other team' }));
  expect(screen.getByRole('heading', { name: 'Other team' })).toBeTruthy();
  expect(await screen.findByRole('heading', { name: 'People' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign out' })));
  expect(hub.signOut).toHaveBeenCalledOnce();
});

it('answers a team\'s invitation on its row in Account, and shows Account for a team the person has left', async () => {
  const { hub } = device({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' });
  const acme = team('org_acme', 'Acme team');
  const expiresAt = '2026-11-07T12:00:00.000Z';
  const { client, session } = signedIn([acme, team('org_other', 'Other team')], {
    invitations: [{ organizationId: 'org_north', organizationName: 'Northwind', role: 'member', canDrive: false, repositoryRead: true, expiresAt }]
  });
  const { rerender } = render(<SettingsView initialSection="team:org_other" team={{ hub, session }} appearance={appearance} />);
  expect(screen.getByRole('heading', { name: 'Other team' })).toBeTruthy();

  // Removed from Other team meanwhile: its section goes, and Account shows in its place.
  const left = { ...session, member: { ...session.member!, memberships: [membership(acme)] } } as HubSession;
  rerender(<SettingsView initialSection="team:org_other" team={{ hub, session: left }} appearance={appearance} />);
  expect(sections()).toEqual(['Account', 'Acme team', 'Repositories', 'Agents', 'Appearance']);
  expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy();

  // An invitation says what it grants and when it ends; Decline comes first, Join last.
  const row = screen.getByRole('row', { name: /Northwind/u });
  const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(expiresAt));
  expect(within(row).getByText(`Invited, expires ${day}`)).toBeTruthy();
  expect(within(row).getByText('Read')).toBeTruthy();
  expect(within(row).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Decline Northwind', 'Join Northwind']);
  await act(async () => fireEvent.click(within(row).getByRole('button', { name: 'Join Northwind' })));
  await waitFor(() => expect(client.answerInvitation).toHaveBeenCalledWith('org_north', 'join'));
  expect(left.reload).toHaveBeenCalled();
});

it('keeps Open hub ready, and gives it the focus, while the hub\'s page is still opening', async () => {
  const { hub, signingIn, push } = device({ state: 'SIGNED_OUT' });
  hub.openSignInPage.mockImplementation(() => new Promise<undefined>(() => undefined));
  render(<TeamSettings hub={hub} section="team" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Hub' }), { target: { value: 'https://hub.example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(hub.openSignInPage).toHaveBeenCalledOnce());
  push(signingIn);
  const open = screen.getByRole('button', { name: 'Open hub' }) as HTMLButtonElement;
  expect([open.disabled, (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled]).toEqual([false, false]);
  expect(document.activeElement).toBe(open);
});

it('opens Account for New task\'s Go to Settings once signed in, with Link GitHub focused', async () => {
  const { hub } = device({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' });
  const { session } = signedIn([team('org_acme', 'Acme team')], { gitHosts: [{ provider: 'GITHUB', account: null, relinkNeeded: false }] });
  render(<SettingsView initialSection="team" team={{ hub, session, focusRequest: 1 }} appearance={appearance} />);
  expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Link GitHub' }));
});

it('says why the last sign-in ended, and gives its next step the focus when New task sends the person here', async () => {
  const { hub, push } = device({ hubUrl: 'https://hub.example.com', state: 'SIGNED_OUT', error: 'The sign-in was denied at the hub.' });
  const { rerender } = render(<TeamSettings hub={hub} section="team" focusRequest={1} />);
  expect((await screen.findByRole('alert')).textContent).toBe('The sign-in was denied at the hub.');
  expect((screen.getByRole('textbox', { name: 'Hub' }) as HTMLInputElement).value).toBe('https://hub.example.com');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sign in' }));

  // While a sign-in waits, its next step is Open hub, not the Cancel before it.
  push({
    hubUrl: 'https://hub.example.com', state: 'SIGNING_IN',
    signIn: { userCode: 'ABCD-EFGH', verificationUrl: 'https://hub.example.com/device?user_code=ABCD-EFGH', expiresAt: Date.now() + 60_000 }
  });
  rerender(<TeamSettings hub={hub} section="team" focusRequest={2} />);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open hub' }));
});

it('lists an owner\'s setup at the top of the team they were given, each step where its section takes it, and Personal last', async () => {
  const { hub } = device({ hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' });
  const olga = { memberId: 'mem_olga', personId: 'usr_sam', name: 'Sam', email: 'sam@example.invalid', role: 'owner' as const, canDrive: false, repositoryRead: false, drives: 0 };
  const acme: TeamView = { ...team('org_acme', 'Acme team'), role: 'owner', members: [olga], gitHosts: [{ provider: 'GITHUB', connection: null }] };
  const own: TeamView = { ...team('org_own', 'sam'), role: 'owner', members: [olga], teamOfOne: true };
  const { session } = signedIn([own, acme], {
    memberships: [{ ...membership(own), role: 'owner', teamOfOne: true }, { ...membership(acme), role: 'owner', canDrive: false, repositoryRead: false }]
  });
  render(<SettingsView initialSection="team:org_acme" team={{ hub, session }} appearance={appearance} />);
  expect(sections()).toEqual(['Account', 'Acme team', 'Personal', 'Repositories', 'Agents', 'Appearance']);

  const setup = (await screen.findByRole('heading', { name: 'Setup' })).closest('section')!;
  const facts = within(setup).getAllByText(/Not connected|No runner|Waits for a runner|Only you/u).map((fact) => fact.textContent);
  expect(facts).toEqual(['Not connected', 'No runner', 'Waits for a runner', 'Only you']);
  // AI access waits on the runner: it offers no step of its own yet.
  expect(within(setup).getAllByRole('button').map((button) => button.textContent)).toEqual(['Connect GitHub', 'Register runner', 'Invite']);
  // Invite is People's own Invite: the same dialog opens.
  fireEvent.click(within(setup).getByRole('button', { name: 'Invite' }));
  expect(screen.getByRole('dialog', { name: 'Invite to Acme team' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(within(setup).getByRole('button', { name: 'Connect GitHub' }));
  await waitFor(() => expect(hub.openHubPage).toHaveBeenCalledWith('github-connect', 'org_acme'));

  // A person's own team shows no setup.
  fireEvent.click(screen.getByRole('button', { name: 'Personal' }));
  expect(await screen.findByRole('heading', { name: 'People' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Setup' })).toBeNull();
});
