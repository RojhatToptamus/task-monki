import { ATTACHMENT_MAX_INPUT_BYTES, attachmentBatch, command, id, object, query } from './spec';
import type { RemoteAttachmentBatchInput, RemoteAttachmentDraftInput, RemoteAttachmentReadInput } from './remoteInputs';
import { attachmentDraftResult } from './remoteInputs';
import type { AttachmentContent, AttachmentDraftSnapshot, DiscardTaskAttachmentDraftRequest, ReadTaskAttachmentRequest, StageTaskAttachmentBatchRequest } from '../../attachments';

/**
 * Attachment drafts and their files. Through a hub a draft is its stager's, for the task they staged
 * it on: a batch's bytes follow its call in parts, and a file is read a page at a time.
 */
export const ATTACHMENTS_OPERATIONS = {
  stageTaskAttachmentBatch: command<StageTaskAttachmentBatchRequest, AttachmentDraftSnapshot, RemoteAttachmentBatchInput, AttachmentDraftSnapshot>({
    parse: attachmentBatch,
    maxInputBytes: ATTACHMENT_MAX_INPUT_BYTES,
    remote: { access: 'drive', delivery: 'live', result: attachmentDraftResult }
  }),
  getAttachmentDraft: query<string, AttachmentDraftSnapshot, RemoteAttachmentDraftInput>({
    parse: id('the id'),
    remote: { access: 'drive' }
  }),
  discardTaskAttachmentDraft: command<DiscardTaskAttachmentDraftRequest, void, RemoteAttachmentDraftInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub a page of the file from `offset` (`AttachmentPage`), which the client puts together. */
  readTaskAttachment: query<ReadTaskAttachmentRequest, AttachmentContent, RemoteAttachmentReadInput>({
    parse: object('the request'),
    fromStores: true,
    remote: { access: 'readCode' }
  }),
} as const;
