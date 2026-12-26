import { createContext, useContext } from 'react';
import type { HostClient } from '../../api/hostClient';
import type { ConnectionSummary } from '../../../shared/connections';
import type { ConnectionCatalog } from '../../../shared/connectionCatalog';
import type { ActiveConnections } from '../../model/connections';
import type { ListedTaskFacts } from '../TaskPageSkeleton';
import type { AgentExecutionSettings, AgentRuntimeCatalog, TaskManagerAppSettings, TaskReviewDraft } from '../../../shared/contracts';
import type { KeptWords } from '../chat/chatHostBinding';
import type { useTaskDraftStore } from '../useTaskDraftStore';

/**
 * What This computer's workspace gives the page of a task on it: its host, its agents' runtimes and
 * models, the settings that choose them for reviews, Ask and the preview agent, and what it keeps
 * by task while the person looks elsewhere: drafts, and what its board lists. A runner's agent
 * comes with its task's page; a Preview conversation's proposal is read from its host
 * (`usePreviewProposal`).
 */
export interface LocalWorkspace {
  /** This computer's host, which serves the page of a task on it. */
  host: HostClient;
  settings: TaskManagerAppSettings;
  /** The agent and model that new work starts with. */
  usualAgent: AgentExecutionSettings & { runtimeId: string };
  catalog?: AgentRuntimeCatalog;
  /** The agents have not answered yet: whether they can take a turn, and with which models, is not known. */
  agentsReading?: boolean;
  discoverModels(runtimeId: string): Promise<void>;
  /** Reads the runtimes again, after a change to a provider's session. */
  refreshCatalog(): Promise<void>;
  agentDrafts: ReturnType<typeof useTaskDraftStore<KeptWords>>;
  reviewDrafts: ReturnType<typeof useTaskDraftStore<TaskReviewDraft>>;
  /** What the board already says of the task, while its page reads the rest. */
  listed(taskId: string): ListedTaskFacts | undefined;
  /** This computer's connections, once read: its pickers group models by them. */
  connections?: readonly ConnectionSummary[];
  /** Each connection's models, which its pickers offer under it. */
  connectionCatalogs?: readonly ConnectionCatalog[];
  /** Each provider's active source, which a turn that names no connection runs on. */
  activeConnections?: ActiveConnections;
}

/** Provided where the app has This computer; a task on This computer reads its workspace from it. */
export const LocalWorkspaceContext = createContext<LocalWorkspace | undefined>(undefined);

export function useLocalWorkspace(): LocalWorkspace | undefined {
  return useContext(LocalWorkspaceContext);
}
