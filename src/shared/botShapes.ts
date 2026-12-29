import {
  BOT_ACTS, BOT_LIMITS, BOT_LOG_KINDS, BOT_STEP_ACTS, CHARACTERS, STUCK_REASONS,
  type AgentChoice, type BotHabit, type BotUndo, type AgentUse, type AnswerStep, type AskedStep, type Bot, type BotGoal, type BotLead, type BotLogEntry, type BotNews, type BotNote, type BotPermission,
  type BotPromise, type BotQuestion, type BotRef, type BotRule, type BotSaid, type BotSource, type BotStep, type LeadFacts, type Measure, type PreviewAsked, type ShownTask
} from './bot';
import { CHAT_MESSAGE_MAX_LENGTH } from './chat';
import { PREVIEW_RUN_LIMITS, type PreviewRunPart } from './previewRun';
import { PULL_REQUEST_MERGE_METHODS } from './pullRequestActions';
import { amount, byId, either, flag, id, line, list, mark, object, oneOf, optional, time, whole, words, type Shape } from './shape';

/*
 * What a stored record of a bot has to be. The store checks a record before it writes it and after it reads it, so
 * nothing else in the app meets one that is cut or strange.
 */

/** Longer than any command that somebody reads. */
const COMMAND_LENGTH = 12_000;
const ids = list(id, 1_000);
const count = whole(0);

const choice = {
  agent: id, connectionId: optional(id), model: optional(line(200)), modelProvider: optional(line(200)), effort: optional(line(40)), serviceTier: optional(line(40))
};
export const agentChoice: Shape<AgentChoice> = object(choice);
const agentUse: Shape<AgentUse> = object({
  ...choice, access: oneOf('READ', 'ASK', 'REVIEWED', 'FULL'), planFirst: optional(mark), by: oneOf('PERSON', 'WORDS', 'RULE', 'BACKUP', 'BOT', 'DEFAULT'),
  why: line(400), ruleId: optional(id), since: time
});
const source: Shape<BotSource> = either<BotSource, 'kind'>('kind', {
  SAID: object({ kind: oneOf('SAID'), quote: words(400), messageId: id, taskId: id, at: time }),
  WRITTEN: object({ kind: oneOf('WRITTEN'), at: time }),
  IMPORTED: object({ kind: oneOf('IMPORTED'), from: oneOf('Claude', 'Codex'), at: time }),
  NOTICED: object({ kind: oneOf('NOTICED'), at: time })
});
export const measureShape: Shape<Measure> = either<Measure, 'kind'>('kind', {
  PAGE: object({ kind: oneOf('PAGE'), path: line(500) }),
  COUNT: object({ kind: oneOf('COUNT'), words: line(200), in: optional(line(500)) }),
  MAIN: object({ kind: oneOf('MAIN') }),
  ISSUES: object({ kind: oneOf('ISSUES'), label: optional(line(200)) }),
  MERGED: object({ kind: oneOf('MERGED') })
});

/** The states of other records, whose own store checks them. */
const status = line(40) as Shape<never>;
const names = list(line(1_000), 1_000);
const leadFacts: Shape<LeadFacts> = object({
  run: optional(object({
    id, status, files: optional(count), unread: optional(mark), failure: optional(status), startedAt: time, endedAt: optional(time), person: optional(mark),
    step: optional(object({ key: line(200), times: whole(1), since: time, command: flag })), commandsMs: count, stuck: optional(oneOf(...STUCK_REASONS)),
    ranOn: optional(object({ model: choice.model, effort: choice.effort }))
  })),
  crashed: optional(object({ runId: id, times: whole(1) })), asks: ids, approvals: ids, refused: list(words(12_000), 100), halted: optional(oneOf('LIMIT', 'OUT', 'STOPPED')), goesOnAt: optional(time), idle: optional(mark), unsent: optional(id),
  waits: optional(oneOf('OPEN', 'GONE')), answered: optional(mark), look: optional(object({ change: id, full: flag })),
  review: optional(object({ runId: id, status, open: count, change: optional(id) })), unreviewed: optional(id),
  pull: optional(object({
    number: whole(1), status, head: line(200), checks: status, failing: names, redBefore: names, decision: optional(line(200)), threads: count, baseMoved: optional(oneOf('BEHIND', 'CONFLICTS')), pushedAt: optional(time),
    moved: optional(mark), slow: optional(mark), merged: optional(object({ at: time, by: oneOf('APP', 'PERSON', 'OTHER'), name: optional(line(200)) }))
  })),
  change: optional(id), conflicts: ids, phase: status, personAt: optional(time)
});
const news: Shape<BotNews> = either<BotNews, 'kind'>('kind', {
  ENDED: object({ kind: oneOf('ENDED'), taskId: id, at: time }),
  PERMISSION: object({ kind: oneOf('PERMISSION'), id }),
  CLOSED: object({ kind: oneOf('CLOSED'), from: time, to: time, taskIds: ids })
});

