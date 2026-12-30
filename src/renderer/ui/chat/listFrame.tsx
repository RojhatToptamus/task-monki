import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { chatGroups, mayRename, type ChatRow } from '../../model/chat/chatList';
import { LIST_WIDTH, persistListView, savedListView, type ListPlace, type ListView } from '../../model/workspaceLayout';
import { IconButton } from '../../parts/IconButton';
import { Menu, type MenuItem } from '../../parts/Menu';
import { changeWithMotion, playRide } from '../../parts/expandMotion';
import { TitleRow } from '../../parts/Page';
import { DockedList, FloatingList, ListStep } from '../../parts/SideList';
import { Presence } from '../../parts/presence';
import { keysName, keysPressed, type Keys } from '../../parts/shortcut';
import { sectionIds, waitingIds } from '../../model/bot/botList';
import { ChatList, type ListLead } from './ChatList';
import { NameField } from './NameField';
import { useListSteps, type ListHost, type ListWords } from './useListSteps';
import { pieces } from '../../parts/piece';

/** Below this width the list of the Designs floats over the page, whose picture needs the room. */
const LIST_FLOATS = 1_000;
/** So much of a small window the rail and a chat keep beside the list, which gets narrower and stays: there the person sees what goes on. */
const CHAT_KEEPS = 640;
const SLIDE = { duration: '--motion-move', easing: '--ease-in-out' } as const;

export const LIST_KEYS = {
  begin: { code: 'KeyN', name: 'N' },
  find: { code: 'KeyK', name: 'K' },
  toggle: { code: 'KeyB', name: 'B' },
  next: { code: 'BracketRight', name: ']', shift: true },
  previous: { code: 'BracketLeft', name: '[', shift: true },
  needs: { code: 'KeyA', name: 'A', alt: true }
} satisfies Record<string, Keys>;

/** Puts the caret into the field of the new chat or the new Design that the page shows. */
export function writeInNew(): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`main ${pieces('chat-field')} textarea`)?.focus({ preventScroll: true }));
}

export interface ListFrame {
  /** The list, beside the page or over it. */
  list: ReactNode;
  /** The first line of the page: the name of what is open while no list shows it, its steps with `end`, its menu, and the `door` to its panel. Where nothing is open, `name` is only said. */
  strip(shown: { name: string; /** It is not open, but its name shows. */ shows?: true; repository?: string; more?: readonly MenuItem[]; end?: ReactNode; door?: ReactNode }): ReactNode;
  /** A menu, a dialog or the list itself lies over the page, which a part of the window's own cannot. */
  covers: boolean;
}

/**
 * A page with a list beside it, the same for chats and Designs: the list's rows and steps come from
 * the page, its width, its keys and the first line of the page from here.
 */
