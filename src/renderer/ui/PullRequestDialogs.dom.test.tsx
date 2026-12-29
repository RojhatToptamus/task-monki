import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PullRequestMergeOptions } from '../../shared/pullRequestActions';
import { MergePullRequestModal, ReplyToReviewersModal } from './PullRequestDialogs';
import { waits } from '../test/rank';

describe('ReplyToReviewersModal', () => {
  it('keeps a reply that landed in view when only resolving its thread failed, and never posts it again', async () => {
    const drafts = [{ discussionId: 'PRRT_1', kind: 'THREAD' as const, author: 'alice', summary: 'Handle a null layout.', location: 'save.js:2',
      outcome: 'FIXED' as const, body: 'Changed in 1a2b3c4.', resolvable: true }];
    const onSubmit = vi.fn(async () => ({ posted: 1, resolved: 0, requested: [],
      failed: [{ discussionId: 'PRRT_1', replied: true, error: 'Replied, but the thread was not resolved: GitHub refused.' }] }));
    const modal = (current: typeof drafts) => (
      <ReplyToReviewersModal platform="GitHub" agent="Codex" drafts={current} reviewers={[]} onSubmit={onSubmit} onCancel={vi.fn()} fallbackReturnFocusRef={{ current: null }} />
    );
    const mounted = render(modal(drafts));
    const dialog = screen.getByRole('dialog', { name: 'Reply on GitHub' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post 1 reply' }));
    expect(await within(dialog).findByText('Replied, but the thread was not resolved: GitHub refused.')).toBeDefined();
    // The refresh that follows answers the discussion, so its draft leaves; what became of the reply stays in view.
    mounted.rerender(modal([]));
    expect(within(dialog).getByText('Replied, but the thread was not resolved: GitHub refused.')).toBeDefined();
    expect(within(dialog).queryByRole('textbox', { name: 'Reply to @alice' })).toBeNull();
    // Nothing is left to post, so Close is the one action.
    expect(within(dialog).queryByRole('button', { name: /^Post/ })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDefined();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  // Catches a dialog that takes its drafts as it opens, so a fact read later (the change since the review)
  // never reaches a reply.
  it('lets a reply the person has not changed follow its draft, and keeps one they wrote', () => {
    const draft = (id: string, author: string, body: string) => ({ discussionId: id, kind: 'THREAD' as const, author, summary: 'Fix it.',
      location: 'save.js:2', outcome: 'FIXED' as const, body, resolvable: true });
    const modal = (current: ReturnType<typeof draft>[]) => (
      <ReplyToReviewersModal platform="GitHub" agent="Codex" drafts={current} reviewers={[]} onSubmit={vi.fn()} onCancel={vi.fn()} fallbackReturnFocusRef={{ current: null }} />
    );
    const mounted = render(modal([draft('PRRT_1', 'alice', ''), draft('PRRT_2', 'bob', '')]));
    const dialog = screen.getByRole('dialog', { name: 'Reply on GitHub' });
    const reply = (author: string) => within(dialog).getByRole('textbox', { name: `Reply to @${author}` }) as HTMLTextAreaElement;
    fireEvent.change(reply('bob'), { target: { value: 'Renamed it.' } });
    mounted.rerender(modal([draft('PRRT_1', 'alice', 'Changed in 1a2b3c4.'), draft('PRRT_2', 'bob', 'Changed in 1a2b3c4.')]));
    expect(reply('alice').value).toBe('Changed in 1a2b3c4.');
    expect(reply('bob').value).toBe('Renamed it.');
  });

  it('says why posting waits beside a disabled Post', () => {
    const drafts = [{ discussionId: 'PRRT_1', kind: 'THREAD' as const, author: 'alice', summary: 'Handle a null layout.', location: 'save.js:2',
      outcome: 'FIXED' as const, body: 'Changed in 1a2b3c4.', resolvable: true }];
    render(<ReplyToReviewersModal platform="GitHub" agent="Codex" drafts={drafts} reviewers={[]} onSubmit={vi.fn()} onCancel={vi.fn()}
      fallbackReturnFocusRef={{ current: null }} />);
    const dialog = screen.getByRole('dialog', { name: 'Reply on GitHub' });
    const description = (element: HTMLElement) => (element.getAttribute('aria-describedby') ?? '').split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();

    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reply to @alice' }), { target: { value: ' ' } });
    const post = within(dialog).getByRole('button', { name: 'Post 1 reply' }) as HTMLButtonElement;
    expect(waits(post)).toBe(true);
    expect(description(post)).toBe('Write each reply first');

    fireEvent.click(within(dialog).getByRole('checkbox', { name: /@alice/ }));
    const none = within(dialog).getByRole('button', { name: 'Post replies' }) as HTMLButtonElement;
    expect(waits(none)).toBe(true);
    expect(description(none)).toBe('Choose a reply first');
  });

  it('quotes the agent for the person alone and posts only what they kept and wrote, resolving only what they chose', async () => {
    const drafts = [
      { discussionId: 'PRRT_1', kind: 'THREAD' as const, author: 'alice', summary: 'Handle a null layout.', location: 'save.js:2',
        outcome: 'FIXED' as const, note: 'Null returns undefined.', answeredAt: '2026-10-10T12:14:00.000Z', body: 'Changed in 1a2b3c4.', resolvable: true },
      { discussionId: 'PRR_1', kind: 'REVIEW' as const, author: 'bob', summary: 'Keep the export name.',
        outcome: 'NOT_CHANGED' as const, note: 'Other packages import it.', body: '', resolvable: false }
    ];
    const onSubmit = vi.fn(async () => ({ posted: 1, resolved: 1, requested: [], failed: [{ discussionId: 'PRR_1', error: 'GitHub refused the comment.' }] }));
    const onCancel = vi.fn();
    render(<ReplyToReviewersModal platform="GitHub" agent="Codex" drafts={drafts} reviewers={['alice']} onSubmit={onSubmit} onCancel={onCancel}
      fallbackReturnFocusRef={{ current: null }} />);
    const dialog = screen.getByRole('dialog', { name: 'Reply on GitHub' });
    // The agent's words are quoted above each reply, under its name, and never written into it.
    expect(within(dialog).getByText('Null returns undefined.').closest('figure')?.textContent).toContain('Codex');
    expect((within(dialog).getByRole('textbox', { name: 'Reply to @alice' }) as HTMLTextAreaElement).value).toBe('Changed in 1a2b3c4.');
    const bob = within(dialog).getByRole('textbox', { name: 'Reply to @bob' }) as HTMLTextAreaElement;
    expect(bob.value).toBe('');
    // Resolving is the person's call, even on Fixed.
    const resolve = within(dialog).getByRole('checkbox', { name: 'Resolve thread' }) as HTMLInputElement;
    expect(resolve.checked).toBe(false);
    fireEvent.click(resolve);
    fireEvent.change(bob, { target: { value: 'Kept: other packages import it.' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Ask @alice to review again' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post 2 replies' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith([
      { discussionId: 'PRRT_1', body: 'Changed in 1a2b3c4.', resolve: true },
      { discussionId: 'PRR_1', body: 'Kept: other packages import it.', resolve: false }
    ], []));
    // What landed leaves the list; what was refused stays with its reason, for another try.
    expect(await within(dialog).findByText('GitHub refused the comment.')).toBeDefined();
    expect(within(dialog).queryByRole('textbox', { name: 'Reply to @alice' })).toBeNull();
    expect(within(dialog).getByRole('textbox', { name: 'Reply to @bob' })).toBeDefined();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('MergePullRequestModal', () => {
  // Catches a dialog that waits on the platform with Merge disabled and nothing saying it is reading.
  it('says it is loading while it reads how the pull request can merge, then offers the merge', async () => {
    let answer!: (options: PullRequestMergeOptions) => void;
    const loadOptions = vi.fn(() => new Promise<PullRequestMergeOptions>((resolve) => { answer = resolve; }));
    render(<MergePullRequestModal platform="GitHub" noun="pull request" headSha={'a'.repeat(40)} ownBranch loadOptions={loadOptions}
      onSubmit={vi.fn()} onCancel={vi.fn()} fallbackReturnFocusRef={{ current: null }} />);
    const dialog = screen.getByRole('dialog', { name: 'Merge pull request' });
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(within(dialog).getByRole('status').textContent).toBe('Loading');
    expect(waits(within(dialog).getByRole('button', { name: 'Merge' }))).toBe(true);
    await act(async () => answer({ methods: ['SQUASH'], defaultMethod: 'SQUASH', deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task-monki/x', base: 'main' }));
    expect(dialog.getAttribute('aria-busy')).toBeNull();
    expect(within(dialog).queryByText('Loading')).toBeNull();
    expect(waits(within(dialog).getByRole('button', { name: 'Squash and merge' }))).toBe(false);
  });

  it('offers to bring both sides together where only a conflict holds the merge and somebody can do it', async () => {
    const headSha = 'a'.repeat(40);
    const gate = { repository: { owner: 'acme', name: 'shop' }, role: 'write' as const, mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING', isDraft: false, headSha };
    const options = { methods: ['SQUASH'], defaultMethod: 'SQUASH', deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task-monki/x', base: 'main', gate } as PullRequestMergeOptions;
    const [onSubmit, onBringBase] = [vi.fn(), vi.fn(async () => undefined)];
    const show = (more: object) => render(<MergePullRequestModal platform="GitHub" noun="pull request" headSha={headSha} ownBranch loadOptions={async () => options} onSubmit={onSubmit} onCancel={vi.fn()} fallbackReturnFocusRef={{ current: null }} {...more} />);
    const alone = show({});
    await screen.findByText('Conflicts with main');
    expect(waits(screen.getByRole('button', { name: 'Squash and merge' }))).toBe(true);
    alone.unmount();
    show({ onBringBase });
    const button = await screen.findByRole('button', { name: 'Bring together' });
    await act(async () => { fireEvent.click(button); });
    expect(onBringBase).toHaveBeenCalledExactlyOnceWith('SQUASH');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
