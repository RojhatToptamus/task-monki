import { describe, expect, it } from 'vitest';
import {
  ACP_RUNTIME_PROFILES,
  GROK_ACP_PROFILE,
  GROK_SESSION_MODEL_EXTENSION,
  CLAUDE_AGENT_ACP_PROFILE,
  acpCapabilities,
  acpDesignSupport,
  acpImageInputSupport,
  acpModelInputModalities
} from './AcpRuntimeProfiles';
import { TEST_ACP_PROFILE } from '../../../testSupport/acpRuntimeProfile';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { normalizeAcpReadOnlyExecutionSettings } from './AcpRuntimeAdapter';

describe('ACP runtime profiles', () => {
  it('defines unique first-class runtime identities', () => {
    const ids = ACP_RUNTIME_PROFILES.map((profile) => profile.descriptor.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'grok-acp',
      'claude-agent-acp'
    ]);
  });

  // Grok's own read-only sandbox is a launch contract for macOS alone.
  it("keeps Grok off runners and its own read-only sandbox unsupported on Linux", () => {
    const offeredOnRunners = ACP_RUNTIME_PROFILES.filter((profile) => profile.descriptor.ways.some((way) => way.runner));
    expect(offeredOnRunners).not.toContain(GROK_ACP_PROFILE);
    expect(acpCapabilities(GROK_ACP_PROFILE, { platform: 'linux' }).readOnlyTurns.maturity).toBe('unsupported');
  });

  it('uses provider-native ACP launch forms', () => {
    expect(TEST_ACP_PROFILE.argv).toEqual(['--acp']);
    expect(GROK_ACP_PROFILE.argv).toEqual([
      '--no-auto-update',
      '--permission-mode',
      'default',
      'agent',
      'stdio'
    ]);
    expect(GROK_ACP_PROFILE.defaultModel).toBe('grok-build');
    expect(GROK_ACP_PROFILE.readOnlyTurnPolicy).toMatchObject({
      kind: 'DEDICATED_PROCESS',
      launchArgv: expect.arrayContaining([
        '--no-leader',
        '--sandbox',
        'read-only',
        '--no-subagents'
      ])
    });
    if (GROK_ACP_PROFILE.readOnlyTurnPolicy?.kind !== 'DEDICATED_PROCESS') {
      throw new Error('Expected the Grok dedicated read-only process policy.');
    }
    expect(GROK_ACP_PROFILE.readOnlyTurnPolicy.launchArgv).toEqual([
      '--no-auto-update',
      '--sandbox',
      'read-only',
      '--permission-mode',
      'dontAsk',
      '--deny',
      'Edit(*)',
      '--deny',
      'Write(*)',
      '--deny',
      'MCPTool(*)',
      '--no-subagents',
      '--disable-web-search',
      'agent',
      '--no-leader',
      'stdio'
    ]);
    expect(GROK_ACP_PROFILE.readOnlyTurnPolicy.launchArgv.slice(-3)).toEqual([
      'agent',
      '--no-leader',
      'stdio'
    ]);
    expect(CLAUDE_AGENT_ACP_PROFILE.argv).toEqual([]);
  });

  it('requires a profile-owned non-mutating launch-contract probe', () => {
    expect(TEST_ACP_PROFILE.launchContractProbe.argv).toEqual(['--help']);
    expect(GROK_ACP_PROFILE.launchContractProbe.argv).toEqual([
      '--no-auto-update',
      '--permission-mode',
      'default',
      'agent',
      'stdio',
      '--help'
    ]);
    expect(CLAUDE_AGENT_ACP_PROFILE.launchContractProbe.argv).toEqual([
      '--cli',
      '--help'
    ]);
    for (const profile of ACP_RUNTIME_PROFILES) {
      expect(profile.launchContractProbe.requiredOutput.length).toBeGreaterThan(0);
    }
  });

  it('owns a unique executable override and versioned exact environment policy per profile', () => {
    expect(
      ACP_RUNTIME_PROFILES.map((profile) => profile.executableEnvironmentKey)
    ).toEqual([
      'TASK_MONKI_GROK_ACP_BIN',
      'TASK_MONKI_CLAUDE_AGENT_ACP_BIN'
    ]);
    for (const profile of ACP_RUNTIME_PROFILES) {
      expect(profile.environmentPolicy.contractId).toMatch(/@v\d+$/u);
      expect(new Set(profile.environmentPolicy.allowedKeys).size).toBe(
        profile.environmentPolicy.allowedKeys.length
      );
      expect(
        profile.environmentPolicy.sensitiveKeys.every((key) =>
          profile.environmentPolicy.allowedKeys.includes(key)
        )
      ).toBe(true);
      expect(profile.environmentPolicy.allowedKeys).not.toContain(
        'TASK_MONKI_UNRELATED_SECRET'
      );
      expect(profile.environmentPolicy.allowedKeys).not.toContain('CODEX_HOME');
    }
  });

  it('supports Claude cloud authentication without broad host inheritance', () => {
    expect(CLAUDE_AGENT_ACP_PROFILE.environmentPolicy.allowedKeys).toEqual(
      expect.arrayContaining([
        'CLAUDE_CODE_USE_BEDROCK',
        'AWS_PROFILE',
        'AWS_WEB_IDENTITY_TOKEN_FILE',
        'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
        'CLAUDE_CODE_USE_VERTEX',
        'ANTHROPIC_VERTEX_PROJECT_ID',
        'GOOGLE_APPLICATION_CREDENTIALS',
        'CLOUD_ML_REGION'
      ])
    );
  });

  it('gates model-catalog contracts to explicit profiles', () => {
    expect(GROK_SESSION_MODEL_EXTENSION).toEqual({
      contractId: 'grok-build-acp/session-models@v1',
      initializeResponseMetaField: 'modelState',
      setupResponseField: 'models',
      setModelMethod: 'session/set_model',
      setModelReasoningEffortMetaField: 'reasoningEffort',
      modelUpdateNotification: '_x.ai/models/update'
    });
    expect(GROK_ACP_PROFILE.sessionModelExtension).toBe(GROK_SESSION_MODEL_EXTENSION);
    expect(
      ACP_RUNTIME_PROFILES.filter((profile) => profile.sessionModelExtension).map(
        (profile) => profile.descriptor.id
      )
    ).toEqual(['grok-acp']);
  });

  it('exposes only the access policies each provider profile can enforce', () => {
    const policy = acpCapabilities(CLAUDE_AGENT_ACP_PROFILE).executionPolicy;
    expect(policy.defaultPresetId).toBe('ask-for-approval');
    expect(policy.presets).toEqual([
      expect.objectContaining({
        id: 'ask-for-approval',
        label: 'Ask for approval',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'on-request',
        repositoryMutation: 'ASK'
      }),
      expect.objectContaining({
        id: 'full-access',
        label: 'Full access',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'never',
        repositoryMutation: 'ALLOW'
      }),
      expect.objectContaining({
        id: 'native-read-only',
        label: 'Read-only',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'NEVER',
        repositoryMutation: 'DENY'
      })
    ]);
    expect(policy.detail).toContain('does not provide an enforceable process sandbox');

    expect(acpCapabilities(GROK_ACP_PROFILE).executionPolicy).toMatchObject({
      defaultPresetId: 'ask-for-approval',
      presets: [
        expect.objectContaining({ id: 'ask-for-approval', approvalPolicy: 'on-request' }),
        expect.objectContaining({ id: 'auto-accept-edits', approvalPolicy: 'auto-accept-edits' }),
        expect.objectContaining({ id: 'full-access', approvalPolicy: 'never' })
      ]
    });
    expect(acpCapabilities(GROK_ACP_PROFILE).readOnlyTurns).toMatchObject({
      maturity: 'unsupported',
      detail: expect.stringContaining('unknown platform')
    });
    const qualifiedGrok = acpCapabilities(GROK_ACP_PROFILE, {
      runtimeVersion: 'a-newer-version',
      platform: 'darwin'
    });
    expect(qualifiedGrok.readOnlyTurns).toMatchObject({ maturity: 'stable' });
    expect(qualifiedGrok.executionPolicy.presets).not.toContainEqual(
      expect.objectContaining({ repositoryMutation: 'DENY' })
    );
    // Its read-only process denies MCP tools, so the Preview conversation cannot run on Grok on any platform; the others keep it.
    expect(projectAgentExecutionSupport(qualifiedGrok, 'PREVIEW_AGENT')).toMatchObject({ supported: false });
    expect(projectAgentExecutionSupport(acpCapabilities(GROK_ACP_PROFILE), 'PREVIEW_AGENT')).toMatchObject({ supported: false });
    expect(projectAgentExecutionSupport(acpCapabilities(CLAUDE_AGENT_ACP_PROFILE), 'PREVIEW_AGENT')).toEqual({ supported: true });
    expect(acpCapabilities(CLAUDE_AGENT_ACP_PROFILE).executionPolicy.presets).toEqual([
      expect.objectContaining({ id: 'ask-for-approval', approvalPolicy: 'on-request' }),
      expect.objectContaining({ id: 'full-access', approvalPolicy: 'never' }),
      expect.objectContaining({ id: 'native-read-only', approvalPolicy: 'NEVER' })
    ]);
    expect(acpCapabilities(TEST_ACP_PROFILE).executionPolicy.presets).toEqual([
      expect.objectContaining({ id: 'ask-for-approval', approvalPolicy: 'on-request' })
    ]);
  });

  it('uses proven native read-only modes without executable version allowlists', () => {
    expect(CLAUDE_AGENT_ACP_PROFILE.readOnlyTurnPolicy).toMatchObject({
      modeId: 'plan',
      policyId: 'claude-agent-acp/plan-preview-generation@v1'
    });
    expect(acpCapabilities(CLAUDE_AGENT_ACP_PROFILE)).toMatchObject({
      readOnlyTurns: {
        maturity: 'stable',
        detail: expect.stringContaining('compares repository state')
      }
    });
    expect(acpCapabilities(CLAUDE_AGENT_ACP_PROFILE, {
      runtimeVersion: 'a-newer-version'
    })).toMatchObject({
      readOnlyTurns: { maturity: 'stable' }
    });
    expect(GROK_ACP_PROFILE.readOnlyTurnPolicy).toMatchObject({
      kind: 'DEDICATED_PROCESS',
      policyId: 'grok-build/read-only-process@v1',
      platform: 'darwin'
    });
    expect(acpCapabilities(GROK_ACP_PROFILE)).toMatchObject({
      readOnlyTurns: { maturity: 'unsupported' }
    });
    expect(
      acpCapabilities(GROK_ACP_PROFILE, {
        runtimeVersion: 'grok 2.0.0',
        platform: 'darwin'
      })
    ).toMatchObject({ readOnlyTurns: { maturity: 'stable' } });
  });

  it('maps provider-neutral read-only resolution to Claude Plan without changing normal Tasks', () => {
    expect(
      normalizeAcpReadOnlyExecutionSettings(CLAUDE_AGENT_ACP_PROFILE, {
        runtimeId: CLAUDE_AGENT_ACP_PROFILE.descriptor.id,
        sandbox: 'READ_ONLY',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        networkAccess: false
      })
    ).toMatchObject({
      sandbox: 'DANGER_FULL_ACCESS',
      approvalPolicy: 'NEVER',
      approvalsReviewer: 'user',
      networkAccess: true,
      runtimeOptions: {
        'claude-agent-acp': { modeId: 'plan' }
      }
    });
    const normal = {
      runtimeId: CLAUDE_AGENT_ACP_PROFILE.descriptor.id,
      sandbox: 'DANGER_FULL_ACCESS' as const,
      approvalPolicy: 'never',
      approvalsReviewer: 'user' as const,
      networkAccess: true
    };
    expect(normalizeAcpReadOnlyExecutionSettings(CLAUDE_AGENT_ACP_PROFILE, normal)).toBe(
      normal
    );
    expect(
      normalizeAcpReadOnlyExecutionSettings(GROK_ACP_PROFILE, {
        ...normal,
        runtimeId: GROK_ACP_PROFILE.descriptor.id,
        sandbox: 'READ_ONLY'
      })
    ).toMatchObject({
      sandbox: 'READ_ONLY',
      approvalPolicy: 'NEVER',
      runtimeOptions: {
        'grok-acp': {
          processPolicyId: 'grok-build/read-only-process@v1'
        }
      }
    });
  });

  it('gates provider-owned remembered permission choices to Grok', () => {
    expect(GROK_ACP_PROFILE.allowRememberedPermissions).toBe(true);
    expect(CLAUDE_AGENT_ACP_PROFILE.allowRememberedPermissions).toBeUndefined();
    expect(TEST_ACP_PROFILE.allowRememberedPermissions).toBeUndefined();
  });

  it('uses negotiated ACP image support without a provider-version allowlist', () => {
    expect(
      acpModelInputModalities({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: '2026.08.25-3e8eec8',
        modelId: 'sonnet'
      })
    ).toEqual(['text', 'image']);
    expect(
      acpModelInputModalities({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: '0.70.0',
        modelId: 'sonnet'
      })
    ).toEqual(['text', 'image']);
    for (const input of [
      { runtimeVersion: 'a-newer-version', modelId: 'default', image: true },
      { runtimeVersion: 'a-newer-version', modelId: 'other', image: true }
    ]) {
      expect(
        acpModelInputModalities({
          profile: CLAUDE_AGENT_ACP_PROFILE,
          promptCapabilities: { image: input.image },
          runtimeVersion: input.runtimeVersion,
          modelId: input.modelId
        })
      ).toEqual(['text', 'image']);
    }
    expect(
      acpModelInputModalities({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'a-newer-version',
        modelId: 'sonnet'
      })
    ).toEqual(['text']);
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'grok 1.0.13 (5e9a58528b76) [stable]',
        modelId: 'grok-4.6'
      })
    ).toMatchObject({
      advertised: false,
      enabled: true,
      capabilityDrift: true,
      compatibility: {
        mediaTypes: ['image/png', 'image/jpeg']
      }
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: {},
        runtimeVersion: 'grok 1.0.13 (5e9a58528b76) [stable]',
        modelId: 'grok-4.6'
      })
    ).toMatchObject({
      advertised: undefined,
      enabled: false,
      capabilityDrift: false,
      unavailableReason: expect.stringContaining('did not report whether ACP image input')
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'grok 2.0.0',
        modelId: 'grok-4.6'
      })
    ).toMatchObject({
      advertised: false,
      enabled: true,
      capabilityDrift: true
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'a-newer-version',
        modelId: 'new-image-model'
      })
    ).toMatchObject({
      advertised: false,
      enabled: true,
      capabilityDrift: true
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'grok 2.0.0',
        modelId: 'grok-next'
      })
    ).toMatchObject({
      advertised: true,
      enabled: true,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp'],
      capabilityDrift: false
    });
    expect(
      acpCapabilities(GROK_ACP_PROFILE, {
        prompt: { embeddedContext: true }
      }).attachmentDelivery.maturity
    ).toBe('stable');
    expect(
      acpCapabilities(GROK_ACP_PROFILE, {
        prompt: { embeddedContext: false }
      }).attachmentDelivery.maturity
    ).toBe('unsupported');
    expect(
      acpCapabilities(CLAUDE_AGENT_ACP_PROFILE, {
        prompt: { embeddedContext: true }
      }).attachmentDelivery
    ).toMatchObject({ maturity: 'stable' });
  });

  it('enables Design when the connected ACP path supports images', () => {
    expect(
      acpDesignSupport({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'a-newer-version',
        modelId: 'sonnet'
      })
    ).toMatchObject({ maturity: 'stable' });
    expect(
      acpDesignSupport({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'a-newer-version',
        modelId: 'sonnet'
      })
    ).toMatchObject({ maturity: 'stable' });
    expect(
      CLAUDE_AGENT_ACP_PROFILE.designSkillAdditionalDirectoryRequired
    ).toBe(true);
    expect(
      acpDesignSupport({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'other-version',
        modelId: 'sonnet'
      })
    ).toMatchObject({ maturity: 'stable' });
    expect(
      acpDesignSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'grok 1.0.13 (5e9a58528b76) [stable]',
        modelId: 'grok-4.6'
      })
    ).toMatchObject({
      maturity: 'stable',
      defaultReasoningEffort: 'low'
    });
    expect(
      acpDesignSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: false },
        runtimeVersion: 'grok 1.0.13 (5e9a58528b76) [stable]',
        modelId: 'grok-4.5'
      })
    ).toMatchObject({
      maturity: 'stable',
      defaultReasoningEffort: 'low'
    });
    expect(
      acpDesignSupport({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'a-newer-version',
        modelId: 'haiku'
      })
    ).toMatchObject({ maturity: 'stable' });
  });
});
