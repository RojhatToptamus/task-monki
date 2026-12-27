import { parseReviewResponse, type AgentItemRecord, type AgentPlanRevisionRecord, type ReviewRequestRecord, type ReviewResponseAnswer, type RunRecord, type Task, type InteractionRequestRecord, type DomainEvent } from '../../shared/contracts';
import type { ChatMessage } from '../../shared/chat';
import { openSessionPerson, startersOf } from '../../shared/turnOwners';
import { buildRunActivityProjection } from './runActivity';
import { buildOverviewRunActivityRows, type OverviewActivityLeaf, type OverviewActivityRow } from './overviewRunActivity';

export type SessionStep =
  | { key: string; at: string; kind: 'tool'; row: OverviewActivityRow }
  | { key: string; at: string; kind: 'reasoning'; text: string; seconds?: number; active: boolean };

export type SessionEntry =
  /** An agent message replying to a review request carries its answers, taken out of its text. */
  | {
    key: string; at: string; kind: 'message'; author: 'You' | 'Agent'; text: string; status?: string; answers?: ReviewResponseAnswer[];
    /** The verified person whose words a message is, when not this profile's own user (a teammate's request, a driver through the hub). */
    from?: string;
    /** The message, where nobody knows whether its agent got it: the person can send it again. */
    resendId?: string;
  }
  | { key: string; at: string; kind: 'steps'; steps: SessionStep[] }
  | { key: string; at: string; kind: 'interaction'; interaction: InteractionRequestRecord }
  | { key: string; at: string; kind: 'plan'; plan: AgentPlanRevisionRecord };

/** Words of one provider item streamed since the last read (`liveOutput`). */
export interface LiveMessage {
  /** A command's output; absent on the agent's words. */
  command?: true;
  /** The provider item the words belong to: its stored item's `providerItemId`. */
  itemId: string;
  text: string;
  at: string;
  /** When the words began, by the clock of the turn's own host: their place among its steps. Without it they stand last. */
  begunAt?: string;
  /** How much text the stored item held when these words began; a read of it with other text replaces them. */
  after: number;
}

export type SessionTurnState = 'active' | 'completed' | 'stopped' | 'failed' | 'interrupted';

export type SessionTurnOpener =
  /** A follow-up sent from the Review tab carries its request item by item. */
  | { kind: 'prompt'; key: string; text: string; at: string; reviewRequest?: ReviewRequestRecord; from?: string }
  /** A turn asked for without words: retried or continued, by `from` where a person did it elsewhere. */
  | { kind: 'marker'; key: string; label: string; at: string; from?: string };

export interface SessionTurn {
  key: string;
  run: RunRecord;
  opener?: SessionTurnOpener;
  entries: SessionEntry[];
  state: SessionTurnState;
  durationMs?: number;
  answer?: string;
  /**
   * Another person's unshared turn, read as one row: who started it, as its start names
   * them; its row says when, how it ended and its changes, and nothing it said.
   */
  summary?: { from?: string };
}

const ACTIVE_RUN_STATUSES = new Set<RunRecord['status']>(['QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT', 'INTERRUPTING']);

export function isActiveRunStatus(status: RunRecord['status']): boolean {
  return ACTIVE_RUN_STATUSES.has(status);
}

/**
 * One run is one turn: the message that started it, then the agent's messages,
 * plans and tool steps in the order they were observed. Provider user-message
 * echoes contain generated prompts; authored text has its own owner.
 */
