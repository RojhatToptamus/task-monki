import type { AttachmentDraftSnapshot } from './attachments';
import type { AgentModelProviderId, AgentRuntimeId } from './agent';
import { UserFacingError } from './userFacingError';

export type DesignTurnMessageSource = 'TASK_PROMPT' | 'INLINE_MESSAGE';

export const DESIGN_LIMITS = {
  queuedTurns: 20,
  transcriptPageSize: 50,
  /** What the agent did in the shown turns, the newest first, as far as a page can carry it. */
  activityBytes: 512 * 1024,
  readyContextEntries: 8,
  draftBytes: 1024 * 1024
} as const;

export interface DesignSourceCheckpoint {
  repositoryId: string;
  worktreeId: string;
  branchName: string;
  expectedParentCommit: string;
  treeSha: string;
  candidateCommitSha?: string;
  indexTreeSha?: string;
}

export interface DesignOpenedCandidateCheckpoint {
  source: DesignSourceCheckpoint & { candidateCommitSha: string };
  previewGenerationId: string;
  target?: DesignPreviewTarget;
}

export interface DesignPreviewTarget {
  routeId: string;
  entryPath: string;
}

export interface StartDesignRequest { designId: string; acceptWorkspaceSnapshotId?: string }
export interface InspectDesignRepositoryRequest { repositoryId: string }
export interface UpdateDesignPreviewTargetRequest {
  designId: string;
  target: DesignPreviewTarget;
}
export function validateDesignPreviewTarget(target: DesignPreviewTarget): void {
  if (!target || typeof target.routeId !== 'string' || !target.routeId.trim() || target.routeId.length > 128) {
    throw new UserFacingError('Select a Preview route.');
  }
  validateDesignEntryPath(target.entryPath);
}

export function validateDesignEntryPath(entryPath: unknown): asserts entryPath is string {
  if (typeof entryPath !== 'string' || entryPath.length > 2048 || !entryPath.startsWith('/') ||
      entryPath.startsWith('//') || /[\\\u0000-\u0020]/u.test(entryPath) ||
      new URL(entryPath, 'http://design.local').origin !== 'http://design.local') {
    throw new UserFacingError('The application path must begin with / and remain within its Preview route.');
  }
}

export type DesignTurnCheckpoint =
  | { boundary: 'QUEUED' }
  | { boundary: 'RUN_LINKED' }
  | { boundary: 'POST_RUN_EVIDENCE_RECORDED'; gitSnapshotId: string }
  | { boundary: 'SOURCE_CAPTURED'; source: DesignSourceCheckpoint }
  | {
      boundary: 'REF_UPDATED_INDEX_PENDING';
      source: DesignSourceCheckpoint & { candidateCommitSha: string };
    }
  | {
      boundary: 'INDEX_REPAIRED';
      source: DesignSourceCheckpoint & { candidateCommitSha: string };
    }
  | {
      boundary: 'PREVIEW_CANDIDATE_READY';
      previewGenerationId: string;
      commitSha: string;
    };

export type DesignTurnOutcome =
  | 'READY'
  | 'NO_CHANGE'
  | 'FAILED'
  | 'CANCELED'
  | 'NEEDS_ATTENTION';

export interface DesignTurn {
  id: string;
  designId: string;
  clientMessageId: string;
  order: number;
  messageSource: DesignTurnMessageSource;
  messageArtifactId?: string;
  attachmentDraftId?: string;
  referenceIds: string[];
  runId?: string;
  checkpoint?: DesignTurnCheckpoint;
  finalOpenedCandidate?: DesignOpenedCandidateCheckpoint;
  outcome?: DesignTurnOutcome;
  failureReason?: string;
  createdAt: string;
  settledAt?: string;
}

export interface DesignReference {
  id: string;
  designId: string;
  attachmentId: string;
  role: 'REFERENCE' | 'PROJECT_ASSET_SOURCE';
  state: 'ACTIVE' | 'INACTIVE';
  sourceDraftId?: string;
  firstDeliveredAt?: string;
  projectAssetPath?: string;
  createdAt: string;
  deactivatedAt?: string;
}

export interface DesignProjectFile {
  path: string;
  byteCount: number;
}

interface DesignRevisionBase {
  id: string;
  designId: string;
  ordinal: number;
  commitSha: string;
  routeId: string;
  createdAt: string;
  /** Original verification identity, retained independently of runtime pruning. */
  verificationGenerationId?: string;
  target?: DesignPreviewTarget;
}

export type DesignRevision = DesignRevisionBase &
  (
    | {
        changeSource: 'AGENT_TURN';
        turnId: string;
        runId: string;
      }
    | {
        changeSource: 'RESTORE';
        sourceRevisionId: string;
        clientActionId: string;
      }
    | {
        changeSource: 'DUPLICATE';
      }
  );

export type DesignRestoreCheckpoint =
  | { boundary: 'RECORDED' }
  | {
      boundary: 'SOURCE_CAPTURED';
      expectedParentCommit: string;
      treeSha: string;
    }
  | {
      boundary: 'COMMIT_PUBLISHED';
      expectedParentCommit: string;
      treeSha: string;
      targetCommitSha: string;
    }
  | {
      boundary: 'WORKTREE_MATERIALIZED';
      targetCommitSha: string;
    }
  | {
      boundary: 'PREVIEW_CANDIDATE_READY';
      targetCommitSha: string;
      previewGenerationId: string;
    };

export type DesignDuplicateCheckpoint =
  | { boundary: 'TARGET_CREATED' }
  | { boundary: 'WORKTREE_CREATED' }
  | {
      boundary: 'PREVIEW_CANDIDATE_READY';
      previewGenerationId: string;
    };

