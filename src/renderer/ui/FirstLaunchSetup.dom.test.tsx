import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../../core/agent/codex/codexCapabilities';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  type AgentModel,
  type ExternalToolProbeResult
} from '../../shared/contracts';
import { FirstLaunchSetup } from './FirstLaunchSetup';
import { OpenConnectionsContext } from './useConnections';

const model: AgentModel = {
  id: 'codex:test-model',
  runtimeId: 'codex',
  modelProvider: 'openai',
  model: 'test-model',
  displayName: 'Test model',
  hidden: false,
  isDefault: true,
  supportedReasoningEfforts: ['low'],
  defaultReasoningEffort: 'low',
  serviceTiers: [],
  inputModalities: ['text']
};

const tool = (id: ExternalToolProbeResult['tool'], required: boolean, version: string): ExternalToolProbeResult => ({
  tool: id,
  label: id,
  required,
  source: 'auto',
  configuredPath: null,
  executable: id,
  resolvedPath: `/usr/bin/${id}`,
  status: 'ok',
  version,
  error: null
});

function setup(overrides: Partial<ComponentProps<typeof FirstLaunchSetup>> = {}) {
  const props: ComponentProps<typeof FirstLaunchSetup> = {
    state: 'needsRepository',
    appSettings: { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, defaultRuntimeId: 'codex' },
    externalToolStatus: {
      refreshedAt: '2026-09-02T12:00:00.000Z',
      tools: {
        git: tool('git', true, 'git version 2.50.1 (Apple Git-155)')
      }
    },
    models: [model],
    runtimes: [{
      preflight: {
        runtime: CODEX_RUNTIME_DESCRIPTOR,
        readiness: createRuntimeReadiness('NOT_INSTALLED', 'codex was not found on PATH.'),
        capabilities: codexCapabilities()
      },
      models: [model],
      refreshedAt: '2026-09-02T12:00:00.000Z'
    }],
    repositories: [],
    addingRepository: false,
    onAddRepository: vi.fn(async () => undefined),
    onFinishSetup: vi.fn(async () => undefined),
    onRefreshExternalTools: vi.fn(async () => undefined),
    onRefreshAgentRuntimes: vi.fn(async () => undefined),
    ...overrides
  };
  const openAgents = vi.fn();
  render(<OpenConnectionsContext.Provider value={openAgents}><FirstLaunchSetup {...props} /></OpenConnectionsContext.Provider>);
  return { ...props, openAgents };
}

describe('FirstLaunchSetup', () => {
  it('finishes without a folder or an agent, each row saying its state once with its step', async () => {
    const props = setup();

    expect(screen.getAllByText('Codex was not found')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Team' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Agents' }));
    expect(props.openAgents).toHaveBeenCalledOnce();
    // Git by its version; the repository, none yet, with its one step.
    expect(screen.getByText('2.50.1')).toBeTruthy();
    expect(screen.getByText('No repository')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Choose folder' })));
    expect(props.onAddRepository).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Finish setup' })));
    expect(props.onFinishSetup).toHaveBeenCalledOnce();
  });

  it('waits for Git, described by its row', () => {
    setup({ externalToolStatus: { refreshedAt: '2026-09-02T12:00:00.000Z', tools: { git: { ...tool('git', true, ''), status: 'missing' } } } });
    const finish = screen.getByRole('button', { name: 'Finish setup' });
    expect(finish.hasAttribute('disabled')).toBe(true);
    expect(document.getElementById(finish.getAttribute('aria-describedby')!)?.textContent).toBe('Not found');
  });

  it('shows the agent ready on a connected ChatGPT plan, OpenAI\'s active source, while the person\'s own Codex login is signed out', () => {
    const place = { kind: 'THIS_COMPUTER' } as const;
    const signedOut = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
      readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }) },
      models: [model], refreshedAt: '2026-09-02T12:00:00.000Z' };
    setup({
      state: 'complete',
      appSettings: { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, defaultRuntimeId: 'codex' },
      activeConnections: { codex: 'conn-chatgpt' },
      runtimes: [signedOut],
      connections: [{ id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false }],
      connectionCatalogs: [{ connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [], state: 'connected', startable: true }]
    });
    expect(screen.queryByText('Codex is signed out')).toBeNull();
  });
});
