import { Fragment, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { useNextSteps } from '../useNextStepFocus';
import { PROFILE_NAME_CHARACTERS, teamGitHostOf, type PersonalInvitation } from '../../../shared/teamAdmin';
import type { TeamHubPage } from '../../../shared/teamHub';
import type { TeamMember } from '../../api/hubClient';
import type { HubAccount } from '../../api/platform/platform';
import { accessOf, orderedTeams, ROLE_LABELS, teamLabel, type TeamSection } from '../../model/teamAdmin';
import { TextField } from '../../parts/TextField';
import { Button } from '../../parts/Button';
import { ActionError } from '../../parts/Notice';
import { useAction } from '../../parts/useAction';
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
import { Notice } from '../../parts/Notice';
import { Card } from '../../parts/Card';
import { Line } from '../../parts/Line';
import { Row } from '../../parts/Row';
import { Section } from '../../parts/Section';
import { Table } from '../../parts/Table';
import { Text } from '../../parts/Text';
import { SettingsList, SettingsSkeleton } from '../settingsList';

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
  const [nextStep, firstStep] = useNextSteps();
  // The section's own buttons that its setup presses.
  const inviteButton = useRef<HTMLButtonElement>(null);
  const registerButton = useRef<HTMLButtonElement>(null);
  const admin = useTeamAdmin(status?.state === 'SIGNED_IN' ? session : undefined);
  const organizationId = section.startsWith('team:') ? section.slice('team:'.length) : undefined;
  const team = admin?.teams.find((candidate) => candidate.organizationId === organizationId);
  const repositories = useManagedTeamRepositories(session, team);
  const setup = useTeamSetup(session, team, repositories.lists?.[0]);
  // Arriving with nothing focused, or asked again, the section's next step takes the focus: Sign in,
  // then Open hub (never the Cancel before it), Link GitHub or Join.
  useLayoutEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) {
      firstStep()?.focus({ preventScroll: true });
    }
  }, [focusRequest, status?.state, firstStep]);
  // The hub's own pages: the desktop opens them in the system browser, where the person signs
  // in to the hub; the browser app is the hub's page, so linking goes there and comes back.
  const openHubPage = async (page: TeamHubPage, organizationId?: string) => hub.openHubPage(page, organizationId);
  const shown = error ?? status?.error;
  if (section === 'team') {
    return (
      <Section title="Team">
        <SettingsList>
          <TeamSignIn hub={hub} stepRef={nextStep} onError={setError} />
        </SettingsList>
        <Notice>{shown}</Notice>
      </Section>
    );
  }
  if (section === 'account') {
    return <AccountPane hub={hub} hubUrl={status?.hubUrl} session={session} admin={admin} openHubPage={openHubPage} stepRef={nextStep} />;
  }
  const member = session?.member;
  const membership = member?.memberships.find((candidate) => candidate.organizationId === organizationId);
  const github = team ? teamGitHostOf(team, 'GITHUB') : undefined;
  // What is left to set up stands first, and turns on the team's repositories: one read, one frame.
  const listed = team?.role === 'member' || !github?.connection || Boolean(repositories.lists ?? repositories.error);
  const name = membership ? teamLabel(membership) : team?.organizationName ?? '';
  // Keyed by its team, so what one team's section holds never shows on another's.
  return (
    <Section key={section} title={name}>
      {!admin || (team && !listed && !admin.error) ? <SettingsSkeleton /> : null}
      {admin && member && session && team && listed ? <>
        {setup && setupOpen(setup) ? <TeamSetup rows={setup} team={team} press={{ runner: () => registerButton.current?.click(), people: () => inviteButton.current?.click() }} openHubPage={openHubPage} {...(openAgents ? { openAgents } : {})} /> : null}
        <TeamPeople team={team} inviteButton={inviteButton} personId={member.user.id} change={admin.change} />
        <TeamRunners team={team} registerButton={registerButton} session={session} change={admin.change} />
        {github ? <TeamGitHub team={team} github={github} repositories={repositories} openHubPage={openHubPage} change={admin.change} /> : null}
        {team.role !== 'member' ? <TeamUsage team={team} session={session} /> : null}
      </> : null}
      <Notice>{admin?.error}</Notice>
    </Section>
  );
}

