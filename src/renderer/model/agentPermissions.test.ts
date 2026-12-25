import { describe, expect, it } from 'vitest';
import { browserDevSettingsViolations } from '../../core/agent/BrowserDevAgentBoundary';
import {
  isAgentNetworkAccessEnabled,
  requestedEdits,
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

  it('reads the lines that a tool call asks to change, with two around them', () => {
    const edit = (oldText: string | null, newText: string) => requestedEdits({
      commandActions: [{ kind: 'edit', content: [{ type: 'diff', path: 'a.ts', oldText, newText }] }]
    });
    expect(edit('one\ntwo\nthree\nfour\nfive\n', 'one\ntwo\nthree\n4\nfive\n')).toEqual([{ path: 'a.ts', diff: '  two\n  three\n- four\n+ 4\n  five' }]);
    // A new file, and lines that repeat what stands beside them.
    expect(edit(null, 'one\n')[0]!.diff).toBe('+ one');
    expect(edit('a\na\n', 'a\na\na\n')[0]!.diff).toBe('  a\n  a\n+ a');
    expect(requestedEdits({ commandActions: [{ kind: 'execute', content: [{ type: 'diff', path: 'a.ts', newText: '' }] }] })).toEqual([]);
  });

  it('reads full access as network access', () => {
    expect(
      isAgentNetworkAccessEnabled({
        sandbox: 'DANGER_FULL_ACCESS',
        approvalPolicy: 'never',
        approvalsReviewer: 'user'
      })
    ).toBe(true);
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
    label: input.id
  };
}
