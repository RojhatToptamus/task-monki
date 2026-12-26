import type { TaskAttention, TaskModelChoice } from '../../shared/collab/domain';
import type { AgentExecutionSettings, RunRecord, Task } from '../../shared/contracts';
import type { OperationName } from '../../shared/host/operations';
import { gitHostRefusalWords, isGitHostRefusal, teamGitHost, type GitHostCondition } from '../../shared/gitHost';
import { isActiveRunStatus } from './agentSession';
import { runnerAwayWords } from './team';
import type { Tone } from './viewTypes';

/** The parts of a person's team membership that decide what they may do with a shared task. */
export interface TeamMembershipSource {
  organizationId: string;
  canDrive: boolean;
  repositoryRead: boolean;
}

/** The parts of a shared task that decide who drives it. */
export interface TeamTaskDriver {
  organizationId: string;
  driver: { personId: string } | null;
}

export interface TeamDriving {
  /** May drive the task's team's tasks: drive, and read the repository the agent works in. */
  eligible: boolean;
  /** Holds the wheel now, so the hub takes their commands for this task. */
  driving: boolean;
  /** May take the wheel from whoever holds it (or from no one). */
  canTakeWheel: boolean;
  /** Holds the wheel but may no longer drive: an admin removed the right. */
  revoked: boolean;
}

/**
 * What this person may do with a shared task. Being eligible to drive is not holding the
 * wheel: only its holder's commands reach the runner, and anyone eligible may take it.
 */
export function teamDriving(personId: string, memberships: readonly TeamMembershipSource[], task: TeamTaskDriver): TeamDriving {
  const membership = memberships.find((candidate) => candidate.organizationId === task.organizationId);
  const eligible = Boolean(membership?.canDrive && membership.repositoryRead);
  const holds = task.driver?.personId === personId;
  const driving = eligible && holds;
  return { eligible, driving, canTakeWheel: eligible && !driving, revoked: holds && !eligible };
}

/**
 * A first turn's model choice on a runner, from the picker's settings: none where it chose no
 * model, so the runner's default runs. It names its runtime wherever that is not the task's current
 * one (`taskRuntimeId`): the task then takes that runtime with this turn.
 */
export function firstTurnChoice(chosen: AgentExecutionSettings | undefined, taskRuntimeId: string): TaskModelChoice | undefined {
  if (!chosen?.model) return undefined;
  return {
    model: chosen.model,
    ...(chosen.reasoningEffort ? { reasoningEffort: chosen.reasoningEffort } : {}),
    ...(chosen.runtimeId && chosen.runtimeId !== taskRuntimeId ? { runtimeId: chosen.runtimeId } : {})
  };
}

/** The agent waiting on its driver, as the hub's directory carries it: the same state word as below. */
export function attentionStatus(attention: TaskAttention | null): { label: string; tone: Tone } | undefined {
  return attention ? { label: attention === 'NEEDS_INPUT' ? 'Needs input' : 'Needs approval', tone: 'action' } : undefined;
}

const PENDING_PROVIDER_ACTIONS: ReadonlySet<Task['projection']['requestedAction']> = new Set(['REQUESTED', 'STARTING', 'CANCEL_REQUESTED']);

/**
 * Why the driver cannot archive the task now, in the page's words for that state: the runner
 * refuses while the agent works, waits on its driver or needs recovery (`transitionBlocker`),
 * and archiving is live, so the runner must be online.
 */
export function archiveHeld(
  task: { host: Parameters<typeof runnerAwayWords>[0]; attention: TaskAttention | null },
  projection: Pick<Task['projection'], 'agentRun' | 'requestedAction'> | undefined
): string | undefined {
  const away = runnerAwayWords(task.host);
  if (away) return away;
  if (task.attention) return 'Answer the agent first';
  if (projection?.agentRun === 'RECOVERY_REQUIRED') return 'Connection lost';
  if (projection && ((projection.agentRun !== 'IDLE' && isActiveRunStatus(projection.agentRun as RunRecord['status'])) ||
    PENDING_PROVIDER_ACTIONS.has(projection.requestedAction))) return 'The agent is working';
  return undefined;
}

