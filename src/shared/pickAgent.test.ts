import { describe, expect, it } from 'vitest';
import { minutes, NOW } from '../testSupport/botRecords';
import type { AgentChoice, BotRule } from './bot';
import { pickAgent, readChoice, ruleSentence, type AgentFacts, type PickInput } from './botAgents';

const agent = (id: string, more: Partial<AgentFacts> = {}): AgentFacts => ({ agent: id, name: id.toUpperCase(), ready: true, can: ['IMAGES', 'REVIEW', 'READ_ONLY'], ...more });
const rule = (more: Partial<BotRule> = {}): BotRule => ({
  id: 'rule-1', kind: 'Interface', use: { agent: 'claude' }, backup: [], source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', createdAt: NOW, updatedAt: NOW, ...more
});
const AGENTS = ['codex', 'claude', 'grok', 'opencode', 'antigravity'].map((id) => agent(id));
const base: PickInput = { now: NOW, standard: { agent: 'antigravity' }, rules: [], kind: 'Interface', botId: 'bot-1', repositoryId: 'project-1', access: 'ASK', leaves: 10, needs: [], agents: AGENTS };
const picked = (input: Partial<PickInput>) => {
  const answer = pickAgent({ ...base, ...input });
  return 'use' in answer ? [answer.use.agent, answer.use.by] : answer.missing;
};

/** The lines of the order, each with what gives its answer. */
const LINES: Array<[Partial<PickInput>, [string, string]]> = [
  [{ onRow: { agent: 'grok' } }, ['grok', 'PERSON']],
  [{ inWords: { agent: 'codex' } }, ['codex', 'WORDS']],
  [{ rules: [rule()] }, ['claude', 'RULE']],
  [{ own: { choice: { agent: 'opencode' }, why: 'It is quick' } }, ['opencode', 'BOT']],
  [{}, ['antigravity', 'DEFAULT']]
];

