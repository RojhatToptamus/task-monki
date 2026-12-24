import { useEffect, useState, type ReactNode } from 'react';
import type { AgentModel } from '../../shared/contracts';
import type { AttachmentDraftSnapshot } from '../../shared/attachments';
import { AttachmentComposerShell } from './AttachmentComposerShell';
import { useTaskAttachments, type TaskAttachmentController } from './useTaskAttachments';
import { useHost } from './hostContext';

/**
 * Mounted per conversation so pending file reads cannot cross composer scopes. Where the host takes
 * no files (`takesFiles` false: a runner) it offers none: no add control, no drop, no pasted file.
 */
export function DiscourseComposer({ draftId, blocked, model, validateModel, takesFiles = true, onPersistDraft, children, mode, actions }: {
  draftId?: string;
  blocked: boolean;
  model?: AgentModel;
  validateModel: boolean;
  takesFiles?: boolean;
  onPersistDraft(draftId: string | undefined): Promise<void>;
  children(files: TaskAttachmentController): ReactNode;
  mode: ReactNode;
  actions(files: TaskAttachmentController): ReactNode;
}) {
  const { ops, native } = useHost();
  const [restoringId] = useState(takesFiles ? draftId : undefined);
  const [initialDraft, setInitialDraft] = useState<AttachmentDraftSnapshot>();
  const [loadError, setLoadError] = useState<string>();
  useEffect(() => {
    if (!restoringId) return;
    let canceled = false;
    void ops.getAttachmentDraft(restoringId).then((draft) => {
      if (!canceled) setInitialDraft(draft);
    }).catch((error: unknown) => {
      if (!canceled) setLoadError(error instanceof Error ? error.message : 'Files could not be restored.');
    });
    return () => { canceled = true; };
  }, [restoringId]);
  const files = useTaskAttachments({
    enabled: true,
    model,
    validateModel,
    blocked: blocked || Boolean(restoringId && !initialDraft),
    initialDraft,
    preserveDraftOnClose: true,
    onPersistDraft,
    onStageBatch: ops.stageTaskAttachmentBatch,
    onDiscard: (id) => ops.discardTaskAttachmentDraft({ draftId: id }),
    onReadClipboardImage: native.readClipboardImage,
    onReadDraftAttachment: (attachmentId) => ops.readTaskAttachment({ attachmentId, draftId: restoringId })
  });
  // Without files the selection stays empty: pasting puts text in, as in any field.
  const offered: TaskAttachmentController = takesFiles ? files : { ...files, paste: () => undefined };
  const error = loadError ?? files.draftError ?? files.modelError ?? files.overflowError;
  return <AttachmentComposerShell {...(takesFiles ? { attachments: files } : {})} className="tm-discourse-composer"
    attachmentLabel="Message files" hint="" toolbarStart={mode} toolbarAction={actions(offered)}>
    {children(offered)}
    {error ? <p className="tm-error" role="alert">{error}</p> : null}
  </AttachmentComposerShell>;
}
