import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatBlocker } from '../../../shared/chat';
import { isWorkRepository } from '../../../shared/contracts';
import type {
  AgentInteractionDecision, AgentModel, AttachmentContent, AttachmentDescriptor, AttachmentDraftSnapshot, ClipboardAttachmentImage,
  DesignDraftRecord, InteractionRequestRecord, StageTaskAttachmentBatchRequest
} from '../../../shared/contracts';
import { isTurnUnderWay } from '../../../shared/chat';
import { designChatRecords, designTurnMark, type DesignProjectDetail, type DesignTurnMark } from '../../model/designs';
import { ActionMenu } from '../ActionMenu';
import { StoredAttachmentChip } from '../AttachmentChip';
import type { ChatHost } from '../chat/chatHost';
import { ChatView } from '../chat/ChatView';
import { Icon } from '../Icon';

export interface DesignChatProps {
  project: DesignProjectDetail;
  draft: DesignDraftRecord | null;
  model?: AgentModel;
  /** Why nothing can be sent now. */
  refineUnavailableReason?: string;
  selectedReferenceIds: string[];
  onSelectionChange(referenceIds: string[]): void;
  onSubmit(message: string, referenceIds: string[], attachmentDraftId?: string): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(draftId: string): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onReadDraftAttachment(attachmentId: string): Promise<AttachmentContent>;
  onReadAttachment?(attachmentId: string): Promise<AttachmentContent>;
  /** A file covers the page, and the canvas with it, while the person looks at it. */
  onPreviewOpenChange?(open: boolean): void;
  onStop(turnId: string): Promise<void>;
  onLoadEarlier(): Promise<void>;
  onSaveDraft(body: string, referenceIds: string[], attachmentDraftId: string | undefined, expectedRevision: number): Promise<DesignDraftRecord>;
  onDeleteDraft(expectedRevision: number): Promise<void>;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onRestore(revisionId: string): Promise<void>;
  onDuplicate(revisionId: string): Promise<void>;
  onOpenReferences(): void;
  /** What one turn changed in the Design's files. */
  onReadTurnDiff?(runId: string): Promise<string | undefined>;
  /** The person saw how the last turn ended; absent where nobody keeps that. */
  onSeen?(): Promise<void>;
}

const DRAFT_SAVE_MS = 600;

/**
 * The chat of a Design: the same one as a task's. Beside it stands what only a Design has: each turn
 * ends in a version that can be restored or duplicated, and a message can carry the Design's references.
 */
