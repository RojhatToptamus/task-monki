import { useEffect, useRef } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';
import { chatNotices } from '../../model/chat/chatList';
import { useChatList } from './useChatList';

/**
 * A word of the system when a chat needs the person or finished while they looked elsewhere: at
 * another chat, or away from the app. Never for the chat on the screen.
 */
export function useChatNotices({ client, enabled, watching, onOpen }: {
  client: HostClient;
  enabled: boolean;
  /** The chat on the screen. */
  watching(): string | undefined;
  onOpen(taskId: string): void;
}): void {
  const { entries } = useChatList(enabled ? client : undefined);
  const before = useRef<readonly ChatListEntry[] | undefined>(undefined);
  const latest = useRef({ watching, onOpen });
  latest.current = { watching, onOpen };
  useEffect(() => {
    const known = before.current;
    before.current = entries;
    if (!known || !entries || typeof Notification === 'undefined' || Notification.permission === 'denied') return;
    const seen = (taskId: string) => document.hasFocus() && latest.current.watching() === taskId;
    for (const notice of chatNotices(known, entries, seen)) {
      // One for each chat at a time: a newer word takes the older one's place.
      const shown = new Notification(notice.title, { body: notice.body, tag: notice.taskId });
      shown.onclick = () => {
        window.focus();
        latest.current.onOpen(notice.taskId);
      };
    }
  }, [entries]);
}
