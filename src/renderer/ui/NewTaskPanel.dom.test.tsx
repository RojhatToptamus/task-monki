import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentModel,
  ExistingWorktree,
  ImportPreview,
  ListRemoteWorkRequest,
  OpenPullRequestRequest,
  RefinePromptResponse,
  RemoteWorkListing,
  RemoteWorkSummary,
  Repository
} from '../../shared/contracts';
import {
  CODEX_RUNTIME_DESCRIPTOR,
  codexCapabilities
} from '../../core/agent/codex/codexCapabilities';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import type {
  RemoteCreateTaskInput, RemoteListWorkInput, RemoteOpenPullRequestInput, RemoteRefinePromptInput
} from '../../shared/host/operations/remoteInputs';
import type { TeamHubStatus } from '../../shared/teamHub';
import { HostRequestError } from '../api/hostTransports';
import { unanswered } from '../api/hubHost';
import type { HubHostClient } from '../api/hubHost';
import type { HubClient, HubEvents, TeamMember, TeamRunner } from '../api/hubClient';
import type { TeamRepositories } from '../../shared/teamAdmin';
import type { HubSession } from './team/useHubSession';
import { runnerTaskCreation } from '../model/runnerTaskCreation';
import { NewTaskPanel, type NewTaskRunner } from './NewTaskPanel';
import { OpenConnectionsContext } from './useConnections';
import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionModel } from '../../shared/connectionCatalog';
import { testHubAccount } from '../../testSupport/hostTestKit';

type RefinePromptInput = Parameters<
  NonNullable<React.ComponentProps<typeof NewTaskPanel>['onRefinePrompt']>
>[0];

// Where each repository's task last ran is the person's, kept in local storage: each test starts with none.
beforeEach(() => window.localStorage.clear());

