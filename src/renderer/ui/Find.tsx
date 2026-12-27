import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ChatListEntry } from '../../shared/chat';
import type { Repository } from '../../shared/contracts';
import type { DesignListItem } from '../../shared/design';
import type { HostClient } from '../api/hostClient';
import { formatDesignUpdatedAt } from '../model/designs';
import { foundGroup, STEP_VALUE, stepChoices, type FindStepGroup } from './findSteps';
import { ChoiceList, type Choice, type ChoiceListHandle } from '../parts/choiceList';
import { DialogFrame } from '../parts/Dialog';
import { useFound } from './chat/useChatList';

/** How many of one kind it reads out of all that fit. */
const SHOWN = 30;

/** Something that was found: a task or a chat without one, by its chat, or a Design. `words`: the typed words stand in what was said there. */
export interface FoundThing {
  kind: 'TASK' | 'CHAT' | 'DESIGN';
  id: string;
  words?: true;
}

/**
 * One field over the page that finds a task, a chat or a Design by its name, by words in it, by its branch or its
 * repository, archived ones too, and does the app's own steps. What was found stands first. Without words that is what
 * changed last.
 */
export function Find({ client, designs: offersDesigns, repositories, designsFirst = false, steps, onChoose, onClose }: {
  client: HostClient;
  /** This computer makes Designs. */
  designs: boolean;
  repositories: readonly Repository[];
  /** Asked for on the page of the Designs. */
  designsFirst?: boolean;
  steps: readonly FindStepGroup[];
  onChoose(found: FoundThing): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const nameOf = (id: string | undefined) => repositories.find((candidate) => candidate.id === id)?.name;
  /** Where it is and when something last happened in it, so two of one name are told apart. */
  const facts = (archived: boolean, repositoryId: string | undefined, at: string) => [archived ? 'Archived' : nameOf(repositoryId), formatDesignUpdatedAt(at)].filter(Boolean).join(', ');
  const things = useRef(new Map<string, FoundThing>());
  const choice = (thing: FoundThing, label: string, note: string, detail?: string): Choice => {
    const value = `${thing.kind}:${thing.id}`;
    things.current.set(value, thing);
    return { value, label, note, ...(detail ? { detail } : {}) };
  };
  const chat = (kind: 'TASK' | 'CHAT') => (entry: ChatListEntry): Choice => choice(
    { kind, id: entry.taskId, ...(entry.match?.in === 'WORDS' ? { words: true } : {}) }, entry.title, facts(Boolean(entry.archived), entry.repositoryId, entry.at),
    // The repository stands in the row anyway.
    entry.match && entry.match.in !== 'REPOSITORY' ? entry.match.text : undefined
  );
  const design = (entry: DesignListItem): Choice => choice({ kind: 'DESIGN', id: entry.id }, entry.title, facts(entry.status === 'ARCHIVED', entry.repositoryId, entry.updatedAt));
  const found = useFound(query, async (words) => {
    const asked = words.trim() ? { query: words } : {};
    // What cannot be read now is not found, and the rest still is.
    const [chats, designs] = await Promise.all([client.ops.listChats(asked).catch(() => []), offersDesigns ? client.ops.listDesigns(asked).catch(() => []) : []]);
    // Without words these are the last ones; what was put away has to be looked for.
    const group = <T,>(key: string, label: string, list: readonly T[], archived: (entry: T) => boolean, at: (entry: T) => string, toChoice: (entry: T) => Choice) => {
      const shown = words.trim() ? list : list.filter((entry) => !archived(entry));
      const made = foundGroup(key, label, shown.slice(0, SHOWN).map(toChoice));
      return made ? [{ ...made, latest: at(shown[0]!) }] : [];
    };
    const ofKind = (kind: ChatListEntry['kind']) => chats.filter((entry) => entry.kind === kind);
    const groups = [
      ...group('tasks', 'Tasks', ofKind('TASK'), (entry) => Boolean(entry.archived), (entry) => entry.at, chat('TASK')),
      ...group('chats', 'Chats', ofKind('TALK'), (entry) => Boolean(entry.archived), (entry) => entry.at, chat('CHAT')),
      ...group('designs', 'Designs', designs, (entry) => entry.status === 'ARCHIVED', (entry) => entry.updatedAt, design)
    ];
    // The kind that changed last stands first, so the last thing is the first row.
    groups.sort((left, right) => right.latest.localeCompare(left.latest));
    return designsFirst ? [...groups.filter((made) => made.key === 'designs'), ...groups.filter((made) => made.key !== 'designs')] : groups;
  });
  // The steps change together with what was found over them, so nothing in the list moves twice.
  const groups = found ? [...found.found, ...stepChoices(steps, found.query)] : [];
  const current = found?.query === query;
  /** Enter came before the answer for these words: the first row of it is chosen. */
  const [wanted, setWanted] = useState(false);
  const list = useRef<ChoiceListHandle>(null);
  /** What was chosen takes the focus, so it does not go back. */
  const moved = useRef(false);
  const choose = (value: string | undefined) => {
    if (!value) return;
    const step = value.startsWith(STEP_VALUE) ? steps.flatMap((group) => group.steps).find(({ id }) => id === value.slice(STEP_VALUE.length)) : undefined;
    const thing = things.current.get(value);
    moved.current = !step?.stays;
    onClose();
    if (step) step.run();
    else if (thing) onChoose(thing);
  };
  const openFirst = useEffectEvent(() => { setWanted(false); choose(groups.flatMap((group) => group.choices).find((first) => !first.blocked)?.value); });
  useEffect(() => { if (wanted && current) openFirst(); }, [wanted, current]);
  return (
    <DialogFrame title="Find" width="find" top onClose={onClose} onEscape={() => { if (!list.current?.clear()) onClose(); }} shouldReturnFocus={() => !moved.current} onKeyDownCapture={(event) => {
      if (event.key !== 'Enter' || current || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setWanted(true);
    }}>
      <ChoiceList ref={list} label="Results" search={{ placeholder: offersDesigns ? 'Find a task, a chat, a Design or a page' : 'Find a task, a chat or a page', query, onQuery: (words) => { setQuery(words); setWanted(false); } }}
        busy={!found} empty={query && current ? 'Nothing found' : ''} onChoose={choose} groups={groups} />
    </DialogFrame>
  );
}
