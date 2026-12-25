import { command, object, query } from './spec';
import type { RemoteChatInput, RemoteChatMessageEditInput, RemoteChatMessageInput, RemoteChatMessageRefInput, RemoteSideChatInput, RemoteSideMessageInput, RemoteStopChatInput, RemoteUpdateChatInput, TaskInput } from './remoteInputs';
import type {
  ChatMessage,
  ChatRequest,
  ChatWaitCause,
  EditChatMessageRequest,
  ResendChatMessageRequest,
  SendChatMessageRequest,
  StopChatRequest,
  UpdateChatRequest
} from '../../chat';

/**
 * The chats: a task's main chat, its side chats and the preview's. A message is stored before its
 * send answers and goes out by itself; it is never refused for what the agent does now. Through a
 * hub the main chat is its driver's, and a side chat is its asker's alone.
 */
export const CHATS_OPERATIONS = {
  sendChatMessage: command<SendChatMessageRequest, ChatMessage, RemoteChatMessageInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  /** A question in a side chat of one's own: who reads the repository asks. */
  sendSideChatMessage: command<SendChatMessageRequest & { side: 'SIDE' }, ChatMessage, RemoteSideMessageInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  /** Without `text`, takes a message back that no agent has. */
  editChatMessage: command<EditChatMessageRequest, void, RemoteChatMessageEditInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  /** A message that the person changes waits, with those behind it, until they save it or leave it. */
  holdChatMessage: command<{ taskId: string; id: string; editing: boolean }, void, RemoteChatMessageRefInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  resendChatMessage: command<ResendChatMessageRequest, void, RemoteChatMessageRefInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  resumeChat: command<ChatRequest, void, RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** With `force`, ends the program of an agent that does not stop. */
  stopChat: command<StopChatRequest, void, RemoteStopChatInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Starts what waits for a free place now, beside the agents that work. */
  startChatNow: command<ChatRequest, void, RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** The chat's own words that are not sent, its choice of agent, its name and what was seen of it. */
  updateChat: command<UpdateChatRequest, void, RemoteUpdateChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  stopSideChat: command<ChatRequest & { chatId: string }, void, RemoteSideChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  /** Ends a side chat for good, with its messages. */
  removeChat: command<ChatRequest & { chatId: string }, void, RemoteSideChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live' }
  }),
  /** Why each waiting message of a chat waits now, by its id. */
  readChatWaits: query<ChatRequest, Record<string, ChatWaitCause>, RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /**
   * The agent's process up and its session loaded ahead of the next message, as the open chat asks.
   * It answers at once, and the host does it only where nothing holds the task and a process slot is free.
   */
  warmTask: query<{ taskId: string }, void, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  })
} as const;
