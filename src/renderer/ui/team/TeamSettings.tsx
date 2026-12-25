import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PROFILE_NAME_CHARACTERS, teamGitHostOf, type PersonalInvitation } from '../../../shared/teamAdmin';
import type { TeamHubPage } from '../../../shared/teamHub';
import type { TeamMember } from '../../api/hubClient';
import type { HubAccount } from '../../api/platform/platform';
import { accessOf, orderedTeams, ROLE_LABELS, teamLabel, type TeamSection } from '../../model/teamAdmin';
import { SettingsPane, SettingsRow, SettingsSkeleton, SettingsSubsection } from '../SettingsPane';
import { ActionButton, ActionError, useAction } from '../useAction';
import { TeamDevices } from './TeamDevices';
import { GitHubAccountRow, TeamGitHub, type OpenHubPage } from './TeamGitHub';
import { TeamPeople } from './TeamPeople';
import { TeamRunners } from './TeamRunners';
import { TeamSetup } from './TeamSetup';
import { TeamSignIn } from './TeamSignIn';
import { TeamUsage } from './TeamUsage';
import { useHubAccount } from './useHubAccount';
import type { HubSession } from './useHubSession';
import { useTeamAdmin, type TeamAdmin } from './useTeamAdmin';
import { useManagedTeamRepositories, useTeamSetup } from './useTeamSetup';
import { setupOpen } from '../../model/teamSetup';

const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export interface TeamSettingsProps {
  /** The person's account with the hub: the desktop signs in here; the browser is signed in as the hub's page. */
  hub: HubAccount;
  session?: HubSession;
  /** Each change asks the section's next step for the focus (New task's Go to Settings). */
  focusRequest?: number;
}

/**
 * The team's hub in Settings. Signed out, Team signs in: on the desktop, the hub's address and
 * Sign in, then the code the hub waits to approve. Signed in, Account holds the person's name,
 * sign-in, GitHub, teams and devices, and each team's section its people, runners and GitHub; one
 * reading of the teams serves them all.
 */
export function TeamSettings({ hub, session, section, focusRequest = 0, openAgents }: TeamSettingsProps & {
  section: TeamSection;
  /** Settings › Agents, where Setup's AI access is chosen. */
  openAgents?: () => void;
}) {
  const status = useHubAccount(hub)?.status;
  const [error, setError] = useState<string>();
  const pane = useRef<HTMLElement>(null);
  const admin = useTeamAdmin(status?.state === 'SIGNED_IN' ? session : undefined);
  const organizationId = section.startsWith('team:') ? section.slice('team:'.length) : undefined;
  const team = admin?.teams.find((candidate) => candidate.organizationId === organizationId);
  const repositories = useManagedTeamRepositories(session, team);
  const setup = useTeamSetup(session, team, repositories.lists?.[0]);
  // Arriving with nothing focused, or asked again, the section's next step takes the focus: Sign in,
  // then Open hub (never the Cancel before it), Link GitHub or Join.
  useLayoutEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) {
      pane.current?.querySelector<HTMLElement>('[data-next-step]:not(:disabled)')?.focus({ preventScroll: true });
    }
  }, [focusRequest, status?.state]);
  // The hub's own pages: the desktop opens them in the system browser, where the person signs
  // in to the hub; the browser app is the hub's page, so linking goes there and comes back.
  const openHubPage = async (page: TeamHubPage, organizationId?: string) => hub.openHubPage(page, organizationId);
  const shown = error ?? status?.error;
  if (section === 'team') {
    return (
      <SettingsPane ref={pane} id="team" title="Team">
        <div className="tm-settings__list">
          <TeamSignIn hub={hub} step="primary" onError={setError} />
        </div>
        {shown ? <p className="tm-error" role="alert">{shown}</p> : null}
      </SettingsPane>
    );
  }
  if (section === 'account') {
    return <AccountPane paneRef={pane} hub={hub} hubUrl={status?.hubUrl} session={session} admin={admin} openHubPage={openHubPage} />;
  }
  const member = session?.member;
  const membership = member?.memberships.find((candidate) => candidate.organizationId === organizationId);
  const github = team ? teamGitHostOf(team, 'GITHUB') : undefined;
  // What is left to set up stands first, and turns on the team's repositories: one read, one frame.
  const listed = team?.role === 'member' || !github?.connection || Boolean(repositories.lists ?? repositories.error);
  const name = membership ? teamLabel(membership) : team?.organizationName ?? '';
  // Keyed by its team, so what one team's section holds never shows on another's.
  return (
    <SettingsPane key={section} ref={pane} id={`team-${organizationId}`} title={name}>
      {!admin || (team && !listed && !admin.error) ? <SettingsSkeleton /> : null}
      {admin && member && session && team && listed ? <>
        {setup && setupOpen(setup) ? <TeamSetup rows={setup} team={team} paneRef={pane} openHubPage={openHubPage} {...(openAgents ? { openAgents } : {})} /> : null}
        <TeamPeople team={team} personId={member.user.id} change={admin.change} />
        <TeamRunners team={team} session={session} change={admin.change} />
        {github ? <TeamGitHub team={team} github={github} repositories={repositories} openHubPage={openHubPage} change={admin.change} /> : null}
        {team.role !== 'member' ? <TeamUsage team={team} session={session} /> : null}
      </> : null}
      {admin?.error ? <p className="tm-error" role="alert">{admin.error}</p> : null}
    </SettingsPane>
  );
}

