import { botHasProject, type Bot, type BotAct, type BotPermission } from './bot';

/**
 * Whether a right holds now: from what the person allowed without an end, or from a permission that they gave for
 * named projects until a time. It is the only place that answers this. Merging never comes without an end.
 */
export function mayAct(bot: Bot | undefined, permission: BotPermission | undefined, act: BotAct, repositoryId: string, now: string): boolean {
  if (bot?.state !== 'ON' || !botHasProject(bot, repositoryId)) return false;
  if (act === 'APPROVE' && bot.access !== 'ASK') return true;
  if ((act === 'PUSH' || act === 'PREVIEW') && bot.always.includes(act)) return true;
  return permission?.state === 'GIVEN' && permission.botId === bot.id && permission.endsAt !== undefined && now < permission.endsAt &&
    permission.repositoryIds.includes(repositoryId) &&
    // Who may merge a change may push it.
    (permission.acts.includes(act) || (act === 'PUSH' && permission.acts.includes('MERGE')));
}

/** No permission lasts longer. */
export const LONGEST_PERMISSION_MS = 72 * 60 * 60_000;

/** So long the person said nothing, and they were away. */
export const AWAY_MS = 4 * 60 * 60_000;

/** Whether the card that asks for a right can still be pressed. Who comes back later wants to know what happened, and no longer needs it. */
export function isCardOpen({ state, askedAt, endsAt }: BotPermission, now: string): boolean {
  return state === 'ASKED' && !(endsAt && endsAt <= now) && Date.parse(now) - Date.parse(askedAt) < AWAY_MS;
}

export type Actor = 'PERSON' | 'MAIN_BOT' | 'SECOND_BOT' | 'AGENT' | 'REVIEWER';
/** ASKS: a card with one press of the person. */
export type RightAnswer = 'YES' | 'ASKS' | 'NO';

export const ACTIONS = [
  'READ_PROJECT', 'READ_SECRET', 'START_TASK', 'WRITE_TO_TASK', 'STOP_TASK', 'STOP_ALL', 'TAKE_TASK', 'CHOOSE_AGENT', 'RAISE_ACCESS', 'RUN_COMMAND',
  'USE_NETWORK', 'LOOK_AT_PAGE', 'COMMIT', 'PUSH', 'MERGE', 'RELEASE', 'WRITE_TO_OTHERS', 'NOTE_ABOUT_PERSON', 'NOTE_ABOUT_PROJECT',
  'SET_RULE', 'SET_GOAL', 'GIVE_PERMISSION', 'CHANGE_BOT', 'USE_ACCOUNT'
] as const;
export type Action = (typeof ACTIONS)[number];

/** What the answer depends on. What is missing is not known, and what is not known gives nothing. */
export interface RightFacts {
  now: string;
  bot?: Bot;
  permission?: BotPermission;
  repositoryId?: string;
  /** The bot leads the task; for an agent, it is the task that it works in. */
  own?: boolean;
  /** Led tasks that are open, and those that this turn started. */
  openTasks?: number;
  startedInTurn?: number;
  /** Words of the person opened the turn, and not the app. */
  personsTurn?: boolean;
  /** The person chose the agent of this task. */
  personChose?: boolean;
  /** The person's own words are given, and `findQuote` found them. */
  quoted?: boolean;
  /** A rule or a habit of this bot alone. */
  forItself?: boolean;
  /** A habit and no right: notices, what stays of a limit, reviews. */
  habit?: boolean;
  /** The sandbox and the settings of the turn let the agent do it by itself. */
  inSandbox?: boolean;
  /** The preview runs already and need not start anew. */
  previewRuns?: boolean;
  /** Nothing blocks the merge (`mergeBlockers`). */
  gateOpen?: boolean;
  /** The press came from the page of this computer. */
  pressedHere?: boolean;
}

/** One turn starts no more tasks than this. */
export const TASKS_PER_TURN = 8;

type Rule = RightAnswer | ((facts: RightFacts) => RightAnswer);
const yesIf = (holds: boolean | undefined, otherwise: RightAnswer = 'NO'): RightAnswer => (holds ? 'YES' : otherwise);

