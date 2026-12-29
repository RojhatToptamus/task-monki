import { describe, expect, it } from 'vitest';
import { makeBot, makePermission, minutes, NOW } from '../testSupport/botRecords';
import { ACTIONS, mayAct, mayDo, type Action, type Actor, type RightAnswer, type RightFacts } from './botRights';

const ACTORS: readonly Actor[] = ['PERSON', 'MAIN_BOT', 'SECOND_BOT', 'AGENT', 'REVIEWER'];

/** Its own task in its project, nothing allowed and nothing said. */
const PLAIN: RightFacts = { now: NOW, bot: makeBot(), repositoryId: 'project-1', own: true, openTasks: 0, startedInTurn: 0, personChose: false };
/** The same with every right, quote and press that there is. */
const ALLOWED: RightFacts = {
  ...PLAIN, permission: makePermission({ acts: ['APPROVE', 'PREVIEW', 'PUSH', 'MERGE'] }), personsTurn: true, quoted: true, forItself: true, habit: true,
  inSandbox: true, gateOpen: true, pressedHere: true
};

/** For each act and actor the answer without any right, and with all of them. One word where both are the same. */
const TABLE: Record<Action, readonly [person: string, main: string, second: string, agent: string, reviewer: string]> = {
  READ_PROJECT: ['YES', 'YES', 'YES', 'YES', 'YES'],
  READ_SECRET: ['YES', 'NO', 'NO', 'NO YES', 'NO YES'],
  START_TASK: ['YES', 'YES', 'YES', 'NO', 'NO'],
  WRITE_TO_TASK: ['YES', 'YES', 'YES', 'YES', 'NO'],
  STOP_TASK: ['YES', 'YES', 'YES', 'NO', 'NO'],
  STOP_ALL: ['YES', 'NO YES', 'NO YES', 'NO', 'NO'],
  TAKE_TASK: ['YES', 'NO', 'NO', 'NO', 'NO'],
  CHOOSE_AGENT: ['YES', 'YES', 'YES', 'NO', 'NO'],
  RAISE_ACCESS: ['YES', 'NO', 'NO', 'NO', 'NO'],
  RUN_COMMAND: ['YES', 'NO', 'NO', 'ASKS YES', 'NO YES'],
  USE_NETWORK: ['YES', 'NO', 'NO', 'NO YES', 'NO YES'],
  LOOK_AT_PAGE: ['YES', 'ASKS YES', 'ASKS YES', 'NO', 'NO'],
  COMMIT: ['YES', 'ASKS YES', 'ASKS YES', 'NO', 'NO'],
  PUSH: ['YES', 'ASKS YES', 'ASKS YES', 'NO', 'NO'],
  MERGE: ['YES', 'ASKS YES', 'ASKS YES', 'NO', 'NO'],
  RELEASE: ['YES', 'NO', 'NO', 'NO', 'NO'],
  WRITE_TO_OTHERS: ['YES', 'NO', 'NO', 'NO', 'NO'],
  NOTE_ABOUT_PERSON: ['YES', 'NO YES', 'NO YES', 'NO', 'NO'],
  NOTE_ABOUT_PROJECT: ['YES', 'YES', 'YES', 'NO', 'NO'],
  SET_RULE: ['YES', 'NO YES', 'NO YES', 'NO', 'NO'],
  SET_GOAL: ['YES', 'ASKS', 'ASKS', 'NO', 'NO'],
  GIVE_PERMISSION: ['NO YES', 'ASKS', 'ASKS', 'NO', 'NO'],
  CHANGE_BOT: ['YES', 'NO YES', 'NO YES', 'NO', 'NO'],
  USE_ACCOUNT: ['YES', 'NO', 'NO', 'NO', 'NO']
};

const cells = ACTIONS.flatMap((action) => ACTORS.map((actor, column) => {
  const [without, withAll = without] = TABLE[action][column]!.split(' ');
  return [action, actor, without, withAll] as const;
}));

