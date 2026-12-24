import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
  AgentModel,
  AgentRuntimeState,
  AppUpdateEvent,
  DesignDraftRecord,
  ExternalToolId,
  ExternalToolStatusReport,
  InteractionRequestRecord,
  DesignListItem
} from '../../shared/contracts';
import type { AttachmentDraftSnapshot } from '../../shared/attachments';
import { createInitialProjection, DEFAULT_TASK_MANAGER_APP_SETTINGS, TASK_STORE_SCHEMA_VERSION } from '../../shared/contracts';
import { codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import type { DesignProjectDetail } from '../model/designs';
import { DesignsWorkspace, type DesignsWorkspaceProps } from './DesignsWorkspace';
import { localTestPlatform, mockOperations, renderApp, renderWithHost, testHost } from '../../testSupport/hostTestKit';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    addEventListener() {},
    removeEventListener() {}
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const host = testHost(mockOperations());

/** This computer's tools as its host reports them once read: each found and working. */
function toolStatus(refreshedAt: string): ExternalToolStatusReport {
  const probe = (tool: ExternalToolId) => ({
    tool, label: tool, required: tool === 'git', source: 'auto' as const, configuredPath: null, executable: tool,
    resolvedPath: `/usr/bin/${tool}`, status: 'ok' as const, version: null, error: null
  });
  return { tools: { git: probe('git') }, refreshedAt };
}
const render = renderWithHost(host);

describe('mounted Design workspace', () => {
  it('restores the saved draft before opening the composer when a background update overtakes selection', async () => {
    onTestFinished(() => { vi.restoreAllMocks(); });
    const project = designProject();
    const saved: DesignDraftRecord = {
      designId: project.design.id, body: 'Saved before restart', referenceIds: [],
      recordRevision: 4, updatedAt: '2026-08-20T10:00:00.000Z'
    };
    let resolveDraft!: (draft: DesignDraftRecord) => void;
    const draftRead = new Promise<DesignDraftRecord>((resolve) => { resolveDraft = resolve; });
    const update = (event: AppUpdateEvent) => host.emit(event);
    vi.spyOn(host.ops, 'getBoardSnapshot').mockResolvedValue({
      schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [], boards: [], tasks: [], interactionRequests: []
    });
    vi.spyOn(host.ops, 'getAppSettings').mockResolvedValue(DEFAULT_TASK_MANAGER_APP_SETTINGS);
    vi.spyOn(host.ops, 'getExternalToolStatus').mockResolvedValue(toolStatus(saved.updatedAt));
    vi.spyOn(host.ops, 'getAgentRuntimeCatalog').mockResolvedValue({
      defaultRuntimeId: 'codex', runtimes: [designRuntime], models: [designModel], refreshedAt: saved.updatedAt
    });
    vi.spyOn(host.ops, 'listDiscourseConversations').mockResolvedValue({ conversations: [] });
    vi.spyOn(host.ops, 'listDesigns').mockResolvedValue([project.design]);
    const getDesign = vi.spyOn(host.ops, 'getDesign').mockResolvedValue(project);
    vi.spyOn(host.ops, 'getDesignDraft').mockReturnValue(draftRead);
    const saveDraft = vi.spyOn(host.ops, 'saveDesignDraft').mockImplementation(async (input) => ({
      ...saved, ...input, recordRevision: input.expectedRevision + 1
    }));
    const view = renderApp(localTestPlatform(host));
    // This computer's workspace has loaded, and read its Designs.
    await waitFor(() => expect(host.ops.listDesigns).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
    await waitFor(() => expect(getDesign).toHaveBeenCalledOnce());
    act(() => update({
      type: 'design.updated', scope: { kind: 'DESIGN', designId: project.design.id },
      taskId: project.design.id, payload: {}, at: saved.updatedAt
    }));
    await waitFor(() => expect(getDesign).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('textbox', { name: 'Refine this Design' })).toBeNull();
    await act(async () => resolveDraft(saved));
    const composer = await screen.findByRole('textbox', { name: 'Refine this Design' });
    expect((composer as HTMLTextAreaElement).value).toBe(saved.body);
    fireEvent.change(composer, { target: { value: 'Continue the saved draft' } });
    await waitFor(() => expect(saveDraft).toHaveBeenCalledWith(expect.objectContaining({
      designId: project.design.id, body: 'Continue the saved draft', expectedRevision: 4
    })));
    view.unmount();
  });

  it('drafts and saves preview.yaml for a repository Design through the shared Preview agent without starting it', async () => {
    onTestFinished(() => { vi.restoreAllMocks(); });
    const at = '2026-08-20T10:00:00.000Z';
    const worktree = {
      id: 'worktree-1', taskId: 'design-1', iterationId: 'iteration-1', repositoryId: 'repository-1', ownership: 'MANAGED',
      worktreePath: '/fixture/design', branchName: 'design/fixture', baseRef: 'main', baseSha: 'abcdef1234567890', status: 'PRESENT',
      createdAt: at, updatedAt: at
    } as NonNullable<DesignProjectDetail['currentWorktree']>;
    const message = {
      id: 'message-1', taskId: 'design-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sourceRunId: 'preview-run', sessionId: 'preview-session',
      order: 1, text: 'Which backend does this app need?', mode: 'FOLLOW_UP', status: 'SUBMITTED', role: 'PREVIEW', runId: 'preview-run', createdAt: at, updatedAt: at
    } as const;
    const project = designProject({
      design: designListItem({ status: 'NEEDS_ATTENTION' }),
      task: { ...designProject().task, workflowPhase: 'IN_PROGRESS', projection: createInitialProjection(at) },
      repository: { ...designProject().repository, kind: 'FOLDER', name: 'storefront' },
      currentWorktree: worktree,
      repositorySetup: { blocker: 'Save a preview.yaml configuration before starting Design.' },
      revisions: [],
      conversation: [{ ...designProject().conversation[0]!, turn: { ...designProject().conversation[0]!.turn, outcome: undefined }, assistantMessage: undefined, runStatus: undefined }],
      canvas: { state: 'EMPTY' } as DesignProjectDetail['canvas'],
      previewAgent: {
        runs: [{ id: 'preview-run', runtimeId: 'codex', taskId: 'design-1', iterationId: 'iteration-1', worktreeId: 'worktree-1', sessionId: 'preview-session',
          mode: 'PREVIEW', origin: 'USER', status: 'COMPLETED', recoveryState: 'NONE', requestedSettings: { runtimeId: 'codex', model: 'gpt-5.6-luna' },
          startedAt: at, eventCount: 1, attachmentSelection: [] } as unknown as NonNullable<DesignProjectDetail['previewAgent']>['runs'][number]],
        items: [], instructions: [message], interactions: [], sessions: [], plans: []
      }
    });
    project.turns = project.conversation.map((entry) => entry.turn);
    const update = (event: AppUpdateEvent) => host.emit(event);
    vi.spyOn(host.ops, 'getBoardSnapshot').mockResolvedValue({
      schemaVersion: TASK_STORE_SCHEMA_VERSION, repositories: [], boards: [], tasks: [], interactionRequests: []
    });
    vi.spyOn(host.ops, 'getAppSettings').mockResolvedValue(DEFAULT_TASK_MANAGER_APP_SETTINGS);
    vi.spyOn(host.ops, 'getExternalToolStatus').mockResolvedValue(toolStatus(at));
    vi.spyOn(host.ops, 'getAgentRuntimeCatalog').mockResolvedValue({
      defaultRuntimeId: 'codex', runtimes: [designRuntime], models: [designModel], refreshedAt: at
    });
    vi.spyOn(host.ops, 'listDiscourseConversations').mockResolvedValue({ conversations: [] });
    vi.spyOn(host.ops, 'listDesigns').mockResolvedValue([project.design]);
    const getDesign = vi.spyOn(host.ops, 'getDesign').mockResolvedValue(project);
    vi.spyOn(host.ops, 'getDesignDraft').mockResolvedValue(null);
    vi.spyOn(host.ops, 'getApplicationPreview').mockResolvedValue({ name: 'storefront', projectDirectory: worktree.worktreePath, hasConfigurationFile: false });
    vi.spyOn(host.ops, 'inspectApplicationPreviewSetup').mockResolvedValue({ projectDirectory: worktree.worktreePath, recommendations: [], facts: [] } as never);
    vi.spyOn(host.ops, 'readApplicationPreviewFile').mockResolvedValue({} as never);
    const send = vi.spyOn(host.ops, 'sendPreviewAgentMessage').mockImplementation(async (input) => ({ ...message, id: input.id, text: input.text }));
    const accept = vi.spyOn(host.ops, 'acceptPreviewRecipeDraft').mockResolvedValue({ recipePath: 'preview.yaml' });
    vi.spyOn(host.ops, 'validatePreviewRecipeDraft').mockResolvedValue({ status: 'VALID' });
    const proposals = vi.spyOn(host.ops, 'getPreviewRecipeGeneration').mockResolvedValue({ taskId: 'design-1', status: 'EMPTY' });
    const start = vi.spyOn(host.ops, 'startApplicationPreview');
    const approve = vi.spyOn(host.ops, 'approveApplicationPreview');

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_440, height: 900, top: 0, left: 0, right: 1_440, bottom: 900, toJSON: () => ({})
    });
    const view = renderApp(localTestPlatform(host));
    // This computer's workspace has loaded, and read its Designs.
    await waitFor(() => expect(host.ops.listDesigns).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }));
    const setup = await screen.findByRole('region', { name: 'Preview configuration' });
    // The Design's own Preview conversation is shown beside its setup, apart from the Design chat.
    fireEvent.click(await within(setup).findByRole('button', { name: 'Draft with Preview agent' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'design-1', settings: expect.objectContaining({ runtimeId: 'codex' }) })));
    expect((await within(setup).findByRole('complementary', { name: 'Preview agent conversation' })).textContent).toContain('Which backend does this app need?');

    // A proposal for this Design opens for review once the host says it changed: the page reads it
    // from the host. Saving writes it and never starts or approves the application.
    proposals.mockResolvedValue({ taskId: 'design-1', status: 'READY', draft: {
      id: 'draft-1', taskId: 'design-1', fileName: 'preview.yaml', replacesExistingFile: false,
      yaml: 'name: storefront\ntype: static\ndirectory: .\n', generatedAt: at, validation: { status: 'VALID' },
      report: { summary: 'Serve the storefront.', notes: [] }
    } });
    act(() => update({ type: 'preview.recipe-generation.updated', scope: { kind: 'TASK', taskId: 'design-1' }, taskId: 'design-1', at, payload: null } as AppUpdateEvent));
    expect(await within(setup).findByText('Proposal ready')).toBeTruthy();
    const reads = getDesign.mock.calls.length;
    fireEvent.click(within(setup).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(accept).toHaveBeenCalledWith({ taskId: 'design-1', draftId: 'draft-1', yaml: 'name: storefront\ntype: static\ndirectory: .\n' }));
    await waitFor(() => expect(getDesign.mock.calls.length).toBeGreaterThan(reads));
    expect(start).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    view.unmount();
  });

  it('keeps Design history on its own title-aligned control', () => {
    const onHistoryCollapsedChange = vi.fn();
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({ onHistoryCollapsedChange })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide Design history' }));
    expect(onHistoryCollapsedChange).toHaveBeenCalledWith(true);

    view.rerender(
      <DesignsWorkspace
        {...workspaceProps({ historyCollapsed: true, onHistoryCollapsedChange })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show Design history' }));
    expect(onHistoryCollapsedChange).toHaveBeenLastCalledWith(false);
  });

  it('waits for the first list read before it shows the blank form', () => {
    const props = workspaceProps({
      designs: [],
      selectedDesignId: undefined,
      project: undefined,
      loading: true
    });
    const view = render(<DesignsWorkspace {...props} />);

    expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain('Loading');
    expect(screen.queryByRole('heading', { name: 'New Design' })).toBeNull();

    view.rerender(<DesignsWorkspace {...props} loading={false} />);
    expect(screen.getByRole('heading', { name: 'New Design' })).toBeTruthy();
  });

  it('creates one blank Design with the selected model', async () => {
    const profile = { id: '83bf4f11-9ef5-40b1-b0a5-bfbfef05fed8', name: 'Frontend', description: '', instructions: 'Use the established UI.' };
    const onCreateDesign = vi.fn(() => new Promise<void>(() => undefined));
    render(
      <DesignsWorkspace
        {...workspaceProps({
          agentProfiles: [profile],
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onCreateDesign
        })}
      />
    );

    expect(screen.getByRole('heading', { name: 'New Design' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Model: Luna via Codex/ })).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: '  Build a calm project portfolio.  ' }
    });
    fireEvent.keyDown(screen.getByRole('button', { name: /^Agent profile:/ }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: profile.name }));
    const create = screen.getByRole('button', { name: 'Create Design' });
    fireEvent.click(create);
    fireEvent.click(create);

    await waitFor(() => expect(onCreateDesign).toHaveBeenCalledOnce());
    expect(onCreateDesign).toHaveBeenCalledWith({
      brief: 'Build a calm project portfolio.',
      agentProfileId: profile.id,
      creationToken: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/u),
      runtimeId: 'codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium'
    });
  });

  it('uses the selected model Design reasoning default in the creation form', async () => {
    const onCreateDesign = vi.fn(async () => undefined);
    const model: AgentModel = {
      ...designModel,
      supportedReasoningEfforts: ['low', 'high'],
      defaultReasoningEffort: 'high',
      designSupport: {
        maturity: 'stable',
        defaultReasoningEffort: 'low'
      }
    };
    render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          models: [model],
          defaultAgentSettings: {
            runtimeId: 'codex',
            model: model.model,
            reasoningEffort: 'high'
          },
          onCreateDesign
        })}
      />
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build a calm project portfolio.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

    await waitFor(() => expect(onCreateDesign).toHaveBeenCalledOnce());
    expect(onCreateDesign).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: 'low' })
    );
  });

  it('starts a Design from the chosen repository\'s current branch and keeps the brief after a stale-base rejection', async () => {
    const repository = { ...designProject().repository, kind: 'FOLDER' as const,
      name: 'Shop', path: '/projects/shop', status: 'AVAILABLE' as const };
    const onCreateDesign = vi.fn(async () => { throw Object.assign(new Error('The selected base changed.'), { status: 409, code: 'BASE_CHANGED' }); });
    const onInspectRepository = vi.fn(async () => ({ repository, bases: [
      { refName: 'refs/heads/main', displayName: 'main', sha: 'a'.repeat(40), current: true },
      { refName: 'refs/heads/catalog', displayName: 'catalog', sha: 'b'.repeat(40), current: false }
    ] }));
    render(<DesignsWorkspace {...workspaceProps({ designs: [], selectedDesignId: undefined,
      project: undefined, repositories: [repository], onCreateDesign, onInspectRepository })} />);
    // Blank first; the repositories after it, in the composer's repository chip.
    const repositoryChip = screen.getByRole('button', { name: 'Repository: Blank' });
    fireEvent.keyDown(repositoryChip, { key: 'ArrowDown' });
    expect((await screen.findAllByRole('menuitemradio')).map((item) => item.textContent)).toEqual(['Blank', 'Shop']);
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Shop' }), { key: 'Enter' });
    await waitFor(() => expect(onInspectRepository).toHaveBeenCalledWith(repository.id));
    expect(await screen.findByRole('button', { name: 'Repository: Shop' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), { target: { value: 'Refine the product cards.' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Create Design' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
    expect(await screen.findByText('The selected base changed.')).toBeTruthy();
    expect(onCreateDesign).toHaveBeenCalledWith(expect.objectContaining({
      brief: 'Refine the product cards.', source: { kind: 'EXISTING_REPOSITORY',
        repositoryId: repository.id, baseRef: 'refs/heads/main', expectedBaseSha: 'a'.repeat(40) }
    }));
    expect((screen.getByRole('textbox', { name: 'Brief' }) as HTMLTextAreaElement).value).toBe('Refine the product cards.');
  });

  it('keeps an unsupported model visible but creates only with a supported model', async () => {
    const reason = 'This model does not report the capabilities required by Design Mode.';
    const unsupportedModel: AgentModel = {
      ...designModel,
      id: 'codex:unsupported',
      model: 'unsupported',
      displayName: 'Unsupported',
      isDefault: true,
      designSupport: { maturity: 'unsupported', detail: reason }
    };
    const onCreateDesign = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          models: [unsupportedModel, { ...designModel, isDefault: false }],
          defaultAgentSettings: {
            runtimeId: 'codex',
            model: 'unsupported',
            reasoningEffort: 'medium'
          },
          onCreateDesign
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Model: Luna via Codex/ }));
    const unavailableOption = screen.getByRole('option', {
      name: `Unsupported via Codex, unavailable. ${reason}`
    });
    expect(unavailableOption.getAttribute('aria-disabled')).toBe('true');

    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build with the supported model.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({ runtimeId: 'codex', model: 'gpt-5.6-luna' })
      )
    );
  });

  it('keeps the blank brief ready when Design models load after the form mounts', async () => {
    const onCreateDesign = vi.fn(async () => undefined);
    const delayedModel: AgentModel = {
      ...designModel,
      supportedReasoningEfforts: ['low', 'high'],
      defaultReasoningEffort: 'high',
      designSupport: {
        maturity: 'stable',
        defaultReasoningEffort: 'low'
      }
    };
    const initial = workspaceProps({
      designs: [],
      selectedDesignId: undefined,
      project: undefined,
      models: [],
      runtimes: [],
      onCreateDesign
    });
    const view = render(<DesignsWorkspace {...initial} />);

    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build after the agent catalog is ready.' }
    });
    expect(
      (screen.getByRole('button', { name: 'Create Design' }) as HTMLButtonElement).disabled
    ).toBe(true);

    view.rerender(
      <DesignsWorkspace
        {...initial}
        models={[delayedModel]}
        runtimes={[designRuntime]}
      />
    );

    expect(screen.getByRole('button', { name: /Model: Luna via Codex/ })).toBeTruthy();
    const create = screen.getByRole('button', { name: 'Create Design' });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({
          brief: 'Build after the agent catalog is ready.',
          model: 'gpt-5.6-luna',
          reasoningEffort: 'low'
        })
      )
    );
  });

  it('creates a Design with one selected image reference', async () => {
    installSafeImageDecoder();
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('initial-image-draft')
    );
    const onCreateDesign = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onCreateDesign
        })}
      />
    );
    const input = designReferenceInput(view.container);
    const image = attachmentFile('reference.png', 'image/png', 'image bytes');

    fireEvent.change(input, { target: { files: [image] } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Use this image as the visual direction.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

    await waitFor(() => expect(onStageAttachmentBatch).toHaveBeenCalledOnce());
    expect(onStageAttachmentBatch.mock.calls[0]?.[0].attachments).toEqual([
      expect.objectContaining({ displayName: 'reference.png', declaredMediaType: 'image/png' })
    ]);
    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentDraftId: 'initial-image-draft' })
      )
    );
  });

  it('creates a Design with multiple supported references', async () => {
    installSafeImageDecoder();
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('multiple-reference-draft')
    );
    const onCreateDesign = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onCreateDesign
        })}
      />
    );
    const files = [
      attachmentFile('direction.md', 'text/markdown', '# Direction'),
      attachmentFile('layout.webp', 'image/webp', 'image bytes')
    ];

    fireEvent.change(designReferenceInput(view.container), { target: { files } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build the page from both references.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

    await waitFor(() => expect(onStageAttachmentBatch).toHaveBeenCalledOnce());
    expect(onStageAttachmentBatch.mock.calls[0]?.[0].attachments.map(({ displayName }) => displayName))
      .toEqual(['direction.md', 'layout.webp']);
    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentDraftId: 'multiple-reference-draft' })
      )
    );
  });

  it('creates a Design with a dropped initial reference', async () => {
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('dropped-reference-draft')
    );
    const onCreateDesign = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onCreateDesign
        })}
      />
    );
    const composer = view.container.querySelector<HTMLElement>('.tm-design-create__composer');
    if (!composer) throw new Error('The Design composer was not rendered.');
    const file = attachmentFile('dropped.txt', 'text/plain', 'Dropped direction');

    fireEvent.dragEnter(composer, { dataTransfer: { types: ['Files'], files: [file] } });
    expect(screen.getByText('Drop to attach')).toBeTruthy();
    fireEvent.drop(composer, { dataTransfer: { types: ['Files'], files: [file] } });

    expect(screen.getByText('dropped.txt')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build from the dropped direction.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentDraftId: 'dropped-reference-draft' })
      )
    );
  });

  it('creates a Design with a pasted initial image', async () => {
    installSafeImageDecoder();
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('pasted-reference-draft')
    );
    const onCreateDesign = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onCreateDesign
        })}
      />
    );
    const image = attachmentFile('pasted.png', 'image/png', 'pasted image');

    fireEvent.paste(screen.getByRole('textbox', { name: 'Brief' }), {
      clipboardData: {
        getData: () => '',
        items: [{ kind: 'file', getAsFile: () => image }]
      }
    });

    expect(screen.getByText('pasted.png')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Use the pasted image.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
    await waitFor(() =>
      expect(onCreateDesign).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentDraftId: 'pasted-reference-draft' })
      )
    );
  });

  it('reuses the creation token and staged references after an ambiguous request', async () => {
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('retry-reference-draft')
    );
    const onCreateDesign = vi
      .fn<NonNullable<DesignsWorkspaceProps['onCreateDesign']>>()
      .mockRejectedValueOnce(new Error('Connection lost.'))
      .mockResolvedValueOnce(undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onCreateDesign
        })}
      />
    );

    fireEvent.change(designReferenceInput(document.body), {
      target: { files: [attachmentFile('retry.txt', 'text/plain', 'Retry reference')] }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build a calm project portfolio.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Connection lost.');

    expect(screen.getByRole('textbox', { name: 'Brief' })).toHaveProperty('readOnly', true);
    expect(screen.getByRole('button', { name: /Model: Luna via Codex/ })).toHaveProperty(
      'disabled',
      true
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry creation' }));
    await waitFor(() => expect(onCreateDesign).toHaveBeenCalledTimes(2));

    expect(onStageAttachmentBatch).toHaveBeenCalledOnce();
    expect(onCreateDesign.mock.calls[1]?.[0].creationToken).toBe(
      onCreateDesign.mock.calls[0]?.[0].creationToken
    );
    expect(onCreateDesign.mock.calls[1]?.[0].attachmentDraftId).toBe(
      onCreateDesign.mock.calls[0]?.[0].attachmentDraftId
    );
  });

  it('discards a staged draft after a definite creation failure', async () => {
    const onStageAttachmentBatch = vi
      .fn()
      .mockResolvedValueOnce(attachmentDraft('failed-reference-draft'))
      .mockResolvedValueOnce(attachmentDraft('replacement-reference-draft'));
    const invalidRequest = Object.assign(new Error('The request is invalid.'), {
      status: 400,
      code: 'TASK_CREATION_INVALID_REQUEST'
    });
    const onCreateDesign = vi
      .fn<NonNullable<DesignsWorkspaceProps['onCreateDesign']>>()
      .mockRejectedValueOnce(invalidRequest)
      .mockResolvedValueOnce(undefined);
    const onDiscardAttachmentDraft = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          designs: [],
          selectedDesignId: undefined,
          project: undefined,
          onStageAttachmentBatch,
          onDiscardAttachmentDraft,
          onCreateDesign
        })}
      />
    );

    fireEvent.change(designReferenceInput(view.container), {
      target: { files: [attachmentFile('recover.txt', 'text/plain', 'Recover reference')] }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brief' }), {
      target: { value: 'Build a recoverable Design.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));

    await waitFor(() =>
      expect(onDiscardAttachmentDraft).toHaveBeenCalledWith({
        draftId: 'failed-reference-draft'
      })
    );
    expect(screen.getByRole('textbox', { name: 'Brief' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Create Design' }));
    await waitFor(() => expect(onCreateDesign).toHaveBeenCalledTimes(2));
    expect(onCreateDesign.mock.calls[1]?.[0].attachmentDraftId).toBe(
      'replacement-reference-draft'
    );
  });

  it('submits one refinement from the compact conversation', async () => {
    const onSubmitRefinement = vi.fn(() => new Promise<void>(() => undefined));
    const project = designProject();
    render(
      <DesignsWorkspace
        {...workspaceProps({ project, onSubmitRefinement })}
      />
    );

    expect(screen.getAllByText('Ready').length).toBeGreaterThan(0);
    expect(screen.getByText('Built the first page.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Conversation' })).toBeNull();
    expect(screen.queryByText(/Codex\s*·\s*scenario-model\s*·\s*low/)).toBeNull();
    const composer = screen.getByRole('textbox', { name: 'Refine this Design' });
    fireEvent.change(composer, { target: { value: '  Increase the title contrast.  ' } });
    const send = screen.getByRole('button', { name: 'Send' });
    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => expect(onSubmitRefinement).toHaveBeenCalledOnce());
    expect(onSubmitRefinement).toHaveBeenCalledWith(
      'design-1',
      'Increase the title contrast.',
      [],
      undefined
    );
  });

  it('keeps an existing Design readable when its model is no longer supported', () => {
    const reason = 'This model does not report the capabilities required by Design Mode.';
    const onSubmitRefinement = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          models: [{
            ...designModel,
            designSupport: { maturity: 'unsupported', detail: reason }
          }],
          onSubmitRefinement
        })}
      />
    );

    expect(screen.getByText('Build a calm project portfolio.')).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    const composer = screen.getByRole('textbox', { name: 'Refine this Design' });
    expect(composer).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty(
      'disabled',
      true
    );
    expect(onSubmitRefinement).not.toHaveBeenCalled();
  });

  it('loads an explicit provider model catalog when an existing Design reopens', async () => {
    const onDiscoverAgentRuntimeModels = vi.fn(async () => undefined);
    const explicitRuntime: AgentRuntimeState = {
      ...designRuntime,
      preflight: {
        ...designRuntime.preflight,
        readiness: {
          ...designRuntime.preflight.readiness,
          checks: {
            ...designRuntime.preflight.readiness.checks,
            modelCatalog: 'UNKNOWN'
          }
        },
        capabilities: {
          ...designRuntime.preflight.capabilities,
          modelCatalog: {
            ...designRuntime.preflight.capabilities.modelCatalog,
            activation: 'EXPLICIT'
          }
        }
      },
      models: []
    };
    const props = workspaceProps({
      models: [],
      runtimes: [explicitRuntime],
      onDiscoverAgentRuntimeModels
    });
    const view = render(<DesignsWorkspace {...props} />);

    await waitFor(() =>
      expect(onDiscoverAgentRuntimeModels).toHaveBeenCalledWith('codex')
    );
    expect(screen.getByText('Build a calm project portfolio.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Refine this Design' })).toHaveProperty(
      'disabled',
      true
    );

    view.rerender(
      <DesignsWorkspace
        {...props}
        runtimes={[{ ...explicitRuntime }]}
      />
    );
    expect(onDiscoverAgentRuntimeModels).toHaveBeenCalledTimes(1);

    view.rerender(
      <DesignsWorkspace
        {...props}
        models={[designModel]}
        runtimes={[explicitRuntime]}
      />
    );
    expect(screen.getByRole('textbox', { name: 'Refine this Design' })).toHaveProperty(
      'disabled',
      false
    );

    view.rerender(
      <DesignsWorkspace
        {...props}
        runtimes={[{ ...explicitRuntime }]}
      />
    );
    await waitFor(() =>
      expect(onDiscoverAgentRuntimeModels).toHaveBeenCalledTimes(2)
    );
  });

  it('attaches a file to a later refinement without inheriting it on the next message', async () => {
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('later-message-draft')
    );
    const onSubmitRefinement = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({ onStageAttachmentBatch, onSubmitRefinement })}
      />
    );

    fireEvent.change(conversationReferenceInput(view.container), {
      target: {
        files: [attachmentFile('later-direction.txt', 'text/plain', 'Later direction')]
      }
    });
    expect(screen.getByText('later-direction.txt')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Use the attached direction.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenNthCalledWith(
        1,
        'design-1',
        'Use the attached direction.',
        [],
        'later-message-draft'
      )
    );
    await waitFor(() => expect(screen.queryByText('later-direction.txt')).toBeNull());
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Make the next change without a reference.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenNthCalledWith(
        2,
        'design-1',
        'Make the next change without a reference.',
        [],
        undefined
      )
    );
    expect(onStageAttachmentBatch).toHaveBeenCalledOnce();
  });

  it('does not restore its own newly saved staging batch while the message is sending', async () => {
    const bytes = new TextEncoder().encode('Owned by the current composer');
    const staged = stagedAttachmentDraft(
      'current-composer-draft',
      'current-composer.txt',
      'text/plain',
      bytes.byteLength
    );
    const onReadDesignDraftAttachment = vi.fn(async () => {
      throw new Error('The current composer must not restore its own staged file.');
    });
    const onSubmitRefinement = vi.fn(async () => undefined);

    function StatefulWorkspace() {
      const [draft, setDraft] = useState<DesignsWorkspaceProps['draft']>(null);
      return (
        <DesignsWorkspace
          {...workspaceProps({
            draft,
            onStageAttachmentBatch: async () => staged,
            onReadDesignDraftAttachment,
            onSubmitRefinement,
            onSaveDraft: async (
              designId,
              body,
              referenceIds,
              attachmentDraftId,
              expectedRevision
            ) => {
              const saved = {
                designId,
                body,
                referenceIds,
                attachmentDraftId,
                attachmentDraft: staged,
                recordRevision: expectedRevision + 1,
                updatedAt: '2026-08-20T10:00:00.000Z'
              };
              setDraft(saved);
              return saved;
            }
          })}
        />
      );
    }

    const view = render(<StatefulWorkspace />);
    fireEvent.change(conversationReferenceInput(view.container), {
      target: { files: [attachmentFile('current-composer.txt', 'text/plain', 'Owned')] }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Send the current staged file.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onSubmitRefinement).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText('current-composer.txt')).toBeNull());
    expect(onReadDesignDraftAttachment).not.toHaveBeenCalled();
  });

  it('supports paste, drop, preview removal, and one exact staged batch in the conversation', async () => {
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('conversation-interaction-draft')
    );
    const onSubmitRefinement = vi.fn(async () => undefined);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({ onStageAttachmentBatch, onSubmitRefinement })}
      />
    );
    const pasted = attachmentFile('pasted.png', 'image/png', 'pasted image');
    const dropped = attachmentFile('dropped.txt', 'text/plain', 'dropped copy');
    const textbox = screen.getByRole('textbox', { name: 'Refine this Design' });
    const composer = view.container.querySelector<HTMLElement>('.tm-design-composer__shell');
    if (!composer) throw new Error('The Design conversation attachment shell was not rendered.');

    fireEvent.paste(textbox, {
      clipboardData: {
        getData: () => '',
        items: [{ kind: 'file', getAsFile: () => pasted }]
      }
    });
    fireEvent.dragEnter(composer, {
      dataTransfer: { types: ['Files'], files: [dropped] }
    });
    expect(screen.getByText('Drop to attach')).toBeTruthy();
    fireEvent.drop(composer, {
      dataTransfer: { types: ['Files'], files: [dropped] }
    });
    expect(screen.getByText('pasted.png')).toBeTruthy();
    expect(screen.getByText('dropped.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove pasted.png' }));
    expect(screen.queryByText('pasted.png')).toBeNull();

    fireEvent.change(textbox, { target: { value: 'Use only the dropped file.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onStageAttachmentBatch).toHaveBeenCalledOnce());
    expect(
      onStageAttachmentBatch.mock.calls[0]?.[0].attachments.map(({ displayName }) => displayName)
    ).toEqual(['dropped.txt']);
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenCalledWith(
        'design-1',
        'Use only the dropped file.',
        [],
        'conversation-interaction-draft'
      )
    );
  });

  it('shows stored references and files, selects turn context, imports, and removes', async () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_600, height: 720, top: 0, left: 0,
      right: 1_600, bottom: 720, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const attachment = {
      id: 'attachment-1',
      taskId: 'design-1',
      ordinal: 0,
      displayName: 'brand-notes.txt',
      kind: 'text' as const,
      mediaType: 'text/plain',
      byteCount: 32,
      sha256: 'a'.repeat(64),
      createdAt: '2026-08-20T10:00:00.000Z'
    };
    const removedAttachment = {
      ...attachment,
      id: 'attachment-2',
      ordinal: 1,
      displayName: 'old-direction.md',
      byteCount: 18,
      sha256: 'b'.repeat(64)
    };
    const project = designProject({
      references: [
        {
          id: 'reference-1',
          designId: 'design-1',
          attachmentId: attachment.id,
          role: 'REFERENCE',
          state: 'ACTIVE',
          createdAt: '2026-08-20T10:00:00.000Z'
        },
        {
          id: 'reference-2',
          designId: 'design-1',
          attachmentId: removedAttachment.id,
          role: 'REFERENCE',
          state: 'INACTIVE',
          createdAt: '2026-08-20T09:00:00.000Z',
          deactivatedAt: '2026-08-20T10:00:00.000Z'
        }
      ],
      attachments: [attachment, removedAttachment],
      projectFiles: [
        { path: 'assets/logo.svg', byteCount: 512 },
        { path: 'index.html', byteCount: 1_024 }
      ]
    });
    const onSubmitRefinement = vi.fn(async () => undefined);
    const onImportReferenceAsset = vi.fn(async () => undefined);
    const onRemoveReference = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project,
          onSubmitRefinement,
          onImportReferenceAsset,
          onRemoveReference
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /References/ }));
    expect(screen.getByRole('dialog', { name: 'Files and references' })).toBeTruthy();
    expect(screen.getByText('brand-notes.txt')).toBeTruthy();
    fireEvent.click(screen.getByText('Project files'));
    expect(screen.getByText('assets/logo.svg')).toBeTruthy();
    fireEvent.click(screen.getByText('1 removed'));
    expect(screen.getByText('old-direction.md')).toBeTruthy();
    expect(screen.queryByText('Open project')).toBeNull();
    expect(screen.queryByText('Check changes')).toBeNull();

    const selected = screen.getByRole('checkbox', { name: /brand-notes.txt/ });
    expect((selected as HTMLInputElement).checked).toBe(false);
    fireEvent.click(selected);
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Use a quieter headline.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenCalledWith(
        'design-1',
        'Use a quieter headline.',
        ['reference-1'],
        undefined
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() =>
      expect(onImportReferenceAsset).toHaveBeenCalledWith('design-1', 'reference-1')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(onRemoveReference).toHaveBeenCalledWith('design-1', 'reference-1')
    );
  });

  it('keeps different stored reference selections on their exact consecutive messages', async () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_600, height: 720, top: 0, left: 0,
      right: 1_600, bottom: 720, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onSubmitRefinement = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project: projectWithTwoReferences(),
          onSubmitRefinement
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /References/ }));
    const first = screen.getByRole('checkbox', { name: /first-direction.txt/ });
    const second = screen.getByRole('checkbox', { name: /second-direction.txt/ });

    fireEvent.click(first);
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Apply only the first direction.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenNthCalledWith(
        1,
        'design-1',
        'Apply only the first direction.',
        ['reference-first'],
        undefined
      )
    );
    await waitFor(() => expect((first as HTMLInputElement).checked).toBe(false));

    fireEvent.click(second);
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Now apply only the second direction.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenNthCalledWith(
        2,
        'design-1',
        'Now apply only the second direction.',
        ['reference-second'],
        undefined
      )
    );
    await waitFor(() => expect((second as HTMLInputElement).checked).toBe(false));

    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Continue without either old reference.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenNthCalledWith(
        3,
        'design-1',
        'Continue without either old reference.',
        [],
        undefined
      )
    );
  });

  it('adds a post-create reference through the shared attachment composer', async () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_600, height: 720, top: 0, left: 0,
      right: 1_600, bottom: 720, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onHideCanvas = vi.fn();
    const onStageAttachmentBatch = vi.fn(async () => ({
      id: 'post-create-draft',
      attachments: [],
      createdAt: '2026-08-20T10:00:00.000Z',
      updatedAt: '2026-08-20T10:00:00.000Z'
    }));
    const onAddReferences = vi.fn(async () => []);
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({ onStageAttachmentBatch, onAddReferences, onHideCanvas })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /References/ }));
    const input = view.container.querySelector<HTMLInputElement>(
      '#design-files-drawer input[type="file"]'
    );
    if (!input) throw new Error('Reference file input was not rendered.');
    const file = new File(['Reference copy'], 'copy.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('Reference copy').buffer
    });
    fireEvent.change(input, {
      target: { files: [file] }
    });
    onHideCanvas.mockClear();
    const chip = screen.getByRole('button', { name: 'copy.txt' });
    chip.focus();
    fireEvent.click(chip);
    const preview = await screen.findByRole('dialog', { name: 'copy.txt' });
    expect(await within(preview).findByText('Reference copy')).toBeTruthy();
    expect(onHideCanvas).toHaveBeenCalled();
    fireEvent.keyDown(within(preview).getByRole('button', { name: 'Close preview' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'copy.txt' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Files and references' })).toBeTruthy();
    expect(screen.getByLabelText('Quiet portfolio preview')).toBeTruthy();
    expect(document.activeElement).toBe(chip);
    fireEvent.click(screen.getByRole('button', { name: 'Add references' }));

    await waitFor(() => expect(onStageAttachmentBatch).toHaveBeenCalledOnce());
    await waitFor(() => expect(onAddReferences).toHaveBeenCalledWith('design-1', 'post-create-draft'));
  });

  it('keeps pending messages in the composer queue and cancels only the selected message', async () => {
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>(
      async () => attachmentDraft('queued-message-draft')
    );
    const onSubmitRefinement = vi.fn(async () => undefined);
    const onStopTurn = vi.fn(async () => undefined);
    const project = designProject({
      design: designListItem({ status: 'UPDATING' }),
      currentRun: { id: 'run-1', status: 'RUNNING' } as DesignProjectDetail['currentRun'],
      conversation: [
        {
          ...designProject().conversation[0]!,
          turn: { ...designProject().conversation[0]!.turn, runId: 'run-1', outcome: undefined },
          runStatus: 'RUNNING',
          assistantMessage: 'Updating the page.'
        },
        {
          turn: {
            id: 'turn-2', designId: 'design-1', clientMessageId: 'message-2', order: 2,
            messageSource: 'INLINE_MESSAGE', referenceIds: [],
            createdAt: '2026-08-20T10:01:00Z', checkpoint: { boundary: 'QUEUED' }
          },
          userMessage: 'Add another theme.'
        }
      ],
      actions: { canRefine: true, queuedTurnCount: 1, canStop: true, stopTurnId: 'turn-1', canRestart: false, canRestore: false, canDuplicate: false, canArchive: false, canDelete: false }
    });
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          project,
          onStageAttachmentBatch,
          onSubmitRefinement,
          onStopTurn
        })}
      />
    );

    const queue = screen.getByRole('list', { name: 'Pending messages' });
    expect(within(queue).getByText('Add another theme.')).toBeTruthy();
    expect(screen.getAllByText('Add another theme.')).toHaveLength(1);
    expect(screen.queryByText('Queued')).toBeNull();
    const input = conversationReferenceInput(document.body);
    fireEvent.change(input, {
      target: { files: [attachmentFile('queued.txt', 'text/plain', 'Queued direction')] }
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Reduce the chart density.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenCalledWith(
        'design-1',
        'Reduce the chart density.',
        [],
        'queued-message-draft'
      )
    );

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Refine this Design' })));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStopTurn).toHaveBeenCalledWith('design-1', 'turn-1');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' }).hasAttribute('disabled')).toBe(false));

    const composer = screen.getByRole('textbox', { name: 'Refine this Design' });
    fireEvent.change(composer, { target: { value: 'Keep this unsent draft.' } });
    onStopTurn.mockRejectedValueOnce(new Error('Could not cancel the queued message.'));
    fireEvent.click(within(queue).getByRole('button', { name: 'Remove message 1' }));
    await screen.findByRole('alert');
    expect((composer as HTMLTextAreaElement).value).toBe('Keep this unsent draft.');
    expect(within(queue).getByText('Add another theme.')).toBeTruthy();
    fireEvent.click(within(queue).getByRole('button', { name: 'Remove message 1' }));
    await waitFor(() => expect(document.activeElement).toBe(composer));
    expect(onStopTurn).toHaveBeenLastCalledWith('design-1', 'turn-2');
    view.rerender(<DesignsWorkspace {...workspaceProps({
      project: {
        ...project,
        conversation: project.conversation.map((entry) => entry.turn.id === 'turn-2'
          ? { ...entry, turn: { ...entry.turn, outcome: 'CANCELED' } }
          : entry),
        actions: { ...project.actions, queuedTurnCount: 0 }
      },
      onStopTurn
    })} />);
    expect(screen.queryByRole('list', { name: 'Pending messages' })).toBeNull();
    expect(screen.queryByText('Add another theme.')).toBeNull();
    expect(screen.getByText('Updating the page.')).toBeTruthy();
    expect((composer as HTMLTextAreaElement).value).toBe('Keep this unsent draft.');
  });

  it('restores draft text and reference selection without clearing files during mount', async () => {
    const onSaveDraft = vi.fn(async (
      designId,
      body,
      referenceIds,
      attachmentDraftId,
      expectedRevision
    ) => ({
      designId,
      body,
      referenceIds,
      attachmentDraftId,
      recordRevision: expectedRevision + 1,
      updatedAt: '2026-08-20T10:00:00.000Z'
    }));
    const view = render(
      <StrictMode>
        <DesignsWorkspace
          {...workspaceProps({
            project: projectWithTwoReferences(),
            draft: {
              designId: 'design-1',
              body: 'Saved unfinished thought',
              referenceIds: ['reference-first'],
              recordRevision: 3,
              updatedAt: '2026-08-20T10:00:00.000Z'
            },
            onSaveDraft
          })}
        />
      </StrictMode>
    );
    const composer = screen.getByRole('textbox', { name: 'Refine this Design' });
    expect((composer as HTMLTextAreaElement).value).toBe('Saved unfinished thought');
    fireEvent.change(composer, { target: { value: 'Updated unfinished thought' } });

    view.unmount();

    await waitFor(() =>
      expect(onSaveDraft).toHaveBeenCalledWith(
        'design-1',
        'Updated unfinished thought',
        ['reference-first'],
        undefined,
        3
      )
    );
    expect(onSaveDraft.mock.calls.every((call) => call[2].includes('reference-first'))).toBe(true);
  });

  it('restores saved draft files securely and sends the same staged ownership after reopen', async () => {
    const body = 'Saved attachment body';
    const bytes = new TextEncoder().encode(body);
    const savedAttachmentDraft = stagedAttachmentDraft(
      'saved-conversation-draft',
      'saved-direction.txt',
      'text/plain',
      bytes.byteLength
    );
    const onReadDesignDraftAttachment = vi.fn(async () => ({
      attachmentId: savedAttachmentDraft.attachments[0]!.id,
      displayName: 'saved-direction.txt',
      kind: 'text' as const,
      mediaType: 'text/plain',
      byteCount: bytes.byteLength,
      sha256: savedAttachmentDraft.attachments[0]!.sha256,
      bytes: bytes.buffer
    }));
    const onStageAttachmentBatch = vi.fn<DesignsWorkspaceProps['onStageAttachmentBatch']>();
    const onSubmitRefinement = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          draft: {
            designId: 'design-1',
            body: 'Continue with the saved direction.',
            referenceIds: [],
            attachmentDraftId: savedAttachmentDraft.id,
            attachmentDraft: savedAttachmentDraft,
            recordRevision: 4,
            updatedAt: '2026-08-20T10:00:00.000Z'
          },
          onReadDesignDraftAttachment,
          onStageAttachmentBatch,
          onSubmitRefinement
        })}
      />
    );

    await waitFor(() => expect(screen.getByText('saved-direction.txt')).toBeTruthy());
    expect(onReadDesignDraftAttachment).toHaveBeenCalledWith(
      'design-1',
      savedAttachmentDraft.attachments[0]!.id
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(onSubmitRefinement).toHaveBeenCalledWith(
        'design-1',
        'Continue with the saved direction.',
        [],
        savedAttachmentDraft.id
      )
    );
    expect(onStageAttachmentBatch).not.toHaveBeenCalled();
  });

  it('clears the sent draft before it accepts another message', async () => {
    let finishDelete: (() => void) | undefined;
    const onDeleteDraft = vi.fn(
      () => new Promise<void>((resolve) => {
        finishDelete = resolve;
      })
    );
    render(
      <DesignsWorkspace
        {...workspaceProps({
          draft: {
            designId: 'design-1',
            body: 'Send this saved thought',
            referenceIds: [],
            recordRevision: 2,
            updatedAt: '2026-08-20T10:00:00.000Z'
          },
          onDeleteDraft
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    // The field gives the words up at once; the control holds until the saved draft is cleared.
    expect((screen.getByRole('textbox', { name: 'Refine this Design' }) as HTMLTextAreaElement).value).toBe('');
    await waitFor(() => expect(onDeleteDraft).toHaveBeenCalledWith('design-1', 2));
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    finishDelete?.();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
  });

  it('loads an earlier transcript page on demand', async () => {
    const onLoadEarlier = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project: designProject({ previousConversationCursor: 'before-page' }),
          onLoadEarlier
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }));

    expect(onLoadEarlier).toHaveBeenCalledWith('design-1');
  });

  it('embeds one blocking provider response in the conversation', () => {
    const onRespondToInteraction = vi.fn(async () => undefined);
    const onSubmitRefinement = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project: designProject({
            design: designListItem({ status: 'NEEDS_INPUT' }),
            interactions: [userInputInteraction()],
            actions: {
              canRefine: true,
              queuedTurnCount: 0,
              canStop: true,
              stopTurnId: 'turn-1',
              canRestart: false,
              canRestore: false,
              canDuplicate: false,
              canArchive: false,
              canDelete: false
            }
          }),
          draft: { designId: 'design-1', body: 'Preserve this draft.', referenceIds: [], recordRevision: 1, updatedAt: '2026-08-20T10:00:00.000Z' },
          onSubmitRefinement,
          onRespondToInteraction
        })}
      />
    );

    expect(screen.getAllByText('Needs input').length).toBeGreaterThan(0);
    const composer = screen.getByRole('textbox', { name: 'Refine this Design' });
    expect(composer).toHaveProperty('readOnly', false);
    expect(composer).toHaveProperty('value', 'Preserve this draft.');
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
    expect(onSubmitRefinement).not.toHaveBeenCalled();
    expect(composer.getAttribute('placeholder')).toBe('Answer above to continue');
    expect(screen.queryByRole('button', { name: 'Queue' })).toBeNull();
    const choices = screen.getByRole('group', { name: 'Which theme should the preview use?' });
    fireEvent.click(within(choices).getByRole('radio', { name: /Light/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));

    expect(onRespondToInteraction).toHaveBeenCalledOnce();
    expect(onRespondToInteraction).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'interaction-1' }),
      {
        interactionType: 'USER_INPUT',
        action: 'ANSWER',
        answers: { theme: ['Light'] }
      }
    );
  });

  it('confirms deletion and does not dispatch it twice', () => {
    const onDeleteDesign = vi.fn(() => new Promise<void>(() => undefined));
    render(<DesignsWorkspace {...workspaceProps({ onDeleteDesign })} />);

    fireEvent.keyDown(screen.getByRole('button', { name: 'Design options for Quiet portfolio' }), { key: 'ArrowDown' });
    expect(
      screen.getByRole('menuitem', { name: 'Open in Finder' }).getAttribute('aria-disabled')
    ).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(screen.getByRole('dialog', { name: /Delete “Quiet portfolio”/ })).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Delete Design' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(onDeleteDesign).toHaveBeenCalledOnce();
    expect(onDeleteDesign).toHaveBeenCalledWith('design-1', true);
  });

  it('offers earlier Ready actions and the small project action menu', async () => {
    const firstRevision = {
      id: 'revision-1',
      designId: 'design-1',
      ordinal: 1,
      commitSha: 'a'.repeat(40),
      routeId: 'main',
      createdAt: '2026-08-20T10:00:00.000Z',
      changeSource: 'AGENT_TURN' as const,
      turnId: 'turn-1',
      runId: 'run-1'
    };
    const secondRevision = {
      ...firstRevision,
      id: 'revision-2',
      ordinal: 2,
      commitSha: 'b'.repeat(40),
      createdAt: '2026-08-20T10:10:00.000Z',
      turnId: 'turn-2',
      runId: 'run-2'
    };
    const onRestoreRevision = vi.fn(async () => undefined);
    const onDuplicateDesign = vi.fn(async () => undefined);
    const onRenameDesign = vi.fn(async () => undefined);
    const onArchiveDesign = vi.fn(async () => undefined);
    const onOpenDesignLocation = vi.fn(async () => undefined);
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project: designProject({
            currentWorktree: {
              id: 'worktree-1',
              taskId: 'design-1',
              iterationId: 'iteration-1',
              repositoryId: 'repository-1',
              ownership: 'MANAGED' as const,
              worktreePath: '/tmp/design-worktree',
              branchName: 'task-monki/task-1',
              baseSha: 'a'.repeat(40),
              status: 'PRESENT',
              createdAt: '2026-08-20T10:00:00.000Z',
              updatedAt: '2026-08-20T10:00:00.000Z'
            },
            revisions: [firstRevision, secondRevision],
            conversation: [
              {
                ...designProject().conversation[0]!,
                readyRevision: firstRevision
              },
              {
                turn: {
                  ...designProject().conversation[0]!.turn,
                  id: 'turn-2',
                  clientMessageId: 'message-2',
                  order: 2,
                  messageSource: 'INLINE_MESSAGE'
                },
                userMessage: 'Move the main action into the header.',
                assistantMessage: 'Moved the action.',
                runStatus: 'COMPLETED',
                readyRevision: secondRevision
              }
            ]
          }),
          onRestoreRevision,
          onDuplicateDesign,
          onRenameDesign,
          onArchiveDesign,
          onOpenDesignLocation
        })}
      />
    );

    fireEvent.keyDown(screen.getByRole('button', { name: 'Ready state 1 options' }), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore this version' }));
    await waitFor(() =>
      expect(onRestoreRevision).toHaveBeenCalledWith('design-1', 'revision-1')
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Ready state 1 options' }), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate from here' }));
    await waitFor(() =>
      expect(onDuplicateDesign).toHaveBeenCalledWith('design-1', 'revision-1')
    );

    const projectMenu = screen.getByRole('button', {
      name: 'Design options for Quiet portfolio'
    });
    fireEvent.keyDown(projectMenu, { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Finder' }));
    await waitFor(() =>
      expect(onOpenDesignLocation).toHaveBeenCalledWith('design-1', 'worktree-1')
    );
    fireEvent.keyDown(projectMenu, { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate current' }));
    await waitFor(() =>
      expect(onDuplicateDesign).toHaveBeenCalledWith('design-1', 'revision-2')
    );
    fireEvent.keyDown(projectMenu, { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Calm portfolio' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() =>
      expect(onRenameDesign).toHaveBeenCalledWith('design-1', 'Calm portfolio')
    );
    fireEvent.keyDown(projectMenu, { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(onArchiveDesign).toHaveBeenCalledWith('design-1'));
  });

  it('shows concise source context for a zero-turn Ready copy', () => {
    render(
      <DesignsWorkspace
        {...workspaceProps({
          project: designProject({
            conversation: [],
            turns: [],
            origin: {
              designId: 'source-design',
              revisionId: 'source-revision',
              designTitle: 'Original portfolio',
              revisionOrdinal: 3
            }
          })
        })}
      />
    );

    expect(screen.getByText('Copied from Original portfolio, Ready state 3')).toBeTruthy();
    expect(screen.getByText('Continue from this version')).toBeTruthy();
  });

  it('keeps a repository copy usable while its own Preview approval is pending', () => {
    render(<DesignsWorkspace {...workspaceProps({ project: designProject({
      repository: { id: 'repository-1', kind: 'FOLDER' } as DesignProjectDetail['repository'],
      design: designListItem({ status: 'NEEDS_ATTENTION' }),
      conversation: [], turns: [], revisions: [],
      canvas: { state: 'EMPTY', detail: 'Review and approve the Preview configuration.' },
      origin: { designId: 'source-design', revisionId: 'source-revision', revisionOrdinal: 1 }
    }) })} />);
    expect(screen.queryByText('This copy could not start')).toBeNull();
    expect(screen.getByText('Continue from this version')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Refine this Design' }), {
      target: { value: 'Refine the product cards.' }
    });
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);
  });

  it('shows the desktop-only canvas notice in a browser build', () => {
    render(
      <DesignsWorkspace
        {...workspaceProps({ desktopCanvasAvailable: false })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Canvas only' }));
    expect(screen.getByText('Canvas is available in the desktop app')).toBeTruthy();
    expect(screen.queryByLabelText('Quiet portfolio preview')).toBeNull();
  });

  // A team's repository (`GIT_HOST`) is not a Design's own repository, so its Design has Preview setup too.
  it.each(['FOLDER', 'GIT_HOST'] as const)('offers Preview setup on a Design in a %s repository', (kind) => {
    // Wide enough for the canvas beside the conversation.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_440, height: 900, top: 0, left: 0, right: 1_440, bottom: 900, toJSON: () => ({})
    });
    onTestFinished(() => { vi.restoreAllMocks(); });
    render(<DesignsWorkspace {...workspaceProps({ onUpdateProject: vi.fn(), project: designProject({
      repository: { ...designProject().repository, kind }, repositorySetup: {}
    }) })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview setup' }));
    expect(screen.getByRole('region', { name: 'Preview configuration' })).toBeTruthy();
  });

  it('reports only the selected stored canvas target and finite host bounds', () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 12,
      y: 24,
      width: 1_200,
      height: 720,
      top: 24,
      left: 12,
      right: 1_212,
      bottom: 744,
      toJSON: () => ({})
    });
    const onShowCanvas = vi.fn();
    const onHideCanvas = vi.fn();
    const onRefreshCanvas = vi.fn(async () => undefined);
    const props = workspaceProps({
      onShowCanvas,
      onHideCanvas,
      onRefreshCanvas,
      onUpdateProject: vi.fn(),
      project: designProject({
        task: { ...designProject().task, projection: createInitialProjection('2026-08-20T10:00:00.000Z') },
        repository: { ...designProject().repository, kind: 'FOLDER' },
        repositorySetup: {}
      })
    });
    const view = render(
      <DesignsWorkspace
        {...props}
      />
    );

    expect(onShowCanvas).toHaveBeenCalledWith({
      designId: 'design-1',
      taskId: 'design-1',
      generationId: 'generation-1',
      routeId: 'route-1',
      revision: 'generation-1:published',
      requestId: expect.any(Number),
      bounds: { x: 12, y: 24, width: 1_200, height: 720 }
    });
    expect(onShowCanvas.mock.calls[0]?.[0]).not.toHaveProperty('url');
    expect(screen.getByText('v1').getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Desktop' }).getAttribute('aria-pressed'))
      .toBe('true');
    expect(view.container.querySelector('.tm-design-canvas__viewport')?.getAttribute('data-device'))
      .toBe('desktop');
    fireEvent.click(screen.getByRole('button', { name: 'Tablet' }));
    expect(screen.getByRole('button', { name: 'Tablet' }).getAttribute('aria-pressed'))
      .toBe('true');
    expect(view.container.querySelector('.tm-design-canvas__viewport')?.getAttribute('data-device'))
      .toBe('tablet');
    fireEvent.click(screen.getByRole('button', { name: 'Phone' }));
    expect(screen.getByRole('button', { name: 'Phone' }).getAttribute('aria-pressed'))
      .toBe('true');
    expect(view.container.querySelector('.tm-design-canvas__viewport')?.getAttribute('data-device'))
      .toBe('phone');
    fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }));
    expect(onRefreshCanvas).toHaveBeenCalledWith({
      designId: 'design-1',
      generationId: 'generation-1',
      requestId: expect.any(Number)
    });

    fireEvent.click(screen.getByRole('button', { name: 'Split view' }));
    onHideCanvas.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Preview setup' }));
    expect(within(screen.getByRole('region', { name: 'Design canvas' }))
      .getByRole('region', { name: 'Preview configuration' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Design conversation' }))
      .queryByRole('region', { name: 'Preview configuration' })).toBeNull();
    expect(screen.queryByLabelText('Quiet portfolio preview')).toBeNull();
    expect(onHideCanvas).toHaveBeenCalled();

    onShowCanvas.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }));
    expect(screen.getByLabelText('Quiet portfolio preview')).toBeTruthy();
    expect(onShowCanvas).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Canvas only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview setup' }));
    expect(screen.getByRole('region', { name: 'Preview configuration' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }));

    onHideCanvas.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /References/ }));
    expect(screen.getByRole('dialog', { name: 'Files and references' })).toBeTruthy();
    expect(screen.getByLabelText('Quiet portfolio preview')).toBeTruthy();
    expect(onHideCanvas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close files and references' }));
    expect(screen.queryByRole('dialog', { name: 'Files and references' })).toBeNull();
    expect(screen.getByLabelText('Quiet portfolio preview')).toBeTruthy();
    expect(onHideCanvas).not.toHaveBeenCalled();

    view.rerender(<DesignsWorkspace {...props} canvasOccluded />);
    expect(screen.getByText('Canvas hidden')).toBeTruthy();
    expect(onHideCanvas).toHaveBeenCalled();

    view.unmount();
    boundsSpy.mockRestore();
  });

  it('keeps Design actions above the native canvas and restores the preview after dismissal', async () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_600, height: 600, top: 0, left: 0,
      right: 1_600, bottom: 600, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onShowCanvas = vi.fn();
    const onHideCanvas = vi.fn();
    render(<DesignsWorkspace {...workspaceProps({ onShowCanvas, onHideCanvas })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Split view' }));
    expect(onShowCanvas).toHaveBeenCalled();
    const trigger = screen.getByRole('button', { name: 'Design options for Quiet portfolio' });
    trigger.focus();
    onHideCanvas.mockClear();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Delete…' })).toBeTruthy();
    expect(onHideCanvas).toHaveBeenCalled();
    onShowCanvas.mockClear();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(onShowCanvas).toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    onShowCanvas.mockClear();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(onShowCanvas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onShowCanvas).toHaveBeenCalled();
  });

  it('hides the native canvas while a reference preview is open and restores it on Escape', async () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1_600, height: 600, top: 0, left: 0,
      right: 1_600, bottom: 600, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onShowCanvas = vi.fn();
    const onHideCanvas = vi.fn();
    const project = projectWithTwoReferences();
    render(<DesignsWorkspace {...workspaceProps({
      project, onShowCanvas, onHideCanvas,
      draft: { designId: project.design.id, body: '', referenceIds: ['reference-first'],
        recordRevision: 1, updatedAt: '2026-08-20T10:00:00.000Z' },
      onReadAttachment: async (attachmentId) => ({ attachmentId, displayName: 'first-direction.txt',
        kind: 'text', mediaType: 'text/plain', byteCount: 16,
        bytes: new TextEncoder().encode('First direction.').buffer })
    })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Split view' }));
    expect(onShowCanvas).toHaveBeenCalled();
    onHideCanvas.mockClear();
    const chip = screen.getByRole('button', { name: 'first-direction.txt' });
    chip.focus();
    fireEvent.click(chip);
    const preview = await screen.findByRole('dialog', { name: 'first-direction.txt' });
    expect(await within(preview).findByText('First direction.')).toBeTruthy();
    expect(onHideCanvas).toHaveBeenCalled();
    onShowCanvas.mockClear();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onShowCanvas).toHaveBeenCalled();
    expect(document.activeElement).toBe(chip);
  });

  it('hides the native preview under compact history and restores it when history closes', () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 900, height: 600, top: 0, left: 0,
      right: 900, bottom: 600, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onShowCanvas = vi.fn();
    const onHideCanvas = vi.fn();
    const props = workspaceProps({ onShowCanvas, onHideCanvas });
    const view = render(<DesignsWorkspace {...props} historyCollapsed />);
    fireEvent.click(screen.getByRole('button', { name: 'Canvas only' }));
    expect(onShowCanvas).toHaveBeenCalled();
    onHideCanvas.mockClear();
    view.rerender(<DesignsWorkspace {...props} historyCollapsed={false} />);
    expect(screen.getByRole('dialog', { name: 'Designs' })).toBeTruthy();
    expect(onHideCanvas).toHaveBeenCalled();
    onShowCanvas.mockClear();
    view.rerender(<DesignsWorkspace {...props} historyCollapsed />);
    expect(screen.queryByRole('dialog', { name: 'Designs' })).toBeNull();
    expect(onShowCanvas).toHaveBeenCalled();
  });

  it.each(['DESIGN_MANAGED', 'FOLDER'] as const)('preserves the native preview for %s while follow-ups queue, stop, or finish without a replacement', (kind) => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 800, height: 600, top: 0, left: 0,
      right: 800, bottom: 600, toJSON: () => ({})
    });
    onTestFinished(() => boundsSpy.mockRestore());
    const onShowCanvas = vi.fn();
    const onHideCanvas = vi.fn();
    const project = designProject({
      repository: { ...designProject().repository, kind },
      revisions: [{
        id: 'revision-1', designId: 'design-1', ordinal: 1,
        commitSha: 'a'.repeat(40), routeId: 'route-1',
        createdAt: '2026-08-20T10:00:00.000Z', changeSource: 'AGENT_TURN',
        turnId: 'turn-1', runId: 'run-1'
      }]
    });
    const turn = project.conversation[0]!.turn;
    const props = workspaceProps({ historyCollapsed: true, onShowCanvas, onHideCanvas, project, onUpdateProject: vi.fn() });
    const view = render(<DesignsWorkspace {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Canvas only' }));
    onHideCanvas.mockClear();
    expect(onShowCanvas).toHaveBeenCalledTimes(1);

    for (const outcome of ['READY', undefined, 'CANCELED', undefined, 'NO_CHANGE', 'FAILED'] as const) {
      view.rerender(<DesignsWorkspace {...props} project={{
        ...project, turns: [{ ...turn, outcome }, { ...turn, id: 'queued-turn', order: 2, runId: undefined, outcome: undefined }]
      }} />);
      expect(onHideCanvas).not.toHaveBeenCalled();
      expect(onShowCanvas).toHaveBeenCalledTimes(1);
    }
    view.unmount();
    expect(onHideCanvas).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed native load actionable and clears the error after a successful retry', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 12, y: 24, width: 1_200, height: 720,
      top: 24, left: 12, right: 1_212, bottom: 744, toJSON: () => ({})
    });
    const onShowCanvas = vi.fn(async () => { throw new Error('Load failed'); });
    const onRefreshCanvas = vi.fn()
      .mockRejectedValueOnce(new Error('Still unavailable'))
      .mockResolvedValueOnce(undefined);
    render(<DesignsWorkspace {...workspaceProps({ onShowCanvas, onRefreshCanvas })} />);

    expect(await screen.findByText('Preview could not load')).toBeTruthy();
    expect(screen.getByText('v1 ready')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(await screen.findByText('Still unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));

    await waitFor(() => expect(screen.queryByText('Preview could not load')).toBeNull());
    expect(screen.queryByText('Still unavailable')).toBeNull();
    expect(onRefreshCanvas).toHaveBeenCalledTimes(2);
    expect(onRefreshCanvas).toHaveBeenLastCalledWith(expect.objectContaining({
      designId: 'design-1', generationId: 'generation-1'
    }));
  });

  it('shows a load failure even when a later bounds report was acknowledged while loading', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 12, y: 24, width: 1_200, height: 720,
      top: 24, left: 12, right: 1_212, bottom: 744, toJSON: () => ({})
    });
    let rejectLoad!: (reason: Error) => void;
    const onShowCanvas = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectLoad = reject; }))
      .mockResolvedValue(undefined);
    render(<DesignsWorkspace {...workspaceProps({ onShowCanvas })} />);
    fireEvent.scroll(window);
    expect(onShowCanvas).toHaveBeenCalledTimes(2);
    rejectLoad(new Error('First native load failed'));

    expect(await screen.findByRole('button', { name: 'Retry preview' })).toBeTruthy();
  });

  it('retries a failed first update with its original request and references', async () => {
    const project = projectWithTwoReferences();
    const turn = { ...project.conversation[0]!.turn, outcome: 'NEEDS_ATTENTION' as const,
      failureReason: 'The final candidate was not verified.', referenceIds: ['reference-first'] };
    const onSubmitRefinement = vi.fn(async () => undefined);
    render(<DesignsWorkspace {...workspaceProps({
      onSubmitRefinement,
      project: {
        ...project, design: { ...project.design, status: 'NEEDS_ATTENTION' },
        turns: [turn], conversation: [{ ...project.conversation[0]!, turn }], canvas: { state: 'EMPTY' }
      }
    })} />);

    expect(screen.getAllByText('The final candidate was not verified.').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Split view' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry update' }));

    await waitFor(() => expect(onSubmitRefinement).toHaveBeenCalledWith(
      project.design.id, project.conversation[0]!.userMessage, ['reference-first']
    ));
  });

  it('previews an earlier revision before it offers an explicit restore', async () => {
    const revisions: DesignProjectDetail['revisions'] = [
      {
        id: 'revision-1',
        designId: 'design-1',
        ordinal: 1,
        commitSha: 'a'.repeat(40),
        routeId: 'route-1',
        createdAt: '2026-08-20T09:00:00.000Z',
        changeSource: 'AGENT_TURN',
        turnId: 'turn-1',
        runId: 'run-1'
      },
      {
        id: 'revision-2',
        designId: 'design-1',
        ordinal: 2,
        commitSha: 'b'.repeat(40),
        routeId: 'route-2',
        createdAt: '2026-08-20T10:00:00.000Z',
        changeSource: 'AGENT_TURN',
        turnId: 'turn-2',
        runId: 'run-2'
      }
    ];
    const onSelectRevision = vi.fn(async () => undefined);
    const onRestoreRevision = vi.fn(async () => undefined);
    const currentProject = designProject({
      revisions,
      conversation: [{ ...designProject().conversation[0]!, readyRevision: revisions[0] }],
      canvas: {
        state: 'READY',
        target: {
          generationId: 'generation-2',
          routeId: 'route-2',
          revision: 'generation-2:published',
          revisionId: 'revision-2'
        }
      }
    });
    const view = render(
      <DesignsWorkspace
        {...workspaceProps({
          project: currentProject,
          onSelectRevision,
          onRestoreRevision
        })}
      />
    );

    expect(screen.queryByLabelText('Earlier version preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View version 1' }));
    await waitFor(() =>
      expect(onSelectRevision).toHaveBeenCalledWith('design-1', 'revision-1')
    );
    expect(onRestoreRevision).not.toHaveBeenCalled();

    view.rerender(
      <DesignsWorkspace
        {...workspaceProps({
          project: {
            ...currentProject,
            canvas: {
              state: 'READY',
              target: {
                generationId: 'generation-1',
                routeId: 'route-1',
                revision: 'generation-1:published',
                revisionId: 'revision-1'
              }
            }
          },
          onSelectRevision,
          onRestoreRevision
        })}
      />
    );

    expect(screen.getByLabelText('Earlier version preview')).toBeTruthy();
    expect(screen.getByText('Viewing v1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to v2' }));
    await waitFor(() =>
      expect(onSelectRevision).toHaveBeenLastCalledWith('design-1', 'revision-2')
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Restore version 1 as a new version' })
    );
    await waitFor(() =>
      expect(onRestoreRevision).toHaveBeenCalledWith('design-1', 'revision-1')
    );
    view.rerender(<DesignsWorkspace {...workspaceProps({ project: {
      ...currentProject,
      repository: { ...currentProject.repository, kind: 'FOLDER' },
      revisions: revisions.map((revision) => ({ ...revision, target: { routeId: 'shop', entryPath: revision.ordinal === 1 ? '/old' : '/new' } })),
      actions: { ...currentProject.actions, canRestore: false },
      canvas: { state: 'READY', target: { generationId: 'generation-1', routeId: 'shop', revision: 'generation-1:published', revisionId: 'revision-1' } }
    } })} />);
    expect(screen.queryByRole('button', { name: 'Restore version 1 as a new version' })).toBeNull();
    expect(screen.getByText('shop/old')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to v2' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Ready state 1 options' }), { key: 'Enter' });
    expect(screen.queryByRole('menuitem', { name: 'Restore this version' })).toBeNull();
    expect(await screen.findByRole('menuitem', { name: 'Duplicate from here' })).toBeTruthy();
  });

  it('shows checked candidate progress without enabling the external Ready action', () => {
    const boundsSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 900,
      height: 640,
      top: 0,
      left: 0,
      right: 900,
      bottom: 640,
      toJSON: () => ({})
    });
    const onShowCanvas = vi.fn();
    const onOpenCanvas = vi.fn(async () => undefined);
    const project = designProject({
      design: designListItem({ status: 'UPDATING' }),
      revisions: [{
        id: 'revision-1',
        designId: 'design-1',
        ordinal: 1,
        commitSha: 'a'.repeat(40),
        routeId: 'route-1',
        createdAt: '2026-08-20T10:00:00.000Z',
        changeSource: 'AGENT_TURN',
        turnId: 'turn-1',
        runId: 'run-1'
      }],
      canvas: {
        state: 'PREVIEWING',
        target: { generationId: 'candidate-1', routeId: 'route-1', revision: 'candidate-1:candidate' }
      },
      actions: {
        ...designProject().actions,
        canRestore: false
      }
    });

    render(
      <DesignsWorkspace
        {...workspaceProps({ historyCollapsed: true, project, onShowCanvas, onOpenCanvas })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Canvas only' }));

    expect(onShowCanvas).toHaveBeenCalledWith(expect.objectContaining({
      generationId: 'candidate-1',
      routeId: 'route-1'
    }));
    expect(screen.getByText('Checking v2')).toBeTruthy();
    expect(screen.getByText('v2').getAttribute('aria-current')).toBe('true');
    expect(
      (screen.getByRole('button', { name: 'Open preview in browser' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(screen.queryByText('v1 ready')).toBeNull();
    expect(onOpenCanvas).not.toHaveBeenCalled();
    boundsSpy.mockRestore();
  });
});

function workspaceProps(
  overrides: Partial<DesignsWorkspaceProps> = {}
): DesignsWorkspaceProps {
  const project = designProject();
  return {
    designs: [project.design],
    selectedDesignId: project.design.id,
    project,
    draft: null,
    models: [designModel],
    runtimes: [designRuntime],
    defaultAgentSettings: {
      runtimeId: 'codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium'
    },
    desktopCanvasAvailable: true,
    onSelectDesign: vi.fn(),
    onCreateDesign: vi.fn(async () => undefined),
    onSubmitRefinement: vi.fn(async () => undefined),
    onStageAttachmentBatch: vi.fn(async () => ({
      id: 'design-reference-draft',
      attachments: [],
      byteCount: 0,
      createdAt: '2026-08-20T10:00:00.000Z',
      updatedAt: '2026-08-20T10:00:00.000Z'
    })),
    onDiscardAttachmentDraft: vi.fn(async () => undefined),
    onReadDesignDraftAttachment: vi.fn(async () => {
      throw new Error('No saved draft attachment was expected.');
    }),
    onAddReferences: vi.fn(async () => []),
    onRemoveReference: vi.fn(async () => undefined),
    onImportReferenceAsset: vi.fn(async () => undefined),
    onStopTurn: vi.fn(async () => undefined),
    onLoadEarlier: vi.fn(async () => undefined),
    onSaveDraft: vi.fn(async (
      designId,
      body,
      referenceIds,
      attachmentDraftId,
      expectedRevision
    ) => ({
      designId,
      body,
      referenceIds,
      attachmentDraftId,
      recordRevision: expectedRevision + 1,
      updatedAt: '2026-08-20T10:00:00.000Z'
    })),
    onDeleteDraft: vi.fn(async () => undefined),
    onRespondToInteraction: vi.fn(async () => undefined),
    onRefreshCanvas: vi.fn(async () => undefined),
    onRestartCanvas: vi.fn(async () => undefined),
    onSelectRevision: vi.fn(async () => undefined),
    onOpenDesignLocation: vi.fn(async () => undefined),
    onRestoreRevision: vi.fn(async () => undefined),
    onDuplicateDesign: vi.fn(async () => undefined),
    onRenameDesign: vi.fn(async () => undefined),
    onArchiveDesign: vi.fn(async () => undefined),
    onDeleteDesign: vi.fn(async () => undefined),
    ...overrides
  };
}

function designListItem(overrides: Partial<DesignListItem> = {}): DesignListItem {
  return {
    id: 'design-1',
    title: 'Quiet portfolio',
    runtimeId: 'codex',
    status: 'READY',
    updatedAt: '2026-08-20T10:00:00.000Z',
    ...overrides
  };
}

function designProject(
  overrides: Partial<DesignProjectDetail> = {}
): DesignProjectDetail {
  return {
    schemaVersion: TASK_STORE_SCHEMA_VERSION,
    design: designListItem(),
    task: {
      id: 'design-1',
      kind: 'DESIGN',
      runtimeId: 'codex',
      agentSettings: {
        model: 'gpt-5.6-luna',
        reasoningEffort: 'medium'
      }
    } as DesignProjectDetail['task'],
    repository: {
      id: 'repository-1',
      kind: 'DESIGN_MANAGED'
    } as DesignProjectDetail['repository'],
    turns: [],
    references: [],
    attachments: [],
    projectFiles: [],
    projectFilesTruncated: false,
    revisions: [],
    readyContext: [],
    conversation: [
      {
        turn: {
          id: 'turn-1',
          designId: 'design-1',
          clientMessageId: 'message-1',
          order: 1,
          messageSource: 'TASK_PROMPT',
          referenceIds: [],
          outcome: 'READY',
          createdAt: '2026-08-20T10:00:00.000Z'
        },
        userMessage: 'Build a calm project portfolio.',
        assistantMessage: 'Built the first page.',
        runStatus: 'COMPLETED'
      }
    ],
    interactions: [],
    sessions: [],
    items: [],
    canvas: {
      state: 'READY',
      target: { generationId: 'generation-1', routeId: 'route-1', revision: 'generation-1:published' }
    },
    actions: {
      canRefine: true,
      queuedTurnCount: 0,
      canStop: false,
      canRestart: false,
      canRestore: true,
      canDuplicate: true,
      canArchive: true,
      canDelete: true
    },
    ...overrides
  };
}

function projectWithTwoReferences(): DesignProjectDetail {
  const attachments = [
    {
      id: 'attachment-first',
      taskId: 'design-1',
      ordinal: 0,
      displayName: 'first-direction.txt',
      kind: 'text' as const,
      mediaType: 'text/plain',
      byteCount: 16,
      sha256: 'a'.repeat(64),
      createdAt: '2026-08-20T10:00:00.000Z'
    },
    {
      id: 'attachment-second',
      taskId: 'design-1',
      ordinal: 1,
      displayName: 'second-direction.txt',
      kind: 'text' as const,
      mediaType: 'text/plain',
      byteCount: 17,
      sha256: 'b'.repeat(64),
      createdAt: '2026-08-20T10:00:00.000Z'
    }
  ];
  return designProject({
    attachments,
    references: [
      {
        id: 'reference-first',
        designId: 'design-1',
        attachmentId: attachments[0]!.id,
        role: 'REFERENCE',
        state: 'ACTIVE',
        createdAt: '2026-08-20T10:00:00.000Z'
      },
      {
        id: 'reference-second',
        designId: 'design-1',
        attachmentId: attachments[1]!.id,
        role: 'REFERENCE',
        state: 'ACTIVE',
        createdAt: '2026-08-20T10:00:00.000Z'
      }
    ]
  });
}

const designModel: AgentModel = {
  id: 'codex:gpt-5.6-luna',
  runtimeId: 'codex',
  model: 'gpt-5.6-luna',
  displayName: 'Luna',
  hidden: false,
  supportedReasoningEfforts: ['medium'],
  defaultReasoningEffort: 'medium',
  serviceTiers: [],
  inputModalities: ['text', 'image'],
  designSupport: { maturity: 'stable' },
  isDefault: true
};

function attachmentDraft(id: string): AttachmentDraftSnapshot {
  return {
    id,
    attachments: [],
    createdAt: '2026-08-20T10:00:00.000Z',
    updatedAt: '2026-08-20T10:00:00.000Z'
  };
}

function stagedAttachmentDraft(
  id: string,
  displayName: string,
  mediaType: string,
  byteCount: number
): AttachmentDraftSnapshot {
  return {
    id,
    attachments: [{
      id: 'saved-draft-attachment-0001',
      draftId: id,
      ordinal: 0,
      displayName,
      kind: mediaType.startsWith('image/') ? 'image' : 'text',
      mediaType,
      byteCount,
      sha256: 'c'.repeat(64),
      createdAt: '2026-08-20T10:00:00.000Z'
    }],
    createdAt: '2026-08-20T10:00:00.000Z',
    updatedAt: '2026-08-20T10:00:00.000Z'
  };
}

function attachmentFile(name: string, type: string, body: string): File {
  const file = new File([body], name, { type });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new TextEncoder().encode(body).buffer
  });
  return file;
}

