import type { AgentInteractionDecision, InteractionRequestRecord } from '../../../shared/contracts';
import type { AttachmentContent } from '../../../shared/attachments';
import type { ChatCommand, ChatMessage, ChatRequest, ChatWaitCause, EditChatMessageRequest, GoingBackPreview, SendChatMessageRequest, UpdateChatRequest } from '../../../shared/chat';
import type { FileReference } from '../../model/chat/markdownLinks';
import type { ModelAgents } from '../ModelMenu';
import type { AttachmentStaging } from '../useTaskAttachments';
import type { WritingPlace } from './writing';

type Of<T> = Omit<T, 'taskId'>;

/** What a person who may write in the chats of a task does there, on whichever host the task lives. */
export interface ChatWriting {
  /** Resolves once the host stored the message. `designReferenceIds`: the pictures of a Design that go with it. */
  send(input: Of<SendChatMessageRequest> & { designReferenceIds?: string[] }): Promise<void>;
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
    readDraft(attachmentId: string, draftId: string): Promise<AttachmentContent>;
    /** Side chats take files too. */
    inSideChats?: true;
  };
}

/** What going back from a message would change. */
export type GoingBack = GoingBackPreview;

export interface ChatVersions {
  preview(messageId: string): Promise<GoingBack>;
  /** Sends the changed words from that place on; what stood after goes to an older version. */
  goBack(input: { messageId: string; id: string; text: string; restoreFiles: boolean; attachmentDraftId?: string }): Promise<void>;
  /** New files can go with the changed words. */
  takesFiles?: true;
  returnTo(version: string): Promise<void>;
  /** A new task from the files and the words of a turn; absent where a task of its own cannot be made here. */
  branch?(runId: string): Promise<void>;
}

/** The agents and models a message can go to. */
export type ChatAgents = ModelAgents;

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
  /** Where the person writes in a chat, with what is not sent yet. `side`: the kind of one that they can begin. */
  place(chatId: string, side?: 'SIDE' | 'PREVIEW'): WritingPlace;
  /** The names of other chats, for the steps that are about one; absent where the page may not see them. */
  chatNames?(chatIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Shows another chat of this host, by its task. */
  openChat?(taskId: string): void;
  update(change: Of<UpdateChatRequest>): Promise<void>;
  /** The host can let a chat go on by itself when a limit ends (`goesOn`). */
  goesOnByItself?: true;
  removeChat(chatId: string): Promise<void>;
  /** The person's word on a worktree's setup that waits for it. */
  runSetup?(intent: 'RUN' | 'SKIP'): Promise<void>;
  /** How many other chats end with the agent of this one. */
  endsWith?(chat: Of<ChatRequest>): Promise<number>;
  /** Why messages wait for something this page cannot see, such as the agents of other tasks. */
  waits?(input: Of<ChatRequest>): Promise<Record<string, ChatWaitCause>>;
  readAttachment?(attachmentId: string): Promise<AttachmentContent>;
  /** A file covers the page while it is looked at. */
  onFileShown?(open: boolean): void;
  /** Its host keeps every message as it was written: one that waits can only be taken back. */
  fixedWords?: true;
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
