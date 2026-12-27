import { describe, expect, it } from 'vitest';
import {
  ACP_RUNTIME_PROFILES,
  ANTIGRAVITY_ACP_PROFILE,
  GROK_ACP_PROFILE,
  CLAUDE_AGENT_ACP_PROFILE,
  OPENCODE_ACP_PROFILE,
  acpCapabilities,
  acpDesignSupport,
  acpImageInputSupport,
  acpModelIdentity,
  acpModelInputModalities,
  acpModelValue
} from './AcpRuntimeProfiles';
import { TEST_ACP_PROFILE } from '../../../testSupport/acpRuntimeProfile';
import { projectAgentExecutionSupport } from '../../../shared/agentExecutionSupport';
import { normalizeAcpReadOnlyExecutionSettings } from './AcpRuntimeAdapter';

describe('ACP runtime profiles', () => {
  it('defines unique first-class runtime identities', () => {
    const ids = ACP_RUNTIME_PROFILES.map((profile) => profile.descriptor.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'opencode',
      'grok-acp',
      'antigravity-acp',
      'claude-agent-acp'
    ]);
  });

  // The person's own settings in `agy` can answer every question before Task Monki sees it.
  it('runs Antigravity for tasks alone, asking, away from the settings that turn its questions off', () => {
    const capabilities = acpCapabilities(ANTIGRAVITY_ACP_PROFILE, { platform: 'darwin' });
    expect(ANTIGRAVITY_ACP_PROFILE.argv).toEqual(['acp', '--cli_dir_name', 'task-monki']);
    expect(ANTIGRAVITY_ACP_PROFILE.askingModeId).toBe('default');
    expect(capabilities.executionPolicy.presets.map((preset) => preset.id)).toEqual(['ask-for-approval']);
    for (const operation of ['REVIEW', 'PROMPT_REFINEMENT', 'READING_CHAT', 'PREVIEW_AGENT'] as const) {
      expect(projectAgentExecutionSupport(capabilities, operation).supported).toBe(false);
    }
    expect(acpDesignSupport({ profile: ANTIGRAVITY_ACP_PROFILE, promptCapabilities: { image: true }, modelId: 'gemini' }).maturity).toBe('unsupported');
  });

  // OpenCode can answer that it took a message during a turn, and then not read it.
  it('runs OpenCode in every workflow, and offers no message during its turn', () => {
    const capabilities = acpCapabilities(OPENCODE_ACP_PROFILE, { prompt: { image: true, embeddedContext: true }, platform: 'linux' });
    expect(capabilities.executionPolicy.presets.map((preset) => preset.id)).toEqual(['native-read-only', 'ask-for-approval', 'full-access']);
    for (const operation of ['REVIEW', 'PROMPT_REFINEMENT', 'READING_CHAT', 'PREVIEW_AGENT'] as const) {
      expect(projectAgentExecutionSupport(capabilities, operation)).toEqual({ supported: true });
    }
    expect(acpDesignSupport({ profile: OPENCODE_ACP_PROFILE, promptCapabilities: { image: true }, modelId: 'big' }).maturity).toBe('stable');
    expect(capabilities.activeTurnSteering.maturity).toBe('unsupported');
  });

  it('keeps the provider of each OpenCode model apart from the model, both ways', () => {
    const identities = ['acme/large', 'router/acme/large'].map((value) => acpModelIdentity(OPENCODE_ACP_PROFILE, value));
    expect(identities).toEqual([
      { id: 'opencode:acme/large', modelProvider: 'acme', model: 'large' },
      { id: 'opencode:router/acme/large', modelProvider: 'router', model: 'acme/large' }
    ]);
    expect(identities.map((identity) => acpModelValue(OPENCODE_ACP_PROFILE, identity))).toEqual(['acme/large', 'router/acme/large']);
    // An agent of one provider names its models as it likes.
    expect(acpModelIdentity(GROK_ACP_PROFILE, 'team/grok-4')).toEqual({ id: 'grok-acp:xai/team/grok-4', modelProvider: 'xai', model: 'team/grok-4' });
    expect(acpModelValue(GROK_ACP_PROFILE, { model: 'team/grok-4', modelProvider: 'xai' })).toBe('team/grok-4');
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
      'TASK_MONKI_OPENCODE_BIN',
      'TASK_MONKI_GROK_ACP_BIN',
      'TASK_MONKI_ANTIGRAVITY_BIN',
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

  it('exposes only the access policies each provider profile can enforce', () => {
    const policy = acpCapabilities(CLAUDE_AGENT_ACP_PROFILE).executionPolicy;
    expect(policy.defaultPresetId).toBe('ask-for-approval');
    expect(policy.presets).toEqual([
      expect.objectContaining({
        id: 'native-read-only',
        label: 'Read only',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'NEVER',
        repositoryMutation: 'DENY'
      }),
      expect.objectContaining({
        id: 'ask-for-approval',
        label: 'Ask me',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'on-request',
        repositoryMutation: 'ASK'
      }),
      expect.objectContaining({
        id: 'approve-for-me',
        label: 'Approve for me',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        repositoryMutation: 'ALLOW'
      }),
      expect.objectContaining({
        id: 'full-access',
        label: 'Full access',
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'never',
        repositoryMutation: 'ALLOW'
      })
    ]);
    expect(policy.detail).toContain('does not provide an enforceable process sandbox');
    // OpenCode has no such mode.
    expect(acpCapabilities(OPENCODE_ACP_PROFILE).executionPolicy.presets.map((preset) => preset.approvalsReviewer)).not.toContain('auto_review');

    expect(acpCapabilities(GROK_ACP_PROFILE).executionPolicy).toMatchObject({
      defaultPresetId: 'ask-for-approval',
      presets: [
        expect.objectContaining({ id: 'ask-for-approval', label: 'Ask me', approvalPolicy: 'on-request' }),
        expect.objectContaining({ id: 'auto-accept-edits', label: 'Approve for me', approvalPolicy: 'auto-accept-edits' }),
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
    expect(acpCapabilities(TEST_ACP_PROFILE).executionPolicy.presets).toEqual([
      expect.objectContaining({ id: 'ask-for-approval', approvalPolicy: 'on-request' })
    ]);
  });

  it('uses proven native read-only modes without executable version allowlists', () => {
    expect(CLAUDE_AGENT_ACP_PROFILE.readOnlyTurnPolicy).toMatchObject({
      modeId: 'plan',
      policyId: 'claude-agent-acp/plan-preview-generation@v2'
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
        runtimeVersion: 'grok 2.0.25',
        modelId: 'grok-next'
      })
    ).toMatchObject({
      advertised: false,
      enabled: false,
      unavailableReason: expect.stringContaining('did not advertise ACP image input')
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: {},
        runtimeVersion: 'grok 2.0.25',
        modelId: 'grok-next'
      })
    ).toMatchObject({
      advertised: undefined,
      enabled: false,
      unavailableReason: expect.stringContaining('did not report whether ACP image input')
    });
    expect(
      acpImageInputSupport({
        profile: GROK_ACP_PROFILE,
        promptCapabilities: { image: true },
        runtimeVersion: 'grok 2.0.25',
        modelId: 'grok-next'
      })
    ).toMatchObject({
      advertised: true,
      enabled: true,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp']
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
        promptCapabilities: { image: true },
        runtimeVersion: 'grok 2.0.25',
        modelId: 'grok-next'
      })
    ).toMatchObject({ maturity: 'stable' });
  });
});
