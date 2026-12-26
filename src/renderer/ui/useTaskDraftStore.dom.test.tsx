import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTaskDraftStore, type KeptDrafts } from './useTaskDraftStore';

afterEach(() => {
  vi.useRealTimers();
});

/** Writes the test answers one by one, as a runner through a hub would. */
function answeredWrites() {
  const calls: Array<{ taskId: string; value: string; answer(error?: Error): void }> = [];
  const write = (taskId: string, value: string) => new Promise<void>((resolve, reject) => {
    calls.push({ taskId, value, answer: (error) => (error ? reject(error) : resolve()) });
  });
  return { calls, write };
}

describe('a task draft written through a hub', () => {
  // Catches a draft written per keystroke, or back to back while its person keeps typing; a message that goes
  // before its draft is written, or waits on one that failed; and a last edit lost as the page goes.
  it('writes a draft at each pause, at once when it is flushed or the page goes, and lets a failed write go', async () => {
    vi.useFakeTimers();
    const { calls, write } = answeredWrites();
    const { result, unmount } = renderHook(() => useTaskDraftStore(write, { delayMs: 800 }));
    act(() => {
      result.current.save('t1', 'R');
      result.current.save('t1', 'Ro');
      vi.advanceTimersByTime(799);
    });
    expect(calls).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(calls.map((call) => call.value)).toEqual(['Ro']);

    // Typing on while it is written, the next write waits for the next pause, not for the write.
    act(() => result.current.save('t1', 'Rou'));
    await act(async () => calls[0]!.answer());
    expect(calls).toHaveLength(1);
    act(() => vi.advanceTimersByTime(800));
    expect(calls.map((call) => call.value)).toEqual(['Ro', 'Rou']);
    await act(async () => calls[1]!.answer());

    // A message about to go writes its draft first, without waiting for a pause.
    act(() => result.current.save('t1', 'Round'));
    let flushed = false;
    await act(async () => {
      void result.current.flush('t1').then(() => { flushed = true; });
    });
    expect(calls.at(-1)!.value).toBe('Round');
    expect(flushed).toBe(false);
    await act(async () => calls.at(-1)!.answer());
    expect(flushed).toBe(true);

    // A write that fails says so, and the flush ends: the message goes on without it.
    act(() => result.current.save('t1', 'Round down'));
    const failing = result.current.flush('t1');
    await act(async () => {
      calls.at(-1)!.answer(new Error('linux-runner is unreachable, so this was not sent.'));
      await failing.catch(() => undefined);
    });
    await expect(failing).rejects.toThrow('linux-runner is unreachable, so this was not sent.');
    expect(result.current.errors.t1).toContain('Draft could not be saved');

    // Left mid-pause, the last edit is written as the page goes.
    act(() => result.current.save('t2', 'Cents'));
    unmount();
    expect(calls.at(-1)).toMatchObject({ taskId: 't2', value: 'Cents' });
  });

  // Catches a draft written at each pause while the runner is away, refused, and reported as not saved
  // beside a message the hub keeps for the runner.
  it('keeps a draft as written while the runner is away, says nothing, and writes it once it is back', async () => {
    vi.useFakeTimers();
    const { calls, write } = answeredWrites();
    const { result, rerender } = renderHook(({ held }) => useTaskDraftStore(write, { delayMs: 800, held, waits: (caught) => caught === away }), {
      initialProps: { held: true }
    });
    act(() => {
      result.current.save('t1', 'Round');
      result.current.save('t1', 'Round down');
      vi.advanceTimersByTime(5_000);
    });
    // A message goes meanwhile: its draft's flush ends at once.
    await act(async () => result.current.flush('t1'));
    expect(calls).toHaveLength(0);
    expect(result.current.errors.t1).toBeUndefined();
    expect(result.current.values.t1).toBe('Round down');

    rerender({ held: false });
    expect(calls.map((call) => call.value)).toEqual(['Round down']);
    // A write the runner refuses as away waits on too, and says nothing.
    await act(async () => calls[0]!.answer(away));
    expect(result.current.errors.t1).toBeUndefined();
    rerender({ held: true });
    rerender({ held: false });
    expect(calls.map((call) => call.value)).toEqual(['Round down', 'Round down']);
    await act(async () => calls[1]!.answer());
    act(() => vi.advanceTimersByTime(5_000));
    expect(calls).toHaveLength(2);
  });

  // Catches a refused write that waits for the next keystroke, so a person who stopped typing leaves the
  // older draft on the runner.
  it('tries again shortly a write refused as away while the page still shows the runner here', async () => {
    vi.useFakeTimers();
    const { calls, write } = answeredWrites();
    const { result, unmount } = renderHook(() => useTaskDraftStore(write, { delayMs: 800, held: false, waits: (caught) => caught === away }));
    act(() => {
      result.current.save('t1', 'Round down');
      vi.advanceTimersByTime(800);
    });
    await act(async () => calls[0]!.answer(away));
    expect(result.current.errors.t1).toBeUndefined();
    act(() => vi.advanceTimersByTime(5_000));
    expect(calls.map((call) => call.value)).toEqual(['Round down', 'Round down']);
    await act(async () => calls[1]!.answer());
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  // Catches words typed while the runner is away that are lost when the person opens another task, as the
  // task's page and its store go; and a kept draft written from another task's page, over what was written
  // since, or tried at every page for good after the runner refused it.
  it('keeps a draft the runner has not taken for its own task\'s page alone, and drops one refused for good', async () => {
    vi.useFakeTimers();
    const { calls, write } = answeredWrites();
    const drafts = new Map<string, string>();
    const keptFor = (taskId: string): KeptDrafts<string> => ({
      all: () => [...drafts].filter(([key]) => key === taskId || key.startsWith(`${taskId}/`)),
      keep: (key, value) => drafts.set(key, value),
      written: (key, value) => {
        if (drafts.get(key) === value) drafts.delete(key);
      },
      drop: (key) => drafts.delete(key)
    });
    const page = (taskId: string, held: boolean) => renderHook(() => useTaskDraftStore(write, {
      delayMs: 800, held, refused: (caught) => caught === gone, kept: keptFor(taskId)
    }));
    const away = page('t1', true);
    act(() => away.result.current.save('t1', 'Round down'));
    act(() => away.result.current.save('t1/side-1/SIDE', 'Why cents?'));
    away.unmount();
    expect(calls).toHaveLength(0);

    // Another task's page, the runner back, neither shows nor writes it.
    const other = page('t2', false);
    expect(other.result.current.values.t1).toBeUndefined();
    expect(calls).toHaveLength(0);
    other.unmount();

    // Its own page shows the words as they were, and writes them once the runner is here.
    const back = page('t1', false);
    expect(back.result.current.values.t1).toBe('Round down');
    expect(back.result.current.values['t1/side-1/SIDE']).toBe('Why cents?');
    expect(calls.map((call) => call.value)).toEqual(['Round down', 'Why cents?']);
    await act(async () => { for (const call of calls) call.answer(); });
    expect(drafts.size).toBe(0);
    back.unmount();

    // One the runner refuses for good goes, rather than being tried at every opening.
    const refusedPage = page('t3', true);
    act(() => refusedPage.result.current.save('t3', 'Cents'));
    refusedPage.unmount();
    const t3 = page('t3', false);
    await act(async () => calls.at(-1)!.answer(gone));
    expect(drafts.has('t3')).toBe(false);
    t3.unmount();
  });
});

const away = new Error('linux-runner is unreachable, so this was not sent.');
const gone = new Error('The runner does not have this task.');
