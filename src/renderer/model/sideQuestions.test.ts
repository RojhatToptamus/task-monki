import { describe, expect, it } from 'vitest';
import { appendToDraft, askSubjectLabel, discussionSubjectName, quotedAnswer } from './sideQuestions';

describe('what a question is about', () => {
  it('names an intent by its title and a discussion by its author and first line, and says when either is gone', () => {
    const names = {
      findings: new Map<string, string>(),
      walkthrough: { reviewRunId: 'review-2', titles: ['Start tasks from issues', 'Answer review threads'] },
      discussions: new Map([['d1', discussionSubjectName({ comments: [{ author: 'alice', body: '**Return** seconds here.\nAnd more.', truncated: false }] })]])
    };
    expect(askSubjectLabel({ kind: 'STAGE', reviewRunId: 'review-2', section: 1 }, names)).toBe('Answer review threads');
    // A question asked about an earlier walkthrough keeps a line, not another review's title.
    expect(askSubjectLabel({ kind: 'STAGE', reviewRunId: 'review-1', section: 1 }, names)).toBe('An intent of an earlier walkthrough');
    expect(askSubjectLabel({ kind: 'THREAD', discussionId: 'd1' }, names)).toBe('alice: Return seconds here.');
    expect(askSubjectLabel({ kind: 'THREAD', discussionId: 'gone' }, names)).toBe('A discussion on the pull request');
  });
});

describe('an answer taken into the main message', () => {
  it('stands as a quotation the person writes under, and never swallows the draft it joins', () => {
    const quoted = quotedAnswer('  Buckets are per process.\n\nUse one map.  ');
    // Every line is quoted, so none reads as the person's own words.
    expect(quoted).toBe('> Buckets are per process.\n>\n> Use one map.\n\n');
    expect(appendToDraft('Fix the limiter.\n', quoted)).toBe(`Fix the limiter.\n\n${quoted}`);
    expect(appendToDraft('', quoted)).toBe(quoted);
  });

  it('cuts an answer too long to quote, and says so', () => {
    const quoted = quotedAnswer('x'.repeat(9_000)).trimEnd();
    expect(quoted.length).toBeLessThan(4_100);
    expect(quoted.endsWith('…')).toBe(true);
  });
});
