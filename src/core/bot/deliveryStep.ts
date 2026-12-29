import type { BotLead, LeadFacts } from '../../shared/bot';
import type { MergeBlocker, ReviewState } from '../../shared/botGate';

/** What is known of a change that the bot handed in. What is missing is not known, and then nothing goes out. */
export interface DeliveryFacts {
  deliver: Pick<NonNullable<BotLead['deliver']>, 'through' | 'change'>;
  /** The id of the change as its files are now. */
  change?: string;
  review: ReviewState;
  /** Why nobody but the one who works in the task goes on there now. */
  busy?: 'WORKS' | 'PERSON_WORKS' | 'STOPPED';
  /** The project has a Git host. */
  host: boolean;
  /** Nothing is left to commit, and no merge waits for its end. */
  clean: boolean;
  /** The last commit of the branch, and the one that the app pushed last. */
  head?: string;
  pushed?: string;
  pull?: 'OPEN' | 'DRAFT' | 'OVER';
  done: boolean;
}

/** KEEP: without a Git host the work ends as a commit on its branch. PUSH: opens the pull request too where there is none. */
export type DeliveryStep = 'COMMIT' | 'KEEP' | 'PUSH' | 'MAKE_READY' | 'MERGE';

/**
 * Why no step follows now. READ_AGAIN: the bot did not see this change. STOPPED: the person stopped the task and did not
 * speak to the bot since. OUT: its pull request is open and no merge was wanted. THEIRS: only the person can go on, for
 * the reason in `held`. OVER: the work is merged, kept or closed.
 */
export type DeliveryWait = 'GONE' | 'READ_AGAIN' | 'WORKS' | 'PERSON_WORKS' | 'STOPPED' | 'REVIEW' | 'FINDINGS' | 'ASKS' | 'NOT_NOW' | 'OUT' | 'CHECKS' | 'COLLIDES' | 'THEIRS' | 'OVER';

/** The right that each step takes. */
export const RIGHT_OF: Record<DeliveryStep, 'PUSH' | 'MERGE'> = { COMMIT: 'PUSH', KEEP: 'PUSH', PUSH: 'PUSH', MAKE_READY: 'PUSH', MERGE: 'MERGE' };

/** The first step that is missing between a change and what the bot wants for it. */
export function deliveryStep({ deliver, change, review, busy, host, clean, head, pushed, pull, done }: DeliveryFacts): { step: DeliveryStep } | { waits: DeliveryWait } {
  if (done || pull === 'OVER') return { waits: 'OVER' };
  if (busy) return { waits: busy };
  if (change === undefined || change !== deliver.change) return { waits: 'READ_AGAIN' };
  if (review === 'NEEDED' || review === 'RUNS') return { waits: 'REVIEW' };
  if (review === 'OPEN_FINDINGS') return { waits: 'FINDINGS' };
  if (!clean && (host || !pull)) return { step: 'COMMIT' };
  // What is on a Git host already stays its matter, also where the project lost its address.
  if (!host) return pull ? { waits: 'OUT' } : { step: 'KEEP' };
  if (!head || pushed !== head || !pull) return { step: 'PUSH' };
  if (pull === 'DRAFT') return { step: 'MAKE_READY' };
  return deliver.through === 'MERGE' ? { step: 'MERGE' } : { waits: 'OUT' };
}

/** Reasons that the person's own press on a merge settles: they decide on what they see. */
export const LIFTED_BY_PRESS: readonly MergeBlocker[] = ['NO_PERMISSION', 'REVIEW', 'NOT_SEEN', 'TOUCHES_CHECKS', 'WEAKENS_TESTS'];

/** Reasons that go by themselves: checks end, and somebody who works comes to an end. */
export const PASSES: readonly MergeBlocker[] = ['CHECKS', 'NO_CHECKS', 'BEHIND', 'OPEN_QUESTION', 'REVIEW', 'MOVED', 'NOT_READY'];

/** What the page says of a change that the person can merge, before Git was asked for its files. */
const TO_WEIGH: Partial<Record<MergeBlocker, string>> = { NOT_OURS: 'Its branch is not the app’s own', TOUCHES_CHECKS: 'Can change how the checks run', WEAKENS_TESTS: 'Takes a test away or switches one off', NO_CHECKS: 'No check ran for it' };
export const toWeigh = (blockers: readonly MergeBlocker[]): string | undefined => blockers.map((blocker) => TO_WEIGH[blocker]).find(Boolean);

/** Why the Git host holds a change that nobody but a person can bring on. */
export function heldThere({ status, moved, threads }: NonNullable<LeadFacts['pull']>): string {
  if (status === 'CLOSED_UNMERGED') return 'Closed on the Git host';
  if (moved) return 'Has commits from elsewhere';
  return threads > 0 ? 'Comments are open on the Git host' : 'Rules of the Git host hold it';
}

/** Why the app did not merge, in the words of a row. */
export const HELD_BY: Record<MergeBlocker, string> = {
  NO_PERMISSION: 'You did not allow the merge', NOT_LED: 'Nobody leads it any more', NOT_OURS: 'Its branch is not the app’s own', NOT_READY: 'Its pull request is not ready',
  MOVED: 'Its branch has commits from elsewhere', NO_CHECKS: 'No check ran for it', CHECKS: 'Its checks did not all pass', BEHIND: 'Its base moved', REVIEW: 'Nobody reviewed it', NOT_SEEN: 'Nobody saw its pages',
  PEOPLE: 'Somebody asked for a change', OPEN_QUESTION: 'A question is open', TOUCHES_CHECKS: 'Changes how the checks run', WEAKENS_TESTS: 'Takes a test away or switches one off',
  REFUSED: 'The Git host does not let you merge it'
};