const REJECTIONS: Readonly<Record<string, string>> = {
  STALE_LEASE: 'The wheel moved before this reached the runner; nothing was done.',
  NOT_AUTHORIZED: 'You may not do that on this task.',
  CONFLICT: 'The task moved on before this reached it; nothing was done.',
  NOT_FOUND: 'The runner does not have this task.',
  INVALID: 'The runner could not read that.',
  EXPIRED: 'The runner stayed offline, so this was never delivered.',
  // It reached the runner, which went away before it said; a merge GitHub made then shows on reading it again.
  UNANSWERED: 'The runner did not say in time whether this was done. Refresh to see.',
  // Only a first turn carries a choice; any later turn keeps the model it ran on.
  MODEL_NOT_ALLOWED: 'The model this task runs on is not available to you here now.',
  BUSY: 'The runner is busy with that. Try again shortly.',
  LIMIT_REACHED: 'You used your share of the runner. Try again later.'
};

/**
 * What a refusal of these operations means, by its reason. A delivery the runner tried and could not
 * finish may have committed or pushed first, so it never reads as nothing done; why stays on the
 * runner, and its records show a failed push. A step on the pull request may have met a pull request
 * that moved or that GitHub refused, which reading it again shows. A preview step the runner
 * did not take may have lost a race to another, which the preview's own state then shows, or meet a
 * configuration the runner refuses, such as one that names a secret. A person's own
 * files, drafts and questions say what of theirs it was.
 */
const REFUSED_OPERATION: { readonly [Name in OperationName]?: Readonly<Record<string, string>> } = {
  sendChatMessage: {
    MODEL_NOT_ALLOWED: 'That agent or model is not available to you here. Choose another.',
    NOT_AUTHORIZED: 'Only the driver writes in this chat. Ask in a side chat.',
    CONFLICT: 'The runner did not take the message. Send it again.'
  },
  updateChat: {
    MODEL_NOT_ALLOWED: 'That agent or model is not available to you here. Choose another.',
    NOT_FOUND: 'This chat is no longer there.',
    CONFLICT: 'The runner did not keep the change.'
  },
  editChatMessage: { NOT_FOUND: 'The agent has this message already.', NOT_AUTHORIZED: 'Only its author changes that message.', CONFLICT: 'The message changed, or the agent has it already.' },
  resendChatMessage: { NOT_FOUND: 'This message is gone.', CONFLICT: 'The agent has this message already.' },
  goBackInChat: { CONFLICT: 'The chat did not go back: it moved on, or its agent did not stop.' },
  returnToChatVersion: { CONFLICT: 'The chat did not return: it moved on, or this version is gone.' },
  // A stop moves the turn to Stopping before the provider answers, so a refusal never reads as nothing done.
  stopChat: { CONFLICT: 'The agent did not stop.' },
  sendSideChatMessage: {
    NOT_AUTHORIZED: 'That side chat is another person\'s.',
    LIMIT_REACHED: 'You reached a limit on questions on this runner.',
    CONFLICT: 'The runner could not take the question. Try again shortly.'
  },
  stopSideChat: { NOT_FOUND: 'That side chat is no longer there.', CONFLICT: 'The answer did not stop.' },
  removeChat: { NOT_FOUND: 'That side chat is no longer there.', CONFLICT: 'The side chat was not deleted.' },
  createTask: { NOT_FOUND: 'GitHub has no open issue by that number here.', CONFLICT: 'A task already works on that issue, or the runner could not read it.' },
  openPullRequest: {
    NOT_FOUND: 'GitHub has no open pull request by that number here.',
    CONFLICT: 'A task already holds that pull request, or the runner could not open it.'
  },
  syncPullRequest: { CONFLICT: 'The branch did not sync: it holds changes or commits of its own, or the pull request is closed.' },
  // A refinement is a turn on the runner's account, within people's bounds there.
  refinePrompt: {
    BUSY: 'The runner is refining for others, or yours is still running. Try again shortly.',
    LIMIT_REACHED: 'You refined as often as the runner allows this hour.',
    TIMEOUT: 'The refinement took too long, so the runner stopped it.'
  },
  createPullRequest: { CONFLICT: 'The runner could not deliver the task.' },
  createDeliveryCommit: { CONFLICT: 'The runner did not commit: there was nothing to commit, or the agent is working.' },
  refreshGitHub: { CONFLICT: 'The runner could not read the pull request again.' },
  markPullRequestReady: { CONFLICT: 'The pull request was not marked ready: it changed, or GitHub refused.' },
  mergePullRequest: { CONFLICT: 'The pull request was not merged: it changed since you read it, or GitHub refused the merge. Refresh, then try again.' },
  replyToPullRequest: { CONFLICT: 'The replies were not posted: the pull request changed, or GitHub refused them.' },
  resolvePullRequestDiscussion: { CONFLICT: 'The thread did not change: the pull request changed, or GitHub refused.' },
  rerunPullRequestChecks: { CONFLICT: 'The checks did not run again: none failed for the current head, or GitHub refused.' },
  mergePullRequestUpdate: { CONFLICT: 'The update was not merged: the branch moved, or Git could not merge it.' },
  decideReviewRequestItem: { CONFLICT: 'That answer was not recorded: the review moved on.' },
  transitionTask: { CONFLICT: 'The runner could not move the task.' },
  saveApplicationPreviewFile: { CONFLICT: 'The runner did not save the file: it changed there, or the runner refuses what it says.' },
  chooseApplicationPreviewFile: { CONFLICT: 'The runner did not keep that file: the files changed there.' },
  startApplicationPreview: { CONFLICT: 'The runner did not start the preview.' },
  startRetainedApplicationPreview: { CONFLICT: 'The runner did not start the last run\'s configuration.' },
  approveApplicationPreview: { CONFLICT: 'The runner did not approve the run: it changed there, or it names a secret the runner does not bind.' },
  stopApplicationPreview: { CONFLICT: 'The runner did not stop the preview: it changed there first.' },
  cancelApplicationPreview: { CONFLICT: 'The runner did not cancel the run.' },
  rerunApplicationPreviewJob: { CONFLICT: 'The runner did not run the step again.' },
  deleteApplicationPreviewData: { CONFLICT: 'The runner did not delete the data: it changed there first.' },
  acceptPreviewRecipeDraft: { CONFLICT: 'The runner did not save the proposal: it is no longer current.' },
  discardPreviewRecipeDraft: { CONFLICT: 'The runner did not discard the proposal.' },
  stageTaskAttachmentBatch: {
    CONFLICT: 'The runner did not take the files.',
    INVALID: 'The files did not reach the runner whole. Attach them again.',
    BUSY: 'The runner is taking other files. Try again shortly.',
    LIMIT_REACHED: 'Send or remove files you attached on other tasks first.'
  },
  discardTaskAttachmentDraft: { NOT_FOUND: 'Those files are already gone.', CONFLICT: 'The files were not removed.' },
  saveTaskReviewDraft: { CONFLICT: 'The review draft was not saved.' },
  cancelRun: {
    NOT_FOUND: 'That turn is not yours to stop.',
    BUSY: 'The agent is still starting. Stop it again in a moment.',
    CONFLICT: 'The agent did not stop.'
  },
  setConversationSharing: { CONFLICT: 'Your setting did not change.' },
  prepareWorktree: { CONFLICT: 'The runner could not prepare the worktree.' },
  runWorktreeSetup: { CONFLICT: 'Setup did not change.' },
  updateWorktreeComparison: { CONFLICT: 'The comparison did not change.' },
  updateAgentNativeSession: { CONFLICT: 'The session did not change: it is busy, or it changed.', NOT_AUTHORIZED: 'The runner\'s operator sets this.' }
};

