import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdateEvent, RunOutputPayload } from '../../shared/contracts';
import { AppEventBus } from '../runner/AppEventBus';
import { LIVE_OUTPUT_INTERVAL_MS } from './runOutput';

const run = { id: 'run-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
const said = (text: string, itemId = 'msg-1'): RunOutputPayload => ({ kind: 'MESSAGE', itemId, text });
const wordsOf = (events: readonly AppUpdateEvent[]) => events.map((event) => {
  const { itemId, from, text } = event.payload as RunOutputPayload;
  return [itemId, from, text];
});

describe('the words of running turns', () => {
  afterEach(() => vi.useRealTimers());

  it('go out with their place in the item, and are read as a whole at any moment', () => {
    vi.useFakeTimers();
    const events = new AppEventBus();
    const sent: AppUpdateEvent[] = [];
    events.on((event) => sent.push(event));
    const { liveOutput } = events;

    liveOutput.add(run, said('It '));
    liveOutput.add(run, said('is '));
    liveOutput.add(run, { kind: 'OTHER', itemId: 'cmd-1', text: 'npm test' });
    liveOutput.add(run, said('rounded.'));
    // What waits to go out is part of what a read gives.
    expect(wordsOf(sent)).toEqual([['msg-1', 0, 'It ']]);
    expect(wordsOf(liveOutput.soFar('task-1'))).toEqual([['msg-1', 0, 'It is rounded.']]);
    expect(liveOutput.soFar('task-2')).toEqual([]);

    vi.advanceTimersByTime(LIVE_OUTPUT_INTERVAL_MS);
    expect(wordsOf(sent)).toEqual([['msg-1', 0, 'It '], ['msg-1', 3, 'is '], ['cmd-1', undefined, 'npm test'], ['msg-1', 6, 'rounded.']]);
  });

  it('keep their place in parts of a long text, with characters of several bytes', () => {
    const events = new AppEventBus();
    const sent: AppUpdateEvent[] = [];
    events.on((event) => sent.push(event));
    const long = 'Grüße 👋 '.repeat(2_000);

    events.liveOutput.add(run, said(long));

    expect(sent.length).toBeGreaterThan(1);
    for (const [, from, text] of wordsOf(sent) as Array<[string, number, string]>) expect(long.slice(from, from + text.length)).toBe(text);
  });

  it('are held until their item is stored, and go on after what is stored already', () => {
    const { liveOutput } = new AppEventBus();
    liveOutput.add(run, said('First.', 'msg-0'));
    liveOutput.add(run, { ...said('and its second half'), from: 15 });

    expect(liveOutput.end(run.id, 'msg-0')).toMatchObject([{ itemId: 'msg-0', text: 'First.' }]);
    expect(wordsOf(liveOutput.soFar('task-1'))).toEqual([['msg-1', 15, 'and its second half']]);
    expect(liveOutput.end(run.id)).toMatchObject([{ itemId: 'msg-1', from: 15 }]);
    expect(liveOutput.soFar('task-1')).toEqual([]);
  });

  it('hold only the newest output of a command, and say where it begins', () => {
    const { liveOutput } = new AppEventBus();
    for (let line = 0; line < 100; line += 1) liveOutput.add(run, { kind: 'COMMAND', itemId: 'cmd-1', text: `${'x'.repeat(99)}\n` });

    const [held] = liveOutput.soFar('task-1').map((event) => event.payload as RunOutputPayload);
    expect(held).toMatchObject({ kind: 'COMMAND', from: 4_000 });
    expect(held!.text).toHaveLength(6_000);
  });
});
