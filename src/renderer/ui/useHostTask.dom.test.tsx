import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentItemRecord, AppUpdateEvent, RunOutputPayload, TaskDetailSnapshot } from '../../shared/contracts';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { makeAgentItemRecord, makeRunRecord } from '../../testSupport/rendererRecords';
import { chatThread } from '../model/chat/chatThread';
import { ChatPageHost, testChatHost } from '../../testSupport/chatTestKit';
import { ChatView } from './chat/ChatView';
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
  const said = (from: number, text: string): AppUpdateEvent => ({
    ...changed('run.output'), runId: run.id, payload: { kind: 'MESSAGE', itemId: 'msg-1', text, from } satisfies RunOutputPayload
  });
  // The page opens in the middle of the message: the read says what came before.
  const getTaskDetail = vi.fn().mockResolvedValueOnce({ ...read([]), liveOutput: [said(0, 'Rounding hap')] }).mockResolvedValue(read([stored]));
  const host = testHost({ getTaskDetail });
  renderWithHost(host)(<Conversation />);
  await waitFor(() => expect(screen.getByRole('listitem').textContent).toBe('Rounding hap'));
  act(() => host.emit(said(9, 'happens ')));
  act(() => host.emit(said(17, 'per line.')));
  // As they arrive, on the next frame, in the agent's message, and without reading the task again.
  await waitFor(() => expect(screen.getByRole('listitem').textContent).toBe('Rounding happens per line.'));
  expect(getTaskDetail).toHaveBeenCalledTimes(1);

  act(() => host.emit(changed('run.terminal')));
  await waitFor(() => expect(getTaskDetail).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getAllByRole('listitem').map((message) => message.textContent)).toEqual(['Rounding happens per line.']));
});

// Catches the whole page and every old turn drawn again for each word, and once a second for each read while an agent
// works: a long chat stood still for as long as that took.
it('draws only the turn that is written, for its words and for a read that changed nothing else', async () => {
  const runs = [makeRunRecord({ id: 'old', chatId: taskId, status: 'COMPLETED', providerTurnId: 'turn-1' }),
    makeRunRecord({ id: 'now', chatId: taskId, status: 'RUNNING', providerTurnId: 'turn-2', startedAt: '2026-07-19T13:00:00.000Z' })];
  const said = (id: string, runId: string, text: string, status: AgentItemRecord['status'] = 'COMPLETED') =>
    makeAgentItemRecord({ id, runId, providerItemId: id, type: 'AGENT_MESSAGE', status, payload: { text } });
  // A host gives new records with each read.
  const read = (agentItems: AgentItemRecord[]) => {
    const result = page('Round the tax', [], null);
    return structuredClone({ ...result, detail: { ...result.detail, runs, agentItems } });
  };
  const old = said('answer-1', 'old', 'The first answer.');
  const getTaskDetail = vi.fn().mockResolvedValueOnce(read([old])).mockResolvedValue(read([old, said('answer-2', 'now', 'It is rounded', 'IN_PROGRESS')]));
  const host = testHost({ getTaskDetail });
  const chat = testChatHost();
  const drawn = { page: 0, turns: [] as string[] };
  const turnMark = (runId: string) => { drawn.turns.push(runId); return undefined; };
  function Chat() {
    const task = useHostTask(useHost(), taskId);
    drawn.page += 1;
    return (
      <LiveOutputContext.Provider value={task.live}>
        {task.content?.kind === 'FULL' ? <ChatPageHost host={chat}>{(kept) => <ChatView detail={(task.content as { detail: TaskDetailSnapshot }).detail} chatId={taskId} host={kept} label="Chat" turnMark={turnMark} />}</ChatPageHost> : null}
      </LiveOutputContext.Provider>
    );
  }
  renderWithHost(host)(<Chat />);
  await screen.findByText('The first answer.');
  // A finished turn asks for its mark each time it is drawn.
  await waitFor(() => expect(drawn.turns).toContain('old'));
  const before = drawn.page;
  drawn.turns = [];
  act(() => host.emit({ ...changed('run.output'), runId: 'now', payload: { kind: 'MESSAGE', itemId: 'answer-2', text: 'It is' } satisfies RunOutputPayload }));
  await screen.findByText('It is');
  expect(drawn).toEqual({ page: before, turns: [] });

  act(() => host.emit(changed('run.terminal')));
  await screen.findByText('It is rounded');
  expect(drawn.turns).toEqual([]);
});

it('asks for earlier turns again once the task was read anew, though that read says the same', async () => {
  const newest = () => page('Round the tax', ['r2'], 'r2');
  const getTaskDetail = vi.fn(async (input: { beforeRunId?: string }) => {
    if (input.beforeRunId) throw new Error('It is away.');
    return newest();
  });
  const host = testHost({ getTaskDetail });
  const { result } = renderHook(() => useHostTask(host, taskId));
  await waitFor(() => expect(result.current.earlier).toBeTruthy());
  await act(async () => result.current.earlier!.onLoad());
  await waitFor(() => expect(result.current.earlier?.failed).toBe(true));
  act(() => host.emit(changed('task.updated')));
  await waitFor(() => expect(result.current.earlier?.failed).toBeUndefined());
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
