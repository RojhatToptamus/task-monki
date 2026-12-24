import { WORKFLOW_PHASES } from '../../collab/domain';
import {
  type AgentProfileCatalogEntry,
  type DiscourseMentionCatalogSnapshot,
  type DiscourseMentionRepositoryEntry,
  type DiscourseMentionTaskEntry
} from '../../discourse';
import type { AgentModel } from '../../agent';
import { counter, exactKeys, fail, oneOf, opaqueId, record, timestamp, uuid, wellFormed } from '../validation';

/**
 * Discourse through a hub: what a client sends each of its operations on a runner, by type, and the
 * check of the runner's catalog. A runner runs every agent on its own task runtime and its operator's
 * default model, so a selection names no runtime, model or effort; and it takes no files with a message.
 */

/** The agents Task Monki offers, by their profile ids. */
const AGENT_PROFILES = ['builtin.lead', 'builtin.skeptic', 'builtin.verifier'] as const;
/** What a new message or a conversation asks of its agents: a chat, or none. */
const POLICIES = ['CHAT', 'NONE'] as const;
const CONTEXT_KINDS = ['TASK', 'REPOSITORY'] as const;
const TOKEN_KINDS = ['TASK', 'REPOSITORY', 'AGENT'] as const;
const AVAILABILITY = ['AVAILABLE', 'UNAVAILABLE', 'TOMBSTONED'] as const;
const ACCESS_MODES = ['FILESYSTEM_READ', 'METADATA_ONLY', 'UNAVAILABLE'] as const;
const ROLES = ['LEAD', 'SKEPTIC', 'VERIFIER', 'GENERAL'] as const;
/** One line, as the catalog shows a name. */
const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f]*$/u;

/** Words that say why an agent cannot answer on a runner: fixed, never the runtime's own, which may name its account or paths. */
export const RUNNER_AGENT_UNAVAILABLE = 'The runner cannot run this agent now.';

export interface RemoteDiscourseConversationInput { conversationId: string }
export interface RemoteListDiscourseConversationsInput { status?: 'OPEN' | 'ARCHIVED'; cursor?: string; limit?: number }
export interface RemoteListDiscourseMessagesInput { conversationId: string; beforeCursor?: string; limit?: number }
export interface RemoteDiscourseMessageByClientIdInput { conversationId: string; clientMessageId: string }
/** An agent of a conversation, by its profile alone: the runner chooses its runtime and model. */
export interface RemoteDiscourseAgent { agentProfileId: (typeof AGENT_PROFILES)[number] }
export interface RemoteDiscourseContext { entityKind: (typeof CONTEXT_KINDS)[number]; entityId: string }
export interface RemoteCreateDiscourseConversationInput {
  title: string; defaultPolicy: (typeof POLICIES)[number]; agents: RemoteDiscourseAgent[]; clientOperationId: string;
}
/** A message, with no files: a runner takes none. */
export interface RemoteSendDiscourseMessageInput {
  conversationId: string; body: string; replyToMessageId?: string; supersedesMessageId?: string; sourceMessageIds?: string[];
  context: RemoteDiscourseContext[]; clientMessageId: string; policy: (typeof POLICIES)[number]; agents: RemoteDiscourseAgent[];
  previewFingerprint?: string;
}
export interface RemoteDiscourseAcceptedSendInput { conversationId: string; acceptedSendId: string }
export interface RemoteCancelDiscourseAcceptedSendInput extends RemoteDiscourseAcceptedSendInput { expectedConversationRevision: number; clientOperationId: string }
export interface RemoteTombstoneDiscourseMessageInput { conversationId: string; messageId: string; expectedConversationRevision: number; clientOperationId: string }
export interface RemoteSetPinnedDiscourseContextInput { conversationId: string; context: RemoteDiscourseContext[]; expectedRevision: number; clientOperationId: string }
export interface RemotePreviewDiscourseContextInput { conversationId?: string; messageContext: RemoteDiscourseContext[] }
/** A draft, with no files: a runner takes none. */
export interface RemoteSaveDiscourseDraftInput {
  draftId?: string; conversationId?: string; expectedRevision?: number; body: string; replyToMessageId?: string; supersedesMessageId?: string;
  sourceMessageIds?: string[]; policy: (typeof POLICIES)[number]; agentSelections?: RemoteDiscourseAgent[]; pendingClientMessageId?: string;
  tokens: Array<{ kind: (typeof TOKEN_KINDS)[number]; entityId: string; labelSnapshot: string }>;
}
export interface RemoteDeleteDiscourseDraftInput { draftId: string; expectedRevision: number }
export interface RemoteRenameDiscourseConversationInput { conversationId: string; title: string; expectedRevision: number; clientOperationId: string }
export interface RemoteSetDiscourseConversationReadInput { conversationId: string; readOrdinal: number; expectedRevision: number; clientOperationId: string }
export interface RemoteSetDiscourseConversationArchivedInput { conversationId: string; archived: boolean; expectedRevision: number; clientOperationId: string }
export interface RemoteDeleteDiscourseConversationInput { conversationId: string; expectedRevision: number; clientOperationId: string }
export interface RemoteStopDiscourseWaveInput { conversationId: string; waveId: string; clientOperationId: string; reason: string }
export interface RemoteConfirmDiscourseWaveContextInput {
  conversationId: string; waveId: string; previewFingerprint: string; expectedWaveRevision: number; clientOperationId: string;
}
/** An operation that takes nothing: an empty object, which a page that sends nothing sends too. */
export type RemoteNoDiscourseInput = Record<string, never>;

