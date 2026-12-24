import { expect, it } from 'vitest';
import type { PrStatusActionState, PrStatusViewModel } from './prStatus';
import { runnerAttributionRows, runnerDeliveryState, runnerDeliveryView } from './teamDelivery';

const view = { leadLine: 'Sync the branch before opening a PR.', createDraftPrDisabledReason: 'Sync the branch before opening a PR.' } as PrStatusViewModel;
const state = { createOrPushDisabled: true, createOrPushReason: 'Resolve Git conflicts before opening a PR.', refreshDisabled: false } as PrStatusActionState;

it('says why a runner task\'s delivery waits as a fact, never as a step it does not offer', () => {
  expect(runnerDeliveryView(view, 'GITHUB')).toMatchObject({ leadLine: 'The branch is out of sync', createDraftPrDisabledReason: 'The branch is out of sync' });
  expect(runnerDeliveryState(state, { provider: 'GITHUB', away: undefined }).createOrPushReason).toBe('The branch has Git conflicts');
});

it('holds every delivery step while the runner is offline', () => {
  const ready = { ...state, createOrPushDisabled: false, createOrPushReason: undefined };
  // The steps on an open pull request (Merge, Mark as ready, Re-run, Reply, Pull changes)
  // turn on the pause; offline they must keep their place, held, rather than look enabled and fail.
  expect(runnerDeliveryState(ready, { provider: 'GITHUB', away: 'linux-runner is stopped' })).toMatchObject({
    createOrPushDisabled: true, createOrPushReason: 'linux-runner is stopped', refreshDisabled: true, refreshReason: 'linux-runner is stopped',
    investigateDisabled: true, syncDisabled: true, pauseReason: 'linux-runner is stopped'
  });
  expect(runnerDeliveryState(ready, { provider: 'GITHUB', away: undefined })).toMatchObject({ createOrPushDisabled: false });
});

it('lists who stands behind a runner\'s pull request one row per fact, naming the driver reading it as You', () => {
  const person = (personId: string, displayName: string) => ({ kind: 'PERSON' as const, personId, displayName, verifiedBy: 'HUB_TOKEN' as const });
  const dana = person('usr_dana', 'dana@example.invalid');
  expect(runnerAttributionRows({ requestedBy: dana, requestAuthors: [person('usr_lee', 'Lee Chen'), dana] }, 'usr_dana')).toEqual([
    { label: 'Requested by', value: 'You' },
    { label: 'Changes asked for by', value: 'Lee Chen and You' },
    { label: 'Authorized by', value: 'You' }
  ]);
  // Read by no one in particular, a person with no name goes by their address before the @.
  expect(runnerAttributionRows({ requestedBy: dana, requestAuthors: [] }, undefined)[0]).toEqual({ label: 'Requested by', value: 'dana' });
});
