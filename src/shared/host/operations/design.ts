import { command, object, query } from './spec';
import type { RemoteCreateDesignInput, RemoteDeleteDesignDraftInput, RemoteDesignConversationInput, RemoteDesignDraftAttachmentInput, RemoteDesignInput, RemoteDesignReferenceInput, RemoteDesignReferencesInput, RemoteDesignRevisionInput, RemoteDesignTargetInput, RemoteDesignTurnInput, RemoteDesignTurnRefInput, RemoteRenameDesignInput, RemoteRestartDesignInput, RemoteSaveDesignDraftInput, RemoteStartDesignInput } from './remoteInputs';
import { designDraftSavedResult, designResult, designViewResult, type DesignResult } from './remoteInputs';
import type { AttachmentContent } from '../../attachments';
import type { DesignDetailSnapshot, DesignRepositoryInspection } from '../../contracts';
import type { CreateDesignRequest, DesignDraftRecord, DesignListItem, SubmitDesignTurnRequest } from '../../design';
import type { OpenPreviewRequest, OpenPreviewResult } from '../../preview';

/** A Design, by its id: what reads and the draft name. */
export interface DesignRequest { designId: string }

/**
 * Designs: their conversations, drafts, references, revisions and previews. Through a hub a
 * runner's Design is one of its tasks, of kind DESIGN: those who read the repository read it; its
 * driver works on it, as a task's driver does, each step live but a rename; a member who may drive
 * makes one in a runner's repository, under the id the hub reserves. What lists This computer's own
 * Designs, inspects a folder of its own or opens a Design in its browser stays its owner's.
 */
export const DESIGN_OPERATIONS = {
  /** Every Design of this host; with a query, those whose name or words hold it. */
  listDesigns: query<{ query?: string }, DesignListItem[]>({ parse: object('the request'), fromStores: true }),
  /**
   * Through a hub, without the runner's addresses or its own folders, and within
   * `DESIGN_VIEW_MAX_BYTES`, its older entries read through `listDesignConversation`.
   */
  getDesign: query<DesignRequest, DesignDetailSnapshot, RemoteDesignInput, DesignDetailSnapshot>({
    parse: object('the request'),
    remote: { access: 'readCode', result: designViewResult }
  }),
  listDesignConversation: query<import('../../design').ListDesignConversationRequest, import('../../contracts').DesignConversationPage, RemoteDesignConversationInput>({
    parse: object('the request'),
    remote: { access: 'readCode' }
  }),
  /**
   * Through a hub under the id the hub reserved, in one of the runner's repositories, on its current
   * branch, on the runtime and model its operator chose: the sender writes its brief alone.
   */
  createDesign: command<CreateDesignRequest, DesignDetailSnapshot, RemoteCreateDesignInput>({
    parse: object('the request'),
    // Its canvas is the desktop's own.
    needsScreen: () => true,
    remote: { access: 'create', delivery: 'held' }
  }),
  inspectDesignRepository: query<import('../../design').InspectDesignRepositoryRequest, DesignRepositoryInspection>({ parse: object('the request') }),
  updateDesignPreviewTarget: command<import('../../design').UpdateDesignPreviewTargetRequest, DesignDetailSnapshot, RemoteDesignTargetInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  startDesign: command<import('../../design').StartDesignRequest, DesignDetailSnapshot, RemoteStartDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub its retry key is the command id, and its turn runs within the runner's bounds for Design turns. */
  submitDesignTurn: command<SubmitDesignTurnRequest, DesignDetailSnapshot, RemoteDesignTurnInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub, only files the driver staged themselves. */
  addDesignReferences: command<import('../../design').AddDesignReferencesRequest, DesignDetailSnapshot, RemoteDesignReferencesInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  removeDesignReference: command<import('../../design').RemoveDesignReferenceRequest, DesignDetailSnapshot, RemoteDesignReferenceInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  importDesignReferenceAsset: command<import('../../design').ImportDesignReferenceAssetRequest, DesignDetailSnapshot, RemoteDesignReferenceInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  cancelDesignTurn: command<import('../../design').CancelDesignTurnRequest, DesignDetailSnapshot, RemoteDesignTurnRefInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** The composer's draft: one per Design, its driver's through a hub. */
  getDesignDraft: query<DesignRequest, DesignDraftRecord | null, RemoteDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  /** Through a hub a page of the file from `offset` (`AttachmentPage`), which the client puts together. */
  readDesignDraftAttachment: query<import('../../design').ReadDesignDraftAttachmentRequest, AttachmentContent, RemoteDesignDraftAttachmentInput>({
    parse: object('the request'),
    remote: { access: 'drive' }
  }),
  saveDesignDraft: command<import('../../design').SaveDesignDraftRequest, DesignDraftRecord, RemoteSaveDesignDraftInput, import('../../design').DesignDraftSaved>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: designDraftSavedResult }
  }),
  deleteDesignDraft: command<import('../../design').DeleteDesignDraftRequest, void, RemoteDeleteDesignDraftInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  restartDesignPreview: command<import('../../design').RestartDesignPreviewRequest, DesignDetailSnapshot, RemoteRestartDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub its retry key is the command id. */
  restoreDesignRevision: command<import('../../design').RestoreDesignRevisionRequest, DesignDetailSnapshot, RemoteDesignRevisionInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Through a hub its retry key is the command id; the copy stays on the runner, and its sender drives it. */
  duplicateDesign: command<import('../../design').DuplicateDesignRequest, DesignDetailSnapshot, RemoteDesignRevisionInput, DesignResult>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live', result: designResult }
  }),
  /** A new title acts on nothing running: kept for a runner that is away. */
  renameDesign: command<import('../../design').RenameDesignRequest, DesignDetailSnapshot, RemoteRenameDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'held' }
  }),
  archiveDesign: command<import('../../design').ArchiveDesignRequest, DesignDetailSnapshot, RemoteDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  /** Undoes the archive. */
  reopenDesign: command<import('../../design').ArchiveDesignRequest, DesignDetailSnapshot, RemoteDesignInput>({
    parse: object('the request'),
    remote: { access: 'drive', delivery: 'live' }
  }),
  openDesignPreview: command<OpenPreviewRequest, OpenPreviewResult>({ parse: object('the request') }),
} as const;