export function sessionTurn(run: RunRecord, items: AgentItemRecord[], messages: readonly ChatMessage[], options: {
  prompt?: string;
  /** Who wrote `prompt`, where that is another person: a shared task's creator. */
  promptFrom?: string;
  /** The issue a task without a request of its own was opened from; its first turn starts from it. */
  openedFrom?: string;
  cwd?: string; plans?: AgentPlanRevisionRecord[]; interactions?: InteractionRequestRecord[];
  /** The person who asked for this turn, as its start names them (`runStarters`). */
  startedBy?: string;
  /** The turn is read as one row (`TaskDetailPage.summaryRunIds`). */
  summary?: boolean;
  /** The agent's words streamed since the last read (`liveOutput`). */
  live?: readonly LiveMessage[];
  /** The names of other chats by their ids, as far as they are known. */
  chatNames?: ReadonlyMap<string, string>;
} = {}): SessionTurn {
  if (options.summary) {
    const state = turnState(run);
    const end = run.endedAt ?? (state === 'active' ? undefined : run.lastEventAt);
    return { key: run.id, run, entries: [], state, durationMs: end ? workedMs(run.startedAt, Date.parse(end)) : undefined,
      summary: options.startedBy ? { from: options.startedBy } : {} };
  }
  const own = messages.filter((item) => item.runId === run.id && !item.setAside);
  const authored = own.find((item) => !item.joined);
  const opener: SessionTurnOpener | undefined = authored
    ? {
      kind: 'prompt', key: authored.id, text: authored.text, at: run.startedAt,
      ...(authored.reviewRequest ? { reviewRequest: authored.reviewRequest } : {}), ...(authored.author ? { from: authored.author.displayName } : {})
    }
    : options.openedFrom && !options.prompt?.trim() ? { kind: 'marker', key: `${run.id}:marker`, label: options.openedFrom, at: run.startedAt }
    : options.prompt !== undefined ? { kind: 'prompt', key: `${run.id}:prompt`, text: options.prompt, at: run.startedAt, ...(options.promptFrom ? { from: options.promptFrom } : {}) }
    : run.mode === 'FOLLOW_UP' ? { kind: 'marker', key: `${run.id}:marker`, label: 'Continued', at: run.startedAt, ...(options.startedBy ? { from: options.startedBy } : {}) }
    : undefined;
  const { chatNames } = options;
  const chatName = (chatId: string | undefined) => {
    const named = chatId ?? authored?.sender?.chatId;
    return named === run.chatId ? 'this chat' : (named && chatNames?.get(named)) || (chatId ? undefined : authored?.sender?.title);
  };
  // A review is a detached gate; its findings belong to the review surface.
  const steps = run.mode === 'REVIEW' ? []
    : sessionEntries(run, items, own.filter((item) => item.joined), options.cwd, options.plans, options.interactions, options.live, chatName);
  const entries = authored?.reviewRequest ? withReviewAnswers(steps, authored.reviewRequest) : steps;
  const state = turnState(run);
  const end = run.endedAt ?? (state === 'active' ? undefined : run.lastEventAt);
  const answer = state === 'completed'
    ? [...entries].reverse().find((entry) => entry.kind === 'message' && entry.author === 'Agent')
    : undefined;
  return { key: run.id, run, opener, entries, state,
    durationMs: end ? workedMs(run.startedAt, Date.parse(end), options.interactions?.filter((item) => item.runId === run.id)) : undefined,
    answer: answer?.kind === 'message' ? answer.text : undefined };
}

/** When a run waited on the person: a question or an approval, from its request until it was answered or closed. */
export type PersonWait = Pick<InteractionRequestRecord, 'requestedAt' | 'respondedAt' | 'resolvedAt'>;

/**
 * How long a run worked from its start to `end`: its time less every wait on
 * the person, so a question left open for an hour does not read as an hour of
 * work. Waits that overlap count once; a wait still open runs to `end`.
 */
export function workedMs(startedAt: string, end: number, waits: readonly PersonWait[] = []): number | undefined {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  const spans = waits
    .map((wait) => {
      const closed = Date.parse(wait.respondedAt ?? wait.resolvedAt ?? '');
      return [Math.max(start, Date.parse(wait.requestedAt)), Math.min(end, Number.isFinite(closed) ? closed : end)] as const;
    })
    .filter(([from, to]) => Number.isFinite(from) && to > from)
    .sort((left, right) => left[0] - right[0]);
  let waited = 0;
  let reached = start;
  for (const [from, to] of spans) {
    const counted = Math.max(from, reached);
    if (to > counted) {
      waited += to - counted;
      reached = to;
    }
  }
  return Math.max(0, end - start - waited);
}

/** The agent's answers to a review request leave its prose and travel with the message as data. */
function withReviewAnswers(entries: SessionEntry[], request: ReviewRequestRecord): SessionEntry[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== 'message' || entry.author !== 'Agent') return [entry];
    const { prose, answers } = parseReviewResponse(entry.text, request);
    if (prose === entry.text) return [entry];
    if (!prose && answers.length === 0) return [];
    return [{ ...entry, text: prose, ...(answers.length > 0 ? { answers } : {}) }];
  });
}

