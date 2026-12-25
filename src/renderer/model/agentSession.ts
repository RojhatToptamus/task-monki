import { parseReviewResponse, type AgentItemRecord, type AgentPlanRevisionRecord, type AgentReviewGateProjection, type ReviewRequestRecord, type ReviewResponseAnswer, type RunRecord, type Task, type InteractionRequestRecord, type DomainEvent } from '../../shared/contracts';
import type { ChatMessage } from '../../shared/chat';
import { openSessionPerson, startersOf } from '../../shared/turnOwners';
import { buildRunActivityProjection } from './runActivity';
import { buildOverviewRunActivityRows, type OverviewActivityRow } from './overviewRunActivity';
import { pluralize } from './formatting';

export type SessionStep =
  | { key: string; at: string; kind: 'tool'; row: OverviewActivityRow }
  | { key: string; at: string; kind: 'reasoning'; text: string; seconds?: number; active: boolean };

export type SessionEntry =
  /** An agent message replying to a review request carries its answers, taken out of its text. */
  | {
    key: string; at: string; kind: 'message'; author: 'You' | 'Agent'; text: string; status?: string; answers?: ReviewResponseAnswer[];
    /** The verified person whose words a message is, when not this profile's own user (a teammate's request, a driver through the hub). */
    from?: string;
    /** The person's own message by its id, which can be sent again where its delivery is not known. */
    messageId?: string;
  }
  | { key: string; at: string; kind: 'steps'; steps: SessionStep[] }
  | { key: string; at: string; kind: 'interaction'; interaction: InteractionRequestRecord }
  | { key: string; at: string; kind: 'plan'; plan: AgentPlanRevisionRecord };