describe('pickAgent', () => {
  it('keeps the order for each pair of its lines', () => {
    LINES.forEach(([first, answer], index) => {
      for (const [later] of LINES.slice(index)) expect(picked({ ...later, ...first })).toEqual(answer);
    });
  });

  it('lets the bot leave a rule only after the same fault twice, or where nothing that the rule names can do it', () => {
    const own = { choice: { agent: 'opencode' }, why: 'Claude failed twice' };
    const rules = [rule({ backup: [{ agent: 'grok' }] })];
    const without = (...out: string[]) => AGENTS.map((facts) => (out.includes(facts.agent) ? { ...facts, ready: false } : facts));
    expect(picked({ rules, own })).toEqual(['claude', 'RULE']);
    expect(picked({ rules, own, agents: without('claude') })).toEqual(['grok', 'BACKUP']);
    expect(picked({ rules, own, agents: without('claude', 'grok') })).toEqual(['opencode', 'BOT']);
    expect(picked({ rules, own: { ...own, sameFault: true } })).toEqual(['opencode', 'BOT']);
    expect(picked({ rules, own: { ...own, sameFault: true }, onRow: { agent: 'claude' } })).toEqual(['claude', 'PERSON']);
  });

  it('never exchanges what the person chose, whatever is wrong with it', () => {
    const out = AGENTS.map((facts) => (facts.agent === 'grok' ? { ...facts, ready: false } : facts));
    for (const line of [{ onRow: { agent: 'grok' } }, { inWords: { agent: 'grok' } }]) {
      expect(picked({ ...line, agents: out, rules: [rule({ backup: [{ agent: 'codex' }] })] })).toBe('GROK takes no work now.');
    }
  });

  it('takes the rule of this bot, then of this project, and never one of another', () => {
    const rules = [
      rule({ id: 'all', use: { agent: 'antigravity' } }), rule({ id: 'project', repositoryIds: ['project-1'], use: { agent: 'grok' } }),
      rule({ id: 'bot', botId: 'bot-1', use: { agent: 'codex' } }), rule({ id: 'other-bot', botId: 'bot-2', use: { agent: 'opencode' } }),
      rule({ id: 'removed', botId: 'bot-1', repositoryIds: ['project-1'], state: 'REMOVED', use: { agent: 'opencode' } })
    ];
    expect(picked({ rules })).toEqual(['codex', 'RULE']);
    expect(picked({ rules, botId: 'bot-3' })).toEqual(['grok', 'RULE']);
    expect(picked({ rules, botId: 'bot-3', repositoryId: 'project-2' })).toEqual(['antigravity', 'RULE']);
    expect(picked({ rules: [rules[1]!], repositoryId: undefined })).toEqual(['antigravity', 'DEFAULT']);
    expect(picked({ rules, kind: 'Tests' })).toEqual(['antigravity', 'DEFAULT']);
  });

  it('takes the rule for everything else where no rule is about the kind of work, and never for a review', () => {
    const rules = [rule({ id: 'rest', botId: 'bot-1', repositoryIds: ['project-1'], kind: 'Everything else', use: { agent: 'codex' } }), rule()];
    expect(picked({ rules, kind: 'Tests' })).toEqual(['codex', 'RULE']);
    expect(picked({ rules })).toEqual(['claude', 'RULE']);
    expect(picked({ rules, kind: 'Reviews' })).toEqual(['antigravity', 'DEFAULT']);
  });

  it('goes on with the backup where the agent of a rule is out, at its limit, or cannot do the work', () => {
    const rules = [rule({ backup: [{ agent: 'grok' }, { agent: 'codex' }] })];
    const facts = (change: Partial<AgentFacts>) => AGENTS.map((each) => (each.agent === 'claude' ? { ...each, ...change } : each));
    for (const change of [{ ready: false }, { limit: {} }, { windows: [{ usedPercent: 100, resetsAt: minutes(60) }] }]) expect(picked({ rules, agents: facts(change) })).toEqual(['grok', 'BACKUP']);
    expect(picked({ rules, needs: ['REVIEW'], agents: facts({ can: ['READ_ONLY'] }) })).toEqual(['grok', 'BACKUP']);
    expect(picked({ rules, author: 'claude' })).toEqual(['grok', 'BACKUP']);
    expect(picked({ rules: [rule()], agents: facts({ limit: {} }) })).toBe('CLAUDE is at its limit.');
  });

  it('leaves the person their part of the longest limit, and lets only their own choice use it', () => {
    const week = (usedPercent: number, more = {}) => [agent('claude', { windows: [{ usedPercent: 95, resetsAt: minutes(60), minutes: 300 }, { usedPercent, resetsAt: minutes(5_000), minutes: 10_080, ...more }] })];
    const claude = { agent: 'claude' };
    expect(picked({ agents: week(90), rules: [rule()] })).toEqual(['claude', 'RULE']);
    expect(picked({ agents: week(91), rules: [rule()] })).toBe('What is left of the limit of CLAUDE stays for the person.');
    expect(picked({ agents: week(91), own: { choice: claude, why: 'It is quick' } })).toBe('What is left of the limit of CLAUDE stays for the person.');
    expect(picked({ agents: week(91), onRow: claude })).toEqual(['claude', 'PERSON']);
    expect(picked({ agents: week(91), inWords: claude })).toEqual(['claude', 'WORDS']);
    expect(picked({ agents: week(100), inWords: claude })).toBe('CLAUDE is at its limit.');
    expect(picked({ agents: week(100, { resetsAt: minutes(-1) }), rules: [rule()] })).toEqual(['claude', 'RULE']);
  });

  it('keeps an agent out with the one model whose own limit is used up, and not with its others', () => {
    const agents = [agent('claude', { limit: {}, windows: [{ usedPercent: 100, resetsAt: minutes(60), model: 'Fable' }], models: [{ id: 'fable-5', name: 'Fable 5' }, { id: 'opus-5', name: 'Opus 5' }] })];
    const use = (model: string) => picked({ agents, inWords: { agent: 'claude', model } });
    expect([use('fable-5'), use('opus-5')]).toEqual(['CLAUDE is at its limit.', ['claude', 'WORDS']]);
  });

  it('gives way to the agent\'s own model or effort where the chosen one is gone, and says so', () => {
    const agents = [agent('claude', { models: [{ id: 'opus', name: 'Opus 5.6', standard: true, efforts: ['low', 'high'], images: false }] })];
    const use = (choice: AgentChoice) => pickAgent({ ...base, agents, onRow: choice });
    expect(use({ agent: 'claude', model: 'opus', effort: 'high' })).toMatchObject({ use: { model: 'opus', effort: 'high', why: 'You chose it' } });
    expect(use({ agent: 'claude', model: 'sonnet', effort: 'high' })).toEqual({ use: { agent: 'claude', access: 'ASK', by: 'PERSON', why: 'sonnet is gone', since: NOW } });
    expect(use({ agent: 'claude', model: 'opus', effort: 'max' })).toEqual({ use: { agent: 'claude', model: 'opus', access: 'ASK', by: 'PERSON', why: 'Opus 5.6 has no effort "max"', since: NOW } });
    // Without a model the agent takes its own, and an effort has to be one of that.
    expect(use({ agent: 'claude', effort: 'max' })).toMatchObject({ use: { agent: 'claude', why: 'Opus 5.6 has no effort "max"' } });
    expect(pickAgent({ ...base, agents, onRow: { agent: 'claude', model: 'opus' }, needs: ['IMAGES'] })).toEqual({ missing: 'CLAUDE cannot see pictures.' });
  });
});

