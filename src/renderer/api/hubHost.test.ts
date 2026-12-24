import { describe, expect, it, vi } from 'vitest';
import type { AppUpdateEvent } from '../../shared/contracts';
import type { HubCallAnswer, HubCallBody } from '../../shared/host/clientLink';
import type { RemoteOperationName } from '../../shared/host/operations';
import { LOCAL_FACTS, type HostFacts } from './hostClient';
import { HostRequestError, isHostReconnected } from './hostTransports';
import { isConnectionEvent } from './connections';
import type { HubSignal } from './hubClient';
import { createHubHostLink, unanswered, type HubCommandEvent } from './hubHost';

const taskId = '0c1f8a5e-7a2b-4c3d-9e8f-1a2b3c4d5e6f';
const runId = '5e6f0c1f-8a5e-4a2b-8c3d-9e8f1a2b3c4d';
const runner: HostFacts = { ...LOCAL_FACTS, kind: 'runner', hostId: 'linux-runner', name: 'linux-runner' };

/** A runner's link over a hub the test answers, call by call. */
function link(answers: Array<HubCallAnswer | HostRequestError | ((body: HubCallBody) => HubCallAnswer)>) {
  const calls: Array<{ op: RemoteOperationName; body: HubCallBody }> = [];
  const call = vi.fn(async (_hostId: string, op: RemoteOperationName, body: HubCallBody, _signal?: AbortSignal) => {
    calls.push({ op, body });
    const next = answers.shift();
    if (!next) throw new Error('The test gave the hub no answer.');
    if (next instanceof HostRequestError) throw next;
    return typeof next === 'function' ? next(body) : next;
  });
  const signals = new Set<(signal: HubSignal) => void>();
  const watch = vi.fn();
  const hub = createHubHostLink({
    hub: { call }, hostId: 'linux-runner', native: { chooseRepositoryFolder: async () => undefined, readClipboardImage: async () => undefined },
    signals: (listener) => {
      signals.add(listener);
      return () => signals.delete(listener);
    },
    events: () => ({ watch, unwatch: vi.fn(), takeWheel: vi.fn(), close: vi.fn() }),
    sequence: () => 7,
    onUnauthorized: vi.fn()
  });
  const client = hub.client(runner);
  const commands: HubCommandEvent[] = [];
  client.onCommand((event) => commands.push(event));
  const signal = (value: HubSignal) => {
    for (const listener of signals) listener(value);
  };
  return { client, calls, commands, signal, watch, call };
}

const timeout = () => new HostRequestError('The runner did not answer in time; its answer comes when it does.', 'TIMEOUT', true, 504);
const lost = () => new HostRequestError('The hub cannot be reached.', 'FAILED', true, 0);

