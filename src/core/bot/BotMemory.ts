import { randomUUID } from 'node:crypto';
import { noteSort, type Bot, type BotLead, type BotNote, type BotSource } from '../../shared/bot';
import { findQuote, type ChatMessage } from '../../shared/chat';
import type { NoteSpread, SaveBotNoteRequest } from '../../shared/host/operations/bots';
import type { BotOperations } from '../../shared/host/operations';
import { UserFacingError } from '../../shared/userFacingError';
import { BotImport } from './BotImport';
import { BotPart } from './BotHost';
import { notesNow, type ChangedNote } from './botPrompts';

const DAY = 24 * 60 * 60_000;
/** The person said it lately: older words can be long taken back. */
const QUOTED_WITHIN = 14 * DAY;
/** What a bot noticed goes when no task used it for so long. What the person wants never goes by itself. */
const NOTICED_KEPT = 90 * DAY;

/** What the text of a new note says and where it counts. */
export interface NewNote {
  id: string;
  text: string;
  /** Absent: about the person, in all projects. */
  repositoryId?: string;
  source: BotSource;
  replaces?: string;
  /** The bot has read words of strangers before it. */
  strangers?: boolean;
}

/** What a bot knows about the person and the projects: the notes, and what other agents knew before. */
export class BotMemory extends BotPart {
  private readonly import = new BotImport(this.host);

  override readonly operations: Partial<BotOperations> = {
    readBotImport: () => this.import.read(),
    bringBotNotes: ({ noteIds }) => this.take(noteIds),
    saveBotNote: (input) => this.save(input),
    forgetBotNote: ({ id }) => this.forget(id),
    restoreBotNote: ({ id }) => this.restore(id)
  };

  override async start(): Promise<void> {
    await this.dropUnused();
  }

  /** Takes over what the person chose of the notes that another agent kept. One that is there already stays as it is. */
  async take(noteIds: readonly string[]): Promise<void> {
    if (!noteIds.length) return;
    const { notes } = await this.import.read();
    const at = this.now();
    for (const { id, from, text, repositoryId } of notes.filter((note) => noteIds.includes(note.id))) {
      if (await this.host.stores.bots.get('notes', id)) continue;
      await this.add({ id, text, ...(repositoryId ? { repositoryId } : {}), source: { kind: 'IMPORTED', from, at } });
    }
  }

  /** The message in which the person said this to the bot or in a task that it leads, in the last two weeks. Nobody else's words count. */
  async saidBy(bot: Bot, quote: string): Promise<ChatMessage | undefined> {
    const { bots, tasks } = this.host.stores;
    const chats = new Set([bot.taskId, ...(await bots.list('leads', { bot_id: bot.id, state: 'LEADS' })).map(({ taskId }) => taskId)]);
    const since = new Date(this.host.now().getTime() - QUOTED_WITHIN).toISOString();
    const messages = (await tasks.snapshot()).chatMessages.filter((message) => chats.has(message.chatId) && !message.setAside && message.createdAt >= since);
    return findQuote(quote, messages.sort((left, right) => right.createdAt.localeCompare(left.createdAt)));
  }

  /** Keeps a note, in place of the one that it replaces. */
  async add({ id, text, repositoryId, source, replaces, strangers = false }: NewNote): Promise<BotNote> {
    const { bots, database } = this.host.stores;
    await this.dropUnused();
    const at = this.now();
    const before = replaces && await bots.get('notes', replaces);
    // What takes the place of such a note is made from it. The person's own words are not.
    const marked = source.kind === 'NOTICED' && (strangers || (before && before.strangers));
    const note: BotNote = { id, scope: repositoryId ? 'PROJECT' : 'PERSON', ...(repositoryId ? { repositoryId } : {}), text, source, state: 'ACTIVE', givenTo: 0, ...(marked ? { strangers: true } : {}), createdAt: at, updatedAt: at };
    await database.write(async () => {
      const old = replaces && await bots.get('notes', replaces);
      // First the old one leaves its place, so a full list takes the new one.
      if (old) await bots.save('notes', { ...old, state: 'REPLACED', replacedBy: id, updatedAt: at });
      await bots.save('notes', note);
    });
    this.told();
    if (replaces) await this.spread([replaces]);
    return note;
  }

