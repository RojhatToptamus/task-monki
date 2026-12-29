import { describe, expect, it } from 'vitest';
import { makeFacts, makeLead, makePullFacts, makeRunFacts, minutes, NOW } from '../testSupport/botRecords';
import { LEAD_STAGES, type BotLead, type LeadFacts, type LeadStage } from './bot';
import { isStuck, leadStage, type StageRules } from './botLead';

interface Situation {
  facts: Partial<LeadFacts>;
  lead?: Partial<BotLead>;
  rules?: Partial<StageRules>;
}

const stageOf = ({ facts, lead, rules }: Situation): LeadStage =>
  leadStage(makeFacts(facts), makeLead(lead), { now: NOW, blockers: [], approves: false, ...rules });
const then = (situation: Situation, change: Partial<Situation>): Situation => ({
  facts: { ...situation.facts, ...change.facts }, lead: { ...situation.lead, ...change.lead }, rules: { ...situation.rules, ...change.rules }
});

const running = makeRunFacts({ status: 'RUNNING', endedAt: undefined });
const works: Situation = { facts: { run: running } };
const stopped: Situation = { facts: { run: makeRunFacts({ status: 'INTERRUPTED', failure: 'STOPPED' }) } };
const goesOn: Situation = { facts: { run: { ...running, id: 'run-2' }, halted: undefined } };
const merged: Situation = { facts: { pull: makePullFacts({ status: 'MERGED' }) } };

/**
 * Every stage with who can end it: what usually comes, and what comes where that does not. A stage from which no
 * press of the person, no step of code and no time leads away would hold a task for ever.
 */
const LIFE: Record<LeadStage, { at: Situation; ways: Record<string, Partial<Situation>> }> = {
  WAITS_FOR_TASK: {
    at: { facts: { waits: 'OPEN' } },
    ways: { 'the other task ends': { facts: { waits: undefined, run: running } }, 'the person writes in it': { facts: { waits: undefined, run: { ...running, person: true }, personAt: NOW } } }
  },
  WORKS: {
    at: works,
    ways: {
      'the turn ends': { facts: { run: makeRunFacts(), change: 'c1', review: { runId: 'review-1', status: 'RUNNING', open: 0 } } },
      'no sign for a quarter of an hour': { facts: { run: { ...running, stuck: isStuck(running, minutes(-15), NOW) || undefined } } }
    }
  },
  ASKS: { at: { facts: { run: { ...running, status: 'AWAITING_USER_INPUT' }, asks: ['q'] } }, ways: { 'the bot or the person answers': { facts: { run: running, asks: [] } }, 'somebody stops it': { facts: { ...stopped.facts, asks: [] } } } },
  NEEDS_APPROVAL: {
    at: { facts: { run: { ...running, status: 'AWAITING_APPROVAL' }, approvals: ['a'] } },
    ways: { 'the person answers': { facts: { run: running, approvals: [] } }, 'the person lets a second agent approve': { rules: { approves: true } } }
  },
  PERSON_WORKS: {
    at: { facts: { run: makeRunFacts({ person: true, endedAt: minutes(-1) }), personAt: minutes(-8) } },
    ways: { 'ten quiet minutes': { rules: { now: minutes(9) } } }
  },
  REVIEWS: {
    at: { facts: { run: makeRunFacts(), change: 'c1', review: { runId: 'review-1', status: 'RUNNING', open: 0 } } },
    ways: {
      'it finds something': { facts: { review: { runId: 'review-1', status: 'NEEDS_CHANGES', open: 1, change: 'c1' } }, rules: { review: 'OPEN_FINDINGS' } },
      'it fails, and code takes the next reviewer': { facts: { review: { runId: 'review-1', status: 'FAILED', open: 0 } }, rules: { review: 'NEEDED' } }
    }
  },
  STUCK: { at: { facts: { run: { ...running, stuck: 'SILENT' } } }, ways: { 'the bot stops it': stopped, 'the agent moves again': { facts: { run: running } } } },
  LIMIT: { at: { facts: { run: makeRunFacts({ status: 'FAILED', failure: 'LIMIT' }), halted: 'LIMIT' } }, ways: { 'its time ends, or another agent takes over': goesOn } },
  OUT: { at: { facts: { run: makeRunFacts({ status: 'FAILED', failure: 'SIGNED_OUT' }), halted: 'OUT' } }, ways: { 'the person signs in, or another agent takes over': goesOn } },
  FAILED: { at: { facts: { run: makeRunFacts({ status: 'FAILED', failure: 'AGENT_CLOSED' }) }, lead: { resumed: 'run-0' } }, ways: { 'another agent takes over': goesOn } },
  STOPPED: { at: stopped, ways: { 'who stopped it writes': goesOn, 'another agent gets it, and is not here yet': { rules: { begins: true } }, 'the person drops it': { facts: { phase: 'ARCHIVED' } } } },
  CHECKS_FAILED: { at: { facts: { run: makeRunFacts(), pull: makePullFacts({ checks: 'FAILING', failing: ['test'] }) } }, ways: { 'its agent gets the log': goesOn } },
  CHECKS_RUN: { at: { facts: { run: makeRunFacts(), pull: makePullFacts({ checks: 'PENDING' }) } }, ways: { 'they end': { facts: { pull: makePullFacts() }, rules: { blockers: ['NO_PERMISSION'] } }, 'they fail': { facts: { pull: makePullFacts({ checks: 'CANCELED' }) } } } },
  SENT_BACK: { at: { facts: { run: makeRunFacts(), change: 'c1' }, rules: { review: 'OPEN_FINDINGS' } }, ways: { 'its agent repairs it': goesOn, 'the person dismisses the findings': { lead: { deliver: { through: 'PUSH', change: 'c1', at: NOW } }, rules: { review: 'PASSED' } } } },
  HELD: { at: { facts: { run: makeRunFacts(), pull: makePullFacts({ threads: 1 }) }, rules: { blockers: ['PEOPLE'] } }, ways: { 'the thread is answered': { facts: { pull: makePullFacts() }, rules: { blockers: ['NO_PERMISSION'] } }, 'the person merges it anyway': merged } },
  CAN_MERGE: { at: { facts: { run: makeRunFacts(), pull: makePullFacts() }, rules: { blockers: ['NO_PERMISSION'] } }, ways: { 'a permission or a press': merged } },
  READY: {
    at: { facts: { run: makeRunFacts(), change: 'c1' }, lead: { deliver: { through: 'PUSH', change: 'c1', at: NOW } }, rules: { review: 'PASSED' } },
    ways: { 'it is pushed': { facts: { pull: makePullFacts({ checks: 'PENDING' }) } }, 'the person keeps it': { facts: { phase: 'DONE' } }, 'the change moves on': { facts: { change: 'c2' }, rules: { review: 'NEEDED' } } }
  },
  MERGED: { at: merged, ways: {} },
  DONE: { at: { facts: { phase: 'DONE' } }, ways: {} }
};

