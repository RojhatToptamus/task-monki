import type { AgentInteractionDecision, AgentModel, AgentRuntimeState, InteractionRequestRecord } from '../../../shared/contracts';
import type { AttachmentContent } from '../../../shared/attachments';
import type { ConnectionCatalog } from '../../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../../shared/connections';
import type { ChatCommand, ChatMessage, ChatRequest, ChatWaitCause, EditChatMessageRequest, GoingBackPreview, SendChatMessageRequest, UpdateChatRequest } from '../../../shared/chat';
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
  /** Lets in a message that another chat's agent wrote. */
  allow(id: string): Promise<void>;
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
export type GoingBack = GoingBackPreview;

export interface ChatVersions {
  preview(messageId: string): Promise<GoingBack>;
  /** Sends the changed words from that place on; what stood after goes to an older version. */
  goBack(input: { messageId: string; id: string; text: string; restoreFiles: boolean }): Promise<void>;
  returnTo(version: string): Promise<void>;
  /** A new task from the files and the words of a turn; absent where a task of its own cannot be made here. */
  branch?(runId: string): Promise<void>;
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
  /** They have not answered yet: their controls wait at their place, and the words can go. */
  agentsReading?: boolean;
  /** Its operator chooses the access, and the model that answers side chats: the field offers neither. */
  operated?: true;
  writing?: ChatWriting;
  /** The main chat is another person's: this one reads it, and writes in side chats alone. */
  mainIsRead?: boolean;
  /** Why nothing can be sent now, as when a runner is away: the words wait in the field. */
  away?: string;
  /** The hub keeps the driver's messages while the runner is away, and says so with these words. */
  keeps?: string;
  /** Messages it keeps now, and those that never arrived, with why. */
  kept?: ReadonlyArray<{ id: string; text: string; error?: string }>;
  onDismissKept?(id: string): void;
  /** Whether this person may change or take back a waiting message; absent, every one of the page's. */
  mayChange?(message: ChatMessage): boolean;
  /** Whom a request waits for, where the reader may not answer: "Waiting for Dana Kim". */
  answersWith?: string;
  /** The unsent words of a chat as the person left them, and keeping them. `side`: the kind of one that they can begin. */
  draft(chatId: string, side?: 'SIDE' | 'PREVIEW'): { text: string; error?: string };
  onDraft(chatId: string, text: string, side?: 'SIDE' | 'PREVIEW'): void;
  /** Shows another chat of this host, by its task. */
  openChat?(taskId: string): void;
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

export interface ChatSuggestions {
  commands(chatId: string): Promise<ChatCommand[]>;
  files(query: string): Promise<string[]>;
  chats(query: string): Promise<Array<{ chatId: string; title: string }>>;
}
