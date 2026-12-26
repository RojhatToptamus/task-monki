import { describe, expect, it } from 'vitest';
import { selectOverviewDecisionOwner, selectPullRequestPlacement, type OverviewDecisionInput } from './overviewDecision';

function input(overrides: Partial<OverviewDecisionInput> = {}): OverviewDecisionInput {
  return {
    workflowPhase: 'REVIEW',
    interactionPending: false,
    requestsWaiting: false,
    recoveryRequired: false,
    runInFlight: false,
    checkoutUnavailable: false,
    deliveryOpen: false,
    finishRelevant: false,
    setupAvailable: false,
    ...overrides
  };
}

describe('selectOverviewDecisionOwner', () => {
  it('gives the slot to the most urgent owner, in PRODUCT_WORKFLOW priority', () => {
    const everything = {
      interactionPending: true,
      requestsWaiting: true,
      recoveryRequired: true,
      runInFlight: true,
      checkoutUnavailable: true,
      deliveryOpen: true,
      finishRelevant: true,
      setupAvailable: true
    };
    // Remove the winner one at a time: each owner yields only to the one above it.
    const order = [
      'interactionPending',
      'checkoutUnavailable',
      'recoveryRequired',
      'requestsWaiting',
      'runInFlight',
      'deliveryOpen',
      'finishRelevant',
      'setupAvailable'
    ] as const;
    const owners = order.map((_, index) => selectOverviewDecisionOwner(input({
      ...everything,
      ...Object.fromEntries(order.slice(0, index).map((key) => [key, false]))
    })));

    expect(owners).toEqual([
      'interaction',
      'checkout',
      'recovery',
      'requests',
      'running',
      'delivery',
      'finish',
      'setup'
    ]);
  });

  it('shows how a closed task ended instead of any action', () => {
    for (const workflowPhase of ['DONE', 'CANCELED', 'ARCHIVED'] as const) {
      expect(selectOverviewDecisionOwner(input({
        workflowPhase,
        deliveryOpen: true,
        finishRelevant: true
      }))).toBe('closed');
    }
  });

  it('leaves the slot empty when nothing needs a decision', () => {
    expect(selectOverviewDecisionOwner(input({ workflowPhase: 'BACKLOG' }))).toBeUndefined();
  });

  it('offers Create draft PR exactly once wherever the task stands before a PR exists', () => {
    const place = (owner: Parameters<typeof selectPullRequestPlacement>[0]['owner'], overrides = {}) =>
      selectPullRequestPlacement({
        owner,
        prKind: 'NO_PR',
        overviewRelevant: true,
        canCreateDraftPr: true,
        ...overrides
      });

    // Finishing holds the panel: creating a PR is one of its actions, with no section beside it.
    expect(place('finish')).toEqual({ section: false, createWithFinishing: true });
    // A Runner task's requests hold it: finishing waits in its section below, Create draft PR with it.
    expect(place('requests')).toEqual({ section: false, createWithFinishing: true });
    // Ready work with something to publish keeps PR Status as a section.
    expect(place('setup')).toEqual({ section: true, createWithFinishing: false });
    // A turn that failed beside finished work holds the panel, and that work can still be shipped below it.
    expect(place('recovery', { holdsFinishedWork: true })).toEqual({ section: false, createWithFinishing: true });
    // While running work, a request, recovery or the checkout holds the panel, nothing is ready to ship.
    expect(place('running')).toEqual({ section: false, createWithFinishing: false });
    expect(place('interaction')).toEqual({ section: false, createWithFinishing: false });
    expect(place('checkout')).toEqual({ section: false, createWithFinishing: false });
    expect(place('recovery')).toEqual({ section: false, createWithFinishing: false });
    expect(place('closed')).toEqual({ section: false, createWithFinishing: false });
    // Once a PR exists, PR Status owns it: in the panel while open, else a section.
    expect(place('delivery', { prKind: 'OPEN' })).toEqual({ section: false, createWithFinishing: false });
    expect(place('finish', { prKind: 'MERGED' })).toEqual({ section: true, createWithFinishing: false });
  });
});
