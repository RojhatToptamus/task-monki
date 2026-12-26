import { createContext, useContext, useState, useSyncExternalStore } from 'react';
import type { AttachmentDraftSnapshot } from '../../../shared/attachments';
import type { ChatReference } from '../../../shared/chat';
import { appendToDraft } from '../../model/sideQuestions';
import { AttachmentSelection } from '../attachmentSelection';

/** What a message points at: a file or another chat that its words name, or a picture of its Design. */
export type WritingReference = ChatReference | { kind: 'DESIGN'; id: string };

/** What goes to the host. The same again has the same id, so a host that has it already keeps it once. */
export interface OutgoingMessage {
  id: string;
  text: string;
  references: WritingReference[];
  attachmentDraftId?: string;
}

/** What a person writes in one place, whole: nothing of it is kept anywhere else. */
interface Writing {
  readonly id: string;
  readonly text: string;
  readonly references: readonly WritingReference[];
  readonly files: AttachmentSelection;
  /** The message that came back into the field, as it went out: its answer was lost, or it was refused. */
  readonly returned?: { readonly id: string; readonly text: string; readonly about: string; readonly whole: boolean };
}

/** What the host keeps of the unsent words, and how. */
export interface PlaceKeeper {
  text?: string;
  references?: readonly WritingReference[];
  files?: AttachmentDraftSnapshot;
  /** Why they could not be kept. */
  error?: string;
  /** All that is unsent; `files`: the draft its files are staged in. */
  keep?(words: { text: string; references: readonly WritingReference[]; files?: string }): void;
  keepFiles?(draftId: string | undefined): Promise<void>;
}

/** An old message that is being changed, or gone back to, in the place of the chat's own words. */
export interface Revising { kind: 'edit' | 'back'; messageId: string; restore: boolean }

export interface Sending { id: string; text: string; of?: string }

export interface WritingState {
  text: string;
  references: readonly WritingReference[];
  files: AttachmentSelection;
  /** On their way to the host, the oldest first; `of`: the old message whose changed words these are. */
  sending: readonly Sending[];
  error?: string;
  revising?: Revising;
}

/**
 * One place where a person writes: a chat's field, an old message they change, a new chat, a Design. It
 * holds one record of words, files and references. Sending takes the record out of the field, which is a
 * new, empty one from then on. A record leaves for good once the host has it. One that the host did not
 * take comes back, before what was written since, and under its own id for as long as nobody changed it.
 * Nothing else clears words, whatever the page shows meanwhile.
 */
export class WritingPlace {
  private now: Writing;
  /** Nothing was written here yet: what the host keeps shows. */
  private touched = false;
  private away: Writing[] = [];
  /** One message after another, so they arrive in the order they were written. */
  private lane: Promise<unknown> = Promise.resolve();
  private keeper: PlaceKeeper = {};
  private unkept = false;
  private error: string | undefined;
  private revising: Revising | undefined;
  /** Every draft of files that was staged here. */
  private readonly staged = new Set<string>();
  private readonly listeners = new Set<() => void>();
  /** What is on its way from the places of this chat's old messages. */
  private old: Sending[] = [];
  private state: WritingState;

