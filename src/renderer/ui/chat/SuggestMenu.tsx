import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChatReference } from '../../../shared/chat';
import { ChoiceList, type Choice, type ChoiceListHandle } from '../../parts/choiceList';
import type { ChatSuggestions } from './chatHost';
import { piece } from '../../parts/piece';

/** The word at the caret that opens a menu: a command at the start of the message, or something to point at. */
export interface SuggestWord {
  kind: '/' | '@';
  query: string;
  start: number;
  end: number;
}

export function suggestWord(text: string, caret: number): SuggestWord | undefined {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)([/@])([^\s/@][^\s@]*|)$/u.exec(before);
  if (!match) return undefined;
  const kind = match[1] as '/' | '@';
  const start = caret - match[2]!.length - 1;
  if (kind === '/' && before.slice(0, start).trim()) return undefined;
  return { kind, query: match[2]!, start, end: caret };
}

interface Suggestion extends Choice {
  group: string;
  insert: string;
  reference?: ChatReference;
  own?: string;
}

export interface SuggestMenuHandle {
  /** Whether the menu took the key. */
  key(event: Parameters<ChoiceListHandle['key']>[0]): boolean;
}

/** The menu of `/` and `@`, above the field, which keeps the focus. */
export const SuggestMenu = forwardRef<SuggestMenuHandle, {
  id: string;
  word: SuggestWord;
  chatId: string;
  suggest: ChatSuggestions;
  onChoose(insert: string, word: SuggestWord, suggestion: { reference?: ChatReference; own?: string }): void;
  onActive(optionId: string | undefined): void;
  onEmpty(empty: boolean): void;
}>(function SuggestMenu({ id, word, chatId, suggest, onChoose, onActive, onEmpty }, ref) {
  const [found, setFound] = useState<{ word: string; items: Suggestion[] }>({ word: '', items: [] });
  const list = useRef<ChoiceListHandle>(null);
  const { kind, query } = word;
  const asked = `${kind}${query}`;
  useEffect(() => {
    let current = true;
    const look = () => void search(suggest, kind, query, chatId).then((items) => { if (current) setFound({ word: asked, items }); }, () => { if (current) setFound({ word: asked, items: [] }); });
    // A search reads the repository and every message: it waits until the person stops for a moment.
    const timer = kind === '@' && query ? window.setTimeout(look, SEARCH_AFTER_MS) : undefined;
    if (timer === undefined) look();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [asked, kind, query, chatId, suggest]);
  const { items } = found;
  useEffect(() => { onEmpty(items.length === 0); }, [items.length, onEmpty]);
  useImperativeHandle(ref, () => ({
    key: (event) => {
      if (!items.length) return false;
      const chooses = event.key === 'Enter' || event.key === 'Tab';
      if (found.word !== asked && chooses) {
        // What shows was found for other letters: nothing of it is chosen, and nothing is sent.
        event.preventDefault();
        return true;
      }
      return list.current?.key(chooses ? { key: 'Enter', altKey: false, metaKey: false, ctrlKey: false, preventDefault: () => event.preventDefault() } : event) ?? false;
    }
  }));
  if (!items.length) return null;
  return (
    <div {...piece('menu')} className="tm-menu tm-chat-suggest">
      {/* Other letters begin at the first row again. */}
      <ChoiceList key={found.word} ref={list} id={id} driven label={word.kind === '/' ? 'Commands' : 'Files and chats'} onActive={onActive}
        groups={[...new Set(items.map((item) => item.group))].map((group) => ({ key: group, ...(group ? { label: group } : {}), choices: items.filter((item) => item.group === group) }))}
        onChoose={(value) => {
          const item = items.find((candidate) => candidate.value === value)!;
          onChoose(item.insert, word, { ...(item.reference ? { reference: item.reference } : {}), ...(item.own ? { own: item.own } : {}) });
        }} />
    </div>
  );
});

const SEARCH_AFTER_MS = 150;

async function search(suggest: ChatSuggestions, kind: SuggestWord['kind'], query: string, chatId: string): Promise<Suggestion[]> {
  const wanted = query.toLocaleLowerCase();
  if (kind === '/') {
    const commands = await suggest.commands(chatId);
    return commands.filter((command) => `${command.name} ${command.description ?? ''}`.toLocaleLowerCase().includes(wanted))
      .sort((left, right) => Number(!left.name.toLocaleLowerCase().startsWith(wanted)) - Number(!right.name.toLocaleLowerCase().startsWith(wanted)))
      .slice(0, 40)
      .map((command) => ({
        value: command.name, group: '', ...commandWords(command),
        insert: `/${command.name} `, ...(command.own ? { own: command.name } : {})
      }));
  }
  const [files, chats] = await Promise.all([suggest.files(query), suggest.chats(query)]);
  return [
    ...files.slice(0, 6).map((path) => {
      const cut = path.lastIndexOf('/') + 1;
      return { value: `file:${path}`, group: 'Files', before: path.slice(0, cut), label: path.slice(cut), insert: `@${path} `, reference: { kind: 'FILE' as const, path } };
    }),
    ...chats.slice(0, 3).map((chat) => ({
      value: `chat:${chat.chatId}`, group: 'Chats', label: chat.title, insert: `@${chat.title} `,
      reference: { kind: 'CHAT' as const, chatId: chat.chatId, title: chat.title }
    }))
  ];
}

/** Longer than this, a description is a text for the agent and no name of a step. */
const SHORT = 28;

/**
 * A command by what it does, and its name at the right. One whose description says more than a line is
 * found by its name, without the package it comes from. A package that is only a number is not shown.
 */
function commandWords({ name, description }: { name: string; description?: string }): Pick<Choice, 'label' | 'note' | 'spoken'> {
  const first = description?.split(/[.\n]/u)[0]!.trim();
  const at = name.lastIndexOf(':') + 1;
  const [pack, own] = [name.slice(0, Math.max(0, at - 1)), name.slice(at)];
  const bare = own.startsWith(`${pack}-`) ? own.slice(pack.length + 1) : own;
  const words = first && first.length <= SHORT ? first : `${bare.charAt(0).toLocaleUpperCase()}${bare.slice(1).replaceAll(/[-_]+/gu, ' ')}`;
  const shown = `/${/[0-9a-f]{12}/u.test(pack) ? own : name}`;
  return { label: words, note: shown, spoken: `${words}, ${shown}` };
}
