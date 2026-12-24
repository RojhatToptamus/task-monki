import { act, fireEvent, render as renderPlain, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscourseConversationAggregateRecord, DiscourseConversationSummary, DiscourseDefaults, DiscourseMentionCatalogSnapshot, DiscourseMessageRecord } from '../../shared/discourse';
import { AgentProfileCatalog } from '../../core/discourse/AgentProfileCatalog';
import { createRuntimeReadiness } from '../../core/agent/AgentRuntimeReadiness';
import { CODEX_RUNTIME_DESCRIPTOR, codexCapabilities } from '../../core/agent/codex/codexCapabilities';
import { HostRequestError, RECONNECTED } from '../api/hostTransports';
import { DiscourseWorkspace } from './DiscourseWorkspace';
import { HostContext } from './hostContext';
import { renderWithHost, runnerFacts, testHost, type TestHost } from '../../testSupport/hostTestKit';
import type { RendererOperations } from '../../shared/host/operations';
import type { DiscoursePlaces } from '../model/discourseHosts';

const hostOps = {
  listDiscourseConversations: vi.fn(),
  getDiscourseMentionCatalog: vi.fn(),
  listDiscourseDrafts: vi.fn().mockResolvedValue([]),
  getDiscourseConversation: vi.fn(),
  listDiscourseMessages: vi.fn().mockResolvedValue({ messages: [] }),
  saveDiscourseDraft: vi.fn(),
  getAttachmentDraft: vi.fn(),
  stageTaskAttachmentBatch: vi.fn(),
  discardTaskAttachmentDraft: vi.fn().mockResolvedValue(undefined),
  sendDiscourseMessage: vi.fn(),
  deleteDiscourseDraft: vi.fn().mockResolvedValue(undefined),
  setDiscourseConversationRead: vi.fn().mockResolvedValue(undefined),
  getDiscourseMessageByClientId: vi.fn().mockResolvedValue(undefined),
  readTaskAttachment: vi.fn(),
  onUpdate: vi.fn(() => () => undefined)
} as unknown as RendererOperations;

const render = renderWithHost(testHost(hostOps));
/** What the page's polite statuses say now. */
const statuses = () => screen.queryAllByRole('status').map((status) => status.textContent);

