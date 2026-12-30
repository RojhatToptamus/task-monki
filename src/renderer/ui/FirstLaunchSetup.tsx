import { useId } from 'react';
import type {
  ExternalToolStatusReport,
  Repository
} from '../../shared/contracts';
import { abbreviateHomePath, type RepositorySetupState } from '../model/repositories';
import { toolFact, type SettingFact } from '../model/toolFacts';
import { GitInstall } from './GitInstall';
import { Button } from '../parts/Button';
import { Bone } from '../parts/Skeleton';
import { AgentRows, agentRowId, useOpenRow, type ThisComputerAgents } from './AgentsSettings';
import { ActionError } from '../parts/Notice';
import { useCharacterReady } from '../parts/Character';
import { useAction } from '../parts/useAction';
import { IconButton } from '../parts/IconButton';
import { Line } from '../parts/Line';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { State } from '../parts/State';
import { Text } from '../parts/Text';
import { SettingsList } from './settingsList';


interface FirstLaunchSetupProps {
  state: RepositorySetupState;
  externalToolStatus?: ExternalToolStatusReport;
  /** This computer's agents, each connected or downloaded in its row. */
  agents: ThisComputerAgents;
  /** This computer's repository records: the first is the one its row names. */
  repositories: readonly Repository[];
  addingRepository: boolean;
  /** Adds a folder the person chooses; a failure says so itself. */
  onAddRepository(): Promise<void>;
  onFinishSetup(): Promise<void>;
  onInstallGit(): Promise<void>;
  onRefreshExternalTools(): Promise<void>;
  onRefreshAgentRuntimes(): Promise<void>;
}

/**
 * First launch: what coding tasks need on this computer, one list in Settings' rows (DESIGN.md 10),
 * and one step. Each row says its state once, with its one step: Repository and Choose folder, Git by
 * its version, and the agents as Settings › Agents has them, the default one's row open. Only Git holds
 * Finish setup, described by its row: a folder and an agent can come later, where New task asks for them.
 */
export function FirstLaunchSetup({
  state,
  externalToolStatus,
  agents,
  repositories,
  addingRepository,
  onAddRepository,
  onFinishSetup,
  onInstallGit,
  onRefreshExternalTools,
  onRefreshAgentRuntimes
}: FirstLaunchSetupProps) {
  const gitId = useId();
  const rows = useOpenRow(agentRowId(agents.settings.defaultRuntimeId));
  const recheck = useAction();
  const finish = useAction();
  // Finish setup leads to the main bot, whose first drawing takes a moment.
  useCharacterReady('main');
  const installGit = useAction();
  const checking = recheck.state().pending;
  const loading = state === 'loading';
  const git = externalToolStatus?.tools.git;
  const gitFact = checking ? CHECKING : toolFact(git);
  const canFinish = !loading && git?.status === 'ok' && !recheck.running;
  const repository = repositories[0];

  return <>
    <Section title={agents.facts.name} steps={(
      <IconButton icon="again" label="Recheck" busy={recheck.state().busy} onPress={() => void recheck.run(() => Promise.all([onRefreshExternalTools(), onRefreshAgentRuntimes()]))} />
    )}>
      <SettingsList>
        <Row name="Project" end={repository ? <Text role="code" tone="quiet" lines={1} title={repository.path}>{abbreviateHomePath(repository.path)}</Text> : <State>Not chosen</State>}
          steps={<Button disabled={addingRepository} onPress={() => void onAddRepository()}>{agents.facts.server ? 'Add project' : 'Choose folder'}</Button>} />
        <Row name="Git" end={<Fact id={gitId} fact={gitFact} />}
          steps={git?.install && !checking ? <GitInstall install={git.install} action={installGit} onInstall={onInstallGit} /> : null} />
      </SettingsList>
      <ActionError error={recheck.error} />
      <ActionError error={installGit.error} />
    </Section>
    <Section title="Agents">
      <AgentRows local={agents} rows={rows} />
    </Section>
    <Stack>
      <ActionError error={finish.error} />
      <Line end={<Button look="main" state={finish.state()} busy="Finishing…" describedBy={git && git.status !== 'ok' ? gitId : undefined} disabled={!canFinish} onPress={() => void finish.run(onFinishSetup)}>Finish setup</Button>} />
    </Stack>
  </>;
}

const CHECKING: SettingFact = { text: 'Checking…', blocked: false };

/** A row's state in its ink, blocked when it keeps tasks from starting, with a check once it is ready. */
function Fact({ id, fact }: { id?: string; fact?: SettingFact | undefined }) {
  if (!fact) return <State><Bone size="short" /></State>;
  // A fact that is being read again is no check.
  const ready = !fact.blocked && fact.text !== CHECKING.text;
  return <State {...(id ? { id } : {})} title={fact.title} tone={fact.blocked ? 'failed' : ready ? 'done' : 'quiet'} sign={ready}>{fact.text}</State>;
}
