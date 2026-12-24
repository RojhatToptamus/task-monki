import type { DiscourseConnections } from './DiscourseAgentSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiscourseConversationSummary, DiscourseDefaults } from '../../shared/discourse';
import { listDiscourseConversationSnapshot } from '../api/discoursePaging';
import type { HostClient } from '../api/hostClient';
import { isHostReconnected } from '../api/hostTransports';
import {
  discourseEventConversation,
  type DiscourseEntry,
  type DiscoursePlace,
  type DiscoursePlaces,
  type PlacedList
} from '../model/discourseHosts';
import { createUpdateRefreshScheduler } from '../model/updateRefreshScheduler';
import { focusedWorkspaceHistoryCollapsed, focusedWorkspaceUsesCompactHistory, persistFocusedWorkspaceHistoryCollapsed } from '../model/workspaceLayout';
import { RunnerBillingProvider } from './team/hubRunnerConnections';
import { DiscourseWorkspace } from './DiscourseWorkspace';
import { HostContext } from './hostContext';
import { useNotify } from './NotifyContext';
import type { HubSession } from './team/useHubSession';

/** This computer's Discourse as its workspace serves it: its host, its defaults (its own settings), and its history's state. */
export interface LocalDiscourse {
  host: HostClient;
  defaults?: DiscourseDefaults;
  onDefaultsChange(defaults: DiscourseDefaults): Promise<void>;
  /** Its connections, by which its agents' pickers group models. */
  connections?: DiscourseConnections;
  historyCollapsed: boolean;
  onHistoryCollapsedChange(collapsed: boolean): void;
  /** A step failed: said where the person is, as This computer's workspace says its own. */
  onError(error: unknown, fallback: string): void;
}

/** A host other than the one shown is read again this long after its last change. */
const OTHERS_REFRESH_DELAY_MS = 100;

/**
 * Discourse where a host offers it: This computer's, and the conversations a person keeps on
 * each runner of their team that serves it, each read and written on its own host. One host's
 * workspace shows at a time; where several offer Discourse its rail lists every one's conversations,
 * a runner's named, and a new conversation chooses where it lives, as Designs do.
 */
