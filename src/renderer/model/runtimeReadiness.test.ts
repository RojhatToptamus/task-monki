import { describe, expect, it } from 'vitest';
import type { AgentRuntimeState } from '../../shared/contracts';
import { createRuntimeReadiness, notDownloadedReadiness } from '../../core/agent/AgentRuntimeReadiness';
import {
  runtimeExecutionUnavailableReason,
  runtimeFact,
  runtimeReadinessView,
  selectConfiguredRuntimeForOperation
} from './runtimeReadiness';

describe('runtimeReadinessView', () => {
  it('keeps a discovered on-demand runtime startable without calling it ready', () => {
    const view = runtimeReadinessView(
      state(
        createRuntimeReadiness(
          'DISCOVERED',
          'The executable was found; its live session contract is checked on first use.'
        )
      )
    );

    expect(view).toMatchObject({
      canStart: true,
      label: 'Available to start',
      tone: 'muted',
      optionSuffix: ' (available to start)'
    });
  });

  it('projects warning-severity diagnostics while keeping informational notices out of primary UI', () => {
    const view = runtimeReadinessView(
      state(
        createRuntimeReadiness('DISCOVERED', 'The executable was found.', {
          diagnostics: [
            {
              code: 'PROVIDER_PROCESS_NOT_SANDBOXED',
              severity: 'WARNING',
              stage: 'SECURITY',
              message: 'The provider process is not sandboxed.'
            },
            {
              code: 'ACP_CLIENT_TOOLS_DISABLED',
              severity: 'INFO',
              stage: 'SECURITY',
              message: 'No ACP client tools are exposed.'
            },
            {
              code: 'PROVIDER_AUTHENTICATION_MANAGED',
              severity: 'INFO',
              stage: 'AUTHENTICATION',
              message: 'Authentication remains provider-managed.'
            }
          ]
        })
      )
    );

    expect(view.warnings.map((diagnostic) => diagnostic.code)).toEqual([
      'PROVIDER_PROCESS_NOT_SANDBOXED'
    ]);
    expect(view.diagnostics).toHaveLength(3);
  });

  it('surfaces an authentication action without parsing diagnostic prose', () => {
    const view = runtimeReadinessView(
      state(
        createRuntimeReadiness(
          'AUTHENTICATION_REQUIRED',
          'Sign in before starting a task.',
          {
            nextAction: { kind: 'AUTHENTICATE', label: 'Sign in to provider' }
          }
        )
      )
    );

    expect(view).toMatchObject({
      canStart: false,
      label: 'Sign in required',
      detail: 'Sign in before starting a task.',
      tone: 'error',
      nextAction: 'Sign in to provider'
    });
  });

  it('keeps an unsupported security boundary blocked and actionable', () => {
    const view = runtimeReadinessView(
      state(
        createRuntimeReadiness(
          'UNSUPPORTED_SECURITY_POLICY',
          'This runtime cannot attest browser-development isolation.',
          {
            nextAction: { kind: 'VIEW_DETAILS', label: 'Review security limits' }
          }
        )
      )
    );

    expect(view).toMatchObject({
      canStart: false,
      label: 'Not supported on this computer',
      tone: 'error',
      nextAction: 'Review security limits'
    });
  });

  it('reserves Disabled for the settings switch instead of runtime availability', () => {
    const view = runtimeReadinessView(
      state(createRuntimeReadiness('DISABLED', 'The runtime is disabled in Settings.'))
    );

    expect(view).toMatchObject({
      canStart: false,
      label: 'Unavailable',
      optionSuffix: ' (unavailable)'
    });
  });

  it('stays with the configured runtime, and says why it cannot do work that only reads, instead of choosing another', () => {
    const configured = state(createRuntimeReadiness('READY', 'Ready'));
    configured.preflight.runtime = {
      ...configured.preflight.runtime,
      id: 'configured',
      displayName: 'Configured'
    };
    configured.preflight.capabilities = {
      ...configured.preflight.capabilities,
      runtimeId: 'configured',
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
      },
      readOnlyTurns: {
        maturity: 'unsupported',
        detail: 'Configured cannot deny repository changes.'
      }
    };
    const fallback = state(createRuntimeReadiness('READY', 'Ready'));
    fallback.preflight.runtime = {
      ...fallback.preflight.runtime,
      id: 'fallback',
      displayName: 'Fallback'
    };
    fallback.preflight.capabilities = {
      ...fallback.preflight.capabilities,
      runtimeId: 'fallback'
    };

    expect(
      selectConfiguredRuntimeForOperation(
        [configured, fallback],
        'configured',
        'PROMPT_REFINEMENT'
      )
    ).toEqual({ unavailableReason: 'This agent cannot refine a description.' });
  });

  it('says why a runtime cannot start in Task Monki\'s few words before workflow capability support, never the runtime\'s sentence', () => {
    const runtime = state(
      createRuntimeReadiness(
        'AUTHENTICATION_REQUIRED',
        'Sign in before starting this workflow.'
      )
    );

    expect(runtimeExecutionUnavailableReason(runtime, 'REVIEW')).toBe('Test is signed out');
  });

  it('does not block a Preview agent model on workflow capability metadata', () => {
    const runtime = state(createRuntimeReadiness('READY', 'Ready'));

    expect(
      selectConfiguredRuntimeForOperation(
        [runtime],
        'test',
        'PREVIEW_AGENT',
        {
          model: {
            inputModalities: ['text']
          }
        }
      )
    ).toEqual({ runtime });
  });
});

describe('runtimeFact', () => {
  it('says the agent by name and version while it can start, and why not from its typed status otherwise', () => {
    const ready = state(createRuntimeReadiness('READY', 'Connected.'));
    ready.preflight.runtimeVersion = 'codex-cli 0.48.0';
    expect(runtimeFact(ready)).toEqual({ text: 'Test 0.48.0', blocked: false });
    expect(runtimeFact(state(createRuntimeReadiness('NOT_INSTALLED', 'codex: command not found'))))
      .toEqual({ text: 'Test was not found', blocked: true, title: 'codex: command not found' });
    expect(runtimeFact(state(notDownloadedReadiness(ready.preflight.runtime)))).toEqual({ text: 'Test is not downloaded yet', blocked: true });
  });
});

function state(
  readiness: AgentRuntimeState['preflight']['readiness']
): AgentRuntimeState {
  return {
    preflight: {
      runtime: {
        id: 'test',
        displayName: 'Test',
        kind: 'ACP_AGENT',
        transport: 'STDIO',
        lifecycleScope: 'APPLICATION',
        ways: [{ kind: 'system', way: 'OWN_LOGIN' }]
      },
      readiness,
      capabilities: {
        runtimeId: 'test',
        executionPolicy: {
          defaultPresetId: 'test',
          presets: [
            {
              id: 'test',
              label: 'Test',
              description: 'Test',
              sandbox: 'READ_ONLY',
              repositoryMutation: 'DENY',
              approvalPolicy: 'never',
              approvalsReviewer: 'user',
              networkAccess: 'DISABLED'
            }
          ],
          detail: 'Test'
        },
        readOnlyTurns: { maturity: 'unsupported' },
        modelCatalog: { maturity: 'unsupported' },
        activeTurnSteering: { maturity: 'unsupported' },
        turnInterruption: { maturity: 'unsupported' },
        attachmentDelivery: { maturity: 'unsupported' },
        extensions: {}
      }
    },
    models: [],
    refreshedAt: new Date(0).toISOString()
  };
}
