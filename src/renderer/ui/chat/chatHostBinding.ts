import { useMemo, useRef } from 'react';
import type { AgentExecutionSettings, AgentRuntimeCatalog } from '../../../shared/contracts';
import type { ChatRecords } from '../../model/chat/chatThread';
import type { TaskModelChoice } from '../../../shared/collab/domain';
import type { HostClient } from '../../api/hostClient';
import { attachmentBatchCall, readRemoteAttachment, type HubHostClient } from '../../api/hubHost';
import { keptModelNames } from '../modelNames';
import type { useTaskDraftStore } from '../useTaskDraftStore';
import { withConnectionModels } from '../../model/connections';
import type { ChatAgents, ChatHost, ChatWriting } from './chatHost';

/** A chat's own key among the drafts: its task's id for the main chat, and with its kind for one beside it, which its first words begin. */
export function chatDraftKey(taskId: string, chatId: string, side: 'SIDE' | 'PREVIEW' = 'SIDE'): string {
  return chatId === taskId ? taskId : `${taskId}/${chatId}/${side}`;
}

/** The chat of a draft key, as its host takes it. */
export function draftChat(key: string): { taskId: string; chatId: string; side?: 'SIDE' | 'PREVIEW' } {
  const [taskId = key, chatId = taskId, side] = key.split('/');
  return { taskId, chatId, ...(side ? { side: side as 'SIDE' | 'PREVIEW' } : {}) };
}

/** The agents of This computer as a chat's picker shows them. */
export function localChatAgents(input: {
  catalog?: AgentRuntimeCatalog;
  connections?: ChatAgents['connections'];
  connectionCatalogs?: ChatAgents['connectionCatalogs'];
  activeConnections?: ChatAgents['activeConnections'];
  discover?: ChatAgents['discover'];
  usual?: ChatAgents['usual'];
}): ChatAgents | undefined {
  const { catalog, connections, connectionCatalogs, activeConnections, discover, usual } = input;
  return catalog ? {
    models: connections ? withConnectionModels(catalog.models, connectionCatalogs) : catalog.models,
    runtimes: catalog.runtimes, names: keptModelNames(), ...(usual ? { usual } : {}),
    ...(connections ? { connections } : {}), ...(connectionCatalogs ? { connectionCatalogs } : {}), ...(activeConnections ? { activeConnections } : {}), ...(discover ? { discover } : {})
  } : undefined;
}

type Drafts = Pick<ReturnType<typeof useTaskDraftStore<string>>, 'values' | 'errors' | 'save'>;

/** The words that are not sent yet, by chat: those of this page, over those that its host has. */
export function useChatDrafts(taskId: string, detail: ChatRecords | undefined, drafts: Drafts | undefined): Pick<ChatHost, 'draft' | 'onDraft'> {
  const keyOf = (chatId: string, side?: 'SIDE' | 'PREVIEW') => {
    const kind = side ?? detail?.chats.find((chat) => chat.id === chatId)?.kind;
    return chatDraftKey(taskId, chatId, kind === 'PREVIEW' ? kind : 'SIDE');
  };
  return {
    draft: (chatId, side) => {
      const key = keyOf(chatId, side);
      const text = drafts?.values[key] ?? detail?.chats.find((chat) => chat.id === chatId)?.draft ?? '';
      return { text, ...(drafts?.errors[key] ? { error: drafts.errors[key] } : {}) };
    },
    onDraft: (chatId, text, side) => drafts?.save(keyOf(chatId, side), text)
  };
}

