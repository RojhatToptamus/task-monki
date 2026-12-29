import type { Access, AgentChoice, Bot, BotAct, BotGoal, BotLeadStory, BotLogEntry, BotNote, BotPage, BotRule, BotSaid, BotSummary, Measure } from '../../bot';
import { BOT_ACTS, CHARACTERS } from '../../bot';
import type { AgentFacts } from '../../botAgents';
import { agentChoice, measureShape } from '../../botShapes';
import type { TemplateChoices } from '../../botTemplates';
import { CHAT_MESSAGE_MAX_LENGTH } from '../../chat';
import { PULL_REQUEST_MERGE_METHODS, type PullRequestMergeMethod } from '../../pullRequestActions';
import { amount, flag, id, line, list, mark, object, oneOf, optional, time, whole, words, type Shape } from '../../shape';
import { command, none, query } from './spec';

/** What the person can change of a bot. `state`: on or off. */
export type UpdateBotRequest = { botId: string; state?: 'ON' | 'OFF' } &
  Partial<Pick<Bot, 'name' | 'character' | 'purpose' | 'always' | 'access' | 'leaves' | 'reviews' | 'tells'>> &
  /** `null`: all projects. */
  { repositoryIds?: string[] | null };
export interface BeginBotRequest { botId: string; repositoryIds?: string[]; noteIds: string[] }
export interface CreateBotRequest extends TemplateChoices { name: string; character: Bot['character']; purpose: string; template?: string; repositoryIds?: string[] }
export interface SaveBotRuleRequest { id?: string; botId?: string; kind: string; repositoryIds?: string[]; use: AgentChoice; backup: AgentChoice[] }
export interface ChooseTaskAgentRequest { taskId: string; use: AgentChoice; access?: Access; planFirst?: true; /** Stops the running turn first. */ now?: true }
export interface AnswerBotQuestionRequest { id: string; index?: number; /** Of the question about the open tasks: those that the bot gets. */ taskIds?: string[]; words?: string; }
/** `opens`: the task in whose preview the person goes on after this answer. */
export interface BotAnswerResult { opens?: string }
export interface GiveBotPermissionRequest { id: string; acts: BotAct[]; repositoryIds: string[]; endsAt: string }
export interface SaveBotNoteRequest { id?: string; scope: BotNote['scope']; repositoryId?: string; text: string; exceptIn?: string[] }
export interface SaveBotGoalRequest {
  id?: string; botId: string; title: string; good: string; repositoryId: string; looks: BotGoal['looks']; then: BotGoal['then']; ends: boolean;
  measure?: Measure; target?: BotGoal['target'];
}

/** What a bot can take over from the notes that an agent kept before. */
export interface BotImport {
  notes: Array<{ id: string; from: 'Claude' | 'Codex'; text: string; scope: BotNote['scope']; repositoryId?: string; at: string; chosen: boolean }>;
  /** Left out, because they give a permission. */
  skipped: number;
}
/** The open tasks whose agent knows a changed note now, and those whose agent hears of it with its next turn. */
export interface NoteSpread { has: string[]; gets: string[] }
export interface BotFindings {
  said: Array<{ botId: string; messageId?: string; at: string; text: string }>;
  notes: BotNote[];
  files: Array<{ repositoryId: string; path: string }>;
}

/** An input whose every field is checked. */
const input = <T>(shape: Shape<T>) => (value: unknown): T => shape(value, 'the request');
const ofBot = input(object<{ botId: string }>({ botId: id }));
const ofId = input(object<{ id: string }>({ id }));
const projects = list(id, 1_000);
/** A right comes only from the page of this computer, so a window on another one cannot give it. */
const needsScreen = () => true;

/**
 * The bots of the person: their pages and every press on them. They are this computer's owner's alone, so no hub and
 * no server sees one. A bot's tools never call an operation.
 */
