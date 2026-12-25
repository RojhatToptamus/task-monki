import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { HostClient } from '../../api/hostClient';
import { needsWords } from '../../model/chat/chatList';
import { ChoiceList, type ChoiceListHandle } from '../ChoiceList';
import { useDialogFocusBoundary } from '../dialogFocus';
import { usePresenceProps } from '../presence';
import { useFoundChats } from './useChatList';

const SHOWN = 30;

/** Finds a chat or task by its name or by words in it. */
export function ChatJump({ client, onChoose, onClose }: { client: HostClient; onChoose(taskId: string): void; onClose(): void }) {
  const [query, setQuery] = useState('');
  const found = useFoundChats(client, query);
  const entries = (found?.entries ?? []).slice(0, SHOWN);
  const current = found?.query === query;
  /** Enter came before the chats for these words: the first of them opens. */
  const [wanted, setWanted] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const list = useRef<ChoiceListHandle>(null);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef: dialog, trapFocus: true, busy: false, onClose, active: true });
  useEffect(() => { list.current?.focus(); }, []);
  const choose = (taskId: string | undefined) => {
    if (!taskId) return;
    onClose();
    onChoose(taskId);
  };
  const openFirst = useEffectEvent(() => { setWanted(false); choose(entries[0]?.taskId); });
  useEffect(() => { if (wanted && current) openFirst(); }, [wanted, current]);
  return (
    <div className="tm-chat-jump" {...presence} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} className="tm-menu" role="dialog" aria-modal="true" aria-label="Find a chat" onKeyDownCapture={(event) => {
        if (event.key !== 'Enter' || current || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        setWanted(true);
      }}>
        <ChoiceList ref={list} label="Chats" search={{ placeholder: 'Find a chat or a task', query, onQuery: (words) => { setQuery(words); setWanted(false); } }} empty={query && current ? 'Nothing found' : ''}
          onChoose={choose} groups={[{ key: 'found', choices: entries.map((chat) => {
            const needs = needsWords(chat);
            const note = chat.match || needs || (chat.state === 'WORKING' ? 'Working' : '');
            return { value: chat.taskId, label: chat.title, ...(note ? { note } : {}), ...(needs && !chat.match ? { noteTone: 'waiting' as const } : {}) };
          }) }]} />
      </div>
    </div>
  );
}
