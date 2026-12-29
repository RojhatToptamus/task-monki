import { act, render } from '@testing-library/react';
import { useState } from 'react';
import { vi } from 'vitest';
import type { BotLogEntry, BotPage, BotSaid, BotSummary } from '../shared/bot';
import type { ChatListEntry } from '../shared/chat';
import type { Repository, TaskDetailSnapshot } from '../shared/contracts';
import type { TaskDetailPage } from '../shared/taskDetailPage';
import type { ChatRecords } from '../renderer/model/chat/chatThread';
import { ChatsPage, type ChatsPlace } from '../renderer/ui/chat/ChatsPage';
import { WritingDesk, WritingDeskProvider } from '../renderer/ui/chat/writing';
import { NotifyProvider } from '../renderer/ui/NotifyContext';
import { OpenConnectionsContext } from '../renderer/ui/useConnections';
import type { ChatAgents } from '../renderer/ui/chat/chatHost';
import { chatAgents } from './chatTestKit';
import { testHost, type OperationStubs } from './hostTestKit';
import { makeChatRecords, makeTaskRecord, TEST_NOW } from './rendererRecords';

const repository = { id: 'repository-1', kind: 'FOLDER', name: 'storefront', path: '/work/storefront', status: 'AVAILABLE', remotes: [], createdAt: TEST_NOW, updatedAt: TEST_NOW } as unknown as Repository;

export const chatEntry = (taskId: string, title: string, overrides: Partial<ChatListEntry> = {}): ChatListEntry =>
  ({ taskId, chatId: taskId, title, repositoryId: 'repository-1', kind: 'TASK', state: 'QUIET', unread: false, answered: true, at: TEST_NOW, sides: [], ...overrides });

/** What a host answers for a task's own page. */
export function detailPage(records: Partial<ChatRecords>): TaskDetailPage {
  const none = Object.fromEntries(['iterations', 'gitSnapshots', 'githubRepositories', 'branchPublications', 'pullRequests', 'ciRollups', 'reviewRollups', 'mergeSnapshots',
    'agentServers', 'agentUsageSnapshots', 'agentSettingsObservations', 'agentSubagentObservations', 'previewGenerations', 'artifacts', 'textExcerpts'].map((key) => [key, []]));
  return {
    kind: 'FULL', detail: { ...none, ...makeChatRecords(records) } as unknown as TaskDetailSnapshot,
    paging: { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
  };
}

interface Shown {
  bots: Array<{ summary: BotSummary; page: BotPage }>;
  chats?: ChatListEntry[];
  /** Of the bots' own talks, by their task. */
  talks?: Record<string, Partial<ChatRecords>>;
  log?: BotLogEntry[];
  said?: BotSaid[];
  agents?: ChatAgents;
}

/** The page of the chats with bots over them, on a host that holds what the test gives it. `update` changes it, and tells the page. */
export function renderChats(initial: Shown, at: ChatsPlace, ops: OperationStubs = {}) {
  let shown = initial;
  const agents = initial.agents ?? chatAgents();
  const host = testHost({
    listBots: async () => shown.bots.map(({ summary }) => summary), getBot: async ({ botId }: { botId: string }) => shown.bots.find(({ page }) => page.bot.id === botId)?.page,
    getBotLog: async () => shown.log ?? [], listBotSaid: async () => shown.said ?? [], readBotImport: async () => ({ notes: [], skipped: 0 }), listBotNotes: async () => [], readBotAgents: async () => [], listChats: async () => shown.chats ?? [],
    getTaskDetail: async ({ taskId }: { taskId: string }) => detailPage({ task: makeTaskRecord({ id: taskId, kind: 'TALK', title: taskId }), runs: [], chatMessages: [], ...shown.talks?.[taskId] }),
    updateChat: vi.fn(async () => undefined), warmTask: vi.fn(async () => undefined), readChatWaits: async () => ({}), ...ops
  });
  const places: ChatsPlace[] = [];
  const calls = { onOpenTask: vi.fn(), onProject: vi.fn(), onAgents: vi.fn(), onBotSettings: vi.fn(), onFind: vi.fn(), onEffect: vi.fn() };
  const connects = vi.fn<(agent?: string) => void>();
  const desk = new WritingDesk();
  function Shell() {
    const [place, setPlace] = useState(at);
    const [bar, setBar] = useState<HTMLElement | null>(null);
    places.push(place);
    return <NotifyProvider value={() => undefined}><header ref={setBar} />
      <ChatsPage client={host} repositories={[repository]} projects={{ place: async () => '~/code', create: async () => repository }} agents={agents} agentsReading={false} defaultSettings={{ runtimeId: 'codex' }}
        place={place} onPlace={setPlace} slot={bar} fallbackFocus={{ current: null }} {...calls} /></NotifyProvider>;
  }
  render(<OpenConnectionsContext.Provider value={connects}><WritingDeskProvider value={desk}><Shell /></WritingDeskProvider></OpenConnectionsContext.Provider>);
  return {
    host, connects, ...calls, place: () => places.at(-1),
    update: async (next: Partial<Shown>) => {
      shown = { ...shown, ...next };
      await act(async () => {
        host.emit({ type: 'bot.updated', scope: { kind: 'APP' }, payload: null, at: TEST_NOW });
        for (const taskId of Object.keys(shown.talks ?? {})) host.emit({ type: 'task.updated', scope: { kind: 'TASK', taskId }, payload: null, at: TEST_NOW });
      });
    }
  };
}
