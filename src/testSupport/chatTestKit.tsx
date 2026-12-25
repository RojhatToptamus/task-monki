import { useState, type ReactNode } from 'react';
import { vi, type Mock } from 'vitest';
import type { ChatHost, ChatVersions, ChatWriting } from '../renderer/ui/chat/chatHost';
import { useStableChatHost } from '../renderer/ui/chat/chatHostBinding';
import { CLAUDE_ID, claudeState, codexState, makeModel } from './agentCatalog';

type Mocked<T> = { [K in keyof T]-?: NonNullable<T[K]> extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : NonNullable<T[K]> };

/** What a person does in a chat, each step a mock that succeeds. */
export type TestChatHost = Omit<ChatHost, 'writing' | 'update' | 'removeChat'> & Mocked<Pick<ChatHost, 'update' | 'removeChat'>> & {
  writing: Mocked<Omit<ChatWriting, 'versions' | 'files' | 'warm'>> & { versions: Mocked<ChatVersions> } & Pick<ChatWriting, 'files' | 'warm'>;
};

/** Codex and Claude, ready, each with one model. */
export const chatAgents = (): NonNullable<ChatHost['agents']> => ({
  runtimes: [codexState(), claudeState()],
  models: [
    makeModel('codex', 'gpt-5.5', { displayName: 'GPT-5.5', isDefault: true, supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' }),
    makeModel(CLAUDE_ID, 'opus', { displayName: 'Opus', isDefault: true })
  ]
});

/** The chats of `task-1` for the person who writes there. */
export function testChatHost(overrides: Partial<ChatHost> = {}): TestChatHost {
  return {
    taskId: 'task-1',
    agents: chatAgents(),
    draft: () => ({ text: '' }),
    onDraft: vi.fn(),
    update: vi.fn(async () => undefined),
    removeChat: vi.fn(async () => undefined),
    writing: {
      send: vi.fn(async () => undefined), edit: vi.fn(async () => undefined), hold: vi.fn(async () => undefined), resend: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), startNow: vi.fn(async () => undefined), allow: vi.fn(async () => undefined),
      answer: vi.fn(async () => undefined),
      versions: {
        preview: vi.fn(async () => ({ messages: 1, files: [] })), goBack: vi.fn(async () => undefined), returnTo: vi.fn(async () => undefined), branch: vi.fn(async () => undefined)
      }
    },
    ...overrides
  } as TestChatHost;
}

/** Keeps the words of each chat's field as a task's page does, and gives its chats one host that stays the same. */
export function ChatPageHost({ host, drafts = {}, children }: { host: ChatHost; drafts?: Record<string, string>; children(host: ChatHost): ReactNode }) {
  const [texts, setTexts] = useState(drafts);
  const kept = useStableChatHost({
    ...host, draft: (chatId) => ({ text: texts[chatId] ?? '' }), onDraft: (chatId, text) => setTexts((current) => ({ ...current, [chatId]: text }))
  });
  return <>{children(kept!)}</>;
}
