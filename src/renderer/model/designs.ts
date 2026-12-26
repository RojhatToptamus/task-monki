import type { ChatRecords } from './chat/chatThread';
import type {
  AgentModel,
  AgentRuntimeState,
  AgentRuntimeCatalog,
  ConversationRecords,
  DesignCanvasTarget,
  DesignConversationPage,
  DesignConversationEntry,
  DesignDetailSnapshot,
  DesignListItem,
  DesignRevision,
  DesignStatus
} from '../../shared/contracts';
import type { DesignCanvasBounds } from '../../shared/designCanvas';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import { runtimeFact } from './runtimeReadiness';

export type DesignProjectStatus = DesignStatus | 'RUNNING';

export type DesignProjectSummary = DesignListItem;

export type DesignProjectDetail = DesignDetailSnapshot;

export type DesignWorkspaceLayoutMode = 'chat' | 'split' | 'canvas';

export interface DesignWorkspaceLayoutView {
  availableModes: readonly DesignWorkspaceLayoutMode[];
  splitAvailable: boolean;
  mainWidth: number;
}

export type DesignCanvasPresentation =
  | { kind: 'DESKTOP_ONLY'; title: string; detail: string }
  | { kind: 'HIDDEN'; title: string; detail: string }
  | { kind: 'PLACEHOLDER'; title: string; detail: string; restart: boolean; failed?: boolean }
  | { kind: 'NATIVE'; target: DesignCanvasTarget; progress: boolean };

export interface DesignCanvasExternalLinkRequest {
  designId: string;
  pendingId: string;
  destinationHost: string;
}

export type DesignCanvasClientEvent =
  | { kind: 'EXTERNAL_LINK_REQUESTED'; request: DesignCanvasExternalLinkRequest }
  | { kind: 'LOAD_FAILED'; designId: string; generationId: string };

export function designProjectStatus(project: DesignProjectDetail): DesignProjectStatus {
  if (
    project.design.status === 'STARTING' &&
    project.currentRun &&
    ['QUEUED', 'STARTING', 'RUNNING'].includes(project.currentRun.status)
  ) {
    return 'RUNNING';
  }
  return project.design.status;
}

export function sortedDesignProjects<T extends DesignProjectSummary>(
  projects: readonly T[]
): T[] {
  return [...projects].sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title)
  );
}

export function designCanvasPresentation(input: {
  project: DesignProjectDetail;
  desktopAvailable: boolean;
  occluded: boolean;
}): DesignCanvasPresentation {
  const { canvas } = input.project;
  const displayStatus = designProjectStatus(input.project);
  if (!input.desktopAvailable) {
    return {
      kind: 'DESKTOP_ONLY',
      title: 'Canvas is available in the desktop app',
      detail: 'Open this Design in Task Monki for macOS.'
    };
  }
  if (input.occluded) {
    return {
      kind: 'HIDDEN',
      title: 'Preview hidden',
      detail: ''
    };
  }
  if (
    (canvas.state === 'READY' || canvas.state === 'PREVIEWING') &&
    canvas.target
  ) {
    return {
      kind: 'NATIVE',
      target: canvas.target,
      progress: canvas.state === 'PREVIEWING'
    };
  }
  if (canvas.state === 'RESTART_REQUIRED') {
    return {
      kind: 'PLACEHOLDER',
      title: 'Preview stopped',
      detail: canvas.detail ?? 'Restart it to see the last version.',
      restart: input.project.actions.canRestart
    };
  }
  if (canvas.state === 'UPDATING') {
    return {
      kind: 'PLACEHOLDER',
      title: 'Updating preview',
      detail: canvas.detail ?? 'The new version is almost ready.',
      restart: false
    };
  }
  if (displayStatus === 'ARCHIVED') {
    return {
      kind: 'PLACEHOLDER',
      title: 'Design archived',
      detail: 'It has no finished version.',
      restart: false
    };
  }
  if (displayStatus === 'NEEDS_ATTENTION') {
    return {
      kind: 'PLACEHOLDER',
      title: 'No preview yet',
      detail: canvas.detail ?? input.project.turns.at(-1)?.failureReason ??
        'Send a message to try again.',
      restart: input.project.actions.canRestart,
      failed: true
    };
  }
  return {
    kind: 'PLACEHOLDER',
    title: displayStatus === 'STARTING' ? 'Preparing workspace' : 'Building first preview',
    detail: canvas.detail ?? 'It appears here when it is ready.',
    restart: false
  };
}