const inProjects: Rule = ({ bot, repositoryId }) => yesIf(bot && repositoryId !== undefined && botHasProject(bot, repositoryId));
const own: Rule = (facts) => yesIf(facts.own);
const sandboxed: Rule = (facts) => yesIf(facts.inSandbox);
/** With the right or a press, for a task that the bot leads. */
const withRight = (act: BotAct, more: (facts: RightFacts) => boolean | undefined = () => true) => (facts: RightFacts): RightAnswer =>
  !facts.own ? 'NO' : yesIf(facts.repositoryId !== undefined && mayAct(facts.bot, facts.permission, act, facts.repositoryId, facts.now) && more(facts), 'ASKS');

/** What both kinds of bots may do alike. */
const BOT: Record<Exclude<Action, 'SET_RULE' | 'CHANGE_BOT'>, Rule> = {
  READ_PROJECT: inProjects,
  READ_SECRET: 'NO',
  START_TASK: ({ bot, repositoryId, openTasks = Infinity, startedInTurn = Infinity }) => yesIf(bot && repositoryId !== undefined &&
    botHasProject(bot, repositoryId) && openTasks < bot.openAtMost && startedInTurn < TASKS_PER_TURN),
  WRITE_TO_TASK: own,
  STOP_TASK: own,
  STOP_ALL: (facts) => yesIf(facts.personsTurn),
  TAKE_TASK: 'NO',
  CHOOSE_AGENT: (facts) => yesIf(facts.own && facts.personChose === false),
  RAISE_ACCESS: 'NO',
  RUN_COMMAND: 'NO',
  USE_NETWORK: 'NO',
  LOOK_AT_PAGE: (facts) => (facts.own && facts.previewRuns ? 'YES' : withRight('PREVIEW')(facts)),
  COMMIT: withRight('PUSH'),
  PUSH: withRight('PUSH'),
  MERGE: withRight('MERGE', (facts) => facts.gateOpen),
  RELEASE: 'NO',
  WRITE_TO_OTHERS: 'NO',
  NOTE_ABOUT_PERSON: (facts) => yesIf(facts.quoted),
  NOTE_ABOUT_PROJECT: inProjects,
  SET_GOAL: 'ASKS',
  GIVE_PERMISSION: 'ASKS',
  USE_ACCOUNT: 'NO'
};

const AGENT: Partial<Record<Action, Rule>> = {
  READ_PROJECT: own,
  READ_SECRET: sandboxed,
  WRITE_TO_TASK: own,
  RUN_COMMAND: (facts) => (facts.inSandbox ? 'YES' : withRight('APPROVE')(facts)),
  USE_NETWORK: sandboxed
};

const RIGHTS: Record<Actor, Partial<Record<Action, Rule>>> = {
  // The person may do everything. A permission takes a press on this computer, so that no other caller gives one.
  PERSON: { ...Object.fromEntries(ACTIONS.map((action) => [action, 'YES' as const])), GIVE_PERMISSION: (facts) => yesIf(facts.pressedHere) },
  MAIN_BOT: {
    ...BOT,
    SET_RULE: (facts) => yesIf(facts.quoted),
    CHANGE_BOT: (facts) => yesIf(facts.habit && facts.quoted)
  },
  SECOND_BOT: {
    ...BOT,
    SET_RULE: (facts) => yesIf(facts.quoted && facts.forItself),
    CHANGE_BOT: (facts) => yesIf(facts.habit && facts.quoted && facts.forItself)
  },
  AGENT,
  // It reads, and what its sandbox lets it run reads too.
  REVIEWER: { READ_PROJECT: own, READ_SECRET: sandboxed, RUN_COMMAND: sandboxed, USE_NETWORK: sandboxed }
};

/** Who may do what. Tools, pages and the delivery ask here and hold no rule of their own. A bot that is not on may do nothing. */
export function mayDo(actor: Actor, action: Action, facts: RightFacts): RightAnswer {
  if ((actor === 'MAIN_BOT' || actor === 'SECOND_BOT') && facts.bot?.state !== 'ON') return 'NO';
  const rule = RIGHTS[actor][action] ?? 'NO';
  return typeof rule === 'function' ? rule(facts) : rule;
}
