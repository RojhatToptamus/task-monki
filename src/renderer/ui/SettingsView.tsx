import { SettingsList, SettingsSkeleton } from './settingsList';
import { Button } from '../parts/Button';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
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
  useContext,
  useEffect,
  useMemo,
  useState,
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
import { ModelMenu } from './ModelMenu';
import {
  resolveTheme,
  resolveThemePreset,
  THEME_PRESETS,
  themePresetDefinition,
  themeTokens,
  type ThemePreset
} from './theme';
import { BotSettings } from './bot/BotSettings';
import type { ChatAgents } from './chat/chatHost';
import { ServersContext, ServersSettings } from './servers';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';
import { keptModelNames } from './modelNames';
import { Picker, PickerControl } from '../parts/picker';
import { Switch } from '../parts/Switch';
import { Notice } from '../parts/Notice';
import { Segmented } from '../parts/Segmented';
import { ThemePreview } from './ThemePreview';
import { Page } from '../parts/Page';
import { IconButton } from '../parts/IconButton';
import { FactLine, Line } from '../parts/Line';
import { List } from '../parts/List';
import { Mark } from '../parts/Mark';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { SideList } from '../parts/SideList';
import { Text } from '../parts/Text';

type AppSection = 'repositories' | 'agents' | 'bots' | 'models' | 'profiles' | 'secrets' | 'tools' | 'servers' | 'appearance' | 'updates';

export type SettingsSection = AppSection | TeamSection;

const APP_SECTIONS: Array<{ id: AppSection; label: string }> = [
  { id: 'repositories', label: 'Projects' },
  { id: 'agents', label: 'Agents' },
  { id: 'bots', label: 'Bots' },
  { id: 'models', label: 'Models' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'tools', label: 'Tools' },
  { id: 'servers', label: 'Servers' },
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
  /** What a chat can talk through, with each agent's own models. */
  agents: ChatAgents | undefined;
  /** Opens the page of a new bot. */
  onNewBot(): void;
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
  /** The person went to another section. */
  onSection?(section: SettingsSection): void;
  /** This computer's settings, where the app has This computer. */
  local?: LocalSettingsProps;
  /** The team's hub, where the app offers one: Team signs in; signed in, Account and each team. */
  team?: TeamSettingsProps;
  appearance: AppearanceSettingsProps;
  /** The desktop's pins of runners' host keys, which Agents' Team cards seal keys under. */
  runnerIdentities?: RunnerIdentities;
  /** What is wrong with the whole page. */
  notice?: ReactNode;
}

/**
 * The places of Settings, in the order of its list: this computer's own and the team's, which comes first in the browser.
 * Agents and Appearance stand on every platform, Repositories where there is This computer or a team, and This
 * computer's other sections where it is.
 */
export function settingsSections({ local, server = false, servers = false, team, signedIn, memberships = [] }: { local: boolean; server?: boolean; servers?: boolean; team: boolean; signedIn: boolean; memberships?: Parameters<typeof teamSections>[1] | undefined }) {
  const own: Array<{ id: SettingsSection; label: string }> = APP_SECTIONS.filter((item) => (item.id === 'servers' ? servers : !(server && (item.id === 'updates' || item.id === 'bots')) && (item.id === 'appearance' || item.id === 'agents' || (item.id === 'repositories' && signedIn) || local)));
  const teams: Array<{ id: SettingsSection; label: string }> = team ? teamSections(signedIn, memberships) : [];
  return { own, teams, groups: local ? [own, teams] : [teams, own] };
}

const LOCAL_SECTIONS = new Set<SettingsSection>(['bots', 'models', 'profiles', 'secrets', 'tools', 'updates']);

/**
 * Settings is one sheet with its own section list (DESIGN.md 11.1, settings archetype): this
 * computer's sections, then the team's after a gap (Team signed out; Account and each team signed
 * in); in the browser, the team's, then Appearance. A team section the person no longer has, or one
 * of another sign-in state, shows the first of the team's.
 */
