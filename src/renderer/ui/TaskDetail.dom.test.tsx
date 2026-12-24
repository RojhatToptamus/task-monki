import { useState, type ComponentProps } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { EMPTY_REVIEW_DRAFT, REVIEW_REQUEST_ITEM_LIMIT, type AgentModel, type AgentRuntimeState } from '../../shared/contracts';
import type { PullRequestCheckLog } from '../../shared/pullRequestActions';
import { makeAgentItemRecord, makeGitSnapshotRecord, makeRunRecord, makeTaskRecord, TEST_NOW } from '../../testSupport/rendererRecords';
import type { GitHostLinksBridge } from '../api/platform/platform';
import { GitHostLinksProvider } from './gitHostLinks';
import { TaskDetail, type TaskDriveActions } from './TaskDetail';
import { renderWithHost, runnerFacts, testHost } from '../../testSupport/hostTestKit';
import type { RendererOperations } from '../../shared/host/operations';
import type { HostFacts } from '../api/hostClient';

const hostOps = { getApplicationPreview: vi.fn(async () => ({ name: 'fixture', hasConfigurationFile: true })), readArtifact: vi.fn(async () => 'diff --git a/output.txt b/output.txt\n--- a/output.txt\n+++ b/output.txt\n@@ -1 +1 @@\n-old\n+new\n'), readReviewChanges: vi.fn(async () => ({ status: 'UNAVAILABLE', reason: 'NOT_RECORDED' })), listTaskCommits: vi.fn(async () => ({ status: 'UNAVAILABLE' })) } as unknown as RendererOperations;

const GITHUB_REMOTE = (['fetch', 'push'] as const).map((direction) => ({ name: 'origin', url: 'https://github.com/acme/widgets.git', direction }));