function designReferenceInput(container: ParentNode): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    '.tm-design-create input[type="file"]'
  );
  if (!input) throw new Error('The initial Design reference input was not rendered.');
  return input;
}

function conversationReferenceInput(container: ParentNode): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    '.tm-design-composer input[type="file"]'
  );
  if (!input) throw new Error('The Design conversation file input was not rendered.');
  return input;
}

function installSafeImageDecoder(): void {
  const NativeFile = File;
  class TestFile extends NativeFile {
    arrayBuffer(): Promise<ArrayBuffer> {
      return Promise.resolve(new TextEncoder().encode('normalized image').buffer);
    }
  }

  class TestImageDecoder {
    readonly tracks = {
      ready: Promise.resolve(),
      selectedTrack: { codedWidth: 1, codedHeight: 1 }
    };

    decode(): Promise<{ image: TestImageFrame }> {
      return Promise.resolve({ image: new TestImageFrame() });
    }

    close(): void {}
  }

  class TestImageFrame {
    readonly displayWidth = 1;
    readonly displayHeight = 1;

    close(): void {}
  }

  class TestOffscreenCanvas {
    constructor(
      readonly width: number,
      readonly height: number
    ) {}

    getContext(): { drawImage(): void } {
      return { drawImage: () => undefined };
    }

    convertToBlob(input: { type: string }): Promise<Blob> {
      return Promise.resolve(new Blob(['normalized image'], { type: input.type }));
    }
  }

  vi.stubGlobal('ImageDecoder', TestImageDecoder);
  vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas);
  vi.stubGlobal('File', TestFile);
}

