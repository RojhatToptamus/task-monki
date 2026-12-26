import { describe, expect, it, vi } from 'vitest';
import { mainChat } from '../../../shared/chat';
import { testHost } from '../../../testSupport/hostTestKit';
import { makeChatRecords, makeTaskRecord } from '../../../testSupport/rendererRecords';
import type { HubHostClient } from '../../api/hubHost';
import { hubChatHost, localChatHost } from './chatHostBinding';
import { WritingDesk } from './writing';

const task = makeTaskRecord();
const detail = makeChatRecords({ task, chats: [mainChat(task), { ...mainChat(task), id: 'side-1', kind: 'SIDE' }, { ...mainChat(task), id: 'preview-1', kind: 'PREVIEW' }] });
const writes = { desk: new WritingDesk(), hostId: 'host-1' };
const message = (chatId?: string) => ({ id: 'message-1', text: 'Why?', ...(chatId ? { chatId } : {}) });

describe('the chats of a runner\'s task', () => {
  function bind(driving: boolean, choice: Parameters<typeof hubChatHost>[0]['choice'] = () => undefined) {
    const called: Array<[string, unknown, unknown]> = [];
    const answer = (op: string) => vi.fn(async (input: unknown, options?: unknown) => { called.push([op, input, options]); });
    const remote = Object.fromEntries(['sendChatMessage', 'sendSideChatMessage', 'stopChat', 'stopSideChat', 'updateChat'].map((op) => [op, answer(op)]));
    const host = hubChatHost({
      client: { ops: {}, native: {}, remote } as unknown as HubHostClient, taskId: task.id, detail, driving, writes, agents: undefined,
      choice, warm: () => undefined, refresh: async () => undefined, command: (_op, work) => work()
    });
    return { host, called };
  }

  // Someone who does not drive may ask beside the task; the runner refuses them the task's own chat.
  it('asks and stops beside the task as anyone may, and in the task\'s own chat and the preview\'s as its driver', async () => {
    const { host, called } = bind(true);
    for (const chatId of [undefined, 'side-1', 'preview-1']) await host.writing!.send(message(chatId));
    await host.writing!.send({ ...message('new-side'), side: 'SIDE' });
    for (const chatId of [task.id, 'side-1', 'preview-1']) await host.writing!.stop(chatId);
    expect(called.map(([op]) => op)).toEqual(['sendChatMessage', 'sendSideChatMessage', 'sendChatMessage', 'sendSideChatMessage', 'stopChat', 'stopSideChat', 'stopChat']);
  });

  it('sends each message under its own id, so one sent again after a lost answer stands once', async () => {
    const { host, called } = bind(true);
    await host.writing!.send(message());
    await host.writing!.send(message('side-1'));
    expect(called.map(([, , options]) => options)).toEqual([{ commandId: 'message-1' }, { commandId: 'message-1' }]);
  });

  it('takes the driver\'s choice of model and a fresh start to the runner', async () => {
    const { host, called } = bind(true, (settings) => (settings?.model ? { model: settings.model } : undefined));
    await host.update({ chatId: task.id, settings: { runtimeId: 'codex', model: 'gpt-5.5', sandbox: 'DANGER_FULL_ACCESS' } });
    await host.update({ chatId: task.id, fresh: true });
    // Access stays the operator's.
    expect(called.map(([, input]) => input)).toEqual([
      { taskId: task.id, chatId: task.id, choice: { model: 'gpt-5.5' } }, { taskId: task.id, chatId: task.id, fresh: true }
    ]);
  });

  it('gives someone who does not drive no way back, no files and nothing to point at', () => {
    const { host } = bind(false);
    expect([host.mainIsRead, host.writing!.versions, host.writing!.files, host.suggest]).toEqual([true, undefined, undefined, undefined]);
    expect(bind(true).host.mainIsRead).toBeUndefined();
  });
});

describe('the chats of a task on This computer', () => {
  it('asks beside the task through the way that can change no file, whether the chat is new or known', async () => {
    const sendChatMessage = vi.fn(async () => undefined);
    const sendSideChatMessage = vi.fn(async () => undefined);
    const host = localChatHost({
      client: testHost({ sendChatMessage, sendSideChatMessage }), taskId: task.id, detail, writes, agents: undefined, agentsReading: false,
      warm: () => undefined, refresh: async () => undefined, track: (work) => work(), openChat: () => undefined
    });
    await host.writing!.send(message(task.id));
    await host.writing!.send(message('side-1'));
    await host.writing!.send({ ...message('new-side'), side: 'SIDE' });
    expect(sendChatMessage).toHaveBeenCalledOnce();
    expect(sendSideChatMessage.mock.calls).toEqual([
      [expect.objectContaining({ chatId: 'side-1', side: 'SIDE' })], [expect.objectContaining({ chatId: 'new-side', side: 'SIDE' })]
    ]);
  });
});
