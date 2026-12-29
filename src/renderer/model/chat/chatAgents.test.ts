import { describe, expect, it } from 'vitest';
import type { AgentExecutionSettings, AgentRuntimeState } from '../../../shared/contracts';
import { CLAUDE_ID, claudeState, codexState, makeModel, makeRuntimeState } from '../../../testSupport/agentCatalog';
import { ANTIGRAVITY_ACP_PROFILE, acpCapabilities } from '../../../core/agent/acp/AcpRuntimeProfiles';
import { codexCapabilities } from '../../../core/agent/codex/codexCapabilities';
import { ableSettings, accessOf, agentsThat, botAgents, chosenSettings, modelGroups, modelLabel, modelWords, noVoiceReason, usageWords, withModel, type AgentCatalog } from './chatAgents';
import { systemConnectionId } from '../../../shared/connections';
import type { AgentUsageWindow } from '../../../shared/usageLimits';
import { comingTime } from '../formatting';
import { offeredPresets, presetRefusal, settingsForExecutionPolicyPreset } from '../agentPermissions';

const catalog: AgentCatalog = {
  runtimes: [codexState(), claudeState()],
  models: [
    makeModel('codex', 'gpt-5.5', { displayName: 'GPT-5.5', isDefault: true, supportedReasoningEfforts: ['low', 'high', 'xhigh'], defaultReasoningEffort: 'high' }),
    makeModel('codex', 'gpt-old', { displayName: 'GPT Old', hidden: true }),
    makeModel(CLAUDE_ID, 'opus', { displayName: 'Opus', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'medium' })
  ]
};
const labels = (groups: ReturnType<typeof modelGroups>) => groups.map((group) => [group.name, group.models.map((model) => modelLabel(model).label), group.note]);

