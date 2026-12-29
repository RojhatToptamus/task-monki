import { describe, expect, it } from 'vitest';
import { makeBot, makeFacts, makeLead, makePullFacts, makeRunFacts, minutes, NOW } from '../testSupport/botRecords';
import type { BotRule, LeadFacts, LeadStage } from './bot';
import { workKinds } from './botAgents';
import { isStuck, leadStage, newlyRed } from './botLead';
import { mayWake, noticesBetween, type PastWake } from './botNotices';
import type { MergeBlocker, ReviewState } from './botGate';
import { presenceOf, type PresenceFacts } from './botWork';

const running = makeRunFacts({ status: 'RUNNING', endedAt: undefined });
const stage = (facts: Partial<LeadFacts>, blockers: MergeBlocker[] = [], review?: ReviewState, lead = {}): LeadStage =>
  leadStage(makeFacts(facts), makeLead(lead), { now: NOW, blockers, approves: false, ...(review ? { review } : {}) });

describe('leadStage', () => {
  it('takes the first line that is true, so an earlier one hides all that come after it', () => {
    const all: Partial<LeadFacts> = {
      pull: makePullFacts({ status: 'MERGED', checks: 'FAILING', failing: ['test'] }), phase: 'DONE', waits: 'OPEN', asks: ['q'], approvals: ['a'], personAt: NOW,
      review: { runId: 'review-1', status: 'RUNNING', open: 0 }, run: { ...running, stuck: 'SILENT' }, halted: 'LIMIT'
    };
    const later: Array<[Partial<LeadFacts>, LeadStage]> = [
      [{}, 'MERGED'], [{ pull: makePullFacts({ checks: 'FAILING', failing: ['test'] }) }, 'DONE'], [{ phase: 'REVIEW' }, 'WAITS_FOR_TASK'], [{ waits: undefined }, 'ASKS'],
      [{ asks: [] }, 'NEEDS_APPROVAL'], [{ approvals: [] }, 'PERSON_WORKS'], [{ personAt: undefined }, 'REVIEWS'], [{ review: undefined }, 'STUCK'], [{ run: running }, 'WORKS'],
      [{ run: makeRunFacts({ status: 'FAILED', failure: 'AGENT_CLOSED' }) }, 'LIMIT'], [{ halted: 'OUT' }, 'OUT'], [{ halted: undefined }, 'FAILED'],
      [{ run: makeRunFacts({ status: 'INTERRUPTED', failure: 'STOPPED' }) }, 'STOPPED'], [{ run: makeRunFacts() }, 'CHECKS_FAILED'],
      [{ pull: makePullFacts({ checks: 'PENDING', decision: 'CHANGES_REQUESTED', threads: 1 }) }, 'CHECKS_RUN'],
      [{ pull: makePullFacts({ decision: 'CHANGES_REQUESTED', threads: 1 }) }, 'SENT_BACK'], [{ pull: makePullFacts({ threads: 1 }) }, 'HELD'], [{ pull: makePullFacts() }, 'WORKS']
    ];
    let facts = all;
    for (const [change, expected] of later) {
      facts = { ...facts, ...change };
      expect(stage(facts, ['PEOPLE'], undefined, { resumed: 'run-0' })).toBe(expected);
    }
  });

  it('calls a pull request ready to merge only where nothing is left that code can still do', () => {
    const open = { run: makeRunFacts(), pull: makePullFacts() };
    expect(stage(open, ['NO_PERMISSION', 'NOT_SEEN'])).toBe('CAN_MERGE');
    expect(stage(open, ['NO_PERMISSION', 'BEHIND'])).toBe('WORKS');
    const without = (pushedAt: string) => stage({ ...open, pull: makePullFacts({ checks: 'NO_CHECKS', pushedAt }) }, ['NO_CHECKS']);
    expect([without(minutes(-4)), without(minutes(-5))]).toEqual(['WORKS', 'CAN_MERGE']);
  });

  it('says that the Git host holds one only where no step of the app can bring it on', () => {
    const at = (pull: object, blockers: MergeBlocker[]) => stage({ run: makeRunFacts(), pull: makePullFacts({ checks: 'NO_CHECKS', pushedAt: minutes(-10), ...pull }) }, blockers);
    expect(at({}, ['REFUSED', 'NO_CHECKS'])).toBe('HELD');
    // Its first check is still to come, and until then the rules hold every merge.
    expect(at({ pushedAt: minutes(-1) }, ['REFUSED', 'NO_CHECKS'])).toBe('WORKS');
    expect(at({ checks: 'PASSING', moved: true }, ['MOVED', 'NO_CHECKS', 'CHECKS'])).toBe('HELD');
    // A base that moved is no such hold: the app brings it in, by its right or by the person's press.
    expect(at({ checks: 'PASSING', baseMoved: 'BEHIND' }, ['BEHIND'])).toBe('WORKS');
    expect(at({ checks: 'PASSING', baseMoved: 'BEHIND' }, ['NO_PERMISSION', 'BEHIND'])).toBe('CAN_MERGE');
    expect(at({ checks: 'PASSING', baseMoved: 'BEHIND' }, ['NO_PERMISSION', 'BEHIND', 'REFUSED'])).toBe('HELD');
  });

  it('leaves a pull request alone that somebody closed', () => {
    expect(stage({ run: makeRunFacts(), change: 'c1', pull: makePullFacts({ status: 'CLOSED_UNMERGED' }) }, [], 'PASSED', { deliver: { through: 'MERGE', change: 'c1', at: NOW } })).toBe('HELD');
  });
});

