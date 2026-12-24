import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CLAUDE_AGENT_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { codexCapabilities, CODEX_RUNTIME_DESCRIPTOR } from '../../core/agent/codex/codexCapabilities';
import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionModel } from '../../shared/connectionCatalog';
import type { AgentModel, AgentRuntimeState } from '../../shared/contracts';
import { AgentModelSelector } from './AgentModelSelector';
import { OpenConnectionsContext } from './useConnections';

const model: AgentModel = {
  id: 'grok-acp:xai/default',
  runtimeId: 'grok-acp',
  modelProvider: 'xai',
  model: 'default',
  displayName: 'Auto',
  hidden: false,
  isDefault: true,
  supportedReasoningEfforts: [],
  serviceTiers: [],
  inputModalities: ['text']
};

const runtime: AgentRuntimeState = {
  preflight: {
    runtime: {
      id: 'grok-acp',
      displayName: 'Grok',
      kind: 'ACP_AGENT',
      transport: 'STDIO',
      lifecycleScope: 'APPLICATION',
      ways: [{ kind: 'system', way: 'OWN_LOGIN' }]
    },
    readiness: createRuntimeReadiness('DISCOVERED', 'Grok is available.'),
    capabilities: {
      ...codexCapabilities(),
      runtimeId: 'grok-acp',
      modelCatalog: { maturity: 'experimental', activation: 'EXPLICIT' }
    }
  },
  models: [],
  refreshedAt: '2026-07-19T12:00:00.000Z'
};

const readyRuntime: AgentRuntimeState = {
  ...runtime,
  preflight: {
    ...runtime.preflight,
    readiness: createRuntimeReadiness('READY', 'Grok is ready.', {
      checks: { modelCatalog: 'AVAILABLE' }
    })
  }
};