function detailProps(): ComponentProps<typeof TaskDetail> & {
  attachmentOptions: NonNullable<ComponentProps<typeof TaskDetail>['attachmentOptions']>;
  drive: TaskDriveActions;
} {
  return {
    drive: { onStart: vi.fn(), onCancel: vi.fn(), onSteer: vi.fn(), onContinue: vi.fn(), onSendReviewRequest: vi.fn(), onRetry: vi.fn(), onRespondToInteraction: vi.fn(), onQueueInstruction: vi.fn(), onEditInstruction: vi.fn(), onSendInstruction: vi.fn(), onReview: vi.fn(), onTransition: vi.fn(), onReopen: vi.fn(), onCreatePullRequest: vi.fn(), onRefreshGitHub: vi.fn() },
    attachmentOptions: { enabled: true, onStageBatch: vi.fn(), onDiscard: vi.fn() },
    agentInstructions: [], agentDraft: '', onPrepareTaskAgent: vi.fn(), onSavePrompt: vi.fn(), onReadAttachment: vi.fn(), onAgentDraftChange: vi.fn(), onFlushAgentDraft: vi.fn(), reviewDraft: EMPTY_REVIEW_DRAFT, onReviewDraftChange: vi.fn(),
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

describe('imported task actions', () => {
  it('keeps the detached Preview conversation out of implementation activity', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    const previewRun = makeRunRecord({ id: 'preview-run', mode: 'PREVIEW', status: 'COMPLETED' });
    props.events = [{ id: 'preview-complete', type: 'AGENT_RUN_COMPLETED', taskId: props.task!.id,
      runId: previewRun.id, source: 'provider', sourceEventId: 'preview-complete',
      occurredAt: TEST_NOW, receivedAt: TEST_NOW, payload: {} }];
    props.previewAgent = {
      runs: [previewRun], items: [], instructions: [], interactions: [], sessions: [], plans: [],
      models: [], runtimes: [], defaults: { runtimeId: 'codex' },
      send: vi.fn(), stop: vi.fn(), editQueued: vi.fn(), respond: vi.fn()
    };
    render(<TaskDetail {...props} />);
    expect(screen.queryByText(/latest Implementation completed/i)).toBeNull();
  });

  it('does not replace a missing historical capture with current Git evidence', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    const captured = makeGitSnapshotRecord({ id: 'captured', diffArtifactId: 'diff-captured' });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1' });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED', afterGitSnapshotId: captured.id });
    props.runs = [props.run];
    props.gitSnapshots = [captured];
    props.artifacts = [{ id: 'diff-captured', taskId: 'task-1', kind: 'diff', byteCount: 120, createdAt: TEST_NOW, updatedAt: TEST_NOW }];
    const view = render(<TaskDetail {...props} />);
    fireEvent.click(await screen.findByText('1 file changed'));
    fireEvent.click(screen.getByRole('button', { name: 'View diff' }));
    expect(screen.getByText('Earlier capture')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Changes to show' })).toBeNull();

    view.rerender(<TaskDetail {...props} gitSnapshots={[]} gitSnapshot={makeGitSnapshotRecord({ headSha: 'newer-head', diffArtifactId: 'newer-diff' })} />);
    expect(screen.getByText('Earlier capture unavailable')).toBeDefined();
    expect(screen.queryByText(/newer-head/)).toBeNull();
    expect(screen.queryByText('output.txt')).toBeNull();
  });

  it('requires a first coding instruction but starts review directly without a separate phase action', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    render(<TaskDetail {...props} />);
    const start = screen.getByRole('button', { name: 'Start implementation' });
    start.focus();
    fireEvent.click(start);
    const dialog = screen.getByRole('dialog', { name: 'Start implementation' });
    const instruction = within(dialog).getByRole('textbox', { name: 'What should the agent do?' });
    expect(within(dialog).getByText('The agent will edit your original imported checkout.')).toBeDefined();
    expect(instruction).toBe(document.activeElement);
    expect((within(dialog).getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(start).toBe(document.activeElement));
    fireEvent.click(start);
    fireEvent.change(screen.getByRole('textbox', { name: 'What should the agent do?' }), { target: { value: 'Fix the imported validation bug.' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Start implementation' }));
    await waitFor(() => expect(props.drive.onStart).toHaveBeenCalledWith(
      'task-1',
      'Fix the imported validation bug.',
      props.task!.agentSettings,
      undefined
    ));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));
    expect(props.drive.onTransition).not.toHaveBeenCalled();
    expect(props.onPrepareWorktree).not.toHaveBeenCalled();
  });

  it('starts a task on a connected ChatGPT plan while the person\'s own Codex login is signed out', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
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
    const view = render(<TaskDetail {...onConnections('conn-chatgpt')} />);
    expect((screen.getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(false);
    view.unmount();
    // Named nowhere, the task runs on the person's own login, which waits for its sign-in.
    render(<TaskDetail {...onConnections()} />);
    expect((screen.getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('Sign in to Codex before starting a task.').length).toBeGreaterThan(0);
  });

  it('changes the comparison beside the diff, retains failed input, and restores focus on cancellation', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    props.onUpdateWorktreeComparison = vi.fn().mockRejectedValueOnce(new Error('Comparison was not found.')).mockResolvedValue(undefined);
    render(<TaskDetail {...props} />);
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
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    props.worktree = { ...props.worktree!, baseRef: 'HEAD' };
    props.task = makeTaskRecord({ ...props.task, projection: { worktree: 'PRESENT', git: 'CLEAN' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'CLEAN', baseRef: 'HEAD', commitsAheadOfBase: 0, committedDiffFileCount: 0 });
    props.drive.onCreatePullRequest = vi.fn().mockRejectedValueOnce(new Error('Target branch was not found.')).mockResolvedValue(undefined);
    render(<TaskDetail {...props} />);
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
    expect(props.drive.onCreatePullRequest).toHaveBeenLastCalledWith('task-1', props.task!.title, 'release/next', undefined);
    expect(props.onUpdateWorktreeComparison).not.toHaveBeenCalled();
  });

  function reviewNeedsChanges(props: ReturnType<typeof detailProps>) {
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

  it('withdraws Request changes once the review it would send goes stale', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = reviewNeedsChanges(detailProps());
    const mounted = render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(await screen.findByRole('tab', { name: 'Review', selected: true })).toBeDefined();
    // It opens on the request sheet, so the person sees what will be sent.
    const sheet = screen.getByRole('dialog', { name: 'Request changes' });
    expect(within(sheet).getByRole('button', { name: 'Request changes' })).toHaveProperty('disabled', false);

    mounted.rerender(<TaskDetail {...props} task={{ ...props.task!, projection: { ...props.task!.projection,
      agentReview: { ...props.task!.projection.agentReview!, status: 'STALE' } } }} />);

    // An out-of-date review's findings are context only: nothing is left to send.
    expect(screen.queryByRole('button', { name: /^\d+ fix/ })).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Request changes' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByRole('article', { name: 'Major finding: Invalid input accepted' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Dismiss this finding' })).toBeNull();
    expect(props.drive.onStart).not.toHaveBeenCalled();
    expect(props.drive.onContinue).not.toHaveBeenCalled();
  });

  it('starts a detached review without a source run and routes findings to the first coding instruction', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    props.task!.workflowPhase = 'REVIEW';
    const mounted = render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));
    mounted.unmount();
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, agentReview: {
      status: 'NEEDS_CHANGES', runId: 'review-1', result: { schemaVersion: 'agent-review/v1', verdict: 'NEEDS_CHANGES', summary: 'Fix validation.', findings: [{ id: 'finding-1', severity: 'MAJOR', title: 'Invalid input accepted', explanation: 'Reject an invalid value.', path: 'src/input.ts', line: 1 }] }
    } } });
    props.runs = [makeRunRecord({ id: 'review-1', mode: 'REVIEW', status: 'COMPLETED' })];
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(await screen.findByRole('tab', { name: 'Review', selected: true })).toBeDefined();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Request changes' })).getByRole('button', { name: 'Request changes' }));
    // The first turn carries the request item by item, so its answers read as a round.
    await waitFor(() => expect(props.drive.onStart).toHaveBeenCalledWith(
      'task-1',
      expect.stringContaining('Invalid input accepted'),
      props.task!.agentSettings,
      expect.objectContaining({ reviewRunId: 'review-1', items: [expect.objectContaining({ number: 1, kind: 'FINDING', findingId: 'finding-1' })] })
    ));
    expect(props.drive.onContinue).not.toHaveBeenCalled();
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
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = managed(status, phase);
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Checkout missing' })).toBeTruthy();
    fireEvent.click(within(slot).getByRole('button', { name: 'Restore worktree' }));
    expect(props.onPrepareWorktree).toHaveBeenCalledWith('task-1');
  });

  it('restores a missing checkout before offering to retry a failed run in it', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = managed('MISSING', 'REVIEW');
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: 'run-1',
      projection: { worktree: 'MISSING', agentRun: 'FAILED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'FAILED' });
    props.runs = [props.run];
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('button', { name: 'Restore worktree' })).toBeTruthy();
    expect(within(slot).queryByRole('button', { name: 'Retry implementation' })).toBeNull();
  });

  it('offers Create draft PR exactly once, with the finishing actions, before a pull request exists', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED', agentRun: 'COMPLETED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    render(<TaskDetail {...props} />);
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
    HTMLElement.prototype.scrollTo = vi.fn();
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
  function renderLinked(props: ReturnType<typeof detailProps>, state: 'connected' | 'disconnected') {
    const openSettings = vi.fn();
    const bridge = {
      status: async () => ({ state }), connect: vi.fn(), disconnect: vi.fn(), onStatus: () => () => undefined
    } as GitHostLinksBridge;
    render(<GitHostLinksProvider bridge={bridge} openSettings={openSettings}><TaskDetail {...props} /></GitHostLinksProvider>);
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
    const view = render(<TaskDetail {...committed(elsewhere)} />);
    expect(within(screen.getByRole('region', { name: 'Push' })).getByText('git push -u backup task/fix-it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    view.unmount();
    render(<TaskDetail {...committed([])} />);
    expect(screen.queryByRole('region', { name: 'Push' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
  });

  /** The task's last delivery check, which found a push only the person can make. */
  const checked = (props: ReturnType<typeof detailProps>, status: 'FORK' | 'LFS_FILES', error: string) => ({ id: 'check-1', taskId: 'task-1', iterationId: 'iteration-1',
    worktreeId: 'worktree-1', remoteName: 'origin', host: 'github.com', owner: 'acme', repo: 'widgets', status, error, checkedAt: TEST_NOW,
    ...(status === 'LFS_FILES' ? { headSha: props.gitSnapshot!.headSha } : {}) });

  // Nothing was pushed and nothing failed: a control that could only be refused again is not offered.
  it('says why the person pushes to a fork, with the command and no Create draft PR, under the words of any committed work', () => {
    const props = committed();
    const error = 'acme/widgets is a fork, which Task Monki does not deliver to.';
    props.deliveryCheck = checked(props, 'FORK', error);
    const view = render(<TaskDetail {...props} />);
    const card = within(screen.getByRole('region', { name: 'Pull request' }));
    expect(card.getByText(error)).toBeTruthy();
    expect(card.getByText('git push -u origin task/fix-it')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    expect(screen.queryByText(/push failed/iu)).toBeNull();
    // The folder delivers elsewhere since: what was found of the fork no longer holds.
    const moved = GITHUB_REMOTE.map((remote) => ({ ...remote, url: 'https://github.com/upstream/widgets.git' }));
    view.rerender(<TaskDetail {...props} repository={{ ...props.repository!, remotes: moved }} />);
    expect(screen.getByRole('button', { name: 'Create draft PR' })).toBeTruthy();
  });

  it('offers Create draft PR again once the person pushed a commit with Git LFS files', () => {
    const props = committed();
    const error = 'This change holds Git LFS files, which Task Monki does not push.';
    props.deliveryCheck = checked(props, 'LFS_FILES', error);
    const view = render(<TaskDetail {...props} />);
    expect(screen.getByText(error)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create draft PR' })).toBeNull();
    view.rerender(<TaskDetail {...props} gitSnapshot={{ ...props.gitSnapshot!, status: 'PUSHED' }}
      task={makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'PUSHED' } })} />);
    expect(screen.getByRole('button', { name: 'Create draft PR' })).toBeTruthy();
    expect(screen.queryByText(error)).toBeNull();
  });

  it('keeps Create draft PR in PR Status while another step holds the Now panel', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'IN_PROGRESS', currentRunId: undefined,
      projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const create = screen.getAllByRole('button', { name: 'Create draft PR' });
    expect(create).toHaveLength(1);
    expect(slot.contains(create[0])).toBe(false);
    expect(screen.getByRole('region', { name: 'Pull request' }).contains(create[0])).toBe(true);
  });

  it('says once on the pull request card why Create draft waits while another delivery action runs', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    // An imported checkout reads its pull request again from the card before one exists.
    const props = detailProps();
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'READY', projection: { worktree: 'PRESENT', git: 'COMMITTED_UNPUSHED' } });
    props.gitSnapshot = makeGitSnapshotRecord({ status: 'COMMITTED_UNPUSHED', commitsAheadOfBase: 1, committedDiffFileCount: 1 });
    let finishRefresh!: () => void;
    props.drive.onRefreshGitHub = vi.fn(() => new Promise<void>((resolve) => { finishRefresh = resolve; }));
    render(<TaskDetail {...props} />);
    const card = screen.getByRole('region', { name: 'Pull request' });
    const create = within(card).getByRole('button', { name: 'Create draft PR' }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);

    fireEvent.click(within(card).getByRole('button', { name: 'Refresh pull request' }));
    await waitFor(() => expect(create.disabled).toBe(true));
    const reason = document.getElementById(create.getAttribute('aria-describedby')!)?.textContent;
    expect(reason).toBeTruthy();
    expect(within(card).getAllByText(reason!)).toHaveLength(1);
    // The pressed Refresh is the one that runs: it holds its press and states no reason of its own.
    const refresh = within(card).getByRole('button', { name: 'Refresh pull request' }) as HTMLButtonElement;
    expect([refresh.disabled, refresh.getAttribute('aria-busy'), refresh.getAttribute('aria-describedby')]).toEqual([false, 'true', null]);

    await act(async () => finishRefresh());
    expect(create.disabled).toBe(false);
  });

  it('leads with finishing once the pull request is merged, not with a review', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = managed('MISSING', 'REVIEW');
    props.worktree = { ...props.worktree!, status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', completionPolicy: 'MANUAL', currentRunId: 'run-1',
      projection: { worktree: 'PRESENT', git: 'PUSHED', agentRun: 'COMPLETED', githubPullRequest: 'MERGED', merge: 'MERGED' } });
    props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
    props.runs = [props.run];
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    // Done is the remaining step, but marking it despite open evidence is the
    // owner's override: offered under More, never promoted to the recommended action.
    expect(within(slot).queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
    fireEvent.keyDown(within(slot).getByRole('button', { name: 'More actions' }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Mark done anyway' })).toBeTruthy();
    expect(within(slot).queryByRole('button', { name: 'Run agent review' })).toBeNull();
  });
});

