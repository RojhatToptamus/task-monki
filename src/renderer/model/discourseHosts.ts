import type { AppUpdateEvent } from '../../shared/contracts';
import type { DiscourseConversationSummary } from '../../shared/discourse';
import type { RunnerPresence } from '../../shared/teamAdmin';
import { runnerAwayWords } from './team';

/**
 * What a host offers Discourse, by what it is: This computer serves its owner every choice;
 * a runner, reached through its hub, chooses the agents' runtime and model itself, takes no files,
 * lists its tasks and repositories by name, and refuses what a person may not do there by its code.
 * Never decided by which client shows the page.
 */
export interface DiscourseHostOffer {
  /** The person chooses each agent's runtime and model; on a runner its task runtime and operator's default answer. */
  choosesModels: boolean;
  /** A message carries files: only where the host takes them. */
  files: boolean;
  /** The mention catalog says where a repository is and which model an agent runs; a runner's names them only. */
  details: boolean;
  /** An answer cut short reads what it saved, which a runner serves only for tasks. */
  savedOutput: boolean;
  /** Its refusals are said by their code, in the operation's words. */
  wordsRefusals: boolean;
  /**
   * How long a response may run, and what is said when it ran out: This computer gives a request
   * 20 minutes; a runner stops each agent's answer at 10 minutes, as it does an Ask answer.
   */
  timeAllowance: { limit: string; ended: string };
}

export function discourseHostOffer(host: { kind: 'local' | 'runner' }): DiscourseHostOffer {
  const own = host.kind === 'local';
  return {
    choosesModels: own, files: own, details: own, savedOutput: own, wordsRefusals: !own,
    timeAllowance: own
      ? { limit: '20 minutes per request', ended: 'The 20-minute allowance ended. Completed answers are kept.' }
      : { limit: '10 minutes per answer', ended: 'An answer reached the runner\'s 10-minute limit. Completed answers are kept.' }
  };
}

/** Why a host's steps wait, said once where they are: a runner away, as the hub knows it (`runnerAwayWords`). */
export function discourseHeld(host: { kind: 'local' | 'runner'; name: string; presence: RunnerPresence }): string | undefined {
  return host.kind === 'runner' ? runnerAwayWords({ name: host.name, ...host.presence }) : undefined;
}

/** A runner's refusal of any Discourse operation, by its code. */
const REFUSALS: Readonly<Record<string, string>> = {
  NOT_FOUND: 'That conversation is no longer there.',
  NOT_AUTHORIZED: 'That conversation is not yours.',
  BUSY: 'The runner is answering others, or yours is still running. Try again shortly.',
  LIMIT_REACHED: 'You reached a limit on messages on this runner.',
  INVALID: 'The runner could not read that.',
  TIMEOUT: 'The runner did not answer in time.'
};

const READ_REFUSALS = { NOT_AUTHORIZED: 'You may not read this runner.' };
/** A pin names only the runner's own tasks and repositories. */
const PIN_REFUSALS = { INVALID: 'Only this runner\'s tasks and repositories can be pinned.' };
/** A turn that starts takes a place in the people's share of the runner's turns, within the person's hour. */
const TURN_REFUSALS = { LIMIT_REACHED: 'You reached a limit on answers on this runner. Try again later.' };

/** Where an operation's refusal says something its code alone does not. */
const OPERATION_REFUSALS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  listDiscourseConversations: READ_REFUSALS,
  getDiscourseMentionCatalog: READ_REFUSALS,
  listDiscourseDrafts: READ_REFUSALS,
  createDiscourseConversation: {
    NOT_AUTHORIZED: 'You may not start a conversation on this runner.',
    LIMIT_REACHED: 'You keep as many conversations as the runner allows. Delete one to start another.'
  },
  resumeDiscourseAcceptedSend: TURN_REFUSALS,
  confirmDiscourseWaveContext: TURN_REFUSALS,
  setPinnedDiscourseContext: PIN_REFUSALS,
  previewDiscourseContext: PIN_REFUSALS,
  stopDiscourseWave: { NOT_FOUND: 'That answer is no longer running.' },
  tombstoneDiscourseMessage: { NOT_FOUND: 'That message is no longer there.' },
  deleteDiscourseDraft: { NOT_FOUND: 'That draft is already gone.' }
};

/** What a runner's refusal of a Discourse operation means, by its code; undefined for a code it does not word. */
export function discourseRefusal(code: string, op: string): string | undefined {
  const own = Object.hasOwn(OPERATION_REFUSALS, op) ? OPERATION_REFUSALS[op]! : undefined;
  if (own && Object.hasOwn(own, code)) return own[code];
  return Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
}

const ROUTING_PREFIX = 'discourse:';

