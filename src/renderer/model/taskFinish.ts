import type {
  AgentReviewGateStatus,
  MergeStatus,
  Task,
  VerifiedChecksEvidence
} from '../../shared/contracts';
import { effectiveReviewGateStatus } from '../../shared/agentReviewFindings';
import {
  completionPolicyRequiresMerge,
  completionPolicyRequiresPassingChecks,
  verifiedChecksMatchMergeHead
} from '../../shared/contracts';
import type { Tone } from './viewTypes';

export interface FinishEvidenceState {
  mode: 'clean' | 'override' | 'blocked';
}

export interface FinishRequirement {
  label: string;
  /** The requirement as a plain fact, e.g. "Committed, not pushed". */
  fact: string;
  tone: Tone;
  unresolved: boolean;
}

export function taskReviewGate(
  task: Task
): NonNullable<Task['projection']['agentReview']> {
  return task.projection.agentReview ?? { status: 'NOT_RUN' };
}

/** A merge or checks the task's completion policy asks for block Mark done; anything else open is the owner's to accept. */
export function getFinishEvidenceState(requirements: readonly FinishRequirement[]): FinishEvidenceState {
  const open = requirements.filter((requirement) => requirement.unresolved);
  if (open.some((requirement) => requirement.label === 'Merge' || requirement.label === 'Checks')) {
    return { mode: 'blocked' };
  }
  return { mode: open.length === 0 ? 'clean' : 'override' };
}

export function finishRequirementsForTask(
  task: Task,
  reviewStatus: AgentReviewGateStatus = effectiveReviewGateStatus(taskReviewGate(task)),
  dirtyFileCount?: number,
  mergeStatus: MergeStatus = task.projection.merge,
  ciStatus: Task['projection']['ciChecks'] = task.projection.ciChecks,
  verifiedChecksEvidence?: VerifiedChecksEvidence
): FinishRequirement[] {
  const requirements = [
    reviewRequirement(reviewStatus),
    treeRequirement(task.projection.git, dirtyFileCount)
  ];
  if (completionPolicyRequiresMerge(task.completionPolicy)) {
    requirements.push(mergeRequirement(mergeStatus));
  }
  if (completionPolicyRequiresPassingChecks(task.completionPolicy)) {
    requirements.push(checksRequirement(ciStatus, verifiedChecksEvidence));
  }
  return requirements;
}

function reviewRequirement(status: AgentReviewGateStatus): FinishRequirement {
  switch (status) {
    case 'PASSED':
      return { label: 'Review', fact: 'Agent review passed', tone: 'success', unresolved: false };
    case 'NEEDS_CHANGES':
      return { label: 'Review', fact: 'Agent review requested changes', tone: 'error', unresolved: true };
    case 'RUNNING':
      return { label: 'Review', fact: 'Agent review running', tone: 'info', unresolved: true };
    case 'STALE':
      return { label: 'Review', fact: 'Agent review out of date', tone: 'action', unresolved: true };
    case 'INCONCLUSIVE':
      return { label: 'Review', fact: 'Agent review inconclusive', tone: 'action', unresolved: true };
    case 'FAILED':
      return { label: 'Review', fact: 'Agent review failed', tone: 'error', unresolved: true };
    case 'CANCELED':
      return { label: 'Review', fact: 'Agent review stopped', tone: 'action', unresolved: true };
    case 'NOT_RUN':
      return { label: 'Review', fact: 'No agent review', tone: 'action', unresolved: true };
  }
}

function treeRequirement(
  status: Task['projection']['git'],
  dirtyFileCount?: number
): FinishRequirement {
  switch (status) {
    case 'CLEAN':
      return { label: 'Tree', fact: 'No uncommitted changes', tone: 'success', unresolved: false };
    case 'PUSHED':
      return { label: 'Tree', fact: 'Pushed', tone: 'success', unresolved: false };
    case 'COMMITTED_UNPUSHED':
      return { label: 'Tree', fact: 'Committed, not pushed', tone: 'info', unresolved: false };
    case 'DIRTY':
      return {
        label: 'Tree',
        fact: dirtyFileCount && dirtyFileCount > 0
          ? `${dirtyFileCount} uncommitted ${dirtyFileCount === 1 ? 'file' : 'files'}`
          : 'Uncommitted changes',
        tone: 'action',
        unresolved: true
      };
    case 'CONFLICTED':
    case 'DIVERGED':
    case 'UNAVAILABLE':
      return {
        label: 'Tree',
        fact: status === 'CONFLICTED' ? 'Git conflicts' : status === 'DIVERGED' ? 'Branch diverged' : 'Git unavailable',
        tone: 'error',
        unresolved: true
      };
    case 'NOT_INSPECTED':
    case 'UNKNOWN':
      return {
        label: 'Tree',
        fact: status === 'NOT_INSPECTED' ? 'Git not checked yet' : 'Git state unknown',
        tone: 'action',
        unresolved: true
      };
  }
}

function mergeRequirement(status: MergeStatus): FinishRequirement {
  switch (status) {
    case 'MERGED':
      return { label: 'Merge', fact: 'Merged', tone: 'success', unresolved: false };
    case 'MERGEABLE':
      return { label: 'Merge', fact: 'Ready to merge', tone: 'action', unresolved: true };
    case 'COMPUTING':
      return { label: 'Merge', fact: 'Checking for conflicts', tone: 'info', unresolved: true };
    case 'QUEUED':
      return { label: 'Merge', fact: 'In the merge queue', tone: 'info', unresolved: true };
    case 'BLOCKED':
      return { label: 'Merge', fact: 'Merge blocked', tone: 'error', unresolved: true };
    case 'CLOSED_UNMERGED':
      return { label: 'Merge', fact: 'Closed without merge', tone: 'error', unresolved: true };
    case 'NOT_APPLICABLE':
    case 'NOT_MERGED':
    case 'UNKNOWN':
      return {
        label: 'Merge',
        fact: 'Not merged',
        tone: 'action',
        unresolved: true
      };
  }
}

function checksRequirement(
  status: Task['projection']['ciChecks'],
  evidence?: VerifiedChecksEvidence
): FinishRequirement {
  if (verifiedChecksMatchMergeHead({ ...evidence, ciStatus: status })) {
    return { label: 'Checks', fact: 'Checks passed', tone: 'success', unresolved: false };
  }
  if (status === 'PASSING') {
    return { label: 'Checks', fact: 'Checks passed on an older commit', tone: 'action', unresolved: true };
  }
  if (status === 'FAILING' || status === 'BLOCKED') {
    return {
      label: 'Checks',
      fact: status === 'FAILING' ? 'Checks failed' : 'Checks blocked',
      tone: 'error',
      unresolved: true
    };
  }
  if (status === 'PENDING') {
    return { label: 'Checks', fact: 'Checks pending', tone: 'info', unresolved: true };
  }
  return {
    label: 'Checks',
    fact: 'Checks not read yet',
    tone: 'action',
    unresolved: true
  };
}
