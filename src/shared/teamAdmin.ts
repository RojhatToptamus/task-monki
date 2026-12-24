/**
 * The hub's team API: what Settings' Account and team sections read and change, in the
 * desktop and the browser alike. Owners and admins manage people, invitations and runners;
 * everyone sees their team and their own signed-in devices, and names themselves.
 */

import type { GitHostReach, GitHubRepositoryRow } from './gitHost';
import type { RemoteProvider } from './remoteWork';

export type TeamRole = 'owner' | 'admin' | 'member';

/** A team's id, as the hub names organizations and a page of its takes one. */
export function isTeamId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value);
}

/** The two rights that let a member work on tasks: both are needed to drive. */
export interface TeamRights {
  canDrive: boolean;
  repositoryRead: boolean;
}

export interface TeamMemberEntry extends TeamRights {
  memberId: string;
  personId: string;
  /** Their display name; their email when they have not chosen one. */
  name: string;
  email: string;
  role: TeamRole;
  /** How many of the team's tasks they hold the wheel of: Remove hands these to one person. */
  drives: number;
  /** Their monthly limit on the team's AI keys in whole US dollars, null for none. Owners and admins alone read it. */
  monthlyLimitUsd?: number | null;
}

/** The highest monthly limit an admin sets on a member, in whole US dollars. */
export const MONTHLY_LIMIT_MAX_USD = 100_000;

export interface TeamInvitationEntry extends TeamRights {
  email: string;
  role: 'admin' | 'member';
  /** Seven days after it was last sent; after that it lets nobody in until it is sent again. */
  expiresAt: string;
}

/**
 * Where a runner stands, wherever the hub lists one. `state` says whether it is connected. While it
 * is not, `offline` says why: REVOKED when an admin revoked it (it cannot connect again), STOPPED
 * when the runner stopped, UNREACHABLE otherwise (it may still be working). Absent when the hub
 * does not say.
 */
export interface RunnerPresence {
  state: 'ONLINE' | 'OFFLINE';
  offline?: 'STOPPED' | 'UNREACHABLE' | 'REVOKED' | null;
  /** When the hub last heard the runner: as it connected, each heartbeat it answered, or as its connection ended. */
  lastSeenAt: string | null;
  /** When an admin revoked it. */
  revokedAt?: string | null;
}

/**
 * Why a team lists no repository to a person: the team has no connection to its Git host,
 * the host no longer has it, or it covers no repository; the person's account there is not linked or
 * reaches none of them; or the host did not answer. Each surface says it with the one step that
 * fixes it.
 */
export type RepositoriesEmpty =
  | 'NOT_CONNECTED' | 'NOT_INSTALLED' | 'NOTHING_CHOSEN' | 'NOT_LINKED' | 'NO_ACCESS' | 'HOST_UNAVAILABLE';

/** One of a team's repositories as a person sees it: covered by the team's installation and reached by them on GitHub. */
export interface TeamRepository extends GitHubRepositoryRow {
  /** Whether the team saved setup for it: a script, variables, secrets or any of them (`RepositorySetup`). */
  setup: boolean;
}

/** A team's repositories for one person. `choose` is the installation's page on GitHub, for owners and admins. */
export interface TeamRepositories {
  empty?: RepositoriesEmpty;
  repositories: TeamRepository[];
  choose?: string;
}

export interface TeamRunnerEntry extends RunnerPresence {
  hostId: string;
  name: string;
}

/**
 * A runner registration token neither used nor expired, as owners and admins see it to withdraw
 * it: who made it and when it lapses, never the token. `id` is the start of its hash.
 */
export interface TeamRegistrationTokenEntry {
  id: string;
  /** The member's name or email; absent once they left the team. */
  createdBy?: string;
  createdAt: string;
  expiresAt: string;
}

/** One team as a member sees it; invitations and open registration tokens are listed for its owners and admins only. */
export interface TeamView {
  organizationId: string;
  organizationName: string;
  /** The reader's own role. */
  role: TeamRole;
  members: TeamMemberEntry[];
  invitations: TeamInvitationEntry[];
  runners: TeamRunnerEntry[];
  registrationTokens: TeamRegistrationTokenEntry[];
  /** The team's connection to each Git host the hub serves; empty on a hub that serves none. */
  gitHosts: TeamGitHost[];
  /** A person's own team, made with their account, rather than one the operator set up. */
  teamOfOne?: boolean;
}

/** A team's connection to one Git host, where the hub serves that host. */
export function teamGitHostOf(team: Pick<TeamView, 'gitHosts'>, provider: RemoteProvider): TeamGitHost | undefined {
  return team.gitHosts.find((host) => host.provider === provider);
}

/**
 * A team's Git host through the hub's app for it: the namespace that decides which of its
 * repositories the team works in (GitHub: the App's installation), chosen on the host's own screen,
 * and connected by an owner or admin.
 */
export interface TeamGitHost {
  provider: RemoteProvider;
  connection: { accountLogin: string; linkedAt: string } | null;
  /**
   * The connection its host stopped having (uninstalled there), and when the hub found out and
   * disconnected the team, for its owners and admins while the team has connected none since.
   */
  lost?: { accountLogin: string; at: string };
  /**
   * The connection's own page on the host, where Choose repositories goes, for its owners and admins;
   * absent while the host has not said whose it is.
   */
  choosePage?: string;
}

/**
 * An installation of the App GitHub lists for an owner or admin: on their own GitHub account,
 * or on an organization they own there. One with `reach` cannot be connected until that condition
 * (single sign-on, or the organization's approval of new permissions) is resolved on GitHub.
 */
export interface ConnectableInstallation {
  installationId: number;
  accountLogin: string;
  reach?: GitHostReach;
}

/**
 * The person's account on a Git host, linked through the hub's app for it: pull requests
 * a Runner task delivers are theirs. Linking happens in a browser, at the hub's `/{provider}/link`.
 */
export interface MyGitHost {
  provider: RemoteProvider;
  /** Their linked account; null before they link. */
  account: { login: string } | null;
  /** The host no longer takes the link: they link again. */
  relinkNeeded: boolean;
}

export interface InvitationRequest extends TeamRights {
  email: string;
  role: 'admin' | 'member';
}

/** A change to one member: their role, their rights, or both. */
export interface MemberChange extends Partial<TeamRights> {
  role?: 'admin' | 'member';
  /** Whole US dollars from 1 to `MONTHLY_LIMIT_MAX_USD`, or null for no limit. */
  monthlyLimitUsd?: number | null;
}

/** An invitation waiting for the person to join or decline: they had an account before it was sent. */
export interface PersonalInvitation extends Partial<TeamRights> {
  organizationId: string;
  organizationName: string;
  role: 'admin' | 'member';
  /** When it stops letting them in. Absent, as are the rights it grants, when the hub does not say. */
  expiresAt?: string;
}

/** A runner registration token, shown once: it registers one runner until it expires. */
export interface RunnerRegistration {
  token: string;
  expiresAt: string;
  hubUrl: string;
}

/** One of the person's own sessions: a browser, the desktop app or a script. */
export interface SignedInDevice {
  id: string;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  /** The session this request came from. */
  current: boolean;
}

export const PROFILE_NAME_CHARACTERS = 80;
