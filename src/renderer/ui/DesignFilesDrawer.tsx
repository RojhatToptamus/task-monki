import { useRef } from 'react';
import { IconButton } from '../parts/IconButton';
import { Button } from '../parts/Button';
import { Checkbox } from '../parts/Checkbox';
import { Group } from '../parts/Group';
import { Line } from '../parts/Line';
import { List } from '../parts/List';
import { Row } from '../parts/Row';
import { Section } from '../parts/Section';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';
import { isWorkRepository, type AgentModel, type TaskAttachmentRecord } from '../../shared/contracts';
import {
  type AttachmentDraftSnapshot,
  type ClipboardAttachmentImage,
  type DiscardTaskAttachmentDraftRequest,
  type StageTaskAttachmentBatchRequest
} from '../../shared/attachments';
import type { DesignProjectDetail } from '../model/designs';
import { formatAttachmentBytes } from '../model/taskAttachmentDraft';
import { AddFiles, Attachment, Attachments } from '../parts/Attachment';
import { useDialogFocusBoundary } from '../parts/dialogFocus';
import { useTaskAttachments } from './useTaskAttachments';
import { ActionError } from '../parts/Notice';
import { useAction } from '../parts/useAction';
import { FieldError } from '../parts/Field';
import { Pane } from '../parts/Pane';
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

  const chosen = selectedReferenceIds.length > 0;
  return (
    <Pane ref={dialogRef} id="design-files-drawer" title="Files and references"
      steps={<IconButton icon="close" label="Close files and references" onPress={onClose} />}
      onPaste={attachments.paste} onDragEnter={attachments.dragEnter} onDragOver={attachments.dragOver} onDragLeave={attachments.dragLeave} onDrop={attachments.drop}>
      <Stack>
        <Stack gap="items" label="Add references">
          <AddFiles ref={chooseFilesRef} files={attachments} note={attachments.isReadingClipboardImage ? 'Reading clipboard…' : attachments.activeItems.length > 0 ? `${attachments.activeItems.length} selected` : 'or drop here'} />
          {attachments.items.length > 0 ? (
            <Attachments label="References to add">
              {attachments.items.map((item) => (
                <Attachment key={item.clientId} item={item} disabled={submitting} onPreviewOpenChange={onPreviewOpenChange} onRemove={() => void attachments.remove(item.clientId)} />
              ))}
            </Attachments>
          ) : null}
          <FieldError>{attachments.overflowError ?? attachments.modelError}</FieldError>
          {attachments.activeItems.length > 0 ? (
            <Button look="main" state={add.state()} busy="Adding…" disabled={attachments.busy || attachments.hasErrors || Boolean(attachments.modelError)} onPress={() => void add.run(addReferences)}>Add references</Button>
          ) : null}
          <ActionError error={add.error} />
        </Stack>

        <Section title="In this Design" steps={activeReferences.length > 0 ? (
          <Button onPress={() => onSelectionChange(chosen ? [] : activeReferences.map((reference) => reference.id))}>{chosen ? 'Select none' : 'Select all'}</Button>
        ) : null}>
          {activeReferences.length === 0 ? <Empty size="sm">No references</Empty> : <>
            <Text role="note" block>Selected files go with your next message.</Text>
            <Stack gap="items" list label="References">
              {activeReferences.map((reference) => {
                const attachment = attachmentForReference(project, reference.attachmentId);
                const importing = referenceStep.state(`import:${reference.id}`).busy;
                const removing = referenceStep.state(`remove:${reference.id}`).busy;
                const held = Boolean(referenceStep.running);
                return (
                  <Line key={reference.id} tools end={<>
                    {!reference.projectAssetPath && !assetImportBlocked && !isWorkRepository(project.repository) ? (
                      <IconButton icon="import" label="Copy into the project, for the agent to edit" busy={importing} disabled={held && !importing}
                        onPress={() => void referenceStep.run(() => onImportReferenceAsset(reference.id), `import:${reference.id}`)} />
                    ) : null}
                    <IconButton icon="close" label={`Remove ${attachment.displayName}`} busy={removing} disabled={held && !removing}
                      onPress={() => void referenceStep.run(() => onRemoveReference(reference.id), `remove:${reference.id}`)} />
                  </>}>
                    <Checkbox label={attachment.displayName} note={reference.projectAssetPath ?? `${formatAttachmentBytes(attachment.byteCount)}, read-only`}
                      checked={selectedReferenceIds.includes(reference.id)} disabled={importing || removing}
                      onChange={(selected) => onSelectionChange(selected
                        ? [...new Set([...selectedReferenceIds, reference.id])]
                        : selectedReferenceIds.filter((id) => id !== reference.id))} />
                  </Line>
                );
              })}
            </Stack>
          </>}
        </Section>

        <Stack gap="items">
          {inactiveReferences.length > 0 ? (
            <Disclosure label={`${inactiveReferences.length} removed`}>
              <Group label="Removed references"><List label="Removed references">
                {inactiveReferences.map((reference) => (
                  <Row key={reference.id} name={attachmentForReference(project, reference.attachmentId).displayName} {...(reference.projectAssetPath ? { note: `Removed from ${reference.projectAssetPath}` } : {})} />
                ))}
              </List></Group>
            </Disclosure>
          ) : null}
          <Disclosure label="Project files" end={project.projectFiles.length}>
            {project.projectFiles.length === 0 ? <Empty size="sm">No project files</Empty> : (
              <Group label="Project files"><List label="Project files">
                {project.projectFiles.map((file) => <Row key={file.path} code name={<Text title={file.path}>{file.path}</Text>} end={formatAttachmentBytes(file.byteCount)} />)}
              </List></Group>
            )}
            {project.projectFilesTruncated ? <Text role="note" block>Only the first 500 files are shown.</Text> : null}
          </Disclosure>
        </Stack>
        <ActionError error={referenceStep.error} />
      </Stack>
    </Pane>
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