/**
 * The conversation a host's event is about: its scope's, or, for an event a hub relays, its routing
 * key's (`discourse:<conversationId>`). Undefined for any other event.
 */
export function discourseEventConversation(event: Pick<AppUpdateEvent, 'type' | 'scope' | 'taskId'>): string | undefined {
  if (event.scope.kind === 'DISCOURSE') return event.scope.conversationId || undefined;
  if (!event.type.startsWith('discourse.') || !event.taskId.startsWith(ROUTING_PREFIX)) return undefined;
  return event.taskId.slice(ROUTING_PREFIX.length) || undefined;
}

/** A host that offers the person Discourse, by its name in the page. */
export interface DiscoursePlace {
  hostId: string;
  name: string;
}

/**
 * The team's runners where the person may hold conversations (a member who reads starts one):
 * those they may create on, then those holding a task of a team in which they read, each once, by
 * name. A revoked runner is none.
 */
export function discourseRunners(input: {
  runners: readonly { hostId: string; name: string; revokedAt?: string | null }[];
  tasks: readonly { organizationId: string; host: { hostId: string; name: string; revokedAt?: string | null } }[];
  memberships: readonly { organizationId: string; repositoryRead: boolean }[];
}): DiscoursePlace[] {
  const reads = new Set(input.memberships.filter((membership) => membership.repositoryRead).map((membership) => membership.organizationId));
  const places = new Map<string, DiscoursePlace>();
  for (const runner of input.runners) {
    if (!runner.revokedAt && !places.has(runner.hostId)) places.set(runner.hostId, { hostId: runner.hostId, name: runner.name });
  }
  for (const task of input.tasks) {
    if (task.host.revokedAt || !reads.has(task.organizationId) || places.has(task.host.hostId)) continue;
    places.set(task.host.hostId, { hostId: task.host.hostId, name: task.host.name });
  }
  return [...places.values()].sort((a, b) => a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId));
}

/** A conversation in a rail that lists several hosts' conversations: where it lives, and the runner's name on a runner's. */
export type PlacedConversation = DiscourseConversationSummary & { hostId: string; place?: string };

/** One host's conversations as it last listed them, with the name its rows carry where several hosts list theirs. */
export interface PlacedList {
  hostId: string;
  place?: string;
  conversations: readonly DiscourseConversationSummary[];
}

/** Several hosts' conversations as one list, newest first; those of one time keep their host's order. */
export function placedConversations(lists: readonly PlacedList[]): PlacedConversation[] {
  const placed = lists.flatMap((list) => list.conversations.map((conversation): PlacedConversation => ({
    ...conversation, hostId: list.hostId, ...(list.place ? { place: list.place } : {})
  })));
  const at = (conversation: DiscourseConversationSummary) => Date.parse(conversation.lastMessageAt ?? conversation.updatedAt) || 0;
  return placed
    .map((conversation, index) => ({ conversation, index }))
    .sort((a, b) => at(b.conversation) - at(a.conversation) || a.index - b.index)
    .map(({ conversation }) => conversation);
}

/**
 * The other hosts that offer the person Discourse, where more than one does: their
 * conversations in this one's rail, and where a new conversation lives, chosen as New task and New
 * Design choose their place.
 */
export interface DiscoursePlaces {
  /** This host's name on its own rows: a runner's; absent for This computer's. */
  name?: string;
  /** This host's conversations as last listed while another host showed, kept in the rail while it reads them. */
  own?: readonly DiscourseConversationSummary[];
  /** The other hosts' conversations, as each last listed them. */
  others: readonly PlacedList[];
  /** Every host that offers Discourse, This computer first (`local`), each runner by name. */
  options: readonly (DiscoursePlace & { local?: boolean })[];
  /** Opens a conversation another host keeps. */
  open(hostId: string, conversationId: string): void;
  /** Starts a new conversation on another host, with the words written here so far. */
  startNew(hostId: string, text: string): void;
}

/** What a workspace shows once it has read its host: a conversation another host's row opened, or a new one with the words carried over. */
export type DiscourseEntry = { conversationId: string } | { text: string };

/**
 * A new conversation's words as another host's place brings them to one that kept its own unsent
 * draft: nothing of either is lost. Words the kept draft already holds add nothing; words that carry
 * the kept draft on take its place; otherwise the carried words follow the kept ones.
 */
export function carriedDraftText(kept: string, carried: string): string {
  const keptWords = kept.trim();
  const carriedWords = carried.trim();
  if (!carriedWords || keptWords.includes(carriedWords)) return kept;
  if (!keptWords || carriedWords.startsWith(keptWords)) return carried;
  return `${kept.trimEnd()}\n\n${carriedWords}`;
}