// What crosses.

/** The most the catalog lists through a hub: a runner's tasks and repositories, and its models. */
export const DISCOURSE_CATALOG_LIMITS = { tasks: 5_000, repositories: 500, models: 200, agents: AGENT_PROFILES.length } as const;
const NAME_CHARACTERS = 500;

function line(value: unknown, label: string, most = NAME_CHARACTERS): string {
  if (typeof value !== 'string' || value.length > most || !ONE_LINE.test(value)) fail(`${label} must be one line of text`);
  wellFormed(value, label);
  return value;
}

function optionalLine(source: Record<string, unknown>, key: string): Record<string, string> {
  return source[key] === undefined ? {} : { [key]: line(source[key], key) };
}

function list(value: unknown, label: string, most: number): unknown[] {
  if (!Array.isArray(value) || value.length > most) fail(`${label} must be a bounded list`);
  return value;
}

function agentEntry(value: unknown): AgentProfileCatalogEntry {
  const entry = record(value, 'an agent');
  exactKeys(entry, ['profile', 'availability'], ['unavailableReason', 'configurationRequired', 'resolvedSettings'], 'an agent');
  const profile = record(entry.profile, 'profile');
  exactKeys(profile, ['id', 'displayName', 'roleTemplate', 'defaultModelPolicy', 'defaultReasoningPolicy', 'roleContractVersion', 'revision'], [], 'profile');
  counter(profile, 'roleContractVersion', 1);
  counter(profile, 'revision', 1);
  if (profile.defaultModelPolicy !== 'APP_DEFAULT_OR_PROVIDER_DEFAULT' || profile.defaultReasoningPolicy !== 'APP_DEFAULT_OR_MODEL_DEFAULT') fail('profile names its default policies');
  const availability = oneOf(entry.availability, ['AVAILABLE', 'UNAVAILABLE'] as const, 'availability');
  // Why an agent cannot answer is said in the runner's fixed words, never its runtime's.
  if (entry.unavailableReason !== undefined && entry.unavailableReason !== RUNNER_AGENT_UNAVAILABLE) fail('unavailableReason must be the runner\'s words');
  if (entry.configurationRequired !== undefined && typeof entry.configurationRequired !== 'boolean') fail('configurationRequired must be a boolean');
  let resolvedSettings: AgentProfileCatalogEntry['resolvedSettings'];
  if (entry.resolvedSettings !== undefined) {
    const settings = record(entry.resolvedSettings, 'resolvedSettings');
    exactKeys(settings, ['runtimeId', 'modelId', 'model'], ['modelProvider', 'reasoningEffort', 'serviceTier'], 'resolvedSettings');
    resolvedSettings = {
      runtimeId: line(settings.runtimeId, 'runtimeId'), modelId: line(settings.modelId, 'modelId'), model: line(settings.model, 'model'),
      ...optionalLine(settings, 'modelProvider'), ...optionalLine(settings, 'reasoningEffort'), ...optionalLine(settings, 'serviceTier')
    };
  }
  return {
    profile: {
      id: oneOf(profile.id, AGENT_PROFILES, 'profile.id'), displayName: line(profile.displayName, 'profile.displayName'),
      roleTemplate: oneOf(profile.roleTemplate, ROLES, 'profile.roleTemplate'), defaultModelPolicy: 'APP_DEFAULT_OR_PROVIDER_DEFAULT',
      defaultReasoningPolicy: 'APP_DEFAULT_OR_MODEL_DEFAULT', roleContractVersion: profile.roleContractVersion as number, revision: profile.revision as number
    },
    availability,
    ...(entry.unavailableReason !== undefined ? { unavailableReason: RUNNER_AGENT_UNAVAILABLE } : {}),
    ...(entry.configurationRequired !== undefined ? { configurationRequired: entry.configurationRequired as boolean } : {}),
    ...(resolvedSettings ? { resolvedSettings } : {})
  };
}

