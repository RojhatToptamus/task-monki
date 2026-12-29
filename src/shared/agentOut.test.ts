import { describe, expect, it } from 'vitest';
import { makeFacts, makePullFacts, minutes, NOW } from '../testSupport/botRecords';
import { limitOf, nearlyDone, sameFaultTwice, whenOut } from './agentOut';
import type { AgentUse, BotRule } from './bot';
import type { AgentFacts } from './botAgents';
import { withLimitEnd } from './turnFailure';

type Turn = Parameters<typeof limitOf>[0][number];
const turn = (from: number, to: number, more: Partial<Turn> = {}): Turn => ({ runtimeId: 'codex', status: 'COMPLETED', recoveryState: 'NONE', startedAt: minutes(from), endedAt: minutes(to), ...more });
const failed = (from: number, to: number, terminalReason: string, more: Partial<Turn> = {}) => turn(from, to, { status: 'FAILED', terminalReason, ...more });

describe('limitOf', () => {
  const stopped = (until?: string) => failed(-30, -20, until ? withLimitEnd('Usage limit reached.', until) : 'Usage limit reached.');

  it('holds until the end that the agent named', () => {
    expect(limitOf([turn(-60, -40), stopped(minutes(30))], NOW)).toEqual({ until: minutes(30) });
    expect(limitOf([stopped(minutes(-1))], NOW)).toBeUndefined();
  });

  it('is over once a turn ended well that began after it, and not by one that ran beside it', () => {
    expect(limitOf([stopped(minutes(30)), turn(-35, -10)], NOW)).toEqual({ until: minutes(30) });
    expect(limitOf([stopped(minutes(30)), turn(-10, -5)], NOW)).toBeUndefined();
  });

  it('lets the next work find out after an hour where nobody knows the end', () => {
    expect(limitOf([stopped()], NOW)).toEqual({});
    expect(limitOf([failed(-90, -60, 'Usage limit reached.')], NOW)).toBeUndefined();
  });
});

describe('sameFaultTwice', () => {
  const twice = (first: string, second: string, more: Partial<Turn> = {}) => sameFaultTwice([failed(-30, -20, first), failed(-10, -5, second, more)]);

  it('sees the same fault although its numbers differ', () => {
    expect(twice('Tool call 4f2a91 failed on port 5173', 'Tool call 77bc02 failed on port 5174')).toBe(true);
    expect(twice('Tool call failed', 'The answer could not be read')).toBe(false);
  });

  it('is about one agent and two turns in a row', () => {
    expect(twice('Tool call failed', 'Tool call failed', { runtimeId: 'grok' })).toBe(false);
    expect(sameFaultTwice([failed(-50, -40, 'Tool call failed'), turn(-30, -20), failed(-10, -5, 'Tool call failed')])).toBe(false);
  });

  it('blames no agent for a limit, a sign-out, a lost network, a stop or the end of the app', () => {
    for (const words of ['Usage limit reached.', 'Please log in', 'getaddrinfo ENOTFOUND api', 'Task Monki closed during this turn.']) expect(twice(words, words), words).toBe(false);
    // It neither counts nor stands between two that do.
    expect(sameFaultTwice([failed(-50, -40, 'Tool call failed'), failed(-30, -20, 'Task Monki closed during this turn.')])).toBe(false);
    expect(sameFaultTwice([failed(-50, -40, 'Tool call failed'), failed(-30, -20, 'Task Monki closed during this turn.'), failed(-10, -5, 'Tool call failed')])).toBe(true);
    expect(sameFaultTwice([turn(-30, -20, { status: 'INTERRUPTED' }), turn(-10, -5, { status: 'INTERRUPTED' })])).toBe(false);
  });
});

describe('nearlyDone', () => {
  it('is work whose change was reviewed, or whose checks only have to end', () => {
    expect(nearlyDone(makeFacts(), 'PASSED')).toBe(true);
    expect(nearlyDone(makeFacts({ pull: makePullFacts({ checks: 'PENDING' }) }), 'NEEDED')).toBe(true);
    expect(nearlyDone(makeFacts(), 'NEEDED')).toBe(false);
    for (const pull of [makePullFacts({ checks: 'FAILING', failing: ['test'] }), makePullFacts({ decision: 'CHANGES_REQUESTED' }), makePullFacts({ status: 'CLOSED_UNMERGED' })]) {
      expect(nearlyDone(makeFacts({ pull }), 'OPEN_FINDINGS')).toBe(false);
    }
  });
});

