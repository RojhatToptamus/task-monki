import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionSummary } from '../../shared/connections';
import type { TeamRepositories, TeamView } from '../../shared/teamAdmin';
import type { TeamRunner } from '../api/hubClient';
import { orderedTeams, teamLabel } from './teamAdmin';
import { setupOpen, teamSetup } from './teamSetup';

const owner = { memberId: 'mem_o', personId: 'usr_o', name: 'Olga', email: 'olga@example.invalid', role: 'owner' as const, canDrive: false, repositoryRead: false, drives: 0 };
const fresh: TeamView = {
  organizationId: 'org_acme', organizationName: 'Acme team', role: 'owner', members: [owner], invitations: [], runners: [], registrationTokens: [],
  gitHosts: [{ provider: 'GITHUB', connection: null }]
};
const online = { hostId: 'host_1', name: 'linux-runner', state: 'ONLINE' as const, lastSeenAt: '2026-11-23T10:00:00.000Z' };
const directory = (connections: TeamRunner['connections']): TeamRunner => ({
  hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', state: 'ONLINE', lastSeenAt: null, mayCreate: true,
  ...(connections ? { connections } : {})
} as TeamRunner);
const ownAccounts = (membersOwnAccounts?: boolean): TeamRunner['connections'] => ({
  personalKeys: 'AVAILABLE', agents: [], hostPublicKey: 'h', sealKey: { keyId: 'k', publicKey: 'p', signature: 's' }, ...(membersOwnAccounts === undefined ? {} : { membersOwnAccounts })
});
const key = (state: ConnectionSummary['state']) => ({ id: 'team:anthropic-key', kind: 'anthropic-key', runtimeId: 'claude', place: 'RUNNER', state } as unknown as ConnectionSummary);
const set: TeamView = {
  ...fresh, runners: [online], invitations: [{ email: 'kim@example.invalid', role: 'member', canDrive: true, repositoryRead: true, expiresAt: '2026-11-30T00:00:00.000Z' }],
  gitHosts: [{ provider: 'GITHUB', connection: { accountLogin: 'acme', linkedAt: '2026-11-23T10:00:00.000Z' } }]
};
/** The team's list as its owner sees it: two of the installation's repositories. */
const listed: TeamRepositories = { repositories: [
  { id: 'github:12', owner: 'acme', name: 'coupons', canPush: true, setup: false }, { id: 'github:34', owner: 'acme', name: 'billing', canPush: true, setup: false }
] };
const ai = (team: TeamView, runner: TeamRunner, keys: readonly ConnectionSummary[] | undefined) => teamSetup(team, [runner], () => keys, listed)!.find((row) => row.step === 'ai')!;