export function DesignChat(props: DesignChatProps) {
  const { project, selectedReferenceIds, onSelectionChange } = props;
  const designId = project.task.id;
  const draft = useDesignDraft(props);
  const latest = useRef(props);
  latest.current = props;
  const attachmentDraft = props.draft?.attachmentDraft;
  const records = useMemo(() => ({ ...designChatRecords(project), chatDrafts: attachmentDraft ? { [designId]: attachmentDraft } : {} }), [project, attachmentDraft, designId]);
  const { onReadAttachment, onReadClipboardImage, onPreviewOpenChange } = props;
  const reads = Boolean(onReadAttachment);
  const pastes = Boolean(onReadClipboardImage);
  const compares = Boolean(props.onReadTurnDiff);
  // What the host does goes through the latest props; it is made anew only for another Design or draft.
  const host = useMemo<ChatHost>(() => ({
    taskId: designId,
    fixedWords: true,
    draft: draft.read,
    onDraft: (_chat, text) => draft.write(text),
    update: async ({ draftAttachmentId, read }) => {
      if (draftAttachmentId !== undefined) draft.files(draftAttachmentId ?? undefined);
      if (read) await latest.current.onSeen?.();
    },
    removeChat: async () => undefined,
    ...(reads ? { readAttachment: (attachmentId: string) => latest.current.onReadAttachment!(attachmentId) } : {}),
    ...(compares ? { readTurnDiff: (runId: string) => latest.current.onReadTurnDiff!(runId) } : {}),
    onFileShown: (open) => latest.current.onPreviewOpenChange?.(open),
    writing: {
      send: async ({ text, attachmentDraftId }) => {
        await latest.current.onSubmit(text, latest.current.selectedReferenceIds, attachmentDraftId);
        latest.current.onSelectionChange([]);
        await draft.sent();
      },
      edit: async ({ id }) => latest.current.onStop(id),
      resend: async (id) => {
        const entry = latest.current.project.conversation.find(({ turn }) => turn.id === id);
        if (entry) await latest.current.onSubmit(entry.userMessage, activeReferences(latest.current.project, entry.turn.referenceIds));
      },
      hold: async () => undefined, resume: async () => undefined, startNow: async () => undefined, allow: async () => undefined,
      stop: async () => { if (latest.current.project.actions.stopTurnId) await latest.current.onStop(latest.current.project.actions.stopTurnId); },
      answer: (request, decision) => latest.current.onRespond(request, decision),
      files: {
        onStageBatch: (input) => latest.current.onStageAttachmentBatch(input),
        onDiscard: (draftId) => latest.current.onDiscardAttachmentDraft(draftId),
        ...(pastes ? { readClipboardImage: () => latest.current.onReadClipboardImage!() } : {}),
        readDraft: (attachmentId) => latest.current.onReadDraftAttachment(attachmentId)
      }
    }
  }), [designId, draft, reads, pastes, compares]);

  const [reading, setReading] = useState<'now' | 'failed'>();
  const earlier = project.previousConversationCursor ? {
    loading: reading === 'now', ...(reading === 'failed' ? { failed: true as const } : {}),
    onLoad: () => {
      if (reading === 'now') return;
      setReading('now');
      props.onLoadEarlier().then(() => setReading(undefined), () => setReading('failed'));
    }
  } : undefined;
  const chips = selectedReferenceIds.flatMap((id) => {
    const attachment = attachmentOf(project, id);
    return attachment ? [{ id, attachment }] : [];
  });
  const away = props.refineUnavailableReason ?? (project.actions.canRefine ? undefined : project.actions.refineDisabledReason);
  const blocker = blockerOf(project);
  const mark = useCallback((runId: string) => {
    const shown = designTurnMark(latest.current.project, runId);
    return shown ? {
      row: <TurnMark mark={shown} project={latest.current.project} onRestore={(id) => latest.current.onRestore(id)} onDuplicate={(id) => latest.current.onDuplicate(id)} />,
      ...(shown.detail ? { detail: shown.detail } : {})
    } : undefined;
  // A mark is drawn again with the Design it is read from.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);
  return (
    <section className="tm-design-chat" aria-label="Design conversation">
      <ChatView detail={records} chatId={designId} host={host} label="Messages" seen turnMark={mark} {...(earlier ? { earlier } : {})} {...(blocker ? { blocker } : {})}
        empty={<EmptyDesign project={project} />}
        field={{
          label: 'Refine this Design', placeholder: 'Describe the next change', choosesWhen: false, onAdd: { label: 'References', onOpen: props.onOpenReferences },
          ...(away ? { away } : {}), ...(props.model ? { fileModel: props.model } : {}), ...(project.actions.canStop ? {} : { working: false }),
          ...(chips.length ? { top: (
            <ul className="task-attachments" aria-label="Selected existing references">
              {chips.map(({ id, attachment }) => (
                <StoredAttachmentChip key={id} attachment={attachment} label="Reference" {...(onPreviewOpenChange ? { onPreviewOpenChange } : {})}
                  {...(onReadAttachment ? { onRead: () => onReadAttachment(attachment.id) } : {})} onRemove={() => onSelectionChange(selectedReferenceIds.filter((other) => other !== id))} />
              ))}
            </ul>
          ) } : {})
        }} />
    </section>
  );
}

/** What a turn came to, at the end of its last row: a version with its steps, or why there is none. */
function TurnMark({ mark, project, onRestore, onDuplicate }: {
  mark: DesignTurnMark;
  project: DesignProjectDetail;
  onRestore(revisionId: string): Promise<void>;
  onDuplicate(revisionId: string): Promise<void>;
}) {
  const { revision } = mark;
  const current = revision?.id === project.revisions.at(-1)?.id;
  return <>
    <span className={mark.failed ? 'tm-chat-end__failed' : 'tm-chat-end__quiet'} role={mark.failed ? 'alert' : undefined}>{mark.failed ? <Icon name="failed" /> : null}<span>{mark.words}</span></span>
    {revision ? (
      <ActionMenu label={`Version ${revision.ordinal} options`} tooltip="Version options" trigger={<Icon name="more" />} items={[
        ...(project.actions.canRestore ? [{
          label: 'Restore this version', disabled: current, ...(current ? { disabledReason: 'Already the current version.' } : {}),
          // What the host refuses is said by the page's own notice.
          onSelect: () => void onRestore(revision.id).catch(() => undefined)
        }] : []),
        { label: 'Duplicate from here', disabled: !project.actions.canDuplicate, onSelect: () => void onDuplicate(revision.id).catch(() => undefined) }
      ]} />
    ) : null}
  </>;
}

/** What the first message waits for before the agent has it, and a later one after the agent is done. */
function blockerOf(project: DesignProjectDetail): ChatBlocker | undefined {
  if (project.currentRun && isTurnUnderWay(project.currentRun.status)) return undefined;
  if (project.turns.some((turn) => turn.runId && turn.outcome === undefined)) return { kind: 'DESIGN', waitsFor: 'PREVIEW' };
  const waits = project.turns.some((turn) => !turn.runId && turn.outcome === undefined);
  return waits && (project.repositorySetup?.blocker || (isWorkRepository(project.repository) && !project.revisions.length)) ? { kind: 'DESIGN', waitsFor: 'SETUP' } : undefined;
}

function EmptyDesign({ project }: { project: DesignProjectDetail }) {
  const { origin } = project;
  const broken = !isWorkRepository(project.repository) && origin && project.revisions.length === 0 && project.design.status === 'NEEDS_ATTENTION';
  return <>
    {origin ? <p className="tm-chat-note">Copied from {origin.designTitle ?? 'an earlier Design'}{origin.revisionOrdinal ? `, version ${origin.revisionOrdinal}` : ''}</p> : null}
    <p className="tm-chat-note">{broken ? 'This copy could not start. Delete it and duplicate the earlier version again.'
      : origin ? 'Describe the next change to this version.' : 'Describe what you want to see.'}</p>
  </>;
}

function attachmentOf(project: DesignProjectDetail, referenceId: string): AttachmentDescriptor | undefined {
  const reference = project.references.find((candidate) => candidate.id === referenceId);
  return project.attachments.find((attachment) => attachment.id === reference?.attachmentId);
}

function activeReferences(project: DesignProjectDetail, ids: readonly string[]): string[] {
  return ids.filter((id) => project.references.some((reference) => reference.id === id && reference.state === 'ACTIVE'));
}

const NOT_SAVED = 'The draft is not saved. Keep this page open and try again.';

/** The words, references and files that are not sent, kept on the host with a revision so an older page never overwrites a newer one. */
function useDesignDraft(props: DesignChatProps) {
  const [text, setText] = useState(props.draft?.body ?? '');
  const [failed, setFailed] = useState<string>();
  const latest = useRef(props);
  latest.current = props;
  const now = useRef({ text, files: props.draft?.attachmentDraftId });
  const saved = useRef({ revision: props.draft?.recordRevision ?? 0, signature: signature(props.draft?.body ?? '', props.draft?.referenceIds ?? [], props.draft?.attachmentDraftId) });
  const timer = useRef<number | undefined>(undefined);
  const tail = useRef<Promise<void>>(Promise.resolve());
  const save = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    tail.current = tail.current.then(async () => {
      const { text: body, files } = now.current;
      const references = latest.current.selectedReferenceIds;
      if (signature(body, references, files) === saved.current.signature) return;
      const record = await latest.current.onSaveDraft(body, [...references], files, saved.current.revision);
      saved.current = { revision: record.recordRevision, signature: signature(record.body, record.referenceIds, record.attachmentDraftId) };
      setFailed(undefined);
    }).catch(() => setFailed(NOT_SAVED));
    return tail.current;
  }, []);
  const later = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), DRAFT_SAVE_MS);
  }, [save]);
  useEffect(() => () => { void save(); }, [save]);
  const references = props.selectedReferenceIds.join(' ');
  useEffect(() => { later(); }, [references, later]);
  const shown = useRef({ text, failed });
  shown.current = { text, failed };
  return useMemo(() => ({
    read: () => ({ text: shown.current.text, ...(shown.current.failed ? { error: shown.current.failed } : {}) }),
    write: (next: string) => {
      now.current.text = next;
      setText(next);
      later();
    },
    files: (id: string | undefined) => {
      now.current.files = id;
      later();
    },
    /** The host took the message: what was kept for it goes. */
    sent: async () => {
      window.clearTimeout(timer.current);
      now.current = { text: now.current.text, files: undefined };
      await tail.current;
      const { revision } = saved.current;
      saved.current = { revision: 0, signature: signature('', [], undefined) };
      if (revision > 0) await latest.current.onDeleteDraft(revision).catch(() => setFailed('The message was sent, but its draft is still saved.'));
      if (now.current.text) later();
    }
  }), [later]);
}

function signature(body: string, references: readonly string[], files: string | undefined): string {
  return JSON.stringify([body, references, files ?? null]);
}
