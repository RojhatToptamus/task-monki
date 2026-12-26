import type { AgentModel } from '../../shared/contracts';
import type {
  AttachmentContent,
  AttachmentDraftSnapshot,
  ClipboardAttachmentImage,
  StageTaskAttachmentBatchRequest
} from '../../shared/attachments';
import {
  capAttachmentValidationFailures,
  imageAttachmentModelError,
  MAX_VISIBLE_ATTACHMENT_VALIDATION_ERRORS,
  type AttachmentComposerItem
} from '../model/taskAttachmentComposer';
import {
  admitAttachmentFiles,
  createAttachmentClientToken,
  prepareImageAttachment
} from '../model/taskAttachmentDraft';
import { failureMessage } from '../model/failureMessage';

/** Where a composer's files are staged. */
export interface AttachmentStaging {
  onStageBatch(input: StageTaskAttachmentBatchRequest): Promise<AttachmentDraftSnapshot>;
  onDiscard(draftId: string): Promise<void>;
}

interface AttachmentOptionsBase {
  blocked: boolean;
  model?: AgentModel;
  onReadClipboardImage?(): Promise<ClipboardAttachmentImage | undefined>;
  initialDraft?: AttachmentDraftSnapshot;
  onReadDraftAttachment?(attachmentId: string, draftId: string): Promise<AttachmentContent>;
}

/**
 * A composer that takes files has where to stage them; one that takes none (a runner task's)
 * has nowhere, and takes no file.
 */
export type AttachmentSelectionOptions = AttachmentOptionsBase &
  ((AttachmentStaging & { enabled: boolean }) | { enabled: false; onStageBatch?: undefined; onDiscard?: undefined });

export interface AttachmentSelectionState {
  items: AttachmentComposerItem[];
  activeItems: AttachmentComposerItem[];
  byteCount: number;
  busy: boolean;
  hasErrors: boolean;
  isReadingClipboardImage: boolean;
  isRestoringDraft: boolean;
  contentRevision: number;
  overflowError?: string;
  modelError?: string;
  draftError?: string;
}

let clientIds = 0;
const nextClientId = () => `attachment-${++clientIds}`;

/**
 * One bounded selection of files, from the moment they are added until what they go with is stored. It is
 * no part of a view: a message that is on its way keeps its files, whatever the page shows meanwhile.
 */
export class AttachmentSelection {
  /** Keeps the staged files with the unsent words they belong to; without it they are staged as they go out. */
  keep?: (draftId: string | undefined) => Promise<void>;
  /** The files changed, by the person. */
  onChange?: () => void;
  private options: AttachmentSelectionOptions = { enabled: false, blocked: false };
  private items: AttachmentComposerItem[] = [];
  private overflowError: string | undefined;
  private draftError: string | undefined;
  private readingClipboard = false;
  private restoring = false;
  private restoreFailed = false;
  private submitting = false;
  private closed = false;
  private revision = 0;
  private draftId: string | undefined;
  private preparedRevision = -1;
  private keptDraftId: string | undefined;
  private keptRevision = -1;
  private restoredDraftId: string | undefined;
  /** Drafts that were staged here and are not discarded yet. */
  private known = new Set<string>();
  /** Files that are still being read. */
  private readonly reads = new Set<Promise<void>>();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private state: AttachmentSelectionState = this.describe();

  /** `made`: every draft staged for this place, so one that the host still names is not read back as a new one. */
  constructor(private readonly made: Set<string> = new Set()) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly read = (): AttachmentSelectionState => this.state;

  readonly isClosed = (): boolean => this.closed;

  /** The draft that its files are staged in, once they are. */
  get stagedDraftId(): string | undefined { return this.items.length ? this.draftId : undefined; }

  /** What the page that shows it can do now. */
  use(options: AttachmentSelectionOptions): void {
    const { model } = this.options;
    this.options = options;
    if (model !== options.model) this.state = this.describe();
  }

  open(): void { this.closed = false; }

