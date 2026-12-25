import { describe, expect, it } from 'vitest';
import type { AgentExecutionSettings } from '../../../shared/contracts';
import { CLAUDE_ID, claudeState, codexState, makeModel } from '../../../testSupport/agentCatalog';
import { inferAgentPermissionMode } from '../agentPermissions';
import { accessChoices, chosenSettings, modelGroups, modelWords, withModel, type AgentCatalog } from './chatAgents';

const catalog: AgentCatalog = {
  runtimes: [codexState(), claudeState()],
  models: [
    makeModel('codex', 'gpt-5.5', { displayName: 'GPT-5.5', isDefault: true, supportedReasoningEfforts: ['low', 'high', 'xhigh'], defaultReasoningEffort: 'high' }),
    makeModel('codex', 'gpt-old', { displayName: 'GPT Old', hidden: true }),
    makeModel(CLAUDE_ID, 'opus', { displayName: 'Opus', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'medium' })
  ]
};
const labels = (groups: ReturnType<typeof modelGroups>) => groups.map((group) => [group.name, group.rows.map((row) => row.label), group.note]);

describe('the models a message can go to', () => {
  it('stand under their agents, without the hidden ones, and are found by agent or model', () => {
    expect(labels(modelGroups(catalog))).toEqual([['Codex', ['GPT-5.5'], undefined], ['Claude', ['Opus'], undefined]]);
    expect(labels(modelGroups(catalog, ' CLAUDE '))).toEqual([['Claude', ['Opus'], undefined]]);
    expect(labels(modelGroups(catalog, 'gpt'))).toEqual([['Codex', ['GPT-5.5'], undefined]]);
    expect(modelGroups(catalog, 'nothing like it')).toEqual([]);
  });

  it('stand under their provider where one agent serves several, so equal names stay apart', () => {
    const several = { ...catalog, models: [makeModel('codex', 'sonnet', { modelProvider: 'anthropic' }), makeModel('codex', 'sonnet', { modelProvider: 'github-copilot' })] };
    const groups = modelGroups(several).filter((group) => group.runtimeId === 'codex');
    expect(groups.map((group) => group.name)).toEqual(['Codex, Anthropic', 'Codex, GitHub Copilot']);
    expect(new Set(groups.flatMap((group) => group.rows.map((row) => row.key))).size).toBe(2);
  });

  it('are not offered for an agent that cannot run: its line says why', () => {
    const signedOut = { ...catalog, runtimes: [codexState('Sign in to Codex first.'), claudeState()] };
    expect(labels(modelGroups(signedOut))[0]).toEqual(['Codex', [], 'Sign in to Codex first.']);
    // An agent that names no models yet still has its place.
    expect(labels(modelGroups({ ...catalog, models: [] }))[0]).toEqual(['Codex', [], 'No models yet']);
  });

  it('come from the connection the person uses, and wait for its sign-in, not for another one\'s', () => {
    const place = { kind: 'THIS_COMPUTER' } as const;
    const connections = [
      { id: 'conn-plan', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false },
      { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false }
    ] as const;
    const connected: AgentCatalog = {
      runtimes: [codexState('Sign in to Codex first.')], connections, activeConnections: { codex: 'conn-plan' },
      connectionCatalogs: [{ connectionId: 'conn-plan', runtimeId: 'codex', models: [], state: 'connected', startable: true }],
      models: [makeModel('codex', 'gpt-5.5', { displayName: 'Own login' }), { ...makeModel('codex', 'gpt-5.5', { displayName: 'Plan' }), connectionId: 'conn-plan' }] as AgentCatalog['models']
    };
    expect(labels(modelGroups(connected))).toEqual([['Codex', ['Plan'], undefined]]);
    expect(labels(modelGroups({ ...connected, activeConnections: { codex: 'system:codex' } }))).toEqual([['Codex', [], 'Sign in to Codex first.']]);
  });
});

it('names the agent beside a model only where two agents offer one of that name, and always when read aloud', () => {
  expect(modelWords(catalog, { runtimeId: 'codex', model: 'gpt-5.5' })).toEqual({ shown: 'GPT-5.5', spoken: 'GPT-5.5 in Codex' });
  const twins = { ...catalog, models: [...catalog.models, makeModel(CLAUDE_ID, 'gpt', { displayName: 'GPT-5.5' })] };
  expect(modelWords(twins, { runtimeId: 'codex', model: 'gpt-5.5' }).shown).toBe('GPT-5.5 in Codex');
  // With no model chosen the agent's own default runs, so it is what the control says.
  expect(modelWords(catalog, { runtimeId: 'codex' }).shown).toBe('GPT-5.5');
  expect(modelWords(catalog, { runtimeId: CLAUDE_ID }).shown).toBe('Claude, its default');
  // A model that its agent no longer lists keeps its name.
  expect(modelWords(catalog, { runtimeId: 'codex', model: 'gpt-gone' }).shown).toBe('gpt-gone');
});

