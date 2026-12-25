import { Columns3, Inbox, Monitor, Palette } from 'lucide-react';
import { SettingsPane, SettingsRow, SettingsSubsection, SettingsSwitch } from './SettingsPane';
import { ActionButton, ActionError, useAction } from './useAction';
import { ExecutableSetting } from './ExecutableSetting';
import { GitInstall } from './GitInstall';
import { TeamRepositorySections } from './team/TeamRepositories';
import { TeamSettings, type TeamSettingsProps } from './team/TeamSettings';
import { useHubAccount } from './team/useHubAccount';
import { orderedTeams, teamLabel, teamSections, type TeamSection } from '../model/teamAdmin';
import { useTeamRepositories } from './team/useTeamRepositories';
import { PreviewSecretsSettings } from './preview/PreviewSecretsSettings';
import { AgentProfilesSettings, type AgentProfilesSettingsActions } from './AgentProfilesSettings';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactNode
} from 'react';
import type { HostClient } from '../api/hostClient';
import type { Appearance, ConnectionKeys } from '../api/platform/platform';
import { connectionsStore } from '../api/connections';
import { downloadsStore } from '../api/downloads';
import { AgentsSettings, type ThisComputerAgents } from './AgentsSettings';
import type { TeamConnections } from './TeamConnections';
import { hubRunnerConnections } from './team/hubRunnerConnections';
import type { HubSession } from './team/useHubSession';
import type { RunnerIdentities } from '../api/runnerConnections';
import { useConnections } from './useConnections';
import { NO_ACTIVE_SOURCES, runtimesOnActiveSources, withConnectionModels } from '../model/connections';
import { HostContext } from './hostContext';
import {
  type AgentModel,
  type AgentRuntimeState,
  type ExternalToolProbeResult,
  type ExternalToolStatusReport,
  type Repository,
  type TaskManagerAppSettings,
  type TestExternalToolRequest,
  type UpdateAppSettingsRequest
} from '../../shared/contracts';
import {
  projectAgentExecutionSupport,
  type AgentExecutionOperation
} from '../../shared/agentExecutionSupport';
import { resolveReasoningEffort, selectModel } from '../model/agentExecutionSettings';
import {
  agentOffReason,
  runtimeExecutionUnavailableReason,
  runtimeFact
} from '../model/runtimeReadiness';
import { RepositorySettings, type RepositorySettingsActions } from './RepositorySettings';
import { toolFact } from '../model/toolFacts';
import { AgentModelSelector } from './AgentModelSelector';
import {
  resolveTheme,
  resolveThemePreset,
  THEME_PRESETS,
  themePresetDefinition,
  themeTokens,
  type ThemePreset
} from './theme';
import { usePresence } from './presence';
import { UiCheckIcon, UiChevronDownIcon } from './UiIcons';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';

type AppSection = 'repositories' | 'agents' | 'models' | 'profiles' | 'secrets' | 'tools' | 'appearance' | 'updates';

export type SettingsSection = AppSection | TeamSection;

const APP_SECTIONS: Array<{ id: AppSection; label: string }> = [
  { id: 'repositories', label: 'Repositories' },
  { id: 'agents', label: 'Agents' },
  { id: 'models', label: 'Models' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'tools', label: 'Tools' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'updates', label: 'Updates' }
];

function isTeamSection(section: SettingsSection): section is TeamSection {
  return section === 'team' || section === 'account' || section.startsWith('team:');
}

/** This computer's own settings: its repositories, agents, models, profiles, secrets, tools and updates. */
export interface LocalSettingsProps extends AgentProfilesSettingsActions, RepositorySettingsActions {
  /** This computer's host, which its sections reach. */
  host: HostClient;
  /** Shown in place of its sections while its engine is not ready. */
  cover?: ReactNode;
  /** This computer's repository records, and how many tasks each holds. */
  repositories: readonly Repository[];
  taskCounts: ReadonlyMap<string, number>;
  appSettings: TaskManagerAppSettings;
  onSetAppSettings(settings: UpdateAppSettingsRequest): void | Promise<unknown>;
  softwareUpdateState: SoftwareUpdateState;
  onCheckForSoftwareUpdates(): Promise<void>;
  onDownloadSoftwareUpdate(): Promise<void>;
  onInstallSoftwareUpdate(): Promise<void>;
  externalToolStatus?: ExternalToolStatusReport;
  onInstallGit(): Promise<void>;
  agentRuntimesLoading: boolean;
  onRefreshExternalTools(): Promise<void>;
  onRefreshAgentRuntimes(): Promise<void>;
  onDiscoverAgentRuntimeModels(runtimeId: string): Promise<void>;
  onTestExternalTool(input: TestExternalToolRequest): Promise<ExternalToolProbeResult>;
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  /** Where a key connection's key is given: the desktop's own bridge. */
  connectionKeys?: ConnectionKeys;
  /** Makes a source its agent's active one. */
  onChooseSource(runtimeId: string, connectionId: string): Promise<void>;
}

/** The person's appearance, wherever the app keeps it. */
export interface AppearanceSettingsProps {
  appearance: Appearance;
  onChange(change: Partial<Appearance>): void | Promise<unknown>;
  /** A theme shown while the person points at it in the picker; null when they leave it. */
  onPreviewThemePreset?(themePreset: ThemePreset | null): void;
  /** Shown in its place while what keeps it cannot change it: This computer's engine. */
  cover?: ReactNode;
}

