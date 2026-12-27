import { chatWaitCauses, isTurnUnderWay, type Chat, type ChatBlocker, type ChatGoingOn, type ChatMessage, type ChatWaitCause } from '../../../shared/chat';
import { LEFT_RUNNING } from '../../../shared/agent';
import type { AgentItemRecord, AgentUsageSnapshotRecord, InteractionRequestRecord, RunRecord, TaskDetailSnapshot } from '../../../shared/contracts';
import type { ConnectionBilling } from '../../../shared/connections';
import { startersOf } from '../../../shared/turnOwners';
import { turnFailure, type TurnFailure } from '../../../shared/turnFailure';
import { sessionTurn, type LiveMessage, type SessionEntry, type SessionStep, type SessionTurn } from '../agentSession';
import type { LiveOutput } from '../liveOutput';
import { turnWorkingSince } from '../runProgress';
import { pluralize } from '../formatting';
import type { WorkingMarkState } from './workingMark';

/** What stands in a chat, from the first words to the newest. */
export type ChatBlock =
  | { kind: 'turn'; key: string; turn: ChatTurn }
  /** A message with no turn to stand in: it is on its way, it was not sent, or that is not known. */
  | { kind: 'message'; key: string; message: ChatMessage; starting: boolean }
  /** Messages the person left behind by going back, at the place where they stood. */
  | { kind: 'aside'; key: string; version: string; count: number };

/** What a chat's page reads of its task. */
export type ChatRecords = Pick<TaskDetailSnapshot,
  'task' | 'chats' | 'chatMessages' | 'chatDrafts' | 'runs' | 'agentItems' | 'agentPlanRevisions' | 'agentSessions' | 'interactionRequests' | 'attachments' | 'worktrees' | 'events'> &
  Partial<Pick<TaskDetailSnapshot, 'agentUsageSnapshots'>>;

export interface ChatTurn {
  run: RunRecord;
  /** The message that opened it. */
  message?: ChatMessage;
  opener?: SessionTurn['opener'];
  parts: ChatPart[];
  answer?: string;
  /** What happens now; absent once the turn ended, and while it waits for the person. */
  working?: ChatWorking;
  failure?: TurnFailure;
  /** How many of its commands went on after it. When they end, nobody says. */
  leftRunning?: number;
  /** Another person's turn, read as one row. */
  summary?: SessionTurn['summary'];
  durationMs?: number;
  /** Whom the turn before it billed: a chat names an account again only where it changes. */
  billedBefore?: ConnectionBilling;
}

export type ChatPart =
  | Exclude<SessionEntry, { kind: 'steps' }>
  | { kind: 'steps'; key: string; at: string; words: string; failed: boolean; steps: SessionStep[] };

export interface ChatWorking {
  state: WorkingMarkState;
  words: string;
  since: string;
  /** What the running step writes, the newest lines last. */
  output?: string;
}

export interface ChatThread {
  chat: Chat;
  blocks: ChatBlock[];
  /** The turn under way, or the last one. */
  turn?: ChatTurn;
  /** What the agent asks the person now. */
  requests: InteractionRequestRecord[];
  /** The messages above the field, each under its cause. */
  waiting: Array<{ message: ChatMessage; cause: ChatWaitCause }>;
  /** Something of the chat works now, so the field's button can stop it. */
  working: boolean;
}

/** The turns of a chat as they were read last. One whose own records and words are the same stays the same, so it is not drawn again. */
export type KnownTurns = Map<string, { from: readonly unknown[]; turn: ChatTurn }>;

export interface ChatThreadOptions {
  live: LiveOutput;
  known?: KnownTurns;
  /** The agent takes a message at its next step. */
  takesNextStep: boolean;
  /** What the host said of the waiting messages that the page cannot see, such as agents that work in other tasks. */
  hostCauses?: Readonly<Record<string, ChatWaitCause>>;
  /** Another person's turns, read as one row each. */
  summaryRunIds?: readonly string[];
  /** What the page knows that holds the next message up. */
  blocker?: ChatBlocker;
  /** The names of the other chats that the turns' steps are about. */
  chatNames?: ReadonlyMap<string, string>;
}