/** Words of one provider item streamed since the last read (`liveOutput`). */
export interface LiveMessage {
  /** The provider item the words belong to: its stored item's `providerItemId`. */
  itemId: string;
  text: string;
  at: string;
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
  // A review is a detached gate; its findings belong to the review surface.
  const steps = run.mode === 'REVIEW' ? []
    : sessionEntries(run, items, own.filter((item) => item.joined), options.cwd, options.plans, options.interactions, options.live);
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
 * stored message they belong to, or stand after everything else until it is stored.
 */
export function sessionEntries(run: RunRecord, items: AgentItemRecord[], joined: readonly ChatMessage[], cwd?: string, plans: AgentPlanRevisionRecord[] = [], interactions: InteractionRequestRecord[] = [], streamed: readonly LiveMessage[] = []): SessionEntry[] {
  const questions = interactions.filter((interaction) => interaction.runId === run.id && interaction.type === 'USER_INPUT');
  const questionItemIds = new Set(questions.flatMap((interaction) => interaction.providerItemId ? [interaction.providerItemId] : []));
  const runItems = items.filter((item) => item.runId === run.id && !questionItemIds.has(item.providerItemId));
  const live = isActiveRunStatus(run.status);
  const entries: Array<SessionEntry | SessionStep> = joined.map((item) => ({
    key: item.id, at: item.createdAt, kind: 'message', author: 'You', text: item.text, ...(item.author ? { from: item.author.displayName } : {}),
    ...(messageStatus(item) ? { status: messageStatus(item) } : {}), messageId: item.id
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
      if (text.trim()) entries.push({ key: item.id, at: item.createdAt, kind: 'reasoning', text,
        active: live && item.status !== 'COMPLETED', seconds: reasoningSeconds(item) });
    }
    if (item.type !== 'AGENT_MESSAGE') continue;
    const text = agentMessageText(item) + (streamed.find((message) => message.itemId === item.providerItemId)?.text ?? '');
    if (!text.trim()) continue;
    entries.push({ key: item.id, at: item.createdAt, kind: 'message', author: 'Agent', text });
  }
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
  const activity = buildRunActivityProjection({ run,
    items: runItems.filter((item) => item.type !== 'AGENT_MESSAGE' && item.type !== 'REASONING_SUMMARY'), groupContext: false, cwd }).rows.flatMap((row) => buildOverviewRunActivityRows([row]));
  // A step the person declined did not fail.
  const declined = new Set(runItems.filter((item) => item.status === 'DECLINED').map((item) => item.id));
  for (const row of activity) if (row.sourceItemIds.some((id) => declined.has(id))) Object.assign(row, { label: 'Declined', status: 'completed', tone: 'neutral' });
  if (!live) {
    // A terminal run cannot leave a step looking active; the provider record is unchanged.
    for (const row of activity) for (const leaf of [row, ...(row.children ?? [])]) {
      if (leaf.status === 'active') {
        leaf.status = 'failed';
        leaf.tone = run.status === 'INTERRUPTED' ? 'neutral' : 'error';
        leaf.label = run.status === 'INTERRUPTED' ? 'Stopped' : 'Unfinished';
      }
    }
  }
  const itemTimes = new Map(runItems.map((item) => [item.id, item.createdAt]));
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
  for (const message of streamed) {
    if (runItems.some((item) => item.type === 'AGENT_MESSAGE' && item.providerItemId === message.itemId)) continue;
    grouped.push({ key: `live:${message.itemId}`, at: message.at, kind: 'message', author: 'Agent', text: message.text });
  }
  return grouped;
}

export const HISTORY_PAGE = 80;

/** The loaded history: whole turns from `first`, minus `clip` leading entries of that turn. */
export interface HistoryWindow { first: number; clip: number }

/**
 * Reveals about one page of earlier blocks, finishing a clipped turn before
 * reaching into the one before it. A turn's opener and outcome count as blocks,
 * and an outcome is never shown without at least the turn's last entry.
 */
export function earlierHistory(turns: SessionTurn[], window: HistoryWindow, page = HISTORY_PAGE): HistoryWindow {
  let { first, clip } = window;
  let budget = page;
  while (budget > 0) {
    if (clip > 0) {
      const shown = Math.min(clip, budget);
      clip -= shown;
      budget -= shown;
      continue;
    }
    if (first === 0) break;
    first -= 1;
    budget -= 2;
    clip = turns[first]!.entries.length;
  }
  return { first, clip: clampClip(turns[first], clip) };
}

export function clampClip(turn: SessionTurn | undefined, clip: number): number {
  return Math.max(0, Math.min(clip, (turn?.entries.length ?? 0) - 1));
}

/** Names what a group of steps did, by kind, in the order the kinds first appeared. */
export function stepsSummary(steps: SessionStep[]): string {
  const counts = new Map<string, Set<string> | number>();
  const add = (kind: string, id?: string) => {
    if (id === undefined) counts.set(kind, ((counts.get(kind) as number | undefined) ?? 0) + 1);
    else counts.set(kind, ((counts.get(kind) as Set<string> | undefined) ?? new Set<string>()).add(id));
  };
  for (const step of steps) {
    if (step.kind === 'reasoning') { add('reasoning'); continue; }
    const { row } = step;
    if (row.kind === 'context') add(row.category);
    else if (row.kind === 'file') add('file', row.detail ?? row.key);
    else if (row.kind === 'command') add('command');
    else if (row.kind === 'request') add(row.category);
    else add('tool');
  }
  const size = (value: Set<string> | number) => typeof value === 'number' ? value : value.size;
  const phrases = [...counts].filter(([kind]) => kind !== 'reasoning' || counts.size === 1).map(([kind, value]) => {
    const count = size(value);
    switch (kind) {
      case 'read': return `read ${pluralize(count, 'file')}`;
      case 'search': return count === 1 ? 'searched the code' : `searched ${count} times`;
      case 'list': return count === 1 ? 'listed files' : `listed ${count} directories`;
      case 'file': return `edited ${pluralize(count, 'file')}`;
      case 'command': return `ran ${pluralize(count, 'command')}`;
      case 'permission': return count === 1 ? 'requested approval' : `requested ${count} approvals`;
      case 'question': return `asked ${pluralize(count, 'question')}`;
      case 'reasoning': return reasoningLabel(steps.reduce((total, step) => total + (step.kind === 'reasoning' ? step.seconds ?? 0 : 0), 0) || undefined, false).toLowerCase();
      default: return `used ${pluralize(count, 'tool')}`;
    }
  });
  const text = phrases.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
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

/** A finished turn's answer as plain lines: what the agent reported, without markdown markers. */
export function conversationAnswer(turn: SessionTurn): string | undefined {
  if (turn.state === 'active' || !turn.answer) return undefined;
  return plainProse(turn.answer) || undefined;
}

function plainProse(text: string): string {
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

export function turnOutcomeLabel(turn: Pick<SessionTurn, 'state' | 'durationMs'>): string | undefined {
  // Under a second says nothing about the work; the outcome alone does, and a
  // finished answer needs no word at all.
  const elapsed = turn.durationMs === undefined || turn.durationMs < 1000 ? undefined : formatElapsed(turn.durationMs);
  switch (turn.state) {
    case 'completed': return elapsed ? `Worked for ${elapsed}` : undefined;
    case 'stopped': return elapsed ? `Stopped after ${elapsed}` : 'Stopped';
    case 'failed': return elapsed ? `Failed after ${elapsed}` : 'Failed';
    case 'interrupted': return elapsed ? `Interrupted after ${elapsed}` : 'Interrupted';
    default: return 'Working';
  }
}

/**
 * How an agent review turn ended, as the conversation states it. The latest
 * review names its verdict; an earlier one only how its run ended, because
 * its verdict is no longer recorded. A live review has no word here: the
 * working line beneath already says it.
 */
export function reviewTurnOutcome(
  turn: Pick<SessionTurn, 'state'> & { run: Pick<RunRecord, 'id'> },
  review: Pick<AgentReviewGateProjection, 'runId' | 'status' | 'result'> | undefined
): string | undefined {
  if (turn.state === 'active') return undefined;
  const latest = review?.runId === turn.run.id;
  // The latest review's verdict, or its status when it recorded none (a review with no structured result).
  switch (latest ? review.result?.verdict ?? review.status : undefined) {
    case 'PASSED': return 'Passed';
    case 'NEEDS_CHANGES': return 'Needs changes';
    case 'INCONCLUSIVE': return 'Inconclusive';
    case 'FAILED': return 'Failed';
  }
  switch (turn.state) {
    case 'stopped': return 'Stopped';
    case 'failed': return 'Failed';
    case 'interrupted': return 'Interrupted';
    // A later review replaced this one; its verdict is no longer recorded, so it says that much.
    case 'completed': return review?.runId && !latest ? 'Earlier review' : undefined;
    default: return undefined;
  }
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