/** A refusal of a message that carried the sender's staged files, because those files are gone. */
export const FILES_GONE = 'The attached files are gone. Attach them again.';

/**
 * A command the runner, or the hub for it, did not apply, as the person reads it: a Git host
 * step's refusal by its cause and condition, in the words the hub gives a read's; else by
 * the reason's code and the operation it refused. Undefined for a code that is no command's
 * rejection. A rejection does not name its host, and a hub serves GitHub alone, so the words
 * are GitHub's.
 */
export function commandRejection(reason: string, op?: string, condition?: GitHostCondition): string | undefined {
  if (isGitHostRefusal(reason)) return gitHostRefusalWords({ code: reason, condition }, teamGitHost('GITHUB'));
  return (op ? operationRefusal(reason, op) : undefined) ?? (Object.hasOwn(REJECTIONS, reason) ? REJECTIONS[reason] : undefined);
}

/**
 * The one step that resolves a refusal where the person can take it at once: linking their GitHub
 * account again when a step needs it (`GIT_HOST_LINK_REQUIRED`), through the hub's own link page.
 */
export function refusalStep(code: string): 'RECONNECT_GITHUB' | undefined {
  return code === 'GIT_HOST_LINK_REQUIRED' ? 'RECONNECT_GITHUB' : undefined;
}

/** What a refusal means for this operation alone, where it says something its code does not. */
export function operationRefusal(reason: string, op: string): string | undefined {
  const own = Object.hasOwn(REFUSED_OPERATION, op) ? REFUSED_OPERATION[op as OperationName]! : undefined;
  return own && Object.hasOwn(own, reason) ? own[reason] : undefined;
}
