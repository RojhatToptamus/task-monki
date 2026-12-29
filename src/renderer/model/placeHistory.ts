import type { AppView } from './taskView';

/**
 * A place that a person saw, as the app shows it again: a page with what is open in it, or a task over the page it was
 * opened from. What a page has not said yet (which Design it opens, once they are read) is absent.
 */
export interface Place {
  view: AppView;
  /** A saved view of the board. */
  boardId?: string;
  /** A page of Settings. */
  section?: string;
  chat?: { taskId?: string; sideChatId?: string; newBot?: string };
  designId?: string;
  task?: { hostId: string; taskId: string };
  /** The tab of the task that showed last. */
  tab?: string;
}

/** The places that a person saw, oldest first, and which one shows. It lives as long as the window. */
export interface PlaceHistory {
  places: readonly Place[];
  at: number;
}

export const NO_PLACES: PlaceHistory = { places: [], at: -1 };
const MOST = 50;

/** What makes a place another one. A task is one place on every page and tab, and a side chat belongs to its chat. */
const nameOf = (place: Place) => (place.task ? `task ${place.task.hostId} ${place.task.taskId}`
  : [place.view, place.boardId, place.section, place.chat && (place.chat.taskId ?? (place.chat.newBot ? `bot ${place.chat.newBot}` : 'new')), place.designId].join(' '));

/** Whether `next` is the same page, which only now says what it opens. */
const saysMore = (last: Place, next: Place) => !last.task && !next.task && last.view === next.view && !last.designId && Boolean(next.designId);

/** The person is at a place. Another one follows the last, and what lay ahead is gone. */
export function visit(history: PlaceHistory, place: Place): PlaceHistory {
  const last = history.places[history.at];
  if (last && (nameOf(last) === nameOf(place) || saysMore(last, place))) {
    if (JSON.stringify(last) === JSON.stringify(place)) return history;
    return { ...history, places: history.places.map((seen, index) => (index === history.at ? place : seen)) };
  }
  const places = [...history.places.slice(0, history.at + 1), place].slice(-MOST);
  return { places, at: places.length - 1 };
}

/** The nearest place before (-1) or after (1) this one that is still there. */
export function step(history: PlaceHistory, by: -1 | 1, there: (place: Place) => boolean): { history: PlaceHistory; place: Place } | undefined {
  const now = history.places[history.at];
  for (let at = history.at + by; ; at += by) {
    const place = history.places[at];
    if (!place) return undefined;
    // Two places can become one once what lay between them is gone.
    if (there(place) && !(now && nameOf(now) === nameOf(place))) return { history: { ...history, at }, place };
  }
}