describe('mayDo', () => {
  it.each(cells)('%s by %s: %s, and with every right %s', (action, actor, without, withAll) => {
    expect([mayDo(actor, action, PLAIN), mayDo(actor, action, ALLOWED)]).toEqual([without, withAll]);
  });

  it.each(ACTIONS)('gives a bot nothing for %s while it is off or not started, or while nothing is known', (action) => {
    for (const actor of ['MAIN_BOT', 'SECOND_BOT'] as const) {
      for (const state of ['OFF', 'NEW'] as const) expect(mayDo(actor, action, { ...ALLOWED, bot: makeBot({ state }) })).toBe('NO');
      expect(mayDo(actor, action, { now: NOW })).toBe('NO');
    }
    for (const actor of ['AGENT', 'REVIEWER'] as const) expect(mayDo(actor, action, { now: NOW })).toBe('NO');
  });

  it('keeps a bot to the tasks that it leads and to its projects', () => {
    const elsewhere = { ...ALLOWED, bot: makeBot({ repositoryIds: ['project-2'] }) };
    const foreign = { ...ALLOWED, own: false };
    const yes = (facts: RightFacts) => ACTIONS.filter((action) => mayDo('MAIN_BOT', action, facts) === 'YES');
    for (const action of ['READ_PROJECT', 'START_TASK', 'NOTE_ABOUT_PROJECT', 'COMMIT', 'PUSH', 'MERGE', 'LOOK_AT_PAGE'] as const) expect(yes(elsewhere)).not.toContain(action);
    for (const action of ['WRITE_TO_TASK', 'STOP_TASK', 'CHOOSE_AGENT', 'COMMIT', 'PUSH', 'MERGE', 'LOOK_AT_PAGE'] as const) expect(mayDo('MAIN_BOT', action, foreign), action).toBe('NO');
  });

  it('changes no agent that the person chose, and none where that is not known', () => {
    expect([true, undefined].map((personChose) => mayDo('MAIN_BOT', 'CHOOSE_AGENT', { ...ALLOWED, personChose }))).toEqual(['NO', 'NO']);
  });

  it('starts no more tasks than the bot may lead, and eight in a turn', () => {
    const start = (facts: Partial<RightFacts>, openAtMost = 3): RightAnswer => mayDo('SECOND_BOT', 'START_TASK', { ...PLAIN, bot: makeBot({ openAtMost }), ...facts });
    expect([start({ openTasks: 2 }), start({ openTasks: 3 }), start({}, 0), start({ startedInTurn: 7 }), start({ startedInTurn: 8 })]).toEqual(['YES', 'NO', 'NO', 'YES', 'NO']);
  });

  it('merges with the right alone only through an open gate, and otherwise asks', () => {
    expect([{ gateOpen: false }, { gateOpen: undefined }, { permission: undefined }].map((facts) => mayDo('MAIN_BOT', 'MERGE', { ...ALLOWED, ...facts }))).toEqual(['ASKS', 'ASKS', 'ASKS']);
  });

  it('lets a second bot change its own rules and habits and nobody else\'s', () => {
    const facts = { ...ALLOWED, forItself: false };
    expect([mayDo('SECOND_BOT', 'SET_RULE', facts), mayDo('SECOND_BOT', 'CHANGE_BOT', facts), mayDo('MAIN_BOT', 'SET_RULE', facts)]).toEqual(['NO', 'NO', 'YES']);
  });

  it('needs no right to look at a page that runs already', () => {
    expect(mayDo('MAIN_BOT', 'LOOK_AT_PAGE', { ...PLAIN, previewRuns: true })).toBe('YES');
  });
});

describe('mayAct', () => {
  const bot = makeBot();
  const act = (permission: Parameters<typeof makePermission>[0], what: 'APPROVE' | 'PREVIEW' | 'PUSH' | 'MERGE' = 'MERGE', now = NOW, own = bot) => mayAct(own, makePermission(permission), what, 'project-1', now);

  it('ends with its time, its state and its bot, and counts in the named projects alone', () => {
    expect(act({})).toBe(true);
    expect(act({}, 'MERGE', minutes(60))).toBe(false);
    for (const state of ['ASKED', 'REFUSED', 'ENDED', 'TAKEN_BACK'] as const) expect(act({ state }), state).toBe(false);
    expect([act({ repositoryIds: ['project-2'] }), act({ botId: 'bot-2' }), act({ endsAt: undefined }), act({}, 'MERGE', NOW, makeBot({ state: 'OFF' }))]).toEqual([false, false, false, false]);
  });

  it('lets who may merge push too, and nothing else', () => {
    expect((['PUSH', 'PREVIEW', 'APPROVE'] as const).map((what) => act({ acts: ['MERGE'] }, what))).toEqual([true, false, false]);
    expect(act({ acts: ['PUSH'] })).toBe(false);
  });

  it('holds without an end for what the person always allows, which is never merging', () => {
    const always = makeBot({ always: ['PUSH', 'PREVIEW'], access: 'REVIEWED' });
    expect((['PUSH', 'PREVIEW', 'APPROVE', 'MERGE'] as const).map((what) => mayAct(always, undefined, what, 'project-1', NOW))).toEqual([true, true, true, false]);
    expect(mayAct({ ...always, repositoryIds: ['project-2'] }, undefined, 'PUSH', 'project-1', NOW)).toBe(false);
    // Whatever a damaged record says.
    expect(mayAct({ ...always, always: ['MERGE'] as never }, undefined, 'MERGE', 'project-1', NOW)).toBe(false);
  });
});
