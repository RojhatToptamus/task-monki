import { MoreHorizontal, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Repository } from '../../shared/contracts';
import { abbreviateHomePath } from '../model/repositories';
import { repositoryRows, rowOwnerNote, type RepositoryRow } from '../model/repositoryRows';
import { GitHostRow } from './GitHostRow';
import { useGitHostLinks } from './gitHostLinks';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { SettingsDisclosureRow, SettingsPane, SettingsSubsection } from './SettingsPane';

export interface RepositorySettingsActions {
  addingRepository: boolean;
  revealLabel: string;
  /** Adds a folder the person chooses by hand; a failure says so itself. */
  onAddRepository(): Promise<void>;
  onRefreshRepository(repositoryId: string): Promise<void>;
  onReconnectRepository(repositoryId: string): Promise<void>;
  onDisconnectRepository(repositoryId: string): Promise<void>;
  onRevealRepository(repositoryId: string): Promise<void>;
}

/** A record that needs saying in its row's state: a folder gone, not a repository, or disconnected. */
const CONDITION: Partial<Record<Repository['status'], { label: string; tone?: 'blocked' }>> = {
  MISSING: { label: 'Missing', tone: 'blocked' },
  INVALID: { label: 'Not a Git repository', tone: 'blocked' },
  DISCONNECTED: { label: 'Disconnected' }
};

/**
 * Settings › Repositories on this computer: each of the person's teams' sections, then the folders
 * added by hand, one row each, which opens to its folder and tasks. Then the Git hosts, a row each.
 * New task remembers the repository used last, so nothing here chooses a default.
 */
export function RepositorySettings({
  repositories,
  taskCounts,
  teamSections,
  addingRepository,
  onAddRepository,
  ...actions
}: RepositorySettingsActions & {
  /** This computer's records. */
  repositories: readonly Repository[];
  taskCounts: ReadonlyMap<string, number>;
  /** Each team's section, above This computer's. */
  teamSections?: ReactNode;
}) {
  const links = useGitHostLinks();
  // This computer's own; a team's are its section's.
  const own = <RepositoryList rows={repositoryRows({ repositories })} taskCounts={taskCounts} {...actions} />;
  const hosts = links ? (
    <SettingsSubsection title="Hosts">
      <div className="tm-settings__list">
        <GitHostRow provider="GITHUB" links={links} />
        <GitHostRow provider="GITLAB" links={links} />
      </div>
    </SettingsSubsection>
  ) : null;
  const addFolder = (
    <button type="button" className="outline-button button--sm" disabled={addingRepository} onClick={() => void onAddRepository()}>
      <Plus size={13} aria-hidden="true" />
      Add folder
    </button>
  );
  return (
    <SettingsPane id="repositories" title="Repositories" action={addFolder}>
      {teamSections ? <>{teamSections}<SettingsSubsection title="This computer">{own}</SettingsSubsection></> : own}
      {hosts}
    </SettingsPane>
  );
}

type RowActions = Omit<RepositorySettingsActions, 'addingRepository' | 'onAddRepository'>;

/** Each row's menu: its folder's steps. */
function rowActions(repository: Repository, actions: RowActions): ActionMenuItem[] {
  const available = repository.status === 'AVAILABLE';
  return [
    ...(!available ? [{ label: 'Reconnect…', onSelect: () => void actions.onReconnectRepository(repository.id) }] : []),
    ...(repository.status !== 'DISCONNECTED' ? [{ label: 'Check again', onSelect: () => void actions.onRefreshRepository(repository.id) }] : []),
    ...(available ? [{ label: actions.revealLabel, onSelect: () => void actions.onRevealRepository(repository.id) }] : []),
    ...(repository.status !== 'DISCONNECTED'
      ? [{ label: 'Disconnect', danger: true, separated: true, onSelect: () => void actions.onDisconnectRepository(repository.id) }]
      : [])
  ];
}

/** This computer's repositories, a row each: whose it is at the right, and open, its folder, its tasks and its steps. */
function RepositoryList({ rows, taskCounts, ...actions }: RowActions & {
  rows: readonly RepositoryRow[];
  taskCounts: ReadonlyMap<string, number>;
}) {
  const [open, setOpen] = useState<string>();
  if (rows.length === 0) return <p className="tm-settings__empty">No repositories</p>;
  return (
    <div className="tm-settings__list">
      {rows.map((row) => {
        const { repository } = row.local!;
        const tasks = taskCounts.get(repository.id) ?? 0;
        const condition = CONDITION[repository.status];
        return (
          <SettingsDisclosureRow key={row.key} name={row.name} label={row.name} state={condition?.label ?? rowOwnerNote(row, { oneTeam: false }) ?? row.owner}
            tone={condition?.tone} open={open === row.key} onToggle={() => setOpen((shown) => (shown === row.key ? undefined : row.key))}>
            <div className="tm-settings__open-line">
              <span className="tm-settings__path" dir="ltr" title={repository.path}>{abbreviateHomePath(repository.path)}</span>
              <p className="tm-settings__line">
                {tasks === 1 ? '1 task' : `${tasks} tasks`}
              </p>
              <div className="tm-settings__steps">
                <ActionMenu className="tm-settings__more" label={`Actions for ${row.name}`} tooltip="More actions" side="bottom"
                  trigger={<MoreHorizontal size={16} aria-hidden="true" />} items={rowActions(repository, actions)} />
              </div>
            </div>
          </SettingsDisclosureRow>
        );
      })}
    </div>
  );
}
