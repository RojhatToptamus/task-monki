import type { AgentInteractionDecision, AgentModel, AgentRuntimeState, InteractionRequestRecord } from '../../../shared/contracts';
import type { AttachmentContent } from '../../../shared/attachments';
import type { ConnectionCatalog } from '../../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../../shared/connections';
import type { ChatRequest, ChatWaitCause, EditChatMessageRequest, SendChatMessageRequest, UpdateChatRequest } from '../../../shared/chat';
import type { ActiveConnections } from '../../model/connections';
import type { FileReference } from '../../model/chat/markdownLinks';
import type { AttachmentStaging } from '../useTaskAttachments';

type Of<T> = Omit<T, 'taskId'>;

/** What a person who may write in the chats of a task does there, on whichever host the task lives. */
export interface ChatWriting {
  /** Resolves once the host stored the message. */
  send(input: Of<SendChatMessageRequest>): Promise<void>;
  /** Without words, takes the message back. */
  edit(input: Of<EditChatMessageRequest>): Promise<void>;
  hold(input: { id: string; editing: boolean }): Promise<void>;
  resend(id: string): Promise<void>;
  resume(chatId: string): Promise<void>;
  stop(chatId: string, options?: { force?: boolean }): Promise<void>;
  startNow(chatId: string): Promise<void>;
  answer(request: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  /** Going back, branching and versions; absent where the host does not offer them. */
  versions?: ChatVersions;
  /** The agent's process up ahead of the next message. */
  warm?(): void;
  /** Files for the next message; absent where none can be given. */
  files?: AttachmentStaging & {
    readClipboardImage?(): Promise<import('../../../shared/attachments').ClipboardAttachmentImage | undefined>;
    readDraft(attachmentId: string, draftId: string | undefined): Promise<AttachmentContent>;
  };
}

/** What going back from a message would change. */
export interface GoingBack {
  /** Messages from that one on. */
  messages: number;
  /** Files that differ from what they were before that message, and those of them the person changed by hand since. */
  files: ReadonlyArray<{ path: string; own: boolean }>;
}

export interface ChatVersions {
  preview(messageId: string): Promise<GoingBack>;
  /** Sends the changed words from that place on; what stood after goes to an older version. */
  goBack(input: { messageId: string; id: string; text: string; restoreFiles: boolean }): Promise<void>;
  returnTo(version: string): Promise<void>;
  /** A new task from the files and the words of a turn. */
  branch(runId: string): Promise<void>;
}

/** The agents and models a message can go to. */
export interface ChatAgents {
  models: AgentModel[];
  runtimes: AgentRuntimeState[];
  connections?: readonly ConnectionSummary[];
  connectionCatalogs?: readonly ConnectionCatalog[];
  activeConnections?: ActiveConnections;
  discover?(runtimeId: string): Promise<void>;
}

/** The chats of one task as a page shows them: what the person can do, and what the page reads beside the task's records. */
export interface ChatHost {
  taskId: string;
  /** The agents' names and models; absent where the host chooses. */
  agents?: ChatAgents;
  writing?: ChatWriting;
  /** Why nothing can be sent now, as when a runner is away: the words wait in the field. */
  away?: string;
  /** Whom a request waits for, where the reader may not answer: "Waiting for Dana Kim". */
  answersWith?: string;
  /** The unsent words of a chat as the person left them, and keeping them. */
  draft(chatId: string): { text: string; error?: string };
  onDraft(chatId: string, text: string): void;
  update(change: Of<UpdateChatRequest>): Promise<void>;
  removeChat(chatId: string): Promise<void>;
  /** Why messages wait for something this page cannot see, such as the agents of other tasks. */
  waits?(input: Of<ChatRequest>): Promise<Record<string, ChatWaitCause>>;
  readAttachment?(attachmentId: string): Promise<AttachmentContent>;
  readArtifact?(artifactId: string): Promise<string>;
  /** One turn's diff by its trees. */
  readTurnDiff?(runId: string): Promise<string | undefined>;
  openFile?(file: FileReference): void;
  signIn?(): void;
  /** What `/` and `@` offer in this chat. */
  suggest?: ChatSuggestions;
}

export interface ChatCommand {
  name: string;
  description?: string;
  /** Where it comes from, when that is not the agent. */
  own?: boolean;
}

export interface ChatSuggestions {
  commands(chatId: string): Promise<ChatCommand[]>;
  files(query: string): Promise<string[]>;
  chats(query: string): Promise<Array<{ chatId: string; title: string }>>;
}