export function DiscoursePage({ local, session, runners }: {
  local?: LocalDiscourse;
  session?: HubSession;
  /** The team's runners that serve the person Discourse. */
  runners: readonly DiscoursePlace[];
}) {
  const notify = useNotify();
  const localHostId = local?.host.facts.hostId;
  const options: (DiscoursePlace & { local?: boolean })[] = [
    ...(local ? [{ hostId: local.host.facts.hostId, name: local.host.facts.name, local: true }] : []),
    ...(session ? runners : [])
  ];
  const clientOf = (hostId: string): HostClient => (local && hostId === localHostId ? local.host : session!.host(hostId));
  // The host shown (`mine`: the person chose it). One the person chose stays while it offers Discourse,
  // held if it goes away. Otherwise This computer, as soon as it is there; else the first runner online,
  // since one that is away cannot be read, which then stays: another coming back does not take its place.
  const [chosen, setChosen] = useState<{ hostId: string; mine: boolean }>();
  const localOption = options.find((option) => option.local);
  const kept = Boolean(chosen && options.some((option) => option.hostId === chosen.hostId) &&
    (chosen.mine || !localOption || chosen.hostId === localOption.hostId));
  const preferred = (localOption ?? options.find((option) => clientOf(option.hostId).facts.presence.state === 'ONLINE') ?? options[0])?.hostId;
  const shownHostId = kept ? chosen!.hostId : preferred;
  if (!kept && preferred && preferred !== chosen?.hostId) setChosen({ hostId: preferred, mine: false });
  // What the host chosen last opens on: a conversation its row named, or a new one with the words carried over.
  const [entry, setEntry] = useState<{ hostId: string; entry: DiscourseEntry }>();

  // Without This computer's workspace, which keeps it, the page keeps the history's state as that workspace does.
  const [historyCollapsed, setHistoryCollapsed] = useState(() =>
    focusedWorkspaceHistoryCollapsed('discourse') || focusedWorkspaceUsesCompactHistory(window.innerWidth));
  const ownHistory = !local;
  useEffect(() => {
    if (!ownHistory) return undefined;
    let compact = focusedWorkspaceUsesCompactHistory(window.innerWidth);
    const resized = () => {
      const next = focusedWorkspaceUsesCompactHistory(window.innerWidth);
      if (next === compact) return;
      compact = next;
      setHistoryCollapsed(next || focusedWorkspaceHistoryCollapsed('discourse'));
    };
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [ownHistory]);

  // Each host's conversations as it last listed them: the shown one's as its workspace reads them,
  // every other's read here, again when it says one changed, after its link comes back, and once it
  // is back online. A host that cannot be read keeps what it last listed.
  const [lists, setLists] = useState<Readonly<Record<string, readonly DiscourseConversationSummary[]>>>({});
  const several = options.length > 1;
  const others = several ? options.filter((option) => option.hostId !== shownHostId) : [];
  // Read again as a runner comes back: nothing it changed while away was sent.
  const othersKey = JSON.stringify(others.map((option) => [option.hostId, clientOf(option.hostId).facts.presence.state === 'ONLINE']));
  const clientRef = useRef(clientOf);
  clientRef.current = clientOf;
  useEffect(() => {
    let current = true;
    const stops = (JSON.parse(othersKey) as [string, boolean][]).filter(([, online]) => online).map(([hostId]) => {
      const client = clientRef.current(hostId);
      const read = async () => {
        try {
          const list = await listDiscourseConversationSnapshot(client.ops);
          if (current) setLists((previous) => ({ ...previous, [hostId]: list }));
        } catch {
          // Listed as it was; its own page says why when it is opened.
        }
      };
      const scheduler = createUpdateRefreshScheduler({
        delayMs: OTHERS_REFRESH_DELAY_MS,
        refresh: read,
        setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
        clearTimer: (handle) => window.clearTimeout(handle as number)
      });
      void read();
      const stop = client.onEvent((event) => {
        if (event.type === 'discourse.delta') return;
        if ((isHostReconnected(event) && event.scope.kind === 'APP') || discourseEventConversation(event)) scheduler.request();
      });
      return () => {
        stop();
        scheduler.dispose();
      };
    });
    return () => {
      current = false;
      for (const stop of stops) stop();
    };
  }, [othersKey]);
  const report = useCallback((list: DiscourseConversationSummary[]) => {
    if (shownHostId) setLists((previous) => ({ ...previous, [shownHostId]: list }));
  }, [shownHostId]);

  const shownLocal = Boolean(local && shownHostId === localHostId);
  const localError = local?.onError;
  const onError = useCallback((error: unknown, fallback: string) => {
    if (shownLocal && localError) localError(error, fallback);
    else notify(fallback, 'error');
  }, [localError, notify, shownLocal]);

  if (!shownHostId) return null;
  const host = clientOf(shownHostId);
  const placeName = (hostId: string) => (hostId === localHostId ? undefined : options.find((option) => option.hostId === hostId)?.name);
  const places: DiscoursePlaces | undefined = several ? {
    ...(placeName(shownHostId) ? { name: placeName(shownHostId)! } : {}),
    ...(lists[shownHostId] ? { own: lists[shownHostId] } : {}),
    others: others.map((option): PlacedList => ({
      hostId: option.hostId,
      ...(placeName(option.hostId) ? { place: placeName(option.hostId)! } : {}),
      conversations: lists[option.hostId] ?? []
    })),
    options,
    open: (hostId, conversationId) => {
      setEntry({ hostId, entry: { conversationId } });
      setChosen({ hostId, mine: true });
    },
    startNew: (hostId, text) => {
      setEntry({ hostId, entry: { text } });
      setChosen({ hostId, mine: true });
    }
  } : undefined;
  const history = local ? {
    historyCollapsed: local.historyCollapsed,
    onHistoryCollapsedChange: local.onHistoryCollapsedChange
  } : {
    historyCollapsed,
    onHistoryCollapsedChange: (collapsed: boolean) => {
      setHistoryCollapsed(collapsed);
      persistFocusedWorkspaceHistoryCollapsed('discourse', collapsed);
    }
  };
  return (
    <HostContext.Provider value={host}>
      {/* A runner's waves are billed to the person's own source there or the team's. */}
      <RunnerBillingProvider session={shownLocal ? undefined : session} hostId={shownHostId}>
      <DiscourseWorkspace
        key={shownHostId}
        // Discourse's defaults are This computer's settings: a runner's conversations take none.
        {...(shownLocal && local ? { ...(local.defaults ? { defaults: local.defaults } : {}), onDefaultsChange: local.onDefaultsChange,
          ...(local.connections ? { connections: local.connections } : {}) } : {})}
        {...history}
        onNotify={notify}
        onError={onError}
        {...(places ? { places, onConversations: report } : {})}
        {...(entry?.hostId === shownHostId ? { entry: entry.entry } : {})}
      />
      </RunnerBillingProvider>
    </HostContext.Provider>
  );
}
