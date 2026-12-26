import type { WorkflowPhase } from '../../shared/contracts';
import type { PrStatusKind } from './prStatus';
import { isClosedPhase } from './taskPhase';

/**
 * Which surface owns the task Overview's Now panel — the one raised
 * element that says what the task needs now. Owners follow PRODUCT_WORKFLOW's
 * UI priority: a decision the user owes the agent, then the checkout the work
 * lives in (Retry, Continue and a request passed on cannot run without it), then
 * recovery (a request passed on would continue the turn without saying how it
 * ended), then a Runner task's requests waiting on the person, then work in
 * flight, then delivery while a pull request is unmerged, then finishing, then
 * setup. A closed task shows how it ended.
 *
 * The panel never invents an action. Each owner brings the controls it already
 * has elsewhere (the interaction's decisions, the composer's recovery
 * actions, PR Status, the next-action model, worktree setup); the panel only
 * decides which one leads, so a task never shows two competing "next" steps.
 */
export type OverviewDecisionOwner =
  | 'closed'
  | 'interaction'
  | 'checkout'
  | 'recovery'
  | 'requests'
  | 'running'
  | 'delivery'
  | 'finish'
  | 'setup';

export interface OverviewDecisionInput {
  workflowPhase: WorkflowPhase;
  /** A provider request is pending, or its answer awaits delivery confirmation. */
  interactionPending: boolean;
  /**
   * A Runner task's request waits on the person and can be acted on now: a teammate's for the
   * driver to pass on or decline, or their own, back from the agent, to check.
   */
  requestsWaiting: boolean;
  /** The current implementation-side run ended unsuccessfully or needs another pass. */
  recoveryRequired: boolean;
  /** An implementation-side run or the agent review is in flight. */
  runInFlight: boolean;
  /** The task's worktree or imported checkout is missing or failed to prepare. */
  checkoutUnavailable: boolean;
  /**
   * A linked pull request is still delivering and is what the task's status
   * word is about. Once merged — or while the agent review asks for action the
   * board card leads with — finishing takes over.
   */
  deliveryOpen: boolean;
  /** The next-action model has something to say: review, findings, finishing, moving to review. */
  finishRelevant: boolean;
  /** A setup step is available: prepare the worktree or start the first run. */
  setupAvailable: boolean;
}

export function selectOverviewDecisionOwner(
  input: OverviewDecisionInput
): OverviewDecisionOwner | undefined {
  if (isClosedPhase(input.workflowPhase)) return 'closed';
  if (input.interactionPending) return 'interaction';
  if (input.checkoutUnavailable) return 'checkout';
  if (input.recoveryRequired) return 'recovery';
  if (input.requestsWaiting) return 'requests';
  if (input.runInFlight) return 'running';
  if (input.deliveryOpen) return 'delivery';
  if (input.finishRelevant) return 'finish';
  if (input.setupAvailable) return 'setup';
  return undefined;
}

export interface PullRequestPlacementInput {
  owner: OverviewDecisionOwner | undefined;
  prKind: PrStatusKind;
  /** PR Status has something the Overview should show. */
  overviewRelevant: boolean;
  canCreateDraftPr: boolean;
  /** The person pushes the branch themselves, which PR Status says how. */
  pushYourself?: boolean;
  /** The task is in Review with finished work, whatever the turn after it came to. */
  holdsFinishedWork?: boolean;
}

export interface PullRequestPlacement {
  /** PR Status renders as a flat section of the work column. */
  section: boolean;
  /**
   * Create draft PR joins the finishing actions: in the Now panel, or in the Finishing section
   * below the requests that hold it.
   */
  createWithFinishing: boolean;
}

/** Owners whose step comes before shipping anything: an unpublished PR would only wait. */
const OWNERS_BEFORE_SHIPPING = new Set<OverviewDecisionOwner>(['interaction', 'checkout', 'recovery', 'running', 'closed']);

/**
 * Where the pull request appears on the Overview, so Create draft PR is
 * offered exactly once. An open PR holds the Now panel. Before any PR exists,
 * creating one is a finishing action while finishing holds the panel or waits
 * in its section below a Runner task's requests, and a PR Status section while
 * setup does or the person pushes the branch themselves; while a request, the checkout, recovery or running work holds the
 * panel, an unpublished PR has nothing to offer yet.
 */
export function selectPullRequestPlacement(input: PullRequestPlacementInput): PullRequestPlacement {
  const none = { section: false, createWithFinishing: false };
  if (input.owner === 'delivery' || !input.overviewRelevant) return none;
  if (input.prKind !== 'NO_PR') return { section: true, createWithFinishing: false };
  // A turn that failed beside finished work holds the panel, and that work's steps stay in the section below it.
  const beside = input.owner === 'recovery' && input.holdsFinishedWork;
  if (!input.owner || (OWNERS_BEFORE_SHIPPING.has(input.owner) && !beside)) return none;
  if (!input.pushYourself && (beside || input.owner === 'finish' || input.owner === 'requests')) return { section: false, createWithFinishing: input.canCreateDraftPr };
  return { section: true, createWithFinishing: false };
}
