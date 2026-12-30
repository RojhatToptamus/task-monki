import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { pieces } from '../../parts/piece';
import { IS_MAC } from '../../parts/shortcut';

/** Within this distance of the end, new words keep the view at the end. */
const AT_END = 24;
const REST_SPACE = 12;

/** Where the keys lead in a thread: to its start, to its end, or one page up or down. */
export type ThreadMove = 'start' | 'end' | -1 | 1;

/**
 * What a key does to the thread, from the thread itself or from the field of the message; nothing where what has the keys
 * scrolls that way itself. The browser would move by a number of pixels that it fixes as the key goes down, and stop short
 * where a turn out of sight gets its real height on the way.
 */
export function threadMove(event: ReactKeyboardEvent, scroller: HTMLElement | null): ThreadMove | undefined {
  const target = event.target;
  if (!scroller || event.defaultPrevented || event.nativeEvent.isComposing || !(target instanceof HTMLElement)) return undefined;
  const field = target instanceof HTMLTextAreaElement;
  if (!field && !scroller.contains(target)) return undefined;
  const to = moveOf(event, field ? 'field' : target === scroller ? 'thread' : 'inside');
  if (to === undefined) return undefined;
  const up = to === -1 || to === 'start';
  // Around the field nothing scrolls for it. In the thread, any box up to the thread itself can.
  for (let box: HTMLElement | null = target; box && box !== scroller; box = field ? null : box.parentElement) {
    if (box.scrollHeight <= box.clientHeight + 1 || (!field && !/auto|scroll/u.test(getComputedStyle(box).overflowY))) continue;
    if (up ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight - 1) return undefined;
  }
  return to;
}

function moveOf({ key, shiftKey, altKey, metaKey, ctrlKey }: ReactKeyboardEvent, from: 'field' | 'thread' | 'inside'): ThreadMove | undefined {
  if (altKey || ctrlKey) return undefined;
  if (key === ' ') return from === 'thread' && !metaKey ? (shiftKey ? -1 : 1) : undefined;
  if (shiftKey) return undefined;
  if (metaKey) return from === 'field' || !IS_MAC ? undefined : key === 'ArrowUp' ? 'start' : key === 'ArrowDown' ? 'end' : undefined;
  if (key === 'PageUp') return -1;
  if (key === 'PageDown') return 1;
  // In the field these two move the caret.
  return from === 'field' ? undefined : key === 'Home' ? 'start' : key === 'End' ? 'end' : undefined;
}

/** Where a person read as they left: a turn, and how far under the top of the view it stood. Nothing where they were at the end. */
export interface ReadingPlace { current?: { run: string; top: number } | undefined }

/**
 * The scroll of a thread. It follows new words while the reader is at the end, however fast they come,
 * and stays where they read otherwise. Only the reader's own scroll leaves the end. What opens or closes keeps its place under the pointer: at the end of the thread,
 * where nothing is left to scroll, the space stays until new words fill it.
 */