  constructor(readonly desk: WritingDesk, readonly key: string, private readonly part?: { of: WritingPlace; messageId: string }) {
    this.now = this.blank();
    this.state = this.describe();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly read = (): WritingState => this.state;

  /** What the host keeps now; the page that shows the place says it as it is drawn. */
  follow(keeper: PlaceKeeper): this {
    this.keeper = keeper;
    this.now.files.keep = this.keepsFiles(this.now.files);
    const next = this.describe();
    if (next.text !== this.state.text || next.error !== this.state.error || (!this.touched && JSON.stringify(next.references) !== JSON.stringify(this.state.references))) this.state = next;
    return this;
  }

  /** Why the host could not keep the words, or that it has them. */
  readonly say = (error: string | undefined): void => {
    const { error: _before, ...keeper } = this.keeper;
    this.keeper = { ...keeper, ...(error ? { error } : {}) };
    this.changed();
  };

  /** Words that were written before the host could keep them are given to it now. */
  settle(): void {
    if (!this.unkept || !this.keeper.keep) return;
    this.keepWords();
    if (this.now.files.read().items.length && this.keeper.keepFiles) void this.now.files.flushDraft().catch(() => undefined);
  }

  /** The files that the host keeps, unless they were staged here and are known. */
  get keptFiles(): AttachmentDraftSnapshot | undefined {
    const { files } = this.keeper;
    return files && !this.staged.has(files.id) ? files : undefined;
  }

  readonly write = (text: string): void => { if (text !== this.state.text) this.change({ text }); };

  readonly append = (text: string): void => this.write(appendToDraft(this.state.text, text));

  readonly refer = (references: readonly WritingReference[]): void => this.change({ references });

  /** The person took back what they wrote. */
  readonly clear = (): void => {
    const { files } = this.now;
    this.now = this.blank();
    this.touched = true;
    this.error = undefined;
    files.close();
    this.changed();
    this.keepWords();
  };

  /** `about`: what else the message says besides this record. With something else it is another message. */
  readonly send = (deliver: (message: OutgoingMessage) => Promise<void>, about = ''): Promise<boolean> => {
    const { returned, ...words } = this.words();
    const same = returned?.whole && returned.about === about;
    const going: Writing = { ...words, id: returned && !same ? crypto.randomUUID() : words.id, references: words.references.filter((reference) => names(words.text, reference)) };
    this.now = this.blank();
    this.touched = true;
    return this.go(going, about, deliver);
  };

  /** A message that was not written in the field, such as the reason of a No. One that is not stored stands there. */
  readonly tell = (text: string, deliver: (message: OutgoingMessage) => Promise<void>, about = ''): Promise<boolean> =>
    this.go({ ...this.blank(), text }, about, deliver);

  /**
   * The host has a message whose answer was lost: its words leave the field, and those that were written
   * after them stay.
   */
  readonly arrived = (has: (message: { id: string; text: string; about: string }) => boolean): boolean => {
    const { returned, text } = this.now;
    if (!returned || !has(returned)) return false;
    if (returned.whole) {
      void this.now.files.finishAdoption();
      this.now = this.blank();
    } else if (text.startsWith(`${returned.text}\n\n`)) {
      const { returned: _gone, ...rest } = this.now;
      this.now = { ...rest, text: text.slice(returned.text.length).trimStart() };
    } else return false;
    this.error = undefined;
    this.changed();
    this.keepWords();
    return true;
  };

  /** What is written here goes on in another place. */
  moveTo(other: WritingPlace): void {
    const { text, references, files } = this.words();
    if (!text.trim() && !files.read().items.length) return;
    this.now = this.blank();
    this.touched = true;
    this.changed();
    this.keepWords();
    const words = other.words();
    words.files.absorb(files);
    other.change({ text: words.text.trim() ? `${words.text}\n\n${text}` : text, references: [...words.references, ...references] });
  }

  /** The place of an old message of this chat, whose changed words are a record of their own. */
  readonly of = (kind: Revising['kind'], messageId: string): WritingPlace => this.desk.place(`${this.key}#${kind}:${messageId}`, { of: this, messageId });

  readonly revise = (revising: Revising | undefined): void => {
    this.revising = revising;
    this.changed();
  };

  /** Nothing is written here and nothing is on its way. */
  get idle(): boolean {
    return !this.away.length && !this.revising && !this.unkept && !this.listeners.size && isBlank(this.now);
  }

  private words(): Writing {
    return this.touched ? this.now : { ...this.now, text: this.keeper.text ?? '', references: this.keeper.references ?? [] };
  }

  private change(part: Partial<Pick<Writing, 'text' | 'references'>>): void {
    const words = this.words();
    this.now = {
      ...words, ...part, ...(words.returned?.whole ? { id: crypto.randomUUID(), returned: { ...words.returned, whole: false } } : {})
    };
    this.touched = true;
    this.error = undefined;
    this.changed();
    this.keepWords();
  }

  private go(going: Writing, about: string, deliver: (message: OutgoingMessage) => Promise<void>): Promise<boolean> {
    this.away = [...this.away, going];
    this.error = undefined;
    this.changed();
    const run = this.lane.then(async () => {
      // It came back with the one before it.
      if (!this.away.includes(going)) return false;
      try {
        const attachmentDraftId = await going.files.staged();
        await deliver({ id: going.id, text: going.text, references: [...going.references], ...(attachmentDraftId ? { attachmentDraftId } : {}) });
      } catch (caught) {
        this.back({ id: going.id, text: going.text, about, whole: true }, caught instanceof Error ? caught.message : String(caught));
        return false;
      }
      this.away = this.away.filter((other) => other !== going);
      await going.files.finishAdoption().catch(() => undefined);
      this.changed();
      this.keepWords();
      return true;
    });
    this.lane = run;
    return run;
  }

  /** Not stored: it stands in the field again, then what was sent after it, then what was written since. */
  private back(returned: NonNullable<Writing['returned']>, error: string): void {
    const [first, ...others] = [...this.away, ...(isBlank(this.words()) ? [] : [this.words()])] as [Writing, ...Writing[]];
    this.away = [];
    if (!others.length) this.now = { ...first, returned };
    else {
      for (const other of others) first.files.absorb(other.files);
      this.now = {
        id: crypto.randomUUID(), files: first.files, references: [first, ...others].flatMap((writing) => writing.references),
        text: [first, ...others].map((writing) => writing.text).filter((text) => text.trim()).join('\n\n'), returned: { ...returned, whole: false }
      };
    }
    this.watch(this.now.files);
    this.touched = true;
    this.error = error;
    this.changed();
    this.keepWords();
  }

  private blank(): Writing {
    const files = new AttachmentSelection(this.staged);
    this.watch(files);
    return { id: crypto.randomUUID(), text: '', references: [], files };
  }

  private watch(files: AttachmentSelection): void {
    files.onChange = () => { if (this.now?.files === files) this.change({}); };
    files.keep = this.keepsFiles(files);
  }

  private keepsFiles(files: AttachmentSelection): AttachmentSelection['keep'] {
    if (!this.keeper?.keepFiles) return undefined;
    return async (draftId) => {
      // The host keeps one set of files with a chat: until the message before has them, those are its own.
      if (this.now.files === files) await this.lane;
      await this.keeper.keepFiles?.(draftId);
    };
  }

  /** All that is not stored yet, so a page that is lost now loses no words. */
  private keepWords(): void {
    const unsent = [...this.away, this.now];
    this.unkept = !this.keeper.keep;
    const files = unsent.map((writing) => writing.files.stagedDraftId).find((draftId) => draftId !== undefined);
    this.keeper.keep?.({
      text: unsent.map((writing) => writing.text).filter((text) => text.trim()).join('\n\n') || this.now.text,
      references: unsent.flatMap((writing) => writing.references), ...(files ? { files } : {})
    });
  }

  private changed(): void {
    this.state = this.describe();
    if (this.part) this.part.of.hear(this.part.messageId, this.away);
    for (const listener of [...this.listeners]) listener();
  }

  private hear(messageId: string, away: readonly Writing[]): void {
    if (!away.length && !this.old.some((sending) => sending.of === messageId)) return;
    this.old = [...this.old.filter((sending) => sending.of !== messageId), ...away.map(({ id, text }) => ({ id, text, of: messageId }))];
    this.changed();
  }

  /** The same list for as long as the same messages are on their way, so a letter in the field changes nothing else. */
  private leaving(): readonly Sending[] {
    const next = [...this.old, ...this.away.map(({ id, text }) => ({ id, text }))];
    const before = this.state?.sending ?? NONE;
    return next.length === before.length && next.every((sending, index) => sending.id === before[index]!.id) ? before : next;
  }

  private describe(): WritingState {
    const { text, references, files } = this.words();
    const error = this.error ?? this.keeper.error;
    return {
      text, references, files, sending: this.leaving(),
      ...(error ? { error } : {}), ...(this.revising ? { revising: this.revising } : {})
    };
  }
}

const NONE: readonly Sending[] = [];

function isBlank({ text, files }: Writing): boolean {
  return !text.trim() && !files.read().items.length && !files.read().busy;
}

/** A file or a chat goes with the words for as long as they name it. */
function names(text: string, reference: WritingReference): boolean {
  switch (reference.kind) {
    case 'FILE': return text.includes(reference.path);
    case 'CHAT': return text.includes(reference.title);
    case 'PULL_REQUEST': return text.includes(String(reference.number));
    case 'DESIGN': return true;
  }
}

const KEPT_PLACES = 200;

/** Every place where a person writes, for as long as the app or their session with a team is open. */
export class WritingDesk {
  private readonly places = new Map<string, WritingPlace>();
  private readonly tries = new Map<string, { what: string; id: string; message: unknown }>();