/** The chats of a task on This computer, as its owner writes in them. */
export function localChatHost(input: {
  client: HostClient;
  taskId: string;
  detail: ChatRecords | undefined;
  drafts: Pick<ChatHost, 'draft' | 'onDraft'>;
  agents: ChatHost['agents'];
  warm(): void;
  refresh(): Promise<unknown>;
  track<T>(work: () => Promise<T>): Promise<T>;
  /** Shows another task's chat. */
  openChat(taskId: string): void;
  openFile?: ChatHost['openFile'];
  signIn?(): void;
}): ChatHost {
  const { taskId, refresh, track } = input;
  const { ops, native } = input.client;
  const step = async <T,>(work: () => Promise<T>): Promise<T> => {
    const result = await track(work);
    await refresh();
    return result;
  };
  const writing: ChatWriting = {
    send: async (message) => {
      await track(() => (message.side === 'SIDE' || (message.chatId && input.detail?.chats.some((chat) => chat.id === message.chatId && chat.kind === 'SIDE'))
        ? ops.sendSideChatMessage({ ...message, taskId, side: 'SIDE' }) : ops.sendChatMessage({ ...message, taskId })));
      await refresh();
    },
    edit: (change) => step(() => ops.editChatMessage({ ...change, taskId })),
    hold: (change) => ops.holdChatMessage({ ...change, taskId }),
    resend: (id) => step(() => ops.resendChatMessage({ taskId, id })),
    resume: (chatId) => step(() => ops.resumeChat({ taskId, chatId })),
    stop: (chatId, options) => step(() => ops.stopChat({ taskId, chatId, ...(options?.force ? { force: true } : {}) })),
    startNow: (chatId) => step(() => ops.startChatNow({ taskId, chatId })),
    allow: (id) => step(() => ops.allowChatMessage({ taskId, id })),
    answer: async (request, decision) => { await step(() => ops.respondToInteraction({ taskId, runId: request.runId, interactionRequestId: request.id, decision })); },
    versions: {
      preview: (messageId) => ops.previewGoingBack({ taskId, messageId }),
      goBack: async (change) => { await step(() => ops.goBackInChat({ ...change, taskId })); },
      takesFiles: true,
      returnTo: (version) => step(() => ops.returnToChatVersion({ taskId, version })),
      branch: async (runId) => {
        const branch = await track(() => ops.branchChat({ taskId, runId }));
        input.openChat(branch.taskId);
      }
    },
    warm: input.warm,
    files: {
      onStageBatch: ops.stageTaskAttachmentBatch,
      onDiscard: (draftId) => ops.discardTaskAttachmentDraft({ draftId }),
      readClipboardImage: native.readClipboardImage,
      readDraft: (attachmentId, draftId) => ops.readTaskAttachment({ attachmentId, ...(draftId ? { draftId } : {}) })
    }
  };
  return {
    taskId, writing, ...input.drafts, ...(input.agents ? { agents: input.agents } : {}),
    update: (change) => step(() => ops.updateChat({ ...change, taskId })),
    removeChat: (chatId) => {
      // Its unsent words go with it, and are not written again after.
      input.drafts.onDraft(chatId, '');
      return step(() => ops.removeChat({ taskId, chatId }));
    },
    waits: (chat) => ops.readChatWaits({ ...chat, taskId }),
    readAttachment: (attachmentId) => ops.readTaskAttachment({ attachmentId }),
    readArtifact: (artifactId) => ops.readArtifact({ taskId, artifactId }),
    readTurnDiff: async (runId) => (await ops.readTurnDiff({ taskId, runId })).diff,
    openChat: input.openChat,
    ...(input.openFile ? { openFile: input.openFile } : {}),
    ...(input.signIn ? { signIn: input.signIn } : {}),
    suggest: {
      commands: (chatId) => ops.listChatCommands({ taskId, chatId }),
      files: (query) => ops.searchChatFiles({ taskId, query }),
      chats: async (query) => (await ops.listChats({ query })).filter((chat) => chat.taskId !== taskId && !chat.archived).slice(0, 5)
        .map((chat) => ({ chatId: chat.chatId, title: chat.title }))
    }
  };
}

/**
 * The chats of a runner's task through the hub. Its driver writes in the main chat, and everyone who
 * reads the repository asks in side chats of their own. `command` turns a refusal into words.
 */
