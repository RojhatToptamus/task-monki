import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import { mainChat } from '../../shared/chat';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, EMPTY_REVIEW_DRAFT, type AgentExecutionSettings, type AgentRuntimeState, type TaskDetailSnapshot } from '../../shared/contracts';
import { mockOperations, testHost } from '../../testSupport/hostTestKit';
import { makeChatRecords, makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import { LiveWords } from '../model/liveOutput';
import { partitionAgentRecords } from '../model/agentRecords';
import type { TaskDetailPage } from '../../shared/taskDetailPage';
import type { HubHostClient } from '../api/hubHost';
import { taskDetailRecords } from '../model/taskDetailRecords';
import { LocalWorkspaceContext, type LocalWorkspace } from './local/localWorkspace';
import { OpenConnectionsContext } from './useConnections';
import { useHostTask } from './useHostTask';
import { useTaskActions } from './useTaskActions';

const place = { kind: 'THIS_COMPUTER' } as const;
const plan: ConnectionSummary = { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false };
const ownLogin: ConnectionSummary = { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false };
const catalogs: ConnectionCatalog[] = [
  { connectionId: plan.id, runtimeId: 'codex', models: [], state: 'connected', startable: true },
  { connectionId: ownLogin.id, runtimeId: 'codex', models: [], state: 'expired', startable: false, unavailableReason: 'Sign in to Codex before starting a task.' }
];
// Codex's own readiness is the person's own login's: signed out.
const signedOut: AgentRuntimeState = {
  preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
    readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }) },
  models: [], refreshedAt: TEST_NOW
};

/** A task's steps on This computer, its session on `connectionId`, with Codex's own login signed out. */
function actions(connectionId?: string, onEffect: () => void | Promise<void> = vi.fn()) {
  const host = testHost({ ...mockOperations(), decideReviewFinding: vi.fn(async () => undefined as never) });
  const task = makeTaskRecord({ agentSettings: { runtimeId: 'codex', ...(connectionId ? { connectionId } : {}) } });
  const records = {
    task, run: undefined, runs: [], worktree: undefined,
    conversations: partitionAgentRecords({ chats: [], runs: [], items: [], messages: [], interactions: [], sessions: [], plans: [] })
  } as unknown as ReturnType<typeof taskDetailRecords>;
  const drafts = { values: {}, errors: {}, save: vi.fn(), flush: vi.fn() } as unknown as LocalWorkspace['agentDrafts'];
  const workspace: LocalWorkspace = {
    host, settings: DEFAULT_TASK_MANAGER_APP_SETTINGS, usualAgent: { runtimeId: 'codex' },
    catalog: { runtimes: [signedOut], models: [], defaultRuntimeId: 'codex', refreshedAt: TEST_NOW },
    discoverModels: vi.fn(), refreshCatalog: vi.fn(), agentDrafts: drafts, reviewDrafts: drafts as never, listed: () => undefined,
    connections: [plan, ownLogin], connectionCatalogs: catalogs
  };
  const wrapper = ({ children }: { children: ReactNode }) => <LocalWorkspaceContext.Provider value={workspace}>{children}</LocalWorkspaceContext.Provider>;
  return renderHook(() => useTaskActions(host, task.id, {
    read: { refresh: vi.fn(async () => undefined), reviewDraftSaved: vi.fn(), live: new LiveWords() }, records, onEffect,
    fallbackFocus: { current: null }, covered: false
  }), { wrapper }).result.current;
}

describe('a task\'s steps on a connection', () => {
  it('offers a review on a connected ChatGPT plan while the person\'s own Codex login is signed out', () => {
    expect(actions(plan.id).reviewDisabledReason).toBeUndefined();
    // On the person's own login, the review waits for its sign-in.
    expect(actions().reviewDisabledReason).toBe('Codex is signed out');
  });
});

