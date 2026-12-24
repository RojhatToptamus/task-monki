import { MoreHorizontal, Plus } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { MONTHLY_LIMIT_MAX_USD, type InvitationRequest, type TeamInvitationEntry, type TeamMemberEntry, type TeamRole, type TeamView } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { personName } from '../../model/formatting';
import {
  accessOf, invitationExpired, managerWatches, memberControls, rightsOf, ROLE_LABELS, TEAM_ACCESS, wheelRecipients, type TeamAccess
} from '../../model/teamAdmin';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { Avatar } from '../Avatar';
import { ConfirmDialog } from '../ConfirmDialog';
import { useDialogFocusBoundary } from '../dialogFocus';
import { Presence, usePresenceProps } from '../presence';
import { SettingsSubsection } from '../SettingsPane';
import { ActionButton, ActionError, useAction } from '../useAction';

const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const INVITED_ROLES = ['member', 'admin'] as const;

/**
 * One team's people, with the invitations still open among them: who each is, their role,
 * and their access as one word of three. Owners and admins invite, set access and roles, remove
 * people, and send invitations again or withdraw them; a member reads the same table.
 */
export function TeamPeople({ team, personId, change }: {
  team: TeamView;
  personId: string;
  change(work: (client: HubClient) => Promise<unknown>): Promise<void>;
}) {
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<TeamMemberEntry>();
  const [handTo, setHandTo] = useState('');
  const [makingOwner, setMakingOwner] = useState<TeamMemberEntry>();
  const [limiting, setLimiting] = useState<TeamMemberEntry>();
  const [error, setError] = useState<string>();
  const organizationId = team.organizationId;
  const act = (work: (client: HubClient) => Promise<unknown>) => {
    setError(undefined);
    void change(work).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'That did not work.'));
  };
  const memberItems = (member: TeamMemberEntry): ActionMenuItem[] => {
    const controls = memberControls(team, member, personId);
    const access = accessOf(member);
    return [
      // One choice of three: the hub keeps the two rights, set together here.
      ...(controls.rights ? TEAM_ACCESS.map((word): ActionMenuItem => ({
        label: word, pressed: word === access,
        onSelect: () => { if (word !== access) act((client) => client.changeMember(organizationId, member.memberId, rightsOf(word))); }
      })) : []),
      ...(controls.role ? [{
        label: member.role === 'admin' ? 'Make member' : 'Make admin', separated: true,
        onSelect: () => act((client) => client.changeMember(organizationId, member.memberId, { role: member.role === 'admin' ? 'member' : 'admin' }))
      }] : []),
      // Their turns on the team's AI key stop at it each month; whose rights an admin sets, they set this too.
      ...(controls.rights ? [{ label: 'Monthly limit…', separated: true, onSelect: () => setLimiting(member) }] : []),
      ...(controls.makeOwner ? [{ label: 'Make owner…', separated: true, onSelect: () => setMakingOwner(member) }] : []),
      ...(controls.remove ? [{ label: 'Remove from team…', danger: true, separated: true, onSelect: () => { setHandTo(''); setRemoving(member); } }] : [])
    ];
  };
  const invitationItems = (invitation: TeamInvitationEntry): ActionMenuItem[] => [
    { label: 'Send again', onSelect: () => act((client) => client.resendInvitation(organizationId, invitation.email)) },
    { label: 'Withdraw invitation', danger: true, separated: true, onSelect: () => act((client) => client.withdrawInvitation(organizationId, invitation.email)) }
  ];
  const manages = team.role !== 'member';
  const watches = managerWatches(team, personId);
  return (<>
    <SettingsSubsection
      title="People"
      action={manages ? (
        <button type="button" className="outline-button button--sm" data-setup-step="people" onClick={() => setInviting(true)}>
          <Plus size={13} aria-hidden="true" />
          Invite
        </button>
      ) : undefined}
    >
      <div className="tm-table tm-team-table">
        <table>
          <colgroup>
            <col />
            <col className="tm-team-table__role" />
            <col className="tm-team-table__access" />
            {manages ? <col className="tm-team-table__actions" /> : null}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Role</th>
              <th scope="col">Access</th>
              {manages ? <th scope="col"><span className="tm-visually-hidden">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {team.members.map((member) => {
              const items = memberItems(member);
              // An owner or admin who watches reads it in the waiting ink: they owe themself a step.
              const waiting = watches && member.personId === personId;
              return (
                <tr key={member.memberId} className={items.length ? undefined : 'tm-table__row--static'}>
                  <td>
                    <span className="tm-team-person">
                      <Avatar name={member.name} />
                      <span className="tm-table__primary" title={member.name}>{member.personId === personId ? 'You' : personName(member.name)}</span>
                      <span className="tm-team-person__sub" title={member.email}>{member.email}</span>
                    </span>
                  </td>
                  <td>{ROLE_LABELS[member.role]}</td>
                  <td><span className={waiting ? 'tm-team-word tm-team-word--waiting' : 'tm-team-word'}>{accessOf(member)}</span></td>
                  {manages ? (
                    <td className="tm-table__actions">
                      {items.length ? (
                        <ActionMenu className="tm-table__menu" label={`Actions for ${personName(member.name)}`} tooltip="More actions" side="bottom"
                          selection="single" choices="Access" trigger={<MoreHorizontal size={16} aria-hidden="true" />} items={items}
                          {...(member.personId !== personId ? { note: 'Less access applies at once.' } : {})} />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
            {team.invitations.map((invitation) => {
              const expired = invitationExpired(invitation.expiresAt);
              return (
                <tr key={invitation.email}>
                  <td>
                    <span className="tm-team-person">
                      <Avatar name={undefined} />
                      <span className="tm-table__primary" title={invitation.email}>{invitation.email}</span>
                      {/* Waiting for the invitee is no step of the reader's; an expired one waits on them to send it again. */}
                      <span className={expired ? 'tm-team-person__sub tm-team-person__sub--waiting' : 'tm-team-person__sub'}>
                        {expired ? 'Invitation expired' : `Invited, expires ${DAY.format(new Date(invitation.expiresAt))}`}
                      </span>
                    </span>
                  </td>
                  <td>{ROLE_LABELS[invitation.role]}</td>
                  <td><span className="tm-team-word">{accessOf(invitation)}</span></td>
                  {manages ? (
                    <td className="tm-table__actions">
                      <ActionMenu className="tm-table__menu" label={`Actions for ${invitation.email}`} tooltip="More actions" side="bottom"
                        trigger={<MoreHorizontal size={16} aria-hidden="true" />} items={invitationItems(invitation)} />
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
    </SettingsSubsection>
    <Presence>{inviting ? (
      <InviteDialog
        teamName={team.organizationName}
        onClose={() => setInviting(false)}
        onInvite={async (invitation) => {
          await change((client) => client.invite(organizationId, invitation));
          setInviting(false);
        }}
      />
    ) : null}</Presence>
    <Presence>{removing ? (
      <ConfirmDialog
        title={`Remove ${personName(removing.name)} from ${team.organizationName}?`}
        body="They lose access to its tasks at once. Their requests and notes stay."
        confirmLabel={`Remove ${personName(removing.name)}`}
        onCancel={() => setRemoving(undefined)}
        onConfirm={() => {
          setRemoving(undefined);
          act((client) => client.removeMember(organizationId, removing.memberId, handTo || undefined));
        }}
      >
        {/* The wheels they hold go to one person, or to whoever takes them. */}
        {removing.drives > 0 ? (
          <label className="field">
            <span>{`${personName(removing.name)} drives ${removing.drives} ${removing.drives === 1 ? 'task' : 'tasks'}. Hand ${removing.drives === 1 ? 'it' : 'them'} to`}</span>
            <select className="tm-settings__select" value={handTo} onChange={(event) => setHandTo(event.target.value)}>
              <option value="">No one</option>
              {wheelRecipients(team, removing).map((member) => (
                <option key={member.memberId} value={member.memberId}>{member.personId === personId ? 'You' : personName(member.name)}</option>
              ))}
            </select>
          </label>
        ) : null}
      </ConfirmDialog>
    ) : null}</Presence>
    <Presence>{limiting ? (
      <LimitDialog
        name={limiting.personId === personId ? 'yourself' : personName(limiting.name)}
        limit={limiting.monthlyLimitUsd ?? null}
        onClose={() => setLimiting(undefined)}
        onSave={async (monthlyLimitUsd) => {
          await change((client) => client.changeMember(organizationId, limiting.memberId, { monthlyLimitUsd }));
          setLimiting(undefined);
        }}
      />
    ) : null}</Presence>
    <Presence>{makingOwner ? (
      <ConfirmDialog
        title={`Make ${personName(makingOwner.name)} the owner of ${team.organizationName}?`}
        body={`You become an admin. Only ${personName(makingOwner.name)} can give ownership back.`}
        confirmLabel={`Make ${personName(makingOwner.name)} owner`}
        onCancel={() => setMakingOwner(undefined)}
        onConfirm={() => {
          setMakingOwner(undefined);
          act((client) => client.transferOwnership(organizationId, makingOwner.memberId));
        }}
      />
    ) : null}</Presence>
  </>);
}

/** Who to invite, as what, and with which access; the hub emails them. */
function InviteDialog({ teamName, onClose, onInvite }: {
  teamName: string;
  onClose(): void;
  onInvite(invitation: InvitationRequest): Promise<void>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Exclude<TeamRole, 'owner'>>('member');
  // Driving is granted on purpose: an invitation left as it opens reads the repository only.
  const [access, setAccess] = useState<TeamAccess>('Read');
  const invite = useAction();
  const busy = Boolean(invite.running);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, initialFocusRef: emailRef, busy, onClose });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (email.trim()) void invite.run(() => onInvite({ email: email.trim(), role, ...rightsOf(access) }));
  };
  return (
    <div ref={dialogRef} {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <div className="tm-modal__scrim" onClick={busy ? undefined : onClose} />
      <form className="tm-modal__panel tm-team-form" onSubmit={submit}>
        <h3 id={titleId}>Invite to {teamName}</h3>
        <label className="field">
          <span>Email</span>
          <input ref={emailRef} type="email" value={email} maxLength={254} disabled={busy} autoComplete="off" spellCheck={false}
            onChange={(event) => setEmail(event.target.value)} />
        </label>
        <Choice<Exclude<TeamRole, 'owner'>> label="Role" values={INVITED_ROLES} chosen={role} name={(value) => ROLE_LABELS[value]} disabled={busy} onChoose={setRole} />
        <Choice<TeamAccess> label="Access" values={TEAM_ACCESS} chosen={access} name={(value) => value} disabled={busy} onChoose={setAccess} />
        <ActionError error={invite.error} className="tm-modal__error" />
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={busy} onClick={onClose}>Cancel</button>
          <ActionButton action={invite} type="submit" className="primary-button" label="Send invitation" busyLabel="Sending…" disabled={!email.trim()} />
        </div>
      </form>
    </div>
  );
}

/**
 * A member's monthly limit on the team's AI keys, in whole dollars. Empty is no limit. At it,
 * their next turn on the team's key is refused; a turn already running finishes.
 */
function LimitDialog({ name, limit, onClose, onSave }: {
  name: string;
  limit: number | null;
  onClose(): void;
  onSave(monthlyLimitUsd: number | null): Promise<void>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const helpId = useId();
  const [value, setValue] = useState(limit === null ? '' : String(limit));
  const save = useAction();
  const busy = Boolean(save.running);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef, initialFocusRef: inputRef, busy, onClose });
  const usd = value.trim() === '' ? null : Number(value);
  const valid = usd === null || (Number.isSafeInteger(usd) && usd >= 1 && usd <= MONTHLY_LIMIT_MAX_USD);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) void save.run(() => onSave(usd));
  };
  return (
    <div ref={dialogRef} {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <div className="tm-modal__scrim" onClick={busy ? undefined : onClose} />
      <form className="tm-modal__panel tm-team-form" onSubmit={submit}>
        <h3 id={titleId}>Monthly limit for {name}</h3>
        <label className="field">
          <span>US dollars a month</span>
          <input ref={inputRef} type="number" inputMode="numeric" min={1} max={MONTHLY_LIMIT_MAX_USD} step={1} value={value} placeholder="No limit"
            disabled={busy} aria-describedby={helpId} aria-invalid={!valid} onChange={(event) => setValue(event.target.value)} />
          <small id={helpId}>Turns on the team&apos;s AI key stop at this amount until next month. Leave it empty for no limit.</small>
        </label>
        <ActionError error={save.error} className="tm-modal__error" />
        <div className="tm-modal__actions">
          <button type="button" className="outline-button" disabled={busy} onClick={onClose}>Cancel</button>
          <ActionButton action={save} type="submit" className="primary-button" label="Save" busyLabel="Saving…" disabled={!valid} />
        </div>
      </form>
    </div>
  );
}

/** One of a few values, as the shared segmented control under its label. */
function Choice<T extends string>({ label, values, chosen, name, disabled, onChoose }: {
  label: string;
  values: readonly T[];
  chosen: T;
  name(value: T): string;
  disabled: boolean;
  onChoose(value: T): void;
}) {
  const labelId = useId();
  return (
    <div className="field">
      <span id={labelId}>{label}</span>
      <div className="segmented" role="group" aria-labelledby={labelId}>
        {values.map((value) => (
          <button key={value} type="button" className="segmented__btn" aria-pressed={chosen === value} disabled={disabled}
            onClick={() => onChoose(value)}>{name(value)}</button>
        ))}
      </div>
    </div>
  );
}
