import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { mainChat, type Chat, type ChatMessage } from '../../shared/chat';
import type { RunRecord } from '../../shared/contracts';
import {
  ChatDeliveryUnknown, ChatJoinRefused, ChatService, ChatStartDeferred,
  type ChatServiceOptions, type ChatTurnPort, type ChatTurnState
} from './ChatService';

const TASK = randomUUID();
const AT = '2026-01-01T00:00:00.000Z';

/** A store of one task's chats in memory, and an agent whose every step the test decides. */
function setup() {
  const chats = new Map<string, Chat>([[TASK, mainChat({ id: TASK, createdAt: AT })]]);
  const messages = new Map<string, ChatMessage[]>();
  const runs = new Map<string, RunRecord>();
  const store = {
    getChat: async (_task: string, id = TASK) => structuredClone(chats.get(id)),
    listChatMessages: async (id: string) => structuredClone(messages.get(id) ?? []),
    listWaitingChats: async () => [...messages].filter(([, list]) => list.some((item) => item.state === 'WAITING' && !item.held))
      .map(([chatId]) => ({ taskId: TASK, chatId, since: AT })),
    updateChat: async (taskId: string, id: string, change: (draft: { chat: Chat; messages: ChatMessage[]; addedIds: string[] }) => unknown, options: { create?: Chat } = {}) => {
      const draft = { chat: structuredClone(chats.get(id) ?? options.create!), messages: structuredClone(messages.get(id) ?? []), addedIds: [] };
      const result = change(draft);
      chats.set(id, draft.chat);
      messages.set(id, draft.messages);
      return structuredClone(result);
    },
    removeChat: async (_task: string, id: string) => { chats.delete(id); messages.delete(id); },
    getRun: async (id: string) => runs.get(id),
    snapshot: async () => ({ runs: [...runs.values()], chatMessages: [...messages.values()].flat() })
  };
  const state: ChatTurnState = { asks: false, takesNextStep: true };
  const run = (id: string, status: RunRecord['status'] = 'RUNNING') => {
    const record = { id, taskId: TASK, chatId: TASK, sessionId: randomUUID(), status, startedAt: new Date().toISOString(), providerTurnId: 'turn' } as RunRecord;
    runs.set(id, record);
    return record;
  };
  const turns = {
    state: vi.fn(async () => ({ ...state })),
    assertFiles: vi.fn(async () => undefined),
    start: vi.fn(async (_chat: Chat, message: ChatMessage) => (state.turn = run(message.runId!))),
    join: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    pauseAfter: vi.fn(() => ({ cause: 'FAILED' as const, detail: 'It broke.' }))
  } satisfies ChatTurnPort;
  const service = new ChatService({ store, turns, events: { emit: vi.fn() } } as unknown as ChatServiceOptions);
  const all = () => messages.get(TASK) ?? [];
  const send = async (text: string, rest: Partial<Parameters<ChatService['send']>[0]> = {}) => {
    const sent = await service.send({ taskId: TASK, id: randomUUID(), text, ...rest });
    await service.settled(TASK);
    return sent;
  };
  /** The turn under way ends, as its agent reports it. */
  const end = async (status: RunRecord['status'] = 'COMPLETED') => {
    const ended = { ...state.turn!, status };
    runs.set(ended.id, ended);
    state.turn = undefined;
    await service.turnEnded(ended, TASK);
    await service.settled(TASK);
  };
  const states = () => all().map((item) => [item.text, item.state, ...(item.held ? ['held'] : [])]);
  return { service, turns, state, run, runs, chats, all, send, end, states };
}

