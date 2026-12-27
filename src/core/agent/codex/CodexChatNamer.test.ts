import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentModel } from '../../../shared/agent';
import { CodexChatNamer } from './CodexChatNamer';
import type { CodexRpcClient } from './CodexRpcClient';
import type { ServerNotification } from './protocol/generated/ServerNotification';

afterEach(() => vi.useRealTimers());

const model = (id: string, efforts = ['low', 'high']) => ({ id, model: id, supportedReasoningEfforts: efforts }) as unknown as AgentModel;
const answered = (text: string) => ({ method: 'item/completed', params: { threadId: 'naming', turnId: 't', item: { type: 'agentMessage', id: 'a', text } } }) as unknown as ServerNotification;
const ended = (status: string) => ({ method: 'turn/completed', params: { threadId: 'naming', turn: { id: 't', status } } }) as unknown as ServerNotification;

/** A Codex that answers a name request with `notifications`, and what it was asked. */
function codex(notifications: ServerNotification[], { ephemeral = true } = {}) {
  const namer = new CodexChatNamer();
  const asked: { method: string; params: Record<string, unknown> }[] = [];
  const client = {
    request: async (method: string, params: Record<string, unknown>) => {
      asked.push({ method, params });
      if (method === 'turn/start') setImmediate(() => notifications.forEach((notification) => namer.takes(notification)));
      return method === 'thread/start' ? { thread: { id: 'naming', ephemeral } } : {};
    }
  } as unknown as CodexRpcClient;
  const name = (models = [model('gpt-6.3-astra'), model('gpt-5.6-luna')]) => namer.name(client, {
    words: 'Explain the sync to me', model: 'gpt-6.3-astra', models, emptyFolder: '/empty', withoutMcp: { 'mcp_servers.docs': { enabled: false } }
  });
  return { namer, asked, name, params: (method: string) => asked.find((request) => request.method === method)?.params };
}

describe('the name that Codex is asked for', () => {
  it('comes from the smallest model, which has the words and nothing else of the person', async () => {
    const s = codex([answered('{"name":"How the sync works"}'), ended('completed')]);
    expect(await s.name()).toBe('How the sync works');
    expect(s.params('thread/start')).toMatchObject({
      model: 'gpt-5.6-luna', cwd: '/empty', environments: [], dynamicTools: [], ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
      config: { 'mcp_servers.docs': { enabled: false }, web_search: 'disabled', 'features.shell_tool': false, 'features.apps': false, project_doc_max_bytes: 0 }
    });
    expect(s.params('turn/start')).toMatchObject({ effort: 'low', input: [{ text: '<first-words>\nExplain the sync to me\n</first-words>' }] });
    expect(s.asked.at(-1)?.method).toBe('thread/unsubscribe');
  });

  it('comes from the chat\'s own model where the account has no small one', async () => {
    const s = codex([answered('{"name":"Sync"}'), ended('completed')]);
    await s.name([model('gpt-6.3-astra', ['medium', 'high'])]);
    expect([s.params('thread/start')?.model, s.params('turn/start')?.effort]).toEqual(['gpt-6.3-astra', 'medium']);
  });

  it('is none after a used-up limit or an answer that is no name', async () => {
    expect(await codex([ended('failed')]).name()).toBeUndefined();
    expect(await codex([answered('Sure! The sync works like this.'), ended('completed')]).name()).toBeUndefined();
  });

  it('sends no words to a thread that Codex would keep', async () => {
    const s = codex([], { ephemeral: false });
    expect(await s.name()).toBeUndefined();
    expect(s.params('turn/start')).toBeUndefined();
  });

  it('is given up after half a minute, and its thread is let go', async () => {
    vi.useFakeTimers();
    const s = codex([]);
    const name = s.name();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await name).toBeUndefined();
    expect(s.asked.at(-1)?.method).toBe('thread/unsubscribe');
    // What comes later is no longer its own.
    expect(s.namer.takes(ended('completed'))).toBe(false);
  });
});
