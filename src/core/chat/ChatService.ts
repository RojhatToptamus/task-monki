import { randomUUID } from 'node:crypto';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_REFERENCE_LIMIT,
  CHAT_WAITING_LIMIT,
  chatTitleFrom,
  chatWaitCauses,
  GO_ON_WORDS,
  nextChatAction,
  type Chat,
  type ChatBlocker,
  type ChatBotAuthor,
  type ChatGoingOn,
  type ChatMessage,
  type ChatPause,
  type ChatRequest,
  type ChatSender,
  type ChatWaitCause,
  type ChatWake,
  type EditChatMessageRequest,
  isCompactCommand,
  type ResendChatMessageRequest,
  type SendChatMessageRequest,
  type StopChatRequest,
  type UpdateChatRequest,
  waitingInOrder
} from '../../shared/chat';
import type { PersonActor } from '../../shared/collab/actor';
import type { RunRecord } from '../../shared/contracts';
import { assertReviewRequestRecord } from '../../shared/reviewRounds';
import { UserFacingError } from '../../shared/userFacingError';
import { gitFailure } from '../git/gitCli';
import type { AppEventBus } from '../runner/AppEventBus';
import type { SqliteTaskStore } from '../storage/SqliteTaskStore';

/** What the chat's agent does now. */
export interface ChatTurnState {
  /** The turn under way. */
  turn?: RunRecord;
  /** The last turn, where none is under way. */
  ended?: RunRecord;
  asks: boolean;
  takesNextStep: boolean;
  blocker?: ChatBlocker;
}

/** A start that put the message back: it goes out later by itself, or once the person did something. */
export class ChatStartDeferred extends Error {
  constructor(readonly pause?: Omit<ChatPause, 'at'>) {
    super(pause?.detail ?? 'The message waits.');
    this.name = 'ChatStartDeferred';
  }
}

/** The turn took no message: it ended, or its agent does not take one now. */
export class ChatJoinRefused extends Error {
  override readonly name = 'ChatJoinRefused';
}

/** It is not clear whether the agent got the message. */
export class ChatDeliveryUnknown extends Error {
  override readonly name = 'ChatDeliveryUnknown';
}

/** An error's words as a chat keeps them: a program's own often end with an empty line, or say nothing. */
export function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim() || 'It gave no reason.';
}

/** How the chats start, join and stop their agents' turns. */
export interface ChatTurnPort {
  state(chat: Chat): Promise<ChatTurnState>;
  /** Refuses files that the message cannot carry, before anything is stored. */
  assertFiles(chat: Chat, message: Pick<ChatMessage, 'attachmentDraftId' | 'attachmentIds' | 'settings'>): Promise<void>;
  /** Starts the turn that the message opens, under the run reserved in it. `stopped` turns true when the person stops it before it runs. */
  start(chat: Chat, message: ChatMessage, stopped: () => boolean): Promise<RunRecord>;
  join(run: RunRecord, message: ChatMessage): Promise<void>;
  stop(run: RunRecord, force: boolean): Promise<void>;
  /** How many other chats end with the turn where the person ends its agent. */
  chatsBeside(run: RunRecord): Promise<number>;
  /** Why a turn that ended badly holds what waits. */
  pauseAfter(run: RunRecord): Omit<ChatPause, 'at'>;
}

export interface ChatServiceOptions {
  store: Pick<SqliteTaskStore, 'getChat' | 'listChatMessages' | 'listWaitingChats' | 'updateChat' | 'removeChat' | 'getRun' | 'snapshot'>;
  turns: ChatTurnPort;
  events: Pick<AppEventBus, 'emit'>;
  /** The person wrote something, in whichever chat. */
  personWrote?(): void;
  log?: (line: string) => void;
}

/** Who sends a message, where it is not the person at this computer. */
export interface ChatMessageOrigin {
  sender?: ChatSender;
  wake?: ChatWake;
  fromBot?: ChatBotAuthor;
  needsYes?: true;
  replyTo?: string;
  author?: PersonActor;
  sentBy?: PersonActor;
  requestId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const EDIT_HOLD_MS = 10 * 60_000;
/** Turns whose Stop is remembered: an agent can refuse a message long after it. */
const STOPS_KEPT = 200;
/**
 * How often the service looks for a chat that goes on now. It compares the clock each time: one timer until then
 * would run late by as long as the computer slept.
 */
const GO_ON_LOOK_MS = 20_000;
/** A limit can end a little after its time. After the last of these waits the chat stays as the limit left it. */
const GO_ON_AGAIN_MS = [5 * 60_000, 15 * 60_000, 45 * 60_000] as const;
/** Another limit that ends later than this, such as a week's, is not what the person agreed to wait for. */
const GO_ON_LATEST_MS = 2 * 60 * 60_000;
/** What stops the person's words to a bot too, because no turn could begin. Any other end of a turn lets them go. */
const HOLDS_A_BOT: ReadonlyArray<ChatPause['cause']> = ['LIMIT', 'SIGNED_OUT'];
const STOPPED_BEFORE_START = 'Stopped before the agent started.';

/**
 * Every message of every chat, from the moment it is stored until its agent read it. A message is
 * never refused for what the agent does now: it is stored first, waits for a cause the app can
 * name, and goes out by itself when the cause ends. One dispatcher per chat keeps the order.
 */
export class ChatService {
  /** The dispatcher at work for each chat, and whether something changed since it looked. */
  private readonly pumps = new Map<string, { again: boolean; done: Promise<void> }>();
  /** Chats whose turn is being started, with when the person stopped it meanwhile. */
  private readonly starting = new Map<string, { stoppedAt?: string }>();
  /** Turns that the person stopped, with when: what they wrote since is not held. */
  private readonly stops = new Map<string, string>();
  /** The last turn of each chat whose end is settled. A turn that ended before this service began has no end to settle. */
  private readonly settledTurns = new Map<string, string>();
  private readonly since = new Date().toISOString();
  /** Messages the person is changing, each until the timer looks again: they and what stands behind them wait. */
  private readonly editing = new Map<string, NodeJS.Timeout>();
  /** Turns that refused a message: it waits for their end. */
  private readonly refusedBy = new Map<string, string>();
  /** Chats that go on by themselves, with when. */
  private readonly goingOn = new Map<string, { taskId: string; at: string }>();
  private goingOnLook?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly options: ChatServiceOptions) {}

