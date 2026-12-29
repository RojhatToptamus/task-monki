import { memo, useEffect, useMemo, useRef, useState, type ComponentProps, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { chatGroups, heldGroups, mayRename, needsWords, NEEDS_YOU, PINNED, rowWord, type ChatGroup, type ChatOrder, type ChatRow } from '../../model/chat/chatList';
import type { ListView } from '../../model/workspaceLayout';
import { IconButton } from '../../parts/IconButton';
import { Button } from '../../parts/Button';
import { ContextMenu, Menu, type MenuItem } from '../../parts/Menu';
import { Icon } from '../../parts/Icon';
import { List } from '../../parts/List';
import { Presence } from '../../parts/presence';
import { Notice } from '../../parts/Notice';
import { Row } from '../../parts/Row';
import { SearchField } from '../../parts/SearchField';
import { SideGroup, SideList } from '../../parts/SideList';
import { Bone, Skeleton } from '../../parts/Skeleton';
import { State } from '../../parts/State';
import { Text } from '../../parts/Text';
import { IS_MAC } from '../../parts/shortcut';
import { heldSections, sectionIds, type BotSection } from '../../model/bot/botList';
import { BotRows, type BotRowEvents, type RowModels } from '../bot/BotRows';
import { NameField } from './NameField';
import { useFound } from './useChatList';
import type { ListHost, ListSteps, ListWords } from './useListSteps';
import { Empty } from '../../parts/Empty';
import { piece, pieces } from '../../parts/piece';

const ORDERS: ReadonlyArray<{ order: ChatOrder; label: string }> = [{ order: 'TIME', label: 'By time' }, { order: 'REPOSITORY', label: 'By project' }];
/** So far the pointer moves before a press on a pinned row is a drag. */
const DRAG_FROM = 4;

/** The bots over the chats, with what stands under them. */
export interface ListLead {
  sections: readonly BotSection[];
  /** The tasks that stand under a bot, and in no group. */
  led: ReadonlySet<string>;
  shown: ReadonlySet<string>;
  /** The task whose question the open page asks. */
  asked: string | undefined;
  now: number;
  models: RowModels;
  events: Omit<BotRowEvents, 'menu'>;
}

/** What the list and the page around it both know of the rows that the person is at. */
export interface ListPlaceState {
  chosen: ReadonlySet<string>;
  onChosen(ids: ReadonlySet<string>): void;
  renaming: string | undefined;
  onRenaming(id: string | undefined): void;
  archive: boolean;
  onArchive(shown: boolean): void;
  /** One of the list's menus opened, or the last one closed. */
  onMenu(open: boolean): void;
}

/**
 * Every chat, or every Design: those that need the person, the pinned ones, and the rest. While the
 * pointer or the keys are on the list no row changes its place, except by the person's own step.
 */
export function ChatList({ steps, host, words, open, sideChatId, view, onView, at, lead, error, note }: {
  steps: ListSteps;
  host: ListHost;
  words: ListWords;
  open: string | undefined;
  sideChatId?: string;
  view: ListView;
  onView(change: Partial<ListView>): void;
  at: ListPlaceState;
  lead?: ListLead | undefined;
  /** Why the list could not be read. */
  error?: string;
  /** One line above the rows, such as that a computer is away. */
  note?: string;
}) {
  const root = useRef<HTMLElement>(null);
  const [pointer, setPointer] = useState(false);
  const [keys, setKeys] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; rows: readonly ChatRow[] }>();
  const [rowMenu, setRowMenu] = useState(false);
  const [stop, setStop] = useState<string>();
  const anchor = useRef<string | undefined>(undefined);
  const today = useToday();
  const led = lead?.led;
  const live = useMemo(() => steps.rows?.filter((row) => !row.archived && !led?.has(row.id)) ?? [], [steps.rows, led]);
  const next = useMemo(() => chatGroups(live, { order: view.order, ...(open ? { open } : {}), now: today }), [live, open, today, view.order]);
  const isHeld = pointer || keys || rowMenu || Boolean(menu);
  const groups = useHeld(next, isHeld, `${steps.moved} ${view.order}`, open);
  const sections = useHeldSections(lead?.sections ?? NO_SECTIONS, isHeld);
  const latestLead = useRef(lead);
  latestLead.current = lead;
  const drag = useDrag(steps);
  const shown = groups.filter((group) => !view.folded.includes(group.label)).flatMap((group) => group.rows);
  const archived = useMemo(() => steps.rows?.filter((row) => row.archived) ?? [], [steps.rows]);
  const chosen = shown.filter((row) => at.chosen.has(row.id));
  const rowOf = (id: string) => steps.rows?.find((row) => row.id === id);
  /** A step on a row that was chosen with others is for all of them. */
  const rowsAt = (id: string): readonly ChatRow[] => {
    if (at.chosen.has(id) && chosen.length > 1) return chosen;
    const row = rowOf(id);
    return row ? [row] : [];
  };
  const focus = (id: string | undefined) => id && root.current?.querySelector<HTMLElement>(`[data-row="${id}"]`)?.focus();
  const between = (from: string, to: string) => {
    const ids = shown.map((row) => row.id);
    const [first, last] = [ids.indexOf(from), ids.indexOf(to)].sort((left, right) => left - right) as [number, number];
    return new Set(first < 0 ? [to] : ids.slice(first, last + 1));
  };
  const latest = useRef({} as RowEvents);
  latest.current = {
    press: (id, event) => {
      if (event.shiftKey) at.onChosen(between(anchor.current ?? open ?? id, id));
      else if (IS_MAC ? event.metaKey : event.ctrlKey) {
        const ids = new Set(at.chosen);
        if (!ids.delete(id)) ids.add(id);
        anchor.current = id;
        at.onChosen(ids);
      } else {
        anchor.current = id;
        at.onChosen(new Set());
        host.open(id);
      }
    },
    side: (id, sideId) => host.open(id, sideId),
    rename: (id) => { if (mayRename(rowOf(id))) at.onRenaming(id); },
    named: (id, name) => {
      at.onRenaming(undefined);
      if (name !== undefined) steps.rename(id, name);
      requestAnimationFrame(() => focus(id));
    },
    items: (id) => steps.items(rowsAt(id), at.onRenaming),
    menu: setRowMenu,
    context: (id, event) => {
      const rows = rowsAt(id);
      if (!steps.items(rows, at.onRenaming).length) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      // From the keyboard it opens at the row, not at a corner of the window.
      setMenu({ x: event.clientX || box.left + 12, y: event.clientY || box.bottom, rows });
    },
    drag: drag.start
  };
  const menuOpen = rowMenu || Boolean(menu);
  const { onMenu } = at;
  useEffect(() => { onMenu(menuOpen); }, [menuOpen, onMenu]);
  const [events] = useState<RowEvents>(() => ({
    press: (...given) => latest.current.press(...given), side: (...given) => latest.current.side(...given), rename: (...given) => latest.current.rename(...given),
    named: (...given) => latest.current.named(...given), items: (...given) => latest.current.items(...given), menu: (...given) => latest.current.menu(...given),
    context: (...given) => latest.current.context(...given), drag: (...given) => latest.current.drag(...given)
  }));

  const onKeyDown = (event: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    const id = active?.dataset.row;
    if (event.key === 'Escape' && at.chosen.size) {
      event.stopPropagation();
      at.onChosen(new Set());
      return;
    }
    if (!id || event.defaultPrevented) return;
    if ((IS_MAC ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      at.onChosen(new Set(shown.map((row) => row.id)));
      return;
    }
    const to = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    if (to === undefined || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    if (event.altKey) {
      const pinned = groups.find((group) => group.label === PINNED)?.rows.map((row) => row.id) ?? [];
      const place = pinned.indexOf(id);
      const target = place + to;
      if (place < 0 || !(target in pinned)) return;
      void steps.move(id, to < 0 ? pinned[target] : pinned[target + 1]);
      requestAnimationFrame(() => focus(id));
      return;
    }
    const rows = [...root.current!.querySelectorAll<HTMLElement>(pieces('list-row'))];
    const place = rows.indexOf(active!);
    const target = rows[to === -Infinity ? 0 : to === Infinity ? rows.length - 1 : (place + to + rows.length) % rows.length];
    target?.focus();
    if (event.shiftKey && target?.dataset.row) at.onChosen(between(anchor.current ?? id, target.dataset.row));
    else anchor.current = target?.dataset.row;
  };

  // The row that the keys were on left the list: the one that took its place goes on.
  const keysAt = useRef<number>(undefined);
  const place = shown.findIndex((row) => row.id === stop);
  useEffect(() => {
    if (keys && place >= 0) keysAt.current = place;
    else if (keysAt.current !== undefined && place < 0 && document.activeElement === document.body) {
      focus(shown[Math.min(keysAt.current, shown.length - 1)]?.id);
      keysAt.current = undefined;
    }
  });

  const first = groups.find((group) => group.label !== NEEDS_YOU && group.label !== PINNED);
  const ids = [...sectionIds(sections), ...shown.map((row) => row.id)];
  const tab = stop && ids.includes(stop) ? stop : open && ids.includes(open) ? open : ids[0];
  const [botEvents] = useState<BotRowEvents>(() => ({
    open: (id) => latestLead.current!.events.open(id), turn: (...given) => latestLead.current!.events.turn(...given), items: (...given) => latestLead.current!.events.items(...given),
    opened: (row) => latestLead.current!.events.opened(row), goOn: (bot) => latestLead.current!.events.goOn(bot), menu: setRowMenu
  }));
  const on = {
    onKeyDown, onPointerEnter: () => setPointer(true), onPointerLeave: () => setPointer(false),
    onFocus: (event: FocusEvent) => {
      const row = (event.target as HTMLElement).dataset.row;
      if (row) setStop(row);
      setKeys((event.target as HTMLElement).matches(':focus-visible'));
    },
    onBlur: () => setKeys(false)
  };
  const atPointer = <Presence>{menu ? <ContextMenu label={`Steps for ${menu.rows.length === 1 ? menu.rows[0]!.title : `${menu.rows.length} ${words.many}`}`} position={menu} items={steps.items(menu.rows, at.onRenaming)} onClose={() => setMenu(undefined)} /> : null}</Presence>;
  if (at.archive) return <><Archived root={root} on={on} rows={archived} open={open} host={host} words={words} events={events} onBack={() => at.onArchive(false)} />{atPointer}</>;
  return (
    <SideList ref={root} label={title(words.many)} on={on} scroller={drag.scroller} busy={!steps.rows && !error}
      foot={chosen.length > 1 ? (
        <List><Row name={<Text live>{chosen.length} chosen</Text>} steps={<>
          <Menu label={`Steps for ${chosen.length} ${words.many}`} tooltip="More" side="top" align="end" onOpenChange={setRowMenu} items={steps.items(chosen, at.onRenaming)} />
          <IconButton icon="close" label="Choose none" onPress={() => at.onChosen(new Set())} />
        </>} /></List>
      ) : archived.length ? <List><Row name="Archived" onPress={() => at.onArchive(true)} /></List> : null}>
      {error ? <Notice action={<Button onPress={() => void host.refresh()}>Try again</Button>}>{error}</Notice> : null}
      {note ? <List><Row whole name={<Text role="note">{note}</Text>} /></List> : null}
      {steps.rows || error ? null : <Skeleton><List>{[0, 1, 2, 3, 4, 5].map((index) => <Row key={index} name={<Bone size={index % 2 ? 'short' : 'medium'} />} />)}</List></Skeleton>}
      {lead && steps.rows ? <BotRows sections={sections} open={open} stop={tab} now={lead.now} shown={lead.shown} models={lead.models} events={botEvents} /> : null}
      {steps.rows && !live.length && !sections.length && !error ? <Empty size="sm">No {words.many} yet</Empty> : null}
      {groups.map((group) => {
        const folded = view.folded.includes(group.label);
        const rows = group.label === PINNED ? drag.order(group.rows) : group.rows;
        return (
          <SideGroup key={group.label} name={group.label} open={!folded} onOpen={() => onView({ folded: folded ? view.folded.filter((label) => label !== group.label) : [...view.folded, group.label] })}
            steps={group === first ? (
              <Menu label={`Group ${words.many}`} tooltip="Group" icon="view" selection="single" side="bottom" onOpenChange={setRowMenu}
                items={ORDERS.map(({ order, label }) => ({ id: order, label, pressed: view.order === order, onSelect: () => onView({ order }) }))} />
            ) : null}>
            <List>{rows.map((row) => (
              <Place key={row.id} row={row} open={row.id === open} sideChatId={row.id === open ? sideChatId : undefined} asks={group.label === NEEDS_YOU} stop={row.id === tab}
                chosen={at.chosen.has(row.id)} renaming={row.id === at.renaming} dragged={row.id === drag.id} pinned={group.label === PINNED} events={events} />
            ))}</List>
          </SideGroup>
        );
      })}
      {atPointer}
    </SideList>
  );
}

/** Those put away, with a search in their names and words. Opening one shows it; writing in it brings it back. */
function Archived({ root, on, rows, open, host, words, events, onBack }: {
  root: RefObject<HTMLElement | null>;
  on: ComponentProps<typeof SideList>['on'];
  rows: readonly ChatRow[];
  open: string | undefined;
  host: ListHost;
  words: ListWords;
  events: RowEvents;
  onBack(): void;
}) {
  const [query, setQuery] = useState('');
  const found = useFound(query.trim(), async (wanted) => (wanted ? host.search(wanted) : []));
  // Until the first answer the rows stand as they are, so typing never empties the list for a moment.
  const shown = useMemo(() => (query.trim() && found?.query ? rows.filter((row) => found.found.includes(row.id)) : rows), [found, query, rows]);
  return (
    <SideList ref={root} label={title(words.many)} on={on} foot={null} head={<>
      <List><Row lead={<Icon name="chevron-left" size={13} />} name="Archived" press={{ autoFocus: true }} onPress={onBack} /></List>
      <SearchField label={`Search archived ${words.many}`} value={query} onChange={setQuery} />
    </>}>
      {shown.length ? (
        <List>{shown.map((row, index) => (
          <Place key={row.id} row={row} open={row.id === open} sideChatId={undefined} asks={false} stop={index === 0} chosen={false} renaming={false} dragged={false} pinned={false} events={events} />
        ))}</List>
      ) : <Empty size="sm">{query.trim() ? 'Nothing found' : 'Nothing is archived'}</Empty>}
    </SideList>
  );
}

interface RowEvents {
  press(id: string, event: MouseEvent): void;
  side(id: string, sideId: string): void;
  rename(id: string): void;
  named(id: string, name: string | undefined): void;
  items(id: string): MenuItem[];
  menu(open: boolean): void;
  context(id: string, event: MouseEvent<HTMLElement>): void;
  drag(id: string, event: ReactPointerEvent<HTMLElement>): void;
}

/** One row. Its menu is made only when the pointer or the focus comes to it, so a list of thousands stays light. */
const Place = memo(function Place({ row, open, sideChatId, asks, stop, chosen, renaming, dragged, pinned, events }: {
  row: ChatRow;
  open: boolean;
  sideChatId: string | undefined;
  /** In the group of those that need the person, a second line says what for. */
  asks: boolean;
  /** Where the Tab key comes to the list. */
  stop: boolean;
  chosen: boolean;
  renaming: boolean;
  dragged: boolean;
  pinned: boolean;
  events: RowEvents;
}) {
  const [near, setNear] = useState(false);
  const [menu, setMenu] = useState(false);
  const [long, setLong] = useState(false);
  const needs = asks && row.needs !== 'FAILED' ? needsWords(row) ?? rowWord(row, false)?.text ?? 'Answered' : undefined;
  const word = needs ? undefined : rowWord(row, open);
  const items = near || menu ? events.items(row.id) : [];
  const sides = row.sides.filter((side) => side.state !== 'QUIET' || side.unread || side.chatId === sideChatId);
  const come = (event: { currentTarget: HTMLElement }) => {
    setNear(true);
    const name = event.currentTarget.querySelector<HTMLElement>(pieces('list-name'));
    setLong(Boolean(name && name.scrollWidth > name.clientWidth));
  };
  return <>
    <Row name={word?.tone === 'new' ? <Text>{row.title}</Text> : row.title} tip={long ? row.title : undefined} chosen={chosen} lifted={dragged} current={open}
      note={needs ? <Text role="note" lines={1} {...(row.state === 'NEEDS_PERSON' ? { tone: 'waiting' } : {})}>{needs}</Text> : null}
      end={word && !items.length ? <State {...(word.tone === 'blocked' ? { tone: 'failed' } : word.tone === 'waiting' || word.tone === 'new' ? { tone: word.tone === 'new' ? 'soft' : 'waiting' } : {})}>{word.text}</State> : null}
      steps={items.length ? (
        <Menu label={`Steps for ${row.title}`} side="bottom" align="start" items={items} onOpenChange={(shown) => { setMenu(shown); events.menu(shown); }} />
      ) : null}
      field={renaming ? <NameField name={row.title} onDone={(next) => events.named(row.id, next)} /> : null}
      and={{ ...piece('list-row'), 'data-row': row.id }} press={{ tabIndex: stop ? 0 : -1, 'aria-current': open ? 'page' : undefined, onDoubleClick: () => events.rename(row.id), ...(pinned ? { onPointerDown: (event) => events.drag(row.id, event) } : {}) }}
      on={{ onPointerEnter: come, onPointerLeave: () => setNear(false), onFocus: come, onBlur: () => setNear(false), onContextMenu: (event) => events.context(row.id, event) }}
      onPress={(_press, event) => events.press(row.id, event)} />
    {sides.map((side) => (
      <Row key={side.chatId} inner name={side.title} current={side.chatId === sideChatId} and={piece('list-row')} press={{ tabIndex: -1 }} onPress={() => events.side(row.id, side.chatId)}
        end={side.state === 'QUIET' ? side.unread ? <State tone="soft">New</State> : null
          : <State {...(side.state === 'NEEDS_PERSON' ? { tone: 'waiting' } : {})}>{side.state === 'NEEDS_PERSON' ? 'Asks' : side.state === 'WAITING' ? 'Waiting' : 'Working'}</State>} />
    ))}
  </>;
});

/** The groups that stand on the screen: held as they are while the person is on the list, new with each of their own steps (`moved`). */
function useHeld(next: ChatGroup[], held: boolean, moved: string, open: string | undefined): readonly ChatGroup[] {
  const shown = useRef({ groups: next, moved });
  shown.current = { groups: held && shown.current.moved === moved ? heldGroups(shown.current.groups, next, open) : next, moved };
  return shown.current.groups;
}

const NO_SECTIONS: readonly BotSection[] = [];

/** The same for the rows under the bots. */
function useHeldSections(next: readonly BotSection[], held: boolean): readonly BotSection[] {
  const shown = useRef(next);
  shown.current = held ? heldSections(shown.current, next) : next;
  return shown.current;
}

/** The order of the pinned rows under the pointer. The row that it holds goes to where it is, and stays when it lets go. */
function useDrag(steps: ListSteps) {
  const [dragging, setDragging] = useState<{ id: string; ids: readonly string[] }>();
  const scroller = useRef<HTMLDivElement>(null);
  const latest = useRef(steps);
  latest.current = steps;
  const end = useRef<() => void>(undefined);
  useEffect(() => () => end.current?.(), []);
  const start = (id: string, down: ReactPointerEvent<HTMLElement>) => {
    if (down.button !== 0 || down.shiftKey || down.metaKey || down.ctrlKey) return;
    const list = down.currentTarget.closest('ul');
    if (!list) return;
    const from = down.clientY;
    let ids: string[] | undefined;
    const rows = () => [...list.querySelectorAll<HTMLElement>('[data-row]')];
    const move = (event: PointerEvent) => {
      if (!ids && Math.abs(event.clientY - from) < DRAG_FROM) return;
      ids ??= rows().map((row) => row.dataset.row!);
      const others = rows().filter((row) => row.dataset.row !== id);
      const before = others.find((row) => {
        const box = row.getBoundingClientRect();
        return event.clientY < box.top + box.height / 2;
      })?.dataset.row;
      const rest = ids.filter((other) => other !== id);
      const place = before ? rest.indexOf(before) : rest.length;
      ids = [...rest.slice(0, place), id, ...rest.slice(place)];
      setDragging({ id, ids });
    };
    const stop = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', drop);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('keydown', key, true);
      end.current = undefined;
    };
    const cancel = () => {
      stop();
      setDragging(undefined);
    };
    const drop = () => {
      stop();
      if (!ids) return;
      // The click that ends a drag opens nothing.
      const swallow = (event: Event) => event.stopPropagation();
      document.addEventListener('click', swallow, true);
      window.setTimeout(() => document.removeEventListener('click', swallow, true), 0);
      void latest.current.move(id, ids[ids.indexOf(id) + 1]).finally(() => setDragging(undefined));
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !ids) return;
      event.stopPropagation();
      cancel();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', drop);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key, true);
    end.current = stop;
  };
  return {
    scroller, start, id: dragging?.id,
    order: (rows: readonly ChatRow[]) => (dragging ? [...rows].sort((left, right) => dragging.ids.indexOf(left.id) - dragging.ids.indexOf(right.id)) : rows)
  };
}

/** The day, looked at again when the person comes back to the window. */
function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const look = () => setToday((known) => (known.toDateString() === new Date().toDateString() ? known : new Date()));
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);
  return today;
}

function title(word: string): string {
  return word.slice(0, 1).toUpperCase() + word.slice(1);
}
