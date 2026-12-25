import { useEffect, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { HostClient } from '../../api/hostClient';
import { useKept } from '../kept';

const READ_DELAY_MS = 250;
const CHANGES = new Set(['chat.updated', 'run.state.updated', 'task.updated', 'task.deleted', 'interaction.updated', 'host.reconnected']);

const NO_HOST = {};

/** The chats of This computer as the host lists them, read again a moment after something about one changed. */
export function useChatList(client: HostClient | undefined): ChatListEntry[] | undefined {
  return useFoundChats(client, '')?.entries;
}

/**
 * Those that a search finds, with the words they were found for: a list can be older than what the person typed since.
 * The whole list stands as last read, also until the first search answers.
 */
export function useFoundChats(client: HostClient | undefined, query: string): { query: string; entries: ChatListEntry[] } | undefined {
  const [all, keepAll] = useKept<ChatListEntry[]>(client ?? NO_HOST, 'chats');
  const [found, setFound] = useState<{ query: string; entries: ChatListEntry[] }>();
  const whole = !query.trim();
  const reads = useRef(0);
  useEffect(() => {
    if (!client) return undefined;
    let timer: number | undefined;
    const read = () => {
      const mine = ++reads.current;
      client.ops.listChats({ ...(whole ? {} : { query }) }).then((next) => {
        if (mine !== reads.current) return;
        if (whole) keepAll(next);
        else setFound({ query, entries: next });
      }, () => undefined);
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
  }, [client, query, whole, keepAll]);
  const standing = all && { query: whole ? query : '', entries: all };
  return whole ? standing : found ?? standing;
}
