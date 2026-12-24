import type {
  DiscourseAgentSelectionInput, DiscourseConversationAggregateRecord,
  DiscourseMentionCatalogSnapshot
} from '../../shared/discourse';
import {
  currentDiscourseParticipantRevisions, eligibleDiscourseRuntimeCatalog
} from '../model/discourse';
import { resolveReasoningEffort } from '../model/agentExecutionSettings';
import { runtimeExecutionUnavailableReason } from '../model/runtimeReadiness';
import { withConnectionModels, type ActiveConnections } from '../model/connections';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import { AgentModelSelector } from './AgentModelSelector';

/** This computer's connections for Discourse: each agent runs on its runtime's active source. */
export interface DiscourseConnections {
  list: readonly ConnectionSummary[];
  catalogs?: readonly ConnectionCatalog[];
  active: ActiveConnections;
}

interface DiscourseAgentSettingsProps {
  aggregate?: DiscourseConversationAggregateRecord;
  catalog: DiscourseMentionCatalogSnapshot;
  disabled: boolean;
  selections: DiscourseAgentSelectionInput[];
  /** The host runs each agent on its own runtime and model (a runner): no picker, only the peer. */
  hostChooses?: boolean;
  /** This computer's connections, by which the pickers group models; none on a runner. */
  connections?: DiscourseConnections;
  onDiscoverModels(runtimeId: string): Promise<void>;
  onTogglePeer(): void;
  onSelectionChange(selection: DiscourseAgentSelectionInput): void;
}

/** Responder controls inside the workspace sidebar, using the shared model picker. */
export function DiscourseAgentSettings({
  aggregate, catalog, disabled, selections, hostChooses = false, connections,
  onDiscoverModels, onTogglePeer, onSelectionChange
}: DiscourseAgentSettingsProps) {
  const eligible = eligibleDiscourseRuntimeCatalog(catalog);
  const models = connections ? withConnectionModels(catalog.runtimeCatalog.models, connections.catalogs) : catalog.runtimeCatalog.models;
  const currentRevisions = currentDiscourseParticipantRevisions(aggregate);
  return (
    <section className="tm-discourse-agent-config" aria-label="Agent settings">
      {hostChooses ? null : <div className="tm-discourse-agent-config__list" aria-label="Responder settings">
        {selections.map((selection, index) => {
          const entry = catalog.agents.find((candidate) => candidate.profile.id === selection.agentProfileId);
          if (!entry) return null;
          const currentRevision = currentRevisions.find((revision) => revision.agentProfileId === selection.agentProfileId);
          // A connection's own model is in its catalog, of a runtime Discourse already takes.
          const eligibleRuntime = eligible.runtimes.some((runtime) => runtime.preflight.runtime.id === selection.runtimeId);
          const selectedModel = eligible.models.find((model) => model.runtimeId === selection.runtimeId && model.id === selection.modelId)
            ?? (eligibleRuntime ? models.find((model) => model.runtimeId === selection.runtimeId && model.id === selection.modelId) : undefined);
          const fallbackSummary = selection.modelId ??
            (currentRevision?.runtimeId === selection.runtimeId ? currentRevision?.model : undefined) ??
            'Choose provider and model';
          return (
            <div className="tm-discourse-agent-config__agent" key={selection.agentProfileId}>
              <div className="tm-discourse-agent-config__identity">
                <small>{index === 0 ? 'Main agent' : 'Peer, on request'}</small>
              </div>
              <AgentModelSelector
                presentation="compact"
                label={entry.profile.displayName + ' provider and model'}
                runtimeId={selection.runtimeId ?? ''}
                modelId={selection.modelId ?? ''}
                reasoningEffort={selection.reasoningEffort}
                models={models}
                runtimes={catalog.runtimeCatalog.runtimes}
                {...(connections ? { connections: connections.list, activeConnections: connections.active, ...(connections.catalogs ? { catalogs: connections.catalogs } : {}) } : {})}
                runtimeUnavailableReason={(runtime) => runtimeExecutionUnavailableReason(runtime, 'DISCOURSE')}
                disabled={disabled}
                fallbackSummary={fallbackSummary}
                selectionUnavailable={!selectedModel}
                showSelectionError
                onDiscoverModels={onDiscoverModels}
                onSelectionChange={(runtimeId, modelId, kept) => {
                  const model = eligible.models.find((candidate) => candidate.runtimeId === runtimeId && candidate.id === modelId);
                  const reasoningEffort = selection.runtimeId === runtimeId && selection.modelId === modelId
                    ? selection.reasoningEffort : resolveReasoningEffort(model, kept);
                  onSelectionChange({ agentProfileId: selection.agentProfileId,
                    ...(runtimeId ? { runtimeId } : {}), ...(modelId ? { modelId } : {}),
                    ...(reasoningEffort ? { reasoningEffort } : {}) });
                }}
                onReasoningEffortChange={(reasoningEffort) => {
                  const { reasoningEffort: _current, ...base } = selection;
                  onSelectionChange({ ...base, ...(reasoningEffort ? { reasoningEffort } : {}) });
                }}
              />
            </div>
          );
        })}
      </div>}
      <button type="button" className="outline-button" disabled={disabled}
        onClick={onTogglePeer}>
        {selections.length > 1 ? 'Remove peer' : 'Add peer'}
      </button>
    </section>
  );
}
