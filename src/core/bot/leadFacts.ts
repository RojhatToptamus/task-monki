import { createHash } from 'node:crypto';
import { isImplementationRunMode, type AgentItemRecord } from '../../shared/agent';
import { effectiveReviewGateStatus, isBlockingFinding, openReviewFindings } from '../../shared/agentReviewFindings';
import type { Bot, BotLead, BotPermission, LeadFacts, LeadStage } from '../../shared/bot';
import { ranOtherwise } from '../../shared/botAgents';
import { isRead, mergeBlockers, reviewState, seenWhole, type Change, type ChangedFile, type GateFacts, type MergeBlocker, type ReviewReading, type ReviewState } from '../../shared/botGate';
import { backSince } from '../../shared/botAlive';
import { isStuck, leadStage } from '../../shared/botLead';
import { mayAct } from '../../shared/botRights';
import { isPersonsWord, isTurnUnderWay } from '../../shared/chat';
import type { RunRecord, TaskSnapshot } from '../../shared/contracts';
import { diffLineCode, inspectGitDiffEvidence } from '../../shared/diffEvidence';
import { baseMovedReason, rulesHoldMerge } from '../../shared/pullRequestActions';
import { APP_CRASHED_REASON, turnFailure } from '../../shared/turnFailure';
import type { ApplicationPersistence } from '../storage/sqlite/ApplicationPersistence';

/** After this time without an end somebody has to look at the checks. */
const CHECKS_SLOW_MS = 2 * 60 * 60_000;
/** A task on which nobody works for this time was forgotten. */
const IDLE_MS = 60 * 60_000;
/** A Git host shows a push after this time at the latest. */
const SHOWN_WITHIN_MS = 2 * 60_000;
/** Changes whose files are kept in memory: as many as all bots can lead, and some that just ended. */
const KEPT_CHANGES = 100;
/** After so many turns in a row during which the app ended without a quit, one of them may be the reason. */
const CRASHES = 2;
import { refusedIn } from './refusedCommands';

/** The store has its newest records first, so of two with the same time the first one counts. */
const newest = <T>(records: readonly T[], at: (record: T) => string | undefined): T | undefined =>
  records.reduce<T | undefined>((last, record) => (!last || (at(record) ?? '') > (at(last) ?? '') ? record : last), undefined);

/** The records of one task, and what belongs to its last turn. */
function recordsOf(all: TaskSnapshot, taskId: string) {
  const ofTask = <T extends { taskId: string }>(records: readonly T[]) => records.filter((record) => record.taskId === taskId);
  const runs = ofTask(all.runs).filter((run) => run.chatId === taskId && run.mode !== 'SUBAGENT' && run.mode !== 'COMPACTION');
  return {
    task: all.tasks.find(({ id }) => id === taskId),
    chat: all.chats.find(({ id }) => id === taskId),
    run: newest(runs, (run) => run.startedAt),
    messages: ofTask(all.chatMessages).filter((message) => message.chatId === taskId && !message.setAside),
    pull: newest(ofTask(all.pullRequests).filter(({ number }) => number !== undefined), ({ observedAt }) => observedAt),
    checks: newest(ofTask(all.ciRollups), ({ observedAt }) => observedAt),
    people: newest(ofTask(all.reviewRollups), ({ observedAt }) => observedAt),
    merge: newest(ofTask(all.mergeSnapshots), ({ observedAt }) => observedAt),
    pushed: newest(ofTask(all.branchPublications).filter(({ status }) => status === 'PUSHED'), ({ updatedAt }) => updatedAt),
    git: newest(ofTask(all.gitSnapshots), ({ capturedAt }) => capturedAt),
    worktree: newest(ofTask(all.worktrees), ({ createdAt }) => createdAt)
  };
}
export type TaskRecords = ReturnType<typeof recordsOf>;

/** Names the commit that a change starts from, for the checks that were red there. */
export const baseKey = ({ task, git }: Pick<TaskRecords, 'task' | 'git'>): string | undefined => (task && git?.baseSha ? `${task.repositoryId} ${git.baseSha}` : undefined);

/** Whether nothing is left to commit, and no merge waits for its end. */
export const isCommitted = ({ git }: Pick<TaskRecords, 'git'>): boolean => git !== undefined && !git.operationInProgress && !['DIRTY', 'CONFLICTED'].includes(git.status);

/** Its agent left the two sides of a conflict as they are. That is no change to read, and only the bot or the person goes on. */
export const isHalfMerged = ({ git, run }: Pick<TaskRecords, 'git' | 'run'>): boolean => git?.status === 'CONFLICTED' && run !== undefined && filesOf(run) === 0;