const designRuntime = {
  preflight: {
    runtime: {
      id: 'codex',
      displayName: 'Codex',
      kind: 'APP_SERVER',
      transport: 'STDIO',
      lifecycleScope: 'APPLICATION',
      ways: [{ kind: 'system', way: 'OWN_LOGIN' }]
    },
    readiness: {
      status: 'READY',
      canStart: true,
      summary: 'Ready',
      detail: 'Ready',
      checks: {
        discovery: 'FOUND',
        compatibility: 'COMPATIBLE',
        initialization: 'INITIALIZED',
        authentication: 'PROVIDER_MANAGED',
        modelCatalog: 'AVAILABLE'
      },
      diagnostics: []
    },
    capabilities: codexCapabilities()
  },
  models: [designModel],
  refreshedAt: '2026-08-20T10:00:00.000Z'
} as AgentRuntimeState;

function userInputInteraction(): InteractionRequestRecord {
  return {
    id: 'interaction-1',
    runtimeId: 'codex',
    serverInstanceId: 'server-1',
    providerRequestId: 'question-1',
    taskId: 'design-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    providerTurnId: 'message-1',
    type: 'USER_INPUT',
    status: 'PENDING',
    request: {
      questions: [
        {
          id: 'theme',
          header: 'Theme',
          question: 'Which theme should the preview use?',
          isOther: false,
          isSecret: false,
          options: [
            { label: 'Light', description: 'Use a light canvas.' },
            { label: 'Dark', description: 'Use a dark canvas.' }
          ]
        }
      ]
    },
    allowedActions: ['ANSWER'],
    policyWarnings: [],
    requestRawMessage: {
      serverInstanceId: 'server-1',
      sequence: 1,
      direction: 'INBOUND',
      recordedAt: '2026-08-20T10:00:00.000Z',
      byteOffset: 0,
      byteLength: 1,
      sha256: 'hash'
    },
    requestedAt: '2026-08-20T10:00:00.000Z'
  };
}