describe('isStuck', () => {
  const at = (overrides: Partial<typeof running>, sign: number) => isStuck({ ...running, ...overrides }, minutes(sign), NOW);
  const step = (overrides: object) => ({ key: 'k', times: 1, since: minutes(-1), command: false, ...overrides });

  it('sees a circle, silence, an endless command and an endless turn', () => {
    expect(at({ step: step({ times: 5 }) }, 0)).toBe('SAME_STEP');
    expect(at({ step: step({}) }, -15)).toBe('SILENT');
    expect(at({ step: step({ command: true, since: minutes(-60) }) }, -60)).toBe('LONG_COMMAND');
    expect(at({ startedAt: minutes(-90) }, 0)).toBe('LONG_TURN');
  });

  it('gives a long build its time, and is not about a turn that waits for somebody or ended', () => {
    expect(at({ startedAt: minutes(-100), step: step({ command: true, since: minutes(-59) }) }, -59)).toBe(false);
    expect(at({ startedAt: minutes(-120), commandsMs: 40 * 60_000 }, 0)).toBe(false);
    expect(at({ step: step({ times: 4 }) }, -14)).toBe(false);
    for (const status of ['QUEUED', 'AWAITING_USER_INPUT', 'AWAITING_APPROVAL', 'FAILED', 'COMPLETED'] as const) expect(at({ status, startedAt: minutes(-300) }, -300), status).toBe(false);
  });
});