export function hubChatHost(input: {
  client: HubHostClient;
  taskId: string;
  detail: ChatRecords | undefined;
  driving: boolean;
  drafts: Pick<ChatHost, 'draft' | 'onDraft'>;
  agents: ChatHost['agents'];
  away?: string;
  answersWith?: string;
  kept?: Pick<ChatHost, 'keeps' | 'kept' | 'onDismissKept'>;
  mayChange?: ChatHost['mayChange'];
  /** The driver's choice of agent and model as the runner takes it. */
  choice(settings: AgentExecutionSettings | undefined): TaskModelChoice | undefined;
  warm(): void;
  refresh(): Promise<unknown>;
  command<T>(op: string, work: () => Promise<T>, carriesFiles?: boolean): Promise<T>;
}): ChatHost {
  const { taskId, command, driving, client } = input;
  const { remote, ops } = client;
  const read = async <T,>(op: string, work: () => Promise<T>): Promise<T> => {
    const result = await command(op, work);
    await input.refresh();
    return result;
  };
  const readFile = (attachmentId: string, draftId?: string) => readRemoteAttachment(
    (page) => ops.readTaskAttachment(page as never), { taskId, attachmentId, ...(draftId ? { draftId } : {}) }
  );
  const isSide = (chatId: string | undefined) => Boolean(chatId && chatId !== taskId && input.detail?.chats.find((chat) => chat.id === chatId)?.kind !== 'PREVIEW');
  const writing: ChatWriting = {
    send: async (message) => {
      // A message goes under its own id: sent again, it is the same message.
      if (message.side === 'SIDE' || (!message.side && isSide(message.chatId))) {
        await read('sendSideChatMessage', () => remote.sendSideChatMessage({
          taskId, chatId: message.chatId!, side: 'SIDE', id: message.id, text: message.text, ...(message.subject ? { subject: message.subject } : {})
        }, { commandId: message.id }));
        return;
      }
      const choice = input.choice(message.settings);
      await read('sendChatMessage', () => command('sendChatMessage', () => remote.sendChatMessage({
        taskId, id: message.id, text: message.text, ...(message.chatId && message.chatId !== taskId ? { chatId: message.chatId } : {}),
        ...(message.side === 'PREVIEW' ? { side: message.side } : {}), ...(message.delivery ? { delivery: message.delivery } : {}), ...(message.stopFirst ? { stopFirst: true } : {}),
        ...(message.reviewRequest ? { reviewRequest: message.reviewRequest } : {}), ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}),
        ...(choice ? { choice } : {})
      }, { commandId: message.id }), Boolean(message.attachmentDraftId)));
    },
    edit: (change) => read('editChatMessage', () => remote.editChatMessage({ taskId, ...change })),
    hold: (change) => command('holdChatMessage', () => remote.holdChatMessage({ taskId, ...change })),
    resend: (id) => read('resendChatMessage', () => remote.resendChatMessage({ taskId, id })),
    resume: (chatId) => read('resumeChat', () => remote.resumeChat({ taskId, chatId })),
    stop: (chatId, options) => (isSide(chatId)
      ? read('stopSideChat', () => remote.stopSideChat({ taskId, chatId }))
      : read('stopChat', () => remote.stopChat({ taskId, chatId, ...(options?.force ? { force: true } : {}) }))),
    startNow: (chatId) => read('startChatNow', () => remote.startChatNow({ taskId, chatId })),
    allow: (id) => read('allowChatMessage', () => remote.allowChatMessage({ taskId, id })),
    answer: (request, decision) => command('respondToInteraction',
      () => remote.respondToInteraction({ taskId, runId: request.runId, interactionRequestId: request.id, decision })),
    ...(driving ? {
      versions: {
        preview: (messageId: string) => ops.previewGoingBack({ taskId, messageId }),
        goBack: async (change: { messageId: string; id: string; text: string; restoreFiles: boolean }) => {
          await read('goBackInChat', () => remote.goBackInChat({ taskId, ...change }, { commandId: change.id }));
        },
        returnTo: (version: string) => read('returnToChatVersion', () => remote.returnToChatVersion({ taskId, version }))
      },
      warm: input.warm,
      files: {
        // The files go with the call, in parts, from the person's own machine.
        onStageBatch: async (request) => {
          const { input: batch, bytes } = await attachmentBatchCall(taskId, request);
          return command('stageTaskAttachmentBatch', () => remote.stageTaskAttachmentBatch(batch, { bytes }));
        },
        onDiscard: (draftId: string) => command('discardTaskAttachmentDraft', () => remote.discardTaskAttachmentDraft({ taskId, draftId })),
        readClipboardImage: client.native.readClipboardImage,
        readDraft: (attachmentId: string, draftId: string | undefined) => readFile(attachmentId, draftId)
      }
    } satisfies Partial<ChatWriting> : {})
  };
  return {
    taskId, writing, ...input.drafts, ...(input.agents ? { agents: input.agents } : {}),
    ...(input.away ? { away: input.away } : {}), ...(input.answersWith ? { answersWith: input.answersWith } : {}),
    ...(driving ? {} : { mainIsRead: true }), ...input.kept, ...(input.mayChange ? { mayChange: input.mayChange } : {}),
    operated: true,
    update: async ({ settings, ...change }) => {
      const choice = settings ? input.choice(settings) : settings;
      await command('updateChat', () => remote.updateChat({ taskId, ...change, ...(choice !== undefined ? { choice } : {}) }));
      if (change.draft === undefined) await input.refresh();
    },
    removeChat: (chatId) => {
      input.drafts.onDraft(chatId, '');
      return read('removeChat', () => remote.removeChat({ taskId, chatId }));
    },
    waits: (chat) => ops.readChatWaits({ taskId, ...chat }),
    readAttachment: (attachmentId) => readFile(attachmentId),
    readArtifact: (artifactId) => ops.readArtifact({ taskId, artifactId }),
    readTurnDiff: async (runId) => (await ops.readTurnDiff({ taskId, runId })).diff,
    ...(driving ? {
      suggest: {
        commands: (chatId: string) => ops.listChatCommands({ taskId, chatId }),
        files: (query: string) => ops.searchChatFiles({ taskId, query }),
        chats: async () => []
      }
    } : {})
  };
}

