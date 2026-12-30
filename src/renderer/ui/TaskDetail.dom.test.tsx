import { useState, type ComponentProps } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { EMPTY_REVIEW_DRAFT, REVIEW_REQUEST_ITEM_LIMIT, type AgentExecutionSettings, type AgentRuntimeState, type TaskDetailSnapshot } from '../../shared/contracts';
import { mainChat } from '../../shared/chat';
import type { PullRequestCheckLog } from '../../shared/pullRequestActions';
import { CLAUDE_ID, claudeState, codexState } from '../../testSupport/agentCatalog';
import { ChatPageHost, testChatHost, type TestChatHost } from '../../testSupport/chatTestKit';
import { makeAgentItemRecord, makeChatMessage, makeChatRecords, makeGitSnapshotRecord, makeInteractionRequest, makeRunRecord, makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import type { GitHostLinksBridge } from '../api/platform/platform';
import { GitHostLinksProvider } from './gitHostLinks';
import { TaskDetail, type TaskDriveActions } from './TaskDetail';
import { OpenConnectionsContext, OpenModelsContext } from './useConnections';
import { renderWithHost, testHost } from '../../testSupport/hostTestKit';
import type { RendererOperations } from '../../shared/host/operations';
import type { HostFacts } from '../api/hostClient';
import { HostRequestError } from '../api/hostTransports';
import { Canceled } from '../parts/useAction';
import { rankOf, waits } from '../test/rank';

const hostOps = { inspectOpenTarget: vi.fn(() => new Promise(() => undefined)), getApplicationPreview: vi.fn(async () => ({ name: 'fixture', hasConfigurationFile: true })), readArtifact: vi.fn(async () => 'diff --git a/output.txt b/output.txt\n--- a/output.txt\n+++ b/output.txt\n@@ -1 +1 @@\n-old\n+new\n'), readReviewChanges: vi.fn(async () => ({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' })), listTaskCommits: vi.fn(async () => ({ status: 'UNAVAILABLE' })) } as unknown as RendererOperations;

const GITHUB_REMOTE = (['fetch', 'push'] as const).map((direction) => ({ name: 'origin', url: 'https://github.com/acme/widgets.git', direction }));

type PageProps = ComponentProps<typeof TaskDetail> & { drive: TaskDriveActions; chat: TestChatHost };

function detailProps(): PageProps {
  return {
    drive: { onCancel: vi.fn(), onReview: vi.fn(), onTransition: vi.fn(), onReopen: vi.fn(), onCreatePullRequest: vi.fn(), onRefreshGitHub: vi.fn() },
    chat: testChatHost(), messages: [], reviewDraft: EMPTY_REVIEW_DRAFT, onReviewDraftChange: vi.fn(),
    task: makeTaskRecord({ workflowPhase: 'IN_PROGRESS', currentWorktreeId: 'worktree-1', currentIterationId: 'iteration-1', projection: { worktree: 'PRESENT', git: 'DIRTY' } }),
    repository: { id: 'repository-1', kind: 'FOLDER', name: 'Project', path: '/tmp/project', status: 'AVAILABLE', remotes: GITHUB_REMOTE, createdAt: TEST_NOW, updatedAt: TEST_NOW },
    worktree: { id: 'worktree-1', taskId: 'task-1', repositoryId: 'repository-1', iterationId: 'iteration-1', ownership: 'EXTERNAL', worktreePath: '/tmp/project', branchName: 'feature', baseRef: 'main', baseSha: 'abc123', status: 'PRESENT', createdAt: TEST_NOW, updatedAt: TEST_NOW },
    gitSnapshot: makeGitSnapshotRecord({ status: 'DIRTY', untrackedCount: 1 }),
    gitSnapshots: [], events: [], runs: [], sessions: [], items: [], planRevisions: [], usageSnapshots: [], settingsObservations: [], subagentObservations: [], artifacts: [], attachments: [], interactions: [],
    onPrepareWorktree: vi.fn(), onRestoreWorktree: vi.fn(), onUpdateAgentNativeSession: vi.fn(), onCreateDeliveryCommit: vi.fn(), onArchive: vi.fn(), onRequestDelete: vi.fn(), onModalOpenChange: vi.fn(),
    onListExistingWorktrees: vi.fn(async () => []), onReconnectWorktree: vi.fn(), onUpdateWorktreeComparison: vi.fn(), onRefreshEvidence: vi.fn(),
    onSyncPullRequest: vi.fn(), onMarkPullRequestReady: vi.fn(), onReadPullRequestMergeOptions: vi.fn(), onMergePullRequest: vi.fn(), onReplyToPullRequest: vi.fn(), onResolvePullRequestDiscussion: vi.fn(), onRerunPullRequestChecks: vi.fn(), onReadPullRequestCheckLogs: vi.fn(async () => []), onMergePullRequestUpdate: vi.fn()
  };
}

const render = renderWithHost(testHost(hostOps));

/** The page as the app shows it: its chat and its steps read the same records. */
function Page(props: PageProps) {
  const { task, runs, messages, items, interactions, attachments, worktree } = props;
  const detail = props.detail ?? (task ? makeChatRecords({
    task, runs, chatMessages: messages, agentItems: items, interactionRequests: interactions, attachments, worktrees: worktree ? [worktree] : []
  }) as unknown as TaskDetailSnapshot : undefined);
  return <ChatPageHost host={props.chat}>{(chat) => <TaskDetail {...props} {...(detail ? { detail, chat } : {})} />}</ChatPageHost>;
}
/** What the page's steps told the agent, in the task's own chat. */
const told = (props: PageProps) => props.chat.writing.send.mock.calls.map(([message]) => message);

function reviewNeedsChanges(props: PageProps) {
  props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', projection: {
    ...props.task!.projection,
    agentReview: {
      status: 'NEEDS_CHANGES', runId: 'review-1',
      result: { schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'Fix validation.', findings: [
        { id: 'finding-1', severity: 'MAJOR', title: 'Invalid input accepted', explanation: 'Reject an invalid value.' }
      ] }
    }
  } });
  props.runs = [makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'COMPLETED' })];
  return props;
}

