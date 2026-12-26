import { useMemo } from 'react';
import type { ConversationRecords, DesignDetailSnapshot } from '../../../shared/contracts';
import type { HostClient } from '../../api/hostClient';
import { designChatRecords } from '../../model/designs';
import type { PreviewAgentChat } from '../preview/PreviewAgentProps';
import type { ChatHost } from './chatHost';
import { localChatHost, useStableChatHost, type ChatWords } from './chatHostBinding';
import { useWritingDesk } from './writing';

/** The chat with the Preview agent of a repository Design, the same as a task's. */
export function useDesignPreviewChat(input: {
  client: HostClient;
  detail: DesignDetailSnapshot | undefined;
  words: ChatWords;
  agents: ChatHost['agents'];
  agentsReading: boolean;
  refresh(): Promise<unknown>;
}): PreviewAgentChat | undefined {
  const { client, detail } = input;
  const records = useMemo(() => (detail ? designChatRecords(detail, detail.previewAgent ?? NO_CHAT) : undefined), [detail]);
  const desk = useWritingDesk();
  const host = useStableChatHost(records ? localChatHost({
    client, taskId: records.task.id, detail: records, writes: { desk, hostId: client.facts.hostId, words: input.words }, agents: input.agents, agentsReading: input.agentsReading, refresh: input.refresh,
    warm: () => undefined, track: (work) => work(), openChat: () => undefined
  }) : undefined);
  return useMemo(() => (host && records ? { host, detail: records } : undefined), [host, records]);
}

const NO_CHAT: ConversationRecords = { runs: [], items: [], chats: [], messages: [], interactions: [], sessions: [], plans: [] };
