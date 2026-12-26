import { useEffect, useRef } from 'react';
import type { DesignDraftRecord } from '../../../shared/contracts';
import type { PlaceKeeper, WritingPlace, WritingReference } from '../chat/writing';

interface DesignDraftHost {
  save(body: string, referenceIds: string[], attachmentDraftId: string | undefined, expectedRevision: number): Promise<DesignDraftRecord>;
  remove(expectedRevision: number): Promise<void>;
}

const SAVE_MS = 600;
const NOT_SAVED = 'The draft is not saved. Keep this page open and try again.';

/** Keeps what is not sent for a Design on its host, with a revision, so an older page never overwrites a newer one. */
class DesignDraftKeeper {
  host: DesignDraftHost | undefined;
  private body = '';
  private referenceIds: string[] = [];
  private files: string | undefined;
  private revision = 0;
  private saved = signature('', [], undefined);
  private timer: number | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private busy = false;
  private error: string | undefined;

  constructor(private readonly place: WritingPlace) {}

  /** What the host has as the Design is opened. Words of this session that it does not have yet are newer. */
  open(draft: DesignDraftRecord | null): void {
    if (this.busy || this.timer !== undefined) return;
    this.revision = draft?.recordRevision ?? 0;
    this.saved = signature(draft?.body ?? '', draft?.referenceIds ?? [], draft?.attachmentDraftId);
  }

  keeper(draft: DesignDraftRecord | null): PlaceKeeper {
    return {
      ...(draft ? { text: draft.body, references: designReferences(draft.referenceIds) } : {}), ...(draft?.attachmentDraft ? { files: draft.attachmentDraft } : {}),
      ...(this.error ? { error: this.error } : {}),
      keep: ({ text, references, files }) => {
        this.body = text;
        this.referenceIds = designReferenceIds(references);
        this.files = files;
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.save().catch(() => undefined), SAVE_MS);
      },
      // The host takes a message's files only from the draft that it has.
      keepFiles: (draftId) => {
        this.files = draftId;
        return this.save();
      }
    };
  }

  private save(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    const work = this.tail.catch(() => undefined).then(async () => {
      const { body, referenceIds, files, host } = this;
      const now = signature(body, referenceIds, files);
      if (now === this.saved) this.say(undefined);
      if (now === this.saved || !host) return;
      this.busy = true;
      try {
        if (!body && !referenceIds.length && !files) {
          if (this.revision > 0) await host.remove(this.revision);
          this.revision = 0;
        } else this.revision = (await host.save(body, referenceIds, files, this.revision)).recordRevision;
        this.saved = now;
        this.say(undefined);
      } catch {
        this.say(NOT_SAVED);
        throw new Error(NOT_SAVED);
      } finally {
        this.busy = false;
      }
    });
    this.tail = work;
    return work;
  }

  private say(error: string | undefined): void {
    if (this.error === error) return;
    this.error = error;
    this.place.say(error);
  }
}

const keepers = new WeakMap<WritingPlace, DesignDraftKeeper>();

/** Binds the place of a Design's words to the draft that its host keeps. */
export function useDesignPlace(place: WritingPlace, designId: string | undefined, draft: DesignDraftRecord | null, host: DesignDraftHost): void {
  const keeper = keepers.get(place) ?? new DesignDraftKeeper(place);
  keepers.set(place, keeper);
  keeper.host = host;
  const own = draft && draft.designId === designId ? draft : null;
  const opened = useRef<WritingPlace>(undefined);
  if (opened.current !== place && designId) {
    opened.current = place;
    keeper.open(own);
  }
  place.follow(keeper.keeper(own));
  useEffect(() => place.settle());
}

export function designReferences(ids: readonly string[]): WritingReference[] {
  return ids.map((id) => ({ kind: 'DESIGN', id }));
}

export function designReferenceIds(references: readonly WritingReference[]): string[] {
  return [...new Set(references.flatMap((reference) => (reference.kind === 'DESIGN' ? [reference.id] : [])))];
}

function signature(body: string, references: readonly string[], files: string | undefined): string {
  return JSON.stringify([body, references, files ?? null]);
}
