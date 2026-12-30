import { describe, expect, it } from 'vitest';
import type { DiscussionView } from './pullRequestFeedback';
import type { PullRequestRecordCheckRow } from './pullRequestRecord';
import type { ReviewFindingView } from './reviewWorkspace';
import { checksStepWords, commentsStepWords, reviewStepWords } from './nextStepWords';

const finding = (severity: string, title: string, state = 'OPEN') => ({ severity, title, state }) as ReviewFindingView;
const check = (name: string, description?: string) => ({ name, status: 'failed', description }) as PullRequestRecordCheckRow;
const comment = (author: string | undefined, body: string) => ({ comments: [{ author, body, truncated: false }] }) as unknown as DiscussionView;

describe('the words of the next step', () => {
  it('says the finding itself, or the gravest one of several that are open', () => {
    expect(reviewStepWords([finding('MAJOR', 'Totals round twice')])?.title).toBe('Totals round twice');
    expect(reviewStepWords([finding('MINOR', 'A name'), finding('NIT', 'A space'), finding('MAJOR', 'Totals round twice'), finding('BLOCKER', 'Keys are logged', 'DISMISSED')]))
      .toEqual({ title: 'Totals round twice', fact: 'The gravest of 3 findings, major' });
    expect(reviewStepWords([finding('BLOCKER', 'Keys are logged', 'DISMISSED')])).toBeUndefined();
  });

  it('names the check that failed and why, and only counts several', () => {
    expect(checksStepWords([check('lint', ' 2 problems ')])).toEqual({ title: 'lint failed', fact: '2 problems' });
    expect(checksStepWords([check('lint'), check('test')])).toEqual({ title: '2 checks failed' });
  });

  it('says who asks what, and keeps whether changes were requested', () => {
    expect(commentsStepWords([comment('alice', 'Handle a null layout.')], 'alice requested changes, 1 unresolved thread'))
      .toEqual({ title: 'alice: Handle a null layout.', fact: 'alice requested changes, 1 unresolved thread' });
    expect(commentsStepWords([comment('alice', 'One.'), comment('bob', 'Two.')], '2 unresolved threads')).toEqual({ title: '2 unresolved threads' });
  });
});