export interface SettingsViewProps {
  /** The section shown first, for links that open Settings at a specific place. */
  initialSection?: SettingsSection;
  /** This computer's settings, where the app has This computer. */
  local?: LocalSettingsProps;
  /** The team's hub, where the app offers one: Team signs in; signed in, Account and each team. */
  team?: TeamSettingsProps;
  appearance: AppearanceSettingsProps;
  /** The desktop's pins of runners' host keys, which Agents' Team cards seal keys under. */
  runnerIdentities?: RunnerIdentities;
}

const LOCAL_SECTIONS = new Set<SettingsSection>(['models', 'profiles', 'secrets', 'tools', 'updates']);

/**
 * Settings is one sheet with its own section list (DESIGN.md 11.1, settings archetype): this
 * computer's sections, then the team's after a gap (Team signed out; Account and each team signed
 * in); in the browser, the team's, then Appearance. A team section the person no longer has, or one
 * of another sign-in state, shows the first of the team's.
 */
export function SettingsView(props: SettingsViewProps) {
  const { local } = props;
  const status = useHubAccount(props.team?.hub)?.status;
  const team = props.team ? teamSections(status?.state === 'SIGNED_IN', props.team.session?.member?.memberships ?? []) : [];
  const session = status?.state === 'SIGNED_IN' ? props.team?.session : undefined;
  // Agents and Appearance on every platform; Repositories where there is This computer or a team;
  // This computer's other sections where it is.
  const own = APP_SECTIONS.filter((item) => item.id === 'appearance' || item.id === 'agents' || (item.id === 'repositories' && session) || Boolean(local));
  const items = (local ? [own, team] : [team, own]).filter((group) => group.length)
    .flatMap((group, index) => group.map((item, at) => ({ ...item, grouped: index > 0 && at === 0 })));
  const [wanted, setWanted] = useState<SettingsSection>(props.initialSection ?? items[0]!.id);
  const section = items.some((item) => item.id === wanted) ? wanted : isTeamSection(wanted) && team[0] ? team[0].id : items[0]!.id;

  return (
    <div className="tm-settings">
      <nav className="tm-settings__nav" aria-label="Settings">
        <h1 className="tm-settings__title">Settings</h1>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`tm-settings__nav-item${item.grouped ? ' tm-settings__nav-item--group' : ''}${section === item.id ? ' tm-settings__nav-item--active' : ''}`}
            aria-current={section === item.id ? 'page' : undefined}
            onClick={() => setWanted(item.id)}
          >
            <span className="tm-settings__nav-label">{item.label}</span>
          </button>
        ))}
      </nav>
      <div className="tm-settings__inner">
        {isTeamSection(section) && props.team ? <TeamSettings {...props.team} section={section} openAgents={() => setWanted('agents')} /> : null}
        {section === 'repositories' ? <RepositoriesPane {...(local ? { local } : {})} {...(session?.member ? { session } : {})} /> : null}
        {section === 'agents' ? (
          <AgentsPane
            {...(local ? { local } : {})}
            {...(session ? { session } : {})}
            {...(props.runnerIdentities ? { identities: props.runnerIdentities } : {})}
          />
        ) : null}
        {section === 'appearance' ? (props.appearance.cover ? coveredPane(section, props.appearance.cover) : <AppearanceSettings {...props.appearance} />) : null}
        {local && LOCAL_SECTIONS.has(section) ? (local.cover ? coveredPane(section, local.cover) : (
          <HostContext.Provider value={local.host}>
            <LocalSettingsSection section={section} local={local} openAgents={() => setWanted('agents')} />
          </HostContext.Provider>
        )) : null}
      </div>
    </div>
  );
}

/**
 * Settings › Agents: This computer's agents, where the platform has it, and the Team section
 * while the person is signed in to their team's hub: every runner of their teams, and their own
 * connections there through the hub.
 */
function AgentsPane({ local, session, identities }: {
  local?: LocalSettingsProps;
  session?: HubSession;
  identities?: RunnerIdentities;
}) {
  const connections = session ? hubRunnerConnections(session, identities) : undefined;
  // Each runner names its team where the person is in more than one.
  const memberships = session?.member?.memberships ?? [];
  const teams = memberships.length > 1 ? Object.fromEntries(memberships.map((membership) => [membership.organizationId, teamLabel(membership)])) : undefined;
  // The directory's first read failed: the runners could not be read, rather than there being none.
  const unread = session?.loaded && session.error && session.teamRunners.length === 0;
  const team: TeamConnections | undefined = session ? {
    ...(session.loaded && !unread ? { runners: session.teamRunners } : {}),
    ...(unread ? { unread: { retry: () => void session.reload() } } : {}),
    ...(teams ? { teams } : {}),
    ...(connections ? { connections } : {})
  } : undefined;
  // The browser has no This computer and asks it nothing.
  const thisComputer = local ? thisComputerAgents(local) : undefined;
  return <AgentsSettings {...(thisComputer ? { local: thisComputer } : {})} {...(team ? { team } : {})} />;
}