describe('ChatService', () => {
  it('stores the words before anything starts, and a repeated send changes nothing', async () => {
    const chat = setup();
    const id = randomUUID();
    const first = await chat.service.send({ taskId: TASK, id, text: 'Fix it' });
    expect(first.state).toBe('WAITING');
    await chat.service.settled(TASK);
    await chat.service.send({ taskId: TASK, id, text: 'Fix it' });
    await chat.service.settled(TASK);
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
    expect(chat.states()).toEqual([['Fix it', 'READ']]);
    await expect(chat.service.send({ taskId: TASK, id, text: 'Other words' })).rejects.toThrow('already been used');
  });

  it('keeps every message written during work and sends each in its order', async () => {
    const chat = setup();
    await chat.send('one');
    chat.state.takesNextStep = false;
    await chat.send('two');
    await chat.send('three');
    expect(chat.states()).toEqual([['one', 'READ'], ['two', 'WAITING'], ['three', 'WAITING']]);
    await chat.end();
    await chat.end();
    await chat.end();
    expect(chat.turns.start.mock.calls.map(([, message]) => message.text)).toEqual(['one', 'two', 'three']);
  });

  it('calls a joined message read only once the turn that took it ends well', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('and this');
    expect(chat.turns.join).toHaveBeenCalledTimes(1);
    expect(chat.states().at(-1)).toEqual(['and this', 'HANDED_OVER']);
    await chat.end();
    expect(chat.states().at(-1)).toEqual(['and this', 'READ']);
  });

  it('does not know what became of a joined message whose turn was cut, and never sends it again by itself', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('and this');
    await chat.end('LOST');
    expect(chat.states().at(-1)).toEqual(['and this', 'NOT_KNOWN']);
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
    await chat.service.resend({ taskId: TASK, id: chat.all().at(-1)!.id });
    await chat.service.settled(TASK);
    expect(chat.turns.start).toHaveBeenCalledTimes(2);
  });

  it('opens the next turn with a message that the running one did not take', async () => {
    const chat = setup();
    await chat.send('one');
    chat.turns.join.mockRejectedValueOnce(new ChatJoinRefused('It ended.'));
    await chat.send('too late');
    expect(chat.states().at(-1)).toEqual(['too late', 'WAITING']);
    expect(chat.turns.join).toHaveBeenCalledTimes(1);
    await chat.end();
    expect(chat.states().at(-1)).toEqual(['too late', 'READ']);
  });

  it('holds what waits when the person stops, and one Resume sends all of it', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('two', { delivery: 'AFTER_TURN' });
    await chat.send('three', { delivery: 'AFTER_TURN' });
    // Held before the agent hears the stop, so that nothing starts as its turn ends.
    chat.turns.stop.mockImplementationOnce(async () => { expect(chat.all().slice(1).every((message) => message.held)).toBe(true); });
    await chat.service.stop({ taskId: TASK });
    expect(chat.turns.stop).toHaveBeenCalledTimes(1);
    await chat.end('INTERRUPTED');
    expect(chat.states().slice(1)).toEqual([['two', 'WAITING', 'held'], ['three', 'WAITING', 'held']]);
    expect(chat.chats.get(TASK)!.pause?.cause).toBe('STOPPED');
    await chat.service.resume({ taskId: TASK });
    await chat.service.settled(TASK);
    expect(chat.states()[1]).toEqual(['two', 'READ']);
    expect(chat.chats.get(TASK)!.pause).toBeUndefined();
  });

  it('starts with new words after a stop and leaves the held ones', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('two', { delivery: 'AFTER_TURN' });
    const correction = chat.send('no, this', { stopFirst: true });
    await correction;
    expect(chat.turns.stop).toHaveBeenCalledTimes(1);
    await chat.end('INTERRUPTED');
    expect(chat.states()).toEqual([['one', 'READ'], ['two', 'WAITING', 'held'], ['no, this', 'READ']]);
  });

  it('holds what waits behind a turn that failed, with its cause', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('two', { delivery: 'AFTER_TURN' });
    await chat.end('FAILED');
    expect(chat.states().at(-1)).toEqual(['two', 'WAITING', 'held']);
    expect(chat.chats.get(TASK)!.pause).toMatchObject({ cause: 'FAILED', detail: 'It broke.' });
  });

  it('keeps a message that no agent can take now, and says why', async () => {
    const chat = setup();
    chat.turns.start.mockRejectedValueOnce(new ChatStartDeferred({ cause: 'SIGNED_OUT', detail: 'Sign in again.' }));
    await chat.send('one');
    expect(chat.states()).toEqual([['one', 'WAITING', 'held']]);
    expect(chat.chats.get(TASK)!.pause).toMatchObject({ cause: 'SIGNED_OUT', detail: 'Sign in again.' });
    expect(chat.all()[0]!.runId).toBeUndefined();
  });

  it('waits for a free place without a word lost, and goes out when one is free', async () => {
    const chat = setup();
    chat.state.blocker = { kind: 'CAPACITY', working: 6 };
    await chat.send('one');
    expect(chat.states()).toEqual([['one', 'WAITING']]);
    expect(Object.values(await chat.service.waitCauses(TASK))).toEqual([{ kind: 'CAPACITY', working: 6 }]);
    delete chat.state.blocker;
    await chat.service.pumpAll();
    await chat.service.settled(TASK);
    expect(chat.states()).toEqual([['one', 'READ']]);
  });

  it('shows the words of a start that failed, and does not know one without an answer', async () => {
    const chat = setup();
    chat.turns.start.mockRejectedValueOnce(new Error('This model does not exist.'));
    await chat.send('one');
    expect(chat.all()[0]).toMatchObject({ state: 'NOT_SENT', detail: 'This model does not exist.' });
    chat.turns.start.mockRejectedValueOnce(new ChatDeliveryUnknown('No answer.'));
    await chat.send('two');
    expect(chat.all()[1]!.state).toBe('NOT_KNOWN');
  });

  it('keeps a message that the person changes, and those behind it, until they are done', async () => {
    const chat = setup();
    await chat.send('one');
    const two = await chat.send('two', { delivery: 'AFTER_TURN' });
    await chat.send('three', { delivery: 'AFTER_TURN' });
    await chat.service.holdForEdit({ taskId: TASK, id: two.id, editing: true });
    await chat.end();
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
    await chat.service.edit({ taskId: TASK, id: two.id, text: 'two, better', expected: 'two' });
    await chat.service.settled(TASK);
    expect(chat.turns.start.mock.calls[1]![1].text).toBe('two, better');
    await expect(chat.service.edit({ taskId: TASK, id: two.id, text: 'late' })).rejects.toThrow('has this message already');
  });

  it('sends nothing by itself after a restart, and settles what was on its way by the stored turn', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('joined');
    await chat.send('two', { delivery: 'AFTER_TURN' });
    chat.runs.set(chat.state.turn!.id, { ...chat.state.turn!, status: 'LOST' });
    await chat.service.recover();
    expect(chat.states()).toEqual([['one', 'READ'], ['joined', 'NOT_KNOWN'], ['two', 'WAITING', 'held']]);
    expect(chat.chats.get(TASK)!.pause?.cause).toBe('APP_CLOSED');
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
  });

  it('does not send words again by itself or by Resume that were on their way when the app closed', async () => {
    const chat = setup();
    // The host ends while the agent gets the words, or before they left.
    for (const [status, state] of [['STARTING', 'NOT_KNOWN'], ['QUEUED', 'WAITING']] as const) {
      const message = (await chat.service.send({ taskId: TASK, id: randomUUID(), text: status }));
      await chat.service.settled(TASK);
      const stored = chat.all().find((item) => item.id === message.id)!;
      stored.state = 'WAITING';
      stored.runId = randomUUID();
      const { providerTurnId: _none, ...run } = chat.run(stored.runId, status);
      chat.runs.set(run.id, run);
      await chat.service.recover();
      expect(chat.all().find((item) => item.id === message.id)!.state).toBe(state);
    }
  });

  it('empties the stored draft with the message that it became', async () => {
    const chat = setup();
    await chat.service.update({ taskId: TASK, draft: 'one ' });
    await chat.send('one');
    expect(chat.chats.get(TASK)!.draft).toBeUndefined();
  });
});