  /** Stores the message and answers; its turn starts after. A repeated id returns the stored message. */
  async send(input: SendChatMessageRequest, origin: ChatMessageOrigin = {}): Promise<ChatMessage> {
    requireUuid(input.id, 'message');
    const chatId = input.chatId ?? input.taskId;
    requireUuid(chatId, 'chat');
    const text = messageWords(input.text, Boolean(input.attachmentDraftId || input.attachmentIds?.length));
    // An agent, a bot or the app wrote it: nothing that the person has in the field or planned changes.
    const byAnother = Boolean(origin.sender || origin.fromBot || origin.wake);
    if ((input.references?.length ?? 0) > CHAT_REFERENCE_LIMIT) throw new UserFacingError(`A message can name ${CHAT_REFERENCE_LIMIT} files and chats.`);
    if (input.reviewRequest !== undefined) assertReviewRequestRecord(input.reviewRequest);
    const known = await this.options.store.getChat(input.taskId, chatId);
    if (!known && !input.side) throw new UserFacingError('This chat is gone.');
    const stoppedAt = new Date().toISOString();
    // After the Stop that goes with it, so it is not held by it.
    const now = input.stopFirst ? new Date(Date.parse(stoppedAt) + 1).toISOString() : stoppedAt;
    const create: Chat = known ?? {
      id: chatId, taskId: input.taskId, kind: input.side!, title: chatTitleFrom(text), createdAt: now, updatedAt: now
    };
    const stored = (await this.options.store.listChatMessages(chatId)).find((message) => message.id === input.id);
    if (stored) {
      if (stored.text !== text) throw new Error('This message ID has already been used for different content.');
      return stored;
    }
    await this.options.turns.assertFiles({ ...create, ...(input.settings ? { settings: input.settings } : {}) }, input);
    if (input.stopFirst) await this.pause(input.taskId, chatId, { cause: 'STOPPED' });
    const compacts = known && isCompactCommand(text) ? { turn: (await this.options.turns.state(known)).turn } : undefined;
    const message = await this.options.store.updateChat(input.taskId, chatId, ({ chat, messages, addedIds }) => {
      // Its memory is shortened once: a second press while that waits or runs changes nothing.
      const under = compacts && messages.find((item) => isCompactCommand(item.text) &&
        (item.state === 'WAITING' || item.state === 'HANDED_OVER' || (item.runId !== undefined && item.runId === compacts.turn?.id)));
      if (under) {
        if (chat.draft?.trim() === text) delete chat.draft;
        return under;
      }
      if (messages.some((item) => item.id === input.id)) throw new Error('The message is stored already.');
      if (messages.filter((item) => item.state === 'WAITING').length >= CHAT_WAITING_LIMIT) {
        throw new UserFacingError(`${CHAT_WAITING_LIMIT} messages wait here. Remove one before you add another.`);
      }
      const files = [...(input.attachmentIds ?? []), ...addedIds];
      const record: ChatMessage = {
        id: input.id, chatId, taskId: input.taskId, order: nextOrder(messages), text,
        delivery: input.delivery ?? 'NEXT_STEP', state: 'WAITING',
        ...(files.length ? { attachmentIds: files } : {}),
        ...(input.references?.length ? { references: input.references } : {}),
        ...(input.subject ? { subject: input.subject } : {}),
        ...(input.reviewRequest ? { reviewRequest: input.reviewRequest } : {}),
        ...origin, createdAt: now, updatedAt: now
      };
      messages.push(record);
      if (!byAnother) delete chat.goesOn;
      if (input.settings) chat.settings = input.settings;
      // One that began with unsent words is named by the first that go out.
      if (chat.kind !== 'MAIN' && !chat.title) chat.title = chatTitleFrom(text);
      if (!byAnother) {
        if (chat.draft?.trim() === text) {
          delete chat.draft;
          delete chat.draftReferences;
        }
        if (chat.draftAttachmentId === input.attachmentDraftId) delete chat.draftAttachmentId;
        chat.readAt = now;
      }
      if (!messages.some((item) => item.held)) delete chat.pause;
      return record;
    }, { create, ...(input.attachmentDraftId ? { attachmentDraftId: input.attachmentDraftId } : {}) });
    if (!byAnother) this.options.personWrote?.();
    this.changed(input.taskId, chatId);
    if (input.stopFirst) await this.interrupt(create, false, stoppedAt).catch((error: unknown) => this.log(chatId, 'Stop', error));
    this.pump(input.taskId, chatId);
    return message;
  }

