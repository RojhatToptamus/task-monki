import { useId } from 'react';
import type {
  ExternalToolStatusReport,
  Repository
} from '../../shared/contracts';
import { abbreviateHomePath, type RepositorySetupState } from '../model/repositories';
import { toolFact, type SettingFact } from '../model/toolFacts';
import { GitInstall } from './GitInstall';
import { SettingsRow, SettingsSubsection } from './SettingsPane';
import { Bone } from '../parts/Skeleton';
import { AgentRows, agentRowId, useOpenRow, type ThisComputerAgents } from './AgentsSettings';
import { ActionButton } from '../parts/Button';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { StateWord, StatusGlyph } from '../parts/State';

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
  const installGit = useAction();
  const checking = recheck.state().pending;
  const loading = state === 'loading';
  const git = externalToolStatus?.tools.git;
  const gitFact = checking ? CHECKING : toolFact(git);
  const canFinish = !loading && git?.status === 'ok' && !recheck.running;
  const repository = repositories[0];

  return (
    <div className="tm-setup tm-flow">
      <SettingsSubsection title="This computer" action={(
        <ActionButton action={recheck} className="outline-button button--sm" label="Recheck" busyLabel="Checking…"
          onRun={() => Promise.all([onRefreshExternalTools(), onRefreshAgentRuntimes()])} />
      )}>
        <div className="tm-settings__list">
          <SettingsRow label="Repository">
            <div className="tm-settings__steps">
              {repository
                ? <span className="tm-settings__path" dir="ltr" title={repository.path}>{abbreviateHomePath(repository.path)}</span>
                : <StateWord>No repository</StateWord>}
              <button type="button" className="outline-button" disabled={addingRepository} onClick={() => void onAddRepository()}>Choose folder</button>
            </div>
          </SettingsRow>
          <SettingsRow label="Git">
            <div className="tm-settings__steps">
              <Fact id={gitId} fact={gitFact} />
              {git?.install && !checking ? <GitInstall install={git.install} action={installGit} onInstall={onInstallGit} /> : null}
            </div>
          </SettingsRow>
        </div>
        <ActionError error={recheck.error} />
        <ActionError error={installGit.error} />
      </SettingsSubsection>
      <SettingsSubsection title="Agents">
        <AgentRows local={agents} rows={rows} />
      </SettingsSubsection>
      <ActionError error={finish.error} />
      <div className="tm-setup__foot">
        <ActionButton action={finish} className="primary-button" label="Finish setup" busyLabel="Finishing…" disabled={!canFinish}
          {...(git && git.status !== 'ok' ? { 'aria-describedby': gitId } : {})} onRun={onFinishSetup} />
      </div>
    </div>
  );
}

const CHECKING: SettingFact = { text: 'Checking…', blocked: false };

/** A row's state in its ink, blocked when it keeps tasks from starting, with a check once it is ready. */
function Fact({ id, fact }: { id?: string; fact?: SettingFact | undefined }) {
  if (!fact) return <StateWord><Bone size="short" /></StateWord>;
  // A fact that is being read again is no check.
  const ready = !fact.blocked && fact.text !== CHECKING.text;
  return (
    <>
      <StateWord id={id} title={fact.title} tone={fact.blocked ? 'blocked' : undefined}>{fact.text}</StateWord>
      {ready ? <StatusGlyph kind="verified" /> : null}
    </>
  );
}
