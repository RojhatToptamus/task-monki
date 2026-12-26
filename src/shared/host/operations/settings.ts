import { command, id, none, object, query } from './spec';
import type { RemoteNativeSessionInput } from './remoteInputs';
import { agentRuntimeCatalogResult } from './runtimeChoices';
import type { ExternalToolProbeResult, ExternalToolStatusReport, TestExternalToolRequest, UpdateAgentNativeSessionRequest, UpdateAgentNativeSessionResult, UpdateAppSettingsRequest } from '../../contracts';

/** The host's settings, external tools, agent runtimes and agent profiles. */
export const SETTINGS_OPERATIONS = {
  getAppSettings: query<void, import('../../agent').TaskManagerAppSettings>({ parse: none, fromStores: true }),
  updateAppSettings: command<UpdateAppSettingsRequest, import('../../agent').TaskManagerAppSettings>({ parse: object('the request') }),
  getExternalToolStatus: query<void, ExternalToolStatusReport>({ parse: none }),
  /** Opens the system's own installer for Git (`ExternalToolInstall`); `tool.updated` says when Git runs. */
  installGit: command<void, void>({ parse: none }),
  testExternalTool: query<TestExternalToolRequest, ExternalToolProbeResult>({ parse: object('the request') }),
  /**
   * Through a hub, a `create` call on the runner: the runtimes a new task there may take, for New
   * task's picker, as a task's page offers them before its first turn.
   */
  getAgentRuntimeCatalog: query<void, import('../../agent').AgentRuntimeCatalog, Record<string, never>, import('../../agent').AgentRuntimeCatalog>({
    parse: none,
    remote: { access: 'create', onHost: { access: 'create' }, result: agentRuntimeCatalogResult }
  }),
  discoverAgentRuntimeModels: command<import('../../agent').AgentRuntimeId, import('../../agent').AgentRuntimeState>({ parse: id('the id') }),
  /** Through a hub, a session of the task's own, on its runtime; a runner takes only the model its operator allows. */
  updateAgentNativeSession: command<UpdateAgentNativeSessionRequest, UpdateAgentNativeSessionResult, RemoteNativeSessionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  saveAgentProfile: command<import('../../agentProfiles').SaveAgentProfileRequest, import('../../agent').TaskManagerAppSettings>({ parse: object('the request') }),
  deleteAgentProfile: command<string, import('../../agent').TaskManagerAppSettings>({ parse: id('the id') }),
} as const;