describe('a team\'s setup', () => {
  // The facts name a runner's last contact by day: the clock is the afternoon these runners were last seen.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-23T20:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens every row for a team the operator just made, and closes when each is done', () => {
    expect(teamSetup(fresh, [], () => undefined, { empty: 'NOT_CONNECTED', repositories: [] })!.map(({ label, fact, done }) => [label, fact, done])).toEqual([
      ['GitHub', 'Not connected', false], ['Runner', 'No runner', false], ['AI access', 'Waits for a runner', false], ['People', 'Only you', false]
    ]);
    const done = teamSetup(set, [directory(ownAccounts())], () => [], listed);
    expect(done!.map(({ fact }) => fact)).toEqual(['2 repositories on acme', 'Online', 'Members\' own accounts', '2 people']);
    expect(setupOpen(done)).toBe(false);
  });

  it('names an installation that covers no repository yet, and a runner that is away', () => {
    const rows = teamSetup({ ...set, runners: [{ ...online, state: 'OFFLINE', offline: 'STOPPED' }] }, [], () => [], { empty: 'NOTHING_CHOSEN', repositories: [] });
    expect(rows!.slice(0, 3).map(({ fact, done }) => [fact.replace(/ at .*/u, ''), done])).toEqual([['No repositories chosen', false], ['Stopped', false], ['Waits for a runner', false]]);
    // The reader's own GitHub is not the team's setup: the installation's account stands, and the row is done.
    expect(teamSetup(set, [], () => [], { empty: 'NOT_LINKED', repositories: [] })![0]).toMatchObject({ fact: 'On acme', done: true });
    // While the list is read, the row offers no step.
    expect(teamSetup(set, [], () => [], undefined)![0]).toMatchObject({ fact: 'Checking…', done: false, waits: true });
    // A registration unused since October does not stand for the team's runner that stopped today.
    const stale = { ...online, hostId: 'host_old', name: 'linux-check-runner', state: 'OFFLINE' as const, offline: 'UNREACHABLE' as const, lastSeenAt: '2026-10-31T00:15:54.000Z' };
    const stopped = { ...online, state: 'OFFLINE' as const, offline: 'STOPPED' as const, lastSeenAt: '2026-11-23T19:44:29.000Z' };
    expect(teamSetup({ ...set, runners: [stale, stopped] }, [], () => [], listed)![1]!.fact).toMatch(/^Stopped/u);
    // GitHub stopped having the team's installation (uninstalled there): the hub disconnected it, and Setup says why.
    expect(teamSetup({ ...set, gitHosts: [{ provider: 'GITHUB', connection: null, lost: { accountLogin: 'acme', at: '2026-11-23T19:38:00.000Z' } }] }, [], () => [], { empty: 'NOT_INSTALLED', repositories: [] })![0])
      .toMatchObject({ fact: 'Uninstalled on GitHub', done: false });
  });

  it('reads what pays for turns: the team key, members\' own accounts, or nothing when the switch is off and the team keeps no key', () => {
    expect(ai(set, directory(ownAccounts(false)), [key('connected')])).toMatchObject({ fact: 'Team key', done: true });
    expect(ai(set, directory(ownAccounts(false)), [])).toMatchObject({ fact: 'No team key', done: false });
    expect(ai(set, directory(ownAccounts(false)), [key('error')])).toMatchObject({ fact: 'Team key refused', done: false });
    expect(ai(set, directory(ownAccounts(true)), [key('disconnected')])).toMatchObject({ fact: 'Members\' own accounts', done: true });
    // A runner that takes no accounts of its people runs on its own.
    expect(ai(set, directory({ personalKeys: 'NO_AGENT_USER', agents: [], hostPublicKey: 'h' }), undefined)).toMatchObject({ fact: 'The runner\'s own account', done: true });
  });

  it('shows no step while the team\'s keys are being read, so a team that is set up shows no setup meanwhile', () => {
    const rows = teamSetup(set, [directory(ownAccounts(false))], () => undefined, listed);
    expect(rows!.find((row) => row.step === 'ai')).toMatchObject({ fact: 'Checking…', done: false, waits: true });
    expect(setupOpen(rows)).toBe(false);
  });

  it('is for owners and admins of a team the operator set up, never a member nor a person\'s own team', () => {
    expect(teamSetup({ ...fresh, role: 'member' }, [], () => [], undefined)).toBeUndefined();
    expect(teamSetup({ ...fresh, teamOfOne: true }, [], () => [], undefined)).toBeUndefined();
    expect(teamSetup({ ...fresh, role: 'admin' }, [], () => [], undefined)).toHaveLength(4);
  });
});

describe('a person\'s own team of one beside a real team', () => {
  it('reads as Personal to its owner, last, and by its name to anyone they added', () => {
    const teams = [
      { organizationId: 'org_own', organizationName: 'sam', role: 'owner' as const, teamOfOne: true },
      { organizationId: 'org_acme', organizationName: 'Acme team', role: 'member' as const },
      { organizationId: 'org_ali', organizationName: 'ali', role: 'member' as const, teamOfOne: true }
    ];
    expect(orderedTeams(teams).map(teamLabel)).toEqual(['Acme team', 'ali', 'Personal']);
  });
});
