import { describe, expect, it } from 'vitest';
import { browserDevSettingsViolations } from '../../core/agent/BrowserDevAgentBoundary';
import {
  formatAgentPermissionMode,
  isAgentNetworkAccessEnabled,
  inferAgentPermissionMode,
  matchingExecutionPolicyPreset,
  settingsForExecutionPolicyPreset
} from './agentPermissions';
import type { AgentExecutionPolicyPreset } from '../../shared/contracts';

describe('agent permission settings', () => {
  it('maps runtime-owned permission presets to execution settings', () => {
    const restricted = settingsForExecutionPolicyPreset(preset({
      id: 'restricted',
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      networkAccess: 'DISABLED'
    }), {
      networkAccess: true
    });
    expect(restricted).toEqual({
      sandbox: 'WORKSPACE_WRITE',
      networkAccess: false,
      approvalPolicy: 'never',
      approvalsReviewer: 'user'
    });
    expect(browserDevSettingsViolations(restricted)).toEqual([]);
    expect(
      settingsForExecutionPolicyPreset(preset({
        id: 'ask',
        sandbox: 'WORKSPACE_WRITE',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        networkAccess: 'OPTIONAL'
      }), { networkAccess: true })
    ).toEqual({
      sandbox: 'WORKSPACE_WRITE',
      networkAccess: true,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    });
    expect(
      settingsForExecutionPolicyPreset(preset({
        id: 'auto',
        sandbox: 'WORKSPACE_WRITE',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        networkAccess: 'OPTIONAL'
      }), { networkAccess: true })
    ).toEqual({
      sandbox: 'WORKSPACE_WRITE',
      networkAccess: true,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review'
    });
    expect(settingsForExecutionPolicyPreset(preset({
      id: 'auto',
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      networkAccess: 'OPTIONAL'
    }))).toEqual({
      sandbox: 'WORKSPACE_WRITE',
      networkAccess: false,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review'
    });
    expect(settingsForExecutionPolicyPreset(preset({
      id: 'provider-full',
      sandbox: 'DANGER_FULL_ACCESS',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      networkAccess: 'REQUIRED'
    }))).toEqual({
      sandbox: 'DANGER_FULL_ACCESS',
      networkAccess: true,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    });
  });

  it('detects task-specific approval reviewer modes without creating run states', () => {
    expect(
      inferAgentPermissionMode({
        sandbox: 'READ_ONLY',
        networkAccess: false,
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      })
    ).toBe('RESTRICTED');
    expect(
      formatAgentPermissionMode({
        sandbox: 'WORKSPACE_WRITE',
        networkAccess: false,
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      })
    ).toBe('Restricted');
    expect(
      inferAgentPermissionMode({
        sandbox: 'WORKSPACE_WRITE',
        networkAccess: false,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review'
      })
    ).toBe('APPROVE_FOR_ME');
    expect(
      formatAgentPermissionMode({
        sandbox: 'WORKSPACE_WRITE',
        networkAccess: true,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review'
      })
    ).toBe('Auto review');
    expect(
      isAgentNetworkAccessEnabled({
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      })
    ).toBe(true);
    expect(
      formatAgentPermissionMode({
        runtimeId: 'opencode',
        sandbox: 'DANGER_FULL_ACCESS',
        networkAccess: true,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user'
      })
    ).toBe('Ask for approval');
    expect(
      inferAgentPermissionMode({
        runtimeId: 'grok-acp',
        sandbox: 'DANGER_FULL_ACCESS',
        networkAccess: true,
        approvalPolicy: 'auto-accept-edits',
        approvalsReviewer: 'user'
      })
    ).toBe('AUTO_ACCEPT_EDITS');
    expect(
      formatAgentPermissionMode({
        runtimeId: 'grok-acp',
        sandbox: 'DANGER_FULL_ACCESS',
        networkAccess: true,
        approvalPolicy: 'auto-accept-edits',
        approvalsReviewer: 'user'
      })
    ).toBe('Auto-accept edits');
  });

  it('selects the runtime preset that owns the current sandbox and approval policy', () => {
    const restricted = preset({
      id: 'restricted',
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      networkAccess: 'DISABLED'
    });
    const ask = preset({
      id: 'ask',
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      networkAccess: 'OPTIONAL'
    });
    expect(matchingExecutionPolicyPreset([restricted, ask], {
      sandbox: 'WORKSPACE_WRITE',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    })?.id).toBe('ask');
    expect(matchingExecutionPolicyPreset([restricted, ask], {
      sandbox: 'WORKSPACE_WRITE', approvalPolicy: 'never', approvalsReviewer: 'user', networkAccess: true
    })).toBeUndefined();
    expect(matchingExecutionPolicyPreset([restricted, ask], {
      sandbox: 'READ_ONLY',
      approvalPolicy: 'never',
      approvalsReviewer: 'user'
    })).toBeUndefined();
  });
});

function preset(
  input: Omit<AgentExecutionPolicyPreset, 'label' | 'detail' | 'repositoryMutation'> & {
    repositoryMutation?: AgentExecutionPolicyPreset['repositoryMutation'];
  }
): AgentExecutionPolicyPreset {
  return {
    repositoryMutation: input.repositoryMutation ?? 'ALLOW',
    ...input,
    label: input.id,
    detail: `${input.id} policy`
  };
}
