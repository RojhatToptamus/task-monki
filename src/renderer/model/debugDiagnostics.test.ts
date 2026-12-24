import { describe, expect, it } from 'vitest';
import type { Finding } from '../../shared/contracts';
import { describeHealthFinding } from './debugDiagnostics';

const observedAt = '2026-06-24T10:00:00.000Z';

describe('debug diagnostics model', () => {
  it('uses product-facing labels for noisy runtime finding codes', () => {
    const view = describeHealthFinding(finding('AGENT_MUTATION_AMBIGUOUS'));

    expect(view.title).toBe('Delivery status uncertain');
    expect(view.detail).toBe('Codex App Server mutation timed out after submission.');
    expect(view.meta).not.toContain('AGENT_MUTATION_AMBIGUOUS');
  });

  it('handles malformed finding timestamps without leaking invalid dates', () => {
    const view = describeHealthFinding({
      ...finding('WORKTREE_OPERATION_FAILED'),
      createdAt: 'not-a-date'
    });

    expect(view.title).toBe('Worktree operation failed');
    expect(view.meta).toBe('unknown time');
  });

  it('has product-facing titles for current task health finding codes', () => {
    const titles = new Map(
      [
        'AGENT_PROTOCOL_INCIDENT',
        'AGENT_MUTATION_AMBIGUOUS',
        'WORKTREE_OPERATION_FAILED',
        'WORKFLOW_TRANSITION_BLOCKED',
        'GITHUB_PREFLIGHT_NOT_READY',
        'BRANCH_PUBLISH_FAILED',
        'PR_CLOSED_WITHOUT_MERGE'
      ].map((code) => [code, describeHealthFinding(finding(code)).title])
    );

    expect(titles).toEqual(
      new Map([
        ['AGENT_PROTOCOL_INCIDENT', 'Provider protocol issue'],
        ['AGENT_MUTATION_AMBIGUOUS', 'Delivery status uncertain'],
        ['WORKTREE_OPERATION_FAILED', 'Worktree operation failed'],
        ['WORKFLOW_TRANSITION_BLOCKED', 'Workflow transition blocked'],
        ['GITHUB_PREFLIGHT_NOT_READY', 'GitHub setup needs attention'],
        ['BRANCH_PUBLISH_FAILED', 'Branch publish failed'],
        ['PR_CLOSED_WITHOUT_MERGE', 'Pull request closed without merge']
      ])
    );
  });
});

function finding(code: string): Finding {
  return {
    id: `${code}:1`,
    code,
    severity: 'WARNING',
    message: 'Codex App Server mutation timed out after submission.',
    createdAt: observedAt
  };
}
