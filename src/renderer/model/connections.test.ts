import { describe, expect, it } from 'vitest';
import { CLAUDE_WITH_EVERY_WAY } from '../../testSupport/claudeProfile';
import { createRuntimeReadiness, notDownloadedReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { codexCapabilities, CODEX_RUNTIME_DESCRIPTOR } from '../../core/agent/codex/codexCapabilities';
import type { ConnectionModel } from '../../shared/connectionCatalog';
import type { ConnectionSummary } from '../../shared/connections';
import type { AgentModel, AgentRuntimeState } from '../../shared/contracts';
import {
  actionLabel,
  activeSource,
  chosenSource,
  catalogOnActiveSources,
  connectionRuntimeState,
  disconnectWarning,
  modelConnectionId,
  namedConnection,
  nothingToRun,
  promptRefinementSelection,
  sourceBilling,
  sourceName,
  sourceOptions,
  sourceView,
  type DeclaredAgent
} from './connections';

const THIS_COMPUTER = { kind: 'THIS_COMPUTER' } as const;
const CODEX = CODEX_RUNTIME_DESCRIPTOR;
const CLAUDE = CLAUDE_WITH_EVERY_WAY.descriptor;
/** An agent no Task Monki code knows: its adapter's declaration alone words its card. */
const NEXT: DeclaredAgent = {
  id: 'next-agent', displayName: 'Next', billing: { provider: 'Example', plan: 'Example Pro' },
  ways: [{ kind: 'next-key', way: 'KEY' }, { kind: 'next-plan', way: 'PLAN', signIn: ['BROWSER', 'DEVICE_CODE'] }, { kind: 'system', way: 'OWN_LOGIN' }]
};
const AGENTS = [CODEX, CLAUDE, NEXT];

function connection(overrides: Partial<ConnectionSummary> & Pick<ConnectionSummary, 'kind'>): ConnectionSummary {
  const runtimeId = overrides.runtimeId ?? AGENTS.find((agent) => agent.ways.some((way) => way.kind === overrides.kind))!.id;
  return {
    id: overrides.kind === 'system' ? `system:${runtimeId}` : `conn-${overrides.kind}`,
    runtimeId,
    place: THIS_COMPUTER,
    state: 'disconnected',
    runningTurns: 0,
    forgettable: false,
    ...overrides
  };
}

const agentOf = (source: ConnectionSummary) => AGENTS.find((agent) => agent.id === source.runtimeId)!;

function runtime(id: string, canStart: boolean): AgentRuntimeState {
  return {
    preflight: {
      runtime: id === 'codex' ? CODEX_RUNTIME_DESCRIPTOR
        : { id, displayName: id, kind: 'ACP_AGENT', transport: 'STDIO', lifecycleScope: 'APPLICATION', ways: [{ kind: 'system', way: 'OWN_LOGIN' }] },
      readiness: createRuntimeReadiness(canStart ? 'READY' : 'NOT_INSTALLED', canStart ? 'Ready.' : 'Not installed.'),
      capabilities: { ...codexCapabilities(), runtimeId: id }
    },
    models: [],
    refreshedAt: '2026-11-20T12:00:00.000Z'
  };
}

describe('an agent\'s sources', () => {
  it('names each source and says whom it bills from its agent\'s declaration alone', () => {
    expect([connection({ kind: 'chatgpt-plan' }), connection({ kind: 'openai-key' }), connection({ kind: 'system', runtimeId: 'codex' }),
      connection({ kind: 'claude-plan' }), connection({ kind: 'anthropic-key' }), connection({ kind: 'system', runtimeId: 'claude-agent-acp' }),
      connection({ kind: 'next-plan' }), connection({ kind: 'next-key' }), connection({ kind: 'system', runtimeId: 'next-agent' })]
      .map((source) => [sourceName(source, agentOf(source)), sourceBilling(source, agentOf(source))])).toEqual([
      ['ChatGPT plan', 'ChatGPT plan'],
      ['API key', 'OpenAI API key'],
      ['Codex on this computer', 'Codex on this computer'],
      ['Claude plan', 'Claude plan'],
      ['API key', 'Anthropic API key'],
      ['Claude on this computer', 'Claude on this computer'],
      ['Example Pro plan', 'Example Pro plan'],
      ['API key', 'Example API key'],
      ['Next on this computer', 'Next on this computer']
    ]);
    expect([CODEX, CLAUDE, NEXT].map((agent) => actionLabel('SIGN_IN', agent))).toEqual(['Sign in with ChatGPT', 'Sign in with Claude', 'Sign in with Example Pro']);
  });

  it('offers each way the agent declares, in its order, and never shows an own login that cannot run as chosen', () => {
    const plan = connection({ kind: 'chatgpt-plan' });
    const key = connection({ kind: 'openai-key' });
    const own = connection({ kind: 'system', runtimeId: 'codex', state: 'expired' });
    expect(sourceOptions([own, key, plan], CODEX).map((source) => source.id)).toEqual([plan.id, key.id, 'system:codex']);
    // A third agent's ways, in its own order, with no change outside its declaration.
    const next = [connection({ kind: 'system', runtimeId: 'next-agent' }), connection({ kind: 'next-plan' }), connection({ kind: 'next-key' })];
    expect(sourceOptions(next, NEXT).map((source) => source.kind)).toEqual(['next-key', 'next-plan', 'system']);
    expect(sourceView(next[1]!, NEXT)).toMatchObject({ primary: 'SIGN_IN', secondary: ['USE_CODE'] });
    expect(sourceView(next[2]!, NEXT)).toMatchObject({ keyField: true });
    // Never chosen, turns run on it; Settings shows it chosen only while it works, else nothing is.
    expect(chosenSource([{ ...own, state: 'connected' }, key, plan], {}, 'codex')?.id).toBe('system:codex');
    expect(chosenSource([own, key, plan], {}, 'codex')).toBeUndefined();
    expect(chosenSource([own, key, plan], { codex: key.id }, 'codex')?.id).toBe(key.id);
  });

  it('runs a turn that names no connection on its runtime\'s active source', () => {
    const plan = connection({ kind: 'chatgpt-plan', state: 'connected' });
    const list = [plan, connection({ kind: 'system', runtimeId: 'codex' })];
    expect(activeSource(list, { codex: plan.id }, 'codex')?.id).toBe(plan.id);
    expect(activeSource(list, {}, 'codex')?.id).toBe('system:codex');
    expect(namedConnection(list, 'codex', 'system:codex', { codex: plan.id })?.id).toBe('system:codex');
    expect(namedConnection(list, 'codex', undefined, { codex: plan.id })?.id).toBe(plan.id);
  });
});

describe('the chosen source\'s line and step', () => {
  // Words a person acts on: one line, one step.
  it('says each state of a plan, a key and an own login in plain words, with its step', () => {
    const view = (source: ConnectionSummary) => {
      const shown = sourceView(source, agentOf(source));
      return [shown.line.join(' | '), [...shown.secondary, ...(shown.primary ? [`*${shown.primary}`] : []), ...(shown.keyField ? ['KEY'] : [])].join(',')];
    };
    expect([
      connection({ kind: 'chatgpt-plan' }),
      connection({ kind: 'claude-plan' }),
      connection({ kind: 'chatgpt-plan', state: 'connecting', signIn: { id: 's1', startedAt: '', step: { kind: 'BROWSER', url: 'https://auth.openai.com/oauth' } } }),
      connection({ kind: 'chatgpt-plan', state: 'connecting', signIn: { id: 's1', startedAt: '',
        step: { kind: 'DEVICE_CODE', url: 'https://auth.openai.com/codex/device', code: 'ABCD1234', expiresAt: '' } } }),
      connection({ kind: 'claude-plan', state: 'connecting', signIn: { id: 's2', startedAt: '', step: { kind: 'PASTE_CODE', url: 'https://claude.ai/oauth', rejected: true } } }),
      connection({ kind: 'claude-plan', state: 'connected', account: { label: 'dana@example.com', plan: 'Max' } }),
      connection({ kind: 'claude-plan', state: 'expired' }),
      connection({ kind: 'chatgpt-plan', state: 'error', error: { code: 'SIGN_IN_FAILED', message: '' } }),
      connection({ kind: 'chatgpt-plan', state: 'error', error: { code: 'RUNTIME_UNAVAILABLE', message: '' } }),
      connection({ kind: 'openai-key' }),
      connection({ kind: 'openai-key', state: 'connected', keyLastFour: 'x9Qz' }),
      connection({ kind: 'anthropic-key', state: 'error', error: { code: 'KEY_REFUSED', message: '' } }),
      connection({ kind: 'openai-key', state: 'error', error: { code: 'KEYCHAIN_UNAVAILABLE', message: '' } }),
      connection({ kind: 'chatgpt-plan', state: 'revoked', error: { code: 'RUNTIME_UNAVAILABLE', message: '' } }),
      connection({ kind: 'system', runtimeId: 'codex', state: 'connected', account: { label: 'dana@example.com', plan: 'Plus' } }),
      connection({ kind: 'system', runtimeId: 'codex', state: 'error', error: { code: 'RUNTIME_TOO_NEW', message: '' } }),
      connection({ kind: 'system', runtimeId: 'claude-agent-acp', state: 'error', error: { code: 'RUNTIME_TOO_OLD', message: '' } }),
      connection({ kind: 'system', runtimeId: 'claude-agent-acp', state: 'error', error: { code: 'RUNTIME_UNAVAILABLE', message: '' } }),
      connection({ kind: 'system', runtimeId: 'claude-agent-acp', state: 'expired' })
    ].map(view)).toEqual([
      ['', 'USE_CODE,*SIGN_IN'],
      ['', '*SIGN_IN'],
      ['Finish the sign-in in your browser.', 'CANCEL,USE_CODE'],
      ['Enter this code at auth.openai.com/codex/device.', 'CANCEL'],
      ['That code didn\'t work. Paste it again.', 'CANCEL'],
      ['dana@example.com | Max', 'SIGN_OUT'],
      ['Your sign-in expired. Sign in again.', '*SIGN_IN'],
      ['Sign-in didn\'t finish. Try again.', '*SIGN_IN'],
      ['Couldn\'t start Codex. Choose another option or reinstall Task Monki.', ''],
      ['', 'KEY'],
      ['Key ending in x9Qz', 'REMOVE_KEY'],
      ['Anthropic refused this key. Enter a new one.', 'KEY'],
      ['This computer can\'t keep keys safely. Use your ChatGPT plan instead.', ''],
      ['Sign-out didn\'t finish.', 'SIGN_OUT_AGAIN'],
      // The person's own login is theirs: Task Monki never signs it in or out.
      ['dana@example.com | Plus', ''],
      ['This Codex is newer than Task Monki supports. Choose another executable in Settings › Agents.', ''],
      ['This Claude is older than Task Monki supports. Choose another executable in Settings › Agents.', ''],
      ['Couldn\'t start your Claude. Choose another option.', ''],
      ['Your Claude is signed out. Choose Claude plan to sign in here.', '']
    ]);
  });

  it('offers Forget where the core says there is something to remove, never while signed in', () => {
    expect(sourceView(connection({ kind: 'chatgpt-plan', forgettable: true }), CODEX).forget).toBe(true);
    expect(sourceView(connection({ kind: 'claude-plan', state: 'expired', forgettable: true }), CLAUDE).forget).toBe(true);
    expect(sourceView(connection({ kind: 'chatgpt-plan', forgettable: false }), CODEX).forget).toBe(false);
    expect(sourceView(connection({ kind: 'chatgpt-plan', state: 'connected', forgettable: true }), CODEX).forget).toBe(false);
    expect(sourceView(connection({ kind: 'system', runtimeId: 'codex', forgettable: true }), CODEX).forget).toBe(false);
  });

  it('says how many running turns signing out stops, and asks nothing when none run', () => {
    expect(disconnectWarning(0)).toBeUndefined();
    expect(disconnectWarning(1)).toBe('It stops 1 running turn.');
    expect(disconnectWarning(3)).toBe('It stops 3 running turns.');
  });
});

describe('work on an active source', () => {
  const plan = connection({ kind: 'chatgpt-plan', state: 'connected' });
  const own = connection({ kind: 'system', runtimeId: 'codex', state: 'expired' });
  const catalogs = [{ connectionId: plan.id, runtimeId: 'codex', models: [], state: 'connected' as const, startable: true }];

  it('meets its source\'s own readiness and models, not the runtime\'s, which are the person\'s own login\'s', () => {
    const signedOut = runtime('codex', false);
    const model: ConnectionModel = { id: 'codex:gpt-5', runtimeId: 'codex', model: 'gpt-5', displayName: 'GPT-5', hidden: false, isDefault: true,
      supportedReasoningEfforts: [], serviceTiers: [], inputModalities: ['text'], connectionId: plan.id };
    const ready = connectionRuntimeState(signedOut, plan, { ...catalogs[0]!, models: [model] });
    expect(ready.preflight.readiness.canStart).toBe(true);
    expect(ready.models).toEqual([model]);
    expect(connectionRuntimeState(runtime('codex', true), plan, { ...catalogs[0]!, state: 'error', startable: false, unavailableReason: 'Codex could not start.' })
      .preflight.readiness).toMatchObject({ canStart: false, detail: 'Codex could not start.' });
    expect(connectionRuntimeState(signedOut, own, undefined)).toBe(signedOut);
    // A connected own login that waits for its agent's download starts turns, which wait too.
    const missing = { ...signedOut, preflight: { ...signedOut.preflight, readiness: notDownloadedReadiness(CODEX) } };
    const listed = { ...catalogs[0]!, connectionId: own.id };
    expect([true, false].map((startable) => connectionRuntimeState(missing, { ...own, state: 'connected' }, { ...listed, startable }).preflight.readiness.canStart)).toEqual([true, false]);
    expect(modelConnectionId({ id: 'codex:gpt-5', runtimeId: 'codex' } as AgentModel)).toBe('system:codex');
  });

  it('refines and runs Discourse on each runtime\'s active source', () => {
    const signedOut = runtime('codex', false);
    const on = { defaultRuntimeId: 'codex', disabledRuntimeIds: [] };
    expect(promptRefinementSelection([signedOut], on, [plan, own], { codex: plan.id }, catalogs).unavailableReason).toBeUndefined();
    expect(promptRefinementSelection([signedOut], on, [plan, own], {}, catalogs).unavailableReason).toBe('Codex was not found');
    // Its agent off holds it in roleReadiness's words, whatever its source.
    expect(promptRefinementSelection([signedOut], { ...on, disabledRuntimeIds: ['codex'] }, [plan, own], { codex: plan.id }, catalogs).unavailableReason)
      .toBe('Codex is off');
    const scoped = catalogOnActiveSources({ runtimeCatalog: { runtimes: [signedOut, runtime('opencode', false)], models: [], defaultRuntimeId: 'codex', refreshedAt: '' } },
      [plan, own], { codex: plan.id }, catalogs);
    expect(scoped.runtimeCatalog.runtimes.map((entry) => entry.preflight.readiness.canStart)).toEqual([true, false]);
  });

  it('runs nothing when no provider\'s active source can start and no other agent can', () => {
    const none = [connection({ kind: 'chatgpt-plan' }), connection({ kind: 'system', runtimeId: 'codex', state: 'expired' })];
    expect(nothingToRun(none, [runtime('codex', true)])).toBe(true);
    // A fresh Mac: a new own login is listed connected before it is checked; its runtime says it cannot start.
    expect(nothingToRun([connection({ kind: 'chatgpt-plan' }), connection({ kind: 'system', runtimeId: 'codex', state: 'connected' })], [runtime('codex', false)])).toBe(true);
    // A connected plan, chosen, runs whatever the person's own login says.
    expect(nothingToRun([plan, own], [runtime('codex', false)], catalogs, { codex: plan.id })).toBe(false);
    // Connected but not chosen, it pays for nothing.
    expect(nothingToRun([plan, own], [runtime('codex', false)], catalogs, {})).toBe(true);
    // An agent with no connections of its own still runs.
    expect(nothingToRun(none, [runtime('codex', true), runtime('opencode', true)])).toBe(false);
    expect(nothingToRun(undefined, [])).toBe(false);
  });
});
