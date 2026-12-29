import type { AgentReviewGateStatus } from './agentReviewFindings';
import type { Bot, BotLead, BotPermission } from './bot';
import { mayAct } from './botRights';
import type { PullRequestMergeMethod } from './pullRequestActions';

/** One file of a change, against its base. */
export interface ChangedFile {
  path: string;
  deleted?: true;
  added: string[];
  /** Of a `package.json`: whether its `scripts` are other ones. */
  scriptsChanged?: boolean;
}

/** A change by its id, which stays the same while only the base moves. */
export interface Change {
  id: string;
  files: ChangedFile[];
}

/** Files that steer agents or machines read like documents and are none. A `.txt` can be either, as `requirements.txt` is. */
const STEERS = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|SKILL)\.md$|(?:^|\/)\.(?:claude|codex|cursor|github)\//iu;

export function isDocument(path: string): boolean {
  return !STEERS.test(path) && /\.(?:md|rst|adoc)$|(?:^|\/)(?:LICENSE|NOTICE|CHANGELOG)(?:\.txt)?$/iu.test(path);
}

export function isTestFile(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.|_test\.[^/]*$|(?:^|\/)test_[^/]*$/iu.test(path);
}

/** Whether somebody has to look at the pages. A look too many costs little, a missing one shows a broken page. */
export function touchesInterface(files: readonly ChangedFile[]): boolean {
  return files.some(({ path }) => !isTestFile(path) &&
    /\.(?:css|scss|sass|less|tsx|jsx|vue|svelte|astro|html|hbs|ejs|erb|svg|png|jpe?g|gif|webp|avif|ico)$/iu.test(path));
}

