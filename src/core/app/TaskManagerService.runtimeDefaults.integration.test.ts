import { testServiceExecutables } from '../../testSupport/serviceExecutables';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../../testSupport/testDirectory';
import { addTestRepository } from '../../testSupport/repositoryFixture';
import type { AgentModel, AgentRuntimeCapabilities } from '../../shared/contracts';
import {
  openScriptedTaskManagerPersistence,
  ScriptedAgentRuntimeAdapter
} from '../../testSupport/taskMonkiScenario';
import { openTestPersistence } from '../../testSupport/persistenceFixture';
import { createRuntimeReadiness } from '../agent/AgentRuntimeReadiness';
import { projectAgentExecutionSupport } from '../../shared/agentExecutionSupport';
import { OPENCODE_ACP_PROFILE, OPENCODE_CONSENT_OPTION, acpCapabilities } from '../agent/acp/AcpRuntimeProfiles';
import { TEST_ACP_PROFILE } from '../../testSupport/acpRuntimeProfile';
import { MemoryAppSettingsStore } from '../settings/AppSettingsStore';
import { TaskManagerService } from './TaskManagerService';

describe('TaskManagerService runtime execution defaults', () => {
  it.each([
    {
      runtimeId: 'opencode',
      descriptor: OPENCODE_ACP_PROFILE.descriptor,
      capabilities: acpCapabilities(OPENCODE_ACP_PROFILE),
      expected: {
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        networkAccess: true
      }
    },
    {
      runtimeId: TEST_ACP_PROFILE.descriptor.id,
      descriptor: TEST_ACP_PROFILE.descriptor,
      capabilities: acpCapabilities(TEST_ACP_PROFILE),
      expected: {
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        networkAccess: true
      }
    }
  ])(
    'persists the $runtimeId adapter default when the API omits security settings',
    async ({ runtimeId, descriptor, capabilities, expected }) => {
      const dir = await testDirectory('task-monki-runtime-defaults-');
      const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
      const adapter = scriptedRuntime.adapter;
      Object.defineProperty(adapter, 'descriptor', { value: descriptor });
      vi.spyOn(adapter, 'capabilities').mockResolvedValue(
        capabilities as AgentRuntimeCapabilities
      );
      const resolveExecution = vi.spyOn(adapter, 'resolveExecution');
      const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
        ...scriptedRuntime.serviceOptions,
        agentRuntimeAdapters: [adapter]
      });

      const task = await service.createTask({
        runtimeId,
        title: `${runtimeId} defaults`,
        prompt: 'Use the runtime-owned default policy.',
        repositoryId: (await addTestRepository(store, dir)).id
      });

      expect(task.agentSettings).toMatchObject({
        runtimeId,
        ...expected
      });
      expect(resolveExecution).not.toHaveBeenCalled();
    }
  );

  it('registers all built-in runtime profiles without starting them in inert mode', async () => {
    const dir = await testDirectory('task-monki-runtime-composition-');
    const persistence = await openTestPersistence(path.join(dir, 'profile'));
    const service = new TaskManagerService(
      persistence.tasks,
      dir,
      undefined,
      { ...testServiceExecutables(),
        agentProviderStartupDisabledReason: 'inert test',
        appSettingsStore: persistence.settings,
        agentRuntimeStore: persistence.agentRuntime,
        taskRuntimeAccess: persistence.taskRuntime
      }
    );
    await service.init();
    const catalog = await service.getAgentRuntimeCatalog();

    expect(catalog.runtimes.map((runtime) => runtime.preflight.runtime.id)).toEqual([
      'codex',
      'opencode',
      'grok-acp',
      'antigravity-acp',
      'claude-agent-acp'
    ]);
    expect(
      catalog.runtimes.every((runtime) => !runtime.preflight.readiness.canStart)
    ).toBe(true);
    await service.shutdown();
  });

  it('applies persisted and updated executable settings through the owning runtime', async () => {
    const dir = await testDirectory('task-monki-runtime-executable-settings-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const adapter = scriptedRuntime.adapter;
    Object.defineProperty(adapter, 'descriptor', {
      value: OPENCODE_ACP_PROFILE.descriptor
    });
    vi.spyOn(adapter, 'capabilities').mockResolvedValue(acpCapabilities(OPENCODE_ACP_PROFILE));
    vi.spyOn(adapter, 'preflight').mockResolvedValue({
      runtime: OPENCODE_ACP_PROFILE.descriptor,
      readiness: createRuntimeReadiness('READY', 'OpenCode is ready.'),
      capabilities: acpCapabilities(OPENCODE_ACP_PROFILE),
    });
    vi.spyOn(adapter, 'listModels').mockResolvedValue([
      model('opencode', 'openai')
    ]);
    const configureRuntime = vi.fn(async () => undefined);
    Object.defineProperty(adapter, 'configureRuntime', { value: configureRuntime });
    const cursorAdapter = new ScriptedAgentRuntimeAdapter(scriptedRuntime.taskRuntime);
    Object.defineProperty(cursorAdapter, 'descriptor', {
      value: TEST_ACP_PROFILE.descriptor
    });
    vi.spyOn(cursorAdapter, 'capabilities').mockResolvedValue(
      acpCapabilities(TEST_ACP_PROFILE)
    );
    const configureGrok = vi.fn(async () => undefined);
    Object.defineProperty(cursorAdapter, 'configureRuntime', {
      value: configureGrok
    });
    const settingsStore = new MemoryAppSettingsStore({
      defaultRuntimeId: 'opencode',
      runtimeExecutablePaths: { opencode: '/opt/agents/opencode' }
    });
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      agentRuntimeAdapters: [adapter, cursorAdapter],
      appSettingsStore: settingsStore,
      agentProviderStartupDisabledReason: 'settings-only test'
    });

    await service.init();
    expect(configureRuntime).toHaveBeenCalledWith({
      executable: '/opt/agents/opencode',
      options: { [OPENCODE_CONSENT_OPTION]: 'off' },
      restart: false
    });
    configureRuntime.mockClear();
    configureGrok.mockClear();

    await service.updateAppSettings({
      runtimeExecutablePaths: { opencode: '/usr/local/bin/opencode' }
    });
    expect(configureRuntime).toHaveBeenCalledWith({
      executable: '/usr/local/bin/opencode',
      options: { [OPENCODE_CONSENT_OPTION]: 'off' },
      restart: true
    });
    expect(configureGrok).not.toHaveBeenCalled();
    expect((await settingsStore.get()).runtimeExecutablePaths).toEqual({
      opencode: '/usr/local/bin/opencode'
    });
    await expect(
      service.updateAppSettings({
        runtimeExecutablePaths: { 'unknown-runtime': '/tmp/not-a-runtime' }
      })
    ).rejects.toThrow('unknown-runtime');
    await service.shutdown();
  });

  it('keeps an explicit startup executable override ahead of saved runtime settings', async () => {
    const dir = await testDirectory('task-monki-runtime-executable-override-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const adapter = scriptedRuntime.adapter;
    Object.defineProperty(adapter, 'descriptor', {
      value: OPENCODE_ACP_PROFILE.descriptor
    });
    vi.spyOn(adapter, 'capabilities').mockResolvedValue(acpCapabilities(OPENCODE_ACP_PROFILE));
    const configureRuntime = vi.fn(async () => undefined);
    Object.defineProperty(adapter, 'configureRuntime', { value: configureRuntime });
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      agentRuntimeAdapters: [adapter],
      acpExecutablePaths: { opencode: '/debug/overrides/opencode' },
      appSettingsStore: new MemoryAppSettingsStore({
        defaultRuntimeId: 'opencode',
        runtimeExecutablePaths: { opencode: '/saved/opencode' }
      }),
      agentProviderStartupDisabledReason: 'settings-only test'
    });

    await service.init();
    expect(configureRuntime).toHaveBeenCalledWith({
      executable: '/debug/overrides/opencode',
      options: { [OPENCODE_CONSENT_OPTION]: 'off' },
      restart: false
    });
    await service.shutdown();
  });

  it('rejects an unsafe runtime before task creation can probe it in browser development', async () => {
    const dir = await testDirectory('task-monki-browser-runtime-create-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const adapter = scriptedRuntime.adapter;
    Object.defineProperty(adapter, 'descriptor', {
      value: OPENCODE_ACP_PROFILE.descriptor
    });
    vi.spyOn(adapter, 'capabilities').mockResolvedValue(acpCapabilities(OPENCODE_ACP_PROFILE));
    const resolveExecution = vi.spyOn(adapter, 'resolveExecution');
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      agentRuntimeAdapters: [adapter],
      allowAgentNetworkAccess: false
    });

    await expect(
      service.createTask({
        runtimeId: 'opencode',
        title: 'Unsafe browser runtime',
        prompt: 'Do not start the provider.',
        repositoryId: (await addTestRepository(store, dir)).id
      })
    ).rejects.toThrow('browser development');
    expect(resolveExecution).not.toHaveBeenCalled();
    expect((await store.snapshot()).tasks).toEqual([]);
    await service.shutdown();
  });

  it.each([
    {
      surface: 'desktop',
      allowAgentNetworkAccess: undefined,
      presetId: 'approve-for-me',
      expected: { sandbox: 'WORKSPACE_WRITE', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', networkAccess: false },
      previewAgent: { supported: true }
    },
    {
      surface: 'browser development',
      allowAgentNetworkAccess: false,
      presetId: 'restricted',
      expected: { sandbox: 'WORKSPACE_WRITE', approvalPolicy: 'never', approvalsReviewer: 'user', networkAccess: false },
      // Its folder requests need an escalatable approval policy.
      previewAgent: { supported: false, reason: expect.stringContaining('Use the Electron app for the Preview agent') }
    }
  ])('defaults Codex tasks to a preset the $surface surface can start', async ({ allowAgentNetworkAccess, presetId, expected, previewAgent }) => {
    const dir = await testDirectory('task-monki-surface-default-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      ...(allowAgentNetworkAccess === undefined ? {} : { allowAgentNetworkAccess })
    });

    const catalog = await service.getAgentRuntimeCatalog();
    const codex = catalog.runtimes.find((runtime) => runtime.preflight.runtime.id === 'codex');
    // The renderer preselects the catalog default; task creation must apply the same preset.
    expect(codex?.preflight.capabilities.executionPolicy.defaultPresetId).toBe(presetId);
    expect(projectAgentExecutionSupport(codex!.preflight.capabilities, 'PREVIEW_AGENT')).toMatchObject(previewAgent);
    const task = await service.createTask({
      runtimeId: 'codex',
      title: 'Surface default',
      prompt: 'Use the default access.',
      repositoryId: (await addTestRepository(store, dir)).id
    });
    expect(task.agentSettings).toMatchObject({ runtimeId: 'codex', ...expected });
    await service.shutdown();
  });

  it('persists but does not apply unsafe runtime executable changes in browser development', async () => {
    const dir = await testDirectory('task-monki-browser-runtime-settings-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const adapter = scriptedRuntime.adapter;
    Object.defineProperty(adapter, 'descriptor', {
      value: OPENCODE_ACP_PROFILE.descriptor
    });
    vi.spyOn(adapter, 'capabilities').mockResolvedValue(acpCapabilities(OPENCODE_ACP_PROFILE));
    const configureRuntime = vi.fn(async () => undefined);
    Object.defineProperty(adapter, 'configureRuntime', { value: configureRuntime });
    const settingsStore = new MemoryAppSettingsStore({
      defaultRuntimeId: 'opencode'
    });
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions,
      agentRuntimeAdapters: [adapter],
      appSettingsStore: settingsStore,
      allowAgentNetworkAccess: false
    });

    await service.updateAppSettings({
      runtimeExecutablePaths: { opencode: '/usr/local/bin/opencode' }
    });

    expect(configureRuntime).not.toHaveBeenCalled();
    expect((await settingsStore.get()).runtimeExecutablePaths).toEqual({
      opencode: '/usr/local/bin/opencode'
    });
    await service.shutdown();
  });

  it('rejects contradictory runtime identities at the service boundary', async () => {
    const dir = await testDirectory('task-monki-runtime-identity-conflict-');
    const { store, ...scriptedRuntime } = await openScriptedTaskManagerPersistence(path.join(dir, 'store'));
    const service = new TaskManagerService(store, dir, undefined, { ...testServiceExecutables(),
      ...scriptedRuntime.serviceOptions
    });

    await expect(
      service.createTask({
        runtimeId: 'codex',
        title: 'Conflicting runtime',
        prompt: 'Reject ambiguous ownership.',
        repositoryId: (await addTestRepository(store, dir)).id,
        agentSettings: { runtimeId: 'opencode' }
      })
    ).rejects.toThrow('runtime must match');
    expect((await store.snapshot()).tasks).toEqual([]);
    await service.shutdown();
  });
});

function model(runtimeId: string, modelProvider: string): AgentModel {
  return {
    id: `${runtimeId}:${modelProvider}/default`,
    runtimeId,
    modelProvider,
    model: 'default',
    displayName: 'Default',
    hidden: false,
    supportedReasoningEfforts: [],
    serviceTiers: [],
    inputModalities: ['text'],
    isDefault: true
  };
}
