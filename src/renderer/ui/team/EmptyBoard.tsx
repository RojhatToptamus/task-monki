import { setupOpen } from '../../model/teamSetup';
import type { HubSession } from './useHubSession';
import { useTeamAdmin } from './useTeamAdmin';
import { useManagedTeamRepositories, useTeamSetup } from './useTeamSetup';

/**
 * The board with no task in any lane: one fact (DESIGN.md 5, empty surfaces). New task is the
 * title bar's. An owner or admin of a team the operator set up, while its setup has a row left,
 * reads that instead, with its one step: the team's section.
 */
export function EmptyBoard({ session, onSetUp }: {
  session?: HubSession;
  onSetUp(organizationId: string): void;
}) {
  const managed = session?.member?.memberships.find((membership) => membership.role !== 'member' && !membership.teamOfOne);
  const admin = useTeamAdmin(managed ? session : undefined);
  const team = admin?.teams.find((candidate) => candidate.organizationId === managed?.organizationId);
  const repositories = useManagedTeamRepositories(session, team);
  const setup = useTeamSetup(session, team, repositories.lists?.[0]);
  if (team && setupOpen(setup)) {
    return (
      <div className="tm-board__empty">
        <p>{team.organizationName} is not set up</p>
        <button type="button" className="outline-button button--sm" onClick={() => onSetUp(team.organizationId)}>Set up</button>
      </div>
    );
  }
  // Until the team is read, an owner's board says nothing rather than a line it may take back.
  if (managed && !admin) return null;
  return <div className="tm-board__empty"><p>No tasks</p></div>;
}
