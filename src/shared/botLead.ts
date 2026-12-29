import { isTurnUnderWay } from './chat';
import type { BotLead, LeadFacts, LeadStage, StuckReason } from './bot';
import type { TaskSnapshot } from './contracts';
import { CHECKS_START_WITHIN_MS, type MergeBlocker, type ReviewState } from './botGate';

const MINUTE = 60_000;
const since = (from: string, now: string) => Date.parse(now) - Date.parse(from);

/**
 * Why a running turn does not get on: it goes in a circle, gives no sign, or takes far too long. A command may be
 * silent for its time, and a turn that waits for a yes, an answer or a free place is not stuck.
 */
export function isStuck(run: Pick<NonNullable<LeadFacts['run']>, 'status' | 'startedAt' | 'step' | 'commandsMs'>, lastSignAt: string, now: string): StuckReason | false {
  if (!isTurnUnderWay(run.status) || ['QUEUED', 'AWAITING_APPROVAL', 'AWAITING_USER_INPUT'].includes(run.status)) return false;
  const { step } = run;
  const commandMs = step?.command ? since(step.since, now) : 0;
  if (step && step.times >= 5) return 'SAME_STEP';
  if (commandMs >= 60 * MINUTE) return 'LONG_COMMAND';
  if (!step?.command && since(lastSignAt, now) >= 15 * MINUTE) return 'SILENT';
  return since(run.startedAt, now) - run.commandsMs - commandMs >= 90 * MINUTE && 'LONG_TURN';
}

/** Nobody wrote to the agent of this task, and its Preview agent was asked: it exists for the preview. */
export function setsUpPreview({ chats, chatMessages }: Pick<TaskSnapshot, 'chats' | 'chatMessages'>, taskId: string): boolean {
  return chats.some((chat) => chat.taskId === taskId && chat.kind === 'PREVIEW') && !chatMessages.some(({ chatId }) => chatId === taskId);
}

/** The checks that this change made red. None, although some failed: they were red before it. */
export function newlyRed(pull: Pick<NonNullable<LeadFacts['pull']>, 'failing' | 'redBefore'>): string[] {
  return pull.failing.filter((check) => !pull.redBefore.includes(check));
}

/** A canceled or blocked check ends no better than a failed one: somebody has to run it again. */
export function checksFailed(pull: Pick<NonNullable<LeadFacts['pull']>, 'checks'>): boolean {
  return ['FAILING', 'CANCELED', 'BLOCKED'].includes(pull.checks);
}

/** The bot keeps its hands off from the person's words until their turn ended and ten minutes were quiet. */
export function personWorks({ run, personAt }: Pick<LeadFacts, 'run' | 'personAt'>, now: string): boolean {
  if (!personAt) return false;
  if (run?.person && isTurnUnderWay(run.status)) return true;
  const last = run?.person && run.endedAt && run.endedAt > personAt ? run.endedAt : personAt;
  return since(last, now) < 10 * MINUTE;
}

/** The work ended with a fault, and going on once did not help: another turn, or the same message once more. */
export function failedForGood({ run, unsent }: Pick<LeadFacts, 'run' | 'unsent'>, { resumed }: Pick<BotLead, 'resumed'>): boolean {
  if (unsent !== undefined) return resumed === unsent;
  // The app was closed or ended by itself. However often that happens, its agent did nothing wrong.
  if (run?.failure === 'APP_CLOSED') return false;
  // The provider refuses the same words again.
  if (run?.failure === 'BLOCKED') return true;
  return run?.failure !== undefined && resumed !== undefined && resumed !== run.id;
}

/** What only the person can settle. */
const FOR_THE_PERSON: readonly MergeBlocker[] = ['NO_PERMISSION', 'TOUCHES_CHECKS', 'WEAKENS_TESTS', 'NOT_SEEN', 'NOT_OURS'];

/** What the other rules say of the same facts, so that no rule stands here a second time. */
export interface StageRules {
  now: string;
  /** Of `reviewState`; without a change there is none. */
  review?: ReviewState;
  /** Of `mergeBlockers`. */
  blockers: readonly MergeBlocker[];
  /** The app answers approvals by itself (`mayAct` for APPROVE). */
  approves: boolean;
  /** The next turn is on its way, so how the last one ended counts no more. */
  begins?: true;
}

/** Where a led task stands. Every page and every tool reads it here, and the first line that is true counts. */
export function leadStage(facts: LeadFacts, lead: Pick<BotLead, 'resumed' | 'deliver'>, rules: StageRules): LeadStage {
  const { run, pull, review } = facts;
  const { blockers, now } = rules;
  // Until the app read what a turn left, it is not over.
  const turn = run !== undefined && (isTurnUnderWay(run.status) || run.unread);
  const open = pull?.status === 'OPEN_READY' || pull?.status === 'OPEN_DRAFT' ? pull : undefined;

  if (pull?.status === 'MERGED') return 'MERGED';
  if (facts.phase === 'DONE' || facts.phase === 'ARCHIVED' || facts.answered) return 'DONE';
  if (facts.waits) return 'WAITS_FOR_TASK';
  if (facts.asks.length > 0) return 'ASKS';
  if (facts.approvals.length > 0 && !rules.approves) return 'NEEDS_APPROVAL';
  if (personWorks(facts, now)) return 'PERSON_WORKS';
  if (review?.status === 'RUNNING') return 'REVIEWS';
  if (turn) return run.stuck ? 'STUCK' : 'WORKS';
  if (rules.begins) return 'WORKS';
  if (facts.crashed) return 'STUCK';
  if (facts.halted) return facts.halted;
  if (run?.failure === 'STOPPED' || facts.phase === 'CANCELED') return 'STOPPED';
  if (failedForGood(facts, lead)) return 'FAILED';
  if (open && checksFailed(open)) return 'CHECKS_FAILED';
  if (open && ['PENDING', 'STALE', 'UNKNOWN'].includes(open.checks)) return 'CHECKS_RUN';
  if (rules.review === 'OPEN_FINDINGS' || (open && open.decision === 'CHANGES_REQUESTED')) return 'SENT_BACK';
  // Somebody closed it without a merge, and nothing opens it again by itself.
  if (pull?.status === 'CLOSED_UNMERGED') return 'HELD';
  if (open) {
    const noneCame = open.pushedAt !== undefined && since(open.pushedAt, now) >= CHECKS_START_WITHIN_MS;
    // While its checks are still to come, the rules of the Git host hold every merge.
    if (open.moved || (blockers.includes('REFUSED') && (noneCame || !blockers.includes('NO_CHECKS'))) || (blockers.includes('PEOPLE') && open.threads > 0)) return 'HELD';
    // A base that moved comes in with the person's press. Where nothing else is in the way, the app brings it in by its right.
    const left = blockers.filter((blocker) => blocker !== 'BEHIND' || !open.baseMoved);
    if (left.length > 0 && left.every((blocker) => FOR_THE_PERSON.includes(blocker) || (blocker === 'NO_CHECKS' && noneCame))) return 'CAN_MERGE';
    return 'WORKS';
  }
  const reviewed = rules.review === 'PASSED' || rules.review === 'NOT_NEEDED';
  return reviewed && facts.change !== undefined && lead.deliver?.change === facts.change ? 'READY' : 'WORKS';
}
