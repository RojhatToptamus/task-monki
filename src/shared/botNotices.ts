import { isTurnUnderWay, type ChatMessage } from './chat';
import type { Bot, BotLead, LeadFacts } from './bot';
import type { RunRecord } from './contracts';
import { checksFailed, failedForGood, newlyRed } from './botLead';
import type { ReviewState } from './botGate';

/** After so many refusals in one turn the app stops it: its agent tries the same in other words. */
export const REFUSALS_AT_MOST = 10;

/** What a change of a led task's facts tells its bot. `about`: the question, the check or the file that it is about. */
export interface LeadNotice {
  kind:
    | 'NO_CHANGE' | 'NOT_READ' | 'NO_REVIEW_NEEDED' | 'NO_REVIEWER' | 'REFUSED' | 'FAULT' | 'STUCK' | 'IDLE' | 'AGENT_OUT' | 'REVIEW_PASSED' | 'REVIEW_FOUND' | 'QUESTION'
    | 'NOT_AS_ASKED' | 'CHECKS' | 'CHECKS_SLOW' | 'RED_BEFORE' | 'GREEN' | 'PEOPLE' | 'COLLISION' | 'WAITED_FOR_NOTHING';
  about?: string;
}

/**
 * What needs the bot's judgment since it was told last. Code settles the rest: a review that is due, a check that
 * failed the first time, a limit. What the person did themself is no news either. The same facts give nothing twice.
 */
export function noticesBetween(seen: LeadFacts | undefined, facts: LeadFacts, lead: Pick<BotLead, 'resumed' | 'deliver' | 'repairs' | 'cause' | 'use'>, review?: ReviewState): LeadNotice[] {
  const notices: LeadNotice[] = [];
  const add = (holds: boolean | undefined, kind: LeadNotice['kind'], about?: string) => {
    if (holds) notices.push({ kind, ...(about === undefined ? {} : { about }) });
  };
  const { run, pull } = facts;
  const fresh = (now: readonly string[], before: readonly string[] = []) => now.filter((entry) => !before.includes(entry));
  const read = facts.change !== undefined && lead.deliver?.change === facts.change;

  const sameRun = run && seen?.run?.id === run.id ? seen.run : undefined;
  add(facts.unsent !== undefined && facts.unsent !== seen?.unsent && failedForGood(facts, lead), 'FAULT', facts.unsent);
  if (run && facts.unsent === undefined && !isTurnUnderWay(run.status) && !(sameRun && !isTurnUnderWay(sameRun.status) && sameRun.unread === run.unread)) {
    if (run.unread) add(true, 'NOT_READ', run.id);
    else if (run.failure === 'STOPPED') add(facts.refused.length >= REFUSALS_AT_MOST, 'REFUSED', run.id);
    // Nobody goes on by themself in a turn of the person.
    else if (run.failure) add(!facts.halted && !facts.crashed && (run.person || failedForGood(facts, lead)), 'FAULT', run.id);
    else if (facts.refused.length > 0) add(true, 'REFUSED', run.id);
    // What nobody counted is not nothing. Where a change is there, its review tells the rest.
    else if (run.files === undefined && review !== 'NEEDED') add(true, 'NOT_READ', run.id);
    else if (run.files === 0) add(true, 'NO_CHANGE', run.id);
    else add(review === 'NOT_NEEDED', 'NO_REVIEW_NEEDED', run.id);
  }
  add(run?.stuck && !sameRun?.stuck, 'STUCK', run?.id);
  // It was told how the turn ended, and nothing came of it.
  add(facts.idle && sameRun && !isTurnUnderWay(sameRun.status) && !seen?.idle, 'IDLE', run?.id);
  const { ranOn } = run ?? {};
  add(ranOn && !isTurnUnderWay(run!.status) && JSON.stringify(ranOn) !== JSON.stringify(seen?.run?.ranOn), 'NOT_AS_ASKED', run?.id);
  // At a limit whose end is known it goes on by itself, and what the person chose is theirs to change.
  add(facts.halted && facts.halted !== 'STOPPED' && !facts.goesOnAt && lead.use.by !== 'PERSON' && lead.use.by !== 'WORDS' && !(seen?.halted && !seen.goesOnAt && sameRun), 'AGENT_OUT', run?.id);
  add(facts.unreviewed !== undefined && facts.unreviewed !== seen?.unreviewed, 'NO_REVIEWER', facts.unreviewed);
  for (const question of fresh(facts.asks, seen?.asks)) add(true, 'QUESTION', question);

  const verdict = facts.review;
  const newVerdict = verdict && (seen?.review?.runId !== verdict.runId || seen.review.status !== verdict.status || seen.review.open !== verdict.open);
  add(newVerdict && review === 'PASSED' && !read, 'REVIEW_PASSED', verdict?.runId);
  add(newVerdict && review === 'OPEN_FINDINGS', 'REVIEW_FOUND', verdict?.runId);

  if (pull) {
    const before = seen?.pull?.head === pull.head ? seen.pull : undefined;
    if (checksFailed(pull) && !(before && checksFailed(before))) {
      const brokeNothing = pull.failing.length > 0 && newlyRed(pull).length === 0;
      add(brokeNothing, 'RED_BEFORE', pull.head);
      // Without a name there is nothing to repair: the checks were canceled, or wait for somebody on the Git host.
      add(!brokeNothing && (pull.failing.length === 0 || (lead.repairs >= 2 && !(lead.cause?.head === pull.head && lead.cause.sent))), 'CHECKS', pull.head);
    }
    add(pull.slow && !before?.slow, 'CHECKS_SLOW', pull.head);
    add(pull.checks === 'PASSING' && before?.checks !== 'PASSING' && !read, 'GREEN', pull.head);
    add(pull.decision === 'CHANGES_REQUESTED' && seen?.pull?.decision !== 'CHANGES_REQUESTED', 'PEOPLE');
  }
  for (const task of fresh(facts.conflicts, seen?.conflicts)) add(true, 'COLLISION', task);
  add(facts.waits === 'GONE' && seen?.waits !== 'GONE', 'WAITED_FOR_NOTHING');
  return notices;
}

