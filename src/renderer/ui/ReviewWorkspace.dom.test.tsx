import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_REVIEW_DRAFT, type ArtifactDescriptor, type TaskReviewDraft } from '../../shared/contracts';
import type { DiscussionView } from '../model/pullRequestFeedback';
import { planReviewRequest } from '../model/reviewFollowUp';
import type { ReviewRoundView } from '../model/reviewRounds';
import { lineAnchor, type ReviewFindingView } from '../model/reviewWorkspace';
import { ReviewWorkspace, type ReviewWorkspaceProps } from './ReviewWorkspace';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import { pieces } from '../parts/piece';
import { waits } from '../test/rank';
import { NotifyProvider } from './NotifyContext';

const api = { readArtifact: vi.fn(), readReviewChanges: vi.fn(), listTaskCommits: vi.fn(), readTaskCommitDiff: vi.fn() };
function artifact(id = 'diff-1'): ArtifactDescriptor {
  return { id, taskId: 'task-1', kind: 'diff', byteCount: 256, createdAt: '2026-07-07T10:10:00.000Z', updatedAt: '2026-07-07T10:10:00.000Z' };
}

function section(label: string, body: string): string {
  return `## ${label}\n\n${body}\n`;
}

function fileDiff(path: string, hunk: string): string {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}`;
}

function diffFor(path: string, added = 'new'): string {
  return `# Git diff evidence\n\n${section('Committed diff', fileDiff(path, `@@ -1 +1 @@\n-old\n+${added}`))}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`;
}

const finding: ReviewFindingView = {
  id: 'f1', severity: 'MAJOR', title: 'Limiter state is per process', explanation: 'Each replica keeps its own buckets.',
  recommendation: 'Keep buckets in Redis.', path: 'src/rateLimit.ts', line: 1, state: 'OPEN'
};
const suggestion: ReviewFindingView = {
  id: 'f2', severity: 'MINOR', title: 'Name the limit', explanation: 'A bare number.', path: 'src/rateLimit.ts', line: 1, state: 'OPEN'
};

function Harness(overrides: Partial<ReviewWorkspaceProps> & { onSubmit?(draft: TaskReviewDraft): void }) {
  const [draft, setDraft] = useState<TaskReviewDraft>(EMPTY_REVIEW_DRAFT);
  const review = 'review' in overrides ? overrides.review : { status: 'NEEDS_CHANGES' as const, reviewedAt: '2026-07-07T10:12:00.000Z', runId: 'review-1' };
  const findings = overrides.findings ?? [finding];
  const findingsSendable = review?.status !== 'STALE' && review?.status !== 'RUNNING';
  return (
    <ReviewWorkspace
      taskId={`task-${Math.random()}`}
      currentDiffArtifactId="diff-1"
      artifacts={[artifact()]}
      draft={draft}
      onDraftChange={setDraft}
      plan={planReviewRequest(findings, draft, { runId: review?.runId, findingsSendable, asksForChanges: false }, overrides.discussions ?? [])}
      findingsSendable={findingsSendable}
      requestChanges={{ instruction: () => 'Address the review.', onSubmit: () => overrides.onSubmit?.(draft) }}
      {...overrides}
      review={review}
      findings={findings}
    />
  );
}

const render = renderWithHost(testHost(api));

