import type { AgentExecutionSettings, AgentRunStatus, AgentRuntimeId } from './agent';
import type { AgentReviewGateStatus } from './agentReviewFindings';
import type { CiChecksStatus, PullRequestStatus, WorkflowPhase } from './contracts';
import type { PullRequestMergeMethod } from './pullRequestActions';
import type { PreviewRunPart } from './previewRun';
import type { TurnFailureCause } from './turnFailure';

/*
 * A bot is a lasting partner of the person. It leads tasks: it briefs an agent, follows the work and checks it. These
 * are its records, which the host stores. Its session with an agent holds nothing that they do not.
 */

export const MAIN_BOT_NAME = 'Monki';

/** What a person can have of each, and what one bot can. At a limit the newest is refused, or the oldest goes. */
export const BOT_LIMITS = {
  bots: 5,
  notesAboutPerson: 40,
  notesOfProject: 40,
  noticedOfProject: 20,
  rules: 20,
  goals: 10,
  openQuestions: 5,
  openPromises: 20,
  logRows: 5_000,
  logTurns: 2_000,
  stepsOfTurn: 60,
  cardsOfTurn: 3,
  /** Characters of the code on a card. */
  linesOfCard: 2_000,
  goalValues: 200,
  goalResults: 50,
  looks: 3
} as const;

export const CHARACTERS = ['main', 'product', 'factory', 'reviewer', 'triage', 'none'] as const;
export type CharacterId = (typeof CHARACTERS)[number];

/** What an agent may do by itself, as the app's presets: Read only, Ask me, Approve for me, Full access. */
export type Access = 'READ' | 'ASK' | 'REVIEWED' | 'FULL';

export const BOT_ACTS = ['APPROVE', 'PREVIEW', 'PUSH', 'MERGE'] as const;
export type BotAct = (typeof BOT_ACTS)[number];
/** What the person can allow without an end. Merging is not among it, and approving is `Bot.access`. */
export type BotAlways = 'PREVIEW' | 'PUSH';

