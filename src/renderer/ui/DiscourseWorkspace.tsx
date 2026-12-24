import { catalogOnActiveSources } from '../model/connections';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { ArrowDown, X } from 'lucide-react';
import { SendControl } from './SendControl';
import type {
  ConversationContextReferenceSnapshot,
  DiscourseConversationAggregateRecord,
  DiscourseConversationSummary,
  DiscourseContextPreview,
  DiscourseDraftRecord,
  DiscourseDefaultPolicy,
  DiscourseDefaults,
  DiscourseAgentSelectionInput,
  BuiltInAgentProfileId,
  DiscourseMessageRecord,
  DiscourseMentionCatalogSnapshot
} from '../../shared/discourse';
import { listDiscourseConversationSnapshot } from '../api/discoursePaging';
import { isHostReconnected } from '../api/hostTransports';
import {
  composerTokensFromDraft,
  canDeleteAbandonedDiscourseShell,
  currentPinnedContext,
  defaultDiscourseAgentSelection,
  discourseClientMessageWasPersisted,
  discourseConversationActionsDisabled,
  discourseDraftsAlreadySent,
  discourseAcceptedSendForClientMessage,
  discourseMentionCandidates,
  discourseResponseReadiness,
  discourseWorkspaceLayout,
  draftTokensFromComposer,
  discourseAgentSelectionFromCurrentRevision,
  discoursePendingSendFingerprint,
  eligibleDiscourseRuntimeCatalog,
  findReplyTarget,
  interruptedDiscourseAcceptedSends,
  isNearScrollBottom,
  messageAuthorLabel,
  messageContext,
  recoverPendingDiscourseCreateForReplacement,
  retainedDiscourseComposerTokensAfterSend,
  shouldShowNewResponses,
  visibleDiscourseResponseWavePlacements,
  visibleConversationSummaries
} from '../model/discourse';
import type { DiscourseComposerMentionState } from '../model/discourseMentions';
import { createDiscourseComposerMentionState } from '../model/discourseMentions';
import { DiscourseDraftAutosaveCoordinator } from '../model/discourseDraftAutosave';
import {
  discourseEventConversation,
  discourseHeld,
  discourseHostOffer,
  carriedDraftText,
  placedConversations,
  type DiscourseEntry,
  type DiscoursePlaces
} from '../model/discourseHosts';
import {
  dedupeDiscourseContextSelections,
  dedupeDiscourseMessages,
  deriveDiscourseConversationTitle,
  discoursePendingConversationFingerprint
} from '../model/discourseSend';
import { ActionMenu } from './ActionMenu';
import { Tooltip } from './Tooltip';
import { DiscourseAgentSettings, type DiscourseConnections } from './DiscourseAgentSettings';
import { DiscourseConversationRail } from './DiscourseConversationRail';
import { DiscourseMessage } from './DiscourseMessage';
import { DiscourseMentionInput } from './DiscourseMentionInput';
import { DiscourseComposer } from './DiscourseComposer';
import type { TaskAttachmentController } from './useTaskAttachments';
import { DiscourseModeMenu } from './DiscourseModeMenu';
import { DiscourseResponseGroup } from './DiscourseResponseGroup';
import { messageModelName } from '../model/messageIdentity';
import {
  DiscourseContextPreviewIcon,
  DiscourseMoreIcon,
  DiscoursePanelRightIcon,
  DiscoursePinIcon as PinIcon
} from './DiscourseIcons';
import { PanelIcon } from './AppNavigation';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ContextPreview,
  ContextReference,
  InspectorSidebar,
  InspectorSection
} from './DiscourseOverlays';
import { DisclosureChevron } from './DisclosureChevron';
import { useDialogFocusBoundary } from './dialogFocus';
import { PanelResizeHandle } from './PanelResizeHandle';
import { useHost } from './hostContext';
import { discourseRefusalWords, namedDiscourseRefusals } from './discourseCalls';
import { DiscoursePlaceChoice } from './DiscoursePlaceChoice';
import { StackedLabel } from './StackedLabel';
import { usePending } from './pending';
import {
  focusedPanelWidth,
  persistFocusedPanelWidth
} from '../model/workspaceLayout';
import { Presence } from './presence';
import { Pending } from './pending';
import { ComposerSkeleton, ConversationSkeleton, Skeleton } from './Skeleton';

interface DiscourseWorkspaceProps {
  defaults?: DiscourseDefaults;
  onDefaultsChange?(defaults: DiscourseDefaults): Promise<void>;
  /** This computer's connections, by which its agents' pickers group models; none on a runner. */
  connections?: DiscourseConnections;
  historyCollapsed?: boolean;
  onHistoryCollapsedChange?(collapsed: boolean): void;
  onNotify(message: string, tone?: 'info' | 'success' | 'error'): void;
  onError(error: unknown, fallback: string): void;
  places?: DiscoursePlaces;
  entry?: DiscourseEntry;
  /** This host's conversations each time it reads them, for other hosts' rails. */
  onConversations?(conversations: DiscourseConversationSummary[]): void;
}

type ConfirmAction =
  | { type: 'delete-conversation' }
  | { type: 'delete-message'; message: DiscourseMessageRecord }
  | undefined;

interface DraftPersistenceInput {
  scope: ReturnType<DiscourseDraftAutosaveCoordinator['currentScope']>;
  conversationId?: string;
  snapshot: DiscourseComposerMentionState;
  policy: DiscourseDefaultPolicy;
  selections: DiscourseAgentSelectionInput[];
  replyToMessageId?: string;
  supersedesMessageId?: string;
  sourceMessageIds?: string[];
  pendingClientMessageId?: string;
  attachmentDraftId?: string | null;
  required?: boolean;
  quiet?: boolean;
}

interface PendingNewConversation {
  conversationId?: string;
  createFingerprint: string;
  clientOperationId: string;
  supersededConversationIds?: string[];
  createRequest: {
    title: string;
    defaultPolicy: DiscourseDefaultPolicy;
    agents: DiscourseAgentSelectionInput[];
  };
}

