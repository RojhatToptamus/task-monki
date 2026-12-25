import type { ChatListEntry } from '../../../shared/chat';

export interface ChatListGroups {
  /** Chats that wait for the person, the last one first. */
  needs: ChatListEntry[];
  recent: ChatListEntry[];
}

export function chatListGroups(entries: readonly ChatListEntry[]): ChatListGroups {
  return { needs: entries.filter((entry) => entry.state === 'NEEDS_PERSON'), recent: entries.filter((entry) => entry.state !== 'NEEDS_PERSON') };
}

/** What a chat waits for, under its name. */
export function needsWords(entry: Pick<ChatListEntry, 'needs'>): string | undefined {
  switch (entry.needs) {
    case 'QUESTION': return 'Asks a question';
    case 'PERMISSION': return 'Asks for permission';
    case 'FAILED': return 'Did not finish';
    case 'WAITING': return 'A message waits';
    case 'YES': return 'Another agent wrote here';
    default: return undefined;
  }
}

export interface ChatNotice {
  taskId: string;
  title: string;
  body: string;
}

/** What is worth a word outside the app since the list was last read: a chat that now needs the person, or whose turn ended unseen. */
export function chatNotices(before: readonly ChatListEntry[], after: readonly ChatListEntry[], seen: (taskId: string) => boolean): ChatNotice[] {
  const known = new Map(before.map((entry) => [entry.taskId, entry]));
  return after.flatMap((entry) => {
    const earlier = known.get(entry.taskId);
    if (!earlier || seen(entry.taskId)) return [];
    const needs = entry.state === 'NEEDS_PERSON' && (earlier.state !== 'NEEDS_PERSON' || earlier.needs !== entry.needs) ? needsWords(entry) : undefined;
    const ended = earlier.state === 'WORKING' && entry.state === 'QUIET' && entry.unread ? 'Finished' : undefined;
    const body = needs ?? ended;
    return body ? [{ taskId: entry.taskId, title: entry.title, body }] : [];
  });
}
