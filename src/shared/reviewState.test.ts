import { describe, expect, it } from 'vitest';
import { makeBot, makeFacts, makeLead, makePermission, makeRunFacts, NOW } from '../testSupport/botRecords';
import { mergeBlockers, reviewState, type ReviewReading, type ReviewState } from './botGate';
import { leadStage } from './botLead';

const REVIEWS: Array<[string, ReviewReading | undefined, ReviewState | undefined]> = [
  ['no review', undefined, undefined],
  ['one that runs', { change: 'c1', status: 'RUNNING', open: 0 }, 'RUNS'],
  ['one that passed', { change: 'c1', status: 'PASSED', open: 0 }, 'PASSED'],
  ['one with a finding', { change: 'c1', status: 'NEEDS_CHANGES', open: 1 }, 'OPEN_FINDINGS'],
  ['one of an older change', { change: 'c0', status: 'PASSED', open: 0 }, undefined],
  ['one that failed', { change: 'c1', status: 'FAILED', open: 0 }, undefined],
  ['one without a verdict', { change: 'c1', status: 'INCONCLUSIVE', open: 0 }, undefined]
];
const cases = REVIEWS.flatMap(([what, review, own]) => [true, false].flatMap((reviews) => [true, false].flatMap((mergesItself) =>
  [['docs/guide.md'], ['src/a.ts'], ['docs/guide.md', 'src/a.ts']].map((paths) => ({ what, review, own, reviews, mergesItself, paths })))));

describe('reviewState', () => {
  it.each(cases)('$what of $paths, reviews $reviews, merges itself $mergesItself', ({ review, own, reviews, mergesItself, paths }) => {
    const change = { id: 'c1', files: paths.map((path) => ({ path, added: [] })) };
    const bot = makeBot({ reviews });
    const documents = paths.every((path) => path.endsWith('.md'));
    const state = reviewState(change, bot, mergesItself, review);
    expect(state).toBe(own ?? (documents || (!reviews && !mergesItself) ? 'NOT_NEEDED' : 'NEEDED'));

    // The gate and the stage of the task say the same of it.
    const lead = makeLead({ deliver: { through: mergesItself ? 'MERGE' : 'PUSH', change: 'c1', at: NOW } });
    const good = state === 'PASSED' || state === 'NOT_NEEDED';
    expect(mergeBlockers({ now: NOW, repositoryId: 'project-1', bot, lead, change, ...(review ? { review } : {}), permission: makePermission() }).includes('REVIEW')).toBe(!good);
    const stage = leadStage(makeFacts({ run: makeRunFacts(), change: 'c1', ...(review ? { review: { ...review, runId: 'review-1' } } : {}) }), lead, { now: NOW, review: state, blockers: [], approves: false });
    expect(stage).toBe({ RUNS: 'REVIEWS', OPEN_FINDINGS: 'SENT_BACK', PASSED: 'READY', NOT_NEEDED: 'READY', NEEDED: 'WORKS' }[state]);
  });

  it('needs a review for what it knows nothing of', () => {
    expect(reviewState({ id: 'c1', files: [] }, { reviews: true }, false)).toBe('NEEDED');
  });
});