/** What a message still says of its delivery: nothing once its agent read it. */
export function messageStatus(message: Pick<ChatMessage, 'state' | 'joined'>): string | undefined {
  if (message.state === 'HANDED_OVER' && message.joined) return 'Waiting to be read';
  return message.state === 'NOT_SENT' ? 'Not sent' : message.state === 'NOT_KNOWN' ? 'Perhaps not received' : undefined;
}

/** An agent message item's text; empty for any other item. */
export function agentMessageText(item: AgentItemRecord | undefined): string {
  const text = item?.type === 'AGENT_MESSAGE' ? (item.payload as { text?: unknown } | null)?.text : undefined;
  return typeof text === 'string' ? text : '';
}

/**
 * A run's entries in the order observed. Words streamed since the last read (`streamed`) continue the
 * stored message they belong to. Until it is stored they stand where they began, or last where that is not known.
 * What a running command wrote stands with the command.
 */
export function sessionEntries(run: RunRecord, items: AgentItemRecord[], joined: readonly ChatMessage[], cwd?: string, plans: AgentPlanRevisionRecord[] = [], interactions: InteractionRequestRecord[] = [], live: readonly LiveMessage[] = [], chatName?: (chatId: string | undefined) => string | undefined): SessionEntry[] {
  const streamed = live.filter((message) => !message.command);
  const questions = interactions.filter((interaction) => interaction.runId === run.id && interaction.type === 'USER_INPUT');
  const questionItemIds = new Set(questions.flatMap((interaction) => interaction.providerItemId ? [interaction.providerItemId] : []));
  const runItems = items.filter((item) => item.runId === run.id && !questionItemIds.has(item.providerItemId));
  const active = isActiveRunStatus(run.status);
  const entries: Array<SessionEntry | SessionStep> = joined.map((item) => ({
    key: item.id, at: item.createdAt, kind: 'message', author: 'You', text: item.text, ...(item.author ? { from: item.author.displayName } : {}),
    ...(messageStatus(item) ? { status: messageStatus(item) } : {}), ...(item.state === 'NOT_KNOWN' ? { resendId: item.id } : {})
  }));
  for (const interaction of questions) {
    if (interaction.status === 'PENDING' || interaction.status === 'RESPONDING') continue;
    entries.push({ key: interaction.id, at: interaction.respondedAt ?? interaction.requestedAt, kind: 'interaction', interaction });
  }
  for (const item of runItems) {
    if (item.type === 'REASONING_SUMMARY') {
      const payload = item.payload as { summary?: unknown; text?: unknown } | null;
      const text = typeof payload?.text === 'string' ? payload.text
        : Array.isArray(payload?.summary) ? payload.summary.filter((part) => typeof part === 'string').join('\n\n') : '';
      if (text.trim()) entries.push({ key: item.id, at: begunAt(item), kind: 'reasoning', text,
        active: active && item.status !== 'COMPLETED', seconds: reasoningSeconds(item) });
    }
    if (item.type !== 'AGENT_MESSAGE') continue;
    const text = agentMessageText(item) + (streamed.find((message) => message.itemId === item.providerItemId)?.text ?? '');
    if (!text.trim()) continue;
    entries.push({ key: messageKey(item.providerItemId), at: begunAt(item), kind: 'message', author: 'Agent', text });
  }
  const unstored = streamed.filter((message) => !runItems.some((item) => item.type === 'AGENT_MESSAGE' && item.providerItemId === message.itemId));
  entries.push(...unstored.filter((message) => message.begunAt).map(liveEntry));
  // Providers may project the entire streamed response as the final message.
  // Keep a distinct final answer, but do not repeat messages already displayed.
  const messages = entries.flatMap((entry) => entry.kind === 'message' && entry.author === 'Agent' ? [entry] : [])
    .sort((left, right) => left.at.localeCompare(right.at));
  const finalMessage = run.finalMessage?.trim();
  const alreadyShown = messages.some((entry) => entry.text.trim() === finalMessage) ||
    messages.map((entry) => entry.text).join('\n').trim() === finalMessage;
  if (finalMessage && !alreadyShown) {
    entries.push({ key: `${run.id}:final`, at: run.endedAt ?? run.lastEventAt ?? run.startedAt,
      kind: 'message', author: 'Agent', text: finalMessage });
  }
  const approvedItems = new Set(interactions.flatMap((interaction) =>
    interaction.runId === run.id && interaction.type === 'COMMAND_APPROVAL' && interaction.providerItemId ? [interaction.providerItemId] : []));
  const activity = buildRunActivityProjection({ run,
    items: runItems.filter((item) => item.type !== 'AGENT_MESSAGE' && item.type !== 'REASONING_SUMMARY'), groupContext: false, cwd, approvedItems, ...(chatName ? { chatName } : {}) }).rows.flatMap((row) => buildOverviewRunActivityRows([row]));
  // A step the person declined neither ran nor failed: what its agent says of an outcome is left out.
  const declined = new Set(runItems.filter((item) => item.status === 'DECLINED').map((item) => item.id));
  for (const row of activity) if (row.sourceItemIds.some((id) => declined.has(id))) {
    Object.assign(row, { label: 'Declined', ...retold(row), status: 'completed', tone: 'neutral', ...(row.execution ? { execution: { command: row.execution.command } } : {}) });
  }
  for (const { itemId, text } of live.filter((message) => message.command)) {
    const item = runItems.find((candidate) => candidate.providerItemId === itemId);
    const row = item && activity.find(({ sourceItemIds, status }) => status === 'active' && sourceItemIds.includes(item.id));
    if (row?.execution) row.execution = { ...row.execution, output: text };
  }
  if (!active) {
    // A terminal run cannot leave a step looking active; the provider record is unchanged.
    for (const row of activity) for (const leaf of [row, ...(row.children ?? [])]) {
      if (leaf.status === 'active') {
        leaf.status = 'failed';
        leaf.tone = run.status === 'INTERRUPTED' ? 'neutral' : 'error';
        leaf.label = run.status === 'INTERRUPTED' ? 'Stopped' : 'Unfinished';
        Object.assign(leaf, retold(leaf));
      }
    }
  }
  const itemTimes = new Map(runItems.map((item) => [item.id, begunAt(item)]));
  for (const row of activity) entries.push({ key: row.key, at: itemTimes.get(row.sourceItemIds[0]) ?? row.at, kind: 'tool', row });
  const revisions = plans.filter((plan) => plan.runId === run.id).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  if (revisions.at(-1)?.steps.length) entries.push({ key: `${run.id}:plan`, at: revisions[0].observedAt, kind: 'plan', plan: revisions.at(-1)! });
  entries.sort((a, b) => a.at.localeCompare(b.at));
  const grouped: SessionEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'tool' && entry.kind !== 'reasoning') { grouped.push(entry); continue; }
    const previous = grouped.at(-1);
    if (previous?.kind === 'steps') previous.steps.push(entry);
    else grouped.push({ key: `steps:${entry.key}`, at: entry.at, kind: 'steps', steps: [entry] });
  }
  return [...grouped, ...unstored.filter((message) => !message.begunAt).map(liveEntry)];
}

