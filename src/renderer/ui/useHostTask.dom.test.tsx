import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentItemRecord, AppUpdateEvent, RunOutputPayload, TaskDetailSnapshot } from '../../shared/contracts';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { makeAgentItemRecord, makeRunRecord } from '../../testSupport/rendererRecords';
import { chatThread } from '../model/chat/chatThread';
import { useHost } from './hostContext';
import { LiveOutputContext, useLiveOutput } from './liveOutputContext';
import { useHostTask } from './useHostTask';

const taskId = 'task-1';

/** A page of `taskId`'s detail holding `runIds`, with `title` as the task's. */
function page(title: string, runIds: string[], olderBeforeRunId: string | null): TaskDetailPage {
  const none = Object.fromEntries(['agentSessions', 'agentItems', 'agentPlanRevisions', 'agentUsageSnapshots',
    'agentSettingsObservations', 'agentSubagentObservations', 'interactionRequests', 'artifacts', 'chatMessages', 'gitSnapshots',
    'worktrees', 'events', 'attachments', 'textExcerpts'].map((key) => [key, []]));
  return {
    kind: 'FULL',
    detail: { ...none, chats: [{ id: taskId, taskId, kind: 'MAIN' }], chatDrafts: {}, task: { id: taskId, title }, runs: runIds.map((id) => ({ id, startedAt: id })) } as unknown as TaskDetailSnapshot,
    paging: { totalRuns: 3, includedRuns: runIds.length, olderBeforeRunId, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

/** The open task as a page shows it: its title, its runs, and Load earlier while there are older ones. */
function Probe() {
  const read = useHostTask(useHost(), taskId);
  const detail = read.content?.kind === 'FULL' ? read.content.detail : undefined;
  return (
    <>
      <h1>{detail?.task.title ?? 'Loading'}</h1>
      <p>{detail?.runs.map((run) => run.id).join(' ')}</p>
      {read.earlier ? <button type="button" onClick={read.earlier.onLoad}>Load earlier</button> : null}
    </>
  );
}

const changed = (type: AppUpdateEvent['type']): AppUpdateEvent => ({ type, scope: { kind: 'TASK', taskId }, payload: null, at: new Date().toISOString() });

it('keeps the newest read of the task when an older one answers after it', async () => {
  const first = deferred<TaskDetailPage>();
  const second = deferred<TaskDetailPage>();
  const getTaskDetail = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const host = testHost({ getTaskDetail });
  renderWithHost(host)(<Probe />);
  // The task changes before its first read answers: it is read again.
  act(() => host.emit(changed('task.updated')));
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(2));
  await act(async () => second.resolve(page('Round the tax (renamed)', ['r3'], null)));
  await act(async () => first.resolve(page('Round the tax', ['r3'], null)));
  expect(screen.getByRole('heading').textContent).toBe('Round the tax (renamed)');
});

// A read held through a hub takes one of the person's places there until the runner answers, so reads the
// page no longer waits for would make fast opens answer as busy.
it('stops an older read of the task once a newer one starts, and the last one when the page leaves', async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const getTaskDetail = vi.fn((_input: unknown, call?: { signal?: AbortSignal }) => {
    signals.push(call?.signal);
    return new Promise<TaskDetailPage>(() => undefined);
  });
  const host = testHost({ getTaskDetail });
  const view = renderWithHost(host)(<Probe />);
  act(() => host.emit(changed('task.updated')));
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(2));
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, false]);
  view.unmount();
  expect(signals[1]?.aborted).toBe(true);
});

it('loads a local task\'s earlier turns, the page before the oldest read, and keeps them as the newest page is read again', async () => {
  const getTaskDetail = vi.fn(async (input: { taskId: string; beforeRunId?: string }) =>
    (input.beforeRunId === 'r2' ? page('Round the tax', ['r1'], null) : page('Round the tax', ['r2', 'r3'], 'r2')));
  const host = testHost({ getTaskDetail });
  renderWithHost(host)(<Probe />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load earlier' }));
  await waitFor(() => expect(screen.getByText('r1 r2 r3')).toBeTruthy());
  expect(getTaskDetail).toHaveBeenLastCalledWith({ taskId, beforeRunId: 'r2' });
  // The first turn is shown: nothing earlier is offered.
  expect(screen.queryByRole('button', { name: 'Load earlier' })).toBeNull();
  act(() => host.emit(changed('run.terminal')));
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(3));
  expect(screen.getByText('r1 r2 r3')).toBeTruthy();
});

/** What the agent said in the open task's chat, given the words streamed since the last read. */
function Conversation() {
  const read = useHostTask(useHost(), taskId);
  const detail = read.content?.kind === 'FULL' ? read.content.detail : undefined;
  return <LiveOutputContext.Provider value={read.live}>{detail ? <Said detail={detail} /> : null}</LiveOutputContext.Provider>;
}

function Said({ detail }: { detail: TaskDetailSnapshot }) {
  const { blocks } = chatThread(detail, detail.chats[0]!, { live: useLiveOutput(), takesNextStep: false });
  return <ul>{blocks.flatMap((block) => (block.kind === 'turn' ? block.turn.parts : [])).map((part) => (part.kind === 'message' ? <li key={part.key}>{part.text}</li> : null))}</ul>;
}

it('shows the agent\'s words in the running turn as they stream, and the stored message in their place once it is read', async () => {
  const run = makeRunRecord({ status: 'RUNNING', chatId: taskId });
  const read = (agentItems: AgentItemRecord[]) => {
    const result = page('Round the tax', [], null);
    return { ...result, detail: { ...result.detail, runs: [run], agentItems } };
  };
  const stored = makeAgentItemRecord({ type: 'AGENT_MESSAGE', providerItemId: 'msg-1', status: 'COMPLETED', payload: { text: 'Rounding happens per line.' } });
  const getTaskDetail = vi.fn().mockResolvedValueOnce(read([])).mockResolvedValue(read([stored]));
  const host = testHost({ getTaskDetail });
  renderWithHost(host)(<Conversation />);
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(1));
  const said = (text: string): AppUpdateEvent => ({
    ...changed('run.output'), runId: run.id, payload: { kind: 'MESSAGE', itemId: 'msg-1', text } satisfies RunOutputPayload
  });
  act(() => host.emit(said('Rounding happens ')));
  act(() => host.emit(said('per line.')));
  // As they arrive, on the next frame, in the agent's message, and without reading the task again.
  await waitFor(() => expect(screen.getByRole('listitem').textContent).toBe('Rounding happens per line.'));
  expect(getTaskDetail).toHaveBeenCalledTimes(1);

  act(() => host.emit(changed('run.terminal')));
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getAllByRole('listitem').map((message) => message.textContent)).toEqual(['Rounding happens per line.']));
});

// Catches a change undone: the page opened again showed the settings of before a step, and the next
// change of one of them saved all of them.
it('does not show the task of before a step again when the page is left before the step\'s read answers', async () => {
  const getTaskDetail = vi.fn().mockResolvedValueOnce(page('Before', ['r3'], null)).mockReturnValue(new Promise(() => undefined));
  const host = testHost({ getTaskDetail });
  const open = () => renderHook(() => useHostTask(host, taskId));
  const first = open();
  await waitFor(() => expect(first.result.current.content?.kind).toBe('FULL'));
  act(() => { void first.result.current.refresh(); });
  first.unmount();
  expect(open().result.current.content).toBeUndefined();
});
