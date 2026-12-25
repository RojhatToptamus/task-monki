import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChatReference } from '../../../shared/chat';
import { ChoiceList, type Choice, type ChoiceListHandle } from '../ChoiceList';
import type { ChatSuggestions } from './chatHost';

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
  const asked = `${word.kind}${word.query}`;
  useEffect(() => {
    let current = true;
    void search(suggest, word, chatId).then((items) => { if (current) setFound({ word: asked, items }); }, () => { if (current) setFound({ word: asked, items: [] }); });
    return () => { current = false; };
  }, [asked, chatId, suggest, word]);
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
    <div className="tm-menu tm-chat-suggest" data-width="wide">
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

async function search(suggest: ChatSuggestions, word: SuggestWord, chatId: string): Promise<Suggestion[]> {
  const wanted = word.query.toLocaleLowerCase();
  if (word.kind === '/') {
    const commands = await suggest.commands(chatId);
    return commands.filter((command) => `${command.name} ${command.description ?? ''}`.toLocaleLowerCase().includes(wanted))
      .sort((left, right) => Number(!left.name.toLocaleLowerCase().startsWith(wanted)) - Number(!right.name.toLocaleLowerCase().startsWith(wanted)))
      .slice(0, 40)
      .map((command) => ({
        value: command.name, group: '', label: `/${command.name}`, ...(command.description ? { note: command.description } : {}),
        insert: `/${command.name} `, ...(command.own ? { own: command.name } : {})
      }));
  }
  const [files, chats] = await Promise.all([suggest.files(word.query), suggest.chats(word.query)]);
  return [
    ...files.slice(0, 8).map((path) => {
      const cut = path.lastIndexOf('/') + 1;
      return { value: `file:${path}`, group: 'Files', before: path.slice(0, cut), label: path.slice(cut), insert: `@${path} `, reference: { kind: 'FILE' as const, path } };
    }),
    ...chats.slice(0, 5).map((chat) => ({
      value: `chat:${chat.chatId}`, group: 'Chats', label: chat.title, insert: `@${chat.title} `,
      reference: { kind: 'CHAT' as const, chatId: chat.chatId, title: chat.title }
    }))
  ];
}
