import type { ConnectionSummary } from '../../shared/connections';
import type { AppUpdateEvent } from '../../shared/contracts';
import { takesOwnAccounts, type RunnerConnectionFacts } from '../../shared/host/hubLink';
import { sealingSupported, sealValue, verifyRunnerSealKey, type SealedValue, type SealPurpose } from '../../shared/seal';
import { createConnectionsStore, isConnectionEvent, type ConnectionsStore, type RunnerConnectionOperations } from './connections';
import { HostRequestError, isHostReconnected } from './hostTransports';

/**
 * A person's own connections on a runner, as the page reaches them through the hub: a store
 * of what the runner answers them, read again on their `connection.updated` person event; and a
 * secret, a key or a plan's pasted code, sealed here to the runner's seal key and sent only
 * sealed. The hub relays the seal and cannot open it. The page holds the typed secret only until it
 * is sealed.
 */

/** What a runner's `facts` say of people's connections there, with its host key as the hub records it. */
export type RunnerConnectionFactsWithKey = RunnerConnectionFacts & { hostPublicKey: string };

/**
 * The desktop's pins of runners' host keys: pinned the first time a secret is sealed to the
 * runner, so a host key that later differs stops sealing until the person trusts it. The browser
 * has none: the hub serves its page, so a pin there would guard nothing.
 */
export interface RunnerIdentities {
  /** The host key pinned for a runner, base64url SPKI; undefined before its first use. */
  pinned(hostId: string): string | undefined;
  pin(hostId: string, hostPublicKey: string): void;
}

/**
 * Why this client did not send a secret to a runner: it cannot seal here, the runner's seal key or
 * identity did not check, the seal was refused twice, or the runner read again cannot take it (a
 * key where it keeps none, anything where it takes no accounts of its people). Any other refusal of the
 * runner's is thrown as it came, for the page to say by its code.
 */
export type SealRefusal = 'CANNOT_SEAL' | 'UNVERIFIED' | 'IDENTITY_CHANGED' | 'NOT_SENT' | 'NO_KEY_STORE' | 'NO_AGENT_USER';

export class SealSendError extends Error {
  constructor(readonly reason: SealRefusal) {
    // Never the secret, nor anything sealed from it.
    super(`The value was not sent (${reason}).`);
    this.name = 'SealSendError';
  }
}

/**
 * Whether this client can seal to the runner now: WebCrypto has X25519 and Ed25519 here; the seal
 * key the hub passed is signed by the runner's host key; and where the desktop pinned a host key, it
 * is that one.
 */
export async function sealReadiness(input: {
  hostId: string;
  facts: RunnerConnectionFactsWithKey;
  identities?: RunnerIdentities;
}): Promise<'READY' | Extract<SealRefusal, 'CANNOT_SEAL' | 'UNVERIFIED' | 'IDENTITY_CHANGED'>> {
  const { hostId, facts, identities } = input;
  if (!(await sealingSupported())) return 'CANNOT_SEAL';
  if (!facts.sealKey || !(await verifyRunnerSealKey(facts.hostPublicKey, hostId, facts.sealKey))) return 'UNVERIFIED';
  const pinned = identities?.pinned(hostId);
  return pinned !== undefined && pinned !== facts.hostPublicKey ? 'IDENTITY_CHANGED' : 'READY';
}

/**
 * Sends a secret to one of the person's own connections on a runner, sealed to the
 * runner for its purpose, this person, the connection and a challenge the runner issued them: an
 * API key (`connection-key`), which needs a runner that keeps keys, or a plan's pasted code
 * (`connection-code`), which needs one that takes people's own accounts. A seal the runner refuses
 * (`INVALID`: a stale or used challenge, or a seal key it replaced) is sealed once more from the
 * secret still held, after reading the runner's seal key again and asking for a new challenge; a
 * second refusal is `NOT_SENT`. The desktop pins the runner's host key the first time it seals to it.
 */