describe('ReviewWorkspace captured diff states', () => {
  beforeEach(() => {
    api.readArtifact.mockReset();
    window.localStorage.clear();
  });

  it('never reports no changes when the captured diff cannot be read', async () => {
    api.readArtifact.mockRejectedValueOnce(new Error('artifact unavailable'));
    render(<Harness findings={[]} />);

    expect(await screen.findByText('The changes could not be read.')).toBeDefined();
    expect(screen.queryByText('No changes in this scope.')).toBeNull();
  });

  it('does not turn an incomplete capture without paths into an empty one', async () => {
    api.readArtifact.mockResolvedValueOnce('# Git diff evidence\n\n## Committed diff unavailable\n\ngit failed\n');
    render(<Harness findings={[]} />);

    expect(await screen.findByText('The changes could not be read fully.')).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain('could not be read');
    expect(screen.queryByText('No changes in this scope.')).toBeNull();
  });

  it('does not show paths from a previous capture while the next one loads', async () => {
    let resolveSecond: (text: string) => void = () => undefined;
    api.readArtifact
      .mockResolvedValueOnce(diffFor('src/first.ts'))
      .mockReturnValueOnce(new Promise<string>((resolve) => { resolveSecond = resolve; }));
    const { rerender } = render(<Harness findings={[]} />);
    expect(await screen.findByRole('region', { name: 'src/first.ts' })).toBeDefined();

    rerender(<Harness findings={[]} currentDiffArtifactId="diff-2" artifacts={[artifact('diff-2')]} />);
    expect(screen.queryByRole('region', { name: 'src/first.ts' })).toBeNull();
    expect(screen.getAllByText('Loading').length).toBeGreaterThan(0);

    await act(async () => { resolveSecond(diffFor('src/second.ts')); });
    expect(screen.getByRole('region', { name: 'src/second.ts' })).toBeDefined();
  });

  it('states whether each changed line was added or removed without relying on colour', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/first.ts'));
    render(<Harness findings={[]} />);

    expect(await screen.findByText((_, element) => element?.tagName === 'CODE' && element.textContent === 'Removed: old')).toBeDefined();
    expect(screen.getByText((_, element) => element?.tagName === 'CODE' && element.textContent === 'Added: new')).toBeDefined();
  });

  it('says on a file’s head when its added lines hide characters no reader sees', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/access.ts', "const role = 'user‮';"));
    render(<Harness findings={[]} />);

    const file = await screen.findByRole('region', { name: 'src/access.ts' });
    expect(within(file).getByText('Invisible characters')).toBeDefined();
  });

  it('shows a file that was left out of the commits last, uncounted and without a Viewed box', async () => {
    const added = (path: string) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+new\n`;
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Committed diff', fileDiff('src/work.ts', '@@ -1 +1 @@\n-old\n+new'))}\n${section('Staged diff', 'No staged diff.')}\n${
      section('Unstaged diff', `${fileDiff('src/work.ts', '@@ -1 +1 @@\n-new\n+newer')}\n${added('a-scratch.ts')}`)}`);
    // Its last change was left out too, but a commit has the file: it is part of the change.
    render(<Harness findings={[]} leftOut={['a-scratch.ts', 'src/work.ts']} />);
    const file = await screen.findByRole('region', { name: 'a-scratch.ts' });
    expect(within(file).queryByRole('checkbox', { name: 'Viewed' })).toBeNull();
    expect(within(screen.getByRole('region', { name: 'src/work.ts' })).getByRole('checkbox', { name: 'Viewed' })).toBeDefined();
    expect(screen.getByRole('tab', { name: /^Files/u }).textContent).toBe('Files1');
    expect([...document.querySelectorAll('[data-file]')].map((row) => row.getAttribute('data-file'))).toEqual(['work.ts', 'a-scratch.ts']);
    expect(screen.getAllByText('Left out')).toHaveLength(2);
  });

  it('labels an earlier capture and leaves findings, comments and requests out of it', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onBack = vi.fn();
    render(<Harness historical={{ capturedAt: '2026-07-07T09:00:00.000Z', headSha: 'c'.repeat(40), onBack }} />);

    expect(await screen.findByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.getByText('Earlier version')).toBeDefined();
    expect(screen.queryByText('Limiter state is per process')).toBeNull();
    expect(screen.queryByRole('button', { name: /Comment on/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to current changes' }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe('ReviewWorkspace findings, comments and the request', () => {
  beforeEach(() => {
    api.readArtifact.mockReset();
    window.localStorage.clear();
  });

  it('shows the agent\'s answers to the last request and a re-review\'s resolved, still-open and new findings', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onReply = vi.fn();
    render(<Harness
      findings={[{ ...finding, previousFindingId: 'old-leak' }, suggestion]}
      resolvedFindings={[{ previousFindingId: 'naming', title: 'Unclear name', note: 'Renamed.' }]}
      brief={{
        asked: 'Rate-limit the API.',
        round: {
          key: 'request-1',
          request: { reviewRunId: 'review-1', items: [
            { number: 1, kind: 'FINDING', findingId: 'f1', severity: 'MAJOR', title: 'Limiter state is per process', path: 'src/rateLimit.ts', line: 1 },
            { number: 2, kind: 'COMMENT', path: 'src/rateLimit.ts', side: 'NEW', line: 1, text: 'Which window?' }
          ] },
          answers: [{ item: 1, outcome: 'FIXED', note: 'Moved to Redis.' }, { item: 2, outcome: 'NEEDS_DECISION', note: 'One minute or five?' }],
          onReply
        }
      }}
    />);

    const answers = await screen.findByRole('list', { name: 'Answers to the review request' });
    expect(within(answers).getByText('Fixed')).toBeDefined();
    expect(within(answers).getByText('Moved to Redis.')).toBeDefined();
    expect(within(answers).getByText('Needs your decision')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(onReply).toHaveBeenCalled();

    const thread = await screen.findByRole('article', { name: 'Major finding: Limiter state is per process' });
    expect(within(thread).getByText('Still open')).toBeDefined();
    expect(within(screen.getByRole('article', { name: 'Minor finding: Name the limit' })).getByText('New')).toBeDefined();
    // What the re-review resolved is settled: folded at the end of the Feedback list until opened.
    fireEvent.click(screen.getByRole('tab', { name: /^Feedback/ }));
    const settled = within(screen.getByRole('navigation', { name: 'Feedback' })).getByRole('region', { name: 'Settled' });
    expect(within(settled).queryByText('Unclear name')).toBeNull();
    fireEvent.click(within(settled).getByRole('button', { name: /Settled/ }));
    expect(within(settled).getByText('Unclear name').closest('li')?.textContent).toContain('Resolved');
  });

  it('shows a finding under its line and dismisses it with a reason, or a reason and a note', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onDismiss = vi.fn(async () => undefined);
    render(<Harness findings={[finding, suggestion]} onDismissFinding={onDismiss} />);

    const thread = await screen.findByRole('article', { name: 'Major finding: Limiter state is per process' });
    expect(thread.closest(pieces('review-line'))?.querySelector('code')?.textContent).toBe('Added: new');
    const openDismiss = async (article: HTMLElement) => {
      const trigger = within(article).getByRole('button', { name: 'Dismiss this finding' });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      return screen.findByRole('menu', { name: 'Dismiss this finding' });
    };

    const menu = await openDismiss(thread);
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: 'Incorrect' })); });
    expect(onDismiss).toHaveBeenLastCalledWith('f1', 'NOT_A_PROBLEM');

    // D on the focused finding opens the reason and note.
    const minor = screen.getByRole('article', { name: 'Minor finding: Name the limit' });
    act(() => minor.focus());
    fireEvent.keyDown(minor, { key: 'd' });
    fireEvent.click(within(minor).getByRole('radio', { name: 'Intentional' }));
    fireEvent.change(within(minor).getByLabelText('A note for the next review (optional)'), { target: { value: 'Matches the codebase' } });
    await act(async () => { fireEvent.click(within(minor).getByRole('button', { name: 'Dismiss' })); });
    expect(onDismiss).toHaveBeenLastCalledWith('f2', 'ACCEPTED', 'Matches the codebase');
  });

  it('sends Minor and Nit findings only once the person adds them', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onSubmit = vi.fn();
    render(<Harness findings={[finding, suggestion]} onSubmit={onSubmit} />);

    const minor = await screen.findByRole('article', { name: 'Minor finding: Name the limit' });
    expect(screen.getByRole('button', { name: /^1 fix/ })).toBeDefined();
    fireEvent.click(within(minor).getByRole('button', { name: 'Add to request' }));
    expect(screen.getByRole('button', { name: /^2 fixes/ })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ includedFindingIds: ['f2'], reviewRunId: 'review-1' }));
  });

  it('saves a comment to the draft and sends it with the note', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Comment on line 1' }));
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Return seconds here.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(screen.getByText('Return seconds here.')).toBeDefined();
    expect(screen.getByRole('button', { name: /^1 fix, 1 comment/ })).toBeDefined();

    fireEvent.change(screen.getByLabelText('A note for the agent'), { target: { value: 'Keep the signature.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      note: 'Keep the signature.',
      comments: [expect.objectContaining({ path: 'src/rateLimit.ts', side: 'NEW', line: 1, text: 'Return seconds here.' })]
    }));
  });

  it('comments on a removed line and on a range dragged across line numbers', async () => {
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Unstaged diff', fileDiff('src/a.ts', '@@ -1,2 +1,3 @@\n-gone\n+one\n+two\n+three'))}`);
    const onSubmit = vi.fn();
    render(<Harness findings={[]} onSubmit={onSubmit} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Comment on removed line 1' }));
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Why was this removed?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));

    // Press the first added line's number and drag to the third: one comment covers the range.
    const first = screen.getByRole('button', { name: 'Comment on line 1' }).parentElement!;
    const third = screen.getByRole('button', { name: 'Comment on line 3' }).parentElement!;
    fireEvent.pointerDown(first, { button: 0 });
    fireEvent.pointerOut(first, { relatedTarget: third });
    fireEvent.pointerOver(third, { relatedTarget: first });
    fireEvent.pointerUp(window);
    expect(screen.getByText('Lines 1–3')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Collapse these.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));

    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ comments: [
      expect.objectContaining({ side: 'OLD', line: 1, text: 'Why was this removed?' }),
      expect.objectContaining({ side: 'NEW', line: 1, endLine: 3, text: 'Collapse these.' })
    ] }));
  });

  it('opens one composer when a file shows the same line number in two Git layers', async () => {
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Committed diff', fileDiff('src/a.ts', '@@ -1 +1 @@\n-old\n+committed'))}\n${section('Unstaged diff', fileDiff('src/a.ts', '@@ -1 +1 @@\n-committed\n+unstaged'))}`);
    render(<Harness findings={[]} />);

    fireEvent.click((await screen.findAllByRole('button', { name: 'Comment on line 1' }))[0]!);
    expect(screen.getAllByLabelText('Comment')).toHaveLength(1);
  });

  it('gives the keys back to the file\'s menu when a comment on the whole file is closed', async () => {
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Unstaged diff', fileDiff('src/a.ts', '@@ -1 +1 @@\n-gone\n+one'))}`);
    render(<Harness findings={[]} />);
    const menu = await screen.findByRole('button', { name: 'Options for src/a.ts' });
    menu.focus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Comment on file' }));
    const field = await screen.findByLabelText('Comment');
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(document.activeElement).toBe(menu);
  });

  it('never loses what the person writes: Escape leaves written words and C returns to them, a wider range keeps them, and an empty comment closes', async () => {
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Unstaged diff', fileDiff('src/a.ts', '@@ -1,2 +1,3 @@\n-gone\n+one\n+two\n+three'))}`);
    render(<Harness findings={[]} />);
    await screen.findByRole('region', { name: 'src/a.ts' });
    const number = (value: string) => screen.getByRole('button', { name: `Comment on line ${value}` }).parentElement!;
    // jsdom has no PointerEvent, so a mouse event of the pointer's type carries the press and its Shift.
    const press = (value: string, shiftKey = false) => {
      fireEvent(number(value), new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, shiftKey }));
      fireEvent.pointerUp(window);
    };

    // Pressing a number puts the caret in a comment on its line; with nothing written, Escape closes it.
    press('1');
    let field = screen.getByLabelText('Comment') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByLabelText('Comment')).toBeNull();

    // Once something is written, Escape keeps it and hands the keys back to the review; C returns the caret.
    press('1');
    field = screen.getByLabelText('Comment') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: 'Collapse these.' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    const composer = field.closest('form')!;
    expect((screen.getByLabelText('Comment') as HTMLTextAreaElement).value).toBe('Collapse these.');
    expect(document.activeElement).toBe(composer);
    fireEvent.keyDown(composer, { key: 'c' });
    expect(document.activeElement).toBe(field);

    // Shift on another number widens the lines the comment is about, and its words come along.
    press('3', true);
    expect(screen.getByText('Lines 1–3')).toBeDefined();
    expect((screen.getByLabelText('Comment') as HTMLTextAreaElement).value).toBe('Collapse these.');

    // Cancelled, it goes, and the keys go back to the line it was under.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Comment')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Comment on line 3' }));
  });

  it('gives the keys to a saved comment, and deletes one with a way back where it was', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    render(<Harness findings={[]} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Comment on line 1' }));
    const field = screen.getByLabelText('Comment');
    fireEvent.change(field, { target: { value: 'Return seconds here.' } });
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    // Saved, it holds the keys where it was written.
    const band = document.querySelector<HTMLElement>('[data-comment-id]')!;
    expect(document.activeElement).toBe(band);
    expect(screen.getByRole('button', { name: /^1 comment/ })).toBeDefined();

    // Deleted, it leaves the request and folds to a line whose Restore takes the keys; restored, it is back.
    fireEvent.click(within(band).getByRole('button', { name: 'Delete comment' }));
    expect(screen.queryByRole('button', { name: /^1 comment/ })).toBeNull();
    const restore = screen.getByRole('button', { name: 'Restore' });
    expect(document.activeElement).toBe(restore);
    fireEvent.click(restore);
    expect(screen.getByRole('button', { name: /^1 comment/ })).toBeDefined();
    expect(document.activeElement?.textContent).toContain('Return seconds here.');
  });

  it('reads the person’s comment as every comment reads, and says its line once that line is not shown', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    render(<Harness findings={[]} draft={{ ...EMPTY_REVIEW_DRAFT, comments: [{ id: 'far', path: 'src/rateLimit.ts', side: 'NEW', line: 40, text: 'Cap the `burst`.' }] }} />);

    await screen.findByRole('region', { name: 'src/rateLimit.ts' });
    const band = within(document.querySelector<HTMLElement>('[data-comment-id="far"]')!);
    expect(band.getByText('Line 40')).toBeDefined();
    expect(band.getByText('burst').tagName).toBe('CODE');
  });

  it('collapses a viewed file but keeps its open findings in view', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    render(<Harness />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Viewed' }));
    expect(screen.queryByText((_, element) => element?.tagName === 'CODE' && element.textContent === 'Added: new')).toBeNull();
    const file = screen.getByRole('region', { name: 'src/rateLimit.ts' });
    expect(screen.getByRole('tab', { name: /1 of 1 viewed/ })).toBeDefined();

    fireEvent.click(within(file).getByRole('button', { name: /Limiter state is per process/ }));
    expect(await screen.findByRole('article', { name: 'Major finding: Limiter state is per process' })).toBeDefined();
  });

  it('shows exactly what will be sent before sending it', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    render(<Harness findings={[finding, suggestion, { ...suggestion, id: 'f3', title: 'Old idea', state: 'DISMISSED', dismissal: { reason: 'NOT_A_PROBLEM', decidedAt: '2026-07-07T10:13:00.000Z' } }]} />);

    fireEvent.click(await screen.findByRole('button', { name: /^1 fix/ }));
    const sheet = screen.getByRole('dialog', { name: 'Request changes' });
    expect(within(within(sheet).getByRole('region', { name: 'To fix' })).getByText('Limiter state is per process')).toBeDefined();
    const leftOut = within(sheet).getByRole('region', { name: 'Left out' });
    expect(within(leftOut).getByText('Suggestion')).toBeDefined();
    expect(within(leftOut).getByText('Marked incorrect')).toBeDefined();
    expect(within(sheet).getByText('Address the review.')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Request changes' })).toBeNull();
  });

  it('keeps an out-of-date review’s findings as context and still sends the person’s comments', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onSubmit = vi.fn();
    render(<Harness review={{ status: 'STALE', runId: 'review-1' }} onDismissFinding={vi.fn()} onAskAboutFinding={vi.fn()} onSubmit={onSubmit} />);

    const thread = await screen.findByRole('article', { name: /Limiter state is per process/ });
    expect(within(thread).queryByRole('button', { name: 'Dismiss this finding' })).toBeNull();
    expect(within(thread).queryByRole('button', { name: 'Ask about this finding' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^1 fix/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request changes' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 1' }));
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Still wrong.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(screen.getByRole('button', { name: /^1 comment/ })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('settles an answered item only when the person accepts its answer, and sends one again as their own comment', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const round: Omit<ReviewRoundView, 'accepted'> = {
      messageId: 'request-1', reviewRunId: 'review-1', at: '2026-07-07T10:00:00.000Z', answeredAt: '2026-07-07T10:20:00.000Z',
      request: { reviewRunId: 'review-1', items: [
        { number: 1, kind: 'FINDING', findingId: 'f1', severity: 'MAJOR', title: 'Limiter state is per process', path: 'src/rateLimit.ts', line: 1 },
        { number: 2, kind: 'COMMENT', path: 'src/rateLimit.ts', side: 'NEW', line: 1, text: 'Which window?' }
      ] },
      answers: [{ item: 1, outcome: 'FIXED', note: 'Moved to Redis.' }, { item: 2, outcome: 'NOT_CHANGED', note: 'One minute stays.' }]
    };
    const decided: Array<[number, string]> = [];
    const onSubmit = vi.fn();
    function Answered() {
      const [accepted, setAccepted] = useState<ReadonlySet<number>>(new Set());
      const onDecide = async (item: number, kind: 'ACCEPT' | 'REOPEN') => {
        decided.push([item, kind]);
        setAccepted((current) => new Set(kind === 'ACCEPT' ? [...current, item] : [...current].filter((number) => number !== item)));
      };
      return <Harness review={{ status: 'STALE', runId: 'review-1' }} onSubmit={onSubmit} answers={{ agent: 'Codex', round: { ...round, accepted }, onDecide }}
        brief={{ round: { key: round.messageId, request: round.request, answers: round.answers, accepted } }} />;
    }
    render(<Answered />);

    // The agent's answer is the band's state under its mark, and its note is quoted under its name.
    const finding = await screen.findByRole('article', { name: 'Major finding: Limiter state is per process' });
    expect(within(finding).getByText('Fixed')).toBeDefined();
    expect(within(finding).getByText('Moved to Redis.').closest('figure')?.textContent).toContain('Codex');
    // The person's comment went with the request, so it is back on its line with its own answer.
    const comment = document.querySelector<HTMLElement>('[data-comment-id="request:request-1:2"]')!;
    expect(within(comment).getByText('Which window?')).toBeDefined();
    expect(within(comment).getByText('Not changed')).toBeDefined();
    expect(within(comment).queryByRole('button', { name: 'Edit comment' })).toBeNull();

    // The agent's Fixed settles nothing; accepting it does, and folds the finding to a line the brief agrees with.
    fireEvent.click(within(finding).getByRole('button', { name: 'Accept answer' }));
    await waitFor(() => expect(document.querySelector('[data-finding-id="f1"]')?.textContent).toContain('Accepted'));
    expect(decided).toEqual([[1, 'ACCEPT']]);
    // The control went with the fold; the finding kept the keys.
    expect(document.activeElement).toBe(document.querySelector('[data-finding-id="f1"]'));
    const answers = screen.getByRole('list', { name: 'Answers to the review request' });
    expect(within(answers).getByText('Accepted')).toBeDefined();
    expect(within(answers).getByText('Not changed')).toBeDefined();
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-finding-id="f1"]')!).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(screen.getByRole('article', { name: 'Major finding: Limiter state is per process' })).toBeDefined());
    expect(decided).toEqual([[1, 'ACCEPT'], [1, 'REOPEN']]);

    // Sent again, an answered item is the person's comment on its lines, starting from a quote of it; an out-of-date
    // review's finding never goes as a finding again.
    fireEvent.click(within(screen.getByRole('article', { name: 'Major finding: Limiter state is per process' })).getByRole('button', { name: 'Add to request' }));
    const field = screen.getByLabelText('Comment') as HTMLTextAreaElement;
    expect(field.value).toBe('> Limiter state is per process\n\n');
    expect(field.selectionStart).toBe(field.value.length);
    fireEvent.change(field, { target: { value: `${field.value}Still one bucket per replica.` } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      includedFindingIds: [],
      comments: [expect.objectContaining({ path: 'src/rateLimit.ts', side: 'NEW', line: 1, text: '> Limiter state is per process\n\nStill one bucket per replica.' })]
    }));
  });

  it('shows every change for an out-of-date review when nothing changed since it, never an empty scope', async () => {
    api.readArtifact.mockImplementation(async () => diffFor('src/rateLimit.ts'));
    render(<Harness
      review={{ status: 'STALE', runId: 'review-1' }}
      artifacts={[artifact('diff-1'), artifact('diff-0')]}
      reviewedDiffArtifactId="diff-0"
    />);

    expect(await screen.findByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.queryByText('Nothing changed since the review.')).toBeNull();
    expect(screen.getByRole('button', { name: /Changes to show/ }).textContent).toContain('All changes');
  });

  it('leads with the changes since an out-of-date review when there are some', async () => {
    api.readArtifact.mockImplementation(async ({ artifactId }: { artifactId: string }) => artifactId === 'diff-0'
      ? `# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-old\n+new')}\n${fileDiff('src/other.ts', '@@ -1 +1 @@\n-a\n+b')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`
      : `# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-old\n+newer')}\n${fileDiff('src/other.ts', '@@ -1 +1 @@\n-a\n+b')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`);
    render(<Harness
      review={{ status: 'STALE', runId: 'review-1' }}
      artifacts={[artifact('diff-1'), artifact('diff-0')]}
      reviewedDiffArtifactId="diff-0"
    />);

    expect(await screen.findByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'src/other.ts' })).toBeNull();
    expect(screen.getByRole('button', { name: /Changes to show/ }).textContent).toContain('Since the review');
  });

  it('shows exactly what changed since the review from the code it read, and the previous round once a re-review is current', async () => {
    api.readArtifact.mockImplementation(async () => `# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/rateLimit.ts', '@@ -1,2 +1,2 @@\n-old\n+newer\n keep')}\n${fileDiff('src/other.ts', '@@ -1 +1 @@\n-a\n+b')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`);
    // Only the line changed since the review: "new", which the review read, became "newer".
    api.readReviewChanges.mockResolvedValue({ status: 'READY', reviewRunId: 'review-1', tree: 'tree-1', diff: fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-new\n+newer') });
    const { rerender } = render(<Harness
      review={{ status: 'STALE', runId: 'review-1' }}
      changesSince={{ reviewRunId: 'review-1', label: 'Since the review', refreshKey: 'git-2' }}
    />);

    const file = await screen.findByRole('region', { name: 'src/rateLimit.ts' });
    expect(screen.queryByRole('region', { name: 'src/other.ts' })).toBeNull();
    expect(screen.getByRole('button', { name: /Changes to show/ }).textContent).toContain('Since the review');
    expect([...file.querySelectorAll('code')].map((code) => code.textContent)).toEqual(expect.arrayContaining(['Removed: new', 'Added: newer']));
    expect([...file.querySelectorAll('code')].map((code) => code.textContent)).not.toContain('Removed: old');
    // A removed line here is the reviewed code's, so it takes no comment; the new line does.
    expect(within(file).queryByRole('button', { name: 'Comment on removed line 1' })).toBeNull();
    expect(within(file).getByRole('button', { name: 'Comment on line 1' })).toBeDefined();
    expect(api.readReviewChanges).toHaveBeenCalledWith({ taskId: expect.any(String), reviewRunId: 'review-1' });
    // Before a walkthrough the Guide reads the whole change as the code is now, whatever the Diff shows.
    fireEvent.click(screen.getByRole('tab', { name: 'Guide' }));
    expect(screen.getByRole('region', { name: 'src/other.ts' })).toBeDefined();
    const facts = screen.getByRole('region', { name: 'src/rateLimit.ts' });
    fireEvent.click(within(facts).getByRole('button', { name: 'Expand src/rateLimit.ts' }));
    expect([...facts.querySelectorAll('code')].map((code) => code.textContent)).toEqual(expect.arrayContaining(['Removed: old', 'Added: newer']));
    expect(within(facts).getByRole('button', { name: 'Comment on removed line 1' })).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'Diff' }));

    // Once a re-review is current, the previous round is offered, not led with.
    rerender(<Harness
      review={{ status: 'PASSED', runId: 'review-2' }}
      changesSince={{ reviewRunId: 'review-1', label: 'Since the last review', refreshKey: 'git-2' }}
    />);
    expect(await screen.findByRole('region', { name: 'src/other.ts' })).toBeDefined();
    expect(screen.getByRole('button', { name: /Changes to show/ }).textContent).toContain('All changes');
  });

  it('puts an answered comment on the line of the reviewed code it was written on, and sends one again on the row the diff shows', async () => {
    api.readArtifact.mockImplementation(async () => `# Git diff evidence\n\n${section('Committed diff', fileDiff('src/cli.js', '@@ -0,0 +1,5 @@\n+const usage = \'Usage\';\n+\n+const name = process.argv[2];\n+console.log(name ? greet(name) : usage);\n+export {};'))}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`);
    // The agent put two lines above the ones the person commented on: lines 1 and 2 of the reviewed code are now 3 and 4.
    api.readReviewChanges.mockResolvedValue({
      status: 'READY', reviewRunId: 'review-1', tree: 'tree-1',
      diff: fileDiff('src/cli.js', "@@ -1,3 +1,5 @@\n+const usage = 'Usage';\n+\n const name = process.argv[2];\n-console.log(greet(name));\n+console.log(name ? greet(name) : usage);\n export {};")
    });
    const round: ReviewRoundView = {
      messageId: 'request-1',
      at: '2026-07-07T10:20:00.000Z',
      request: { reviewRunId: 'review-1', items: [
        { number: 1, kind: 'COMMENT', path: 'src/cli.js', side: 'NEW', line: 2, text: 'Print the usage without a name.' },
        { number: 2, kind: 'COMMENT', path: 'src/cli.js', side: 'NEW', line: 1, text: 'Read the name once.' }
      ] },
      answers: [{ item: 1, outcome: 'FIXED', note: 'It prints the usage now.' }, { item: 2, outcome: 'NOT_CHANGED', note: 'It is read once.' }],
      answeredAt: '2026-07-07T10:25:00.000Z',
      reviewRunId: 'review-1',
      accepted: new Set()
    };
    const onSubmit = vi.fn();
    // One task throughout, so what changed since the review is read once, as on a task page.
    render(<Harness
      taskId="task-cli"
      findings={[]}
      review={{ status: 'STALE', runId: 'review-1' }}
      changesSince={{ reviewRunId: 'review-1', label: 'Since the review', refreshKey: 'git-2' }}
      answers={{ agent: 'Codex', round }}
      onSubmit={onSubmit}
    />);

    const file = await screen.findByRole('region', { name: 'src/cli.js' });
    const band = (text: string) => within(file).getByText(text).closest<HTMLElement>('[data-comment-id]')!;
    await within(file).findByText('Print the usage without a name.');
    expect(band('Print the usage without a name.').closest(pieces('review-line'))!.querySelector('code')!.textContent).toBe('Removed: console.log(greet(name));');

    // Sent again, a comment is on the row its band sits under, as the diff shows it: line 3 now, never the 1 the review read.
    const write = (words: string) => {
      const field = screen.getByLabelText('Comment') as HTMLTextAreaElement;
      fireEvent.change(field, { target: { value: `${field.value}${words}` } });
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    };
    // A comment opened elsewhere and left empty moves to the item, and starts from its quote all the same.
    fireEvent.click(within(file).getByRole('button', { name: 'Comment on line 5' }));
    fireEvent.click(within(band('Read the name once.')).getByRole('button', { name: 'Add to request' }));
    write('Still twice.');
    // A removed line takes no comment here, so one about it goes on its file.
    fireEvent.click(within(band('Print the usage without a name.')).getByRole('button', { name: 'Add to request' }));
    write('Check the empty name too.');
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    const [comment, onFile] = onSubmit.mock.calls[0]![0].comments;
    expect(comment).toEqual(expect.objectContaining({ path: 'src/cli.js', side: 'NEW', line: 3, text: '> Read the name once.\n\nStill twice.' }));
    expect(onFile).toEqual(expect.objectContaining({ path: 'src/cli.js', side: 'NEW', text: '> Print the usage without a name.\n\nCheck the empty name too.' }));
    expect(onFile.line).toBeUndefined();
  });

  it('says when the agent is waiting on the person instead of the review’s verdict', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onOpen = vi.fn();
    const { rerender } = render(<Harness review={{ status: 'NEEDS_CHANGES', runId: 'review-1', working: true }} />);
    expect(await screen.findByText('Fixing review feedback')).toBeDefined();

    rerender(<Harness review={{ status: 'NEEDS_CHANGES', runId: 'review-1', working: true }} agentRequest={{ label: 'Codex asked a question', action: 'Go to request', onOpen }} />);
    expect(screen.getByText('Codex asked a question')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Go to request' }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});

describe('ReviewWorkspace pull request discussions', () => {
  beforeEach(() => {
    api.readArtifact.mockReset();
  });
  const discussion = (id: string, extra: Partial<DiscussionView> = {}): DiscussionView => ({
    id, kind: 'THREAD', provider: 'GITHUB', path: 'src/rateLimit.ts', side: 'NEW', line: 1, resolvable: true, resolved: false,
    outdated: false, open: true, url: `https://github.com/acme/widgets/pull/9#${id}`, commentCount: 2,
    comments: [
      { author: 'alice', createdAt: '2026-07-07T09:00:00.000Z', body: 'Return **seconds** here.', truncated: false },
      { author: 'bob', createdAt: '2026-07-07T09:30:00.000Z', body: 'Agreed.', truncated: false }
    ],
    ...extra
  });
  const resolved = discussion('done', {
    resolved: true, open: false, commentCount: 1, comments: [{ author: 'carol', body: 'Rename the limiter.', truncated: false }]
  });

  it('shows a reviewer\'s thread with its replies, sends it only once added, and folds a resolved one to a line', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const onSubmit = vi.fn();
    render(<Harness findings={[]} review={undefined} discussions={[discussion('open'), resolved]} discussionsOnLines onSubmit={onSubmit} />);

    const thread = await screen.findByRole('article', { name: 'GitHub comment by alice' });
    expect(within(thread).getByText('seconds').tagName).toBe('STRONG');
    expect(within(thread).getByText('Agreed.')).toBeDefined();
    expect(within(thread).getByRole('link', { name: 'Open on GitHub' }).getAttribute('href')).toBe('https://github.com/acme/widgets/pull/9#open');
    // On its own line, the thread does not repeat where it is.
    expect(within(thread).queryByText('Line 1')).toBeNull();
    // Other people's words go to the agent only when the person adds them.
    expect(screen.queryByRole('button', { name: 'Address comments' })).toBeNull();
    fireEvent.click(within(thread).getByRole('button', { name: 'Add to request' }));
    fireEvent.click(screen.getByRole('button', { name: /^1 GitHub comment/ }));
    const sheet = screen.getByRole('dialog', { name: 'Address comments' });
    expect(within(within(sheet).getByRole('region', { name: 'From GitHub' })).getByText('Return seconds here.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Address comments' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ includedDiscussionIds: ['open'] }));
    // Sending answers the sheet.
    expect(screen.queryByRole('dialog', { name: 'Address comments' })).toBeNull();
    // Taking out the last item empties the request, and the sheet goes with it.
    fireEvent.click(screen.getByRole('button', { name: /^1 GitHub comment/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Address comments' }))
      .getByRole('button', { name: 'Take the comment by alice out of the request' }));
    expect(screen.queryByRole('dialog', { name: 'Address comments' })).toBeNull();

    // A resolved thread is one line that opens; it cannot be added.
    const folded = screen.getByRole('button', { name: /carol/ });
    expect(folded.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(folded);
    const opened = screen.getByRole('article', { name: 'GitHub comment by carol' });
    expect(within(opened).queryByRole('button', { name: 'Add to request' })).toBeNull();
  });

  // Catches a reply that takes its draft on first focus, and stays empty when the change since the review is
  // read later.
  it('lets an inline reply the person has not changed follow its draft', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts', 'const window = 60;'));
    const answered = discussion('open', { sent: { at: '2026-07-07T10:00:00.000Z', outcome: 'FIXED', note: 'Returns seconds now.', answeredAt: '2026-07-07T10:20:00.000Z' } });
    const drafts = (body: string) => new Map([['open', { discussionId: 'open', kind: 'THREAD' as const, author: 'alice', summary: 'Return seconds here.',
      outcome: 'FIXED' as const, note: 'Returns seconds now.', body, resolvable: true }]]);
    const harness = (body: string) => (
      <Harness findings={[]} review={undefined} discussions={[answered]} discussionsOnLines answers={{ agent: 'Codex' }}
        replyDrafts={drafts(body)} onReplyToDiscussion={vi.fn(async () => undefined)} onResolveDiscussion={vi.fn(async () => undefined)} />
    );
    const mounted = render(harness(''));
    await screen.findAllByRole('article', { name: 'GitHub comment by alice' });
    const input = screen.getByRole('textbox', { name: 'Reply to alice' }) as HTMLTextAreaElement;
    fireEvent.focusIn(input);
    expect(input.value).toBe('');
    mounted.rerender(harness('Changed in 1a2b3c4.'));
    expect(input.value).toBe('Changed in 1a2b3c4.');
  });

  it('answers a thread where it is read: a reply starts from the change seen, quotes the agent for the person alone, and resolves only when asked', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts', 'const window = 60;'));
    const onReplyToDiscussion = vi.fn(async () => undefined);
    const onResolveDiscussion = vi.fn(async () => undefined);
    const suggestion = discussion('suggest', { commentCount: 1, comments: [
      { author: 'alice', createdAt: '2026-07-07T09:00:00.000Z', body: 'Name it:\n\n```suggestion\nconst windowSeconds = 60;\n```', truncated: false }
    ] });
    const answered = discussion('open', { sent: { at: '2026-07-07T10:00:00.000Z', outcome: 'FIXED', note: 'Returns seconds now.', answeredAt: '2026-07-07T10:20:00.000Z' } });
    const drafts = new Map([['open', { discussionId: 'open', kind: 'THREAD' as const, author: 'alice', summary: 'Return seconds here.',
      outcome: 'FIXED' as const, note: 'Returns seconds now.', body: 'Changed in 1a2b3c4.', resolvable: true }]]);
    render(<Harness findings={[]} review={undefined} discussions={[answered, suggestion]} discussionsOnLines answers={{ agent: 'Codex' }}
      replyDrafts={drafts} onReplyToDiscussion={onReplyToDiscussion} onResolveDiscussion={onResolveDiscussion} />);
    await screen.findAllByRole('article', { name: 'GitHub comment by alice' });
    const thread = (id: string) => document.querySelector<HTMLElement>(`article[data-discussion-id="${id}"]`)!;

    // A suggested change reads as a diff: the line it replaces, then the line it suggests.
    const figure = within(thread('suggest')).getByText('Suggested change').closest('figure')!;
    expect(within(figure).getByText('const window = 60;')).toBeDefined();
    expect(within(figure).getByText('const windowSeconds = 60;')).toBeDefined();

    // The agent's answer is the thread's state, and its words are quoted above the reply row under its name, for the person alone.
    expect(within(thread('open')).getByText('Fixed')).toBeDefined();
    expect(within(thread('open')).getByText('Returns seconds now.').closest('figure')?.textContent).toContain('Codex');
    // Every open thread ends in its reply row; R puts the caret there, and the reply starts from the change Task Monki saw.
    const input = within(thread('open')).getByRole('textbox', { name: 'Reply to alice' }) as HTMLTextAreaElement;
    expect(input.value).toBe('');
    expect(within(thread('open')).queryByRole('checkbox', { name: 'Resolve thread' })).toBeNull();
    fireEvent.focusIn(thread('open'));
    fireEvent.keyDown(thread('open'), { key: 'r' });
    expect(document.activeElement).toBe(input);
    fireEvent.focusIn(input);
    expect(input.value).toBe('Changed in 1a2b3c4.');
    // Resolving is the person's call, even on Fixed.
    const resolve = within(thread('open')).getByRole('checkbox', { name: 'Resolve thread' });
    expect((resolve as HTMLInputElement).checked).toBe(false);
    fireEvent.click(resolve);
    fireEvent.change(input, { target: { value: 'Changed in 1a2b3c4. Seconds now.' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onReplyToDiscussion).toHaveBeenCalledWith('open', 'Changed in 1a2b3c4. Seconds now.', true));
    // Posted, the row is empty again and folds back to its field.
    await waitFor(() => expect(input.value).toBe(''));
    expect(within(thread('open')).queryByRole('checkbox', { name: 'Resolve thread' })).toBeNull();

    // Resolving needs no reply: the check on the thread's head.
    const check = within(thread('suggest')).getByRole('button', { name: 'Resolve thread' });
    expect(check.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(check);
    await waitFor(() => expect(onResolveDiscussion).toHaveBeenCalledWith('suggest', true));
  });

  // Catches a reply, a resolved thread or a dismissed finding that looks enabled through an offline runner,
  // then fails.
  it('holds the person\'s decisions in place while they cannot reach the task\'s host, and sends none', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts', 'const window = 60;'));
    const onReplyToDiscussion = vi.fn(async () => undefined);
    const onResolveDiscussion = vi.fn(async () => undefined);
    const onDismissFinding = vi.fn(async () => undefined);
    const drafts = new Map([['open', { discussionId: 'open', kind: 'THREAD' as const, author: 'alice', summary: 'Return seconds here.',
      outcome: 'FIXED' as const, body: 'Changed in 1a2b3c4.', resolvable: true }]]);
    const onRun = vi.fn();
    const shown = (bar: Partial<ReviewWorkspaceProps>) => <Harness review={undefined} discussions={[discussion('open')]} discussionsOnLines replyDrafts={drafts}
      held="linux-runner is stopped" onReplyToDiscussion={onReplyToDiscussion} onResolveDiscussion={onResolveDiscussion} onDismissFinding={onDismissFinding} {...bar} />;
    const { rerender } = render(shown({}));
    const thread = (await screen.findByRole('article', { name: 'GitHub comment by alice' }));
    const resolve = within(thread).getByRole('button', { name: 'Resolve thread' }) as HTMLButtonElement;
    expect(waits(resolve)).toBe(true);
    // The reason is said once, and every held control names it.
    const reason = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(reason(resolve)).toBe('linux-runner is stopped');
    expect(screen.getAllByText('linux-runner is stopped', { ignore: '[hidden]' })).toHaveLength(1);
    // The words can be written; they go once the host can take them.
    const input = within(thread).getByRole('textbox', { name: 'Reply to alice' });
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: 'Seconds now.' } });
    const post = within(thread).getByRole('button', { name: 'Reply' }) as HTMLButtonElement;
    expect(waits(post)).toBe(true);
    expect(reason(post)).toBe('linux-runner is stopped');
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    const dismissals = screen.getAllByRole('button', { name: 'Dismiss this finding' });
    expect(dismissals.length).toBeGreaterThan(0);
    for (const dismiss of dismissals) expect(waits(dismiss)).toBe(true);
    await act(async () => undefined);

    // The bar may lead with the agent's request, or a review that can run again: the reason stays, and so does that step.
    rerender(shown({ agentRequest: { label: 'Codex asked a question', action: 'Go to request', onOpen: vi.fn() } }));
    expect(reason(within(await screen.findByRole('article', { name: 'GitHub comment by alice' })).getByRole('button', { name: 'Resolve thread' })))
      .toBe('linux-runner is stopped');
    rerender(shown({ review: { status: 'PASSED', reviewedAt: '2026-07-07T10:12:00.000Z', runId: 'review-1' },
      runReview: { label: 'Run review again', disabledReason: 'linux-runner is stopped', state: { busy: false, pending: false }, onRun } }));
    const again = await screen.findByRole('button', { name: 'Run review again' }) as HTMLButtonElement;
    expect(waits(again)).toBe(true);
    expect(reason(again)).toBe('linux-runner is stopped');
    fireEvent.click(again);
    expect(onRun).not.toHaveBeenCalled();
    expect(onReplyToDiscussion).not.toHaveBeenCalled();
    expect(onResolveDiscussion).not.toHaveBeenCalled();
    expect(onDismissFinding).not.toHaveBeenCalled();
  });

  it('keeps only what the person typed in a reply, so an answer posted elsewhere does not come back as theirs', async () => {
    api.readArtifact.mockResolvedValue(diffFor('src/rateLimit.ts'));
    // What the task keeps while it is open, as the task page holds it across visits to Review.
    const typed = new Map<string, string>();
    const onReplyTextChange = (discussionId: string, text: string | undefined) => {
      if (text === undefined) typed.delete(discussionId);
      else typed.set(discussionId, text);
    };
    const drafts = new Map([['open', { discussionId: 'open', kind: 'THREAD' as const, author: 'alice', summary: 'Return seconds here.',
      outcome: 'FIXED' as const, body: 'Changed in 1a2b3c4.', resolvable: true }]]);
    const shared = { findings: [], review: undefined, discussionsOnLines: true, replyTexts: typed, onReplyTextChange,
      onReplyToDiscussion: vi.fn(async () => undefined) };
    const first = render(<Harness {...shared} discussions={[discussion('open')]} replyDrafts={drafts} />);
    const input = await screen.findByRole('textbox', { name: 'Reply to alice' }) as HTMLTextAreaElement;
    fireEvent.focusIn(input);
    expect(input.value).toBe('Changed in 1a2b3c4.');
    first.unmount();

    // Posted from the Overview's dialog, the answer leaves the drafts and the thread waits on alice.
    render(<Harness {...shared} discussions={[discussion('open', { replied: true })]} />);
    const again = await screen.findByRole('textbox', { name: 'Reply to alice' }) as HTMLTextAreaElement;
    expect(again.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });

  it('keeps the keys on a thread when it opens, folds or shows every reply', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const long = discussion('long', { commentCount: 5, comments: ['alice', 'bob', 'carol', 'dave', 'erin'].map((author, index) => ({
      author, createdAt: `2026-07-07T09:0${index}:00.000Z`, body: `Point ${index + 1}.`, truncated: false
    })) });
    render(<Harness findings={[]} review={undefined} discussions={[resolved, long, discussion('open')]} discussionsOnLines />);
    await screen.findByRole('article', { name: 'GitHub comment by carol' });
    const thread = (id: string) => document.querySelector<HTMLElement>(`article[data-discussion-id="${id}"]`)!;
    // A control that goes away when pressed leaves the focus on its thread, where N still moves on.
    const press = (button: HTMLElement) => { button.focus(); fireEvent.click(button); };

    press(within(thread('done')).getByRole('button', { name: /Rename the limiter/ }));
    expect(document.activeElement).toBe(thread('done'));
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(document.activeElement).toBe(thread('long'));

    press(within(thread('done')).getByRole('button', { name: 'Fold' }));
    expect(document.activeElement).toBe(thread('done'));
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(document.activeElement).toBe(thread('long'));

    press(within(thread('long')).getByRole('button', { name: '3 more replies' }));
    expect(document.activeElement).toBe(thread('long'));
    expect(within(thread('long')).getByText('Point 3.')).toBeDefined();
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(document.activeElement).toBe(thread('open'));
  });

  it('shows a discussion another surface asked to see when the diff has no files', async () => {
    const onDiscussionRevealed = vi.fn();
    render(<Harness findings={[]} review={undefined} currentDiffArtifactId={undefined} discussions={[discussion('open')]}
      revealDiscussionId="open" onDiscussionRevealed={onDiscussionRevealed} />);
    const thread = await screen.findByRole('article', { name: 'GitHub comment by alice' });
    expect(within(screen.getByRole('region', { name: 'Feedback without a location' })).getByRole('article')).toBe(thread);
    await waitFor(() => expect(document.activeElement).toBe(thread));
    expect(onDiscussionRevealed).toHaveBeenCalledOnce();
  });

  it('acts with F on the thread in focus, never on a discussion focused before it', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    render(<Harness findings={[suggestion]} discussions={[discussion('open')]} discussionsOnLines />);
    const thread = await screen.findByRole('article', { name: 'GitHub comment by alice' });
    const minor = screen.getByRole('article', { name: 'Minor finding: Name the limit' });
    fireEvent.focusIn(thread);
    fireEvent.focusIn(minor);
    fireEvent.keyDown(minor, { key: 'f' });
    expect(within(minor).getByRole('button', { name: /In request/ }).getAttribute('aria-pressed')).toBe('true');
    expect(within(thread).getByRole('button', { name: 'Add to request' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('says which line a thread is about once the code it was written on may have moved, and lists threads by what happens to them', async () => {
    api.readArtifact.mockResolvedValueOnce(diffFor('src/rateLimit.ts'));
    const sent = discussion('sent', { comments: [{ author: 'dave', body: 'Cap the burst.', truncated: false }], commentCount: 1,
      sent: { at: '2026-07-07T10:00:00.000Z', outcome: 'FIXED' } });
    render(<Harness findings={[]} review={undefined} discussions={[discussion('open'), sent, resolved]} discussionsOnLines={false} />);

    const thread = await screen.findByRole('article', { name: 'GitHub comment by alice' });
    expect(within(thread).getByText('Line 1')).toBeDefined();
    expect(within(screen.getByRole('article', { name: 'GitHub comment by dave' })).getByText('Fixed')).toBeDefined();

    fireEvent.click(screen.getByRole('tab', { name: /^Feedback/ }));
    const rail = screen.getByRole('navigation', { name: 'Feedback' });
    const onGitHub = within(rail).getByRole('region', { name: 'On GitHub' });
    // What still needs a decision comes before what was sent; each row says what was said, then who said it.
    expect(within(onGitHub).getAllByRole('button').map((row) => row.textContent)).toEqual([
      expect.stringContaining('alice'), expect.stringContaining('dave')
    ]);
    expect(within(onGitHub).getAllByRole('button')[1]!.textContent).toMatch(/^Cap the burst\.dave\s*Fixed/u);
    // A resolved thread is settled, at the end and folded.
    const settled = within(rail).getByRole('region', { name: 'Settled' });
    fireEvent.click(within(settled).getByRole('button', { name: /Settled/ }));
    expect(within(settled).getByText('Rename the limiter.')).toBeDefined();
  });
});

describe('ReviewWorkspace commits and files', () => {
  const sha = (letter: string) => letter.repeat(40);
  const commits = [
    { sha: sha('a'), subject: 'Raise the limit', body: 'The old one throttled imports.', author: 'Ana', authoredAt: '2026-07-07T09:00:00.000Z' },
    { sha: sha('b'), subject: 'Rename the limiter', author: 'Ana', authoredAt: '2026-07-07T10:00:00.000Z' }
  ];
  const own = `# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/limit.ts', '@@ -1 +1 @@\n-10\n+20')}\n${fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-old\n+new')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`;

  beforeEach(() => {
    api.readArtifact.mockReset().mockResolvedValue(own);
    api.listTaskCommits.mockReset().mockResolvedValue({ status: 'READY', commits, total: 2 });
    api.readTaskCommitDiff.mockReset().mockImplementation(async ({ sha: chosen }: { sha: string }) => ({
      status: 'READY',
      sha: chosen,
      diff: chosen === sha('a') ? fileDiff('src/limit.ts', '@@ -1 +1 @@\n-10\n+20') : fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-old\n+new')
    }));
    window.localStorage.clear();
  });

  const files = () => within(screen.getByRole('navigation', { name: 'Files' })).getAllByRole('button').flatMap((row) => row.dataset.file ?? []);

  it('reads the branch commit by commit as history, from the menu and with [ and ], and back to the whole change', async () => {
    render(<Harness gitSnapshotId="snapshot-1" />);
    const scope = await screen.findByRole('button', { name: 'Changes to show' });
    await waitFor(() => expect(api.listTaskCommits).toHaveBeenCalledWith({ taskId: expect.any(String), gitSnapshotId: 'snapshot-1' }));
    scope.focus();
    fireEvent.keyDown(scope, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu', { name: 'Changes to show' });
    // The versions, then the order of the files.
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.getAttribute('aria-label'))).toEqual(['All changes', 'Raise the limit', 'Rename the limiter', 'By importance', 'By path']);
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Raise the limit' }));

    // The commit's own message stands where the brief does, over its own files; nothing is marked viewed or written on history.
    const brief = await screen.findByRole('region', { name: 'Commit' });
    expect(brief.textContent).toContain('Commit 1 of 2');
    expect(within(brief).getByText('The old one throttled imports.')).toBeDefined();
    expect(files()).toEqual(['limit.ts']);
    expect(screen.queryByRole('checkbox', { name: 'Viewed' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Comment on line/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Previous commit' }).hasAttribute('disabled')).toBe(true);

    // ] moves on once the next commit is read; the finding on its file sits at the file's top, not on a line that may since have changed.
    fireEvent.keyDown(screen.getByRole('region', { name: 'src/limit.ts' }), { key: ']' });
    await waitFor(() => expect(screen.getByRole('region', { name: 'Commit' }).textContent).toContain('Commit 2 of 2'));
    expect(files()).toEqual(['rateLimit.ts']);
    expect(within(screen.getByRole('region', { name: 'src/rateLimit.ts' })).getByRole('article', { name: 'Major finding: Limiter state is per process' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Next commit' }).hasAttribute('disabled')).toBe(true);

    scope.focus();
    fireEvent.keyDown(scope, { key: 'ArrowDown' });
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Changes to show' })).getByRole('menuitemradio', { name: 'All changes' }));
    expect(screen.queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(files()).toHaveLength(2);
    expect(screen.getAllByRole('checkbox', { name: 'Viewed' })).toHaveLength(2);
  });

  it('starts a commit at its top once it shows, and shows feedback outside it in the whole change', async () => {
    let release: (() => void) | undefined;
    api.readTaskCommitDiff.mockImplementation(({ sha: chosen }: { sha: string }) => new Promise((resolve) => {
      release = () => resolve({ status: 'READY', sha: chosen, diff: fileDiff('src/limit.ts', '@@ -1 +1 @@\n-10\n+20') });
    }));
    render(<Harness taskId="task-commits" gitSnapshotId="snapshot-1" />);
    await screen.findByRole('region', { name: 'src/limit.ts' });
    await waitFor(() => expect(api.listTaskCommits).toHaveBeenCalled());
    await act(async () => undefined);
    const scroller = document.querySelector<HTMLElement>(pieces('page-scroller'))!;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 5000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    scroller.scrollTop = 900;

    // While the commit is read, the whole change stays where the person was reading it.
    fireEvent.keyDown(scroller, { key: ']' });
    expect(scroller.scrollTop).toBe(900);
    await act(async () => { release?.(); });
    expect(await screen.findByRole('region', { name: 'Commit' })).toBeDefined();
    expect(scroller.scrollTop).toBe(0);

    // The finding is about a file the commit leaves alone: the whole change shows it.
    fireEvent.click(screen.getByRole('tab', { name: /^Feedback/ }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Feedback' })).getByRole('button', { name: /Limiter state is per process/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Commit' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Changes to show' }).textContent).toContain('All changes');
    expect(within(screen.getByRole('region', { name: 'src/rateLimit.ts' })).getByRole('article', { name: 'Major finding: Limiter state is per process' })).toBeDefined();
  });

  it('filters the files by every word typed, goes to the first with Enter, and finds the filter with /', async () => {
    render(<Harness findings={[]} />);
    await screen.findByRole('region', { name: 'src/limit.ts' });
    fireEvent.keyDown(screen.getByRole('region', { name: 'src/limit.ts' }), { key: '/' });
    const filter = screen.getByRole('searchbox', { name: 'Filter files' });
    expect(document.activeElement).toBe(filter);

    fireEvent.change(filter, { target: { value: 'RATE src' } });
    expect(files()).toEqual(['rateLimit.ts']);
    fireEvent.keyDown(filter, { key: 'Enter' });
    expect(within(screen.getByRole('navigation', { name: 'Files' })).getByRole('button', { name: /rateLimit\.ts/ }).getAttribute('aria-current')).toBe('true');
    fireEvent.change(filter, { target: { value: 'nothing here' } });
    expect(screen.getByText('No files match')).toBeDefined();
    // Escape clears the filter before it gives the keys back.
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(files()).toHaveLength(2);
  });
});

describe('ReviewWorkspace reading position', () => {
  beforeEach(() => {
    api.readArtifact.mockReset().mockResolvedValueOnce(`# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/a.ts', '@@ -1 +1 @@\n-a\n+b')}\n${fileDiff('src/b.ts', '@@ -1 +1 @@\n-c\n+d')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`);
    window.localStorage.clear();
  });

  it('marks the file being read in the navigator, and moves the mark with K and V', async () => {
    render(<Harness findings={[]} />);
    const sections = [await screen.findByRole('region', { name: 'src/a.ts' }), screen.getByRole('region', { name: 'src/b.ts' })];
    const scroller = sections[0]!.closest<HTMLElement>(pieces('page-scroller'))!;
    const navigator = screen.getByRole('navigation', { name: 'Files' });
    const rows = within(navigator).getAllByRole('button');
    // The scroller's top is at 100 and it is 600 tall, so its reading band runs to 280.
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 700 }) as DOMRect;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    const scrollTo = (tops: number[]) => {
      sections.forEach((element, index) => { element.getBoundingClientRect = () => ({ top: tops[index]!, bottom: tops[index]! + 400 }) as DOMRect; });
      fireEvent.scroll(scroller);
    };

    scrollTo([112, 522]);
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');

    // Read on until the first file has left the top: the second is read.
    scrollTo([-300, 110]);
    expect(rows[1]!.getAttribute('aria-current')).toBe('true');
    expect(rows[0]!.hasAttribute('aria-current')).toBe(false);

    // K goes back a file; V marks it viewed and moves on to the next file not viewed.
    fireEvent.keyDown(scroller, { key: 'k' });
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
    fireEvent.keyDown(scroller, { key: 'v' });
    expect((within(sections[0]!).getByRole('checkbox', { name: 'Viewed' }) as HTMLInputElement).checked).toBe(true);
    expect(rows[1]!.getAttribute('aria-current')).toBe('true');
  });

  it('marks each row with the place a walkthrough and G point at, whatever form the path comes in', async () => {
    render(<Harness findings={[]} />);
    const file = await screen.findByRole('region', { name: 'src/a.ts' });
    // A removed line and an added one with the same number are two places.
    const anchored = (side: 'NEW' | 'OLD') => file.querySelector(`[data-line-anchor="${lineAnchor('./src/a.ts', side, 1)}"]`);
    expect(anchored('OLD')?.querySelector('code')?.textContent).toBe('Removed: a');
    expect(anchored('NEW')?.querySelector('code')?.textContent).toBe('Added: b');
  });
});

describe('ReviewWorkspace showing one file', () => {
  beforeEach(() => {
    api.readArtifact.mockReset();
    window.localStorage.clear();
  });

  it('shows one file full screen, takes the focus to the next file with J and to a finding with N, and shows every file on Escape', async () => {
    api.readArtifact.mockResolvedValueOnce(`# Git diff evidence\n\n${section('Committed diff', `${fileDiff('src/rateLimit.ts', '@@ -1 +1 @@\n-old\n+new')}\n${fileDiff('src/other.ts', '@@ -1 +1 @@\n-a\n+b')}`)}\n${section('Staged diff', 'No staged diff.')}\n${section('Unstaged diff', 'No unstaged diff.')}`);
    const onFullScreenChange = vi.fn();
    render(<Harness findings={[finding]} onFullScreenChange={onFullScreenChange} />);
    await screen.findByRole('region', { name: 'src/other.ts' });

    const show = screen.getByRole('button', { name: 'Show src/rateLimit.ts full screen' });
    show.focus();
    fireEvent.click(show);
    expect(screen.getByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'src/other.ts' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Exit full screen' }));
    // The review takes the page: its toolbar, navigator and foot step aside, and the page hides its tab bar.
    expect(screen.queryByRole('tab', { name: 'Guide' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Files' })).toBeNull();
    expect(screen.queryByPlaceholderText('Add a note')).toBeNull();
    expect(onFullScreenChange).toHaveBeenLastCalledWith(true);

    fireEvent.keyDown(document.activeElement!, { key: 'j' });
    expect(screen.getByRole('region', { name: 'src/other.ts' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'src/rateLimit.ts' })).toBeNull();
    // Focus in the file that stepped aside stays in the review, so the keys keep working.
    expect(document.activeElement?.closest('[hidden]')).toBeNull();
    expect(document.activeElement?.closest('[aria-label="Review"]')).toBeTruthy();

    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(screen.getByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.queryByRole('region', { name: 'src/other.ts' })).toBeNull();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.getByRole('region', { name: 'src/rateLimit.ts' })).toBeDefined();
    expect(screen.getByRole('region', { name: 'src/other.ts' })).toBeDefined();
    expect(onFullScreenChange).toHaveBeenLastCalledWith(false);

    // The chord shows the file being read alone, and every file again.
    fireEvent.keyDown(document.activeElement!, { key: 'F', metaKey: true, shiftKey: true });
    expect(screen.queryByRole('region', { name: 'src/other.ts' })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'F', metaKey: true, shiftKey: true });
    expect(screen.getByRole('region', { name: 'src/other.ts' })).toBeDefined();
  });
});

describe('reverting what the agent changed', () => {
  const TWO = '@@ -1,3 +1,3 @@\n-old\n+new\n same\n more\n@@ -20,0 +21 @@ total()\n+late';
  beforeEach(() => { api.readArtifact.mockReset(); window.localStorage.clear(); });

  function show(props: Partial<ReviewWorkspaceProps> = {}) {
    api.readArtifact.mockResolvedValue(diffFor('unused.ts').replace(fileDiff('unused.ts', '@@ -1 +1 @@\n-old\n+new'), 'No committed diff.').replace('No unstaged diff.', fileDiff('src/total.ts', TWO)));
    const revert = { onRevert: vi.fn(async () => ({ id: 'reverted-1' })), onUndo: vi.fn(async () => undefined) };
    const notices: Array<{ message: string; undo?: () => void }> = [];
    const drawn = render(<NotifyProvider value={(message, _tone, action) => { notices.push({ message, ...(action ? { undo: action.onSelect } : {}) }); }}><Harness findings={[]} gitSnapshotId="shown" revert={revert} {...props} /></NotifyProvider>);
    return { ...drawn, revert, notices };
  }

  it('puts one change back from the row over it, and undoes it from the notice', async () => {
    const { revert, notices } = show();
    const steps = await screen.findAllByRole('button', { name: 'Revert this change' });
    expect(steps).toHaveLength(2);
    fireEvent.click(steps[1]!);
    // It is compared with the last commit, because it is not committed.
    expect(revert.onRevert).toHaveBeenCalledExactlyOnceWith({ comparison: { kind: 'all' }, path: 'src/total.ts', change: { oldStart: 20, oldCount: 0, newStart: 21, newCount: 1, uncommitted: true } });
    await waitFor(() => expect(notices.map(({ message }) => message)).toEqual(['Reverted a change in total.ts']));
    notices[0]!.undo!();
    expect(revert.onUndo).toHaveBeenCalledExactlyOnceWith('reverted-1');
  });

  it('puts the whole file back from its menu, and holds that while the agent works', async () => {
    const { revert, unmount } = show();
    const menu = async () => {
      fireEvent.keyDown(await screen.findByRole('button', { name: 'Options for src/total.ts' }), { key: 'ArrowDown' });
      return screen.findByRole('menuitem', { name: 'Revert file' });
    };
    fireEvent.click(await menu());
    expect(revert.onRevert).toHaveBeenCalledExactlyOnceWith({ comparison: { kind: 'all' }, path: 'src/total.ts' });
    unmount();
    show({ revert: { ...revert, held: 'The agent works' } });
    expect((await menu()).getAttribute('data-disabled')).toBe('');
    expect(screen.queryByRole('button', { name: 'Revert this change' })).toBeNull();
  });

  it('offers nothing where the files are only read', async () => {
    show({ readOnly: true });
    await screen.findByRole('region', { name: 'src/total.ts' });
    expect(screen.queryByRole('button', { name: 'Revert this change' })).toBeNull();
  });
});