  /** The page is gone, and the files with it. */
  readonly close = (): void => {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.items) release(item);
    void this.discardExcept();
  };

  readonly add = (files: readonly File[]): void => {
    if (!this.options.enabled || this.options.blocked || this.closed || files.length === 0) return;
    const current = this.active();
    const admission = admitAttachmentFiles(files, { count: current.length, byteCount: totalBytes(current) });
    const accepted = admission.admitted.map<AttachmentComposerItem>(({ file, kind }) => ({
      clientId: nextClientId(), clientToken: createAttachmentClientToken(), file: file as File, kind, status: 'ready', previewUrl: preview(file as File, kind)
    }));
    const rejected = admission.rejected.slice(0, MAX_VISIBLE_ATTACHMENT_VALIDATION_ERRORS).map<AttachmentComposerItem>(({ file, reason }) => ({
      clientId: nextClientId(), clientToken: createAttachmentClientToken(), file: file as File, status: 'error', error: reason, failureOperation: 'validation'
    }));
    const more = admission.rejected.length - rejected.length;
    this.overflowError = more > 0 ? `${more} more files were not added.` : undefined;
    this.restoreFailed = false;
    this.replace([...this.items, ...accepted, ...rejected]);
  };

  /** A picture that the clipboard holds in a form that a paste does not give. */
  addFromClipboard(): void {
    const { onReadClipboardImage } = this.options;
    if (!onReadClipboardImage || this.options.blocked || this.readingClipboard) return;
    this.readingClipboard = true;
    this.changed();
    this.reading(onReadClipboardImage().then((image) => {
      if (image) this.add([new File([image.bytes], image.displayName, { type: image.mediaType })]);
    }).catch((error: unknown) => {
      this.overflowError = failureMessage(error, 'The clipboard image could not be read.');
    }).finally(() => {
      this.readingClipboard = false;
      this.changed();
    }));
  }

  /** Reads back the files that the host kept with unsent words. Files that the person changed since are newer. */
  restore(draft: AttachmentDraftSnapshot): void {
    if (this.restoring || this.restoredDraftId === draft.id || this.draftId === draft.id || this.made.has(draft.id) || this.revision > 0) return;
    const { onReadDraftAttachment } = this.options;
    if (!onReadDraftAttachment) {
      this.overflowError = 'The draft’s files cannot be read here.';
      this.changed();
      return;
    }
    this.restoredDraftId = draft.id;
    this.restoring = true;
    this.restoreFailed = false;
    this.overflowError = undefined;
    this.changed();
    this.reading((async () => {
      const restored: AttachmentComposerItem[] = [];
      try {
        // One at a time: the host reads at most two attachments at once and refuses more.
        for (const record of draft.attachments) restored.push(await restoredItem(record, await onReadDraftAttachment(record.id, draft.id)));
      } catch (error) {
        restored.forEach(release);
        throw error;
      }
      if (this.closed) {
        restored.forEach(release);
        return;
      }
      this.items.forEach(release);
      this.items = restored;
      this.draftId = draft.id;
      this.keptDraftId = draft.id;
      this.known.add(draft.id);
      this.made.add(draft.id);
      this.preparedRevision = this.revision;
      this.keptRevision = this.revision;
    })().catch((error: unknown) => {
      // The next look at the chat tries again.
      this.restoredDraftId = undefined;
      this.restoreFailed = true;
      this.overflowError = error instanceof Error ? error.message : 'The draft’s files could not be read.';
    }).finally(() => {
      this.restoring = false;
      this.changed();
    }));
  }

  readonly remove = async (clientId: string): Promise<void> => {
    const item = this.items.find((candidate) => candidate.clientId === clientId);
    if (!item || this.options.blocked) return;
    release(item);
    this.replace(this.items.filter((candidate) => candidate !== item));
  };

  /** Takes over the files of another selection, after its own. */
  absorb(other: AttachmentSelection): void {
    if (!other.items.length) return;
    for (const draftId of other.known) this.known.add(draftId);
    const items = [...this.items, ...other.items];
    other.items = [];
    other.known = new Set();
    other.changed();
    this.replace(items);
  }

  /** Stages the files as they stand and answers with their draft; the same files are staged once. */
  readonly prepareForCreate = async (): Promise<string | undefined> => {
    if (this.readingClipboard) throw new Error('Wait for the clipboard image to finish before continuing.');
    if (this.draftId && this.preparedRevision === this.revision) return this.draftId;
    const current = this.active();
    const imageError = this.modelError();
    if (imageError) throw new Error(imageError);
    const { revision } = this;
    if (current.length === 0) {
      this.draftId = undefined;
      this.preparedRevision = revision;
      return undefined;
    }
    this.submitting = true;
    this.changed();
    try {
      const attachments = [];
      for (const item of current) {
        const file = item.kind === 'image' ? (await prepareImageAttachment(item.file)).file : item.file;
        attachments.push({ clientToken: item.clientToken, displayName: file.name, declaredMediaType: file.type || undefined, bytes: await file.arrayBuffer() });
      }
      // Files are only taken where they can be staged.
      if (!this.options.onStageBatch) throw new Error('Files are not taken here.');
      const draft = await this.options.onStageBatch({ attachments });
      this.draftId = draft.id;
      this.known.add(draft.id);
      this.made.add(draft.id);
      this.preparedRevision = revision;
      return draft.id;
    } finally {
      this.submitting = false;
      this.changed();
    }
  };

  /** Stages the files and keeps them with the unsent words. */
  readonly flushDraft = (): Promise<string | undefined> => {
    const operation = this.tail.catch(() => undefined).then(async () => {
      let draftId: string | undefined;
      do {
        const { revision } = this;
        draftId = await this.prepareForCreate();
        if (!this.keep || (this.keptRevision === revision && this.keptDraftId === draftId)) break;
        await this.keep(draftId);
        this.keptDraftId = draftId;
        this.keptRevision = revision;
        await this.discardExcept(draftId);
      } while (this.keptRevision !== this.revision);
      this.draftError = undefined;
      this.changed();
      return draftId;
    });
    this.tail = operation;
    void operation.catch((error: unknown) => {
      this.draftError = failureMessage(error, 'Files could not be saved. Try again.');
      this.changed();
    });
    return operation;
  };

  /** The draft that goes with a message: every file that was added is read and staged first. */
  async staged(): Promise<string | undefined> {
    while (this.reads.size) await Promise.all(this.reads);
    const refused = this.items.find((item) => item.status === 'error');
    const problem = refused?.error ?? (this.restoreFailed ? this.overflowError : undefined);
    if (problem) throw new Error(problem);
    return this.items.length ? this.flushDraft() : undefined;
  }

  readonly markCreateFailed = async (preserveDraft: boolean): Promise<void> => {
    if (preserveDraft) return;
    const current = this.draftId;
    if (current && current !== this.keptDraftId) {
      this.known.delete(current);
      await this.options.onDiscard?.(current).catch(() => undefined);
    }
    this.draftId = this.keptDraftId;
    this.preparedRevision = this.keptRevision;
  };

  /** What the files went with is stored and has them now. */
  readonly finishAdoption = (): Promise<void> => {
    const operation = this.tail.catch(() => undefined).then(async () => {
      const adopted = this.draftId;
      this.items.forEach(release);
      this.items = [];
      this.draftId = undefined;
      this.keptDraftId = undefined;
      this.revision += 1;
      this.preparedRevision = this.revision;
      this.keptRevision = this.revision;
      this.overflowError = undefined;
      this.draftError = undefined;
      if (adopted) this.known.delete(adopted);
      this.changed();
      await this.discardExcept();
    });
    this.tail = operation;
    return operation;
  };

  private replace(items: AttachmentComposerItem[]): void {
    this.items = capAttachmentValidationFailures(items);
    this.revision += 1;
    this.changed();
    this.onChange?.();
    if (this.keep) void this.flushDraft().catch(() => undefined);
  }

  private reading(work: Promise<void>): void {
    this.reads.add(work);
    void work.finally(() => this.reads.delete(work));
  }

  private async discardExcept(retained?: string): Promise<void> {
    const discarded = [...this.known].filter((draftId) => draftId !== retained);
    this.known = new Set(retained ? [retained] : []);
    await Promise.all(discarded.map((draftId) => this.options.onDiscard?.(draftId).catch(() => undefined)));
  }

  private active(): AttachmentComposerItem[] {
    return this.items.filter((item) => item.status !== 'error');
  }

  private modelError(): string | undefined {
    return imageAttachmentModelError(this.active().some((item) => item.kind === 'image'), this.options.model);
  }

  private changed(): void {
    this.state = this.describe();
    for (const listener of [...this.listeners]) listener();
  }

  private describe(): AttachmentSelectionState {
    const activeItems = this.active();
    const modelError = this.modelError();
    return {
      items: this.items, activeItems, byteCount: totalBytes(activeItems),
      busy: this.readingClipboard || this.restoring || this.submitting,
      hasErrors: this.restoreFailed || activeItems.length !== this.items.length,
      isReadingClipboardImage: this.readingClipboard, isRestoringDraft: this.restoring, contentRevision: this.revision,
      ...(this.overflowError ? { overflowError: this.overflowError } : {}), ...(modelError ? { modelError } : {}), ...(this.draftError ? { draftError: this.draftError } : {})
    };
  }
}

async function restoredItem(record: AttachmentDraftSnapshot['attachments'][number], content: AttachmentContent): Promise<AttachmentComposerItem> {
  if (
    content.attachmentId !== record.id || content.displayName !== record.displayName || content.kind !== record.kind ||
    content.mediaType !== record.mediaType || content.byteCount !== record.byteCount || content.bytes.byteLength !== record.byteCount
  ) throw new Error('The draft’s files changed. Add them again.');
  const file = new File([content.bytes], content.displayName, { type: content.mediaType });
  return {
    clientId: nextClientId(), clientToken: record.clientToken ?? createAttachmentClientToken(), file, kind: record.kind, status: 'ready', previewUrl: preview(file, record.kind)
  };
}

function preview(file: File, kind: AttachmentComposerItem['kind']): string | undefined {
  return kind === 'image' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined;
}

function release(item: AttachmentComposerItem): void {
  if (item.previewUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(item.previewUrl);
}

function totalBytes(items: readonly AttachmentComposerItem[]): number {
  return items.reduce((total, item) => total + item.file.size, 0);
}
