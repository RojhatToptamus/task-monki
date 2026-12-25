import { useEffect, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';
import { useKept } from '../kept';

const READ_DELAY_MS = 250;
const CHANGES = new Set(['chat.updated', 'run.state.updated', 'task.updated', 'task.deleted', 'interaction.updated', 'host.reconnected']);

const NO_HOST = {};

/**
 * The chats of This computer as the host lists them, read again a moment after something about one
 * changed. The whole list stands as last read, also while the first answer to a query is on its way.
 */
export function useChatList(client: HostClient | undefined, query = ''): ChatListEntry[] | undefined {
  const words = query.trim();
  const [all, keepAll] = useKept<ChatListEntry[]>(client ?? NO_HOST, 'chats');
  const [found, setFound] = useState<ChatListEntry[]>();
  const reads = useRef(0);
  useEffect(() => {
    if (!client) return undefined;
    let timer: number | undefined;
    const read = () => {
      const mine = ++reads.current;
      client.ops.listChats({ ...(words ? { query: words } : {}) }).then((next) => { if (mine === reads.current) (words ? setFound : keepAll)(next); }, () => undefined);
    };
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, READ_DELAY_MS);
    };
    read();
    const stop = client.onEvent((event) => { if (CHANGES.has(event.type)) soon(); });
    return () => {
      reads.current += 1;
      window.clearTimeout(timer);
      stop();
    };
  }, [client, words, keepAll]);
  return words ? found ?? all : all;
}
