import { describe, expect, it, vi } from 'vitest';
import type { AddConnectionKeyRequest, ConnectionSummary } from '../../shared/connections';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { SealedValue } from '../../shared/seal';
import { testRunnerIdentity } from '../test/runnerIdentity';
import { HostRequestError, RECONNECTED } from './hostTransports';
import { storedRunnerIdentities } from './platform/runnerIdentities';
import { createRunnerConnectionsStore, SealSendError, sealReadiness, sendSealed, type RunnerIdentities } from './runnerConnections';

const HOST = 'host-1';
const PERSON = 'person-1';
const CONNECTION = '00000000-0000-4000-8000-000000000001';
const KEY = 'sk-ant-test-0000wxyz';

const kept: ConnectionSummary = {
  id: CONNECTION, kind: 'anthropic-key', runtimeId: 'claude-agent-acp', place: { kind: 'RUNNER', hostId: HOST },
  state: 'connected', keyLastFour: 'wxyz', runningTurns: 0, forgettable: false
};

function memoryIdentities(initial: Record<string, string> = {}): RunnerIdentities & { pins: Record<string, string> } {
  const pins = { ...initial };
  return { pins, pinned: (hostId) => pins[hostId], pin: (hostId, key) => { pins[hostId] = key; } };
}

/** The runner's two calls as it answers them: a challenge each time, and a key it opens for its own context. */
async function runner(answers: Array<'ok' | 'stale'> = ['ok']) {
  const identity = await testRunnerIdentity(HOST);
  const challenges: string[] = [];
  const opened: string[] = [];
  const ops = {
    getSealChallenge: vi.fn(async () => {
      const challenge = `challenge-${challenges.length}-${'x'.repeat(24)}`;
      challenges.push(challenge);
      return { challenge, expiresAt: '2026-11-21T00:05:00.000Z' };
    }),
    addConnectionKey: vi.fn(async (input: AddConnectionKeyRequest) => {
      const answer = answers.shift() ?? 'ok';
      if (answer === 'stale') throw new HostRequestError('The runner did not take that.', 'INVALID');
      opened.push(await identity.open(input.sealed, { personId: PERSON, connectionId: input.connectionId, challenge: challenges.at(-1)! }));
      return kept;
    })
  };
  return { identity, ops, opened, challenges };
}

/** A key sent as the Team section sends it: sealed for `connection-key`, then `addConnectionKey`. */
function sendConnectionKey(input: { ops: Awaited<ReturnType<typeof runner>>['ops']; facts: Parameters<typeof sendSealed>[0]['facts'];
  readFacts: Parameters<typeof sendSealed>[0]['readFacts']; identities?: RunnerIdentities }) {
  const { ops } = input;
  return sendSealed({ ...input, purpose: 'connection-key', hostId: HOST, personId: PERSON, connectionId: CONNECTION, value: KEY,
    send: (sealed) => ops.addConnectionKey({ connectionId: CONNECTION, sealed }) });
}