describe('imported task actions', () => {
  // An agent's end of a turn names the turn and not what it was for.
  it.each(['PREVIEW', 'SIDE_QUESTION'] as const)('keeps a %s turn out of the task\'s history, where it would read as implementation', (mode) => {
    const props = detailProps();
    const aside = makeRunRecord({ id: 'aside', mode, chatId: 'aside-chat', status: 'COMPLETED' });
    props.events = [{ id: 'aside-complete', type: 'AGENT_RUN_COMPLETED', taskId: props.task!.id,
      runId: aside.id, source: 'provider', sourceEventId: 'aside-complete',
      occurredAt: TEST_NOW, receivedAt: TEST_NOW, payload: {} }];
    props.detail = makeChatRecords({ task: props.task!, runs: [aside] }) as unknown as TaskDetailSnapshot;
    render(<Page {...props} />);
    expect(screen.queryByText(/Implementation completed/iu)).toBeNull();
  });

  it('does not replace a missing historical capture with current Git evidence', async () => {
    const props = detailProps();
    const captured = makeGitSnapshotRecord({ id: 'captured', diffArtifactId: 'diff-captured' });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1' });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED', afterGitSnapshotId: captured.id });
    props.runs = [props.run];
    props.gitSnapshots = [captured];
    props.artifacts = [{ id: 'diff-captured', taskId: 'task-1', kind: 'diff', byteCount: 120, createdAt: TEST_NOW, updatedAt: TEST_NOW }];
    const view = render(<Page {...props} />);
    fireEvent.click(await screen.findByText('1 file changed'));
    fireEvent.click(screen.getByRole('button', { name: 'View diff' }));
    expect(screen.getByText('Earlier version')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Changes to show' })).toBeNull();

    view.rerender(<Page {...props} gitSnapshots={[]} gitSnapshot={makeGitSnapshotRecord({ headSha: 'newer-head', diffArtifactId: 'newer-diff' })} />);
    expect(screen.getByText('Earlier version not kept')).toBeDefined();
    expect(screen.queryByText(/newer-head/)).toBeNull();
    expect(screen.queryByText('output.txt')).toBeNull();
  });

  it('requires a first coding instruction but starts review directly without a separate phase action', async () => {
    const props = detailProps();
    render(<Page {...props} />);
    const start = screen.getByRole('button', { name: 'Start work' });
    start.focus();
    fireEvent.click(start);
    const dialog = screen.getByRole('dialog', { name: 'Start implementation' });
    const instruction = within(dialog).getByRole('textbox', { name: 'What should the agent do?' });
    expect(within(dialog).getByText('The agent works in your own folder.')).toBeDefined();
    expect(instruction).toBe(document.activeElement);
    expect(waits(within(dialog).getByRole('button', { name: 'Start implementation' }))).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(start).toBe(document.activeElement));
    fireEvent.click(start);
    fireEvent.change(screen.getByRole('textbox', { name: 'What should the agent do?' }), { target: { value: 'Fix the imported validation bug.' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Start implementation' }));
    await waitFor(() => expect(told(props)).toEqual([expect.objectContaining({ chatId: 'task-1', text: 'Fix the imported validation bug.' })]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));
    expect(props.drive.onTransition).not.toHaveBeenCalled();
    expect(props.onPrepareWorktree).not.toHaveBeenCalled();
  });

  it('starts a task on a connected ChatGPT plan while the person\'s own Codex login is signed out', () => {
    const place = { kind: 'THIS_COMPUTER' } as const;
    // Codex's own readiness is the person's own login's: signed out.
    const signedOut: AgentRuntimeState = {
      preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
        readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }) },
      models: [], refreshedAt: TEST_NOW
    };
    const onConnections = (connectionId?: string) => {
      const props = detailProps();
      props.task = makeTaskRecord({ ...props.task, agentSettings: { ...props.task!.agentSettings, ...(connectionId ? { connectionId } : {}) } });
      props.runtimeState = signedOut;
      props.connections = [
        { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'connected', runningTurns: 0, forgettable: false },
        { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false }
      ];
      props.connectionCatalogs = [
        { connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [], state: 'connected', startable: true },
        { connectionId: 'system:codex', runtimeId: 'codex', models: [], state: 'expired', startable: false, unavailableReason: 'Sign in to Codex before starting a task.' }
      ];
      return props;
    };
    const view = render(<Page {...onConnections('conn-chatgpt')} />);
    expect(waits(screen.getByRole('button', { name: 'Start work' }))).toBe(false);
    view.unmount();
    // Named nowhere, the task runs on the person's own login, which waits for its sign-in.
    render(<Page {...onConnections()} />);
    expect(waits(screen.getByRole('button', { name: 'Start work' }))).toBe(true);
    expect(screen.getAllByText('Sign in to Codex before starting a task.').length).toBeGreaterThan(0);
  });

  it('changes the comparison beside the diff, retains failed input, and restores focus on cancellation', async () => {
    const props = detailProps();
    props.onUpdateWorktreeComparison = vi.fn().mockRejectedValueOnce(new Error('Comparison was not found.')).mockResolvedValue(undefined);
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    const scope = screen.getByRole('button', { name: 'Changes to show' });
    const openComparison = async () => {
      scope.focus();
      fireEvent.keyDown(scope, { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Change comparison…' }));
    };
    await openComparison();
    expect(await screen.findByRole('dialog')).toBeDefined();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openComparison();
    const input = screen.getByRole('textbox', { name: 'Compare against' });
    fireEvent.change(input, { target: { value: 'missing' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Change comparison' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Comparison was not found.');
    expect(input).toHaveProperty('value', 'missing');
    fireEvent.change(input, { target: { value: 'HEAD' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Change comparison' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(props.onUpdateWorktreeComparison).toHaveBeenLastCalledWith('task-1', 'HEAD');
  });

  it('requires a new PR target independently of a clean HEAD comparison and keeps failed input for retry', async () => {
    const props = detailProps();
    props.worktree = { ...props.worktree!, baseRef: 'HEAD' };
    props.task = makeTaskRecord({ ...props.task, projection: { worktree: 'PRESENT', git: 'CLEAN' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'CLEAN', baseRef: 'HEAD', commitsAheadOfBase: 0, committedDiffFileCount: 0 });
    props.drive.onCreatePullRequest = vi.fn().mockRejectedValueOnce(new Error('Target branch was not found.')).mockResolvedValue(undefined);
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create draft PR' }));
    const dialog = screen.getByRole('dialog', { name: 'Create draft PR' });
    const target = within(dialog).getByRole('textbox', { name: 'Target branch' });
    const submit = within(dialog).getByRole('button', { name: 'Create draft PR' });
    expect(target).toHaveProperty('value', '');
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.change(target, { target: { value: 'missing' } });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Target branch was not found.');
    expect(target).toHaveProperty('value', 'missing');
    fireEvent.change(target, { target: { value: 'release/next' } });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(props.drive.onCreatePullRequest).toHaveBeenLastCalledWith('task-1', { title: props.task!.title, baseBranch: 'release/next' });
    expect(props.onUpdateWorktreeComparison).not.toHaveBeenCalled();
  });

  it('changes the name of the task where it stands, at once, and takes it back where the host refused it', async () => {
    const props = detailProps();
    let refuse: () => void = () => undefined;
    props.onRename = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>((resolve) => { refuse = resolve; }));
    const view = render(<Page {...props} />);
    const heading = () => screen.getByRole('heading', { level: 1, hidden: true });
    fireEvent.doubleClick(heading());
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(field);
    // A field left as it was, or empty, renames nothing, and Escape keeps the old name.
    fireEvent.change(field, { target: { value: '  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.doubleClick(heading());
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Not this' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    expect(props.onRename).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('main'));

    // From the menu too. The host's answer comes with the task as it is read again.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Task options for Test task' }), { key: 'ArrowDown' });
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: ' Round  the total ' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
    expect(heading().textContent).toBe('Round the total');
    expect(props.onRename).toHaveBeenLastCalledWith('task-1', 'Round the total');
    view.rerender(<Page {...props} task={{ ...props.task!, title: 'Round the total' }} />);
    await waitFor(() => expect(heading().textContent).toBe('Round the total'));

    fireEvent.doubleClick(heading());
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Another' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
    expect(heading().textContent).toBe('Another');
    await act(async () => refuse());
    expect(heading().textContent).toBe('Round the total');
  });

  it('offers to remove a finished task\'s worktree, holds it while changes would be lost, and offers to restore it once it is gone', () => {
    const props = detailProps();
    props.onRemoveWorktree = vi.fn();
    const menu = (change: Partial<PageProps>) => {
      const view = render(<Page {...props} {...change} />);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Task options for Test task' }), { key: 'ArrowDown' });
      return { view, item: (name: string) => within(screen.getByRole('menu')).queryByRole('menuitem', { name: new RegExp(`^${name}`, 'u') }) };
    };
    const done = makeTaskRecord({ ...props.task, workflowPhase: 'DONE', projection: { worktree: 'PRESENT', git: 'CLEAN' } });
    const managed = { ...props.worktree!, ownership: 'MANAGED' as const };
    const clean = makeGitSnapshotRecord({ status: 'CLEAN' });

    // Work that goes on needs its folder, and the person's own folder is not Task Monki's to remove.
    for (const change of [{ worktree: managed, gitSnapshot: clean }, { task: done, gitSnapshot: clean }]) {
      const { view, item } = menu(change);
      expect(item('Remove worktree')).toBeNull();
      view.unmount();
    }
    const dirty = menu({ task: done, worktree: managed });
    expect(dirty.item('Remove worktree')?.getAttribute('data-disabled')).toBe('');
    dirty.view.unmount();
    const ready = menu({ task: done, worktree: managed, gitSnapshot: clean });
    fireEvent.click(ready.item('Remove worktree')!);
    expect(props.onRemoveWorktree).toHaveBeenCalledWith('task-1');
    ready.view.unmount();
    const gone = menu({ task: done, worktree: { ...managed, status: 'MISSING' }, gitSnapshot: clean });
    expect(gone.item('Remove worktree')).toBeNull();
    fireEvent.click(gone.item('Restore worktree')!);
    expect(props.onRestoreWorktree).toHaveBeenCalledWith('task-1');
  });

  it('shows the text that goes out, keeps what the person wrote through a close and a failure, and sends that', async () => {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.onReadPullRequestDescription = vi.fn(async () => 'Saves once.\n\nCreated with Task Monki');
    props.drive.onCreatePullRequest = vi.fn().mockRejectedValueOnce(new Error('GitHub did not answer.')).mockResolvedValue(undefined);
    render(<Page {...props} />);
    const open = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create draft PR' }));
      return within(await screen.findByRole('dialog', { name: 'Create draft PR' }));
    };
    let dialog = await open();
    expect(dialog.getByRole('textbox', { name: 'Description' })).toHaveProperty('value', 'Saves once.\n\nCreated with Task Monki');
    fireEvent.change(dialog.getByRole('textbox', { name: 'Description' }), { target: { value: 'My own words.' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await open();
    expect(dialog.getByRole('textbox', { name: 'Description' })).toHaveProperty('value', 'My own words.');
    fireEvent.click(dialog.getByRole('button', { name: 'Create draft PR' }));
    expect(await dialog.findByRole('alert')).toHaveProperty('textContent', 'GitHub did not answer.');
    fireEvent.click(dialog.getByRole('button', { name: 'Create draft PR' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(props.drive.onCreatePullRequest).toHaveBeenLastCalledWith('task-1', { title: props.task!.title, description: 'My own words.' });

    // It went out: a next one begins with what is proposed.
    dialog = await open();
    expect(dialog.getByRole('textbox', { name: 'Description' })).toHaveProperty('value', 'Saves once.\n\nCreated with Task Monki');
  });

  it('says why the text could not be read where the step was taken, and opens nothing', async () => {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.onReadPullRequestDescription = vi.fn().mockRejectedValue(new Error('The task has no worktree.'));
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create draft PR' }));
    expect(await screen.findByText('The task has no worktree.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /** A pull request of the task, with a change in the folder that is not committed. */
  function pushable(): PageProps {
    const props = movedBaseProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'DIRTY' } });
    props.gitSnapshot = makeGitSnapshotRecord({ ...props.gitSnapshot, status: 'DIRTY', unstagedCount: 1, workingDiffFileCount: 1 });
    return props;
  }

  it('shows what a push would commit, leaves out what the person takes out, and shows files that changed meanwhile again', async () => {
    const props = pushable();
    const pending = { seen: 'one', message: 'Test task', reviewed: true, files: [
      { path: '.env', status: 'added' as const, additions: 1, deletions: 0 }, { path: 'src/total.ts', status: 'modified' as const, additions: 2, deletions: 1 }
    ] };
    props.onReadPendingCommit = vi.fn().mockResolvedValueOnce(pending).mockResolvedValue({ ...pending, seen: 'two', files: [...pending.files, { path: 'late.ts', status: 'added', additions: 3, deletions: 0 }] });
    props.onCreateDeliveryCommit = vi.fn().mockRejectedValueOnce(new Error('The files changed. Look at them again.')).mockResolvedValue(undefined);
    props.drive.onCreatePullRequest = vi.fn(async () => undefined);
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Push update' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Commit' }));
    expect(props.drive.onCreatePullRequest).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('checkbox', { name: '.env' }));
    // The review read it, so the person learns now what leaving it out does.
    expect(dialog.getByText('The review will not count for this commit')).toBeTruthy();
    fireEvent.change(dialog.getByRole('textbox', { name: 'Message' }), { target: { value: 'Round the total' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Commit and push' }));
    expect(await dialog.findByRole('checkbox', { name: 'late.ts' })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: '.env' })).toHaveProperty('checked', false);
    fireEvent.click(dialog.getByRole('button', { name: 'Commit and push' }));
    await waitFor(() => expect(props.drive.onCreatePullRequest).toHaveBeenCalledWith('task-1', { committed: true }));
    expect(props.onCreateDeliveryCommit).toHaveBeenLastCalledWith('task-1', { seen: 'two', message: 'Round the total', leaveOut: ['.env'] }, true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('pushes at once where only files that were left out before are not committed', async () => {
    const props = pushable();
    props.onReadPendingCommit = vi.fn(async () => ({ seen: 'one', message: 'Test task', reviewed: false, files: [{ path: '.env', status: 'added' as const, additions: 1, deletions: 0, leftOut: true as const }] }));
    props.drive.onCreatePullRequest = vi.fn(async () => undefined);
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Push update' }));
    await waitFor(() => expect(props.drive.onCreatePullRequest).toHaveBeenCalledWith('task-1', { committed: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the push in the card while the agent review leads it, second and plain, and lets it go once it is out', async () => {
    const props = pushable();
    const implementation = props.runs;
    reviewNeedsChanges(props);
    props.runs = [...implementation, ...props.runs];
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'DIRTY', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82 } });
    props.drive.onCreatePullRequest = vi.fn(async () => undefined);
    const view = render(<Page {...props} />);
    const slot = () => within(screen.getByRole('region', { name: 'Current step' }));
    expect(slot().getByText('Changes not pushed')).toBeDefined();
    expect(slot().getAllByRole('button').slice(0, 2).map((button) => [button.textContent, rankOf(button)])).toEqual([['Request changes', 'lead'], ['Push update', 'plain']]);
    expect(screen.getAllByRole('button', { name: 'Push update' })).toHaveLength(1);
    fireEvent.click(slot().getByRole('button', { name: 'Push update' }));
    await waitFor(() => expect(props.drive.onCreatePullRequest).toHaveBeenCalledOnce());
    view.rerender(<Page {...props} task={makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'PUSHED' } })}
      gitSnapshot={makeGitSnapshotRecord({ ...props.gitSnapshot, status: 'PUSHED', unstagedCount: 0, workingDiffFileCount: 0 })} />);
    expect(screen.queryByRole('button', { name: 'Push update' })).toBeNull();
    expect(slot().queryByText('Changes not pushed')).toBeNull();
  });

  it('says in the pull request dialog what it commits, and commits that with the same press', async () => {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, projection: { worktree: 'PRESENT', git: 'DIRTY' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'DIRTY', untrackedCount: 1, workingDiffFileCount: 1 });
    props.onReadPendingCommit = vi.fn(async () => ({ seen: 'one', message: 'Test task', reviewed: false, files: [{ path: 'src/total.ts', status: 'added' as const, additions: 2, deletions: 0 }] }));
    const order: string[] = [];
    props.onCreateDeliveryCommit = vi.fn(async () => { order.push('commit'); });
    props.drive.onCreatePullRequest = vi.fn(async () => { order.push('create'); });
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create draft PR' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Create draft PR' }));
    expect(dialog.getByText('1 new file will be committed')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'View files' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Commit' })).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Create draft PR' })).getByRole('button', { name: 'Create draft PR' }));
    await waitFor(() => expect(order).toEqual(['commit', 'create']));
    expect(props.onCreateDeliveryCommit).toHaveBeenCalledWith('task-1', { seen: 'one', message: 'Test task', leaveOut: [] }, true);
  });

  it('says once why a review failed, in plain words, and leads to another agent', async () => {
    const raw = 'Internal error: Free usage limit reached. {"code":-32603}';
    const props = detailProps();
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', projection: { ...props.task!.projection,
      agentReview: { status: 'FAILED', runId: 'review-1', summary: raw } } });
    props.runs = [makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'FAILED', terminalReason: raw, finalMessage: raw })];
    const openModels = vi.fn();
    const { container } = render(<OpenModelsContext.Provider value={openModels}><Page {...props} /></OpenModelsContext.Provider>);
    expect(screen.getAllByText('Codex reached its limit')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Run review again' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use another agent' }));
    expect(openModels).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    expect(await screen.findAllByText('Codex reached its limit')).toHaveLength(1);
    expect(container.textContent).not.toContain('Internal error');
  });

  it('withdraws Request changes once the review it would send goes stale', async () => {
    const props = reviewNeedsChanges(detailProps());
    const mounted = render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(await screen.findByRole('tab', { name: 'Review', selected: true })).toBeDefined();
    // It opens on the request sheet, so the person sees what will be sent.
    const sheet = screen.getByRole('dialog', { name: 'Request changes' });
    expect(sheet).toBeDefined();
    expect(waits(screen.getByRole('button', { name: 'Request changes' }))).toBe(false);

    mounted.rerender(<Page {...props} task={{ ...props.task!, projection: { ...props.task!.projection,
      agentReview: { ...props.task!.projection.agentReview!, status: 'STALE' } } }} />);

    // An out-of-date review's findings are context only: nothing is left to send.
    expect(screen.queryByRole('region', { name: /^\d+ fix/ })).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Request changes' }).every((button) => waits(button))).toBe(true);
    expect(screen.getByRole('article', { name: 'Major finding: Invalid input accepted' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Dismiss this finding' })).toBeNull();
    expect(told(props)).toEqual([]);
  });

  it('does not offer again what the agent works on, and queues it again once the turn failed', async () => {
    const props = reviewNeedsChanges(detailProps());
    const request = makeChatMessage({ id: 'request-1', text: 'Fix it.', runId: 'run-2', reviewRequest: { reviewRunId: 'review-1', items: [
      { number: 1, kind: 'FINDING', findingId: 'finding-1', severity: 'MAJOR', title: 'Invalid input accepted' }
    ] } });
    const during = (status: 'RUNNING' | 'FAILED') => {
      const run = makeRunRecord({ id: 'run-2', mode: 'FOLLOW_UP', status, ...(status === 'FAILED' ? { endedAt: TEST_NOW } : {}) });
      return <Page {...props} initialTab="review" run={run} runs={[...props.runs, run]} messages={[request]} />;
    };
    const { rerender } = render(during('RUNNING'));
    expect(within(await screen.findByRole('article', { name: 'Major finding: Invalid input accepted' })).getByText('Sent')).toBeDefined();
    expect(screen.queryByRole('region', { name: '1 fix from the review' })).toBeNull();
    rerender(during('FAILED'));
    expect(screen.getByRole('region', { name: '1 fix from the review' })).toBeDefined();
  });

  it('says that a finding comes from the review, also while files wait for their commit', () => {
    const props = reviewNeedsChanges(detailProps());
    props.gitSnapshot = makeGitSnapshotRecord({ ...props.gitSnapshot, status: 'DIRTY', unstagedCount: 2, workingDiffFileCount: 2 });
    render(<Page {...props} />);
    const facts = screen.getByLabelText('Finish requirements').textContent;
    expect(facts).toContain('The review found this one thing');
    expect(facts).toMatch(/\d uncommitted files/u);
  });

  it('starts a detached review without a source run and routes findings to the first coding instruction', async () => {
    const props = detailProps();
    props.task!.workflowPhase = 'REVIEW';
    const mounted = render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));
    mounted.unmount();
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, agentReview: {
      status: 'NEEDS_CHANGES', runId: 'review-1', result: { schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'Fix validation.', findings: [{ id: 'finding-1', severity: 'MAJOR', title: 'Invalid input accepted', explanation: 'Reject an invalid value.', path: 'src/input.ts', line: 1 }] }
    } } });
    props.runs = [makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'COMPLETED' })];
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(await screen.findByRole('tab', { name: 'Review', selected: true })).toBeDefined();
    expect(screen.getByRole('dialog', { name: 'Request changes' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    // The first turn carries the request item by item, so its answers read as a round.
    await waitFor(() => expect(told(props)).toEqual([expect.objectContaining({
      chatId: 'task-1', text: expect.stringContaining('Invalid input accepted'),
      reviewRequest: expect.objectContaining({ reviewRunId: 'review-1', items: [expect.objectContaining({ number: 1, kind: 'FINDING', findingId: 'finding-1' })] })
    })]));
    expect(screen.queryByRole('button', { name: 'Commit' })).toBeNull();
  });
});

