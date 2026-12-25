import { useMemo } from 'react';
import type { DesignDetailSnapshot } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import type { ChatRecords } from '../../model/chat/chatThread';
import type { PreviewAgentChat } from '../preview/PreviewAgentProps';
import type { useTaskDraftStore } from '../useTaskDraftStore';
import type { ChatHost } from './chatHost';
import { localChatHost, useChatDrafts, useStableChatHost } from './chatHostBinding';

/** The chat with the Preview agent of a repository Design, the same as a task's. */
export function useDesignPreviewChat(input: {
  client: HostClient;
  detail: DesignDetailSnapshot | undefined;
  drafts: ReturnType<typeof useTaskDraftStore<string>>;
  agents: ChatHost['agents'];
  agentsReading: boolean;
  refresh(): Promise<unknown>;
}): PreviewAgentChat | undefined {
  const { client, detail } = input;
  const records = useMemo(() => (detail ? recordsOf(detail) : undefined), [detail]);
  const drafts = useChatDrafts(detail?.task.id ?? '', records, input.drafts);
  const host = useStableChatHost(records ? localChatHost({
    client, taskId: records.task.id, detail: records, drafts, agents: input.agents, agentsReading: input.agentsReading, refresh: input.refresh,
    warm: () => undefined, track: (work) => work(), openChat: () => undefined
  }) : undefined);
  return useMemo(() => (host && records ? { host, detail: records } : undefined), [host, records]);
}

function recordsOf(detail: DesignDetailSnapshot): ChatRecords {
  const agent = detail.previewAgent;
  return {
    task: detail.task, chats: agent?.chats ?? [], chatMessages: agent?.messages ?? [], chatDrafts: {}, runs: agent?.runs ?? [],
    agentItems: agent?.items ?? [], agentPlanRevisions: agent?.plans ?? [], agentSessions: agent?.sessions ?? [], interactionRequests: agent?.interactions ?? [],
    attachments: detail.attachments ?? [], worktrees: detail.currentWorktree ? [detail.currentWorktree] : [], events: []
  };
}
