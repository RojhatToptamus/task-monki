import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { TeamPeople } from './TeamPeople';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

const team: TeamView = {
  organizationId: 'org_acme',
  organizationName: 'Acme team',
  role: 'owner',
  members: [
    { drives: 0, memberId: 'mem_ana', personId: 'usr_ana', name: 'Ana', email: 'ana@example.invalid', role: 'owner', canDrive: false, repositoryRead: false },
    // The hub holds the two rights apart: driving without reading allows nothing.
    { drives: 0, memberId: 'mem_sam', personId: 'usr_sam', name: 'Sam', email: 'sam@example.invalid', role: 'member', canDrive: true, repositoryRead: false },
    // No name set: the hub names them by their address.
    { drives: 0, memberId: 'mem_lee', personId: 'usr_lee', name: 'lee@example.invalid', email: 'lee@example.invalid', role: 'member', canDrive: false, repositoryRead: true }
  ],
  invitations: [],
  runners: [],
  registrationTokens: [],
  gitHosts: []
};

function hub() {
  const client = { invite: vi.fn(async () => undefined), changeMember: vi.fn(async () => undefined) };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  return { client, change };
}

it('invites to read the repository unless Drive is chosen, and sets a member\'s access as one word of three', async () => {
  const { client, change } = hub();
  render(<TeamPeople team={team} personId="usr_ana" change={change} />);

  // An invitation left as it opens reads the repository only.
  fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
  const access = screen.getByRole('group', { name: 'Access' });
  expect(within(access).getByRole('button', { name: 'Read' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'lee@example.invalid' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send invitation' })));
  await waitFor(() => expect(client.invite).toHaveBeenCalledWith('org_acme', { email: 'lee@example.invalid', role: 'member', canDrive: false, repositoryRead: true }));

  // Driving is granted with both rights, never alone.
  fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Access' })).getByRole('button', { name: 'Drive' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'jo@example.invalid' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send invitation' })));
  await waitFor(() => expect(client.invite).toHaveBeenLastCalledWith('org_acme', { email: 'jo@example.invalid', role: 'member', canDrive: true, repositoryRead: true }));

  // A stored drive-without-read reads Watch; the menu offers the three words as one choice.
  const sam = screen.getByRole('row', { name: /Sam/u });
  expect(within(sam).getByText('Watch')).toBeTruthy();
  fireEvent.keyDown(within(sam).getByRole('button', { name: 'Actions for Sam' }), { key: 'ArrowDown' });
  const choices = await screen.findAllByRole('menuitemradio');
  expect(choices.map((choice) => [choice.textContent, choice.getAttribute('aria-checked')])).toEqual([['Drive', 'false'], ['Read', 'false'], ['Watch', 'true']]);
  await act(async () => fireEvent.click(screen.getByRole('menuitemradio', { name: 'Read' })));
  await waitFor(() => expect(client.changeMember).toHaveBeenCalledWith('org_acme', 'mem_sam', { canDrive: false, repositoryRead: true }));

  // The owner without access reads it in the waiting ink, on their own row alone.
  expect(within(screen.getByRole('row', { name: /^You/u })).getByText('Watch').className).toContain('tm-team-word--waiting');
  // Someone with no name goes by their address before the @, the whole address under it.
  const lee = within(screen.getByRole('row', { name: /lee@example\.invalid/u }));
  expect(lee.getByText('lee')).toBeTruthy();
  expect(lee.getAllByText('lee@example.invalid')).toHaveLength(1);
});

it('says an owner or admin watches only when they do: Read is a choice, not a step they owe', () => {
  const { change } = hub();
  const reading = { ...team, members: team.members.map((member) => (member.personId === 'usr_ana' ? { ...member, repositoryRead: true } : member)) };
  render(<TeamPeople team={reading} personId="usr_ana" change={change} />);
  expect(within(screen.getByRole('row', { name: /^You/u })).getByText('Read').className).not.toContain('tm-team-word--waiting');
});

it('shows a member the same people with no menus and no buttons', () => {
  const { change } = hub();
  render(<TeamPeople team={{ ...team, role: 'member' }} personId="usr_sam" change={change} />);
  expect(screen.getByRole('row', { name: /Ana/u })).toBeTruthy();
  expect(screen.queryAllByRole('button')).toEqual([]);
});

