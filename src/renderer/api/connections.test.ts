import { describe, expect, it, vi } from 'vitest';
import type { ActiveConnections, ConnectionSummary } from '../../shared/connections';
import type { AppUpdateEvent } from '../../shared/contracts';
import { sourceName, type DeclaredAgent } from '../model/connections';
import { connectionsStore, createConnectionsStore } from './connections';
import { LOCAL_FACTS, type HostClient } from './hostClient';
import { HostRequestError } from './hostTransports';

const KEY: ConnectionSummary = {
  id: '00000000-0000-4000-8000-000000000001', kind: 'anthropic-key', runtimeId: 'claude-agent-acp',
  place: { kind: 'RUNNER', hostId: 'host-1' }, state: 'connected', keyLastFour: 'wxyz', runningTurns: 0, forgettable: false
};

describe('the connections store', () => {
  it('gives each connection of a server its place by the server\'s name, also one that a step answered', async () => {
    const own: ConnectionSummary = { ...KEY, id: 'system:codex', kind: 'system', runtimeId: 'codex', place: { kind: 'THIS_COMPUTER' } };
    const store = createConnectionsStore({ listConnections: async () => [own], getConnectionCatalog: async () => [], getActiveConnections: async () => ({}) }, () => () => undefined, 'my-server');
    await store.refresh();
    const codex = { id: 'codex', displayName: 'Codex', ways: [{ kind: 'chatgpt-plan', way: 'PLAN' }] } as unknown as DeclaredAgent;
    const names = () => store.state().connections!.map((connection) => sourceName(connection, codex));
    expect(names()).toEqual(['Codex on my-server']);
    store.take({ ...own, state: 'expired' });
    expect(names()).toEqual(['Codex on my-server']);
  });

  it('never lets a read that started before a choice undo it: that read is dropped and the list read again', async () => {
    // The host's answers, in order: the first read is slow and still says the key is chosen.
    const answers: Array<{ resolve(value: ActiveConnections): void }> = [];
    const ops = {
      listConnections: vi.fn(async () => [KEY]),
      getConnectionCatalog: vi.fn(async () => []),
      getActiveConnections: vi.fn(() => new Promise<ActiveConnections>((resolve) => answers.push({ resolve })))
    };
    const store = createConnectionsStore(ops, () => () => undefined);
    const reading = store.refresh();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    // The person chooses the team's account while that read is under way.
    store.takeActive({ 'claude-agent-acp': 'system:claude-agent-acp' });
    answers[0]!.resolve({ 'claude-agent-acp': KEY.id });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(store.state().active).toEqual({ 'claude-agent-acp': 'system:claude-agent-acp' });
    // The read after it says what the host keeps now.
    answers[1]!.resolve({ 'claude-agent-acp': 'system:claude-agent-acp' });
    await reading;
    expect(store.state().active).toEqual({ 'claude-agent-acp': 'system:claude-agent-acp' });
    expect(ops.listConnections).toHaveBeenCalledTimes(2);
  });

  it('reads This computer\'s connections again as a turn starts or ends, whose turns hold its agent on', async () => {
    let emit: ((event: AppUpdateEvent) => void) | undefined;
    const ops = {
      listConnections: vi.fn(async () => [KEY]),
      getConnectionCatalog: vi.fn(async () => []),
      getActiveConnections: vi.fn(async () => ({}))
    };
    const host = { facts: LOCAL_FACTS, ops, onEvent: (listener: (event: AppUpdateEvent) => void) => { emit = listener; return () => undefined; } } as unknown as HostClient;
    const store = connectionsStore(host);
    store.subscribe(() => undefined);
    await store.refresh();
    for (const type of ['run.started', 'run.terminal'] as const) {
      const reads = ops.listConnections.mock.calls.length;
      emit!({ type, taskId: 'task-1', payload: {}, at: '' } as unknown as AppUpdateEvent);
      await vi.waitFor(() => expect(ops.listConnections).toHaveBeenCalledTimes(reads + 1));
    }
    // A turn's output says nothing of its connection.
    emit!({ type: 'run.output', taskId: 'task-1', payload: {}, at: '' } as unknown as AppUpdateEvent);
    await store.refresh();
    expect(ops.listConnections).toHaveBeenCalledTimes(4);
  });

  // Catches a first catalog read that fails and leaves the pickers with no model and no reason, or
  // that takes the connections down with it.
  it('lists the connections when their first catalog read fails, and says why their models are missing', async () => {
    const catalog = [{ connectionId: KEY.id, runtimeId: KEY.runtimeId, models: [], state: 'connected' as const, startable: true }];
    const ops = {
      listConnections: vi.fn(async () => [KEY]),
      getConnectionCatalog: vi.fn().mockRejectedValueOnce(new HostRequestError('The runner did not answer in time.', 'TIMEOUT', true, 504))
        .mockResolvedValueOnce(catalog),
      getActiveConnections: vi.fn(async () => ({}))
    };
    const store = createConnectionsStore(ops, () => () => undefined);
    await store.refresh();
    expect(store.state()).toEqual({ connections: [KEY], catalogs: [], catalogError: 'The runner did not answer in time.', active: {} });
    await store.refresh();
    expect(store.state()).toEqual({ connections: [KEY], catalogs: catalog, active: {} });
  });

  it('says a host that went away before it answered, and forgets it once a read answers', async () => {
    const ops = {
      listConnections: vi.fn(async () => [KEY]),
      getConnectionCatalog: vi.fn(async () => []),
      getActiveConnections: vi.fn(async () => ({}))
    };
    const store = createConnectionsStore(ops, () => () => undefined);
    ops.listConnections.mockRejectedValueOnce(new HostRequestError('', 'HOST_OFFLINE'));
    await store.refresh();
    expect(store.state()).toMatchObject({ offline: true });
    await store.refresh();
    expect(store.state().offline).toBeUndefined();
    expect(store.state().error).toBeUndefined();
  });
});