export async function sendSealed(input: {
  ops: Pick<RunnerConnectionOperations, 'getSealChallenge'>;
  purpose: SealPurpose;
  hostId: string;
  personId: string;
  connectionId: string;
  value: string;
  facts: RunnerConnectionFactsWithKey | undefined;
  /** The runner's facts read again from the hub, after a refused seal. */
  readFacts(): Promise<RunnerConnectionFactsWithKey | undefined>;
  identities?: RunnerIdentities;
  /** The runner's operation that takes the sealed value. */
  send(sealed: SealedValue): Promise<ConnectionSummary>;
}): Promise<ConnectionSummary> {
  const { ops, purpose, hostId, personId, connectionId, identities } = input;
  const attempt = async (facts: RunnerConnectionFactsWithKey | undefined): Promise<ConnectionSummary> => {
    const takes = purpose === 'connection-key' ? facts?.personalKeys === 'AVAILABLE' : takesOwnAccounts(facts);
    if (!facts || !takes) throw new SealSendError(facts?.personalKeys === 'NO_AGENT_USER' ? 'NO_AGENT_USER' : 'NO_KEY_STORE');
    const readiness = await sealReadiness({ hostId, facts, ...(identities ? { identities } : {}) });
    if (readiness !== 'READY') throw new SealSendError(readiness);
    const sealKey = facts.sealKey!;
    const { challenge } = await ops.getSealChallenge();
    let sealed;
    try {
      sealed = await sealValue(sealKey, { purpose, hostId, keyId: sealKey.keyId, personId, connectionId, challenge }, input.value);
    } catch {
      // Nothing to seal, or more than a seal holds; what the error said could name the secret.
      throw new SealSendError('NOT_SENT');
    }
    // First use: the host key that vouched for this seal is the one the desktop holds from now on.
    if (identities && identities.pinned(hostId) === undefined) identities.pin(hostId, facts.hostPublicKey);
    return input.send(sealed);
  };
  try {
    return await attempt(input.facts);
  } catch (caught) {
    if (!refusedSeal(caught)) throw caught;
  }
  const facts = await input.readFacts().catch(() => {
    throw new SealSendError('NOT_SENT');
  });
  try {
    return await attempt(facts);
  } catch (caught) {
    throw refusedSeal(caught) ? new SealSendError('NOT_SENT') : caught;
  }
}

/** The runner refused the seal itself: its challenge, key id, person or connection did not match. */
function refusedSeal(caught: unknown): boolean {
  return caught instanceof HostRequestError && caught.code === 'INVALID';
}

/**
 * The store of the person's own connections on one runner: read through the hub, and read again
 * when the runner host's events say one of theirs changed (`connection.updated`, which the hub sends
 * that person alone) and when the hub's link comes back, since a person event is never replayed.
 * `events`: the runner host client's `onEvent`.
 */
export function createRunnerConnectionsStore(
  ops: Pick<RunnerConnectionOperations, 'listConnections' | 'getConnectionCatalog' | 'getActiveConnections'>,
  events: (listener: (event: AppUpdateEvent) => void) => () => void
): ConnectionsStore {
  return createConnectionsStore(ops, (listener) => events((event) => {
    if (isConnectionEvent(event)) listener(event);
    // Back after the link was lost: what changed meanwhile was not sent, so it is read again.
    else if (isHostReconnected(event) && event.scope.kind === 'APP') listener({ ...event, type: 'connection.updated' });
  }));
}

const stores = new WeakMap<object, Map<string, ConnectionsStore>>();

/**
 * One store per runner for the hub session `owner` stands for (its client, which lives as long as
 * the session), so every surface that shows the person's connections there reads one truth.
 */
export function runnerConnectionsStore(
  owner: object,
  hostId: string,
  make: () => ConnectionsStore
): ConnectionsStore {
  let byHost = stores.get(owner);
  if (!byHost) {
    byHost = new Map();
    stores.set(owner, byHost);
  }
  let store = byHost.get(hostId);
  if (!store) {
    store = make();
    byHost.set(hostId, store);
  }
  return store;
}
