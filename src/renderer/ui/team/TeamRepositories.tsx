import { MoreHorizontal } from 'lucide-react';
import { useRef, useState } from 'react';
import type { TeamRepository } from '../../../shared/teamAdmin';
import type { HubClient, TeamMembership } from '../../api/hubClient';
import { gitHubInstallationPageToOpen } from '../../model/gitHostLink';
import { teamLabel } from '../../model/teamAdmin';
import { emptyRepositoriesNote, type TeamRepositoryList } from '../../model/teamRepositories';
import { ActionMenu } from '../ActionMenu';
import { SettingsSubsection } from '../SettingsPane';
import { Chip } from '../StatusBadge';
import { useReadAgainOnReturn } from '../useReadAgainOnReturn';
import { RepositorySetupSheet } from './RepositorySetupSheet';
import type { TeamRepositoryLists } from './useTeamRepositories';
import { Presence } from '../presence';

/** The repository whose setup sheet is open, its team, and the menu that opened it. */
interface OpenSetup {
  organizationId: string;
  repository: TeamRepository;
  canEdit: boolean;
  trigger: HTMLElement | null;
}

/**
 * Settings › Repositories for each of the person's teams: the repositories its GitHub
 * installation covers that they reach on GitHub, Read only where GitHub lets them not push, Setup
 * where the team saved any, or why there are none. Owners and admins choose them on GitHub's own
 * page for the installation, in a new tab or the system browser; coming back, Task Monki reads that
 * team's list from GitHub again. Each row's menu opens its setup, which owners and admins edit and
 * members read; closing it reads the lists again. The pane reads the lists once, for these sections
 * and for This computer's rows.
 */
export function TeamRepositorySections({ client, teams, read }: { client: HubClient; teams: readonly TeamMembership[]; read: TeamRepositoryLists }) {
  const { lists, error, reload } = read;
  const [setup, setSetup] = useState<OpenSetup>();
  // The teams whose repositories the person went to choose, read from GitHub again on their return.
  const chosen = useRef(new Set<string>());
  const readAgain = useReadAgainOnReturn(() => {
    reload([...chosen.current]);
    chosen.current.clear();
  });
  return <>
    {teams.map((team) => {
      const list = lists?.find((candidate) => candidate.organizationId === team.organizationId);
      const canEdit = team.role !== 'member';
      const page = canEdit ? gitHubInstallationPageToOpen(list?.choose) : undefined;
      return (
        <SettingsSubsection key={team.organizationId} title={teamLabel(team)} action={page ? (
          <button type="button" className="outline-button button--sm" onClick={() => {
            chosen.current.add(team.organizationId);
            readAgain();
            window.open(page, '_blank', 'noopener,noreferrer');
          }}>Choose repositories</button>
        ) : undefined}>
          {list ? <TeamRepositoryTable list={list} canEdit={canEdit}
            onSetup={(repository, trigger) => setSetup({ organizationId: team.organizationId, repository, canEdit, trigger })} />
            : error ? <p className="tm-settings__empty">{error}</p> : null}
        </SettingsSubsection>
      );
    })}
    <Presence>{setup ? (
      <RepositorySetupSheet client={client} organizationId={setup.organizationId} repository={setup.repository} canEdit={setup.canEdit}
        returnFocus={setup.trigger}
        onClose={() => {
          setSetup(undefined);
          // The row says Setup from the team's list: read it again for what was saved or removed.
          reload();
        }} />
    ) : null}</Presence>
  </>;
}

/** One team's rows, or why it has none, in New task's words. */
function TeamRepositoryTable({ list, canEdit, onSetup }: {
  list: TeamRepositoryList;
  canEdit: boolean;
  onSetup(repository: TeamRepository, trigger: HTMLElement | null): void;
}) {
  // Each row's menu cell, so that closing the sheet returns focus to the menu that opened it.
  const menus = useRef(new Map<string, HTMLElement>());
  if (list.repositories.length === 0) return <p className="tm-settings__empty">{emptyRepositoriesNote([list], () => false).words}</p>;
  return (
    <div className="tm-table">
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Owner</th>
            <th scope="col"><span className="tm-table__status">Status</span></th>
            <th scope="col"><span className="tm-visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {list.repositories.map((repository) => (
            <tr key={repository.id}>
              <td className="tm-table__primary">
                {repository.name}
                {repository.setup ? <span className="tm-table__quiet tm-table__aside">Setup</span> : null}
              </td>
              <td>{repository.owner}</td>
              {/* As This computer's rows: only a repository that needs saying carries a chip. */}
              <td>{repository.canPush ? <span className="tm-table__quiet">Ready</span> : <Chip tone="neutral" label="Read only" />}</td>
              <td className="tm-table__actions" ref={(cell) => { if (cell) menus.current.set(repository.id, cell); else menus.current.delete(repository.id); }}>
                <ActionMenu
                  className="tm-table__menu"
                  label={`Actions for ${repository.name}`}
                  tooltip="More actions"
                  side="bottom"
                  trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                  items={[{
                    label: canEdit ? 'Edit setup' : 'Setup',
                    onSelect: () => onSetup(repository, menus.current.get(repository.id)?.querySelector('button') ?? null)
                  }]}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