const RUNS_CHECKS = /^(?:\.github|\.gitlab|\.circleci|\.buildkite)\/|^(?:\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$|(?:^|\/)CODEOWNERS$/u;
const TEST_OFF = /\.skip\(|\.only\(|\bxit\(|\bxdescribe\(|@Ignore\b|@Disabled\b|#\[ignore\b|pytest\.mark\.skip|\bt\.Skip\(/u;

export type ReviewState = 'NOT_NEEDED' | 'NEEDED' | 'RUNS' | 'PASSED' | 'OPEN_FINDINGS';

/** What a review found out. `change`: the id of what it read; `open`: its blockers and majors that still count. */
export interface ReviewReading {
  change?: string;
  status: AgentReviewGateStatus;
  open: number;
}

/**
 * Whether this change needs a review. `mergesItself`: the app would merge it without the person's press, and no change
 * but documents goes in like that unread. `read`: the person read all of it, and that counts as one.
 */
export function reviewState(change: { id: string; files: ReadonlyArray<{ path: string }> }, bot: Pick<Bot, 'reviews'>, mergesItself: boolean, review?: ReviewReading, read = false): ReviewState {
  if (review && review.change === change.id) {
    if (review.status === 'RUNNING') return 'RUNS';
    if (review.status === 'PASSED' || review.status === 'NEEDS_CHANGES') return review.status === 'PASSED' && review.open === 0 ? 'PASSED' : 'OPEN_FINDINGS';
  }
  if (read || (change.files.length > 0 && change.files.every(({ path }) => isDocument(path)))) return 'NOT_NEEDED';
  return bot.reviews || mergesItself ? 'NEEDED' : 'NOT_NEEDED';
}

/** Whether the person read all of this change themself. */
export const isRead = (lead: Pick<BotLead, 'deliver'> | undefined, change: string): boolean => lead?.deliver?.read === true && lead.deliver.change === change;

/** What stands between a change and its merge, in the order in which it is said. */
export const MERGE_BLOCKERS = [
  'NO_PERMISSION', 'NOT_LED', 'NOT_OURS', 'NOT_READY', 'MOVED', 'NO_CHECKS', 'CHECKS', 'BEHIND', 'REVIEW', 'NOT_SEEN',
  'PEOPLE', 'OPEN_QUESTION', 'TOUCHES_CHECKS', 'WEAKENS_TESTS', 'REFUSED'
] as const;
export type MergeBlocker = (typeof MERGE_BLOCKERS)[number];

/** What the gate looks at. What is missing is not known, and what is not known blocks. */
export interface GateFacts {
  now: string;
  repositoryId: string;
  bot?: Bot;
  permission?: BotPermission;
  lead?: BotLead;
  change?: Change;
  review?: ReviewReading;
  pull?: {
    head: string;
    /** From the task's own worktree, in the person's own repository. */
    ours: boolean;
    open: boolean;
    draft: boolean;
    /** Its head contains the newest base. */
    hasBase?: boolean;
    /** What the platform offers this account; none where it refuses. */
    methods?: PullRequestMergeMethod[];
    askedForChange?: boolean;
    openThreads?: number;
  };
  /** The commit that the app pushed last. */
  pushed?: { head: string; at: string };
  /** The checks of one commit, by how they ended. */
  checks?: { head: string; passed: number; failed: number; waiting: number; canceled: number };
  /** A question of the bot or the agent, a waiting message or a turn. */
  busy?: boolean;
}

/** Many projects start no check for documents. After this time none is coming. */
export const CHECKS_START_WITHIN_MS = 5 * 60_000;

export function mergeBlockers(facts: GateFacts): MergeBlocker[] {
  const { bot, permission, lead, change, pull, pushed, checks, now } = facts;
  const permitted = mayAct(bot, permission, 'MERGE', facts.repositoryId, now);
  const documents = change !== undefined && change.files.length > 0 && change.files.every(({ path }) => isDocument(path));
  const checked = checks && pull && checks.head === pull.head ? checks : undefined;
  const noneComing = documents && checked && pushed && Date.parse(now) - Date.parse(pushed.at) >= CHECKS_START_WITHIN_MS &&
    checked.passed + checked.failed + checked.waiting + checked.canceled === 0;
  const review = change && bot && reviewState(change, bot, permitted && lead?.deliver?.through === 'MERGE', facts.review, isRead(lead, change.id));
  const deliver = lead?.deliver;
  const seen = change && (!touchesInterface(change.files) || (deliver?.change === change.id && !deliver.unseen && lead && seenWhole(lead, change.id)));

  const open: Record<MergeBlocker, boolean | undefined> = {
    NO_PERMISSION: permitted,
    NOT_LED: bot?.state === 'ON' && lead?.state === 'LEADS' && lead.botId === bot.id,
    NOT_OURS: pull?.ours,
    NOT_READY: pull && pull.open && !pull.draft,
    MOVED: pull && pushed && change && pull.head === pushed.head && deliver?.change === change.id,
    NO_CHECKS: checked && (checked.passed > 0 || noneComing),
    CHECKS: checked && checked.failed + checked.waiting + checked.canceled === 0,
    BEHIND: pull?.hasBase,
    REVIEW: review === 'PASSED' || review === 'NOT_NEEDED',
    NOT_SEEN: seen,
    PEOPLE: pull?.askedForChange === false && pull.openThreads === 0,
    OPEN_QUESTION: facts.busy === false,
    TOUCHES_CHECKS: change && !change.files.some(({ path, scriptsChanged }) =>
      RUNS_CHECKS.test(path) || (/(?:^|\/)package\.json$/u.test(path) && scriptsChanged !== false)),
    WEAKENS_TESTS: change && !change.files.some(({ path, deleted, added }) =>
      (deleted && isTestFile(path)) || (!isDocument(path) && added.some((text) => TEST_OFF.test(text)))),
    REFUSED: pull?.methods && pull.methods.length > 0
  };
  return MERGE_BLOCKERS.filter((blocker) => open[blocker] !== true);
}

/** Whether a page of the change was seen in all four pictures, for the change as it is. */
export function seenWhole(lead: Pick<BotLead, 'looks'>, change: string): boolean {
  return lead.looks.some((look) => isSeen(look, change));
}

export function isSeen(look: BotLead['looks'][number], change: string): boolean {
  return look.change === change && look.status < 400 && look.pictures.length >= 4;
}