/**
 * What the canvas asks of the page, from its own events, within bounds: a link to approve
 * by the host it names, or a revision that did not load.
 */
export function designCanvasClientEvent(event: unknown): DesignCanvasClientEvent | undefined {
  const value = objectRecord(event);
  const designId = boundedNonEmptyString(value?.designId, 128);
  if (!value || !designId) return undefined;
  if (value.type === 'external-link-requested') {
    const pendingId = boundedNonEmptyString(value.pendingId, 128);
    const destinationHost = boundedNonEmptyString(value.destinationHost, 512);
    if (!pendingId || !destinationHost) return undefined;
    return { kind: 'EXTERNAL_LINK_REQUESTED', request: { designId, pendingId, destinationHost } };
  }
  if (value.type === 'load-failed') {
    const generationId = boundedNonEmptyString(value.generationId, 128);
    if (!generationId || !boundedNonEmptyString(value.reason, 2_000)) return undefined;
    return { kind: 'LOAD_FAILED', designId, generationId };
  }
  return undefined;
}

export function eligibleDesignRuntimeCatalog(
  catalog: AgentRuntimeCatalog
): AgentRuntimeCatalog {
  const runtimes = [...catalog.runtimes];
  const runtimeIds = new Set(
    runtimes.map((runtime) => runtime.preflight.runtime.id)
  );
  const models = catalog.models.filter((model) => runtimeIds.has(model.runtimeId));
  const supportedModels = supportedDesignModels(runtimes, models);
  const supportedModelRuntimeIds = new Set(
    supportedModels.map((model) => model.runtimeId)
  );
  return {
    ...catalog,
    runtimes,
    models,
    defaultRuntimeId: supportedModelRuntimeIds.has(catalog.defaultRuntimeId)
      ? catalog.defaultRuntimeId
      : runtimes.find((runtime) =>
          supportedModelRuntimeIds.has(runtime.preflight.runtime.id)
        )?.preflight.runtime.id ??
        (runtimeIds.has(catalog.defaultRuntimeId)
          ? catalog.defaultRuntimeId
          : runtimes[0]?.preflight.runtime.id ?? catalog.defaultRuntimeId)
  };
}

export function supportedDesignModels(
  runtimes: readonly AgentRuntimeState[],
  models: readonly AgentModel[]
): AgentModel[] {
  const runtimeById = new Map(
    runtimes.map((runtime) => [runtime.preflight.runtime.id, runtime] as const)
  );
  return models.filter((model) => {
    const runtime = runtimeById.get(model.runtimeId);
    return Boolean(
      runtime?.preflight.readiness.canStart &&
        projectAgentExecutionSupport(
          runtime.preflight.capabilities,
          'DESIGN',
          { model }
        ).supported
    );
  });
}

export function designModelUnavailableReason(
  runtime: AgentRuntimeState,
  model: AgentModel
): string | undefined {
  const support = projectAgentExecutionSupport(
    runtime.preflight.capabilities,
    'DESIGN',
    { model }
  );
  return support.supported ? undefined : support.reason;
}

export function designRuntimeUnavailableReason(
  runtime: AgentRuntimeState,
  models: readonly AgentModel[]
): string | undefined {
  const runtimeId = runtime.preflight.runtime.id;
  // Why it cannot start, in Task Monki's few words, as every composer says it (DESIGN.md 5).
  if (!runtime.preflight.readiness.canStart) return runtimeFact(runtime).text;
  if (
    runtime.preflight.capabilities.modelCatalog.activation === 'EXPLICIT' &&
    runtime.preflight.readiness.checks.modelCatalog !== 'AVAILABLE'
  ) {
    return undefined;
  }
  const runtimeSupport = projectAgentExecutionSupport(
    runtime.preflight.capabilities,
    'DESIGN'
  );
  if (!runtimeSupport.supported) return runtimeSupport.reason;
  const runtimeModels = models.filter((model) => model.runtimeId === runtimeId);
  const modelResults = runtimeModels.map((model) =>
    projectAgentExecutionSupport(runtime.preflight.capabilities, 'DESIGN', {
      model
    })
  );
  if (modelResults.some((result) => result.supported)) return undefined;
  const exactModelReason = modelResults.find(
    (result): result is { supported: false; reason: string } => !result.supported
  )?.reason;
  if (exactModelReason) return exactModelReason;
  for (const model of runtime.models) {
    const support = projectAgentExecutionSupport(
      runtime.preflight.capabilities,
      'DESIGN',
      { model }
    );
    if (!support.supported) return support.reason;
  }
  return 'This agent has no model that can design.';
}

