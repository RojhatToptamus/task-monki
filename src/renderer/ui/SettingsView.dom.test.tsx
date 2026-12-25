import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TASK_MANAGER_APP_SETTINGS,
  type AgentModel,
  type AgentRuntimeState,
  type TaskManagerAppSettings
} from '../../shared/agent';
import { runtimeFact } from '../model/runtimeReadiness';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../../core/agent/codex/codexCapabilities';
import { SettingsView, type AppearanceSettingsProps, type LocalSettingsProps } from './SettingsView';
import type { ConnectionCatalog } from '../../shared/connectionCatalog';
import { testHost } from '../../testSupport/hostTestKit';
import type { SoftwareUpdateState } from '../../shared/softwareUpdate';

const softwareUpdateState: SoftwareUpdateState = {
  status: 'idle',
  currentVersion: '0.2.0',
  availableVersion: null,
  lastCheckedAt: null,
  progress: null,
  errorMessage: null
};

const repositoryProps = {
  repositories: [],
  addingRepository: false,
  revealLabel: 'Reveal in Finder',
  onAddRepository: async () => undefined,
  taskCounts: new Map<string, number>(),
  onRefreshRepository: async () => undefined,
  onReconnectRepository: async () => undefined,
  onDisconnectRepository: async () => undefined,
  onRevealRepository: async () => undefined
};

function renderSettings({
  appSettings = DEFAULT_TASK_MANAGER_APP_SETTINGS,
  onSetAppearance = vi.fn(),
  onSetAppSettings = vi.fn(),
  onPreviewThemePreset = vi.fn(),
  updateState = softwareUpdateState,
  onCheckForSoftwareUpdates = vi.fn(async () => undefined),
  onDownloadSoftwareUpdate = vi.fn(async () => undefined),
  onInstallSoftwareUpdate = vi.fn(async () => undefined),
  models = [],
  runtimes = [],
  host = testHost({})
}: {
  appSettings?: TaskManagerAppSettings;
  onSetAppearance?: AppearanceSettingsProps['onChange'];
  onSetAppSettings?: LocalSettingsProps['onSetAppSettings'];
  onPreviewThemePreset?: NonNullable<AppearanceSettingsProps['onPreviewThemePreset']>;
  updateState?: SoftwareUpdateState;
  onCheckForSoftwareUpdates?: LocalSettingsProps['onCheckForSoftwareUpdates'];
  onDownloadSoftwareUpdate?: LocalSettingsProps['onDownloadSoftwareUpdate'];
  onInstallSoftwareUpdate?: LocalSettingsProps['onInstallSoftwareUpdate'];
  models?: AgentModel[];
  runtimes?: AgentRuntimeState[];
  host?: ReturnType<typeof testHost>;
} = {}) {
  const settings = (runtimeStates = runtimes) => (
    <SettingsView
      initialSection="agents"
      appearance={{ appearance: { theme: appSettings.theme, themePreset: appSettings.themePreset }, onChange: onSetAppearance, onPreviewThemePreset }}
      local={{
        host,
        ...repositoryProps,
        onSaveAgentProfile: async () => undefined,
        onDeleteAgentProfile: async () => undefined,
        onChooseSource: async () => undefined,
        appSettings,
        onSetAppSettings,
        softwareUpdateState: updateState,
        onCheckForSoftwareUpdates,
        onDownloadSoftwareUpdate,
        onInstallSoftwareUpdate,
        agentRuntimesLoading: false,
        onRefreshExternalTools: async () => undefined,
        onInstallGit: async () => undefined,
        onRefreshAgentRuntimes: async () => undefined,
        onDiscoverAgentRuntimeModels: async () => undefined,
        onTestExternalTool: async () => {
          throw new Error('not called');
        },
        models,
        runtimes: runtimeStates
      }}
    />
  );
  const view = render(settings());
  return {
    rerenderRuntimes: (runtimeStates: AgentRuntimeState[]) => view.rerender(settings(runtimeStates)),
    onSetAppearance,
    onSetAppSettings,
    onPreviewThemePreset,
    onCheckForSoftwareUpdates,
    onDownloadSoftwareUpdate,
    onInstallSoftwareUpdate
  };
}

