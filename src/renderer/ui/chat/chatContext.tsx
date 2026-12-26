import { createContext, useContext, useRef, type ReactNode } from 'react';
import { DisclosureChevron } from '../../parts/Disclosure';
import type { ChatMessage } from '../../../shared/chat';
import type { TaskAttachmentRecord } from '../../../shared/contracts';
import type { ChatHost } from './chatHost';
import { piece } from '../../parts/piece';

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
  /** A new task that goes on from a turn's answer. */
  onBranch?(runId: string): Promise<void>;
  onContinue?(): void;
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

/** A line that opens what stands under it, keeping itself where it is. */
export function OpenLine({ className = '', open, onToggle, controls, children, label }: {
  className?: string; open: boolean; onToggle(): void; controls: string; children: ReactNode; label?: string;
}) {
  const { hold } = useChatContext();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <button ref={button} type="button" {...piece('text-line')} className={`tm-chat-line ${className}`.trim()} aria-expanded={open} aria-controls={controls} aria-label={label}
      onClick={() => {
        const keep = button.current ? hold(button.current) : undefined;
        onToggle();
        if (keep) requestAnimationFrame(keep);
      }}>
      {children}
      <DisclosureChevron />
    </button>
  );
}
