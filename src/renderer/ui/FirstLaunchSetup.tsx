import { NO_ACTIVE_SOURCES, runtimesOnActiveSources, type ActiveConnections } from '../model/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import { useId, useState } from 'react';
import type {
  AgentModel,
  AgentRuntimeState,
  ExternalToolStatusReport,
  Repository,
  TaskManagerAppSettings
} from '../../shared/contracts';
import type { HubAccount } from '../api/platform/platform';
import { abbreviateHomePath, type RepositorySetupState } from '../model/repositories';
import { runtimeFact } from '../model/runtimeReadiness';
import { toolFact, type SettingFact } from '../model/toolFacts';
import { SettingsRow, SettingsState, SettingsSubsection } from './SettingsPane';
import { selectSettingsModels } from './SettingsView';
import { ActionButton, ActionError, useAction } from './useAction';
import { StatusGlyph } from './StatusBadge';
import { TeamSignIn } from './team/TeamSignIn';
import { useOpenConnections } from './useConnections';

interface FirstLaunchSetupProps {
  state: RepositorySetupState;
  appSettings: TaskManagerAppSettings;
  externalToolStatus?: ExternalToolStatusReport;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  /** This computer's connections: a new task's runtime's active source decides whether its agent can start. */
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  /** Each provider's active source, as the host keeps it. */
  activeConnections?: ActiveConnections;
  /** This computer's repository records: the first is the one its row names. */
  repositories: readonly Repository[];
  addingRepository: boolean;
  /** Adds a folder the person chooses; a failure says so itself. */
  onAddRepository(): Promise<void>;
  onFinishSetup(): Promise<void>;
  onRefreshExternalTools(): Promise<void>;
  onRefreshAgentRuntimes(): Promise<void>;
  /** The team's hub where the app offers one: someone who works only on runners signs in here. */
  hub?: HubAccount;
}

/**
 * First launch: what coding tasks need on this computer, one list in Settings' rows (DESIGN.md 10),
 * the team's sign-in, and one step. Each row says its state once, with its one step: Repository and
 * Choose folder, the agent new tasks run and Go to Agents while it cannot, Git by its version. Finish
 * setup says nothing of its own: it waits while a row blocks it, described by that row's state.
 */
export function FirstLaunchSetup({
  state,
  appSettings,
  externalToolStatus,
  models,
  runtimes: hostRuntimes,
  connections,
  connectionCatalogs,
  activeConnections = NO_ACTIVE_SOURCES,
  repositories,
  addingRepository,
  onAddRepository,
  onFinishSetup,
  onRefreshExternalTools,
  onRefreshAgentRuntimes,
  hub
}: FirstLaunchSetupProps) {
  const agentId = useId();
  const gitId = useId();
  const openAgents = useOpenConnections();
  const recheck = useAction();
  const finish = useAction();
  const checking = recheck.state().pending;
  const [teamError, setTeamError] = useState<string>();
  // A new task's agent runs on its runtime's active source: that source's readiness, not its own login's.
  const runtimes = runtimesOnActiveSources(hostRuntimes, connections, activeConnections, connectionCatalogs);
  const selectedRuntime = runtimes.find((runtime) => runtime.preflight.runtime.id === selectSettingsModels(models, runtimes, appSettings).defaultRuntimeId);
  const loading = state === 'loading';
  const git = externalToolStatus?.tools.git;
  const gitFact = checking ? CHECKING : toolFact(git);
  const agentFact = checking ? CHECKING : runtimeFact(selectedRuntime);
  const ready = !loading && git?.status === 'ok' && Boolean(selectedRuntime?.preflight.readiness.canStart);
  const canFinish = ready && !recheck.running;
  // What keeps Finish setup waiting is its rows' own state: the step is described by them.
  const blocking = [agentFact.blocked ? agentId : undefined, git && git.status !== 'ok' ? gitId : undefined].filter(Boolean).join(' ');
  const repository = repositories[0];

  return (
    <div className="tm-setup">
      <SettingsSubsection title="This computer" action={(
        <ActionButton action={recheck} className="outline-button button--sm" label="Recheck" busyLabel="Checking…"
          onRun={() => Promise.all([onRefreshExternalTools(), onRefreshAgentRuntimes()])} />
      )}>
        <div className="tm-settings__list">
          <SettingsRow label="Repository">
            <div className="tm-settings__steps">
              {repository
                ? <span className="tm-settings__path" dir="ltr" title={repository.path}>{abbreviateHomePath(repository.path)}</span>
                : <SettingsState text="No repository" />}
              <button type="button" className="outline-button" disabled={addingRepository} onClick={() => void onAddRepository()}>Choose folder</button>
            </div>
          </SettingsRow>
          <SettingsRow label="Agent">
            <div className="tm-settings__steps">
              <Fact id={agentId} fact={agentFact} />
              {agentFact.blocked && openAgents ? <button type="button" className="outline-button" onClick={openAgents}>Go to Agents</button> : null}
            </div>
          </SettingsRow>
          <SettingsRow label="Git">
            <div className="tm-settings__steps">
              <Fact id={gitId} fact={gitFact} />
            </div>
          </SettingsRow>
        </div>
        <ActionError error={recheck.error} />
      </SettingsSubsection>
      {hub?.signIn ? (
        <SettingsSubsection title="Team">
          <div className="tm-settings__list">
            <TeamSignIn hub={hub} step="outline" onError={setTeamError} />
          </div>
          {teamError ? <p className="tm-error" role="alert">{teamError}</p> : null}
        </SettingsSubsection>
      ) : null}
      <ActionError error={finish.error} />
      <div className="tm-setup__foot">
        <ActionButton action={finish} className="primary-button" label="Finish setup" busyLabel="Finishing…" disabled={!canFinish}
          {...(blocking ? { 'aria-describedby': blocking } : {})} onRun={onFinishSetup} />
      </div>
    </div>
  );
}

const CHECKING: SettingFact = { text: 'Checking…', blocked: false };

/** A row's state in its ink, blocked when it keeps tasks from starting, with a check once it is ready. */
function Fact({ id, fact }: { id: string; fact: SettingFact }) {
  // A fact that is still being read, or never was, is no check.
  const ready = !fact.blocked && fact.text !== CHECKING.text && fact.text !== 'Not checked';
  return (
    <>
      <span id={id} className={fact.blocked ? 'tm-settings__state tm-settings__state--blocked' : 'tm-settings__state'} title={fact.title}>{fact.text}</span>
      {ready ? <StatusGlyph kind="verified" /> : null}
    </>
  );
}