export function chatOf(detail: Pick<TaskDetailSnapshot, 'chats' | 'task'>, chatId: string): Chat | undefined {
  return detail.chats.find((chat) => chat.id === chatId);
}

export function chatThread(detail: ChatRecords, chat: Chat, options: ChatThreadOptions): ChatThread {
  const messages = detail.chatMessages.filter((message) => message.chatId === chat.id).sort((left, right) => left.order - right.order);
  const asideRuns = new Set(messages.filter((message) => message.setAside && message.runId).map((message) => message.runId));
  // A start that failed stands with the message that names it. One that was sent again is named by none.
  const named = new Set(messages.map((message) => message.runId));
  const runs = detail.runs
    .filter((run) => run.chatId === chat.id && run.mode !== 'SUBAGENT' && run.mode !== 'COMPACTION' && !asideRuns.has(run.id) &&
      (run.providerTurnId || isTurnUnderWay(run.status) || named.has(run.id) || run.origin !== 'TASK_MONKI'))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  const worktreePath = detail.worktrees.find((worktree) => worktree.id === detail.task.currentWorktreeId)?.worktreePath;
  const cwd = (run: RunRecord) => detail.agentSessions.find((session) => session.id === run.sessionId)?.worktreePath ?? worktreePath;
  const starters = startersOf(detail.events);
  const summarized = new Set(options.summaryRunIds);
  const requests = detail.interactionRequests.filter((request) =>
    ['PENDING', 'RESPONDING'].includes(request.status) && runs.some((run) => run.id === request.runId));
  const [itemsOf, messagesOf, plansOf, interactionsOf] = [byRun(detail.agentItems), byRun(detail.chatMessages), byRun(detail.agentPlanRevisions), byRun(detail.interactionRequests)];
  const turns = runs.map((run, index) => {
    const words = options.live.get(run.id) ?? NO_WORDS;
    const summary = summarized.has(run.id);
    const billedBefore = runs[index - 1]?.billing;
    const starter = starters.get(run.id)?.displayName;
    const folder = cwd(run);
    const [items, own, plans, interactions] = [itemsOf.get(run.id) ?? [], [...messagesOf.get(run.id) ?? []], plansOf.get(run.id) ?? [], interactionsOf.get(run.id) ?? []];
    // All that a turn is made of. The rest of the task can change without it.
    const from = [run, words, summary, billedBefore, starter, folder, options.chatNames, items.length, own.length, plans.length, ...items, ...own, ...plans, ...interactions];
    const same = options.known?.get(run.id);
    if (same && same.from.length === from.length && same.from.every((value, at) => value === from[at])) return same.turn;
    own.sort((left, right) => left.order - right.order);
    const turn = chatTurn(run, items, sessionTurn(run, items, own, {
      ...(folder ? { cwd: folder } : {}), plans, interactions,
      live: words, summary, ...(starter ? { startedBy: starter } : {}), ...(options.chatNames ? { chatNames: options.chatNames } : {})
    }), own, requests.some((request) => request.runId === run.id));
    const read = billedBefore ? { ...turn, billedBefore } : turn;
    options.known?.set(run.id, { from, turn: read });
    return read;
  });
  const last = turns.at(-1);
  const active = last && isTurnUnderWay(last.run.status) ? last : undefined;
  const reviewed = detail.runs.some((run) => run.mode === 'REVIEW' && isTurnUnderWay(run.status));
  const causes = chatWaitCauses({
    messages, ...(chat.pause ? { pause: chat.pause } : {}),
    ...(active ? { turn: active.run, asks: requests.length > 0 } : {}),
    takesNextStep: options.takesNextStep,
    ...(options.blocker ? { blocker: options.blocker } : chat.kind === 'MAIN' && reviewed ? { blocker: { kind: 'REVIEW' as const } } : {})
  });
  for (const [id, cause] of Object.entries(options.hostCauses ?? {})) {
    if (causes.get(id)?.kind === 'STARTING' && cause.kind === 'CAPACITY') causes.set(id, cause);
  }
  // A message that goes out now stands in the chat, not among those that wait.
  const leaves = (message: ChatMessage) => Boolean(message.runId) || ['STARTING', 'NEXT_STEP'].includes(causes.get(message.id)?.kind ?? '');
  const waiting = messages.filter((message) => message.state === 'WAITING' && !message.setAside && !leaves(message))
    .map((message) => ({ message, cause: causes.get(message.id) ?? { kind: 'PAUSED' as const } }));
  const known = new Set(runs.map((run) => run.id));
  // A joined message whose turn is on the page stands inside that turn.
  const loose = messages.filter((message) => !message.setAside && !(message.runId && known.has(message.runId) && message.state !== 'NOT_SENT') &&
    (message.state !== 'WAITING' || leaves(message)) && message.state !== 'READ');
  const blocks: Array<ChatBlock & { at: string }> = [
    ...turns.filter((turn) => !unsentStart(turn, messages)).map(turnBlock),
    ...loose.map((message) => ({ kind: 'message' as const, key: message.id, message, starting: message.state === 'WAITING', at: message.createdAt })),
    ...asideNotes(messages)
  ];
  blocks.sort((left, right) => left.at.localeCompare(right.at));
  return {
    chat, blocks, requests, waiting,
    ...(last ? { turn: last } : {}),
    working: Boolean(active) || loose.some((message) => message.state === 'WAITING')
  };
}

