import { useEffect, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import { hostReading } from '../hostReading';

const READ_DELAY_MS = 250;
const CHANGES = new Set(['chat.updated', 'run.state.updated', 'task.updated', 'task.deleted', 'interaction.updated']);

/** The chats of This computer as the host lists them, archived ones too. */
export const useChatList = hostReading<ChatListEntry[]>({
  read: (client) => client.ops.listChats({}),
  after: (event) => (CHANGES.has(event.type) ? READ_DELAY_MS : undefined),
  failed: 'The chats could not be read.'
});

/** What a search finds, with the words it was found for: it can be older than what the person typed since. */
export function useFound<T>(query: string, find: (query: string) => Promise<readonly T[]>): { query: string; found: readonly T[] } | undefined {
  const [found, setFound] = useState<{ query: string; found: readonly T[] }>();
  const latest = useRef(find);
  latest.current = find;
  useEffect(() => {
    let current = true;
    latest.current(query).then((next) => { if (current) setFound({ query, found: next }); }, () => undefined);
    return () => { current = false; };
  }, [query]);
  return found;
}