/** A turn of the bot that the app started. */
export interface PastWake {
  at: string;
  ended: 'COMPLETED' | 'FAILED';
  taskIds: string[];
}

/** The wakes of a bot that ended, as its chat holds them. An answer that is written again tells nothing new. */
export function pastWakes({ chatMessages, runs }: {
  chatMessages: ReadonlyArray<Pick<ChatMessage, 'chatId' | 'wake' | 'runId'>>; runs: ReadonlyArray<Pick<RunRecord, 'id' | 'chatId' | 'status' | 'endedAt'>>;
}, { taskId }: Pick<Bot, 'taskId'>): PastWake[] {
  const own = new Map(runs.filter(({ chatId }) => chatId === taskId).map((run) => [run.id, run]));
  return chatMessages.flatMap(({ chatId, wake, runId }) => {
    const run = chatId === taskId && wake && !wake.rewrites && runId ? own.get(runId) : undefined;
    return run?.endedAt ? [{ at: run.endedAt, ended: run.status === 'COMPLETED' ? 'COMPLETED' as const : 'FAILED' as const, taskIds: wake!.taskIds }] : [];
  });
}

const DAY = 24 * 60 * 60_000;
const MINUTES_AFTER_FAILURES = [1, 5, 15, 45, 60];

/**
 * Whether the app may wake the bot for these tasks now. A wake that failed costs none of the day's, but the next one
 * waits longer after each. One task gets a third of them, so that a noisy one leaves the others theirs.
 */
export function mayWake(past: readonly PastWake[], taskIds: readonly string[], permission: boolean, now: string): 'NOW' | { notBefore: string; why: 'CAP' | 'TASK' | 'FAILED' } {
  const time = Date.parse(now);
  const recent = past.filter(({ at }) => time - Date.parse(at) < DAY).sort((left, right) => left.at.localeCompare(right.at));
  let failures = 0;
  while (recent.at(-1 - failures)?.ended === 'FAILED') failures += 1;
  if (failures > 0) {
    const next = Date.parse(recent.at(-1)!.at) + MINUTES_AFTER_FAILURES[Math.min(failures, MINUTES_AFTER_FAILURES.length) - 1]! * 60_000;
    if (time < next) return { notBefore: new Date(next).toISOString(), why: 'FAILED' };
  }
  const most = permission ? 80 : 30;
  const completed = recent.filter(({ ended }) => ended === 'COMPLETED');
  /** When so many of these wakes are a day old that one more fits. */
  const free = (wakes: readonly PastWake[], limit: number) => (wakes.length < limit ? undefined : Date.parse(wakes[wakes.length - limit]!.at) + DAY);
  const all = free(completed, most);
  if (all) return { notBefore: new Date(all).toISOString(), why: 'CAP' };
  const ofTasks = taskIds.map((taskId) => free(completed.filter((wake) => wake.taskIds.includes(taskId)), Math.ceil(most / 3)));
  const blocked = ofTasks.filter((at) => at !== undefined);
  return blocked.length > 0 && blocked.length === ofTasks.length ? { notBefore: new Date(Math.min(...blocked)).toISOString(), why: 'TASK' } : 'NOW';
}
