import { useId, useRef, useState } from 'react';
import type { HostClient } from '../../api/hostClient';
import { needsWords } from '../../model/chat/chatList';
import { useDialogFocusBoundary } from '../dialogFocus';
import { usePresenceProps } from '../presence';
import { RowsSkeleton, Skeleton } from '../Skeleton';
import { useChatList } from './useChatList';

const SHOWN = 30;

/** Finds a chat or task by its name or by words in it. */
export function ChatJump({ client, onChoose, onClose }: { client: HostClient; onChoose(taskId: string): void; onClose(): void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const chats = useChatList(client, query);
  const found = (chats ?? []).slice(0, SHOWN);
  const dialog = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const listId = useId();
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef: dialog, initialFocusRef: field, trapFocus: true, busy: false, onClose, active: true });
  const at = Math.min(active, Math.max(0, found.length - 1));
  const choose = (index: number) => {
    const chat = found[index];
    if (!chat) return;
    onClose();
    onChoose(chat.taskId);
  };
  return (
    <div className="tm-chat-jump" {...presence} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} className="tm-chat-menu" role="dialog" aria-modal="true" aria-label="Find a chat">
        <input ref={field} className="tm-chat-menu__find" placeholder="Find a chat or a task" aria-label="Find a chat or a task" role="combobox" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={found.length ? `${listId}-${at}` : undefined} autoComplete="off" spellCheck={false} value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (found.length) setActive((at + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
            } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              choose(at);
            }
          }} />
        <div id={listId} className="tm-chat-menu__list" role="listbox" aria-label="Chats">
          {found.map((chat, index) => (
            <button key={chat.taskId} id={`${listId}-${index}`} type="button" role="option" tabIndex={-1} className="tm-chat-option" aria-selected={index === at} data-active={index === at}
              onPointerMove={() => setActive(index)} onClick={() => choose(index)}>
              <span className="tm-chat-option__words">{chat.title}</span>
              <span className={`tm-chat-option__note${chat.needs ? ' tm-chat-needs' : ''}`}>{chat.match || needsWords(chat) || (chat.state === 'WORKING' ? 'Works' : '')}</span>
            </button>
          ))}
          {chats ? null : <Skeleton><RowsSkeleton row="tm-chat-option" rows={6} /></Skeleton>}
          {query && chats && !found.length ? <p className="tm-chat-menu__none">Nothing found</p> : null}
        </div>
      </div>
    </div>
  );
}
