import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, Plus, X } from 'lucide-react';
import { isWorkRepository } from '../../shared/contracts';
import type {
  AgentInteractionDecision, AgentModel, AttachmentContent, AttachmentDescriptor, AttachmentDraftSnapshot, ClipboardAttachmentImage, DesignConversationEntry,
  DesignDraftRecord, InteractionRequestRecord, StageTaskAttachmentBatchRequest
} from '../../shared/contracts';
import { isTurnUnderWay } from '../../shared/chat';
import { designActivityRows, designDetailedActivityRows, designTurnView, type DesignProjectDetail } from '../model/designs';
import { StoredAttachmentChip } from './AttachmentChip';
import { ChatField, type ChatFieldHandle } from './chat/ChatField';
import type { ChatHost } from './chat/chatHost';
import { questionInField, RequestCard } from './chat/RequestCard';
import { useClock } from './chat/useClock';
import { useThreadScroll } from './chat/useThreadScroll';
import { WorkingMark } from './chat/WorkingMark';
import { DesignReadyMenu } from './DesignActionsMenu';
import { DisclosureChevron } from './DisclosureChevron';
import { failureMessage } from './ErrorDetail';
import { CopyButton, MessageMarkdown } from './MessageMarkdown';
import { Tooltip } from './Tooltip';
import { UserInputSummary } from './UserInputSummary';

export interface DesignConversationProps {
  project: DesignProjectDetail;
  draft: DesignDraftRecord | null;
  model?: AgentModel;
  refineUnavailableReason?: string;
  selectedReferenceIds: string[];
  onSelectionChange(referenceIds: string[]): void;
  onSubmit(message: string, referenceIds: string[], attachmentDraftId?: string): Promise<void>;
  onStageAttachmentBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscardAttachmentDraft(draftId: string): Promise<void>;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  onReadDraftAttachment(attachmentId: string): Promise<AttachmentContent>;
  onReadAttachment?(attachmentId: string): Promise<AttachmentContent>;
  onPreviewOpenChange?(open: boolean): void;
  onStop(turnId: string): Promise<void>;
  onLoadEarlier(): Promise<void>;
  onSaveDraft(body: string, referenceIds: string[], attachmentDraftId: string | undefined, expectedRevision: number): Promise<DesignDraftRecord>;
  onDeleteDraft(expectedRevision: number): Promise<void>;
  onRespond(interaction: InteractionRequestRecord, decision: AgentInteractionDecision): Promise<void>;
  onRestore(revisionId: string): Promise<void>;
  onDuplicate(revisionId: string): Promise<void>;
  onOpenReferences(): void;
}

const DRAFT_SAVE_MS = 600;

/**
 * The chat of a Design. It looks and answers like every other chat. A turn ends in a version, which
 * can be restored or duplicated, and a message can carry the Design's own references.
 */
