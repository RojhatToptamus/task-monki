import type { Board } from '../../../shared/contracts';
import type { HostClient } from '../hostClient';
import { isHostReconnected } from '../hostTransports';
import type { Appearance, Preferences, PreferencesCache, SavedViews } from './platform';

const sameBoards = (left: readonly Board[] | undefined, right: readonly Board[]) =>
  left !== undefined && JSON.stringify(left) === JSON.stringify(right);

/**
 * This computer's saved views and appearance, as its host keeps them for a desktop that is not
 * signed in to a hub (a signed-in person's are the hub's, `hubPreferences.ts`).
 *
 * The views come with This computer's board, which its workspace reads through its own read
 * coordinator. `host` is `raw` with that read observed: the board a read answers with is the
 * views' list, unless a later read answered first or a view was saved or deleted after the read
 * was asked, so an older read never undoes a newer change. No read of the views' own follows a
 * change: the workspace reads its board again after every change to a view and after a restart.
 * `cache` holds the last answers for the next page's first frame, before the host is there to ask.
 * `appearanceOf` keeps the appearance where that is another computer's.
 */
export function hostStores(raw: HostClient, cache?: PreferencesCache, appearanceOf: Pick<Preferences, 'read' | 'write'> = {
  read: () => raw.ops.getAppSettings(), write: (change) => raw.ops.updateAppSettings(change)
}): { host: HostClient; views: SavedViews; preferences: Preferences } {
  let issued = 0;
  // Reads asked at or before this one are older than the views' last change.
  let current = 0;
  let boards: Board[] | undefined;
  const cached = cache?.read();
  let appearance = cached?.appearance;
  const remember = () => {
    const views = boards ?? cached?.views;
    if (appearance && views) cache?.write({ appearance, views, revision: 0 });
  };
  const listeners = new Set<() => void>();
  const waiting: Array<(boards: Board[]) => void> = [];
  const take = (next: Board[]) => {
    const changed = !sameBoards(boards, next);
    boards = next;
    for (const resolve of waiting.splice(0)) resolve(next);
    if (!changed) return;
    remember();
    for (const listener of listeners) listener();
  };
  /** A change the host confirmed: it is the views now, whatever a read asked before it says. */
  const changed = (change: (views: Board[]) => Board[]) => {
    current = issued;
    take(change(boards ?? []));
  };
  const getBoardSnapshot: HostClient['ops']['getBoardSnapshot'] = async () => {
    const read = ++issued;
    const snapshot = await raw.ops.getBoardSnapshot();
    if (read > current) {
      current = read;
      take(snapshot.boards);
    }
    return snapshot;
  };
  const host: HostClient = { ...raw, ops: { ...raw.ops, getBoardSnapshot } };
  const pick = ({ theme, themePreset }: Appearance): Appearance => {
    appearance = { theme, themePreset };
    remember();
    return appearance;
  };
  return {
    host,
    views: {
      known: () => boards ?? cached?.views,
      // The board's views as last read; before the first read answers, they wait for it.
      list: () => (boards ? Promise.resolve(boards) : new Promise((resolve) => waiting.push(resolve))),
      async create(input) {
        const board = await raw.ops.createBoard(input);
        changed((views) => [board, ...views.filter((view) => view.id !== board.id)]);
        return board;
      },
      async update(input) {
        const board = await raw.ops.updateBoard(input);
        changed((views) => views.map((view) => (view.id === board.id ? board : view)));
        return board;
      },
      async delete(boardId) {
        await raw.ops.deleteBoard(boardId);
        changed((views) => views.filter((view) => view.id !== boardId));
      },
      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    },
    preferences: {
      known: () => appearance,
      read: async () => pick(await appearanceOf.read()),
      write: async (change) => pick(await appearanceOf.write(change)),
      // After a restart, everything is read again.
      onChange: (listener) => raw.onEvent((event) => {
        if (isHostReconnected(event)) listener();
      })
    }
  };
}