describe('the models a message can go to', () => {
  it('stand under their agents, without the hidden ones', () => {
    expect(labels(modelGroups(catalog))).toEqual([['Codex', ['GPT-5.5'], undefined], ['Claude', ['Opus'], undefined]]);
  });

  it('stand under their provider where one agent serves several, so equal names stay apart', () => {
    const several = { ...catalog, models: [
      makeModel('codex', 'sonnet', { modelProvider: 'anthropic', displayName: 'Anthropic / Sonnet' }),
      makeModel('codex', 'copilot/sonnet', { modelProvider: 'github-copilot', displayName: 'GitHub Copilot / Sonnet' }),
      makeModel('codex', 'own', { modelProvider: 'codex', displayName: 'Codex / Own' })
    ] };
    const groups = modelGroups(several).filter((group) => group.runtimeId === 'codex');
    // The provider stands once, over its models, and the agent's own name is not said twice.
    expect(labels(groups).map(([name, rows]) => [name, rows])).toEqual([['Codex, Anthropic', ['Sonnet']], ['Codex, GitHub Copilot', ['Sonnet']], ['Codex', ['Own']]]);
    expect(new Set(groups.map((group) => group.key)).size).toBe(3);
    expect(modelWords(several, { runtimeId: 'codex', model: 'sonnet', modelProvider: 'anthropic' }).shown).toBe('Sonnet from Anthropic');
    expect(modelWords(several, { runtimeId: 'codex', model: 'own' }).shown).toBe('Own');
  });

  it('are not offered for an agent that cannot run: its line says why', () => {
    const signedOut = { ...catalog, runtimes: [codexState('Sign in to Codex first.'), claudeState()] };
    expect(labels(modelGroups(signedOut))[0]).toEqual(['Codex', [], 'Sign in to Codex first.']);
    // An agent that names no models yet still has its place.
    expect(labels(modelGroups({ ...catalog, models: [] }))[0]).toEqual(['Codex', [], undefined]);
  });

  it('leave out an agent that cannot do the work, and say why', () => {
    const limits = { agent: (runtime: AgentRuntimeState) => (runtime.preflight.runtime.id === CLAUDE_ID ? 'Claude has no tools there.' : undefined) };
    expect(labels(modelGroups(catalog, limits))).toEqual([['Codex', ['GPT-5.5'], undefined], ['Claude', [], 'Claude has no tools there.']]);
  });

  it('are only those of agents that can answer, where a chat changes no files', () => {
    const tasksOnly = makeRuntimeState(ANTIGRAVITY_ACP_PROFILE.descriptor, acpCapabilities(ANTIGRAVITY_ACP_PROFILE));
    const every: AgentCatalog = { ...catalog, runtimes: [tasksOnly, ...catalog.runtimes], models: [makeModel(tasksOnly.preflight.runtime.id, 'gemini', { isDefault: true }), ...catalog.models] };
    const able = agentsThat(every, 'READING_CHAT');
    expect(labels(modelGroups(every)).map(([name]) => name)).toEqual(['Antigravity', 'Codex', 'Claude']);
    expect(labels(modelGroups(able)).map(([name]) => name)).toEqual(['Codex', 'Claude']);
    const own = { runtimeId: tasksOnly.preflight.runtime.id, model: 'gemini' };
    const usual = { runtimeId: CLAUDE_ID, model: 'opus' };
    // The chat's own agent where it can, then the one of new work, then the first that takes work.
    expect(ableSettings(every, able, usual)).toBe(usual);
    expect(ableSettings(every, { ...able, usual }, own)).toBe(usual);
    expect(ableSettings(every, able, own)).toEqual({ runtimeId: 'codex', model: 'gpt-5.5' });
    expect(ableSettings(every, { ...able, usual, runtimes: [codexState(), claudeState('Sign in to Claude first.')] }, own)).toEqual({ runtimeId: 'codex', model: 'gpt-5.5' });
  });

  it('of a bot are those that say themselves that they can speak for it, and one that cannot now says why', () => {
    const [codex, tasksOnly] = [codexState(), makeRuntimeState(ANTIGRAVITY_ACP_PROFILE.descriptor, acpCapabilities(ANTIGRAVITY_ACP_PROFILE))];
    const elsewhere = makeRuntimeState(codex.preflight.runtime, codexCapabilities({ noBots: 'Codex keeps this sign-in elsewhere.' }));
    const every: AgentCatalog = { ...catalog, runtimes: [elsewhere, claudeState(), tasksOnly] };
    expect(labels(modelGroups(agentsThat(every, 'BOT'))).map(([name]) => name)).toEqual(['Claude']);
    expect(labels(modelGroups(botAgents(every), { agent: noVoiceReason }))).toEqual([['Codex', [], 'Codex keeps this sign-in elsewhere.'], ['Claude', ['Opus'], undefined]]);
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
  // One that no catalog holds has the name that its agent gave it before, or its id in words, never the id itself.
  expect(modelWords(catalog, { runtimeId: 'codex', model: 'openai/gpt-gone' }).shown).toBe('GPT Gone');
  expect(modelWords({ ...catalog, names: { 'codex/haiku': 'Haiku 5.5' } }, { runtimeId: 'codex', model: 'haiku' }).shown).toBe('Haiku 5.5');
});

describe('what the next turn runs with', () => {
  it('is the person\'s choice over the last turn\'s settings over the task\'s, each only for its own agent', () => {
    const task = { model: 'gpt-old', sandbox: 'READ_ONLY', approvalPolicy: 'never' } as const;
    const last = { runtimeId: 'codex', model: 'gpt-5.5', reasoningEffort: 'low' };
    expect(chosenSettings({ task, last, runtimeId: 'codex' })).toEqual({ ...task, ...last });
    expect(chosenSettings({ task, last, choice: { runtimeId: 'codex', reasoningEffort: 'high', model: undefined }, runtimeId: 'codex' }))
      .toEqual({ ...task, ...last, reasoningEffort: 'high' });
    // In the task's own chat a turn that had more access had it for itself alone.
    const lent = { ...last, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' } as const;
    const asks = { ...task, runtimeId: 'codex', approvalPolicy: 'on-request', approvalsReviewer: 'user' } as const;
    expect(chosenSettings({ task: asks, last: lent, main: true, runtimeId: 'codex' })).toMatchObject({ model: 'gpt-5.5', approvalsReviewer: 'user' });
    expect(chosenSettings({ task: asks, last: lent, main: true, choice: { approvalsReviewer: 'auto_review' }, runtimeId: 'codex' })).toMatchObject({ approvalsReviewer: 'auto_review' });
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
      for (const choice of accessOf(catalog, { runtimeId }).presets) {
        const settings = settingsForExecutionPolicyPreset(choice);
        const next = withModel(catalog, { runtimeId, ...settings }, other[runtimeId]!);
        const full = (of: AgentExecutionSettings) => of.sandbox === 'DANGER_FULL_ACCESS' && of.approvalPolicy === 'never';
        expect([choice.label, full(next)]).toEqual([choice.label, full(settings)]);
        // What the chat then shows as chosen is what the turn runs with.
        expect(accessOf(catalog, next).selected).toBeTruthy();
      }
    }
  });
});

describe('what the choice of agent says of its limits', () => {
  const NOW = Date.parse('2027-01-04T10:00:00Z');
  const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
  const used = (runtimeId: string, usage: AgentUsageWindow[]): AgentCatalog => ({
    ...catalog, connectionCatalogs: [{ connectionId: systemConnectionId(runtimeId), runtimeId, models: [], state: 'connected', startable: true, usage }]
  });
  const said = (usage: AgentUsageWindow[], runtimeId = 'codex') => usageWords(used('codex', usage), { runtimeId, model: 'gpt-5.5' }, NOW);

  it('is nothing while there is enough, and one sentence when it is nearly used up', () => {
    expect(said([{ usedPercent: 60, resetsAt: inHours(2) }])).toBeUndefined();
    expect(said([{ usedPercent: 92.4, resetsAt: inHours(2) }])).toBe(`Codex has 8% of its limit left until ${comingTime(inHours(2), NOW)}.`);
    // Never "0% left" while a turn still runs.
    expect(said([{ usedPercent: 99.8, resetsAt: inHours(2) }])).toContain('has 1% of its limit left');
    expect(said([{ usedPercent: 100, resetsAt: inHours(72) }])).toBe(`Codex’s limit ends at ${comingTime(inHours(72), NOW)}.`);
    expect(comingTime(inHours(72), NOW)).not.toBe(comingTime(inHours(0), NOW));
  });

  it('is nothing of another agent, or of an agent that does not say', () => {
    expect(said([{ usedPercent: 99, resetsAt: inHours(2) }], CLAUDE_ID)).toBeUndefined();
    expect(usageWords(catalog, { runtimeId: 'codex' }, NOW)).toBeUndefined();
  });
});

it('keeps the access that reads the same to the person when another agent takes over', () => {
  const claude = { runtimeId: CLAUDE_ID, model: 'opus' };
  const codex = { runtimeId: 'codex', model: 'gpt-5.5' };
  const after = (from: string, label: string, to: typeof claude) => {
    const chosen = accessOf(catalog, { runtimeId: from }).presets.find((choice) => choice.label === label)!;
    return accessOf(catalog, withModel(catalog, { runtimeId: from, ...settingsForExecutionPolicyPreset(chosen) }, to)).selected?.label;
  };
  for (const label of ['Read only', 'Ask me', 'Approve for me', 'Full access']) {
    expect(after('codex', label, claude)).toBe(label);
    expect(after(CLAUDE_ID, label, codex)).toBe(label);
  }
});

it('asks the person where the next agent\'s model does not offer the access, and keeps what they chose within one agent', () => {
  const old = makeModel(CLAUDE_ID, 'haiku-old', { displayName: 'Haiku 4.5', unavailablePresetIds: ['approve-for-me'] });
  const more = { ...catalog, models: [...catalog.models, old] };
  const checked = (runtimeId: string) => accessOf(more, { runtimeId }).presets.find((choice) => choice.label === 'Approve for me')!;
  const to = { runtimeId: CLAUDE_ID, model: 'haiku-old' };
  const fromCodex = withModel(more, { runtimeId: 'codex', model: 'gpt-5.5', ...settingsForExecutionPolicyPreset(checked('codex')) }, to);
  expect(accessOf(more, fromCodex).selected?.label).toBe('Ask me');
  // Nothing changes by itself: the field says what the model lacks.
  const fromOpus = withModel(more, { runtimeId: CLAUDE_ID, model: 'opus', ...settingsForExecutionPolicyPreset(checked(CLAUDE_ID)) }, to);
  expect(accessOf(more, fromOpus).selected?.label).toBe('Approve for me');
  expect(presetRefusal(accessOf(more, fromOpus).selected, old)).toBe('Haiku 4.5 does not offer Approve for me.');
  expect(presetRefusal(checked(CLAUDE_ID), catalog.models[2])).toBeUndefined();
});

it('offers every agent the same names from the least access to the most, and keeps the one of a Design to itself', () => {
  const settings = { runtimeId: 'codex', sandbox: 'READ_ONLY', approvalPolicy: 'never', approvalsReviewer: 'user', networkAccess: false } as const;
  const codex = accessOf(catalog, settings);
  expect(offeredPresets(codex.presets, codex.selected).map((choice) => choice.label)).toEqual(['Read only', 'Ask me', 'Approve for me', 'Full access']);
  expect(codex.selected?.label).toBe('Read only');
  const design = accessOf(catalog, { ...settings, sandbox: 'WORKSPACE_WRITE' });
  expect(offeredPresets(design.presets, design.selected)).toContain(design.selected);
  expect(accessOf(catalog, { runtimeId: CLAUDE_ID }).presets.map((choice) => choice.label)).toEqual(['Read only', 'Ask me', 'Approve for me', 'Full access']);
  expect(accessOf(catalog, { runtimeId: 'gone' })).toEqual({ presets: [], selected: undefined });
});
