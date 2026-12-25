import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { textMatches } from '../../model/chat/textMatches';
import { Tooltip } from '../Tooltip';
import type { EarlierTurns } from '../useHostTask';

/** Text is read again this long after the thread changed under the search. */
const REREAD_MS = 150;
const ALL = 'tm-chat-find';
const NOW = 'tm-chat-find-now';
const LINES = 'p, li, pre, td, th, dt, dd, h2, h3, h4, blockquote, .tm-chat-me__text, .tm-chat-line, .tm-chat-note';

/**
 * Finds words in the whole chat: earlier messages are read while the search is open. Each place is
 * marked, and the one the person stands at is brought into view.
 */
export function ChatFind({ thread, scroller, earlier, onClose }: {
  thread: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  earlier?: EarlierTurns;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const read = useEffectEvent((fresh: boolean) => {
    const found = thread.current && query.trim() ? rangesOf(thread.current, query) : [];
    setPlaces(found);
    // A new search begins at the last place, which is the newest.
    if (fresh) setAt(Math.max(0, found.length - 1));
  });
  useEffect(() => {
    read(true);
    const root = thread.current;
    if (!root) return undefined;
    let timer: number | undefined;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => read(false), REREAD_MS);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [query, thread]);

  const reads = earlier && !earlier.failed;
  const wantsEarlier = Boolean(query.trim() && reads && !earlier.loading);
  const loadEarlier = useEffectEvent(() => earlier?.onLoad());
  useEffect(() => { if (wantsEarlier) loadEarlier(); }, [wantsEarlier]);

  const place = places[Math.min(at, places.length - 1)];
  useEffect(() => {
    const marks = CSS.highlights as HighlightRegistry | undefined;
    if (!marks) return undefined;
    marks.set(ALL, new Highlight(...places));
    marks.set(NOW, place ? new Highlight(place) : new Highlight());
    return () => {
      marks.delete(ALL);
      marks.delete(NOW);
    };
  }, [place, places]);
  useEffect(() => {
    const view = scroller.current;
    if (!place || !view) return;
    const box = place.getBoundingClientRect();
    const frame = view.getBoundingClientRect();
    if (box.top < frame.top + 48 || box.bottom > frame.bottom - 24) view.scrollTop += box.top - frame.top - view.clientHeight / 3;
  }, [place, scroller]);

  const move = (by: number) => { if (places.length) setAt((Math.min(at, places.length - 1) + by + places.length) % places.length); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
    // The chat's own keys rest while the person searches.
    event.stopPropagation();
  };
  const count = !query.trim() ? '' : places.length ? `${Math.min(at, places.length - 1) + 1} of ${places.length}` : reads ? 'Reading…' : 'Not found';
  return (
    <div className="tm-chat-find" role="search" aria-label="Find in this chat" onKeyDown={onKeyDown}>
      <input ref={input} value={query} placeholder="Find" aria-label="Find in this chat" onChange={(event) => setQuery(event.target.value)} />
      <span className="tm-chat-find__count" role="status">{count}</span>
      <Tooltip label="Previous" shortcut="⇧↵"><button type="button" className="tm-iconbtn" aria-label="Previous" disabled={!places.length} onClick={() => move(-1)}><ChevronUp size={16} aria-hidden="true" /></button></Tooltip>
      <Tooltip label="Next" shortcut="↵"><button type="button" className="tm-iconbtn" aria-label="Next" disabled={!places.length} onClick={() => move(1)}><ChevronDown size={16} aria-hidden="true" /></button></Tooltip>
      <Tooltip label="Close"><button type="button" className="tm-iconbtn" aria-label="Close the search" onClick={onClose}><X size={16} aria-hidden="true" /></button></Tooltip>
    </div>
  );
}

/** Every place the words stand in what the thread shows, line by line, also where a word is partly bold or code. */
function rangesOf(root: HTMLElement, query: string): Range[] {
  const lines = new Map<Element, Text[]>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) => (
    node.parentElement?.closest('.tm-visually-hidden, [hidden], button.tm-iconbtn') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  ));
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const line = node.parentElement!.closest(LINES) ?? root;
    const parts = lines.get(line);
    if (parts) parts.push(node);
    else lines.set(line, [node]);
  }
  return [...lines.values()].flatMap((parts) => textMatches(parts.map((part) => part.data), query).map(({ start, end }) => {
    const range = document.createRange();
    range.setStart(parts[start.part]!, start.offset);
    range.setEnd(parts[end.part]!, end.offset);
    return range;
  }));
}