describe('a runner\'s commands through the hub', () => {
  it('sends the same call again under its command id while it is unanswered, and a new one once it was answered', async () => {
    const { client, calls } = link([
      timeout(), lost(),
      { outcome: { commandId: 'answered', taskId, status: 'APPLIED' } },
      { outcome: { commandId: 'next', taskId, status: 'REJECTED', reason: 'STALE_LEASE' } },
      { outcome: { commandId: 'after', taskId, status: 'APPLIED' } }
    ]);
    const queue = { taskId, runId, instruction: 'Round the tax.' };
    await expect(client.remote.queueTaskInstruction(queue)).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(client.remote.queueTaskInstruction(queue)).rejects.toMatchObject({ status: 0 });
    await client.remote.queueTaskInstruction(queue);
    // The runner applies it once: the person's retries after no answer were the same command.
    expect(new Set(calls.slice(0, 3).map((call) => call.body.commandId)).size).toBe(1);
    expect(calls[0]!.body).toEqual({ input: queue, commandId: expect.any(String) });

    // Answered, the same words again are a new message; refused, the next try is new again.
    await expect(client.remote.queueTaskInstruction(queue)).rejects.toMatchObject({ code: 'STALE_LEASE' });
    await client.remote.queueTaskInstruction(queue);
    expect(new Set(calls.map((call) => call.body.commandId)).size).toBe(3);
  });

  it('never answers a later Push update with an earlier one the runner applied after its answer was lost', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { client, calls, commands, signal } = link([
        lost(),
        { outcome: { commandId: 'first', taskId, status: 'APPLIED' } },
        lost(),
        // Asked again after the reconnect, the hub answers that command with its outcome.
        (body) => ({ outcome: { commandId: body.commandId!, taskId, status: 'APPLIED' } }),
        { outcome: { commandId: 'third', taskId, status: 'APPLIED' } }
      ]);
      const push = { taskId };
      await expect(client.remote.createPullRequest(push)).rejects.toMatchObject({ status: 0 });
      // The hub had it, and the runner applied it: its outcome comes over the socket.
      signal({ kind: 'outcome', outcome: { commandId: calls[0]!.body.commandId!, taskId, status: 'APPLIED' } });
      await client.remote.createPullRequest(push);
      expect(calls[1]!.body.commandId).not.toBe(calls[0]!.body.commandId);

      // Its outcome never came over the socket: it is asked for after the reconnect, under its own id,
      // and once answered, the next push is a new one.
      await expect(client.remote.createPullRequest(push)).rejects.toMatchObject({ status: 0 });
      signal({ kind: 'connected' });
      await vi.waitFor(() => expect(calls).toHaveLength(4));
      expect(calls[3]!.body.commandId).toBe(calls[2]!.body.commandId);
      await vi.waitFor(() => expect(commands.some((event) => event.kind === 'outcome' && event.outcome.commandId === calls[2]!.body.commandId)).toBe(true));
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await client.remote.createPullRequest(push);
      expect(calls[4]!.body.commandId).not.toBe(calls[2]!.body.commandId);
    } finally {
      vi.useRealTimers();
    }
  });

  // The agent's instruction names the files Git stopped on, so a branch update must answer with them;
  // an answer without them must not read as nothing to do.
  it('answers a command with what its runner said it did, checked, and fails one applied without saying', async () => {
    const update = { sha: 'a'.repeat(40), ref: 'main', commits: 3, conflicts: ['src/coupon.ts'] };
    const { client } = link([
      (body) => ({ outcome: { commandId: body.commandId!, taskId, status: 'APPLIED', result: update } }),
      (body) => ({ outcome: { commandId: body.commandId!, taskId, status: 'APPLIED' } }),
      (body) => ({ outcome: { commandId: body.commandId!, taskId, status: 'APPLIED', result: { started: 1 } } })
    ]);
    await expect(client.remote.mergePullRequestUpdate({ taskId, from: 'BASE' })).resolves.toEqual(update);
    await expect(client.remote.mergePullRequestUpdate({ taskId, from: 'PULL_REQUEST' })).rejects.toMatchObject({ code: 'FAILED' });
    // A command that answers nothing resolves with nothing, whatever came with it.
    await expect(client.remote.markPullRequestReady({ taskId })).resolves.toBeUndefined();
  });

  // Resolved with nothing, Reply would have no answer to read and a merge's dialog would close as if it merged.
  it('fails a live command the hub holds as unanswered, follows its outcome, and sends it again as the same command', async () => {
    const posted = { posted: 1, resolved: 1, requested: [], failed: [] };
    const { client, calls, commands } = link([
      (body) => ({ held: body.commandId! }),
      (body) => ({ outcome: { commandId: body.commandId!, taskId, status: 'APPLIED', result: posted } })
    ]);
    const reply = { taskId, replies: [{ discussionId: 'PRRT_kwDOAbc123', body: 'Fixed in 1a2b3c4.', resolve: true }], requestReviewFrom: [] };
    const failed = await client.remote.replyToPullRequest(reply).catch((caught: unknown) => caught);
    expect(unanswered(failed)).toBe(true);
    expect(failed).toMatchObject({ message: expect.stringContaining('whether this was done') });
    const commandId = calls[0]!.body.commandId!;
    // Followed: the page shows it waiting, and settles it by the outcome the socket brings.
    expect(commands.at(-1)).toEqual({ kind: 'held', command: { id: commandId, taskId, op: 'replyToPullRequest', input: reply } });

    // Sent again, it is that command: the hub answers it with what the runner did, once it is back.
    await expect(client.remote.replyToPullRequest(reply)).resolves.toEqual(posted);
    expect(calls[1]!.body.commandId).toBe(commandId);
  });

  it('sends a composer\'s message under its own id, so two messages with the same words are two', async () => {
    const { client, calls } = link([{ held: 'a' }, { held: 'b' }]);
    const queue = { taskId, runId, instruction: 'Round the tax.' };
    await client.remote.queueTaskInstruction(queue, { commandId: '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d' });
    await client.remote.queueTaskInstruction(queue, { commandId: '7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e' });
    expect(calls.map((call) => call.body.commandId)).toEqual(['6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d', '7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e']);
  });

  it('shows a command the hub keeps for the offline runner as held, its outcome when it comes, and asks for it again after a reconnect', async () => {
    const { client, calls, commands, signal } = link([{ held: 'kept' }, { held: 'kept' }, { outcome: { commandId: 'kept', taskId, status: 'APPLIED' } }]);
    const start = { taskId, runId, instruction: 'Round the tax.' };
    await expect(client.remote.queueTaskInstruction(start)).resolves.toBeUndefined();
    const commandId = calls[0]!.body.commandId!;
    expect(commands).toEqual([
      { kind: 'sent', taskId, op: 'queueTaskInstruction' },
      { kind: 'held', command: { id: commandId, taskId, op: 'queueTaskInstruction', input: start } }
    ]);

    // Its outcome may have gone to a connection that was lost: asked again under its id, the hub answers it.
    signal({ kind: 'connected' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toEqual({ input: start, commandId });
    signal({ kind: 'connected' });
    await vi.waitFor(() => expect(commands.at(-1)).toEqual({ kind: 'outcome', outcome: { commandId: 'kept', taskId, status: 'APPLIED' } }));
  });

  it('settles a kept command by the outcome the socket brings, and then sends the same call as a new one', async () => {
    const { client, calls, commands, signal } = link([{ held: 'first' }, { outcome: { commandId: 'second', taskId, status: 'APPLIED' } }]);
    const resume = { taskId, runId };
    await client.remote.continueRun(resume);
    const commandId = calls[0]!.body.commandId!;
    signal({ kind: 'outcome', outcome: { commandId, taskId, status: 'REJECTED', reason: 'EXPIRED' } });
    expect(commands.at(-1)).toEqual({ kind: 'outcome', outcome: { commandId, taskId, status: 'REJECTED', reason: 'EXPIRED' } });
    await client.remote.continueRun(resume);
    expect(calls[1]!.body.commandId).not.toBe(commandId);
    // Nothing followed is left to ask for again.
    signal({ kind: 'connected' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toHaveLength(2);
  });
});

describe('a runner\'s reads and events through the hub', () => {
  it('reads a remote operation\'s value, and refuses at once what a runner does not serve through the hub', async () => {
    const { client, calls, call } = link([{ value: { kind: 'SAFE', taskId, title: 'Round the tax', workflowPhase: 'IN_PROGRESS' } }]);
    await expect(client.ops.getTaskDetail({ taskId })).resolves.toMatchObject({ kind: 'SAFE' });
    expect(calls[0]).toEqual({ op: 'getTaskDetail', body: { input: { taskId } } });
    await expect(client.ops.reconnectWorktree({ taskId, worktreePath: '/Users/dana/coupons' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(call).toHaveBeenCalledOnce();
  });

  // A read that nobody waits for gives its place at the hub back.
  it('lets a read stop with its caller, and follows a command to its outcome whatever its caller does', async () => {
    const { client, call } = link([{ value: { kind: 'SAFE', taskId, title: 'Round the tax', workflowPhase: 'IN_PROGRESS' } }, { outcome: { commandId: '00000000-0000-4000-8000-000000000001', taskId, status: 'APPLIED' } }]);
    const left = new AbortController();
    await client.ops.getTaskDetail({ taskId }, { signal: left.signal });
    expect(call.mock.calls[0]?.[3]).toBe(left.signal);
    await client.remote.queueTaskInstruction({ taskId, runId: 'run-1', instruction: 'Round the tax.' }, { commandId: '00000000-0000-4000-8000-000000000001', signal: left.signal }).catch(() => undefined);
    expect(call.mock.calls[1]?.[3]).toBeUndefined();
  });

  it('takes a runner\'s Design view only as one Design\'s, within one read\'s bound', async () => {
    const view = (extra: Record<string, unknown> = {}) => ({ task: { id: taskId, kind: 'DESIGN' }, design: { id: taskId }, ...extra });
    const fits = view({ items: ['x'.repeat(512 * 1024)] });
    const { client } = link([{ value: view({ items: ['x'.repeat(1_536 * 1024)] }) }, { value: { kind: 'SAFE', taskId } }, { value: fits }]);
    await expect(client.ops.getDesign({ designId: taskId })).rejects.toMatchObject({ code: 'FAILED' });
    await expect(client.ops.getDesign({ designId: taskId })).rejects.toMatchObject({ code: 'FAILED' });
    await expect(client.ops.getDesign({ designId: taskId })).resolves.toEqual(fits);
  });

  it('follows a task from the event the directory lists, and turns the hub\'s signals into events and reads of everything again', () => {
    const { client, signal, watch } = link([]);
    client.watch(taskId);
    expect(watch).toHaveBeenCalledWith(taskId, 7);
    const events: AppUpdateEvent[] = [];
    client.onEvent((event) => events.push(event));
    signal({ kind: 'task', taskId, eventType: 'run.output' });
    signal({ kind: 'task', taskId });
    signal({ kind: 'connected' });
    expect(events.map((event) => [event.type, event.taskId === taskId, isHostReconnected(event)])).toEqual([
      ['run.output', true, false], ['projection.updated', true, true], ['projection.updated', false, true]
    ]);
    // A turn's words as they stream reach the open task as This computer's turns' do.
    const runId = '4c1d7e2a-9b3f-4a6e-8d5c-2f7b9e1a3c6d';
    signal({ kind: 'liveOutput', taskId, runId, itemId: 'msg_1', text: 'Rounding down.' });
    expect(events.at(-1)).toEqual({
      type: 'run.output', scope: { kind: 'TASK', taskId }, taskId, runId, payload: { kind: 'MESSAGE', itemId: 'msg_1', text: 'Rounding down.' }, at: expect.any(String)
    });
  });

  // A delta keeps what it streams; every other event only has the page read the conversation again.
  it('hears the person\'s own Discourse on this runner as This computer\'s is heard, and no other runner\'s', () => {
    const { client, signal } = link([]);
    const events: AppUpdateEvent[] = [];
    client.onEvent((event) => events.push(event));
    const conversationId = '27a4b756-bfc2-4d46-9e8d-8bd48b67cd70';
    const jobId = '38b5c867-c7d8-4e9f-8a0b-1c2d3e4f5a6b';
    const at = '2026-11-06T12:00:00.000Z';
    const payload = { jobId, publication: { kind: 'DELTAS' as const, text: 'Rounding down', byteCount: 13, eventCount: 1 } };
    signal({ kind: 'personEvent', hostId: 'linux-runner', event: { type: 'discourse.delta', conversationId, at, payload } });
    signal({ kind: 'personEvent', hostId: 'linux-runner', event: { type: 'discourse.message.appended', conversationId, at } });
    signal({ kind: 'personEvent', hostId: 'other-runner', event: { type: 'discourse.wave.updated', conversationId, at } });
    expect(events).toEqual([
      { type: 'discourse.delta', scope: { kind: 'DISCOURSE', conversationId, jobId }, taskId: `discourse:${conversationId}`, payload, at },
      { type: 'discourse.message.appended', scope: { kind: 'DISCOURSE', conversationId }, taskId: `discourse:${conversationId}`, payload: null, at }
    ]);
  });

  // This event is what has the page read the person's connections on the runner again.
  it('hears that one of the person\'s own connections on this runner changed as This computer\'s is heard, and no other runner\'s', () => {
    const { client, signal } = link([]);
    const events: AppUpdateEvent[] = [];
    client.onEvent((event) => events.push(event));
    const connectionId = '27a4b756-bfc2-4d46-8e7b-8bd48b67cd70';
    const at = '2026-11-21T12:00:00.000Z';
    signal({ kind: 'personEvent', hostId: 'linux-runner', event: { type: 'connection.updated', connectionId, at } });
    signal({ kind: 'personEvent', hostId: 'other-runner', event: { type: 'connection.updated', connectionId, at } });
    expect(events).toEqual([{ type: 'connection.updated', scope: { kind: 'APP' }, taskId: 'connections', payload: { connectionId }, at }]);
    expect(isConnectionEvent(events[0]!)).toBe(true);
  });

  // The hub refuses a command id for a call on the runner.
  it('calls on the person\'s own connections as calls on the runner, with no command id, and answers only what crosses', async () => {
    const connectionId = '27a4b756-bfc2-4d46-8e7b-8bd48b67cd70';
    const summary = {
      id: connectionId, kind: 'anthropic-key', runtimeId: 'claude-agent-acp', place: { kind: 'RUNNER', hostId: 'linux-runner' },
      state: 'connected', runningTurns: 0, forgettable: false, keyLastFour: 'Ab12'
    };
    const sealed = { v: 1 as const, keyId: '0123456789abcdef', challenge: 'c'.repeat(32), enc: 'a'.repeat(43), ct: 'b'.repeat(40) };
    const { client, calls } = link([{ value: summary }, { value: [{ ...summary, key: 'sk-ant-api03-leaked' }] }]);
    await expect(client.ops.addConnectionKey({ connectionId, sealed })).resolves.toEqual(summary);
    expect(calls[0]).toEqual({ op: 'addConnectionKey', body: { input: { connectionId, sealed } } });
    await expect(client.ops.listConnections({ check: true })).rejects.toMatchObject({ code: 'FAILED' });
  });

  it('answers a person\'s Discourse call with the runner\'s value, its catalog only as it crosses, and a call before any task that declares none with nothing', async () => {
    const conversation = { conversation: { id: '27a4b756-bfc2-4d46-9e8d-8bd48b67cd70' } };
    const { client, calls } = link([
      { value: conversation }, { value: { agents: [], runtimeCatalog: { runtimes: [{ accountLabel: 'ops@acme.invalid' }] } } }, { value: null }
    ]);
    await expect(client.ops.getDiscourseConversation({ conversationId: conversation.conversation.id })).resolves.toEqual(conversation);
    expect(calls[0]).toEqual({ op: 'getDiscourseConversation', body: { input: { conversationId: conversation.conversation.id } } });
    await expect(client.ops.getDiscourseMentionCatalog()).rejects.toMatchObject({ code: 'FAILED' });
    await expect(client.ops.cancelPromptRefinement({ requestId: 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d' })).resolves.toBeUndefined();
  });
});
