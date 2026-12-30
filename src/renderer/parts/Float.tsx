import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './IconButton';
import { piece } from './piece';
import { usePresenceProps } from './presence';

/**
 * A surface over the page that the page does not wait for: at its `top` a search, over its `foot` a request that is written, under the
 * window's `bar` what a step there opens, under the bar of its page at the `start` a list to choose from, and at the `end` of a thread the way back to it, which is there while it is `shown`. One that belongs to `words` that a person
 * selected stands beside them, at its `place`, and takes neither the selection nor the focus. With `onClose` it has a head with its `title`, and it goes with Escape or a press
 * beside it. It grows from its `opener`, which has the keys again when it closes.
 */
export function Float({ id, label, at, place, title, opener, shown = true, onClose, onKeyDown: keys, children }: {
  id?: string;
  label: string;
  at: 'top' | 'foot' | 'bar' | 'start' | 'end' | 'words';
  /** Where it stands in its page, for `words`. */
  place?: { left: number; top: number };
  title?: string;
  opener?: RefObject<HTMLElement | null>;
  shown?: boolean;
  onClose?(): void;
  onKeyDown?(event: ReactKeyboardEvent): void;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const presence = usePresenceProps();
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    const from = opener?.current?.getBoundingClientRect();
    const own = box.current;
    if (from && own) own.style.transformOrigin = `${from.left + from.width / 2 - own.getBoundingClientRect().right + own.offsetWidth}px ${at === 'foot' ? '100%' : '0%'}`;
  }, [opener, at]);
  const closes = Boolean(onClose);
  useEffect(() => {
    if (!closes) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !opener?.current?.contains(target)) close.current?.();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close.current?.();
      opener?.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closes, opener]);
  if (!onClose) return <section className="p-float" {...(at === 'end' ? piece('chat-end') : {})} data-at={at} role={at === 'top' ? 'search' : undefined} aria-label={label} data-shown={shown} inert={shown ? undefined : true} onKeyDown={keys} {...(place ? { style: place, onPointerDown: keepSelection } : {})}>{children}</section>;
  const surface = (
    <section ref={box} id={id} {...presence} className="p-float" data-at={at} data-titled="" role="dialog" aria-label={label}>
      <header className="p-float__head p-quiet"><h2>{title}</h2><IconButton icon="close" label="Close" onPress={onClose} /></header>
      <div className="p-float__body">{children}</div>
    </section>
  );
  // The bar has its own way to draw a step, and what opens under it is a card.
  return at === 'bar' ? createPortal(surface, document.body) : surface;
}

/** A press on what stands beside selected words leaves them selected. */
function keepSelection(event: ReactPointerEvent): void {
  event.preventDefault();
}
