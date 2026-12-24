import { exactKeys, record } from '../validation';
import { command, object, optionalObject, query, type HostCall } from './spec';
import type { RemoteCancelDiscourseAcceptedSendInput, RemoteConfirmDiscourseWaveContextInput, RemoteCreateDiscourseConversationInput, RemoteDeleteDiscourseConversationInput, RemoteDeleteDiscourseDraftInput, RemoteDiscourseAcceptedSendInput, RemoteDiscourseConversationInput, RemoteDiscourseMessageByClientIdInput, RemoteListDiscourseConversationsInput, RemoteListDiscourseMessagesInput, RemoteNoDiscourseInput, RemotePreviewDiscourseContextInput, RemoteRenameDiscourseConversationInput, RemoteSaveDiscourseDraftInput, RemoteSendDiscourseMessageInput, RemoteSetDiscourseConversationArchivedInput, RemoteSetDiscourseConversationReadInput, RemoteSetPinnedDiscourseContextInput, RemoteStopDiscourseWaveInput, RemoteTombstoneDiscourseMessageInput } from './discourseInputs';
import { discourseMentionCatalogResult } from './discourseInputs';
import type * as D from '../../discourse';

/** A conversation, by its id: what reads it. */
export interface DiscourseConversationRequest { conversationId: string }

/** No input: a page sends nothing, or an empty object, on every host. */
function nothing(input: unknown): void {
  if (input !== undefined && input !== null) exactKeys(record(input, 'the request'), [], [], 'the request');
}

/** A call on a runner for its sender's own Discourse: answered by its call. */
const PERSON_CALL: HostCall = { access: 'readCode' };

/**
 * Discourse conversations, their messages, drafts, context and waves. Through a hub each is a
 * call on the runner, never on a task (`onHost`): anyone who reads the repository calls it, for their
 * own conversations and drafts alone, which the runner checks by the verified sender; it is answered
 * by its call and never kept. Every agent runs on the runner's own runtime and model, and no files go
 * with a message there.
 */
export const DISCOURSE_OPERATIONS = {
  listDiscourseConversations: query<D.ListDiscourseConversationsRequest | undefined, D.DiscourseConversationPage, RemoteListDiscourseConversationsInput>({
    parse: optionalObject('the request'),
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  /** By an object naming the conversation on every host, as a hub's call names it. */
  getDiscourseConversation: query<DiscourseConversationRequest, D.DiscourseConversationAggregateRecord, RemoteDiscourseConversationInput>({
    parse: object('the request'),
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  listDiscourseMessages: query<D.ListDiscourseMessagesRequest, D.DiscourseMessagePage, RemoteListDiscourseMessagesInput>({
    parse: object('the request'),
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  /** How a send whose answer was lost is found again. */
  getDiscourseMessageByClientId: query<D.GetDiscourseMessageByClientIdRequest, D.DiscourseMessageRecord | null, RemoteDiscourseMessageByClientIdInput>({
    parse: object('the request'),
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  /** Through a hub the runner's tasks and repositories by name, never by its paths, and no runtime's state (`discourseMentionCatalogResult`). */
  getDiscourseMentionCatalog: query<void, D.DiscourseMentionCatalogSnapshot, RemoteNoDiscourseInput, D.DiscourseMentionCatalogSnapshot>({
    parse: nothing,
    remote: { access: 'readCode', onHost: PERSON_CALL, result: discourseMentionCatalogResult }
  }),
  createDiscourseConversation: command<D.CreateDiscourseConversationRequest, D.DiscourseConversationRecord, RemoteCreateDiscourseConversationInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  /** Through a hub it prepares the wave and queues its agents' turns, never waiting for their answers. */
  sendDiscourseMessage: command<D.SendDiscourseMessageRequest, D.SendDiscourseMessageResult, RemoteSendDiscourseMessageInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  resumeDiscourseAcceptedSend: command<D.ResumeDiscourseAcceptedSendRequest, D.SendDiscourseMessageResult, RemoteDiscourseAcceptedSendInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  cancelDiscourseAcceptedSend: command<D.CancelDiscourseAcceptedSendRequest, D.DiscourseConversationAggregateRecord, RemoteCancelDiscourseAcceptedSendInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  tombstoneDiscourseMessage: command<D.TombstoneDiscourseMessageRequest, D.DiscourseConversationRecord, RemoteTombstoneDiscourseMessageInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  setPinnedDiscourseContext: command<D.SetPinnedDiscourseContextRequest, D.DiscourseConversationAggregateRecord, RemoteSetPinnedDiscourseContextInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  previewDiscourseContext: query<D.PreviewDiscourseContextRequest, D.DiscourseContextPreview, RemotePreviewDiscourseContextInput>({
    parse: object('the request'),
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  saveDiscourseDraft: command<D.SaveDiscourseDraftRequest, D.DiscourseDraftRecord, RemoteSaveDiscourseDraftInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  listDiscourseDrafts: query<void, D.DiscourseDraftRecord[], RemoteNoDiscourseInput>({
    parse: nothing,
    remote: { access: 'readCode', onHost: PERSON_CALL }
  }),
  deleteDiscourseDraft: command<D.DeleteDiscourseDraftRequest, void, RemoteDeleteDiscourseDraftInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  renameDiscourseConversation: command<D.RenameDiscourseConversationRequest, D.DiscourseConversationRecord, RemoteRenameDiscourseConversationInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  setDiscourseConversationRead: command<D.SetDiscourseConversationReadRequest, D.DiscourseConversationRecord, RemoteSetDiscourseConversationReadInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  setDiscourseConversationArchived: command<D.SetDiscourseConversationArchivedRequest, D.DiscourseConversationRecord, RemoteSetDiscourseConversationArchivedInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  deleteDiscourseConversation: command<D.DeleteDiscourseConversationRequest, void, RemoteDeleteDiscourseConversationInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  stopDiscourseWave: command<D.StopDiscourseWaveRequest, D.DiscourseResponseWaveRecord, RemoteStopDiscourseWaveInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
  confirmDiscourseWaveContext: command<D.ConfirmDiscourseWaveContextRequest, D.DiscourseResponseWaveRecord, RemoteConfirmDiscourseWaveContextInput>({
    parse: object('the request'),
    remote: { access: 'readCode', delivery: 'live', onHost: PERSON_CALL }
  }),
} as const;

/** Whether `op` is one of Discourse's operations, which a runner serves for its sender's own conversations. */
export function isDiscourseOperation(op: string): op is keyof typeof DISCOURSE_OPERATIONS {
  return Object.hasOwn(DISCOURSE_OPERATIONS, op);
}