describe('Overview decision slot', () => {
  function managed(status: 'MISSING' | 'PRUNABLE', workflowPhase: 'REVIEW' | 'IN_REVIEW') {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', status };
    props.task = makeTaskRecord({ ...props.task, workflowPhase, projection: { worktree: status, git: 'UNAVAILABLE' } });
    return props;
  }

  it.each([
    ['PRUNABLE', 'REVIEW'],
    ['MISSING', 'IN_REVIEW']
  ] as const)('offers restore for a %s task worktree in %s', (status, phase) => {
    const props = managed(status, phase);
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Checkout missing' })).toBeTruthy();
    fireEvent.click(within(slot).getByRole('button', { name: 'Restore worktree' }));
    expect(props.onPrepareWorktree).toHaveBeenCalledWith('task-1');
  });

  it('restores a missing checkout before offering to go on with a failed run in it', () => {
    const props = managed('MISSING', 'REVIEW');
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: 'run-1',
      projection: { worktree: 'MISSING', agentRun: 'FAILED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'FAILED' });
    props.runs = [props.run];
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('button', { name: 'Restore worktree' })).toBeTruthy();
    expect(within(slot).queryByRole('button', { name: 'Continue work' })).toBeNull();
  });

  it.each(['INTERRUPTED', 'FAILED'] as const)('keeps the changes, the review and the commit of finished work after a %s question', async (status) => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'question', projection: { worktree: 'PRESENT', agentRun: status, git: 'DIRTY' } });
    const implementation = makeRunRecord({ id: 'implementation', status: 'COMPLETED', finalMessage: 'I added the parser.', afterGitSnapshotId: 'finished', startedAt: '2026-01-01T00:00:00.000Z' });
    props.run = makeRunRecord({ id: 'question', mode: 'FOLLOW_UP', status, startedAt: '2026-01-02T00:00:00.000Z' });
    props.runs = [props.run, implementation];
    props.gitSnapshot = makeGitSnapshotRecord({ id: 'finished', diffArtifactId: 'finished-diff', status: 'DIRTY', workingDiffFileCount: 1, unstagedCount: 1 });
    props.gitSnapshots = [props.gitSnapshot];
    props.artifacts = [{ id: 'finished-diff', taskId: 'task-1', kind: 'diff', byteCount: 120, createdAt: TEST_NOW, updatedAt: TEST_NOW }];
    props.onCreateDeliveryCommit = vi.fn();
    render(<Page {...props} />);
    // The files of the turn that finished, although a later one did not.
    expect(await screen.findByText('1 file changed')).toBeTruthy();
    expect(screen.getByText('output.txt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Commit' })).toBeTruthy();
    // Only a failure leaves something to go on with; the person stopped the other one.
    expect(Boolean(screen.queryByRole('button', { name: 'Continue work' }))).toBe(status === 'FAILED');
    expect(screen.queryByText('No completed implementation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run agent review' }));
    expect(props.drive.onReview).toHaveBeenCalledExactlyOnceWith('question');
  });

  it('takes what a stopped turn left into Review without another turn', () => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: 'run-1', projection: { worktree: 'PRESENT', agentRun: 'INTERRUPTED', git: 'DIRTY' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'INTERRUPTED' });
    props.runs = [props.run];
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'DIRTY', workingDiffFileCount: 1 });
    const { rerender } = render(<Page {...props} />);
    const slot = within(screen.getByRole('region', { name: 'Current step' }));
    expect(slot.getByRole('button', { name: 'Continue work' })).toBeTruthy();
    fireEvent.click(slot.getByRole('button', { name: 'Move to review' }));
    expect(props.drive.onTransition).toHaveBeenCalled();
    rerender(<Page {...props} gitSnapshot={makeGitSnapshotRecord({ workingDiffFileCount: 0, committedDiffFileCount: 0 })} />);
    expect(slot.queryByRole('button', { name: 'Move to review' })).toBeNull();
  });

  it('says once that the task\'s account is signed out, with the way to sign in, and goes on with the work after it', async () => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', agentRun: 'FAILED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'FAILED', terminalReason: 'Sign in to ChatGPT again, then retry.' });
    props.runs = [props.run];
    props.runtimeState = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Ready.'), capabilities: codexCapabilities() },
      models: [], refreshedAt: TEST_NOW };
    const plan = { id: 'conn-plan', kind: 'chatgpt-plan', runtimeId: 'codex', place: { kind: 'THIS_COMPUTER' }, state: 'expired', runningTurns: 0, forgettable: false } as const;
    const openConnections = vi.fn();
    const page = (state: 'expired' | 'connected') => <OpenConnectionsContext.Provider value={openConnections}>
      <Page {...props} connections={[{ ...plan, state }]} activeConnections={{ codex: plan.id }} />
    </OpenConnectionsContext.Provider>;
    const { rerender } = render(page('expired'));
    const slot = within(screen.getByRole('region', { name: 'Current step' }));
    expect(slot.getAllByText(/sign(?:ed)? (?:in|out)/iu).map((said) => said.textContent)).toEqual(['Codex is signed out.', 'Sign in']);
    expect(slot.queryByRole('button', { name: 'Continue work' })).toBeNull();
    // A turn that ended for another reason keeps it, and the sign-in stands at its step.
    const ended = props.run;
    props.run = makeRunRecord({ ...ended, terminalReason: 'The disk is full.' });
    rerender(page('expired'));
    expect(slot.getByText('The disk is full.')).toBeTruthy();
    expect(slot.getAllByText('Codex is signed out')).toHaveLength(1);
    props.run = ended;
    fireEvent.click(slot.getByRole('button', { name: 'Sign in' }));
    expect(openConnections).toHaveBeenCalledExactlyOnceWith('codex');
    rerender(page('connected'));
    expect(slot.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await act(async () => { fireEvent.click(slot.getByRole('button', { name: 'Continue work' })); });
    expect(told(props)).toEqual([expect.objectContaining({ chatId: 'task-1', text: 'Continue' })]);
  });

  it('offers Create draft PR exactly once, with the finishing actions, before a pull request exists', () => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED', agentRun: 'COMPLETED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(screen.getAllByRole('button', { name: 'Create draft PR' })).toHaveLength(1);
    // A way forward stands in the panel; marking done despite open evidence, the override, waits under More.
    expect(within(slot).getByRole('button', { name: 'Create draft PR' })).toBeTruthy();
    expect(within(slot).queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
    fireEvent.keyDown(within(slot).getByRole('button', { name: 'More actions' }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Mark done anyway' })).toBeTruthy();
  });

  /** A finished task in review, with one commit its branch has not pushed. */
  function committed(remotes = GITHUB_REMOTE) {
    const props = managed('MISSING', 'REVIEW');
    props.repository = { ...props.repository!, remotes };
    props.worktree = { ...props.worktree!, status: 'PRESENT', branchName: 'task/fix-it' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED', agentRun: 'COMPLETED' } });
    return props;
  }
  function renderLinked(props: PageProps, state: 'connected' | 'disconnected') {
    const openSettings = vi.fn();
    const bridge = {
      status: async () => ({ state }), connect: vi.fn(), disconnect: vi.fn(), onStatus: () => () => undefined
    } as GitHostLinksBridge;
    render(<GitHostLinksProvider bridge={bridge} openSettings={openSettings}><Page {...props} /></GitHostLinksProvider>);
    return openSettings;
  }

  it('shows the push command and the way to connect in place of Create draft PR while GitHub is not connected', async () => {
    const openSettings = renderLinked(committed(), 'disconnected');
    const card = within(await screen.findByRole('region', { name: 'Pull request' }));
    expect(card.getByText('git push -u origin task/fix-it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Connect GitHub' }));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('offers Create draft PR and no command once GitHub is connected', async () => {
    renderLinked(committed(), 'connected');
    expect(await screen.findByRole('button', { name: 'Create draft PR' })).toBeTruthy();
    expect(screen.queryByText(/^git push/u)).toBeNull();
  });

  it('shows only the push where the folder is on no Git host, and nothing where it has no remote', () => {
    const elsewhere = GITHUB_REMOTE.map((remote) => ({ ...remote, name: 'backup', url: 'https://git.example.test/acme/widgets.git' }));
    const view = render(<Page {...committed(elsewhere)} />);
    expect(within(screen.getByRole('region', { name: 'Push' })).getByText('git push -u backup task/fix-it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    view.unmount();
    render(<Page {...committed([])} />);
    expect(screen.queryByRole('region', { name: 'Push' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
  });

  /** The task's last delivery check, which found a push only the person can make. */
  const checked = (props: PageProps, status: 'FORK' | 'LFS_FILES', error: string) => ({ id: 'check-1', taskId: 'task-1', iterationId: 'iteration-1',
    worktreeId: 'worktree-1', remoteName: 'origin', host: 'github.com', owner: 'acme', repo: 'widgets', status, error, checkedAt: TEST_NOW,
    ...(status === 'LFS_FILES' ? { headSha: props.gitSnapshot!.headSha } : {}) });

  // Nothing was pushed and nothing failed: a control that could only be refused again is not offered.
  it('says why the person pushes to a fork, with the command and no Create draft PR, under the words of any committed work', () => {
    const props = committed();
    const error = 'acme/widgets is a fork, which Task Monki does not deliver to.';
    props.deliveryCheck = checked(props, 'FORK', error);
    const view = render(<Page {...props} />);
    const card = within(screen.getByRole('region', { name: 'Pull request' }));
    expect(card.getByText(error)).toBeTruthy();
    expect(card.getByText('git push -u origin task/fix-it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    expect(screen.queryByText(/push failed/iu)).toBeNull();
    // The folder delivers elsewhere since: what was found of the fork no longer holds.
    const moved = GITHUB_REMOTE.map((remote) => ({ ...remote, url: 'https://github.com/upstream/widgets.git' }));
    view.rerender(<Page {...props} repository={{ ...props.repository!, remotes: moved }} />);
    expect(screen.getByRole('button', { name: 'Create draft PR' })).toBeTruthy();
  });

  it('offers Create draft PR again once the person pushed a commit with Git LFS files', () => {
    const props = committed();
    const error = 'This change holds Git LFS files, which Task Monki does not push.';
    props.deliveryCheck = checked(props, 'LFS_FILES', error);
    const view = render(<Page {...props} />);
    expect(screen.getByText(error)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    view.rerender(<Page {...props} gitSnapshot={{ ...props.gitSnapshot!, status: 'PUSHED' }}
      task={makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'PUSHED' } })} />);
    expect(screen.getByRole('button', { name: 'Create draft PR' })).toBeTruthy();
    expect(screen.queryByText(error)).toBeNull();
  });

  it('keeps Create draft PR in PR Status while another step holds the Now panel', () => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: undefined,
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const create = screen.getAllByRole('button', { name: 'Create draft PR' });
    expect(create).toHaveLength(1);
    expect(slot.contains(create[0])).toBe(false);
    expect(screen.getByRole('region', { name: 'Pull request' }).contains(create[0])).toBe(true);
  });

  it('says once on the pull request card why Create draft waits while another delivery action runs', async () => {
    // An imported checkout reads its pull request again from the card before one exists.
    const props = detailProps();
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'READY', projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    let finishRefresh!: () => void;
    props.drive.onRefreshGitHub = vi.fn(() => new Promise<void>((resolve) => { finishRefresh = resolve; }));
    render(<Page {...props} />);
    const card = screen.getByRole('region', { name: 'Pull request' });
    const create = within(card).getByRole('button', { name: 'Create draft PR' }) as HTMLButtonElement;
    expect(waits(create)).toBe(false);

    fireEvent.click(within(card).getByRole('button', { name: 'Refresh pull request' }));
    await waitFor(() => expect(waits(create)).toBe(true));
    const reason = document.getElementById(create.getAttribute('aria-describedby')!)?.textContent;
    expect(reason).toBeTruthy();
    expect(within(card).getAllByText(reason!, { ignore: '[hidden]' })).toHaveLength(1);
    // The pressed Refresh is the one that runs: it holds its press and states no reason of its own.
    const refresh = within(card).getByRole('button', { name: 'Refresh pull request' }) as HTMLButtonElement;
    expect([waits(refresh), refresh.getAttribute('aria-busy'), refresh.getAttribute('aria-describedby')]).toEqual([false, 'true', null]);

    await act(async () => finishRefresh());
    expect(waits(create)).toBe(false);
  });

  it('leads with finishing once the pull request is merged, not with a review', () => {
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', completionPolicy: 'MANUAL', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'MERGED', merge: 'MERGED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    // Done is the remaining step, but marking it despite open evidence is the
    // owner's override: offered under More, never promoted to the recommended action.
    expect(within(slot).queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
    fireEvent.keyDown(within(slot).getByRole('button', { name: 'More actions' }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Mark done anyway' })).toBeTruthy();
    expect(within(slot).queryByRole('button', { name: 'Run agent review' })).toBeNull();
  });
});

// Catches an Overview Start that ignores the new worktree's setup, which the chat's waits for, or that leaves
// the Overview before the start, so a refusal shows nowhere.
describe('Start work', () => {
  function ready() {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'READY', prompt: 'Add pagination.', projection: { worktree: 'PRESENT' } });
    return props;
  }
  const start = () => within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Start work' }) as HTMLButtonElement;

  it('waits for the new worktree\'s setup, as the chat does', () => {
    const props = ready();
    props.worktree = { ...props.worktree!, setup: { environment: {}, status: 'RUNNING' } };
    render(<Page {...props} />);
    expect(waits(start())).toBe(true);
    expect(screen.getAllByText('Setup is running.').length).toBeGreaterThan(0);
  });

  it('is not offered in a task that sets up a preview for a bot, whose step is the preview', () => {
    const props = ready();
    props.detail = makeChatRecords({ task: props.task!, chats: [mainChat(props.task!), { ...mainChat(props.task!), id: 'drafts', kind: 'PREVIEW' }] }) as unknown as TaskDetailSnapshot;
    const shown = render(<Page {...props} handledBy="Monki" />);
    expect(screen.queryByRole('button', { name: 'Start work' })).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Open preview' }));
    expect(screen.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true');
    // Once the bot handed it in, nothing is left to do here.
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    shown.rerender(<Page {...props} handledBy="Monki" handedIn />);
    expect(within(screen.getByRole('region', { name: 'Current step' })).queryByRole('button', { name: 'Open preview' })).toBeNull();
  });

  it('stays on the Overview and says why when the host refuses the start', async () => {
    const props = ready();
    props.chat.writing.send.mockRejectedValue(new Error('The runner did not start the agent.'));
    render(<Page {...props} />);
    fireEvent.click(start());
    expect(await screen.findByText('The runner did not start the agent.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  });

  it('sends the request and its files as the first message, and is one step whether the Overview stands there or not', async () => {
    const props = ready();
    props.worktree = undefined;
    props.task = makeTaskRecord({ ...props.task, initialAttachmentIds: ['file-1'], projection: { worktree: 'NOT_CREATED' } });
    render(<Page {...props} />);
    expect(screen.getAllByRole('button', { name: 'Start work' })).toHaveLength(1);
    await act(async () => { fireEvent.click(start()); });
    expect(told(props)).toEqual([expect.objectContaining({ chatId: 'task-1', text: 'Add pagination.', attachmentIds: ['file-1'] })]);
    // Before the first message stands, the chat alone says what was asked, with the same one step.
    fireEvent.click(screen.getByRole('button', { name: 'Hide the work' }));
    expect(screen.getByText('Add pagination.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Start work' })).toHaveLength(1);
  });

  it('starts a task opened from an issue without a request of the person\'s own from the issue', async () => {
    const props = ready();
    props.task = makeTaskRecord({ ...props.task, prompt: '', remoteSource: {
      provider: 'GITHUB', host: 'github.com', repositoryPath: 'acme/widgets', kind: 'ISSUE', number: 12,
      url: 'https://github.com/acme/widgets/issues/12', title: 'Crash on save',
      snapshotArtifactId: '00000000-0000-4000-8000-000000000012', capturedAt: '2026-10-17T00:00:00.000Z'
    } });
    props.initialTab = 'agent';
    render(<Page {...props} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start work' })); });
    expect(told(props)).toEqual([expect.objectContaining({ text: expect.stringContaining('acme/widgets#12') })]);
  });

  it('waits for the agent that the person chose in the chat, not for the task\'s own that is signed out', async () => {
    const props = ready();
    props.runtimeState = codexState('Sign in to Codex before starting a task.');
    props.runtimes = [props.runtimeState, claudeState()];
    const chosen = (settings?: AgentExecutionSettings) => makeChatRecords({
      task: props.task!, chats: [{ ...mainChat(props.task!), ...(settings ? { settings } : {}) }]
    }) as unknown as TaskDetailSnapshot;
    const view = render(<Page {...props} detail={chosen()} />);
    expect(waits(start())).toBe(true);
    view.rerender(<Page {...props} detail={chosen({ runtimeId: CLAUDE_ID, model: 'opus' })} />);
    expect(waits(start())).toBe(false);
  });

  it('is no step of a task that goes on from an answer in another chat: its chat is, which leads back to that one', () => {
    const props = ready();
    const cameFrom = { chatId: 'task-0', title: 'Round the tax' };
    props.detail = makeChatRecords({ task: props.task!, chats: [{ ...mainChat(props.task!), cameFrom }] }) as unknown as TaskDetailSnapshot;
    props.onOpenTask = vi.fn();
    render(<Page {...props} />);
    expect(screen.queryByRole('button', { name: 'Start work' })).toBeNull();
    expect(screen.getByText('This chat goes on from an answer in Round the tax')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(props.onOpenTask).toHaveBeenCalledExactlyOnceWith('task-0');
  });

  it('runs a failed setup again from the chat, or goes on without it', async () => {
    const props = ready();
    props.worktree = { ...props.worktree!, setup: { environment: {}, status: 'FAILED', exitCode: 1, log: 'npm ERR!' } };
    props.onRunWorktreeSetup = vi.fn(async () => undefined);
    props.initialTab = 'agent';
    render(<Page {...props} />);
    expect(screen.getByText('Setup failed with exit code 1.')).toBeTruthy();
    expect(screen.getByText('npm ERR!')).toBeTruthy();
    for (const name of ['Run setup again', 'Go on without setup']) await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    expect(vi.mocked(props.onRunWorktreeSetup).mock.calls).toEqual([['task-1', 'RUN'], ['task-1', 'SKIP']]);
  });
});

describe('the same page on each host', () => {
  /** A completed first turn whose work is committed, before a pull request exists. */
  function delivered() {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', status: 'PRESENT' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED', agentRun: 'COMPLETED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    return props;
  }
  it('gives a local task the older turns its pages hold, as a runner task has them', () => {
    const props = delivered();
    const onLoad = vi.fn();
    props.earlier = { loading: false, onLoad };
    props.initialTab = 'agent';
    const view = render(<Page {...props} />);
    // The chat is shorter than its place, so nothing can be scrolled to ask for them.
    expect(onLoad).toHaveBeenCalledOnce();
    view.rerender(<Page {...props} earlier={{ loading: true, onLoad }} />);
    expect(screen.getByText('Reading earlier messages')).toBeTruthy();
    fireEvent.scroll(screen.getByRole('region', { name: 'Conversation with the agent' }));
    expect(onLoad).toHaveBeenCalledOnce();
  });
});

describe('Pull request feedback', () => {
  function feedbackDetail(threads: number, configure?: (props: PageProps) => void, facts?: HostFacts) {
    const props = detailProps();
    const artifactId = '00000000-0000-4000-8000-0000000000fb';
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_REVIEW', currentRunId: 'run-1', projection: {
      worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82,
      githubPullRequestUrl: 'https://github.com/acme/widgets/pull/82', reviews: 'CHANGES_REQUESTED'
    } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'PUSHED', headSha: 'f'.repeat(40), upstreamSha: 'f'.repeat(40) });
    const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
    props.pullRequest = { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY',
      state: 'OPEN', isDraft: false, headRefOid: 'f'.repeat(40), title: 'Save layouts', observedAt: TEST_NOW };
    props.reviewRollup = { ...owner, id: 'review-rollup-1', pullRequestNumber: 82, headSha: 'f'.repeat(40), status: 'CHANGES_REQUESTED',
      observedAt: TEST_NOW, feedback: { artifactId, digest: 'a'.repeat(64), unresolvedCount: threads, discussionCount: threads,
        reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' }] } };
    props.onReadArtifact = vi.fn(async () => JSON.stringify({
      schema: 'task-monki/pull-request-feedback/v1', provider: 'GITHUB', number: 82, headSha: 'f'.repeat(40), capturedAt: TEST_NOW,
      reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' }], truncated: false,
      discussions: Array.from({ length: threads }, (_, index) => ({
        id: `PRRT_${index + 1}`, kind: 'THREAD', path: 'output.txt', side: 'NEW', line: 1, resolvable: true, resolved: false, outdated: false,
        comments: [{ author: 'alice', body: index ? `Thread ${index + 1}.` : 'Handle a null layout.', truncated: false }], commentCount: 1
      }))
    }));
    function Stateful() {
      const [draft, setDraft] = useState(EMPTY_REVIEW_DRAFT);
      return <Page {...props} reviewDraft={draft} onReviewDraftChange={setDraft} />;
    }
    configure?.(props);
    if (facts) renderWithHost(testHost(hostOps, { facts }))(<Stateful />);
    else render(<Stateful />);
    return props;
  }

  it('offers to address what reviewers left unresolved, and shows the request before anything is sent', async () => {
    const props = feedbackDetail(1);
    const slot = await screen.findByRole('region', { name: 'Current step' });
    expect(within(slot).getByText('alice requested changes, 1 unresolved thread')).toBeDefined();
    // What was asked is read before it is sent: each comment by who wrote it and where.
    const asked = await within(slot).findByRole('list', { name: 'Comments' });
    expect(within(asked).getByRole('button', { name: /alice Handle a null layout\. output\.txt:1/u })).toBeDefined();
    const address = await within(slot).findByRole('button', { name: 'Address comments' });
    fireEvent.click(address);

    expect(await screen.findByRole('tab', { name: 'Review', selected: true })).toBeDefined();
    const sheet = await screen.findByRole('dialog', { name: 'Address comments' });
    expect(within(within(sheet).getByRole('region', { name: 'From GitHub' })).getByText('Handle a null layout.')).toBeDefined();
    // Nothing went to the agent: sending is the sheet's own step.
    expect(told(props)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Address comments' }));
    await waitFor(() => expect(told(props)).toEqual([expect.objectContaining({
      chatId: 'task-1', text: expect.stringContaining('----- BEGIN GITHUB REVIEW 00000000 -----'),
      reviewRequest: expect.objectContaining({ items: [expect.objectContaining({ kind: 'DISCUSSION', discussionId: 'PRRT_1', author: 'alice' })] })
    })]));
  });

  it('waits on the reviewers once the person answered after them, and asks nothing of the person', async () => {
    feedbackDetail(1, (configured) => {
      configured.reviewRollup = { ...configured.reviewRollup!, feedback: { ...configured.reviewRollup!.feedback!,
        lastOtherCommentAt: '2026-07-07T10:00:00.000Z', lastViewerCommentAt: '2026-07-07T11:00:00.000Z' } };
    });
    const slot = await screen.findByRole('region', { name: 'Current step' });
    expect(within(slot).getByText('Waiting for review')).toBeDefined();
    expect(within(slot).getByText('Waiting on alice')).toBeDefined();
    // The thread was never sent, but the person answered after alice: it is hers to read now.
    await screen.findByRole('tab', { name: 'Overview', selected: true });
    expect(within(slot).queryByRole('button', { name: 'Address comments' })).toBeNull();
    expect(within(slot).queryByRole('list', { name: 'Comments' })).toBeNull();
  });

  it('asks a person to review again from beside their name, and never an app', async () => {
    const props = feedbackDetail(1, (configured) => {
      configured.reviewRollup = { ...configured.reviewRollup!, feedback: { ...configured.reviewRollup!.feedback!,
        reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' }, { name: 'ci-review', state: 'CHANGES_REQUESTED', bot: true }] } };
      configured.onReplyToPullRequest = vi.fn(async () => ({ posted: 0, resolved: 0, requested: ['alice'], failed: [] }));
    });
    const record = (await screen.findByRole('heading', { name: 'Pull request' })).closest('section')!;
    expect(within(record).queryByRole('button', { name: 'Ask ci-review to review again' })).toBeNull();
    fireEvent.click(within(record).getByRole('button', { name: 'Ask alice to review again' }));
    await waitFor(() => expect(props.onReplyToPullRequest).toHaveBeenCalledWith('task-1', [], ['alice']));
  });

  it('keeps nothing typed under a discussion once its answer is posted from Reply, so it is not posted twice', async () => {
    const props = feedbackDetail(2, (configured) => {
      // Two threads the agent answered in its last round: alice's and bob's.
      configured.onReadArtifact = vi.fn(async () => JSON.stringify({
        schema: 'task-monki/pull-request-feedback/v1', provider: 'GITHUB', number: 82, headSha: 'f'.repeat(40), capturedAt: TEST_NOW,
        reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' }], truncated: false,
        discussions: [['PRRT_1', 'alice', 'Handle a null layout.'], ['PRRT_2', 'bob', 'Name the constant.']].map(([id, author, body]) => ({
          id, kind: 'THREAD', path: 'output.txt', side: 'NEW', line: 1, resolvable: true, resolved: false, outdated: false,
          comments: [{ author, body, truncated: false }], commentCount: 1
        }))
      }));
      const round = { items: [
        { number: 1, kind: 'DISCUSSION' as const, provider: 'GITHUB' as const, discussionId: 'PRRT_1', author: 'alice', text: 'Handle a null layout.' },
        { number: 2, kind: 'DISCUSSION' as const, provider: 'GITHUB' as const, discussionId: 'PRRT_2', author: 'bob', text: 'Name the constant.' }
      ] };
      configured.messages = [makeChatMessage({ id: 'request-1', text: 'Address the comments.', runId: 'run-2', reviewRequest: round })];
      configured.task = makeTaskRecord({ ...configured.task, currentRunId: 'run-2' });
      configured.run = makeRunRecord({ id: 'run-2', mode: 'FOLLOW_UP', status: 'COMPLETED', endedAt: TEST_NOW });
      configured.runs = [makeRunRecord({ id: 'run-1', status: 'COMPLETED' }), configured.run];
      configured.items = [makeAgentItemRecord({ id: 'answers', runId: 'run-2', payload: {
        text: 'Handled both.\n```task-monki-review-response\n[{"item": 1, "outcome": "FIXED"}, {"item": 2, "outcome": "FIXED"}]\n```'
      } })];
      // alice's reply landed, though resolving her thread failed; the platform refused bob's.
      configured.onReplyToPullRequest = vi.fn(async () => ({ posted: 1, resolved: 0, requested: [], failed: [
        { discussionId: 'PRRT_1', error: 'Could not resolve the thread.', replied: true },
        { discussionId: 'PRRT_2', error: 'The thread is locked.' }
      ] }));
    });

    // The person starts answering both threads where they are read, and posts nothing there.
    fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Reply to alice' }), { target: { value: 'Typed for alice.' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Reply to bob' }), { target: { value: 'Typed for bob.' } });

    // Then answers both from the Overview, in their own words: Task Monki saw no change to name, so each reply starts empty.
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    fireEvent.click(await within(screen.getByRole('region', { name: 'Current step' })).findByRole('button', { name: 'Reply on GitHub' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reply on GitHub' });
    for (const name of ['@alice', '@bob']) {
      const field = within(dialog).getByRole('textbox', { name: `Reply to ${name}` }) as HTMLTextAreaElement;
      expect(field.value).toBe('');
      fireEvent.change(field, { target: { value: `Answered ${name}.` } });
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post 2 replies' }));
    await waitFor(() => expect(props.onReplyToPullRequest).toHaveBeenCalledTimes(1));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Close' }));

    // alice's thread has her answer already; bob's keeps what was typed for the reply that did not land.
    fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    expect((await screen.findByRole('textbox', { name: 'Reply to alice' }) as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByRole('textbox', { name: 'Reply to bob' }) as HTMLTextAreaElement).value).toBe('Typed for bob.');
  });

  // Catches a dialog that takes its drafts as it opens, so alice's reply stays empty once the changes since
  // the review are read.
  it('starts a reply from the head only for a thread whose file changed since the review the agent\'s Fixed followed', async () => {
    const readChanges = vi.mocked(hostOps.readReviewChanges);
    let changesRead!: () => void;
    const read = new Promise<void>((resolve) => { changesRead = resolve; });
    readChanges.mockImplementation(async () => {
      await read;
      return { status: 'READY', reviewRunId: 'review-1', tree: 'tree-1',
        diff: 'diff --git a/output.txt b/output.txt\n--- a/output.txt\n+++ b/output.txt\n@@ -1 +1 @@\n-old\n+new\n' };
    });
    try {
      feedbackDetail(2, (configured) => {
        configured.onReadArtifact = vi.fn(async () => JSON.stringify({
          schema: 'task-monki/pull-request-feedback/v1', provider: 'GITHUB', number: 82, headSha: 'f'.repeat(40), capturedAt: TEST_NOW,
          reviewers: [{ name: 'alice', state: 'CHANGES_REQUESTED' }], truncated: false,
          discussions: [['PRRT_1', 'alice', 'output.txt'], ['PRRT_2', 'bob', 'other.txt']].map(([id, author, path]) => ({
            id, kind: 'THREAD', path, side: 'NEW', line: 1, resolvable: true, resolved: false, outdated: false,
            comments: [{ author, body: `Fix ${path}.`, truncated: false }], commentCount: 1
          }))
        }));
        configured.messages = [makeChatMessage({ id: 'request-1', text: 'Address the comments.', runId: 'run-2', reviewRequest: { reviewRunId: 'review-1', items: [
            { number: 1, kind: 'DISCUSSION', provider: 'GITHUB', discussionId: 'PRRT_1', author: 'alice', text: 'Fix output.txt.' },
            { number: 2, kind: 'DISCUSSION', provider: 'GITHUB', discussionId: 'PRRT_2', author: 'bob', text: 'Fix other.txt.' }
          ] } })];
        configured.task = makeTaskRecord({ ...configured.task, currentRunId: 'run-2',
          projection: { ...configured.task!.projection, agentReview: { status: 'STALE', runId: 'review-1' } } });
        configured.run = makeRunRecord({ id: 'run-2', mode: 'FOLLOW_UP', status: 'COMPLETED', endedAt: TEST_NOW });
        configured.runs = [makeRunRecord({ id: 'run-1', status: 'COMPLETED' }), makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'COMPLETED' }), configured.run];
        configured.items = [makeAgentItemRecord({ id: 'answers', runId: 'run-2', payload: {
          text: 'Both.\n```task-monki-review-response\n[{"item": 1, "outcome": "FIXED", "note": "Trimmed it."}, {"item": 2, "outcome": "FIXED", "note": "Renamed it."}]\n```'
        } })];
      });

      // The dialog opens while the changes since the review are still being read.
      await waitFor(() => expect(readChanges).toHaveBeenCalled());
      fireEvent.click(await screen.findByRole('button', { name: 'Reply on GitHub' }));
      const dialog = await screen.findByRole('dialog', { name: 'Reply on GitHub' });
      const alice = within(dialog).getByRole('textbox', { name: 'Reply to @alice' }) as HTMLTextAreaElement;
      expect(alice.value).toBe('');
      changesRead();
      await waitFor(() => expect(alice.value).toBe('Changed in fffffff.'));
      // bob's file did not change since the review, so his reply is the person's to write; the agent's word is only quoted.
      expect((within(dialog).getByRole('textbox', { name: 'Reply to @bob' }) as HTMLTextAreaElement).value).toBe('');
      expect(within(dialog).getByText('Renamed it.')).toBeDefined();
      expect(readChanges).toHaveBeenCalledWith({ taskId: 'task-1', reviewRunId: 'review-1' });
    } finally {
      readChanges.mockImplementation(async () => ({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' }));
    }
  });

  it('holds a request with more items than one can carry, and says why before anything is sent', async () => {
    const props = feedbackDetail(REVIEW_REQUEST_ITEM_LIMIT + 1);
    // A hundred comments are a page of buttons whose names jsdom computes slowly, so the controls are found by their words.
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Current step' })).findByText('Address comments', { selector: 'button' }));
    await screen.findByRole('dialog', { name: 'Address comments' });
    const send = screen.getByText('Address comments', { selector: 'button' });
    expect(waits(send)).toBe(true);
    expect(document.getElementById(send.getAttribute('aria-describedby')!)?.textContent).toBe(`${REVIEW_REQUEST_ITEM_LIMIT + 1} items, ${REVIEW_REQUEST_ITEM_LIMIT} at most`);
    fireEvent.click(send);
    expect(told(props)).toEqual([]);
  });
});

describe('Pull request steps', () => {
  it('reads a failed check\'s log once per attempt, and starts a re-run\'s or a new head\'s checks closed', async () => {
    const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
    const props = detailProps();
    let resolveLogs!: (logs: PullRequestCheckLog[]) => void;
    props.onReadPullRequestCheckLogs = vi.fn(() => new Promise<PullRequestCheckLog[]>((resolve) => { resolveLogs = resolve; }));
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', branchName: 'task/save' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_REVIEW', currentRunId: 'run-1', projection: {
      worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82, ciChecks: 'FAILING'
    } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    const at = (head: string, check: { name: string; status: 'failed'; link?: string }): PageProps => ({ ...props,
      gitSnapshot: makeGitSnapshotRecord({ status: 'PUSHED', headSha: head, upstreamSha: head }),
      pullRequest: { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
        isDraft: false, headRefOid: head, title: 'Save layouts', observedAt: TEST_NOW },
      ciRollup: { ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'FAILING', requiredStatus: 'UNKNOWN', totalCount: 1, pendingCount: 0,
        passingCount: 0, failingCount: 1, skippedCount: 0, canceledCount: 0, checkDetails: [check], observedAt: TEST_NOW }
    });
    const firstRun = { name: 'test', status: 'failed' as const, link: 'https://github.com/acme/widgets/actions/runs/1/job/1' };
    const view = render(<Page {...at('e'.repeat(40), firstRun)} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const row = within(slot).getByRole('button', { name: 'test log' });
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(within(slot).getByText('Loading')).toBeDefined();
    await act(async () => resolveLogs([{ name: 'test', link: firstRun.link, text: 'FAIL src/app.test.ts', truncated: false }]));
    expect(within(slot).getByText('FAIL src/app.test.ts')).toBeDefined();
    fireEvent.click(row);
    fireEvent.click(row);
    expect(within(slot).getByText('FAIL src/app.test.ts')).toBeDefined();
    expect(props.onReadPullRequestCheckLogs).toHaveBeenCalledTimes(1);

    // Re-run failed keeps the head; its attempt is another check with another log.
    view.rerender(<Page {...at('e'.repeat(40), { ...firstRun, link: 'https://github.com/acme/widgets/actions/runs/1/job/2' })} />);
    const rerun = within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'test log' });
    expect(rerun.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(rerun);
    expect(props.onReadPullRequestCheckLogs).toHaveBeenCalledTimes(2);
    await act(async () => resolveLogs([{ name: 'test', link: 'https://github.com/acme/widgets/actions/runs/1/job/2', text: 'FAIL again', truncated: false }]));
    expect(screen.getByText('FAIL again')).toBeDefined();
    expect(screen.queryByText('FAIL src/app.test.ts')).toBeNull();

    // A status with no page of its own is the same row on every head.
    view.rerender(<Page {...at('f'.repeat(40), { name: 'test', status: 'failed' })} />);
    const next = within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'test log' });
    expect(next.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('FAIL again')).toBeNull();
    expect(screen.queryByText('No log for this check')).toBeNull();
  });

  it('merges only the head the person saw, with the method and branch they chose', async () => {
    const head = 'f'.repeat(40);
    const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', branchName: 'task/save' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_REVIEW', currentRunId: 'run-1', projection: {
      worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82,
      ciChecks: 'PASSING', reviews: 'APPROVED', merge: 'MERGEABLE'
    } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'PUSHED', headSha: head, upstreamSha: head });
    props.pullRequest = { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
      isDraft: false, headRefOid: head, headRefName: 'task/save', baseRefName: 'main', title: 'Save layouts', observedAt: TEST_NOW };
    props.ciRollup = { ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'PASSING', requiredStatus: 'UNKNOWN', totalCount: 1,
      pendingCount: 0, passingCount: 1, failingCount: 0, skippedCount: 0, canceledCount: 0, checkDetails: [{ name: 'unit', status: 'passed' }], observedAt: TEST_NOW };
    props.reviewRollup = { ...owner, id: 'review-rollup-1', pullRequestNumber: 82, headSha: head, status: 'APPROVED', observedAt: TEST_NOW };
    props.mergeSnapshot = { ...owner, id: 'merge-1', pullRequestNumber: 82, headSha: head, status: 'MERGEABLE', mergedAt: null, observedAt: TEST_NOW };
    props.onReadPullRequestMergeOptions = vi.fn(async () => ({
      methods: ['MERGE', 'SQUASH'] as Array<'MERGE' | 'SQUASH'>, defaultMethod: 'MERGE' as const,
      deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task/save', base: 'main'
    }));
    props.onMergePullRequest = vi.fn(async () => undefined);
    render(<Page {...props} />);

    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Ready to merge' })).toBeDefined();
    // A pull request already ready for review is not offered as a draft step.
    expect(within(slot).queryByRole('button', { name: 'Mark as ready' })).toBeNull();
    fireEvent.click(within(slot).getByRole('button', { name: 'Merge' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge pull request' });
    fireEvent.click(await within(dialog).findByRole('radio', { name: 'Squash' }));
    // The task's own branch is deleted with the merge unless the person keeps it.
    expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(props.onMergePullRequest).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(props.onMergePullRequest).toHaveBeenCalledWith('task-1', 'SQUASH', head, true));
  });

  it('lets Task Monki merge a moved base, and sends the agent only the files a merge stopped on', async () => {
    const props = movedBaseProps();
    const update = { sha: 'a'.repeat(40), ref: 'main', commits: 2 };
    const merge = vi.fn()
      .mockResolvedValueOnce({ ...update, conflicts: [] })
      .mockResolvedValueOnce({ ...update, conflicts: ['src/save.ts'] });
    render(<Page {...props} onMergePullRequestUpdate={merge} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const updateWithMain = within(slot).getByRole('button', { name: 'Update with main' }) as HTMLButtonElement;

    // A clean merge asks nothing of the agent: Push update is the next step.
    fireEvent.click(updateWithMain);
    await waitFor(() => expect(merge).toHaveBeenCalledWith('task-1', 'BASE'));
    await waitFor(() => expect(waits(updateWithMain)).toBe(false));
    expect(told(props)).toEqual([]);

    // A merge Git stopped on sends the agent the files, and leaves every Git write to Task Monki.
    fireEvent.click(updateWithMain);
    await waitFor(() => expect(told(props)).toHaveLength(1));
    expect(told(props)[0]!.text).toContain('- `src/save.ts`');
    expect(told(props)[0]!.text).toContain('Do not run Git commands that change the repository');
  });

  // Catches a pressed step that loses its press (disabled while it runs), runs twice, or says its failure nowhere or twice.
  it('holds the pressed step while it runs, runs it once, and says its failure once under the step', async () => {
    const props = movedBaseProps();
    let refuse!: (reason: Error) => void;
    const merge = vi.fn(() => new Promise<never>((_resolve, reject) => { refuse = reject; }));
    render(<Page {...props} onMergePullRequestUpdate={merge} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const updateWithMain = within(slot).getByRole('button', { name: 'Update with main' }) as HTMLButtonElement;
    fireEvent.click(updateWithMain);
    fireEvent.click(updateWithMain);
    expect(merge).toHaveBeenCalledTimes(1);
    expect([waits(updateWithMain), updateWithMain.getAttribute('aria-busy')]).toEqual([false, 'true']);

    await act(async () => refuse(new Error('main moved again.')));
    expect(within(slot).getByRole('alert').textContent).toBe('main moved again.');
    expect(screen.getAllByText('main moved again.')).toHaveLength(1);
    expect(updateWithMain.getAttribute('aria-busy')).toBeNull();
  });

  it('names a merge the agent resolved as the work Push update finishes, not as conflicts', () => {
    const props = movedBaseProps();
    // Git still counts the files the agent fixed as conflicted: it cannot stage them.
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'CONFLICTED', health: 'ERROR' } });
    props.gitSnapshot = makeGitSnapshotRecord({ ...props.gitSnapshot, status: 'CONFLICTED', conflictedCount: 1, operationInProgress: 'merge', aheadCount: 1 });
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Changes not pushed' })).toBeDefined();
    expect(within(slot).getByText('Merge in progress')).toBeDefined();
    expect(within(slot).getByRole('button', { name: 'Push update' })).toBeDefined();
    expect(screen.queryByText('Git conflicts')).toBeNull();
  });

  it('names a fork\'s moved base as the task\'s state without offering to update a branch only its author can push to', () => {
    const props = movedBaseProps();
    const head = props.pullRequest!.headRefOid!;
    const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, ciChecks: 'FAILING' }, remoteSource: {
      provider: 'GITHUB', host: 'github.com', repositoryPath: 'acme/widgets', kind: 'PULL_REQUEST', number: 82,
      url: 'https://github.com/acme/widgets/pull/82', title: 'Save layouts',
      snapshotArtifactId: '00000000-0000-4000-8000-000000000082', capturedAt: TEST_NOW,
      pullRequest: { headRefName: 'save', baseRefName: 'main', crossRepository: true, headRepositoryPath: 'contributor/widgets', headSha: head, mergeBaseSha: 'b'.repeat(40) }
    } });
    // Its checks failed as well: the base that moved still leads, as the platform holds the merge on it.
    props.ciRollup = { ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'FAILING', requiredStatus: 'UNKNOWN', totalCount: 1, pendingCount: 0,
      passingCount: 0, failingCount: 1, skippedCount: 0, canceledCount: 0, checkDetails: [{ name: 'test', status: 'failed' }], observedAt: TEST_NOW };
    render(<Page {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Merge blocked' })).toBeDefined();
    expect(screen.getByText('Conflicts with main')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Update with main' })).toBeNull();
  });

  it('keeps the pull request steps on the page while the agent review holds the Now panel', async () => {
    const head = 'f'.repeat(40);
    const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', branchName: 'task/save' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1', projection: {
      worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82,
      ciChecks: 'PASSING', reviews: 'APPROVED', merge: 'MERGEABLE',
      agentReview: { status: 'NEEDS_CHANGES', runId: 'review-1', result: { schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'Fix validation.',
        findings: [{ id: 'finding-1', severity: 'MAJOR', title: 'Invalid input accepted', explanation: 'Reject an invalid value.' }] } }
    } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run, makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'COMPLETED' })];
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'PUSHED', headSha: head, upstreamSha: head });
    props.pullRequest = { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
      isDraft: false, headRefOid: head, headRefName: 'task/save', baseRefName: 'main', title: 'Save layouts', observedAt: TEST_NOW };
    props.ciRollup = { ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'PASSING', requiredStatus: 'UNKNOWN', totalCount: 1,
      pendingCount: 0, passingCount: 1, failingCount: 0, skippedCount: 0, canceledCount: 0, checkDetails: [{ name: 'unit', status: 'passed' }], observedAt: TEST_NOW };
    props.reviewRollup = { ...owner, id: 'review-rollup-1', pullRequestNumber: 82, headSha: head, status: 'APPROVED', observedAt: TEST_NOW };
    props.mergeSnapshot = { ...owner, id: 'merge-1', pullRequestNumber: 82, headSha: head, status: 'MERGEABLE', mergedAt: null, observedAt: TEST_NOW };
    props.onReadPullRequestMergeOptions = vi.fn(async () => ({
      methods: ['MERGE'] as Array<'MERGE'>, defaultMethod: 'MERGE' as const, deletesBranchOnMerge: false, canDeleteBranch: true, head: 'task/save', base: 'main'
    }));
    props.onMergePullRequest = vi.fn(async () => undefined);
    render(<Page {...props} />);

    // The review's step leads; merging is still a step the page offers, beside it.
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('button', { name: 'Request changes' })).toBeDefined();
    expect(within(slot).queryByRole('button', { name: 'Merge' })).toBeNull();
    const delivery = screen.getByRole('heading', { name: 'Delivery' }).closest('section')!;
    expect(within(delivery).getByText('Ready to merge')).toBeDefined();
    fireEvent.click(within(delivery).getByRole('button', { name: 'Merge' }));
    expect(await screen.findByRole('dialog', { name: 'Merge pull request' })).toBeDefined();
    expect(props.onMergePullRequest).not.toHaveBeenCalled();
  });
});

/** An open pull request the platform holds back because it conflicts with a base that moved. */
function movedBaseProps(): PageProps {
  const head = 'f'.repeat(40);
  const owner = { taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1' };
  const props = detailProps();
  props.worktree = { ...props.worktree!, ownership: 'MANAGED', branchName: 'task/save' };
  props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_REVIEW', currentRunId: 'run-1', projection: {
    worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'OPEN_READY', githubPullRequestNumber: 82, merge: 'BLOCKED'
  } });
  props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
  props.runs = [props.run];
  props.gitSnapshot = makeGitSnapshotRecord({ status: 'PUSHED', headSha: head, upstreamSha: head });
  props.pullRequest = { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
    isDraft: false, headRefOid: head, headRefName: 'task/save', baseRefName: 'main', title: 'Save layouts', observedAt: TEST_NOW };
  props.mergeSnapshot = { ...owner, id: 'merge-1', pullRequestNumber: 82, headSha: head, status: 'BLOCKED', mergedAt: null, observedAt: TEST_NOW,
    raw: { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' } };
  return props;
}

// A runner's task opens before its host answered with the rest.
it('opens as the task arrives on a page that had none yet', () => {
  const props = detailProps();
  const { task, ...before } = props;
  const view = render(<Page {...before} />);
  expect(screen.getByText('No task selected')).toBeTruthy();
  view.rerender(<Page {...before} task={task!} />);
  expect(screen.getByRole('heading', { level: 1, name: 'Test task' })).toBeTruthy();
});

it('offers no move to review after a turn that changed no file, which the host would refuse', () => {
  const props = detailProps();
  props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
  props.task = makeTaskRecord({ ...props.task, currentRunId: 'run-1', projection: { worktree: 'PRESENT', git: 'CLEAN', agentRun: 'COMPLETED' } });
  props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
  props.runs = [props.run];
  props.gitSnapshot = makeGitSnapshotRecord({ status: 'CLEAN' });
  const view = render(<Page {...props} />);
  expect(screen.queryByRole('button', { name: 'Move to review' })).toBeNull();
  view.rerender(<Page {...props} gitSnapshot={makeGitSnapshotRecord({ status: 'DIRTY', workingDiffFileCount: 1 })} />);
  expect(screen.getByRole('button', { name: 'Move to review' })).toBeTruthy();
});

it('goes from a work that covers the chat to what the agent asks, with the focus on its first answer, never on Yes', () => {
  const props = detailProps();
  props.run = makeRunRecord({ status: 'AWAITING_APPROVAL', chatId: 'task-1', providerTurnId: 'turn-1' });
  props.runs = [props.run];
  props.task = makeTaskRecord({ ...props.task, currentRunId: 'run-1', projection: { worktree: 'PRESENT', agentRun: 'AWAITING_APPROVAL' } });
  props.interactions = [makeInteractionRequest()];
  render(<Page {...props} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Expand the work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Go to request' }));
  expect(screen.getByRole('button', { name: 'Expand the work' })).toBeTruthy();
  expect(document.activeElement).toBe(within(screen.getByRole('region', { name: 'Run this command?' })).getByRole('button', { name: 'No, because…' }));
});

describe('from the Preview to the task agent', () => {
  it('puts the handoff into the chat\'s field beside what is written there, for the person to send', async () => {
    const props = detailProps();
    render(<Page {...props} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Half a thought' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    fireEvent.keyDown(await screen.findByRole('button', { name: 'More preview actions' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Send to task agent' }));
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(field.value).toMatch(/^Half a thought\n\n[^]*Inspect preview\.yaml/u);
    expect(document.activeElement).toBe(field);
    expect(told(props)).toEqual([]);
  });
});

describe('the chat and the work beside it', () => {
  const WIDE = window.innerWidth;
  afterEach(() => { window.innerWidth = WIDE; });
  const work = () => screen.getByRole('complementary', { name: 'The work' });
  const main = () => screen.getByRole('main');
  const field = () => within(main()).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });

  it('has one heading: the page names the task, and the work does where it covers the page', () => {
    render(<Page {...detailProps()} />);
    expect(screen.getAllByRole('heading', { level: 1 }).map((heading) => heading.closest('main'))).toEqual([main()]);
    fireEvent.click(screen.getByRole('button', { name: 'Expand the work' }));
    expect(within(work()).getByRole('heading', { level: 1, name: 'Test task' })).toBeDefined();
    expect(within(work()).getByRole('button', { name: 'Task options for Test task' })).toBeDefined();
  });

  it('goes and comes back at one place, by the same keys, with the view that stood there and the words of the chat', () => {
    render(<Page {...detailProps()} />);
    fireEvent.change(field(), { target: { value: 'Half a thought' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the work' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show the work' }));
    fireEvent.keyDown(document.body, { key: 'b', metaKey: true, shiftKey: true });
    expect(screen.getByRole('tab', { name: 'Preview', selected: true })).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide the work' }));
    expect(field().value).toBe('Half a thought');
  });

  it('opens on what is asked in a small window while the work did not begin, with the step that starts it', () => {
    window.innerWidth = 880;
    const props = detailProps();
    props.task = makeTaskRecord({ ...props.task, prompt: 'Round the total once.', workflowPhase: 'BACKLOG', currentRunId: undefined });
    props.runs = [];
    render(<Page {...props} />);
    expect(screen.queryByRole('button', { name: 'Hide the work' })).toBeNull();
    expect(within(main()).getByText('Round the total once.')).toBeDefined();
    expect(within(main()).getByRole('button', { name: 'Start work' })).toBeDefined();
  });

  it('shows the files of a request that did not run yet by name and size, and draws none that could run', () => {
    const props = detailProps();
    const file = { taskId: 'task-1', sha256: 'inner-name', createdAt: TEST_NOW };
    props.attachments = [
      { ...file, id: 'notes', ordinal: 0, displayName: 'notes.md', kind: 'text', mediaType: 'text/markdown', byteCount: 1024 * 1024 },
      { ...file, id: 'drawing', ordinal: 1, displayName: '<unsafe>.svg', kind: 'text', mediaType: 'image/svg+xml', byteCount: 42 * 1024 }
    ];
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'BACKLOG', currentRunId: undefined, initialAttachmentIds: ['notes', 'drawing'] });
    props.runs = [];
    render(<Page {...props} />);
    const files = within(main()).getByRole('list', { name: 'Files' });
    for (const words of ['notes.md', '1 MB', '<unsafe>.svg', '42 KB']) expect(files.textContent).toContain(words);
    expect(files.querySelector('img, object, iframe')).toBeNull();
    expect(files.innerHTML).not.toContain('inner-name');
  });

  it('goes through the views by the arrow keys, and the focus stays on the one that shows', async () => {
    render(<Page {...detailProps()} />);
    screen.getByRole('tab', { name: 'Overview' }).focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Review', selected: true })));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Overview', selected: true })));
  });

  it('lies over the chat in a small window, and leaves the chat the person is in as the window gets small', () => {
    window.innerWidth = 880;
    const small = render(<Page {...detailProps()} />);
    expect(within(work()).getByRole('heading', { level: 1, name: 'Test task' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the work' }));
    expect(within(main()).getByRole('heading', { level: 1, name: 'Test task' })).toBeDefined();
    small.unmount();

    window.innerWidth = 1152;
    render(<Page {...detailProps()} />);
    field().focus();
    window.innerWidth = 880;
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(screen.queryByRole('button', { name: 'Hide the work' })).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('offers what can be done now in the head of the view, except where the view offers it itself', async () => {
    const props = detailProps();
    props.initialTab = 'preview';
    render(<Page {...props} />);
    // Imported work before any run can be reviewed.
    fireEvent.click(within(work()).getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));
    fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    expect(screen.queryByRole('button', { name: 'Run agent review' })).toBeNull();
  });

  it('puts a side chat in the place of the chat while a view stands there, so the question is beside what it is about', () => {
    const props = detailProps();
    props.initialTab = 'review';
    props.run = makeRunRecord({ status: 'COMPLETED', endedAt: TEST_NOW });
    props.runs = [props.run];
    render(<Page {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Side chat' }));
    expect(main().contains(screen.getByRole('complementary', { name: 'Side chat' }))).toBe(true);
    expect(screen.getByRole('tab', { name: 'Review', selected: true })).toBeDefined();
  });

  it('sends the words of the field with the review\'s request, and leaves none there', async () => {
    const props = reviewNeedsChanges(detailProps());
    props.initialTab = 'review';
    render(<Page {...props} />);
    fireEvent.change(field(), { target: { value: 'Keep the old name.' } });
    const ask = within(main()).getByRole('region', { name: '1 fix from the review' });
    await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Request changes' })); });
    expect(told(props)).toEqual([expect.objectContaining({ text: expect.stringContaining('Keep the old name.'), reviewRequest: expect.anything() })]);
    expect(field().value).toBe('');
  });
});

describe('Run review on the Overview', () => {
  // Catches a press of Run review whose start the host has not answered after the starting wait,
  // which then read as a refusal ("Another task action is in progress.") beside its own control.
  it('stays pending on its own control while its start is in flight, with no reason beside it', async () => {
    vi.useFakeTimers();
    try {
      const props = detailProps();
      props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
      props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1', projection: { worktree: 'PRESENT', git: 'DIRTY', agentRun: 'COMPLETED' } });
      props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
      props.runs = [props.run];
      props.drive.onReview = vi.fn(() => new Promise<void>(() => undefined));
      render(<Page {...props} />);
      const runReview = () => within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Run agent review' });
      fireEvent.click(runReview());
      expect(props.drive.onReview).toHaveBeenCalledOnce();
      // The host has not recorded the review when the starting wait ends.
      act(() => { vi.advanceTimersByTime(5000); });
      expect(runReview().getAttribute('aria-busy')).toBe('true');
      // The guard holds the other steps; the pending control beside them says why.
      expect(waits(screen.getByRole('button', { name: 'Commit' }))).toBe(true);
      expect(screen.queryByText('Another task action is in progress.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

it('tells the agent nothing where the person canceled a question on the way to the failed check\'s log', async () => {
  const props = movedBaseProps();
  delete props.mergeSnapshot;
  props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, ciChecks: 'FAILING', merge: 'MERGEABLE' } });
  props.ciRollup = { id: 'ci-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', pullRequestNumber: 82, headSha: props.pullRequest!.headRefOid!, status: 'FAILING', requiredStatus: 'UNKNOWN',
    totalCount: 1, pendingCount: 0, passingCount: 0, failingCount: 1, skippedCount: 0, canceledCount: 0, checkDetails: [{ name: 'test', status: 'failed' }], observedAt: TEST_NOW };
  props.onReadPullRequestCheckLogs = vi.fn(async () => { throw new Canceled(); });
  render(<Page {...props} />);
  const fix = screen.getByRole('button', { name: 'Fix checks' });
  fireEvent.click(fix);
  await waitFor(() => expect(props.onReadPullRequestCheckLogs).toHaveBeenCalled());
  await waitFor(() => expect(fix.getAttribute('aria-busy')).not.toBe('true'));
  expect(props.chat.writing!.send).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
});

describe('a push that failed', () => {
  // Catches Git's output in the card, and the same failure said by the title, the fact and the button.
  it('is said once, in one sentence with what helps, and has Git\'s words under Details alone', async () => {
    const printed = 'Command failed with exit code 1: git\nerror: RPC failed; HTTP 403';
    const props = movedBaseProps();
    delete props.mergeSnapshot;
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'COMMITTED_UNPUSHED', branchPublication: 'FAILED', merge: 'MERGEABLE' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', headSha: 'a'.repeat(40), upstreamSha: 'f'.repeat(40), aheadCount: 1 });
    props.branchPublication = { id: 'publication-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', remoteName: 'origin', branchName: 'task/save',
      remoteRef: 'origin/task/save', headSha: 'a'.repeat(40), status: 'FAILED', error: printed, requestedAt: TEST_NOW, updatedAt: TEST_NOW };
    props.drive.onCreatePullRequest = vi.fn(async () => { throw new HostRequestError('The push failed. Push again, or see what Git said.', 'FAILED', false, undefined, undefined, undefined, printed); });
    render(<Page {...props} />);
    const push = screen.getByRole('button', { name: 'Push update' });
    fireEvent.click(push);
    await waitFor(() => expect(props.drive.onCreatePullRequest).toHaveBeenCalled());
    await waitFor(() => expect(push.getAttribute('aria-busy')).not.toBe('true'));
    expect(screen.getAllByText('Push again, or see what Git said.')).toHaveLength(1);
    expect(screen.queryByText(/The push failed/u)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const words = screen.getByText(/RPC failed; HTTP 403/u).closest('details');
    expect(words?.open).toBe(false);
  });
});

describe('PR Status as a task opens', () => {
  // Catches a task page that shows a pull request as last read until the person presses Refresh, a
  // read on open that holds the task's other steps, and one that reads again on every open.
  it('reads a pull request last read long ago once as its task opens, holding no other step', async () => {
    const props = movedBaseProps();
    props.drive.onRefreshGitHub = vi.fn(() => new Promise<void>(() => undefined));
    const view = render(<Page {...props} />);
    await waitFor(() => expect(props.drive.onRefreshGitHub).toHaveBeenCalledWith('task-1', true));
    // The record's Refresh shows the read as its own; the step the pull request needs stays open.
    expect(screen.getByRole('button', { name: 'Refresh pull request' }).getAttribute('aria-busy')).toBe('true');
    expect(waits(within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Update with main' }))).toBe(false);
    view.rerender(<Page {...props} events={[]} />);
    await act(async () => undefined);
    expect(props.drive.onRefreshGitHub).toHaveBeenCalledOnce();
  });

  it('reads nothing as a task opens whose pull request was read moments ago, or is merged', async () => {
    const recent = movedBaseProps();
    recent.pullRequest = { ...recent.pullRequest!, observedAt: new Date().toISOString() };
    const first = render(<Page {...recent} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(recent.drive.onRefreshGitHub).not.toHaveBeenCalled();
    first.unmount();
    const merged = movedBaseProps();
    merged.pullRequest = { ...merged.pullRequest!, status: 'MERGED', state: 'MERGED' };
    merged.task = makeTaskRecord({ ...merged.task, workflowPhase: 'DONE', projection: { ...merged.task!.projection, githubPullRequest: 'MERGED', merge: 'MERGED' } });
    render(<Page {...merged} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(merged.drive.onRefreshGitHub).not.toHaveBeenCalled();
  });
});
