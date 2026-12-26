import { useCallback, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { chatGroups, mayRename, type ChatRow } from '../../model/chat/chatList';
import { LIST_WIDTH, persistListView, savedListView, type ListPlace, type ListView } from '../../model/workspaceLayout';
import { Menu, type MenuItem } from '../../parts/Menu';
import { Icon } from '../../parts/Icon';
import { PanelResizeHandle } from '../../parts/resizeHandle';
import { changeWithMotion } from '../../parts/expandMotion';
import { Presence, usePresenceProps } from '../../parts/presence';
import { keysName, keysPressed, type Keys } from '../../parts/shortcut';
import { Tooltip } from '../../parts/Tooltip';
import { ChatList } from './ChatList';
import { NameField } from './NameField';
import { useListSteps, type ListHost, type ListWords } from './useListSteps';
import { pieces } from '../../parts/piece';

/** Below this width the list floats over the page. */
const LIST_FLOATS = 1_000;

const LIST_KEYS = {
  begin: { code: 'KeyN', name: 'N' },
  find: { code: 'KeyK', name: 'K' },
  toggle: { code: 'KeyB', name: 'B' },
  next: { code: 'BracketRight', name: ']', shift: true },
  previous: { code: 'BracketLeft', name: '[', shift: true },
  needs: { code: 'KeyA', name: 'A', alt: true }
} satisfies Record<string, Keys>;

/** The places in the window's bar that a page with a list fills: before Back, and after Forward. */
export interface BarSlots {
  lead?: HTMLElement | null;
  bar?: HTMLElement | null;
}

export interface ListFrame {
  /** The list, beside the page or over it. */
  list: ReactNode;
  /** The window's bar over the page: the list's own tools, what is open with its steps, and `end`. */
  bar(shown: { name: string; repository?: string; more?: readonly MenuItem[]; end?: ReactNode }): ReactNode;
  /** A menu, a dialog or the list itself lies over the page, which a part of the window's own cannot. */
  covers: boolean;
}

/**
 * A page with a list beside it, the same for chats and Designs: the list's rows and steps come from
 * the page, its width, its keys and the bar over it from here.
 */
export function useListFrame({ place, rows, error, note, host, words, open, sideChatId, squeezed = false, slots }: {
  place: ListPlace;
  rows: readonly ChatRow[] | undefined;
  error?: string;
  note?: string;
  host: ListHost;
  words: ListWords;
  open: string | undefined;
  sideChatId?: string;
  /** Another panel takes the list's place. */
  squeezed?: boolean;
  slots: BarSlots;
}): ListFrame {
  const [view, setView] = useState<ListView>(() => savedListView(place));
  const change = useCallback((next: Partial<ListView>) => setView((known) => {
    const changed = { ...known, ...next };
    persistListView(place, changed);
    return changed;
  }), [place]);
  const floats = useWindowWidth() < LIST_FLOATS || squeezed;
  const [floating, setFloating] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string>();
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [archive, setArchive] = useState(false);
  const [menu, setMenu] = useState(false);
  const shown = floats ? floating : !view.closed;
  const toggle = useRef<HTMLButtonElement>(null);
  const steps = useListSteps({ rows, open, host, words, onAway: () => setChosen(new Set()) });
  useEffect(() => { setFloating(false); }, [open, sideChatId, floats]);
  useEffect(() => { setRenamingTitle(false); }, [open]);
  const docked = useRef<HTMLDivElement>(null);
  const turn = () => {
    if (floats) setFloating((known) => !known);
    // The page's sheet slides over the list, or off it, and its words are laid out once.
    else changeWithMotion(docked.current?.nextElementSibling as HTMLElement | null, () => change({ closed: !view.closed }), { duration: '--motion-move', easing: '--ease-in-out', scale: true, centered: true });
  };
  const renameTitle = useCallback(() => setRenamingTitle(true), []);
  const live = steps.rows?.filter((row) => !row.archived) ?? [];
  const openRow = steps.rows?.find((row) => row.id === open);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
    const groups = () => chatGroups(live, { order: view.order, now: new Date() });
    const go = (list: readonly ChatRow[], by: number) => {
      const at = list.findIndex((row) => row.id === open);
      const next = list[at < 0 ? 0 : (at + by + list.length) % list.length];
      if (next && next.id !== open) host.open(next.id);
    };
    const around = event.key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey;
    if (keysPressed(event, LIST_KEYS.toggle)) turn();
    else if (host.begin && keysPressed(event, LIST_KEYS.begin)) host.begin();
    else if (host.find && keysPressed(event, LIST_KEYS.find)) host.find();
    else if (around || keysPressed(event, LIST_KEYS.next) || keysPressed(event, LIST_KEYS.previous)) {
      go(groups().filter((group) => !view.folded.includes(group.label)).flatMap((group) => group.rows), (around ? event.shiftKey : event.code === LIST_KEYS.previous.code) ? -1 : 1);
    } else if (keysPressed(event, LIST_KEYS.needs)) go(live.filter((row) => row.state === 'NEEDS_PERSON'), 1);
    else {
      const at = (document.activeElement as HTMLElement | null)?.dataset.row;
      const several = live.filter((row) => chosen.has(row.id));
      const on = several.length > 1 ? several : live.filter((row) => row.id === (at ?? open));
      if (!on.length || !steps.keys(event, on, at || several.length > 1 ? setRenaming : renameTitle)) return;
    }
    event.preventDefault();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  const list = (
    <ChatList steps={steps} host={host} words={words} open={open} {...(sideChatId ? { sideChatId } : {})} view={view} onView={change} {...(error ? { error } : {})} {...(note ? { note } : {})}
      at={{ chosen, onChosen: setChosen, renaming, onRenaming: setRenaming, archive, onArchive: setArchive, onMenu: setMenu }} />
  );
  return {
    list: <>
      {floats ? (
        <Presence>{shown ? <FloatingList width={view.width} opener={toggle} onClose={() => setFloating(false)}>{list}</FloatingList> : null}</Presence>
      ) : (
        <div ref={docked} className="tm-chats__rail" data-closed={!shown || undefined} inert={shown ? undefined : true} style={{ '--w-list': `${view.width}px` } as CSSProperties}>
          {list}
          <PanelResizeHandle className="tm-chats__resize" label={`Resize the list of ${words.many}`} value={view.width} min={LIST_WIDTH.least} max={LIST_WIDTH.most} defaultValue={LIST_WIDTH.usual} onChange={(width) => change({ width })} />
        </div>
      )}
    </>,
    covers: menu || steps.asks || (floats && shown),
    bar: ({ name, repository, more = [], end }) => {
      // The list knows both before the page has read what is open.
      const within = openRow?.repository ?? repository;
      const items = openRow ? steps.items([openRow], renameTitle) : [];
      const own = [...items.filter((item) => !item.danger), ...more.map((item, index) => (index ? item : { ...item, separated: true })), ...items.filter((item) => item.danger)];
      return <>
        {steps.dialog}
        {slots.lead ? createPortal(
          <Tooltip label={shown ? 'Hide the list' : 'Show the list'} shortcut={keysName(LIST_KEYS.toggle)}>
            <button ref={toggle} type="button" className="tm-iconbtn tm-iconbtn--panel" aria-label={`${shown ? 'Hide' : 'Show'} the list of ${words.many}`} aria-expanded={shown} onClick={turn}><Icon name="list" /></button>
          </Tooltip>, slots.lead) : null}
        {slots.bar ? createPortal(
          <div className="tm-chats__bar" style={{ '--w-list': `${view.width}px` } as CSSProperties}>
            {host.find ? <Tooltip label="Find" shortcut={keysName(LIST_KEYS.find)}><button type="button" className="tm-iconbtn" aria-label="Find" onClick={host.find}><Icon name="search" /></button></Tooltip> : null}
            {host.begin ? <Tooltip label={`New ${words.one}`} shortcut={keysName(LIST_KEYS.begin)}><button type="button" className="tm-iconbtn" aria-label={`New ${words.one}`} onClick={host.begin}><Icon name="plus" /></button></Tooltip> : null}
            {renamingTitle && openRow ? (
              <NameField className="tm-chats__name" name={openRow.title} onDone={(next) => { setRenamingTitle(false); if (next !== undefined) steps.rename(openRow.id, next); }} />
            ) : <h1 className="tm-titlebar__title" title={name} onDoubleClick={mayRename(openRow) ? renameTitle : undefined}>{openRow?.title ?? name}</h1>}
            {within ? <span className="tm-chats__repo">{within}</span> : null}
            {own.length ? <Menu label="More" tooltip="More" trigger={<Icon name="more" />} side="bottom" align="start" items={own} onOpenChange={setMenu} /> : null}
            <span className="tm-chat-tools__space" />
            {end}
          </div>, slots.bar) : null}
      </>;
    }
  };
}

/** The list over the page of a narrow window: a press beside it or Escape closes it. */
function FloatingList({ width, opener, onClose, children }: { width: number; opener: React.RefObject<HTMLButtonElement | null>; onClose(): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const presence = usePresenceProps();
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const at = event.target as Element;
      if (!box.current?.contains(at) && !opener.current?.contains(at) && !at.closest(pieces('menu', 'modal'))) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      close();
      opener.current?.focus();
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('keydown', key);
    };
  }, [opener]);
  return <div ref={box} {...presence} className="tm-chats__rail" data-floating="" style={{ '--w-list': `${width}px` } as CSSProperties}>{children}</div>;
}

export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1_440 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}