export const BOTS_OPERATIONS = {
  /** Nothing where the host has no bots, as on a person's own server. */
  listBots: query<void, BotSummary[] | undefined>({ parse: none, fromStores: true }),
  getBot: query<{ botId: string }, BotPage | undefined>({ parse: ofBot, fromStores: true }),
  /** A hundred rows, the newest first, before the row with the number `before`. */
  getBotLog: query<{ botId: string; before?: number }, BotLogEntry[]>({ parse: input(object({ botId: id, before: optional(whole(1)) })), fromStores: true }),
  /** Words of a bot that no turn holds, a page of them in their order, before the message with the order `before`. */
  listBotSaid: query<{ botId: string; before?: number }, BotSaid[]>({ parse: input(object({ botId: id, before: optional(whole(0)) })), fromStores: true }),
  /** Nothing for a task that no bot ever led. */
  getBotLead: query<{ taskId: string }, BotLeadStory | undefined>({ parse: input(object({ taskId: id })), fromStores: true }),
  listBotNotes: query<{ forgotten?: true }, BotNote[]>({ parse: input(object({ forgotten: optional(mark) })), fromStores: true }),
  readBotImport: query<void, BotImport>({ parse: none }),
  readBotAgents: query<void, AgentFacts[]>({ parse: none }),
  /** How many percent of the tokens of the last seven days its own turns used; nothing where none were used. */
  readBotUsage: query<{ botId: string }, { percent?: number }>({ parse: ofBot, fromStores: true }),
  findInBots: query<{ words: string }, BotFindings>({ parse: input(object({ words: line(400) })) }),
  /** One picture of a page that the bot saw (`BotWorkRow.seen`). */
  readBotLook: query<{ taskId: string; picture: string }, { bytes: ArrayBuffer }>({ parse: input(object({ taskId: id, picture: id })) }),

  /** Get started. */
  beginBot: command<BeginBotRequest, void>({ parse: input(object({ botId: id, repositoryIds: optional(projects), noteIds: projects })) }),
  createBot: command<CreateBotRequest, { botId: string }>({
    parse: input(object({ name: line(24), character: oneOf(...CHARACTERS), purpose: words(1_000), template: optional(line(40)), repositoryIds: optional(projects), openAtMost: optional(whole(0, 12)), every: optional(oneOf('DAY', 'WORKDAY', 'WEEK')) }))
  }),
  updateBot: command<UpdateBotRequest, void>({
    needsScreen,
    parse: input(object<UpdateBotRequest>({
      botId: id, state: optional(oneOf('ON', 'OFF')), name: optional(line(24)), character: optional(oneOf(...CHARACTERS)), purpose: optional(words(1_000)),
      repositoryIds: optional((value, at) => (value === null ? null : projects(value, at))), always: optional(list(oneOf('PREVIEW', 'PUSH'), 2)),
      access: optional(oneOf('ASK', 'REVIEWED')), leaves: optional(whole(0, 100)), reviews: optional(flag), tells: optional(oneOf('QUESTIONS_AND_RESULTS', 'QUESTIONS', 'NOTHING'))
    }))
  }),
  deleteBot: command<{ botId: string }, void>({ parse: ofBot }),
  /** Ends the rights first, then every turn, and names the tasks whose agent does not stop. */
  stopAll: command<{ botId: string }, { working: string[] }>({ parse: ofBot }),
  /** Lets the tasks go on that were stopped: all of a bot, or the named ones. */
  continueStopped: command<{ botId: string; taskIds?: string[] }, void>({ parse: input(object({ botId: id, taskIds: optional(list(id, 100)) })) }),
  /** Passes the day's cap of wakes once. */
  goOnNow: command<{ botId: string }, void>({ parse: ofBot }),

  saveBotRule: command<SaveBotRuleRequest, BotRule>({
    needsScreen,
    parse: input(object({ id: optional(id), botId: optional(id), kind: line(40), repositoryIds: optional(projects), use: agentChoice, backup: list(agentChoice, 3) }))
  }),
  removeBotRule: command<{ id: string }, void>({ parse: ofId }),
  /** The person's choice for one task, which no bot changes. */
  chooseTaskAgent: command<ChooseTaskAgentRequest, void>({
    needsScreen,
    parse: input(object({ taskId: id, use: agentChoice, access: optional(oneOf('READ', 'ASK', 'REVIEWED', 'FULL')), planFirst: optional(mark), now: optional(mark) }))
  }),
  /** Gives a task to a bot, or takes it back where none is named. */
  leadTask: command<{ taskId: string; botId?: string }, void>({ parse: input(object({ taskId: id, botId: optional(id) })) }),

  /** What the answer does, code does in the same call. The same answer a second time changes nothing. */
  answerBotQuestion: command<AnswerBotQuestionRequest, BotAnswerResult>({
    needsScreen, parse: input(object({ id, index: optional(whole(0, 3)), taskIds: optional(list(id, 1_000)), words: optional(words(CHAT_MESSAGE_MAX_LENGTH)) }))
  }),
  putOffQuestion: command<{ id: string; until: string }, void>({ parse: input(object({ id, until: time })) }),
  /** Makes the person's words "Not that, but this" of a decision that the bot made. */
  changeBotDecision: command<{ seq: number; to: string }, void>({ parse: input(object({ seq: whole(1), to: words(400) })) }),

  /** Takes back a rule or a habit that a bot kept in a turn, by its entry in the log. */
  undoBotChange: command<{ seq: number }, void>({ needsScreen, parse: input(object({ seq: whole(1) })) }),

  /** Makes the card that asks what the bot may do while the person is away. */
  askForAway: command<{ botId: string }, void>({ parse: ofBot }),
  giveBotPermission: command<GiveBotPermissionRequest, void>({
    needsScreen, parse: input(object({ id, acts: list(oneOf(...BOT_ACTS), BOT_ACTS.length), repositoryIds: projects, endsAt: time }))
  }),
  takeBackBotPermission: command<{ id: string }, void>({ parse: ofId }),
  /** Lets an agent run once what was refused while nobody was there. */
  allowRefused: command<{ taskId: string; command: string }, void>({ needsScreen, parse: input(object({ taskId: id, command: words(12_000) })) }),
  /** Opens a page of a task as its files are now, in the person's browser. `waits`: its preview needs a step of theirs first, on the task's page. */
  tryTask: command<{ taskId: string; path?: string }, { url: string; opened: boolean } | { asks: true } | { waits: true }>({ needsScreen, parse: input(object({ taskId: id, path: optional(line(500)) })) }),
  /** Merges one after the other, and stops at the first that does not pass. */
  mergeReady: command<{ taskIds: string[]; method: PullRequestMergeMethod }, void>({
    needsScreen, parse: input(object({ taskIds: list(id, 100), method: oneOf(...PULL_REQUEST_MERGE_METHODS) }))
  }),

  saveBotNote: command<SaveBotNoteRequest, NoteSpread>({
    parse: input(object({ id: optional(id), scope: oneOf('PERSON', 'PROJECT'), repositoryId: optional(id), text: line(240), exceptIn: optional(projects) }))
  }),
  forgetBotNote: command<{ id: string }, NoteSpread>({ parse: ofId }),
  restoreBotNote: command<{ id: string }, void>({ parse: ofId }),
  /** Takes over notes of `readBotImport` that the person chose. */
  bringBotNotes: command<{ noteIds: string[] }, void>({ parse: input(object({ noteIds: projects })) }),

  saveBotGoal: command<SaveBotGoalRequest, BotGoal>({
    needsScreen,
    parse: input(object({
      id: optional(id), botId: id, title: line(100), good: words(1_000), repositoryId: id, looks: oneOf('CHANGES', 'WEEKLY'), then: oneOf('PROPOSE', 'START'), ends: flag,
      measure: optional(measureShape), target: optional(object({ is: oneOf('UNDER', 'OVER'), value: amount }))
    }))
  }),
  updateBotGoal: command<{ id: string; state: Exclude<BotGoal['state'], 'PROPOSED'> }, void>({ parse: input(object({ id, state: oneOf('ACTIVE', 'PAUSED', 'REACHED', 'ENDED') })) }),
  answerBotProposal: command<{ goalId: string; proposalId: string; start: boolean }, void>({ parse: input(object({ goalId: id, proposalId: id, start: flag })) }),
  dropBotPromise: command<{ id: string }, void>({ parse: ofId })
} as const;