/** How much of its model's context a chat fills, in percent, as its agent said last; undefined where it does not say. */
export function contextShare(detail: ChatRecords, chatId: string): number | undefined {
  const sessionId = detail.runs.filter((run) => run.chatId === chatId && run.mode !== 'SUBAGENT')
    .reduce<RunRecord | undefined>((last, run) => (!last || run.startedAt > last.startedAt ? run : last), undefined)?.sessionId;
  const usage = detail.agentUsageSnapshots?.filter((item) => item.sessionId === sessionId && item.modelContextWindow)
    .reduce<AgentUsageSnapshotRecord | undefined>((last, item) => (!last || item.observedAt >= last.observedAt ? item : last), undefined);
  if (!usage) return undefined;
  // An agent that reports each turn on its own names the last one; one that reports the context alone names it as the total.
  const used = usage.last.totalTokens || usage.total.totalTokens;
  return Math.min(100, Math.round((used / usage.modelContextWindow!) * 100));
}

const NO_WORDS: readonly LiveMessage[] = [];

const grouped = new WeakMap<readonly object[], Map<string, unknown[]>>();

/** The records of each run, in their order. Read once for each list, however often the turns are made while words stream in. */
function byRun<T extends { runId?: string | undefined }>(records: readonly T[]): ReadonlyMap<string, T[]> {
  const known = grouped.get(records) as Map<string, T[]> | undefined;
  if (known) return known;
  const runs = new Map<string, T[]>();
  for (const record of records) {
    if (!record.runId) continue;
    const own = runs.get(record.runId);
    if (own) own.push(record);
    else runs.set(record.runId, [record]);
  }
  grouped.set(records, runs);
  return runs;
}

const turnBlocks = new WeakMap<ChatTurn, Extract<ChatBlock, { kind: 'turn' }> & { at: string }>();

/** A turn's place in the chat, the same for as long as the turn is. */
function turnBlock(turn: ChatTurn): Extract<ChatBlock, { kind: 'turn' }> & { at: string } {
  const known = turnBlocks.get(turn);
  if (known) return known;
  const block = { kind: 'turn' as const, key: turn.run.id, turn, at: turn.message?.createdAt ?? turn.run.startedAt };
  turnBlocks.set(turn, block);
  return block;
}

/** A turn that failed before its agent had the words says so on the message, which stands alone. */
function unsentStart(turn: ChatTurn, messages: readonly ChatMessage[]): boolean {
  return !turn.run.providerTurnId && messages.some((message) => message.runId === turn.run.id && message.state === 'NOT_SENT');
}

function asideNotes(messages: readonly ChatMessage[]): Array<Extract<ChatBlock, { kind: 'aside' }> & { at: string }> {
  const versions = new Map<string, { count: number; at: string }>();
  for (const message of messages) {
    if (!message.setAside) continue;
    const known = versions.get(message.setAside.version);
    if (known) known.count += 1;
    else versions.set(message.setAside.version, { count: 1, at: message.createdAt });
  }
  return [...versions].map(([version, { count, at }]) => ({ kind: 'aside', key: `aside:${version}`, version, count, at }));
}

