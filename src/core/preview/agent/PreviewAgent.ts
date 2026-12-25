import type { AgentExecutionSettings, Task, TaskIteration, WorktreeRecord } from '../../../shared/contracts';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { PREVIEW_AGENT_DEVELOPER_INSTRUCTIONS } from '../../../shared/promptTemplates';
import { UserFacingError } from '../../../shared/userFacingError';
import type { AgentOrchestrator } from '../../agent/AgentOrchestrator';
import type { AgentRuntimeAdapter } from '../../agent/AgentRuntimeAdapter';
import type { ClientToolHandler } from '../../agent/clientTools/ClientToolBridge';
import { mergeRunSettings } from '../../app/AgentRunSettingsPolicy';
import { appBlock } from '../../chat/chatPrompts';
import type { SideChatKind } from '../../chat/ChatTurns';
import type { AppEventBus } from '../../runner/AppEventBus';
import type { SqliteTaskStore } from '../../storage/SqliteTaskStore';
import type { ApplicationPreviewService } from '../ApplicationPreviewService';
import type { PreviewRecipeGenerationService } from '../generation/PreviewRecipeGenerationService';
import { PreviewFailure } from '../PreviewFailure';
import { describePreviewState, EXPIRED_LOGS_REPORT, PREVIEW_LOG_READ_BYTES, previewLogsReport, previewRepositoryRows, previewStatusReport, proposalReport } from './PreviewAgentTools';
import {
  INSPECT_PREVIEW_TOOL_DEFINITION,
  PROPOSE_PREVIEW_CONFIGURATION_TOOL_DEFINITION,
  parseInspectPreviewArguments,
  parseProposePreviewConfigurationArguments
} from './PreviewClientToolContract';

export interface PreviewAgentContext {
  task: Task;
  iteration: TaskIteration;
  worktree: WorktreeRecord;
}

export interface PreviewAgentOptions {
  store: Pick<SqliteTaskStore, 'getRun' | 'getBoardSnapshot'>;
  agents: Pick<AgentOrchestrator, 'assertSideChatFilesUnchanged'>;
  events: Pick<AppEventBus, 'emit'>;
  applications: Pick<ApplicationPreviewService, 'read' | 'readFile' | 'host' | 'name'>;
  proposals: PreviewRecipeGenerationService;
  /** The task, iteration and verified worktree whose preview the chat is about. */
  requireContext(taskId: string): Promise<PreviewAgentContext>;
  /** Runtime, model and provider defaults from Settings; the chat's own choice overrides them. */
  defaultSettings(): AgentExecutionSettings;
}

/**
 * The side chat of a preview. Its agent reads the preview's state and proposes its configuration
 * through tools of the app; saving, starting and approving stay with the person.
 */
export class PreviewAgent implements SideChatKind {
  constructor(private readonly options: PreviewAgentOptions) {}

  standingRules(folder: string): string {
    return `${PREVIEW_AGENT_DEVELOPER_INSTRUCTIONS}\n\nThe project is a read-only copy at ${folder}, brought up to date before each message.`;
  }

  defaultSettings(): AgentExecutionSettings {
    return this.options.defaultSettings();
  }

  async state(worktree: WorktreeRecord): Promise<string> {
    return appBlock(`preview state: ${describePreviewState(await this.options.applications.read(worktree), this.options.proposals.get(worktree.taskId).draft)}`);
  }