describe('noticesBetween', () => {
  const news = (seen: Partial<LeadFacts>, facts: Partial<LeadFacts>, review?: ReviewState, lead = {}) =>
    noticesBetween(makeFacts(seen), makeFacts(facts), makeLead(lead), review).map(({ kind }) => kind);
  const review = (status: 'PASSED' | 'NEEDS_CHANGES', open: number) => ({ review: { runId: 'review-1', status, open, change: 'c1' }, change: 'c1' });
  const red = (overrides = {}) => ({ pull: makePullFacts({ checks: 'FAILING', failing: ['test'], ...overrides }) });
  const was = { run: running };
  const read = { deliver: { through: 'MERGE', change: 'c1', at: NOW } };

  const TABLE: Array<[string, Partial<LeadFacts>, Partial<LeadFacts>, ReviewState | undefined, object, string[]]> = [
    ['a turn that changed files and is reviewed by code', was, { run: makeRunFacts() }, 'NEEDED', {}, []],
    ['a turn that changed files and needs no review', was, { run: makeRunFacts() }, 'NOT_NEEDED', {}, ['NO_REVIEW_NEEDED']],
    ['a turn without a change', was, { run: makeRunFacts({ files: 0 }) }, undefined, {}, ['NO_CHANGE']],
    ['a turn whose commands were refused', was, { run: makeRunFacts({ files: 0 }), refused: ['npm publish'] }, undefined, {}, ['REFUSED']],
    ['the first fault, which code continues', was, { run: makeRunFacts({ status: 'LOST', failure: 'AGENT_CLOSED' }) }, undefined, {}, []],
    ['the second fault', was, { run: makeRunFacts({ status: 'LOST', failure: 'AGENT_CLOSED' }) }, undefined, { resumed: 'run-0' }, ['FAULT']],
    ['a limit that ends by itself', was, { run: makeRunFacts({ status: 'FAILED', failure: 'LIMIT' }), halted: 'LIMIT', goesOnAt: minutes(30) }, undefined, { resumed: 'run-0' }, []],
    ['a limit whose end nobody knows', was, { run: makeRunFacts({ status: 'FAILED', failure: 'LIMIT' }), halted: 'LIMIT' }, undefined, {}, ['AGENT_OUT']],
    ['a turn that code goes on from now', was, { run: makeRunFacts({ status: 'LOST', failure: 'AGENT_CLOSED' }) }, undefined, { resumed: 'run-1' }, []],
    ['a fault in a turn of the person, which only they or the bot go on from', was, { run: makeRunFacts({ status: 'LOST', failure: 'AGENT_CLOSED', person: true }) }, undefined, {}, ['FAULT']],
    ['a message that did not go out the first time', {}, { unsent: 'message-1' }, undefined, {}, []],
    ['a message that did not go out twice', {}, { unsent: 'message-1' }, undefined, { resumed: 'message-1' }, ['FAULT']],
    ['a change that nobody could review', {}, { unreviewed: 'c1' }, 'NEEDED', {}, ['NO_REVIEWER']],
    ['a limit of an agent that the person chose', was, { run: makeRunFacts({ status: 'FAILED', failure: 'LIMIT' }), halted: 'LIMIT' }, undefined, { use: { ...makeLead().use, by: 'PERSON' } }, []],
    ['a turn on another model than asked for', was, { run: makeRunFacts({ ranOn: { model: 'quick' } }) }, 'NEEDED', {}, ['NOT_AS_ASKED']],
    ['the next one on the same', { run: makeRunFacts({ id: 'run-0', ranOn: { model: 'quick' } }) }, { run: makeRunFacts({ ranOn: { model: 'quick' } }) }, 'NEEDED', {}, []],
    ['a stop', was, { run: makeRunFacts({ status: 'INTERRUPTED', failure: 'STOPPED' }) }, undefined, { resumed: 'run-0' }, []],
    ['a turn that hangs', was, { run: { ...running, stuck: 'SILENT' } }, undefined, {}, ['STUCK']],
    ['another step of the same turn', was, { run: { ...running, step: { key: 'k', times: 2, since: NOW, command: true } } }, undefined, {}, []],
    ['a review that found nothing', was, review('PASSED', 0), 'PASSED', {}, ['REVIEW_PASSED']],
    ['the same, of a change that the bot read', was, review('PASSED', 0), 'PASSED', read, []],
    ['a review with findings', was, review('NEEDS_CHANGES', 2), 'OPEN_FINDINGS', {}, ['REVIEW_FOUND']],
    ['a question', { asks: ['q1'] }, { asks: ['q1', 'q2'] }, undefined, {}, ['QUESTION']],
    ['an approval, which is never the bot\'s', {}, { approvals: ['a1'] }, undefined, {}, []],
    ['checks that failed the first time', {}, red(), undefined, { repairs: 1 }, []],
    ['checks that failed the second time, which just went to the agent', {}, red(), undefined, { repairs: 2, cause: { check: 'test', words: 'test', from: 'CHECK_NAME', at: NOW, head: 'head-1', sent: true } }, []],
    ['checks that failed a third time', {}, red(), undefined, { repairs: 2 }, ['CHECKS']],
    ['checks that somebody canceled', {}, red({ checks: 'CANCELED', failing: [] }), undefined, {}, ['CHECKS']],
    ['checks that do not end', { pull: makePullFacts({ checks: 'PENDING' }) }, { pull: makePullFacts({ checks: 'PENDING', slow: true }) }, undefined, {}, ['CHECKS_SLOW']],
    ['checks that were red before', {}, red({ redBefore: ['test'] }), undefined, {}, ['RED_BEFORE']],
    ['green checks of a change that nobody read', red(), { pull: makePullFacts() }, undefined, {}, ['GREEN']],
    ['green checks of a change that the bot read', red(), { pull: makePullFacts(), change: 'c1' }, undefined, read, []],
    ['somebody who asks for a change', { pull: makePullFacts() }, { pull: makePullFacts({ decision: 'CHANGES_REQUESTED' }) }, undefined, {}, ['PEOPLE']],
    ['a collision', { conflicts: ['task-2'] }, { conflicts: ['task-2', 'task-3'] }, undefined, {}, ['COLLISION']],
    ['a task that waited for one that is gone', { waits: 'OPEN' }, { waits: 'GONE' }, undefined, {}, ['WAITED_FOR_NOTHING']]
  ];

  it.each(TABLE)('%s', (_what, seen, facts, state, lead, expected) => {
    expect(news(seen, facts, state, lead)).toEqual(expected);
    // Once the bot was told, the same facts are no news.
    expect(news(facts, facts, state, lead)).toEqual([]);
  });

  it('tells newly red checks from old ones by their names', () => {
    expect(newlyRed({ failing: ['lint', 'test'], redBefore: ['test', 'e2e'] })).toEqual(['lint']);
    expect(newlyRed({ failing: ['test'], redBefore: ['test'] })).toEqual([]);
  });
});