/**
 * One host object for as long as what it offers stays the same: each call goes to the latest
 * binding, so a keystroke or a new read of the task draws no finished turn again.
 */
export function useStableChatHost(latest: ChatHost | undefined): ChatHost | undefined {
  const current = useRef(latest);
  current.current = latest;
  const shape = latest ? shapeOf(latest) : '';
  return useMemo(() => (current.current ? facade(() => current.current as unknown as Bag, current.current as unknown as Bag) as unknown as ChatHost : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shape, latest?.taskId, latest?.agents, latest?.away, latest?.answersWith, latest?.keeps, latest?.kept]);
}

type Bag = Record<string, unknown>;
const GROUPS = new Set(['writing', 'versions', 'files', 'suggest']);

function shapeOf(value: object): string {
  return Object.entries(value).filter(([, entry]) => entry !== undefined)
    .map(([key, entry]) => (GROUPS.has(key) ? `${key}(${shapeOf(entry as object)})` : key)).sort().join();
}

function facade(read: () => Bag, sample: Bag): Bag {
  return Object.fromEntries(Object.entries(sample).filter(([, entry]) => entry !== undefined).map(([key, entry]) => {
    if (typeof entry === 'function') return [key, (...args: unknown[]) => (read()[key] as (...input: unknown[]) => unknown)(...args)];
    return [key, GROUPS.has(key) ? facade(() => read()[key] as Bag, entry as Bag) : entry];
  }));
}
