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
import type { HubAccount } from '../api/platform/platform';
import { runnerTaskCreation } from '../model/runnerTaskCreation';
import type { HubSession } from './team/useHubSession';
import { NewTaskPanel } from './NewTaskPanel';
import { OpenConnectionsContext, OpenModelsContext } from './useConnections';
import type { ConnectionSummary } from '../../shared/connections';
import type { ConnectionModel } from '../../shared/connectionCatalog';
import { pieces } from '../parts/piece';
import { waits } from '../test/rank';

type RefinePromptInput = Parameters<
  NonNullable<React.ComponentProps<typeof NewTaskPanel>['onRefinePrompt']>
>[0];

// Where each repository's task last ran is the person's, kept in local storage: each test starts with none.
beforeEach(() => window.localStorage.clear());

/** New work is named by the last words of its sentence, which open the field for the name. */
const nameField = () => {
  const words = screen.queryByRole('button', { name: /^named /u });
  if (words) fireEvent.click(words);
  return screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
};

describe('mounted NewTaskPanel prompt refinement', () => {
  it('says in its sentence what the task will be called, and opens a field for another name with one press', async () => {
    const onCreate = vi.fn(async () => undefined);
    renderPanel({ onCreate, onImport: vi.fn(), initialTextDraft: { title: '', prompt: 'Round the total.' } });
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'named automatically' }));
    const field = screen.getByRole('textbox', { name: 'Title' });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'Totals' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Totals', prompt: 'Round the total.' }), { start: false }));
  });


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
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agentProfileId: profile.id }), { start: false });
    expect(waits(screen.getByRole('button', { name: /^Agent profile:/ }))).toBe(true);
  });

  it('draws the composer\'s menus inside the New task window, so they open above it', async () => {
    renderPanel({});
    // Drawn on the page's body, a menu sits below the window's layer and never shows.
    fireEvent.click(screen.getByRole('button', { name: /^Model: / }));
    expect((await screen.findByRole('listbox', { name: 'Model' })).closest(pieces('modal'))).not.toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: /^Model: / }));
    fireEvent.click(await screen.findByRole('option', { name: 'Effort: High' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Medium' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Model: GPT in Codex, effort Medium/u }));
    fireEvent.click(await screen.findByRole('option', { name: 'Opus in Codex' }));
    expect(await screen.findByRole('button', { name: /^Model: Opus in Codex, effort Medium/u })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agentSettings: expect.objectContaining({ model: 'opus', reasoningEffort: 'medium' }) }), { start: false });
  });

  it('starts from the branch that is checked out, or from another that is chosen, and makes nothing on one that moved', async () => {
    const main = { refName: 'refs/heads/main', displayName: 'main', sha: 'a'.repeat(40), current: true };
    const release = { refName: 'refs/heads/release', displayName: 'release', sha: 'b'.repeat(40), current: false };
    const moved = { ...release, sha: 'c'.repeat(40) };
    const ofTask = { refName: 'refs/heads/task-monki/task-12345678-round-the-tax', displayName: 'task-monki/task-12345678-round-the-tax', sha: 'd'.repeat(40), current: false, ofTask: true as const };
    let bases = [main, release, ofTask];
    const onCreate = vi.fn(async (_input: unknown, _options: { start: boolean; base?: unknown }) => undefined);
    renderPanel({ onCreate, onListBases: async () => bases });
    fireEvent.click(await screen.findByRole('button', { name: 'Base branch: main' }));
    // The branches of other tasks stand apart from the person's own.
    expect(within(await screen.findByRole('group', { name: 'Tasks' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['round-the-tax12345678']);
    fireEvent.click(await screen.findByRole('option', { name: /^release/u }));
    expect(await screen.findByRole('button', { name: 'Base branch: release' })).toBeTruthy();
    bases = [main, moved];
    const create = screen.getByRole('button', { name: 'Create task in project' });
    fireEvent.click(create);
    expect((await screen.findByRole('alert')).textContent).toBe('release moved from bbbbbbbbbbbb to cccccccccccc. Check the new commit, then start again.');
    expect(onCreate).not.toHaveBeenCalled();
    await waitFor(() => expect(waits(create)).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate.mock.calls[0]![1]).toEqual({ start: false, base: moved });
  });

  it('says that a chosen base is gone and goes back to the branch that is checked out', async () => {
    const main = { refName: 'refs/heads/main', displayName: 'main', sha: 'a'.repeat(40), current: true };
    let bases = [main, { refName: 'refs/heads/old', displayName: 'old', sha: 'b'.repeat(40), current: false }];
    const onCreate = vi.fn(async (_input: unknown, _options: { start: boolean; base?: unknown }) => undefined);
    renderPanel({ onCreate, onListBases: async () => bases });
    fireEvent.click(await screen.findByRole('button', { name: 'Base branch: main' }));
    fireEvent.click(await screen.findByRole('option', { name: /^old/u }));
    bases = [main];
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));
    expect((await screen.findByRole('alert')).textContent).toBe('old at bbbbbbbbbbbb is no longer available. Choose another base.');
    // One branch is nothing to choose from.
    expect(screen.queryByRole('button', { name: /^Base branch/u })).toBeNull();
    // With one branch there is nothing to choose, and the sentence says it all the same.
    expect(screen.getByRole('combobox', { name: 'Project' }).closest('p')!.textContent).toMatch(/^In .+ from main, named Sync badge\.$/u);
    expect(onCreate).not.toHaveBeenCalled();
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
      screen.getByRole('region', { name: 'Refined description' })
    ).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
      target: { value: 'add a sync badge, but do not change the status model' }
    });

    expect(
      screen.queryByRole('region', { name: 'Refined description' })
    ).toBeNull();
    expect(waits(screen.getByRole('button', { name: 'Refine' })))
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

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancelPromptRefinement).toHaveBeenCalledWith(requestId);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => settleRefinement());
    expect(screen.queryByText('Prompt refinement was canceled.')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Refined description' })).toBeNull();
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
    expect(waits(screen.getByRole('button', { name: 'Refine' }))).toBe(false);
  });

  it('shows a specific degraded reason without presenting an unchanged proposal', async () => {
    const warning =
      'OpenCode reached its limit. Your text is unchanged.';
    const steps: string[] = [];
    render(<OpenModelsContext.Provider value={() => steps.push('models')}>{panel({
      onClose: () => steps.push('closed'),
      onRefinePrompt: async () => ({
        titleSuggestion: 'Sync badge',
        prompt: 'add a sync badge',
        source: 'unchanged-fallback',
        evidence: emptyEvidence(),
        warning
      })
    })}</OpenModelsContext.Provider>);

    fireEvent.click(screen.getByRole('button', { name: 'Refine' }));

    expect(await screen.findByText(warning)).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Refined description' })
    ).toBeNull();
    // Settings opens in the dialog's place, never behind it.
    fireEvent.click(screen.getByRole('button', { name: 'Choose a model' }));
    await waitFor(() => expect(steps).toEqual(['closed', 'models']));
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
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    await screen.findByRole('option', { name: 'feature at /tmp/project', selected: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Last commit' }));
    await waitFor(() => expect(waits(screen.getByRole('button', { name: 'Import' }))).toBe(false));
    fireEvent.click(screen.getByRole('radio', { name: 'Last commit' }));
    fireEvent.click(screen.getByRole('option', { name: 'feature at /tmp/project', selected: true }));
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: true }));
    expect(waits(screen.getByRole('button', { name: 'Import' }))).toBe(false);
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
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    fireEvent.click(screen.getByRole('radio', { name: 'New work' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    const open = await screen.findByRole('button', { name: 'Open task' });
    // It stays in the list, which says why nothing else is asked.
    expect(screen.getByRole('option', { name: 'feature at /tmp/current', selected: true }).textContent).toContain('Has task');
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    await act(async () => resolveOld([{ worktreePath: '/tmp/old', branchName: 'wrong' }]));
    expect(screen.queryByRole('option', { name: 'wrong at /tmp/old' })).toBeNull();
    fireEvent.click(open);
    await waitFor(() => expect(onOpenExistingTask).toHaveBeenCalledWith('archived-task'));
    expect(onImport).not.toHaveBeenCalled();
  });

  it('lets the keyboard browse checkouts without selecting each one', async () => {
    renderPanel({ onImport: vi.fn(), onListExistingWorktrees: async () => [
      { worktreePath: '/tmp/one', branchName: 'feat/add-search' },
      { worktreePath: '/tmp/two', branchName: 'fix/slow-list', existingTaskId: 'task-existing' },
      { worktreePath: '/tmp/gone', branchName: 'fix/gone', problem: 'MISSING', unavailableReason: 'The folder of this checkout is gone.' }
    ] });
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    await screen.findByRole('option', { name: 'feat/add-search at /tmp/one' });
    const list = screen.getByRole('combobox', { name: 'Filter by branch or folder' });
    // Arrows only move the highlight: nothing is chosen before Enter.
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    const second = screen.getByRole('option', { name: 'fix/slow-list at /tmp/two', selected: false });
    expect(list.getAttribute('aria-activedescendant')).toBe(second.id);
    expect(screen.queryByRole('button', { name: 'Open task' })).toBeNull();
    // One that Git has lost says so with the way out of it, and the keys pass it by.
    expect(screen.getByRole('option', { name: 'fix/gone at /tmp/gone' }).textContent).toMatch(/git worktree prune.*Folder is gone/u);
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(list.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'feat/add-search at /tmp/one' }).id);
  });

  it('keeps the selected checkout visible, clears the filter before closing, and preserves both text drafts', async () => {
    const onClose = vi.fn();
    renderPanel({ onImport: vi.fn(), onClose, onListExistingWorktrees: async () => [
      { worktreePath: '/tmp/one', branchName: 'feat/add-search' },
      { worktreePath: '/tmp/two', branchName: 'fix/slow-list' }
    ] });
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    fireEvent.click(await screen.findByRole('option', { name: 'feat/add-search at /tmp/one' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('add search');
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Keep my title' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by branch or folder' }), { target: { value: 'slow' } });
    expect(screen.getByRole('option', { name: 'feat/add-search at /tmp/one', selected: true })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter by branch or folder' }), { key: 'Enter' });
    expect(screen.getByRole('option', { name: 'fix/slow-list at /tmp/two', selected: true })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Title' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole('combobox', { name: 'Filter by branch or folder' }) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('radio', { name: 'New work' }));
    expect(nameField().value).toBe('Sync badge');
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('add a sync badge');
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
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
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    await waitFor(() => expect(onPreviewImport).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('radio', { name: 'Last commit' }));
    await screen.findByText('0 commits and 1 uncommitted file');
    await act(async () => resolveOld({ ...emptyPreview, commitCount: 9 }));
    expect(screen.queryByText('9 commits and 0 uncommitted files')).toBeNull();
    expect(screen.getByText('file.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'A commit' }));
    expect(waits(screen.getByRole('button', { name: 'Import' }))).toBe(true);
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
    fireEvent.click(screen.getByRole('radio', { name: 'Checkout', checked: false }));
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'New work', checked: false }));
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
    const sources = () => within(screen.getByRole('radiogroup', { name: 'Task source' })).getAllByRole('radio').map((button) => button.textContent);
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

    fireEvent.click(screen.getByRole('radio', { name: 'Issue', checked: false }));
    fireEvent.click(await screen.findByRole('option', { name: '#12 Crash on save' }));
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Crash on save');
    fireEvent.change(screen.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Add a regression test.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task in project' }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Crash on save', prompt: 'Add a regression test.', issue: issue().ref, repositoryId: 'repository-1'
    }), { start: false });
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
    fireEvent.click(screen.getByRole('radio', { name: 'Issue', checked: false }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Search or paste a link' }), { target: { value: link } });

    fireEvent.click(await screen.findByRole('button', { name: 'Open task' }));
    expect(screen.getByRole('option', { name: '#12 Crash on save', selected: true }).textContent).toContain('Has task');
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
    fireEvent.click(screen.getByRole('radio', { name: 'Merge request', checked: false }));
    const option = await screen.findByRole('option', { name: '!7 Add retries' });
    // A fork's head reads owner:branch, and the footer says up front that Task Monki will not push there.
    expect(option.textContent).toContain('contributor:main');
    fireEvent.click(option);
    expect(screen.getByText('No agent starts. Task Monki cannot push to this fork.')).toBeTruthy();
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
    fireEvent.click(screen.getByRole('radio', { name: 'Issue', checked: false }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Connect GitLab to read acme/widgets.');
    // GitLab's step is its row's, never a command line.
    expect(alert.querySelector('code')).toBeNull();
    // Searching cannot help a link that is not connected.
    expect(waits(screen.getByRole('combobox', { name: 'Search or paste a link' }))).toBe(true);
    expect(waits(screen.getByRole('button', { name: 'Create task in project' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onListRemoteWork).toHaveBeenCalledTimes(2));
  });
});

describe('mounted New task places', () => {
  it('opens on This computer\'s folder, with no place to choose, says why it waits, and starts the work of a task without a title', async () => {
    const onCreate = vi.fn(async () => undefined);
    renderPanel({ onCreate, onImport: vi.fn(), initialTextDraft: { title: '', prompt: '' } });
    expect(await screen.findByRole('radiogroup', { name: 'Task source' })).toBeTruthy();
    // A Local only folder runs on This computer alone: no place to choose.
    expect(screen.queryByRole('combobox', { name: 'Runs on' })).toBeNull();
    // Why both wait is said beside them, tied to them.
    for (const name of ['Create task in project', 'Start work in project']) {
      const button = await screen.findByRole('button', { name }) as HTMLButtonElement;
      expect(waits(button)).toBe(true);
      expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('Needs a description');
    }
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Add a sync badge.\nIt shows the last sync.' } });
    expect(screen.getByText(/to start$/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start work in project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    // It is named by its first words, and its first turn begins at once.
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Add a sync badge. It shows the last sync.', prompt: 'Add a sync badge.\nIt shows the last sync.' }), { start: true });
  });
});

describe('mounted New task on a team\'s runners', () => {
  // A dialog that mounts its fields once the hub answers opens as a small box and grows twice under the person.
  it('opens with its whole form, to write in, while the hub still reads the repositories', async () => {
    const membership = { organizationId: 'team-1', organizationName: 'Acme', role: 'member', canDrive: true, repositoryRead: true };
    const session = {
      client: { teamRepositories: () => new Promise(() => undefined) }, tasks: [], runners: [], teamRunners: [], loaded: true, connected: true,
      member: { user: { id: 'person-1', email: 'dana@example.test', name: 'Dana' }, memberships: [membership], invitations: [] }
    } as unknown as HubSession;
    const state = { status: { state: 'SIGNED_IN' as const, hubUrl: 'https://hub.example.test' } };
    renderPanel({
      repositories: [], onCreate: undefined,
      runner: { hub: { state: () => state, subscribe: () => () => undefined } as unknown as HubAccount, session, creation: runnerTaskCreation(() => false), onGoToSettings: vi.fn(), onCreated: vi.fn() }
    });
    for (const name of ['Runs on', 'Description']) expect(screen.getByLabelText(name)).toBeTruthy();
    expect(nameField()).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Round the tax' } });
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe('Round the tax');
    expect(waits(screen.getByRole('button', { name: 'Create task' }))).toBe(true);
  });
});

describe('mounted New task on This computer\'s connections', () => {
  const place = { kind: 'THIS_COMPUTER' } as const;
  const codexLogin: ConnectionSummary = { id: 'system:codex', kind: 'system', runtimeId: 'codex', place, state: 'expired', runningTurns: 0, forgettable: false };
  const chatgpt: ConnectionSummary = { id: 'conn-chatgpt', kind: 'chatgpt-plan', runtimeId: 'codex', place, state: 'disconnected', runningTurns: 0, forgettable: false };

  it('says to connect an AI account when nothing on This computer can run, and Connect an agent keeps what is written here', async () => {
    const openConnections = vi.fn();
    const onCreate = vi.fn(async () => undefined);
    render(<OpenConnectionsContext.Provider value={openConnections}>{panel({ connections: [chatgpt, codexLogin], onCreate })}</OpenConnectionsContext.Provider>);
    fireEvent.change(nameField(), { target: { value: 'Sync' } });
    expect(screen.getByText('Connect an AI account to start.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create task in project' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect an agent' }));
    expect(openConnections).toHaveBeenCalledExactlyOnceWith('codex');
    expect(nameField().value).toBe('Sync');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('gives its place to a new project and comes back with all that was written', async () => {
    const projects = { place: async () => '~/code', choose: async () => undefined, create: vi.fn(async () => ({ id: 'repository-2' }) as Repository) };
    render(panel({ projects }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Build a timer.' } });
    const open = async () => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Project' }));
      fireEvent.click(await screen.findByRole('option', { name: 'New project…' }));
      return within(await screen.findByRole('dialog', { name: 'New project' }));
    };
    fireEvent.click((await open()).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Description' }).value).toBe('Build a timer.');
    const dialog = await open();
    // No dialog stands over another one.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: 'timer' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(projects.create).toHaveBeenCalledExactlyOnceWith('~/code/timer', undefined));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Description' }).value).toBe('Build a timer.');
  });

  it('offers a folder to choose where This computer has none, saying nothing yet of an agent that cannot start', () => {
    const onAddRepository = vi.fn(async () => undefined);
    const missing = { preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, capabilities: codexCapabilities(),
      readiness: createRuntimeReadiness('NOT_INSTALLED', 'codex was not found on PATH.') }, models: [], refreshedAt: '2026-08-27T00:00:00.000Z' };
    render(panel({ repositories: [], runtimes: [missing], onAddRepository }));
    expect(screen.getByText('No projects')).toBeTruthy();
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
    expect(chip.getAttribute('aria-invalid')).toBeNull();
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
    expect(screen.getByRole('button', { name: /^Model: Test model in Codex, effort Low/u })).toBeTruthy();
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
