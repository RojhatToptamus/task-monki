import { isTeamId } from './teamAdmin';

/** Where the person's account with their team's hub stands. */
export interface TeamHubStatus {
  /** The hub's origin, once one was chosen. */
  hubUrl?: string;
  state: 'SIGNED_OUT' | 'SIGNING_IN' | 'SIGNED_IN';
  /** While signing in: the code the person approves on the hub's device page. */
  signIn?: { userCode: string; verificationUrl: string; expiresAt: number };
  /** Why signing in, or the session, ended, in words. */
  error?: string;
}

/**
 * The hub's own pages: linking the person's GitHub account,
 * and Connect GitHub, which installs or configures the hub's GitHub App and links the account in one trip.
 */
export const TEAM_HUB_PAGES = { 'github-link': '/github/link', 'github-connect': '/github/connect' } as const;
export type TeamHubPage = keyof typeof TEAM_HUB_PAGES;

/**
 * A hub page's address. Connect GitHub names the team the installation is connected to; no
 * other page takes one.
 */
export function teamHubPageUrl(page: TeamHubPage, origin: string, organizationId?: unknown): string {
  const url = new URL(TEAM_HUB_PAGES[page], origin);
  if (page === 'github-connect' ? !isTeamId(organizationId) : organizationId !== undefined) throw new Error('That is not a team.');
  if (page === 'github-connect') url.searchParams.set('team', organizationId as string);
  return url.toString();
}
