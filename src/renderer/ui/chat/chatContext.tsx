import { createContext, useContext, type ReactNode } from 'react';
import type { ChatGoingOn, ChatMessage } from '../../../shared/chat';
import type { TaskAttachmentRecord } from '../../../shared/contracts';
import type { ChatHost } from './chatHost';

/** What every part of a thread reads of its chat. */
export interface ChatViewContext {
  host: ChatHost;
  chatId: string;
  /** It stands beside a main chat. */
  side: boolean;
  agentName(runtimeId: string): string;
  attachments: readonly TaskAttachmentRecord[];
  time(at: string): string;
  /** Keeps what was pressed where it is while something opens or closes beside it. */
  hold(element: HTMLElement): () => void;
  onEditFrom?(message: ChatMessage): void;
  /** Opens a message that no agent has in the field, to change it. */
  onEdit?(message: ChatMessage): void;
  /** Puts the words of a message that was read into the field. */
  onWriteAgain?(message: ChatMessage): void;
  /** A new task that goes on from a turn's answer. */
  onBranch?(runId: string): Promise<void>;
  /** Takes words of an answer into the message, as a quote to write under. */
  onReply?(text: string): void;
  onContinue?(): void;
  /** Lets the chat go on by itself when the limit ends, or takes that back. */
  onGoOnLater?(goesOn: boolean): void;
  /** It goes on by itself then. */
  plan?: ChatGoingOn;
  /** Messages wait for a limit to end: the line above them says when, and has the steps. */
  heldAtLimit?: boolean;
  onChooseAgent?(): void;
  /** What a side chat offers on its answers. */
  answerStep?(answer: string): ReactNode;
  /** What a turn came to, where it is more than its answer and its files. */
  turnMark?(runId: string): { row: ReactNode; detail?: string } | undefined;
}

export const ChatContext = createContext<ChatViewContext | undefined>(undefined);

export function useChatContext(): ChatViewContext {
  const context = useContext(ChatContext);
  if (!context) throw new Error('A part of a chat needs its chat.');
  return context;
}

/** Opens or closes something under a press that keeps its place meanwhile. */
export function useHeld(): (press: HTMLElement, change: () => void) => void {
  const { hold } = useChatContext();
  return (press, change) => {
    const keep = hold(press);
    change();
    requestAnimationFrame(keep);
  };
}