describe('what the next turn runs with', () => {
  it('is the person\'s choice over the last turn\'s settings over the task\'s, each only for its own agent', () => {
    const task = { model: 'gpt-old', sandbox: 'READ_ONLY', approvalPolicy: 'never' } as const;
    const last = { runtimeId: 'codex', model: 'gpt-5.5', reasoningEffort: 'low' };
    expect(chosenSettings({ task, last, runtimeId: 'codex' })).toEqual({ ...task, ...last });
    expect(chosenSettings({ task, last, choice: { runtimeId: 'codex', reasoningEffort: 'high', model: undefined }, runtimeId: 'codex' }))
      .toEqual({ ...task, ...last, reasoningEffort: 'high' });
    // Another agent takes nothing from Codex: not its model, and not its access.
    expect(chosenSettings({ task, last, choice: { runtimeId: CLAUDE_ID, model: 'opus' }, runtimeId: 'codex' })).toEqual({ runtimeId: CLAUDE_ID, model: 'opus' });
  });

  it('keeps the effort where the new model has it, and takes the model\'s own where it does not', () => {
    const current = { runtimeId: 'codex', model: 'gpt-5.5', connectionId: 'conn-plan' };
    expect(withModel(catalog, { ...current, reasoningEffort: 'low' }, { runtimeId: CLAUDE_ID, model: 'opus' })).toMatchObject({ model: 'opus', reasoningEffort: 'low' });
    const next = withModel(catalog, { ...current, reasoningEffort: 'xhigh' }, { runtimeId: CLAUDE_ID, model: 'opus' });
    expect(next.reasoningEffort).toBe('medium');
    // The account belonged to the agent before.
    expect(next).not.toHaveProperty('connectionId');
  });

  it('never gives the next agent more access than the last one had', () => {
    const other = { codex: { runtimeId: CLAUDE_ID, model: 'opus' }, [CLAUDE_ID]: { runtimeId: 'codex', model: 'gpt-5.5' } };
    for (const runtimeId of ['codex', CLAUDE_ID]) {
      for (const choice of accessChoices(catalog, { runtimeId })) {
        const next = withModel(catalog, { runtimeId, ...choice.settings }, other[runtimeId]!);
        const full = (settings: AgentExecutionSettings) => inferAgentPermissionMode(settings) === 'FULL_ACCESS';
        expect([choice.label, full(next)]).toEqual([choice.label, full(choice.settings)]);
        // What the chat then shows as chosen is what the turn runs with.
        expect(accessChoices(catalog, next).filter((offered) => offered.selected)).toHaveLength(1);
      }
    }
  });
});

it('keeps the access that reads the same to the person when another agent takes over', () => {
  for (const [from, to] of [[CLAUDE_ID, { runtimeId: 'codex', model: 'gpt-5.5' }], ['codex', { runtimeId: CLAUDE_ID, model: 'opus' }]] as const) {
    for (const label of ['Can edit', 'Full access']) {
      const chosen = accessChoices(catalog, { runtimeId: from }).find((choice) => choice.label === label)!;
      const next = withModel(catalog, { runtimeId: from, ...chosen.settings }, to);
      expect(accessChoices(catalog, next).find((choice) => choice.selected)?.label).toBe(label);
    }
  }
});

it('offers only the access the agent has, each once, and marks the one in use', () => {
  const codex = accessChoices(catalog, { runtimeId: 'codex', sandbox: 'READ_ONLY', approvalPolicy: 'never', approvalsReviewer: 'user', networkAccess: false });
  expect(codex.map((choice) => choice.label)).toEqual(['Can read', 'Can edit, never asks', 'Can edit', 'Can edit, a reviewer approves', 'Full access']);
  expect(codex.filter((choice) => choice.selected).map((choice) => choice.label)).toEqual(['Can read']);
  const claude = accessChoices(catalog, { runtimeId: CLAUDE_ID }).map((choice) => choice.label);
  expect(new Set(claude).size).toBe(claude.length);
  expect(accessChoices(catalog, { runtimeId: 'gone' })).toEqual([]);
});
