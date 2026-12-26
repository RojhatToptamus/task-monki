import { useRef } from 'react';
import { Icon } from '../parts/Icon';
import { isWorkRepository, type AgentModel, type TaskAttachmentRecord } from '../../shared/contracts';
import {
  type AttachmentDraftSnapshot,
  type ClipboardAttachmentImage,
  type DiscardTaskAttachmentDraftRequest,
  type StageTaskAttachmentBatchRequest
} from '../../shared/attachments';
import type { DesignProjectDetail } from '../model/designs';
import { formatAttachmentBytes } from '../model/taskAttachmentDraft';
import { Attachment } from '../parts/Attachment';
import { useDialogFocusBoundary } from '../parts/dialogFocus';
import { Tooltip } from '../parts/Tooltip';
import { useTaskAttachments } from './useTaskAttachments';
import { ActionButton } from '../parts/Button';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { FieldError } from '../parts/Field';
import { PanelHead } from '../parts/Pane';
import { SectionHead } from '../parts/Section';
import { Empty } from '../parts/Empty';
import { Disclosure } from '../parts/Disclosure';

export function DesignFilesDrawer({
  project,
  models,
  selectedReferenceIds,
  onSelectionChange,
  onClose,
  onStageAttachmentBatch,
  onDiscardAttachmentDraft,
  onReadClipboardImage,
  onPreviewOpenChange,
  onAddReferences,
  onRemoveReference,
  onImportReferenceAsset
}: {
  project: DesignProjectDetail;
  models: AgentModel[];
  selectedReferenceIds: string[];
  onSelectionChange(referenceIds: string[]): void;
  onClose(): void;
  onPreviewOpenChange(open: boolean): void;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(input: DiscardTaskAttachmentDraftRequest): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onAddReferences(attachmentDraftId: string): Promise<void>;
  onRemoveReference(referenceId: string): Promise<void>;
  onImportReferenceAsset(referenceId: string): Promise<void>;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const chooseFilesRef = useRef<HTMLButtonElement>(null);
  const selectedModel = models.find(
    (model) =>
      model.runtimeId === project.task.runtimeId &&
      model.model === project.task.agentSettings?.model
  );
  // Adding references, and a step on one reference: each says why it failed where it was taken.
  const add = useAction();
  const submitting = Boolean(add.running);
  const referenceStep = useAction();
  const attachments = useTaskAttachments({
    enabled: true,
    blocked: submitting,
    model: selectedModel,
    onStageBatch: onStageAttachmentBatch,
    onDiscard: (draftId) => onDiscardAttachmentDraft({ draftId }),
    onReadClipboardImage
  });
  const activeReferences = project.references.filter(
    (reference) => reference.state === 'ACTIVE'
  );
  const inactiveReferences = project.references.filter(
    (reference) => reference.state === 'INACTIVE'
  );
  const assetImportBlocked = Boolean(
    (project.currentRun &&
      [
        'QUEUED',
        'STARTING',
        'RUNNING',
        'AWAITING_APPROVAL',
        'AWAITING_USER_INPUT',
        'INTERRUPTING',
        'RECOVERY_REQUIRED'
      ].includes(project.currentRun.status)) ||
      project.turns.some((turn) => turn.outcome === undefined)
  );

  useDialogFocusBoundary({
    dialogRef,
    initialFocusRef: chooseFilesRef,
    busy: submitting || Boolean(referenceStep.running),
    trapFocus: false,
    onClose
  });

  const addReferences = async () => {
    if (attachments.activeItems.length === 0) return;
    try {
      const draftId = await attachments.prepareForCreate();
      if (!draftId) return;
      await onAddReferences(draftId);
      await attachments.finishAdoption();
    } catch (caught) {
      await attachments.markCreateFailed(true);
      throw caught;
    }
  };

  return (
    <aside
      ref={dialogRef}
      id="design-files-drawer"
      className="tm-design-files"
      role="dialog"
      aria-labelledby="design-files-title"
      tabIndex={-1}
      onPaste={attachments.paste}
      onDragEnter={attachments.dragEnter}
      onDragOver={attachments.dragOver}
      onDragLeave={attachments.dragLeave}
      onDrop={attachments.drop}
    >
      <PanelHead id="design-files-title" title="Files and references">
        <Tooltip label="Close files and references"><button type="button" className="tm-iconbtn" aria-label="Close files and references" onClick={onClose}>
          <Icon name="close" />
        </button></Tooltip>
      </PanelHead>

      <div className="tm-design-files__body">
        <section className="tm-design-files__upload" aria-label="Add references">
          <div
            className={`tm-design-reference-add ${attachments.isDragging ? 'tm-design-reference-add--dragging' : ''}`}
          >
            <input
              ref={attachments.inputRef}
              className="task-attachment-input"
              type="file"
              multiple
              disabled={attachments.interactionBlocked}
              tabIndex={-1}
              aria-hidden="true"
              onChange={attachments.selectFiles}
            />
            <button
              ref={chooseFilesRef}
              type="button"
              disabled={attachments.interactionBlocked}
              onClick={() => attachments.inputRef.current?.click()}
            >
              <Icon name="plus" />
              <strong>Choose files</strong>
              <span>
                {attachments.isReadingClipboardImage
                  ? 'Reading clipboard…'
                  : attachments.activeItems.length > 0
                    ? `${attachments.activeItems.length} selected`
                    : 'or drop here'}
              </span>
            </button>
          </div>
          {attachments.items.length > 0 ? (
            <ul className="task-attachments" aria-label="References to add">
              {attachments.items.map((item) => (
                <Attachment
                onPreviewOpenChange={onPreviewOpenChange}
                  key={item.clientId}
                  item={item}
                  disabled={submitting}
                  onRemove={() => void attachments.remove(item.clientId)}
                />
              ))}
            </ul>
          ) : null}
          <FieldError>{attachments.overflowError ?? attachments.modelError}</FieldError>
          {attachments.activeItems.length > 0 ? (
            <ActionButton action={add} className="primary-button tm-design-reference-add__submit" label="Add references" busyLabel="Adding…"
              disabled={attachments.busy || attachments.hasErrors || Boolean(attachments.modelError)} onRun={addReferences} />
          ) : null}
          <ActionError error={add.error} />
        </section>

        <section className="tm-design-files__section" aria-labelledby="design-active-references-title">
          <SectionHead id="design-active-references-title" title="In this task">
            {activeReferences.length > 0 ? (
              <button type="button" className="ghost-button button--sm"
                onClick={() => onSelectionChange(selectedReferenceIds.length > 0 ? [] : activeReferences.map((reference) => reference.id))}>
                {selectedReferenceIds.length > 0 ? 'Select none' : 'Select all'}
              </button>
            ) : null}
          </SectionHead>
          {activeReferences.length > 0 ? <p className="tm-design-files__note">Selected files go with your next message.</p> : null}
          {activeReferences.length === 0 ? (
            <Empty size="sm">No references in this Design.</Empty>
          ) : (
            <ul className="tm-design-reference-list">
              {activeReferences.map((reference) => (
                <DesignReferenceRow
                  key={reference.id}
                  attachment={attachmentForReference(project, reference.attachmentId)}
                  assetPath={reference.projectAssetPath}
                  selected={selectedReferenceIds.includes(reference.id)}
                  held={Boolean(referenceStep.running)}
                  importing={referenceStep.state(`import:${reference.id}`).busy}
                  removing={referenceStep.state(`remove:${reference.id}`).busy}
                  importDisabled={assetImportBlocked || isWorkRepository(project.repository)}
                  onSelectedChange={(selected) =>
                    onSelectionChange(
                      selected
                        ? [...new Set([...selectedReferenceIds, reference.id])]
                        : selectedReferenceIds.filter((id) => id !== reference.id)
                    )
                  }
                  onImport={() => void referenceStep.run(() => onImportReferenceAsset(reference.id), `import:${reference.id}`)}
                  onRemove={() => void referenceStep.run(() => onRemoveReference(reference.id), `remove:${reference.id}`)}
                />
              ))}
            </ul>
          )}
          {inactiveReferences.length > 0 ? (
            <Disclosure label={`${inactiveReferences.length} removed`}>
              <ul className="tm-design-reference-list">
                {inactiveReferences.map((reference) => {
                  const attachment = attachmentForReference(project, reference.attachmentId);
                  return (
                    <li key={reference.id} className="tm-design-reference-row tm-design-reference-row--inactive">
                      <span className="tm-design-reference-row__preview" aria-hidden="true">
                        <Icon name={attachment.kind === 'image' ? 'picture' : 'file-text'} />
                      </span>
                      <span>
                        <strong title={attachment.displayName}>{attachment.displayName}</strong>
                        <small>
                          Removed{reference.projectAssetPath ? ` from ${reference.projectAssetPath}` : ''}
                        </small>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          ) : null}
        </section>

        <Disclosure label="Project files" end={project.projectFiles.length}>
          {project.projectFiles.length === 0 ? (
            <Empty size="sm">No project files found.</Empty>
          ) : (
            <ul className="tm-design-project-files">
              {project.projectFiles.map((file) => (
                <li key={file.path}>
                  <span title={file.path}>{file.path}</span>
                  <small>{formatAttachmentBytes(file.byteCount)}</small>
                </li>
              ))}
            </ul>
          )}
          {project.projectFilesTruncated ? (
            <p className="tm-design-files__note">Only the first 500 files are shown.</p>
          ) : null}
        </Disclosure>
        <ActionError error={referenceStep.error} />
      </div>
    </aside>
  );
}

function DesignReferenceRow({
  attachment,
  assetPath,
  selected,
  held,
  importing,
  removing,
  importDisabled,
  onSelectedChange,
  onImport,
  onRemove
}: {
  attachment: TaskAttachmentRecord;
  assetPath?: string;
  selected: boolean;
  /** A reference's step runs; the one pressed holds its press. */
  held: boolean;
  importing: boolean;
  removing: boolean;
  importDisabled: boolean;
  onSelectedChange(selected: boolean): void;
  onImport(): void;
  onRemove(): void;
}) {
  return (
    <li className={`tm-design-reference-row ${selected ? 'tm-design-reference-row--selected' : ''}`}>
      <label>
        <input
          type="checkbox"
          checked={selected}
          disabled={importing || removing}
          onChange={(event) => onSelectedChange(event.target.checked)}
        />
        <span className="tm-design-reference-row__preview" aria-hidden="true">
          <Icon name={attachment.kind === 'image' ? 'picture' : 'file-text'} />
        </span>
        <span>
          <strong title={attachment.displayName}>{attachment.displayName}</strong>
          <small>
            {assetPath ?? `${formatAttachmentBytes(attachment.byteCount)}, read-only`}
          </small>
        </span>
      </label>
      <div className="tm-design-reference-row__actions">
        {!assetPath && !importDisabled ? (
          <Tooltip label="Copy into the project, for the agent to edit">
            <button type="button" className="tm-iconbtn tm-iconbtn--sm" aria-label="Import" disabled={held && !importing} aria-busy={importing || undefined} onClick={onImport}>
              <Icon name="import" size={13} />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip label="Remove">
          <button type="button" className="tm-iconbtn tm-iconbtn--sm" aria-label="Remove" disabled={held && !removing} aria-busy={removing || undefined} onClick={onRemove}>
            <Icon name="close" size={13} />
          </button>
        </Tooltip>
      </div>
    </li>
  );
}

function attachmentForReference(
  project: DesignProjectDetail,
  attachmentId: string
): TaskAttachmentRecord {
  const attachment = project.attachments.find(
    (candidate) => candidate.id === attachmentId
  );
  if (!attachment) throw new Error('A file is missing.');
  return attachment;
}
