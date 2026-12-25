import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { ChatReference } from '../../../shared/chat';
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

interface Suggestion {
  key: string;
  group: string;
  words: string;
  folder?: string;
  note?: string;
  insert: string;
  reference?: ChatReference;
  own?: string;
}

export interface SuggestMenuHandle {
  /** Whether the menu took the key. */
  key(event: { key: string; preventDefault(): void }): boolean;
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
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const asked = `${word.kind}${word.query}`;
  useEffect(() => {
    let current = true;
    void search(suggest, word, chatId).then((items) => {
      if (!current) return;
      setFound({ word: asked, items });
      setAt(0);
    }, () => { if (current) setFound({ word: asked, items: [] }); });
    return () => { current = false; };
  }, [asked, chatId, suggest, word]);
  const { items } = found;
  useEffect(() => { onEmpty(items.length === 0); }, [items.length, onEmpty]);
  useEffect(() => { onActive(items.length ? `${id}-${at}` : undefined); }, [at, id, items.length, onActive]);
  useLayoutEffect(() => { root.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const choose = (index: number) => {
    const item = items[index];
    if (item) onChoose(item.insert, word, { ...(item.reference ? { reference: item.reference } : {}), ...(item.own ? { own: item.own } : {}) });
  };
  useImperativeHandle(ref, () => ({
    key: (event) => {
      if (!items.length) return false;
      if (found.word !== asked && (event.key === 'Enter' || event.key === 'Tab')) {
        // What shows was found for other letters: nothing of it is chosen, and nothing is sent.
        event.preventDefault();
        return true;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setAt((now) => (now + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      else if (event.key === 'Enter' || event.key === 'Tab') choose(at);
      else return false;
      event.preventDefault();
      return true;
    }
  }));
  if (!items.length) return null;
  const groups = [...new Set(items.map((item) => item.group))];
  return (
    <div ref={root} id={id} className="tm-chat-menu tm-chat-menu--words" role="listbox" aria-label={word.kind === '/' ? 'Commands' : 'Files and chats'}>
      {groups.map((group) => (
        <div key={group} role="group" aria-label={group || undefined}>
          {group ? <p className="tm-chat-menu__group" role="presentation"><span>{group}</span></p> : null}
          {items.map((item, index) => (item.group !== group ? null : (
            <button key={item.key} id={`${id}-${index}`} type="button" role="option" tabIndex={-1} className="tm-chat-option" aria-selected={index === at} data-active={index === at}
              onPointerMove={() => setAt(index)} onPointerDown={(event) => event.preventDefault()} onClick={() => choose(index)}>
              <span className="tm-chat-option__words">{item.folder ? <span className="tm-chat-file__folder">{item.folder}</span> : null}{item.words}</span>
              {item.note ? <span className="tm-chat-option__note">{item.note}</span> : null}
            </button>
          )))}
        </div>
      ))}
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
        key: command.name, group: '', words: `/${command.name}`, ...(command.description ? { note: command.description } : {}),
        insert: `/${command.name} `, ...(command.own ? { own: command.name } : {})
      }));
  }
  const [files, chats] = await Promise.all([suggest.files(word.query), suggest.chats(word.query)]);
  return [
    ...files.slice(0, 8).map((path) => {
      const cut = path.lastIndexOf('/') + 1;
      return { key: `file:${path}`, group: 'Files', folder: path.slice(0, cut), words: path.slice(cut), insert: `@${path} `, reference: { kind: 'FILE' as const, path } };
    }),
    ...chats.slice(0, 5).map((chat) => ({
      key: `chat:${chat.chatId}`, group: 'Chats', words: chat.title, insert: `@${chat.title} `,
      reference: { kind: 'CHAT' as const, chatId: chat.chatId, title: chat.title }
    }))
  ];
}