  place(key: string, part?: { of: WritingPlace; messageId: string }): WritingPlace {
    const known = this.places.get(key);
    if (known) return known;
    if (this.places.size >= KEPT_PLACES) for (const [other, place] of this.places) if (place.idle) this.places.delete(other);
    const place = new WritingPlace(this, key, part);
    this.places.set(key, place);
    return place;
  }

  /** The place is gone with what was written there. */
  drop(key: string): void { this.places.delete(key); }

  /**
   * A message that a button of the page writes. Pressed again after a lost answer, the same step sends
   * the same message under the same id.
   */
  async once<T>(step: string, what: string, make: () => T, deliver: (id: string, message: T) => Promise<unknown>): Promise<void> {
    const known = this.tries.get(step);
    const tried = known?.what === what ? known as { what: string; id: string; message: T } : { what, id: crypto.randomUUID(), message: make() };
    this.tries.set(step, tried);
    await deliver(tried.id, tried.message);
    if (this.tries.get(step) === tried) this.tries.delete(step);
  }
}

const WritingDeskContext = createContext<WritingDesk | undefined>(undefined);
export const WritingDeskProvider = WritingDeskContext.Provider;

/** The desk of the app, or one of the page's own where nothing around it has one. */
export function useWritingDesk(): WritingDesk {
  const given = useContext(WritingDeskContext);
  const [own] = useState(() => new WritingDesk());
  return given ?? own;
}

/** The messages of a chat that leave now, and the old one in its field. A letter in the field draws none of this again. */
export function useLeaving(place: WritingPlace): Pick<WritingState, 'sending' | 'revising'> {
  const sending = useSyncExternalStore(place.subscribe, () => place.read().sending, () => place.read().sending);
  const revising = useSyncExternalStore(place.subscribe, () => place.read().revising, () => place.read().revising);
  return { sending, ...(revising ? { revising } : {}) };
}

export function useWriting(place: WritingPlace): WritingState {
  return useSyncExternalStore(place.subscribe, place.read, place.read);
}
