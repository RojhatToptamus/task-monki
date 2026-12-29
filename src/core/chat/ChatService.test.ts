import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { mainChat, type Chat, type ChatMessage, type ChatPause } from '../../shared/chat';
import type { RunRecord } from '../../shared/contracts';
import { git } from '../git/gitCli';
import { validateChat, validateChatMessage } from '../storage/currentStoreValidation';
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
      if (!chats.has(id) && !options.create) throw new Error('This chat is gone.');
      const draft = { chat: structuredClone(chats.get(id) ?? options.create!), messages: structuredClone(messages.get(id) ?? []), addedIds: [] };
      const result = change(draft);
      // As the real store does: what it refuses is not kept.
      validateChat(draft.chat as unknown as Record<string, unknown>);
      for (const message of draft.messages) validateChatMessage(message as unknown as Record<string, unknown>);
      chats.set(id, draft.chat);
      messages.set(id, draft.messages);
      return structuredClone(result);
    },
    removeChat: async (_task: string, id: string, when?: (chat: Chat, list: ChatMessage[]) => boolean) => {
      if (when && !when(chats.get(id)!, messages.get(id) ?? [])) return;
      chats.delete(id);
      messages.delete(id);
    },
    getRun: async (id: string) => runs.get(id),
    snapshot: async () => ({ tasks: [], runs: [...runs.values()], chats: [...chats.values()], chatMessages: [...messages.values()].flat() })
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
    start: vi.fn(async (_chat: Chat, message: ChatMessage, _stopped?: () => boolean) => (state.turn = run(message.runId!))),
    join: vi.fn(async (_run: RunRecord, _message: ChatMessage) => undefined as void),
    stop: vi.fn(async (_run: RunRecord, _force: boolean) => undefined),
    chatsBeside: vi.fn(async (_run: RunRecord) => 0),
    pauseAfter: vi.fn((_run: RunRecord): Omit<ChatPause, 'at'> => ({ cause: 'FAILED', detail: 'It broke.' }))
  } satisfies ChatTurnPort;
  const open = () => new ChatService({ store, turns, events: { emit: vi.fn() } } as unknown as ChatServiceOptions);
  const service = open();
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
  return { service, open, turns, state, run, runs, chats, all, send, end, states };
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
    const tried = chat.all().at(-1)!.createdAt;
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    await chat.service.resend({ taskId: TASK, id: chat.all().at(-1)!.id });
    // Its turn counts from the new try.
    expect(chat.all().at(-1)!.createdAt > tried).toBe(true);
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

  // Catches a chat that shows a person three lines of Git and the path of its program.
  it('says in one sentence that Git failed, and keeps the words of Git behind it until the message goes out again', async () => {
    const chat = setup();
    const failure = await git(os.tmpdir(), ['rev-parse', '--verify', 'nowhere^{commit}']).catch((error: unknown) => error);
    chat.turns.start.mockRejectedValueOnce(new Error('The start failed.', { cause: failure }));
    await chat.send('one');
    const [message] = chat.all();
    expect(message).toMatchObject({ state: 'NOT_SENT', detail: 'Git failed.', output: expect.stringContaining('fatal: ') });
    await chat.service.resend({ taskId: TASK, id: message!.id });
    await chat.service.settled(TASK);
    expect(chat.all().find(({ state }) => state === 'READ')).not.toHaveProperty('output');
  });

  it('shows the words of a start that failed, and does not know one without an answer', async () => {
    const chat = setup();
    chat.turns.start.mockRejectedValueOnce(new Error('fatal: not a valid object name\n'));
    await chat.send('one');
    expect(chat.all()[0]).toMatchObject({ state: 'NOT_SENT', detail: 'fatal: not a valid object name' });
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

  /** Runs `step` once while the dispatcher, which read the messages already, asks what the agent does. */
  const meanwhile = (chat: ReturnType<typeof setup>, step: () => Promise<unknown>) => {
    chat.turns.state.mockImplementationOnce(async () => {
      await step();
      return { ...chat.state };
    });
  };

  it('starts nothing that was stopped while it looked, and sends it once with Resume', async () => {
    const chat = setup();
    meanwhile(chat, () => chat.service.stop({ taskId: TASK }));
    await chat.send('one');
    expect(chat.states()).toEqual([['one', 'WAITING', 'held']]);
    expect(chat.turns.start).not.toHaveBeenCalled();
    await chat.service.resume({ taskId: TASK });
    await chat.service.settled(TASK);
    expect(chat.states()).toEqual([['one', 'READ']]);
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
  });

  it('gives a turn the words as they are when they go, and none that was taken back', async () => {
    const chat = setup();
    await chat.send('one');
    const edited = randomUUID();
    meanwhile(chat, () => chat.service.edit({ taskId: TASK, id: edited, text: 'two, better' }));
    await chat.send('two', { id: edited });
    expect(chat.turns.join).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ text: 'two, better' }));
    const removed = randomUUID();
    meanwhile(chat, () => chat.service.edit({ taskId: TASK, id: removed }));
    await chat.send('three', { id: removed });
    expect(chat.turns.join).toHaveBeenCalledTimes(1);
    expect(chat.chats.get(TASK)!.pause).toBeUndefined();
  });

  it('holds what waits behind a failure, also when it looks again before the end of the turn arrived', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('two', { delivery: 'AFTER_TURN' });
    const failed = { ...chat.state.turn!, status: 'FAILED' as const, endedAt: new Date().toISOString() };
    chat.runs.set(failed.id, failed);
    chat.state.turn = undefined;
    chat.state.ended = failed;
    // Another chat ended, or a request changed.
    await chat.service.pumpAll();
    await chat.service.settled(TASK);
    expect(chat.states()).toEqual([['one', 'READ'], ['two', 'WAITING', 'held']]);
    // What the person writes since goes out.
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    await chat.send('three');
    await chat.service.turnEnded(failed, TASK);
    await chat.service.settled(TASK);
    expect(chat.states()).toEqual([['one', 'READ'], ['two', 'WAITING', 'held'], ['three', 'READ']]);
  });

  it('sends what was written with or after a Stop, however long the agent takes to end', async () => {
    const chat = setup();
    await chat.send('one');
    await chat.send('instead', { stopFirst: true });
    expect(chat.turns.stop).toHaveBeenCalledTimes(1);
    expect(chat.states()).toEqual([['one', 'READ'], ['instead', 'WAITING']]);
    await chat.end('INTERRUPTED');
    expect(chat.states()).toEqual([['one', 'READ'], ['instead', 'READ']]);
    await chat.service.stop({ taskId: TASK });
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    await chat.send('and this');
    await chat.end('INTERRUPTED');
    expect(chat.states().at(-1)).toEqual(['and this', 'READ']);
  });

  it('holds the message that was still starting when another one came with a Stop', async () => {
    const chat = setup();
    let begin!: () => void;
    chat.turns.start.mockImplementationOnce(async (_chat, _message, stopped?: () => boolean) => {
      await new Promise<void>((resolve) => { begin = resolve; });
      if (stopped?.()) throw new ChatStartDeferred({ cause: 'STOPPED' });
      throw new Error('It was not stopped.');
    });
    await chat.service.send({ taskId: TASK, id: randomUUID(), text: 'one' });
    await vi.waitFor(() => expect(begin).toBeDefined());
    await chat.service.send({ taskId: TASK, id: randomUUID(), text: 'instead', stopFirst: true });
    begin();
    await chat.service.settled(TASK);
    expect(chat.states()).toEqual([['one', 'WAITING', 'held'], ['instead', 'READ']]);
  });

  it('holds a message that the stopped turn did not take after all', async () => {
    const chat = setup();
    await chat.send('one');
    let refuse!: () => void;
    chat.turns.join.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = () => reject(new ChatJoinRefused('It ends.')); }));
    await chat.service.send({ taskId: TASK, id: randomUUID(), text: 'two' });
    await vi.waitFor(() => expect(refuse).toBeDefined());
    await chat.service.stop({ taskId: TASK });
    refuse();
    await chat.end('INTERRUPTED');
    expect(chat.states()).toEqual([['one', 'READ'], ['two', 'WAITING', 'held']]);
    expect(chat.turns.start).toHaveBeenCalledTimes(1);
  });

  it('ends a turn whose chat was removed while it started, because nobody could stop it any more', async () => {
    const chat = setup();
    const side = randomUUID();
    let begin!: () => void;
    chat.turns.start.mockImplementationOnce(async (_chat, message) => {
      await new Promise<void>((resolve) => { begin = resolve; });
      return chat.run(message.runId!);
    });
    await chat.service.send({ taskId: TASK, chatId: side, side: 'SIDE', id: randomUUID(), text: 'Why?' });
    await vi.waitFor(() => expect(begin).toBeDefined());
    chat.chats.delete(side);
    begin();
    await chat.service.settled(side);
    expect(chat.turns.stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'RUNNING' }), false);
  });

  it('lets a message go that the person forgot in the field', async () => {
    vi.useFakeTimers();
    try {
      const chat = setup();
      await chat.send('one');
      const waiting = await chat.send('two', { delivery: 'AFTER_TURN' });
      await chat.service.holdForEdit({ taskId: TASK, id: waiting.id, editing: true });
      await chat.end();
      expect(chat.states().at(-1)).toEqual(['two', 'WAITING']);
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      await chat.service.settled(TASK);
      expect(chat.states().at(-1)).toEqual(['two', 'READ']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('begins a side chat with its first unsent word, names it by the first that goes out, and keeps no empty one', async () => {
    const chat = setup();
    const chatId = randomUUID();
    const update = (change: object) => chat.service.update({ taskId: TASK, chatId, side: 'SIDE', ...change });
    await update({ read: true });
    expect(chat.chats.has(chatId)).toBe(false);
    await update({ draft: 'Why' });
    expect(chat.chats.get(chatId)).toMatchObject({ kind: 'SIDE', draft: 'Why' });
    await update({ draft: '' });
    expect(chat.chats.has(chatId)).toBe(false);
    await update({ settings: { runtimeId: 'codex', model: 'small' } });
    await chat.service.send({ taskId: TASK, chatId, side: 'SIDE', id: randomUUID(), text: 'Why a parser?' });
    await chat.service.settled(chatId);
    expect(chat.chats.get(chatId)).toMatchObject({ title: 'Why a parser?', settings: { model: 'small' } });
    await expect(chat.service.update({ taskId: TASK, chatId: randomUUID(), draft: 'Lost' })).rejects.toThrow('This chat is gone.');
  });

  it('empties the stored draft with the message that it became', async () => {
    const chat = setup();
    await chat.service.update({ taskId: TASK, draft: 'one ' });
    await chat.send('one');
    expect(chat.chats.get(TASK)!.draft).toBeUndefined();
  });
});

describe('A chat that goes on by itself when a limit ends', () => {
  const MINUTE = 60_000;
  const until = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
  const later = (minutes: number) => Date.now() + minutes * MINUTE;

  /** A chat whose first turn a limit stopped, with what waited behind it. */
  async function stopped(waiting: string[] = [], ends = until(30)) {
    const chat = setup();
    const limit = (at?: string) => chat.turns.pauseAfter.mockImplementation(() => ({ cause: 'LIMIT', runtimeId: 'codex', ...(at ? { until: at } : {}) }));
    /** The turn under way ends, and stays the chat's last one. */
    const end = async (status: RunRecord['status'] = 'FAILED') => {
      const turn = chat.state.turn!;
      await chat.end(status);
      chat.state.ended = chat.runs.get(turn.id)!;
    };
    limit(ends);
    await chat.send('one');
    for (const text of waiting) await chat.send(text, { delivery: 'AFTER_TURN' });
    await end();
    const plan = () => chat.chats.get(TASK)!.goesOn;
    const goOn = async (now: number, service = chat.service) => {
      await service.goOnNow(now);
      await service.settled(TASK);
    };
    const started = () => chat.turns.start.mock.calls.map(([, message]) => message.text);
    return { ...chat, limit, end, plan, goOn, started, ends, choose: (goesOn = true) => chat.service.update({ taskId: TASK, goesOn }) };
  }

  it('waits for its time, then says to continue, once', async () => {
    const chat = await stopped();
    await chat.choose();
    expect(chat.plan()).toEqual({ at: chat.ends, runId: chat.state.ended!.id });
    await chat.goOn(later(29));
    expect(chat.started()).toEqual(['one']);
    await Promise.all([chat.goOn(later(31)), chat.goOn(later(31))]);
    await chat.goOn(later(60));
    expect(chat.started()).toEqual(['one', 'Continue']);
    await chat.end('COMPLETED');
    expect(chat.plan()).toBeUndefined();
  });

  it('sends what was held in place of a word of its own', async () => {
    const chat = await stopped(['two', 'three']);
    await chat.choose();
    await chat.goOn(later(31));
    expect(chat.started()).toEqual(['one', 'two']);
    await chat.end('COMPLETED');
    expect(chat.started()).toEqual(['one', 'two', 'three']);
  });

  it.each([
    ['takes it back', (chat: Awaited<ReturnType<typeof stopped>>) => chat.choose(false), ['one']],
    ['writes on', (chat: Awaited<ReturnType<typeof stopped>>) => chat.send('two'), ['one', 'two']],
    ['resumes', (chat: Awaited<ReturnType<typeof stopped>>) => chat.service.resume({ taskId: TASK }), ['one']],
    ['stops the chat', (chat: Awaited<ReturnType<typeof stopped>>) => chat.service.stop({ taskId: TASK }), ['one']],
    ['archives its task', (chat: Awaited<ReturnType<typeof stopped>>) => chat.service.rest(TASK), ['one']]
  ])('does nothing where the person %s before', async (_what, act, words) => {
    const chat = await stopped();
    await chat.choose();
    await act(chat);
    expect(chat.plan()).toBeUndefined();
    if (chat.state.turn) await chat.end('COMPLETED');
    await chat.goOn(later(31));
    expect(chat.started()).toEqual(words);
  });

  it('does nothing where another turn was the last one meanwhile', async () => {
    const chat = await stopped();
    await chat.choose();
    chat.state.ended = chat.run(randomUUID(), 'COMPLETED');
    await chat.goOn(later(31));
    expect(chat.started()).toEqual(['one']);
    expect(chat.plan()).toBeUndefined();
  });

  it('tries again while the limit still holds, and leaves it to the person after three more times', async () => {
    const chat = await stopped();
    await chat.choose();
    // The agent names no new end.
    chat.limit();
    await chat.goOn(later(31));
    await chat.end();
    for (const tries of [1, 2, 3]) {
      expect(chat.plan()).toMatchObject({ tries, runId: chat.state.ended!.id });
      await chat.goOn(Date.parse(chat.plan()!.at) - MINUTE);
      expect(chat.started()).toHaveLength(tries + 1);
      await chat.goOn(Date.parse(chat.plan()!.at));
      expect(chat.started()).toHaveLength(tries + 2);
      await chat.end();
    }
    expect(chat.plan()).toBeUndefined();
  });

  it('does not wait for a limit that ends much later, and does not try again after another failure', async () => {
    for (const next of [{ cause: 'LIMIT', until: until(3 * 24 * 60) }, { cause: 'FAILED' }] as const) {
      const chat = await stopped();
      await chat.choose();
      chat.turns.pauseAfter.mockImplementation(() => next);
      await chat.goOn(later(31));
      await chat.end();
      expect(chat.plan()).toBeUndefined();
    }
  });

  it('is not offered where nobody knows when the limit ends', async () => {
    const chat = await stopped();
    chat.limit();
    await expect(chat.choose()).rejects.toThrow('not known when the limit ends');
  });

  it('goes on after a restart, also where its time passed while the app was closed or the computer slept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() });
    try {
      const chat = await stopped(['two']);
      await chat.choose();
      await chat.service.close();
      const again = chat.open();
      await again.recover();
      await vi.advanceTimersByTimeAsync(25_000);
      expect(chat.started()).toEqual(['one']);
      // The clock moved on for hours, and the timer only for its own seconds, as after a sleep.
      vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
      await vi.advanceTimersByTimeAsync(25_000);
      await again.settled(TASK);
      expect(chat.started()).toEqual(['one', 'two']);
      await again.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on no second time where the app closed during the turn that it began', async () => {
    const chat = await stopped();
    await chat.choose();
    await chat.goOn(later(31));
    chat.state.ended = { ...chat.state.turn!, status: 'FAILED' };
    chat.runs.set(chat.state.ended.id, chat.state.ended);
    chat.state.turn = undefined;
    const again = chat.open();
    await again.recover();
    expect(chat.plan()).toBeUndefined();
    await chat.goOn(later(600), again);
    expect(chat.started()).toEqual(['one', 'Continue']);
  });
});