  /** Changes or removes a message that no agent has. */
  async edit(input: EditChatMessageRequest): Promise<void> {
    const chat = await this.chatOf(input.taskId, input.id);
    const text = input.text === undefined ? undefined : messageWords(input.text, Boolean(input.attachmentDraftId || input.attachmentIds?.length));
    await this.options.store.updateChat(input.taskId, chat.id, ({ messages, addedIds }) => {
      const index = messages.findIndex((item) => item.id === input.id);
      const message = messages[index];
      // Asked again after a lost answer: the message has these words already.
      if (message && text !== undefined && message.text === text && text !== input.expected && !input.delivery && !input.attachmentDraftId) return;
      if (!message || !['WAITING', 'NOT_SENT', 'NOT_KNOWN'].includes(message.state) || (message.state === 'WAITING' && message.runId)) {
        throw new UserFacingError('The agent has this message already.');
      }
      if (input.expected !== undefined && message.text !== input.expected) throw new UserFacingError('The message changed since you read it.');
      if (input.attachmentIds?.some((id) => !(message.attachmentIds ?? []).includes(id))) throw new Error('A message keeps only its own files.');
      if (text === undefined && !input.delivery) {
        messages.splice(index, 1);
        return;
      }
      const files = [...(input.attachmentIds ?? message.attachmentIds ?? []), ...addedIds];
      Object.assign(message, {
        ...(text !== undefined ? { text } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
        attachmentIds: files.length ? files : undefined,
        updatedAt: new Date().toISOString()
      });
    }, input.attachmentDraftId ? { attachmentDraftId: input.attachmentDraftId } : {});
    this.leaveEdit(input.id);
    this.changed(input.taskId, chat.id);
    this.pump(input.taskId, chat.id);
  }

  /** While the person changes a waiting message, it and what stands behind it stay, but not for good. */
  async holdForEdit(input: { taskId: string; id: string; editing: boolean }): Promise<void> {
    const chat = await this.chatOf(input.taskId, input.id);
    const known = this.leaveEdit(input.id);
    if (input.editing && !this.closed) {
      const timer = setTimeout(() => {
        this.editing.delete(input.id);
        this.pump(input.taskId, chat.id);
      }, EDIT_HOLD_MS);
      timer.unref?.();
      this.editing.set(input.id, timer);
    } else if (known) this.pump(input.taskId, chat.id);
  }

  /** Sends a message again that was not sent, or perhaps not received. Its words go as a new delivery. */
  async resend(input: ResendChatMessageRequest): Promise<void> {
    const chat = await this.chatOf(input.taskId, input.id);
    // The person sent it now: from here its turn counts, however long ago the words were written.
    const at = new Date().toISOString();
    await this.options.store.updateChat(input.taskId, chat.id, ({ messages }) => {
      const message = messages.find((item) => item.id === input.id);
      if (!message) throw new UserFacingError('This message is gone.');
      // Asked again after a lost answer: it is on its way already.
      if (!['NOT_SENT', 'NOT_KNOWN'].includes(message.state)) return;
      const { runId: _run, sessionId: _session, joined: _joined, detail: _detail, output: _output, held: _held, settings: _settings, ...rest } = message;
      messages.splice(messages.indexOf(message), 1, {
        ...rest, state: 'WAITING', delivery: 'NEXT_STEP', order: nextOrder(messages), createdAt: at, updatedAt: at
      });
    });
    this.changed(input.taskId, chat.id);
    this.pump(input.taskId, chat.id);
  }

  /** The person lets another agent's message in. */
  async allow(input: ResendChatMessageRequest): Promise<void> {
    const chat = await this.chatOf(input.taskId, input.id);
    await this.options.store.updateChat(input.taskId, chat.id, ({ messages }) => {
      const message = messages.find((item) => item.id === input.id);
      if (message) delete message.needsYes;
    });
    this.options.personWrote?.();
    this.changed(input.taskId, chat.id);
    this.pump(input.taskId, chat.id);
  }

  /** Everything that was held goes out again, in its order. */
  async resume(input: ChatRequest): Promise<void> {
    const chat = await this.requireChat(input);
    await this.options.store.updateChat(input.taskId, chat.id, ({ chat: current, messages }) => {
      delete current.goesOn;
      release(current, messages);
    });
    this.changed(input.taskId, chat.id);
    this.pump(input.taskId, chat.id);
  }

  /** Lets the chat go on by itself once the limit ends that stopped its last turn, or takes that back. */
  private async planGoingOn(chat: Chat, goesOn: boolean, fromBot?: ChatBotAuthor): Promise<void> {
    const { ended, turn } = await this.options.turns.state(chat);
    const until = goesOn && ended && !turn ? limitEndOf(this.options.turns.pauseAfter(ended)) : undefined;
    if (goesOn && !until) throw new UserFacingError('It is not known when the limit ends.');
    await this.options.store.updateChat(chat.taskId, chat.id, ({ chat: current }) => {
      if (until && ended) current.goesOn = { at: until, runId: ended.id, ...(fromBot ? { fromBot } : {}) };
      else delete current.goesOn;
    });
    this.watchGoingOn(chat.taskId, chat.id, until);
    this.changed(chat.taskId, chat.id);
  }

  private watchGoingOn(taskId: string, chatId: string, at: string | undefined): void {
    if (at) this.goingOn.set(chatId, { taskId, at });
    else this.goingOn.delete(chatId);
    if (this.closed || this.goingOn.size === 0 || this.goingOnLook) return;
    this.goingOnLook = setTimeout(() => {
      this.goingOnLook = undefined;
      void this.goOnNow().finally(() => {
        const [next] = this.goingOn;
        if (next) this.watchGoingOn(next[1].taskId, next[0], next[1].at);
      });
    }, GO_ON_LOOK_MS);
    // It keeps no process alive and no computer awake: a chat whose time passed meanwhile goes on at the next look.
    this.goingOnLook.unref?.();
  }

  /** Every chat whose time has come goes on: with what was held, or else with a word to continue. */
  async goOnNow(now = Date.now()): Promise<void> {
    for (const [chatId, { taskId, at }] of [...this.goingOn]) {
      if (this.closed || Date.parse(at) > now) continue;
      this.goingOn.delete(chatId);
      await this.goOn(taskId, chatId).catch((error: unknown) => this.log(chatId, 'Going on after a limit', error));
    }
  }

  private async goOn(taskId: string, chatId: string): Promise<void> {
    const chat = await this.options.store.getChat(taskId, chatId);
    if (!chat?.goesOn || chat.goesOn.began) return;
    const state = await this.options.turns.state(chat);
    const stands = !state.turn && !this.starting.has(chatId) && state.ended?.id === chat.goesOn.runId;
    await this.options.store.updateChat(taskId, chatId, ({ chat: current, messages }) => {
      const plan = current.goesOn;
      if (!plan || plan.began || plan.runId !== chat.goesOn!.runId) return;
      // The chat went on without it.
      if (!stands) {
        delete current.goesOn;
        return;
      }
      current.goesOn = { ...plan, began: true };
      if (release(current, messages)) return;
      const at = new Date().toISOString();
      messages.push({
        id: randomUUID(), chatId, taskId, order: nextOrder(messages), text: GO_ON_WORDS, delivery: 'NEXT_STEP', state: 'WAITING', ...(plan.fromBot ? { fromBot: plan.fromBot } : {}), createdAt: at, updatedAt: at
      });
    });
    this.changed(taskId, chatId);
    this.pump(taskId, chatId);
  }

  /** Stops the turn under way and holds what waits. It never waits behind other work. */
  async stop(input: StopChatRequest): Promise<void> {
    const chat = await this.requireChat(input);
    const at = new Date().toISOString();
    await this.pause(input.taskId, chat.id, { cause: 'STOPPED' });
    await this.interrupt(chat, input.force === true, at);
  }

  /**
   * Ends the turn under way because what its agent may do is another now, and goes on at once: with what waits, or
   * else with a word to continue, whose id is `id`. Nothing is held, because nobody stopped it.
   */
  async startOver({ taskId, id }: { taskId: string; id: string }, { fromBot }: Pick<ChatMessageOrigin, 'fromBot'> = {}): Promise<void> {
    const chat = await this.requireChat({ taskId });
    const { turn } = await this.options.turns.state(chat);
    if (!turn) return;
    await this.options.store.updateChat(taskId, chat.id, ({ messages }) => {
      if (waitingInOrder(messages).length || messages.some((message) => message.id === id)) return;
      const at = new Date().toISOString();
      messages.push({ id, chatId: chat.id, taskId, order: nextOrder(messages), text: GO_ON_WORDS, delivery: 'AFTER_TURN', state: 'WAITING', ...(fromBot ? { fromBot } : {}), createdAt: at, updatedAt: at });
    });
    this.changed(taskId, chat.id);
    this.remember(turn.id, new Date().toISOString());
    await this.options.turns.stop(turn, false);
  }

  /** Nothing of the task's chats goes on by itself: their turns end, and what waits is held. */
  async rest(taskId: string): Promise<void> {
    const state = await this.options.store.snapshot();
    const busy = new Set([
      ...state.chatMessages.filter((message) => message.taskId === taskId && message.state === 'WAITING' && !message.setAside).map((message) => message.chatId),
      ...state.chats.filter((chat) => chat.taskId === taskId && this.starting.has(chat.id)).map((chat) => chat.id)
    ]);
    for (const chatId of busy) await this.stop({ taskId, chatId });
    for (const chat of state.chats) if (chat.taskId === taskId && chat.goesOn && !busy.has(chat.id)) await this.planGoingOn(chat, false);
  }

  async update(input: UpdateChatRequest, { fromBot }: Pick<ChatMessageOrigin, 'fromBot'> = {}): Promise<void> {
    const stored = await this.options.store.getChat(input.taskId, input.chatId ?? input.taskId);
    if (stored && input.goesOn !== undefined) await this.planGoingOn(stored, input.goesOn, fromBot);
    if (!stored && !input.side) throw new UserFacingError('This chat is gone.');
    // A side chat begins with the first thing that is worth keeping, not with an empty field.
    if (!stored && !(input.draft || input.draftAttachmentId || input.settings || input.fresh)) return;
    if (!stored) requireUuid(input.chatId, 'chat');
    const now = new Date().toISOString();
    const chat: Chat = stored ?? { id: input.chatId!, taskId: input.taskId, kind: input.side!, createdAt: now, updatedAt: now };
    const bare = await this.options.store.updateChat(input.taskId, chat.id, ({ chat: current, messages }) => {
      if (input.draft !== undefined) {
        if (input.draft.length > CHAT_MESSAGE_MAX_LENGTH) throw new UserFacingError('The message is too long.');
        if (input.draft) current.draft = input.draft;
        else delete current.draft;
      }
      if (input.draftReferences?.length && current.draft) current.draftReferences = input.draftReferences.slice(0, CHAT_REFERENCE_LIMIT);
      else if (input.draftReferences || !current.draft) delete current.draftReferences;
      if (input.draftAttachmentId === null) delete current.draftAttachmentId;
      else if (input.draftAttachmentId !== undefined) current.draftAttachmentId = input.draftAttachmentId;
      if (input.settings === null) delete current.settings;
      else if (input.settings !== undefined) current.settings = input.settings;
      if (input.title !== undefined) current.title = chatTitleFrom(input.title, 120);
      if (input.fresh !== undefined) {
        if (input.fresh) current.fresh = true;
        else delete current.fresh;
      }
      if (input.read !== undefined) {
        if (input.read) current.readAt = new Date().toISOString();
        else delete current.readAt;
      }
      return isBare(current, messages);
    }, stored ? {} : { create: chat });
    if (bare) await this.options.store.removeChat(input.taskId, chat.id, isBare);
    // A draft is the composer's own; everything else is worth a look elsewhere.
    if (!stored || bare || input.settings !== undefined || input.title !== undefined || input.read !== undefined || input.fresh !== undefined) this.changed(input.taskId, chat.id);
  }

  /** Closes a side chat for good: its turn ends and its messages go. */
  async remove(input: { taskId: string; chatId: string }): Promise<void> {
    const chat = await this.requireChat(input);
    await this.stop(input).catch((error: unknown) => this.log(chat.id, 'Stop', error));
    await this.options.store.removeChat(input.taskId, chat.id);
    this.changed(input.taskId, chat.id);
  }

  /** Why each waiting message waits now, by its id. */
  async waitCauses(taskId: string, chatId: string = taskId): Promise<Record<string, ChatWaitCause>> {
    const chat = await this.options.store.getChat(taskId, chatId);
    if (!chat) return {};
    const [messages, state] = await Promise.all([this.options.store.listChatMessages(chatId), this.state(chat)]);
    return Object.fromEntries(chatWaitCauses({ messages, ...(chat.pause ? { pause: chat.pause } : {}), ...state }));
  }

  /** How many other chats end with this one's agent, because one program runs them. */
  async endsWith({ taskId, chatId = taskId }: ChatRequest): Promise<number> {
    const chat = await this.options.store.getChat(taskId, chatId);
    const { turn } = chat ? await this.options.turns.state(chat) : {};
    return turn ? this.options.turns.chatsBeside(turn) : 0;
  }

  /** The agent named the message in its own record: it read it. */
  async read(taskId: string, chatId: string, messageId: string): Promise<void> {
    await this.options.store.updateChat(taskId, chatId, ({ messages }) => {
      const message = messages.find((item) => item.id === messageId);
      if (message?.state === 'HANDED_OVER') Object.assign(message, { state: 'READ', updatedAt: new Date().toISOString() });
    });
    this.changed(taskId, chatId);
  }

  /** A turn ended: what it took is settled, and what waits goes on or is held with the cause. */
  async turnEnded(run: RunRecord, chatId: string): Promise<void> {
    const chat = await this.options.store.getChat(run.taskId, chatId);
    if (!chat) return;
    if (this.settledTurns.get(chatId) !== run.id) await this.settle(run, chatId);
    this.pump(run.taskId, chatId);
  }

  /** The dispatcher settles the last turn itself where it looks before the turn's end arrived here, so nothing goes out in between. */
  private isSettled(chatId: string, run: RunRecord): boolean {
    return !run.endedAt || run.endedAt < this.since || this.settledTurns.get(chatId) === run.id;
  }

  private async settle(run: RunRecord, chatId: string): Promise<void> {
    const completed = run.status === 'COMPLETED';
    const next = await this.options.store.updateChat(run.taskId, chatId, ({ chat: current, messages }) => {
      const now = new Date().toISOString();
      for (const message of messages) {
        if (message.runId !== run.id || message.state !== 'HANDED_OVER') continue;
        Object.assign(message, { state: completed ? 'READ' : 'NOT_KNOWN', updatedAt: now });
      }
      // The person's own Stop held what waited then. What they wrote since goes out, also after a failure.
      const pause = completed || this.stops.has(run.id) ? undefined : this.options.turns.pauseAfter(run);
      // A turn of an earlier start of the app: `recover` held what waited, and the person may have let it go since.
      const heldAtStart = pause?.cause === 'APP_CLOSED' && run.startedAt < this.since;
      if (pause && !heldAtStart && (run.mode !== 'BOT' || HOLDS_A_BOT.includes(pause.cause))) hold(current, messages, pause, now, run.endedAt ?? now);
      const plan = current.goesOn;
      if (!plan?.began || plan.runId !== run.id) return undefined;
      const at = pause?.cause === 'LIMIT' ? goingOnAgain(plan, pause, Date.parse(now)) : undefined;
      if (at) current.goesOn = { at, runId: run.id, tries: (plan.tries ?? 0) + 1, ...(plan.fromBot ? { fromBot: plan.fromBot } : {}) };
      else delete current.goesOn;
      return at;
    });
    if (next) this.watchGoingOn(run.taskId, chatId, next);
    this.settledTurns.set(chatId, run.id);
    for (const [message, runId] of this.refusedBy) if (runId === run.id) this.refusedBy.delete(message);
    this.changed(run.taskId, chatId);
  }

  /** Looks again at every chat with waiting messages, the longest waiting first. */
  async pumpAll(): Promise<void> {
    if (this.closed) return;
    const waiting = await this.options.store.listWaitingChats().catch((error: unknown) => {
      this.options.log?.(`The chats with waiting messages could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    });
    for (const { taskId, chatId } of waiting) this.pump(taskId, chatId);
  }

  /** Holds what waits, with its cause. */
  async pause(taskId: string, chatId: string, pause: Omit<ChatPause, 'at'>): Promise<void> {
    await this.options.store.updateChat(taskId, chatId, ({ chat, messages }) => hold(chat, messages, pause, new Date().toISOString()));
    this.changed(taskId, chatId);
  }

  /**
   * After a restart nothing goes out by itself: what waited is held, and what was on its way is settled by the stored
   * run. A bot's chat is the exception: its answer does nothing that the person did not ask for, so their words go on.
   */
  async recover(): Promise<void> {
    const state = await this.options.store.snapshot();
    const runs = new Map(state.runs.map((run) => [run.id, run]));
    const chats = new Set(state.chatMessages
      .filter((message) => !message.setAside && (message.state === 'HANDED_OVER' || (message.state === 'WAITING' && ((!message.held && !message.needsYes) || message.runId))))
      .map((message) => message.chatId));
    // What went on was cut off with the app, as every turn; what still waits for its time goes on then.
    for (const chat of state.chats) {
      if (chat.goesOn?.began) chats.add(chat.id);
      else if (chat.goesOn) this.watchGoingOn(chat.taskId, chat.id, chat.goesOn.at);
    }
    for (const chatId of chats) {
      const taskId = state.chats.find((chat) => chat.id === chatId)!.taskId;
      const ofBot = state.tasks.find(({ id }) => id === taskId)?.botId !== undefined;
      await this.options.store.updateChat(taskId, chatId, ({ chat, messages }) => {
        const now = new Date().toISOString();
        for (const message of messages) {
          const run = message.runId ? runs.get(message.runId) : undefined;
          if (message.state === 'WAITING' && message.runId) {
            // The turn was starting: a provider that knows the turn has the words.
            if (run?.providerTurnId) {
              Object.assign(message, { state: 'READ', sessionId: run.sessionId, updatedAt: now });
              begun(chat, run);
            }
            // A turn is on its way to the agent as soon as it is starting; only one that still waited there was surely not sent.
            else if (run && run.status !== 'QUEUED') Object.assign(message, { state: 'NOT_KNOWN', updatedAt: now });
            else delete message.runId;
          } else if (message.state === 'HANDED_OVER') {
            Object.assign(message, { state: run?.status === 'COMPLETED' ? 'READ' : 'NOT_KNOWN', updatedAt: now });
          }
          // Only what waits is held.
          if (message.state !== 'WAITING') delete message.held;
        }
        if (chat.goesOn?.began) delete chat.goesOn;
        if (ofBot) dropWakes(messages);
        else hold(chat, messages, { cause: 'APP_CLOSED' }, now);
      });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.goingOnLook);
    for (const timer of this.editing.values()) clearTimeout(timer);
    this.editing.clear();
    await Promise.allSettled([...this.pumps.values()].map((pump) => pump.done));
  }

  /** Whether a turn of the chat is being started. */
  isStarting(chatId: string): boolean {
    return this.starting.has(chatId);
  }

  /** Runs the chat's dispatcher, or tells the one at work to look again. */
  pump(taskId: string, chatId: string): void {
    if (this.closed) return;
    const current = this.pumps.get(chatId);
    if (current) {
      current.again = true;
      return;
    }
    const entry = { again: true, done: Promise.resolve() };
    this.pumps.set(chatId, entry);
    entry.done = (async () => {
      while (entry.again && !this.closed) {
        entry.again = false;
        if (await this.step(taskId, chatId)) entry.again = true;
      }
    })().catch((error: unknown) => this.log(chatId, 'The dispatcher', error)).finally(() => {
      this.pumps.delete(chatId);
      if (entry.again && !this.closed) this.pump(taskId, chatId);
    });
  }

  /** The dispatcher's work for a chat, for tests and an orderly close. */
  async settled(chatId: string): Promise<void> {
    while (this.pumps.has(chatId)) await this.pumps.get(chatId)!.done;
  }

  /** A turn that the person stopped takes nothing more, though its agent may work until it hears the stop. */
  private async state(chat: Chat): Promise<ChatTurnState> {
    const state = await this.options.turns.state(chat);
    return state.turn && this.stops.has(state.turn.id) ? { ...state, takesNextStep: false } : state;
  }

  /** Does the one next thing for a chat; whether to look again at once. */
  private async step(taskId: string, chatId: string): Promise<boolean> {
    const chat = await this.options.store.getChat(taskId, chatId);
    if (!chat) return false;
    const messages = await this.options.store.listChatMessages(chatId);
    const state = await this.state(chat);
    if (state.ended && !this.isSettled(chatId, state.ended)) {
      await this.settle(state.ended, chatId);
      return true;
    }
    const action = nextChatAction({ messages, ...(chat.pause ? { pause: chat.pause } : {}), ...state });
    if (action.kind === 'NONE' || this.editing.has(action.message.id)) return false;
    if (action.kind === 'JOIN') {
      if (this.refusedBy.get(action.message.id) === state.turn!.id) return false;
      return this.join(action.message, state.turn!);
    }
    return this.start(action.message);
  }

  /**
   * Takes a waiting message for its delivery, as it stands at that moment. Undefined where it does
   * not wait any more: the person stopped, changed, removed or set it aside since the dispatcher read it.
   */
  private async claim(message: ChatMessage, update: Partial<ChatMessage>): Promise<{ chat: Chat; message: ChatMessage } | undefined> {
    const claimed = await this.options.store.updateChat(message.taskId, message.chatId, ({ chat, messages }) => {
      const current = messages.find((item) => item.id === message.id);
      if (!current || current.state !== 'WAITING' || current.held || current.needsYes || current.setAside || current.runId || this.editing.has(current.id)) return undefined;
      Object.assign(current, update);
      // A turn that the person or another chat began ends the plan; its own turn shows whether the limit still holds.
      if (update.runId && !update.joined && chat.goesOn) {
        if (chat.goesOn.began) chat.goesOn.runId = update.runId;
        else delete chat.goesOn;
      }
      return { chat, message: current };
    });
    if (claimed) this.changed(message.taskId, message.chatId);
    return claimed;
  }

  /** The agent does not have it after all: it takes its old place again. With a cause, it and what waited at `before` are held. */
  private async putBack(message: ChatMessage, pause?: Omit<ChatPause, 'at'>, before?: string): Promise<void> {
    await this.options.store.updateChat(message.taskId, message.chatId, ({ chat, messages }) => {
      const current = messages.find((item) => item.id === message.id);
      if (!current) return;
      current.state = 'WAITING';
      delete current.joined;
      delete current.runId;
      delete current.sessionId;
      if (pause) hold(chat, messages, pause, new Date().toISOString(), before);
    });
    this.changed(message.taskId, message.chatId);
  }

  private async join(message: ChatMessage, run: RunRecord): Promise<boolean> {
    const claimed = await this.claim(message, { state: 'HANDED_OVER', joined: true, runId: run.id, sessionId: run.sessionId });
    if (!claimed) return true;
    try {
      await this.options.turns.join(run, claimed.message);
      return true;
    } catch (error) {
      if (error instanceof ChatDeliveryUnknown) return true;
      // It takes its old place again and opens the next turn, or is tried with the one after. A Stop meanwhile holds it.
      this.refusedBy.set(message.id, run.id);
      const stoppedAt = this.stops.get(run.id);
      await this.putBack(claimed.message, stoppedAt ? { cause: 'STOPPED' } : undefined, stoppedAt);
      if (!(error instanceof ChatJoinRefused)) this.log(message.chatId, 'Joining the turn', error);
      return true;
    }
  }

  private async start(message: ChatMessage): Promise<boolean> {
    const { taskId, chatId } = message;
    const runId = randomUUID();
    const entry: { stoppedAt?: string } = {};
    this.starting.set(chatId, entry);
    try {
      const claimed = await this.claim(message, { runId });
      if (!claimed) return true;
      const run = await this.options.turns.start(claimed.chat, claimed.message, () => entry.stoppedAt !== undefined);
      // Stopped before its agent got the words, which wait again.
      if (run.status === 'INTERRUPTED' && !run.providerTurnId) throw new ChatStartDeferred({ cause: 'STOPPED', detail: STOPPED_BEFORE_START });
      if (entry.stoppedAt) this.remember(run.id, entry.stoppedAt);
      try {
        await this.change(message, {
          state: 'READ', runId: run.id, sessionId: run.sessionId, ...(claimed.chat.settings ? { settings: claimed.chat.settings } : {})
        }, run);
      } catch (error) {
        // The chat was removed meanwhile: nobody could stop this turn any more.
        await this.options.turns.stop(run, false).catch((failed: unknown) => this.log(chatId, 'Stop', failed));
        throw error;
      }
      if (entry.stoppedAt) await this.options.turns.stop(run, false).catch((error: unknown) => this.log(chatId, 'Stop', error));
      return true;
    } catch (error) {
      // Its end is settled here.
      this.settledTurns.set(chatId, runId);
      const unsaved = (failed: unknown) => this.log(chatId, 'Saving what became of a message', failed);
      if (error instanceof ChatStartDeferred) {
        await this.putBack(message, error.pause, error.pause?.cause === 'STOPPED' ? entry.stoppedAt : undefined).catch(unsaved);
        return false;
      }
      if (entry.stoppedAt && !await this.options.store.getRun(runId)) {
        await this.putBack(message, { cause: 'STOPPED', detail: STOPPED_BEFORE_START }, entry.stoppedAt).catch(unsaved);
        return false;
      }
      const git = gitFailure(error);
      const detail = git ? `${git.words}.` : reasonOf(error);
      if (message.wake) {
        await this.options.store.updateChat(taskId, chatId, ({ messages }) => dropWakes(messages, message.id)).catch(unsaved);
        this.options.log?.(`A bot was not waked: ${git?.output ?? detail}`);
        return true;
      }
      await this.change(message, { state: error instanceof ChatDeliveryUnknown ? 'NOT_KNOWN' : 'NOT_SENT', detail, ...(git ? { output: git.output } : {}) }).catch(unsaved);
      await this.pause(taskId, chatId, { cause: 'FAILED', detail }).catch(unsaved);
      return false;
    } finally {
      this.starting.delete(chatId);
      this.changed(taskId, chatId);
    }
  }

  /** Stops the turn under way, or the one that is being started. */
  private async interrupt(chat: Chat, force: boolean, at: string): Promise<void> {
    const starting = this.starting.get(chat.id);
    if (starting) starting.stoppedAt ??= at;
    const { turn } = await this.options.turns.state(chat);
    if (!turn) return;
    this.remember(turn.id, at);
    await this.options.turns.stop(turn, force);
  }

  private remember(runId: string, stoppedAt: string): void {
    this.stops.set(runId, stoppedAt);
    for (const known of this.stops.keys()) {
      if (this.stops.size <= STOPS_KEPT) break;
      this.stops.delete(known);
    }
  }

  private async change(message: ChatMessage, update: Partial<ChatMessage>, run?: RunRecord): Promise<ChatMessage> {
    const stored = await this.options.store.updateChat(message.taskId, message.chatId, ({ chat, messages }) => {
      const current = messages.find((item) => item.id === message.id);
      if (!current) throw new UserFacingError('The message was removed.');
      Object.assign(current, update, { updatedAt: new Date().toISOString() });
      for (const key of Object.keys(update) as Array<keyof ChatMessage>) if (current[key] === undefined) delete current[key];
      // Only what waits is held.
      if (current.state !== 'WAITING') delete current.held;
      if (run) begun(chat, run);
      return current;
    });
    this.changed(message.taskId, message.chatId);
    return stored;
  }

  /** Ends the hold of a message that the person changed; whether there was one. */
  private leaveEdit(messageId: string): boolean {
    clearTimeout(this.editing.get(messageId));
    return this.editing.delete(messageId);
  }

  private async requireChat(input: ChatRequest): Promise<Chat> {
    const chat = await this.options.store.getChat(input.taskId, input.chatId ?? input.taskId);
    if (!chat) throw new UserFacingError('This chat is gone.');
    return chat;
  }

  private async chatOf(taskId: string, messageId: string): Promise<Chat> {
    const message = (await this.options.store.snapshot()).chatMessages.find((item) => item.id === messageId && item.taskId === taskId);
    const chat = message ? await this.options.store.getChat(taskId, message.chatId) : undefined;
    if (!chat) throw new UserFacingError('This message is gone.');
    return chat;
  }

  private changed(taskId: string, chatId: string): void {
    this.options.events.emit({ type: 'chat.updated', taskId, payload: { chatId }, at: new Date().toISOString() });
  }

  private log(chatId: string, what: string, error: unknown): void {
    this.options.log?.(`${what} failed in chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A side chat with nothing in it that anyone would miss. */
function isBare(chat: Chat, messages: readonly ChatMessage[]): boolean {
  return chat.kind !== 'MAIN' && !messages.length && !chat.draft && !chat.draftAttachmentId && !chat.settings && !chat.fresh;
}

/** A turn of the chat began: the next one goes on in its session. */
function begun(chat: Chat, run: RunRecord): void {
  if (chat.kind !== 'MAIN') chat.sessionId = run.sessionId;
  delete chat.fresh;
  delete chat.startsFrom;
}

/** What was held waits as before; whether there was any. */
function release(chat: Chat, messages: readonly ChatMessage[]): boolean {
  delete chat.pause;
  const held = messages.filter((message) => message.held);
  for (const message of held) delete message.held;
  return held.length > 0;
}

function limitEndOf(pause: Omit<ChatPause, 'at'>): string | undefined {
  return pause.cause === 'LIMIT' ? pause.until : undefined;
}

/** When a chat tries again whose limit still held. */
function goingOnAgain(plan: ChatGoingOn, pause: Omit<ChatPause, 'at'>, now: number): string | undefined {
  const wait = GO_ON_AGAIN_MS[plan.tries ?? 0];
  if (wait === undefined) return undefined;
  const until = pause.until ? Date.parse(pause.until) : 0;
  const at = Math.max(until, now + wait);
  return until > now + GO_ON_LATEST_MS ? undefined : new Date(at).toISOString();
}

/** Holds what waits with its cause: with `before`, only what the person did not write or change since. */
function hold(chat: Chat, messages: ChatMessage[], pause: Omit<ChatPause, 'at'>, at: string, before?: string): void {
  // What the app wakes a bot with is never held: its news come again.
  let held = dropWakes(messages) && HOLDS_A_BOT.includes(pause.cause);
  // The person's Stop, or a turn that could not start, is nothing to wait out.
  if (pause.cause !== 'LIMIT' && pause.cause !== 'APP_CLOSED') delete chat.goesOn;
  for (const message of messages) {
    if (message.state !== 'WAITING' || message.runId || message.setAside || message.needsYes || (before !== undefined && message.updatedAt > before)) continue;
    message.held = true;
    held = true;
  }
  if (held || (pause.cause === 'STOPPED' && before === undefined)) chat.pause = { ...pause, at };
}

/** Takes out what the app wrote to wake a bot and no agent has; whether there was any. `id`: this one, which was on its way. */
function dropWakes(messages: ChatMessage[], id?: string): boolean {
  const gone = messages.filter((message) => message.wake && message.state === 'WAITING' && (id === undefined ? !message.runId : message.id === id));
  for (const message of gone) messages.splice(messages.indexOf(message), 1);
  return gone.length > 0;
}

function nextOrder(messages: readonly ChatMessage[]): number {
  return messages.reduce((last, message) => Math.max(last, message.order), 0) + 1;
}

function messageWords(text: unknown, withFiles: boolean): string {
  if (typeof text !== 'string') throw new Error('A message needs its text.');
  if (text.length > CHAT_MESSAGE_MAX_LENGTH) {
    throw new UserFacingError(`A message can have ${CHAT_MESSAGE_MAX_LENGTH.toLocaleString('en-US')} characters. Attach the rest as a file.`);
  }
  // Only the empty lines around the words go: indentation at the start of code is the person's.
  const words = text.replace(/^(?:[^\S\n]*\n)+/u, '').trimEnd();
  if (!words.trim() && !withFiles) throw new UserFacingError('Write a message first.');
  return words;
}

function requireUuid(value: unknown, label: string): void {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error(`A valid ${label} ID is required.`);
}