/** This computer's agents, as each place that connects one shows them. */
export function thisComputerAgents(local: LocalSettingsProps): ThisComputerAgents {
  return {
    store: connectionsStore(local.host),
    downloads: downloadsStore(local.host),
    ops: local.host.ops,
    onChooseSource: local.onChooseSource,
    ...(local.connectionKeys ? { keys: local.connectionKeys } : {}),
    ...(local.cover ? { cover: local.cover } : {}),
    runtimes: local.runtimes,
    runtimesLoading: local.agentRuntimesLoading,
    settings: local.appSettings,
    onSetAppSettings: local.onSetAppSettings,
    onRecheck: local.onRefreshAgentRuntimes
  };
}

/** A section kept by This computer while its engine is not ready: its head, and the engine's line or block. */
function coveredPane(section: SettingsSection, cover: ReactNode) {
  return <SettingsPane id={section} title={APP_SECTIONS.find((item) => item.id === section)?.label ?? ''}>{cover}</SettingsPane>;
}

/**
 * Settings › Repositories: each of the person's teams', then This computer's own where the
 * platform has it, kept by its engine while that is not ready. The teams' lists are read once,
 * as the pane opens.
 */
function RepositoriesPane({ local, session }: { local?: LocalSettingsProps; session?: HubSession }) {
  const memberships = orderedTeams(session?.member?.memberships ?? []);
  const read = useTeamRepositories(session?.client, memberships.map((team) => team.organizationId));
  const sections = session ? <TeamRepositorySections client={session.client} teams={memberships} read={read} /> : undefined;
  if (!local) return <SettingsPane id="repositories" title="Repositories">{sections}</SettingsPane>;
  if (local.cover) {
    return sections ? (
      <SettingsPane id="repositories" title="Repositories">
        {sections}
        <SettingsSubsection title="This computer">{local.cover}</SettingsSubsection>
      </SettingsPane>
    ) : coveredPane('repositories', local.cover);
  }
  return (
    <HostContext.Provider value={local.host}>
      <RepositorySettings
        repositories={local.repositories}
        taskCounts={local.taskCounts}
        addingRepository={local.addingRepository}
        revealLabel={local.revealLabel}
        onAddRepository={local.onAddRepository}
        onRefreshRepository={local.onRefreshRepository}
        onReconnectRepository={local.onReconnectRepository}
        onDisconnectRepository={local.onDisconnectRepository}
        onRevealRepository={local.onRevealRepository}
        {...(sections ? { teamSections: sections } : {})}
      />
    </HostContext.Provider>
  );
}

/** One of This computer's own sections, against its host. */
function LocalSettingsSection({ section, local, openAgents }: { section: SettingsSection; local: LocalSettingsProps; openAgents(): void }) {
  return (
    <>
      {section === 'profiles' ? (
        <AgentProfilesSettings
          profiles={local.appSettings.agentProfiles}
          onSaveAgentProfile={local.onSaveAgentProfile}
          onDeleteAgentProfile={local.onDeleteAgentProfile}
        />
      ) : null}
      {section === 'models' ? <ModelSettings {...local} openAgents={openAgents} /> : null}
      {section === 'tools' ? <ToolSettings {...local} /> : null}
      {section === 'updates' ? <UpdateSettings {...local} /> : null}
      {section === 'secrets' ? <PreviewSecretsSettings /> : null}
    </>
  );
}

/**
 * Settings › Models: the five role defaults, each a row with its picker at the right, on its
 * agent's active source. An agent that cannot run is said once, in a notice above them, with Go to
 * Agents; the pickers keep their neutral rim. A role whose agent is off keeps it and says so under
 * its picker; nothing falls back.
 */