describe('whenOut', () => {
  const agent = (id: string, more: Partial<AgentFacts> = {}): AgentFacts => ({ agent: id, name: id, ready: true, can: ['IMAGES', 'REVIEW', 'READ_ONLY'], ...more });
  const use = (by: AgentUse['by'], id = 'codex', model?: string): AgentUse => ({ agent: id, ...(model ? { model } : {}), access: 'ASK', by, why: '', since: NOW });
  const rule = (backup: BotRule['backup'], of: BotRule['use'] = { agent: 'codex' }): BotRule => ({ id: 'rule-1', kind: 'Logic', use: of, backup, source: { kind: 'WRITTEN', at: NOW }, state: 'ACTIVE', createdAt: NOW, updatedAt: NOW });
  const out = (by: AgentUse['by'], { limit, almost = false, rules = [], before = [], agents = ['codex', 'claude', 'grok'].map((id) => agent(id)), of = use(by) }: {
    limit?: { until?: string }; almost?: boolean; rules?: BotRule[]; before?: AgentUse[]; agents?: AgentFacts[]; of?: AgentUse;
  } = {}) => whenOut({
    use: of, before, ...(limit ? { limit } : {}), nearlyDone: almost,
    pick: { now: NOW, standard: { agent: 'claude' }, rules, kind: 'Logic', botId: 'bot-1', access: 'ASK', leaves: 10, needs: [], agents }
  });
  const long = { until: minutes(121) };

  it('waits for a limit that ends within two hours, and longer for work that is nearly done', () => {
    expect(out('BOT', { limit: { until: minutes(120) } })).toEqual({ do: 'WAIT', until: minutes(120) });
    expect(out('BOT', { limit: long, almost: true })).toEqual({ do: 'WAIT', until: long.until });
    expect(out('BOT', { limit: {}, almost: true }).do).toBe('HAND_OVER');
  });

  it('never moves what the person chose for this task, whatever rule, backup or default there is', () => {
    for (const by of ['PERSON', 'WORDS'] as const) {
      for (const limit of [undefined, long, {}]) expect(out(by, { ...(limit ? { limit } : {}), rules: [rule([{ agent: 'grok' }])] })).toEqual({ do: 'ASK_PERSON' });
    }
  });

  it('hands over to the backup of a rule, and asks the bot where the rule has none', () => {
    for (const limit of [undefined, long]) {
      expect(out('RULE', { ...(limit ? { limit } : {}), rules: [rule([{ agent: 'grok' }])] })).toMatchObject({ do: 'HAND_OVER', use: { agent: 'grok', by: 'BACKUP' } });
      expect(out('RULE', { ...(limit ? { limit } : {}), rules: [rule([])] })).toEqual({ do: 'ASK_BOT' });
    }
  });

  it('gives work of the bot\'s own choice to the person\'s default, and never back to what had it before', () => {
    expect(out('BOT', { limit: long })).toMatchObject({ do: 'HAND_OVER', use: { agent: 'claude', by: 'DEFAULT' } });
    expect(out('BOT', { limit: long, before: [use('DEFAULT', 'claude')] })).toEqual({ do: 'ASK_BOT' });
    expect(out('DEFAULT', { of: use('DEFAULT', 'claude') })).toEqual({ do: 'ASK_BOT' });
  });

  it('goes on with another model of the same agent only where one model alone is at its limit', () => {
    const models = [{ id: 'fable', name: 'Fable 5' }, { id: 'opus', name: 'Opus 5' }];
    const rules = [rule([{ agent: 'claude', model: 'opus' }, { agent: 'grok' }], { agent: 'claude', model: 'fable' })];
    const fable = use('RULE', 'claude', 'fable');
    const agents = (model?: string) => [agent('claude', { models, windows: [{ usedPercent: 100, resetsAt: long.until, ...(model ? { model } : {}) }] }), agent('grok')];
    expect(out('RULE', { of: fable, limit: long, rules, agents: agents('Fable') })).toMatchObject({ use: { agent: 'claude', model: 'opus' } });
    expect(out('RULE', { of: fable, limit: long, rules, agents: agents() })).toMatchObject({ use: { agent: 'grok' } });
    expect(out('RULE', { of: fable, rules, agents: agents('Fable') })).toMatchObject({ use: { agent: 'grok' } });
  });
});
