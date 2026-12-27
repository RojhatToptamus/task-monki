import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { notDownloadedReadiness } from '../../core/agent/AgentRuntimeReadiness';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../../core/agent/codex/codexCapabilities';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  type ExternalToolProbeResult
} from '../../shared/contracts';
import { FirstLaunchSetup } from './FirstLaunchSetup';
import { testHost } from '../../testSupport/hostTestKit';
import { connectionsStore } from '../api/connections';
import { downloadsStore } from '../api/downloads';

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
  const plan = { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place: { kind: 'THIS_COMPUTER' } as const, state: 'disconnected' as const, runningTurns: 0, forgettable: false };
  const startConnectionSignIn = vi.fn(async () => plan);
  const host = testHost({
    listConnections: async () => [plan],
    getConnectionCatalog: async () => [],
    getActiveConnections: async () => ({ codex: plan.id }),
    listProgramDownloads: async () => ({ codex: { bytes: 147_801_584, diskBytes: 536_323_614 } }),
    startConnectionSignIn
  });
  const props: ComponentProps<typeof FirstLaunchSetup> = {
    state: 'needsRepository',
    externalToolStatus: { refreshedAt: '2026-09-02T12:00:00.000Z', tools: { git: tool('git', true, 'git version 2.50.1 (Apple Git-155)') } },
    agents: {
      facts: host.facts,
      store: connectionsStore(host),
      downloads: downloadsStore(host),
      ops: host.ops,
      settings: DEFAULT_TASK_MANAGER_APP_SETTINGS,
      runtimes: [{
        preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: notDownloadedReadiness(CODEX_RUNTIME_DESCRIPTOR), capabilities: codexCapabilities() },
        models: [],
        refreshedAt: '2026-09-02T12:00:00.000Z'
      }],
      runtimesLoading: false,
      onChooseSource: async () => undefined,
      onSetAppSettings: async () => undefined,
      onRecheck: async () => undefined
    },
    repositories: [],
    addingRepository: false,
    onAddRepository: vi.fn(async () => undefined),
    onFinishSetup: vi.fn(async () => undefined),
    onInstallGit: vi.fn(async () => undefined),
    onRefreshExternalTools: vi.fn(async () => undefined),
    onRefreshAgentRuntimes: vi.fn(async () => undefined),
    ...overrides
  };
  render(<FirstLaunchSetup {...props} />);
  return { ...props, startConnectionSignIn };
}

describe('FirstLaunchSetup', () => {
  it('connects the default agent in place, download included, and finishes without a folder or an agent', async () => {
    const props = setup();
    // The agent's own row, open: its sign-in is one click, and says what it downloads.
    expect(await screen.findByText('Downloads 148 MB')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign in' })));
    expect(props.startConnectionSignIn).toHaveBeenCalledWith({ connectionId: 'conn-chatgpt', method: 'BROWSER' });
    // Git by its version; the repository, none yet, with its one step.
    expect(screen.getByText('2.50.1')).toBeTruthy();
    expect(screen.getByText('No repository')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Choose folder' })));
    expect(props.onAddRepository).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Finish setup' })));
    expect(props.onFinishSetup).toHaveBeenCalledOnce();
  });

  it('waits for Git, described by its row, with the one step that gets it on this computer', async () => {
    const missing = { ...tool('git', true, ''), status: 'missing' as const };
    const props = setup({ externalToolStatus: { refreshedAt: '2026-09-02T12:00:00.000Z', tools: { git: { ...missing, install: { kind: 'SYSTEM_DIALOG' } } } } });
    const finish = screen.getByRole('button', { name: 'Finish setup' });
    expect(finish.hasAttribute('disabled')).toBe(true);
    expect(document.getElementById(finish.getAttribute('aria-describedby')!)?.textContent).toBe('Not found');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Install Git' })));
    expect(props.onInstallGit).toHaveBeenCalledOnce();
    cleanup();
    setup({ externalToolStatus: { refreshedAt: '2026-09-02T12:00:00.000Z', tools: { git: { ...missing, install: { kind: 'PAGE', url: 'https://git-scm.com/downloads', command: 'sudo dnf install -y git' } } } } });
    expect(screen.getByText('sudo dnf install -y git')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Get Git' }).getAttribute('href')).toBe('https://git-scm.com/downloads');
  });
});