function ModelSettings({
  host,
  appSettings,
  onSetAppSettings,
  onDiscoverAgentRuntimeModels,
  models,
  runtimes,
  openAgents
}: LocalSettingsProps & { openAgents(): void }) {
  const disabledRuntimeIds = useMemo(() => new Set(appSettings.disabledRuntimeIds), [appSettings.disabledRuntimeIds]);
  const enabledRuntimes = runtimes.filter((runtime) => !disabledRuntimeIds.has(runtime.preflight.runtime.id));
  const enabledRuntimeIds = new Set(enabledRuntimes.map((runtime) => runtime.preflight.runtime.id));
  const enabledModels = models.filter((model) => enabledRuntimeIds.has(model.runtimeId));
  const selected = selectSettingsModels(enabledModels, runtimes, appSettings);
  const { connections, catalogs, active = NO_ACTIVE_SOURCES } = useConnections(connectionsStore(host));
  const connectionModels = connections ? withConnectionModels(enabledModels, catalogs) : enabledModels;
  // Each picker groups by agent, on its active source, which Settings › Agents chooses.
  const picker = {
    runtimes: enabledRuntimes,
    models: connectionModels,
    ...(connections ? { connections, activeConnections: active, ...(catalogs ? { catalogs } : {}) } : {})
  };
  const modelFor = (runtimeId: string, modelId: string) =>
    connectionModels.find((candidate) => candidate.runtimeId === runtimeId && candidate.id === modelId) ?? selectModel(enabledModels, undefined, runtimeId);
  // The agents the roles run on that cannot start on their active source, each said once (DESIGN.md 5).
  const onSources = runtimesOnActiveSources(enabledRuntimes, connections, active, catalogs);
  const roleRuntimeIds = [
    selected.defaultRuntimeId, selected.promptRefinementRuntimeId, selected.previewRecipeGenerationRuntimeId,
    ...(selected.selectedReviewModel ? [selected.reviewRuntimeId] : []), selected.sideQuestionRuntimeId
  ];
  const cannotRun = [...new Set(roleRuntimeIds)].flatMap((runtimeId) => {
    const runtime = onSources.find((candidate) => candidate.preflight.runtime.id === runtimeId);
    // The words `runtimeExecutionUnavailableReason` gives for an agent that cannot start, whatever the role.
    return runtime && !runtime.preflight.readiness.canStart ? [runtimeFact(runtime).text] : [];
  });
  // What a role shows with no model chosen: the agent's default model where its catalog names one.
  const agentDefault = (runtimeId: string) => {
    const runtime = runtimes.find((candidate) => candidate.preflight.runtime.id === runtimeId);
    return connectionModels.find((model) => model.runtimeId === runtimeId && model.isDefault)?.displayName
      ?? (runtime ? `${runtime.preflight.runtime.displayName} default` : undefined);
  };
  const row = (input: {
    label: string;
    runtimeId: string;
    model: AgentModel | undefined;
    effort?: string;
    fallback?: string;
    /** Under the picker: the agent is off, or the chosen model is no longer offered. */
    note?: string;
    reset?: { label: string; onReset(): void };
    operation?: AgentExecutionOperation;
    /** `effort`: the one shown, where the model offers it. */
    onSelect(model: AgentModel | undefined, runtimeId: string, effort: string | undefined): void;
    onEffort?(effort: string): void;
  }) => {
    const note = input.note ?? agentOffReason(appSettings, runtimes, input.runtimeId);
    const fallback = input.fallback ?? agentDefault(input.runtimeId);
    return (
      <SettingsRow label={input.label}>
        <div className="tm-model-row">
          {input.reset ? <button type="button" className="ghost-button button--sm" onClick={input.reset.onReset}>{input.reset.label}</button> : null}
          <div className="tm-model-row__picker">
            <AgentModelSelector
              label={input.label}
              showRuntimeLabel={false}
              // The agent's state is the notice's, above the rows: the trigger does not mark it again.
              runtimeStated
              runtimeId={input.runtimeId}
              modelId={input.model?.id ?? ''}
              {...(input.effort !== undefined ? { reasoningEffort: input.effort } : {})}
              {...(fallback ? { fallbackSummary: fallback } : {})}
              {...picker}
              {...(input.operation ? {
                runtimeUnavailableReason: (runtime: AgentRuntimeState) => runtimeExecutionUnavailableReason(runtime, input.operation!),
                modelUnavailableReason: (model: AgentModel, runtime: AgentRuntimeState) => runtimeExecutionUnavailableReason(runtime, input.operation!, { model })
              } : {})}
              onDiscoverModels={onDiscoverAgentRuntimeModels}
              onSelectionChange={(runtimeId, modelId, kept) => input.onSelect(modelFor(runtimeId, modelId), runtimeId, kept)}
              {...(input.onEffort ? { onReasoningEffortChange: input.onEffort } : {})}
            />
            {note ? <small className="tm-agent-console__selection-error" role="status">{note}</small> : null}
          </div>
        </div>
      </SettingsRow>
    );
  };
  // A Preview agent or model the person chose that the catalog no longer offers; an agent that cannot
  // start says why in the notice instead, since its catalog says nothing then.
  const previewRuntime = enabledRuntimes.find((runtime) => runtime.preflight.runtime.id === selected.previewRecipeGenerationRuntimeId);
  const previewGone = Boolean((appSettings.previewRecipeGenerationModel || appSettings.previewRecipeGenerationModelProvider)
    && !selected.selectedPreviewRecipeGenerationModel
    && (!previewRuntime || (previewRuntime.preflight.readiness.canStart && previewRuntime.preflight.readiness.checks.modelCatalog !== 'UNKNOWN')));
  return (
    <SettingsPane id="models" title="Models">
      {cannotRun.length ? (
        <div className="tm-error tm-error--action" role="status">
          <span className="tm-fact-line">{cannotRun.map((reason) => <span key={reason}>{reason}</span>)}</span>
          <button type="button" className="ghost-button button--sm" onClick={openAgents}>Go to Agents</button>
        </div>
      ) : null}
      <div className="tm-settings__list">
        {row({
          label: 'Implementation',
          runtimeId: selected.defaultRuntimeId,
          model: selected.selectedDefaultModel,
          effort: selected.selectedDefaultEffort,
          onSelect: (model, runtimeId, effort) => void onSetAppSettings({
            defaultRuntimeId: runtimeId,
            defaultModel: model?.model ?? null,
            defaultModelProvider: model?.modelProvider ?? null,
            defaultReasoningEffort: resolveReasoningEffort(model, effort) ?? null
          }),
          onEffort: (reasoningEffort) => void onSetAppSettings({ defaultReasoningEffort: reasoningEffort || null })
        })}
        {row({
          label: 'Prompt refinement',
          runtimeId: selected.promptRefinementRuntimeId,
          model: selected.selectedPromptRefinementModel,
          operation: 'PROMPT_REFINEMENT',
          onSelect: (model, runtimeId) => void onSetAppSettings({
            promptRefinementRuntimeId: runtimeId,
            promptRefinementModel: model?.model ?? null,
            promptRefinementModelProvider: model?.modelProvider ?? null
          })
        })}
        {row({
          label: 'Preview agent',
          runtimeId: selected.previewRecipeGenerationRuntimeId,
          model: selected.selectedPreviewRecipeGenerationModel,
          ...(appSettings.previewRecipeGenerationModel && !selected.selectedPreviewRecipeGenerationModel ? { fallback: appSettings.previewRecipeGenerationModel } : {}),
          ...(previewGone ? { note: 'No longer available' } : {}),
          operation: 'PREVIEW_AGENT',
          onSelect: (model, runtimeId) => void onSetAppSettings({
            previewRecipeGenerationRuntimeId: runtimeId,
            previewRecipeGenerationModel: model?.model ?? null,
            previewRecipeGenerationModelProvider: model?.modelProvider ?? null
          })
        })}
        {/* Until a model is chosen here, each review runs on its task's own model. */}
        {row({
          label: 'Review',
          runtimeId: selected.reviewRuntimeId,
          model: selected.selectedReviewModel,
          effort: selected.selectedReviewEffort,
          ...(selected.selectedReviewModel ? {
            reset: {
              label: 'Use each task\'s model',
              onReset: () => void onSetAppSettings({ reviewRuntimeId: null, reviewModel: null, reviewModelProvider: null, reviewReasoningEffort: null })
            }
          } : { fallback: 'Each task\'s model', note: '' }),
          operation: 'REVIEW',
          onSelect: (model, runtimeId, effort) => void onSetAppSettings({
            reviewRuntimeId: runtimeId,
            reviewModel: model?.model ?? null,
            reviewModelProvider: model?.modelProvider ?? null,
            reviewReasoningEffort: resolveReasoningEffort(model, effort) ?? null
          }),
          onEffort: (reasoningEffort) => void onSetAppSettings({ reviewReasoningEffort: reasoningEffort || null })
        })}
        {/* Ask starts here; each question can still pick another model in its panel. */}
        {row({
          label: 'Ask',
          runtimeId: selected.sideQuestionRuntimeId,
          model: selected.selectedSideQuestionModel,
          effort: selected.selectedSideQuestionEffort,
          operation: 'SIDE_QUESTION',
          onSelect: (model, runtimeId, effort) => void onSetAppSettings({
            sideQuestionRuntimeId: runtimeId,
            sideQuestionModel: model?.model ?? null,
            sideQuestionModelProvider: model?.modelProvider ?? null,
            sideQuestionReasoningEffort: resolveReasoningEffort(model, effort) ?? null
          }),
          // Choosing an effort makes the whole selection explicit, so it stops following the implementation default.
          onEffort: (reasoningEffort) => void onSetAppSettings({
            sideQuestionRuntimeId: selected.sideQuestionRuntimeId,
            sideQuestionModel: selected.selectedSideQuestionModel?.model ?? null,
            sideQuestionModelProvider: selected.selectedSideQuestionModel?.modelProvider ?? null,
            sideQuestionReasoningEffort: reasoningEffort || null
          })
        })}
      </div>
    </SettingsPane>
  );
}