export const botShape: Shape<Bot> = object({
  id, main: flag, taskId: id, name: line(24), character: oneOf(...CHARACTERS), template: optional(line(40)), purpose: optional(words(1_000)),
  repositoryIds: optional(ids), state: oneOf('NEW', 'ON', 'OFF'), always: list(oneOf('PREVIEW', 'PUSH'), 2), access: oneOf('ASK', 'REVIEWED'),
  leaves: whole(0, 100), starts: oneOf('ANY', 'READS'), openAtMost: whole(0, 12), reviews: flag,
  tells: oneOf('QUESTIONS_AND_RESULTS', 'QUESTIONS', 'NOTHING'), language: optional(line(35)),
  aliveAt: optional(time), awakeAt: optional(time), awayFrom: optional(time), seen: object({ at: time, main: byId(line(200)) }),
  wake: optional(object({
    messageId: id, at: time, leads: list(object({ taskId: id, facts: leadFacts }), 1_000), promises: list(object({ id, readAt: time }), BOT_LIMITS.openPromises),
    goals: list(id, BOT_LIMITS.goals), news: list(news, 1_000)
  })),
  news: optional(list(news, 1_000)), breakUntil: optional(time), createdAt: time, updatedAt: time
});

export const noteShape: Shape<BotNote> = object({
  id, scope: oneOf('PERSON', 'PROJECT'), repositoryId: optional(id), text: line(240), exceptIn: optional(ids), source,
  state: oneOf('ACTIVE', 'FORGOTTEN', 'REPLACED'), replacedBy: optional(id), forgotten: optional(object({ at: time, quote: optional(words(400)) })),
  givenIn: optional(ids), givenTo: count, strangers: optional(mark), createdAt: time, updatedAt: time
});

export const ruleShape: Shape<BotRule> = object({
  id, botId: optional(id), kind: line(40), repositoryIds: optional(ids), use: agentChoice, backup: list(agentChoice, 3), source,
  state: oneOf('ACTIVE', 'REMOVED', 'REPLACED'), createdAt: time, updatedAt: time
});

export const goalShape: Shape<BotGoal> = object({
  id, botId: id, title: line(100), good: words(1_000), repositoryId: id, looks: oneOf('CHANGES', 'WEEKLY'), then: oneOf('PROPOSE', 'START'), ends: flag,
  measure: optional(measureShape), target: optional(object({ is: oneOf('UNDER', 'OVER'), value: amount })),
  values: list(object({ at: time, value: amount, tip: line(200), by: optional(ids), spread: optional(amount) }), BOT_LIMITS.goalValues), source,
  looking: optional(object({ at: time, tip: line(200) })),
  state: oneOf('PROPOSED', 'ACTIVE', 'PAUSED', 'REACHED', 'ENDED'), pausedBecause: optional(oneOf('PERSON', 'REFUSED_TWICE', 'NO_PROJECT')),
  last: optional(object({ at: time, state: oneOf('GOOD', 'ON_THE_WAY', 'MISSING'), line: line(160), from: oneOf('APP', 'AGENT', 'BOT'), tip: optional(line(200)) })),
  proposal: optional(object({ id, title: line(100), brief: words(12_000), at: time })), refused: count,
  results: list(object({ at: time, line: line(160), taskId: optional(id) }), BOT_LIMITS.goalResults), createdAt: time, updatedAt: time
});