export function SettingsView(props: SettingsViewProps) {
  const { local } = props;
  const status = useHubAccount(props.team?.hub)?.status;
  const session = status?.state === 'SIGNED_IN' ? props.team?.session : undefined;
  const { teams: team, groups } = settingsSections({ local: Boolean(local), server: Boolean(local?.host.facts.server), servers: useContext(ServersContext) !== undefined, team: Boolean(props.team), signedIn: status?.state === 'SIGNED_IN', memberships: props.team?.session?.member?.memberships });
  const items = groups.flat();
  const [wanted, setWanted] = useState<SettingsSection>(props.initialSection ?? items[0]!.id);
  const go = (next: SettingsSection) => {
    setWanted(next);
    if (next !== section) props.onSection?.(next);
  };
  const section = items.some((item) => item.id === wanted) ? wanted : isTeamSection(wanted) && team[0] ? team[0].id : items[0]!.id;

  return (
    <Page width="form" notice={props.notice} side={(
      <SideList label="Settings" title="Settings">
        {groups.filter((group) => group.length).map((group, index) => (
          <List key={index}>{group.map((item) => <Row key={item.id} name={item.label} current={section === item.id} onPress={() => go(item.id)} />)}</List>
        ))}
      </SideList>
    )}>
      {isTeamSection(section) && props.team ? <TeamSettings {...props.team} section={section} openAgents={() => go('agents')} /> : null}
      {section === 'repositories' ? <RepositoriesPane {...(local ? { local } : {})} {...(session?.member ? { session } : {})} /> : null}
      {section === 'agents' ? (
        <AgentsPane
          {...(local ? { local } : {})}
          {...(session ? { session } : {})}
          {...(props.runnerIdentities ? { identities: props.runnerIdentities } : {})}
        />
      ) : null}
      {section === 'servers' ? <ServersSettings host={local && !local.cover ? local.host : undefined} /> : null}
      {section === 'appearance' ? (props.appearance.cover ? coveredPane(section, props.appearance.cover) : <AppearanceSettings {...props.appearance} />) : null}
      {local && LOCAL_SECTIONS.has(section) ? (local.cover ? coveredPane(section, local.cover) : (
        <HostContext.Provider value={local.host}>
          <LocalSettingsSection section={section} local={local} openAgents={() => go('agents')} />
        </HostContext.Provider>
      )) : null}
    </Page>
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
    facts: local.host.facts,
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
  return <Section title={APP_SECTIONS.find((item) => item.id === section)?.label ?? ''}>{cover}</Section>;
}

/**
 * Settings › Projects: each of the person's teams', then This computer's own where the
 * platform has it, kept by its engine while that is not ready. The teams' lists are read once,
 * as the pane opens.
 */
function RepositoriesPane({ local, session }: { local?: LocalSettingsProps; session?: HubSession }) {
  const memberships = orderedTeams(session?.member?.memberships ?? []);
  const read = useTeamRepositories(session?.client, memberships.map((team) => team.organizationId));
  const sections = session ? <TeamRepositorySections client={session.client} teams={memberships} read={read} /> : undefined;
  if (!local) return <Section title="Projects">{sections}</Section>;
  if (local.cover) {
    return sections ? (
      <Section title="Projects">
        {sections}
        <Section title={local.host.facts.name}>{local.cover}</Section>
      </Section>
    ) : coveredPane('repositories', local.cover);
  }
  return (
    <HostContext.Provider value={local.host}>
      <RepositorySettings
        repositories={local.repositories}
        taskCounts={local.taskCounts}
        addingRepository={local.addingRepository}
        name={local.host.facts.name}
        server={local.host.facts.server}
        {...(local.host.facts.server ? {} : { revealLabel: local.revealLabel })}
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
      {section === 'bots' ? <BotSettings client={local.host} agents={local.agents} projects={local.repositories.filter((repository) => !repository.noProject && repository.status === 'AVAILABLE')} onNewBot={local.onNewBot} /> : null}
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
 * Agents. A role whose agent is off keeps it and says so under its name; nothing falls back.
 */
function ModelSettings({
  host,
  appSettings,
  onSetAppSettings,
  onDiscoverAgentRuntimeModels,
  models,
  runtimes,
  agentRuntimesLoading,
  openAgents
}: LocalSettingsProps & { openAgents(): void }) {
  const disabledRuntimeIds = useMemo(() => new Set(appSettings.disabledRuntimeIds), [appSettings.disabledRuntimeIds]);
  const enabledRuntimes = runtimes.filter((runtime) => !disabledRuntimeIds.has(runtime.preflight.runtime.id));
  const enabledRuntimeIds = new Set(enabledRuntimes.map((runtime) => runtime.preflight.runtime.id));
  const enabledModels = models.filter((model) => enabledRuntimeIds.has(model.runtimeId));
  const selected = selectSettingsModels(enabledModels, runtimes, appSettings);
  const { connections, catalogs, active = NO_ACTIVE_SOURCES, error: connectionsError } = useConnections(connectionsStore(host));
  const connectionModels = connections ? withConnectionModels(enabledModels, catalogs) : enabledModels;
  // Each picker groups by agent, on its active source, which Settings › Agents chooses.
  const picker = {
    runtimes: enabledRuntimes, names: keptModelNames(),
    models: connectionModels,
    ...(connections ? { connections, activeConnections: active, ...(catalogs ? { connectionCatalogs: catalogs } : {}) } : {}),
    ...(onDiscoverAgentRuntimeModels ? { discover: onDiscoverAgentRuntimeModels } : {})
  };
  // The agents the roles run on that cannot start on their active source, each said once (DESIGN.md 5).
  const onSources = runtimesOnActiveSources(enabledRuntimes, connections, active, catalogs);
  const roleRuntimeIds = [
    selected.defaultRuntimeId, selected.promptRefinementRuntimeId, selected.previewRecipeGenerationRuntimeId,
    ...(selected.selectedReviewModel ? [selected.reviewRuntimeId] : [])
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
    /** Under its name: the agent is off, or the chosen model is no longer offered. */
    note?: string;
    /** Its own choice of having no model. */
    onNone?(): void;
    operation?: AgentExecutionOperation;
    /** `effort`: the one shown, where the model offers it. */
    onSelect(model: AgentModel | undefined, runtimeId: string, effort: string | undefined): void;
    onEffort?(effort: string): void;
  }) => {
    const note = input.note ?? agentOffReason(appSettings, runtimes, input.runtimeId);
    const fallback = input.fallback ?? agentDefault(input.runtimeId);
    return (
      <Row name={input.label} note={note ? <Line live><Text role="note" tone="failed">{note}</Text></Line> : null} steps={(
        <ModelMenu
          label={input.label}
          look="field"
          side="bottom"
          agents={picker}
          value={{ runtimeId: input.runtimeId, ...(input.model ? { model: input.model.model, modelProvider: input.model.modelProvider } : {}), reasoningEffort: input.effort }}
          {...(fallback ? { none: fallback } : {})} {...(input.onNone ? { onNone: input.onNone } : {})}
          {...(input.operation ? { limits: {
            agent: (runtime: AgentRuntimeState) => runtimeExecutionUnavailableReason(runtime, input.operation!),
            model: (model: AgentModel, runtime: AgentRuntimeState) => runtimeExecutionUnavailableReason(runtime, input.operation!, { model })
          } } : {})}
          onChange={(choice, model, effort) => input.onSelect(model ?? selectModel(enabledModels, undefined, choice.runtimeId), choice.runtimeId, effort)}
          {...(input.onEffort ? { onEffort: input.onEffort } : {})}
        />
      )} />
    );
  };
  // A Preview agent or model the person chose that the catalog no longer offers; an agent that cannot
  // start says why in the notice instead, since its catalog says nothing then.
  const previewRuntime = enabledRuntimes.find((runtime) => runtime.preflight.runtime.id === selected.previewRecipeGenerationRuntimeId);
  const previewGone = Boolean((appSettings.previewRecipeGenerationModel || appSettings.previewRecipeGenerationModelProvider)
    && !selected.selectedPreviewRecipeGenerationModel
    && (!previewRuntime || (previewRuntime.preflight.readiness.canStart && previewRuntime.preflight.readiness.checks.modelCatalog !== 'UNKNOWN')));
  // The agents say what each role shows, and whether a notice stands above them.
  if (agentRuntimesLoading || (!connections && !connectionsError)) return coveredPane('models', <SettingsSkeleton />);
  return (
    <Section title="Models">
      {cannotRun.length ? (
        <Notice action={<Button onPress={openAgents}>Go to Agents</Button>}>
          <FactLine facts={cannotRun} />
        </Notice>
      ) : null}
      <SettingsList>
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
          fallback: 'Each task\'s model',
          onNone: () => void onSetAppSettings({ reviewRuntimeId: null, reviewModel: null, reviewModelProvider: null, reviewReasoningEffort: null }),
          ...(selected.selectedReviewModel ? {} : { note: '' }),
          operation: 'REVIEW',
          onSelect: (model, runtimeId, effort) => void onSetAppSettings({
            reviewRuntimeId: runtimeId,
            reviewModel: model?.model ?? null,
            reviewModelProvider: model?.modelProvider ?? null,
            reviewReasoningEffort: resolveReasoningEffort(model, effort) ?? null
          }),
          onEffort: (reasoningEffort) => void onSetAppSettings({ reviewReasoningEffort: reasoningEffort || null })
        })}
      </SettingsList>
    </Section>
  );
}

