import { useRef, useState } from 'react';
import type { TeamRepository } from '../../../shared/teamAdmin';
import type { HubClient, TeamMembership } from '../../api/hubClient';
import { gitHubInstallationPageToOpen } from '../../model/gitHostLink';
import { teamLabel } from '../../model/teamAdmin';
import { emptyRepositoriesNote, type TeamRepositoryList } from '../../model/teamRepositories';
import { Button } from '../../parts/Button';
import { Menu } from '../../parts/Menu';
import { useReadAgainOnReturn } from '../useReadAgainOnReturn';
import { RepositorySetupSheet } from './RepositorySetupSheet';
import type { TeamRepositoryLists } from './useTeamRepositories';
import { Presence } from '../../parts/presence';
import { Empty } from '../../parts/Empty';
import { Card } from '../../parts/Card';
import { Section } from '../../parts/Section';
import { State } from '../../parts/State';
import { Table } from '../../parts/Table';

/** The repository whose setup sheet is open, and its team. */
interface OpenSetup {
  organizationId: string;
  repository: TeamRepository;
  canEdit: boolean;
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
        <Section key={team.organizationId} title={teamLabel(team)} steps={page ? (
          <Button onPress={() => {
            chosen.current.add(team.organizationId);
            readAgain();
            window.open(page, '_blank', 'noopener,noreferrer');
          }}>Choose repositories</Button>
        ) : undefined}>
          {list ? <TeamRepositoryTable list={list} canEdit={canEdit}
            onSetup={(repository) => setSetup({ organizationId: team.organizationId, repository, canEdit })} />
            : error ? <Empty>{error}</Empty> : null}
        </Section>
      );
    })}
    <Presence>{setup ? (
      <RepositorySetupSheet client={client} organizationId={setup.organizationId} repository={setup.repository} canEdit={setup.canEdit}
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
  onSetup(repository: TeamRepository): void;
}) {
  if (list.repositories.length === 0) return <Empty>{emptyRepositoriesNote([list], () => false).words}</Empty>;
  return (
    <Card>
      <Table label="Repositories" columns={['Name', 'Owner', 'Status', { label: 'Actions', kind: 'steps' }]} rows={list.repositories.map((repository) => ({
        key: repository.id, note: repository.setup ? 'Setup' : undefined,
        // Only a repository that needs saying carries a state.
        cells: [repository.name, repository.owner, <State key="state">{repository.canPush ? 'Ready' : 'Read only'}</State>, (
          <Menu key="menu" label={`Actions for ${repository.name}`} tooltip="More actions" side="bottom"
            items={[{ label: canEdit ? 'Edit setup' : 'Setup', onSelect: () => onSetup(repository) }]} />
        )]
      }))} />
    </Card>
  );
}