it('hands a leaver\'s wheels to the person chosen, and offers Make owner to the owner on admins only', async () => {
  const client = { removeMember: vi.fn(async () => undefined), transferOwnership: vi.fn(async () => undefined) };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  const people: TeamView = {
    ...team,
    members: [
      team.members[0]!,
      { drives: 2, memberId: 'mem_dee', personId: 'usr_dee', name: 'Dee', email: 'dee@example.invalid', role: 'admin', canDrive: true, repositoryRead: true },
      { drives: 0, memberId: 'mem_kai', personId: 'usr_kai', name: 'Kai', email: 'kai@example.invalid', role: 'member', canDrive: true, repositoryRead: true },
      team.members[1]!
    ]
  };
  const open = async (name: string) => {
    fireEvent.keyDown(within(screen.getByRole('row', { name: new RegExp(name, 'u') })).getByRole('button', { name: `Actions for ${name}` }), { key: 'ArrowDown' });
    return screen.findAllByRole('menuitem');
  };
  const { unmount } = render(<TeamPeople team={people} personId="usr_ana" change={change} />);

  // Only people who may drive can take the wheels; No one comes first.
  await act(async () => fireEvent.click((await open('Dee')).find((item) => item.textContent === 'Remove from team…')!));
  const heir = screen.getByRole('combobox', { name: 'Dee drives 2 tasks. Hand them to' });
  expect(within(heir).getAllByRole('option').map((option) => option.textContent)).toEqual(['No one', 'Kai']);
  fireEvent.change(heir, { target: { value: 'mem_kai' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove Dee' })));
  await waitFor(() => expect(client.removeMember).toHaveBeenCalledWith('org_acme', 'mem_dee', 'mem_kai'));

  // Make owner is the owner's, on an admin's row only.
  await act(async () => fireEvent.click((await open('Dee')).find((item) => item.textContent === 'Make owner…')!));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Make Dee owner' })));
  await waitFor(() => expect(client.transferOwnership).toHaveBeenCalledWith('org_acme', 'mem_dee'));
  unmount();
  const second = render(<TeamPeople team={people} personId="usr_ana" change={change} />);
  expect((await open('Kai')).map((item) => item.textContent)).not.toContain('Make owner…');
  second.unmount();
  render(<TeamPeople team={{ ...people, role: 'admin' }} personId="usr_dee" change={change} />);
  expect((await open('Kai')).map((item) => item.textContent)).not.toContain('Make owner…');
});

it('sets a member\'s monthly limit in whole dollars, empty for none, and offers no Save for a value out of range', async () => {
  const client = { changeMember: vi.fn(async () => undefined) };
  const change = vi.fn(async (work: (hub: HubClient) => Promise<unknown>) => { await work(client as unknown as HubClient); });
  const limited: TeamView = { ...team, members: team.members.map((member) => (member.memberId === 'mem_sam' ? { ...member, monthlyLimitUsd: 50 } : member)) };
  render(<TeamPeople team={limited} personId="usr_ana" change={change} />);
  const open = async () => {
    fireEvent.keyDown(within(screen.getByRole('row', { name: /Sam/u })).getByRole('button', { name: 'Actions for Sam' }), { key: 'ArrowDown' });
    await act(async () => fireEvent.click((await screen.findAllByRole('menuitem')).find((item) => item.textContent === 'Monthly limit…')!));
    return screen.getByRole('spinbutton', { name: /^US dollars a month/u });
  };
  const amount = await open();
  expect((amount as HTMLInputElement).value).toBe('50');
  fireEvent.change(amount, { target: { value: '2.5' } });
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(amount, { target: { value: '' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  await waitFor(() => expect(client.changeMember).toHaveBeenCalledWith('org_acme', 'mem_sam', { monthlyLimitUsd: null }));
  fireEvent.change(await open(), { target: { value: '25' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
  await waitFor(() => expect(client.changeMember).toHaveBeenLastCalledWith('org_acme', 'mem_sam', { monthlyLimitUsd: 25 }));
});