export function useThreadScroll(options: {
  onNearTop?(): void;
  /** The first turn that came while the reader was away. */
  newFrom?: string | undefined;
  /** When the reader came: as the chat opened, or as they came back to its window. */
  arrived: number;
  /** Nothing is said yet, so there is nothing to scroll. */
  empty?: boolean;
  /** Only what was asked stands there, which is read from its first words before the work starts. */
  asked?: boolean;
  /** The thread comes back to it, and leaves it there as it goes. */
  place?: ReadingPlace | undefined;
}): {
  scroller: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  atEnd: boolean;
  toEnd(): void;
  move(to: ThreadMove): void;
  hold(element: HTMLElement): () => void;
} {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  const nearTop = useRef(options.onNearTop);
  nearTop.current = options.onNearTop;
  const height = useRef(0);
  // Where the view stood last, and how high the thread was as it was drawn last. The browser tells of a
  // scroll a frame late, when more words can have come: one that finds the view where the app put it is not the reader's.
  const stood = useRef(0);
  const drawn = useRef(0);
  const tall = useRef(0);
  // The first block in view and where it stands there: what the reader reads from.
  const reading = useRef<{ block: HTMLElement; top: number }>(undefined);
  /** The arrival for which the view was put where the new part begins. */
  const placed = useRef<number>(undefined);
  /** Notes where the app has put the view. */
  const settled = useCallback(() => {
    const view = scroller.current;
    if (!view) return;
    stood.current = view.scrollTop;
    drawn.current = view.scrollHeight;
    tall.current = view.clientHeight;
  }, []);
  const mark = useCallback(() => {
    if (pinned.current) {
      reading.current = undefined;
      return;
    }
    const view = scroller.current;
    const block = view && [...(content.current?.children ?? [])].find((child): child is HTMLElement =>
      child instanceof HTMLElement && child.matches(pieces('chat-block')) && child.offsetTop + child.offsetHeight > view.scrollTop);
    reading.current = view && block ? { block, top: block.offsetTop - view.scrollTop } : undefined;
  }, []);

  const toEnd = useCallback(() => {
    const view = scroller.current;
    if (!view) return;
    pinned.current = true;
    view.scrollTop = view.scrollHeight;
    settled();
    setAtEnd(true);
  }, [settled]);

  const move = useCallback((to: ThreadMove) => {
    const view = scroller.current;
    if (!view) return;
    if (to === 'end') toEnd();
    else if (to === 'start') view.scrollTop = 0;
    else {
      // A page is what can be read of the view: what fades out at its foot, and the line that is half in it, come again.
      const covered = Number.parseFloat(getComputedStyle(view).scrollPaddingBottom) || 0;
      const line = Number.parseFloat(getComputedStyle(content.current ?? view).lineHeight) || 0;
      // Beside a long message in a small window the view can be lower than both: a page is one line then.
      view.scrollTop += to * Math.max(line, view.clientHeight - covered - line);
    }
  }, [toEnd]);

  useLayoutEffect(() => {
    const view = scroller.current;
    const inner = content.current;
    if (!view || !inner) return undefined;
    pinned.current = true;
    placed.current = undefined;
    view.scrollTop = view.scrollHeight;
    const { place, asked } = options;
    if (asked && view.scrollHeight > view.clientHeight) {
      view.scrollTop = 0;
      pinned.current = false;
    }
    const left = place?.current;
    const read = left && turnIn(inner, left.run)?.closest<HTMLElement>(pieces('chat-block'));
    if (left && read) {
      view.scrollTop = read.offsetTop - left.top;
      pinned.current = false;
    }
    height.current = inner.offsetHeight;
    settled();
    setAtEnd(pinned.current);
    if (left && read) reading.current = { block: read, top: left.top };
    else mark();
    const settle = () => {
      const grown = inner.offsetHeight - height.current;
      const kept = Number.parseFloat(inner.style.paddingBottom) || 0;
      // New words take the space that something closed left behind.
      if (grown > 0 && kept > REST_SPACE) inner.style.paddingBottom = `${Math.max(REST_SPACE, kept - grown)}px`;
      height.current = inner.offsetHeight;
      if (pinned.current) view.scrollTop = view.scrollHeight;
      // What came before, read above the reader, moves nothing they read.
      else if (reading.current?.block.isConnected) view.scrollTop += reading.current.block.offsetTop - view.scrollTop - reading.current.top;
      settled();
      // Nothing can be scrolled to ask for what came before, so the next page is read as well.
      if (view.scrollHeight <= view.clientHeight) nearTop.current?.();
    };
    const observer = new ResizeObserver(settle);
    observer.observe(inner);
    observer.observe(view);
    const onScroll = () => {
      // The view itself became higher or lower, as what waits leaves the field: the browser moved it, and `settle` puts it back to the end.
      if (pinned.current && view.clientHeight !== tall.current) return;
      const moved = view.scrollTop - stood.current;
      const left = Math.min(view.scrollHeight, drawn.current) - view.scrollTop - view.clientHeight;
      stood.current = view.scrollTop;
      // Up, the reader leaves the end with the first step. What became shorter also brings the view up, and to the end.
      if (Math.abs(moved) >= 1) pinned.current = left < (moved < 0 ? 1 : AT_END);
      setAtEnd(pinned.current);
      // Where the app put the view, it also knows from what the reader reads.
      if (Math.abs(moved) >= 1) mark();
      if (view.scrollTop < view.clientHeight) nearTop.current?.();
    };
    view.addEventListener('scroll', onScroll, { passive: true });
    if (view.scrollHeight <= view.clientHeight) nearTop.current?.();
    return () => {
      observer.disconnect();
      view.removeEventListener('scroll', onScroll);
      if (place) place.current = pinned.current ? undefined : readingPlace(view, inner);
    };
    // A chat's view is made for one chat, with its first words.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.empty, options.asked]);

  // Who comes back reads from where the new part begins. If all of it shows at the end, that is where they stay.
  // Once for each time: later the view is the reader's, and a turn that ends before their eyes moves nothing.
  const { newFrom, arrived } = options;
  useLayoutEffect(() => {
    const view = scroller.current;
    const first = newFrom && content.current ? turnIn(content.current, newFrom) : undefined;
    if (!view || !first || placed.current === arrived || !pinned.current) return;
    placed.current = arrived;
    const box = view.getBoundingClientRect();
    const above = (first.getBoundingClientRect().top - box.top) / (box.height / view.offsetHeight || 1);
    if (above >= 0) return;
    // What stood there before shows over it, so the reader sees where they left.
    view.scrollTop = Math.max(0, view.scrollTop + above - view.clientHeight / 4);
    pinned.current = false;
    settled();
    setAtEnd(false);
    // What stands over it gets its real height only now that it comes into view, and must not push the new part away.
    const block = first.closest<HTMLElement>(pieces('chat-block'));
    reading.current = block ? { block, top: block.offsetTop - view.scrollTop } : undefined;
  }, [newFrom, arrived, settled]);

  // A hidden window gets no resize events for the words that arrived meanwhile.
  useEffect(() => {
    const back = () => { if (!document.hidden && pinned.current) toEnd(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [toEnd]);

  const hold = useCallback((element: HTMLElement) => {
    const view = scroller.current;
    const inner = content.current;
    if (!view?.contains(element) || !inner) return () => undefined;
    const top = element.getBoundingClientRect().top;
    const zoom = view.getBoundingClientRect().height / view.offsetHeight || 1;
    pinned.current = false;
    return () => {
      const off = () => (element.getBoundingClientRect().top - top) / zoom;
      view.scrollTop += off();
      const missing = off();
      if (missing > 0.5) {
        inner.style.paddingBottom = `${(Number.parseFloat(getComputedStyle(inner).paddingBottom) || 0) + missing}px`;
        view.scrollTop += missing;
      }
      height.current = inner.offsetHeight;
      pinned.current = view.scrollHeight - view.scrollTop - view.clientHeight < AT_END;
      settled();
      setAtEnd(pinned.current);
      mark();
    };
  }, [mark, settled]);
  return { scroller, content, atEnd, toEnd, move, hold };
}

const turnIn = (inner: HTMLElement, run: string) => [...inner.querySelectorAll<HTMLElement>('[data-run]')].find(({ dataset }) => dataset.run === run);

/** The first turn in view. What stands between the turns has no id to find it by. */
function readingPlace(view: HTMLElement, inner: HTMLElement): ReadingPlace['current'] {
  for (const child of inner.children) {
    if (!(child instanceof HTMLElement) || child.offsetTop + child.offsetHeight <= view.scrollTop) continue;
    const run = child.querySelector<HTMLElement>('[data-run]')?.dataset.run;
    if (run) return { run, top: child.offsetTop - view.scrollTop };
  }
  return undefined;
}
