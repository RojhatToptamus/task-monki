import { describe, expect, it } from 'vitest';
import type { AgentItemRecord, AppUpdateEvent, RunOutputPayload, RunRecord } from '../../shared/contracts';
import { AGENT_RUNTIME_LIMITS } from '../../shared/agentRuntime';
import { makeAgentItemRecord, makeRunRecord } from '../../testSupport/rendererRecords';
import { sessionTurn } from './agentSession';
import { liveAfterRead, NO_LIVE_OUTPUT, withLiveOutput, type LiveOutput } from './liveOutput';

const at = '2026-07-19T12:05:00Z';
const output = (payload: RunOutputPayload, runId = 'run-1'): AppUpdateEvent =>
  ({ type: 'run.output', scope: { kind: 'TASK', taskId: 'task-1' }, runId, payload, at });
const said = (text: string, itemId = 'msg-1') => output({ kind: 'MESSAGE', itemId, text });
const agentWords = (run: RunRecord, items: AgentItemRecord[], live: LiveOutput) =>
  sessionTurn(run, items, [], { live: live.get(run.id) }).entries.flatMap((entry) => entry.kind === 'message' ? [entry.text] : []);
const placeOf = (run: RunRecord, items: AgentItemRecord[], live: LiveOutput) => sessionTurn(run, items, [], { live: live.get(run.id) }).entries.map((entry) => entry.key);

describe('live output', () => {
  it('shows streamed words in the running turn until the read brings the stored message, once', () => {
    const run = makeRunRecord({ status: 'RUNNING' });
    const read = (agentItems: AgentItemRecord[], runs = [run]) => ({ runs, agentItems });
    const started = makeAgentItemRecord({ type: 'AGENT_MESSAGE', providerItemId: 'msg-1', status: 'IN_PROGRESS', payload: { text: '' } });

    let live = withLiveOutput(NO_LIVE_OUTPUT, said('Hel'), read([]));
    live = withLiveOutput(live, said('lo'), read([]));
    live = withLiveOutput(live, output({ kind: 'OTHER', itemId: 'cmd-1', text: 'npm test' }), read([]));
    expect(agentWords(run, [], live)).toEqual(['Hello']);

    // A read that brings the item as it started, with no words, keeps the streamed ones in its place.
    live = liveAfterRead(live, read([started]));
    expect(agentWords(run, [started], live)).toEqual(['Hello']);

    // The stored message replaces them; words for it that arrive after are not shown twice.
    const completed = { ...started, status: 'COMPLETED' as const, payload: { text: 'Hello world.' } };
    live = liveAfterRead(withLiveOutput(live, said(' world.'), read([started])), read([completed]));
    live = withLiveOutput(live, said(' world.'), read([completed]));
    expect(agentWords(run, [completed], live)).toEqual(['Hello world.']);
  });

  it('keeps the place of a message as it is stored, so the page does not build the answer anew', () => {
    const run = makeRunRecord({ status: 'RUNNING' });
    const live = withLiveOutput(NO_LIVE_OUTPUT, said('Hello'), undefined);
    const stored = makeAgentItemRecord({ type: 'AGENT_MESSAGE', providerItemId: 'msg-1', payload: { text: 'Hello' } });
    expect(placeOf({ ...run, status: 'COMPLETED' }, [stored], NO_LIVE_OUTPUT)).toEqual(placeOf(run, [], live));
  });

  it('drops a run\'s words when it ends, and holds a bounded tail of a long stream', () => {
    const run = makeRunRecord({ status: 'RUNNING' });
    const live = withLiveOutput(NO_LIVE_OUTPUT, said('Hello'), undefined);
    expect(liveAfterRead(live, { runs: [{ ...run, status: 'COMPLETED' }], agentItems: [] }).size).toBe(0);
    expect(withLiveOutput(live, said('late'), { runs: [{ ...run, status: 'FAILED' }], agentItems: [] })).toBe(live);

    // The oldest words leave first: an earlier message, then the start of the latest.
    let long = withLiveOutput(NO_LIVE_OUTPUT, said('Earlier message.', 'msg-0'), undefined);
    for (let index = 0; index < 5; index += 1) long = withLiveOutput(long, said('x'.repeat(64 * 1024)), undefined);
    const [held, ...more] = withLiveOutput(long, said(' The end.'), undefined).get('run-1')!;
    expect(more).toEqual([]);
    expect(held).toMatchObject({ itemId: 'msg-1' });
    expect(held!.text).toHaveLength(AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes);
    expect(held!.text.endsWith('x The end.')).toBe(true);
  });

  it('shows what a running command writes with the command, its newest part, until the read brings its end', () => {
    const run = makeRunRecord({ status: 'RUNNING' });
    const command = makeAgentItemRecord({ type: 'COMMAND_EXECUTION', providerItemId: 'cmd-1', status: 'IN_PROGRESS', payload: { type: 'commandExecution', command: 'npm test', aggregatedOutput: null } });
    const wrote = (text: string) => output({ kind: 'COMMAND', itemId: 'cmd-1', text });
    const shown = (item: AgentItemRecord, live: LiveOutput) => sessionTurn(run, [item], [], { live: live.get(run.id) }).entries
      .flatMap((entry) => (entry.kind === 'steps' ? entry.steps : [])).map((step) => (step.kind === 'tool' ? step.row.execution?.output : undefined));

    let live = withLiveOutput(NO_LIVE_OUTPUT, wrote('1 passed\n'), { runs: [run], agentItems: [command] });
    live = liveAfterRead(withLiveOutput(live, wrote('2 passed\n'), { runs: [run], agentItems: [command] }), { runs: [run], agentItems: [command] });
    expect(shown(command, live)).toEqual(['1 passed\n2 passed\n']);
    // It is not something the agent said.
    expect(agentWords(run, [command], live)).toEqual([]);

    const long = withLiveOutput(live, wrote(`${'x'.repeat(20_000)}\nthe end`), undefined).get(run.id)![0]!.text;
    expect(long).toHaveLength(6_000);
    expect(long.endsWith('the end')).toBe(true);

    const ended = { ...command, status: 'FAILED' as const, payload: { type: 'commandExecution', command: 'npm test', aggregatedOutput: '3 failed' } };
    expect(liveAfterRead(live, { runs: [run], agentItems: [ended] }).size).toBe(0);
    expect(withLiveOutput(NO_LIVE_OUTPUT, wrote('late'), { runs: [run], agentItems: [ended] })).toBe(NO_LIVE_OUTPUT);
    expect(shown(ended, live)).toEqual(['3 failed']);
  });
});