/** The person's own: their name, where they are signed in, their GitHub, their teams and their devices. */
function AccountPane({ paneRef, hub, hubUrl, session, admin, openHubPage }: {
  paneRef: RefObject<HTMLElement | null>;
  hub: HubAccount;
  hubUrl: string | undefined;
  session: HubSession | undefined;
  admin: TeamAdmin | undefined;
  openHubPage: OpenHubPage;
}) {
  const signOut = useAction();
  const [error, setError] = useState<string>();
  const member = session?.member;
  const github = member?.gitHosts?.find((host) => host.provider === 'GITHUB');
  return (
    <SettingsPane ref={paneRef} id="account" title="Account">
      <div className="tm-settings__list">
        {member && session ? <NameRow key={member.user.name} session={session} saved={member.user.name} onError={setError} /> : null}
        <SettingsRow label="Signed in" description={[member?.user.email, hubUrl ? new URL(hubUrl).host : undefined].filter(Boolean).join(' on ')}>
          <ActionButton action={signOut} className="outline-button" label="Sign out" onRun={async () => hub.signOut()} />
        </SettingsRow>
        {github && session ? (
          <GitHubAccountRow github={github} openHubPage={openHubPage} onError={setError}
            unlink={async () => {
              await session.client.unlinkGitHost('GITHUB');
              await session.reload();
            }} />
        ) : null}
      </div>
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
      <ActionError error={signOut.error} />
      {member && session && (member.memberships.length || member.invitations.length) ? <TeamsTable member={member} session={session} /> : null}
      {admin?.error ? <p className="tm-error" role="alert">{admin.error}</p> : null}
      {admin?.devices.length ? <TeamDevices devices={admin.devices} change={admin.change} /> : null}
    </SettingsPane>
  );
}

/**
 * The person's teams with their role and access, and the teams that invited them after they had an
 * account: an invitation is answered on its row, declining first and joining last, as every
 * request ends (DESIGN.md 10); it waits in the waiting ink.
 */