interface SelectedSettingsModels {
  defaultRuntimeId: string;
  promptRefinementRuntimeId: string;
  previewRecipeGenerationRuntimeId: string;
  reviewRuntimeId: string;
  sideQuestionRuntimeId: string;
  selectedDefaultModel?: AgentModel;
  selectedPromptRefinementModel?: AgentModel;
  selectedPreviewRecipeGenerationModel?: AgentModel;
  selectedReviewModel?: AgentModel;
  selectedSideQuestionModel?: AgentModel;
  selectedDefaultEffort: string;
  selectedReviewEffort: string;
  selectedSideQuestionEffort: string;
}

export function selectSettingsModels(
  models: AgentModel[],
  runtimes: AgentRuntimeState[],
  appSettings: TaskManagerAppSettings
): SelectedSettingsModels {
  const availableRuntimeIds = new Set([
    ...runtimes.map((runtime) => runtime.preflight.runtime.id),
    ...models.map((model) => model.runtimeId)
  ]);
  const firstRuntimeId =
    runtimes.find((runtime) => runtime.preflight.readiness.canStart)?.preflight.runtime.id ??
    runtimes[0]?.preflight.runtime.id ??
    models[0]?.runtimeId ??
    appSettings.defaultRuntimeId;
  const defaultRuntimeId = availableRuntimeIds.has(appSettings.defaultRuntimeId)
    ? appSettings.defaultRuntimeId
    : firstRuntimeId;
  const supportedRuntimeIds = (operation: AgentExecutionOperation) =>
    new Set(
      runtimes
        .filter(
          (runtime) =>
            runtime.preflight.readiness.canStart &&
            projectAgentExecutionSupport(
              runtime.preflight.capabilities,
              operation
            ).supported
        )
        .map((runtime) => runtime.preflight.runtime.id)
    );
  const promptRefinementRuntimeIds = supportedRuntimeIds('PROMPT_REFINEMENT');
  const reviewRuntimeIds = supportedRuntimeIds('REVIEW');
  const sideQuestionRuntimeIds = supportedRuntimeIds('SIDE_QUESTION');
  const promptRefinementRuntimeId =
    appSettings.promptRefinementRuntimeId &&
    availableRuntimeIds.has(appSettings.promptRefinementRuntimeId)
      ? appSettings.promptRefinementRuntimeId
      : promptRefinementRuntimeIds.has(defaultRuntimeId)
        ? defaultRuntimeId
        : ([...promptRefinementRuntimeIds][0] ?? defaultRuntimeId);
  const previewRecipeGenerationRuntimeId =
    appSettings.previewRecipeGenerationRuntimeId ?? defaultRuntimeId;
  const reviewRuntimeId =
    appSettings.reviewRuntimeId && availableRuntimeIds.has(appSettings.reviewRuntimeId)
      ? appSettings.reviewRuntimeId
      : reviewRuntimeIds.has(defaultRuntimeId)
        ? defaultRuntimeId
        : ([...reviewRuntimeIds][0] ?? defaultRuntimeId);
  // Ask follows the implementation default until a model is chosen for it.
  const sideQuestionChosen = Boolean(appSettings.sideQuestionRuntimeId && availableRuntimeIds.has(appSettings.sideQuestionRuntimeId));
  const sideQuestionRuntimeId = sideQuestionChosen
    ? appSettings.sideQuestionRuntimeId!
    : sideQuestionRuntimeIds.has(defaultRuntimeId)
      ? defaultRuntimeId
      : ([...sideQuestionRuntimeIds][0] ?? defaultRuntimeId);
  const selectedDefaultModel = selectModel(
    models,
    appSettings.defaultModel,
    defaultRuntimeId,
    appSettings.defaultModelProvider
  );
  const selectedSideQuestionModel = selectModel(
    models,
    sideQuestionChosen ? appSettings.sideQuestionModel : appSettings.defaultModel,
    sideQuestionRuntimeId,
    sideQuestionChosen ? appSettings.sideQuestionModelProvider : appSettings.defaultModelProvider
  );
  const selectedPromptRefinementModel = selectModel(
    models,
    appSettings.promptRefinementModel,
    promptRefinementRuntimeId,
    appSettings.promptRefinementModelProvider
  );
  const selectedPreviewRecipeGenerationModel = appSettings.previewRecipeGenerationModel
    ? models.find(
        (model) =>
          model.runtimeId === previewRecipeGenerationRuntimeId &&
          (model.id === appSettings.previewRecipeGenerationModel ||
            model.model === appSettings.previewRecipeGenerationModel) &&
          (!appSettings.previewRecipeGenerationModelProvider ||
            model.modelProvider === appSettings.previewRecipeGenerationModelProvider)
      )
    : selectModel(
        models,
        undefined,
        previewRecipeGenerationRuntimeId,
        appSettings.previewRecipeGenerationModelProvider
      );
  // Without a chosen model a review follows its task, so no model is shown as chosen.
  const selectedReviewModel = appSettings.reviewModel
    ? selectModel(models, appSettings.reviewModel, reviewRuntimeId, appSettings.reviewModelProvider)
    : undefined;

  return {
    defaultRuntimeId,
    promptRefinementRuntimeId,
    previewRecipeGenerationRuntimeId,
    reviewRuntimeId,
    sideQuestionRuntimeId,
    selectedDefaultModel,
    selectedPromptRefinementModel,
    selectedPreviewRecipeGenerationModel,
    selectedReviewModel,
    selectedSideQuestionModel,
    selectedDefaultEffort:
      resolveReasoningEffort(selectedDefaultModel, appSettings.defaultReasoningEffort) ?? '',
    selectedReviewEffort:
      resolveReasoningEffort(selectedReviewModel, appSettings.reviewReasoningEffort) ?? '',
    selectedSideQuestionEffort:
      resolveReasoningEffort(
        selectedSideQuestionModel,
        sideQuestionChosen ? appSettings.sideQuestionReasoningEffort : appSettings.defaultReasoningEffort
      ) ?? ''
  };
}