describe('sending a key to a runner', () => {
  it('sends the key only sealed to the runner\'s checked key, for this person, connection and challenge, and pins the runner on first use', async () => {
    const { identity, ops, opened } = await runner();
    const identities = memoryIdentities();
    const answer = await sendConnectionKey({ ops, facts: identity.facts,
      readFacts: async () => identity.facts, identities });
    expect(answer).toEqual(kept);
    // The runner opened exactly the key; nothing the client sent holds it in the clear.
    expect(opened).toEqual([KEY]);
    expect(JSON.stringify(ops.addConnectionKey.mock.calls)).not.toContain(KEY);
    expect(ops.addConnectionKey.mock.calls[0]![0].sealed.keyId).toBe(identity.facts.sealKey!.keyId);
    expect(identities.pins[HOST]).toBe(identity.facts.hostPublicKey);
  });

  it('seals once more after a refused seal, from a new challenge and the runner\'s key read again; a second refusal is not sent', async () => {
    const once = await runner(['stale', 'ok']);
    const readFacts = vi.fn(async () => once.identity.facts);
    await sendConnectionKey({ ops: once.ops, facts: once.identity.facts, readFacts });
    expect(readFacts).toHaveBeenCalledTimes(1);
    expect(once.ops.getSealChallenge).toHaveBeenCalledTimes(2);
    expect(once.opened).toEqual([KEY]);

    const twice = await runner(['stale', 'stale', 'ok']);
    const failed = sendConnectionKey({ ops: twice.ops, facts: twice.identity.facts,
      readFacts: async () => twice.identity.facts });
    await expect(failed).rejects.toEqual(new SealSendError('NOT_SENT'));
    expect(twice.ops.addConnectionKey).toHaveBeenCalledTimes(2);
  });

  it('seals nothing to a runner whose identity changed since the desktop pinned it, or whose seal key its host key did not sign', async () => {
    const { identity, ops } = await runner();
    const other = await testRunnerIdentity(HOST);
    const identities = memoryIdentities({ [HOST]: other.facts.hostPublicKey });
    await expect(sendConnectionKey({ ops, facts: identity.facts,
      readFacts: async () => identity.facts, identities })).rejects.toEqual(new SealSendError('IDENTITY_CHANGED'));
    // Another runner's signature over this seal key does not vouch for it.
    const forged = { ...identity.facts, sealKey: { ...identity.facts.sealKey!, signature: other.facts.sealKey!.signature } };
    expect(await sealReadiness({ hostId: HOST, facts: forged })).toBe('UNVERIFIED');
    // A WebCrypto without X25519 seals nothing.
    const generateKey = vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValueOnce(new DOMException('Unrecognized name.', 'NotSupportedError'));
    expect(await sealReadiness({ hostId: HOST, facts: identity.facts })).toBe('CANNOT_SEAL');
    generateKey.mockRestore();
    expect(ops.getSealChallenge).not.toHaveBeenCalled();
    expect(identities.pins[HOST]).toBe(other.facts.hostPublicKey);
  });

  it('passes on a refusal other than the seal\'s as the runner gave it, for the page to say by its code', async () => {
    const { identity, ops } = await runner();
    const refusal = new HostRequestError('', 'CONFLICT');
    ops.addConnectionKey.mockRejectedValueOnce(refusal);
    await expect(sendConnectionKey({ ops, facts: identity.facts,
      readFacts: async () => identity.facts })).rejects.toBe(refusal);
  });

  it('checks the runner read again after a refused seal as it checked the first: a new host key stops the desktop, and binds the browser\'s seal to it', async () => {
    const first = await runner(['stale', 'ok']);
    const replaced = await testRunnerIdentity(HOST);
    // The desktop pinned the first host key as it sealed; the runner read again names another.
    const identities = memoryIdentities();
    await expect(sendConnectionKey({ ops: first.ops, facts: first.identity.facts,
      readFacts: async () => replaced.facts, identities })).rejects.toEqual(new SealSendError('IDENTITY_CHANGED'));
    expect(first.ops.addConnectionKey).toHaveBeenCalledTimes(1);
    expect(identities.pins[HOST]).toBe(first.identity.facts.hostPublicKey);

    // The browser pins nothing: the new seal key, signed by the new host key, is the one it seals to.
    const second = await runner(['stale']);
    const sent: AddConnectionKeyRequest[] = [];
    second.ops.addConnectionKey.mockImplementationOnce(async (input) => { sent.push(input); throw new HostRequestError('', 'INVALID'); });
    second.ops.addConnectionKey.mockImplementationOnce(async (input) => { sent.push(input); return kept; });
    await sendConnectionKey({ ops: second.ops, facts: second.identity.facts,
      readFacts: async () => replaced.facts });
    expect(sent.map((input) => input.sealed.keyId)).toEqual([second.identity.facts.sealKey!.keyId, replaced.facts.sealKey!.keyId]);
    expect(await replaced.open(sent[1]!.sealed, { personId: PERSON, connectionId: CONNECTION, challenge: sent[1]!.sealed.challenge })).toBe(KEY);
  });
});