// Catches an Overview Start that ignores the new worktree's setup, which the Agent tab's waits for, or that
// opens the Agent tab before the start, so a refusal shows nowhere.
describe('Start implementation on the Overview', () => {
  function ready() {
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED', status: 'PRESENT' };
    props.task = makeTaskRecord({ ...props.task, workflowPhase: 'READY', prompt: 'Add pagination.', projection: { worktree: 'PRESENT' } });
    return props;
  }
  const start = () => within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement;

  it('waits for the new worktree\'s setup, as the Agent tab does', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = ready();
    props.worktree = { ...props.worktree!, setup: { environment: {}, status: 'RUNNING' } };
    render(<TaskDetail {...props} />);
    expect(start().disabled).toBe(true);
    expect(screen.getAllByText('Setup is running.').length).toBeGreaterThan(0);
  });

  it('stays on the Overview and says why when the host refuses the start', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = ready();
    props.drive.onStart = vi.fn(async () => { throw new Error('The runner did not start the agent.'); });
    render(<TaskDetail {...props} />);
    fireEvent.click(start());
    expect(await screen.findByText('The runner did not start the agent.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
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
  const menuItems = async () => {
    fireEvent.keyDown(screen.getByRole('button', { name: /^Task options for/u }), { key: 'ArrowDown' });
    return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
  };

  it('titles a draft pull request first on every host, and offers This computer\'s owner the checkout\'s own steps', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const local = delivered();
    const inspectOpenTarget = vi.fn(async () => { throw new Error('No apps here.'); });
    const mac = renderWithHost(testHost({ ...hostOps, inspectOpenTarget }))(<TaskDetail {...local} />);
    expect(await menuItems()).toEqual(expect.arrayContaining(['Debug']));
    // The checkout is This computer's: the menu asks which apps open it.
    expect(inspectOpenTarget).toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Create draft PR' }));
    expect(await screen.findByRole('dialog', { name: 'Create draft PR' })).toBeTruthy();
    expect(local.drive.onCreatePullRequest).not.toHaveBeenCalled();
    mac.unmount();

    const shared = delivered();
    const person = (personId: string, displayName: string) => ({ kind: 'PERSON' as const, personId, displayName, verifiedBy: 'HUB_TOKEN' as const });
    shared.deliveryRequesters = { requestedBy: person('usr_dana', 'Dana Reyes'), requestAuthors: [person('usr_lee', 'lee@example.invalid')] };
    const openOnRunner = vi.fn(async () => { throw new Error('No apps here.'); });
    renderWithHost(testHost({ ...hostOps, inspectOpenTarget: openOnRunner }, { facts: runnerFacts() }))(<TaskDetail {...shared} />);
    // Debug reads a runner task's provider messages too; its checkout is the runner's, which opens in no app here.
    expect(await menuItems()).toEqual(expect.arrayContaining(['Debug']));
    expect(openOnRunner).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    // Who stands behind a runner's pull request is said where it goes out, not in the step that opens it.
    const step = within(screen.getByRole('region', { name: 'Current step' }));
    expect(step.queryByText(/Requested by|Authorized by/u)).toBeNull();
    fireEvent.click(step.getByRole('button', { name: 'Create draft PR' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create draft PR' });
    const fact = (label: string) => within(dialog).getByText(label).nextElementSibling?.textContent;
    expect([fact('Requested by'), fact('Changes asked for by'), fact('Authorized by')]).toEqual(['Dana Reyes', 'lee', 'You']);
    expect(shared.drive.onCreatePullRequest).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create draft PR' }));
    await waitFor(() => expect(shared.drive.onCreatePullRequest).toHaveBeenCalledWith('task-1', expect.any(String), undefined, undefined));
  });

  it('gives a local task the older turns its pages hold, as a runner task has them', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = delivered();
    const onLoad = vi.fn();
    props.earlier = { loading: false, onLoad };
    props.initialTab = 'agent';
    render(<TaskDetail {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load earlier messages' }));
    expect(onLoad).toHaveBeenCalledOnce();
  });
});

describe('Pull request feedback', () => {
  function feedbackDetail(threads: number, configure?: (props: ReturnType<typeof detailProps>) => void, facts?: HostFacts) {
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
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
      return <TaskDetail {...props} reviewDraft={draft} onReviewDraftChange={setDraft} />;
    }
    configure?.(props);
    if (facts) renderWithHost(testHost(hostOps, { facts }))(<Stateful />);
    else render(<Stateful />);
    return props;
  }

  it('reads a runner task\'s pull request feedback through its host, as This computer\'s', async () => {
    const props = feedbackDetail(1, undefined, runnerFacts());
    expect(await screen.findByRole('region', { name: 'Current step' })).toBeDefined();
    await waitFor(() => expect(props.onReadArtifact).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000fb'));
    expect(await screen.findByRole('list', { name: 'Comments' })).toBeDefined();
  });

  it('offers to address what reviewers left unresolved, and shows the request before anything is sent', async () => {
    const props = feedbackDetail(1);
    const slot = screen.getByRole('region', { name: 'Current step' });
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
    expect(props.drive.onSendReviewRequest).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Address comments' }));
    await waitFor(() => expect(props.drive.onSendReviewRequest).toHaveBeenCalledWith(
      'run-1',
      expect.stringContaining('----- BEGIN GITHUB REVIEW 00000000 -----'),
      expect.objectContaining({ items: [expect.objectContaining({ kind: 'DISCUSSION', discussionId: 'PRRT_1', author: 'alice' })] })
    ));
  });

  it('waits on the reviewers once the person answered after them, and asks nothing of the person', async () => {
    feedbackDetail(1, (configured) => {
      configured.reviewRollup = { ...configured.reviewRollup!, feedback: { ...configured.reviewRollup!.feedback!,
        lastOtherCommentAt: '2026-07-07T10:00:00.000Z', lastViewerCommentAt: '2026-07-07T11:00:00.000Z' } };
    });
    const slot = screen.getByRole('region', { name: 'Current step' });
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
    const record = screen.getByText('Pull request', { selector: 'h3' }).closest('section')!;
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
      configured.agentInstructions = [{ id: 'request-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sourceRunId: 'run-1',
        sessionId: 'session-1', order: 1, text: 'Address the comments.', mode: 'FOLLOW_UP', status: 'SUBMITTED', runId: 'run-2', reviewRequest: round,
        createdAt: TEST_NOW, updatedAt: TEST_NOW }];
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
        configured.agentInstructions = [{ id: 'request-1', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sourceRunId: 'run-1',
          sessionId: 'session-1', order: 1, text: 'Address the comments.', mode: 'FOLLOW_UP', status: 'SUBMITTED', runId: 'run-2', createdAt: TEST_NOW,
          updatedAt: TEST_NOW, reviewRequest: { reviewRunId: 'review-1', items: [
            { number: 1, kind: 'DISCUSSION', provider: 'GITHUB', discussionId: 'PRRT_1', author: 'alice', text: 'Fix output.txt.' },
            { number: 2, kind: 'DISCUSSION', provider: 'GITHUB', discussionId: 'PRRT_2', author: 'bob', text: 'Fix other.txt.' }
          ] } }];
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
    fireEvent.click(await within(screen.getByRole('region', { name: 'Current step' })).findByText('Address comments', { selector: 'button' }));
    const send = within(await screen.findByRole('dialog', { name: 'Address comments' })).getByText('Address comments', { selector: 'button' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById(send.getAttribute('aria-describedby')!)?.textContent).toBe(`${REVIEW_REQUEST_ITEM_LIMIT + 1} items, ${REVIEW_REQUEST_ITEM_LIMIT} at most`);
    fireEvent.click(send);
    expect(props.drive.onSendReviewRequest).not.toHaveBeenCalled();
  });
});

describe('Pull request steps', () => {
  it('reads a failed check\'s log once per attempt, and starts a re-run\'s or a new head\'s checks closed', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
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
    const at = (head: string, check: { name: string; status: 'failed'; link?: string }): ComponentProps<typeof TaskDetail> => ({ ...props,
      gitSnapshot: makeGitSnapshotRecord({ status: 'PUSHED', headSha: head, upstreamSha: head }),
      pullRequest: { ...owner, id: 'pr-1', number: 82, url: 'https://github.com/acme/widgets/pull/82', status: 'OPEN_READY', state: 'OPEN',
        isDraft: false, headRefOid: head, title: 'Save layouts', observedAt: TEST_NOW },
      ciRollup: { ...owner, id: 'ci-1', pullRequestNumber: 82, headSha: head, status: 'FAILING', requiredStatus: 'UNKNOWN', totalCount: 1, pendingCount: 0,
        passingCount: 0, failingCount: 1, skippedCount: 0, canceledCount: 0, checkDetails: [check], observedAt: TEST_NOW }
    });
    const firstRun = { name: 'test', status: 'failed' as const, link: 'https://github.com/acme/widgets/actions/runs/1/job/1' };
    const view = render(<TaskDetail {...at('e'.repeat(40), firstRun)} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const row = within(slot).getByRole('button', { name: 'test log' });
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(within(slot).getByText('Reading the log…')).toBeDefined();
    await act(async () => resolveLogs([{ name: 'test', link: firstRun.link, text: 'FAIL src/app.test.ts', truncated: false }]));
    expect(within(slot).getByText('FAIL src/app.test.ts')).toBeDefined();
    fireEvent.click(row);
    fireEvent.click(row);
    expect(within(slot).getByText('FAIL src/app.test.ts')).toBeDefined();
    expect(props.onReadPullRequestCheckLogs).toHaveBeenCalledTimes(1);

    // Re-run failed keeps the head; its attempt is another check with another log.
    view.rerender(<TaskDetail {...at('e'.repeat(40), { ...firstRun, link: 'https://github.com/acme/widgets/actions/runs/1/job/2' })} />);
    const rerun = within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'test log' });
    expect(rerun.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(rerun);
    expect(props.onReadPullRequestCheckLogs).toHaveBeenCalledTimes(2);
    await act(async () => resolveLogs([{ name: 'test', link: 'https://github.com/acme/widgets/actions/runs/1/job/2', text: 'FAIL again', truncated: false }]));
    expect(screen.getByText('FAIL again')).toBeDefined();
    expect(screen.queryByText('FAIL src/app.test.ts')).toBeNull();

    // A status with no page of its own is the same row on every head.
    view.rerender(<TaskDetail {...at('f'.repeat(40), { name: 'test', status: 'failed' })} />);
    const next = within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'test log' });
    expect(next.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('FAIL again')).toBeNull();
    expect(screen.queryByText('No log for this check')).toBeNull();
  });

  it('merges only the head the person saw, with the method and branch they chose', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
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
    render(<TaskDetail {...props} />);

    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Ready to merge' })).toBeDefined();
    // A pull request already ready for review is not offered as a draft step.
    expect(within(slot).queryByRole('button', { name: 'Mark as ready' })).toBeNull();
    fireEvent.click(within(slot).getByRole('button', { name: 'Merge' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge pull request' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Squash' }));
    // The task's own branch is deleted with the merge unless the person keeps it.
    expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(props.onMergePullRequest).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(props.onMergePullRequest).toHaveBeenCalledWith('task-1', 'SQUASH', head, true));
  });

  it('lets Task Monki merge a moved base, and sends the agent only the files a merge stopped on', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = movedBaseProps();
    const update = { sha: 'a'.repeat(40), ref: 'main', commits: 2 };
    const merge = vi.fn()
      .mockResolvedValueOnce({ ...update, conflicts: [] })
      .mockResolvedValueOnce({ ...update, conflicts: ['src/save.ts'] });
    const followUp = vi.fn(async () => undefined);
    render(<TaskDetail {...props} onMergePullRequestUpdate={merge} drive={{ ...props.drive!, onContinue: followUp }} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const updateWithMain = within(slot).getByRole('button', { name: 'Update with main' }) as HTMLButtonElement;

    // A clean merge asks nothing of the agent: Push update is the next step.
    fireEvent.click(updateWithMain);
    await waitFor(() => expect(merge).toHaveBeenCalledWith('task-1', 'BASE'));
    await waitFor(() => expect(updateWithMain.disabled).toBe(false));
    expect(followUp).not.toHaveBeenCalled();

    // A merge Git stopped on sends the agent the files, and leaves every Git write to Task Monki.
    fireEvent.click(updateWithMain);
    await waitFor(() => expect(followUp).toHaveBeenCalledTimes(1));
    expect(followUp).toHaveBeenCalledWith('run-1', expect.stringContaining('- `src/save.ts`'));
    expect(followUp).toHaveBeenCalledWith('run-1', expect.stringContaining('Do not run Git commands that change the repository'));
  });

  // Catches a pressed step that loses its press (disabled while it runs), runs twice, or says its failure nowhere or twice.
  it('holds the pressed step while it runs, runs it once, and says its failure once under the step', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = movedBaseProps();
    let refuse!: (reason: Error) => void;
    const merge = vi.fn(() => new Promise<never>((_resolve, reject) => { refuse = reject; }));
    render(<TaskDetail {...props} onMergePullRequestUpdate={merge} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    const updateWithMain = within(slot).getByRole('button', { name: 'Update with main' }) as HTMLButtonElement;
    fireEvent.click(updateWithMain);
    fireEvent.click(updateWithMain);
    expect(merge).toHaveBeenCalledTimes(1);
    expect([updateWithMain.disabled, updateWithMain.getAttribute('aria-busy')]).toEqual([false, 'true']);

    await act(async () => refuse(new Error('main moved again.')));
    expect(within(slot).getByRole('alert').textContent).toBe('main moved again.');
    expect(screen.getAllByText('main moved again.')).toHaveLength(1);
    expect(updateWithMain.getAttribute('aria-busy')).toBeNull();
  });

  it('names a merge the agent resolved as the work Push update finishes, not as conflicts', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = movedBaseProps();
    // Git still counts the files the agent fixed as conflicted: it cannot stage them.
    props.task = makeTaskRecord({ ...props.task, projection: { ...props.task!.projection, git: 'CONFLICTED', health: 'ERROR' } });
    props.gitSnapshot = makeGitSnapshotRecord({ ...props.gitSnapshot, status: 'CONFLICTED', conflictedCount: 1, operationInProgress: 'merge', aheadCount: 1 });
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Changes not pushed' })).toBeDefined();
    expect(within(slot).getByText('Merge in progress')).toBeDefined();
    expect(within(slot).getByRole('button', { name: 'Push update' })).toBeDefined();
    expect(screen.queryByText('Git conflicts')).toBeNull();
  });

  it('names a fork\'s moved base as the task\'s state without offering to update a branch only its author can push to', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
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
    render(<TaskDetail {...props} />);
    const slot = screen.getByRole('region', { name: 'Current step' });
    expect(within(slot).getByRole('heading', { name: 'Merge blocked' })).toBeDefined();
    expect(screen.getByText('Conflicts with main')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Update with main' })).toBeNull();
  });

  it('keeps the pull request steps on the page while the agent review holds the Now panel', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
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
    render(<TaskDetail {...props} />);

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
function movedBaseProps(): ComponentProps<typeof TaskDetail> {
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

describe('Agent pre-run setup', () => {
  it('reviews a Preview handoff in the initial prompt and stays in Preview if the draft cannot be saved', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    Object.assign(props, readyRuntime());
    let failSave = true;
    const prepare = vi.fn(async (text: string) => {
      if (failSave) throw new Error('Draft storage unavailable');
      return `${props.task!.prompt}\n\n${text}`;
    });
    function Harness() {
      const [task, setTask] = useState(props.task!);
      return <TaskDetail {...props} task={task} {...{ onPrepareTaskAgent: async (text: string) => {
        const promptDraft = await prepare(text);
        setTask({ ...task, promptDraft });
      } }} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    fireEvent.keyDown(await screen.findByRole('button', { name: 'More preview actions' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Send to task agent' }));
    await screen.findByText('Draft storage unavailable');
    expect(screen.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true');
    failSave = false;
    fireEvent.keyDown(screen.getByRole('button', { name: 'More preview actions' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Send to task agent' }));
    const editor = await screen.findByRole('textbox', { name: 'Task prompt' });
    expect((editor as HTMLTextAreaElement).value).toContain('Inspect preview.yaml');
    expect((editor as HTMLTextAreaElement).value).toContain(props.task!.prompt);
    // The handoff only drafts the prompt; starting stays the person's step.
    expect(screen.getByRole('button', { name: 'Start implementation' })).toBeTruthy();
    expect(props.drive.onStart).not.toHaveBeenCalled();
    expect(props.onAgentDraftChange).not.toHaveBeenCalled();
  });

  it('saves an edited prompt before preparing, and keeps it when the save fails', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.worktree = undefined;
    props.task = makeTaskRecord({ prompt: 'Original request', workflowPhase: 'READY', projection: { worktree: 'NOT_CREATED' } });
    let rejectSave = true;
    props.onSavePrompt = vi.fn(async (_prompt, draftOnly) => {
      if (!draftOnly && rejectSave) throw new Error('Storage unavailable');
    });
    Object.assign(props, readyRuntime());
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    const editor = screen.getByRole('textbox', { name: 'Task prompt' });
    fireEvent.change(editor, { target: { value: 'Use the revised request.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
    await screen.findByText('Storage unavailable');
    expect(editor).toHaveProperty('value', 'Use the revised request.');
    expect(props.onPrepareWorktree).not.toHaveBeenCalled();
    rejectSave = false;
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(props.onPrepareWorktree).toHaveBeenCalled());
    expect(props.onSavePrompt).toHaveBeenLastCalledWith('Use the revised request.', false, undefined);
  });

  it('validates prompt image drafts against the model selected before the first run', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    const runtime = readyRuntime();
    const textModel = runtime.models[0]!;
    const imageModel: AgentModel = { ...textModel, id: 'codex:image-model', model: 'image-model',
      displayName: 'Image model', inputModalities: ['text', 'image'] };
    runtime.models.push(imageModel);
    props.task = makeTaskRecord({ prompt: 'Describe the reference.', agentSettings: { model: textModel.model }, workflowPhase: 'READY' });
    props.worktree = undefined;
    Object.assign(props, runtime);
    props.attachmentOptions = {
      ...props.attachmentOptions, model: textModel,
      initialDraft: { id: 'image-draft', createdAt: TEST_NOW, updatedAt: TEST_NOW,
        attachments: [{ id: 'image-file', draftId: 'image-draft', ordinal: 0, displayName: 'reference.png',
          kind: 'image', mediaType: 'image/png', byteCount: 3, sha256: 'a'.repeat(64), createdAt: TEST_NOW }] },
      onReadDraftAttachment: vi.fn().mockResolvedValue({ attachmentId: 'image-file', displayName: 'reference.png',
        kind: 'image', mediaType: 'image/png', byteCount: 3, bytes: new Uint8Array([1, 2, 3]).buffer })
    };
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    await screen.findByRole('button', { name: 'reference.png' });
    expect(screen.getByRole('button', { name: 'Start implementation' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Model: Test model via Codex' }));
    fireEvent.click(screen.getByRole('option', { name: 'Image model via Codex' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start implementation' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
    await waitFor(() => expect(props.onSavePrompt).toHaveBeenCalledWith('Describe the reference.', false, { attachmentDraftId: 'image-draft' }));
    expect(props.attachmentOptions.onStageBatch).not.toHaveBeenCalled();
  });

  it('restores a draft with more attachments than the host reads at once, one at a time', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.task = makeTaskRecord({ prompt: 'Read the notes.', workflowPhase: 'READY' });
    props.worktree = undefined;
    Object.assign(props, readyRuntime());
    const names = ['one.txt', 'two.txt', 'three.txt'];
    let reading = 0;
    // As the host's attachment gate does: a third read while two are in flight is refused.
    const onReadDraftAttachment = vi.fn(async (attachmentId: string) => {
      if (reading >= 2) throw new Error('Too many attachment operations are in progress.');
      reading += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      reading -= 1;
      return { attachmentId, displayName: attachmentId, kind: 'text' as const, mediaType: 'text/plain', byteCount: 1, bytes: new Uint8Array([65]).buffer };
    });
    props.attachmentOptions = {
      ...props.attachmentOptions,
      initialDraft: { id: 'notes-draft', createdAt: TEST_NOW, updatedAt: TEST_NOW,
        attachments: names.map((name, ordinal) => ({ id: name, draftId: 'notes-draft', ordinal, displayName: name,
          kind: 'text' as const, mediaType: 'text/plain', byteCount: 1, sha256: 'a'.repeat(64), createdAt: TEST_NOW })) },
      onReadDraftAttachment
    };
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    for (const name of names) await screen.findByRole('button', { name });
    expect(onReadDraftAttachment).toHaveBeenCalledTimes(3);
  });

  function readyRuntime(): { models: AgentModel[]; runtimes: AgentRuntimeState[] } {
    const model: AgentModel = {
      id: 'codex:test-model',
      runtimeId: 'codex',
      model: 'test-model',
      displayName: 'Test model',
      hidden: false,
      isDefault: true,
      supportedReasoningEfforts: ['low', 'medium'],
      defaultReasoningEffort: 'medium',
      serviceTiers: [],
      inputModalities: ['text']
    };
    return {
      models: [model],
      runtimes: [{
        preflight: {
          runtime: CODEX_RUNTIME_DESCRIPTOR,
          readiness: createRuntimeReadiness('READY', 'Codex is ready.'),
          capabilities: codexCapabilities()
        },
        models: [model],
        refreshedAt: TEST_NOW
      }]
    };
  }

  it('shows the request and one Start before the first run, which prepares the worktree and starts the turn in one press', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.worktree = undefined;
    props.task = makeTaskRecord({
      workflowPhase: 'IN_PROGRESS',
      prompt: 'Add a multiply helper and cover it with tests.',
      projection: { worktree: 'NOT_CREATED' }
    });
    Object.assign(props, readyRuntime());
    // The window's top bar, where the Agent tab's title row sits.
    const titlebar = document.body.appendChild(document.createElement('div'));
    render(<TaskDetail {...props} titlebarSlot={titlebar} />);
    // The Overview's decision slot holds the one setup step, above the request.
    expect(screen.getAllByRole('button', { name: 'Start implementation' })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Request' })).toBeTruthy();
    vi.mocked(props.onPrepareWorktree!).mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
    expect(props.onPrepareWorktree).toHaveBeenCalledWith('task-1', { ask: false });
    await waitFor(() => expect(props.drive!.onStart).toHaveBeenCalledWith('task-1', undefined, expect.anything(), undefined));
    // The Agent tab's pre-run setup offers the same single step with its settings.
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    expect(screen.getAllByRole('button', { name: 'Start implementation' })).toHaveLength(1);
    expect(within(titlebar).getByRole('heading', { name: 'Test task' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Start this task' })).toBeTruthy();
    expect(screen.getByText('Add a multiply helper and cover it with tests.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Request' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Access: / })).toBeTruthy();
    titlebar.remove();
  });

  it('does not present a different permission preset as the saved execution settings', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, agentSettings: {
      sandbox: 'DANGER_FULL_ACCESS', approvalPolicy: 'on-request', approvalsReviewer: 'user'
    } });
    Object.assign(props, readyRuntime());
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    expect(screen.getByRole('button', { name: 'Access: Custom' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
    await waitFor(() => expect(props.drive.onStart).toHaveBeenCalledWith('task-1', undefined, props.task!.agentSettings, undefined));
  });

  it('starts a task opened from an issue from the Agent tab with no request of the person\'s own', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    props.task = makeTaskRecord({ ...props.task, prompt: '', remoteSource: {
      provider: 'GITHUB', host: 'github.com', repositoryPath: 'acme/widgets', kind: 'ISSUE', number: 12,
      url: 'https://github.com/acme/widgets/issues/12', title: 'Crash on save',
      snapshotArtifactId: '00000000-0000-4000-8000-000000000012', capturedAt: '2026-10-17T00:00:00.000Z'
    } });
    Object.assign(props, readyRuntime());
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    const start = screen.getByRole('button', { name: 'Start implementation' }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expect(props.drive.onStart).toHaveBeenCalled());
  });

  it('starts implementation with the execution settings reviewed on the Agent tab', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const props = detailProps();
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    Object.assign(props, readyRuntime());
    render(<TaskDetail {...props} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }));
    fireEvent.keyDown(screen.getByRole('button', { name: /^Access: / }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Network access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }));
    await waitFor(() => expect(props.drive.onStart).toHaveBeenCalledWith('task-1', undefined, {
      networkAccess: true
    }, undefined));
    expect(screen.queryByRole('button', { name: 'Prepare worktree' })).toBeNull();
  });
});

describe('Task title placement', () => {
  function titlebar(): HTMLElement {
    const slot = document.createElement('div');
    document.body.prepend(slot);
    return slot;
  }
  function selectTab(name: string) {
    fireEvent.click(screen.getByRole('tab', { name }));
  }
  function pageHeading(): HTMLElement {
    return screen.getByRole('heading', { level: 1, name: 'Test task' });
  }

  it('keeps the head on the Overview and gives the working tabs the title row in the top bar', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const slot = titlebar();
    render(<TaskDetail {...detailProps()} titlebarSlot={slot} />);

    // The Overview's head states the title and the lifecycle; the top bar stays empty.
    expect(slot.contains(pageHeading())).toBe(false);
    expect(screen.getByRole('list', { name: 'Lifecycle' })).toBeDefined();
    expect(within(slot).queryByRole('button', { name: /Task options/ })).toBeNull();

    for (const name of ['Agent', 'Review', 'Preview']) {
      selectTab(name);
      // One heading, in the top bar with the task's menu; no head above the tabs.
      expect(slot.contains(pageHeading())).toBe(true);
      expect(within(slot).getByRole('button', { name: 'Task options for Test task' })).toBeDefined();
      expect(screen.queryByRole('list', { name: 'Lifecycle' })).toBeNull();
      // Opening a tab never animates the title.
      expect(slot.firstElementChild!.hasAttribute('data-instant')).toBe(true);
    }

    selectTab('Overview');
    expect(slot.contains(pageHeading())).toBe(false);
    slot.remove();
  });

  it('moves the steps the head offered with the title row, except where the tab offers them itself', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const slot = titlebar();
    const props = detailProps();
    props.initialTab = 'agent';
    render(<TaskDetail {...props} titlebarSlot={slot} />);

    // Imported work before any run: reviewing it is reachable from the Agent tab's title row.
    fireEvent.click(within(slot).getByRole('button', { name: 'Run agent review' }));
    await waitFor(() => expect(props.drive.onReview).toHaveBeenCalledWith(undefined));

    // The Review bar offers its own review step, so the title row does not repeat it.
    selectTab('Review');
    expect(within(slot).queryByRole('button', { name: 'Run agent review' })).toBeNull();
    slot.remove();
  });

  it('leaves the title in the top bar when a side panel docks beside a working tab', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const slot = titlebar();
    const props = detailProps();
    props.initialTab = 'agent';
    props.run = makeRunRecord({ status: 'COMPLETED', endedAt: TEST_NOW });
    props.runs = [props.run];
    props.ask = {
      records: { runs: [], items: [], instructions: [], interactions: [], sessions: [], plans: [] },
      ask: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), end: vi.fn(async () => undefined)
    };
    render(<TaskDetail {...props} titlebarSlot={slot} />);

    const tabBar = screen.getByRole('tablist', { name: 'Task sections' }).parentElement!;
    const toggle = within(tabBar).getByRole('button', { name: 'Ask', pressed: false });
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(slot.contains(pageHeading())).toBe(true);
    expect(screen.getByRole('tab', { name: 'Agent', selected: true })).toBeDefined();
    expect(screen.queryByRole('list', { name: 'Lifecycle' })).toBeNull();
    slot.remove();
  });

  it('raises the title row into the top bar once the Overview head scrolls away, and only then animates it', () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    let report: ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { report = callback; }
      observe() {} disconnect() {}
    });
    const slot = titlebar();
    render(<TaskDetail {...detailProps()} titlebarSlot={slot} />);
    const row = () => slot.firstElementChild as HTMLElement;

    // Where the page already is on opening: shown as it is, never animated.
    act(() => report!([{ isIntersecting: true }]));
    expect(row().hasAttribute('data-visible')).toBe(false);
    expect(row().getAttribute('aria-hidden')).toBe('true');

    act(() => report!([{ isIntersecting: false }]));
    expect(row().hasAttribute('data-visible')).toBe(true);
    expect(row().hasAttribute('data-instant')).toBe(false);
    // The head keeps the page's heading; the top bar's copy is not a second one.
    expect(slot.contains(pageHeading())).toBe(false);
    expect(within(slot).getByRole('button', { name: 'Task options for Test task' })).toBeDefined();

    act(() => report!([{ isIntersecting: true }]));
    expect(row().hasAttribute('data-visible')).toBe(false);
    slot.remove();
    vi.unstubAllGlobals();
  });
});

describe('Task sections keyboard navigation', () => {
  it('keeps focus on the selected tab when arrowing into and out of the Agent tab', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    render(<TaskDetail {...detailProps()} />);

    const overview = screen.getByRole('tab', { name: 'Overview' });
    overview.focus();
    // The Agent tab renders the task header inside its conversation, which
    // remounts the tablist; focus must not fall to the page.
    fireEvent.keyDown(overview, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Agent', selected: true })));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Review', selected: true })));
  });
});

describe('a person\'s turns on a runner task', () => {
  const person = (personId: string, displayName: string) => ({ kind: 'PERSON' as const, personId, displayName, verifiedBy: 'HUB_TOKEN' as const });
  const maya = person('usr_maya', 'Maya Chen');
  const ali = person('usr_ali', 'Ali Kaya');
  const started = (runId: string, starter: typeof maya) => ({
    id: `${runId}-started`, type: 'AGENT_RUN_STARTED' as const, taskId: 'task-1', runId, actor: starter, source: 'provider' as const,
    sourceEventId: `${runId}-source`, occurredAt: TEST_NOW, receivedAt: TEST_NOW, payload: { mode: 'IMPLEMENTATION' }
  });
  /** The hub's side of the page for `personId`, who drives or not. */
  function team(personId: string, driving: boolean): NonNullable<ComponentProps<typeof TaskDetail>['team']> {
    return {
      taskId: 'task-1', removed: false, personId, reconnecting: false, driving, requestsAsked: 0, readDirectory: async () => undefined,
      entry: {
        taskId: 'task-1', kind: 'TASK', organizationId: 'org_acme', title: 'Round the coupon', workflowPhase: 'IN_PROGRESS', createdBy: maya, driver: driving ? ali : maya,
        leaseVersion: 2, receivedSequence: 0, requests: { waiting: 0, toCheck: 0 }, preview: { state: 'UNAVAILABLE' }, attention: null, deletion: null,
        host: { hostId: 'linux-runner', name: 'linux-runner', state: 'ONLINE', lastSeenAt: null }
      },
      canEditQueued: (instruction) => instruction.author?.personId === personId,
      canSendQueued: (instruction) => !instruction.author || instruction.author.personId === personId,
      queuedBy: (instruction) => (instruction.author && instruction.author.personId !== personId ? instruction.author.displayName : undefined),
      kept: { messages: [], changes: {}, onDismiss: vi.fn() },
      composer: { draft: '', sending: false, onDraftChange: vi.fn(), onSend: vi.fn() },
      preview: { window: { status: 'closed' }, points: true, onOpen: vi.fn(), onPoint: vi.fn(), onDismissPointed: vi.fn() }
    } as NonNullable<ComponentProps<typeof TaskDetail>['team']>;
  }
  /** A runner task Maya ran a turn on, unshared, as `personId` reads it on its Agent tab. */
  function mayasTurn(personId: string, driving: boolean, status: 'COMPLETED' | 'RUNNING' = 'COMPLETED') {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = detailProps();
    props.initialTab = 'agent';
    props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
    const run = makeRunRecord({
      id: 'run-maya', sessionId: 'session-maya', status, providerTurnId: 'turn-maya', ...(status === 'COMPLETED' ? { endedAt: TEST_NOW } : {}), promptArtifactId: ''
    });
    props.task = makeTaskRecord({ ...props.task, currentRunId: run.id, currentAgentSessionId: run.sessionId });
    props.run = run;
    props.runs = [run];
    props.events = [started(run.id, maya)];
    props.summaryRunIds = personId === maya.personId ? [] : [run.id];
    props.sharing = { shared: false, onChange: vi.fn(async () => undefined) };
    props.team = team(personId, driving);
    if (!driving) delete (props as Partial<typeof props>).drive;
    return props;
  }
  const runner = renderWithHost(testHost(hostOps, { facts: runnerFacts() }));
  const moreActions = () => screen.getByRole('button', { name: 'More session actions' });

  // Catches another person's unshared turn that shows its messages and steps, and a driver who is not told
  // their next message starts over without that conversation.
  it('shows another person\'s unshared turn as one row, and says the driver\'s next message starts a new session until they send', () => {
    const props = mayasTurn(ali.personId, true);
    props.agentInstructions = [];
    const page = runner(<TaskDetail {...props} />);
    const row = screen.getByRole('group', { name: 'Turn by Maya Chen' });
    expect(row.textContent).toContain('Maya Chen');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByText('Your next message starts a new session with the task, your message and what Task Monki observed.')).toBeTruthy();
    page.unmount();

    // Once Ali's own turn runs, the session is his: nothing more to say.
    const sent = mayasTurn(ali.personId, true);
    const alis = makeRunRecord({ id: 'run-ali', sessionId: 'session-ali', status: 'COMPLETED', endedAt: TEST_NOW, startedAt: '2026-11-02T10:05:00.000Z' });
    sent.task = makeTaskRecord({ ...sent.task, currentRunId: alis.id, currentAgentSessionId: alis.sessionId });
    sent.run = alis;
    sent.runs = [...sent.runs, alis];
    sent.events = [...sent.events, started(alis.id, ali)];
    runner(<TaskDetail {...sent} />);
    expect(screen.queryByText(/starts a new session/u)).toBeNull();
  });

  // Catches a head rendered by one path before the detail arrives and another after it, which closes the
  // menu a person opened while the task loads.
  it('keeps the task menu open as a shared task\'s detail arrives', async () => {
    const read = mayasTurn(ali.personId, true);
    read.initialTab = 'overview';
    read.task = makeTaskRecord({ ...read.task, title: 'Round the coupon' });
    const loading = { ...read, task: undefined, run: undefined, runs: [], events: [] };
    const page = runner(<TaskDetail {...loading} />);
    const trigger = screen.getByRole('button', { name: 'Task options for Round the coupon' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu', { name: 'Task options for Round the coupon' });
    page.rerender(<TaskDetail {...read} />);
    expect(screen.getByRole('menu', { name: 'Task options for Round the coupon' })).toBe(menu);
  });

  // Catches the setting offered where no one shares (This computer), to someone with no conversation on the
  // task, or anywhere but under the conversation's More.
  it('offers sharing their conversation to the driver and to someone with turns on a Runner task, never on This computer', async () => {
    const driving = mayasTurn(ali.personId, true);
    const page = runner(<TaskDetail {...driving} />);
    fireEvent.keyDown(moreActions(), { key: 'ArrowDown' });
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Share my conversation' });
    expect(item.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(item);
    await waitFor(() => expect(driving.sharing!.onChange).toHaveBeenCalledWith(true));
    page.unmount();

    // Maya, who no longer drives, keeps her setting beside the bar that says who does.
    const hers = runner(<TaskDetail {...mayasTurn(maya.personId, false)} />);
    fireEvent.keyDown(moreActions(), { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Share my conversation' })).toBeTruthy();
    hers.unmount();
    // Sam reads it and started no turn there: nothing to share.
    const sams = runner(<TaskDetail {...mayasTurn('usr_sam', false)} />);
    expect(screen.queryByRole('button', { name: 'More session actions' })).toBeNull();
    sams.unmount();

    // This computer's owner shares with no one, whatever the page is given.
    const local = mayasTurn(ali.personId, true);
    delete (local as Partial<typeof local>).team;
    render(<TaskDetail {...local} />);
    const menu = screen.queryByRole('button', { name: 'More session actions' });
    if (menu) fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Share my conversation' })).toBeNull();
  });

  // Catches a driver who adds to another person's running turn, sends their held message as their own, or
  // cannot remove it.
  it('offers the driver Stop, then Queue once they write, on another person\'s running turn, and only removing their held message', async () => {
    const props = mayasTurn(ali.personId, true, 'RUNNING');
    props.runtimeState = {
      preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'), capabilities: codexCapabilities() },
      models: [], refreshedAt: TEST_NOW
    };
    props.agentInstructions = [{
      id: 'held-maya', taskId: 'task-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sourceRunId: 'run-maya', sessionId: 'session-maya', order: 1,
      text: '', attachmentIds: [], mode: 'QUEUE', status: 'HELD', author: maya, createdAt: TEST_NOW, updatedAt: TEST_NOW
    }];
    const view = runner(<TaskDetail {...props} />);
    // One control: Stop while nothing is written, Queue once there is something to queue.
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Queue' })).toBeNull();
    view.rerender(<TaskDetail {...props} agentDraft="Round half up." />);
    expect(screen.getByRole('button', { name: 'Queue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Message delivery' })).toBeNull();
    const queue = screen.getByRole('list', { name: 'Pending messages' });
    expect(within(queue).getByText('Message from Maya Chen')).toBeTruthy();
    expect(within(queue).queryByRole('button', { name: /Continue message|Edit message/u })).toBeNull();
    fireEvent.click(within(queue).getByRole('button', { name: 'Remove message 1' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove the message from Maya Chen?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove message' }));
    await waitFor(() => expect(props.drive.onEditInstruction).toHaveBeenCalledWith('held-maya', undefined, { expected: '' }));
  });
});

describe('Run review on the Overview', () => {
  // Catches a press of Run review whose start the host has not answered after the starting wait,
  // which then read as a refusal ("Another task action is in progress.") beside its own control.
  it('stays pending on its own control while its start is in flight, with no reason beside it', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.useFakeTimers();
    try {
      const props = detailProps();
      props.worktree = { ...props.worktree!, ownership: 'MANAGED' };
      props.task = makeTaskRecord({ ...props.task, workflowPhase: 'REVIEW', currentRunId: 'run-1', projection: { worktree: 'PRESENT', git: 'DIRTY', agentRun: 'COMPLETED' } });
      props.run = makeRunRecord({ id: 'run-1', status: 'COMPLETED' });
      props.runs = [props.run];
      props.drive.onReview = vi.fn(() => new Promise<void>(() => undefined));
      render(<TaskDetail {...props} />);
      const runReview = () => within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Run agent review' });
      fireEvent.click(runReview());
      expect(props.drive.onReview).toHaveBeenCalledOnce();
      // The host has not recorded the review when the starting wait ends.
      act(() => { vi.advanceTimersByTime(5000); });
      expect(runReview().getAttribute('aria-busy')).toBe('true');
      // The guard holds the other steps; the pending control beside them says why.
      expect((screen.getByRole('button', { name: 'Commit' }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByText('Another task action is in progress.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PR Status as a task opens', () => {
  // Catches a task page that shows a pull request as last read until the person presses Refresh, a
  // read on open that holds the task's other steps, and one that reads again on every open.
  it('reads a pull request last read long ago once as its task opens, holding no other step', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const props = movedBaseProps() as ReturnType<typeof detailProps>;
    props.drive.onRefreshGitHub = vi.fn(() => new Promise<void>(() => undefined));
    const view = render(<TaskDetail {...props} />);
    await waitFor(() => expect(props.drive.onRefreshGitHub).toHaveBeenCalledWith('task-1'));
    // The record's Refresh shows the read as its own; the step the pull request needs stays open.
    expect(screen.getByRole('button', { name: 'Refresh pull request' }).getAttribute('aria-busy')).toBe('true');
    expect((within(screen.getByRole('region', { name: 'Current step' })).getByRole('button', { name: 'Update with main' }) as HTMLButtonElement).disabled).toBe(false);
    view.rerender(<TaskDetail {...props} events={[]} />);
    await act(async () => undefined);
    expect(props.drive.onRefreshGitHub).toHaveBeenCalledOnce();
  });

  it('reads nothing as a task opens whose pull request was read moments ago, or is merged', async () => {
    HTMLElement.prototype.scrollTo = vi.fn();
    const recent = movedBaseProps() as ReturnType<typeof detailProps>;
    recent.pullRequest = { ...recent.pullRequest!, observedAt: new Date().toISOString() };
    const first = render(<TaskDetail {...recent} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(recent.drive.onRefreshGitHub).not.toHaveBeenCalled();
    first.unmount();
    const merged = movedBaseProps() as ReturnType<typeof detailProps>;
    merged.pullRequest = { ...merged.pullRequest!, status: 'MERGED', state: 'MERGED' };
    merged.task = makeTaskRecord({ ...merged.task, workflowPhase: 'DONE', projection: { ...merged.task!.projection, githubPullRequest: 'MERGED', merge: 'MERGED' } });
    render(<TaskDetail {...merged} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(merged.drive.onRefreshGitHub).not.toHaveBeenCalled();
  });
});