/** The Design with a page of its older turns before those it shows. */
export function mergeDesignConversationPage(project: DesignProjectDetail, page: DesignConversationPage): DesignProjectDetail {
  return { ...project, ...joined(page, project), previousConversationCursor: page.previousCursor };
}

/** The Design as it was read again, with the older turns that the page already read. */
export function mergeDesignDetailHistory(current: DesignProjectDetail | undefined, next: DesignProjectDetail): DesignProjectDetail {
  if (!current || current.design.id !== next.design.id || current.conversation.length <= next.conversation.length) return next;
  return { ...next, ...joined({ entries: current.conversation, chat: current.chat }, next), previousConversationCursor: current.previousConversationCursor };
}

/** Older turns and newer ones as one; where both hold a record, the newer reading counts. */
function joined(older: Pick<DesignConversationPage, 'entries' | 'chat'>, newer: DesignProjectDetail): Pick<DesignProjectDetail, 'conversation' | 'turns' | 'chat'> {
  const conversation = byId(older.entries, newer.conversation, (entry) => entry.turn.id).sort((left, right) => left.turn.order - right.turn.order);
  const id = (record: { id: string }) => record.id;
  return {
    conversation,
    turns: conversation.map((entry) => entry.turn),
    chat: {
      chats: newer.chat.chats,
      runs: byId(older.chat.runs, newer.chat.runs, id),
      messages: byId(older.chat.messages, newer.chat.messages, id),
      items: byId(older.chat.items, newer.chat.items, id),
      plans: byId(older.chat.plans, newer.chat.plans, id),
      sessions: byId(older.chat.sessions, newer.chat.sessions, id),
      interactions: byId(older.chat.interactions, newer.chat.interactions, id)
    }
  };
}

function byId<T>(older: readonly T[], newer: readonly T[], id: (record: T) => string): T[] {
  return [...new Map([...older, ...newer].map((record) => [id(record), record])).values()];
}

/** The Design's records as the shared chat view reads them, or those of its preview's chat. */
export function designChatRecords(project: DesignProjectDetail, chat: ConversationRecords = project.chat): ChatRecords {
  return {
    task: project.task, chats: chat.chats, chatMessages: chat.messages, chatDrafts: {}, runs: chat.runs, agentItems: chat.items, agentPlanRevisions: chat.plans,
    agentSessions: chat.sessions, interactionRequests: chat.interactions, attachments: project.attachments, worktrees: project.currentWorktree ? [project.currentWorktree] : [], events: []
  };
}

export interface DesignTurnMark {
  words: string;
  failed?: true;
  detail?: string;
  /** The version that the turn ended in. */
  revision?: DesignRevision;
}

/** What a turn of a Design came to, beside what its agent said: a version, no change, or why there is none. */
export function designTurnMark(project: DesignProjectDetail, runId: string): DesignTurnMark | undefined {
  const entry = project.conversation.find(({ turn }) => turn.runId === runId);
  if (!entry) return undefined;
  const { turn, readyRevision } = entry;
  if (readyRevision) return { words: `Version ${readyRevision.ordinal}`, revision: readyRevision };
  const run = project.chat.runs.find((candidate) => candidate.id === runId);
  if (turn.outcome === undefined) return run?.status === 'COMPLETED' ? { words: 'Preparing the preview' } : undefined;
  if (turn.outcome === 'NO_CHANGE') return { words: 'No visual change' };
  // The chat says itself how the agent's own turn ended.
  if ((turn.outcome === 'FAILED' || turn.outcome === 'NEEDS_ATTENTION') && run?.status === 'COMPLETED') {
    return { words: 'No new version', failed: true, ...(turn.failureReason ? { detail: turn.failureReason } : {}) };
  }
  return undefined;
}

export function finiteDesignCanvasBounds(
  rect: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>
): DesignCanvasBounds | undefined {
  const bounds = {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  };
  if (
    !Object.values(bounds).every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return undefined;
  }
  return bounds;
}

export function designWorkspaceLayout(width: number): DesignWorkspaceLayoutView {
  const mainWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  const splitAvailable = mainWidth >= 780;
  return { mainWidth, splitAvailable, availableModes: splitAvailable ? ['chat', 'split', 'canvas'] : ['chat', 'canvas'] };
}

export function formatDesignUpdatedAt(value: string, now = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Recently';
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit'
    }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric'
  }).format(date);
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

function boundedNonEmptyString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    return undefined;
  }
  return value.trim() === value ? value : undefined;
}
