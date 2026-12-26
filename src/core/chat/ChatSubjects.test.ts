import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AskSubject } from '../../shared/chat';
import { boundPullRequestFeedback, type TaskDetailSnapshot } from '../../shared/contracts';
import { REVIEW_WALKTHROUGH_SCHEMA } from '../../shared/reviewWalkthrough';
import { subjectBlock } from './chatPrompts';
import { askSubject, ChatSubjects } from './ChatSubjects';

const REVIEW = randomUUID();
const DIFF = [
  'diff --git a/feature.ts b/feature.ts', 'new file mode 100644', '--- /dev/null', '+++ b/feature.ts', '@@ -0,0 +1,1 @@',
  '+window.addEventListener("x", () => {});', ''
].join('\n');

/** A reviewed task: one open finding, a walkthrough of one section and a discussion of its pull request. */
function reviewed() {
  const artifacts: Record<string, string> = {
    diff: DIFF,
    walkthrough: JSON.stringify({
      schema: REVIEW_WALKTHROUGH_SCHEMA, reviewRunId: REVIEW, base: 'a'.repeat(40), tree: 'b'.repeat(40), summary: 'Adds a listener.', attention: [],
      sections: [{ title: 'Listen for x', explanation: 'The page now listens.', files: ['feature.ts'], excerpts: [], terms: [] }]
    }),
    feedback: JSON.stringify(boundPullRequestFeedback({
      provider: 'GITHUB', number: 82, capturedAt: '2026-10-23T10:00:00.000Z', viewer: 'octocat', truncated: false, reviewers: [],
      discussions: [{
        id: 'PRRT_1', kind: 'THREAD', path: 'feature.ts', side: 'NEW', line: 1, resolvable: true, resolved: false, outdated: false,
        comments: [{ author: 'alice', body: 'Why no cleanup?' }, { author: 'octocat', body: 'It never closes.' }]
      }]
    }))
  };
  const detail = {
    task: { currentIterationId: 'iteration', projection: { agentReview: {
      status: 'NEEDS_CHANGES', runId: REVIEW, reviewedGitSnapshotId: 'git-1',
      result: { schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'One leak.',
        findings: [{ id: 'leak', severity: 'MAJOR', title: 'Listener leaks', explanation: 'It is never removed.', path: 'feature.ts', line: 1 }] },
      walkthrough: { status: 'STORED', reviewRunId: REVIEW, artifactId: 'walkthrough' }
    } } },
    gitSnapshots: [{ id: 'git-1', iterationId: 'iteration', capturedAt: '2026-10-23T10:00:00.000Z', diffArtifactId: 'diff' }],
    reviewRollups: [{ iterationId: 'iteration', observedAt: '2026-10-23T10:00:00.000Z', pullRequestNumber: 82, feedback: { artifactId: 'feedback' } }]
  } as unknown as TaskDetailSnapshot;
  const subjects = new ChatSubjects(async (id) => artifacts[id]!);
  return async (subject: AskSubject) => subjectBlock(await subjects.read(detail, subject));
}

describe('what a side question is about', () => {
  it('comes with the finding or the lines and the code around them', async () => {
    const read = reviewed();
    const finding = await read({ kind: 'FINDING', reviewRunId: REVIEW, findingId: 'leak' });
    expect(finding).toContain('- id leak: [MAJOR] Listener leaks at feature.ts:1; open.');
    expect(finding).toContain('+window.addEventListener');
    expect(await read({ kind: 'LINES', path: 'feature.ts', side: 'NEW', line: 1 })).toMatch(/feature\.ts, line 1\.[\s\S]*\+window\.addEventListener/u);
    expect(await read({ kind: 'FILE', path: 'feature.ts' })).toContain('+window.addEventListener');
    // A file without a recorded change is still named.
    expect(await read({ kind: 'FILE', path: 'other.ts' })).toBe('[From Task Monki: the person asks about something in the app.\nThe question is about other.ts.]');
  });

  it('comes with the section of the walkthrough, or the discussion inside a quote that its authors cannot end', async () => {
    const read = reviewed();
    expect(await read({ kind: 'STAGE', reviewRunId: REVIEW, section: 0 })).toMatch(/section 1 of 1 [\s\S]*"Listen for x"[\s\S]*- feature\.ts/u);
    const thread = await read({ kind: 'THREAD', discussionId: 'PRRT_1' });
    const begin = thread.indexOf('----- BEGIN GITHUB DISCUSSION');
    expect(begin).toBeGreaterThan(-1);
    expect(thread.indexOf('Why no cleanup?')).toBeGreaterThan(begin);
    expect(thread).toContain('Reply from @octocat, the person asking:');
  });

  it.each([
    [{ kind: 'FINDING', reviewRunId: randomUUID(), findingId: 'leak' }, 'no longer part of the task’s current review'],
    [{ kind: 'FINDING', reviewRunId: REVIEW, findingId: 'gone' }, 'not part of the review'],
    [{ kind: 'STAGE', reviewRunId: randomUUID(), section: 0 }, 'no longer the task’s'],
    [{ kind: 'STAGE', reviewRunId: REVIEW, section: 4 }, 'not part of the walkthrough'],
    [{ kind: 'THREAD', discussionId: 'PRRT_2' }, 'no longer part of the pull request']
  ] as Array<[AskSubject, string]>)('is refused where the task does not have it any more: %o', async (subject, words) => {
    await expect(reviewed()(subject)).rejects.toThrow(words);
  });

  it('is taken from a client only in one of its known shapes', () => {
    expect(askSubject(undefined)).toBeUndefined();
    expect(askSubject({ kind: 'LINES', path: 'a.ts', side: 'OLD', line: 2, endLine: 4, extra: 'x' })).toEqual({ kind: 'LINES', path: 'a.ts', side: 'OLD', line: 2, endLine: 4 });
    for (const value of [
      null, [], { kind: 'OTHER' }, { kind: 'FINDING', reviewRunId: 'run', findingId: 'leak' }, { kind: 'FILE', path: ' ' },
      { kind: 'LINES', path: 'a.ts', side: 'NEW', line: 3, endLine: 2 }, { kind: 'STAGE', reviewRunId: REVIEW, section: -1 }
    ]) expect(() => askSubject(value)).toThrow('Ask about a valid');
  });
});