it('leads to the sign-in of the agent chosen in the chat, which is not the task\'s own before its turn', () => {
  const task = makeTaskRecord({ runtimeId: 'codex' });
  const openConnections = vi.fn();
  const signIn = (settings?: AgentExecutionSettings) => {
    const detail = { ...makeChatRecords({ task, chats: [{ ...mainChat(task), ...(settings ? { settings } : {}) }] }), agentServers: [] } as unknown as TaskDetailSnapshot;
    const wrapper = ({ children }: { children: ReactNode }) => <OpenConnectionsContext.Provider value={openConnections}>{children}</OpenConnectionsContext.Provider>;
    renderHook(() => useTaskActions(testHost(mockOperations()), task.id, {
      read: { refresh: vi.fn(async () => undefined), reviewDraftSaved: vi.fn(), live: new LiveWords() }, detail, onEffect: vi.fn(), fallbackFocus: { current: null }, covered: false
    }), { wrapper }).result.current.chat!.signIn!();
  };
  signIn();
  signIn({ runtimeId: 'grok-acp' });
  expect(openConnections.mock.calls).toEqual([['codex'], ['grok-acp']]);
});

describe('a step on This computer', () => {
  // Catches a step that lasts until the lists are read again: its result shows on the task, and the
  // person's next press on the same surface (Restore after Dismiss) is refused while it lasts.
  it('ends once the task is read again, while the lists that show it are still being read', async () => {
    const step = actions(undefined, () => new Promise<void>(() => undefined)).drive!.onDecideReviewFinding!({
      taskId: 'task-1', reviewRunId: 'review-1', findingId: 'finding-1', kind: 'DISMISS', dismissReason: 'NOT_A_PROBLEM'
    });
    await expect(step).resolves.toBeUndefined();
  });
});

describe('a review draft on a runner', () => {
  // Catches a person's saved review words lost: the page opened again began with the draft of its first
  // read, and the next edit wrote that one, with the edit, over the saved one.
  it('is the one saved last when the task is opened again before it is read', async () => {
    const task = makeTaskRecord({ reviewDraft: { ...EMPTY_REVIEW_DRAFT, note: 'Old words' } });
    const page = {
      kind: 'FULL',
      detail: {
        ...Object.fromEntries(['agentSubagentObservations', 'gitSnapshots', 'worktrees', 'events', 'attachments', 'textExcerpts', 'agentSettingsObservations', 'agentPlanRevisions', 'agentUsageSnapshots', 'agentSessions', 'artifacts'].map((key) => [key, []])),
        ...makeChatRecords({ task, chats: [mainChat(task)] })
      },
      paging: { totalRuns: 0, includedRuns: 0, olderBeforeRunId: null, omittedAgentItems: 0, omittedTaskEvents: 0, bytes: 1 }
    } as unknown as TaskDetailPage;
    const getTaskDetail = vi.fn().mockResolvedValueOnce(page).mockReturnValue(new Promise(() => undefined));
    const saveTaskReviewDraft = vi.fn(async () => undefined);
    const host = testHost({ getTaskDetail }, { facts: { kind: 'runner', hostId: 'r1', name: 'studio', presence: { state: 'ONLINE', lastSeenAt: null } } });
    const client = { ...host, remote: { saveTaskReviewDraft } } as unknown as HubHostClient;
    const open = () => renderHook(() => {
      const read = useHostTask(client, task.id);
      const detail = read.content?.kind === 'FULL' ? read.content.detail : undefined;
      return useTaskActions(client, task.id, {
        read, ...(detail ? { detail, records: { task: detail.task, runs: [] } as unknown as ReturnType<typeof taskDetailRecords> } : {}),
        onEffect: vi.fn(), fallbackFocus: { current: null }, covered: false
      });
    });
    const first = open();
    await waitFor(() => expect(first.result.current.reviewDraft.note).toBe('Old words'));
    act(() => first.result.current.onReviewDraftChange({ ...first.result.current.reviewDraft, note: 'New words' }));
    // Leaving writes what waits for a pause.
    first.unmount();
    await waitFor(() => expect(saveTaskReviewDraft).toHaveBeenCalledOnce());
    await act(async () => undefined);
    expect(open().result.current.reviewDraft.note).toBe('New words');
  });
});