export const leadShape: Shape<BotLead> = object({
  taskId: id, botId: id, goalId: optional(id), afterTaskId: optional(id), state: oneOf('LEADS', 'HANDED_BACK', 'ENDED'), brief: words(12_000), noteIds: ids,
  kind: line(40), use: agentUse, before: list(agentUse, 1_000),
  giving: optional(object({ messageId: id, words: optional(words(12_000)), now: optional(mark), asked: optional(ids) })), startMessageId: id, asked: optional(ids), strangers: optional(mark), seen: optional(leadFacts), told: count, repairs: count,
  cause: optional(object({ check: line(1_000), words: line(1_000), at: time, from: oneOf('TEST_NAME', 'ERROR_LINE', 'CHECK_NAME'), head: optional(line(200)), sent: optional(mark) })), resumed: optional(id), letOn: optional(id),
  ready: optional(object({ change: id, at: time })), unreviewed: optional(object({ change: id, why: words(4_000) })),
  deliver: optional(object({ through: oneOf('PUSH', 'MERGE'), change: id, unseen: optional(line(160)), at: time, read: optional(mark) })),
  looks: list(object({ path: line(500), change: id, at: time, status: count, pictures: list(id, 5) }), BOT_LIMITS.looks),
  borrowed: optional(object({ runId: id, permissionId: optional(id), reviewed: optional(mark) })), allowed: optional(object({ command: words(COMMAND_LENGTH), at: time })), createdAt: time, updatedAt: time
});

export const permissionShape: Shape<BotPermission> = object({
  id, botId: id, acts: list(oneOf(...BOT_ACTS), BOT_ACTS.length), repositoryIds: ids, askedAt: time, givenAt: optional(time), endsAt: optional(time), endedAt: optional(time),
  state: oneOf('ASKED', 'GIVEN', 'REFUSED', 'ENDED', 'TAKEN_BACK'), endedBecause: optional(oneOf('TIME', 'PERSON', 'APP_CLOSED', 'SLEPT', 'BOT_OFF'))
});

const named = object<Extract<BotRef, { id: string }>>({ kind: oneOf('TASK', 'PROJECT'), id });
const runPart: Shape<PreviewRunPart> = object({ name: line(PREVIEW_RUN_LIMITS.name), words: words(PREVIEW_RUN_LIMITS.words), code: optional(mark), facts: list(line(PREVIEW_RUN_LIMITS.fact), 10) });
const answerStep: Shape<AnswerStep> = either<AnswerStep, 'do'>('do', {
  WRITE: object({ do: oneOf('WRITE'), message: words(12_000) }),
  GIVE: object({ do: oneOf('GIVE'), use: agentChoice, handover: words(12_000) }),
  CONTINUE: object({ do: oneOf('CONTINUE') }),
  WAIT: object({ do: oneOf('WAIT') }),
  SIGN_IN: object({ do: oneOf('SIGN_IN'), agent: id }),
  TELL_BOT: object({ do: oneOf('TELL_BOT') })
});

const askedStep: Shape<AskedStep> = object({ taskId: id, act: oneOf(...BOT_ACTS), request: optional(object({ id, command: words(COMMAND_LENGTH) })) });
const previewAsked: Shape<PreviewAsked> = either<PreviewAsked, 'step'>('step', {
  SET_UP: object({ repositoryId: id, step: oneOf('SET_UP'), taskId: optional(id) }),
  START: object({ repositoryId: id, step: oneOf('START'), of: named, tries: optional(line(500)), key: line(200), runs: list(runPart, PREVIEW_RUN_LIMITS.parts), failed: optional(words(1_000)) })
});