describe('Discourse conversation loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hostOps.listDiscourseMessages).mockResolvedValue({ messages: [] });
  });

  it('restores exact settings in a non-modal sidebar and saves changes without rewriting other agents', async () => {
    const catalog = settingsCatalog();
    vi.mocked(hostOps.listDiscourseConversations).mockResolvedValue({ conversations: [] });
    vi.mocked(hostOps.getDiscourseMentionCatalog).mockResolvedValue(catalog);
    const defaults: DiscourseDefaults = {
      policy: 'CHAT', responderProfileIds: ['builtin.lead'],
      agents: catalog.agents.map((entry) => ({ agentProfileId: entry.profile.id, runtimeId: 'codex', modelId: 'exact-model', reasoningEffort: 'high' }))
    };
    const onDefaultsChange = vi.fn().mockResolvedValue(undefined);
    const view = render(<DiscourseWorkspace defaults={defaults} onDefaultsChange={onDefaultsChange} onNotify={vi.fn()} onError={vi.fn()} />);
    // An agent answers, named in the composer's chip; its settings open on request.
    await screen.findByRole('button', { name: /^Answered by: (?!No agent)/u });
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation settings' }));
    const sidebar = screen.getByRole('complementary', { name: 'Conversation settings' });
    expect(within(sidebar).getByRole('region', { name: 'Agent settings' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const reasoning = within(sidebar).getByRole('group', { name: 'A provider and model reasoning' });
    expect(within(reasoning).getByRole('button', { name: 'High reasoning' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(reasoning).getByRole('button', { name: 'Low reasoning' }));
    const saved: DiscourseDefaults = onDefaultsChange.mock.lastCall![0];
    expect(saved.agents.map((agent) => agent.reasoningEffort)).toEqual(['low', 'high', 'high']);
    view.unmount();
    render(<DiscourseWorkspace defaults={saved} onDefaultsChange={onDefaultsChange} onNotify={vi.fn()} onError={vi.fn()} />);
    await screen.findByRole('button', { name: /^Answered by: (?!No agent)/u });
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation settings' }));
    const reopened = screen.getByRole('group', { name: 'A provider and model reasoning' });
    expect(within(reopened).getByRole('button', { name: 'Low reasoning' }).getAttribute('aria-pressed')).toBe('true');
    expect(onDefaultsChange).toHaveBeenCalledOnce();
  });

  it('keeps an unavailable saved model visible and blocks sending instead of substituting the catalog default', async () => {
    const catalog = settingsCatalog();
    vi.mocked(hostOps.listDiscourseConversations).mockResolvedValue({ conversations: [] });
    vi.mocked(hostOps.getDiscourseMentionCatalog).mockResolvedValue(catalog);
    const onDefaultsChange = vi.fn();
    render(<DiscourseWorkspace defaults={{ policy: 'CHAT', responderProfileIds: ['builtin.lead'],
      agents: [{ agentProfileId: 'builtin.lead', runtimeId: 'codex', modelId: 'removed-exact-model', reasoningEffort: 'high' }] }}
      onDefaultsChange={onDefaultsChange} onNotify={vi.fn()} onError={vi.fn()} />);
    // The skeleton draws the same toggle, waiting (inert, which jsdom does not apply), until the workspace is read.
    await waitFor(() => expect(screen.queryByRole('main', { name: 'Loading Discourse' })).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation settings' }));
    await screen.findByRole('button', { name: /A provider and model:.*removed-exact-model/ });
    expect((screen.getByRole('button', { name: /Send/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(onDefaultsChange).not.toHaveBeenCalled();
  });

  it.each([
    { policy: 'CHAT' as const, imageCapable: true, enabled: true },
    { policy: 'CHAT' as const, imageCapable: false, enabled: false },
    { policy: 'NONE' as const, imageCapable: false, enabled: true }
  ])('restores image drafts with $policy and image capability $imageCapable', async ({ policy, imageCapable, enabled }) => {
    const catalog = settingsCatalog();
    if (imageCapable) catalog.runtimeCatalog.models[0]!.inputModalities = ['text', 'image'];
    vi.mocked(hostOps.listDiscourseConversations).mockResolvedValue({ conversations: [] });
    vi.mocked(hostOps.getDiscourseMentionCatalog).mockResolvedValue(catalog);
    const draft = { id: 'message-draft', recordRevision: 1, body: 'Describe this image.',
      policy, attachmentDraftId: 'image-draft', sourceMessageIds: [], tokens: [],
      agentSelections: [{ agentProfileId: 'builtin.lead' as const, runtimeId: 'codex', modelId: 'exact-model' }],
      updatedAt: '2026-09-13T10:00:00Z' };
    vi.mocked(hostOps.listDiscourseDrafts).mockResolvedValueOnce([draft]);
    vi.mocked(hostOps.getAttachmentDraft).mockResolvedValue({ id: 'image-draft',
      attachments: [{ id: 'image-file', draftId: 'image-draft', ordinal: 0, displayName: 'reference.png',
        kind: 'image', mediaType: 'image/png', byteCount: 3, sha256: 'a'.repeat(64), createdAt: draft.updatedAt }],
      createdAt: draft.updatedAt, updatedAt: draft.updatedAt });
    vi.mocked(hostOps.readTaskAttachment).mockResolvedValue({ attachmentId: 'image-file',
      displayName: 'reference.png', kind: 'image', mediaType: 'image/png', byteCount: 3,
      bytes: new Uint8Array([1, 2, 3]).buffer });
    vi.mocked(hostOps.saveDiscourseDraft).mockResolvedValue(draft);
    render(<DiscourseWorkspace onNotify={vi.fn()} onError={vi.fn()} />);
    await screen.findByRole('button', { name: 'reference.png' });
    const send = screen.getByRole('button', { name: policy === 'NONE' ? 'Post note' : 'Send' }) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(!enabled));
    if (enabled) expect(screen.queryByText(/image-capable|does not support image/)).toBeNull();
    else expect(screen.getByRole('alert').textContent).toMatch(/does not support image/);
  });

  it('clears adopted files after a send is recovered and sends the next message without them', async () => {
    const conversation = {
      id: 'conversation', title: 'File notes', status: 'OPEN' as const,
      defaultPolicy: 'NONE' as const, participantIds: [], latestOrdinal: 0, readOrdinal: 0,
      recordRevision: 1, createdAt: '2026-09-13T10:00:00Z', updatedAt: '2026-09-13T10:00:00Z'
    };
    const messages: DiscourseMessageRecord[] = [];
    const aggregate = (): DiscourseConversationAggregateRecord => ({
      conversation: { ...conversation, latestOrdinal: messages.length, readOrdinal: messages.length },
      participants: [], participantRevisions: [], acceptedSends: [], contextLinks: [],
      contextRevisions: [], contextSnapshots: [], waves: [], jobs: [], drafts: [], latestEventSequence: 0
    });
    vi.mocked(hostOps.listDiscourseConversations).mockResolvedValue({
      conversations: [{ ...conversation, unreadCount: 0, needsAttention: false, activeWaveCount: 0 }]
    });
    vi.mocked(hostOps.getDiscourseMentionCatalog).mockResolvedValue(settingsCatalog());
    vi.mocked(hostOps.getDiscourseConversation).mockImplementation(async () => aggregate());
    vi.mocked(hostOps.listDiscourseMessages).mockImplementation(async () => ({ messages: [...messages] }));
    vi.mocked(hostOps.saveDiscourseDraft).mockImplementation(async (input) => ({
      ...input, id: 'note-draft', recordRevision: (input.expectedRevision ?? 0) + 1,
      sourceMessageIds: [], agentSelections: input.agentSelections ?? [],
      tokens: input.tokens.map((token) => ({ ...token, id: token.entityId })), updatedAt: conversation.updatedAt
    }));
    vi.mocked(hostOps.stageTaskAttachmentBatch).mockResolvedValue({
      id: 'file-draft', attachments: [], createdAt: conversation.createdAt, updatedAt: conversation.updatedAt
    });
    vi.mocked(hostOps.sendDiscourseMessage).mockImplementation(async (input) => {
      messages.push({
        id: `message-${messages.length + 1}`, conversationId: conversation.id, ordinal: messages.length + 1,
        clientMessageId: input.clientMessageId, author: { kind: 'USER' }, status: 'VISIBLE',
        body: input.body, createdAt: conversation.createdAt, sourceMessageIds: []
      });
      if (messages.length === 1) throw new Error('Reply was lost after acceptance');
      return { message: messages.at(-1)!, jobs: [] };
    });
    render(<DiscourseWorkspace onNotify={vi.fn()} onError={vi.fn()} />);
    const input = await screen.findByRole('combobox', { name: 'Message' });
    await waitFor(() => expect(input).toHaveProperty('disabled', false));
    fireEvent.change(input, { target: { value: 'Keep these notes.' } });
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('notes').buffer });
    fireEvent.paste(input, { clipboardData: { getData: () => '', items: [{ kind: 'file', getAsFile: () => file }] } });
    await screen.findByRole('button', { name: 'Remove notes.txt' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Post note' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Post note' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('value', ''));
    expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull();
    expect(messages).toHaveLength(1);
    fireEvent.change(screen.getByRole('combobox', { name: 'Message' }), { target: { value: 'A separate note.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post note' }));
    await waitFor(() => expect(messages).toHaveLength(2));
    expect(hostOps.sendDiscourseMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      body: 'A separate note.', attachmentDraftId: undefined
    }));
  });

  it('keeps the pending load when the user selects the already selected conversation', async () => {
    const conversation = {
      id: 'conversation', title: 'A pending conversation', status: 'OPEN' as const,
      defaultPolicy: 'NONE' as const, participantIds: [], latestOrdinal: 0, readOrdinal: 0,
      recordRevision: 1, createdAt: '2026-09-13T10:00:00Z', updatedAt: '2026-09-13T10:00:00Z'
    };
    vi.mocked(hostOps.listDiscourseConversations).mockResolvedValue({
      conversations: [{ ...conversation, unreadCount: 0, needsAttention: false, activeWaveCount: 0 }]
    });
    vi.mocked(hostOps.getDiscourseMentionCatalog).mockResolvedValue({
      agents: [], tasks: [], repositories: [], runtimeCatalog: { defaultRuntimeId: 'codex', runtimes: [], models: [], refreshedAt: conversation.updatedAt },
      refreshedAt: conversation.updatedAt
    });
    let resolve!: (aggregate: DiscourseConversationAggregateRecord) => void;
    vi.mocked(hostOps.getDiscourseConversation).mockReturnValue(new Promise((done) => { resolve = done; }));
    const onError = vi.fn();
    render(<DiscourseWorkspace onNotify={vi.fn()} onError={onError} />);
    await waitFor(() => expect(statuses()).toContain('Loading'));
    fireEvent.click(screen.getAllByText('A pending conversation')[0]!);
    await act(async () => resolve({
      conversation, participants: [], participantRevisions: [], acceptedSends: [], contextLinks: [],
      contextRevisions: [], contextSnapshots: [], waves: [], jobs: [], drafts: [], latestEventSequence: 0
    }));
    await waitFor(() => expect(statuses()).not.toContain('Loading'));
    expect(hostOps.getDiscourseConversation).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    // Selecting it again must not clear the loaded transcript either.
    fireEvent.click(screen.getAllByText('A pending conversation')[0]!);
    expect(statuses()).not.toContain('Loading');
  });
});

describe('Discourse on a runner', () => {
  const at = '2026-11-06T10:00:00Z';
  const conversation = {
    id: 'runner-conversation', title: 'Why the totals drift', status: 'OPEN' as const, defaultPolicy: 'CHAT' as const,
    participantIds: [], latestOrdinal: 0, readOrdinal: 0, recordRevision: 1, createdAt: at, updatedAt: at
  };
  const summary: DiscourseConversationSummary = { ...conversation, unreadCount: 0, needsAttention: false, activeWaveCount: 0 };
  const aggregate = (): DiscourseConversationAggregateRecord => ({
    conversation, participants: [], participantRevisions: [], acceptedSends: [], contextLinks: [],
    contextRevisions: [], contextSnapshots: [], waves: [], jobs: [], drafts: [], latestEventSequence: 0
  });

  /** A runner the hub reaches for the person, its Discourse answering as `ops` say, with one conversation of theirs that answers in Chat. */
  function runner(ops: Partial<Record<keyof RendererOperations, (...args: never[]) => Promise<unknown>>> = {}) {
    const calls = {
      listDiscourseConversations: vi.fn(async () => ({ conversations: [summary] })),
      // As it crosses the hub: no runtime's state, the operator's own.
      getDiscourseMentionCatalog: vi.fn(async () => {
        const catalog = settingsCatalog();
        return { ...catalog, runtimeCatalog: { ...catalog.runtimeCatalog, runtimes: [], models: [] } };
      }),
      listDiscourseDrafts: vi.fn(async () => []),
      getDiscourseConversation: vi.fn(async () => aggregate()),
      listDiscourseMessages: vi.fn(async () => ({ messages: [] })),
      getDiscourseMessageByClientId: vi.fn(async () => null),
      saveDiscourseDraft: vi.fn(async (input: { body: string }) => ({
        id: 'draft-1', recordRevision: 1, conversationId: conversation.id, body: input.body, policy: 'CHAT', sourceMessageIds: [],
        tokens: [], agentSelections: [], updatedAt: at
      })),
      deleteDiscourseDraft: vi.fn(async () => undefined),
      previewDiscourseContext: vi.fn(async () => ({ fingerprint: 'context-1', expiresAt: at, references: [] })),
      sendDiscourseMessage: vi.fn(async () => ({ message: { id: 'message-1' }, jobs: [] }))
    };
    Object.assign(calls, ops);
    const host = testHost(calls as never, { facts: runnerFacts({ hostId: 'host_1', name: 'build-01' }) });
    return { host, calls };
  }
  const onError = vi.fn();
  const workspace = <DiscourseWorkspace onNotify={vi.fn()} onError={onError} />;
  const shown = (host: TestHost) => <HostContext.Provider value={host}>{workspace}</HostContext.Provider>;
  /** The same runner as the hub's directory now says it is. */
  const as = (host: TestHost, state: 'ONLINE' | 'OFFLINE'): TestHost => ({ ...host, facts: { ...host.facts, presence: { state, lastSeenAt: null } } });
  const write = async (text: string) => {
    const input = await screen.findByRole('combobox', { name: 'Message' });
    await waitFor(() => expect(input).toHaveProperty('disabled', false));
    fireEvent.change(input, { target: { value: text } });
  };

  beforeEach(() => onError.mockReset());

  it('offers no model choice and no files, and names each agent alone where the runner chooses its model', async () => {
    const { host, calls } = runner();
    renderPlain(shown(host));
    await write('Why do the totals drift?');
    // The runner runs its task runtime at its operator's default model: no picker, only the peer.
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation settings' }));
    const settings = screen.getByRole('region', { name: 'Agent settings' });
    expect(within(settings).queryByRole('button', { name: /provider and model/ })).toBeNull();
    expect(within(settings).getByRole('button', { name: 'Add peer' })).toBeTruthy();
    // It takes no files: no add control, and a pasted file is no attachment.
    expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();

    const send = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(send).toHaveProperty('disabled', false));
    fireEvent.click(send);
    await waitFor(() => expect(calls.sendDiscourseMessage).toHaveBeenCalledOnce());
    // A selection that names a runtime or a model, which the catalog resolves on This computer, the runner refuses.
    expect(calls.sendDiscourseMessage).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: conversation.id, body: 'Why do the totals drift?', agents: [{ agentProfileId: 'builtin.lead' }], attachmentDraftId: undefined
    }));
    for (const [saved] of calls.saveDiscourseDraft.mock.calls as unknown as [{ agentSelections: unknown[] }][]) {
      expect(saved.agentSelections).toEqual([{ agentProfileId: 'builtin.lead' }]);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([
    ['BUSY', 'The runner is answering others, or yours is still running. Try again shortly.'],
    ['LIMIT_REACHED', 'You reached a limit on messages on this runner.'],
    ['NOT_AUTHORIZED', 'That conversation is not yours.']
  ])('says why the runner refused a message (%s) in the words for sending it', async (code, words) => {
    const { host } = runner({
      sendDiscourseMessage: vi.fn(async () => { throw new HostRequestError('The runner refused it.', code, false, 429); })
    });
    renderPlain(shown(host));
    await write('Again, please.');
    const send = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(send).toHaveProperty('disabled', false));
    fireEvent.click(send);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(undefined, words));
    // The words stay in the composer, to send again.
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('value', 'Again, please.');
  });

  /** This computer beside the runner, as the Discourse page offers both. */
  const places: DiscoursePlaces = {
    others: [], open: vi.fn(), startNew: vi.fn(),
    options: [{ hostId: 'local', name: 'This computer', local: true }, { hostId: 'host_1', name: 'build-01' }]
  };
  const draft = (overrides: Record<string, unknown>) => ({
    recordRevision: 3, policy: 'CHAT', sourceMessageIds: [], tokens: [], agentSelections: [{ agentProfileId: 'builtin.lead' }], updatedAt: at, ...overrides
  });
  const autosaved = () => new Promise((resolve) => setTimeout(resolve, 700));

  // A draft saved before the runner's are read would be a second row beside the one the runner keeps, toward
  // the person's cap there.
  it('saves no draft before the host\'s are read, then keeps the one it holds for the conversation another host\'s row opened', async () => {
    let release: (drafts: unknown[]) => void = () => undefined;
    const { host, calls } = runner({ listDiscourseDrafts: vi.fn(() => new Promise<unknown[]>((resolve) => { release = resolve; })) });
    renderPlain(<HostContext.Provider value={host}>
      <DiscourseWorkspace onNotify={vi.fn()} onError={onError} places={places} entry={{ conversationId: conversation.id }} />
    </HostContext.Provider>);
    await waitFor(() => expect(calls.getDiscourseConversation).toHaveBeenCalled());
    await autosaved();
    expect(calls.saveDiscourseDraft).not.toHaveBeenCalled();

    await act(async () => release([draft({ id: 'kept-draft', conversationId: conversation.id, body: 'My earlier words' })]));
    const input = await screen.findByRole('combobox', { name: 'Message' });
    await waitFor(() => expect(input).toHaveProperty('value', 'My earlier words'));
    await waitFor(() => expect(input).toHaveProperty('disabled', false));
    fireEvent.change(input, { target: { value: 'My earlier words, and more.' } });
    await waitFor(() => expect(calls.saveDiscourseDraft).toHaveBeenCalled());
    expect(calls.saveDiscourseDraft.mock.calls[0]![0]).toMatchObject({ draftId: 'kept-draft', expectedRevision: 3, body: 'My earlier words, and more.' });
  });

  it('keeps no draft of a composer with nothing written in it', async () => {
    const { host, calls } = runner();
    renderPlain(shown(host));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', false));
    await autosaved();
    expect(calls.saveDiscourseDraft).not.toHaveBeenCalled();
  });

  it('joins the words carried from another host to the new conversation\'s draft kept here, losing neither', async () => {
    const { host, calls } = runner({
      listDiscourseDrafts: vi.fn(async () => [draft({ id: 'kept-new', policy: 'NONE', agentSelections: [], body: 'Check the coupon first.' })])
    });
    renderPlain(<HostContext.Provider value={host}>
      <DiscourseWorkspace onNotify={vi.fn()} onError={onError} places={places} entry={{ text: 'Is the tax rounded twice?' }} />
    </HostContext.Provider>);
    const joined = 'Check the coupon first.\n\nIs the tax rounded twice?';
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('value', joined));
    await waitFor(() => expect(calls.saveDiscourseDraft).toHaveBeenCalled());
    expect(calls.saveDiscourseDraft.mock.calls[0]![0]).toMatchObject({ draftId: 'kept-new', body: joined });
  });

  it('holds its steps in place while the runner is away, and reads the conversation again once it is back and after the link reconnects', async () => {
    const { host, calls } = runner();
    const view = renderPlain(shown(host));
    await write('Hold on.');
    await waitFor(() => expect(calls.getDiscourseConversation).toHaveBeenCalledOnce());

    view.rerender(shown(as(host, 'OFFLINE')));
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toHaveProperty('disabled', true);
    expect(document.getElementById(send.getAttribute('aria-describedby')!)?.textContent).toBe('build-01 has not connected yet');
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', true);
    // Its words wait with it.
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('value', 'Hold on.');

    // Back: nothing was replayed while it was away, so the page reads it again.
    view.rerender(shown(as(host, 'ONLINE')));
    await waitFor(() => expect(calls.getDiscourseConversation).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveProperty('disabled', false));
    const listed = calls.listDiscourseConversations.mock.calls.length;
    act(() => host.emit(RECONNECTED));
    await waitFor(() => expect(calls.getDiscourseConversation).toHaveBeenCalledTimes(3));
    expect(calls.listDiscourseConversations.mock.calls.length).toBeGreaterThan(listed);
    // A change the hub relays names the conversation by its routing key alone.
    act(() => host.emit({ type: 'discourse.message.appended', scope: { kind: 'APP' }, taskId: `discourse:${conversation.id}`, payload: null, at }));
    await waitFor(() => expect(calls.getDiscourseConversation).toHaveBeenCalledTimes(4));
    expect(onError).not.toHaveBeenCalled();
  });
});

function settingsCatalog(): DiscourseMentionCatalogSnapshot {
  const model = { id: 'exact-model', runtimeId: 'codex', model: 'exact-model', displayName: 'Exact model',
    hidden: false, supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low', serviceTiers: [],
    inputModalities: ['text' as const], isDefault: true };
  const runtimeCatalog = { defaultRuntimeId: 'codex', refreshedAt: '2026-09-13T10:00:00Z', models: [model],
    runtimes: [{ preflight: { runtime: CODEX_RUNTIME_DESCRIPTOR, readiness: createRuntimeReadiness('READY', 'Ready'), capabilities: codexCapabilities() }, models: [model], refreshedAt: '2026-09-13T10:00:00Z' }] };
  return { agents: new AgentProfileCatalog().list(runtimeCatalog).profiles, runtimeCatalog, tasks: [], repositories: [], refreshedAt: runtimeCatalog.refreshedAt };
}