describe('the life of a led task', () => {
  it.each(LEAD_STAGES)('%s is reached, and everything but an end has a way out', (stage) => {
    const { at, ways } = LIFE[stage];
    expect(stageOf(at)).toBe(stage);
    if (stage !== 'MERGED' && stage !== 'DONE') expect(Object.keys(ways)).not.toHaveLength(0);
    for (const [way, change] of Object.entries(ways)) expect(stageOf(then(at, change)), way).not.toBe(stage);
  });

  it('leads from the wait for another task to the merge', () => {
    const change = { change: 'c1', run: makeRunFacts() };
    const deliver = { deliver: { through: 'MERGE' as const, change: 'c1', at: NOW } };
    expect([
      LIFE.WAITS_FOR_TASK.at, works, LIFE.ASKS.at, works, LIFE.REVIEWS.at, LIFE.SENT_BACK.at, works,
      { facts: change, rules: { review: 'PASSED' } }, { facts: change, lead: deliver, rules: { review: 'PASSED' } },
      LIFE.CHECKS_RUN.at, LIFE.CHECKS_FAILED.at, works, LIFE.CAN_MERGE.at, { facts: { ...change, pull: makePullFacts() } }, merged
    ].map((situation) => stageOf(situation as Situation))).toEqual([
      'WAITS_FOR_TASK', 'WORKS', 'ASKS', 'WORKS', 'REVIEWS', 'SENT_BACK', 'WORKS', 'WORKS', 'READY', 'CHECKS_RUN', 'CHECKS_FAILED', 'WORKS', 'CAN_MERGE', 'WORKS', 'MERGED'
    ]);
  });
});
