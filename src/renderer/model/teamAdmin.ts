import type { SignedInDevice, TeamMemberEntry, TeamRights, TeamRole, TeamView } from '../../shared/teamAdmin';

export const ROLE_LABELS: Record<TeamRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

/**
 * What a member may do with the team's tasks, as one word of three: Drive is both rights, Read is
 * the repository alone, Watch is neither. The hub lets someone drive only with both (`mayDrive`),
 * so "may drive" alone allows nothing and reads Watch.
 */
export type TeamAccess = 'Drive' | 'Read' | 'Watch';

export const TEAM_ACCESS: readonly TeamAccess[] = ['Drive', 'Read', 'Watch'];

export function accessOf(rights: TeamRights): TeamAccess {
  if (!rights.repositoryRead) return 'Watch';
  return rights.canDrive ? 'Drive' : 'Read';
}

/** The two rights an access word sets at the hub. */
export function rightsOf(access: TeamAccess): TeamRights {
  return { canDrive: access === 'Drive', repositoryRead: access !== 'Watch' };
}

/**
 * Where Settings shows the team's hub: signed out, one section, Team, that signs in; signed in,
 * Account, the person's own, then one section per team, named for it.
 */
export type TeamSection = 'team' | 'account' | `team:${string}`;

export function teamSections(signedIn: boolean, memberships: readonly TeamNaming[]): Array<{ id: TeamSection; label: string }> {
  if (!signedIn) return [{ id: 'team', label: 'Team' }];
  return [
    { id: 'account', label: 'Account' },
    ...orderedTeams(memberships).map((membership) => ({ id: `team:${membership.organizationId}` as const, label: teamLabel(membership) }))
  ];
}

/** What names a team to the person: its name, and whether it is a team of one and theirs. */
export interface TeamNaming {
  organizationId: string;
  organizationName: string;
  role: TeamRole;
  teamOfOne?: boolean;
}

/**
 * A team as the person reads it: their own team of one, made with their account, is
 * "Personal" to them, as a personal scope is beside a team's in comparable products; anyone they
 * added to it reads its name.
 */
export function teamLabel(team: TeamNaming): string {
  return team.teamOfOne && team.role === 'owner' ? 'Personal' : team.organizationName;
}

/** The person's teams, the ones they were brought into first and their own Personal last. */
export function orderedTeams<T extends TeamNaming>(teams: readonly T[]): T[] {
  return [...teams].sort((a, b) => Number(teamLabel(a) === 'Personal') - Number(teamLabel(b) === 'Personal'));
}

/**
 * What the reader may change on one member's row, as the hub allows it: owners and
 * admins set the rights, role and membership of anyone but the owner, whose rights only the owner sets.
 */
export function memberControls(team: TeamView, member: TeamMemberEntry, personId: string): {
  rights: boolean; role: boolean; remove: boolean; makeOwner: boolean;
} {
  const manages = team.role !== 'member';
  const owner = member.role === 'owner';
  return {
    rights: manages && (!owner || member.personId === personId), role: manages && !owner, remove: manages && !owner,
    // The owner hands the team to an admin; a personal team keeps its owner.
    makeOwner: team.role === 'owner' && member.role === 'admin' && !team.teamOfOne
  };
}

/** Who a leaver's wheels may go to: anyone else on the team who may drive. */
export function wheelRecipients(team: TeamView, leaving: TeamMemberEntry): TeamMemberEntry[] {
  return team.members.filter((member) => member.memberId !== leaving.memberId && member.canDrive && member.repositoryRead);
}

/**
 * Whether an owner or admin only watches the team's tasks (an owner starts so): their row
 * reads in the waiting ink and the section says so once. Read is a choice, not a step they owe.
 */
export function managerWatches(team: TeamView, personId: string): boolean {
  const self = team.members.find((member) => member.personId === personId);
  return Boolean(self && team.role !== 'member' && accessOf(self) === 'Watch');
}

export function invitationExpired(expiresAt: string, now = Date.now()): boolean {
  return Date.parse(expiresAt) <= now;
}

/** The session this app is signed in with first, then the newest. */
export function orderedDevices(devices: readonly SignedInDevice[]): SignedInDevice[] {
  return [...devices].sort((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

const DESKTOP_APP = 'Task Monki desktop app';

/** What the person's own session is under its device: the desktop app's is This computer. */
export function ownDeviceWord(userAgent: string | null): string {
  return deviceLabel(userAgent) === DESKTOP_APP ? 'This computer' : 'This browser';
}

/** A session's device as a few words: the desktop app, or a browser and its system. */
export function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  if (/^TaskMonkiDesktop\b/u.test(userAgent)) return DESKTOP_APP;
  if (/^node\b|undici/iu.test(userAgent)) return 'Script';
  const browser = /Edg\//u.test(userAgent) ? 'Edge' : /Firefox\//u.test(userAgent) ? 'Firefox'
    : /Chrome\//u.test(userAgent) ? 'Chrome' : /Safari\//u.test(userAgent) ? 'Safari' : undefined;
  const system = /iPhone|iPad/u.test(userAgent) ? 'iOS' : /Android/u.test(userAgent) ? 'Android' : /Mac OS X/u.test(userAgent) ? 'macOS'
    : /Windows/u.test(userAgent) ? 'Windows' : /Linux/u.test(userAgent) ? 'Linux' : undefined;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}