/** Whether what a task was for is done. */
function isFinished({ task, pull }: Pick<TaskRecords, 'task' | 'pull'>): boolean {
  return task?.workflowPhase === 'DONE' || pull?.status === 'MERGED';
}

export interface LeadReading {
  facts: LeadFacts;
  /** The artifact that holds the change as text. */
  diffArtifactId?: string;
  /** What the gate knows without asking the Git host. `change` has no files yet. */
  gate: Omit<GateFacts, 'change'>;
  review?: ReviewReading;
  /** A message is on its way to an agent, whose turn begins with it. */
  begins?: true;
  /** The last sign of the agent of a running turn. */
  lastSignAt?: string;
  records: TaskRecords;
}

/** What the stored records say of a led task now, or nothing where the task is gone. `redAt`: the failed checks of a base, by `baseKey`. */
export function readLead(all: TaskSnapshot, lead: BotLead, bot: Bot, permission: BotPermission | undefined, now: string, redAt?: ReadonlyMap<string, readonly string[]>): LeadReading | undefined {
  const records = recordsOf(all, lead.taskId);
  const { task, chat, run, messages, pull, checks, people, merge, pushed, git } = records;
  const baseMoved = baseMovedReason(merge?.raw);
  // Once the base is on its way into the branch, the host's word is about a commit of before.
  const waitsForBase = baseMoved && isCommitted(records) && git?.headSha === pull?.headRefOid;
  if (!task) return undefined;
  const started = run !== undefined || messages.some(({ id }) => id === lead.startMessageId);
  const waited = lead.afterTaskId !== undefined && !started ? recordsOf(all, lead.afterTaskId) : undefined;
  const gone = waited && (!waited.task || waited.task.workflowPhase === 'ARCHIVED' || waited.task.workflowPhase === 'CANCELED');

  const open = all.interactionRequests.filter((request) => request.runId === run?.id && (request.status === 'PENDING' || request.status === 'RESPONDING'));
  const isApproval = ({ type }: (typeof open)[number]) => type.endsWith('_APPROVAL');
  const gate = task.projection.agentReview;
  const changed = git && git.committedDiffFileCount + git.workingDiffFileCount > 0;
  // Where Git does not name it, the tree of its files does. That one is another as soon as the base moves.
  const change = changed ? git.changeId ?? git.treeSha : undefined;
  const reviewed = gate?.reviewedChangeId ?? gate?.reviewedTreeSha;
  // Other files make a review stale, those of a new base too. If the change itself is the one that it read, it counts.
  const movedAlone = gate?.status === 'STALE' && gate.result && reviewed !== undefined && reviewed === change;
  const review = gate?.runId ? {
    runId: gate.runId, status: effectiveReviewGateStatus(movedAlone ? { ...gate, status: gate.result!.verdict } : gate),
    open: openReviewFindings(gate.result, gate.findingDecisions ?? []).filter(isBlockingFinding).length,
    ...(change && (gate.status !== 'STALE' || movedAlone) ? { change } : {})
  } : undefined;
  const failure = run && turnFailure(run)?.cause;
  const begins = messages.some(({ state, held }) => state === 'WAITING' && !held);
  // A word that is on its way finds out whether the limit still holds.
  const halted = begins ? undefined : failure ?? chat?.pause?.cause;
  const personAt = newest(messages.filter(isPersonsWord), ({ createdAt }) => createdAt)?.createdAt;
  const last = messages.reduce<(typeof messages)[number] | undefined>((newestOne, message) => (!newestOne || message.order > newestOne.order ? message : newestOne), undefined);
  const look = lead.looks.at(-1);
  const shown = pull && checks?.pullRequestNumber === pull.number ? checks : undefined;
  const failing = (shown?.checkDetails ?? []).filter(({ status }) => status === 'failed').map(({ name }) => name);
  const base = baseKey(records);
  const [runs, lastSignAt] = run ? runFacts(run, all.agentItems.filter((item) => item.runId === run.id), messages.some((message) => message.runId === run.id && isPersonsWord(message)), now, backSince(bot, now)) : [];

  const busy = open.length > 0 || (run !== undefined && (isTurnUnderWay(run.status) || isUnread(run))) || messages.some(({ state }) => state === 'WAITING');
  // A stop is the person's word, a limit has its time, checks are the Git host's, and what the bot handed in goes on by code or waits for the person.
  const forBot = !busy && !halted && review?.status !== 'RUNNING' && shown?.status !== 'PENDING' && pull?.status !== 'CLOSED_UNMERGED' && !(change && lead.deliver?.change === change);

  // What is on its way was let go by the person, or it is their own word.
  const crashed = begins ? undefined : crashesOf(all, lead.taskId);

  const ranOn = run && run.runtimeId === lead.use.agent && run.startedAt >= lead.use.since ? ranOtherwise(run, all.agentSettingsObservations) : undefined;

  const facts: LeadFacts = {
    ...(runs ? { run: { ...runs, ...(ranOn ? { ranOn } : {}) } } : {}),
    ...(crashed && crashed.times >= CRASHES && crashed.runId !== lead.letOn ? { crashed } : {}),
    asks: open.filter((request) => !isApproval(request)).map(({ id }) => id),
    approvals: open.filter(isApproval).map(({ id }) => id),
    refused: refusedIn(all, run?.id, { byPerson: true }),
    ...(halted === 'LIMIT' ? { halted: 'LIMIT' } : halted === 'SIGNED_OUT' ? { halted: 'OUT' } : halted === 'STOPPED' ? { halted: 'STOPPED' } : {}),
    ...(chat?.goesOn && !chat.goesOn.began ? { goesOnAt: chat.goesOn.at } : {}),
    // From when the bot was told or did something with it: it can have heard of the end hours after it.
    ...(forBot && run?.endedAt && Date.parse(now) - Math.max(Date.parse(run.endedAt), Date.parse(lead.updatedAt)) >= IDLE_MS ? { idle: true } : {}),
    ...(last?.fromBot && last.state === 'NOT_SENT' ? { unsent: last.id } : {}),
    ...(waited && !isFinished(waited) ? { waits: gone ? 'GONE' : 'OPEN' } : {}),
    ...(task.kind === 'TALK' && run?.status === 'COMPLETED' ? { answered: true } : {}),
    ...(look ? { look: { change: look.change, full: seenWhole(lead, look.change) } } : {}),
    ...(review ? { review } : {}),
    ...(change && lead.unreviewed?.change === change ? { unreviewed: change } : {}),
    ...(pull ? {
      pull: {
        number: pull.number!, status: pull.status, head: pull.headRefOid ?? '-', checks: shown?.status ?? 'UNKNOWN',
        failing, redBefore: failing.filter((name) => base && redAt?.get(base)?.includes(name)),
        ...(people?.reviewDecision ? { decision: people.reviewDecision } : {}), threads: people?.feedback?.unresolvedCount ?? 0, ...(waitsForBase ? { baseMoved } : {}),
        ...(pushed ? { pushedAt: pushed.updatedAt } : {}),
        // Right after a push the Git host can still name the commit before it.
        ...(pushed?.headSha && pull.headRefOid && pull.headRefOid !== pushed.headSha && Date.parse(pull.observedAt) - Date.parse(pushed.updatedAt) >= SHOWN_WITHIN_MS ? { moved: true } : {}),
        // By the time of the reading: what came after it is not known, as after a night in which the computer slept.
        ...(pushed && shown?.status === 'PENDING' && Date.parse(shown.observedAt) - Date.parse(pushed.updatedAt) >= CHECKS_SLOW_MS ? { slow: true } : {}), ...(pull.status === 'MERGED' ? { merged: mergedBy(all, records) } : {})
      }
    } : {}),
    ...(change ? { change } : {}),
    conflicts: (chat?.conflicts ?? []).map(({ chatId }) => chatId),
    phase: task.workflowPhase,
    ...(personAt ? { personAt } : {})
  };
  return {
    facts, records, ...(begins ? { begins } : {}), ...(lastSignAt ? { lastSignAt } : {}), ...(review ? { review } : {}), ...(changed && git.diffArtifactId ? { diffArtifactId: git.diffArtifactId } : {}),
    gate: {
      now, repositoryId: task.repositoryId, bot, lead, ...(permission ? { permission } : {}), ...(review ? { review } : {}),
      ...(pull ? {
        pull: {
          head: facts.pull!.head, ours: task.remoteSource?.kind !== 'PULL_REQUEST' && records.worktree?.ownership === 'MANAGED', open: pull.status === 'OPEN_READY' || pull.status === 'OPEN_DRAFT', draft: pull.status === 'OPEN_DRAFT',
          // The platform's own word is enough for a page. Before a merge the app asks for the newest base and for what this account may do.
          ...(merge?.status === 'MERGEABLE' ? { hasBase: true } : {}), methods: rulesHoldMerge(merge?.raw) ? [] : ['SQUASH'],
          askedForChange: facts.pull!.decision === 'CHANGES_REQUESTED', openThreads: facts.pull!.threads
        }
      } : {}),
      ...(pushed?.headSha ? { pushed: { head: pushed.headSha, at: pushed.updatedAt } } : {}),
      ...(shown?.headSha ? { checks: { head: shown.headSha, passed: shown.passingCount, failed: shown.failingCount, waiting: shown.pendingCount, canceled: shown.canceledCount } } : {}),
      busy
    }
  };
}

