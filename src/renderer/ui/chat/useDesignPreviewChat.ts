import { useMemo } from 'react';
import type { ConversationRecords, DesignDetailSnapshot } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import { designChatRecords } from '../../model/designs';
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
  refresh(): Promise<unknown>;
}): PreviewAgentChat | undefined {
  const { client, detail } = input;
  const records = useMemo(() => (detail ? designChatRecords(detail, detail.previewAgent ?? NO_CHAT) : undefined), [detail]);
  const drafts = useChatDrafts(detail?.task.id ?? '', records, input.drafts);
  const host = useStableChatHost(records ? localChatHost({
    client, taskId: records.task.id, detail: records, drafts, agents: input.agents, refresh: input.refresh,
    warm: () => undefined, track: (work) => work(), openChat: () => undefined
  }) : undefined);
  return useMemo(() => (host && records ? { host, detail: records } : undefined), [host, records]);
}

const NO_CHAT: ConversationRecords = { runs: [], items: [], chats: [], messages: [], interactions: [], sessions: [], plans: [] };