interface DesignSourceActionBase {
  id: string;
  designId: string;
  clientActionId: string;
  sourceRevisionId: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export type DesignSourceAction = DesignSourceActionBase &
  (
    | {
        kind: 'RESTORE';
        checkpoint: DesignRestoreCheckpoint;
      }
    | {
        kind: 'DUPLICATE';
        targetDesignId: string;
        checkpoint: DesignDuplicateCheckpoint;
      }
  );

export interface CreateDesignRequest {
  source?: { kind: 'BLANK' } | {
    kind: 'EXISTING_REPOSITORY';
    repositoryId: string;
    baseRef?: string;
    expectedBaseSha: string;
  };
  agentProfileId?: string;
  brief: string;
  creationToken: string;
  runtimeId: AgentRuntimeId;
  model?: string;
  modelProvider?: AgentModelProviderId;
  reasoningEffort?: string;
  attachmentDraftId?: string;
}

export interface SubmitDesignTurnRequest {
  designId: string;
  clientMessageId: string;
  message: string;
  referenceIds: string[];
  attachmentDraftId?: string;
}

export interface AddDesignReferencesRequest {
  designId: string;
  attachmentDraftId: string;
}

export interface RemoveDesignReferenceRequest {
  designId: string;
  referenceId: string;
}

export interface ImportDesignReferenceAssetRequest {
  designId: string;
  referenceId: string;
}

export interface CancelDesignTurnRequest {
  designId: string;
  turnId: string;
}

export interface ListDesignConversationRequest {
  designId: string;
  beforeCursor?: string;
  limit?: number;
}

export interface DesignConversationPage {
  entries: DesignConversationEntry[];
  /** The same turns as a chat. */
  chat: import('./contracts').ConversationRecords;
  previousCursor?: string;
}

export interface DesignDraftRecord {
  designId: string;
  recordRevision: number;
  body: string;
  referenceIds: string[];
  attachmentDraftId?: string;
  /** Current staging metadata, resolved by the service instead of copied into the draft file. */
  attachmentDraft?: AttachmentDraftSnapshot;
  updatedAt: string;
}

/**
 * A saved draft as its saver reads it back through a hub: everything but the words, which
 * they sent, so the answer stays small whatever the draft holds.
 */
export type DesignDraftSaved = Omit<DesignDraftRecord, 'body'>;

export interface SaveDesignDraftRequest {
  designId: string;
  expectedRevision: number;
  body: string;
  referenceIds: string[];
  attachmentDraftId?: string;
}

export interface ReadDesignDraftAttachmentRequest {
  designId: string;
  attachmentId: string;
}

export interface DeleteDesignDraftRequest {
  designId: string;
  expectedRevision: number;
}

export interface RestartDesignPreviewRequest {
  designId: string;
  revisionId?: string;
}

export interface RestoreDesignRevisionRequest {
  designId: string;
  revisionId: string;
  clientActionId: string;
}

export interface DuplicateDesignRequest {
  designId: string;
  revisionId: string;
  clientActionId: string;
}

export interface RenameDesignRequest {
  designId: string;
  title: string;
}

export interface ArchiveDesignRequest {
  designId: string;
}

export type DesignStatus =
  | 'STARTING'
  | 'READY'
  | 'UPDATING'
  | 'NEEDS_INPUT'
  | 'NEEDS_ATTENTION'
  | 'ARCHIVED';

export interface DesignCanvasTarget {
  generationId: string;
  routeId: string;
  /** The canvas revision this target is (`designCanvasRevision`): which the canvas shows, and loads afresh when it changes. */
  revision: string;
  revisionId?: string;
}

/**
 * The canvas revision of a preview generation: the candidate the agent checks, then the
 * same generation once published, are two revisions, since the published one is served by
 * another attempt.
 */
export function designCanvasRevision(generationId: string, published: boolean): string {
  return `${generationId}:${published ? 'published' : 'candidate'}`;
}

export interface DesignCanvasProjection {
  state: 'EMPTY' | 'UPDATING' | 'PREVIEWING' | 'READY' | 'RESTART_REQUIRED';
  target?: DesignCanvasTarget;
  detail?: string;
}

export interface DesignActionAvailability {
  canRefine: boolean;
  refineDisabledReason?: string;
  queuedTurnCount: number;
  canStop: boolean;
  stopTurnId?: string;
  canRestart: boolean;
  canRestore: boolean;
  canDuplicate: boolean;
  canArchive: boolean;
  canDelete: boolean;
  deleteDisabledReason?: string;
}

export interface DesignOrigin {
  designId: string;
  revisionId: string;
  designTitle?: string;
  revisionOrdinal?: number;
}

export interface DesignListItem extends Pick<import('./chat').ChatListEntry, 'needs' | 'command' | 'failed' | 'unread' | 'answered' | 'pinned' | 'worktree'> {
  id: string;
  title: string;
  runtimeId: string;
  /** The person's repository that it is drawn for; absent for one of its own. */
  repositoryId?: string;
  status: DesignStatus;
  latestRevision?: DesignRevision;
  /** The last change that a person would notice. */
  updatedAt: string;
}

export interface DesignConversationEntry {
  turn: DesignTurn;
  userMessage: string;
  assistantMessage?: string;
  readyRevision?: DesignRevision;
}

export interface DesignReadyContextEntry {
  revision: DesignRevision;
  userRequest?: string;
  sourceRevisionOrdinal?: number;
}