function liveEntry({ itemId, text, at, begunAt }: LiveMessage): SessionEntry {
  return { key: messageKey(itemId), at: begunAt ?? at, kind: 'message', author: 'Agent', text };
}

/** One name for a message while it streams and once it is stored, so its place on the page stays the same one. */
function messageKey(providerItemId: string): string {
  return `message:${providerItemId}`;
}

/** When an item began. Its record can be younger: some agents' words are stored with the end of their turn. */
function begunAt(item: AgentItemRecord): string {
  return item.providerStartedAt ?? item.createdAt;
}

/** The rest of a step's sentence once its verb is another one, such as "Stopped": what it was doing. */
function retold(leaf: OverviewActivityLeaf): Partial<OverviewActivityLeaf> {
  return leaf.doing ? { detail: leaf.doing, detailKind: 'text' } : {};
}

export function reasoningLabel(seconds: number | undefined, active: boolean): string {
  if (active) return 'Thinking';
  if (seconds === undefined) return 'Reasoning';
  return seconds < 1 ? 'Thought briefly' : `Thought for ${formatElapsed(seconds * 1000)}`;
}

/** The agent's latest words as one plain line for the Overview; never user or generated prompt text. */
export function conversationPreview(turn: SessionTurn, limit = 140): string | undefined {
  const latest = turn.state === 'active'
    ? [...turn.entries].reverse().find((entry) => entry.kind === 'message' && entry.author === 'Agent')
    : undefined;
  const text = latest?.kind === 'message' ? latest.text : turn.answer;
  const compact = text ? plainProse(text).replace(/\n/gu, ' ') : undefined;
  if (!compact) return undefined;
  return compact.length <= limit ? compact : `${compact.slice(0, limit - 1).trimEnd()}…`;
}

