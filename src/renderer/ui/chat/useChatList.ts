import { useEffect, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';

const READ_DELAY_MS = 250;
const CHANGES = new Set(['chat.updated', 'run.state.updated', 'task.updated', 'task.deleted', 'interaction.updated', 'host.reconnected']);

/** The chats of This computer as the host lists them, read again a moment after something about one changed. */
export function useChatList(client: HostClient | undefined): ChatListEntry[] | undefined {
  return useFoundChats(client, '')?.entries;
}

/** Those that a search finds, with the words they were found for: a list can be older than what the person typed since. */
export function useFoundChats(client: HostClient | undefined, query: string): { query: string; entries: ChatListEntry[] } | undefined {
  const [found, setFound] = useState<{ query: string; entries: ChatListEntry[] }>();
  const reads = useRef(0);
  useEffect(() => {
    if (!client) return undefined;
    let timer: number | undefined;
    const read = () => {
      const mine = ++reads.current;
      client.ops.listChats({ ...(query.trim() ? { query } : {}) }).then((next) => { if (mine === reads.current) setFound({ query, entries: next }); }, () => undefined);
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
  }, [client, query]);
  return found;
}
