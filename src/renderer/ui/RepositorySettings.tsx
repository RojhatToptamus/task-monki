import { useState, type ReactNode } from 'react';
import type { Repository } from '../../shared/contracts';
import { abbreviateHomePath } from '../model/repositories';
import { repositoryRows, rowOwnerNote, type RepositoryRow } from '../model/repositoryRows';
import { GitHostRow } from './GitHostRow';
import { useGitHostLinks } from './gitHostLinks';
import { Button } from '../parts/Button';
import { Menu, type MenuItem } from '../parts/Menu';
import { Empty } from '../parts/Empty';
import { Line } from '../parts/Line';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { State } from '../parts/State';
import { Text } from '../parts/Text';
import { SettingsList, settingTone } from './settingsList';
import { WorktreeSetupDialog } from './WorktreeSetupDialog';
import { Presence } from '../parts/presence';
import { pluralize } from '../model/formatting';

export interface RepositorySettingsActions {
  addingRepository: boolean;
  /** Absent where its folders are on another computer. */
  revealLabel?: string;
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
 * Settings › Projects on this computer: each of the person's teams' sections, then the folders
 * added by hand, one row each, which opens to its folder and tasks. Then the Git hosts, a row each.
 * New task remembers the repository used last, so nothing here chooses a default.
 */
export function RepositorySettings({
  name,
  server,
  repositories,
  taskCounts,
  teamSections,
  addingRepository,
  onAddRepository,
  ...actions
}: RepositorySettingsActions & {
  /** The computer's. */
  name: string;
  /** It is a person's server, which reaches GitHub alone. */
  server?: boolean | undefined;
  /** Its records. */
  repositories: readonly Repository[];
  taskCounts: ReadonlyMap<string, number>;
  /** Each team's section, above This computer's. */
  teamSections?: ReactNode;
}) {
  const links = useGitHostLinks();
  // This computer's own; a team's are its section's.
  const own = <RepositoryList rows={repositoryRows({ repositories })} taskCounts={taskCounts} {...actions} />;
  const hosts = links ? (
    <Section title="Hosts">
      <SettingsList>
        <GitHostRow provider="GITHUB" links={links} />
        {server ? null : <GitHostRow provider="GITLAB" links={links} />}
      </SettingsList>
    </Section>
  ) : null;
  const addFolder = (
    <Button icon="plus" disabled={addingRepository} onPress={() => void onAddRepository()}>{server ? 'Add project' : 'Add folder'}</Button>
  );
  return (
    <Section title="Projects" steps={addFolder}>
      {teamSections ? <>{teamSections}<Section title={name}>{own}</Section></> : own}
      {hosts}
    </Section>
  );
}

type RowActions = Omit<RepositorySettingsActions, 'addingRepository' | 'onAddRepository'>;

/** Each row's menu: its folder's steps. */
function rowActions(repository: Repository, actions: RowActions): MenuItem[] {
  const available = repository.status === 'AVAILABLE';
  return [
    ...(!available ? [{ label: 'Reconnect…', onSelect: () => void actions.onReconnectRepository(repository.id) }] : []),
    ...(repository.status !== 'DISCONNECTED' ? [{ label: 'Check again', onSelect: () => void actions.onRefreshRepository(repository.id) }] : []),
    ...(available && actions.revealLabel ? [{ label: actions.revealLabel, onSelect: () => void actions.onRevealRepository(repository.id) }] : []),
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
  if (rows.length === 0) return <Empty>No projects</Empty>;
  return (
    <SettingsList>
      {rows.map((row) => {
        const { repository } = row.local!;
        const tasks = taskCounts.get(repository.id) ?? 0;
        const condition = CONDITION[repository.status];
        return (
          <Row key={row.key} group={row.name} name={row.name} opens={open === row.key} onPress={() => setOpen((shown) => (shown === row.key ? undefined : row.key))}
            end={<State tone={settingTone(condition?.tone)}>{condition?.label ?? rowOwnerNote(row, { oneTeam: false }) ?? row.owner}</State>}>
            <Line end={<Menu label={`Actions for ${row.name}`} tooltip="More actions" side="bottom" items={rowActions(repository, actions)} />}>
              <Text role="code" tone="quiet" lines={1} title={repository.path}>{abbreviateHomePath(repository.path)}</Text>
              <Text role="note">{tasks === 1 ? '1 task' : `${tasks} tasks`}</Text>
            </Line>
            {repository.status === 'AVAILABLE' ? <SetupLine repository={repository} /> : null}
          </Row>
        );
      })}
    </SettingsList>
  );
}

/** What prepares each new worktree of the repository, and the step that changes it. */
function SetupLine({ repository }: { repository: Repository }) {
  const [editing, setEditing] = useState(false);
  const { files = [], command = '' } = repository.worktreeSetup ?? {};
  const copies = files.length ? pluralize(files.length, 'file') : undefined;
  return (
    <Line end={<Button onPress={() => setEditing(true)}>{copies || command ? 'Edit setup' : 'Add setup'}</Button>}>
      <Text>New worktrees</Text>
      <Text role="note" lines={1}>{copies ?? (command ? null : 'Nothing is copied or run')}{copies && command ? ', then ' : null}{command ? <Text role="code">{command}</Text> : null}</Text>
      <Presence>{editing ? <WorktreeSetupDialog repository={repository} onClose={() => setEditing(false)} /> : null}</Presence>
    </Line>
  );
}
