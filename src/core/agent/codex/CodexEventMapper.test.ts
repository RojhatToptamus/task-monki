import { describe, expect, it } from 'vitest';
import {
  codexTurnBlocked,
  codexTurnConnectionRefusal,
  mapModel,
  mapThreadStatus,
  settingsFromThreadResponse,
  settingsFromThreadSettings,
  toSandboxMode,
  toSandboxPolicy
} from './CodexEventMapper';
import type { CodexErrorInfo } from './protocol/generated/v2/CodexErrorInfo';
import type { TurnError } from './protocol/generated/v2/TurnError';

describe('Codex event mapping', () => {
  // A turn Codex ends for its connection's sign-in or key turns the connection expired or refused;
  // a limit or an outage must not, or a working connection would ask to sign in again.
  it('tells a refused connection from other turn failures', () => {
    const error = (codexErrorInfo: CodexErrorInfo | null): TurnError =>
      ({ message: 'failed', codexErrorInfo, additionalDetails: null, misalignment: null });

    expect(codexTurnConnectionRefusal(error('unauthorized'), 'chatgpt-plan')).toBe('SIGN_IN');
    expect(codexTurnConnectionRefusal(error('unauthorized'), 'openai-key')).toBe('KEY');
    expect(codexTurnConnectionRefusal(error({ httpConnectionFailed: { httpStatusCode: 401 } }))).toBe('SIGN_IN');
    expect(
      codexTurnConnectionRefusal(error({ responseStreamConnectionFailed: { httpStatusCode: 401 } }), 'openai-key')
    ).toBe('KEY');
    for (const other of [
      'usageLimitExceeded',
      'serverOverloaded',
      'other',
      { httpConnectionFailed: { httpStatusCode: 403 } },
      { responseStreamDisconnected: { httpStatusCode: null } },
      null
    ] as const) {
      expect(codexTurnConnectionRefusal(error(other), 'chatgpt-plan')).toBeUndefined();
    }
    expect(codexTurnConnectionRefusal(null, 'chatgpt-plan')).toBeUndefined();
  });

  it('knows what the provider refused to answer from an outage, a limit and a denied tool', () => {
    const blocked = (codexErrorInfo: CodexErrorInfo | null) => codexTurnBlocked({ message: 'failed', codexErrorInfo, additionalDetails: null, misalignment: null });
    expect((['cyberPolicy', 'bioPolicy', 'misalignmentPolicyViolation'] as const).map(blocked)).toEqual([true, true, true]);
    expect([...(['policyCapacityUnavailable', 'usageLimitExceeded', 'tooManyDenials', 'badRequest', null] as const).map(blocked), codexTurnBlocked(undefined)]).toEqual(Array(6).fill(false));
  });

  it('uses live Codex model image capabilities for Design availability', () => {
    const model = {
      id: 'gpt-5.6-luna',
      model: 'gpt-5.6-luna',
      displayName: 'GPT-5.6 Luna',
      description: 'Test model',
      hidden: false,
      supportedReasoningEfforts: [],
      defaultReasoningEffort: 'low',
      inputModalities: ['text', 'image'],
      serviceTiers: [],
      defaultServiceTier: null,
      isDefault: true
    };
    expect(mapModel(model as never).designSupport).toMatchObject({
      maturity: 'stable',
      detail: expect.stringContaining('model catalog reports image input')
    });
    expect(
      mapModel({ ...model, inputModalities: ['text'] } as never).designSupport
    ).toMatchObject({
      maturity: 'unsupported',
      detail: expect.stringContaining('reports no image input support')
    });
  });

  it('does not invent a provider that model/list did not report', () => {
    expect(
      mapModel({
        id: 'gpt-test',
        model: 'gpt-test',
        displayName: 'GPT Test',
        description: 'Test model',
        hidden: false,
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'low',
        inputModalities: ['text'],
        serviceTiers: [],
        defaultServiceTier: null,
        isDefault: true
      } as never)
    ).toMatchObject({ id: 'codex:gpt-test', runtimeId: 'codex', model: 'gpt-test' });
    expect(
      mapModel({
        id: 'gpt-test',
        model: 'gpt-test',
        displayName: 'GPT Test',
        description: 'Test model',
        hidden: false,
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'low',
        inputModalities: ['text'],
        serviceTiers: [],
        defaultServiceTier: null,
        isDefault: true
      } as never)
    ).not.toHaveProperty('modelProvider');
  });
  it('keeps workspace writes scoped to the task worktree with network disabled', () => {
    expect(
      toSandboxPolicy(
        {
          sandbox: 'WORKSPACE_WRITE',
          networkAccess: false
        },
        '/tmp/task-worktree'
      )
    ).toEqual({
      type: 'workspaceWrite',
      writableRoots: ['/tmp/task-worktree'],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true
    });
  });

  it('preserves network access as an independent workspace-write sandbox setting', () => {
    expect(
      toSandboxPolicy(
        {
          sandbox: 'WORKSPACE_WRITE',
          networkAccess: true
        },
        '/tmp/task-worktree'
      )
    ).toEqual({
      type: 'workspaceWrite',
      writableRoots: ['/tmp/task-worktree'],
      networkAccess: true,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true
    });
  });

  it('maps read-only settings and approval wait states without inference', () => {
    expect(toSandboxMode({ sandbox: 'READ_ONLY' })).toBe('read-only');
    expect(
      mapThreadStatus({
        type: 'active',
        activeFlags: ['waitingOnApproval']
      })
    ).toBe('AWAITING_APPROVAL');
  });

  it('maps approvals reviewer from thread responses and settings notifications', () => {
    expect(
      settingsFromThreadResponse({
        model: 'fake-model',
        modelProvider: 'openai',
        serviceTier: null,
        reasoningEffort: 'high',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandbox: {
          type: 'workspaceWrite',
          writableRoots: ['/tmp/task-worktree'],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true
        }
      }).approvalsReviewer
    ).toBe('auto_review');
    expect(
      settingsFromThreadSettings({
        cwd: '/tmp/task-worktree',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: ['/tmp/task-worktree'],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true
        },
        activePermissionProfile: null,
        model: 'fake-model',
        modelProvider: 'openai',
        serviceTier: null,
        effort: 'high',
        summary: null,
        collaborationMode: null,
        personality: null
      } as never).approvalsReviewer
    ).toBe('auto_review');
  });

  it('preserves external-sandbox network observations for cold-start policy checks', () => {
    for (const [networkAccess, expected] of [
      ['enabled', true],
      ['restricted', false]
    ] as const) {
      expect(
        settingsFromThreadResponse({
          model: 'fake-model',
          modelProvider: 'openai',
          serviceTier: null,
          reasoningEffort: null,
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          sandbox: { type: 'externalSandbox', networkAccess }
        })
      ).toMatchObject({ networkAccess: expected, sandbox: 'DANGER_FULL_ACCESS' });
      expect(
        settingsFromThreadSettings({
          cwd: '/tmp/task-worktree',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          sandboxPolicy: { type: 'externalSandbox', networkAccess },
          activePermissionProfile: null,
          model: 'fake-model',
          modelProvider: 'openai',
          serviceTier: null,
          effort: null,
          summary: null,
          collaborationMode: null,
          personality: null
        } as never)
      ).toMatchObject({ networkAccess: expected, sandbox: 'DANGER_FULL_ACCESS' });
    }
  });
});