function TeamsTable({ member, session }: { member: TeamMember; session: HubSession }) {
  // One answer at a time, named by its invitation and choice.
  const answering = useAction();
  const answer = async (invitation: PersonalInvitation, choice: 'join' | 'decline') => {
    try {
      await session.client.answerInvitation(invitation.organizationId, choice);
    } finally {
      // Answered or not, the hub says what still waits: one withdrawn or expired meanwhile goes.
      await session.reload();
    }
  };
  return (
    <SettingsSubsection title="Teams">
      <div className="tm-table tm-team-table">
        <table>
          {/* The answers' column stays when the last invitation is answered, so nothing moves. */}
          <colgroup>
            <col />
            <col className="tm-team-table__role" />
            <col className="tm-team-table__access" />
            <col className="tm-team-table__answer" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Team</th>
              <th scope="col">Role</th>
              <th scope="col">Access</th>
              <th scope="col"><span className="tm-visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {orderedTeams(member.memberships).map((membership) => (
              <tr key={membership.organizationId} className="tm-table__row--static">
                <td><span className="tm-team-person tm-team-person--plain"><span className="tm-table__primary" title={membership.organizationName}>{teamLabel(membership)}</span></span></td>
                <td>{ROLE_LABELS[membership.role]}</td>
                <td><span className="tm-team-word">{accessOf(membership)}</span></td>
                <td />
              </tr>
            ))}
            {member.invitations.map((invitation) => {
              const rights = invitation.canDrive !== undefined && invitation.repositoryRead !== undefined
                ? { canDrive: invitation.canDrive, repositoryRead: invitation.repositoryRead } : undefined;
              return (
                <tr key={invitation.organizationId} className="tm-table__row--static">
                  <td>
                    <span className="tm-team-person tm-team-person--plain">
                      <span className="tm-table__primary" title={invitation.organizationName}>{invitation.organizationName}</span>
                      <span className="tm-team-person__sub tm-team-person__sub--waiting">
                        {invitation.expiresAt ? `Invited, expires ${DAY.format(new Date(invitation.expiresAt))}` : 'Invited'}
                      </span>
                    </span>
                  </td>
                  <td>{ROLE_LABELS[invitation.role]}</td>
                  <td>{rights ? <span className="tm-team-word">{accessOf(rights)}</span> : null}</td>
                  <td className="tm-table__actions">
                    <div className="tm-team-settings__steps">
                      <ActionButton action={answering} step={`${invitation.organizationId}:decline`} className="outline-button button--sm"
                        label="Decline" busyLabel="Declining…" disabled={Boolean(answering.running)}
                        aria-label={`Decline ${invitation.organizationName}`} onRun={() => answer(invitation, 'decline')} />
                      <ActionButton action={answering} step={`${invitation.organizationId}:join`} className="primary-button button--sm" data-next-step
                        label="Join" busyLabel="Joining…" disabled={Boolean(answering.running)}
                        aria-label={`Join ${invitation.organizationName}`} onRun={() => answer(invitation, 'join')} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ActionError error={answering.error} />
    </SettingsSubsection>
  );
}

/**
 * The person's display name, saved when they leave the field or press Return; their team sees
 * it in place of their email. Cleared, the email stands in again.
 */
function NameRow({ session, saved, onError }: {
  session: HubSession;
  saved: string;
  onError(message: string | undefined): void;
}) {
  const [name, setName] = useState(saved);
  // Disabled while it saves, the field loses the focus, and that blur is refused as a second save.
  // A setting autosaves: its failure is the Account pane's notice (DESIGN.md 6.5).
  const saving = useAction();
  const save = async () => {
    if (name.replace(/\s+/gu, ' ').trim() === saved) return;
    onError(undefined);
    await saving.run(async () => {
      try {
        await session.client.setName(name);
        await session.reload();
      } catch (caught) {
        onError(caught instanceof Error ? caught.message : 'The name was not saved.');
      }
    });
  };
  return (
    <SettingsRow label="Name" description="Shown in place of your email">
      <form className="tm-team-settings__form" onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}>
        <input className="tm-settings__input tm-team-settings__name" aria-label="Name" value={name}
          maxLength={PROFILE_NAME_CHARACTERS} disabled={Boolean(saving.running)} autoComplete="name" onChange={(event) => setName(event.target.value)} onBlur={() => void save()} />
      </form>
    </SettingsRow>
  );
}