export function DiscourseWorkspace({
  defaults,
  onDefaultsChange,
  connections,
  historyCollapsed,
  onHistoryCollapsedChange,
  onNotify,
  onError,
  places,
  entry,
  onConversations
}: DiscourseWorkspaceProps) {
  const host = useHost();
  const { onEvent: onHostEvent, facts } = host;
  // What the host offers is what it is: a runner chooses the agents' model, takes no files and
  // lists names only; while it is away its steps wait in place.
  const offer = discourseHostOffer(facts);
  const held = discourseHeld(facts);
  // As last rendered: what a read that fails, or the runner coming back, compares with.
  const heldRef = useRef(held);
  const ops = useMemo(() => namedDiscourseRefusals(host.ops), [host.ops]);
  const entryRef = useRef(entry);
  const carriedTextRef = useRef<string | undefined>(entry && 'text' in entry ? entry.text : undefined);
  // Opened from another host's row or place: the page keeps its frame while this host is read, the
  // conversation, or the new one, already in place (DESIGN.md 6.3).
  const keepsFrameRef = useRef(Boolean(entry));
  const enteredConversationId = entry && 'conversationId' in entry ? entry.conversationId : undefined;
  const onConversationsRef = useRef(onConversations);
  onConversationsRef.current = onConversations;
  // Where several hosts offer Discourse, this one's rows as last listed stand until it is read.
  const [conversations, setConversations] = useState<DiscourseConversationSummary[]>(() => [...(places?.own ?? [])]);
  const severalRef = useRef(Boolean(places));
  severalRef.current = Boolean(places);
  const [aggregate, setAggregate] = useState<DiscourseConversationAggregateRecord>();
  const [messages, setMessages] = useState<DiscourseMessageRecord[]>([]);
  const [previousCursor, setPreviousCursor] = useState<string>();
  const [hostCatalog, setCatalog] = useState<DiscourseMentionCatalogSnapshot>();
  // Discourse's agents wait on their runtimes' active sources' own readiness, not on their own logins'.
  const catalog = useMemo(() => hostCatalog && (connections ? catalogOnActiveSources(hostCatalog, connections.list, connections.active, connections.catalogs) : hostCatalog),
    [hostCatalog, connections]);
  const [drafts, setDrafts] = useState<DiscourseDraftRecord[]>([]);
  const [durablySentDraftIds, setDurablySentDraftIds] = useState<Set<string>>(
    () => new Set()
  );
  const [selectedConversationId, setSelectedConversationId] = useState<string | undefined>(enteredConversationId);
  const [newConversation, setNewConversation] = useState(Boolean(entry && 'text' in entry));
  // The host's drafts have been read: until then the composer waits, so no draft is restored over what was written.
  const [draftsRead, setDraftsRead] = useState(false);
  const draftsReadRef = useRef(draftsRead);
  draftsReadRef.current = draftsRead;
  const [railQuery, setRailQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(!entry);
  const [workspaceLoadFailed, setWorkspaceLoadFailed] = useState(false);
  const [conversationLoadState, setConversationLoadState] = useState<
    { status: 'idle' | 'loading' | 'ready' | 'error'; detail?: string }
  >({ status: 'idle' });
  const [sending, setSending] = useState(false);
  const [composerVersion, setComposerVersion] = useState(0);
  const [composer, setComposer] = useState<DiscourseComposerMentionState>(() =>
    createDiscourseComposerMentionState()
  );
  const [agentSelectionOverrides, setAgentSelectionOverrides] = useState<
    Partial<Record<BuiltInAgentProfileId, DiscourseAgentSelectionInput>>
  >({});
  const [responsePolicy, setResponsePolicy] = useState<DiscourseDefaultPolicy>('NONE');
  const [replyTargetId, setReplyTargetId] = useState<string>();
  const [correctionTargetId, setCorrectionTargetId] = useState<string>();
  const [selectedSourceMessageIds, setSelectedSourceMessageIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<DiscourseContextPreview>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [acceptedSendActionId, setAcceptedSendActionId] = useState<string>();
  const acceptedSendPending = usePending(Boolean(acceptedSendActionId));
  // The conversation's settings open when the person opens them (or a peer is asked for).
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [historyWidth, setHistoryWidth] = useState(() =>
    focusedPanelWidth('discourse-history', 268, 220, 360)
  );
  const [inspectorWidth, setInspectorWidth] = useState(() =>
    focusedPanelWidth('discourse-inspector', 320, 280, 420)
  );
  const [railOpen, setRailOpen] = useState(false);
  const [compactLayout, setCompactLayout] = useState(true);
  const [collapseHistoryForInspector, setCollapseHistoryForInspector] = useState(true);
  const defaultsRef = useRef(defaults);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>();
  const [newResponses, setNewResponses] = useState(false);
  const [streamDrafts, setStreamDrafts] = useState<Record<string, string>>({});
  const transcriptRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const railSearchRef = useRef<HTMLInputElement>(null);
  const railReturnFocusRef = useRef<HTMLButtonElement>(null);
  const inspectorReturnFocusRef = useRef<HTMLButtonElement>(null);
  const previewButtonRef = useRef<HTMLButtonElement>(null);
  const messagesRef = useRef<DiscourseMessageRecord[]>([]);
  const draftsRef = useRef<DiscourseDraftRecord[]>([]);
  const draftAutosaveRef = useRef<DiscourseDraftAutosaveCoordinator | undefined>(undefined);
  draftAutosaveRef.current ??= new DiscourseDraftAutosaveCoordinator();
  const draftAutosave = draftAutosaveRef.current;
  const conversationLoadGeneration = useRef(0);
  const blockingConversationLoadRef = useRef(false);
  const workspaceLoadGeneration = useRef(0);
  const navigationGenerationRef = useRef(0);
  const selectedConversationIdRef = useRef<string | undefined>(enteredConversationId);
  const pendingNewConversationRef = useRef<PendingNewConversation | undefined>(undefined);
  const supersededConversationCleanupIdsRef = useRef<string[]>([]);
  const pendingConversationCleanupRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSendIdentityRef = useRef<{
    fingerprint: string;
    clientMessageId: string;
  } | undefined>(undefined);
  const draftSaveTimerRef = useRef<number | undefined>(undefined);
  const latestDraftPersistenceRef = useRef<DraftPersistenceInput | undefined>(undefined);
  const persistDraftRef = useRef<
    ((input: DraftPersistenceInput) => Promise<void>) | undefined
  >(undefined);
  const eventRefreshTimerRef = useRef<number | undefined>(undefined);
  const eventRefreshConversationIdsRef = useRef(new Set<string>());

  const effectiveHistoryCollapsed = (inspectorOpen && collapseHistoryForInspector) ||
    (historyCollapsed ?? (compactLayout ? !railOpen : false));
  const railModalOpen = compactLayout && !effectiveHistoryCollapsed;
  const setHistoryVisible = useCallback((visible: boolean) => {
    if (visible && collapseHistoryForInspector) setInspectorOpen(false);
    if (onHistoryCollapsedChange) {
      onHistoryCollapsedChange(!visible);
    } else {
      setRailOpen(visible);
    }
  }, [collapseHistoryForInspector, onHistoryCollapsedChange]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const update = (width: number) => {
      const layout = discourseWorkspaceLayout(width);
      setCompactLayout(layout.compact);
      setCollapseHistoryForInspector(layout.collapseHistoryForInspector);
    };
    const updateFromElement = () => update(workspace.getBoundingClientRect().width);
    updateFromElement();
    const observer = new ResizeObserver(updateFromElement);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [loading, workspaceLoadFailed]);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    workspace.style.setProperty('--discourse-history-width', `${historyWidth}px`);
    workspace.style.setProperty('--discourse-inspector-width', `${inspectorWidth}px`);
  }, [historyWidth, inspectorWidth]);

  useEffect(() => {
    if (!compactLayout && !onHistoryCollapsedChange) setRailOpen(false);
  }, [compactLayout, onHistoryCollapsedChange]);

  useDialogFocusBoundary({
    dialogRef: railRef,
    initialFocusRef: railSearchRef,
    fallbackReturnFocusRef: railReturnFocusRef,
    busy: false,
    onClose: () => setHistoryVisible(false),
    active: railModalOpen
  });

  // A runner's refusal says why in its operation's words; anything else, the step's own.
  const { wordsRefusals } = offer;
  const reportDiscourseError = useCallback((error: unknown, safeMessage: string) => {
    console.error(safeMessage, error);
    onError(undefined, (wordsRefusals ? discourseRefusalWords(error) : undefined) ?? safeMessage);
  }, [onError, wordsRefusals]);

  const refreshSummaries = useCallback(async () => {
    const next = await listDiscourseConversationSnapshot(ops);
    setConversations(next);
    onConversationsRef.current?.(next);
    return next;
  }, []);

  const refreshDrafts = useCallback(async () => {
    const next = await ops.listDiscourseDrafts();
    draftsRef.current = next;
    setDrafts(next);
    return next;
  }, []);

  const loadConversation = useCallback(async (
    conversationId: string,
    preserveScroll = false,
    mode: 'blocking' | 'background' = 'blocking'
  ) => {
    const loadGeneration = ++conversationLoadGeneration.current;
    if (mode === 'blocking') {
      blockingConversationLoadRef.current = true;
      setConversationLoadState({ status: 'loading' });
    }
    const container = transcriptRef.current;
    const wasNearBottom = container
      ? isNearScrollBottom(container)
      : true;
    const previousLatestOrdinal = messagesRef.current.at(-1)?.ordinal ?? 0;
    try {
      const [nextAggregate, page] = await Promise.all([
        ops.getDiscourseConversation({ conversationId }),
        ops.listDiscourseMessages({ conversationId, limit: 100 })
      ]);
      const conversationDrafts = draftsRef.current.filter(
        (draft) =>
          draft.conversationId === conversationId &&
          draft.pendingClientMessageId !== undefined
      );
      const lookupClientIds = new Set(
        conversationDrafts.flatMap((draft) =>
          draft.pendingClientMessageId ? [draft.pendingClientMessageId] : []
        )
      );
      const pendingClientMessageId = pendingSendIdentityRef.current?.clientMessageId;
      if (
        pendingClientMessageId &&
        !discourseClientMessageWasPersisted(nextAggregate, page.messages, pendingClientMessageId)
      ) {
        lookupClientIds.add(pendingClientMessageId);
      }
      const durableClientMessageIds = new Set(
        (await Promise.all(
          [...lookupClientIds].map((clientMessageId) =>
            ops.getDiscourseMessageByClientId({
              conversationId,
              clientMessageId
            })
          )
        )).flatMap((message) => message?.clientMessageId ? [message.clientMessageId] : [])
      );
      if (loadGeneration !== conversationLoadGeneration.current) return;
      setDurablySentDraftIds((current) => {
        const next = new Set(current);
        for (const draft of conversationDrafts) next.delete(draft.id);
        for (const draft of conversationDrafts) {
          if (
            draft.pendingClientMessageId &&
            durableClientMessageIds.has(draft.pendingClientMessageId)
          ) {
            next.add(draft.id);
          }
        }
        return next;
      });
      setAggregate(nextAggregate);
      if (
        pendingNewConversationRef.current?.conversationId === conversationId &&
        nextAggregate.conversation.latestOrdinal > 0
      ) {
        pendingNewConversationRef.current = undefined;
      }
      if (
        pendingClientMessageId &&
        (
          discourseClientMessageWasPersisted(
            nextAggregate,
            page.messages,
            pendingClientMessageId
          ) || durableClientMessageIds.has(pendingClientMessageId)
        ) &&
        pendingSendIdentityRef.current?.clientMessageId === pendingClientMessageId
      ) {
        pendingSendIdentityRef.current = undefined;
      }
      setConversationLoadState({ status: 'ready' });
      const activeJobIds = new Set(
        nextAggregate.jobs
          .filter((job) => job.status !== 'COMPLETED')
          .map((job) => job.id)
      );
      setStreamDrafts((current) => Object.fromEntries(
        Object.entries(current).filter(([jobId]) => activeJobIds.has(jobId))
      ));
      setMessages(page.messages);
      messagesRef.current = page.messages;
      setPreviousCursor(page.previousCursor);
      setNewResponses(
        shouldShowNewResponses({
          wasNearBottom,
          previousLatestOrdinal,
          nextLatestOrdinal: page.messages.at(-1)?.ordinal ?? 0
        })
      );
      if (
        nextAggregate.conversation.readOrdinal < nextAggregate.conversation.latestOrdinal
      ) {
        // Read acknowledgement is auxiliary. Fast provider updates can advance
        // the conversation revision between this snapshot and the mutation;
        // the next guarded load will reconcile it without replacing newer UI
        // state or surfacing a false conversation-load error.
        const read = await ops.setDiscourseConversationRead({
          conversationId,
          readOrdinal: nextAggregate.conversation.latestOrdinal,
          expectedRevision: nextAggregate.conversation.recordRevision,
          clientOperationId: crypto.randomUUID()
        }).catch(() => undefined);
        if (read && loadGeneration === conversationLoadGeneration.current) {
          setAggregate((current) => current ? { ...current, conversation: read } : current);
        }
      }
      if (loadGeneration !== conversationLoadGeneration.current) return;
      if (!preserveScroll && wasNearBottom) {
        requestAnimationFrame(() => scrollTranscriptToBottom(transcriptRef.current));
      }
    } catch (error) {
      if (loadGeneration === conversationLoadGeneration.current && mode === 'blocking') {
        setConversationLoadState({
          status: 'error',
          detail: (wordsRefusals ? discourseRefusalWords(error) : undefined) ??
            'The latest conversation state could not be loaded.'
        });
      }
      throw error;
    } finally {
      if (loadGeneration === conversationLoadGeneration.current && mode === 'blocking') {
        blockingConversationLoadRef.current = false;
      }
    }
  }, [wordsRefusals]);

  /**
   * Reads the host whole; resolves whether it was read. `again`: read after it could not be, where
   * other hosts' conversations and places stand beside it: the page keeps its frame, and what the
   * person chose meanwhile.
   */
  const loadWorkspace = useCallback(async (again = false): Promise<boolean> => {
    const generation = ++workspaceLoadGeneration.current;
    if (!keepsFrameRef.current && !again) setLoading(true);
    keepsFrameRef.current = false;
    setWorkspaceLoadFailed(false);
    try {
      const [summaries, nextCatalog] = await Promise.all([
        refreshSummaries(),
        ops.getDiscourseMentionCatalog(),
        refreshDrafts()
      ]);
      if (generation !== workspaceLoadGeneration.current) return false;
      setCatalog(nextCatalog);
      setDraftsRead(true);
      const wanted = entryRef.current;
      entryRef.current = undefined;
      if (wanted && 'conversationId' in wanted && summaries.some((conversation) => conversation.id === wanted.conversationId)) {
        selectedConversationIdRef.current = wanted.conversationId;
        setSelectedConversationId(wanted.conversationId);
        setNewConversation(false);
      } else if (wanted && 'text' in wanted) {
        carriedTextRef.current = wanted.text;
        selectedConversationIdRef.current = undefined;
        setSelectedConversationId(undefined);
        setNewConversation(true);
      } else if (again && (!selectedConversationIdRef.current ||
        summaries.some((conversation) => conversation.id === selectedConversationIdRef.current))) {
        // The conversation, or the new one, the person is on stays.
      } else if (summaries.length > 0) {
        const first = summaries.find((conversation) => conversation.status === 'OPEN') ?? summaries[0];
        selectedConversationIdRef.current = first?.id;
        setSelectedConversationId(first?.id);
        setNewConversation(false);
      } else {
        selectedConversationIdRef.current = undefined;
        setSelectedConversationId(undefined);
        setNewConversation(true);
      }
      return true;
    } catch (error) {
      if (generation === workspaceLoadGeneration.current) {
        setWorkspaceLoadFailed(true);
        // Beside other hosts the page stays usable: a new conversation's place, held, unless one
        // was opened here.
        if (severalRef.current && !selectedConversationIdRef.current) setNewConversation(true);
        // A runner that is away says so in place, and is read again when it is back.
        if (!heldRef.current) reportDiscourseError(error, 'Could not load Discourse.');
      }
      return false;
    } finally {
      if (generation === workspaceLoadGeneration.current) setLoading(false);
    }
  }, [refreshDrafts, refreshSummaries, reportDiscourseError]);

  useEffect(() => {
    void loadWorkspace();
    return () => {
      workspaceLoadGeneration.current += 1;
    };
  }, [loadWorkspace]);

  useEffect(() => {
    if (!selectedConversationId) {
      conversationLoadGeneration.current += 1;
      setAggregate(undefined);
      setMessages([]);
      messagesRef.current = [];
      setPreviousCursor(undefined);
      setSelectedSourceMessageIds([]);
      setConversationLoadState({ status: 'idle' });
      return;
    }
    void loadConversation(selectedConversationId).catch((error) => {
      // Away, the conversation says so in place.
      if (!heldRef.current) reportDiscourseError(error, 'Could not load the conversation.');
    });
    return () => {
      conversationLoadGeneration.current += 1;
    };
  }, [loadConversation, reportDiscourseError, selectedConversationId]);

  // Read again what may have changed unseen: after the host's link came back, which replays no
  // event, or once its runner is back; a page that never read it reads it whole.
  const rereadRef = useRef<() => void>(() => undefined);
  const readAgain = () => {
    const again = Boolean(places);
    void loadWorkspace(again).then((read) => {
      const activeConversationId = selectedConversationIdRef.current;
      // The conversation that stayed open, unread before, is read now.
      if (read && again && activeConversationId) {
        void loadConversation(activeConversationId).catch((error) => reportDiscourseError(error, 'Could not load the conversation.'));
      }
    });
  };
  rereadRef.current = () => {
    if (loading) return;
    if (workspaceLoadFailed) {
      readAgain();
      return;
    }
    void Promise.all([
      refreshSummaries(),
      ops.getDiscourseMentionCatalog().then(setCatalog)
    ]).catch((error) => reportDiscourseError(error, 'Could not refresh Discourse conversations.'));
    const activeConversationId = selectedConversationIdRef.current;
    if (activeConversationId) {
      void loadConversation(activeConversationId, true, 'background').catch((error) =>
        reportDiscourseError(error, 'Could not refresh the conversation.')
      );
    }
  };
  useEffect(() => {
    const wasHeld = heldRef.current;
    heldRef.current = held;
    if (wasHeld && !held) rereadRef.current();
  }, [held]);

  useEffect(() => {
    const unsubscribe = onHostEvent((event) => {
      if (isHostReconnected(event) && event.scope.kind === 'APP') {
        if (!heldRef.current) rereadRef.current();
        return;
      }
      if (event.type === 'runtime.updated') {
        void ops.getDiscourseMentionCatalog()
          .then(setCatalog)
          .catch((error) => reportDiscourseError(
            error,
            'Could not refresh agent availability.'
          ));
        return;
      }
      const eventConversationId = discourseEventConversation(event);
      if (!eventConversationId) return;
      if (event.type === 'discourse.delta') {
        if (eventConversationId !== selectedConversationIdRef.current) return;
        const payload = event.payload as {
          jobId?: string;
          publication?: { kind?: string; text?: string };
        };
        if (payload.jobId && typeof payload.publication?.text === 'string') {
          setStreamDrafts((current) => ({
            ...current,
            [payload.jobId!]: payload.publication!.kind === 'SNAPSHOT'
              ? payload.publication!.text!
              : `${current[payload.jobId!] ?? ''}${payload.publication!.text!}`
          }));
        }
        return;
      }
      eventRefreshConversationIdsRef.current.add(eventConversationId);
      if (eventRefreshTimerRef.current !== undefined) {
        window.clearTimeout(eventRefreshTimerRef.current);
      }
      const flushEventRefresh = () => {
        eventRefreshTimerRef.current = undefined;
        const activeConversationId = selectedConversationIdRef.current;
        const shouldRefreshActive = Boolean(
          activeConversationId &&
          eventRefreshConversationIdsRef.current.has(activeConversationId)
        );
        if (shouldRefreshActive && blockingConversationLoadRef.current) {
          eventRefreshTimerRef.current = window.setTimeout(flushEventRefresh, 75);
          return;
        }
        eventRefreshConversationIdsRef.current.clear();
        void refreshSummaries().catch((error) =>
          reportDiscourseError(error, 'Could not refresh Discourse conversations.')
        );
        if (activeConversationId && shouldRefreshActive) {
          void loadConversation(activeConversationId, true, 'background').catch((error) =>
            reportDiscourseError(error, 'Could not refresh the conversation.')
          );
        }
      };
      eventRefreshTimerRef.current = window.setTimeout(flushEventRefresh, 75);
    });
    return () => {
      unsubscribe();
      if (eventRefreshTimerRef.current !== undefined) {
        window.clearTimeout(eventRefreshTimerRef.current);
        eventRefreshTimerRef.current = undefined;
      }
      eventRefreshConversationIdsRef.current.clear();
    };
  }, [loadConversation, refreshSummaries, reportDiscourseError]);

  const activeDraft = useMemo(() => {
    if (selectedConversationId) {
      return drafts.find((draft) => draft.conversationId === selectedConversationId);
    }
    if (newConversation) return drafts.find((draft) => !draft.conversationId);
    return undefined;
  }, [drafts, newConversation, selectedConversationId]);
  const alreadySentDrafts = useMemo(
    () => {
      const visibleSentIds = new Set(
        aggregate
          ? discourseDraftsAlreadySent(aggregate, messages, drafts).map((draft) => draft.id)
          : []
      );
      return drafts.filter(
        (draft) => visibleSentIds.has(draft.id) || durablySentDraftIds.has(draft.id)
      );
    },
    [aggregate, drafts, durablySentDraftIds, messages]
  );
  const activeDraftAlreadySent = Boolean(
    activeDraft && alreadySentDrafts.some((draft) => draft.id === activeDraft.id)
  );

  useEffect(() => {
    draftAutosave.activate(selectedConversationId, activeDraft);
    setReplyTargetId(activeDraft?.replyToMessageId);
    setCorrectionTargetId(activeDraft?.supersedesMessageId);
    setSelectedSourceMessageIds(activeDraft?.sourceMessageIds ?? []);
    const savedDefaults = defaultsRef.current;
    // The words a new conversation brought from another host join, never replace, the unsent draft
    // this host kept for a new one.
    const carried = draftsRead && newConversation && !selectedConversationId ? carriedTextRef.current : undefined;
    if (draftsRead) carriedTextRef.current = undefined;
    const next = {
      ...createDiscourseComposerMentionState(carried ? carriedDraftText(activeDraft?.body ?? '', carried) : activeDraft?.body ?? ''),
      tokens: activeDraft ? composerTokensFromDraft(activeDraft.tokens).filter((token, index, tokens) => activeDraft.policy === 'CHAT' || token.kind !== 'AGENT' || tokens.findIndex((candidate) => candidate.kind === 'AGENT') === index) :
        !selectedConversationId && savedDefaults?.policy !== 'NONE'
          ? (savedDefaults?.responderProfileIds ?? []).slice(0, 1).map((id) => ({
              key: `AGENT:${id}`, kind: 'AGENT' as const, entityId: id,
              labelSnapshot: catalog?.agents.find((entry) => entry.profile.id === id)?.profile.displayName ?? id,
              available: catalog?.agents.some((entry) => entry.profile.id === id && entry.availability === 'AVAILABLE') ?? false
            }))
          : []
    };
    const defaultPolicy = activeDraft?.policy ??
      conversations.find((conversation) => conversation.id === selectedConversationId)?.defaultPolicy ??
      savedDefaults?.policy ?? 'NONE';
    setResponsePolicy(defaultPolicy);
    setAgentSelectionOverrides(Object.fromEntries(
      (activeDraft?.agentSelections ?? (!selectedConversationId ? savedDefaults?.agents : undefined) ?? []).map((selection) => [
        selection.agentProfileId,
        selection
      ])
    ));
    setComposer(next);
    setComposerVersion((value) => value + 1);
  // Draft content is restored when navigation changes. Saving the first
  // revision must not remount the focused composer merely because it gained an id.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newConversation, selectedConversationId, draftsRead]);

  const savedMainId = aggregate?.participants[0]?.agentProfileId ?? defaultsRef.current?.responderProfileIds[0];
  const mainProfileId: BuiltInAgentProfileId = savedMainId && isBuiltInAgentProfileId(savedMainId) ? savedMainId : 'builtin.lead';

  useEffect(() => {
    if (alreadySentDrafts.length === 0) return;
    const acceptedDraftIds = new Set(alreadySentDrafts.map((draft) => draft.id));
    setDrafts((current) => {
      const next = current.filter((draft) => !acceptedDraftIds.has(draft.id));
      draftsRef.current = next;
      return next;
    });
    for (const draft of alreadySentDrafts) {
      void ops.deleteDiscourseDraft({
        draftId: draft.id,
        expectedRevision: draft.recordRevision
      }).catch((error) => {
        console.error('Could not remove a draft whose message was already accepted.', error);
      });
    }
    // A normal send can be observed by the event refresh before its handler has
    // removed the local draft. Only restore from a durable draft when no send
    // is currently completing; otherwise this would emit a false recovery and
    // reset the composer twice.
    if (!sending && activeDraft && acceptedDraftIds.has(activeDraft.id)) {
      const scope = draftAutosave.currentScope();
      if (scope) draftAutosave.clear(scope);
      if (draftSaveTimerRef.current !== undefined) {
        window.clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = undefined;
      }
      setReplyTargetId(undefined);
      setCorrectionTargetId(undefined);
      setSelectedSourceMessageIds([]);
      setComposer({
        ...createDiscourseComposerMentionState(),
        tokens: retainedDiscourseComposerTokensAfterSend(
          activeDraft.policy,
          composerTokensFromDraft(activeDraft.tokens),
          mainProfileId
        )
      });
      setAgentSelectionOverrides({});
      setResponsePolicy(activeDraft.policy);
      setComposerVersion((value) => value + 1);
      onNotify('Recovered the conversation without resending its saved message.', 'info');
    }
  }, [activeDraft, alreadySentDrafts, draftAutosave, mainProfileId, onNotify, sending]);

  const selectedAgentProfileIds = composer.tokens
    .filter((token) => token.kind === 'AGENT')
    .map((token) => token.entityId)
    .filter(isBuiltInAgentProfileId);
  const peerProfileId: BuiltInAgentProfileId = mainProfileId === 'builtin.skeptic' ? 'builtin.lead' : 'builtin.skeptic';
  const peerEnabled = defaultsRef.current?.responderProfileIds.includes(peerProfileId) ?? false;
  const configuredProfileIds: BuiltInAgentProfileId[] = [mainProfileId, ...(peerEnabled ? [peerProfileId] : [])];
  const activeAgentProfileIds: BuiltInAgentProfileId[] = responsePolicy === 'NONE' ? []
    : selectedAgentProfileIds.length ? selectedAgentProfileIds.slice(0, 2) : [mainProfileId];
  // Where the host chooses, an agent is named alone: the runner refuses a selection that names a model.
  const agentSelection = (agentProfileId: BuiltInAgentProfileId): DiscourseAgentSelectionInput => !offer.choosesModels
    ? { agentProfileId } : agentSelectionOverrides[agentProfileId] ??
    defaultsRef.current?.agents.find((selection) => selection.agentProfileId === agentProfileId) ??
    (catalog
      ? discourseAgentSelectionFromCurrentRevision(aggregate, catalog, agentProfileId) ??
        defaultDiscourseAgentSelection(catalog, agentProfileId)
      : { agentProfileId });
  const activeAgentSelections = activeAgentProfileIds.map(agentSelection);
  const draftAgentSelections = [...new Set([...configuredProfileIds, ...activeAgentProfileIds])].map(agentSelection).map((selection) =>
    selection.runtimeId && selection.modelId
      ? selection
      : { agentProfileId: selection.agentProfileId }
  );

  const persistDraft = useCallback((input: DraftPersistenceInput) => {
    // Until the host's drafts are read nothing is saved: a save then would start another draft beside
    // the one it keeps (a row toward a runner's cap).
    if (!input.scope || !draftsReadRef.current) {
      return input.required
        ? Promise.reject(new Error('The message draft is not ready to send.'))
        : Promise.resolve();
    }
    return draftAutosave.enqueue(input.scope, async (existing) => {
      // A new draft is saved only for something the person wrote or chose to send; the mode and the
      // agents every composer has are not a draft.
      if (
        !existing &&
        !input.snapshot.text &&
        !input.attachmentDraftId &&
        !input.snapshot.tokens.some((token) => token.kind !== 'AGENT') &&
        !input.replyToMessageId &&
        !input.supersedesMessageId &&
        (input.sourceMessageIds?.length ?? 0) === 0 &&
        !input.pendingClientMessageId
      ) return;
      const conversationId =
        input.conversationId ?? input.scope?.conversationId ?? existing?.conversationId;
      return ops.saveDiscourseDraft({
        ...(existing ? { draftId: existing.id, expectedRevision: existing.recordRevision } : {}),
        ...(conversationId ? { conversationId } : {}),
        body: input.snapshot.text,
        attachmentDraftId: input.attachmentDraftId === undefined ? existing?.attachmentDraftId : input.attachmentDraftId ?? undefined,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.supersedesMessageId
          ? { supersedesMessageId: input.supersedesMessageId }
          : {}),
        ...(input.sourceMessageIds?.length
          ? { sourceMessageIds: input.sourceMessageIds }
          : {}),
        policy: input.policy,
        agentSelections: input.selections,
        ...(input.pendingClientMessageId
          ? { pendingClientMessageId: input.pendingClientMessageId }
          : {}),
        tokens: draftTokensFromComposer(input.snapshot.tokens)
      });
    }).then(({ saved }) => {
      if (!saved || input.quiet) return;
      setDrafts((current) => {
        const next = [saved, ...current.filter((draft) => draft.id !== saved.id)];
        draftsRef.current = next;
        return next;
      });
    }).catch((error) => {
      if (input.required) throw error;
      if (!input.quiet) reportDiscourseError(error, 'Could not save the discourse draft.');
    });
  }, [draftAutosave, reportDiscourseError]);

  persistDraftRef.current = persistDraft;
  latestDraftPersistenceRef.current =
    (selectedConversationId || newConversation) && draftsRead
      ? {
          scope: draftAutosave.currentScope(),
          snapshot: composer,
          policy: responsePolicy,
          selections: draftAgentSelections,
          ...(pendingSendIdentityRef.current
            ? { pendingClientMessageId: pendingSendIdentityRef.current.clientMessageId }
            : {}),
          ...(replyTargetId ? { replyToMessageId: replyTargetId } : {}),
          ...(correctionTargetId ? { supersedesMessageId: correctionTargetId } : {}),
          ...(selectedSourceMessageIds.length > 0
            ? { sourceMessageIds: selectedSourceMessageIds }
            : {})
        }
      : undefined;

  useEffect(() => () => {
    if (draftSaveTimerRef.current !== undefined) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = undefined;
    }
    const latest = latestDraftPersistenceRef.current;
    if (latest) void persistDraftRef.current?.({ ...latest, quiet: true });
  }, []);

  useEffect(() => {
    if ((!selectedConversationId && !newConversation) || !draftsRead) return;
    const scope = draftAutosave.currentScope();
    if (!scope) return;
    const timer = window.setTimeout(() => {
      if (draftSaveTimerRef.current === timer) draftSaveTimerRef.current = undefined;
      const snapshot = composer;
      void persistDraft({
        scope,
        snapshot,
        policy: responsePolicy,
        selections: draftAgentSelections,
        ...(pendingSendIdentityRef.current
          ? { pendingClientMessageId: pendingSendIdentityRef.current.clientMessageId }
          : {}),
        ...(replyTargetId ? { replyToMessageId: replyTargetId } : {}),
        ...(correctionTargetId ? { supersedesMessageId: correctionTargetId } : {}),
        ...(selectedSourceMessageIds.length > 0
          ? { sourceMessageIds: selectedSourceMessageIds }
          : {})
      });
    }, 500);
    draftSaveTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftSaveTimerRef.current === timer) draftSaveTimerRef.current = undefined;
    };
  }, [agentSelectionOverrides, aggregate, catalog, composer, correctionTargetId, draftAutosave, draftsRead, newConversation, persistDraft, replyTargetId, responsePolicy, selectedConversationId, selectedSourceMessageIds]);

  // The main agent's runtime names the composer's agent chip; where the host chooses, its catalog may say which.
  const answeringRuntimeId = agentSelection(mainProfileId).runtimeId ??
    catalog?.agents.find((entry) => entry.profile.id === mainProfileId)?.resolvedSettings?.runtimeId;
  const answeringRuntime = catalog?.runtimeCatalog.runtimes.find((runtime) => runtime.preflight.runtime.id === answeringRuntimeId)?.preflight.runtime;
  const selectedAgentName = (profileId: BuiltInAgentProfileId, fallback = 'Agent') => {
    const selection = agentSelection(profileId);
    return messageModelName(selection.modelId, fallback, catalog?.runtimeCatalog.models, selection.runtimeId);
  };
  const candidates = catalog ? discourseMentionCandidates(catalog, activeDraft?.tokens, { details: offer.details })
    .filter((candidate) => candidate.kind !== 'AGENT' || configuredProfileIds.includes(candidate.id as BuiltInAgentProfileId))
    .map((candidate) => candidate.kind === 'AGENT' ? { ...candidate,
      label: selectedAgentName(candidate.id as BuiltInAgentProfileId, candidate.label) } : candidate) : [];
  const authorLabel = (message: DiscourseMessageRecord) => {
    const assignment = aggregate?.jobs.find((job) => job.id === message.jobId)?.assignment;
    return messageModelName(assignment?.model, messageAuthorLabel(message), catalog?.runtimeCatalog.models, assignment?.runtimeId);
  };
  const selectedSummary = conversations.find(
    (conversation) => conversation.id === selectedConversationId
  );
  const conversationPending = Boolean(
    selectedConversationId && !aggregate && conversationLoadState.status === 'loading'
  );
  const conversationLoadFailed = Boolean(
    selectedConversationId && !aggregate && conversationLoadState.status === 'error'
  );
  const conversationRefreshFailed = Boolean(
    selectedConversationId && aggregate && conversationLoadState.status === 'error'
  );
  const conversationRefreshing = Boolean(
    selectedConversationId && aggregate && conversationLoadState.status === 'loading'
  );
  const conversationUnavailable =
    conversationPending || conversationLoadFailed || conversationRefreshFailed ||
    conversationRefreshing;
  const replyTarget = replyTargetId
    ? messages.find((message) => message.id === replyTargetId)
    : undefined;
  const correctionTarget = correctionTargetId
    ? messages.find((message) => message.id === correctionTargetId)
    : undefined;
  const pinned = currentPinnedContext(aggregate);
  const responseWavePlacements = aggregate
    ? visibleDiscourseResponseWavePlacements(aggregate, messages)
    : [];
  const unanchoredResponseWave = responseWavePlacements.find(
    (placement) => !placement.afterMessageId
  )?.wave;
  const interruptedAcceptedSends = useMemo(
    () => interruptedDiscourseAcceptedSends(aggregate),
    [aggregate]
  );
  const responseDecisionPending = interruptedAcceptedSends.length > 0;
  const conversationActionsDisabled = discourseConversationActionsDisabled({
    aggregate,
    sending,
    responseDecisionPending
  });
  const conversationActionsDisabledReason =
    'Stop or finish the active response before archiving or deleting this conversation.';
  const activeWave = aggregate?.waves.find((wave) => wave.status !== 'SETTLED');
  const composerUnavailable =
    conversationUnavailable || responseDecisionPending || activeDraftAlreadySent || Boolean(held) || !draftsRead;
  const contextTokens = composer.tokens.filter((token) => token.kind !== 'AGENT');
  const availableAgentProfileIds = new Set(
    catalog?.agents
      .filter((entry) => entry.availability === 'AVAILABLE')
      .map((entry) => entry.profile.id) ?? []
  );
  const selectedAgentsReady = activeAgentProfileIds.every((profileId) =>
    availableAgentProfileIds.has(profileId)
  );
  const eligibleRuntimeCatalog = catalog
    ? eligibleDiscourseRuntimeCatalog(catalog)
    : undefined;
  const configuredAgentsReady = !offer.choosesModels || activeAgentSelections.every((selection) =>
    Boolean(
      selection.runtimeId &&
      selection.modelId &&
      eligibleRuntimeCatalog?.models.some(
        (model) =>
          model.runtimeId === selection.runtimeId && model.id === selection.modelId
      )
    )
  );
  const responseReadiness = discourseResponseReadiness({
    policy: responsePolicy,
    selectedAgentCount: activeAgentProfileIds.length,
    selectedAgentsReady,
    configuredAgentsReady
  });
  const safeResponseReady = responseReadiness.ready;
  const responseRequirement = responseReadiness.requirement;
  // The one reason sending waits, beside the actions: the runner away, or what the answer needs
  // (with the settings open, the agent field there states that itself).
  const sendingReason = held ?? (!safeResponseReady && responsePolicy !== 'NONE' && !inspectorOpen ? responseRequirement : undefined);

  const rememberDefaults = (
    policy: DiscourseDefaultPolicy,
    selections: DiscourseAgentSelectionInput[],
    responderProfileIds = configuredProfileIds
  ) => {
    const agents = new Map((defaultsRef.current?.agents ?? []).map((selection) => [selection.agentProfileId, selection]));
    for (const selection of selections) agents.set(selection.agentProfileId, selection);
    const next: DiscourseDefaults = {
      policy, agents: [...agents.values()],
      responderProfileIds
    };
    defaultsRef.current = next;
    void onDefaultsChange?.(next);
  };

  const updateComposer = (next: DiscourseComposerMentionState) => {
    const agentTokens = next.tokens.filter((token) => token.kind === 'AGENT');
    // A mention addresses one agent; a peer check is prepared explicitly on an answer.
    const nextTokens = agentTokens.length > 1 && selectedAgentProfileIds.length < 2
      ? [...next.tokens.filter((token) => token.kind !== 'AGENT'), agentTokens.at(-1)!] : next.tokens;
    setComposer({ ...next, tokens: nextTokens });
    if (agentTokens.length) setResponsePolicy('CHAT');
  };

  const changeResponsePolicy = (policy: DiscourseDefaultPolicy) => {
    rememberDefaults(policy, configuredProfileIds.map(agentSelection));
    setResponsePolicy(policy);
    setAgentRoster(policy === 'CHAT' ? [mainProfileId] : []);
  };

  const setAgentRoster = (profileIds: readonly BuiltInAgentProfileId[]) => {
    const agentTokens = profileIds.flatMap((profileId) => {
      const entry = catalog?.agents.find((candidate) => candidate.profile.id === profileId);
      if (!entry) return [];
      return [{
        key: `AGENT:${profileId}`,
        kind: 'AGENT' as const,
        entityId: profileId,
        labelSnapshot: entry.profile.displayName,
        available: entry.availability === 'AVAILABLE'
      }];
    });
    setComposer((current) => ({
      ...current,
      tokens: [...current.tokens.filter((token) => token.kind !== 'AGENT'), ...agentTokens]
    }));
    setComposerVersion((value) => value + 1);
  };

  const togglePeer = () => {
    const ids: BuiltInAgentProfileId[] = peerEnabled ? [mainProfileId] : [mainProfileId, peerProfileId];
    rememberDefaults(responsePolicy, ids.map(agentSelection), ids);
    if (peerEnabled) setAgentRoster([mainProfileId]);
    setAgentSelectionOverrides((current) => ({ ...current }));
  };

  const updateAgentSelection = (selection: DiscourseAgentSelectionInput) => {
    rememberDefaults(responsePolicy, [...activeAgentSelections.filter((current) => current.agentProfileId !== selection.agentProfileId), selection]);
    setAgentSelectionOverrides((current) => ({
      ...current,
      [selection.agentProfileId]: selection
    }));
  };

  const discoverAgentModels = async (runtimeId: string) => {
    await ops.discoverAgentRuntimeModels(runtimeId);
    setCatalog(await ops.getDiscourseMentionCatalog());
  };

  const prepareAgentFollowUp = (
    message: DiscourseMessageRecord,
    mode: 'AUTHOR' | 'OTHERS'
  ) => {
    if (message.author.kind !== 'AGENT' || !catalog || !aggregate) return;
    const author = message.author;
    const authorRevision = aggregate.participantRevisions.find(
      (revision) => revision.id === author.participantRevisionId
    );
    if (!authorRevision) return;
    const authorId = authorRevision.agentProfileId;
    if (!isBuiltInAgentProfileId(authorId)) return;
    const otherId = authorId === mainProfileId ? peerProfileId : mainProfileId;
    if (mode === 'OTHERS' && !peerEnabled) {
      rememberDefaults('CHAT', [agentSelection(mainProfileId), agentSelection(peerProfileId)], [mainProfileId, peerProfileId]);
      setInspectorOpen(true);
    }
    setReplyTargetId(message.id);
    setCorrectionTargetId(undefined);
    setResponsePolicy('CHAT');
    setAgentRoster(mode === 'AUTHOR' ? [authorId] : [authorId, otherId]);
    if (mode === 'OTHERS' && !composer.text.trim()) {
      setComposer((current) => ({ ...current, text: 'Check this answer. Address useful corrections, objections, or alternatives directly to its author.' }));
    }
    requestAnimationFrame(() => workspaceRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus());
  };


  const flushCurrentDraft = (
    pendingClientMessageId?: string,
    conversationId?: string,
    required = false
  ) => {
    if (draftSaveTimerRef.current !== undefined) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = undefined;
    }
    return persistDraft({
      scope: draftAutosave.currentScope(),
      ...(conversationId ? { conversationId } : {}),
      snapshot: composer,
      policy: responsePolicy,
      selections: draftAgentSelections,
      ...(pendingClientMessageId ? { pendingClientMessageId } : {}),
      ...(required ? { required: true } : {}),
      ...(replyTargetId ? { replyToMessageId: replyTargetId } : {}),
      ...(correctionTargetId ? { supersedesMessageId: correctionTargetId } : {}),
      ...(selectedSourceMessageIds.length > 0
        ? { sourceMessageIds: selectedSourceMessageIds }
        : {})
    });
  };

  const cleanupSupersededConversations = async (conversationIds: readonly string[]) => {
    const candidates = [...new Set([
      ...supersededConversationCleanupIdsRef.current,
      ...conversationIds
    ])];
    supersededConversationCleanupIdsRef.current = candidates;
    if (candidates.length === 0) return;
    let summaries: DiscourseConversationSummary[];
    let savedDrafts: DiscourseDraftRecord[];
    try {
      [summaries, savedDrafts] = await Promise.all([
        refreshSummaries(),
        ops.listDiscourseDrafts()
      ]);
    } catch (error) {
      console.error('Could not inspect superseded Discourse conversations.', error);
      return;
    }
    const remaining: string[] = [];
    for (const conversationId of candidates) {
      if (!summaries.some((summary) => summary.id === conversationId)) continue;
      try {
        const supersededAggregate = await ops.getDiscourseConversation({
          conversationId
        });
        if (!canDeleteAbandonedDiscourseShell({
          conversationId,
          latestOrdinal: supersededAggregate.conversation.latestOrdinal,
          drafts: savedDrafts
        })) continue;
        await ops.deleteDiscourseConversation({
          conversationId,
          expectedRevision: supersededAggregate.conversation.recordRevision,
          clientOperationId: crypto.randomUUID()
        });
      } catch (error) {
        remaining.push(conversationId);
        console.error('Could not clean up a superseded Discourse conversation.', error);
      }
    }
    supersededConversationCleanupIdsRef.current = remaining;
    await refreshSummaries().catch(() => undefined);
  };

  const abandonPendingNewConversation = async (draftFlush: Promise<void>) => {
    const pending = pendingNewConversationRef.current;
    if (!pending) return;
    pendingSendIdentityRef.current = undefined;
    try {
      await draftFlush;
    } catch (error) {
      if (pendingNewConversationRef.current === pending) {
        pendingNewConversationRef.current = undefined;
      }
      await refreshSummaries().catch(() => undefined);
      reportDiscourseError(
        error,
        'The draft could not be saved, so its conversation was kept.'
      );
      return;
    }
    let conversationId = pending.conversationId;
    if (!conversationId) {
      try {
        const recovered = await ops.createDiscourseConversation({
          ...pending.createRequest,
          clientOperationId: pending.clientOperationId
        });
        conversationId = recovered.id;
      } catch (error) {
        reportDiscourseError(
          error,
          'Could not reconcile the empty conversation before leaving it.'
        );
        return;
      }
    }
    if (pendingNewConversationRef.current === pending) {
      pendingNewConversationRef.current = undefined;
    }
    await cleanupSupersededConversations(pending.supersededConversationIds ?? []);
    try {
      const [pendingAggregate, savedDrafts] = await Promise.all([
        ops.getDiscourseConversation({ conversationId }),
        ops.listDiscourseDrafts()
      ]);
      if (!canDeleteAbandonedDiscourseShell({
        conversationId,
        latestOrdinal: pendingAggregate.conversation.latestOrdinal,
        drafts: savedDrafts
      })) {
        await refreshSummaries();
        return;
      }
      await ops.deleteDiscourseConversation({
        conversationId,
        expectedRevision: pendingAggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      await refreshSummaries();
    } catch (error) {
      reportDiscourseError(error, 'Could not clean up the empty conversation.');
    }
  };

  /** What the composer holds is saved, and an empty conversation it made is cleared, before another opens. */
  const leaveCurrent = () => {
    const pendingShell = pendingNewConversationRef.current?.conversationId;
    const draftFlush = flushCurrentDraft(
      pendingSendIdentityRef.current?.clientMessageId,
      pendingShell,
      Boolean(pendingShell)
    );
    pendingConversationCleanupRef.current = pendingConversationCleanupRef.current.then(() =>
      pendingNewConversationRef.current
        ? abandonPendingNewConversation(draftFlush)
        : cleanupSupersededConversations([])
    );
    void pendingConversationCleanupRef.current;
    pendingSendIdentityRef.current = undefined;
    navigationGenerationRef.current += 1;
  };

  /** A row of another host's conversation: it opens on that host's page, once this one's composer is saved. */
  const openElsewhere = (hostId: string, conversationId: string) => {
    if (sending || !places) return;
    leaveCurrent();
    places.open(hostId, conversationId);
  };

  /** A new conversation on another host, with the words written here so far. */
  const startNewElsewhere = (hostId: string) => {
    if (sending || !places) return;
    const text = composer.text;
    leaveCurrent();
    places.startNew(hostId, text);
  };

  const selectConversation = (conversationId: string) => {
    if (sending) return;
    if (selectedConversationIdRef.current === conversationId) {
      setRailOpen(false);
      return;
    }
    leaveCurrent();
    conversationLoadGeneration.current += 1;
    selectedConversationIdRef.current = conversationId;
    setNewConversation(false);
    setSelectedConversationId(conversationId);
    setAggregate(undefined);
    setMessages([]);
    messagesRef.current = [];
    setPreviousCursor(undefined);
    setConversationLoadState({ status: 'loading' });
    setPreview(undefined);
    setNewResponses(false);
    setRailOpen(false);
  };

  const startNewConversation = () => {
    if (sending) return;
    leaveCurrent();
    conversationLoadGeneration.current += 1;
    selectedConversationIdRef.current = undefined;
    setSelectedConversationId(undefined);
    setNewConversation(true);
    setAggregate(undefined);
    setMessages([]);
    messagesRef.current = [];
    setPreview(undefined);
    setRailOpen(false);
  };

  const send = async (state: DiscourseComposerMentionState, files: TaskAttachmentController) => {
    const body = state.text.trim();
    if (!body || sending || activeWave || files.busy || files.hasErrors || files.modelError || files.interactionBlocked) return;
    const sendGeneration = navigationGenerationRef.current;
    const draftScope = draftAutosave.currentScope();
    const sentPolicy = responsePolicy;
    const sentSelections = activeAgentSelections.map((selection) => ({ ...selection }));
    const retainedComposerTokens = retainedDiscourseComposerTokensAfterSend(sentPolicy, state.tokens, mainProfileId);
    const sentReplyTargetId = replyTargetId;
    const sentCorrectionTargetId = correctionTargetId;
    const sentSourceMessageIds = [...selectedSourceMessageIds];
    if (!responseReadiness.ready) {
      onNotify(responseReadiness.requirement, 'info');
      return;
    }
    rememberDefaults(sentPolicy, sentSelections);
    const messageContext = state.tokens.flatMap((token) =>
      token.kind === 'AGENT'
        ? []
        : [{ entityKind: token.kind, entityId: token.entityId }]
    );
    const sendFingerprint = discoursePendingSendFingerprint({
      body,
      attachmentRevision: files.contentRevision,
      ...(sentReplyTargetId ? { replyToMessageId: sentReplyTargetId } : {}),
      ...(sentCorrectionTargetId ? { supersedesMessageId: sentCorrectionTargetId } : {}),
      sourceMessageIds: sentSourceMessageIds,
      context: messageContext,
      policy: sentPolicy,
      agents: sentSelections
    });
    if (pendingSendIdentityRef.current?.fingerprint !== sendFingerprint) {
      pendingSendIdentityRef.current = {
        fingerprint: sendFingerprint,
        clientMessageId: crypto.randomUUID()
      };
    }
    const sendIdentity = pendingSendIdentityRef.current;
    if (!sendIdentity) return;
    let conversationId = selectedConversationId;
    let deliveryAttempted = false;
    let supersededConversationIds: string[] = [];
    setSending(true);
    try {
      const attachmentDraftId = await files.flushDraft();
      await pendingConversationCleanupRef.current;
      await cleanupSupersededConversations([]);
      const title = deriveDiscourseConversationTitle(body);
      const createFingerprint = discoursePendingConversationFingerprint(
        title,
        sentPolicy,
        sentSelections
      );
      let pending = pendingNewConversationRef.current;
      supersededConversationIds = [...(pending?.supersededConversationIds ?? [])];
      if (!conversationId && pending && pending.createFingerprint !== createFingerprint) {
        if (!pending.conversationId) {
          supersededConversationIds = await recoverPendingDiscourseCreateForReplacement({
            pending,
            replay: (request) => ops.createDiscourseConversation(request)
          });
          pendingNewConversationRef.current = undefined;
          pending = undefined;
        } else {
          const pendingAggregate = await ops.getDiscourseConversation({
            conversationId: pending.conversationId
          });
          if (pendingAggregate.conversation.latestOrdinal === 0) {
            supersededConversationIds = [...new Set([
              ...supersededConversationIds,
              pending.conversationId
            ])];
            if (pendingNewConversationRef.current?.conversationId === pending.conversationId) {
              pendingNewConversationRef.current = undefined;
            }
            pending = undefined;
          } else {
            conversationId = pending.conversationId;
          }
        }
      }
      conversationId ??= pending?.conversationId;
      if (!conversationId) {
        const clientOperationId = pending?.clientOperationId ?? crypto.randomUUID();
        const createRequest = {
          title,
          defaultPolicy: sentPolicy,
          agents: sentSelections
        };
        pendingNewConversationRef.current = {
          createFingerprint,
          clientOperationId,
          createRequest,
          ...(supersededConversationIds.length > 0
            ? { supersededConversationIds }
            : {})
        };
        const created = await ops.createDiscourseConversation({
          ...createRequest,
          clientOperationId
        });
        conversationId = created.id;
        pendingNewConversationRef.current = {
          conversationId: created.id,
          createFingerprint,
          clientOperationId,
          createRequest,
          ...(supersededConversationIds.length > 0
            ? { supersededConversationIds }
            : {})
        };
        void refreshSummaries().catch((error) =>
          reportDiscourseError(error, 'Could not refresh Discourse conversations.')
        );
      }
      await flushCurrentDraft(
        sendIdentity.clientMessageId,
        conversationId,
        true
      );
      await cleanupSupersededConversations(supersededConversationIds);
      const currentPending = pendingNewConversationRef.current;
      if (
        currentPending?.conversationId === conversationId &&
        currentPending.supersededConversationIds
      ) {
        pendingNewConversationRef.current = {
          conversationId: currentPending.conversationId,
          createFingerprint: currentPending.createFingerprint,
          clientOperationId: currentPending.clientOperationId,
          createRequest: currentPending.createRequest
        };
      }
      const contextPreview = sentPolicy !== 'NONE'
        ? await ops.previewDiscourseContext({
            conversationId,
            messageContext
          })
        : undefined;
      deliveryAttempted = true;
      await ops.sendDiscourseMessage({
        conversationId,
        body,
        attachmentDraftId,
        ...(sentReplyTargetId ? { replyToMessageId: sentReplyTargetId } : {}),
        ...(sentCorrectionTargetId ? { supersedesMessageId: sentCorrectionTargetId } : {}),
        ...(sentSourceMessageIds.length > 0
          ? { sourceMessageIds: sentSourceMessageIds }
          : {}),
        context: messageContext,
        clientMessageId: sendIdentity.clientMessageId,
        policy: sentPolicy,
        agents: sentSelections,
        ...(contextPreview ? { previewFingerprint: contextPreview.fingerprint } : {})
      });
      await files.finishAdoption();
      const savedDraft = draftScope ? draftAutosave.draftFor(draftScope) : undefined;
      if (savedDraft) {
        await ops.deleteDiscourseDraft({
          draftId: savedDraft.id,
          expectedRevision: savedDraft.recordRevision
        }).catch(() => undefined);
      }
      if (draftScope) draftAutosave.clear(draftScope);
      if (pendingNewConversationRef.current?.conversationId === conversationId) {
        pendingNewConversationRef.current = undefined;
      }
      if (pendingSendIdentityRef.current?.clientMessageId === sendIdentity.clientMessageId) {
        pendingSendIdentityRef.current = undefined;
      }
      const isCurrent = sendGeneration === navigationGenerationRef.current;
      if (isCurrent) {
        const wasNewConversation = !selectedConversationId;
        setDrafts((current) => {
          const next = current.filter((draft) => draft.id !== savedDraft?.id);
          draftsRef.current = next;
          return next;
        });
        setReplyTargetId(undefined);
        setCorrectionTargetId(undefined);
        setSelectedSourceMessageIds([]);
        setComposer({ ...createDiscourseComposerMentionState(), tokens: retainedComposerTokens });
        setAgentSelectionOverrides({});
        setComposerVersion((value) => value + 1);
        setResponsePolicy(sentPolicy);
        if (wasNewConversation) {
          selectedConversationIdRef.current = conversationId;
          setSelectedConversationId(conversationId);
          setNewConversation(false);
        }
        const refreshResults = await Promise.allSettled([
          refreshSummaries(),
          wasNewConversation
            ? Promise.resolve()
            : loadConversation(conversationId)
        ]);
        const refreshFailure = refreshResults.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected'
        );
        if (refreshFailure) {
          reportDiscourseError(
            refreshFailure.reason,
            'The message was sent, but the conversation could not fully refresh.'
          );
        }
      } else {
        void refreshSummaries().catch((error) =>
          reportDiscourseError(error, 'Could not refresh Discourse conversations.')
        );
      }
    } catch (error) {
      if (conversationId && deliveryAttempted) {
        try {
          const recovered = await ops.getDiscourseConversation({ conversationId });
          const accepted = discourseAcceptedSendForClientMessage(
            recovered,
            sendIdentity.clientMessageId
          );
          const recoveredMessages = accepted
            ? []
            : (await ops.listDiscourseMessages({
                conversationId,
                limit: 100
              })).messages;
          if (discourseClientMessageWasPersisted(
            recovered,
            recoveredMessages,
            sendIdentity.clientMessageId
          )) {
            console.error('Discourse delivery failed after the message was persisted.', error);
            await files.finishAdoption();
            const savedDraft = draftScope ? draftAutosave.draftFor(draftScope) : undefined;
            if (savedDraft) {
              await ops.deleteDiscourseDraft({
                draftId: savedDraft.id,
                expectedRevision: savedDraft.recordRevision
              }).catch(() => undefined);
            }
            if (draftScope) draftAutosave.clear(draftScope);
            if (pendingNewConversationRef.current?.conversationId === conversationId) {
              pendingNewConversationRef.current = undefined;
            }
            if (pendingSendIdentityRef.current?.clientMessageId === sendIdentity.clientMessageId) {
              pendingSendIdentityRef.current = undefined;
            }
            if (sendGeneration === navigationGenerationRef.current) {
              setDrafts((current) => {
                const next = current.filter((draft) => draft.id !== savedDraft?.id);
                draftsRef.current = next;
                return next;
              });
              setReplyTargetId(undefined);
              setCorrectionTargetId(undefined);
              setSelectedSourceMessageIds([]);
              setComposer({
                ...createDiscourseComposerMentionState(),
                tokens: retainedComposerTokens
              });
              setAgentSelectionOverrides({});
              setComposerVersion((value) => value + 1);
              setResponsePolicy(sentPolicy);
              selectedConversationIdRef.current = conversationId;
              setSelectedConversationId(conversationId);
              setNewConversation(false);
              setAggregate(recovered);
              const refreshResults = await Promise.allSettled([
                refreshSummaries(),
                loadConversation(conversationId, true)
              ]);
              const refreshFailure = refreshResults.find(
                (result): result is PromiseRejectedResult => result.status === 'rejected'
              );
              if (refreshFailure) {
                reportDiscourseError(
                  refreshFailure.reason,
                  'Your message was saved, but the conversation could not fully refresh.'
                );
              }
              if (!accepted) {
                onNotify('Message added.', 'success');
              } else {
                const responseWasPlanned = recovered.waves.some(
                  (wave) => wave.triggerMessageId === accepted.triggerMessageId
                );
                onNotify(
                  responseWasPlanned
                    ? 'Message saved and response queued.'
                    : 'Message saved. Choose Resume or Cancel for the interrupted response.',
                  responseWasPlanned ? 'success' : 'info'
                );
              }
            }
            return;
          }
        } catch (recoveryError) {
          console.error('Could not reconcile the Discourse send after failure.', recoveryError);
          if (sendGeneration === navigationGenerationRef.current) {
            selectedConversationIdRef.current = conversationId;
            setSelectedConversationId(conversationId);
            setNewConversation(false);
            setConversationLoadState({
              status: 'error',
              detail: 'Task Monki could not verify the latest conversation state.'
            });
          }
        }
      }
      reportDiscourseError(error, 'Could not send the message.');
    } finally {
      if (sendGeneration === navigationGenerationRef.current) setSending(false);
    }
  };

  const loadOlder = async () => {
    if (!selectedConversationId || !previousCursor || !transcriptRef.current) return;
    const container = transcriptRef.current;
    const beforeHeight = container.scrollHeight;
    try {
      const page = await ops.listDiscourseMessages({
        conversationId: selectedConversationId,
        beforeCursor: previousCursor,
        limit: 100
      });
      setMessages((current) => {
        const next = dedupeDiscourseMessages([...page.messages, ...current]);
        messagesRef.current = next;
        return next;
      });
      setPreviousCursor(page.previousCursor);
      requestAnimationFrame(() => {
        container.scrollTop += container.scrollHeight - beforeHeight;
      });
    } catch (error) {
      reportDiscourseError(error, 'Could not load older messages.');
    }
  };

  const resumeAcceptedSend = async (acceptedSendId: string) => {
    if (!aggregate || acceptedSendActionId) return;
    setAcceptedSendActionId(acceptedSendId);
    try {
      await ops.resumeDiscourseAcceptedSend({
        conversationId: aggregate.conversation.id,
        acceptedSendId
      });
      const results = await Promise.allSettled([
        refreshSummaries(),
        loadConversation(aggregate.conversation.id, true)
      ]);
      const failure = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );
      if (failure) {
        reportDiscourseError(failure.reason, 'The response resumed, but the conversation could not fully refresh.');
      }
    } catch (error) {
      reportDiscourseError(error, 'Could not resume the agent response.');
    } finally {
      setAcceptedSendActionId(undefined);
    }
  };

  const cancelAcceptedSend = async (acceptedSendId: string) => {
    if (!aggregate || acceptedSendActionId) return;
    setAcceptedSendActionId(acceptedSendId);
    try {
      const next = await ops.cancelDiscourseAcceptedSend({
        conversationId: aggregate.conversation.id,
        acceptedSendId,
        expectedConversationRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate(next);
      await refreshSummaries().catch((error) =>
        reportDiscourseError(error, 'The response was canceled, but the conversation list could not refresh.')
      );
    } catch (error) {
      reportDiscourseError(error, 'Could not cancel the interrupted agent response.');
    } finally {
      setAcceptedSendActionId(undefined);
    }
  };

  const showPreview = async () => {
    setPreviewLoading(true);
    try {
      setPreview(await ops.previewDiscourseContext({
        ...(selectedConversationId ? { conversationId: selectedConversationId } : {}),
        messageContext: contextTokens.map((token) => ({
          entityKind: token.kind as 'TASK' | 'REPOSITORY',
          entityId: token.entityId
        }))
      }));
    } catch (error) {
      reportDiscourseError(error, 'Could not resolve the context preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const pinContext = async (entityKind: 'TASK' | 'REPOSITORY', entityId: string) => {
    if (!aggregate) return;
    const selections = dedupeDiscourseContextSelections([
      ...pinned.map((reference) => ({
        entityKind: reference.entityKind,
        entityId: reference.entityId
      })),
      { entityKind, entityId }
    ]);
    try {
      const next = await ops.setPinnedDiscourseContext({
        conversationId: aggregate.conversation.id,
        context: selections,
        expectedRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate(next);
      onNotify('Context pinned for future responses.', 'success');
    } catch (error) {
      reportDiscourseError(error, 'Could not pin context.');
    }
  };

  const unpinContext = async (reference: ConversationContextReferenceSnapshot) => {
    if (!aggregate) return;
    try {
      const next = await ops.setPinnedDiscourseContext({
        conversationId: aggregate.conversation.id,
        context: pinned
          .filter((candidate) => candidate.contextLinkId !== reference.contextLinkId)
          .map((candidate) => ({
            entityKind: candidate.entityKind,
            entityId: candidate.entityId
          })),
        expectedRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate(next);
    } catch (error) {
      reportDiscourseError(error, 'Could not remove pinned context.');
    }
  };

  const renameConversation = async () => {
    if (!aggregate || !renameValue.trim()) return;
    try {
      const conversation = await ops.renameDiscourseConversation({
        conversationId: aggregate.conversation.id,
        title: renameValue.trim(),
        expectedRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate((current) => current ? { ...current, conversation } : current);
      setRenameOpen(false);
      await refreshSummaries();
    } catch (error) {
      reportDiscourseError(error, 'Could not rename the conversation.');
    }
  };

  const setArchived = async (archived: boolean) => {
    if (!aggregate) return;
    try {
      const conversation = await ops.setDiscourseConversationArchived({
        conversationId: aggregate.conversation.id,
        archived,
        expectedRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate((current) => current ? { ...current, conversation } : current);
      await refreshSummaries();
      onNotify(archived ? 'Conversation archived.' : 'Conversation restored.', 'success');
    } catch (error) {
      reportDiscourseError(
        error,
        archived ? 'Could not archive the conversation.' : 'Could not restore the conversation.'
      );
    }
  };

  const deleteConversation = async () => {
    if (!aggregate) return;
    try {
      await ops.deleteDiscourseConversation({
        conversationId: aggregate.conversation.id,
        expectedRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      const remaining = await refreshSummaries();
      const next = remaining.find((conversation) => conversation.status === 'OPEN') ?? remaining[0];
      setConfirmAction(undefined);
      if (next) selectConversation(next.id);
      else startNewConversation();
      onNotify('Conversation deleted.', 'success');
    } catch (error) {
      reportDiscourseError(error, 'Could not delete the conversation.');
    }
  };

  const tombstoneMessage = async (message: DiscourseMessageRecord) => {
    if (!aggregate) return;
    try {
      const conversation = await ops.tombstoneDiscourseMessage({
        conversationId: aggregate.conversation.id,
        messageId: message.id,
        expectedConversationRevision: aggregate.conversation.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      setAggregate((current) => current ? { ...current, conversation } : current);
      await loadConversation(aggregate.conversation.id, true);
    } catch (error) {
      reportDiscourseError(error, 'Could not delete the message.');
    }
  };

  const stopWave = async (waveId: string) => {
    if (!aggregate) return;
    try {
      await ops.stopDiscourseWave({
        conversationId: aggregate.conversation.id,
        waveId,
        clientOperationId: crypto.randomUUID(),
        reason: 'User stopped the discourse response.'
      });
      await loadConversation(aggregate.conversation.id, true);
    } catch (error) {
      reportDiscourseError(error, 'Could not stop the response.');
    }
  };

  const confirmWaveContext = async (waveId: string) => {
    if (!aggregate) return;
    const wave = aggregate.waves.find((candidate) => candidate.id === waveId);
    if (!wave || wave.dispatchGate.status !== 'RECONFIRMATION_REQUIRED') return;
    try {
      await ops.confirmDiscourseWaveContext({
        conversationId: aggregate.conversation.id,
        waveId,
        previewFingerprint: wave.dispatchGate.currentFingerprint,
        expectedWaveRevision: wave.recordRevision,
        clientOperationId: crypto.randomUUID()
      });
      await loadConversation(aggregate.conversation.id, true);
    } catch (error) {
      reportDiscourseError(error, 'Could not confirm the updated context.');
    }
  };

  const prepareWaveRetry = (waveId: string) => {
    if (!aggregate) return;
    const wave = aggregate.waves.find((candidate) => candidate.id === waveId);
    const trigger = wave
      ? messages.find((message) => message.id === wave.triggerMessageId)
      : undefined;
    const contextRevision = wave
      ? aggregate.contextRevisions.find((revision) => revision.id === wave.plannedContextRevisionId)
      : undefined;
    if (!wave || !trigger) return;
    const policy: DiscourseDefaultPolicy = 'CHAT';
    const assignment = wave.assignments.find((entry) => entry.assignmentRole === 'PRIMARY')!;
    const agentTokens = [{ key: `AGENT:${assignment.agentProfileId}`, kind: 'AGENT' as const,
      entityId: assignment.agentProfileId, labelSnapshot: assignment.displayNameSnapshot, available: true }];
    const contextTokens = contextRevision?.references.map((reference) => ({
      key: `${reference.entityKind}:${reference.entityId}`,
      kind: reference.entityKind,
      entityId: reference.entityId,
      labelSnapshot: reference.labelSnapshot,
      available: reference.availability === 'AVAILABLE'
    })) ?? [];
    setComposer({
      ...createDiscourseComposerMentionState(trigger.body),
      tokens: [...agentTokens, ...contextTokens]
    });
    setResponsePolicy(policy);
    setSelectedSourceMessageIds(trigger.sourceMessageIds);
    setReplyTargetId(trigger.replyToMessageId);
    setCorrectionTargetId(undefined);
    setComposerVersion((value) => value + 1);
    requestAnimationFrame(() => workspaceRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus());
  };

  // Where several hosts offer Discourse, the rail lists every one's conversations, newest first,
  // a runner's named, as the Designs list names a runner's Design.
  const listedConversations = places
    ? placedConversations([{ hostId: facts.hostId, ...(places.name ? { place: places.name } : {}), conversations }, ...places.others])
    : conversations;
  const displayedConversations = visibleConversationSummaries(
    listedConversations.filter((conversation) =>
      (showArchived ? conversation.status === 'ARCHIVED' : conversation.status === 'OPEN') &&
      conversation.id !== pendingNewConversationRef.current?.conversationId
    ),
    railQuery
  );

  const rail = (
    <DiscourseConversationRail
      loading={loading}
      archived={showArchived}
      conversations={displayedConversations}
      modalOpen={railModalOpen}
      newConversation={newConversation}
      query={railQuery}
      railRef={railRef}
      searchRef={railSearchRef}
      selectedConversationId={selectedConversationId}
      sending={sending}
      onArchivedChange={setShowArchived}
      onClose={() => setHistoryVisible(false)}
      onNewConversation={startNewConversation}
      onQueryChange={setRailQuery}
      onSelectConversation={(conversationId, hostId) => (hostId && hostId !== facts.hostId
        ? openElsewhere(hostId, conversationId) : selectConversation(conversationId))}
    />
  );
  const historyToggle = (
    <Tooltip label={effectiveHistoryCollapsed ? 'Show conversation history' : 'Hide conversation history'}><button
      ref={railReturnFocusRef}
      type="button"
      className="tm-iconbtn tm-mode-history-toggle tm-discourse-rail-toggle"
      aria-label={effectiveHistoryCollapsed ? 'Show conversation history' : 'Hide conversation history'}
      aria-expanded={!effectiveHistoryCollapsed}
      onClick={() => setHistoryVisible(effectiveHistoryCollapsed)}
    >
      <PanelIcon />
    </button></Tooltip>
  );

  const inspectorToggle = (
    <Tooltip label={inspectorOpen ? 'Close conversation settings' : 'Open conversation settings'}><button
      ref={inspectorReturnFocusRef}
      type="button"
      className="tm-iconbtn"
      aria-label={inspectorOpen ? 'Close conversation settings' : 'Open conversation settings'}
      aria-expanded={inspectorOpen}
      onClick={() => setInspectorOpen((value) => !value)}
    >
      <DiscoursePanelRightIcon />
    </button></Tooltip>
  );
  // One workspace element, measured and sized the same while it loads and once it is read.
  const workspaceClass = `tm-discourse ${compactLayout ? 'tm-discourse--compact' : ''} ${
    inspectorOpen ? 'tm-discourse--inspector-open' : ''
  } ${effectiveHistoryCollapsed ? 'tm-discourse--history-collapsed' : ''}`;

  if (loading) {
    // Its own rail, head and composer, with bones where what is not read yet goes (DESIGN.md §6.6).
    return (
      <main ref={workspaceRef} className={workspaceClass} aria-busy="true" aria-label="Loading Discourse">
        {rail}
        {!compactLayout && !effectiveHistoryCollapsed ? <span aria-hidden="true" /> : null}
        <section className="tm-discourse-conversation">
          <header className="tm-discourse-header">
            {historyToggle}
            <div className="tm-discourse-header__title" />
            <div className="tm-discourse-header__actions" inert>{inspectorToggle}</div>
          </header>
          <div className="tm-discourse-transcript-shell" aria-hidden="true">
            <div className="tm-discourse-transcript">
              {selectedConversationId ? <Pending><div className="tm-discourse-messages"><ConversationSkeleton /></div></Pending> : null}
            </div>
          </div>
          <Skeleton>
            <div className="tm-discourse-composer-wrap" inert>
              <ComposerSkeleton className="tm-discourse-composer" field="discourse-mention-input__textarea" />
            </div>
          </Skeleton>
        </section>
      </main>
    );
  }

  if (workspaceLoadFailed && !places) {
    return (
      <div className="tm-discourse tm-discourse--failed" role="alert">
        {held ? (
          // Read again as soon as the runner is back: nothing to try until then.
          <div className="tm-discourse-workspace-error"><strong>{held}</strong></div>
        ) : (
          <div className="tm-discourse-workspace-error">
            <strong>Discourse could not be loaded</strong>
            <span>Conversations, agents, and drafts are unavailable until the connection recovers.</span>
            <button type="button" className="outline-button" onClick={() => void loadWorkspace()}>
              Try again
            </button>
          </div>
        )}
      </div>
    );
  }

  const attachmentPersistence = latestDraftPersistenceRef.current;
  return (
    <main
      ref={workspaceRef}
      className={workspaceClass}
    >
      {rail}
      {!compactLayout && !effectiveHistoryCollapsed ? (
        <PanelResizeHandle
          label="Resize conversation history"
          value={historyWidth}
          min={220}
          max={360}
          defaultValue={268}
          controls="discourse-history-panel"
          onChange={(width) => {
            setHistoryWidth(width);
            persistFocusedPanelWidth('discourse-history', width);
          }}
        />
      ) : null}

      <section className="tm-discourse-conversation">
        <header className="tm-discourse-header">
          {historyToggle}
          <div className="tm-discourse-header__title">
            {renameOpen && aggregate ? (
              <form
                className="tm-discourse-title-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void renameConversation();
                }}
              >
                <h1>
                  <input
                    autoFocus
                    value={renameValue}
                    aria-label="Conversation title"
                    onChange={(event) => setRenameValue(event.target.value)}
                    onBlur={() => setRenameOpen(false)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setRenameOpen(false);
                      }
                    }}
                  />
                </h1>
              </form>
            ) : (
              <h1>
                <button
                  type="button"
                  className="tm-discourse-title-button"
                  disabled={!aggregate || Boolean(held)}
                  onClick={() => {
                    if (!aggregate) return;
                    setRenameValue(aggregate.conversation.title);
                    setRenameOpen(true);
                  }}
                >
                  {aggregate?.conversation.title ?? selectedSummary?.title ?? 'New conversation'}
                </button>
              </h1>
            )}
            {aggregate?.conversation.status === 'ARCHIVED' ? <div className="tm-discourse-header__meta">Archived</div> : null}
          </div>
          {newConversation && places && places.options.length > 1 ? (
            <DiscoursePlaceChoice places={places} hostId={facts.hostId} disabled={sending} onChoose={startNewElsewhere} />
          ) : null}
          <div className="tm-discourse-header__actions">
            {inspectorToggle}
            {aggregate ? (
              <ActionMenu
                className="tm-action-menu"
                label="Conversation actions"
                trigger={<DiscourseMoreIcon />}
                items={[
                  {
                    label: aggregate.conversation.status === 'ARCHIVED'
                      ? 'Restore conversation'
                      : 'Archive conversation',
                    disabled:
                      Boolean(held) || (aggregate.conversation.status !== 'ARCHIVED' &&
                      conversationActionsDisabled),
                    disabledReason: held ?? conversationActionsDisabledReason,
                    onSelect: () => void setArchived(
                      aggregate.conversation.status !== 'ARCHIVED'
                    )
                  },
                  {
                    label: 'Delete conversation',
                    danger: true,
                    separated: true,
                    disabled: Boolean(held) || conversationActionsDisabled,
                    disabledReason: held ?? conversationActionsDisabledReason,
                    onSelect: () => setConfirmAction({ type: 'delete-conversation' })
                  }
                ]}
              />
            ) : null}
          </div>
        </header>

        <div className="tm-discourse-transcript-shell">
          <div
            className="tm-discourse-transcript"
            ref={transcriptRef}
            onScroll={(event) => {
              if (isNearScrollBottom(event.currentTarget)) setNewResponses(false);
            }}
          >
          {conversationRefreshFailed || conversationRefreshing ? (
            <div
              className={`tm-discourse-status-banner ${
                conversationRefreshFailed ? 'tm-discourse-status-banner--error' : ''
              }`}
              role={conversationRefreshFailed ? 'alert' : 'status'}
            >
              <span>
                <strong>
                  {conversationRefreshing ? 'Refreshing conversation…' : 'Conversation refresh paused'}
                </strong>
                {conversationRefreshing
                  ? 'Actions will be available when the latest state arrives.'
                  : conversationLoadState.detail ?? 'The latest conversation state could not be loaded.'}
              </span>
              {conversationRefreshFailed ? (
                <button
                  type="button"
                  onClick={() => selectedConversationId && void loadConversation(selectedConversationId, true)
                    .catch((error) => reportDiscourseError(error, 'Could not refresh the conversation.'))}
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : null}
          {interruptedAcceptedSends.length > 0 ? (
            <div className="tm-discourse-status-banner" role="status">
              <span>
                <strong>Agent response setup was interrupted</strong>
                Your message and agent choices are saved. Resume safely or cancel the response.
              </span>
              <div className="tm-discourse-status-banner__actions">
                <button
                  type="button"
                  disabled={Boolean(acceptedSendActionId || held)}
                  onClick={() => void resumeAcceptedSend(interruptedAcceptedSends[0]!.id)}
                >
                  <StackedLabel shown={acceptedSendPending && acceptedSendActionId === interruptedAcceptedSends[0]!.id ? 'Working…' : 'Resume'}
                    labels={['Resume', 'Working…']} centred />
                </button>
                <button
                  type="button"
                  disabled={Boolean(acceptedSendActionId || held)}
                  onClick={() => void cancelAcceptedSend(interruptedAcceptedSends[0]!.id)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {aggregate && unanchoredResponseWave ? (
            <ol className="tm-discourse-messages tm-discourse-messages--unanchored-wave">
              <DiscourseResponseGroup
                models={catalog?.runtimeCatalog.models}
                aggregate={aggregate}
                wave={unanchoredResponseWave}
                streamDrafts={streamDrafts}
                held={Boolean(held)}
                onStop={(waveId) => void stopWave(waveId)}
                onConfirm={(waveId) => void confirmWaveContext(waveId)}
                onRetry={prepareWaveRetry}
              />
            </ol>
          ) : null}
          {previousCursor ? (
            <button type="button" className="tm-discourse-load-older" onClick={() => void loadOlder()}>
              Load earlier messages
            </button>
          ) : null}
          {workspaceLoadFailed ? (
            // Beside other hosts' conversations: this host could not be read, said where its own would be.
            <div className="tm-discourse-empty" role="alert">
              <h2>{held ?? 'Discourse could not be loaded'}</h2>
              {held ? null : <button type="button" className="outline-button" onClick={readAgain}>Try again</button>}
            </div>
          ) : conversationLoadFailed ? (
            <div className="tm-discourse-empty" role="alert">
              <h2>Conversation unavailable</h2>
              <p>{conversationLoadState.detail ?? 'The conversation could not be loaded.'}</p>
              <button
                type="button"
                className="outline-button"
                onClick={() => selectedConversationId && void loadConversation(selectedConversationId)
                  .catch((error) => reportDiscourseError(error, 'Could not load the conversation.'))}
              >
                Try again
              </button>
            </div>
          ) : conversationPending ? (
            <div className="tm-discourse-messages" aria-busy="true">
              <Skeleton><ConversationSkeleton /></Skeleton>
            </div>
          ) : messages.length === 0 ? null : (
            <ol className="tm-discourse-messages">
              {messages.map((message) => (
                <Fragment key={message.id}>
                  <DiscourseMessage
                    models={catalog?.runtimeCatalog.models}
                    message={message}
                    replyTarget={findReplyTarget(messages, message)}
                    context={messageContext(aggregate, message)}
                    job={aggregate?.jobs.find((job) => job.id === message.jobId)}
                    peerName={selectedAgentName(aggregate?.jobs.find((job) => job.id === message.jobId)?.assignment.agentProfileId === peerProfileId
                        ? mainProfileId : peerProfileId, 'peer')}
                    peerRequestName={(() => {
                      const peer = aggregate?.waves.find((wave) => wave.triggerMessageId === message.id && wave.assignments.length === 2)?.assignments[1];
                      return peer ? messageModelName(peer.model, peer.displayNameSnapshot, catalog?.runtimeCatalog.models, peer.runtimeId) : undefined;
                    })()}
                    relatedJobs={aggregate?.jobs}
                    onNavigate={(messageId) => navigateToMessage(messageId)}
                    onReply={() => {
                      if (message.author.kind === 'AGENT') { prepareAgentFollowUp(message, 'AUTHOR'); return; }
                      setReplyTargetId(message.id);
                      setCorrectionTargetId(undefined);
                    }}
                    onCorrect={() => {
                      setCorrectionTargetId(message.id);
                      setReplyTargetId(undefined);
                      setComposer({
                        ...createDiscourseComposerMentionState(message.body),
                        tokens: composer.tokens
                      });
                      setComposerVersion((value) => value + 1);
                    }}
                    onDelete={() => setConfirmAction({ type: 'delete-message', message })}
                    {...(held ? { held } : {})}
                    onAskAuthor={() => prepareAgentFollowUp(message, 'AUTHOR')}
                    onAskOthers={() => prepareAgentFollowUp(message, 'OTHERS')}
                    selectedAsSource={selectedSourceMessageIds.includes(message.id)}
                    onToggleSource={() => setSelectedSourceMessageIds((current) =>
                      current.includes(message.id)
                        ? current.filter((id) => id !== message.id)
                        : [...current, message.id]
                    )}
                  />
                  {aggregate ? responseWavePlacements
                    .filter((placement) => placement.afterMessageId === message.id)
                    .map(({ wave }) => (
                      <DiscourseResponseGroup
                        models={catalog?.runtimeCatalog.models}
                        key={wave.id}
                        aggregate={aggregate}
                        wave={wave}
                        streamDrafts={streamDrafts}
                        held={Boolean(held)}
                        onStop={(waveId) => void stopWave(waveId)}
                        onConfirm={(waveId) => void confirmWaveContext(waveId)}
                        onRetry={prepareWaveRetry}
                      />
                    )) : null}
                </Fragment>
              ))}
            </ol>
          )}
            <div aria-hidden="true" className="tm-discourse-transcript__end" />
          </div>
          {newResponses ? (
            <button
              type="button"
              className="tm-discourse-new-responses"
              onClick={() => {
                scrollTranscriptToBottom(transcriptRef.current);
                setNewResponses(false);
              }}
            >
              New responses
              <ArrowDown size={16} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="tm-discourse-composer-wrap">
          {selectedSourceMessageIds.length > 0 ? (
            <div className="tm-discourse-selection-bar" role="status">
              <span>{selectedSourceMessageIds.length} message{selectedSourceMessageIds.length === 1 ? '' : 's'} selected</span>
              <div>
                <button type="button" onClick={() => setSelectedSourceMessageIds([])}>Clear</button>
              </div>
            </div>
          ) : null}
          {replyTarget ? (
            <ComposerTarget label={activeAgentProfileIds.length === 2
              ? `${selectedAgentName(activeAgentProfileIds[1]!, 'Peer')} checking ${authorLabel(replyTarget)}`
              : `Replying to ${authorLabel(replyTarget)}`} message={replyTarget} onRemove={() => {
                setReplyTargetId(undefined);
                if (activeAgentProfileIds.length === 2) setAgentRoster([mainProfileId]);
              }} />
          ) : null}
          {correctionTarget ? (
            <ComposerTarget label="Correcting your earlier message" message={correctionTarget} onRemove={() => setCorrectionTargetId(undefined)} />
          ) : null}
          <DiscourseComposer
            key={selectedConversationId ?? 'new'}
            model={catalog?.runtimeCatalog.models.find((model) => model.runtimeId === activeAgentSelections[0]?.runtimeId && model.id === activeAgentSelections[0]?.modelId)}
            validateModel={offer.choosesModels && responsePolicy !== 'NONE'}
            takesFiles={offer.files}
            draftId={activeDraftAlreadySent ? undefined : activeDraft?.attachmentDraftId}
            blocked={sending || composerUnavailable || aggregate?.conversation.status === 'ARCHIVED'}
            onPersistDraft={(attachmentDraftId) => {
              if (!attachmentPersistence) return Promise.reject(new Error('The message draft is not ready.'));
              return persistDraft({ ...attachmentPersistence, attachmentDraftId: attachmentDraftId ?? null, required: true });
            }}
            mode={<DiscourseModeMenu
                value={responsePolicy}
                {...(answeringRuntime ? { agent: answeringRuntime } : {})}
                disabled={sending || composerUnavailable || aggregate?.conversation.status === 'ARCHIVED'}
                onChange={changeResponsePolicy}
              />}
            actions={(files) => (
              <div className="tm-discourse-composer__buttons">
                <button
                  ref={previewButtonRef}
                  type="button"
                  className="ghost-button tm-discourse-preview-button"
                  aria-label={previewLoading ? 'Resolving agent context' : 'Context'}
                  aria-expanded={Boolean(preview)}
                  disabled={previewLoading || composerUnavailable}
                  onClick={() => preview ? setPreview(undefined) : void showPreview()}
                >
                  <DiscourseContextPreviewIcon />
                  <span>{previewLoading ? 'Resolving…' : 'Context'}</span>
                </button>
                <Presence>{preview ? (
                  <ContextPreview
                    preview={preview}
                    returnFocus={previewButtonRef.current}
                    onClose={() => setPreview(undefined)}
                  />
                ) : null}</Presence>
                {activeWave ? (
                  <SendControl state={['STOP_REQUESTED', 'STOPPING'].includes(activeWave.status) ? 'stopping' : 'stop'} label="Stop"
                    disabled={Boolean(held)} onStop={() => void stopWave(activeWave.id)} />
                ) : (
                  <SendControl state={sending ? 'sending' : 'send'}
                    label={responsePolicy === 'NONE' ? 'Post note' : activeAgentProfileIds.length === 2 ? `Ask ${selectedAgentName(activeAgentProfileIds[1]!, 'peer')}` : 'Send'}
                    disabled={!sending && (files.busy || files.hasErrors || Boolean(files.modelError) || files.interactionBlocked || !composer.text.trim() || !safeResponseReady || composerUnavailable || aggregate?.conversation.status === 'ARCHIVED')}
                    describedBy={sendingReason ? 'discourse-response-requirement' : undefined} onSend={() => void send(composer, files)} />
                )}
              </div>
            )}
          >
            {(files) => <>
            <DiscourseMentionInput
              key={`${selectedConversationId ?? 'new'}:${composerVersion}`}
              candidates={candidates}
              initialText={composer.text}
              initialTokens={composer.tokens}
              showAgentTokens={activeAgentProfileIds.length === 1 && activeAgentProfileIds[0] !== mainProfileId}
              disabled={sending || composerUnavailable || aggregate?.conversation.status === 'ARCHIVED'}
              label="Message"
              placeholder={conversationUnavailable
                ? conversationPending ? 'Loading conversation…' : 'Conversation unavailable'
                : activeDraftAlreadySent
                  ? 'Finishing message recovery…'
                  : responseDecisionPending
                  ? 'Resume or cancel the interrupted response first'
                : aggregate?.conversation.status === 'ARCHIVED'
                  ? 'Restore this conversation to add a message'
                  : 'Write a message, or type @ for context and agents'}
              onPaste={files.paste}
              onChange={updateComposer}
              onSubmit={(state) => { if (!activeWave) void send(state, files); }}
            />
            {contextTokens.length > 0 && aggregate ? (
              <div className="tm-discourse-pin-actions" aria-label="Pin message context">
                {contextTokens.map((token) => {
                  const alreadyPinned = pinned.some(
                    (reference) => reference.entityKind === token.kind && reference.entityId === token.entityId
                  );
                  return alreadyPinned ? null : (
                    <button
                      key={token.key}
                      type="button"
                      disabled={Boolean(held)}
                      onClick={() => void pinContext(token.kind as 'TASK' | 'REPOSITORY', token.entityId)}
                    >
                      <PinIcon /> Pin {token.labelSnapshot}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {sendingReason ? (
              <p id="discourse-response-requirement" className="tm-discourse-composer__requirement" role="status">
                {sendingReason}
              </p>
            ) : null}
            </>}
          </DiscourseComposer>
        </div>
      </section>

      {inspectorOpen ? (
        <>
            <PanelResizeHandle
              label="Resize conversation details"
              value={inspectorWidth}
              min={280}
              max={420}
              defaultValue={320}
              direction={-1}
              controls="discourse-inspector-panel"
              onChange={(width) => {
                setInspectorWidth(width);
                persistFocusedPanelWidth('discourse-inspector', width);
              }}
            />
          <InspectorSidebar
            returnFocus={inspectorReturnFocusRef.current}
            onClose={() => setInspectorOpen(false)}
          >
          {responsePolicy !== 'NONE' && catalog ? (
            <InspectorSection title="Agents">
              <DiscourseAgentSettings
                aggregate={aggregate}
                catalog={catalog}
                hostChooses={!offer.choosesModels}
                {...(connections ? { connections } : {})}
                disabled={sending || Boolean(activeWave) || composerUnavailable || aggregate?.conversation.status === 'ARCHIVED'}
                selections={configuredProfileIds.map(agentSelection)}
                onDiscoverModels={discoverAgentModels}
                onTogglePeer={togglePeer}
                onSelectionChange={updateAgentSelection}
              />
            </InspectorSection>
          ) : null}
          {pinned.length > 0 || (aggregate && catalog?.repositories.length) ? <InspectorSection title="Pinned context" count={pinned.length || undefined}>
            {pinned.length === 0 ? null : (
              <ul className="tm-discourse-context-list">
                {pinned.map((reference) => (
                  <ContextReference key={reference.contextLinkId} kind={reference.entityKind} label={reference.labelSnapshot}
                    description={[reference.entityKind === 'TASK' ? 'Task context' : 'Repository context', availabilityLabel(reference.availability)]}>
                    <button type="button" aria-label={`Unpin ${reference.labelSnapshot}`} disabled={Boolean(held)} onClick={() => void unpinContext(reference)}>
                      <X aria-hidden="true" size={13} />
                    </button>
                  </ContextReference>
                ))}
              </ul>
            )}
            {aggregate && catalog?.repositories.length ? <div className="tm-discourse-pin-menu"><ActionMenu
              className="tm-discourse-message-menu"
              label="Pin a repository"
              disabled={Boolean(held)}
              trigger={<><PinIcon />Pin a repository</>}
              items={catalog.repositories.map((repository) => ({ label: repository.displayName,
                onSelect: () => void pinContext('REPOSITORY', repository.id) }))}
            /></div> : null}
          </InspectorSection> : null}
          <InspectorSection title="Access and limits">
            <dl className="tm-discourse-access-policy">
              <div><dt>Requested access</dt><dd>Read only</dd></div>
              <div><dt>Task Monki tools</dt><dd>Off</dd></div>
            </dl>
            <details><summary><span className="tm-disclosure__label"><DisclosureChevron />View details</span></summary>
            <p>Provider controls vary. Task Monki checks selected repositories for changes after each turn.</p>
            <dl className="tm-discourse-access-policy">
              <div><dt>Approvals</dt><dd>Never</dd></div>
              <div><dt>Peer check</dt><dd>Up to two replies</dd></div>
              <div><dt>Time allowance</dt><dd>{offer.timeAllowance.limit}</dd></div>
            </dl>
            </details>
          </InspectorSection>
          </InspectorSidebar>
        </>
      ) : null}

      <Presence>{confirmAction?.type === 'delete-conversation' ? (
        <ConfirmDialog
          title="Delete conversation?"
          body="This removes the transcript and its Task Monki discourse records. Referenced tasks and repositories are not changed."
          confirmLabel="Delete conversation"
          onCancel={() => setConfirmAction(undefined)}
          onConfirm={() => void deleteConversation()}
        />
      ) : null}</Presence>
      <Presence>{confirmAction?.type === 'delete-message' ? (
        <ConfirmDialog
          title="Delete message?"
          body="The message will remain as a deleted entry so replies and conversation history stay coherent."
          confirmLabel="Delete message"
          onCancel={() => setConfirmAction(undefined)}
          onConfirm={() => {
            const message = confirmAction.message;
            setConfirmAction(undefined);
            void tombstoneMessage(message);
          }}
        />
      ) : null}</Presence>
    </main>
  );
}

function ComposerTarget({ label, message, onRemove }: { label: string; message: DiscourseMessageRecord; onRemove(): void }) {
  return (
    <div className="tm-discourse-composer-target">
      <span><strong>{label}</strong><small>{compactText(message.body, 120)}</small></span>
      <button type="button" aria-label="Remove reply target" onClick={onRemove}>
        <X aria-hidden="true" size={13} />
      </button>
    </div>
  );
}

function navigateToMessage(messageId: string): void {
  const target = document.getElementById(`discourse-message-${messageId}`);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target?.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
  target?.focus({ preventScroll: true });
  target?.classList.add('tm-discourse-message--highlight');
  window.setTimeout(() => target?.classList.remove('tm-discourse-message--highlight'), 1_200);
}

function scrollTranscriptToBottom(container: HTMLDivElement | null): void {
  if (container) container.scrollTop = container.scrollHeight;
}

function compactText(value: string, limit: number): string {
  const compact = value.replace(/\s+/gu, ' ').trim();
  return compact.length <= limit ? compact : `${compact.slice(0, limit - 1).trimEnd()}…`;
}

function availabilityLabel(value: string): string {
  return value === 'AVAILABLE' ? 'Available' : value === 'TOMBSTONED' ? 'Historical only' : 'Unavailable';
}


function isBuiltInAgentProfileId(
  value: string
): value is 'builtin.lead' | 'builtin.skeptic' | 'builtin.verifier' {
  return ['builtin.lead', 'builtin.skeptic', 'builtin.verifier'].includes(value);
}