function ToolSettings({
  appSettings,
  onSetAppSettings,
  externalToolStatus,
  onInstallGit,
  onRefreshExternalTools,
  onTestExternalTool
}: LocalSettingsProps) {
  const recheck = useAction();
  const install = externalToolStatus?.tools.git.install;
  const installGit = useAction();

  return (
    <SettingsPane
      id="tools"
      title="Tools"
      action={<ActionButton action={recheck} className="outline-button button--sm" label="Recheck" busyLabel="Checking…" onRun={onRefreshExternalTools} />}
    >
      <ActionError error={recheck.error} />
      <div className="tm-settings__list">
        <ExecutableSetting
          title="Git"
          // Its state is its fact: the version, "Not found" or "Could not run".
          fact={toolFact(externalToolStatus?.tools.git)}
          label="Git executable"
          value={appSettings.externalExecutables.gitExecutablePath}
          test={{ tool: 'git', ...(externalToolStatus?.tools.git ? { status: externalToolStatus.tools.git } : {}), run: onTestExternalTool }}
          {...(install ? { install: <GitInstall install={install} action={installGit} onInstall={onInstallGit} /> } : {})}
          onSetPath={(gitExecutablePath) => onSetAppSettings({ externalExecutables: { gitExecutablePath } })}
        />
      </div>
      <ActionError error={installGit.error} />
    </SettingsPane>
  );
}

