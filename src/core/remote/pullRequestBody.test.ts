import { expect, it } from 'vitest';
import { makeTaskRecord } from '../../testSupport/rendererRecords';
import { buildPullRequestBody } from './pullRequestBody';

it('stays within GitHub\'s limit however long the request and the summary, and still ends with its last line', () => {
  const task = makeTaskRecord({ prompt: 'Round the coupon.' });
  const long = buildPullRequestBody({ task, agentSummary: 'x'.repeat(200_000), gitDiffStat: 'y'.repeat(200_000) });
  expect(long.length).toBeLessThan(65_536);
  expect(long.endsWith('\nCreated with Task Monki\n')).toBe(true);
  expect(buildPullRequestBody({ task }).endsWith('\n\nCreated with Task Monki\n')).toBe(true);
});