describe('sending a plan\'s pasted code to a runner', () => {
  it('seals it as a code, which the runner opens only as one, where it takes people\'s accounts, keys kept or not', async () => {
    const { identity, ops } = await runner();
    const CODE = 'test-code#test-state';
    const sent: SealedValue[] = [];
    const submit = (facts: typeof identity.facts) => sendSealed({ ops, purpose: 'connection-code', hostId: HOST, personId: PERSON, connectionId: CONNECTION,
      value: CODE, facts, readFacts: async () => facts, send: async (sealed) => { sent.push(sealed); return kept; } });
    // A runner that keeps no keys still signs a plan in.
    await submit({ ...identity.facts, personalKeys: 'NO_KEY_STORE' });
    const context = { personId: PERSON, connectionId: CONNECTION, challenge: sent[0]!.challenge };
    expect(await identity.open(sent[0]!, { ...context, purpose: 'connection-code' })).toBe(CODE);
    // Sealed as a code, it is never taken as a key.
    await expect(identity.open(sent[0]!, context)).rejects.toThrow();
    expect(JSON.stringify(sent)).not.toContain(CODE);
    // A runner that takes no accounts of its people: nothing is sealed or asked.
    await expect(submit({ ...identity.facts, personalKeys: 'NO_AGENT_USER' })).rejects.toEqual(new SealSendError('NO_AGENT_USER'));
    expect(ops.getSealChallenge).toHaveBeenCalledTimes(1);
  });
});

describe('the desktop\'s pins of runners\' host keys', () => {
  it('keeps a pin across loads, and treats storage it cannot read or write as holding none', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    storedRunnerIdentities(storage).pin(HOST, 'MCowBQYDK2VwAyEA0000000000000000000000000000');
    expect(storedRunnerIdentities(storage).pinned(HOST)).toBe('MCowBQYDK2VwAyEA0000000000000000000000000000');
    values.set('task-monki.runner-identities', '{not json');
    expect(storedRunnerIdentities(storage).pinned(HOST)).toBeUndefined();
    const full = storedRunnerIdentities({ getItem: () => null, setItem: () => { throw new Error('full'); } });
    full.pin(HOST, 'MCowBQYDK2VwAyEA1111111111111111111111111111');
    expect(full.pinned(HOST)).toBe('MCowBQYDK2VwAyEA1111111111111111111111111111');
  });
});

describe('the person\'s connections on a runner', () => {
  it('reads them again when the runner host says one of theirs changed or its link came back, and says a runner that went away', async () => {
    let emit: ((event: AppUpdateEvent) => void) | undefined;
    const ops = {
      listConnections: vi.fn(async () => [kept]),
      getConnectionCatalog: vi.fn(async () => []),
      getActiveConnections: vi.fn(async () => ({}))
    };
    const store = createRunnerConnectionsStore(ops, (listener) => {
      emit = listener;
      return () => { emit = undefined; };
    });
    const stop = store.subscribe(() => undefined);
    await store.refresh();
    expect(ops.listConnections).toHaveBeenCalledTimes(1);
    emit?.({ type: 'connection.updated', scope: { kind: 'APP' }, taskId: 'connections', payload: { connectionId: CONNECTION }, at: '' });
    await vi.waitFor(() => expect(ops.listConnections).toHaveBeenCalledTimes(2));
    emit?.(RECONNECTED);
    await vi.waitFor(() => expect(ops.listConnections).toHaveBeenCalledTimes(3));
    emit?.({ type: 'task.updated', scope: { kind: 'TASK', taskId: 't' }, taskId: 't', payload: null, at: '' });
    await store.refresh();
    expect(ops.listConnections).toHaveBeenCalledTimes(4);

    ops.listConnections.mockRejectedValueOnce(new HostRequestError('', 'HOST_OFFLINE'));
    await store.refresh();
    expect(store.state().offline).toBe(true);
    stop();
    expect(emit).toBeUndefined();
  });
});
