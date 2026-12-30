import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { focusedPanelWidth, persistFocusedPanelWidth } from '../model/workspaceLayout';
import { changeWithMotion, type ExpandMotion } from './expandMotion';
import { PanelResizeHandle } from './resizeHandle';
import { piece } from './piece';
import { usePresenceProps } from './presence';
import { Level } from './Section';

/** A panel opens with so much of the room, until the person makes it another width. */
const PANEL_SHARE = 0.4;
const PANEL_MIN_WIDTH = 320;
const PANEL_MAX_WIDTH = 560;
/** The rail, the ground between two sheets, and the one at the edge of the window. */
const SHELL_CHROME_WIDTH = 72 + 8 + 8;

/** How a sheet beside the page stands in this window. */
export interface SheetLayout {
  docked: boolean;
  width: number;
  /** The width of the page and the sheet together. */
  room: number;
  /** The narrowest and the widest the person can make it in this window, and what it is until they do. */
  minWidth: number;
  maxWidth: number;
  usual: number;
  setWidth(width: number): void;
}

/** A width that the person chose is theirs and persists. A narrow window lends the sheet less without changing it. */
function useSheetLayout(panel: 'task-side-panel' | 'task-work', least: number, most: number, page: number, share: number): SheetLayout {
  const [chosen, setChosen] = useState(() => focusedPanelWidth(panel, 0, 0, Infinity));
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const room = viewport - SHELL_CHROME_WIDTH;
  const maxWidth = Math.max(least, Math.min(most, room - page));
  const within = (width: number) => Math.min(Math.max(least, width), maxWidth);
  const usual = within(Math.round(room * share));
  return {
    room, docked: room - page >= least, width: within(chosen || usual), minWidth: least, maxWidth, usual,
    setWidth: (next) => {
      setChosen(next);
      persistFocusedPanelWidth(panel, next);
    }
  };
}

/**
 * Where an assistant panel sits (DESIGN.md §9.1): its own sheet beside the page, narrowing toward its minimum before the page
 * drops below `minContentWidth`, and floating over the page only when even that does not fit.
 */
export const useTaskSidePanelLayout = (minContentWidth: number): SheetLayout => useSheetLayout('task-side-panel', PANEL_MIN_WIDTH, PANEL_MAX_WIDTH, minContentWidth, PANEL_SHARE);

/** Where the work of a task sits: beside its chat with a little more than half of the window, and over the chat where the two do not fit. */
export const useWorkLayout = (): SheetLayout => useSheetLayout('task-work', 440, Infinity, 440, 0.53);

/** The sheet grows over the page like a drawer pulled further out, and folds back the same way. */
const SHEET_MOTION: ExpandMotion = { duration: '--motion-slow', easing: '--ease-drawer', scale: true };

/**
 * Whether the side sheet is expanded over the page. There is one side sheet on
 * screen at a time, and the conversation inside it can be portalled from
 * elsewhere in the tree (the Preview agent), so the state lives beside the
 * sheet rather than in a context. Closing the panel ends the expansion.
 */
let sheetElement: HTMLElement | null = null;
let sheetState: { expanded: boolean; available: boolean } = { expanded: false, available: false };
const sheetListeners = new Set<() => void>();

function setSheetState(next: typeof sheetState): void {
  if (next.expanded === sheetState.expanded && next.available === sheetState.available) return;
  sheetState = next;
  sheetListeners.forEach((listener) => listener());
}

function subscribeSheet(listener: () => void): () => void {
  sheetListeners.add(listener);
  return () => sheetListeners.delete(listener);
}

const readSheet = () => sheetState;

function attachSheet(element: HTMLElement | null): void {
  if (element) {
    sheetElement = element;
    setSheetState({ ...sheetState, available: true });
  } else {
    sheetElement = null;
    setSheetState({ expanded: false, available: false });
  }
}

function useSideSheetState() {
  return useSyncExternalStore(subscribeSheet, readSheet, readSheet);
}

/** For the panel's own head: whether it can expand, whether it is, and the change. */
export function useSideSheetExpansion(): {
  available: boolean;
  expanded: boolean;
  /** `animate` is false for a keyboard action, which is instant. */
  setExpanded(expanded: boolean, animate: boolean): void;
} {
  const { available, expanded } = useSideSheetState();
  return {
    available,
    expanded,
    setExpanded: (next, animate) => {
      if (next === sheetState.expanded || !sheetElement) return;
      changeWithMotion(animate ? sheetElement : undefined, () => setSheetState({ ...sheetState, expanded: next }), SHEET_MOTION);
    }
  };
}

/** Changes how much of the window a sheet takes. A press moves it; a key does not. */
export const resizeSheet = (sheet: HTMLElement | null, change: () => void, animate: boolean): void => changeWithMotion(animate ? sheet : undefined, change, SHEET_MOTION);

/**
 * The docked sheet beside the page, with its resize handle on the shared edge.
 * The panel inside is the landmark, so the sheet itself is a plain box.
 * Expanded, it covers the page as well as its own place; a stand-in keeps the
 * page's width, so nothing under it reflows and collapsing finds it as it was.
 * One that `covers` the page by its owner's word, not by its own head, has `ref`. Where the window has no room
 * for both (`docked` is false), it covers the page, which keeps the whole width.
 */
