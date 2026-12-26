import { useState, type RefObject } from 'react';
import { RUNNER_CONNECTION_WORDS } from '../../../shared/connections';
import { takesOwnAccounts } from '../../../shared/host/hubLink';
import type { RunnerRegistration, TeamRunnerEntry, TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { HostRequestError } from '../../api/hostTransports';
import { clockOrDay, personName } from '../../model/formatting';
import { refusalFailure, runnerFailureWords } from '../../model/runnerConnections';
import { runnerStateWords } from '../../model/team';
import { Button } from '../../parts/Button';
import { Menu } from '../../parts/Menu';
import { ConfirmDialog, Dialog } from '../../parts/Dialog';
import { Presence } from '../../parts/presence';
import { ActionError } from '../../parts/Notice';
import { useAction } from '../../parts/useAction';
import type { HubSession } from './useHubSession';
import { Notice } from '../../parts/Notice';
import { Empty } from '../../parts/Empty';
import { Card } from '../../parts/Card';
import { Code } from '../../parts/Code';
import { Field } from '../../parts/Field';
import { Section } from '../../parts/Section';
import { State } from '../../parts/State';
import { Table } from '../../parts/Table';

/**
 * One team's runners, with the registration tokens not yet used among them for owners and
 * admins: each runner's state in one vocabulary with its time. A runner is a place to run and
 * serves any of the team's repositories. Owners and admins register a runner with a token
 * shown once, withdraw a token, and revoke a runner so it can no longer connect. Where a runner
 * takes people's own AI accounts, its menu holds whether members may use theirs there.
 */
export function TeamRunners({ team, session, change, registerButton }: {
  registerButton: RefObject<HTMLButtonElement | null>;
  team: TeamView;
  /** The hub session, which reaches each runner's facts and its team calls. */
  session: HubSession;
  change(work: (client: HubClient) => Promise<unknown>): Promise<void>;
}) {
  // What a runner answered to the members' switch, shown until its facts, sent again to the hub, say so too.
  const [answered, setAnswered] = useState<Readonly<Record<string, { allowed: boolean; was: boolean }>>>({});
  const [registration, setRegistration] = useState<RunnerRegistration>();
  const [revoking, setRevoking] = useState<TeamRunnerEntry>();
  // One step on the team's runners at a time; why the last failed stands under the list.
  const steps = useAction<'register' | 'withdraw' | 'revoke'>();
  const busy = Boolean(steps.running);
  // Why a runner did not take the members' switch.
  const [error, setError] = useState<string>();
  const organizationId = team.organizationId;
  const act = (work: (client: HubClient) => Promise<unknown>, step: 'register' | 'withdraw' | 'revoke') => steps.run(() => change(work), step);
  const manages = team.role !== 'member';
  const tokens = manages ? team.registrationTokens : [];
  const allowMembers = async (hostId: string, allowed: boolean, was: boolean, personalKeys: Parameters<typeof refusalFailure>[1]) => {
    setError(undefined);
    try {
      const answer = await session.host(hostId).remote.setMembersOwnAccounts({ allowed });
      setAnswered((known) => ({ ...known, [hostId]: { allowed: answer.allowed, was } }));
    } catch (caught) {
      setError(runnerFailureWords((caught instanceof HostRequestError ? refusalFailure(caught, personalKeys) : undefined) ?? 'FAILED'));
    }
  };
  return (
    <Section
      title="Runners"
      steps={manages ? (
        <Button ref={registerButton} icon="plus" state={steps.state('register')} disabled={busy} onPress={() => void act(async (client) => setRegistration(await client.registerRunner(organizationId)), 'register')}>Register runner</Button>
      ) : undefined}
    >
      {team.runners.length === 0 && tokens.length === 0 ? <Empty>No runners</Empty> : (
        <Card>
          <Table label="Runners" columns={['Runner', 'State', ...(manages ? [{ label: 'Actions', kind: 'steps' as const }] : [])]} rows={[
            ...team.runners.map((runner) => {
              // Away is something an owner or admin may act on: the waiting ink, for them alone.
              const away = manages && runner.state !== 'ONLINE';
              const facts = session.teamRunners.find((candidate) => candidate.hostId === runner.hostId)?.connections;
              const kept = facts ? facts.membersOwnAccounts !== false : undefined;
              const answer = answered[runner.hostId];
              // The runner's answer stands only while its facts still say what they said before it.
              const allowed = answer && answer.was === kept ? answer.allowed : kept;
              const members = manages && runner.state === 'ONLINE' && takesOwnAccounts(facts) && allowed !== undefined ? [{
                label: RUNNER_CONNECTION_WORDS.membersOwnAccounts,
                on: allowed,
                onSelect: () => void allowMembers(runner.hostId, !allowed, kept === true, facts?.personalKeys)
              }] : [];
              return {
                key: runner.hostId,
                cells: [runner.name, <State key="state" tone={away ? 'waiting' : 'quiet'}>{runnerStateWords(runner)}</State>, ...(manages ? [
                  <Menu key="menu" label={`Actions for ${runner.name}`} tooltip="More actions" side="bottom"
                    items={[...members, { label: 'Revoke runner…', danger: true, separated: members.length > 0, onSelect: () => setRevoking(runner) }]} />
                ] : [])]
              };
            }),
            ...tokens.map((token) => {
              const maker = token.createdBy ? personName(token.createdBy) : 'a former member';
              return {
                key: token.id, note: `Made by ${maker}`,
                cells: ['Registration token', `Expires ${clockOrDay(token.expiresAt)?.text ?? ''}`, (
                  <Menu key="menu" label={`Actions for the token ${maker} made`} tooltip="More actions" side="bottom"
                    items={[{ label: 'Withdraw token', danger: true, onSelect: () => void act((client) => client.withdrawRunnerToken(organizationId, token.id), 'withdraw') }]} />
                )]
              };
            })
          ]} />
        </Card>
      )}
      <Notice>{error}</Notice>
      <ActionError error={steps.error} />
      <Presence>{registration ? <RegistrationDialog registration={registration} returnFocus={registerButton} onClose={() => setRegistration(undefined)} /> : null}</Presence>
      <Presence>{revoking ? (
        <ConfirmDialog
          title={`Revoke ${revoking.name}?`}
          body="It can no longer connect to the hub, and nothing runs its tasks."
          confirmLabel={`Revoke ${revoking.name}`}
          onCancel={() => setRevoking(undefined)}
          onConfirm={() => {
            setRevoking(undefined);
            void act((client) => client.revokeRunner(organizationId, revoking.hostId), 'revoke');
          }}
        />
      ) : null}</Presence>
    </Section>
  );
}

/** The token, shown once. */
function RegistrationDialog({ registration, returnFocus, onClose }: {
  registration: RunnerRegistration;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose(): void;
}) {
  const until = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(registration.expiresAt));
  return (
    <Dialog title="Register a runner" detail={`The token registers one runner until ${until} and is shown only now.`} close="Done" onClose={onClose} fallbackReturnFocusRef={returnFocus}>
      <Field label="Token"><Code copies={registration.token} label="Copy token">{registration.token}</Code></Field>
    </Dialog>
  );
}