const previewModel: AgentModel = {
  id: 'codex:preview-model',
  runtimeId: 'codex',
  modelProvider: 'openai',
  model: 'preview-model',
  displayName: 'Preview model',
  hidden: false,
  isDefault: true,
  supportedReasoningEfforts: [],
  serviceTiers: [],
  inputModalities: ['text']
};

const readyCodexRuntime: AgentRuntimeState = {
  preflight: {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    readiness: createRuntimeReadiness('READY', 'Ready'),
    capabilities: codexCapabilities()
  },
  models: [previewModel],
  refreshedAt: '2026-08-31T00:00:00.000Z'
};

describe('Model settings', () => {
  it('stores the Preview agent runtime and model together', () => {
    const onSetAppSettings = vi.fn();
    renderSettings({
      onSetAppSettings,
      models: [previewModel],
      runtimes: [readyCodexRuntime]
    });

    fireEvent.click(screen.getByRole('button', { name: 'Models' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Preview agent: Preview model via Codex'
      })
    );
    fireEvent.click(
      screen.getByRole('option', { name: 'Preview model via Codex' })
    );

    expect(onSetAppSettings).toHaveBeenCalledWith({
      previewRecipeGenerationRuntimeId: 'codex',
      previewRecipeGenerationModel: 'preview-model',
      previewRecipeGenerationModelProvider: 'openai'
    });
  });

  it.each(['AVAILABLE', 'UNKNOWN'] as const)('preserves the saved Preview model when its catalog is %s', (catalog) => {
    renderSettings({
      appSettings: {
        ...DEFAULT_TASK_MANAGER_APP_SETTINGS,
        previewRecipeGenerationRuntimeId: 'codex',
        previewRecipeGenerationModel: 'removed-model',
        previewRecipeGenerationModelProvider: 'openai'
      },
      models: [previewModel],
      runtimes: [{ ...readyCodexRuntime, preflight: { ...readyCodexRuntime.preflight,
        readiness: { ...readyCodexRuntime.preflight.readiness,
          checks: { ...readyCodexRuntime.preflight.readiness.checks, modelCatalog: catalog } } } }]
    });

    fireEvent.click(screen.getByRole('button', { name: 'Models' }));

    const trigger = screen.getByRole('button', {
      name: 'Preview agent: removed-model via Codex'
    });
    // The picker keeps its neutral rim; the model it no longer offers is said under it.
    expect(trigger.getAttribute('aria-invalid')).toBeNull();
    expect(Boolean(screen.queryByText('No longer available'))).toBe(catalog === 'AVAILABLE');
  });

  it('says an agent that cannot start once, above the pickers, with Go to Agents, before a missing model', () => {
    const authenticationDetail = 'Sign in to the configured agent, then try again.';
    renderSettings({
      appSettings: {
        ...DEFAULT_TASK_MANAGER_APP_SETTINGS,
        previewRecipeGenerationRuntimeId: 'codex',
        previewRecipeGenerationModel: 'saved-model',
        previewRecipeGenerationModelProvider: 'openai'
      },
      models: [],
      runtimes: [
        {
          ...readyCodexRuntime,
          preflight: {
            ...readyCodexRuntime.preflight,
            readiness: createRuntimeReadiness(
              'AUTHENTICATION_REQUIRED',
              authenticationDetail
            )
          },
          models: []
        }
      ]
    });

    fireEvent.click(screen.getByRole('button', { name: 'Models' }));

    expect(screen.getByRole('button', { name: 'Preview agent: saved-model via Codex' }).getAttribute('aria-invalid')).toBeNull();
    // Every role runs on Codex: one notice, in Task Monki's words, the runtime's own in no line of the page.
    const notice = screen.getByRole('button', { name: 'Go to Agents' }).closest('.tm-error') as HTMLElement;
    expect(notice.textContent).toBe(`${runtimeFact({ ...readyCodexRuntime, preflight: { ...readyCodexRuntime.preflight,
      readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', authenticationDetail) } }).text}Go to Agents`);
    expect(screen.queryByText(authenticationDetail)).toBeNull();
    expect(screen.queryByText('No longer available')).toBeNull();
  });

  it('keeps a missing saved Preview agent visible instead of showing another agent', () => {
    renderSettings({
      appSettings: {
        ...DEFAULT_TASK_MANAGER_APP_SETTINGS,
        previewRecipeGenerationRuntimeId: 'removed-agent',
        previewRecipeGenerationModel: 'removed-model',
        previewRecipeGenerationModelProvider: 'removed-provider'
      },
      models: [previewModel],
      runtimes: [readyCodexRuntime]
    });

    fireEvent.click(screen.getByRole('button', { name: 'Models' }));

    const trigger = screen.getByRole('button', {
      name: 'Preview agent: removed-model via removed-agent'
    });
    expect(trigger.getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByText('No longer available')).toBeTruthy();
  });
});