export function useListFrame({ place, rows, lead, error, note, host, words, open, sideChatId, squeezed = false, places = true }: {
  place: ListPlace;
  rows: readonly ChatRow[] | undefined;
  /** Who stands over the groups. */
  lead?: ListLead | undefined;
  error?: string;
  note?: string;
  host: ListHost;
  words: ListWords;
  open: string | undefined;
  sideChatId?: string;
  /** Another panel takes the list's place. */
  squeezed?: boolean;
  /** There is more than one project, so the first line says which one is open. */
  places?: boolean;
}): ListFrame {
  const [view, setView] = useState<ListView>(() => savedListView(place));
  const change = useCallback((next: Partial<ListView>) => setView((known) => {
    const changed = { ...known, ...next };
    persistListView(place, changed);
    return changed;
  }), [place]);
  const room = useWindowWidth();
  const floats = squeezed || room < (place === 'chats' ? LIST_WIDTH.least + CHAT_KEEPS : LIST_FLOATS);
  const width = place === 'chats' ? Math.max(LIST_WIDTH.least, Math.min(view.width, room - CHAT_KEEPS)) : view.width;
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
    else {
      // The page slides over the list, or off it, and its words are laid out once and stay in its middle.
      const page = docked.current?.nextElementSibling as HTMLElement | null;
      changeWithMotion(page, () => change({ closed: !view.closed }), { ...SLIDE, scale: true, centered: true });
      // Its first line belongs to the window: against that movement it stands still, and its steps stay in sight.
      const line = page?.querySelector<HTMLElement>(pieces('title-row'));
      if (line) playRide(line, { x: view.closed ? width / 2 : -width / 2, y: 0 }, SLIDE);
    }
  };
  const renameTitle = useCallback(() => setRenamingTitle(true), []);
  const live = steps.rows?.filter((row) => !row.archived && !lead?.led.has(row.id)) ?? [];
  const openRow = steps.rows?.find((row) => row.id === open);

  // A new one is a field to write in, also where it shows already.
  const begin = host.begin && (() => {
    host.begin!();
    writeInNew();
  });

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
    const groups = () => chatGroups(live, { order: view.order, now: new Date() });
    const sections = lead?.sections ?? [];
    const go = (ids: readonly string[], by: number, from = open) => {
      const at = ids.indexOf(from ?? '');
      const next = ids[at < 0 ? 0 : (at + by + ids.length) % ids.length];
      if (next && next !== open) host.open(next);
    };
    const around = event.key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey;
    if (keysPressed(event, LIST_KEYS.toggle)) turn();
    else if (begin && keysPressed(event, LIST_KEYS.begin)) begin();
    else if (host.find && keysPressed(event, LIST_KEYS.find)) host.find();
    else if (around || keysPressed(event, LIST_KEYS.next) || keysPressed(event, LIST_KEYS.previous)) {
      go([...sectionIds(sections), ...groups().filter((group) => !view.folded.includes(group.label)).flatMap((group) => group.rows.map((row) => row.id))], (around ? event.shiftKey : event.code === LIST_KEYS.previous.code) ? -1 : 1);
    } else if (keysPressed(event, LIST_KEYS.needs)) {
      go([...sections.flatMap(waitingIds), ...live.filter((row) => row.state === 'NEEDS_PERSON').map((row) => row.id)], 1, lead?.asked ?? open);
    }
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
    <ChatList steps={steps} host={host} words={words} open={open} {...(sideChatId ? { sideChatId } : {})} view={view} onView={change} {...(lead ? { lead } : {})} {...(error ? { error } : {})} {...(note ? { note } : {})}
      tools={<>
        {begin && host.beginBot ? (
          <Menu label="New" tooltip="New" icon="plus" side="bottom" align="start" onOpenChange={setMenu} items={[
            { id: 'chat', label: `New ${words.one}`, shortcut: keysName(LIST_KEYS.begin), onSelect: begin }, { id: 'bot', label: 'New bot', onSelect: host.beginBot }
          ]} />
        ) : begin ? <IconButton icon="plus" label={`New ${words.one}`} shortcut={keysName(LIST_KEYS.begin)} onPress={begin} /> : null}
        {host.find ? <IconButton icon="search" label="Find" shortcut={keysName(LIST_KEYS.find)} onPress={host.find} /> : null}
      </>}
      at={{ chosen, onChosen: setChosen, renaming, onRenaming: setRenaming, archive, onArchive: setArchive, onMenu: setMenu }} />
  );
  return {
    list: <>
      <ListStep><IconButton ref={toggle} icon="list" label={`${shown ? 'Hide' : 'Show'} the list of ${words.many}`} shortcut={keysName(LIST_KEYS.toggle)} opens={shown} onPress={turn} /></ListStep>
      {floats ? (
        <Presence>{shown ? <OverPage width={width} opener={toggle} onClose={() => setFloating(false)}>{list}</OverPage> : null}</Presence>
      ) : (
        <DockedList ref={docked} label={`Resize the list of ${words.many}`} width={width} least={LIST_WIDTH.least} most={LIST_WIDTH.most} usual={LIST_WIDTH.usual} closed={!shown} onWidth={(width) => change({ width })}>{list}</DockedList>
      )}
    </>,
    covers: menu || steps.asks || (floats && shown),
    strip: ({ name, shows, repository, more = [], end, door }) => {
      // The list knows both before the page has read what is open.
      const within = openRow?.repository ?? repository;
      const items = openRow ? steps.items([openRow], renameTitle) : [];
      const own = [...items.filter((item) => !item.danger), ...more.map((item, index) => (index ? item : { ...item, separated: true })), ...items.filter((item) => item.danger)];
      return <>
        {steps.dialog}
        <TitleRow title={openRow?.title ?? name} said={!renamingTitle && ((shown && !floats) || (!open && !shows))} place={places ? within : undefined} {...(mayRename(openRow) ? { onRename: renameTitle } : {})} steps={end} door={door}
          field={renamingTitle && openRow ? <NameField name={openRow.title} onDone={(next) => { setRenamingTitle(false); if (next !== undefined) steps.rename(openRow.id, next); }} /> : null}
          menu={own.length ? <Menu label="More" tooltip="More" side="bottom" items={own} onOpenChange={setMenu} /> : null} />
      </>;
    }
  };
}

/** The list over the page of a narrow window: a press beside it or Escape closes it. */
function OverPage({ width, opener, onClose, children }: { width: number; opener: React.RefObject<HTMLButtonElement | null>; onClose(): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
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
  return <FloatingList ref={box} width={width}>{children}</FloatingList>;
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