function chatTurn(run: RunRecord, items: readonly AgentItemRecord[], turn: SessionTurn, messages: readonly ChatMessage[], asks: boolean): ChatTurn {
  const message = messages.find((candidate) => candidate.runId === run.id && !candidate.joined);
  const works = isTurnUnderWay(run.status) && run.status !== 'RECOVERY_REQUIRED';
  const active = works ? activeStep(turn) : undefined;
  const parts = turn.entries.flatMap((entry): ChatPart[] => {
    if (entry.kind !== 'steps') return [entry];
    // The step under way stands in the working line, and the files that Git counts stand in the last row.
    const steps = entry.steps.filter((step) => step !== active?.step && !(step.kind === 'reasoning' && !step.text.trim()));
    const words = stepsWords(steps, { countedFiles: Boolean(run.changes) });
    if (!words) return [];
    return [{
      kind: 'steps', key: entry.key, at: entry.at, words, steps,
      failed: steps.some((step) => step.kind === 'tool' && step.row.status === 'failed' && step.row.tone === 'error')
    }];
  });
  const failure = works ? undefined : turnFailure(run);
  const leftRunning = items.filter(({ payload }) => typeof payload === 'object' && payload !== null && (payload as Record<string, unknown>)[LEFT_RUNNING] === true).length;
  return {
    run, parts,
    ...(message ? { message } : {}),
    ...(turn.opener ? { opener: turn.opener } : {}),
    ...(turn.answer !== undefined ? { answer: turn.answer } : {}),
    ...(works && !asks ? { working: { ...active!.working, since: turnWorkingSince(run, messages) } } : {}),
    ...(failure ? { failure } : {}),
    ...(leftRunning ? { leftRunning } : {}),
    ...(turn.summary ? { summary: turn.summary } : {}),
    ...(turn.durationMs !== undefined ? { durationMs: turn.durationMs } : {})
  };
}

/** What a working turn does now, and the step it does it in. */
function activeStep(turn: SessionTurn): { step?: SessionStep; working: Omit<ChatWorking, 'since'> } {
  const { run } = turn;
  if (run.status === 'QUEUED' || run.status === 'STARTING') return { working: { state: 'thinking', words: 'Starting' } };
  if (run.status === 'INTERRUPTING') return { working: { state: 'thinking', words: 'Stopping' } };
  const last = turn.entries.at(-1);
  if (last?.kind === 'message' && last.author === 'Agent') return { working: { state: 'writing', words: 'Writing' } };
  // The person's words that arrive meanwhile end no step.
  const latest = [...turn.entries].reverse().find((entry) => entry.kind !== 'message' || entry.author === 'Agent');
  const step = latest?.kind === 'steps' ? latest.steps.at(-1) : undefined;
  if (step?.kind !== 'tool' || step.row.status !== 'active') return { working: { state: 'thinking', words: 'Thinking' } };
  const { row } = step;
  const object = objectOf(row.detail, row.detailKind);
  const output = row.execution?.output;
  switch (row.kind) {
    case 'command': return { step, working: { state: 'running', words: `Running ${object ?? 'a command'}`, ...(output ? { output } : {}) } };
    case 'context': return { step, working: { state: 'reading', words: `${row.label} ${object ?? 'files'}` } };
    case 'file': return { step, working: { state: 'running', words: `Changing ${object ?? 'files'}` } };
    default: return { step, working: { state: 'running', words: `${row.label} ${object ?? 'a tool'}` } };
  }
}