describe('Update settings', () => {
  it('checks for updates when no update is active', () => {
    const onCheckForSoftwareUpdates = vi.fn(async () => undefined);
    renderSettings({ onCheckForSoftwareUpdates });

    fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));

    expect(onCheckForSoftwareUpdates).toHaveBeenCalledOnce();
  });

  it('downloads an available update and persists install-on-quit directly', () => {
    const onDownloadSoftwareUpdate = vi.fn(async () => undefined);
    const { onSetAppSettings } = renderSettings({
      updateState: {
        ...softwareUpdateState,
        status: 'available',
        availableVersion: '0.2.1',
        lastCheckedAt: '2026-08-26T12:00:00.000Z'
      },
      onDownloadSoftwareUpdate
    });

    fireEvent.click(screen.getByRole('button', { name: 'Updates' }));
    expect(screen.getByText('0.2.0')).toBeTruthy();
    expect(screen.getByText('Version 0.2.1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    fireEvent.click(
      screen.getByRole('switch', {
        name: 'Automatically install downloaded updates when Task Monki quits'
      })
    );

    expect(onDownloadSoftwareUpdate).toHaveBeenCalledOnce();
    expect(onSetAppSettings).toHaveBeenCalledWith({ autoInstallUpdatesOnQuit: false });
  });
});

