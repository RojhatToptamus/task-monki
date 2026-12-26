import { useCallback, useMemo, useRef, useState } from 'react';
import type { ChatBlocker } from '../../../shared/chat';
import { isWorkRepository } from '../../../shared/contracts';
import type {
  AgentInteractionDecision, AgentModel, AttachmentContent, AttachmentDescriptor, AttachmentDraftSnapshot, ClipboardAttachmentImage,
  InteractionRequestRecord, StageTaskAttachmentBatchRequest
} from '../../../shared/contracts';
import { isTurnUnderWay } from '../../../shared/chat';
import { designChatRecords, designTurnMark, type DesignProjectDetail, type DesignTurnMark } from '../../model/designs';
import { ActionMenu } from '../ActionMenu';
import { StoredAttachmentChip } from '../AttachmentChip';
import type { ChatHost } from '../chat/chatHost';
import { ChatView } from '../chat/ChatView';
import { useWriting, type WritingPlace } from '../chat/writing';
import { designReferenceIds } from './designPlace';
import { Icon } from '../Icon';

export interface DesignChatProps {
  project: DesignProjectDetail;
  /** What is not sent yet: the words, the files and the chosen references. */
  place: WritingPlace;
  model?: AgentModel;
  /** Why nothing can be sent now. */
  refineUnavailableReason?: string;
  /** What decides whether something can be sent is still being read. */
  held?: boolean;
  /** The same `id` again is the same message. */
  onSubmit(id: string, message: string, referenceIds: string[], attachmentDraftId?: string): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(draftId: string): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onReadDraftAttachment(attachmentId: string): Promise<AttachmentContent>;
  onReadAttachment?(attachmentId: string): Promise<AttachmentContent>;
  /** A file covers the page, and the canvas with it, while the person looks at it. */
  onPreviewOpenChange?(open: boolean): void;
  onStop(turnId: string): Promise<void>;
  onLoadEarlier(): Promise<void>;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onRestore(revisionId: string): Promise<void>;
  onDuplicate(revisionId: string): Promise<void>;
  onOpenReferences(): void;
  /** What one turn changed in the Design's files. */
  onReadTurnDiff?(runId: string): Promise<string | undefined>;
  /** The person saw how the last turn ended; absent where nobody keeps that. */
  onSeen?(): Promise<void>;
}

/**
 * The chat of a Design: the same one as a task's. Beside it stands what only a Design has: each turn
 * ends in a version that can be restored or duplicated, and a message can carry the Design's references.
 */
export function DesignChat(props: DesignChatProps) {
  const { project, place } = props;
  const designId = project.task.id;
  const { references } = useWriting(place);
  const latest = useRef(props);
  latest.current = props;
  const records = useMemo(() => designChatRecords(project), [project]);
  const { onReadAttachment, onReadClipboardImage, onPreviewOpenChange } = props;
  const reads = Boolean(onReadAttachment);
  const pastes = Boolean(onReadClipboardImage);
  const compares = Boolean(props.onReadTurnDiff);
  // What the host does goes through the latest props; it is made anew only for another Design or draft.
  const host = useMemo<ChatHost>(() => ({
    taskId: designId,
    fixedWords: true,
    place: () => place,
    update: async ({ read }) => {
      if (read) await latest.current.onSeen?.();
    },
    removeChat: async () => undefined,
    ...(reads ? { readAttachment: (attachmentId: string) => latest.current.onReadAttachment!(attachmentId) } : {}),
    ...(compares ? { readTurnDiff: (runId: string) => latest.current.onReadTurnDiff!(runId) } : {}),
    onFileShown: (open) => latest.current.onPreviewOpenChange?.(open),
    writing: {
      send: ({ id, text, designReferenceIds: chosen = [], attachmentDraftId }) => latest.current.onSubmit(id, text, activeReferences(latest.current.project, chosen), attachmentDraftId),
      edit: async ({ id }) => latest.current.onStop(id),
      resend: async (id) => {
        const entry = latest.current.project.conversation.find(({ turn }) => turn.id === id);
        if (entry) await place.desk.once(`${place.key}:again`, id, () => entry.userMessage, (again, words) => latest.current.onSubmit(again, words, activeReferences(latest.current.project, entry.turn.referenceIds)));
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
  }), [designId, place, reads, pastes, compares]);

  const [reading, setReading] = useState<'now' | 'failed'>();
  const earlier = project.previousConversationCursor ? {
    loading: reading === 'now', ...(reading === 'failed' ? { failed: true as const } : {}),
    onLoad: () => {
      if (reading === 'now') return;
      setReading('now');
      props.onLoadEarlier().then(() => setReading(undefined), () => setReading('failed'));
    }
  } : undefined;
  const chips = activeReferences(project, designReferenceIds(references)).flatMap((id) => {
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
          ...(away ? { away } : {}), ...(props.held ? { held: true } : {}), ...(props.model ? { fileModel: props.model } : {}), ...(project.actions.canStop ? {} : { working: false }),
          ...(chips.length ? { top: (
            <ul className="task-attachments" aria-label="Selected existing references">
              {chips.map(({ id, attachment }) => (
                <StoredAttachmentChip key={id} attachment={attachment} label="Reference" {...(onPreviewOpenChange ? { onPreviewOpenChange } : {})}
                  {...(onReadAttachment ? { onRead: () => onReadAttachment(attachment.id) } : {})} onRemove={() => place.refer(references.filter((other) => other.kind !== 'DESIGN' || other.id !== id))} />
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
