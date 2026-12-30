import type { ChatOrder } from './chat/chatList';

/** The pages with a list beside their chat. */
export type ListPlace = 'chats' | 'designs';
export type FocusedPanel =
  | 'task-side-panel'
  | 'task-work'
  | 'design-conversation'
  | 'preview-agent';
const PANELS: readonly string[] = ['task-side-panel', 'task-work', 'design-conversation', 'preview-agent'] satisfies FocusedPanel[];
export type SavedDesignLayout = 'chat' | 'split' | 'canvas';

/** How the person keeps a list: what its rest is grouped by, the groups that are folded, its width, and whether it is closed. */
export interface ListView {
  order: ChatOrder;
  folded: readonly string[];
  width: number;
  closed: boolean;
}

export const LIST_WIDTH = { least: 240, usual: 288, most: 420 } as const;

interface WorkspaceLayoutPreferences {
  version: 1;
  lists: Partial<Record<ListPlace, ListView>>;
  panelWidths: Partial<Record<FocusedPanel, number>>;
  designLayout?: SavedDesignLayout;
  /** Whether the docked Preview agent panel is open. */
  previewAgentOpen?: boolean;
  /** The person wants no bot, so the app opens on their tasks. */
  opensOnTasks?: boolean;
}

interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const LAYOUT_PREFERENCES_KEY = 'task-monki.workspace-layout.v1';

function browserStorage(): LayoutStorage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}

function readList(value: unknown): ListView {
  const { order, folded, width, closed } = (value ?? {}) as Partial<ListView>;
  return {
    order: order === 'REPOSITORY' ? 'REPOSITORY' : 'TIME',
    folded: Array.isArray(folded) ? folded.filter((label) => typeof label === 'string') : [],
    width: typeof width === 'number' && Number.isFinite(width) ? Math.min(LIST_WIDTH.most, Math.max(LIST_WIDTH.least, width)) : LIST_WIDTH.usual,
    closed: closed === true
  };
}

function readPreferences(storage: LayoutStorage | undefined): WorkspaceLayoutPreferences {
  let parsed: Partial<WorkspaceLayoutPreferences> = {};
  try {
    const stored = JSON.parse(storage?.getItem(LAYOUT_PREFERENCES_KEY) ?? '') as Partial<WorkspaceLayoutPreferences>;
    if (stored.version === 1) parsed = stored;
  } catch {
    // Nothing was kept, or it cannot be read: the page stands as it does for a new person.
  }
  return {
    version: 1,
    lists: { chats: readList(parsed.lists?.chats), designs: readList(parsed.lists?.designs) },
    panelWidths: Object.fromEntries(Object.entries(parsed.panelWidths ?? {})
      .filter(([panel, width]) => PANELS.includes(panel) && typeof width === 'number' && Number.isFinite(width))),
    ...(['chat', 'split', 'canvas'].includes(parsed.designLayout ?? '') ? { designLayout: parsed.designLayout as SavedDesignLayout } : {}),
    ...(typeof parsed.previewAgentOpen === 'boolean' ? { previewAgentOpen: parsed.previewAgentOpen } : {}),
    ...(parsed.opensOnTasks === true ? { opensOnTasks: true } : {})
  };
}

export function savedListView(place: ListPlace, storage: LayoutStorage | undefined = browserStorage()): ListView {
  return readPreferences(storage).lists[place]!;
}

export function persistListView(place: ListPlace, view: ListView, storage: LayoutStorage | undefined = browserStorage()): void {
  if (!storage) return;
  const current = readPreferences(storage);
  storage.setItem(LAYOUT_PREFERENCES_KEY, JSON.stringify({ ...current, lists: { ...current.lists, [place]: view } } satisfies WorkspaceLayoutPreferences));
}

export function focusedPanelWidth(
  panel: FocusedPanel,
  fallback: number,
  min: number,
  max: number,
  storage: LayoutStorage | undefined = browserStorage()
): number {
  const width = readPreferences(storage).panelWidths[panel] ?? fallback;
  return Math.min(max, Math.max(min, width));
}

export function persistFocusedPanelWidth(
  panel: FocusedPanel,
  width: number,
  storage: LayoutStorage | undefined = browserStorage()
): void {
  if (!storage || !Number.isFinite(width)) return;
  const current = readPreferences(storage);
  storage.setItem(LAYOUT_PREFERENCES_KEY, JSON.stringify({
    ...current,
    panelWidths: { ...current.panelWidths, [panel]: width }
  } satisfies WorkspaceLayoutPreferences));
}

export function savedDesignLayout(
  storage: LayoutStorage | undefined = browserStorage()
): SavedDesignLayout {
  return readPreferences(storage).designLayout ?? 'split';
}

export function persistDesignLayout(
  layout: SavedDesignLayout,
  storage: LayoutStorage | undefined = browserStorage()
): void {
  if (!storage) return;
  const current = readPreferences(storage);
  storage.setItem(LAYOUT_PREFERENCES_KEY, JSON.stringify({
    ...current,
    designLayout: layout
  } satisfies WorkspaceLayoutPreferences));
}

/** Whether the app opens on its chats, where the bot is. Until its host has said that there is none, it does. */
export function opensOnChats(storage: LayoutStorage | undefined = browserStorage()): boolean {
  return !readPreferences(storage).opensOnTasks;
}

export function persistOpensOnChats(opens: boolean, storage: LayoutStorage | undefined = browserStorage()): void {
  if (!storage || opens === opensOnChats(storage)) return;
  storage.setItem(LAYOUT_PREFERENCES_KEY, JSON.stringify({ ...readPreferences(storage), opensOnTasks: !opens } satisfies WorkspaceLayoutPreferences));
}

export function previewAgentOpen(storage: LayoutStorage | undefined = browserStorage()): boolean {
  return readPreferences(storage).previewAgentOpen ?? false;
}

export function persistPreviewAgentOpen(
  open: boolean,
  storage: LayoutStorage | undefined = browserStorage()
): void {
  if (!storage) return;
  const current = readPreferences(storage);
  storage.setItem(LAYOUT_PREFERENCES_KEY, JSON.stringify({
    ...current,
    previewAgentOpen: open
  } satisfies WorkspaceLayoutPreferences));
}