describe('mayWake', () => {
  const wakes = (count: number, taskIds: string[], ended: PastWake['ended'] = 'COMPLETED', first = -600): PastWake[] =>
    Array.from({ length: count }, (_, index) => ({ at: minutes(first + index), ended, taskIds }));
  const why = (past: PastWake[], tasks = ['a'], permission = false) => {
    const answer = mayWake(past, tasks, permission, NOW);
    return answer === 'NOW' ? answer : answer.why;
  };

  it('counts completed wakes of the last day alone, thirty of them or eighty under a permission', () => {
    const [other, ...rest] = [wakes(10, ['b']), wakes(10, ['c'], 'COMPLETED', -500), wakes(9, ['d'], 'COMPLETED', -400)];
    const twentyNine = [...other!, ...rest.flat()];
    expect(why(twentyNine)).toBe('NOW');
    expect(why([...twentyNine, ...wakes(1, ['e'], 'COMPLETED', -10)])).toBe('CAP');
    expect(why([...twentyNine, ...wakes(1, ['e'], 'COMPLETED', -10)], ['a'], true)).toBe('NOW');
    expect(why([...twentyNine, ...wakes(20, ['e'], 'COMPLETED', -25 * 60)])).toBe('NOW');
    expect(why([...wakes(50, ['e'], 'FAILED'), ...twentyNine.map((wake) => ({ ...wake, at: minutes(-5) }))])).toBe('NOW');
  });

  it('gives one task a third, and lets its notices go along with those of another', () => {
    expect([why(wakes(9, ['a'])), why(wakes(10, ['a']))]).toEqual(['NOW', 'TASK']);
    expect([why(wakes(26, ['a']), ['a'], true), why(wakes(27, ['a']), ['a'], true)]).toEqual(['NOW', 'TASK']);
    expect(why(wakes(10, ['a']), ['a', 'b'])).toBe('NOW');
    expect(mayWake(wakes(10, ['a']), ['a'], false, NOW)).toEqual({ why: 'TASK', notBefore: minutes(-600 + 24 * 60) });
  });

  it('waits longer after each failure, and not at all after a wake that went well', () => {
    const waits = [1, 2, 3, 4, 5, 9].map((count) => {
      const answer = mayWake(wakes(count, ['a'], 'FAILED', 1 - count), ['a'], false, NOW);
      return answer === 'NOW' ? 0 : (Date.parse(answer.notBefore) - Date.parse(NOW)) / 60_000;
    });
    expect(waits).toEqual([1, 5, 15, 45, 60, 60]);
    expect(why([...wakes(5, ['a'], 'FAILED', -20), ...wakes(1, ['a'], 'COMPLETED', -1)])).toBe('NOW');
  });
});

describe('presenceOf', () => {
  const show = (facts: Partial<PresenceFacts>, state: 'NEW' | 'ON' | 'OFF' = 'ON') =>
    presenceOf(makeBot({ state }), { reachable: true, asks: false, running: 0, waitsForTime: false, ...facts });

  it('shows what is so, in the order of what counts', () => {
    expect(show({}, 'OFF')).toBe('off');
    expect(show({ reachable: false, asks: true })).toBe('off');
    expect(show({ turn: 'TOOL', asks: true })).toBe('working');
    expect(show({ turn: 'THINKS', asks: true })).toBe('thinking');
    expect(show({ asks: true, typing: true })).toBe('asks');
    expect(show({ typing: true, waitsForTime: true })).toBe('listening');
    expect(show({ waitsForTime: true })).toBe('resting');
    expect(show({}, 'NEW')).toBe('here');
  });

  it('never rests and is never off while something of its work runs', () => {
    expect([show({ running: 1, waitsForTime: true }), show({ running: 1, reachable: false }), show({ running: 1 }, 'OFF')]).toEqual(['here', 'here', 'here']);
  });
});

describe('workKinds', () => {
  it('knows the app\'s kinds and those of the person\'s rules, once each and never Reviews', () => {
    const rule = (kind: string, state: BotRule['state'] = 'ACTIVE') => ({ kind, state }) as BotRule;
    expect(workKinds([rule('Migrations'), rule('Migrations'), rule('Tests'), rule('Reviews'), rule('Old', 'REMOVED')]))
      .toEqual(['Interface', 'Logic', 'Tests', 'Documents', 'Small fixes', 'Failing checks', 'Research', 'Everything else', 'Migrations']);
  });
});