describe('mounted NewTaskPanel prompt refinement', () => {
  it('keeps the selected creation profile in the draft and submits it with the task', async () => {
    const profile = { id: '83bf4f11-9ef5-40b1-b0a5-bfbfef05fed8', name: 'Frontend', description: '', instructions: 'Use the established UI.' };
    const onCreate = vi.fn(() => new Promise<void>(() => undefined));
    const onTextDraftChange = vi.fn();
    renderPanel({ agentProfiles: [profile], onCreate, onTextDraftChange });
    fireEvent.keyDown(screen.getByRole('button', { name: /^Agent profile:/ }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: profile.name }));
    expect(onTextDraftChange).toHaveBeenLastCalledWith({ title: 'Sync badge', prompt: 'add a sync badge', agentProfileId: profile.id });
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agentProfileId: profile.id }));
    expect((screen.getByRole('button', { name: /^Agent profile:/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('draws the composer\'s menus inside the New task window, so they open above it', async () => {
    renderPanel({});
    // Drawn on the page's body, a menu sits below the window's layer and never shows.
    fireEvent.keyDown(screen.getByRole('button', { name: /^Model reasoning effort:/ }), { key: 'ArrowDown' });
    const effort = await screen.findByRole('menuitemradio', { name: 'Low' });
    expect(effort.closest('.newtask-modal')).not.toBeNull();
  });

  // Catches a model change that resets the chosen effort to the new model's default.
  it('keeps the effort chosen when the person picks another model that offers it', async () => {
    const efforts = { hidden: false, serviceTiers: [], inputModalities: ['text' as const], supportedReasoningEfforts: ['low', 'medium', 'high'] };
    const gpt: AgentModel = { id: 'codex:gpt', runtimeId: 'codex', model: 'gpt', displayName: 'GPT', isDefault: true, defaultReasoningEffort: 'high', ...efforts };
    const opus: AgentModel = { ...gpt, id: 'codex:opus', model: 'opus', displayName: 'Opus', isDefault: false, defaultReasoningEffort: 'low' };
    const models = [gpt, opus];
    const onCreate = vi.fn(async () => undefined);
    renderPanel({ models, runtimes: [{ preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Codex is ready.'),
      capabilities: codexCapabilities() }, models, refreshedAt: '2026-08-27T00:00:00.000Z' }], defaultAgentSettings: { runtimeId: 'codex', model: 'gpt' }, onCreate });
    fireEvent.keyDown(screen.getByRole('button', { name: /^Model reasoning effort:/ }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
    fireEvent.click(screen.getByRole('button', { name: /^Model: / }));
    fireEvent.click(await screen.findByRole('option', { name: /^Opus via/u }));
    expect(screen.getByRole('button', { name: 'Model reasoning effort: Medium' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agentSettings: expect.objectContaining({ model: 'opus', reasoningEffort: 'medium' }) }));
  });

  it('sends the full refinement input and invalidates a proposal when that input changes', async () => {
    const onRefinePrompt = vi.fn(async (_input: RefinePromptInput) => ({
      titleSuggestion: 'Clarify the sync badge',
      prompt: 'Show the saved GitHub sync state in the status badge.',
      source: 'model' as const,
      evidence: emptyEvidence()
    }));
    renderPanel({ onRefinePrompt });

    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));

    await waitFor(() => expect(onRefinePrompt).toHaveBeenCalledOnce());
    expect(onRefinePrompt).toHaveBeenCalledWith({
      requestId: expect.stringMatching(/^[A-Za-z0-9_-]{1,128}$/u),
      repositoryId: 'repository-1',
      input: 'add a sync badge',
      title: 'Sync badge',
      attachmentDraftId: undefined,
      targetRuntimeId: 'codex',
      targetModel: 'test-model',
      targetModelProvider: undefined
    });
    expect(
      screen.getByRole('group', { name: 'Refined description proposal' })
    ).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
      target: { value: 'add a sync badge, but do not change the status model' }
    });

    expect(
      screen.queryByRole('group', { name: 'Refined description proposal' })
    ).toBeNull();
    expect((screen.getByRole('button', { name: 'Refine' }) as HTMLButtonElement).disabled)
      .toBe(false);
  });

  it.each(['rejected', 'completed'] as const)('ignores a %s refinement after closing starts', async (outcome) => {
    let settleRefinement!: () => void;
    let finishCancellation!: () => void;
    const onRefinePrompt = vi.fn(
      (_input: RefinePromptInput) =>
        new Promise<RefinePromptResponse>((resolve, reject) => {
          settleRefinement = () => {
            if (outcome === 'rejected') {
              reject(new Error('Prompt refinement was canceled.'));
            } else {
              resolve({ titleSuggestion: 'Late title', prompt: 'Late proposal', source: 'model', evidence: emptyEvidence() });
            }
          };
        })
    );
    const onCancelPromptRefinement = vi.fn(() => new Promise<void>((resolve) => {
      finishCancellation = resolve;
    }));
    const onClose = vi.fn();
    renderPanel({ onRefinePrompt, onCancelPromptRefinement, onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    await waitFor(() => expect(onRefinePrompt).toHaveBeenCalledOnce());
    const requestId = onRefinePrompt.mock.calls[0]![0].requestId;

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onCancelPromptRefinement).toHaveBeenCalledWith(requestId);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => settleRefinement());
    expect(screen.queryByText('Prompt refinement was canceled.')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Refined description proposal' })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('add a sync badge');
    await act(async () => finishCancellation());
    await waitFor(() => {
      expect(onCancelPromptRefinement).toHaveBeenCalledWith(requestId);
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  it('keeps an active refinement failure visible and preserves the editable request', async () => {
    renderPanel({ onRefinePrompt: async () => { throw new Error('The selected runtime is unavailable.'); } });
    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));
    expect(await screen.findByText('The selected runtime is unavailable.')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('add a sync badge');
    expect((screen.getByRole('button', { name: 'Refine' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a specific degraded reason without presenting an unchanged proposal', async () => {
    const warning =
      'The refinement model returned a response Task Monki could not validate. The original request was kept unchanged.';
    renderPanel({
      onRefinePrompt: async () => ({
        titleSuggestion: 'Sync badge',
        prompt: 'add a sync badge',
        source: 'unchanged-fallback',
        evidence: emptyEvidence(),
        warning
      })
    });

    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));

    expect(await screen.findByText(warning)).toBeTruthy();
    expect(
      screen.queryByRole('group', { name: 'Refined description proposal' })
    ).toBeNull();
  });
});

describe('mounted existing-work import', () => {
  it('imports the selected named checkout without requiring an available agent or starting new work', async () => {
    const onImport = vi.fn(async () => undefined);
    const onCreate = vi.fn();
    renderPanel({
      models: [], runtimes: [], onImport, onCreate,
      onListExistingWorktrees: async () => [{ worktreePath: '/tmp/project', branchName: 'feature' }]
    });
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    await screen.findByRole('option', { name: 'feature at /tmp/project', selected: true });
    fireEvent.click(screen.getByRole('button', { name: 'HEAD' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'HEAD' }));
    fireEvent.click(screen.getByRole('option', { name: 'feature at /tmp/project', selected: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: true }));
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.submit(screen.getByRole('dialog', { name: 'New task' }));
    await waitFor(() => expect(onImport).toHaveBeenCalledOnce());
    expect(onImport).toHaveBeenCalledWith(expect.objectContaining({
      repositoryId: 'repository-1', worktreePath: '/tmp/project', branchName: 'feature', baseRef: 'HEAD',
      title: 'feature', prompt: ''
    }));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('ignores an obsolete list and opens a duplicate task without importing again', async () => {
    let resolveOld!: (items: ExistingWorktree[]) => void;
    const onListExistingWorktrees = vi.fn()
      .mockImplementationOnce(() => new Promise<ExistingWorktree[]>((resolve) => { resolveOld = resolve; }))
      .mockResolvedValue([{ worktreePath: '/tmp/current', branchName: 'feature', existingTaskId: 'archived-task' }]);
    const onImport = vi.fn();
    const onOpenExistingTask = vi.fn(async () => undefined);
    renderPanel({ onImport, onOpenExistingTask, onListExistingWorktrees });
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'New work' }));
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    await screen.findByRole('button', { name: 'Open existing task' });
    await act(async () => resolveOld([{ worktreePath: '/tmp/old', branchName: 'wrong' }]));
    expect(screen.queryByRole('option', { name: 'wrong at /tmp/old' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open existing task' }));
    await waitFor(() => expect(onOpenExistingTask).toHaveBeenCalledWith('archived-task'));
    expect(onImport).not.toHaveBeenCalled();
  });

  it('lets the keyboard browse checkouts without selecting each one', async () => {
    renderPanel({ onImport: vi.fn(), onListExistingWorktrees: async () => [
      { worktreePath: '/tmp/one', branchName: 'feat/add-search' },
      { worktreePath: '/tmp/two', branchName: 'fix/slow-list', existingTaskId: 'task-existing' }
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    const first = await screen.findByRole('option', { name: 'feat/add-search at /tmp/one' });
    first.focus();
    // Selecting a tracked checkout replaces the list, so arrows must only move focus.
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const second = screen.getByRole('option', { name: 'fix/slow-list at /tmp/two', selected: false });
    expect(document.activeElement).toBe(second);
    expect(screen.queryByText('This checkout already has a task')).toBeNull();
  });

  it('keeps the selected checkout visible, clears the filter before closing, and preserves both text drafts', async () => {
    const onClose = vi.fn();
    renderPanel({ onImport: vi.fn(), onClose, onListExistingWorktrees: async () => [
      { worktreePath: '/tmp/one', branchName: 'feat/add-search' },
      { worktreePath: '/tmp/two', branchName: 'fix/slow-list' }
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: 'feat/add-search at /tmp/one' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('add search');
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Keep my title' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter checkouts' }), { target: { value: 'slow' } });
    expect(screen.getByRole('option', { name: 'feat/add-search at /tmp/one', selected: true })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Filter checkouts' }), { key: 'Enter' });
    expect(screen.getByRole('option', { name: 'fix/slow-list at /tmp/two', selected: true })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Title' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Filter checkouts' }) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'New work' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Sync badge');
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('add a sync badge');
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    await screen.findByRole('option', { name: 'fix/slow-list at /tmp/two', selected: true });
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Keep my title');
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use branch' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('slow list');
  });

  it('ignores obsolete comparisons and prevents import while a new comparison is invalid or pending', async () => {
    let resolveOld!: (preview: ImportPreview) => void;
    const onPreviewImport = vi.fn()
      .mockImplementationOnce(() => new Promise<ImportPreview>((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce({ ...emptyPreview, baseRef: 'HEAD', fileCount: 1, files: [{ path: 'file.txt', status: 'M' }] })
      .mockRejectedValueOnce(new Error('Enter a valid local branch or commit.'));
    const onImport = vi.fn();
    renderPanel({ onImport, onPreviewImport, onListExistingWorktrees: async () => [{ worktreePath: '/tmp/one', branchName: 'feat/title' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    await waitFor(() => expect(onPreviewImport).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'HEAD' }));
    await screen.findByText('0 commits and 1 uncommitted file');
    await act(async () => resolveOld({ ...emptyPreview, commitCount: 9 }));
    expect(screen.queryByText('9 commits and 0 uncommitted files')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show changes' }));
    expect(screen.getByText('file.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'A commit' }));
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Branch or commit' }), { target: { value: 'invalid' } });
    await screen.findByRole('alert');
    fireEvent.submit(screen.getByRole('dialog', { name: 'New task' }));
    expect(onImport).not.toHaveBeenCalled();
  });
});

const emptyPreview: ImportPreview = { baseRef: 'refs/heads/main', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), commitCount: 0, fileCount: 0, commits: [], files: [] };

describe('mounted New task writing size', () => {
  it('grows for a long description, gives the size back on Escape before closing, and opens at the size it was left', async () => {
    window.localStorage.clear();
    const onClose = vi.fn();
    const { unmount } = renderPanel({ onClose, onImport: async () => undefined });

    const expand = screen.getByRole('button', { name: 'Expand' });
    expand.focus();
    fireEvent.click(expand);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Collapse' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Expand' })).toBeTruthy();

    // The chord works while writing; imported work has no description, so no writing size.
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Description' }), { key: 'F', metaKey: true, shiftKey: true });
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Checkout', pressed: false }));
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New work', pressed: false }));
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy();

    unmount();
    renderPanel({ onClose });
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});

const gitlabRemote: Repository['remotes'] = [{ name: 'origin', url: 'git@gitlab.com:acme/widgets.git', direction: 'fetch' }];

describe('mounted remote work sources', () => {
  const remote = { provider: 'GITLAB' as const, host: 'gitlab.com', path: 'acme/widgets', remoteName: 'origin' };
  const issue = (overrides: Partial<RemoteWorkSummary> = {}): RemoteWorkSummary => ({
    ref: { repository: { provider: 'GITLAB', host: 'gitlab.com', path: 'acme/widgets' }, kind: 'ISSUE', number: 12 },
    url: 'https://gitlab.com/acme/widgets/-/issues/12', title: 'Crash on save', state: 'OPEN', ...overrides
  });
  const listing = (items: RemoteWorkSummary[], exact = false): RemoteWorkListing =>
    ({ repositories: [remote], remote, items, exact });

  it('offers issues and pull or merge requests only for a folder on a Git host, by its own words', async () => {
    const actions = { onImport: vi.fn(), onListRemoteWork: vi.fn(async () => listing([])), onOpenPullRequest: async () => undefined };
    const sources = () => within(screen.getByRole('group', { name: 'Task source' })).getAllByRole('button').map((button) => button.textContent);
    const local = renderPanel(actions, { remotes: [{ name: 'origin', url: 'git@git.example.test:acme/widgets.git', direction: 'fetch' }] });
    expect(sources()).toEqual(['New work', 'Checkout']);
    local.unmount();
    const hub = renderPanel(actions, { remotes: [{ name: 'origin', url: 'git@github.com:acme/widgets.git', direction: 'fetch' }] });
    expect(sources()).toEqual(['New work', 'Issue', 'Pull request', 'Checkout']);
    hub.unmount();
    renderPanel(actions, { remotes: gitlabRemote });
    expect(sources()).toEqual(['New work', 'Issue', 'Merge request', 'Checkout']);
    expect(actions.onListRemoteWork).not.toHaveBeenCalled();
  });

  it('creates a task from a chosen issue and leaves the New work draft alone', async () => {
    const onCreate = vi.fn(async () => undefined);
    const onTextDraftChange = vi.fn();
    const onListRemoteWork = vi.fn(async (_input: ListRemoteWorkRequest) => listing([issue()]));
    renderPanel({ onCreate, onTextDraftChange, onListRemoteWork, onOpenPullRequest: async () => undefined }, { remotes: gitlabRemote });

    fireEvent.click(screen.getByRole('button', { name: 'Issue', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#12 Crash on save' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Crash on save');
    fireEvent.change(screen.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Add a regression test.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Crash on save', prompt: 'Add a regression test.', issue: issue().ref, repositoryId: 'repository-1'
    }));
    expect(onListRemoteWork).toHaveBeenCalledWith({ repositoryId: 'repository-1', kind: 'ISSUE' });
    expect(onTextDraftChange).not.toHaveBeenCalled();
  });

  it('chooses the one item a pasted link names and opens its existing task instead of creating another', async () => {
    const onCreate = vi.fn();
    const onOpenExistingTask = vi.fn(async () => undefined);
    const link = 'https://gitlab.com/acme/widgets/-/issues/12';
    renderPanel({
      onCreate, onOpenExistingTask, onOpenPullRequest: async () => undefined,
      onListRemoteWork: async (input) => input.query === link
        ? listing([issue({ existingTaskId: 'task-9', existingTaskTitle: 'Crash on save', existingTaskPhase: 'IN_PROGRESS' })], true)
        : listing([])
    }, { remotes: gitlabRemote });
    fireEvent.click(screen.getByRole('button', { name: 'Issue', pressed: false }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search issues' }), { target: { value: link } });

    // Picking another goes back to the search, with the focus in it.
    const pickAnother = await screen.findByRole('button', { name: 'Pick another issue' });
    pickAnother.focus();
    fireEvent.click(pickAnother);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search issues' }));
    fireEvent.click(screen.getByRole('option', { name: '#12 Crash on save' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Open existing task' }));
    await waitFor(() => expect(onOpenExistingTask).toHaveBeenCalledWith('task-9'));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('opens a chosen merge request with its title and the selected agent', async () => {
    const onOpenPullRequest = vi.fn(async (_input: OpenPullRequestRequest) => undefined);
    const pull: RemoteWorkSummary = {
      ref: { repository: { provider: 'GITLAB', host: 'gitlab.com', path: 'acme/widgets' }, kind: 'PULL_REQUEST', number: 7 },
      url: 'https://gitlab.com/acme/widgets/-/merge_requests/7', title: 'Add retries', state: 'OPEN',
      headRefName: 'main', crossRepository: true, headRepositoryPath: 'contributor/widgets'
    };
    renderPanel({ onOpenPullRequest, onListRemoteWork: async () => listing([pull]) }, { remotes: gitlabRemote });
    fireEvent.click(screen.getByRole('button', { name: 'Merge request', pressed: false }));
    const option = await screen.findByRole('option', { name: '!7 Add retries' });
    // A fork's head reads owner:branch, and the footer says up front that Task Monki will not push there.
    expect(option.textContent).toContain('contributor:main');
    fireEvent.click(option);
    expect(screen.getByText('Opens as In progress. No agent starts, and Task Monki does not push to forks.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open merge request' }));

    await waitFor(() => expect(onOpenPullRequest).toHaveBeenCalledOnce());
    expect(onOpenPullRequest).toHaveBeenCalledWith(expect.objectContaining({
      repositoryId: 'repository-1', pullRequest: pull.ref, title: 'Add retries', runtimeId: 'codex'
    }));
  });

  it('states why issues cannot be listed and retries on request', async () => {
    const onListRemoteWork = vi.fn(async (): Promise<RemoteWorkListing> => ({
      ...listing([]), unavailable: { code: 'SIGNED_OUT', message: 'Connect GitLab to read acme/widgets.' }
    }));
    renderPanel({ onListRemoteWork, onOpenPullRequest: async () => undefined }, { remotes: gitlabRemote });
    fireEvent.click(screen.getByRole('button', { name: 'Issue', pressed: false }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Connect GitLab to read acme/widgets.');
    // GitLab's step is its row's, never a command line.
    expect(alert.querySelector('code')).toBeNull();
    // Searching cannot help a link that is not connected.
    expect((screen.getByRole('textbox', { name: 'Search issues' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Create task in project' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onListRemoteWork).toHaveBeenCalledTimes(2));
  });
});

const signedIn: TeamHubStatus = { hubUrl: 'https://hub.example.test', state: 'SIGNED_IN' };
const linuxRunner = (state: TeamRunner['state'] = 'ONLINE'): TeamRunner => ({
  hostId: 'host_1', organizationId: 'org_acme', name: 'linux-runner', mayCreate: true, state, lastSeenAt: null, previewApproval: 'NONE'
});

const billingRunner = (state: TeamRunner['state'] = 'ONLINE'): TeamRunner => ({
  hostId: 'host_2', organizationId: 'org_acme', name: 'billing-runner', mayCreate: true, state, lastSeenAt: null, previewApproval: 'NONE'
});

/** The Acme team's repository, which its GitHub installation covers and Sam reaches. */
const WEB_APP = 'github:4242';
const webRepositories: TeamRepositories = { repositories: [{ id: WEB_APP, owner: 'acme', name: 'web-app', canPush: true, setup: false }] };

/** A runner's answer to New task: its task runtime with the two models its operator allows, at low effort. */
function runnerCatalog() {
  const model = (name: string, displayName: string, isDefault: boolean): AgentModel => ({
    id: `codex:${name}`, runtimeId: 'codex', model: name, displayName, hidden: false, supportedReasoningEfforts: ['low'],
    defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text'], isDefault
  });
  const models = [model('gpt-large', 'GPT Large', true), model('gpt-small', 'GPT Small', false)];
  return {
    runtimes: [{
      preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'The runner runs its tasks on these models.'), capabilities: codexCapabilities() },
      models, refreshedAt: '2026-11-23T10:00:00.000Z'
    }],
    models, defaultRuntimeId: 'codex', refreshedAt: '2026-11-23T10:00:00.000Z'
  };
}

/**
 * The app's session with the team's hub, as the desktop holds it: its directory, each runner's
 * client, and the team's repositories as the hub lists them to Sam (`repositories`).
 */
function teamHub(runners: TeamRunner[] = [linuxRunner()], role: 'owner' | 'member' = 'member', repositories: TeamRepositories = webRepositories) {
  // Resolves once the runner applied the creation, or the hub keeps it for an offline runner.
  const createTask = vi.fn(async (_input: RemoteCreateTaskInput): Promise<void> => undefined);
  // The runner's GitHub work and its refinements, through the hub.
  const remote = {
    createTask,
    openPullRequest: vi.fn(async (_input: RemoteOpenPullRequestInput): Promise<void> => undefined),
    listRemoteWork: vi.fn(async (_input: RemoteListWorkInput): Promise<RemoteWorkListing> => ({ repositories: [], items: [], exact: false })),
    refinePrompt: vi.fn(async (_input: RemoteRefinePromptInput): Promise<RefinePromptResponse> => ({
      prompt: 'Show the sync badge.', titleSuggestion: 'Sync badge', source: 'model', evidence: emptyEvidence()
    })),
    cancelPromptRefinement: vi.fn(async (_input: { requestId: string }): Promise<void> => undefined),
    // A runner whose operator lists no models: it runs its default.
    getAgentRuntimeCatalog: vi.fn(async () => ({ runtimes: [], models: [], defaultRuntimeId: 'codex', refreshedAt: '2026-11-23T10:00:00.000Z' }))
  };
  const hosts: string[] = [];
  // One client per runner while the session lasts, as the app's session keeps them.
  const clients = new Map<string, HubHostClient>();
  const host = (hostId: string) => {
    hosts.push(hostId);
    if (!clients.has(hostId)) clients.set(hostId, { remote } as unknown as HubHostClient);
    return clients.get(hostId)!;
  };
  const member: TeamMember = {
    user: { id: 'usr_sam', email: 'sam@example.invalid', name: 'Sam' },
    memberships: [{ organizationId: 'org_acme', organizationName: 'Acme team', role, canDrive: true, repositoryRead: true }],
    invitations: []
  };
  // One client for the session's life, as the app's session keeps it.
  const client = { teamRepositories: vi.fn(async (_organizationId: string) => repositories) };
  const session = (listed: TeamRunner[]): HubSession => ({
    client: client as unknown as HubClient, member, tasks: [], runners: listed, teamRunners: listed, loaded: true, connected: true,
    events: () => ({}) as HubEvents, reload: vi.fn(async () => []), subscribe: () => () => undefined, host,
    kept: {}, keepCommands: vi.fn(), dismissKept: vi.fn(), drafts: { request: new Map(), waiting: { agent: new Map(), review: new Map() }, sentRequest: new Map() }
  });
  const runner = {
    hub: testHubAccount(signedIn), session: session(runners) as HubSession | undefined,
    onGoToSettings: vi.fn<() => void>(), onCreated: vi.fn(async (_task: { hostId: string; taskId: string }) => undefined),
    creation: runnerTaskCreation(unanswered)
  } satisfies NewTaskRunner;
  /** The same New task once the hub's directory lists other runners (one went offline, or came back). */
  const withRunners = (listed: TeamRunner[]) => ({ ...runner, session: session(listed) });
  return { createTask, remote, hosts, runner, withRunners, client };
}

/** Chooses the Acme team's repository in New task's one list, where This computer's folder was chosen. */
async function chooseTeamRepository() {
  fireEvent.click(await screen.findByRole('button', { name: /^Repository: project/u }));
  fireEvent.click(screen.getByRole('button', { name: /^web-app, acme\/web-app/u }));
}

describe('mounted New task places', () => {
  const createOnRunner = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;

  it('opens on This computer\'s folder, with nowhere else to run it, whose task never reaches the hub', async () => {
    const { createTask, runner } = teamHub();
    const onCreate = vi.fn(async () => undefined);
    renderPanel({ runner, onCreate, onImport: vi.fn(), initialTextDraft: { title: '', prompt: 'add a sync badge' } });
    expect(await screen.findByRole('group', { name: 'Task source' })).toBeTruthy();
    // A Local only folder runs on This computer alone: no place to choose.
    expect(screen.queryByRole('combobox', { name: 'Runs on' })).toBeNull();
    // Why Create waits is said beside it, in the words a runner's task uses for the same draft.
    const create = await screen.findByRole('button', { name: 'Create task in project' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Needs a title');
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Sync badge' } });
    expect(screen.getByText('to create')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(createTask).not.toHaveBeenCalled();
  });

  // An open list that goes disabled closes under the person.
  it('keeps This computer\'s repository list usable while a team\'s lists are still read', async () => {
    const { runner, client } = teamHub([linuxRunner()]);
    client.teamRepositories.mockImplementation(() => new Promise<TeamRepositories>(() => undefined));
    render(panel({ runner }));
    const trigger = await screen.findByRole('button', { name: /^Repository: project/u }) as HTMLButtonElement;
    await waitFor(() => expect(client.teamRepositories).toHaveBeenCalled());
    expect(trigger.disabled).toBe(false);
  });

  it('shows only what a runner honours in a team\'s repository, keeping the draft written for This computer', async () => {
    const { runner } = teamHub();
    renderPanel({ runner, onImport: vi.fn(), onListRemoteWork: vi.fn(async () => ({ repositories: [], items: [], exact: false })), onOpenPullRequest: vi.fn() });
    const shown = (name: RegExp) => screen.queryAllByRole('button', { name }).length;
    const localOnly = [/^Model/, /^Access/, /^Add files$/];
    await screen.findByRole('group', { name: 'Task source' });
    for (const name of localOnly) expect(shown(name), String(name)).toBeGreaterThan(0);
    const sources = () => within(screen.getByRole('group', { name: 'Task source' })).getAllByRole('button').map((button) => button.textContent);
    expect(sources()).toEqual(['New work', 'Checkout']);
    await chooseTeamRepository();

    // The team's repository by its owner on GitHub, where This computer's picker shows the checkout.
    expect(await screen.findByRole('button', { name: 'Repository: web-app, acme/web-app' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Sync badge');
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('add a sync badge');
    // The runner's operator chose the agent and its settings; the work starts from a description, or
    // the repository's GitHub work, never a checkout of This computer's, and the runner refines it.
    expect(sources()).toEqual(['New work', 'Issue', 'Pull request']);
    expect(shown(/^Refine$/)).toBe(1);
    for (const name of localOnly) expect(shown(name), String(name)).toBe(0);
    await waitFor(() => expect(createOnRunner().disabled).toBe(false));
  });

  // Catches a pull request or an issue named as This computer names it, with a remote or settings the runner
  // refuses.
  it('opens a runner\'s pull request as a task, starts one from its issue, and opens the task that already holds an item', async () => {
    const { remote, runner } = teamHub();
    const repositoryId = WEB_APP;
    const github = { provider: 'GITHUB' as const, host: 'github.com', path: 'acme/web-app' };
    const item = (kind: 'ISSUE' | 'PULL_REQUEST', number: number, title: string, extra: Partial<RemoteWorkSummary> = {}): RemoteWorkSummary => ({
      ref: { repository: github, kind, number }, url: `https://github.com/acme/web-app/${kind === 'ISSUE' ? 'issues' : 'pull'}/${number}`, title, state: 'OPEN', ...extra
    });
    remote.listRemoteWork.mockImplementation(async (input) => ({
      repositories: [{ ...github, remoteName: 'origin' }], remote: { ...github, remoteName: 'origin' }, exact: false,
      items: input.kind === 'ISSUE' ? [item('ISSUE', 3, 'Coupons round up')]
        : [item('PULL_REQUEST', 12, 'Round coupons down'), item('PULL_REQUEST', 9, 'Log totals', { existingTaskId: 'task-9', existingTaskTitle: 'Log totals', existingTaskPhase: 'IN_PROGRESS' })]
    }));
    const onClose = vi.fn();
    const view = renderPanel({ runner, onClose }, { local: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Pull request', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#12 Round coupons down' }));
    // Listed through the runner by its repository alone: no other remote, no This computer's checkout.
    expect(remote.listRemoteWork).toHaveBeenCalledWith({ repositoryId, repositoryName: 'acme/web-app', kind: 'PULL_REQUEST' });
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Round coupons down');
    fireEvent.click(screen.getByRole('button', { name: 'Open pull request' }));
    await waitFor(() => expect(runner.onCreated).toHaveBeenCalledOnce());
    const opened = remote.openPullRequest.mock.calls[0]![0];
    expect(opened).toEqual({ taskId: expect.any(String), repositoryId, repositoryName: 'acme/web-app', number: 12, title: 'Round coupons down' });
    expect(runner.onCreated).toHaveBeenCalledWith({ hostId: linuxRunner().hostId, taskId: opened.taskId });
    view.unmount();

    renderPanel({ runner }, { local: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Issue', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#3 Coupons round up' }));
    // The issue says what to do: its instructions may be left empty.
    expect((screen.getByRole('textbox', { name: 'Instructions' }) as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Create task in web-app' }));
    await waitFor(() => expect(remote.createTask).toHaveBeenCalledOnce());
    expect(remote.createTask.mock.calls[0]![0]).toEqual({ taskId: expect.any(String), title: 'Coupons round up', prompt: '', repositoryId, repositoryName: 'acme/web-app', issue: 3 });

    // A pull request a task already holds opens that task: nothing is created.
    fireEvent.click(screen.getByRole('button', { name: 'Pull request', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#9 Log totals' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open existing task' }));
    await waitFor(() => expect(runner.onCreated).toHaveBeenLastCalledWith({ hostId: linuxRunner().hostId, taskId: 'task-9' }));
    expect(remote.openPullRequest).toHaveBeenCalledOnce();
  });

  // The hub session's identity changes on every directory reload (a teammate's task moved, a request, an
  // outcome). Listing again then would spend the person's listings and the runner's with no action of theirs.
  it('lists a runner\'s issues once for what it lists, not again as the hub\'s directory reloads, and again when the runner comes back', async () => {
    const { remote, runner, withRunners } = teamHub();
    const github = { provider: 'GITHUB' as const, host: 'github.com', path: 'acme/web-app' };
    remote.listRemoteWork.mockImplementation(async () => ({
      repositories: [{ ...github, remoteName: 'origin' }], remote: { ...github, remoteName: 'origin' }, exact: false,
      items: [{ ref: { repository: github, kind: 'ISSUE', number: 3 }, url: 'https://github.com/acme/web-app/issues/3', title: 'Coupons round up', state: 'OPEN' }]
    }));
    const view = renderPanel({ runner }, { local: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Issue', pressed: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#3 Coupons round up' }));
    expect(remote.listRemoteWork).toHaveBeenCalledOnce();
    // The directory reloads: the same runners, in a new session.
    for (let reload = 0; reload < 3; reload += 1) {
      view.rerender(panel({ runner: withRunners([linuxRunner()]) }, { local: false }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    }
    expect(remote.listRemoteWork).toHaveBeenCalledOnce();
    // Away, then back: what it lists may have changed meanwhile.
    view.rerender(panel({ runner: withRunners([linuxRunner('OFFLINE')]) }, { local: false }));
    view.rerender(panel({ runner: withRunners([linuxRunner()]) }, { local: false }));
    await waitFor(() => expect(remote.listRemoteWork).toHaveBeenCalledTimes(2));
  });

  // Catches a runner that refines on a model the person chose, with files of This computer's, or keeps
  // refining once the panel closed, spending its operator's account for no one.
  it('refines a runner task\'s description on the runner, its own words alone, and stops it when the panel closes', async () => {
    const { remote, runner } = teamHub();
    const repositoryId = WEB_APP;
    const onClose = vi.fn();
    const view = renderPanel({ runner, onClose }, { local: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Refine' }));
    expect(await screen.findByRole('group', { name: 'Refined description proposal' })).toBeTruthy();
    expect(remote.refinePrompt).toHaveBeenCalledWith({ requestId: expect.any(String), repositoryId, repositoryName: 'acme/web-app', input: 'add a sync badge', title: 'Sync badge' });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('Show the sync badge.');
    view.unmount();

    // One under way when the panel closes is stopped on the runner.
    remote.refinePrompt.mockImplementation(() => new Promise(() => undefined));
    renderPanel({ runner, onClose }, { local: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Refine' }));
    await waitFor(() => expect(remote.refinePrompt).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(remote.cancelPromptRefinement).toHaveBeenCalledWith({ requestId: remote.refinePrompt.mock.calls[1]![0].requestId }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('offers the team\'s runners alone, titled for the team that sees it, when This computer cannot create a task', async () => {
    const { runner } = teamHub();
    renderPanel({ runner, repositories: [] }, { local: false });
    expect(screen.getByRole('dialog', { name: 'New team task' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Repository: web-app, acme/web-app' })).toBeTruthy();
    await waitFor(() => expect(createOnRunner().disabled).toBe(false));
  });

  it('gives Runner alone\'s title the focus when its fields come after the panel opened, as the hub session opens', async () => {
    const { runner } = teamHub();
    // As the app gives it: one return target for the panel's life.
    const fallbackReturnFocusRef = { current: null };
    const { rerender } = render(panel({ runner: { ...runner, session: undefined }, repositories: [], fallbackReturnFocusRef }, { local: false }));
    // The dialog gives its first control the focus, a frame after it opens, while there are no fields yet.
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
    expect(document.activeElement?.id).not.toBe('task-title');
    rerender(panel({ runner, repositories: [], fallbackReturnFocusRef }, { local: false }));
    // They come once the runner said what it offers, and the title takes the focus then.
    await waitFor(() => expect(document.activeElement?.id).toBe('task-title'));
  });

  it('says a team task needs the team\'s sign-in where there is no This computer, and goes to Settings to sign in', async () => {
    const { runner } = teamHub();
    const onClose = vi.fn();
    renderPanel({ runner: { ...runner, hub: testHubAccount({ hubUrl: 'https://hub.example.test', state: 'SIGNED_OUT' }), session: undefined }, onClose }, { local: false });
    expect(await screen.findByText('Not signed in')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Create task/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Settings' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(runner.onGoToSettings).toHaveBeenCalledOnce();
  });

  it('holds New work\'s fields in place, waiting, while the runner says what it offers', async () => {
    const { remote, runner } = teamHub();
    let answer: (catalog: ReturnType<typeof runnerCatalog>) => void = () => undefined;
    Object.assign(remote, { getAgentRuntimeCatalog: vi.fn(() => new Promise((resolve) => { answer = resolve; })) });
    renderPanel({ runner, onCreate: vi.fn() });
    await chooseTeamRepository();
    const essentials = screen.getByRole('region', { name: 'Task essentials' });
    expect(essentials.getAttribute('aria-busy')).toBe('true');
    // The fields' skeleton stands where they go, without the fields themselves.
    expect(essentials.querySelector('.field--prompt .tm-composer .tm-bone')).not.toBeNull();
    expect(document.getElementById('task-title')).toBeNull();
    await act(async () => answer(runnerCatalog()));
    await waitFor(() => expect(document.getElementById('task-title')).not.toBeNull());
    expect(essentials.getAttribute('aria-busy')).toBeNull();
    expect(essentials.querySelector('.tm-bone')).toBeNull();
  });

  it('offers the models the runner allows on Runner, without This computer\'s access, and creates the task on the one chosen', async () => {
    const { createTask, remote, runner } = teamHub();
    Object.assign(remote, { getAgentRuntimeCatalog: vi.fn(async () => runnerCatalog()) });
    renderPanel({ runner, onCreate: vi.fn() });
    await chooseTeamRepository();
    const chip = await screen.findByRole('button', { name: /^Model: GPT Large/u });
    expect(screen.queryByRole('button', { name: /^Access/u })).toBeNull();
    fireEvent.click(chip);
    expect(within(screen.getByRole('listbox', { name: 'Models by provider' })).getAllByRole('option').map((option) => option.getAttribute('aria-label')))
      .toEqual(['GPT Large via Codex', 'GPT Small via Codex']);
    fireEvent.click(screen.getByRole('option', { name: 'GPT Small via Codex' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: GPT Small/u })).toBeTruthy());
    await waitFor(() => expect(createOnRunner().disabled).toBe(false));
    fireEvent.click(createOnRunner());
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    expect(createTask.mock.calls[0]![0]).toMatchObject({ choice: { model: 'gpt-small', reasoningEffort: 'low' } });
  });

  // Catches a runner catalog read that fails and leaves New task with no model, no reason and no way to read it again.
  it('says why the runner\'s models could not be loaded where the model would be, and reads them again on Retry', async () => {
    const { remote, runner } = teamHub();
    const getAgentRuntimeCatalog = vi.fn()
      .mockRejectedValueOnce(new HostRequestError('The runner did not answer in time.', 'TIMEOUT', true, 504))
      .mockResolvedValue(runnerCatalog());
    Object.assign(remote, { getAgentRuntimeCatalog });
    renderPanel({ runner, onCreate: vi.fn() });
    await chooseTeamRepository();
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).toContain('The runner did not answer in time.');
    expect(screen.queryByRole('button', { name: /^Model:/u })).toBeNull();
    fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /^Model: GPT Large/u })).toBeTruthy();
    expect(screen.queryByText('The runner did not answer in time.')).toBeNull();
    expect(getAgentRuntimeCatalog).toHaveBeenCalledTimes(2);
  });

  it('creates the task in the team\'s repository on the runner chosen for it, through the hub, and opens it', async () => {
    const { createTask, hosts, runner } = teamHub([linuxRunner('OFFLINE'), billingRunner()]);
    const onClose = vi.fn();
    const onCreate = vi.fn();
    renderPanel({ runner, onCreate, onClose });
    await chooseTeamRepository();
    // The repository first, then where it runs: the team's runner that can take it now, among its others.
    const place = await screen.findByRole('combobox', { name: 'Runs on' }) as HTMLSelectElement;
    expect(place.value).toBe(billingRunner().hostId);
    expect([...place.options].map((option) => option.textContent)).toEqual(['linux-runner has not connected yet', 'billing-runner']);
    await waitFor(() => expect(createOnRunner().disabled).toBe(false));
    fireEvent.click(createOnRunner());

    await waitFor(() => expect(runner.onCreated).toHaveBeenCalledOnce());
    const created = createTask.mock.calls[0]![0];
    expect(created).toEqual({ taskId: expect.any(String), title: 'Sync badge', prompt: 'add a sync badge', repositoryId: WEB_APP, repositoryName: 'acme/web-app' });
    // Only the runner chosen: New task reads its choices there too.
    expect(new Set(hosts)).toEqual(new Set([billingRunner().hostId]));
    expect(runner.onCreated).toHaveBeenCalledWith({ hostId: billingRunner().hostId, taskId: created.taskId });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onCreate).not.toHaveBeenCalled();
  });

  // Nothing reads the lists while the runner is away, so they never wait on "Loading issues…".
  it('says in the list that an offline runner lists nothing, once, with no retry', async () => {
    const { runner } = teamHub([linuxRunner('OFFLINE')]);
    renderPanel({ runner });
    await chooseTeamRepository();
    fireEvent.click(screen.getByRole('button', { name: 'Issue', pressed: false }));
    const problem = await screen.findByRole('alert');
    expect(problem.textContent).toBe('linux-runner is offline');
    expect(screen.getAllByText('linux-runner is offline')).toHaveLength(1);
    expect(screen.queryByText(/Loading issues/)).toBeNull();
    expect(within(problem).queryByRole('button', { name: 'Retry' })).toBeNull();
    // Create waits for the same reason, which the list states.
    expect(createOnRunner().disabled).toBe(true);
    expect(createOnRunner().getAttribute('aria-describedby')).toBe(problem.id);
  });

  it('blocks an offline runner with its reason until the runner is back, and shows the hub\'s refusal', async () => {
    const { createTask, runner, withRunners } = teamHub([linuxRunner('OFFLINE')]);
    const onClose = vi.fn();
    const view = renderPanel({ runner, onClose });
    await chooseTeamRepository();
    const reason = await screen.findByText('linux-runner is offline');
    expect(createOnRunner().disabled).toBe(true);
    expect(createOnRunner().getAttribute('aria-describedby')).toBe(reason.id);

    // The runner comes back: the session's directory lists it online again.
    view.rerender(panel({ runner: withRunners([linuxRunner('ONLINE')]), onClose }));
    await waitFor(() => expect(createOnRunner().disabled).toBe(false));
    expect(screen.queryByText('linux-runner is offline')).toBeNull();

    createTask.mockRejectedValueOnce(new HostRequestError('The runner did not apply that.', 'NOT_AUTHORIZED'));
    fireEvent.click(createOnRunner());
    expect((await screen.findByRole('alert')).textContent).toBe('You may not do that on this task.');
    expect(runner.onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(createOnRunner().disabled).toBe(false);
  });
});

describe('mounted New task on a runner, when the hub does not answer at once', () => {
  it('opens a task the hub keeps for a runner that went offline, as one the runner applied', async () => {
    const { createTask, runner } = teamHub();
    const onClose = vi.fn();
    renderPanel({ runner, onClose });
    await chooseTeamRepository();
    const create = await screen.findByRole('button', { name: 'Create task in web-app' });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(runner.onCreated).toHaveBeenCalledWith({ hostId: linuxRunner().hostId, taskId: createTask.mock.calls[0]![0].taskId }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends a creation that got no answer again as the same one, its text and repository held until it is answered', async () => {
    const { createTask, runner, withRunners } = teamHub([linuxRunner(), billingRunner()]);
    createTask.mockRejectedValueOnce(new HostRequestError('The runner has not answered yet.', 'TIMEOUT', true, 504));
    const view = renderPanel({ runner });
    await chooseTeamRepository();
    const create = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    // Meanwhile the runner it went to is no longer listed.
    await screen.findByRole('alert');
    view.rerender(panel({ runner: withRunners([billingRunner()]) }));

    // The task may exist: the text and the location hold, and only the same creation goes again,
    // to where it went, whatever the runners list now.
    expect((await screen.findByRole('alert')).textContent).toBe('The task may have been created. Retrying sends the same one. The runner has not answered yet.');
    const retry = () => screen.getByRole('button', { name: 'Retry creation' }) as HTMLButtonElement;
    expect(retry().disabled).toBe(false);
    // The shortcut hint would say create; the button says retry.
    expect(screen.queryByText('to create')).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /^Repository: web-app/u }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(retry());
    await waitFor(() => expect(runner.onCreated).toHaveBeenCalledOnce());
    const [first, second] = createTask.mock.calls.map(([input]) => input);
    expect(second).toEqual(first);
    expect(runner.onCreated).toHaveBeenCalledWith({ hostId: linuxRunner().hostId, taskId: first!.taskId });
  });

  it('says what is true when the session ends before the hub answers, offering no retry it cannot make', async () => {
    const { createTask, runner } = teamHub();
    // The hub's connection drops as the session ends, which ends the creation's call.
    let closeConnection = () => undefined as void;
    createTask.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      closeConnection = () => reject(new HostRequestError('The hub cannot be reached.', 'FAILED', true, 0));
    }));
    const view = renderPanel({ runner });
    await chooseTeamRepository();
    const create = await screen.findByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());

    view.rerender(panel({ runner: { ...runner, hub: testHubAccount({ hubUrl: 'https://hub.example.test', state: 'SIGNED_OUT' }), session: undefined } }));
    act(() => closeConnection());
    expect((await screen.findByRole('alert')).textContent).toBe('The task may have been created. It would be on the Tasks page. The hub cannot be reached.');
    expect(screen.queryByRole('button', { name: /^(Retry creation|Create task)/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Go to Settings' })).toBeTruthy();
    // The panel is no longer busy: it closes.
    expect(screen.getAllByRole('button', { name: 'Close' }).every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  });

  it('keeps the chosen runner when it goes offline, holding Create rather than moving the task to another', async () => {
    const { createTask, runner, withRunners } = teamHub([linuxRunner(), billingRunner()]);
    const view = renderPanel({ runner });
    await chooseTeamRepository();
    const create = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;
    await waitFor(() => expect(create().disabled).toBe(false));

    view.rerender(panel({ runner: withRunners([linuxRunner('OFFLINE'), billingRunner()]) }));
    expect(await screen.findByText('linux-runner is offline')).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Runs on' }) as HTMLSelectElement).value).toBe(linuxRunner().hostId);
    expect(create().disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'New task' }), { key: 'Enter', metaKey: true });
    expect(createTask).not.toHaveBeenCalled();
  });

  it('keeps files attached on This computer, and holds Runner, which shows them, until they are removed', async () => {
    const { createTask, runner } = teamHub();
    renderPanel({ runner });
    const file = new File(['Totals by day'], 'totals.txt', { type: 'text/plain' });
    fireEvent.drop(screen.getByRole('dialog', { name: 'New task' }), { dataTransfer: { types: ['Files'], files: [file] } });
    expect(await screen.findByText('totals.txt')).toBeTruthy();
    const create = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;

    await chooseTeamRepository();
    expect(await screen.findByText('Remove attachments first')).toBeTruthy();
    expect(create().disabled).toBe(true);
    // A runner takes no files: no way to add one, and no advice to choose another runtime.
    expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // Back in This computer's folder the file is still there to send with the task.
    fireEvent.click(screen.getByRole('button', { name: /^Repository: web-app/u }));
    fireEvent.click(screen.getByRole('button', { name: /^project,/u }));
    expect(screen.getByText('totals.txt')).toBeTruthy();
    // On the runner it can be removed where the reason is said.
    await chooseTeamRepository();
    fireEvent.click(within(await screen.findByRole('list', { name: 'Task attachments' })).getByRole('button', { name: /^Remove/ }));
    await waitFor(() => expect(create().disabled).toBe(false));
    expect(screen.queryByText('totals.txt')).toBeNull();
    expect(createTask).not.toHaveBeenCalled();
  });

  it('keeps a creation with no answer when New task closes, so the same text opened again is the same task', async () => {
    const { createTask, runner } = teamHub();
    createTask.mockRejectedValueOnce(new HostRequestError('The runner has not answered yet.', 'TIMEOUT', true, 504));
    const draft = { title: 'Sync badge', prompt: 'add a sync badge' };
    const first = renderPanel({ runner, initialTextDraft: draft });
    await chooseTeamRepository();
    const create = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    await screen.findByRole('alert');
    first.unmount();

    // Opened again with the draft the app kept: where the task would be, and the same creation.
    renderPanel({ runner, initialTextDraft: draft });
    await chooseTeamRepository();
    expect(await screen.findByText('Your last team task may have been created. It would be on the Tasks page.')).toBeTruthy();
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    await waitFor(() => expect(runner.onCreated).toHaveBeenCalledOnce());
    const [sent, again] = createTask.mock.calls.map(([input]) => input);
    expect(again).toEqual(sent);
  });

  it('never leaves This computer\'s Create task waiting without saying why', () => {
    // No model for the ready agent: the footer says what is missing rather than nothing.
    renderPanel({ models: [] });
    const create = screen.getByRole('button', { name: 'Create task in project' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Choose a model');
    expect(screen.queryByText('to create')).toBeNull();
  });

  it('holds Create in a team\'s repository while the team has no runner to run it', async () => {
    const createOnRunner = () => screen.getByRole('button', { name: 'Create task in web-app' }) as HTMLButtonElement;
    const { runner } = teamHub([]);
    renderPanel({ runner });
    await chooseTeamRepository();
    const reason = await screen.findByText('No runner');
    expect(screen.getByRole('button', { name: 'Repository: web-app, acme/web-app' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Runs on' })).toBeNull();
    expect(createOnRunner().disabled).toBe(true);
    expect(createOnRunner().getAttribute('aria-describedby')).toBe(reason.id);
  });

  it('sends a driver who has not linked GitHub to Settings, where their team lists nothing until they do', async () => {
    const { runner } = teamHub([linuxRunner()], 'member', { empty: 'NOT_LINKED', repositories: [] });
    renderPanel({ runner }, { local: false });
    expect(await screen.findByText('GitHub not linked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Settings' }));
    expect(runner.onGoToSettings).toHaveBeenCalledWith(undefined);
  });

  it('names why the team lists no repository, with the one step that fixes it where New task has one', async () => {
    // The team's GitHub App was uninstalled: its owner goes to the team's section, where Setup connects it again.
    const { runner } = teamHub([linuxRunner()], 'owner', { empty: 'NOT_INSTALLED', repositories: [] });
    const { unmount } = renderPanel({ runner }, { local: false });
    expect(await screen.findByText('Task Monki is not installed on your team\'s GitHub')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Settings' }));
    expect(runner.onGoToSettings).toHaveBeenCalledWith(`team:${linuxRunner().organizationId}`);
    unmount();
    // GitHub that did not answer is read again; a member's choice of what to cover is their owner's, so a member has no step.
    for (const [empty, words, step] of [
      ['HOST_UNAVAILABLE', 'GitHub did not answer', 'Try again'], ['NOTHING_CHOSEN', 'No repositories chosen', undefined],
      ['NOT_CONNECTED', 'GitHub App not connected', undefined], ['NO_ACCESS', 'Your GitHub account cannot reach your team\'s repositories', undefined]
    ] as const) {
      const other = teamHub([linuxRunner()], 'member', { empty, repositories: [] });
      const shown = renderPanel({ runner: other.runner }, { local: false });
      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Go to Settings' })).toBeNull();
      expect(Boolean(screen.queryByRole('button', { name: 'Try again' }))).toBe(step === 'Try again');
      if (step) {
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(other.client.teamRepositories).toHaveBeenCalledTimes(2));
      }
      shown.unmount();
    }
  });
});

describe('mounted New task on This computer\'s connections', () => {
  const place = { kind: 'THIS_COMPUTER' } as const;
  const codexLogin: ConnectionSummary = { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false };
  const chatgpt: ConnectionSummary = { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'disconnected', runningTurns: 0, forgettable: false };

  it('says to connect an AI account when nothing on This computer can run, and Go to Settings leaves New task for Connections', async () => {
    const openConnections = vi.fn();
    const onCreate = vi.fn(async () => undefined);
    render(<OpenConnectionsContext.Provider value={openConnections}>{panel({ connections: [chatgpt, codexLogin], onCreate })}</OpenConnectionsContext.Provider>);
    expect(screen.getByText('Connect an AI account to start.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create task in project' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Settings' }));
    expect(openConnections).toHaveBeenCalledOnce();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('offers a folder to choose where This computer has none, saying nothing yet of an agent that cannot start', () => {
    const onAddRepository = vi.fn(async () => undefined);
    const missing = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
      readiness: createRuntimeReadiness('NOT_INSTALLED', 'codex was not found on PATH.') }, models: [], refreshedAt: '2026-08-27T00:00:00.000Z' };
    render(panel({ repositories: [], runtimes: [missing], onAddRepository }));
    expect(screen.getByText('No repositories')).toBeTruthy();
    expect(screen.queryByText(/not found on PATH/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(onAddRepository).toHaveBeenCalledOnce();
  });

  it('says so on a fresh Mac, where the person\'s own login is listed before it is checked but its runtime cannot start', () => {
    const signedOut = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR,
      readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }),
      capabilities: codexCapabilities() }, models: [], refreshedAt: '2026-08-27T00:00:00.000Z' };
    render(<OpenConnectionsContext.Provider value={vi.fn()}>{panel({ connections: [chatgpt, { ...codexLogin, state: 'connected' }], runtimes: [signedOut] })}</OpenConnectionsContext.Provider>);
    expect(screen.getByText('Connect an AI account to start.')).toBeTruthy();
    // The form says it once: the model chip is not marked as an error too.
    const chip = screen.getByRole('button', { name: /^Model: / });
    expect(chip.className).not.toContain('trigger--error');
  });

  it('starts on Codex\'s active source, a connected plan, while the person\'s own login is signed out, naming no connection', async () => {
    const onCreate = vi.fn(async (_input: unknown) => undefined);
    const signedOut = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR,
      readiness: createRuntimeReadiness('AUTHENTICATION_REQUIRED', 'Sign in to Codex before starting a task.', { checks: { authentication: 'REQUIRED' } }),
      capabilities: codexCapabilities() }, models: [], refreshedAt: '2026-08-27T00:00:00.000Z' };
    const model = { id: 'codex:test-model', runtimeId: 'codex', model: 'test-model', displayName: 'Test model', hidden: false, isDefault: true,
      supportedReasoningEfforts: ['low'], defaultReasoningEffort: 'low', serviceTiers: [], inputModalities: ['text'], connectionId: 'conn-chatgpt' } as AgentModel;
    renderPanel({
      connections: [{ ...chatgpt, state: 'connected' }, { ...codexLogin, state: 'expired' }],
      connectionCatalogs: [{ connectionId: 'conn-chatgpt', runtimeId: 'codex', models: [model as ConnectionModel], state: 'connected', startable: true }],
      activeConnections: { codex: 'conn-chatgpt' },
      models: [model], runtimes: [signedOut],
      defaultAgentSettings: { runtimeId: 'codex', model: 'test-model' },
      onCreate
    });
    expect(screen.getByRole('button', { name: 'Model: Test model via Codex' })).toBeTruthy();
    expect(screen.queryByText(/Sign in to Codex/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    // The task follows Codex's active source: a switch applies from its next turn.
    expect((onCreate.mock.calls[0]![0] as { agentSettings: Record<string, unknown> }).agentSettings).not.toHaveProperty('connectionId');
  });

});

interface PanelOptions {
  local?: false;
  /** The folder's remotes; none by default. */
  remotes?: Repository['remotes'];
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof NewTaskPanel>> = {}, options: PanelOptions = {}) {
  return render(panel(overrides, options));
}

/** The panel as the app renders it, with these props: rendered again, it is the same panel with new props. */
function panel(overrides: Partial<React.ComponentProps<typeof NewTaskPanel>> = {}, options: PanelOptions = {}) {
  const model: AgentModel = {
    id: 'codex:test-model',
    runtimeId: 'codex',
    model: 'test-model',
    displayName: 'Test model',
    hidden: false,
    isDefault: true,
    supportedReasoningEfforts: ['low'],
    defaultReasoningEffort: 'low',
    serviceTiers: [],
    inputModalities: ['text']
  };
  const repository: Repository = {
    id: 'repository-1',
    kind: 'FOLDER',
    name: 'project',
    path: '/tmp/project',
    status: 'AVAILABLE',
    remotes: options.remotes ?? [],
    createdAt: '2026-08-27T00:00:00.000Z',
    updatedAt: '2026-08-27T00:00:00.000Z'
  };
  return (
    <NewTaskPanel
      repositoryId={repository.id}
      repositories={[repository]}
      models={[model]}
      runtimes={[
        {
          preflight: {
            runtime: CODEX_RUNTIME_DESCRIPTOR,
            readiness: createRuntimeReadiness('READY', 'Codex is ready.'),
            capabilities: codexCapabilities()
          },
          models: [model],
          refreshedAt: '2026-08-27T00:00:00.000Z'
        }
      ]}
      defaultAgentSettings={{ runtimeId: 'codex', model: 'test-model' }}
      initialTextDraft={{ title: 'Sync badge', prompt: 'add a sync badge' }}
      {...(options.local === false ? {} : { onCreate: async () => undefined })}
      onPreviewImport={async (input) => ({ ...emptyPreview, baseRef: input.baseRef ?? 'refs/heads/main' })}
      onRefinePrompt={
        overrides.onRefinePrompt ??
        (async () => ({
          titleSuggestion: 'Sync badge',
          prompt: 'add a sync badge',
          source: 'model',
          evidence: emptyEvidence()
        }))
      }
      onCancelPromptRefinement={
        overrides.onCancelPromptRefinement ?? (async () => undefined)
      }
      onStageAttachmentBatch={async () => ({
        id: 'draft-1',
        attachments: [],
        createdAt: '2026-08-27T00:00:00.000Z',
        updatedAt: '2026-08-27T00:00:00.000Z'
      })}
      onDiscardAttachmentDraft={async () => undefined}
      fallbackReturnFocusRef={{ current: null }}
      onClose={overrides.onClose ?? (() => undefined)}
      {...overrides}
    />
  );
}

function emptyEvidence() {
  return {
    repositoryInspection: 'none' as const,
    repositoryFilesInspected: [],
    attachmentIdsInspected: [],
    attachmentIdsReferenced: []
  };
}
