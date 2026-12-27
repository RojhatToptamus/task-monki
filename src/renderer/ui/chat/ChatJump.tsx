import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ChatListEntry } from '../../../shared/chat';
import type { Repository } from '../../../shared/contracts';
import type { DesignListItem } from '../../../shared/design';
import type { HostClient } from '../../api/hostClient';
import { formatDesignUpdatedAt } from '../../model/designs';
import { ChoiceList, type Choice, type ChoiceListHandle } from '../../parts/choiceList';
import { DialogFrame } from '../../parts/Dialog';
import { useFound } from './useChatList';

const SHOWN = 30;

export type FoundKind = 'CHAT' | 'DESIGN';

/** Finds a chat, a task or a Design by its name, by words in it, by its branch or its repository, archived ones too. */
export function ChatJump({ client, designs: offersDesigns, repositories, designsFirst = false, onChoose, onClose }: {
  client: HostClient;
  /** This computer makes Designs. */
  designs: boolean;
  repositories: readonly Repository[];
  /** Asked for on the page of the Designs. */
  designsFirst?: boolean;
  onChoose(id: string, kind: FoundKind): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const nameOf = (id: string | undefined) => repositories.find((candidate) => candidate.id === id)?.name;
  /** Where it is and when something last happened in it, so two of one name are told apart. */
  const facts = (archived: boolean, repositoryId: string | undefined, at: string) => [archived ? 'Archived' : nameOf(repositoryId), formatDesignUpdatedAt(at)].filter(Boolean).join(', ');
  const chat = (entry: ChatListEntry): Choice => {
    const note = facts(Boolean(entry.archived), entry.repositoryId, entry.at);
    // The repository stands in the row anyway.
    const place = entry.match && entry.match.in !== 'REPOSITORY' ? entry.match.text : undefined;
    return { value: `CHAT:${entry.taskId}`, label: entry.title, note, ...(place ? { detail: place } : {}) };
  };
  const design = (entry: DesignListItem): Choice => {
    return { value: `DESIGN:${entry.id}`, label: entry.title, note: facts(entry.status === 'ARCHIVED', entry.repositoryId, entry.updatedAt) };
  };
  const found = useFound(query, async (words) => {
    const asked = words.trim() ? { query: words } : {};
    const [chats, designs] = await Promise.all([client.ops.listChats(asked), offersDesigns ? client.ops.listDesigns(asked) : []]);
    // Without words these are the last ones; what was put away has to be looked for.
    const shown = <T,>(list: readonly T[], archived: (entry: T) => boolean, choice: (entry: T) => Choice) =>
      (words.trim() ? list : list.filter((entry) => !archived(entry))).slice(0, SHOWN).map(choice);
    const groups = [
      { key: 'chats', label: 'Chats', choices: shown(chats, (entry) => Boolean(entry.archived), chat) },
      { key: 'designs', label: 'Designs', choices: shown(designs, (entry) => entry.status === 'ARCHIVED', design) }
    ].filter((group) => group.choices.length);
    return designsFirst ? groups.reverse() : groups;
  });
  const groups = found?.found ?? [];
  const current = found?.query === query;
  /** Enter came before the chats for these words: the first of them opens. */
  const [wanted, setWanted] = useState(false);
  const list = useRef<ChoiceListHandle>(null);
  const choose = (value: string | undefined) => {
    if (!value) return;
    const at = value.indexOf(':');
    onClose();
    onChoose(value.slice(at + 1), value.slice(0, at) as FoundKind);
  };
  const openFirst = useEffectEvent(() => { setWanted(false); choose(groups[0]?.choices[0]?.value); });
  useEffect(() => { if (wanted && current) openFirst(); }, [wanted, current]);
  return (
    <DialogFrame title="Find" width="find" top onClose={onClose} onKeyDownCapture={(event) => {
      if (event.key !== 'Enter' || current || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setWanted(true);
    }}>
      <ChoiceList ref={list} label={offersDesigns ? 'Chats and Designs' : 'Chats'} search={{ placeholder: offersDesigns ? 'Find a chat, a task or a Design' : 'Find a chat or a task', query, onQuery: (words) => { setQuery(words); setWanted(false); } }} busy={!found} empty={query && current ? 'Nothing found' : ''}
        onChoose={choose} groups={groups} />
    </DialogFrame>
  );
}