function UpdateSettings({
  appSettings,
  onSetAppSettings,
  softwareUpdateState,
  onCheckForSoftwareUpdates,
  onDownloadSoftwareUpdate,
  onInstallSoftwareUpdate
}: LocalSettingsProps) {
  const busy = ['checking', 'downloading'].includes(softwareUpdateState.status);
  const check = useAction();
  const update = useAction();
  const version = softwareUpdateState.availableVersion;
  const canCheck = !version && softwareUpdateState.status !== 'unavailable';
  const updateAction =
    softwareUpdateState.status === 'available' ||
    (softwareUpdateState.status === 'error' && version)
      ? {
          label: softwareUpdateState.status === 'error' ? 'Try again' : 'Download',
          run: onDownloadSoftwareUpdate
        }
      : softwareUpdateState.status === 'downloaded'
        ? { label: 'Restart to update', run: onInstallSoftwareUpdate }
        : undefined;

  return (
    <SettingsPane
      id="updates"
      title="Updates"
      action={canCheck ? (
        <ActionButton action={check} className="outline-button button--sm" label="Check now" busyLabel="Checking…" disabled={busy} onRun={onCheckForSoftwareUpdates} />
      ) : undefined}
    >
      <div className="tm-settings__list" aria-live="polite">
        <SettingsRow label="Installed version" description={updateStatusText(softwareUpdateState)}>
          <div className="tm-update-settings__value">
            {softwareUpdateState.currentVersion || 'Development build'}
          </div>
        </SettingsRow>
        {version && softwareUpdateState.status !== 'up-to-date' ? (
          <SettingsRow label={`Version ${version}`} description={updateAvailableDetail(softwareUpdateState)}>
            {updateAction ? (
              <ActionButton action={update} className="primary-button" label={updateAction.label} onRun={updateAction.run} />
            ) : softwareUpdateState.status === 'downloading' ? (
              <span className="tm-update-settings__value">
                {Math.round(softwareUpdateState.progress?.percent ?? 0)}%
              </span>
            ) : null}
          </SettingsRow>
        ) : null}
        <SettingsRow label="Install on quit" description="Install a downloaded update when Task Monki closes normally.">
          <SettingsSwitch
            label="Automatically install downloaded updates when Task Monki quits"
            checked={appSettings.autoInstallUpdatesOnQuit}
            onChange={(autoInstallUpdatesOnQuit) =>
              void onSetAppSettings({ autoInstallUpdatesOnQuit })
            }
          />
        </SettingsRow>
      </div>
    </SettingsPane>
  );
}

function updateStatusText(state: SoftwareUpdateState): string {
  if (state.status === 'unavailable') {
    return 'Update checks are available in the installed desktop app.';
  }
  if (state.status === 'checking') return 'Checking for a newer release…';
  if (state.status === 'up-to-date') return checkedAtText(state.lastCheckedAt);
  if (state.status === 'error' && !state.availableVersion) {
    return state.errorMessage ?? 'Could not check for updates.';
  }
  return checkedAtText(state.lastCheckedAt);
}

function checkedAtText(value: string | null): string {
  if (!value) return 'Not checked yet.';
  const checkedAt = new Date(value);
  if (!Number.isFinite(checkedAt.getTime())) return 'Last check time is unavailable.';
  if (Date.now() - checkedAt.getTime() < 60_000) return 'Last checked just now.';
  return `Last checked ${new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(checkedAt)}.`;
}

function updateAvailableDetail(state: SoftwareUpdateState): string {
  if (state.status === 'downloading') return 'The update is downloading.';
  if (state.status === 'downloaded') return 'The update is ready to install.';
  if (state.status === 'error') return state.errorMessage ?? 'The download failed.';
  return 'A newer Task Monki release is ready to download.';
}