describe('AgentModelSelector', () => {
  it('keeps the requested provider in place while its models load', async () => {
    let finishDiscovery: (() => void) | undefined;
    const discoveryPending = new Promise<void>((resolve) => {
      finishDiscovery = resolve;
    });
    const discover = vi.fn(() => discoveryPending);
    const view = render(
      <AgentModelSelector showRuntimeLabel={false}
        label="Implementation"
        runtimeId="grok-acp"
        modelId={model.id}
        models={[model]}
        runtimes={[runtime]}
        onDiscoverModels={discover}
        onSelectionChange={() => undefined}
      />
    );

    expect(discover).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Implementation: Auto via Grok' }));
    const search = screen.getByRole('combobox', {
      name: 'Search models and providers'
    });
    const loadOption = screen.getByRole('option', {
      name: 'Load models via Grok'
    });
    const loadOptionId = loadOption.id;
    fireEvent.click(loadOption);

    expect(discover).toHaveBeenCalledOnce();
    expect(discover).toHaveBeenCalledWith('grok-acp');
    expect(
      screen.getByRole('option', { name: 'Loading models… via Grok' }).id
    ).toBe(loadOptionId);
    expect(search.getAttribute('aria-activedescendant')).toBe(loadOptionId);

    view.rerender(
      <AgentModelSelector showRuntimeLabel={false}
        label="Implementation"
        runtimeId="grok-acp"
        modelId={model.id}
        models={[model]}
        runtimes={[readyRuntime]}
        onDiscoverModels={discover}
        onSelectionChange={() => undefined}
      />
    );

    expect(
      screen.getByRole('option', { name: 'Loading models… via Grok' }).id
    ).toBe(loadOptionId);
    expect(search.getAttribute('aria-activedescendant')).toBe(loadOptionId);

    await act(async () => finishDiscovery?.());
    await waitFor(() =>
      expect(search.getAttribute('aria-activedescendant')).toBe(
        screen.getByRole('option', { name: 'Auto via Grok' }).id
      )
    );
  });

  it('shows the exact reason for a model that the workflow cannot use', () => {
    const onSelectionChange = vi.fn();
    const reason = 'This model does not report the capabilities required by Design Mode.';
    render(
      <AgentModelSelector
        label="Design"
        runtimeId="grok-acp"
        modelId=""
        models={[model]}
        runtimes={[readyRuntime]}
        modelUnavailableReason={() => reason}
        onSelectionChange={onSelectionChange}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Design: Grok' })
    );
    const option = screen.getByRole('option', {
      name: `Auto via Grok, unavailable. ${reason}`
    });

    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.getAttribute('title')).toBe(reason);
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.click(option);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it('searches model and provider names while keeping matching provider groups intact', () => {
    const grokLarge: AgentModel = {
      ...model,
      id: 'grok-acp:xai/large',
      model: 'large',
      displayName: 'Grok Large',
      isDefault: false
    };
    const codexRuntime: AgentRuntimeState = {
      ...readyRuntime,
      preflight: {
        ...readyRuntime.preflight,
        runtime: {
          ...readyRuntime.preflight.runtime,
          id: 'codex',
          displayName: 'Codex'
        }
      }
    };
    const luna: AgentModel = {
      ...model,
      id: 'codex:gpt-5.6-luna',
      runtimeId: 'codex',
      modelProvider: 'openai',
      model: 'gpt-5.6-luna',
      displayName: 'Luna'
    };
    render(
      <AgentModelSelector
        label="Implementation"
        runtimeId={model.runtimeId}
        modelId={model.id}
        models={[model, grokLarge, luna]}
        runtimes={[readyRuntime, codexRuntime]}
        onSelectionChange={() => undefined}
      />
    );

    const trigger = screen.getByRole('button', {
      name: 'Implementation: Auto via Grok'
    });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const search = screen.getByRole('combobox', {
      name: 'Search models and providers'
    });

    fireEvent.change(search, { target: { value: 'Codex' } });
    expect(screen.getByRole('option', { name: 'Luna via Codex' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Auto via Grok' })).toBeNull();

    fireEvent.change(search, { target: { value: 'Grok' } });
    expect(screen.getByRole('option', { name: 'Auto via Grok' })).toBeTruthy();
    expect(
      screen.getByRole('option', { name: 'Grok Large via Grok' })
    ).toBeTruthy();

    fireEvent.change(search, { target: { value: 'not-a-model' } });
    expect(screen.getByText(/No model matches/u)).toBeTruthy();
  });

  it('keeps focus in search and selects available options with the keyboard', async () => {
    const onSelectionChange = vi.fn();
    const nextModel: AgentModel = {
      ...model,
      id: 'grok-acp:xai/next',
      model: 'next',
      displayName: 'Next',
      isDefault: false
    };
    const blockedModel: AgentModel = {
      ...nextModel,
      id: 'grok-acp:xai/blocked',
      model: 'blocked',
      displayName: 'Blocked'
    };
    render(
      <AgentModelSelector
        label="Implementation"
        runtimeId={model.runtimeId}
        modelId={model.id}
        models={[model, blockedModel, nextModel]}
        runtimes={[readyRuntime]}
        modelUnavailableReason={(candidate) =>
          candidate.id === blockedModel.id ? 'Not available for this workflow.' : undefined
        }
        onSelectionChange={onSelectionChange}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Implementation: Auto via Grok' })
    );
    const search = screen.getByRole('combobox', {
      name: 'Search models and providers'
    });
    await waitFor(() => expect(document.activeElement).toBe(search));

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Next via Grok' }).id
    );
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(onSelectionChange).toHaveBeenCalledWith(model.runtimeId, nextModel.id, undefined);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Implementation: Auto via Grok' })
      )
    );
  });

  // Catches a model change that drops the effort the person chose for the new model's default, or
  // that carries the old model's default over as if the person had chosen it.
  it('keeps an effort the person chose for a model that offers it, and leaves an unchosen one to the new model', () => {
    const onSelectionChange = vi.fn();
    const efforts = { supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' };
    const chosen: AgentModel = { ...model, id: 'grok-acp:xai/a', model: 'a', displayName: 'A', ...efforts };
    const offers: AgentModel = { ...chosen, id: 'grok-acp:xai/b', model: 'b', displayName: 'B', isDefault: false, defaultReasoningEffort: 'low' };
    const lacks: AgentModel = { ...offers, id: 'grok-acp:xai/c', model: 'c', displayName: 'C', supportedReasoningEfforts: ['high'] };
    const picker = (effort: string, designDefault?: (candidate: AgentModel) => string | undefined) => (
      <AgentModelSelector label="Model" runtimeId={chosen.runtimeId} modelId={chosen.id} reasoningEffort={effort}
        models={[chosen, offers, lacks]} runtimes={[readyRuntime]} onSelectionChange={onSelectionChange} onReasoningEffortChange={() => undefined}
        {...(designDefault ? { defaultReasoningEffort: designDefault } : {})} />
    );
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
      fireEvent.click(screen.getByRole('option', { name: `${name} via Grok` }));
    };
    const view = render(picker('medium'));
    choose('B');
    expect(onSelectionChange).toHaveBeenLastCalledWith(chosen.runtimeId, offers.id, 'medium');
    choose('C');
    expect(onSelectionChange).toHaveBeenLastCalledWith(chosen.runtimeId, lacks.id, undefined);
    // High is A's own default: nothing was chosen, so B takes its own.
    view.rerender(picker('high'));
    choose('B');
    expect(onSelectionChange).toHaveBeenLastCalledWith(chosen.runtimeId, offers.id, undefined);
    // A Design shows its own default when nothing is chosen; that is not a choice either.
    view.rerender(picker('medium', () => 'medium'));
    choose('B');
    expect(onSelectionChange).toHaveBeenLastCalledWith(chosen.runtimeId, offers.id, undefined);
  });

  it('closes when its scrolling container moves', () => {
    render(
      <div data-testid="scroll-container" style={{ overflowY: 'auto' }}>
        <AgentModelSelector
          label="Implementation"
          runtimeId={model.runtimeId}
          modelId={model.id}
          models={[model]}
          runtimes={[readyRuntime]}
          onSelectionChange={() => undefined}
        />
      </div>
    );

    const trigger = screen.getByRole('button', {
      name: 'Implementation: Auto via Grok'
    });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    fireEvent.scroll(screen.getByTestId('scroll-container'));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('AgentModelSelector grouped by agent', () => {
  const place = { kind: 'THIS_COMPUTER' } as const;
  const connections: ConnectionSummary[] = [
    { id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', place, state: 'connected', runningTurns: 0, forgettable: false },
    { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false },
    { id: 'conn-claude', kind: 'claude-plan', runtimeId: 'claude-agent-acp', place, state: 'expired', runningTurns: 0, forgettable: false },
    { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false, account: { label: 'dana@example.test', plan: 'Plus' } }
  ];
  const gpt: AgentModel = { ...model, id: 'codex:gpt-5', runtimeId: 'codex', model: 'gpt-5', displayName: 'GPT-5', modelProvider: 'openai' };
  // One model under two connections is two entries: the plan's, and the person's own login's, which names none.
  const models = [{ ...gpt, connectionId: 'conn-chatgpt' } as AgentModel, gpt];
  const readyAs = (runtime: AgentRuntimeState['preflight']['runtime']): AgentRuntimeState => ({
    ...readyRuntime,
    preflight: { ...readyRuntime.preflight, runtime, capabilities: { ...readyRuntime.preflight.capabilities, runtimeId: runtime.id } }
  });
  const runtimes = [readyAs(CODEX_RUNTIME_DESCRIPTOR), readyAs(CLAUDE_AGENT_ACP_PROFILE.descriptor)];
  const active = { codex: 'conn-chatgpt', 'claude-agent-acp': 'conn-claude' };

  it('offers each provider\'s active source\'s models, and links a provider with no usable source to Settings in one last line', () => {
    const openConnections = vi.fn();
    render(
      <OpenConnectionsContext.Provider value={openConnections}>
        <AgentModelSelector label="Model" runtimeId="codex" modelId="codex:gpt-5" models={models}
          runtimes={runtimes} connections={connections} activeConnections={active} onSelectionChange={() => undefined} />
      </OpenConnectionsContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Model: GPT-5 via Codex' }));
    const titles = [...document.querySelectorAll('.tm-agent-console__group-title')].map((title) => [...title.children].map((part) => part.textContent));
    expect(titles).toEqual([['Codex']]);
    // The plan's model alone: the person's own login is not the active source.
    expect(screen.getAllByRole('option', { name: /^GPT-5 via Codex/u })).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'GPT-5 via Codex' }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('option', { name: 'Connect Claude. Open Settings, Agents' }));
    expect(openConnections).toHaveBeenCalledOnce();
  });

  it('chooses a model on its provider\'s active source, naming no connection', () => {
    const onSelectionChange = vi.fn();
    render(<AgentModelSelector label="Model" runtimeId="codex" modelId="" models={models}
      runtimes={runtimes} connections={connections} activeConnections={active} onSelectionChange={onSelectionChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5 via Codex' }));
    expect(onSelectionChange).toHaveBeenLastCalledWith('codex', 'codex:gpt-5', undefined);
  });

  it('offers a connected plan while the person\'s own login is signed out, on the plan\'s own readiness', () => {
    // Codex's runtime state is its system login's: signed out here.
    const signedOut: AgentRuntimeState = { ...runtimes[0]!, preflight: { ...runtimes[0]!.preflight,
      readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { modelCatalog: 'AVAILABLE', authentication: 'REQUIRED' } }) } };
    const onSelectionChange = vi.fn();
    render(<AgentModelSelector label="Model" runtimeId="codex" modelId="codex:gpt-5" models={models}
      runtimes={[signedOut]} connections={connections.filter((connection) => connection.runtimeId === 'codex')} activeConnections={active}
      catalogs={[{ connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [models[0] as ConnectionModel], state: 'connected', startable: true }]} onSelectionChange={onSelectionChange} />);
    const trigger = screen.getByRole('button', { name: 'Model: GPT-5 via Codex' });
    expect(trigger.className).not.toContain('tm-agent-console__trigger--error');
    fireEvent.click(trigger);
    const plan = screen.getByRole('option', { name: 'GPT-5 via Codex' });
    expect(plan.getAttribute('aria-disabled')).toBe('false');
    fireEvent.click(plan);
    expect(onSelectionChange).toHaveBeenCalledWith('codex', 'codex:gpt-5', undefined);
  });

  it('offers a connected Claude plan its own models, never loading the runtime\'s own login\'s', () => {
    const needsActivation: AgentRuntimeState = { ...runtimes[1]!, preflight: { ...runtimes[1]!.preflight,
      readiness: createRuntimeReadiness('DISCOVERED', 'Connected; session pending', { checks: { modelCatalog: 'UNKNOWN' } }),
      capabilities: { ...runtimes[1]!.preflight.capabilities, modelCatalog: { maturity: 'inferred', activation: 'EXPLICIT' } } } };
    const sonnet = { ...model, id: 'claude-agent-acp:sonnet', runtimeId: 'claude-agent-acp', model: 'sonnet', displayName: 'Sonnet', connectionId: 'conn-claude' } as ConnectionModel;
    const onSelectionChange = vi.fn();
    const onDiscoverModels = vi.fn(async () => undefined);
    render(<AgentModelSelector label="Model" runtimeId="claude-agent-acp" modelId="" models={[sonnet]} runtimes={[needsActivation]}
      connections={[{ ...connections[2]!, state: 'connected' }, connections[0]!]} activeConnections={active}
      catalogs={[{ connectionId: 'conn-claude', runtimeId: 'claude-agent-acp', models: [sonnet], state: 'connected', startable: true }]}
      onSelectionChange={onSelectionChange} onDiscoverModels={onDiscoverModels} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
    expect(screen.queryByRole('option', { name: /Load models/u })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Sonnet via Claude' }));
    expect(onSelectionChange).toHaveBeenCalledWith('claude-agent-acp', 'claude-agent-acp:sonnet', undefined);
    expect(onDiscoverModels).not.toHaveBeenCalled();
  });
});

describe('AgentModelSelector on a runner\'s task', () => {
  const place = { kind: 'RUNNER', hostId: 'host-1' } as const;
  const team: ConnectionSummary = { id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', place, state: 'connected', runningTurns: 0, forgettable: false };
  const key: ConnectionSummary = { id: '00000000-0000-4000-8000-000000000001', kind: 'anthropic-key', runtimeId: 'claude-agent-acp', place,
    state: 'connected', keyLastFour: 'wxyz', runningTurns: 0, forgettable: false };
  const claude: AgentRuntimeState = {
    ...readyRuntime,
    preflight: { ...readyRuntime.preflight, runtime: CLAUDE_AGENT_ACP_PROFILE.descriptor,
      capabilities: { ...readyRuntime.preflight.capabilities, runtimeId: 'claude-agent-acp' } }
  };
  // The runner's own models are the team's account's, which its operator allows; the person's key offers its own.
  const sonnet: AgentModel = { ...model, id: 'claude-agent-acp:sonnet', runtimeId: 'claude-agent-acp', model: 'sonnet', displayName: 'Sonnet', modelProvider: 'anthropic' };
  const opus = { ...sonnet, id: 'claude-agent-acp:opus', model: 'opus', displayName: 'Opus', isDefault: false, connectionId: key.id } as ConnectionModel;
  const catalogs = [{ connectionId: key.id, runtimeId: 'claude-agent-acp', models: [opus], state: 'connected' as const, startable: true }];
  const titles = () => [...document.querySelectorAll('.tm-agent-console__group-title')].map((title) => [...title.children].map((part) => part.textContent));

  it('groups the runner\'s models by provider on the reader\'s own source', () => {
    const view = render(<AgentModelSelector label="Model" runtimeId="claude-agent-acp" modelId="" models={[sonnet, opus]} runtimes={[claude]}
      connections={[key, team]} activeConnections={{}} catalogs={catalogs} onSelectionChange={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
    // Nothing chosen: the team's account, with the models its operator allows.
    expect(titles()).toEqual([['Claude']]);
    expect(screen.getByRole('option', { name: 'Sonnet via Claude' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Opus via Claude' })).toBeNull();
    view.unmount();

    // Their own key chosen: its own catalog, billed to them.
    render(<AgentModelSelector label="Model" runtimeId="claude-agent-acp" modelId="" models={[sonnet, opus]} runtimes={[claude]}
      connections={[key, team]} activeConnections={{ 'claude-agent-acp': key.id }} catalogs={catalogs} onSelectionChange={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
    expect(titles()).toEqual([['Claude']]);
    expect(screen.getByRole('option', { name: 'Opus via Claude' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Sonnet via Claude' })).toBeNull();
  });

  it('links a chosen key that is not kept yet to Settings, never running on the team\'s account in its place', () => {
    const openConnections = vi.fn();
    render(
      <OpenConnectionsContext.Provider value={openConnections}>
        <AgentModelSelector label="Model" runtimeId="claude-agent-acp" modelId="" models={[sonnet]} runtimes={[claude]}
          connections={[{ ...key, state: 'disconnected', keyLastFour: undefined }, team]} activeConnections={{ 'claude-agent-acp': key.id }}
          onSelectionChange={() => undefined} />
      </OpenConnectionsContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: /^Model:/u }));
    expect(screen.queryByRole('option', { name: 'Sonnet via Claude' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Connect Claude. Open Settings, Agents' }));
    expect(openConnections).toHaveBeenCalledOnce();
  });
});
