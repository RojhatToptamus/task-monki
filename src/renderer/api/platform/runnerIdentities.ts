import type { RunnerIdentities } from '../runnerConnections';

const IDENTITIES_KEY = 'task-monki.runner-identities';
/** A team has a few runners; a profile that met more than this many keeps the newest. */
const MOST_PINS = 200;
const HOST_KEY = /^[A-Za-z0-9_-]{16,1024}$/u;

/**
 * The desktop's pins of runners' host keys, in its own profile's storage: written the first
 * time a key is sealed to a runner, and again only when the person trusts a new identity. A pin that
 * cannot be read is no pin, and the next seal pins again; storage that cannot be written keeps the
 * pins for this window, so a changed identity still stops sealing until the page is loaded again.
 */
export function storedRunnerIdentities(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): RunnerIdentities {
  let pins: Record<string, string> = read(storage);
  return {
    // What another window pinned since is read too; one this window kept alone stays.
    pinned: (hostId) => {
      pins = { ...pins, ...read(storage) };
      return Object.hasOwn(pins, hostId) ? pins[hostId] : undefined;
    },
    pin(hostId, hostPublicKey) {
      if (!HOST_KEY.test(hostPublicKey)) return;
      // Another window may have pinned a runner since this one read them: theirs are kept too.
      const { [hostId]: _previous, ...others } = { ...pins, ...read(storage) };
      // Newest last, so the oldest go first past the bound.
      pins = Object.fromEntries([...Object.entries(others), [hostId, hostPublicKey]].slice(-MOST_PINS));
      try {
        storage?.setItem(IDENTITIES_KEY, JSON.stringify(pins));
      } catch {
        // Kept for this window only.
      }
    }
  };
}

function read(storage: Pick<Storage, 'getItem'> | undefined): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(IDENTITIES_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && HOST_KEY.test(entry[1])));
  } catch {
    return {};
  }
}