/** The person's own: their name, where they are signed in, their GitHub, their teams and their devices. */
function AccountPane({ stepRef, hub, hubUrl, session, admin, openHubPage }: {
  stepRef: Ref<HTMLElement>;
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
    <Section title="Account">
      <SettingsList>
        {member && session ? <NameRow key={member.user.name} session={session} saved={member.user.name} onError={setError} /> : null}
        <Row name="Signed in" note={[member?.user.email, hubUrl ? new URL(hubUrl).host : undefined].filter(Boolean).join(' on ')}
          steps={<Button state={signOut.state()} onPress={() => void signOut.run(async () => hub.signOut())}>Sign out</Button>} />
        {github && session ? (
          <GitHubAccountRow github={github} stepRef={stepRef} openHubPage={openHubPage} onError={setError}
            unlink={async () => {
              await session.client.unlinkGitHost('GITHUB');
              await session.reload();
            }} />
        ) : null}
      </SettingsList>
      <Notice>{error}</Notice>
      <ActionError error={signOut.error} />
      {member && session && (member.memberships.length || member.invitations.length) ? <TeamsTable member={member} session={session} stepRef={stepRef} /> : null}
      <Notice>{admin?.error}</Notice>
      {admin?.devices.length ? <TeamDevices devices={admin.devices} change={admin.change} /> : null}
    </Section>
  );
}

/**
 * The person's teams with their role and access, and the teams that invited them after they had an
 * account: an invitation is answered on its row, declining first and joining last, as every
 * request ends (DESIGN.md 10); it waits in the waiting ink.
 */
function TeamsTable({ member, session, stepRef }: { member: TeamMember; session: HubSession; stepRef: Ref<HTMLElement> }) {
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
    <Section title="Teams">
      <Card>
        <Table label="Teams" columns={['Team', 'Role', 'Access', { label: 'Actions', kind: 'steps' }]} rows={[
          ...orderedTeams(member.memberships).map((membership) => ({ key: membership.organizationId, cells: [teamLabel(membership), ROLE_LABELS[membership.role], accessOf(membership), null] })),
          ...member.invitations.map((invitation) => {
            const rights = invitation.canDrive !== undefined && invitation.repositoryRead !== undefined
              ? { canDrive: invitation.canDrive, repositoryRead: invitation.repositoryRead } : undefined;
            const [decline, join] = [`${invitation.organizationId}:decline`, `${invitation.organizationId}:join`];
            return {
              key: invitation.organizationId,
              note: <Text role="note" tone="waiting">{invitation.expiresAt ? `Invited, expires ${DAY.format(new Date(invitation.expiresAt))}` : 'Invited'}</Text>,
              cells: [invitation.organizationName, ROLE_LABELS[invitation.role], rights ? accessOf(rights) : null, <Fragment key="answer">
                <Button label={`Decline ${invitation.organizationName}`} state={answering.state(decline)} busy="Declining…" disabled={Boolean(answering.running)} onPress={() => void answering.run(() => answer(invitation, 'decline'), decline)}>Decline</Button>
                <Button ref={stepRef} look="main" label={`Join ${invitation.organizationName}`} state={answering.state(join)} busy="Joining…" disabled={Boolean(answering.running)} onPress={() => void answering.run(() => answer(invitation, 'join'), join)}>Join</Button>
              </Fragment>]
            };
          })
        ]} />
      </Card>
      <ActionError error={answering.error} />
    </Section>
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
    <Row name="Name" note="Shown in place of your email" steps={(
      <Line onSubmit={() => void save()}>
        <TextField label="Name" value={name} maxLength={PROFILE_NAME_CHARACTERS} disabled={Boolean(saving.running)} autoComplete="name" onChange={setName} onBlur={() => void save()} />
      </Line>
    )} />
  );
}
