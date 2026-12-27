import { command, object, query } from './spec';
import type { RemoteChatInput, RemoteChatMessageEditInput, RemoteChatMessageInput, RemoteChatMessageRefInput, RemoteChatPlaceInput, RemoteChatVersionInput, RemoteFileSearchInput, RemoteGoBackInput, RemoteRunInput, RemoteSideChatInput, RemoteSideMessageInput, RemoteStopChatInput, RemoteUpdateChatInput, TaskInput } from './remoteInputs';
import type {
  ArrangeChatsRequest,
  ChatCommand,
  ChatListEntry,
  ChatMessage,
  ChatRequest,
  ChatWaitCause,
  EditChatMessageRequest,
  GoBackInChatRequest,
  GoingBackPreview,
  ResendChatMessageRequest,
  ReturnToChatVersionRequest,
  SendChatMessageRequest,
  StartTalkRequest,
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
  /** The chat's own words that are not sent, its choice of agent, its name and what was seen of it: a main chat's by its driver, a side chat's by its asker. */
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
  /** How many other chats end where the person ends the agent of this one: one program can run several. */
  countChatsEndingWith: query<ChatRequest, number, RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** Why each waiting message of a chat waits now, by its id. */
  readChatWaits: query<ChatRequest, Record<string, ChatWaitCause>, RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** Lets a message in that another chat's agent wrote. */
  allowChatMessage: command<ResendChatMessageRequest, void, RemoteChatMessageRefInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** What going back to before a message would set aside, and which files differ since. */
  previewGoingBack: query<{ taskId: string; messageId: string }, GoingBackPreview, RemoteChatPlaceInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** Sends changed words from the place of an old message. What stood after it becomes an older version. */
  goBackInChat: command<GoBackInChatRequest, ChatMessage, RemoteGoBackInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  returnToChatVersion: command<ReturnToChatVersionRequest, void, RemoteChatVersionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** What one turn changed, from the files kept before and after it. */
  readTurnDiff: query<{ taskId: string; runId: string }, { diff?: string }, RemoteRunInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** The commands and skills a message can start with. */
  listChatCommands: query<ChatRequest, ChatCommand[], RemoteChatInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** Files a message can point at. */
  searchChatFiles: query<{ taskId: string; query: string }, string[], RemoteFileSearchInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /** A new task from one answer: its agent's memory until there, and the files as that turn left them. */
  branchChat: command<{ taskId: string; runId: string }, { taskId: string }>({ parse: object('the request') }),
  /** Every chat of this host with its state, archived ones too; with a query, those whose name, words, branch or repository hold it. */
  listChats: query<{ query?: string }, ChatListEntry[]>({ parse: object('the request'), fromStores: true }),
  /** The person's own order at the top of the list. */
  arrangeChats: command<ArrangeChatsRequest, void>({ parse: object('the request') }),
  /** Starts a chat without a task: about a repository, or without a project. */
  startTalk: command<StartTalkRequest, { taskId: string }>({ parse: object('the request') }),
  /** Gives a chat without a task its own branch and files. */
  makeTalkTask: command<{ taskId: string }, void>({ parse: object('the request') }),
  renameTask: command<{ taskId: string; title: string }, void>({ parse: object('the request') }),
  /**
   * The agent's process up and its session loaded ahead of the next message, as the open chat asks.
   * It answers at once, and the host does it only where nothing holds the task and a process slot is free.
   */
  warmTask: query<{ taskId: string }, void, TaskInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  })
} as const;