/** A finished turn's answer: what the agent reported, in the markdown it wrote. */
export function conversationAnswer(turn: SessionTurn): string | undefined {
  return turn.state === 'active' ? undefined : turn.answer?.trim() || undefined;
}

/** Words in markdown as plain lines, for a place that shows only the first of them. */
export function plainProse(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, '')
    .split('\n')
    .map((line) => line
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/u, '')
      .replace(/`([^`]*)`/gu, '$1')
      .replace(/(\*\*|__)(.+?)\1/gu, '$2')
      .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
      .replace(/\s+/gu, ' ')
      .trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * A run that failed or was stopped marks the step it ended on, without changing provider steps; a
 * completed run's plan carries no verdict of its own.
 */
export function planMarker(run: RunRecord, plan: AgentPlanRevisionRecord): { index: number; kind: 'failed' | 'stopped' } | undefined {
  if (isActiveRunStatus(run.status) || run.status === 'COMPLETED') return undefined;
  const index = plan.steps.findIndex((step) => step.status === 'IN_PROGRESS');
  if (index < 0) return undefined;
  return { index, kind: run.status === 'INTERRUPTED' ? 'stopped' : 'failed' };
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

function turnState(run: RunRecord): SessionTurnState {
  if (isActiveRunStatus(run.status)) return 'active';
  if (run.status === 'COMPLETED') return 'completed';
  if (run.status === 'INTERRUPTED') return 'stopped';
  if (run.status === 'FAILED') return 'failed';
  return 'interrupted';
}

function reasoningSeconds(item: AgentItemRecord): number | undefined {
  const start = Date.parse(item.providerStartedAt ?? item.createdAt);
  const end = Date.parse(item.providerCompletedAt ?? (item.status === 'COMPLETED' ? item.updatedAt : ''));
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : undefined;
}

/**
 * Who asked for each turn, by run: the person a turn's start names, where they asked for it
 * through a hub. A turn the runner's own desktop started names no one.
 */
export function runStarters(events: readonly Pick<DomainEvent, 'type' | 'runId' | 'actor'>[]): ReadonlyMap<string, string> {
  return new Map([...startersOf(events)].map(([runId, person]) => [runId, person.displayName]));
}

/**
 * What a runner task's conversation is to `personId`: whether they started a turn there;
 * whether their next message starts a new session, the open one being another person's or no
 * one's; and whether the turn under way is another person's, which they stop or queue a message
 * behind and never add to. On This computer no turn names a person, and there is no `personId`.
 */
export function conversationOwnership(input: {
  task: Pick<Task, 'currentAgentSessionId'>;
  runs: readonly RunRecord[];
  events: readonly Pick<DomainEvent, 'type' | 'runId' | 'actor'>[];
  run?: Pick<RunRecord, 'id' | 'status'>;
  personId: string;
}): { ownsTurns: boolean; startsSession: boolean; othersTurn: boolean } {
  const starters = startersOf(input.events);
  const runner = input.run && isActiveRunStatus(input.run.status) ? starters.get(input.run.id)?.personId : undefined;
  return {
    ownsTurns: [...starters.values()].some((person) => person.personId === input.personId),
    startsSession: Boolean(input.task.currentAgentSessionId) && openSessionPerson(input.task, input.runs, starters) !== input.personId,
    othersTurn: runner !== undefined && runner !== input.personId
  };
}
