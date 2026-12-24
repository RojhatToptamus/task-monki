import { MoreHorizontal, Plus } from 'lucide-react';
import { useId, useRef, useState, type RefObject } from 'react';
import { RUNNER_CONNECTION_WORDS } from '../../../shared/connections';
import { takesOwnAccounts } from '../../../shared/host/hubLink';
import type { RunnerRegistration, TeamRunnerEntry, TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { HostRequestError } from '../../api/hostTransports';
import { clockOrDay, personName } from '../../model/formatting';
import { refusalFailure, runnerFailureWords } from '../../model/runnerConnections';
import { runnerStateWords } from '../../model/team';
import { ActionMenu } from '../ActionMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { CopyIconButton } from '../CopyIconButton';
import { useDialogFocusBoundary } from '../dialogFocus';
import { Presence, usePresenceProps } from '../presence';
import { SettingsSubsection } from '../SettingsPane';
import { ActionError, useAction } from '../useAction';
import type { HubSession } from './useHubSession';

/**
 * One team's runners, with the registration tokens not yet used among them for owners and
 * admins: each runner's state in one vocabulary with its time. A runner is a place to run and
 * serves any of the team's repositories. Owners and admins register a runner with a token
 * shown once, withdraw a token, and revoke a runner so it can no longer connect. Where a runner
 * takes people's own AI accounts, its menu holds whether members may use theirs there.
 */
export function TeamRunners({ team, session, change }: {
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
  const registerButton = useRef<HTMLButtonElement>(null);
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
    <SettingsSubsection
      title="Runners"
      action={manages ? (
        <button ref={registerButton} type="button" className="outline-button button--sm" data-setup-step="runner"
          disabled={busy && !steps.state('register').busy} aria-busy={steps.state('register').busy || undefined}
          onClick={() => void act(async (client) => setRegistration(await client.registerRunner(organizationId)), 'register')}>
          <Plus size={13} aria-hidden="true" />
          Register runner
        </button>
      ) : undefined}
    >
      {team.runners.length === 0 && tokens.length === 0 ? <p className="tm-settings__empty">No runners</p> : (
        <div className="tm-table tm-team-table">
          <table>
            <colgroup>
              <col />
              <col className="tm-team-table__state" />
              {manages ? <col className="tm-team-table__actions" /> : null}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Runner</th>
                <th scope="col">State</th>
                {manages ? <th scope="col"><span className="tm-visually-hidden">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {team.runners.map((runner) => {
                // Away is something an owner or admin may act on: the waiting ink, for them alone.
                const away = manages && runner.state !== 'ONLINE';
                const facts = session.teamRunners.find((candidate) => candidate.hostId === runner.hostId)?.connections;
                const kept = facts ? facts.membersOwnAccounts !== false : undefined;
                const answer = answered[runner.hostId];
                // The runner's answer stands only while its facts still say what they said before it.
                const allowed = answer && answer.was === kept ? answer.allowed : kept;
                const members = manages && runner.state === 'ONLINE' && takesOwnAccounts(facts) && allowed !== undefined ? [{
                  label: RUNNER_CONNECTION_WORDS.membersOwnAccounts,
                  pressed: allowed,
                  onSelect: () => void allowMembers(runner.hostId, !allowed, kept === true, facts?.personalKeys)
                }] : [];
                return (
                  <tr key={runner.hostId} className={manages ? undefined : 'tm-table__row--static'}>
                    <td>
                      <span className="tm-team-person tm-team-person--plain">
                        <span className="tm-table__primary">{runner.name}</span>
                      </span>
                    </td>
                    <td><span className={away ? 'tm-team-word tm-team-word--waiting' : 'tm-team-word'}>{runnerStateWords(runner)}</span></td>
                    {manages ? (
                      <td className="tm-table__actions">
                        <ActionMenu className="tm-table__menu" label={`Actions for ${runner.name}`} tooltip="More actions" side="bottom"
                          trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                          items={[...members, { label: 'Revoke runner…', danger: true, separated: members.length > 0, onSelect: () => setRevoking(runner) }]} />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
              {tokens.map((token) => {
                const maker = token.createdBy ? personName(token.createdBy) : 'a former member';
                return (
                  <tr key={token.id}>
                    <td>
                      <span className="tm-team-person tm-team-person--plain">
                        <span className="tm-table__primary">Registration token</span>
                        <span className="tm-team-person__sub">Made by {maker}</span>
                      </span>
                    </td>
                    <td><span className="tm-team-word">Expires {clockOrDay(token.expiresAt)?.text ?? ''}</span></td>
                    <td className="tm-table__actions">
                      <ActionMenu className="tm-table__menu" label={`Actions for the token ${maker} made`} tooltip="More actions" side="bottom"
                        trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                        items={[{ label: 'Withdraw token', danger: true, onSelect: () => void act((client) => client.withdrawRunnerToken(organizationId, token.id), 'withdraw') }]} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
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
    </SettingsSubsection>
  );
}

/** The token, shown once. */
function RegistrationDialog({ registration, returnFocus, onClose }: {
  registration: RunnerRegistration;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, initialFocusRef: doneRef, fallbackReturnFocusRef: returnFocus, busy: false, onClose });
  const until = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(registration.expiresAt));
  return (
    <div ref={dialogRef} {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <div className="tm-modal__scrim" onClick={onClose} />
      <div className="tm-modal__panel tm-team-registration">
        <h3 id={titleId}>Register a runner</h3>
        <p>The token registers one runner until {until} and is shown only now.</p>
        <div className="tm-team-registration__well">
          <span>Token</span>
          <code>{registration.token}</code>
          <CopyIconButton value={registration.token} label="Copy token" size={13} className="tm-iconbtn tm-team-registration__copy" />
        </div>
        <div className="tm-modal__actions">
          <button ref={doneRef} type="button" className="primary-button" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