/**
 * Whether a turn that ended well was not read yet. The app counts its files and reads Git after the end, and only the id of
 * that reading says that it is done. One that was stopped or failed can stay without it.
 */
const isUnread = ({ status, mode, afterGitSnapshotId }: RunRecord): boolean => status === 'COMPLETED' && isImplementationRunMode(mode) && !afterGitSnapshotId;

/** How many files a turn changed, or nothing where that is not known: a count from before its end is an old one. A turn that only answers has none. */
export function filesOf(run: RunRecord): number | undefined {
  if (!isImplementationRunMode(run.mode)) return 0;
  const { changes, endedAt } = run;
  return !changes || isUnread(run) || (endedAt && changes.at < endedAt) ? undefined : changes.files;
}

/** What a turn did so far, and the last sign of its agent. `back`: the computer slept until then, and the agent with it. */
export function runFacts(run: RunRecord, items: readonly AgentItemRecord[], person: boolean, now: string, back = ''): [facts: NonNullable<LeadFacts['run']>, lastSignAt: string] {
  const steps = items.filter(({ type }) => !['USER_MESSAGE', 'AGENT_MESSAGE', 'REASONING_SUMMARY', 'PLAN'].includes(type)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const last = steps.at(-1);
  const key = last && stepKey(last);
  let times = 0;
  while (times < steps.length && stepKey(steps[steps.length - 1 - times]!) === key) times += 1;
  const commands = steps.filter(({ type, providerCompletedAt }) => type === 'COMMAND_EXECUTION' && providerCompletedAt);
  const sign = newest(items, ({ updatedAt }) => updatedAt)?.updatedAt ?? run.lastEventAt ?? run.startedAt;
  const [failure, files] = [turnFailure(run)?.cause, filesOf(run)];
  const facts: NonNullable<LeadFacts['run']> = {
    id: run.id, status: run.status, ...(files === undefined ? {} : { files }), ...(isUnread(run) ? { unread: true } : {}), ...(failure ? { failure } : {}), startedAt: run.startedAt, ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(person ? { person: true } : {}),
    ...(last && key ? { step: { key, times, since: last.providerStartedAt ?? last.createdAt, command: last.type === 'COMMAND_EXECUTION' && last.status === 'IN_PROGRESS' } } : {}),
    commandsMs: commands.reduce((sum, item) => sum + Math.max(0, Date.parse(item.providerCompletedAt!) - Date.parse(item.providerStartedAt ?? item.createdAt)), 0)
  };
  const from = (at: string) => (at < back ? back : at);
  const stuck = isStuck({ ...facts, startedAt: from(facts.startedAt), ...(facts.step ? { step: { ...facts.step, since: from(facts.step.since) } } : {}) }, from(sign), now);
  return [stuck ? { ...facts, stuck } : facts, sign];
}

/** The tool of a step with its input and its result, and nothing that differs each time. */
function stepKey({ type, status, payload }: AgentItemRecord): string {
  const same = JSON.stringify(payload, (key, value: unknown) => (/^(?:id|.*Id|duration.*|.*At)$/u.test(key) ? undefined : value));
  return createHash('sha256').update(`${type} ${status} ${same}`).digest('hex');
}

/** The app asked for the merge, for a bot or for the person, unless the Git host names another account than the one that is linked here. */
function mergedBy(all: TaskSnapshot, { task, pull, people }: TaskRecords): NonNullable<NonNullable<LeadFacts['pull']>['merged']> {
  const [name, linked] = [pull!.mergedBy, people?.feedback?.viewer];
  const asked = newest(all.events.filter((event) => event.taskId === task!.id && event.type === 'PR_MERGE_REQUESTED'), ({ receivedAt }) => receivedAt);
  const somebodyElse = name !== undefined && linked !== undefined ? name !== linked : !asked;
  const by = somebodyElse ? 'OTHER' : asked && (asked.payload as { botId?: string }).botId ? 'APP' : 'PERSON';
  return { at: pull!.mergedAt ?? pull!.observedAt, by, ...(name ? { name } : {}) };
}

/**
 * The last turns of a task in a row, those of its reviews too, during which the app ended without a quit. Its next start
 * finds the program of an agent still open then, and ends it with a reason of its own. A quit, and every turn that the
 * app outlived, begins the count anew.
 */
function crashesOf(all: TaskSnapshot, taskId: string): LeadFacts['crashed'] {
  const turns = all.runs.filter((run) => run.taskId === taskId && (run.mode === 'REVIEW' || (run.chatId === taskId && run.mode !== 'SUBAGENT' && run.mode !== 'COMPACTION'))).sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  const outlived = turns.findIndex((run) => turnFailure(run)?.cause !== 'APP_CLOSED' || !all.agentServers.some(({ exitReason, startedAt, exitedAt }) =>
    exitReason === APP_CRASHED_REASON && startedAt <= run.endedAt! && exitedAt! >= run.startedAt && exitedAt! <= run.endedAt!));
  const times = outlived < 0 ? turns.length : outlived;
  return times ? { runId: turns[0]!.id, times } : undefined;
}

/** A led task as it stands now, with what the rules say of it. */
/** When the limit ends at which a task stopped, where its agent said so. */
export const limitEnds = ({ run, chat }: Pick<TaskRecords, 'run' | 'chat'>): string | undefined => (run && turnFailure(run)?.until) ?? chat?.pause?.until;

export interface LedTask extends LeadReading {
  bot: Bot;
  lead: BotLead;
  change?: Change;
  reviewNeed?: ReviewState;
  blockers: MergeBlocker[];
  stage: LeadStage;
}

/** Reads led tasks. Pages and the bots' own steps ask here, so they cannot disagree. */
export class LeadReader {
  /** The failed checks of the commits that changes start from, by `baseKey`. What is not here is not known. */
  readonly redAt = new Map<string, readonly string[]>();
  /** The place of a task in the merges that the person pressed for, or -1. Nothing is left for them to do there. */
  placeInLine: (taskId: string) => number = () => -1;
  private readonly files = new Map<string, ChangedFile[]>();

  constructor(private readonly stores: Pick<ApplicationPersistence, 'tasks'>) {}

  /** `asks`: a question of the bot about the task is open. */
  async read(all: TaskSnapshot, lead: BotLead, bot: Bot, { permission, asks, now }: { permission?: BotPermission; asks: boolean; now: string }): Promise<LedTask | undefined> {
    const reading = readLead(all, lead, bot, permission, now, this.redAt);
    if (!reading) return undefined;
    const { facts, gate, diffArtifactId, review } = reading;
    const files = diffArtifactId && await this.filesOf(diffArtifactId);
    const change = facts.change && files ? { id: facts.change, files } : undefined;
    const mergesItself = lead.deliver?.through === 'MERGE' && mayAct(bot, permission, 'MERGE', gate.repositoryId, now);
    const reviewNeed = change && reviewState(change, bot, mergesItself, review, isRead(lead, change.id));
    const blockers = mergeBlockers({ ...gate, ...(change ? { change } : {}), busy: gate.busy || asks });
    const own = leadStage(facts, lead, { now, ...(reading.begins ? { begins: true } : {}), ...(reviewNeed ? { review: reviewNeed } : {}), approves: mayAct(bot, permission, 'APPROVE', gate.repositoryId, now), blockers });
    const stage = own === 'CAN_MERGE' && this.placeInLine(lead.taskId) >= 0 ? 'WORKS' : own;
    return { ...reading, bot, lead, ...(change ? { change } : {}), ...(reviewNeed ? { reviewNeed } : {}), blockers, stage };
  }

  /** The files of a change. What an artifact holds never changes, so each is read once. */
  private async filesOf(artifactId: string): Promise<ChangedFile[] | undefined> {
    const known = this.files.get(artifactId);
    if (known) return known;
    const diff = await this.stores.tasks.readArtifact(artifactId).catch(() => undefined);
    if (diff === undefined) return undefined;
    // What was cut out of a long text can be code, and then somebody has to review it.
    const files = [...changedFiles(diff), ...(inspectGitDiffEvidence(diff).completeness === 'COMPLETE' ? [] : [{ path: 'and more', added: [] }])];
    this.files.set(artifactId, files);
    if (this.files.size > KEPT_CHANGES) this.files.delete(this.files.keys().next().value!);
    return files;
  }
}

/** The files of a change, from its text as Git wrote it. One that was renamed is gone from its old place: a test or a workflow can end like that too. */
export function changedFiles(diff: string): ChangedFile[] {
  return inspectGitDiffEvidence(diff).files.flatMap((file) => [
    ...(file.status === 'renamed' && file.oldPath ? [{ path: file.oldPath, deleted: true as const, added: [] }] : []),
    {
      path: file.path, ...(file.status === 'deleted' ? { deleted: true as const } : {}),
      added: file.blocks.flatMap(({ lines }) => lines.filter(({ kind }) => kind === 'addition').map(diffLineCode))
    }
  ]);
}
