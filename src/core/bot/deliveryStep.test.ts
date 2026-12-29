import { describe, expect, it } from 'vitest';
import { MERGE_BLOCKERS } from '../../shared/botGate';
import { deliveryStep, HELD_BY, LIFTED_BY_PRESS, PASSES, type DeliveryFacts } from './deliveryStep';

/** A reviewed change on its branch, handed in to be merged, of which nothing went out yet. */
const FRESH: DeliveryFacts = { deliver: { through: 'MERGE', change: 'c1' }, change: 'c1', review: 'PASSED', host: true, clean: false, head: 'h1', done: false };

describe('deliveryStep', () => {
  it('goes from a change to its merge one step at a time, and from where a lost answer left it', () => {
    const steps: Array<[Partial<DeliveryFacts>, ReturnType<typeof deliveryStep>]> = [
      [{}, { step: 'COMMIT' }],
      [{ clean: true }, { step: 'PUSH' }],
      [{ clean: true, pushed: 'h0', pull: 'OPEN' }, { step: 'PUSH' }],
      // The push landed and the app ended before the pull request was there.
      [{ clean: true, pushed: 'h1' }, { step: 'PUSH' }],
      [{ clean: true, pushed: 'h1', pull: 'DRAFT' }, { step: 'MAKE_READY' }],
      [{ clean: true, pushed: 'h1', pull: 'OPEN' }, { step: 'MERGE' }],
      [{ clean: true, pushed: 'h1', pull: 'OPEN', deliver: { through: 'PUSH', change: 'c1' } }, { waits: 'OUT' }],
      [{ clean: true, pushed: 'h1', pull: 'OVER' }, { waits: 'OVER' }],
      [{ host: false }, { step: 'COMMIT' }],
      [{ host: false, clean: true }, { step: 'KEEP' }],
      // The project lost its address, and its pull request is open there.
      [{ host: false, clean: true, pull: 'OPEN' }, { waits: 'OUT' }], [{ host: false, pull: 'DRAFT' }, { waits: 'OUT' }]
    ];
    for (const [facts, next] of steps) expect(deliveryStep({ ...FRESH, ...facts }), JSON.stringify(facts)).toEqual(next);
  });

  it('lets nothing out that the bot did not read as it is, that nobody reviewed, or in which somebody works', () => {
    const waits = (facts: Partial<DeliveryFacts>) => deliveryStep({ ...FRESH, clean: true, pushed: 'h1', pull: 'OPEN', ...facts });
    expect(waits({ change: 'c2' })).toEqual({ waits: 'READ_AGAIN' });
    expect(waits({ change: undefined })).toEqual({ waits: 'READ_AGAIN' });
    expect(waits({ review: 'NEEDED' })).toEqual({ waits: 'REVIEW' });
    expect(waits({ review: 'RUNS' })).toEqual({ waits: 'REVIEW' });
    expect(waits({ review: 'OPEN_FINDINGS' })).toEqual({ waits: 'FINDINGS' });
    for (const busy of ['WORKS', 'PERSON_WORKS', 'STOPPED'] as const) expect(waits({ busy })).toEqual({ waits: busy });
  });

  it('has a way out of each reason against a merge: it passes, the press of the person settles it, or a row names it', () => {
    for (const reason of MERGE_BLOCKERS) expect(PASSES.includes(reason) || LIFTED_BY_PRESS.includes(reason) || HELD_BY[reason].length > 0, reason).toBe(true);
    // What a press cannot settle, because the person did not see it or the Git host decides it.
    expect(MERGE_BLOCKERS.filter((reason) => !LIFTED_BY_PRESS.includes(reason))).toEqual(['NOT_LED', 'NOT_OURS', 'NOT_READY', 'MOVED', 'NO_CHECKS', 'CHECKS', 'BEHIND', 'PEOPLE', 'OPEN_QUESTION', 'REFUSED']);
  });
});