interface SelectedSettingsModels {
  defaultRuntimeId: string;
  promptRefinementRuntimeId: string;
  previewRecipeGenerationRuntimeId: string;
  reviewRuntimeId: string;
  selectedDefaultModel?: AgentModel;
  selectedPromptRefinementModel?: AgentModel;
  selectedPreviewRecipeGenerationModel?: AgentModel;
  selectedReviewModel?: AgentModel;
  selectedDefaultEffort: string;
  selectedReviewEffort: string;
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
  const selectedDefaultModel = selectModel(
    models,
    appSettings.defaultModel,
    defaultRuntimeId,
    appSettings.defaultModelProvider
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
    selectedDefaultModel,
    selectedPromptRefinementModel,
    selectedPreviewRecipeGenerationModel,
    selectedReviewModel,
    selectedDefaultEffort:
      resolveReasoningEffort(selectedDefaultModel, appSettings.defaultReasoningEffort) ?? '',
    selectedReviewEffort:
      resolveReasoningEffort(selectedReviewModel, appSettings.reviewReasoningEffort) ?? ''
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
    <Section title="Tools" steps={<IconButton icon="again" label="Recheck" busy={recheck.state().busy} onPress={() => void recheck.run(onRefreshExternalTools)} />}>
      <ActionError error={recheck.error} />
      <SettingsList>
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
      </SettingsList>
      <ActionError error={installGit.error} />
    </Section>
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
    <Section title="Updates" steps={canCheck ? (
      <Button state={check.state()} busy="Checking…" disabled={busy} onPress={() => void check.run(onCheckForSoftwareUpdates)}>Check now</Button>
    ) : undefined}>
      <SettingsList>
        <Row name="Installed version" note={<Line live>{updateStatusText(softwareUpdateState)}</Line>} end={softwareUpdateState.currentVersion || 'Development build'} />
        {version && softwareUpdateState.status !== 'up-to-date' ? (
          <Row name={`Version ${version}`} note={<Line live>{updateAvailableDetail(softwareUpdateState)}</Line>}
            {...(!updateAction && softwareUpdateState.status === 'downloading' ? { end: `${Math.round(softwareUpdateState.progress?.percent ?? 0)}%` } : {})}
            steps={updateAction ? <Button look="main" state={update.state()} onPress={() => void update.run(updateAction.run)}>{updateAction.label}</Button> : null} />
        ) : null}
        <Row name="Install on quit" note="Install a downloaded update when Task Monki closes normally." steps={(
          <Switch
            label="Automatically install downloaded updates when Task Monki quits"
            checked={appSettings.autoInstallUpdatesOnQuit}
            onChange={(autoInstallUpdatesOnQuit) => void onSetAppSettings({ autoInstallUpdatesOnQuit })}
          />
        )} />
      </SettingsList>
    </Section>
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
    <Section title="Appearance">
      <SettingsList>
        <Row name="Theme" steps={(
          <ThemePresetPicker
            value={persistedThemePreset}
            mode={resolvedPreviewMode}
            onPreview={previewTheme}
            onChange={(themePreset) => onChange({ themePreset })}
          />
        )} />
        <Row name="Mode" note={theme === 'device' ? `Follows the system, now ${resolvedPreviewMode}` : undefined} steps={(
          <Segmented label="Theme mode" value={theme} onChange={(option) => void onChange({ theme: option })}
            options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'device', label: 'Device' }]} />
        )} />
      </SettingsList>
      <ThemePreview preset={themePresetDefinition(activeThemePreset).label} mode={resolvedPreviewMode} />
    </Section>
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
  const preview = useCallback((preset: string | undefined) => onPreview(preset as ThemePreset), [onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);
  const dot = (preset: ThemePreset) => <Mark accent={themeTokens(preset, mode)['--accent']} />;
  return (
    <Picker label="Theme" open={open} width="field" onHighlight={preview}
      onOpenChange={(next) => { setOpen(next); if (!next) onPreview(null); }}
      groups={[{ key: 'themes', choices: THEME_PRESETS.map((preset) => ({ value: preset.id, label: preset.label, lead: dot(preset.id), chosen: preset.id === value })) }]}
      onChoose={(preset) => { void Promise.resolve(onChange(preset as ThemePreset)).finally(() => onPreview(null)); }}
      trigger={<PickerControl look="field" label={`Theme: ${themePresetDefinition(value).label}`} value={themePresetDefinition(value).label} lead={dot(value)} aria-expanded={open}
        widest={THEME_PRESETS.reduce((left, right) => (right.label.length > left.label.length ? right : left)).label} />} />
  );
}