export function DockedPane({ ref, layout, covers, label, children }: {
  ref?: RefObject<HTMLDivElement | null>;
  layout: SheetLayout;
  covers?: boolean;
  label: string;
  children: ReactNode;
}) {
  const shared = useSideSheetState();
  const { docked, width, minWidth, maxWidth, usual, setWidth } = layout;
  const expanded = covers ?? shared.expanded;
  const presence = usePresenceProps();
  return (
    <>
      {expanded && docked ? <div className="p-side-sheet__room" style={{ flexBasis: width }} aria-hidden="true" /> : null}
      <div ref={covers === undefined ? attachSheet : ref} {...presence} className="p-side-sheet" data-expanded={expanded ? '' : undefined} style={{ flexBasis: width }}>
        {expanded ? null : (
          <PanelResizeHandle
            className="p-side-sheet__resize"
            label={`Resize ${label}`}
            value={width}
            min={minWidth}
            max={maxWidth}
            defaultValue={usual}
            direction={-1}
            onChange={setWidth}
          />
        )}
        {children}
      </div>
    </>
  );
}

/** A panel in the place of the page, while the sheet beside it stays: a question stands next to what it is about. */
export function CoveringPane({ children }: { children: ReactNode }) {
  return <div className="p-side-sheet p-side-sheet--floating" data-expanded="">{children}</div>;
}

/** The same panel over the page when the window is too narrow to dock it; expanded, it covers the page. */
export function FloatingPane({ children }: { children: ReactNode }) {
  const { expanded } = useSideSheetState();
  const presence = usePresenceProps();
  return (
    <div ref={attachSheet} {...presence} className="p-side-sheet p-side-sheet--floating" data-expanded={expanded ? '' : undefined}>
      {children}
    </div>
  );
}

/** The name of the page that a sheet covers, as `TitleRow` has it. */
export interface SheetName { title: string; ref?: Ref<HTMLHeadingElement>; field?: ReactNode; onRename?: () => void }

/** The head of a panel beside a page or over it: its name, or in its place a choice of what it shows, and at its end the buttons that change the panel. It is as high as the page's tabs, so their lines meet. Over the page it has the `name` of the page before that choice. */
export function PanelHead({ title, id, name, views, children }: { title?: ReactNode; id?: string; name?: SheetName | undefined; views?: ReactNode; children?: ReactNode }) {
  return <header className="p-panelhead p-states">{name?.field ? <div className="p-panelhead__field">{name.field}</div>
    : name ? <h1 ref={name.ref} className="p-panelhead__name" title={name.title} tabIndex={name.ref ? -1 : undefined} onDoubleClick={name.onRename}>{name.title}</h1> : null}{views ? <div className="p-panelhead__views">{views}</div> : <h2 id={id}>{title}</h2>}<span className="p-panelhead__actions">{children}</span></header>;
}

/**
 * Another area of the window: its name with the buttons that change it, its content, and a foot that stays. One that `fills` is
 * filled by its content, which scrolls by itself, as a chat does, and without a `title` the page's own bar names it (`label`),
 * or `views` stand in its head: a choice of what it shows. While it covers the page, the `name` of the page stands before them.
 * `DockedPane` puts it beside the page, and `FloatingPane` over a page that has no room.
 */
export function Pane({ ref, title, label, name, views, panel, headed, steps, notice, foot, fills, onKeyDown, children, ...takes }: {
  ref?: Ref<HTMLElement>;
  title?: ReactNode;
  label?: string;
  name?: SheetName | undefined;
  views?: ReactNode;
  /** The ids of its content and of the view that shows it. */
  panel?: { id: string; tab: string };
  /** Its first sections are its headings. */
  headed?: boolean;
  steps?: ReactNode;
  /** What the person must know about all of it. */
  notice?: ReactNode;
  foot?: ReactNode;
  fills?: boolean;
  onKeyDown?(event: KeyboardEvent<HTMLElement>): void;
  children: ReactNode;
} & Pick<HTMLAttributes<HTMLElement>, 'id' | 'onPaste' | 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>) {
  // If the step that chose another view went away with the last one, the view takes the focus.
  const tab = panel?.tab;
  const last = useRef(tab);
  useLayoutEffect(() => {
    if (last.current === tab) return;
    last.current = tab;
    if (tab && (!document.activeElement || document.activeElement === document.body)) document.getElementById(tab)?.focus({ preventScroll: true });
  }, [tab]);
  const body = panel ? { id: panel.id, role: 'tabpanel', 'aria-labelledby': panel.tab, 'data-views': '' } : {};
  return (
    <aside {...takes} ref={ref} className="p-pane" {...(fills && !panel ? piece('side-chat') : {})} aria-label={label ?? (typeof title === 'string' ? title : undefined)} tabIndex={ref ? -1 : undefined} onKeyDown={onKeyDown}>
      {title || views ? <PanelHead title={title} name={name} views={views}>{steps}</PanelHead> : null}
      <div className="p-pane__notice">{notice}</div>
      {/* Each view opens at its top. */}
      {fills && !panel ? children : <div key={tab} className="p-pane__body" data-fills={fills || undefined} {...body}>{fills ? children : <Level.Provider value={headed ? 2 : 3}>{children}</Level.Provider>}</div>}
      {foot ? <div className="p-pane__foot">{foot}</div> : null}
    </aside>
  );
}

/** Holds the place of a pane that another part of the page fills, and has no box itself. */
export function PaneSlot({ ref }: { ref: Ref<HTMLDivElement> }) {
  return <div ref={ref} className="p-side-sheet__slot" />;
}
