import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { DEFAULT_TASK_MANAGER_APP_SETTINGS, type AgentRuntimeState } from '../../shared/contracts';
import type { RendererOperations } from '../../shared/host/operations';
import { previewAgentUnavailableReason } from '../model/previewAgentSelection';
import { previewAgentConversation } from './previewAgentBindings';

const signedOut: AgentRuntimeState = {
  preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
    readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }) },
  models: [], refreshedAt: '2026-11-21T00:00:00.000Z'
};
const EMPTY = { runs: [], items: [], instructions: [], interactions: [], sessions: [], plans: [] };

describe('the Preview agent on a connection', () => {
  it('runs on its runtime\'s active source, while the person\'s own Codex login is signed out', () => {
    const conversation = (activeSource?: string) => previewAgentConversation({
      ops: {} as RendererOperations, refresh: vi.fn(), discoverModels: vi.fn(), readArtifact: vi.fn(),
      settings: { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, defaultRuntimeId: 'codex' },
      ...(activeSource ? { activeConnections: { codex: activeSource } } : {}),
      catalog: { runtimes: [signedOut], models: [], defaultRuntimeId: 'codex', refreshedAt: '' },
      connections: [{ id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place: { kind: 'THIS_COMPUTER' }, state: 'connected', runningTurns: 0, forgettable: false }],
      connectionCatalogs: [{ connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [], state: 'connected', startable: true },
        { connectionId: 'system:codex', runtimeId: 'codex', models: [], state: 'expired', startable: false, unavailableReason: 'Sign in to Codex before starting a task.' }]
    }, 'task-1', EMPTY, vi.fn());
    const onPlan = conversation('conn-chatgpt');
    expect(previewAgentUnavailableReason(onPlan.defaults, onPlan.runtimes)).toBeUndefined();
    const onOwnLogin = conversation();
    expect(previewAgentUnavailableReason(onOwnLogin.defaults, onOwnLogin.runtimes)).toBe('Codex is signed out');
  });
});