  /** The app-owned tools a Preview run may call. */
  handlers(): ClientToolHandler[] {
    return [
      {
        definition: INSPECT_PREVIEW_TOOL_DEFINITION,
        call: async ({ runId, arguments: value }) => {
          const request = parseInspectPreviewArguments(value);
          const { context, snapshot } = await this.previewFor(runId);
          if (request.what === 'status') {
            const file = await this.options.applications.readFile(context.worktree);
            const { repositories } = await this.options.store.getBoardSnapshot();
            const project = repositories.find((repository) => repository.id === context.task.repositoryId);
            return {
              text: previewStatusReport({
                snapshot, configurationFile: file.file?.name, proposal: this.options.proposals.get(context.task.id).draft,
                repositories: previewRepositoryRows(repositories, project)
              })
            };
          }
          const attempt = snapshot.status?.candidate ?? snapshot.status?.latest ?? snapshot.status?.active;
          if (!attempt) return { text: 'There are no runs yet, so there are no logs. Read the configuration and project files instead.' };
          const logs = await (await this.options.applications.host())
            .logs(this.options.applications.name(context.worktree), attempt.id, { source: request.source, maxBytes: PREVIEW_LOG_READ_BYTES })
            .catch((error: unknown) => {
              // Run logs live only as long as the runtime that captured them; the state and configuration remain.
              if (error instanceof PreviewFailure && error.code === 'ATTEMPT_EXPIRED') return undefined;
              throw error;
            });
          if (!logs) return { text: EXPIRED_LOGS_REPORT };
          return { text: previewLogsReport({ attempt, source: request.source, text: logs.text, truncated: logs.truncated, lines: request.lines }) };
        }
      },
      {
        definition: PROPOSE_PREVIEW_CONFIGURATION_TOOL_DEFINITION,
        call: async ({ runId, arguments: value }) => {
          const proposal = parseProposePreviewConfigurationArguments(value);
          const { context } = await this.previewFor(runId);
          await this.options.agents.assertSideChatFilesUnchanged(runId);
          const result = await this.options.proposals.propose({ taskId: context.task.id, worktreePath: context.worktree.worktreePath, ...proposal });
          if (result.status === 'READY') this.publishProposals(context);
          return { text: proposalReport(result) };
        }
      }
    ];
  }

  /** Tells the renderer the proposal state of a task changed. */
  publishProposals(context: PreviewAgentContext): void {
    this.options.events.emit({
      type: 'preview.recipe-generation.updated',
      taskId: context.task.id,
      iterationId: context.iteration.id,
      worktreeId: context.worktree.id,
      payload: this.options.proposals.get(context.task.id),
      at: now()
    });
  }

  private async previewFor(runId: string) {
    const run = await this.options.store.getRun(runId);
    if (!run || run.mode !== 'PREVIEW') throw new Error('This tool is available only to the Preview agent.');
    const context = await this.options.requireContext(run.taskId);
    if (context.worktree.id !== run.worktreeId) throw new Error('The task worktree changed. Ask the person to start a new conversation.');
    return { run, context, snapshot: await this.options.applications.read(context.worktree) };
  }
}

function now(): string {
  return new Date().toISOString();
}

/**
 * Resolves read-only analysis execution, allowing explicit folder inspection requests,
 * and never a silently substituted model. Settings validation and every turn use the same rule.
 */
export async function resolvePreviewAgentExecution(
  adapter: AgentRuntimeAdapter,
  requested: AgentExecutionSettings
): Promise<AgentExecutionSettings> {
  if (requested.runtimeId !== undefined && requested.runtimeId !== adapter.descriptor.id) {
    throw new Error('Agent runtime and execution settings runtime must match.');
  }
  const support = projectAgentExecutionSupport(await adapter.capabilities(), 'PREVIEW_AGENT');
  if (!support.supported) throw new UserFacingError(`${adapter.descriptor.displayName}: ${support.reason}`);
  const resolved = await adapter.resolveExecution({
    settings: {
      ...mergeRunSettings({ readOnly: true, settings: [{ ...requested, runtimeId: adapter.descriptor.id }] }),
      approvalPolicy: 'on-request'
    },
    attachments: []
  });
  if (resolved.settings.runtimeId !== adapter.descriptor.id || resolved.model.runtimeId !== adapter.descriptor.id) {
    throw new Error(`${adapter.descriptor.displayName} returned execution settings for another runtime.`);
  }
  const model = requested.model?.trim();
  if (model && (resolved.model.model !== model || resolved.settings.model !== model)) {
    throw new Error(`${adapter.descriptor.displayName} did not resolve the selected Preview model.`);
  }
  const provider = requested.modelProvider?.trim();
  if (provider && (resolved.model.modelProvider !== provider || resolved.settings.modelProvider !== provider)) {
    throw new Error(`${adapter.descriptor.displayName} did not resolve the selected Preview model provider.`);
  }
  return resolved.settings;
}