function sentencePart({ label, detail }: { label: string; detail?: string }): string {
  return `${label.charAt(0).toLowerCase()}${label.slice(1)} ${detail ?? ''}`.trim();
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const OBJECT_LIMIT = 60;

/** The object of a step as a line can hold it: a command's first line, without the way to its folder. */
function objectOf(detail: string | undefined, kind: string | undefined): string | undefined {
  let text = detail?.split('\n')[0]?.trim();
  if (!text) return undefined;
  if (kind === 'command') text = text.replace(/^cd\s+\S+\s*&&\s*/u, '');
  return text.length > OBJECT_LIMIT ? `${text.slice(0, OBJECT_LIMIT - 1).trimEnd()}…` : text;
}

/**
 * What a group of finished steps did, on one line: "Read 5 files, ran npm test". One thing of a kind
 * is named, several are counted. Changed files are left to the turn's last row where Git counts them.
 */
export function stepsWords(steps: readonly SessionStep[], options: { countedFiles: boolean }): string {
  const read = new Set<string>();
  const pages = new Set<string>();
  const listed = new Set<string>();
  const changed = new Set<string>();
  const searched: string[] = [];
  const ran: string[] = [];
  let ranFailed = false;
  const declined: string[] = [];
  /** Steps that did not come to their end, each in its own words. */
  const unfinished: string[] = [];
  const used: string[] = [];
  /** Task Monki's own tools, each named by what it did. */
  const own = new Set<string>();
  const agents: string[] = [];
  let shortened = false;
  const order: string[] = [];
  const seen = (kind: string) => { if (!order.includes(kind)) order.push(kind); };
  for (const step of steps) {
    if (step.kind === 'reasoning') continue;
    const { row } = step;
    for (const leaf of row.children?.length ? row.children : [row]) {
      const object = objectOf(leaf.detail, leaf.detailKind);
      if (leaf.label === 'Declined') { declined.push(object ?? 'a step'); seen('declined'); }
      else if (leaf.kind === 'command') { ran.push(object ?? 'a command'); ranFailed ||= leaf.status === 'failed' && leaf.tone === 'error'; seen('ran'); }
      else if (leaf.status === 'failed' && leaf.doing) { unfinished.push(sentencePart(leaf)); seen('unfinished'); }
      else if (leaf.kind === 'file') { changed.add(leaf.detail ?? leaf.key); if (!options.countedFiles) seen('changed'); }
      else if (leaf.kind === 'context' && leaf.category === 'search') { searched.push(object ?? ''); seen('searched'); }
      else if (leaf.category === 'list') { listed.add(leaf.detail ?? leaf.key); seen('listed'); }
      else if (leaf.kind === 'context') { read.add(leaf.detail ?? leaf.key); seen('read'); }
      else if (leaf.category === 'subagent') { agents.push(leaf.key); seen('agents'); }
      else if (leaf.category === 'compaction') { shortened = true; seen('shortened'); }
      else if (leaf.category === 'web' && leaf.label.startsWith('Read')) { pages.add(leaf.detail ?? leaf.key); seen('pages'); }
      else if (leaf.category === 'web') { searched.push(object ?? ''); seen('searched'); }
      else if (leaf.doing) { own.add(sentencePart(leaf)); seen('own'); }
      else if (leaf.kind === 'tool') { used.push(object ?? 'a tool'); seen('used'); }
    }
  }
  const one = (items: readonly string[] | ReadonlySet<string>, noun: string) => {
    const [first] = items;
    const count = Array.isArray(items) ? items.length : (items as ReadonlySet<string>).size;
    return count === 1 && first ? objectOf(first, 'path')! : pluralize(count, noun);
  };
  const phrases = order.map((kind) => {
    switch (kind) {
      case 'read': return `read ${one(read, 'file')}`;
      case 'pages': return `read ${one(pages, 'page')}`;
      case 'listed': return `listed ${one(listed, 'folder')}`;
      case 'changed': return `changed ${one(changed, 'file')}`;
      case 'searched': return searched.length === 1 && searched[0] ? `searched for ${searched[0]}` : `searched ${searched.length === 1 ? 'the code' : `${searched.length} times`}`;
      // Among several it is found at its own line: a search without a result fails too.
      case 'ran': return `ran ${one(ran, 'command')}${ranFailed && ran.length === 1 ? ', which failed' : ''}`;
      case 'declined': return `declined ${one(declined, 'step')}`;
      case 'unfinished': return unfinished.length === 1 ? unfinished[0]!
        : unfinished.every((words) => words.startsWith('stopped ')) ? `stopped ${unfinished.length} steps` : `${unfinished.length} steps failed`;
      case 'own': return [...own].join(', ');
      case 'agents': return `asked ${pluralize(agents.length, 'more agent')}`;
      case 'shortened': return shortened ? 'shortened its memory' : '';
      default: return `used ${one(used, 'tool')}`;
    }
  }).filter(Boolean);
  return capitalized(phrases.join(', '));
}

/** The words of a cause above the field, with the agent's name where it is about the agent. */
export function causeWords(cause: ChatWaitCause, nameOf: (runtimeId: string) => string, agent: string, options: { time(at: string): string; endSaid?: boolean }): { words: string; needsPerson: boolean } {
  // Who ran into it can be another agent than the one chosen since.
  const stopped = cause.kind === 'PAUSED' && cause.pause?.runtimeId ? nameOf(cause.pause.runtimeId) : agent;
  switch (cause.kind) {
    case 'AFTER_TURN':
    case 'EARLIER':
    case 'NEXT_STEP':
    case 'STARTING': return { words: `When ${agent} is done`, needsPerson: false };
    case 'AFTER_ANSWER': return { words: 'After your answer', needsPerson: false };
    case 'NEEDS_YES': return { words: 'An agent of another chat wrote this', needsPerson: true };
    case 'REVIEW': return { words: 'After the review', needsPerson: false };
    case 'DESIGN': return { words: cause.waitsFor === 'SETUP' ? 'When the application is set up' : 'When the preview is ready', needsPerson: cause.waitsFor === 'SETUP' };
    case 'CAPACITY': return { words: `${pluralize(cause.working, 'agent')} ${cause.working === 1 ? 'works' : 'work'} now`, needsPerson: false };
    case 'PAUSED': switch (cause.pause?.cause) {
      case 'SIGNED_OUT': return { words: `${stopped} is signed out`, needsPerson: true };
      case 'LIMIT': return { words: cause.pause.until && !options.endSaid ? `${stopped}’s limit ends at ${options.time(cause.pause.until)}` : 'Held at the limit', needsPerson: false };
      case 'APP_CLOSED': return { words: 'Task Monki was closed', needsPerson: false };
      case 'FAILED': return { words: 'Held after the failure', needsPerson: false };
      default: return { words: 'Paused', needsPerson: false };
    }
  }
}

/** A chat that the person let go on by itself. */
export function goingOnWords(plan: ChatGoingOn, options: { time(at: string): string }): string {
  return `${plan.tries ? 'Tries again' : 'Goes on'} at ${options.time(plan.at)}`;
}

/**
 * What stands in a turn's last row when it ended badly, and the one step that helps. `endSaid`: the step beside
 * it names the limit's end. `held`: messages wait behind it, and the line above them has the end and the steps.
 */
export function failureWords(failure: TurnFailure, agent: string, options: { time(at: string): string; held?: boolean; endSaid?: boolean }): { words: string; step?: 'CONTINUE' | 'SIGN_IN' | 'MODEL' | 'AGENT'; detail?: string } {
  switch (failure.cause) {
    case 'STOPPED': return { words: 'Stopped' };
    case 'LIMIT':
      if (failure.until && !options.held && !options.endSaid) return { words: `${agent}’s limit ends at ${options.time(failure.until)}`, step: 'AGENT' };
      return { words: `${agent} reached its limit`, ...(options.held ? {} : { step: 'AGENT' as const }), ...(failure.until ? {} : { detail: failure.detail }) };
    case 'SIGNED_OUT': return { words: `${agent} is signed out`, step: 'SIGN_IN' };
    case 'MODEL_NOT_FOUND': return { words: 'This model does not exist any more', step: 'MODEL' };
    case 'NO_NETWORK': return { words: 'No connection to the internet', step: 'CONTINUE', detail: failure.detail };
    case 'ENDED_ELSEWHERE': return { words: `${agent} was ended in another chat`, step: 'CONTINUE' };
    case 'AGENT_CLOSED': return { words: `${agent} stopped unexpectedly`, step: 'CONTINUE', detail: failure.detail };
    case 'NO_REPLY': return { words: `${agent} ended without an answer`, step: 'CONTINUE' };
    case 'NO_ANSWER': return { words: `${agent} does not answer. Stop the turn to go on.`, detail: failure.detail };
    case 'APP_CLOSED': return { words: 'Task Monki closed during this turn', step: 'CONTINUE' };
    case 'OTHER': return { words: `${agent} failed`, step: 'CONTINUE', detail: failure.detail };
  }
}