export function DesignConversation(props: DesignConversationProps) {
  const { project, selectedReferenceIds, onSelectionChange } = props;
  const [error, setError] = useState<string>();
  const field = useRef<ChatFieldHandle>(null);
  const draft = useDesignDraft(props, setError);
  const loading = useRef(false);
  const { scroller, content, atEnd, toEnd } = useThreadScroll({
    ...(project.previousConversationCursor ? { onNearTop: () => {
      if (loading.current) return;
      loading.current = true;
      void props.onLoadEarlier().catch((caught: unknown) => setError(failureMessage(caught, 'Earlier messages could not be read.'))).finally(() => { loading.current = false; });
    } } : {})
  });
  const working = Boolean(project.currentRun && isTurnUnderWay(project.currentRun.status));
  const pending = project.conversation.filter((entry) => !entry.turn.runId && entry.turn.outcome === undefined);
  const turns = project.conversation.filter((entry) => entry.turn.runId || (entry.turn.outcome !== undefined && entry.turn.outcome !== 'CANCELED'));
  const away = props.refineUnavailableReason ?? (project.actions.canRefine ? undefined : project.actions.refineDisabledReason);
  const attempt = (work: () => Promise<void>, words: string) => {
    setError(undefined);
    void work().catch((caught: unknown) => setError(failureMessage(caught, words)));
  };
  const latest = useRef(props);
  latest.current = props;
  const designId = project.task.id;
  const host = useMemo<ChatHost>(() => ({
    taskId: designId,
    draft: draft.read,
    onDraft: (_chat, text) => draft.write(text),
    update: async ({ draftAttachmentId }) => { if (draftAttachmentId !== undefined) draft.files(draftAttachmentId ?? undefined); },
    removeChat: async () => undefined,
    writing: {
      send: async ({ text, attachmentDraftId }) => {
        await latest.current.onSubmit(text, latest.current.selectedReferenceIds, attachmentDraftId);
        latest.current.onSelectionChange([]);
        await draft.sent();
      },
      edit: async () => undefined, hold: async () => undefined, resend: async () => undefined, resume: async () => undefined, startNow: async () => undefined, allow: async () => undefined,
      stop: async () => { if (latest.current.project.actions.stopTurnId) await latest.current.onStop(latest.current.project.actions.stopTurnId); },
      answer: (request, decision) => latest.current.onRespond(request, decision),
      files: {
        onStageBatch: (input) => latest.current.onStageAttachmentBatch(input),
        onDiscard: (draftId) => latest.current.onDiscardAttachmentDraft(draftId),
        ...(props.onReadClipboardImage ? { readClipboardImage: () => latest.current.onReadClipboardImage!() } : {}),
        readDraft: (attachmentId) => latest.current.onReadDraftAttachment(attachmentId)
      }
    }
  // What the host does goes through the latest props; it is made anew only for another Design.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [designId, draft]);
  const chips = selectedReferenceIds.flatMap((id) => {
    const attachment = attachmentOf(project, id);
    return attachment ? [{ id, attachment }] : [];
  });
  const settings = { ...project.task.agentSettings, runtimeId: project.task.runtimeId };
  const activity = designActivityRows(project);
  const details = designDetailedActivityRows(project);
  const question = questionInField(project.interactions);
  const words = activity.filter((row) => row.status === 'active').at(-1)?.label ?? 'Thinking';
  return (
    <section className="tm-chat tm-design-chat" aria-label="Design conversation">
      <div ref={scroller} className="tm-chat__scroll" tabIndex={0} role="region" aria-label="Messages">
        <div ref={content} className="tm-chat__thread">
          {project.origin && project.conversation.length === 0 ? (
            <p className="tm-chat-note">Copied from {project.origin.designTitle ?? 'an earlier Design'}{project.origin.revisionOrdinal ? `, version ${project.origin.revisionOrdinal}` : ''}</p>
          ) : null}
          {turns.length === 0 && pending.length === 0 ? <p className="tm-chat-note">{emptyWords(project)}</p> : null}
          {turns.map((entry, index) => (
            <div key={entry.turn.id} className="tm-chat__block">
              <DesignTurn entry={entry} last={index === turns.length - 1} working={working && entry.turn.runId === project.currentRun?.id} words={words}
                references={entry.turn.referenceIds.map((id) => attachmentOf(project, id))} latestRevisionId={project.revisions.at(-1)?.id}
                canRestore={project.actions.canRestore} canDuplicate={project.actions.canDuplicate}
                onRestore={(id) => attempt(() => props.onRestore(id), 'Could not restore this version.')}
                onDuplicate={(id) => attempt(() => props.onDuplicate(id), 'Could not duplicate this version.')}
                {...(props.onReadAttachment ? { onReadAttachment: props.onReadAttachment } : {})}
                {...(props.onPreviewOpenChange ? { onPreviewOpenChange: props.onPreviewOpenChange } : {})} />
            </div>
          ))}
          {details.length ? <details className="tm-design-technical-details"><summary><DisclosureChevron /><span>Technical details</span></summary>
            {details.map((row) => <p key={row.key} className="tm-chat-line"><span className="tm-chat-line__words">{row.label}{row.detail ? ` ${row.detail}` : ''}</span></p>)}
          </details> : null}
        </div>
      </div>
      <div className="tm-chat__dock">
        <div className="tm-chat__column">
          <RequestCard requests={project.interactions} sessions={project.sessions} agentDecides onRespond={async (request, decision) => {
            await props.onRespond(request, decision);
            field.current?.focus();
          }} />
          <div className="tm-chat-stack">
            {pending.map((entry, index) => (
              <div key={entry.turn.id} className="tm-chat-wait">
                {index === 0 ? <div className="tm-chat-wait__cause"><span>When the agent is done</span></div> : null}
                <div className="tm-chat-wait__row">
                  <span className="tm-chat-wait__words">{entry.userMessage}</span>
                  <Tooltip label="Remove"><button type="button" className="tm-iconbtn" aria-label="Remove" onClick={() => attempt(async () => {
                    await props.onStop(entry.turn.id);
                    field.current?.focus();
                  }, 'Could not remove the message.')}><X size={16} aria-hidden="true" /></button></Tooltip>
                </div>
              </div>
            ))}
            <ChatField ref={field} host={host} chatId={designId} label="Refine this Design" placeholder={question ? 'Or write your own answer' : 'Describe the next change'} settings={settings} onSettings={() => undefined}
              {...(away ? { away } : {})} {...(props.draft?.attachmentDraft ? { draftFiles: props.draft.attachmentDraft } : {})} working={working && project.actions.canStop} choosesWhen={false} agent="The agent" withAccess={false}
              {...(props.model ? { fileModel: props.model } : {})}
              onAdd={{ label: 'References', onOpen: props.onOpenReferences }}
              top={chips.length ? (
                <ul className="task-attachments" aria-label="Selected existing references">
                  {chips.map(({ id, attachment }) => (
                    <StoredAttachmentChip key={id} attachment={attachment} label="Reference" {...(props.onPreviewOpenChange ? { onPreviewOpenChange: props.onPreviewOpenChange } : {})}
                      {...(props.onReadAttachment ? { onRead: () => props.onReadAttachment!(attachment.id) } : {})} onRemove={() => onSelectionChange(selectedReferenceIds.filter((other) => other !== id))} />
                  ))}
                </ul>
              ) : undefined}
              onSend={async (message) => {
                toEnd();
                if (question && !message.attachmentDraftId && message.delivery === 'NEXT_STEP') {
                  await props.onRespond(question.request, question.decision(message.text));
                  await draft.sent();
                  return;
                }
                await host.writing!.send({ id: crypto.randomUUID(), text: message.text, ...(message.attachmentDraftId ? { attachmentDraftId: message.attachmentDraftId } : {}) });
              }}
              onStop={() => attempt(() => host.writing!.stop(designId), 'Could not stop work.')} />
          </div>
          {error ?? draft.error ? <p className="tm-chat-field__error" role="alert">{error ?? draft.error}</p> : null}
        </div>
        <Tooltip label="Go to the end" side="top">
          <button type="button" className="tm-chat-latest" aria-label="Go to the end" data-shown={!atEnd} inert={atEnd ? true : undefined} onClick={toEnd}><ArrowDown size={16} aria-hidden="true" /></button>
        </Tooltip>
      </div>
    </section>
  );
}

function DesignTurn({ entry, references, last, working, words, latestRevisionId, canRestore, canDuplicate, onRestore, onDuplicate, onReadAttachment, onPreviewOpenChange }: {
  entry: DesignConversationEntry;
  references: (AttachmentDescriptor | undefined)[];
  last: boolean;
  working: boolean;
  words: string;
  latestRevisionId?: string;
  canRestore: boolean;
  canDuplicate: boolean;
  onRestore(revisionId: string): void;
  onDuplicate(revisionId: string): void;
  onReadAttachment?(attachmentId: string): Promise<AttachmentContent>;
  onPreviewOpenChange?(open: boolean): void;
}) {
  const view = designTurnView(entry);
  const line = useRef<HTMLSpanElement>(null);
  const answered = entry.userInputInteractions?.filter((interaction) => !['PENDING', 'RESPONDING'].includes(interaction.status)) ?? [];
  const asks = entry.userInputInteractions?.some((interaction) => ['PENDING', 'RESPONDING'].includes(interaction.status));
  const revision = entry.readyRevision;
  return (
    <article className="tm-chat-turn">
      <div className="tm-chat-me">
        <h3 className="tm-visually-hidden">You</h3>
        {references.length ? (
          <ul className="task-attachments" aria-label="References">
            {references.map((attachment, index) => (attachment ? (
              <StoredAttachmentChip key={attachment.id} attachment={attachment} {...(onReadAttachment ? { onRead: () => onReadAttachment(attachment.id) } : {})} {...(onPreviewOpenChange ? { onPreviewOpenChange } : {})} />
            ) : <li key={index}>Unavailable reference</li>))}
          </ul>
        ) : null}
        <div className="tm-chat-me__text">{entry.userMessage}</div>
        <div className="tm-chat-me__under"><span className="tm-chat-me__acts"><CopyButton text={entry.userMessage} label="Copy" /></span></div>
      </div>
      <h3 className="tm-visually-hidden">The agent</h3>
      {answered.map((interaction) => <UserInputSummary key={interaction.id} interaction={interaction} />)}
      {entry.assistantMessage ? <div className="tm-chat-said"><MessageMarkdown text={entry.assistantMessage} /></div> : null}
      <div className="tm-chat-end" data-last={last || undefined}>
        <div className="tm-chat-end__row">
          <span className="tm-chat-end__left">
            {working && !asks ? <WorkingRow words={words} since={entry.turn.createdAt} line={line} />
              : revision ? <span className="tm-chat-end__quiet">Version {revision.ordinal}</span>
                : asks ? null : <span className={view.tone === 'blocked' ? 'tm-chat-end__failed' : 'tm-chat-end__quiet'}>{view.statusLabel}</span>}
          </span>
          {revision ? (
            <DesignReadyMenu ordinal={revision.ordinal} isCurrent={revision.id === latestRevisionId} canRestore={canRestore} canDuplicate={canDuplicate}
              onRestore={() => onRestore(revision.id)} onDuplicate={() => onDuplicate(revision.id)} />
          ) : null}
        </div>
        {view.detail ? <p className="tm-chat-end__detail">{view.detail}</p> : null}
      </div>
    </article>
  );
}

function WorkingRow({ words, since, line }: { words: string; since: string; line: React.RefObject<HTMLSpanElement | null> }): ReactNode {
  const clock = useClock(since);
  return (
    <span className="tm-chat-line tm-chat-line--live">
      <WorkingMark state="thinking" words={line} />
      <span ref={line} className="tm-chat-line__words" aria-live="polite">{words}</span>
      <time aria-hidden="true">{clock}</time>
    </span>
  );
}

function attachmentOf(project: DesignProjectDetail, referenceId: string): AttachmentDescriptor | undefined {
  const reference = project.references.find((candidate) => candidate.id === referenceId);
  return project.attachments.find((attachment) => attachment.id === reference?.attachmentId);
}

function emptyWords(project: DesignProjectDetail): string {
  if (!isWorkRepository(project.repository) && project.origin && project.revisions.length === 0 && project.design.status === 'NEEDS_ATTENTION') {
    return 'This copy could not start. Delete it and duplicate the earlier version again.';
  }
  return project.origin ? 'Describe the next change to this version.' : 'Describe what you want to see.';
}

/** The words, references and files that are not sent, kept on the host with a revision so an older page never overwrites a newer one. */
function useDesignDraft(props: DesignConversationProps, onError: (error: string | undefined) => void) {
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
    }).catch(() => setFailed('The draft is not saved. Keep this page open and try again.'));
    return tail.current;
  }, []);
  const later = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), DRAFT_SAVE_MS);
  }, [save]);
  useEffect(() => () => { void save(); }, [save]);
  const references = props.selectedReferenceIds.join(' ');
  useEffect(() => { later(); }, [references, later]);
  const shown = useRef(text);
  shown.current = text;
  return useMemo(() => ({
    read: () => ({ text: shown.current }),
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
      if (revision > 0) await latest.current.onDeleteDraft(revision).catch(() => onError('The message was sent, but its draft is still saved.'));
    },
    error: failed
  }), [failed, later, onError]);
}

function signature(body: string, references: readonly string[], files: string | undefined): string {
  return JSON.stringify([body, references, files ?? null]);
}