export const questionShape: Shape<BotQuestion> = object({
  id, botId: id, taskId: optional(id), waits: ids, kind: oneOf('QUESTION', 'PERMISSION', 'STEP', 'GOAL', 'PROPOSAL', 'BROWSER', 'PREVIEW'), words: words(400),
  answers: list(line(200), 4), proposal: optional(whole(0, 3)), then: optional(list(answerStep, 4)), askedOn: optional(line(200)),
  sides: optional(list(object({ title: line(60), words: line(120) }), 2)), lines: optional(line(300)),
  about: optional(object({ agentAsks: optional(id), crashed: optional(id), permissionId: optional(id), goalId: optional(id), step: optional(askedStep), openTaskIds: optional(list(id, 1_000)), pages: optional(list(object({ of: named, path: line(500) }), BOT_LIMITS.looks)), preview: optional(previewAsked) })),
  laterUntil: optional(time), state: oneOf('OPEN', 'ANSWERED', 'WITHDRAWN'),
  answer: optional(object({ index: optional(whole(0, 3)), words: optional(words(CHAT_MESSAGE_MAX_LENGTH)), at: time, messageId: optional(id) })), createdAt: time, updatedAt: time
});

export const promiseShape: Shape<BotPromise> = object({
  id, botId: id, words: words(200), dueAt: time, afterTaskId: optional(id), every: optional(oneOf('DAY', 'WORKDAY', 'WEEK')),
  watch: optional(object({ repositoryId: id, kind: oneOf('ISSUES', 'PULL_REQUESTS'), since: time })), state: oneOf('OPEN', 'KEPT', 'DROPPED'), createdAt: time, updatedAt: time
});

const pullRequest = object<Extract<BotRef, { number: number }>>({ kind: oneOf('PULL_REQUEST'), repositoryId: id, number: whole(1) });
const ref: Shape<BotRef> = (value, at) => ((value as BotRef | undefined)?.kind === 'PULL_REQUEST' ? pullRequest(value, at) : named(value, at));
const step: Shape<BotStep> = object({
  at: time, act: oneOf(...BOT_STEP_ACTS), state: oneOf('RUNS', 'DONE', 'FAILED'), about: list(ref, 100), agent: optional(agentUse), path: optional(line(4_096)),
  count: optional(count), note: optional(line(160)), call: optional(line(200)), answer: optional(words(1_000))
});

const shownTask: Shape<ShownTask> = object({ taskId: id, claims: optional(list(object({ from: id, words: words(300) }), 3)), lines: optional(object({ path: line(500), change: id, text: words(BOT_LIMITS.linesOfCard) })) });

const habit: Shape<BotHabit> = object({ tells: optional(oneOf('QUESTIONS_AND_RESULTS', 'QUESTIONS', 'NOTHING')), leaves: optional(whole(0, 100)), reviews: optional(flag) });
const undo: Shape<BotUndo> = either<BotUndo, 'kind'>('kind', {
  DECISION: object({ kind: oneOf('DECISION'), id }),
  NOTE: object({ kind: oneOf('NOTE'), id }),
  FORGOTTEN: object({ kind: oneOf('FORGOTTEN'), id }),
  RULE: object({ kind: oneOf('RULE'), id: optional(id), before: ids }),
  HABIT: object({ kind: oneOf('HABIT'), is: habit, before: habit })
});

/** `seq` is the row's own number, which the database gives. */
export const logShape: Shape<Omit<BotLogEntry, 'seq'>> = object({
  botId: id, at: time, kind: oneOf(...BOT_LOG_KINDS), taskId: optional(id), repositoryId: optional(id), words: words(4_000), note: optional(words(4_000)),
  undo: optional(undo), or: optional(list(line(80), 2)), own: optional(mark), changed: optional(object({ to: words(400), at: time })), runId: optional(id),
  steps: optional(list(step, BOT_LIMITS.stepsOfTurn)), shows: optional(list(shownTask, BOT_LIMITS.cardsOfTurn)), strangers: optional(mark)
});

export const saidShape: Shape<BotSaid> = object({
  id, botId: id, afterOrder: count, at: time, text: words(Number.MAX_SAFE_INTEGER), runId: optional(id), line: optional(line(4_000))
});