  /** `quote`: the words with which the person took it back. */
  async forget(id: string, quote?: string): Promise<NoteSpread> {
    const note = await this.require(id);
    const at = this.now();
    if (note.state === 'ACTIVE') await this.host.stores.bots.save('notes', { ...note, state: 'FORGOTTEN', forgotten: { at, ...(quote ? { quote } : {}) }, updatedAt: at });
    this.told();
    return this.spread([id]);
  }

  /** The notes that go with work in a project: those about the person and its own. Without a project only the first. */
  async countIn(repositoryId?: string): Promise<{ all: BotNote[]; wants: BotNote[]; noticed: BotNote[] }> {
    const all = (await this.host.stores.bots.list('notes', { state: 'ACTIVE' })).filter((note) => countsIn(note, repositoryId));
    return { all, wants: all.filter((note) => noteSort(note) === 'WANTS'), noticed: all.filter((note) => noteSort(note) === 'NOTICED') };
  }

  /** Keeps which notes the agent of a task has now, and that each of them was of use. */
  async given(lead: BotLead, notes: readonly BotNote[], repositoryId: string): Promise<void> {
    const { bots, database } = this.host.stores;
    const at = this.now();
    await database.write(async () => {
      for (const note of notes) {
        if (lead.noteIds.includes(note.id)) continue;
        const givenIn = note.givenIn?.includes(repositoryId) ? note.givenIn : [...note.givenIn ?? [], repositoryId];
        // The time of a wish is when the person said it, and that of a noticed fact when it was of use last.
        await bots.save('notes', { ...note, givenIn, givenTo: note.givenTo + 1, ...(noteSort(note) === 'NOTICED' ? { updatedAt: at } : {}) });
      }
      const current = await bots.get('leads', lead.taskId);
      if (current) await bots.save('leads', { ...current, noteIds: notes.map(({ id }) => id) });
    });
  }

  /** What changed of the notes that the agent of a task has, and the ids of what it has once it heard of that. */
  async changedFor(lead: BotLead, repositoryId: string): Promise<{ changed: ChangedNote[]; noteIds: string[] }> {
    const notes = new Map((await this.host.stores.bots.list('notes')).map((note) => [note.id, note]));
    const changed: ChangedNote[] = [];
    const noteIds: string[] = [];
    for (const id of lead.noteIds) {
      const before = notes.get(id);
      let now = before;
      for (const seen = new Set<string>(); now?.state === 'REPLACED' && now.replacedBy && !seen.has(now.id); now = notes.get(now.replacedBy)) seen.add(now.id);
      const counts = now?.state === 'ACTIVE' && countsIn(now, repositoryId);
      if (counts) noteIds.push(now!.id);
      if (before && (!counts || now !== before)) changed.push({ before: before.text, ...(counts ? { now: now!.text } : {}) });
    }
    return { changed, noteIds };
  }

  /**
   * Tells the open tasks that have one of these notes. Without a model: an agent that takes words into its turn hears it
   * now, and every other one with its next turn (`BotTurns.along`), so no turn begins for it.
   */
  private async spread(noteIds: readonly string[]): Promise<NoteSpread> {
    const { stores: { bots, tasks }, work } = this.host;
    const spread: NoteSpread = { has: [], gets: [] };
    const all = await tasks.snapshot();
    for (const lead of await bots.list('leads', { state: 'LEADS' })) {
      const task = all.tasks.find(({ id }) => id === lead.taskId);
      const bot = (await bots.bots()).find(({ id }) => id === lead.botId);
      if (!task || !bot || !lead.noteIds.some((id) => noteIds.includes(id))) continue;
      const { changed, noteIds: now } = await this.changedFor(lead, task.repositoryId);
      if (!changed.length) continue;
      const took = await work.tellRunningTurn({ taskId: task.id, id: randomUUID(), text: notesNow(changed) }, { fromBot: { botId: bot.id, name: bot.name, noteIds: now } })
        .catch((error: unknown) => {
          this.host.log(`A note did not reach the turn in task ${task.id}: ${String(error)}`);
          return false;
        });
      // The words were on their way and came back, so its agent has the notes that it had.
      if (!took) await this.hasNow(lead.taskId, lead.noteIds);
      spread[took ? 'has' : 'gets'].push(task.id);
    }
    return spread;
  }