export interface Bot {
  id: string;
  /** The one that exists from the start. */
  main: boolean;
  /** The chat without a task that holds its talk with the person. */
  taskId: string;
  name: string;
  character: CharacterId;
  /** The template that it began from. */
  template?: string;
  /** What it is for, in the person's words. The main bot has none. */
  purpose?: string;
  /** Absent: all projects, those that come later too. */
  repositoryIds?: string[];
  /** NEW: the person did not start it yet. */
  state: 'NEW' | 'ON' | 'OFF';
  always: BotAlways[];
  /** What its agents work with. A bot never gives full access. */
  access: 'ASK' | 'REVIEWED';
  /** How many percent of each agent's limit stay for the person. */
  leaves: number;
  /** READS: it starts only what changes nothing. */
  starts: 'ANY' | 'READS';
  /** How many tasks it may lead at one time. */
  openAtMost: number;
  /** Whether every change is reviewed (`reviewState`). */
  reviews: boolean;
  tells: 'QUESTIONS_AND_RESULTS' | 'QUESTIONS' | 'NOTHING';
  /** The person's language as last found, as a BCP 47 tag. */
  language?: string;
  /** Written once a minute while a permission is given, so that a start knows how long the app was away. */
  aliveAt?: string;
  /** The first sign after the app was away, as after a sleep (`botAlive.ts`). A turn slept too, so its time counts from here, and a right that was given before is over. */
  awakeAt?: string;
  /** The last sign before that absence. */
  awayFrom?: string;
  /** The last reading of each project's default branch, by the project's id. */
  seen: { at: string; main: Record<string, string> };
  /** The wake that is on its way or runs. */
  wake?: BotWake;
  /** What it was not told yet, and no comparison finds again. */
  news?: BotNews[];
  /** News wait, and it had all wakes of the day. The next one comes then. */
  breakUntil?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a wake tells. It counts as told once the turn that read the message ended well. Any other end leaves the records
 * as they were, so the same news come again.
 */
export interface BotWake {
  messageId: string;
  at: string;
  /** What `BotLead.seen` becomes then. */
  leads: Array<{ taskId: string; facts: LeadFacts }>;
  /** `readAt`: when the list was read that it watches. */
  promises: Array<{ id: string; readAt: string }>;
  goals: string[];
  /** Those of `Bot.news` that it holds. */
  news: BotNews[];
}

export type BotNews =
  /** A task that it led was merged by somebody else, or a chat gave its answer. The lead is over already. */
  | { kind: 'ENDED'; taskId: string; at: string }
  | { kind: 'PERMISSION'; id: string }
  /** The app was closed while the agents of these tasks worked. */
  | { kind: 'CLOSED'; from: string; to: string; taskIds: string[] };

export function botHasProject(bot: Pick<Bot, 'repositoryIds'>, repositoryId: string): boolean {
  return bot.repositoryIds === undefined || bot.repositoryIds.includes(repositoryId);
}

/** What does a piece of work. Without a model it is the agent's own default. */
export interface AgentChoice {
  agent: AgentRuntimeId;
  connectionId?: string;
  model?: string;
  modelProvider?: string;
  effort?: string;
  serviceTier?: string;
}

/** Who works on a task, and who chose that. */
export interface AgentUse extends AgentChoice {
  access: Access;
  planFirst?: true;
  /** PERSON: in the task's menu. WORDS: in the chat. BACKUP: the rule's next one. DEFAULT: the person's choice for new work. */
  by: 'PERSON' | 'WORDS' | 'RULE' | 'BACKUP' | 'BOT' | 'DEFAULT';
  why: string;
  ruleId?: string;
  since: string;
}

/** Where a note, a rule or a goal comes from. */
export type BotSource =
  | { kind: 'SAID'; quote: string; messageId: string; taskId: string; at: string }
  /** By the person, on a page of the app. */
  | { kind: 'WRITTEN'; at: string }
  | { kind: 'IMPORTED'; from: 'Claude' | 'Codex'; at: string }
  /** By the bot, about a project alone. */
  | { kind: 'NOTICED'; at: string };

export interface BotNote {
  id: string;
  scope: 'PERSON' | 'PROJECT';
  repositoryId?: string;
  text: string;
  /** Projects where a note about the person does not count. */
  exceptIn?: string[];
  source: BotSource;
  state: 'ACTIVE' | 'FORGOTTEN' | 'REPLACED';
  replacedBy?: string;
  /** With `quote`: the words with which the person took it back. */
  forgotten?: { at: string; quote?: string };
  /** The projects whose tasks got it, and how many tasks did. */
  givenIn?: string[];
  givenTo: number;
  /** The bot noticed it after it had read words of strangers. No task gets it before the person keeps it. */
  strangers?: true;
  createdAt: string;
  updatedAt: string;
}

/** What the person wants and what a bot noticed stay apart wherever a note is shown or handed on. */
export function noteSort(note: Pick<BotNote, 'source'>): 'WANTS' | 'NOTICED' {
  return note.source.kind === 'NOTICED' ? 'NOTICED' : 'WANTS';
}

/** Which agent does a kind of work. Without a bot it counts for all of them. */
/** What the person can want of one bot in the chat: when it notifies them, what stays of a limit, whether every change is reviewed. */
export type BotHabit = Partial<Pick<Bot, 'tells' | 'leaves' | 'reviews'>>;

/**
 * A rule or a habit that the bot kept, with what stood before, so that the person can take it back. `id`: the new rule, or none where one
 * went. `before`: the rules that gave way, or the habit as it was.
 */
export type KeptChange = { kind: 'RULE'; id?: string; before: string[] } | { kind: 'HABIT'; is: BotHabit; before: BotHabit };

export type BotUndo = { kind: 'DECISION'; id: string } | { kind: 'NOTE'; id: string } | { kind: 'FORGOTTEN'; id: string } | KeptChange;

export interface BotRule {
  id: string;
  botId?: string;
  /** One of `workKinds`. */
  kind: string;
  repositoryIds?: string[];
  use: AgentChoice;
  backup: AgentChoice[];
  source: BotSource;
  state: 'ACTIVE' | 'REMOVED' | 'REPLACED';
  createdAt: string;
  updatedAt: string;
}

export type Measure =
  | { kind: 'PAGE'; path: string }
  | { kind: 'COUNT'; words: string; in?: string }
  | { kind: 'MAIN' }
  | { kind: 'ISSUES'; label?: string }
  | { kind: 'MERGED' };

/** A sentence about how something has to be. */
export interface BotGoal {
  id: string;
  botId: string;
  title: string;
  good: string;
  repositoryId: string;
  looks: 'CHANGES' | 'WEEKLY';
  then: 'PROPOSE' | 'START';
  ends: boolean;
  measure?: Measure;
  target?: { is: 'UNDER' | 'OVER'; value: number };
  /** `by`: the tasks that were merged since the value before. */
  /** `spread`: how far the openings of a page lay apart. */
  values: Array<{ at: string; value: number; tip: string; by?: string[]; spread?: number }>;
  source: BotSource;
  /** `PROPOSED`: the bot suggests it, and nothing looks at it before the person's press. */
  state: 'PROPOSED' | 'ACTIVE' | 'PAUSED' | 'REACHED' | 'ENDED';
  pausedBecause?: 'PERSON' | 'REFUSED_TWICE' | 'NO_PROJECT';
  last?: { at: string; state: 'GOOD' | 'ON_THE_WAY' | 'MISSING'; line: string; from: 'APP' | 'AGENT' | 'BOT'; tip?: string };
  /** The bot was sent to look, and did not say yet what it found. */
  looking?: { at: string; tip: string };
  proposal?: { id: string; title: string; brief: string; at: string };
  /** Proposals refused in a row. */
  refused: number;
  results: Array<{ at: string; line: string; taskId?: string }>;
  createdAt: string;
  updatedAt: string;
}

export const STUCK_REASONS = ['SAME_STEP', 'SILENT', 'LONG_COMMAND', 'LONG_TURN'] as const;
export type StuckReason = (typeof STUCK_REASONS)[number];

/** What the app read of a led task. `BotLead.seen` holds what the bot was told last, and a difference is news. */
export interface LeadFacts {
  /** The last turn of the task's own chat. */
  run?: {
    id: string;
    status: AgentRunStatus;
    /** How many files it changed. Missing where the app could not count them. */
    files?: number;
    /** It ended well, and the app did not read yet what it left. Until then every other fact is from before its end. */
    unread?: true;
    failure?: TurnFailureCause;
    startedAt: string;
    endedAt?: string;
    /** Words of the person opened it or joined it. */
    person?: true;
    /** The step that runs. `key` is made of its tool, input and result, and `times` counts equal ones in a row. */
    step?: { key: string; times: number; since: string; command: boolean };
    /** How long its commands took that ended. */
    commandsMs: number;
    /** Why it does not get on (`isStuck`). */
    stuck?: StuckReason;
    /** What it ran with, where its agent took another model or effort than it was asked for. */
    ranOn?: Pick<AgentChoice, 'model' | 'effort'>;
  };
  /** The app ended without a quit during each of the last turns, so many in a row, and `runId` is the last. One of them may be why, so only the person goes on. */
  crashed?: { runId: string; times: number };
  /** The agent's open questions and approvals, and the commands that were refused in the last turn. */
  asks: string[];
  approvals: string[];
  refused: string[];
  /** The last turn or a waiting message stopped at the agent's limit, or the agent is signed out or gone. Or the person stopped the task. */
  halted?: 'LIMIT' | 'OUT' | 'STOPPED';
  /** It goes on by itself then. */
  goesOnAt?: string;
  /** For an hour nobody worked on it, and nobody but the bot can go on. */
  idle?: true;
  /** The bot's message that could not go out: no worktree, no agent. */
  unsent?: string;
  /** The task that this one waits for is open, or it will not be finished. */
  waits?: 'OPEN' | 'GONE';
  /** A chat without a task gave its answer. */
  answered?: true;
  look?: { change: string; full: boolean };
  review?: { runId: string; status: AgentReviewGateStatus; open: number; change?: string };
  /** The change that no agent could review. */
  unreviewed?: string;
  pull?: {
    number: number;
    status: PullRequestStatus;
    head: string;
    checks: CiChecksStatus;
    failing: string[];
    /** Those of `failing` that were red on the base commit already. */
    redBefore: string[];
    decision?: string;
    threads: number;
    /** Its base went on, and the Git host does not merge before the branch has that. CONFLICTS: on the same lines. */
    baseMoved?: 'BEHIND' | 'CONFLICTS';
    pushedAt?: string;
    /** Its branch has commits that the app did not push. */
    moved?: true;
    /** Its checks run for hours without an end. */
    slow?: true;
    /** PERSON: with this app or with the account that is linked here. */
    merged?: { at: string; by: 'APP' | 'PERSON' | 'OTHER'; name?: string };
  };
  /** The id of the change, which stays the same while only the base moves. */
  change?: string;
  conflicts: string[];
  phase: WorkflowPhase;
  /** The person's last words in the task. */
  personAt?: string;
}

export const LEAD_STAGES = [
  'MERGED', 'DONE', 'WAITS_FOR_TASK', 'ASKS', 'NEEDS_APPROVAL', 'PERSON_WORKS', 'REVIEWS', 'STUCK', 'WORKS', 'LIMIT', 'OUT', 'FAILED', 'STOPPED',
  'CHECKS_FAILED', 'CHECKS_RUN', 'SENT_BACK', 'HELD', 'CAN_MERGE', 'READY'
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

/** The pictures of a look, in the order in which it keeps them. The last one shows the default branch, where the page was there already. */
export const LOOK_PICTURES = ['WIDE_LIGHT', 'WIDE_DARK', 'PHONE_LIGHT', 'PHONE_DARK', 'BEFORE'] as const;
export type LookPicture = (typeof LOOK_PICTURES)[number];

/** Why a check is red, as its log says it (`checkCause`). */
export interface CheckCause {
  check: string;
  words: string;
  from: 'TEST_NAME' | 'ERROR_LINE' | 'CHECK_NAME';
}

/** A task that a bot leads. Each task has one lead at most. */
export interface BotLead {
  taskId: string;
  botId: string;
  goalId?: string;
  /** It starts when that one is merged or done. The id stays when that task is deleted, so it never starts by itself then. */
  afterTaskId?: string;
  /** HANDED_BACK: the person took it over. */
  state: 'LEADS' | 'HANDED_BACK' | 'ENDED';
  brief: string;
  noteIds: string[];
  /** The kind of work, one of `workKinds`. */
  kind: string;
  use: AgentUse;
  before: AgentUse[];
  /** `use` is chosen, and the task does not have it yet. `words` go to the agent that begins, under this id. `now`: the running turn ends first. */
  giving?: { messageId: string; words?: string; now?: true; asked?: string[] };
  /** Reserved before the message exists, so a repeat sends nothing twice. */
  startMessageId: string;
  /** The person's messages that led to it. Absent where the bot began it by itself. */
  asked?: string[];
  /** A turn of the bot wrote to it that had read words of strangers. So no second agent decides on its commands. */
  strangers?: true;
  seen?: LeadFacts;
  /** Messages of the bot since the change moved last. */
  told: number;
  /** Failed checks that were sent back for this pull request. */
  repairs: number;
  /** Why a check is red, read from its log. */
  cause?: CheckCause & { at: string; /** The commit that it is about. */ head?: string; /** It went to the agent, and not to the bot. */ sent?: true };
  /** The run that "Continue" went on from after a fault, or the message that was sent once more. It goes when a turn ends well. */
  resumed?: string;
  /** The turn after which the person let it go on, although the app ended during it and during those before (`LeadFacts.crashed`). */
  letOn?: string;
  /** When this change became one that the person can merge. */
  ready?: { change: string; at: string };
  /** Nobody could review this change, and why. */
  unreviewed?: { change: string; why: string };
  /** The bot read this change and wants it to go out. `unseen`: a part of the interface that it could not see. */
  deliver?: {
    through: 'PUSH' | 'MERGE'; change: string; unseen?: string; at: string;
    /** The person read all of this change and started it, so nobody reviews it once more. */
    read?: true;
  };
  /** The pages that it saw whole, the newest last. `pictures`: the ids of `LOOK_PICTURES`. */
  looks: Array<{ path: string; change: string; at: string; status: number; pictures: string[] }>;
  /**
   * The turn that began under a right to approve, until what it asked for is written down. `reviewed`: its agent's own
   * reviewer has the person's place, which ends with the right. Without a `permissionId` the bot always has the right.
   */
  borrowed?: { runId: string; permissionId?: string; reviewed?: true };
  /** The person allowed this command after it was refused. The app says yes to it once. */
  allowed?: { command: string; at: string };
  createdAt: string;
  updatedAt: string;
}

/** A right for named projects until a time. Only a press of the person gives one. */
export interface BotPermission {
  id: string;
  botId: string;
  acts: BotAct[];
  repositoryIds: string[];
  askedAt: string;
  givenAt?: string;
  endsAt?: string;
  endedAt?: string;
  state: 'ASKED' | 'GIVEN' | 'REFUSED' | 'ENDED' | 'TAKEN_BACK';
  endedBecause?: 'TIME' | 'PERSON' | 'APP_CLOSED' | 'SLEPT' | 'BOT_OFF';
}

/** A permission that ended with the sign of the app: it was closed, or the computer slept. */
export interface LapsedPermission extends PermissionWork {
  endedAt: string;
  because: 'APP_CLOSED' | 'SLEPT';
}

/** What was done under a permission. */
export interface PermissionWork {
  merged: number;
  opened: number;
  pushed: number;
}

/** What the press on an answer does, without a turn of the bot. */
export type AnswerStep =
  | { do: 'WRITE'; message: string }
  | { do: 'GIVE'; use: AgentChoice; handover: string }
  | { do: 'CONTINUE' }
  /** Nothing: the task goes on by itself when its agent can. */
  | { do: 'WAIT' }
  /** The page opens the sign-in. The question stays until the agent is back. */
  | { do: 'SIGN_IN'; agent: AgentRuntimeId }
  | { do: 'TELL_BOT' };

/** The step that a card asks for. Of a command, the request of the agent that waits for it. */
export interface AskedStep {
  taskId: string;
  act: BotAct;
  request?: { id: string; command: string };
}

/** A page of a project: as a task left it, or as the default branch has it. */
export interface PageOf {
  of: Extract<BotRef, { id: string }>;
  /** After the host, like `/pricing#plans`. */
  path: string;
}

/** What the card for a preview is about. The yes to START is for exactly the configuration that `key` names, and `runs` is all of what that runs. */
export type PreviewAsked = { repositoryId: string } & (
  /** `taskId`: where the person said yes to it. */
  | { step: 'SET_UP'; taskId?: string }
  | {
      step: 'START'; /** Whose files it shows. */ of: PageOf['of']; key: string; runs: PreviewRunPart[];
      /** The person wants to see this page themself: it opens in their browser after the start. */
      tries?: string;
      /** Why the last start came to nothing. */
      failed?: string;
    }
);

export interface BotQuestion {
  id: string;
  botId: string;
  taskId?: string;
  /** The tasks that wait for the answer. */
  waits: string[];
  /** BROWSER, PREVIEW: the app asks for what a look at a page needs, the download of its browser or a preview that runs. */
  /** PROPOSAL: the bot would do this next for a goal. It has the id of the goal's proposal. */
  kind: 'QUESTION' | 'PERMISSION' | 'STEP' | 'GOAL' | 'PROPOSAL' | 'BROWSER' | 'PREVIEW';
  words: string;
  answers: string[];
  /** The answer that the bot would give, by its place. */
  proposal?: number;
  /** One for each answer, in order. */
  then?: AnswerStep[];
  /** The task's stage and change as it was asked. If they are others at the press, the bot decides. */
  askedOn?: string;
  /** The two sides of a conflict. */
  sides?: Array<{ title: string; words: string }>;
  /** Why it is asked, in one line. */
  lines?: string;
  /** `openTaskIds`: the open tasks that the bot would look after, asked by the app as the person gets started. `pages`: what the bot looks at once it can. `agentAsks`: the question of the task's agent that this one brings to the person. `crashed`: the last turn of `LeadFacts.crashed`. */
  about?: { agentAsks?: string; crashed?: string; permissionId?: string; goalId?: string; step?: AskedStep; openTaskIds?: string[]; pages?: PageOf[]; preview?: PreviewAsked };
  /** The person put it off. */
  laterUntil?: string;
  state: 'OPEN' | 'ANSWERED' | 'WITHDRAWN';
  /** On an open one: the person said yes, and the app is still at it (`isAsked`). */
  answer?: {
    index?: number; words?: string; at: string;
    /** The person's message that answers a question without answers to press. */
    messageId?: string;
  };
  createdAt: string;
  updatedAt: string;
}

/** Only words can answer it, and the next ones that the person writes to the bot do. */
export const takesWords = ({ kind, answers }: Pick<BotQuestion, 'kind' | 'answers'>) => kind === 'QUESTION' && !answers.length;

/** Whether a question waits for the person, and not for what their yes began. */
export const isAsked = ({ state, answer }: Pick<BotQuestion, 'state' | 'answer'>) => state === 'OPEN' && !answer;

export interface BotPromise {
  id: string;
  botId: string;
  words: string;
  dueAt: string;
  afterTaskId?: string;
  every?: 'DAY' | 'WORKDAY' | 'WEEK';
  /** It is due only if something is new there since then. */
  watch?: { repositoryId: string; kind: 'ISSUES' | 'PULL_REQUESTS'; since: string };
  state: 'OPEN' | 'KEPT' | 'DROPPED';
  createdAt: string;
  updatedAt: string;
}

/** What the bot names, by its id. */
export type BotRef = { kind: 'TASK' | 'PROJECT'; id: string } | { kind: 'PULL_REQUEST'; repositoryId: string; number: number };

export const BOT_STEP_ACTS = [
  'READ', 'SEARCHED', 'LOOKED_AT_PAGE', 'LOOKED_AT_PICTURE', 'STARTED', 'PLANNED', 'WROTE', 'ANSWERED', 'GAVE', 'STOPPED', 'ASKED_REVIEW',
  'ASKED_AGENTS', 'MADE_READY', 'DECIDED', 'PROMISED'
] as const;
export type BotStepAct = (typeof BOT_STEP_ACTS)[number];

/** One call of a tool, as its result says it. */
export interface BotStep {
  at: string;
  act: BotStepAct;
  state: 'RUNS' | 'DONE' | 'FAILED';
  about: BotRef[];
  agent?: AgentUse;
  path?: string;
  count?: number;
  note?: string;
  /** The id of the call and what it answered, so that the same call gets the same answer after a restart too. */
  call?: string;
  answer?: string;
}

/** A finished task whose card stands under the words of a turn, with what an agent claims about it, in its own words. */
export interface ShownTask {
  taskId: string;
  claims?: Array<{ from: string; words: string }>;
  /** The few lines that do the work, as they stand in this change. */
  lines?: { path: string; change: string; text: string };
}

export const BOT_LOG_KINDS = [
  'TURN', 'STARTED', 'SENT_BACK', 'REVIEWED', 'PUSHED', 'PR_OPENED', 'MERGED', 'NOT_MERGED', 'DECIDED', 'REFUSED', 'LOOKED', 'HANDED_OVER',
  'LIMIT', 'APP_CLOSED', 'PERMISSION', 'GOAL', 'PROMISE', 'NOTE', 'STOPPED', 'ENDED'
] as const;
export type BotLogKind = (typeof BOT_LOG_KINDS)[number];

/** One row of what happened, in words that code wrote. `words` names it, and `note` is its second line. */
export interface BotLogEntry {
  seq: number;
  botId: string;
  at: string;
  kind: BotLogKind;
  taskId?: string;
  repositoryId?: string;
  words: string;
  note?: string;
  /** NOTE: this note was made here. FORGOTTEN: it was taken back here. */
  undo?: BotUndo;
  /** The other ways that a decision weighed. */
  or?: string[];
  /** The person did it themself, so it is no news to them. */
  own?: true;
  /** The person wants it another way, in these words. */
  changed?: { to: string; at: string };
  runId?: string;
  /** Of a turn. */
  steps?: BotStep[];
  shows?: ShownTask[];
  /** Words of strangers came into it, and stand in its session from then on. */
  strangers?: true;
}

/** Words of the bot that no turn holds: what it told by itself, and the answers of turns that were folded. */
export interface BotSaid {
  id: string;
  botId: string;
  /** The order of the message that it stands behind. */
  afterOrder: number;
  at: string;
  text: string;
  runId?: string;
  /** The line of its turn. */
  line?: string;
}

/**
 * What the letter of a short id stands for. A model changes long ids, so every text to it and from it has `t4` or
 * `p1` in their place, while the app stores the real ones.
 */
export const SHORT_KINDS = { t: 'TASK', p: 'PROJECT', n: 'NOTE', q: 'QUESTION', r: 'PROMISE', g: 'GOAL', f: 'FILE' } as const;
export type ShortKind = keyof typeof SHORT_KINDS;
export interface ShortRef {
  kind: ShortKind;
  number: number;
  targetId: string;
  /** When the app gave it to the bot. The same id in words from before that was invented, and means nothing. */
  givenAt: string;
}

/** One led task as a list shows it. */
export interface BotWorkRow {
  taskId: string;
  goalId?: string;
  title: string;
  repositoryId: string;
  use: AgentUse;
  /** Who works in the turn that runs, where the task has another agent, model or effort since that turn began. */
  works?: AgentChoice;
  stage: LeadStage;
  /** Its agent or its reviewer works now. */
  running?: true;
  /** Nobody works on it and no step comes by itself: it was stopped, or its bot heard of its end and left it. */
  idle?: true;
  /** What the agent does, in the words of its chat, or the step that the app takes between two turns. */
  step?: string;
  /** Who reads its change now. */
  reviewer?: AgentChoice;
  /** The bot's open question about it, or the command that waits for a yes. */
  asks?: string;
  since?: string;
  until?: string;
  /** It changes a page of the interface that nobody looked at, or a part of one, by its name. */
  unseen?: true | string;
  /** The pages that the bot saw whole for this change, the newest first, each with the ids of `LOOK_PICTURES`. */
  seen?: Array<{ path: string; pictures: string[] }>;
  /** The last sign of an agent that gives none any more. */
  quietSince?: string;
  /** The id of its change as it is now. */
  change?: string;
  /** The branch that has other changes on the same lines. The agent of the task brings both sides together once the person wants the merge. */
  collides?: string;
  /** What speaks against its merge and is for the person to weigh, or why the Git host holds it. */
  held?: string;
  /** When it became ready to merge. */
  readyAt?: string;
  /** Its branch is not the app's own, so it merges only in the dialog of its task, never with others. */
  alone?: true;
  after?: { taskId: string; title: string };
  /** It is a question that the bot asked agents, one row for all of them. `open`: the chats of those who did not answer yet, `running` of them work now. */
  answers?: { of: number; open: string[]; running: number };
}

export interface BotWork {
  /** What waits for the person. */
  needs: BotWorkRow[];
  now: BotWorkRow[];
  /** What waits for another task. */
  next: BotWorkRow[];
  /** What ended since midnight. */
  today: BotWorkRow[];
  /** The chats in which agents answer, or answered, a question of the bot. They are no work of the person and stand nowhere, until the person writes there. */
  asked: string[];
}

/** One led task with all that happened to it, as its own chat tells it. */
export interface BotLeadStory {
  bot: Pick<Bot, 'id' | 'name' | 'character' | 'taskId'>;
  lead: BotLead;
  /** The oldest first. */
  log: BotLogEntry[];
  /** What the person was asked about it, open or not. */
  questions: BotQuestion[];
}

export type Presence = 'off' | 'working' | 'thinking' | 'asks' | 'listening' | 'resting' | 'here';

export interface BotSummary {
  id: string;
  /** The task that holds its chat. */
  taskId: string;
  name: string;
  character: CharacterId;
  main: boolean;
  state: Bot['state'];
  /** A record of it cannot be read. It is off, and the rest of the person's data is as it was. */
  damaged?: true;
  work: BotWork;
  presence: Presence;
  /** What its own turn does now. */
  doing?: string;
  unread: boolean;
  needs: number;
}

/** What the app knows of the bot's projects and tasks as the person decides what it may do while they are away. */
export interface AwayFacts {
  /** The acts that would change something. The bot has the others without an end already, or they have nothing to do here. */
  acts: BotAct[];
  /** Agents of open tasks that have no reviewer of their own or work in a sandbox, so they only get commands that the person approved before. */
  onlyKnown: AgentRuntimeId[];
  /** Open tasks whose agent asks nobody. */
  fullAccess: number;
  /** Projects in which none of the last commits that the app saw had a check. */
  withoutChecks: string[];
}

/** What a bot's own page shows. */
/** What an agent answered to a question that the bot put to several. */
export interface AgentAnswer {
  /** Its chat. */
  taskId: string;
  use: AgentChoice;
  /** Its first sentence. */
  words: string;
  at: string;
}

export interface BotPage {
  bot: Bot;
  damaged?: true;
  presence: Presence;
  work: BotWork;
  /** The open ones, the oldest first. */
  questions: BotQuestion[];
  /** What it talks through; absent before it began. */
  voice?: AgentExecutionSettings;
  /** What the person allows it now. */
  permission?: BotPermission;
  /** The card that asks for another one, also while one holds (`isCardOpen`). */
  asks?: BotPermission;
  /** The last one ended as nobody was there to end it, and what was done under it. */
  lapsed?: LapsedPermission;
  /** With a card that asks: what a right can do here. */
  away?: AwayFacts;
  /** No browser of the app opens pages on this system. */
  noBrowser?: true;
  goals: BotGoal[];
  promises: BotPromise[];
  /** Its own and those of all bots. */
  rules: BotRule[];
  /** The newest answers of agents. A turn that the app began with them names their chats. */
  answers: AgentAnswer[];
  /** The tasks and projects behind the short ids in its words (`botReferences`). */
  refs: ShortRef[];
}

/** The payload of `bot.updated`: the page reads again what it names. */
export interface BotUpdate {
  botId: string;
  what: 'WORK' | 'QUESTION' | 'PERMISSION' | 'GOAL' | 'NOTE' | 'RULE' | 'PRESENCE';
}
