import { describe, expect, it } from 'vitest';
import { PULL_REQUEST_DESCRIPTION_MAX_LENGTH } from '../../shared/contracts';
import { buildPullRequestBody } from './pullRequestBody';

const END = 'Created with Task Monki';

describe('The proposed description of a pull request', () => {
  it('says the issue, what changed and what Task Monki saw, and leaves out what it has nothing for', () => {
    expect(buildPullRequestBody({ issueLine: 'Closes #12', agentSummary: ' Rounds the coupon once. ', openFindings: 0 }))
      .toBe(`Closes #12\n\nRounds the coupon once.\n\n## Checks\n\n- Agent review: no open findings\n\n${END}`);
    expect(buildPullRequestBody({ agentSummary: 'Rounds the coupon once.', openFindings: 1 })).toContain('- Agent review: 1 open finding\n');
    expect(buildPullRequestBody({ agentSummary: 'Rounds the coupon once.' })).toBe(`Rounds the coupon once.\n\n${END}`);
    expect(buildPullRequestBody({})).toBe(END);
  });

  it('stays within the limit however long the summary and the template, and still ends with its last line', () => {
    for (const long of [
      buildPullRequestBody({ issueLine: 'Closes #1', agentSummary: 'x'.repeat(200_000) }),
      buildPullRequestBody({ agentSummary: 'x'.repeat(200_000), template: 'y'.repeat(200_000) })
    ]) {
      expect(long.length).toBeLessThanOrEqual(PULL_REQUEST_DESCRIPTION_MAX_LENGTH);
      expect(long.endsWith(`\n\n${END}`)).toBe(true);
    }
  });

  it('publishes no place on this computer', () => {
    const text = buildPullRequestBody({
      worktreePath: '/Users/ada/worktrees/coupon',
      agentSummary: 'Changed [cart.ts](/Users/ada/worktrees/coupon/src/cart.ts:12) and [`sum`](src/sum.ts). See /Users/ada/worktrees/coupon/README.md and [the docs](https://example.com/a).'
    });
    expect(text).toBe(`Changed \`cart.ts\` and \`sum\`. See README.md and [the docs](https://example.com/a).\n\n${END}`);
  });

  it('puts the summary under the heading of the template that asks for it, and else over the template', () => {
    const template = '<!-- Read CONTRIBUTING.md -->\n\n## 📝 Description\n\n<!-- What and why -->\n\n## Type of change\n\n- [ ] Bug fix';
    expect(buildPullRequestBody({ issueLine: 'Closes #12', agentSummary: 'Rounds once.', openFindings: 0, template }))
      .toBe(`Closes #12\n\n<!-- Read CONTRIBUTING.md -->\n\n## 📝 Description\n\nRounds once.\n\n<!-- What and why -->\n\n## Type of change\n\n- [ ] Bug fix\n\n${END}`);
    expect(buildPullRequestBody({ agentSummary: 'Rounds once.', template: '## Type of change\n\n- [ ] Bug fix' }))
      .toBe(`Rounds once.\n\n## Type of change\n\n- [ ] Bug fix\n\n${END}`);
    expect(buildPullRequestBody({ template: '## Description' })).toBe(`## Description\n\n${END}`);
  });
});