describe('readChoice', () => {
  const agents = [
    agent('claude', { models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6', efforts: ['low', 'high'] }, { id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-haiku-5-5', name: 'Haiku 5.5', efforts: [] }] }),
    agent('codex', { models: [{ id: 'gpt-5.6', name: 'GPT-5.6' }, { id: 'gpt-6-luna', name: 'GPT-6 Luna', standard: true, efforts: ['low'] }, { id: 'gpt-6.3', name: 'GPT-6.3' }] }), agent('grok'),
    agent('opencode', { models: [{ id: 'sonnet', name: 'Sonnet', modelProvider: 'anthropic' }] })
  ];
  const read = (id: string, model?: string, effort?: string) => {
    const answer = readChoice({ agent: id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }, agents);
    return 'refused' in answer ? answer.refused : answer.choice;
  };

  it('finds the model that somebody means by a part of its name, and never another version', () => {
    expect(read('claude', 'Opus', 'High')).toEqual({ agent: 'claude', model: 'claude-opus-5-6', effort: 'high' });
    expect(read('claude', 'opus 5.5')).toMatchObject({ model: 'claude-opus-5-5' });
    expect(read('codex', 'gpt')).toMatchObject({ model: 'gpt-6-luna' });
    expect(read('codex', 'Luna')).toMatchObject({ model: 'gpt-6-luna' });
    expect(read('codex', 'gpt 5')).toMatchObject({ model: 'gpt-5.6' });
    expect(read('codex', 'gpt-7')).toBe('CODEX has no model "gpt-7". It has GPT-5.6, GPT-6 Luna and GPT-6.3.');
    expect(read('opencode', 'sonnet')).toEqual({ agent: 'opencode', model: 'sonnet', modelProvider: 'anthropic' });
  });

  it('refuses an effort that would not run, and passes on what an agent says nothing about', () => {
    expect(read('claude', 'opus', 'max')).toBe('Opus 5.6 has no effort "max". It has low and high.');
    expect(read('claude', 'haiku', 'low')).toBe('Haiku 5.5 has no effort "low". It takes none.');
    expect(read('codex', undefined, 'high')).toBe('GPT-6 Luna has no effort "high". It has low.');
    expect(read('codex', undefined, 'low')).toEqual({ agent: 'codex', effort: 'low' });
    expect(read('grok', 'grok-5', 'low')).toEqual({ agent: 'grok', model: 'grok-5', effort: 'low' });
  });
});

describe('ruleSentence', () => {
  const names = { project: (id: string) => ({ a: 'storefront', b: 'website', c: 'parser' })[id] ?? id, agent: () => 'Grok 5' };
  const sentence = (more: Partial<BotRule>) => ruleSentence(rule(more), names);

  it('names who takes over, and for a review who does where that one wrote the change', () => {
    const parts = sentence({ kind: 'Reviews', use: { agent: 'codex' }, backup: [{ agent: 'grok', effort: 'low' }, { agent: 'claude' }] });
    expect(parts.map(({ text }) => text).join('')).toBe('Reviews go to Grok 5, or to Grok 5, low, or to Grok 5 if Codex can’t, or to someone else if Codex wrote it.');
    expect(parts.filter(({ changes }) => changes === 'BACKUP').map(({ index }) => index)).toEqual([0, 1]);
  });

  it('is one sentence whose changeable words are parts of their own', () => {
    const parts = sentence({ kind: 'Small fixes', repositoryIds: ['a'], use: { agent: 'grok', effort: 'low' } });
    expect(parts.map(({ text }) => text).join('')).toBe('Small fixes in storefront go to Grok 5, low.');
    expect(parts.filter(({ changes }) => changes).map(({ text, changes }) => [changes, text])).toEqual([['KIND', 'Small fixes'], ['PROJECTS', 'storefront'], ['AGENT', 'Grok 5, low']]);
    expect(sentence({ repositoryIds: ['a', 'b', 'c'] }).map(({ text }) => text).join('')).toBe('Interface work in storefront, website and parser goes to Grok 5.');
  });
});
