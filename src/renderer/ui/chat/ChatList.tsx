import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { MessageCirclePlus, Search } from 'lucide-react';
import type { ChatListEntry } from '../../../shared/chat';
import { chatListGroups, needsWords } from '../../model/chat/chatList';
import { RowsSkeleton, Skeleton } from '../Skeleton';
import { Tooltip } from '../Tooltip';
import { useClock } from './useClock';

/** Every chat by what it needs: those that wait for the person first, then the others by their last change. */
export function ChatList({ entries, chosen, repositoryOf, onChoose, onNew, onFind }: {
  entries: readonly ChatListEntry[] | undefined;
  chosen?: string;
  /** Named where the chats are of several repositories. */
  repositoryOf?(repositoryId: string): string | undefined;
  onChoose(taskId: string, sideChatId?: string): void;
  onNew(): void;
  onFind(): void;
}) {
  const root = useRef<HTMLElement>(null);
  const { needs, recent } = chatListGroups(entries ?? []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...root.current!.querySelectorAll<HTMLButtonElement>('.tm-chats__row')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
  };
  const rows = (list: readonly ChatListEntry[]) => (
    <ul>{list.map((entry) => (
      <li key={entry.taskId}>
        <Row entry={entry} chosen={entry.taskId === chosen} repository={repositoryOf?.(entry.repositoryId)} onChoose={() => onChoose(entry.taskId)} />
        {entry.sides.filter((side) => side.state !== 'QUIET' || side.unread).map((side) => (
          <button key={side.chatId} type="button" className="tm-chats__row tm-chats__row--side" onClick={() => onChoose(entry.taskId, side.chatId)}>
            <Title unread={side.unread}>{side.title}</Title>
            {side.state === 'NEEDS_PERSON' ? <span className="tm-chat-needs">Asks</span> : null}
          </button>
        ))}
      </li>
    ))}</ul>
  );
  return (
    <nav ref={root} className="tm-chats__list" aria-label="Chats" onKeyDown={onKeyDown}>
      <div className="tm-chats__head">
        <h2>Chats</h2>
        <Tooltip label="Find a chat" shortcut="⌘K"><button type="button" className="tm-iconbtn" aria-label="Find a chat" onClick={onFind}><Search size={16} aria-hidden="true" /></button></Tooltip>
        <Tooltip label="New chat" shortcut="⌘N"><button type="button" className="tm-iconbtn" aria-label="New chat" onClick={onNew}><MessageCirclePlus size={16} aria-hidden="true" /></button></Tooltip>
      </div>
      <div className="tm-chats__rows" aria-busy={entries ? undefined : true}>
        {needs.length ? <><h3>Needs you</h3>{rows(needs)}</> : null}
        {recent.length ? <>{needs.length ? <h3>Recent</h3> : null}{rows(recent)}</> : null}
        {entries ? null : <Skeleton><RowsSkeleton row="tm-chats__row" rows={6} /></Skeleton>}
        {entries && !entries.length ? <p>No chats yet</p> : null}
      </div>
    </nav>
  );
}

function Row({ entry, chosen, repository, onChoose }: { entry: ChatListEntry; chosen: boolean; repository?: string; onChoose(): void }): ReactNode {
  const needs = needsWords(entry);
  return (
    <button type="button" className="tm-chats__row" aria-current={chosen ? 'page' : undefined} onClick={onChoose}>
      <Title unread={entry.unread && !chosen}>{entry.title}</Title>
      {entry.state === 'WORKING' && entry.since ? <Working since={entry.since} /> : repository ? <span className="tm-chats__repo">{repository}</span> : null}
      {needs ? <span className="tm-chats__needs tm-chat-needs">{needs}</span> : null}
    </button>
  );
}

/** A chat's name; one with news is heavier, and says so where that is not seen. */
function Title({ unread, children }: { unread: boolean; children: string }) {
  return <span className="tm-chats__title" data-unread={unread || undefined}>{children}{unread ? <span className="tm-visually-hidden">, unread</span> : null}</span>;
}

function Working({ since }: { since: string }) {
  return <time className="tm-chats__repo" aria-label="Works">{useClock(since)}</time>;
}