  /** Keeps which notes the agent of a task has now. */
  async hasNow(taskId: string, noteIds: readonly string[]): Promise<void> {
    const { bots, database } = this.host.stores;
    await database.write(async () => {
      const lead = await bots.get('leads', taskId);
      if (lead) await bots.save('leads', { ...lead, noteIds: [...noteIds] });
    });
  }

  /** By the person, in Memory. Other words make a new note, and the old ones stay as what they were. */
  private async save({ id, scope, repositoryId, text, exceptIn }: SaveBotNoteRequest): Promise<NoteSpread> {
    if ((scope === 'PROJECT') !== (repositoryId !== undefined)) throw new UserFacingError('Choose where the note counts.');
    const { bots } = this.host.stores;
    const old = id === undefined ? undefined : await this.require(id);
    if (old && old.state !== 'ACTIVE') throw new UserFacingError('This note changed meanwhile.');
    if (old && old.text === text && old.repositoryId === repositoryId) {
      const { exceptIn: _before, strangers: _strangers, ...rest } = old;
      const at = this.now();
      // A note that the bot noticed counts as the person's own once they keep it.
      await bots.save('notes', { ...rest, ...(old.source.kind === 'NOTICED' ? { source: { kind: 'WRITTEN' as const, at } } : {}), ...(exceptIn?.length ? { exceptIn } : {}), updatedAt: at });
      this.told();
      return this.spread([old.id]);
    }
    const note = randomUUID();
    const at = this.now();
    // Where only the place changed, the words are still those that the person said.
    const source = old?.text === text && old.source.kind !== 'NOTICED' ? old.source : { kind: 'WRITTEN' as const, at };
    await this.host.stores.database.write(async () => {
      if (old) await bots.save('notes', { ...old, state: 'REPLACED', replacedBy: note, updatedAt: at });
      await bots.save('notes', {
        id: note, scope, ...(repositoryId ? { repositoryId } : {}), text, ...(exceptIn?.length ? { exceptIn } : {}), source, state: 'ACTIVE',
        ...(old?.givenIn ? { givenIn: old.givenIn } : {}), givenTo: old?.givenTo ?? 0, createdAt: at, updatedAt: at
      });
    });
    this.told();
    return old ? this.spread([old.id]) : { has: [], gets: [] };
  }

  /** Brings a note back that was forgotten or replaced. What stood in its place gives way to it. */
  private async restore(id: string): Promise<void> {
    const { bots, database } = this.host.stores;
    const { forgotten: _forgotten, replacedBy, ...note } = await this.require(id);
    if (note.state === 'ACTIVE') return;
    const at = this.now();
    await database.write(async () => {
      const other = replacedBy && await bots.get('notes', replacedBy);
      if (other && other.state === 'ACTIVE') await bots.save('notes', { ...other, state: 'REPLACED', replacedBy: id, updatedAt: at });
      await bots.save('notes', { ...note, state: 'ACTIVE', updatedAt: at });
    });
    this.told();
    await this.spread([id, ...(replacedBy ? [replacedBy] : [])]);
  }

  private async dropUnused(): Promise<void> {
    const { bots } = this.host.stores;
    const at = this.now();
    for (const note of await bots.list('notes', { state: 'ACTIVE' })) {
      if (noteSort(note) === 'NOTICED' && Date.parse(at) - Date.parse(note.updatedAt) > NOTICED_KEPT) await bots.save('notes', { ...note, state: 'FORGOTTEN', forgotten: { at }, updatedAt: at });
    }
  }

  private async require(id: string): Promise<BotNote> {
    const note = await this.host.stores.bots.get('notes', id);
    if (!note) throw new UserFacingError('This note is gone.');
    return note;
  }

  /** Notes belong to the person, so every bot reads them again. */
  private told(): void {
    void this.host.stores.bots.bots().then((all) => all.forEach(({ id }) => this.host.changed({ botId: id, what: 'NOTE' })));
  }

  private now(): string {
    return this.host.now().toISOString();
  }
}

function countsIn(note: BotNote, repositoryId: string | undefined): boolean {
  if (note.strangers) return false;
  if (note.scope === 'PROJECT') return note.repositoryId === repositoryId;
  return repositoryId === undefined || !note.exceptIn?.includes(repositoryId);
}