/** A model as the page names it, without the runtime's own metadata. */
/** A model as a runner's answer carries it: Discourse's catalog's, and a connection's catalog's. */
export function modelEntry(value: unknown): AgentModel {
  const model = record(value, 'a model');
  exactKeys(model, ['id', 'runtimeId', 'model', 'displayName', 'hidden', 'supportedReasoningEfforts', 'serviceTiers', 'inputModalities', 'isDefault'],
    ['modelProvider', 'defaultReasoningEffort'], 'a model');
  const strings = (key: string) => list(model[key], key, 32).map((item, index) => line(item, `${key}[${index}]`, 100));
  for (const key of ['hidden', 'isDefault']) if (typeof model[key] !== 'boolean') fail(`${key} must be a boolean`);
  return {
    id: line(model.id, 'id'), runtimeId: line(model.runtimeId, 'runtimeId'), model: line(model.model, 'model'), displayName: line(model.displayName, 'displayName'),
    hidden: model.hidden as boolean, supportedReasoningEfforts: strings('supportedReasoningEfforts'), serviceTiers: strings('serviceTiers'),
    inputModalities: strings('inputModalities'), isDefault: model.isDefault as boolean,
    ...optionalLine(model, 'modelProvider'), ...optionalLine(model, 'defaultReasoningEffort')
  } as AgentModel;
}

function taskEntry(value: unknown): DiscourseMentionTaskEntry {
  const task = record(value, 'a task');
  exactKeys(task, ['id', 'title', 'repositoryName', 'workflowPhase', 'availability', 'archived'], ['repositoryId'], 'a task');
  uuid(task, 'id');
  if (task.repositoryId !== undefined) uuid(task, 'repositoryId');
  if (typeof task.archived !== 'boolean') fail('archived must be a boolean');
  return {
    id: task.id as string, title: line(task.title, 'title'), ...(task.repositoryId !== undefined ? { repositoryId: task.repositoryId as string } : {}),
    repositoryName: line(task.repositoryName, 'repositoryName'), workflowPhase: oneOf(task.workflowPhase, WORKFLOW_PHASES, 'workflowPhase'),
    availability: oneOf(task.availability, AVAILABILITY, 'availability'), archived: task.archived
  };
}

/** A repository by its id and name: never its path on the runner, nor why it is unavailable there, which may name one. */
function repositoryEntry(value: unknown): DiscourseMentionRepositoryEntry {
  const repository = record(value, 'a repository');
  if (repository.displayPath !== undefined && repository.displayPath !== '') fail('a repository is named, never by its path on the runner');
  exactKeys(repository, ['id', 'displayName', 'taskCount', 'availability', 'accessMode'], ['displayPath'], 'a repository');
  uuid(repository, 'id');
  counter(repository, 'taskCount', 0);
  // Through a hub a repository has no path to show.
  return {
    id: repository.id as string, displayName: line(repository.displayName, 'displayName'), taskCount: repository.taskCount as number,
    availability: oneOf(repository.availability, AVAILABILITY, 'availability'), accessMode: oneOf(repository.accessMode, ACCESS_MODES, 'accessMode')
  } as DiscourseMentionRepositoryEntry;
}

/**
 * What `getDiscourseMentionCatalog` answers through a hub, rebuilt from the fields Task Monki knows:
 * the agents, each answering on the runner's own runtime, in fixed words where it cannot; the
 * models by name; and the runner's tasks and repositories by name, never by its paths. No runtime's
 * state crosses: its account, its configuration and its readiness are the operator's.
 */
export function discourseMentionCatalogResult(value: unknown): DiscourseMentionCatalogSnapshot {
  const catalog = record(value, 'the catalog');
  exactKeys(catalog, ['agents', 'runtimeCatalog', 'tasks', 'repositories', 'refreshedAt'], [], 'the catalog');
  const runtimes = record(catalog.runtimeCatalog, 'runtimeCatalog');
  exactKeys(runtimes, ['runtimes', 'models', 'defaultRuntimeId', 'refreshedAt'], [], 'runtimeCatalog');
  if (!Array.isArray(runtimes.runtimes) || runtimes.runtimes.length > 0) fail('runtimeCatalog.runtimes must be empty: a runner\'s runtimes are its operator\'s');
  opaqueId(runtimes, 'defaultRuntimeId');
  timestamp(runtimes, 'refreshedAt');
  timestamp(catalog, 'refreshedAt');
  return {
    agents: list(catalog.agents, 'agents', DISCOURSE_CATALOG_LIMITS.agents).map(agentEntry),
    runtimeCatalog: {
      runtimes: [], models: list(runtimes.models, 'models', DISCOURSE_CATALOG_LIMITS.models).map(modelEntry),
      defaultRuntimeId: runtimes.defaultRuntimeId as string, refreshedAt: runtimes.refreshedAt as string
    },
    tasks: list(catalog.tasks, 'tasks', DISCOURSE_CATALOG_LIMITS.tasks).map(taskEntry),
    repositories: list(catalog.repositories, 'repositories', DISCOURSE_CATALOG_LIMITS.repositories).map(repositoryEntry),
    refreshedAt: catalog.refreshedAt as string
  };
}
