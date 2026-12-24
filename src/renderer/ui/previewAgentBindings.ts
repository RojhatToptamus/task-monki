import type {
  AgentRuntimeCatalog,
  AgentRuntimeState,
  TaskManagerAppSettings
} from '../../shared/contracts';
import type { RendererOperations } from '../../shared/host/operations';
import type { RemoteCommands } from '../api/hubHost';
import type { AgentConversationRecords } from '../model/agentRecords';
import { runtimesOnActiveSources, type ActiveConnections } from '../model/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import type { PreviewAgentConversation } from './preview/PreviewAgentProps';

/**
 * What a Preview conversation is bound to on This computer: its operations, the steps its caller tracks
 * (as a task's page does, to hold off observing its checkout) and reads again after, the runtimes
 * and settings its agent starts on, and how its artifacts are read.
 */
export interface PreviewAgentSource {
  ops: RendererOperations;
  track?<T>(work: () => Promise<T>): Promise<T>;
  refresh(): Promise<void>;
  settings: TaskManagerAppSettings;
  catalog?: AgentRuntimeCatalog;
  discoverModels(runtimeId: string): Promise<void>;
  readArtifact(artifactId: string): Promise<string>;
  /** This computer's connections: the Preview agent runs on its runtime's active source. */
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  activeConnections?: ActiveConnections;
}

/** One task's Preview conversation, for a task's Preview tab or a repository Design's setup. */
export function previewAgentConversation(
  source: PreviewAgentSource,
  taskId: string,
  records: AgentConversationRecords,
  respond: PreviewAgentConversation['respond']
): PreviewAgentConversation {
  const { ops, settings } = source;
  const track = source.track ?? ((work) => work());
  return {
    ...records,
    models: source.catalog?.models ?? [],
    // The agent waits on its runtime's active source's own readiness, not on its own login's.
    runtimes: runtimesOnActiveSources(source.catalog?.runtimes ?? [], source.connections, source.activeConnections ?? {}, source.connectionCatalogs),
    defaults: {
      runtimeId: settings.previewRecipeGenerationRuntimeId ?? settings.defaultRuntimeId,
      model: settings.previewRecipeGenerationModel,
      modelProvider: settings.previewRecipeGenerationModelProvider
    },
    onDiscoverModels: source.discoverModels,
    send: async (text, id, chosen) => {
      await track(() => ops.sendPreviewAgentMessage({ taskId, id, text, settings: chosen }));
    },
    stop: async () => {
      await track(() => ops.stopPreviewAgent({ taskId }));
    },
    editQueued: async (id, instruction) => {
      await track(() => ops.editTaskInstruction({ taskId, id, instruction }));
    },
    respond,
    readArtifact: source.readArtifact
  };
}

/**
 * A runner task's Preview conversation, for its driver: the same records and steps through
 * the hub, on the runtime and model the runner's operator chose, so the conversation offers
 * no choice of either. A new message goes under its own id as the command's; one already in the
 * conversation is named. A queued message is changed only while its words are those read.
 */
export function hubPreviewAgentConversation(input: {
  remote: RemoteCommands;
  taskId: string;
  records: AgentConversationRecords;
  /** The runner's runtime, as its page names it; absent, the runner names none. */
  runtime?: AgentRuntimeState;
  /** Why nothing can be sent now, such as the runner being offline: the conversation keeps its place and waits. */
  held?: string;
  readArtifact(artifactId: string): Promise<string>;
}): PreviewAgentConversation {
  const { remote, taskId, records } = input;
  return {
    ...records,
    models: input.runtime?.models ?? [],
    runtimes: input.runtime ? [input.runtime] : [],
    defaults: { runtimeId: input.runtime?.preflight.runtime.id ?? '' },
    hostChooses: true,
    ...(input.held ? { disabledReason: input.held } : {}),
    send: async (text, id) => {
      const sent = records.instructions.some((item) => item.id === id);
      await (sent ? remote.sendPreviewAgentMessage({ taskId, text, id }) : remote.sendPreviewAgentMessage({ taskId, text }, { commandId: id }));
    },
    stop: () => remote.stopPreviewAgent({ taskId }),
    editQueued: async (id, instruction) => {
      const queued = records.instructions.find((item) => item.id === id);
      if (!queued) throw new Error('That message is no longer queued.');
      await remote.editTaskInstruction({ taskId, id, expected: queued.text, ...(instruction === undefined ? {} : { instruction }) });
    },
    respond: (interaction, decision) => remote.respondToInteraction({ taskId, runId: interaction.runId, interactionRequestId: interaction.id, decision }),
    readArtifact: input.readArtifact
  };
}
