import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { acpCapabilities, CLAUDE_AGENT_ACP_PROFILE } from '../../core/agent/acp/AcpRuntimeProfiles';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import type { ConnectionModel } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import type { AgentExecutionSettings, AgentModel, AgentRuntimeState } from '../../shared/contracts';
import { PreRunSetup } from './PreRunSetup';

const place = { kind: 'THIS_COMPUTER' } as const;
const plan: ConnectionSummary = { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false };
const ownLogin: ConnectionSummary = { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false };
const model: ConnectionModel = { id: 'codex:gpt-5', runtimeId: 'codex', model: 'gpt-5', displayName: 'GPT-5', hidden: false, isDefault: true,
  supportedReasoningEfforts: [], serviceTiers: [], inputModalities: ['text'], connectionId: plan.id };
// Codex's own readiness is the person's own login's, signed out here.
const signedOut: AgentRuntimeState = {
  preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
    readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }) },
  models: [], refreshedAt: '2026-11-20T00:00:00.000Z'
};

function setup(connectionId: string) {
  return render(<PreRunSetup prompt="Add the badge" action={{ label: 'Start', onClick: vi.fn() }} agent={{
    runtimeId: 'codex', settings: { runtimeId: 'codex', model: 'gpt-5', connectionId }, models: [model], runtimes: [signedOut],
    connections: [plan, ownLogin], catalogs: [{ connectionId: plan.id, runtimeId: 'codex', models: [model], state: 'connected', startable: true },
      { connectionId: ownLogin.id, runtimeId: 'codex', models: [], state: 'expired', startable: false, unavailableReason: 'Sign in to Codex before starting a task.' }],
    onSettingsChange: vi.fn(), access: false
  }} />);
}

describe('a task\'s first turn on a connection', () => {
  it('waits on its connection\'s own readiness, not on the person\'s own login', () => {
    setup(plan.id);
    expect(screen.queryByText('Sign in to Codex before starting a task.')).toBeNull();
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says why it waits where it runs on the person\'s own login, signed out', () => {
    setup(ownLogin.id);
    expect(screen.getByText('Sign in to Codex before starting a task.')).toBeTruthy();
  });
});

describe('a runner task\'s first turn on another runtime', () => {
  const runner = { kind: 'RUNNER', hostId: 'host-1' } as const;
  const sonnet: AgentModel = { id: 'claude:sonnet', runtimeId: 'claude-agent-acp', model: 'sonnet', displayName: 'Sonnet', hidden: false, isDefault: true,
    supportedReasoningEfforts: [], serviceTiers: [], inputModalities: ['text'] };
  const claude: AgentRuntimeState = {
    preflight: { runtime: CLAUDE_AGENT_ACP_PROFILE.descriptor, capabilities: acpCapabilities(CLAUDE_AGENT_ACP_PROFILE),
      readiness: createRuntimeReadiness('READY', 'Ready.', { checks: { modelCatalog: 'AVAILABLE' } }) },
    models: [sonnet], refreshedAt: '2026-11-20T00:00:00.000Z'
  };
  // The runner's other runtime as the page carries it: no models of its own; the person's source has them.
  const codex: AgentRuntimeState = { ...signedOut, preflight: { ...signedOut.preflight, readiness: createRuntimeReadiness('READY', 'Ready.') } };
  const team: ConnectionSummary = { id: 'system:claude-agent-acp', kind: 'system', runtimeId: 'claude-agent-acp', place: runner, state: 'connected', runningTurns: 0, forgettable: false };
  const myPlan: ConnectionSummary = { ...plan, place: runner };

  it('offers the person\'s own Codex models beside the task runtime\'s, and takes Codex with the model chosen there', () => {
    const onSettingsChange = vi.fn();
    const view = (settings: AgentExecutionSettings) => <PreRunSetup prompt="Add the badge" action={{ label: 'Start', onClick: vi.fn() }} agent={{
      runtimeId: 'claude-agent-acp', settings, models: [sonnet, model], runtimes: [claude, codex], connections: [team, myPlan],
      activeConnections: { codex: myPlan.id }, catalogs: [{ connectionId: myPlan.id, runtimeId: 'codex', models: [model], state: 'connected', startable: true }],
      onSettingsChange, access: false
    }} />;
    const shown = render(view({ runtimeId: 'claude-agent-acp', model: 'sonnet' }));
    fireEvent.click(screen.getByRole('button', { name: /^Model: Sonnet/u }));
    const listbox = screen.getByRole('listbox', { name: 'Models by provider' });
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('Sonnet'), expect.stringContaining('GPT-5')
    ]);
    fireEvent.click(within(listbox).getAllByRole('option')[1]!);
    expect(onSettingsChange).toHaveBeenLastCalledWith(expect.objectContaining({ runtimeId: 'codex', model: 'gpt-5' }));
    // Chosen, the first turn is Codex's on the person's plan: its model shows, and its start waits on that source alone.
    shown.rerender(view(onSettingsChange.mock.lastCall![0] as AgentExecutionSettings));
    expect(screen.getByRole('button', { name: /^Model: GPT-5/u })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a new worktree\'s setup that failed', () => {
  // Catches a first turn held with no reason the driver can read, a log they cannot reach, a held
  // turn with no way on, and a "Start without setup" that skips setup but leaves the start to a second press.
  it('shows what setup printed beside why the first turn waits, and starts without it in one press', async () => {
    const onRun = vi.fn(async () => undefined);
    const onClick = vi.fn(async () => undefined);
    render(<PreRunSetup prompt="Add the badge" action={{ label: 'Start', onClick }}
      worktreeSetup={{ setup: { environment: {}, status: 'FAILED', exitCode: 3, log: 'npm ERR! missing\n' }, onRun }} />);
    expect(screen.getByText('Setup failed with exit code 3.')).toBeTruthy();
    expect(screen.getByLabelText('Setup output').textContent).toBe('npm ERR! missing\n');
    expect(screen.getByText('Setup failed. Run it again, or start without setup.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Start without setup' }));
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledWith('Add the badge'));
    expect(onRun).toHaveBeenCalledWith('SKIP');
    const again = screen.getByRole('button', { name: 'Run setup again' }) as HTMLButtonElement;
    await vi.waitFor(() => expect(again.disabled).toBe(false));
    fireEvent.click(again);
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledWith('RUN'));
  });
});

describe('a start that waits for setup', () => {
  // Catches a start that still reads as starting after it was dropped, with no reason, so its
  // presser cannot tell why nothing started or start again.
  it('says setup runs while the start waits, then why the start did not go, and offers Start again', async () => {
    const view = (status?: 'RUNNING' | 'SUCCEEDED', error?: string) => (
      <PreRunSetup prompt="Add the badge" action={{ label: 'Start', onClick: () => Promise.resolve(), ...(error ? { error } : {}) }}
        {...(status ? { worktreeSetup: { setup: { environment: {}, status } } } : {})} />
    );
    const { rerender } = render(view());
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Starting…' })).toBeTruthy());
    rerender(view('RUNNING'));
    expect(screen.getByText('Setup is running.')).toBeTruthy();
    const moved = 'The wheel moved before setup finished. Take the wheel to start again.';
    rerender(view('SUCCEEDED', moved));
    expect(screen.getByRole('alert').textContent).toBe(moved);
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