function AppearanceSettings({
  appearance,
  onChange,
  onPreviewThemePreset
}: AppearanceSettingsProps) {
  const { theme } = appearance;
  const [previewThemePreset, setPreviewThemePreset] = useState<ThemePreset | null>(null);
  const prefersDark =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  const resolvedPreviewMode = resolveTheme(theme, prefersDark);
  const persistedThemePreset = resolveThemePreset(appearance.themePreset);
  const activeThemePreset = previewThemePreset ?? persistedThemePreset;
  const previewTheme = useCallback((themePreset: ThemePreset | null) => {
    setPreviewThemePreset(themePreset);
    onPreviewThemePreset?.(themePreset);
  }, [onPreviewThemePreset]);
  return (
    <SettingsPane id="appearance" title="Appearance">
      <>
        <div className="tm-settings__list tm-appearance">
          <SettingsRow label="Theme">
            <ThemePresetPicker
              value={persistedThemePreset}
              mode={resolvedPreviewMode}
              onPreview={previewTheme}
              onChange={(themePreset) => onChange({ themePreset })}
            />
          </SettingsRow>
          <SettingsRow label="Mode" description={theme === 'device' ? `Follows the system, now ${resolvedPreviewMode}` : undefined}>
            <div className="segmented" role="group" aria-label="Theme mode">
              {(['light', 'dark', 'device'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className="segmented__btn"
                  aria-pressed={theme === option}
                  onClick={() => void onChange({ theme: option })}
                >
                  {option === 'device' ? 'Device' : option === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </div>
          </SettingsRow>
          <ThemePreview preset={themePresetDefinition(activeThemePreset).label} mode={resolvedPreviewMode} />
        </div>
      </>
    </SettingsPane>
  );
}

function ThemePresetPicker({
  value,
  mode,
  onPreview,
  onChange
}: {
  value: ThemePreset;
  mode: 'light' | 'dark';
  onPreview(value: ThemePreset | null): void;
  onChange(value: ThemePreset): void | Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<ThemePreset>(value);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef(new Map<ThemePreset, HTMLButtonElement>());
  const selected = themePresetDefinition(value);
  const groups = ['Authored', 'Catalog'] as const;
  const orderedPresets = THEME_PRESETS.map((preset) => preset.id);

  const focusOption = (themePreset: ThemePreset) => {
    queueMicrotask(() => optionRefs.current.get(themePreset)?.focus());
  };

  const previewOption = (themePreset: ThemePreset) => {
    setActive(themePreset);
    onPreview(themePreset);
  };

  const openPicker = (themePreset = value) => {
    setOpen(true);
    setActive(themePreset);
    focusOption(themePreset);
  };

  const cancelPreview = (restoreFocus = false) => {
    setOpen(false);
    setActive(value);
    onPreview(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const moveActiveOption = (offset: number) => {
    const currentIndex = Math.max(0, orderedPresets.indexOf(active));
    const nextIndex = (currentIndex + offset + orderedPresets.length) % orderedPresets.length;
    const next = orderedPresets[nextIndex]!;
    previewOption(next);
    focusOption(next);
  };

  const commit = async (themePreset: ThemePreset) => {
    setOpen(false);
    try {
      await onChange(themePreset);
    } finally {
      onPreview(null);
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  useEffect(() => () => onPreview(null), [onPreview]);
  const menu = usePresence(open);

  const closeWhenFocusLeaves = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) cancelPreview();
  };

  return (
    <div
      className="tm-theme-picker"
      onBlur={closeWhenFocusLeaves}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          cancelPreview(true);
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!open) {
            openPicker();
            return;
          }
          moveActiveOption(event.key === 'ArrowDown' ? 1 : -1);
          return;
        }
        if (open && (event.key === 'Home' || event.key === 'End')) {
          event.preventDefault();
          const next = event.key === 'Home' ? orderedPresets[0]! : orderedPresets.at(-1)!;
          previewOption(next);
          focusOption(next);
          return;
        }
        if (open && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          void commit(active);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="tm-theme-picker__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) cancelPreview();
          else openPicker();
        }}
      >
        <span
          className="tm-theme-picker__dot"
          style={{ '--theme-option-accent': themeTokens(value, mode)['--accent'] } as CSSProperties}
        />
        <span>{selected.label}</span>
        <UiChevronDownIcon open={open} size={13} />
      </button>
      {menu.mounted ? (
        <div className="tm-theme-picker__menu" {...menu.props} role="listbox" aria-label="Theme preset">
          {groups.map((group) => (
            <div key={group} className="tm-theme-picker__group" role="group" aria-label={group}>
              <div className="tm-theme-picker__group-label">{group}</div>
              {THEME_PRESETS.filter((preset) => preset.group === group).map((preset) => (
                <button
                  key={preset.id}
                  ref={(element) => {
                    if (element) optionRefs.current.set(preset.id, element);
                    else optionRefs.current.delete(preset.id);
                  }}
                  type="button"
                  role="option"
                  aria-selected={preset.id === value}
                  data-previewed={preset.id === active || undefined}
                  className="tm-theme-picker__option"
                  onFocus={() => previewOption(preset.id)}
                  onClick={() => void commit(preset.id)}
                >
                  <span
                    className="tm-theme-picker__dot"
                    style={{ '--theme-option-accent': themeTokens(preset.id, mode)['--accent'] } as CSSProperties}
                  />
                  <span>{preset.label}</span>
                  {preset.id === value ? <UiCheckIcon size={13} /> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A miniature of the app in the chosen theme: the frame, the rail, a sheet with cards and a composer. */
function ThemePreview({ preset, mode }: { preset: string; mode: 'light' | 'dark' }) {
  return (
    <section className="tm-theme-preview" aria-label={`Preview of ${preset}, ${mode}`}>
      <div className="tm-theme-preview__window" aria-hidden="true">
        <div className="tm-theme-preview__titlebar"><span className="tm-theme-preview__new">New task</span></div>
        <div className="tm-theme-preview__body">
          <div className="tm-theme-preview__rail">
            <span className="tm-theme-preview__rail-item"><Inbox size={12} /><i /></span>
            <span className="tm-theme-preview__rail-item tm-theme-preview__rail-item--active"><Columns3 size={12} /></span>
            <span className="tm-theme-preview__rail-item"><Palette size={12} /></span>
            <span className="tm-theme-preview__rail-item"><Monitor size={12} /></span>
          </div>
          <div className="tm-theme-preview__sheet">
            <strong className="tm-theme-preview__title">Tasks</strong>
            <div className="tm-theme-preview__tabs"><span className="tm-theme-preview__tab--active">All</span><span>Running</span><span>In review</span></div>
            <div className="tm-theme-preview__cards">
              <div className="tm-theme-preview__card">
                <span className="tm-theme-preview__card-top"><span>acme-api</span><span className="status-pill status-pill--action">Needs approval</span></span>
                <strong>Rate-limit the public API</strong>
              </div>
              <div className="tm-theme-preview__card">
                <span className="tm-theme-preview__card-top"><span>cedar-notes</span><span className="status-pill status-pill--info">Running</span></span>
                <strong>Add Focus Mode for long notes</strong>
              </div>
            </div>
            <div className="tm-theme-preview__composer"><span>Ask for follow-up changes</span><span className="tm-theme-preview__send" /></div>
          </div>
        </div>
      </div>
    </section>
  );
}
