import type { PersonPreferences } from '../../shared/personPreferences';
import type { HubClient, HubSignal } from './hubClient';
import type { Preferences, PreferencesCache, SavedViews } from './platform/platform';

/** A signed-in person's saved views and appearance at their hub, and the session's signals they follow. */
export interface HubStores {
  views: SavedViews;
  preferences: Preferences;
  /** Each signal of the person's session with the hub: a change on any client of theirs, or the connection back. */
  signal(signal: HubSignal): void;
}

/**
 * The saved views and appearance a signed-in person keeps at their hub, on every client they sign in
 * on. One read of the hub serves both until a change elsewhere or a reconnect asks
 * for another; each answer carries the hub's revision, so an answer older than one already taken,
 * a read's or a write's, never undoes it. `cache`, where the platform keeps one, holds the last
 * answer: the next page's first frame shows it, and a page whose hub does not answer keeps it.
 */
export function hubStores(client: HubClient, cache?: PreferencesCache): HubStores {
  // The page's last answer stands in only until the hub answers: it orders no later answer.
  const cached = cache?.read();
  let kept: PersonPreferences | undefined;
  // The read that answers for now: none until asked, and a new one after each change elsewhere.
  let current: Promise<PersonPreferences> | undefined;
  const listeners = new Set<() => void>();
  const take = (answer: PersonPreferences): PersonPreferences => {
    if (!kept || answer.revision >= kept.revision) {
      kept = answer;
      cache?.write(kept);
    }
    return kept;
  };
  const readAgain = () => {
    const read = client.preferences().then(take);
    current = read;
    // A failed read is asked again next time.
    read.catch(() => {
      if (current === read) current = undefined;
    });
    return read;
  };
  /** The newest answer; the one kept where the hub does not answer. */
  const latest = async () => {
    try {
      return await (current ?? readAgain());
    } catch (caught) {
      const standIn = kept ?? cached;
      if (standIn) return standIn;
      throw caught;
    }
  };
  /** A write's answer is what the person keeps now: reads that follow need not ask. */
  const wrote = (answer: PersonPreferences) => {
    current = Promise.resolve(take(answer));
  };
  const onChange = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  return {
    views: {
      known: () => (kept ?? cached)?.views,
      list: async () => (await latest()).views,
      async create(input) {
        const answer = await client.createView(input);
        wrote(answer);
        return answer.view;
      },
      async update({ boardId, ...view }) {
        const answer = await client.updateView(boardId, view);
        wrote(answer);
        return answer.view;
      },
      async delete(boardId) {
        wrote(await client.deleteView(boardId));
      },
      onChange
    },
    preferences: {
      known: () => (kept ?? cached)?.appearance,
      read: async () => (await latest()).appearance,
      async write(change) {
        const answer = await client.changeAppearance(change);
        wrote(answer);
        return kept!.appearance;
      },
      onChange
    },
    signal(signal) {
      if (signal.kind !== 'preferences' && signal.kind !== 'connected') return;
      const before = kept?.revision;
      readAgain().then((next) => {
        if (next.revision !== before) for (const listener of listeners) listener();
      }, () => undefined);
    }
  };
}