describe('Appearance settings', () => {
  it('selects palette and mode independently and previews the active roles', () => {
    const { onSetAppearance } = renderSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByRole('region', { name: 'Preview of Graphite, dark' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Graphite/u }));
    expect(screen.getAllByRole('option')).toHaveLength(16);
    expect(screen.getByRole('group', { name: 'Authored' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Catalog' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Nocturne' }));
    // The theme changes in place, so no toast repeats it.
    expect(onSetAppearance).toHaveBeenCalledWith({ themePreset: 'nocturne' });

    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(onSetAppearance).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('previews keyboard navigation and restores the persisted theme on Escape', async () => {
    const { onPreviewThemePreset, onSetAppearance } = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    const trigger = screen.getByRole('button', { name: /Graphite/u });
    fireEvent.click(trigger);
    const graphite = screen.getByRole('option', { name: 'Graphite' });
    await waitFor(() => expect(document.activeElement).toBe(graphite));

    fireEvent.keyDown(graphite, { key: 'ArrowDown' });
    const umber = screen.getByRole('option', { name: 'Umber' });
    await waitFor(() => expect(document.activeElement).toBe(umber));
    expect(onPreviewThemePreset).toHaveBeenLastCalledWith('umber');
    expect(screen.getByRole('region', { name: 'Preview of Umber, dark' })).toBeTruthy();

    fireEvent.keyDown(umber, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(onPreviewThemePreset).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole('region', { name: 'Preview of Graphite, dark' })).toBeTruthy();
    expect(onSetAppearance).not.toHaveBeenCalled();
  });

  it('commits the keyboard-previewed theme with Enter', async () => {
    const { onPreviewThemePreset, onSetAppearance } = renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    const trigger = screen.getByRole('button', { name: /Graphite/u });
    fireEvent.click(trigger);
    const graphite = screen.getByRole('option', { name: 'Graphite' });
    await waitFor(() => expect(document.activeElement).toBe(graphite));
    fireEvent.keyDown(graphite, { key: 'ArrowDown' });
    const umber = screen.getByRole('option', { name: 'Umber' });
    await waitFor(() => expect(document.activeElement).toBe(umber));
    fireEvent.keyDown(umber, { key: 'Enter' });

    await waitFor(() => {
      expect(onSetAppearance).toHaveBeenCalledWith({ themePreset: 'umber' });
    });
    expect(onPreviewThemePreset).toHaveBeenLastCalledWith(null);
  });
});

describe('Model defaults on active sources', () => {
  it('groups each default\'s models by agent on its active source, and names no connection', async () => {
    const place = { kind: 'THIS_COMPUTER' } as const;
    const host = testHost({
      listConnections: async () => [
        { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false },
        { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false }
      ],
      getActiveConnections: async () => ({ codex: 'conn-chatgpt' }),
      getConnectionCatalog: async (): Promise<ConnectionCatalog[]> => [
        { connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [{ ...previewModel, connectionId: 'conn-chatgpt' }], state: 'connected', startable: true },
        { connectionId: 'system:codex', runtimeId: 'codex', models: [{ ...previewModel, connectionId: 'system:codex' }], state: 'connected', startable: true }
      ]
    });
    const { onSetAppSettings } = renderSettings({
      host, models: [previewModel], runtimes: [readyCodexRuntime],
      appSettings: DEFAULT_TASK_MANAGER_APP_SETTINGS
    });
    fireEvent.click(screen.getByRole('button', { name: 'Models' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prompt refinement: Preview model via Codex' }));
    expect(document.querySelector('.tm-agent-console__menu:not([hidden]) .tm-agent-console__group-title')?.textContent).toBe('Codex');
    fireEvent.click(screen.getByRole('option', { name: 'Preview model via Codex' }));
    const change = vi.mocked(onSetAppSettings).mock.lastCall?.[0] as Record<string, unknown>;
    expect(change).toMatchObject({ promptRefinementRuntimeId: 'codex' });
    expect(Object.keys(change).some((key) => /ConnectionId$/u.test(key))).toBe(false);
  });
});

describe('Settings › Agents and Models', () => {
  it('lists Agents in Connections\' place, and a role whose agent is off says so with no fallback', async () => {
    const openCode: AgentRuntimeState = { ...readyCodexRuntime, preflight: { ...readyCodexRuntime.preflight,
      runtime: { ...readyCodexRuntime.preflight.runtime, id: 'opencode', displayName: 'OpenCode', ways: [{ kind: 'system', way: 'OWN_LOGIN' }], options: [] } }, models: [] };
    renderSettings({ runtimes: [readyCodexRuntime, openCode], models: [previewModel],
      appSettings: { ...DEFAULT_TASK_MANAGER_APP_SETTINGS, defaultRuntimeId: 'opencode', disabledRuntimeIds: ['opencode'] } });
    expect(screen.getAllByRole('button').filter((button) => button.closest('nav')).map((button) => button.textContent)).toEqual(
      ['Repositories', 'Agents', 'Models', 'Profiles', 'Secrets', 'Tools', 'Appearance', 'Updates']
    );
    expect(screen.getByRole('heading', { name: 'Agents', level: 2 })).toBeTruthy();
    // Implementation keeps OpenCode, off, in the blocked ink; nothing falls back to Codex.
    fireEvent.click(screen.getByRole('button', { name: 'Models' }));
    const off = await screen.findAllByText('OpenCode is off');
    // Each role that follows Implementation's agent holds too.
    expect(off.map((line) => line.closest('.tm-settings__row')?.querySelector('.tm-settings__k')?.textContent)).toEqual(['Implementation', 'Prompt refinement', 'Preview agent', 'Ask']);
    expect(off[0]!.className).toBe('tm-agent-console__selection-error');
    expect(screen.queryByText(/Defaults for implementation/u)).toBeNull();
  });
});
