import { describe, expect, it } from 'vitest';
import type { AgentRuntimeCapabilities } from './agent';
import { projectAgentExecutionSupport } from './agentExecutionSupport';

describe('projectAgentExecutionSupport', () => {
  it('keeps current workflow support in one provider-neutral projection', () => {
    const capabilities = supportedCapabilities();

    expect(projectAgentExecutionSupport(capabilities, 'ACTIVE_TURN_STEERING')).toEqual({
      supported: true
    });
    expect(projectAgentExecutionSupport(capabilities, 'PROMPT_REFINEMENT')).toEqual({
      supported: true
    });
    expect(
      projectAgentExecutionSupport(capabilities, 'PREVIEW_AGENT')
    ).toEqual({ supported: true });
    expect(projectAgentExecutionSupport(capabilities, 'READING_CHAT')).toEqual({
      supported: true
    });
    expect(
      projectAgentExecutionSupport(capabilities, 'DESIGN', {
        model: {
          inputModalities: ['text', 'image'],
          designSupport: { maturity: 'stable' }
        }
      })
    ).toEqual({ supported: true });
  });

  it('offers no work that only reads to an agent that can always change files', () => {
    const capabilities = supportedCapabilities({
      readOnlyTurns: {
        maturity: 'unsupported',
        detail: 'This profile can still mutate through child agents.'
      }
    });

    for (const operation of [
      'PROMPT_REFINEMENT',
      'REVIEW',
      'READING_CHAT'
    ] as const) {
      expect(projectAgentExecutionSupport(capabilities, operation).supported).toBe(false);
    }
  });

  it('does not use runtime or model allowlists for the Preview agent', () => {
    const capabilities = supportedCapabilities({
      readOnlyTurns: {
        maturity: 'unsupported',
        detail: 'This profile can still mutate a repository.'
      }
    });

    expect(
      projectAgentExecutionSupport(capabilities, 'PREVIEW_AGENT')
    ).toEqual({ supported: true });
    expect(
      projectAgentExecutionSupport(capabilities, 'PREVIEW_AGENT', {
        model: {
          inputModalities: ['text']
        }
      })
    ).toEqual({ supported: true });
  });

  it('refuses the Preview agent only where the runtime reports it cannot hold the conversation', () => {
    // Grok Build's read-only turns run in a dedicated process that denies Task Monki tools.
    const capabilities = supportedCapabilities();
    const refused = {
      ...capabilities,
      extensions: {
        ...capabilities.extensions,
        'task-monki.preview-agent': { maturity: 'unsupported' as const, detail: 'Read-only work runs in a separate process.' }
      }
    };
    expect(projectAgentExecutionSupport(refused, 'PREVIEW_AGENT')).toEqual({
      supported: false,
      reason: 'Read-only work runs in a separate process.'
    });
    expect(projectAgentExecutionSupport(refused, 'REVIEW')).toEqual({ supported: true });
  });

  it('requires the complete current Design contract, which the read-only workflows do not', () => {
    const capabilities = supportedCapabilities();

    expect(
      projectAgentExecutionSupport(capabilities, 'DESIGN', {
        model: {
          inputModalities: ['text'],
          designSupport: { maturity: 'stable' }
        }
      }).supported
    ).toBe(false);
    expect(
      projectAgentExecutionSupport(capabilities, 'DESIGN', {
        model: {
          inputModalities: ['text', 'image'],
          designSupport: {
            maturity: 'unsupported',
            detail: 'This model does not report the required Design capabilities.'
          }
        }
      })
    ).toEqual({
      supported: false,
      reason: 'This model does not report the required Design capabilities.'
    });
    expect(
      projectAgentExecutionSupport(
        supportedCapabilities({ attachmentDelivery: { maturity: 'unsupported' } }),
        'DESIGN'
      ).supported
    ).toBe(false);
    expect(
      projectAgentExecutionSupport(
        supportedCapabilities({
          executionPolicy: {
            defaultPresetId: 'read-only',
            detail: 'Read-only execution only.',
            presets: [
              {
                id: 'read-only',
                label: 'Read only',
                description: 'Read only',
                sandbox: 'READ_ONLY',
                repositoryMutation: 'DENY',
                approvalPolicy: 'never',
                approvalsReviewer: 'user',
                networkAccess: 'DISABLED'
              }
            ]
          }
        }),
        'DESIGN'
      )
    ).toEqual({
      supported: false,
      reason: 'This agent has no approval-free write policy for autonomous Design work.'
    });
    expect(
      projectAgentExecutionSupport(
        supportedCapabilities({
          executionPolicy: {
            defaultPresetId: 'write',
            detail: 'Write access only.',
            presets: [
              {
                id: 'write',
                label: 'Write',
                description: 'Write',
                sandbox: 'WORKSPACE_WRITE',
                repositoryMutation: 'ALLOW',
                approvalPolicy: 'never',
                approvalsReviewer: 'user',
                networkAccess: 'DISABLED'
              }
            ]
          }
        }),
        'READING_CHAT'
      )
    ).toEqual({ supported: true });
  });

  it('lets the explicit qualification harness bypass only candidate model and image gates', () => {
    const candidateModel = {
      inputModalities: ['text'],
      designSupport: {
        maturity: 'unsupported' as const,
        detail: 'This candidate does not report the required Design capabilities.'
      }
    };

    expect(
      projectAgentExecutionSupport(supportedCapabilities(), 'DESIGN', {
        model: candidateModel,
        allowCandidateDesignModel: true
      })
    ).toEqual({ supported: true });
    expect(
      projectAgentExecutionSupport(
        supportedCapabilities({ turnInterruption: { maturity: 'unsupported' } }),
        'DESIGN',
        {
          model: candidateModel,
          allowCandidateDesignModel: true
        }
      ).supported
    ).toBe(false);
  });
});

function supportedCapabilities(
  overrides: Partial<AgentRuntimeCapabilities> = {}
): AgentRuntimeCapabilities {
  const stable = { maturity: 'stable' as const };
  return {
    runtimeId: 'runtime',
    executionPolicy: {
      defaultPresetId: 'read-only',
      detail: 'Read-only execution.',
      presets: [
        {
          id: 'read-only',
          label: 'Read only',
          description: 'Read only',
          sandbox: 'READ_ONLY',
          repositoryMutation: 'DENY',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          networkAccess: 'DISABLED'
        },
        {
          id: 'write',
          label: 'Write',
          description: 'Write',
          sandbox: 'WORKSPACE_WRITE',
          repositoryMutation: 'ALLOW',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          networkAccess: 'DISABLED'
        }
      ]
    },
    readOnlyTurns: stable,
    modelCatalog: stable,
    activeTurnSteering: stable,
    turnInterruption: stable,
    attachmentDelivery: stable,
    extensions: {
      'task-monki.design-instructions': stable,
      'task-monki.design-skill-access': stable,
      'task-monki.design-browser-verification': stable
    },
    ...overrides
  };
}
